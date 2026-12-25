// The same cases through the Stylus module (chain/stylus/mock.mjs) and the Solana program (litesvm),
// compared with upstream's answers, and the compute units of the Solana run.
// node perp/test/chains.mjs [stylus cases] [solana cases] [seed]
import { spawnSync } from "node:child_process";
import { LiteSVM } from "litesvm";
import * as k from "@solana/kit";
import { chain } from "../../chain/stylus/mock.mjs";
import { rng, marginCase, otherCase, bytes, IN, OUT } from "./gen.mjs";

const [STYLUS = 120_000, SBF = 20_000, SEED = 11] = process.argv.slice(2).map(Number);
const here = (p) => new URL(p, import.meta.url).pathname;
const RUST = here("../oracle-rs/target/release/perp-oracle");
const NAMES = ["account margin", "funding charge", "funding rate and payment", "liquidation maths", "oracle guards", "size weights"];

// Half account margin, the rest split between the other five.
function cases(count) {
  const r = rng(SEED);
  return Array.from({ length: count }, (_, i) => (i % 2 === 0 ? [0, marginCase(r)] : [1 + ((i >> 1) % 5), otherCase(r, 2 + ((i >> 1) % 5))]));
}
const expected = (list) => {
  const done = spawnSync(RUST, { input: bytes(list.map((c) => c[1])), maxBuffer: 1 << 28 });
  if (done.status !== 0) throw new Error(`oracle: ${done.status}`);
  return done.stdout;
};
const same = (a, b) => (a.readBigUInt64LE(0) !== 0n || b.readBigUInt64LE(0) !== 0n)
  ? (a.readBigUInt64LE(0) !== 0n) === (b.readBigUInt64LE(0) !== 0n) : a.equals(b);
let failed = 0;

{
  const evm = chain(here("../probe/stylus/out/stylus.wasm"));
  for (let done = 0; done < STYLUS; done += 4000) {
    const list = cases(Math.min(4000, STYLUS - done)), want = expected(list);
    list.forEach(([, record], i) => {
      const got = evm.send(Buffer.alloc(20, 1), bytes([record]));
      if (got.status !== 0 || !same(want.subarray(i * OUT * 8, (i + 1) * OUT * 8), got.result)) failed++;
    });
  }
  console.log(`stylus (mock host): ${STYLUS.toLocaleString("en-US")} cases against upstream, ${failed} differences`);
}

{
  const before = failed;
  const svm = new LiteSVM();
  const payer = await k.generateKeyPairSigner(), program = await k.generateKeyPairSigner(), account = await k.generateKeyPairSigner();
  svm.addProgramFromFile(program.address, here("../probe/sbf/out/sbf.so"));
  svm.airdrop(payer.address, k.lamports(1_000_000_000_000n));
  const list = cases(SBF), want = expected(list);
  const budget = { programAddress: k.address("ComputeBudget111111111111111111111111111111"), data: new Uint8Array([2, 0xc0, 0x5c, 0x15, 0]) };
  const units = NAMES.map(() => []);
  for (let i = 0; i < SBF; i++) {
    const data = new Uint8Array(2112);
    data.set(bytes([list[i][1]]));
    svm.setAccount({ address: account.address, data, executable: false, lamports: k.lamports(100_000_000n), programAddress: program.address, space: 2112n });
    const msg = k.pipe(k.createTransactionMessage({ version: 0 }),
      (m) => k.setTransactionMessageFeePayerSigner(payer, m),
      (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
      (m) => k.appendTransactionMessageInstructions([budget,
        { programAddress: program.address, accounts: [{ address: account.address, role: k.AccountRole.WRITABLE }], data: new Uint8Array(0) }], m));
    const sent = svm.sendTransaction(await k.signTransactionMessageWithSigners(msg));
    svm.expireBlockhash();
    if (!sent.meta) { // it ran
      const got = Buffer.from(svm.getAccount(account.address).data).subarray(1792);
      if (!same(want.subarray(i * OUT * 8, (i + 1) * OUT * 8), got)) failed++;
      // Less the 150 units of the budget instruction itself.
      if (got.readBigUInt64LE(0) === 0n) units[list[i][0]].push(Number(sent.computeUnitsConsumed()) - 150);
    } else {
      failed++;
      if (failed - before < 4) console.log("solana case", i, NAMES[list[i][0]], String(sent.err()), sent.meta().logs().join(" | "));
    }
  }
  console.log(`solana (litesvm): ${SBF.toLocaleString("en-US")} cases against upstream, ${failed - before} differences`);
  console.log("\ncompute units, whole program: read 224 words, compute, write 40 (answered cases)");
  console.log("| | median | 99th percentile | largest |\n|---|---|---|---|");
  NAMES.forEach((name, g) => {
    const u = units[g].sort((a, b) => a - b);
    const at = (q) => u[Math.min(u.length - 1, Math.floor(u.length * q))].toLocaleString("en-US");
    console.log(`| ${name} | ${at(0.5)} | ${at(0.99)} | ${at(1)} |`);
  });
}
process.exit(failed ? 1 : 0);
