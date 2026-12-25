//! Raydium's own code, unchanged, driven without a chain. Pool math, the swap loop
//! (`swap_internal`), ticks, `modify_position` and the position's fee accounting are Raydium's.
//! Only what an Anchor instruction does around them (finding accounts, moving tokens) is written
//! here, following `open_position.rs` and `decrease_liquidity.rs`.

use std::cell::RefCell;
use std::collections::{BTreeMap, VecDeque};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Once;

use anchor_lang::prelude::Pubkey;
use raydium_clmm::instructions::{modify_position, swap_internal};
use raydium_clmm::libraries::tick_math;
use raydium_clmm::states::{
    AmmConfig, ObservationState, PersonalPositionState, PoolState, TickArrayState,
};

use crate::blood;

/// Off the chain there is no clock sysvar; Raydium asks for the epoch when it writes a tick.
struct Stubs;
impl solana_sysvar::program_stubs::SyscallStubs for Stubs {
    fn sol_get_clock_sysvar(&self, addr: *mut u8) -> u64 {
        // SAFETY: the caller passes room for a Clock, five 8-byte fields.
        unsafe { std::ptr::write_bytes(addr, 0, 40) };
        0
    }
}

/// Raydium refuses some inputs by panicking (checked arithmetic); here that is a refusal too.
pub fn refuse<T>(f: impl FnOnce() -> Option<T>) -> Option<T> {
    static SETUP: Once = Once::new();
    SETUP.call_once(|| {
        solana_sysvar::program_stubs::set_syscall_stubs(Box::new(Stubs));
        if std::env::var_os("ORACLE_PANICS").is_none() {
            let default = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                // A failed assertion of a test must still be printed.
                let at = info.location().map(|l| l.file().to_string()).unwrap_or_default();
                if at.starts_with("tests/") || at.starts_with("src/") {
                    default(info)
                }
            }));
        }
    });
    catch_unwind(AssertUnwindSafe(f)).ok().flatten()
}

#[derive(Clone, Copy, Debug)]
pub struct Config {
    pub spacing: u16,
    pub fee_rate: u32,
    pub protocol_rate: u32,
    pub fund_rate: u32,
    pub fee_on: u8,
}

pub struct Ray {
    config: Config,
    pool: RefCell<PoolState>,
    arrays: BTreeMap<i32, RefCell<TickArrayState>>,
    observation: Box<RefCell<ObservationState>>,
    positions: Vec<Option<PersonalPositionState>>,
    vault: [u64; 2],
}

struct Snapshot {
    pool: PoolState,
    arrays: BTreeMap<i32, RefCell<TickArrayState>>,
    positions: Vec<Option<PersonalPositionState>>,
    vault: [u64; 2],
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub struct Swapped {
    pub amount_0: u64,
    pub amount_1: u64,
    pub fee: u64,
    pub price: u128,
    pub liquidity: u128,
    pub tick: i32,
}

impl Ray {
    pub fn create(config: Config, price: u128) -> Option<Ray> {
        refuse(|| {
            let tick = tick_math::get_tick_at_sqrt_price(price).ok()?;
            let mut pool = PoolState::default();
            pool.amm_config = Pubkey::new_from_array([7; 32]);
            pool.token_mint_0 = Pubkey::new_from_array([1; 32]);
            pool.token_mint_1 = Pubkey::new_from_array([2; 32]);
            let bump = Pubkey::find_program_address(
                &[
                    raydium_clmm::states::POOL_SEED.as_bytes(),
                    pool.amm_config.as_ref(),
                    pool.token_mint_0.as_ref(),
                    pool.token_mint_1.as_ref(),
                ],
                &raydium_clmm::id(),
            )
            .1;
            pool.bump = [bump];
            pool.tick_spacing = config.spacing;
            pool.sqrt_price_x64 = price;
            pool.tick_current = tick;
            pool.fee_on = config.fee_on;
            let mut observation = ObservationState::default();
            observation.pool_id = pool.key();
            Some(Ray {
                config,
                pool: RefCell::new(pool),
                arrays: BTreeMap::new(),
                observation: Box::new(RefCell::new(observation)),
                positions: (0..blood::MAX_POSITIONS).map(|_| None).collect(),
                vault: [0, 0],
            })
        })
    }

    fn snapshot(&self) -> Snapshot {
        Snapshot {
            pool: self.pool.borrow().clone(),
            arrays: self.arrays.clone(),
            positions: self.positions.clone(),
            vault: self.vault,
        }
    }

    /// A refused operation leaves nothing behind.
    fn transaction<T>(&mut self, f: impl FnOnce(&mut Ray) -> Option<T>) -> Option<T> {
        let before = self.snapshot();
        let out = refuse(|| f(self));
        if out.is_none() {
            self.pool = RefCell::new(before.pool);
            self.arrays = before.arrays;
            self.positions = before.positions;
            self.vault = before.vault;
        }
        out
    }

