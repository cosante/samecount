// Random cases for the differential test, in the layout of probe/shared/eval.blood. Seeded, so a failure
// can be run again. Most values are ordinary; a share sits at the edges so both sides must refuse alike.
export const IN = 224, OUT = 40;
const M64 = (1n << 64n) - 1n;

export function rng(seed) {
  let s = BigInt(seed);
  const next = () => { // splitmix64
    s = (s + 0x9e3779b97f4a7c15n) & M64;
    let z = s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
    return z ^ (z >> 31n);
  };
  const n = (k) => Number(next() % BigInt(k));
  const chance = (percent) => n(100) < percent;
  const between = (lo, hi) => BigInt(lo) + next() % (BigInt(hi) - BigInt(lo) + 1n);
  // Every order of magnitude about as often as any other.
  const mag = (maxBits) => next() % (1n << BigInt(1 + n(maxBits)));
  const signed = (maxBits) => (chance(50) ? -mag(maxBits) : mag(maxBits));
  const pick = (list) => list[n(list.length)];
  return { next, n, chance, between, mag, signed, pick };
}

const I64 = [-(1n << 63n), -(1n << 63n) + 1n, -1n, 0n, 1n, (1n << 63n) - 1n];
const U64 = [0n, 1n, M64, 1n << 63n, (1n << 32n) - 1n, 1n << 32n];

export function marginCase(r) {
  const wild = r.chance(6);
  const w = [];
  const push = (...v) => w.push(...v.map((x) => BigInt.asUintN(64, BigInt(x))));
  const maybe = (ordinary, edges) => (wild && r.chance(8) ? r.pick(edges) : ordinary);
  const price = () => maybe(r.chance(1) ? r.pick([0n, -1n]) : r.between(1, 1n << BigInt(8 + r.n(30))), I64);
  const oracle = () => {
    const p = price();
    const near = () => (r.chance(3) ? p * r.between(0, 12) / 2n : p + p * r.between(-30, 30) / 1000n);
    push(p, maybe(p > 0n ? p * r.between(0, r.chance(5) ? 1200 : 15) / 1000n : 1n, U64),
      maybe(r.chance(8) ? r.between(0, 1000) : r.between(0, 40), I64), r.chance(96) ? 1 : 0, near(), near(), r.chance(20) ? 1 : 0);
  };
  push(1, r.n(3), r.chance(35) ? 1 : 0, r.chance(50) ? 0 : maybe(r.between(1, 1000), U64.slice(0, 2)), r.chance(70) ? 0 : r.between(100, 20000));
  if (r.chance(85)) push(10, 120, 20000, 5);
  else push(r.between(0, 100), r.between(0, 300), r.between(0, 200000), r.between(0, 20));
  for (let i = 0; i < 3; i++) {
    const decimals = i === 0 ? 6 : maybe(r.pick([6, 6, 8, 9, 9, 0, 12]), [19, 20, 18]);
    const maw = r.between(0, 10000), mlw = r.between(10000, 20000);
    push(decimals, maybe(r.between(0, maw), U64.slice(0, 2)), maw, mlw + r.between(0, 5000), mlw,
      r.chance(50) ? 0 : maybe(r.mag(17), [1000000n, (1n << 32n) - 1n]), r.chance(70) ? 0 : r.mag(52), maybe(r.mag(56), U64),
      maybe(r.between(10000000000, 30000000000), U64), maybe(r.between(10000000000, 30000000000), U64), r.n(5));
    oracle();
    push(i);
  }
  for (let i = 0; i < 4; i++) {
    const mrm = r.between(1, 4000), mri = mrm + r.between(0, 6000);
    push(r.chance(5) ? 1 : 0, price(), r.n(6), mri, mrm, r.chance(50) ? 0 : maybe(r.mag(17), [(1n << 32n) - 1n]),
      r.between(0, 10000), r.between(0, 10000), r.chance(50) ? 0 : r.mag(17), r.chance(60) ? 0 : r.mag(44),
      maybe(r.signed(48), I64), maybe(r.signed(40), I64), maybe(r.signed(40), I64), r.between(0, 100000), r.between(0, 100000), 1,
      r.chance(90) ? 0 : r.between(-128, 127), r.chance(90) ? 0 : r.between(-128, 127));
    oracle();
    push(0);
  }
  for (let i = 0; i < 3; i++) {
    if (r.chance(30)) { push(0, 0, 0, 0, 0); continue; }
    const orders = r.chance(60);
    push(maybe(r.mag(50), U64), r.chance(35) ? 1 : 0,
      orders ? maybe(r.chance(2) ? -r.mag(30) : r.mag(46), I64) : 0, orders ? maybe(r.chance(2) ? r.mag(30) : -r.mag(46), I64) : 0,
      orders ? (r.chance(2) ? r.between(0, 255) : r.between(0, 32)) : 0);
  }
  for (let i = 0; i < 4; i++) {
    if (r.chance(35)) { push(0, 0, 0, 0, 0, 0, 0); continue; }
    const orders = r.chance(50);
    push(r.chance(15) ? 0 : maybe(r.signed(46), I64), maybe(r.signed(46), I64), maybe(r.signed(40), I64),
      orders ? maybe(r.mag(44), I64) : 0, orders ? maybe(-r.mag(44), I64) : 0, orders ? r.between(0, 32) : 0,
      r.chance(70) ? 0 : r.between(0, 20000));
  }
  return pad(w);
}

