//! Writes out/vectors.json: sequences of actions, each with Raydium's answer (checked equal to the
//! native Blood build) and a hash of the pool's words after it. sbf/test.mjs and stylus/test.mjs
//! replay them on their chains and must reach the same words.

use std::fmt::Write;

use clmm_oracle::blood::{self, hi, lo, pack_tick, Pool};
use clmm_oracle::ray::{Config, Ray};
use clmm_oracle::rng::Rng;
use raydium_clmm::libraries::tick_math;

const SPACING: i32 = 60;

/// FNV-1a over the words, the four owner words of every position left out: on a chain the owner is
/// a real address.
fn hash(words: &[u64]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    for (i, w) in words.iter().enumerate() {
        if i >= blood::POSITIONS_AT && (i - blood::POSITIONS_AT) % blood::POSITION_WORDS < 4 {
            continue;
        }
        for b in w.to_le_bytes() {
            h = (h ^ b as u64).wrapping_mul(0x100_0000_01b3);
        }
    }
    h
}

fn crossed(words: &[u64], from: i32, to: i32) -> usize {
    (0..words[blood::P_TICKS] as usize)
        .map(|i| blood::unpack_tick(words[blood::TICKS_AT + i * blood::TICK_WORDS]))
        .filter(|&t| if to < from { t > to && t <= from } else { t > from && t <= to })
        .count()
}

/// 24 positions one after another, then swaps over 1, 2, 4, 8, 16 and 24 of their edges.
fn ladder() -> String {
    let config = Config { spacing: SPACING as u16, fee_rate: 2500, protocol_rate: 120_000, fund_rate: 40_000, fee_on: 0 };
    let price = tick_math::get_sqrt_price_at_tick(0).unwrap();
    let mut ray = Ray::create(config, price).unwrap();
    let mut pool = Pool::default();
    pool.op(0, &[SPACING as u64, 2500, 120_000, 40_000, 0, lo(price), hi(price)]).unwrap();
    let mut json = format!(",{{\"spacing\":{SPACING},\"fee\":2500,\"protocol\":120000,\"fund\":40000,\"feeOn\":0,\"price\":\"{price}\",\"start\":\"{}\",\"actions\":[", hash(&pool.words));
    let size = 1_000_000_000_000u128;
    let record = |kind: u64, slot: usize, lower: u64, upper: u64, size: u128, amount: u64, b0: u64, flags: u64, out: &[u64], ticks: usize, h: u64| {
        format!("{{\"kind\":{kind},\"slot\":{slot},\"lower\":{lower},\"upper\":{upper},\"size\":\"{size}\",\"amount\":\"{amount}\",\"b0\":\"{b0}\",\"b1\":\"{}\",\"flags\":{flags},\"code\":0,\"out\":[{}],\"ticks\":{ticks},\"hash\":\"{h}\"}}", u64::MAX, out.iter().map(|v| format!("\"{v}\"")).collect::<Vec<_>>().join(","))
    };
    let mut actions = Vec::new();
    for slot in 0..24usize {
        let (lower, upper) = ((slot as i32 - 12) * SPACING, (slot as i32 - 11) * SPACING);
        let t = ray.open(slot, lower, upper, size, u64::MAX, u64::MAX).unwrap();
        let o = pool.op(1, &[slot as u64, 1, pack_tick(lower), pack_tick(upper), lo(size), hi(size), u64::MAX, u64::MAX]).unwrap();
        assert_eq!((o[0], o[1]), t);
        actions.push(record(1, slot, pack_tick(lower), pack_tick(upper), size, 0, u64::MAX, 0, &[t.0, t.1], 0, hash(&pool.words)));
    }
    dump_raydium(&ray);
    // Swap to the price of a tick: down then up again, further each time.
    for edges in [1i32, 2, 4, 8, 11] {
        for zero_for_one in [true, false] {
            let to = if zero_for_one { -edges * SPACING - 30 } else { 30 };
            let limit = tick_math::get_sqrt_price_at_tick(to).unwrap();
            let from = ray.current_tick();
            // Exact input larger than needed: the price limit ends the swap.
            let amount = 1u64 << 50;
            let t = ray.swap(amount, limit, zero_for_one, true).unwrap();
            let o = pool.op(4, &[amount, lo(limit), hi(limit), zero_for_one as u64, 1]).unwrap();
            assert_eq!((o[0], o[1]), (t.amount_0, t.amount_1));
            ray.assert_same(&pool, "ladder");
            let ticks = crossed(&pool.words, from, ray.current_tick());
            let flags = zero_for_one as u64 | 2;
            let entry = record(4, 0, 0, 0, limit, amount, 0, flags, &[t.amount_0, t.amount_1], ticks, hash(&pool.words));
            actions.push(entry);
        }
    }
    json.push_str(&actions.join(","));
    json.push_str("]}");
    json
}

/// out/raydium-accounts.json: the ladder pool before its swaps, for raydium.mjs.
fn dump_raydium(ray: &Ray) {
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    let (accounts, vault) = ray.accounts([101; 32], [[102; 32], [103; 32]]);
    let list = accounts.iter().map(|(name, address, data)| format!("{{\"name\":\"{name}\",\"address\":\"{}\",\"data\":\"{}\"}}", hex(address), hex(data))).collect::<Vec<_>>().join(",");
    let out = concat!(env!("CARGO_MANIFEST_DIR"), "/../out");
    std::fs::create_dir_all(out).unwrap();
    let json = format!("{{\"program\":\"{}\",\"vault\":[\"{}\",\"{}\"],\"accounts\":[{list}]}}", hex(&Ray::program_id()), vault[0], vault[1]);
    std::fs::write(format!("{out}/raydium-accounts.json"), json).unwrap();
}