    fn array(&mut self, tick: i32) -> i32 {
        let spacing = self.config.spacing;
        let start = TickArrayState::get_array_start_index(tick, spacing);
        let pool_id = self.pool.borrow().key();
        self.arrays.entry(start).or_insert_with(|| {
            let mut a = TickArrayState::default();
            a.start_tick_index = start;
            a.pool_id = pool_id;
            RefCell::new(a)
        });
        start
    }

    /// `modify_position` with the tick arrays around it; the amounts and the growth inside.
    fn modify(&mut self, lower: i32, upper: i32, delta: i128) -> Option<(u64, u64, u128, u128)> {
        let spacing = self.config.spacing;
        let starts = [self.array(lower), self.array(upper)];
        let ticks = [lower, upper];
        let mut states = [0, 1].map(|i| {
            self.arrays[&starts[i]].borrow_mut().get_tick_state_mut(ticks[i], spacing).map(|t| *t)
        });
        let mut lo = *states[0].as_mut().ok()?;
        let mut up = *states[1].as_mut().ok()?;
        if delta > 0 {
            if { lo.tick } == 0 {
                lo.tick = lower;
            }
            if { up.tick } == 0 {
                up.tick = upper;
            }
        }
        let mut pool = self.pool.borrow_mut();
        let r = modify_position(delta, &mut pool, &mut lo, &mut up, 0).ok()?;
        for (i, state) in [lo, up].into_iter().enumerate() {
            self.arrays[&starts[i]].borrow_mut().update_tick_state(ticks[i], spacing, state).ok()?;
        }
        for (i, flipped) in [r.tick_lower_flipped, r.tick_upper_flipped].into_iter().enumerate() {
            if !flipped {
                continue;
            }
            let mut array = self.arrays[&starts[i]].borrow_mut();
            let before = array.initialized_tick_count;
            array.update_initialized_tick_count(delta > 0).ok()?;
            let now = array.initialized_tick_count;
            if (delta > 0 && before == 0) || (delta < 0 && now == 0) {
                pool.flip_tick_array_bit(None, starts[i]).ok()?;
            }
        }
        Some((r.amount_0, r.amount_1, r.fee_growth_inside_0_x64, r.fee_growth_inside_1_x64))
    }

    pub fn open(&mut self, slot: usize, lower: i32, upper: i32, liquidity: u128, max_0: u64, max_1: u64) -> Option<(u64, u64)> {
        self.transaction(|ray| {
            let p = ray.positions.get(slot)?;
            if let Some(p) = p {
                if p.liquidity != 0 || p.token_fees_owed_0 != 0 || p.token_fees_owed_1 != 0 {
                    return None;
                }
            }
            let mut fresh = PersonalPositionState::default();
            fresh.tick_lower_index = lower;
            fresh.tick_upper_index = upper;
            ray.positions[slot] = Some(fresh);
            ray.add(slot, liquidity, max_0, max_1)
        })
    }

    pub fn increase(&mut self, slot: usize, liquidity: u128, max_0: u64, max_1: u64) -> Option<(u64, u64)> {
        self.transaction(|ray| ray.add(slot, liquidity, max_0, max_1))
    }

    fn add(&mut self, slot: usize, liquidity: u128, max_0: u64, max_1: u64) -> Option<(u64, u64)> {
        let mut position = self.positions.get(slot)?.clone()?;
        let (lower, upper) = (position.tick_lower_index, position.tick_upper_index);
        let spacing = self.config.spacing as i32;
        if lower >= upper || lower < tick_math::MIN_TICK || upper > tick_math::MAX_TICK || lower % spacing != 0 || upper % spacing != 0 {
            return None;
        }
        if liquidity == 0 {
            return None;
        }
        let (amount_0, amount_1, g0, g1) = self.modify(lower, upper, i128::try_from(liquidity).ok()?)?;
        if (amount_0 == 0 && amount_1 == 0) || amount_0 > max_0 || amount_1 > max_1 {
            return None;
        }
        position.increase_liquidity(liquidity, g0, g1, [0; 3], 0).ok()?;
        self.positions[slot] = Some(position);
        self.vault[0] = self.vault[0].checked_add(amount_0)?;
        self.vault[1] = self.vault[1].checked_add(amount_1)?;
        Some((amount_0, amount_1))
    }