function pad(w) {
  while (w.length < IN) w.push(0n);
  if (w.length !== IN) throw new Error(`record of ${w.length} words`);
  return w;
}

export function otherCase(r, op) {
  const w = [BigInt(op)];
  const push = (...v) => w.push(...v.map((x) => BigInt.asUintN(64, BigInt(x))));
  const i128 = (v) => push(BigInt.asUintN(128, v) >> 64n, BigInt.asUintN(128, v));
  const big = () => (r.chance(10) ? r.signed(127) : r.signed(60));
  const i64 = () => (r.chance(8) ? r.pick(I64) : r.signed(48));
  const u64 = () => (r.chance(8) ? r.pick(U64) : r.mag(48));
  const u32 = () => (r.chance(8) ? r.pick([0n, 1n, (1n << 32n) - 1n]) : r.mag(22));
  const price = () => (r.chance(5) ? r.pick([0n, -1n, 1n, ...I64]) : r.mag(38) + 1n);
  if (op === 2) {
    i128(r.chance(5) ? big() : r.signed(40));
    const long = r.mag(r.chance(5) ? 120 : 56), short = -r.mag(r.chance(5) ? 120 : 56);
    i128(r.chance(70) ? long + short : big()); i128(long); i128(short);
    i128(r.signed(r.chance(5) ? 127 : 52));
    i128(r.mag(r.chance(5) ? 126 : 50)); i128(r.mag(r.chance(5) ? 126 : 40)); i128(r.mag(r.chance(5) ? 126 : 30));
    push(i64());
  } else if (op === 3) {
    const twap = price();
    push(r.chance(5) ? r.mag(63) : twap > 0n ? twap + twap * r.between(-200, 200) / 1000n : r.mag(30), twap, r.pick([0n, 1n, 3600n, 7200n, 86400n, 100000n]), r.n(6));
    i128(r.signed(r.chance(5) ? 127 : 62)); push(i64(), i64()); i128(big()); i128(big());
  } else if (op === 4) {
    const which = r.n(7);
    push(which);
    if (which === 0) { i128(r.mag(r.chance(5) ? 126 : 48)); push(u32(), u32(), u32(), price(), price()); }
    if (which === 1) { i128(r.mag(r.chance(5) ? 126 : 48)); push(u64(), u32(), u32(), price(), price(), u32()); }
    if (which === 2) { i128(r.mag(r.chance(5) ? 126 : 48)); const last = r.mag(30); push(r.chance(3) ? r.mag(20) : last + r.mag(20), last, r.between(0, 20000), r.chance(5) ? 0 : r.mag(12), r.mag(44)); }
    if (which === 3) { const last = r.mag(30); push(u32(), u32(), last, r.chance(3) ? r.mag(20) : last + r.mag(r.chance(5) ? 40 : 14)); }
    if (which === 4) push(u64(), r.chance(5) ? 0n : u64());
    if (which === 5) { i128(big()); i128(r.chance(5) ? 0n : big()); i128(r.chance(5) ? 0n : big()); }
    if (which === 6) push(u32(), u32());
  } else if (op === 5) {
    push(r.between(0, 100), r.between(0, 300), r.chance(5) ? u64() : r.between(0, 200000), r.between(0, 20));
    const p = price();
    push(p, r.chance(5) ? u64() : r.mag(30), r.chance(5) ? i64() : r.between(0, 400), r.n(2), price(), price(), r.n(2));
    push(r.pick([1n, 2n, 10n, 50n]), r.chance(70) ? 0 : r.between(-128, 127), r.chance(70) ? 0 : r.between(-128, 127));
    const q = price();
    push(q, r.chance(10) ? price() : q + q * r.between(-600, 600) / 1000n, r.chance(5) ? r.signed(62) : r.between(0, 1000000));
  } else {
    i128(r.mag(r.chance(5) ? 126 : 60)); push(u32(), r.chance(8) ? u32() : r.between(0, 40000), r.n(2), r.n(2));
  }
  return pad(w);
}

export function bytes(records) {
  const b = Buffer.alloc(records.length * IN * 8);
  records.forEach((rec, i) => rec.forEach((v, j) => b.writeBigUInt64LE(v, (i * IN + j) * 8)));
  return b;
}