#[test]
fn write_vectors() {
    let mut json = String::from("[");
    for (n, fee_on) in [0u8, 1, 2].into_iter().enumerate() {
        let mut r = Rng(1000 + n as u64);
        let config = Config { spacing: SPACING as u16, fee_rate: 2500, protocol_rate: 120_000, fund_rate: 40_000, fee_on };
        let price = tick_math::get_sqrt_price_at_tick(0).unwrap();
        let mut ray = Ray::create(config, price).unwrap();
        let mut pool = Pool::default();
        pool.op(0, &[SPACING as u64, 2500, 120_000, 40_000, fee_on as u64, lo(price), hi(price)]).unwrap();
        write!(json, "{}{{\"spacing\":{SPACING},\"fee\":2500,\"protocol\":120000,\"fund\":40000,\"feeOn\":{fee_on},\"price\":\"{price}\",\"start\":\"{}\",\"actions\":[", if n == 0 { "" } else { "," }, hash(&pool.words)).unwrap();
        for i in 0..160 {
            let tick = ray.current_tick();
            let slot = if i < 12 { i } else { r.below(12) as usize };
            let kind = if i < 12 { 0 } else { r.below(10) };
            let held = ray.position_liquidity(slot);
            // (kind, slot, lower, upper, a u128, two bounds, flags)
            let (kind, slot, lower, upper, size, b0, b1, flags) = if i >= 12 && i % 16 == 0 {
                // Something the maths must refuse, with the same number on every build.
                match (i / 16) % 4 {
                    0 => (3, slot, 0, 0, held + 1, 0, 0, 0),
                    1 => (1, 0, -60, 60, 1_000_000, u64::MAX, u64::MAX, 0),
                    2 => (1, 30, -61, 60, 1_000_000, u64::MAX, u64::MAX, 0),
                    _ => (4, 0, 0, 0, 0, 0, 0, 3),
                }
            } else if kind < 2 && held == 0 {
                let width = if i < 3 { 100 } else { 1 + r.below(12) as i32 };
                let centre = tick / SPACING + r.below(17) as i32 - 8;
                let size = 1_000_000_000u128 + r.below(1_000_000_000_000) as u128;
                (1u64, slot, (centre - width) * SPACING, (centre + width) * SPACING, size, u64::MAX, u64::MAX, 0u64)
            } else if kind == 2 && held != 0 {
                (2, slot, 0, 0, r.below(1_000_000_000) as u128 + 1, u64::MAX, u64::MAX, 0)
            } else if kind == 3 && held != 0 {
                let take = match r.below(4) {
                    0 => 0,
                    1 => held,
                    _ => r.below(held.min(u64::MAX as u128) as u64) as u128,
                };
                (3, slot, 0, 0, take, 0, 0, 0)
            } else {
                let zero_for_one = r.flag();
                let base = r.below(4) != 0;
                let top = r.pick(&[1_000u64, 10_000_000, 2_000_000_000, 40_000_000_000]);
                let amount = 1 + r.below(top);
                // A bound that any result meets: at least nothing out, at most everything in.
                let bound = if base { 0 } else { u64::MAX };
                (4, amount as usize, 0, 0, 0, bound, 0, zero_for_one as u64 | ((base as u64) << 1))
            };
            let (op_args, theirs): (Vec<u64>, Option<Vec<u64>>) = match kind {
                1 => (
                    vec![slot as u64, 1, pack_tick(lower), pack_tick(upper), lo(size), hi(size), b0, b1],
                    ray.open(slot, lower, upper, size, b0, b1).map(|x| vec![x.0, x.1]),
                ),
                2 => (vec![slot as u64, lo(size), hi(size), b0, b1], ray.increase(slot, size, b0, b1).map(|x| vec![x.0, x.1])),
                3 => (vec![slot as u64, lo(size), hi(size), b0, b1], ray.decrease(slot, size, b0, b1).map(|x| x.to_vec())),
                _ => (
                    vec![slot as u64, 0, 0, flags & 1, flags >> 1],
                    ray.swap(slot as u64, 0, flags & 1 != 0, flags & 2 != 0).map(|s| vec![s.amount_0, s.amount_1]),
                ),
            };
            let op = [0, 1, 2, 3, 4][kind as usize];
            let ours = pool.op(op, &op_args);
            assert_eq!(theirs.is_some(), ours.is_ok(), "action {i}");
            if let (Some(t), Ok(o)) = (&theirs, &ours) {
                assert_eq!(&o[..t.len()], &t[..], "action {i}");
            }
            ray.assert_same(&pool, "vectors");
            let ticks = if kind == 4 { crossed(&pool.words, tick, ray.current_tick()) } else { 0 };
            write!(
                json,
                "{}{{\"kind\":{kind},\"slot\":{},\"lower\":{},\"upper\":{},\"size\":\"{size}\",\"amount\":\"{}\",\"b0\":\"{b0}\",\"b1\":\"{b1}\",\"flags\":{flags},\"code\":{},\"out\":[{}],\"ticks\":{ticks},\"hash\":\"{}\"}}",
                if i == 0 { "" } else { "," },
                if kind == 4 { 0 } else { slot },
                pack_tick(lower),
                pack_tick(upper),
                if kind == 4 { slot } else { 0 },
                ours.as_ref().err().copied().unwrap_or(0),
                theirs.unwrap_or_default().iter().map(|v| format!("\"{v}\"")).collect::<Vec<_>>().join(","),
                hash(&pool.words),
            )
            .unwrap();
        }
        json.push_str("]}");
    }
    json.push_str(&ladder());
    json.push(']');
    let out = concat!(env!("CARGO_MANIFEST_DIR"), "/../out");
    std::fs::create_dir_all(out).unwrap();
    std::fs::write(format!("{out}/vectors.json"), json).unwrap();
}