    /// Principal 0 and 1, fees 0 and 1.
    pub fn decrease(&mut self, slot: usize, liquidity: u128, min_0: u64, min_1: u64) -> Option<[u64; 4]> {
        self.transaction(|ray| {
            let mut position = ray.positions.get(slot)?.clone()?;
            if position.liquidity < liquidity {
                return None;
            }
            let delta = i128::try_from(liquidity).ok()?;
            let (amount_0, amount_1, g0, g1) = ray.modify(position.tick_lower_index, position.tick_upper_index, -delta)?;
            position.decrease_liquidity(liquidity, g0, g1, [0; 3], 0).ok()?;
            let fees = [position.token_fees_owed_0, position.token_fees_owed_1];
            position.token_fees_owed_0 = 0;
            position.token_fees_owed_1 = 0;
            if liquidity > 0 && (amount_0 < min_0 || amount_1 < min_1) {
                return None;
            }
            ray.positions[slot] = Some(position);
            ray.vault[0] = ray.vault[0].checked_sub(amount_0.checked_add(fees[0])?)?;
            ray.vault[1] = ray.vault[1].checked_sub(amount_1.checked_add(fees[1])?)?;
            Some([amount_0, amount_1, fees[0], fees[1]])
        })
    }

    /// `swap_internal` with the two checks Raydium's instruction makes around it
    /// (`exact_internal` in instructions/swap.rs): both amounts move, and without a price limit of
    /// one's own the fixed amount moves whole.
    pub fn swap(&mut self, amount: u64, limit: u128, zero_for_one: bool, base_input: bool) -> Option<Swapped> {
        self.transaction(|ray| {
            let own_limit = limit != 0;
            let limit = if limit != 0 {
                limit
            } else if zero_for_one {
                tick_math::MIN_SQRT_PRICE_X64 + 1
            } else {
                tick_math::MAX_SQRT_PRICE_X64 - 1
            };
            let config = AmmConfig {
                trade_fee_rate: ray.config.fee_rate,
                protocol_fee_rate: ray.config.protocol_rate,
                fund_fee_rate: ray.config.fund_rate,
                tick_spacing: ray.config.spacing,
                ..Default::default()
            };
            let current = TickArrayState::get_array_start_index(ray.pool.borrow().tick_current, ray.config.spacing);
            let mut arrays: VecDeque<_> = ray
                .arrays
                .iter()
                .filter(|(start, a)| {
                    a.borrow().initialized_tick_count > 0
                        && if zero_for_one { **start <= current } else { **start >= current }
                })
                .map(|(_, a)| a.borrow_mut())
                .collect();
            if zero_for_one {
                arrays.make_contiguous().reverse();
            }
            let mut pool = ray.pool.borrow_mut();
            let mut observation = ray.observation.borrow_mut();
            let r = swap_internal(&config, &mut pool, &mut arrays, &mut observation, None, amount, limit, zero_for_one, base_input, 0).ok()?;
            let (into, out) = if zero_for_one { (0, 1) } else { (1, 0) };
            let amounts = [r.amount_0, r.amount_1];
            let fixed = if base_input { into } else { out };
            if r.amount_0 == 0 || r.amount_1 == 0 || (!own_limit && amounts[fixed] != amount) {
                return None;
            }
            ray.vault[into] = ray.vault[into].checked_add(amounts[into])?;
            ray.vault[out] = ray.vault[out].checked_sub(amounts[out])?;
            Some(Swapped {
                amount_0: r.amount_0,
                amount_1: r.amount_1,
                fee: r.trade_fee_0 + r.trade_fee_1,
                price: r.sqrt_price_x64,
                liquidity: r.liquidity,
                tick: r.tick,
            })
        })
    }

    /// The pool as Raydium's deployed program would hold it, account by account, so that the same
    /// swaps can be run on that program: (name, address, data).
    pub fn accounts(&self, observation_key: [u8; 32], vault_keys: [[u8; 32]; 2]) -> (Vec<(String, [u8; 32], Vec<u8>)>, [u64; 2]) {
        use anchor_lang::{AccountSerialize, Discriminator};
        fn raw<T>(discriminator: &[u8], value: &T) -> Vec<u8> {
            // SAFETY: Raydium's zero-copy accounts are packed plain data, which is how the chain holds them.
            let bytes = unsafe { std::slice::from_raw_parts(value as *const T as *const u8, std::mem::size_of::<T>()) };
            [discriminator, bytes].concat()
        }
        let mut pool = self.pool.borrow().clone();
        pool.observation_key = Pubkey::new_from_array(observation_key);
        pool.token_vault_0 = Pubkey::new_from_array(vault_keys[0]);
        pool.token_vault_1 = Pubkey::new_from_array(vault_keys[1]);
        let key = self.pool.borrow().key();
        let config = AmmConfig {
            trade_fee_rate: self.config.fee_rate,
            protocol_fee_rate: self.config.protocol_rate,
            fund_fee_rate: self.config.fund_rate,
            tick_spacing: self.config.spacing,
            ..Default::default()
        };
        let mut config_data = Vec::new();
        config.try_serialize(&mut config_data).unwrap();
        config_data.resize(AmmConfig::LEN, 0);
        let mut observation = ObservationState::default();
        observation.pool_id = key;
        let mut out = vec![
            ("config".to_string(), { pool.amm_config }.to_bytes(), config_data),
            ("pool".to_string(), key.to_bytes(), raw(PoolState::DISCRIMINATOR, &pool)),
            ("observation".to_string(), observation_key, raw(ObservationState::DISCRIMINATOR, &observation)),
        ];
        for (n, (start, array)) in self.arrays.iter().enumerate() {
            let mut address = [200u8; 32];
            address[0] = n as u8;
            out.push((format!("array {start}"), address, raw(TickArrayState::DISCRIMINATOR, &*array.borrow())));
        }
        (out, self.vault)
    }

