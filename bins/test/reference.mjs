// The pool again, in BigInt, written from the same documents as package bins and sharing no code with
// it. It is the other side of the differential test; a mistake in reading the documents would be in
// both, a mistake in the Blood arithmetic would not.
export const ZERO_ID = 8388608n;
export const WINDOW = 32;
const ONE = 1n << 64n, FEE_ONE = 1_000_000_000n, MAX_FEE = 100_000_000n, MINIMUM_SHARES = 1000n;
const U64 = (1n << 64n) - 1n;

export class Refusal extends Error {
  constructor(code) { super(`refused ${code}`); this.code = code; }
}
const refuse = (code) => { throw new Refusal(code); };
const PARAMS = 200, RANGE = 201, WINDOW_OUT = 202, SIDE = 203, SMALL = 204, OVERFLOW = 205, SHARES = 206, SLIPPAGE = 207;
const M_OVERFLOW = 210;

const up = (a, b) => (a + b - 1n) / b;
const word = (v) => (v > U64 ? refuse(M_OVERFLOW) : v);
const sum = (a, b) => (a + b > U64 ? refuse(OVERFLOW) : a + b);
const inRange = (p) => (p < 1n << 32n || p >= 1n << 96n ? refuse(RANGE) : p);

export function priceOf(step, id) {
  let e = id >= ZERO_ID ? id - ZERO_ID : ZERO_ID - id;
  let base = ((10000n + step) * ONE) / 10000n, p = ONE;
  while (e > 0n) {
    if (e & 1n) p = inRange((p * base) / ONE);
    e >>= 1n;
    if (e > 0n) base = inRange((base * base) / ONE);
  }
  if (id < ZERO_ID) p = 2n * ((1n << 127n) / p);
  return inRange(p);
}

export function open(params, base, active, now) {
  const { binStep: s, baseFactor, varControl, filter, decay, reduction, maxVa } = params;
  if (s === 0n || s > 400n || baseFactor > 65535n || varControl > 1_000_000n || maxVa > 2_000_000n) refuse(PARAMS);
  if (filter > decay || decay > 65535n || reduction > 10000n) refuse(PARAMS);
  if (base > 2n * ZERO_ID || active < base || active - base >= BigInt(WINDOW)) refuse(PARAMS);
  const ratio = ((10000n + s) * ONE) / 10000n;
  let price = priceOf(s, base);
  const bins = [];
  for (let k = 0; k < WINDOW; k++) {
    bins.push({ price, x: 0n, y: 0n, supply: 0n });
    price = (price * ratio) / ONE;
  }
  priceOf(s, base + BigInt(WINDOW - 1));
  return { params, base, active, vol: { va: 0n, vr: 0n, ir: active, last: now }, bins, owned: new Map() };
}

export const clone = (p) => ({
  ...p, vol: { ...p.vol }, bins: p.bins.map((b) => ({ ...b })), owned: new Map([...p.owned].map(([k, v]) => [k, [...v]])),
});

const index = (p, id) => (id < p.base || id - p.base >= BigInt(WINDOW) ? refuse(WINDOW_OUT) : Number(id - p.base));

function refresh(v, params, active, now) {
  const elapsed = now > v.last ? now - v.last : 0n;
  if (elapsed >= params.filter) {
    v.ir = active;
    v.vr = elapsed < params.decay ? (v.va * params.reduction) / 10000n : 0n;
  }
  if (now > v.last) v.last = now;
}

function accumulate(v, params, id) {
  const va = v.vr + (id > v.ir ? id - v.ir : v.ir - id) * 10000n;
  v.va = va > params.maxVa ? params.maxVa : va;
}

export function totalRate(params, va) {
  let variable = 0n;
  if (params.varControl !== 0n) {
    variable = up((va * params.binStep) ** 2n * params.varControl, 100_000_000_000n);
    if (variable > MAX_FEE) variable = MAX_FEE;
  }
  const rate = params.baseFactor * params.binStep * 10n + variable;
  return rate > MAX_FEE ? MAX_FEE : rate;
}

const onTop = (amount, rate) => up(amount * rate, FEE_ONE - rate);

function swapBin(bin, amount, rate, xForY) {
  const reserve = xForY ? bin.y : bin.x;
  const needed = xForY ? up(reserve * ONE, bin.price) : up(reserve * bin.price, ONE);
  const full = needed <= U64 ? needed + onTop(needed, rate) : needed;
  let used, out, fee;
  if (amount >= full) {
    [used, out, fee] = [full, reserve, full - needed];
  } else {
    used = amount;
    fee = up(amount * rate, FEE_ONE);
    const net = amount - fee;
    out = word(xForY ? (net * bin.price) / ONE : (net * ONE) / bin.price);
  }
  if (xForY) { bin.x = sum(bin.x, used); bin.y -= out; } else { bin.y = sum(bin.y, used); bin.x -= out; }
  return { used, out, fee };
}

