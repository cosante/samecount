//! Properties of the Blood pool alone, with shrinking: what must hold whatever anyone does.

use clmm_oracle::blood::*;
use proptest::prelude::*;
use raydium_clmm::libraries::tick_math;

#[derive(Debug, Clone)]
enum Action {
    Open { slot: u64, from: i32, width: i32, liquidity: u64 },
    Remove { slot: u64, percent: u8 },
    Swap { amount: u64, zero_for_one: bool, base_input: bool },
}

fn action() -> impl Strategy<Value = Action> {
    prop_oneof![
        3 => (0u64..8, -200i32..200, 1i32..200, 1u64..(1 << 52)).prop_map(|(slot, from, width, liquidity)| Action::Open { slot, from, width, liquidity }),
        2 => (0u64..8, 0u8..=100).prop_map(|(slot, percent)| Action::Remove { slot, percent }),
        5 => (1u64..(1 << 48), any::<bool>(), any::<bool>()).prop_map(|(amount, zero_for_one, base_input)| Action::Swap { amount, zero_for_one, base_input }),
    ]
}

const SPACING: i32 = 60;

fn pool(fee: u64, protocol: u64, fund: u64, fee_on: u64) -> Pool {
    let mut p = Pool::default();
    let price = tick_math::get_sqrt_price_at_tick(0).unwrap();
    p.op(0, &[SPACING as u64, fee, protocol, fund, fee_on, lo(price), hi(price)]).unwrap();
    p
}

/// What has gone in and out, counted outside the pool from the answers it gives.
#[derive(Default)]
struct Ledger {
    into: [u64; 2],
    out: [u64; 2],
    lp_fees: [u64; 2],
    lp_paid: [u64; 2],
    rounding: u64,
}

impl Ledger {
    fn run(&mut self, p: &mut Pool, a: &Action) -> Result<(), TestCaseError> {
        let refusal = match *a {
            Action::Open { slot, from, width, liquidity } => {
                let (l, u) = (from * SPACING, (from + width) * SPACING);
                let r = p.op(1, &[slot, 1, pack_tick(l), pack_tick(u), liquidity, 0, u64::MAX, u64::MAX]);
                if let Ok(x) = r {
                    self.into[0] += x[0];
                    self.into[1] += x[1];
                }
                r.err()
            }
            Action::Remove { slot, percent } => {
                let held = p.u128(POSITIONS_AT + slot as usize * POSITION_WORDS + 6);
                let take = held * percent as u128 / 100;
                let r = p.op(3, &[slot, lo(take), hi(take), 0, 0]);
                if let Ok(x) = r {
                    self.out[0] += x[0] + x[2];
                    self.out[1] += x[1] + x[3];
                    self.lp_paid[0] += x[2];
                    self.lp_paid[1] += x[3];
                    // Each settlement rounds each token down once.
                    self.rounding += 1;
                }
                r.err()
            }
            Action::Swap { amount, zero_for_one, base_input } => {
                let kept = |p: &Pool| [p.words[P_PROTOCOL_0] + p.words[P_FUND_0], p.words[P_PROTOCOL_1] + p.words[P_FUND_1]];
                let before = kept(p);
                let steps = p.words[P_TICKS] + 1;
                let r = p.op(4, &[amount, 0, 0, zero_for_one as u64, base_input as u64]);
                if let Ok(x) = r {
                    let (i, o) = if zero_for_one { (0, 1) } else { (1, 0) };
                    let amounts = [x[0], x[1]];
                    self.into[i] += amounts[i];
                    self.out[o] += amounts[o];
                    let after = kept(p);
                    let token = match p.words[5] { 1 => 0, 2 => 1, _ => i };
                    self.lp_fees[token] += x[2] - (after[token] - before[token]);
                    // Each step rounds the fee per unit of liquidity down once.
                    self.rounding += steps;
                }
                r.err()
            }
        };
        // Refusals are fine; a pool that cannot pay what it owes is not (214 is VaultShort).
        prop_assert_ne!(refusal, Some(214), "the pool was short: {:?}", a);
        Ok(())
    }

