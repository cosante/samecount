// The differential test at the boundaries: the generator's cases with some words replaced by the constants
// the maths compares against (kept inside each field's Rust type) or copied from another field, so that ties
// and exact limits happen. node perp/test/edge.mjs [rounds of 24,000 cases] [seed]
import { spawnSync } from "node:child_process";
import { rng, marginCase, otherCase, bytes, IN, OUT } from "./gen.mjs";
const [ROUNDS = 100, SEED = 1] = process.argv.slice(2).map(Number);
const here = (p) => new URL(p, import.meta.url).pathname;
const RUST = here("../oracle-rs/target/release/perp-oracle"), BLOOD = here("../probe/native/out/native");
const M = 1n << 64n;
const around = (...c) => c.flatMap((x) => [x - 1n, x, x + 1n]);
const base = [0n, 1n, 2n, 3n, 4n, 5n, 10n, 20n, 32n, 33n, 100n, 120n, 1500n, 3600n, 5000n, 10000n, 20000n, 86400n, 100000n, 1000000n, 10000000n, 50000000n, 100000000n, 1000000000n, 10000000000n, 1100000n * 10000n, 100000000000n, 10n ** 15n, 10n ** 18n, 1n << 31n, 1n << 32n, 1n << 53n, 1n << 62n];
const fit = (list, lo, hi) => [...new Set(list.filter((v) => v >= lo && v <= hi))];
const P = around(...base);
const pool = {
  b: [0n, 1n], u8: fit([...P, 255n], 0n, 255n), u16: fit([...P, 65535n], 0n, 65535n), i8: fit([...P, ...P.map((x) => -x), -128n, 127n], -128n, 127n),
  u32: fit([...P, (1n << 32n) - 1n], 0n, (1n << 32n) - 1n), u64: fit([...P, M - 1n, M - 2n, 1n << 63n], 0n, M - 1n),
  i64: fit([...P, ...P.map((x) => -x), (1n << 63n) - 1n, -(1n << 63n), -(1n << 63n) + 1n], -(1n << 63n), (1n << 63n) - 1n),
};
const I128 = [...P, ...P.map((x) => -x), (1n << 127n) - 1n, -(1n << 127n), 1n << 64n, (1n << 64n) - 1n, -(1n << 64n), 1n << 96n];
const U128 = [...P, (1n << 128n) - 1n, 1n << 127n, (1n << 64n) - 1n, 1n << 64n, 10n ** 30n, 10n ** 37n];
const oracle = "i64 u64 i64 b i64 i64 b".split(" ");
const spotM = ["u32", "u32", "u32", "u32", "u32", "u32", "u64", "u64", "u64", "u64", "u64", ...oracle, null];
const perpM = ["b", "i64", "u64", "u32", "u32", "u32", "u32", "u32", "u32", "u64", "i64", "i64", "i64", "u32", "u32", "u64", "i8", "i8", ...oracle, null];
const guard = "i64 i64 u64 i64".split(" ");
function schema(rec) {
  const op = Number(rec[0]);
  const s = [null];
  if (op === 1) {
    s.push(null, "b", "u32", "u32", ...guard);
    for (let i = 0; i < 3; i++) s.push(...spotM);
    for (let i = 0; i < 4; i++) s.push(...perpM);
    for (let i = 0; i < 3; i++) s.push("u64", "b", "i64", "i64", "u8");
    for (let i = 0; i < 4; i++) s.push("i64", "i64", "i64", "i64", "i64", "u8", "u16");
  } else if (op === 2) s.push("I", "I", "I", "I", "I", "U", "U", "U", "i64");
  else if (op === 3) s.push("i64p", "i64", "i64", "u64", "I", "i64", "i64", "I", "I");
  else if (op === 4) {
    s.push(null);
    const w = Number(rec[1]);
    s.push(...[["U", "u32", "u32", "u32", "i64", "i64"], ["U", "u64", "u32", "u32", "i64", "i64", "u32"], ["U", "u64", "u64", "u64", "u64", "u64"],
      ["u32", "u32", "u64", "u64"], ["u64", "u64"], ["I", "I", "I"], ["u32", "u32"]][w]);
  } else if (op === 5) s.push(...guard, ...oracle, "u64", "i8", "i8", "i64", "i64", "i64");
  else s.push("U", "u32", "u32", "b", "b");
  return s;
}
function mutate(r, rec) {
  const s = schema(rec), out = [...rec];
  // wide fields take two words
  const fields = []; let at = 0;
  for (const t of s) { fields.push([at, t]); at += t === "I" || t === "U" ? 2 : 1; }
  const live = fields.filter(([, t]) => t);
  const times = 1 + r.n(r.chance(70) ? 2 : 8);
  for (let k = 0; k < times; k++) {
    const [p, t] = r.pick(live);
    if (t === "I" || t === "U") {
      let v = r.pick(t === "I" ? I128 : U128);
      v = BigInt.asUintN(128, v); out[p] = v >> 64n; out[p + 1] = v & (M - 1n);
    } else if (t === "i64p") out[p] = r.pick(pool.u64.filter((x) => x < (1n << 63n)));
    else {
      const same = live.filter(([, u]) => u === t);
      if (r.chance(30)) { const v = out[r.pick(same)[0]]; out[p] = t === "i64" && r.chance(50) ? BigInt.asUintN(64, -v) : v; }
      else out[p] = BigInt.asUintN(64, r.pick(pool[t]));
    }
  }
  // The mark price is u64 upstream and i64 here: above i64 the two sides would be given different numbers.
  if (out[0] === 3n && out[1] >= 1n << 63n) out[1] = (1n << 63n) - 1n;
  return out;
}
const groups = [["account", (r) => marginCase(r)], ...[2, 3, 4, 5, 6].map((op) => [`op${op}`, (r) => otherCase(r, op)])];
let failed = 0, total = 0, answered = 0; const shown = {};
for (let round = 0; round < ROUNDS; round++) {
  for (const [name, make] of groups) {
    const r = rng(SEED * 7777777 + round * 101 + name.length * 13 + name.charCodeAt(name.length - 1));
    const records = Array.from({ length: 4000 }, () => mutate(r, make(r)));
    const input = bytes(records);
    const a = spawnSync(RUST, { input, maxBuffer: 1 << 28 }), b = spawnSync(BLOOD, { input, maxBuffer: 1 << 28 });
    if (b.status !== 0 || b.stdout.length !== 4000 * OUT * 8) { console.log("BLOOD DIED", name, round, b.status, b.signal, String(b.stderr).slice(0, 300), b.stdout.length / (OUT * 8)); const i = b.stdout.length / (OUT * 8); console.log(records[Math.floor(i)]?.join(",")); failed++; continue; }
    for (let i = 0; i < 4000; i++) {
      const x = a.stdout.subarray(i * OUT * 8, (i + 1) * OUT * 8), y = b.stdout.subarray(i * OUT * 8, (i + 1) * OUT * 8);
      const rx = x.readBigUInt64LE(0) !== 0n, ry = y.readBigUInt64LE(0) !== 0n;
      total++; if (!rx) answered++;
      if (rx || ry ? rx !== ry : !x.equals(y)) {
        failed++;
        const key = name + (name === "op4" ? records[i][1] : "") + (rx ? "-rustRefuses" : ry ? "-bloodRefuses" : "-values");
        shown[key] = shown[key] ?? { n: 0, rec: records[i].join(","), rust: Array.from({ length: OUT }, (_, k) => x.readBigUInt64LE(k * 8)).join(" "), blood: Array.from({ length: OUT }, (_, k) => y.readBigUInt64LE(k * 8)).join(" ") };
        shown[key].n++;
      }
    }
  }
}
for (const [k, v] of Object.entries(shown)) console.log(`\n${k}: ${v.n}\n rust  ${v.rust}\n blood ${v.blood}\n in ${v.rec}`);
console.log(`edge: ${total.toLocaleString("en-US")} cases, ${answered.toLocaleString("en-US")} answered by upstream, ${failed} differences (seed ${SEED})`);
process.exit(failed ? 1 : 0);
