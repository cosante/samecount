// What the build tool promises, run: node tool/test.mjs
import { LiteSVM } from "litesvm";
import * as k from "@solana/kit";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync, rmSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const build = (...args) => spawnSync("python3", ["tool/build.py", ...args], { cwd: root, encoding: "utf8" });

// The heap: Blood's arena inside Solana's 32 KiB region, and the end of the transaction beyond it.
let r = build("tool/fixtures/heap", "--for", "sbf");
assert.equal(r.status, 0, r.stderr);
const svm = new LiteSVM();
const payer = await k.generateKeyPairSigner(), program = await k.generateKeyPairSigner(); // throw-away keys
svm.addProgramFromFile(program.address, `${root}tool/fixtures/heap/out/heap.so`);
svm.airdrop(payer.address, k.lamports(1_000_000_000n));
async function words(n) {
  const data = Buffer.alloc(8);
  data.writeBigUInt64LE(n);
  const msg = k.pipe(
    k.createTransactionMessage({ version: 0 }),
    (m) => k.setTransactionMessageFeePayerSigner(payer, m),
    (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
    (m) => k.appendTransactionMessageInstructions([{ programAddress: program.address, data: new Uint8Array(data) }], m),
  );
  const out = svm.sendTransaction(await k.signTransactionMessageWithSigners(msg));
  svm.expireBlockhash();
  return { failed: !!out.meta, logs: (out.meta ? out.meta() : out).logs().join("\n") };
}
for (const n of [1n, 100n, 1500n]) assert.equal((await words(n)).failed, false, `${n} words`);
r = await words(3000n);
assert.ok(r.failed && r.logs.includes("blood trap: arena_out_of_memory"), r.logs);
console.log("ok heap: arena works, a full arena ends the transaction with its name");

// The rights: the compiler refuses a write in a function that only reads, with and without self-provide.
const copy = `${root}tool/fixtures/rights`;
for (const [name, line] of [
  ["a write with only Reads", "sol.Writes.set_u64(state, BALANCE, 1u64)"],
  ["providing Writes to itself", "provide { sol.Writes.Live } { sol.Writes.set_u64(state, BALANCE, 1u64) }"],
]) {
  rmSync(copy, { recursive: true, force: true });
  cpSync(`${root}chain/examples/vault_sol`, copy, { recursive: true, filter: (p) => !p.endsWith("/out") });
  const manifest = `${copy}/package.blood`;
  writeFileSync(manifest, readFileSync(manifest, "utf8").replace("../../sol", "../../../chain/sol"));
  const source = `${copy}/vault.blood`;
  const read = "    sol.require_data(state, STATE_LEN)?\n    if sol.Reads";
  const changed = readFileSync(source, "utf8").replace(read, `    ${line}\n${read}`);
  assert.notEqual(changed, readFileSync(source, "utf8"), "the vault changed shape: update this test");
  writeFileSync(source, changed);
  r = build("tool/fixtures/rights", "--for", "sbf");
  assert.ok(r.status !== 0 && /service_wiring/.test(r.stderr), `${name}: ${r.stdout}${r.stderr}`);
  console.log(`ok rights: ${name} is refused (${r.stderr.match(/\[check\] rejected service_wiring: [^\n(]*/)[0].slice(0, 90)})`);
}
rmSync(copy, { recursive: true, force: true });

// The token program's key in chain/sol is the real one.
const bytes = Buffer.from(k.getAddressEncoder().encode("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"));
const source = readFileSync(`${root}chain/sol/account.blood`, "utf8").replaceAll("_", "");
for (const at of [0, 8, 16, 24]) assert.ok(source.includes(bytes.readBigUInt64LE(at).toString(16).padStart(16, "0")));
console.log("ok token program key");