    fn check(&self, p: &Pool) -> Result<(), TestCaseError> {
        for t in 0..2 {
            prop_assert!(self.out[t] <= self.into[t], "token {} came out of nothing", t);
            prop_assert_eq!(self.into[t] - self.out[t], p.words[P_VAULT_0 + t], "the pool's count of token {}", t);
            let owed_to_protocol = p.words[P_PROTOCOL_0 + t] + p.words[P_FUND_0 + t];
            prop_assert!(p.words[P_VAULT_0 + t] >= owed_to_protocol, "protocol fees of token {} not covered", t);
            prop_assert!(self.lp_paid[t] <= self.lp_fees[t], "more fees paid than charged in token {}", t);
        }
        Ok(())
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: std::env::var("CLMM_PROPERTY_CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(20_000), failure_persistence: None, ..ProptestConfig::default() })]

    /// No sequence takes out more than went in, the pool never runs short, every position can
    /// leave at the end, and the fees liquidity providers were charged for reach them up to
    /// rounding (less than one unit per step and per settlement).
    #[test]
    fn no_value_from_nothing_and_no_fee_lost(
        fee in 0u64..100_000, protocol in 0u64..=500_000, fund in 0u64..=500_000, fee_on in 0u64..3,
        actions in prop::collection::vec(action(), 1..80),
    ) {
        let mut p = pool(fee, protocol, fund, fee_on);
        let mut ledger = Ledger::default();
        for a in &actions {
            ledger.run(&mut p, a)?;
            ledger.check(&p)?;
        }
        for slot in 0..8 {
            let held = p.u128(POSITIONS_AT + slot as usize * POSITION_WORDS + 6);
            if held != 0 {
                ledger.run(&mut p, &Action::Remove { slot, percent: 100 })?;
                prop_assert_eq!(p.u128(POSITIONS_AT + slot as usize * POSITION_WORDS + 6), 0, "slot {} cannot leave", slot);
            }
        }
        ledger.check(&p)?;
        prop_assert_eq!(p.words[P_TICKS], 0);
        prop_assert_eq!(p.u128(P_LIQUIDITY), 0);
        for t in 0..2 {
            prop_assert!(ledger.lp_fees[t] - ledger.lp_paid[t] <= ledger.rounding, "fees lost in token {}: charged {}, paid {}, rounding {}", t, ledger.lp_fees[t], ledger.lp_paid[t], ledger.rounding);
        }
    }

    /// Swapping there and back never leaves the trader with more than they had.
    #[test]
    fn a_round_trip_never_pays(
        fee in 0u64..100_000, fee_on in 0u64..3, zero_for_one in any::<bool>(), amount in 1u64..(1 << 48),
        setup in prop::collection::vec(action(), 1..30),
    ) {
        let mut p = pool(fee, 120_000, 40_000, fee_on);
        let mut ledger = Ledger::default();
        for a in &setup {
            ledger.run(&mut p, a)?;
        }
        let Ok(there) = p.op(4, &[amount, 0, 0, zero_for_one as u64, 1]) else { return Ok(()) };
        let got = if zero_for_one { there[1] } else { there[0] };
        if got == 0 { return Ok(()) }
        let Ok(back) = p.op(4, &[got, 0, 0, !zero_for_one as u64, 1]) else { return Ok(()) };
        let returned = if zero_for_one { back[0] } else { back[1] };
        let spent = if zero_for_one { there[0] } else { there[1] };
        prop_assert!(returned <= spent, "spent {} and got {} back", spent, returned);
    }
}

/// Numbers of core/fault.blood.
const BAD_POOL: u64 = 211;
const BAD_TICKS: u64 = 210;
const TOO_SMALL: u64 = 217;
const PARTIAL_FILL: u64 = 218;

/// A pool nobody made refuses every operation; none of them may trap (in the library a trap ends
/// the process that called it).
#[test]
fn a_pool_that_was_never_made_refuses() {
    let mut p = Pool::default();
    assert_eq!(p.op(1, &[0, 1, pack_tick(-60), pack_tick(60), 1000, 0, u64::MAX, u64::MAX]), Err(BAD_POOL));
    assert_eq!(p.op(2, &[0, 1000, 0, u64::MAX, u64::MAX]), Err(BAD_POOL));
    assert_eq!(p.op(3, &[0, 0, 0, 0, 0]), Err(BAD_POOL));
    assert_eq!(p.op(4, &[1000, 0, 0, 1, 1]), Err(BAD_POOL));
}

/// Tick words that no tick packs to are refused like any other bad tick.
#[test]
fn a_tick_out_of_any_range_is_refused() {
    let mut p = pool(3000, 0, 0, 0);
    for word in [1u64 << 21, 1 << 62, 1 << 63, u64::MAX] {
        assert_eq!(p.op(1, &[0, 1, word, pack_tick(60), 1000, 0, u64::MAX, u64::MAX]), Err(BAD_TICKS), "lower {word}");
        assert_eq!(p.op(1, &[0, 1, pack_tick(-60), word, 1000, 0, u64::MAX, u64::MAX]), Err(BAD_TICKS), "upper {word}");
    }
}

/// Raydium's instruction refuses a swap in which one side is nothing: the fee would take all of it.
#[test]
fn a_swap_that_gives_nothing_is_refused() {
    let mut p = pool(3000, 0, 0, 0);
    p.op(1, &[0, 1, pack_tick(-600), pack_tick(600), 1_000_000_000, 0, u64::MAX, u64::MAX]).unwrap();
    for zero_for_one in [0u64, 1] {
        assert_eq!(p.op(4, &[1, 0, 0, zero_for_one, 1]), Err(TOO_SMALL));
    }
}

/// Without a price limit of one's own the fixed amount moves whole or not at all. Only a position
/// that reaches the end of the price range (spacing 1, 2 or 4) lets a swap stop short there.
#[test]
fn no_partial_fill_without_a_limit() {
    let price = tick_math::get_sqrt_price_at_tick(0).unwrap();
    for (zero_for_one, base_input) in [(1u64, 0u64), (0, 0), (1, 1), (0, 1)] {
        let mut p = Pool::default();
        p.op(0, &[4, 3000, 0, 0, 0, lo(price), hi(price)]).unwrap();
        p.op(1, &[0, 1, pack_tick(-443636), pack_tick(443636), 1000, 0, u64::MAX, u64::MAX]).unwrap();
        assert_eq!(p.op(4, &[1 << 62, 0, 0, zero_for_one, base_input]), Err(PARTIAL_FILL), "{zero_for_one} {base_input}");
        // With a limit of one's own, stopping there is what was asked.
        let end = if zero_for_one == 1 { tick_math::MIN_SQRT_PRICE_X64 + 1 } else { tick_math::MAX_SQRT_PRICE_X64 - 1 };
        p.op(4, &[1 << 62, lo(end), hi(end), zero_for_one, base_input]).unwrap();
    }
}

/// A trap inside the library (here: a tick count no pool can have) must not read as success.
#[test]
fn a_trap_is_not_success() {
    let mut p = pool(3000, 0, 0, 0);
    p.words[P_TICKS] = u64::MAX;
    assert_eq!(p.op(4, &[1000, 0, 0, 1, 1]), Err(0));
}