    pub fn program_id() -> [u8; 32] {
        raydium_clmm::id().to_bytes()
    }

    pub fn position_liquidity(&self, slot: usize) -> u128 {
        self.positions[slot].as_ref().map_or(0, |p| p.liquidity)
    }

    pub fn current_tick(&self) -> i32 {
        self.pool.borrow().tick_current
    }

    pub fn price(&self) -> u128 {
        self.pool.borrow().sqrt_price_x64
    }

    /// Every number the two pools both keep. Panics on the first difference.
    pub fn assert_same(&self, pool: &blood::Pool, context: &str) {
        use blood::*;
        let p = self.pool.borrow();
        assert_eq!({ p.sqrt_price_x64 }, pool.u128(P_PRICE), "price: {context}");
        assert_eq!({ p.tick_current }, unpack_tick(pool.words[P_TICK]), "tick: {context}");
        assert_eq!({ p.liquidity }, pool.u128(P_LIQUIDITY), "liquidity: {context}");
        assert_eq!({ p.fee_growth_global_0_x64 }, pool.u128(P_GROWTH_0), "growth 0: {context}");
        assert_eq!({ p.fee_growth_global_1_x64 }, pool.u128(P_GROWTH_1), "growth 1: {context}");
        assert_eq!({ p.protocol_fees_token_0 }, pool.words[P_PROTOCOL_0], "protocol 0: {context}");
        assert_eq!({ p.protocol_fees_token_1 }, pool.words[P_PROTOCOL_1], "protocol 1: {context}");
        assert_eq!({ p.fund_fees_token_0 }, pool.words[P_FUND_0], "fund 0: {context}");
        assert_eq!({ p.fund_fees_token_1 }, pool.words[P_FUND_1], "fund 1: {context}");
        assert_eq!(self.vault, [pool.words[P_VAULT_0], pool.words[P_VAULT_1]], "vaults: {context}");

        let mut ticks = Vec::new();
        let spacing = self.config.spacing as i32;
        for (start, array) in &self.arrays {
            let a = array.borrow();
            for i in 0..60 {
                let t = a.ticks[i];
                if { t.liquidity_gross } != 0 {
                    ticks.push((start + i as i32 * spacing, { t.liquidity_gross }, { t.liquidity_net }, { t.fee_growth_outside_0_x64 }, { t.fee_growth_outside_1_x64 }));
                }
            }
        }
        let mine: Vec<_> = (0..pool.words[P_TICKS] as usize)
            .map(|i| {
                let at = TICKS_AT + i * TICK_WORDS;
                let magnitude = pool.u128(at + 3);
                let net = if pool.words[at + 5] != 0 { (magnitude as i128).wrapping_neg() } else { magnitude as i128 };
                (unpack_tick(pool.words[at]), pool.u128(at + 1), net, pool.u128(at + 6), pool.u128(at + 8))
            })
            .collect();
        assert_eq!(ticks, mine, "ticks (index, gross, net, outside 0, outside 1): {context}");

        for (slot, position) in self.positions.iter().enumerate() {
            let at = POSITIONS_AT + slot * POSITION_WORDS;
            if let Some(q) = position {
                let mine = (unpack_tick(pool.words[at + 4]), unpack_tick(pool.words[at + 5]), pool.u128(at + 6), pool.u128(at + 8), pool.u128(at + 10), pool.words[at + 12], pool.words[at + 13]);
                let theirs = (q.tick_lower_index, q.tick_upper_index, q.liquidity, q.fee_growth_inside_0_last_x64, q.fee_growth_inside_1_last_x64, q.token_fees_owed_0, q.token_fees_owed_1);
                assert_eq!(theirs, mine, "position {slot}: {context}");
            }
        }
    }
}
