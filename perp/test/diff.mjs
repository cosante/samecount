// The differential test: the same random cases through upstream's Rust functions (oracle-rs) and through
// the Blood core. node perp/test/diff.mjs [accounts] [other cases per group] [seed]
import { spawnSync } from "node:child_process";
import { rng, marginCase, otherCase, bytes, IN, OUT } from "./gen.mjs";

const [ACCOUNTS = 200_000, OTHER = 50_000, SEED = 1] = process.argv.slice(2).map(Number);
const here = (p) => new URL(p, import.meta.url).pathname;
const RUST = here("../oracle-rs/target/release/perp-oracle"), BLOOD = here("../probe/native/out/native");

function run(binary, input, count) {
  const done = spawnSync(binary, { input, maxBuffer: 1 << 28 });
  if (done.status !== 0 || done.stdout.length !== count * OUT * 8)
    throw new Error(`${binary}: status ${done.status} ${done.signal ?? ""}, ${done.stdout?.length} bytes for ${count} cases`);
  return done.stdout;
}

const groups = [["account margin", ACCOUNTS, (r) => marginCase(r)], ["funding charge", OTHER, (r) => otherCase(r, 2)],
  ["funding rate and payment", OTHER, (r) => otherCase(r, 3)], ["liquidation maths", OTHER, (r) => otherCase(r, 4)],
  ["oracle guards", OTHER, (r) => otherCase(r, 5)], ["size weights", OTHER, (r) => otherCase(r, 6)]];
let failed = 0;
const started = Date.now();
for (const [name, total, make] of groups) {
  const r = rng(SEED * 1000003 + name.length);
  let ok = 0, refused = 0, shortfall = 0;
  for (let done = 0; done < total; done += 4000) {
    const n = Math.min(4000, total - done);
    const records = Array.from({ length: n }, () => make(r));
    const input = bytes(records);
    const rust = run(RUST, input, n), blood = run(BLOOD, input, n);
    for (let i = 0; i < n; i++) {
      const a = rust.subarray(i * OUT * 8, (i + 1) * OUT * 8), b = blood.subarray(i * OUT * 8, (i + 1) * OUT * 8);
      const refusedA = a.readBigUInt64LE(0) !== 0n, refusedB = b.readBigUInt64LE(0) !== 0n;
      // Refusals agree when both refuse; the reason codes differ by design (upstream has dozens).
      const same = refusedA || refusedB ? refusedA === refusedB : a.equals(b);
      if (refusedA) refused++; else ok++;
      if (name === "account margin" && !refusedA && a.readBigUInt64LE((1 + 19) * 8) === 0n) shortfall++;
      if (!same && failed++ < 5) {
        const words = (x) => Array.from({ length: OUT }, (_, k) => x.readBigUInt64LE(k * 8));
        console.log(`DIFFERENT: ${name}, case ${done + i}`);
        console.log(" rust ", words(a).join(" "));
        console.log(" blood", words(b).join(" "));
        console.log(" in   ", records[i].join(","));
      }
    }
  }
  console.log(`${name}: ${total.toLocaleString("en-US")} cases, ${ok.toLocaleString("en-US")} answered, ${refused.toLocaleString("en-US")} refused by both`
    + (name === "account margin" ? `, ${shortfall.toLocaleString("en-US")} below requirement` : ""));
}
console.log(failed ? `${failed} DIFFERENCES` : "no differences", `(seed ${SEED}, ${((Date.now() - started) / 1000).toFixed(0)} s)`);
process.exit(failed ? 1 : 0);
