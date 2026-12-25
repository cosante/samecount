// Finds the first differing account and removes positions while the difference stays.
// node perp/test/shrink.mjs [seed]
import { spawnSync } from "node:child_process";
import { rng, marginCase, bytes, IN, OUT } from "./gen.mjs";

const here = (p) => new URL(p, import.meta.url).pathname;
const RUST = here("../oracle-rs/target/release/perp-oracle"), BLOOD = here("../probe/native/out/native");
const run = (bin, recs) => spawnSync(bin, { input: bytes(recs), maxBuffer: 1 << 28 }).stdout;
const differs = (rec) => {
  const a = run(RUST, [rec]), b = run(BLOOD, [rec]);
  const x = a.readBigUInt64LE(0) !== 0n, y = b.readBigUInt64LE(0) !== 0n;
  return x || y ? x !== y : !a.equals(b);
};
const r = rng(Number(process.argv[2] ?? 1) * 1000003 + "account margin".length);
for (let done = 0; done < 200000; done += 4000) {
  const recs = Array.from({ length: 4000 }, () => marginCase(r));
  const a = run(RUST, recs), b = run(BLOOD, recs);
  const at = recs.findIndex((_, i) => (a.readBigUInt64LE(i * OUT * 8) !== 0n) !== (b.readBigUInt64LE(i * OUT * 8) !== 0n));
  if (at < 0) continue;
  let rec = recs[at];
  const names = [];
  for (const [start, len, count, label] of [[170, 5, 3, "spot"], [185, 7, 4, "perp"]]) {
    for (let k = 0; k < count; k++) {
      const cut = rec.slice();
      for (let j = 0; j < len; j++) cut[start + k * len + j] = 0n;
      if (differs(cut)) rec = cut;
      else names.push(`${label} ${k}`);
    }
  }
  const signed = (v) => BigInt.asIntN(64, v);
  console.log("case", done + at, "context", rec.slice(1, 9).map(signed).join(" "));
  console.log("needed:", names.join(", "), "blood code", String(run(BLOOD, [rec]).readBigUInt64LE(0)));
  for (const n of names) {
    const [kind, k] = n.split(" ");
    const [p, pl, m, ml] = kind === "spot" ? [170, 5, 9, 19] : [185, 7, 66, 26];
    console.log(n, "position", rec.slice(p + k * pl, p + (+k + 1) * pl).map(signed).join(" "));
    console.log(n, "market  ", rec.slice(m + k * ml, m + (+k + 1) * ml).map(signed).join(" "));
  }
  console.log("quote market", rec.slice(9, 28).map(signed).join(" "));
  break;
}