export function swap(p, xForY, amount, minOut, now) {
  if (amount === 0n) refuse(SMALL);
  refresh(p.vol, p.params, p.active, now);
  let left = amount, out = 0n, fee = 0n;
  for (;;) {
    accumulate(p.vol, p.params, p.active);
    const k = Number(p.active - p.base);
    if ((xForY ? p.bins[k].y : p.bins[k].x) > 0n) {
      const fill = swapBin(p.bins[k], left, totalRate(p.params, p.vol.va), xForY);
      left -= fill.used;
      out = sum(out, fill.out);
      fee = sum(fee, fill.fee);
    }
    if (left === 0n || (xForY ? k === 0 : k + 1 === WINDOW)) break;
    p.active += xForY ? -1n : 1n;
  }
  if (out === 0n) refuse(SMALL);
  if (out < minOut) refuse(SLIPPAGE);
  return { used: amount - left, out, fee };
}

const value = (price, x, y) => x * price + y * ONE;

// A bin is worth at most 2^63 units of Y and at most 2^63 units of X after a deposit.
const room = (price, x, y) => (value(price, x, y) > (1n << 63n) * (price < ONE ? price : ONE) ? refuse(OVERFLOW) : true);

function deposit(bin, dx, dy, rate, isActive) {
  const lIn = value(bin.price, dx, dy);
  if (bin.supply === 0n) {
    const l = word(lIn / ONE);
    if (l <= MINIMUM_SHARES) refuse(SMALL);
    room(bin.price, dx, dy);
    Object.assign(bin, { x: dx, y: dy, supply: l });
    return l - MINIMUM_SHARES;
  }
  const lBin = value(bin.price, bin.x, bin.y);
  let shares = word((lIn * bin.supply) / lBin);
  if (isActive && shares > 0n && rate > 0n) {
    const total = sum(bin.supply, shares);
    const backX = (sum(bin.x, dx) * shares) / total, backY = (sum(bin.y, dy) * shares) / total;
    let feeValue = 0n;
    if (backX < dx && backY > dy) feeValue = word(onTop(dx - backX, rate)) * bin.price;
    else if (backY < dy && backX > dx) feeValue = word(onTop(dy - backY, rate)) * ONE;
    if (feeValue > 0n) {
      if (feeValue >= lIn) refuse(SMALL);
      shares = word(((lIn - feeValue) * bin.supply) / (lBin + feeValue));
    }
  }
  if (shares === 0n) refuse(SMALL);
  bin.x = sum(bin.x, dx);
  bin.y = sum(bin.y, dy);
  bin.supply = sum(bin.supply, shares);
  room(bin.price, bin.x, bin.y);
  return shares;
}

function rateNow(p, now) {
  const v = { ...p.vol };
  refresh(v, p.params, p.active, now);
  accumulate(v, p.params, p.active);
  return totalRate(p.params, v.va);
}

function ownedBy(p, who) {
  if (!p.owned.has(who)) p.owned.set(who, Array(WINDOW).fill(0n));
  return p.owned.get(who);
}

const abs = (a) => (a < 0n ? -a : a);

export function addShape(p, who, lo, hi, shape, amountX, amountY, now) {
  if (shape > 2n || lo > hi) refuse(PARAMS);
  const first = index(p, lo), last = index(p, hi);
  const r = abs(lo - p.active) > abs(hi - p.active) ? abs(lo - p.active) : abs(hi - p.active);
  const weight = (id) => {
    const d = abs(id - p.active);
    return shape === 0n ? 1n : shape === 1n ? r + 1n - d : d + 1n;
  };
  let sumX = 0n, sumY = 0n;
  for (let k = first; k <= last; k++) {
    const id = p.base + BigInt(k);
    if (id >= p.active) sumX += weight(id);
    if (id <= p.active) sumY += weight(id);
  }
  const rate = rateNow(p, now), owned = ownedBy(p, who);
  let x = 0n, y = 0n;
  for (let k = first; k <= last; k++) {
    const id = p.base + BigInt(k);
    const dx = id >= p.active && sumX ? (amountX * weight(id)) / sumX : 0n;
    const dy = id <= p.active && sumY ? (amountY * weight(id)) / sumY : 0n;
    if (dx === 0n && dy === 0n) continue;
    owned[k] = sum(owned[k], deposit(p.bins[k], dx, dy, rate, id === p.active));
    x += dx;
    y += dy;
  }
  if (x === 0n && y === 0n) refuse(SMALL);
  return { x, y };
}

export function removeRange(p, who, lo, hi, bps) {
  if (bps === 0n || bps > 10000n || lo > hi) refuse(PARAMS);
  const first = index(p, lo), last = index(p, hi), owned = ownedBy(p, who);
  let x = 0n, y = 0n, burned = false;
  for (let k = first; k <= last; k++) {
    const shares = bps === 10000n ? owned[k] : (owned[k] * bps) / 10000n;
    if (shares === 0n) continue;
    const bin = p.bins[k];
    if (shares > bin.supply) refuse(SHARES);
    const gx = (bin.x * shares) / bin.supply, gy = (bin.y * shares) / bin.supply;
    bin.x -= gx;
    bin.y -= gy;
    bin.supply -= shares;
    owned[k] -= shares;
    burned = true;
    x = sum(x, gx);
    y = sum(y, gy);
  }
  if (!burned) refuse(SHARES);
  return { x, y };
}
