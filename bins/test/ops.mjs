// Random instructions, encoded once for all three builds. The seed is fixed per sequence, so a
// failure can be run again.
import { u64 } from "./solana.mjs";
import { ZERO_ID, open, clone, swap, addShape, removeRange, Refusal } from "./reference.mjs";

export function random(seed) { // splitmix64
  let state = BigInt(seed) * 0x9e3779b97f4a7c15n + 1n;
  const next = () => {
    state = BigInt.asUintN(64, state + 0x9e3779b97f4a7c15n);
    let z = state;
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
    return z ^ (z >> 31n);
  };
  const below = (n) => next() % BigInt(n);
  const pick = (list) => list[Number(below(list.length))];
  return { below, pick, chance: (percent) => below(100) < BigInt(percent) };
}

/** A pool's settings. `wide` also draws ids and settings far from the middle. */
export function settings(r) {
  const binStep = r.pick([1n, 10n, 25n, 100n, 400n]);
  const filter = r.pick([0n, 1n, 30n, 600n]);
  const params = {
    binStep, filter, decay: filter + r.pick([0n, 1n, 600n, 3600n]),
    baseFactor: r.pick([0n, 1n, 10n, 5000n, 65535n]), varControl: r.pick([0n, 1000n, 40000n, 1000000n]),
    reduction: r.pick([0n, 5000n, 10000n]), maxVa: r.pick([0n, 100000n, 350000n, 2000000n]),
  };
  // Prices stay inside 2^-32 .. 2^32: |id - ZERO_ID| * ln(1 + step) < 22.
  const reach = 220000n / binStep - 40n;
  const span = reach > 3000n ? 3000n : reach;
  const base = ZERO_ID + r.below(2n * span + 1n) - span - 16n;
  return { params, base, active: base + r.below(32) };
}

const amount = (r, huge) => {
  const size = r.below(huge ? 12 : 10);
  if (size === 0n) return r.below(3);
  if (size <= 4n) return r.below(5_000);
  if (size <= 7n) return r.below(10_000_000);
  if (size <= 9n) return r.below(10n ** 14n);
  return (1n << 63n) + r.below(1n << 62n);
};

/** The next instruction for `pool` (which it reads to draw mostly sensible ones). */
export function draw(r, pool, owners, { huge = false } = {}) {
  const who = Number(r.below(owners));
  const at = Number(pool.active - pool.base);
  const clamp = (v) => Math.max(0, Math.min(31, v));
  let lo = r.chance(70) ? clamp(at - Number(r.below(9))) : Number(r.below(32));
  let hi = r.chance(70) ? clamp(at + Number(r.below(9))) : Number(r.below(32));
  if (lo > hi && !r.chance(5)) [lo, hi] = [hi, lo];
  if (r.chance(2)) hi = 32 + Number(r.below(5));
  const kind = r.below(10);
  if (kind < 4n) {
    const shape = r.chance(2) ? 3 : Number(r.below(3));
    const x = amount(r, huge), y = amount(r, huge);
    const min = r.chance(3) ? BigInt(at + 1) : 0n, max = r.chance(3) ? BigInt(Math.max(0, at - 1)) : 31n;
    return { who, tag: 2, lo, hi, shape, x, y, min, max, data: Buffer.concat([Buffer.from([2, lo, hi, shape]), u64(x), u64(y), u64(min), u64(max)]) };
  }
  if (kind < 6n) {
    const owned = pool.owned.get(who);
    if (owned && r.chance(80)) {
      const held = owned.flatMap((s, k) => (s ? [k] : []));
      if (held.length) [lo, hi] = [held[0], held[held.length - 1]];
    }
    const bps = r.pick([10000n, 10000n, 5000n, 1n, 3333n, r.chance(10) ? 0n : 2500n, r.chance(10) ? 10001n : 9999n]);
    const minX = r.chance(3) ? 1n << 62n : 0n, minY = 0n;
    return { who, tag: 3, lo, hi, bps, minX, minY, data: Buffer.concat([Buffer.from([3, lo, hi, 0]), u64(bps), u64(minX), u64(minY)]) };
  }
  const xForY = r.chance(50);
  const inAmount = amount(r, huge);
  const minOut = r.chance(3) ? 1n << 62n : 0n;
  return { who, tag: 4, xForY, inAmount, minOut, data: Buffer.concat([Buffer.from([4, xForY ? 1 : 0]), u64(inAmount), u64(minOut)]) };
}

/** Applies `op` to the reference pool: the new pool and what the programs should report. */
export function expect(pool, op, now) {
  const next = clone(pool);
  try {
    let results;
    if (op.tag === 2) {
      const active = next.active - next.base;
      if (active < op.min || active > op.max) throw new Refusal(207);
      const t = addShape(next, op.who, next.base + BigInt(op.lo), next.base + BigInt(op.hi), BigInt(op.shape), op.x, op.y, now);
      results = [t.x, t.y];
    } else if (op.tag === 3) {
      const t = removeRange(next, op.who, next.base + BigInt(op.lo), next.base + BigInt(op.hi), op.bps);
      if (t.x < op.minX || t.y < op.minY) throw new Refusal(207);
      results = [t.x, t.y];
    } else {
      const t = swap(next, op.xForY, op.inAmount, op.minOut, now);
      results = [t.used, t.out];
    }
    return { pool: next, code: 0, results };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { pool, code: error.code, results: [0n, 0n] };
  }
}

export { open };

/** The numbers every build reports about a pool, in one order. */
export function view(pool, who) {
  const owned = pool.owned.get(who) ?? Array(32).fill(0n);
  return [pool.active, pool.vol.va, pool.vol.vr, pool.vol.ir, pool.vol.last, ...pool.bins.flatMap((b) => [b.x, b.y, b.supply]), ...owned];
}
