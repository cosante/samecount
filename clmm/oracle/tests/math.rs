//! Every function of the math, Raydium's and ours, on the same inputs: equal answers, or both refuse.

use clmm_oracle::blood::{self, hi, lo, pack_tick};
use clmm_oracle::ray::refuse;
use clmm_oracle::rng::Rng;
use raydium_clmm::libraries::{liquidity_math, sqrt_price_math, swap_math, tick_math};

const MIN: u128 = tick_math::MIN_SQRT_PRICE_X64;
const MAX: u128 = tick_math::MAX_SQRT_PRICE_X64;

fn cases(default: u64) -> u64 {
    std::env::var("CLMM_CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

fn seed() -> u64 {
    std::env::var("CLMM_SEED").ok().and_then(|v| v.parse().ok()).unwrap_or(1)
}

fn u(x: [u64; 8], at: usize) -> u128 {
    x[at] as u128 | ((x[at + 1] as u128) << 64)
}

fn tick(r: &mut Rng) -> i32 {
    match r.below(8) {
        0 => r.pick(&[-443636, -443635, -1, 0, 1, 443635, 443636]),
        1 => r.below(200) as i32 - 100,
        _ => r.below(887_273) as i32 - 443_636,
    }
}

/// A price: on a tick, beside one, anywhere, or outside the range.
fn price(r: &mut Rng) -> u128 {
    let at = tick_math::get_sqrt_price_at_tick(tick(r)).unwrap();
    match r.below(10) {
        0..=2 => at,
        3 => at + 1,
        4 => at - 1,
        5 => r.wide(128),
        6 => r.pick(&[0, 1, MIN - 1, MIN, MIN + 1, MAX - 1, MAX, MAX + 1]),
        _ => MIN + r.wide(96) % (MAX - MIN),
    }
}

/// A second price, often near the first, as a swap step's target is.
fn near(r: &mut Rng, p: u128) -> u128 {
    match r.below(6) {
        0 => p,
        1 => p.saturating_add(r.below(5) as u128),
        2 => p.saturating_sub(r.below(5) as u128),
        3 => p.saturating_add(r.wide(80)),
        4 => p.saturating_sub(r.wide(80)),
        _ => price(r),
    }
}

#[derive(Default)]
struct Tally {
    equal: u64,
    refused: u64,
}

impl Tally {
    fn check<T: PartialEq + std::fmt::Debug>(&mut self, theirs: Option<T>, ours: Result<T, u64>, what: impl Fn() -> String) {
        match (theirs, ours) {
            (Some(a), Ok(b)) => {
                assert_eq!(a, b, "{}", what());
                self.equal += 1;
            }
            (None, Err(_)) => self.refused += 1,
            (a, b) => panic!("one refuses and the other does not: Raydium {a:?}, Blood {b:?}: {}", what()),
        }
    }
}

#[test]
fn every_tick_and_back() {
    let mut t = Tally::default();
    for tick in tick_math::MIN_TICK - 2..=tick_math::MAX_TICK + 2 {
        let theirs = refuse(|| tick_math::get_sqrt_price_at_tick(tick).ok());
        t.check(theirs, blood::math(0, &[pack_tick(tick)]).map(|x| u(x, 0)), || format!("price at tick {tick}"));
        let Some(p) = theirs else { continue };
        for p in [p - 1, p, p + 1] {
            let theirs = refuse(|| tick_math::get_tick_at_sqrt_price(p).ok());
            t.check(theirs, blood::math(1, &[lo(p), hi(p)]).map(|x| blood::unpack_tick(x[0])), || format!("tick at {p}"));
        }
    }
    println!("ticks: {} equal answers, {} refused by both", t.equal, t.refused);
}

fn run(name: &str, n: u64, mut case: impl FnMut(&mut Rng, &mut Tally)) {
    let mut r = Rng(seed().wrapping_mul(0x1000_0001).wrapping_add(name.len() as u64 * 7919 + name.as_bytes()[0] as u64));
    let mut t = Tally::default();
    for _ in 0..n {
        case(&mut r, &mut t);
    }
    println!("{name}: {n} cases, {} equal answers, {} refused by both", t.equal, t.refused);
}

#[test]
fn tick_at_any_price() {
    run("tick_at_sqrt_price", cases(1_000_000), |r, t| {
        let p = price(r);
        let theirs = refuse(|| tick_math::get_tick_at_sqrt_price(p).ok());
        t.check(theirs, blood::math(1, &[lo(p), hi(p)]).map(|x| blood::unpack_tick(x[0])), || format!("tick at {p}"));
    });
}

#[test]
fn swap_steps() {
    run("compute_swap", cases(2_000_000), |r, t| {
        let current = price(r);
        let target = near(r, current);
        let liquidity = if r.below(8) == 0 { 0 } else { r.wide(128) >> r.below(64) };
        let remaining = r.amount();
        let fee = match r.below(4) {
            0 => r.pick(&[0, 1, 100, 500, 3000, 10_000, 999_999, 1_000_000]),
            _ => r.below(100_000) as u32,
        };
        let base = r.flag();
        let fee_on_input = r.flag();
        // Mostly the direction the two prices imply, sometimes the wrong one.
        let zero_for_one = (target <= current) != (r.below(16) == 0);
        let theirs = refuse(|| {
            // A fee of the whole amount or more cannot be configured (create_amm_config).
            if fee >= 1_000_000 {
                return None;
            }
            swap_math::compute_swap(current, target, liquidity, remaining, fee, base, zero_for_one, fee_on_input)
                .ok()
                .map(|s| (s.sqrt_price_next_x64, s.amount_in, s.amount_out, s.fee_amount))
        });
        let ours = blood::math(2, &[lo(current), hi(current), lo(target), hi(target), lo(liquidity), hi(liquidity), remaining, fee as u64, base as u64, zero_for_one as u64, fee_on_input as u64])
            .map(|x| (u(x, 0), x[2], x[3], x[4]));
        t.check(theirs, ours, || format!("compute_swap({current}, {target}, {liquidity}, {remaining}, {fee}, {base}, {zero_for_one}, {fee_on_input})"));
    });
}

#[test]
fn token_amounts() {
    run("delta amounts", cases(600_000), |r, t| {
        let a = price(r);
        let b = near(r, a);
        let l = r.wide(128) >> r.below(64);
        let up = r.flag();
        let args = [lo(a), hi(a), lo(b), hi(b), lo(l), hi(l), up as u64];
        let what = || format!("amounts({a}, {b}, {l}, {up})");
        t.check(refuse(|| liquidity_math::get_delta_amount_0_unsigned(a, b, l, up).ok()), blood::math(3, &args).map(|x| x[0]), what);
        t.check(refuse(|| liquidity_math::get_delta_amount_1_unsigned(a, b, l, up).ok()), blood::math(4, &args).map(|x| x[0]), what);
        t.check(refuse(|| liquidity_math::get_delta_amounts_for_swap(a, b, l, up).ok()), blood::math(5, &args).map(|x| (x[0], x[1])), what);
    });
}

#[test]
fn next_prices() {
    run("next price", cases(600_000), |r, t| {
        let p = price(r);
        let l = r.wide(128) >> r.below(64);
        let amount = r.amount();
        let zero_for_one = r.flag();
        let args = [lo(p), hi(p), lo(l), hi(l), amount, zero_for_one as u64];
        let what = || format!("next_price({p}, {l}, {amount}, {zero_for_one})");
        t.check(refuse(|| sqrt_price_math::get_next_sqrt_price_from_input(p, l, amount, zero_for_one).ok()), blood::math(6, &args).map(|x| u(x, 0)), what);
        t.check(refuse(|| sqrt_price_math::get_next_sqrt_price_from_output(p, l, amount, zero_for_one).ok()), blood::math(7, &args).map(|x| u(x, 0)), what);
    });
}

#[test]
fn liquidity_for_amounts_and_back() {
    run("liquidity", cases(500_000), |r, t| {
        let (p, a) = (price(r), price(r));
        let b = near(r, a);
        let (x, y) = (r.amount(), r.amount());
        t.check(
            refuse(|| liquidity_math::get_liquidity_from_amounts(p, a, b, x, y).ok()),
            blood::math(8, &[lo(p), hi(p), lo(a), hi(a), lo(b), hi(b), x, y]).map(|x| u(x, 0)),
            || format!("liquidity_from_amounts({p}, {a}, {b}, {x}, {y})"),
        );
        let (mut lower, mut upper) = (tick(r), tick(r));
        if lower > upper {
            std::mem::swap(&mut lower, &mut upper);
        }
        let now = match r.below(4) {
            0 => lower,
            1 => upper,
            _ => tick(r),
        };
        let p = tick_math::get_sqrt_price_at_tick(now).unwrap() + r.below(3) as u128;
        let l = r.wide(100).max(1);
        let removing = r.flag();
        let delta = if removing { -(l as i128) } else { l as i128 };
        t.check(
            refuse(|| liquidity_math::get_delta_amounts_signed(now, p, lower, upper, delta).ok()),
            blood::math(9, &[pack_tick(now), lo(p), hi(p), pack_tick(lower), pack_tick(upper), lo(l), hi(l), removing as u64]).map(|x| (x[0], x[1])),
            || format!("delta_amounts({now}, {p}, {lower}, {upper}, {delta})"),
        );
    });
}
