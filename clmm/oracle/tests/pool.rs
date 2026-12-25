//! Whole pools: the same random sequence of actions on Raydium's pool and ours, every number of
//! both states compared after every action.

use clmm_oracle::blood::{self, hi, lo, pack_tick, Pool};
use clmm_oracle::ray::{Config, Ray};
use clmm_oracle::rng::Rng;
use raydium_clmm::libraries::tick_math;

fn env(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

#[derive(Default, Debug)]
struct Count {
    open: u64,
    increase: u64,
    decrease: u64,
    swap: u64,
    refused: u64,
    ticks_crossed: u64,
    most_in_one_swap: u64,
    /// Refusals by the number Blood gave (core/fault.blood).
    codes: std::collections::BTreeMap<u64, u64>,
}

fn sequence(seed: u64, actions: u64, count: &mut Count) {
    let mut r = Rng(seed);
    let spacing: u16 = r.pick(&[1, 10, 60, 60, 200]);
    // Ticks whose arrays Raydium's default bitmap covers.
    let bound = (30_000 * spacing as i32).min(tick_math::MAX_TICK);
    let protocol_rate = r.pick(&[0, 120_000, 500_000, 1_000_000]);
    let config = Config {
        spacing,
        fee_rate: r.pick(&[0, 1, 100, 500, 3_000, 10_000, 100_000, 999_999]),
        protocol_rate,
        fund_rate: r.pick(&[0, 40_000, 500_000]).min(1_000_000 - protocol_rate),
        fee_on: r.below(3) as u8,
    };
    let start = match r.below(4) {
        0 => 0,
        1 if bound == tick_math::MAX_TICK => r.pick(&[tick_math::MIN_TICK + 5, tick_math::MAX_TICK - 5]),
        _ => (r.below(2 * bound as u64 + 1) as i32 - bound) / 2,
    };
    let price = tick_math::get_sqrt_price_at_tick(start).unwrap() + if r.flag() { r.below(1000) as u128 } else { 0 };
    let mut ray = Ray::create(config, price).expect("create");
    let mut pool = Pool::default();
    pool.op(0, &[spacing as u64, config.fee_rate as u64, config.protocol_rate as u64, config.fund_rate as u64, config.fee_on as u64, lo(price), hi(price)])
        .expect("create");
    // One sequence in two keeps its liquidity in a narrow scale, so that swaps move the price far.
    let scale = r.pick(&[30u32, 45, 64, 100]);
    let around = |r: &mut Rng, tick: i32| -> i32 {
        let s = spacing as i32;
        let step = r.pick(&[3, 10, 70, 400]);
        let raw = tick + (r.below(2 * step as u64 + 1) as i32 - step) * s;
        let aligned = raw.clamp(-bound, bound) / s * s;
        if r.below(40) == 0 { raw } else { aligned }
    };
    let mut history = Vec::new();
    // One pool in two starts with liquidity across the whole range, so that swaps can go far.
    if r.flag() {
        let s = spacing as i32;
        let (a, b) = (-(bound / s) * s, (bound / s) * s);
        let l = r.wide(scale.min(50)).max(1);
        history.push(format!("open(23, {a}, {b}, {l}, MAX, MAX)"));
        let theirs = ray.open(23, a, b, l, u64::MAX, u64::MAX);
        let ours = pool.op(1, &[23, 1, pack_tick(a), pack_tick(b), lo(l), hi(l), u64::MAX, u64::MAX]).map(|x| (x[0], x[1]));
        same(theirs, ours, &history, seed, count);
    }
    for _ in 0..actions {
        let mut slot = r.below(24) as usize;
        let cap = |r: &mut Rng| if r.below(6) == 0 { r.amount() } else { u64::MAX };
        let tick = ray.current_tick();
        match r.below(10) {
            0..=2 => {
                if ray.position_liquidity(slot) != 0 && r.below(8) != 0 {
                    slot = (0..24).find(|&i| ray.position_liquidity(i) == 0).unwrap_or(slot);
                }
                let (mut a, mut b) = (around(&mut r, tick), around(&mut r, tick));
                if a > b && r.below(30) != 0 {
                    std::mem::swap(&mut a, &mut b);
                }
                if a == b {
                    b += spacing as i32;
                }
                let l = r.wide(scale).max(r.below(20).min(1) as u128);
                let (m0, m1) = (cap(&mut r), cap(&mut r));
                history.push(format!("open({slot}, {a}, {b}, {l}, {m0}, {m1})"));
                let theirs = ray.open(slot, a, b, l, m0, m1);
                let ours = pool.op(1, &[slot as u64, 1, pack_tick(a), pack_tick(b), lo(l), hi(l), m0, m1]).map(|x| (x[0], x[1]));
                if same(theirs, ours, &history, seed, count) {
                    count.open += 1;
                } else {
                    count.refused += 1;
                }
            }
            3 => {
                if ray.position_liquidity(slot) == 0 {
                    continue;
                }
                let l = r.wide(scale);
                let (m0, m1) = (cap(&mut r), cap(&mut r));
                history.push(format!("increase({slot}, {l}, {m0}, {m1})"));
                let theirs = ray.increase(slot, l, m0, m1);
                let ours = pool.op(2, &[slot as u64, lo(l), hi(l), m0, m1]).map(|x| (x[0], x[1]));
                if same(theirs, ours, &history, seed, count) {
                    count.increase += 1;
                } else {
                    count.refused += 1;
                }
            }
            4 => {
                if ray.position_liquidity(slot) == 0 {
                    continue;
                }
                let held = ray.position_liquidity(slot);
                let l = match r.below(5) {
                    0 => 0,
                    1 => held,
                    2 => held + 1,
                    _ => r.wide(100) % held,
                };
                let m = if r.below(10) == 0 { r.amount() } else { 0 };
                history.push(format!("decrease({slot}, {l}, {m})"));
                let theirs = ray.decrease(slot, l, m, m);
                let ours = pool.op(3, &[slot as u64, lo(l), hi(l), m, m]).map(|x| [x[0], x[1], x[2], x[3]]);
                if same(theirs, ours, &history, seed, count) {
                    count.decrease += 1;
                } else {
                    count.refused += 1;
                }
            }
            _ => {
                let amount = match r.below(4) {
                    0 => r.amount(),
                    1 => r.below(10),
                    _ => r.wide(scale.min(62)) as u64,
                };
                let zero_for_one = r.flag();
                let base = r.below(3) != 0;
                let limit = if r.below(3) == 0 {
                    let mut t = around(&mut r, tick);
                    // Mostly on the side the swap goes to.
                    if (t > tick) == zero_for_one && r.below(8) != 0 {
                        t = 2 * tick - t;
                    }
                    let t = t.clamp(tick_math::MIN_TICK, tick_math::MAX_TICK);
                    tick_math::get_sqrt_price_at_tick(t).unwrap() + r.below(3) as u128
                } else {
                    0
                };
                history.push(format!("swap({amount}, {limit}, {zero_for_one}, {base})"));
                let theirs = ray.swap(amount, limit, zero_for_one, base);
                let ours = pool.op(4, &[amount, lo(limit), hi(limit), zero_for_one as u64, base as u64]).map(|x| clmm_oracle::ray::Swapped {
                    amount_0: x[0],
                    amount_1: x[1],
                    fee: x[2],
                    price: x[3] as u128 | ((x[4] as u128) << 64),
                    liquidity: x[5] as u128 | ((x[6] as u128) << 64),
                    tick: blood::unpack_tick(x[7]),
                });
                if same(theirs, ours, &history, seed, count) {
                    count.swap += 1;
                    let now = ray.current_tick();
                    let crossed = (0..pool.words[blood::P_TICKS] as usize)
                        .map(|i| blood::unpack_tick(pool.words[blood::TICKS_AT + i * blood::TICK_WORDS]))
                        .filter(|&t| if zero_for_one { t > now && t <= tick } else { t > tick && t <= now })
                        .count() as u64;
                    count.ticks_crossed += crossed;
                    count.most_in_one_swap = count.most_in_one_swap.max(crossed);
                } else {
                    count.refused += 1;
                }
            }
        }
        ray.assert_same(&pool, &format!("seed {seed}, {config:?}, start {price}, after {history:#?}"));
    }
}

/// Equal answers (true), or both refuse (false).
fn same<T: PartialEq + std::fmt::Debug>(theirs: Option<T>, ours: Result<T, u64>, history: &[String], seed: u64, count: &mut Count) -> bool {
    match (theirs, ours) {
        (Some(a), Ok(b)) => {
            assert_eq!(a, b, "seed {seed}: {history:#?}");
            true
        }
        (None, Err(code)) => {
            *count.codes.entry(code).or_default() += 1;
            false
        }
        (a, b) => panic!("one refuses and the other does not: Raydium {a:?}, Blood {b:?}; seed {seed}: {history:#?}"),
    }
}

#[test]
fn sequences_of_actions() {
    let (from, sequences, actions) = (env("CLMM_SEED", 1), env("CLMM_SEQUENCES", 20_000), env("CLMM_ACTIONS", 120));
    let mut count = Count::default();
    for seed in from..from + sequences {
        sequence(seed, actions, &mut count);
    }
    println!("{sequences} pools, up to {actions} actions each, state compared after every action: {count:?}");
}

/// Every slot taken and every tick of the list used (32 positions, 64 ticks): the random sequences
/// above use 24 slots and never fill it. Swaps cross half of them each way, then everyone leaves.
#[test]
fn a_full_pool() {
    let config = Config { spacing: 10, fee_rate: 3_000, protocol_rate: 120_000, fund_rate: 40_000, fee_on: 0 };
    let price = tick_math::get_sqrt_price_at_tick(0).unwrap();
    let mut ray = Ray::create(config, price).expect("create");
    let mut pool = Pool::default();
    pool.op(0, &[10, 3_000, 120_000, 40_000, 0, lo(price), hi(price)]).expect("create");
    let l = 1_000_000_000u128;
    // Opened from the middle outwards and to alternate sides, so that ticks are inserted anywhere.
    for slot in 0..32usize {
        let k = (slot as i32 / 2 + 1) * 10;
        let (a, b) = if slot % 2 == 0 { (-k, k + 5 * 320) } else { (-k - 5 * 320, k) };
        let theirs = ray.open(slot, a, b, l, u64::MAX, u64::MAX).expect("Raydium opens");
        let ours = pool.op(1, &[slot as u64, 1, pack_tick(a), pack_tick(b), lo(l), hi(l), u64::MAX, u64::MAX]).expect("we open");
        assert_eq!(theirs, (ours[0], ours[1]));
    }
    assert_eq!(pool.words[blood::P_TICKS], 64);
    ray.assert_same(&pool, "full");
    for (tick, zero_for_one) in [(-1_700, true), (1_700, false), (-5, true)] {
        let limit = tick_math::get_sqrt_price_at_tick(tick).unwrap();
        let theirs = ray.swap(1 << 50, limit, zero_for_one, true).expect("Raydium swaps");
        let x = pool.op(4, &[1 << 50, lo(limit), hi(limit), zero_for_one as u64, 1]).expect("we swap");
        assert_eq!((theirs.amount_0, theirs.amount_1, theirs.fee), (x[0], x[1], x[2]));
        ray.assert_same(&pool, "swap over a full list");
    }
    for slot in 0..32usize {
        let theirs = ray.decrease(slot, l, 0, 0).expect("Raydium removes");
        let ours = pool.op(3, &[slot as u64, lo(l), hi(l), 0, 0]).expect("we remove");
        assert_eq!(theirs, [ours[0], ours[1], ours[2], ours[3]]);
        ray.assert_same(&pool, "leaving a full pool");
    }
    assert_eq!(pool.words[blood::P_TICKS], 0);
}
