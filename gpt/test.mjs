// Sends the 200 inputs of reference.txt to the program, one transaction each, and compares every name
// with what the float decoder of the original answered. Reports compute units and transaction size.
//   node gpt/test.mjs                 in litesvm
//   node gpt/test.mjs --rpc <url>     against a validator that has the program loaded at PROGRAM
import { LiteSVM } from "litesvm";
import * as k from "@solana/kit";
import { readFileSync, statSync } from "node:fs";

const here = new URL(".", import.meta.url).pathname;
const so = `${here}sbf/out/sbf.so`;
const PROGRAM = k.address("GPT4192111111111111111111111111111111111111");
const BUDGET = k.address("ComputeBudget111111111111111111111111111111");
const rpcUrl = process.argv.includes("--rpc") ? process.argv[process.argv.indexOf("--rpc") + 1] : null;

const cases = readFileSync(`${here}reference.txt`, "utf8").trim().split("\n").map((line) => {
  const [mode, input, want = ""] = line.split(" ");
  return { mode, input, want };
});

function data({ mode, input }) {
  const head = Buffer.alloc(9);
  if (mode === "sample") {
    head.writeBigUInt64LE(BigInt(input), 1);
    return head;
  }
  head[0] = 1;
  head.writeBigUInt64LE(BigInt(input.length), 1);
  return Buffer.concat([head, Buffer.from(input)]);
}

const limit = Buffer.alloc(5);
limit[0] = 2; // SetComputeUnitLimit
limit.writeUInt32LE(1_400_000, 1);

const payer = await k.generateKeyPairSigner(); // throw-away key, no value
const message = (lifetime, c) =>
  k.pipe(
    k.createTransactionMessage({ version: 0 }),
    (m) => k.setTransactionMessageFeePayerSigner(payer, m),
    (m) => k.setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => k.appendTransactionMessageInstructions(
      [{ programAddress: BUDGET, data: new Uint8Array(limit) }, { programAddress: PROGRAM, data: new Uint8Array(data(c)) }], m),
  );
const sign = async (lifetime, c) => k.signTransactionMessageWithSigners(message(lifetime, c));
const size = (tx) => Buffer.from(k.getBase64EncodedWireTransaction(tx), "base64").length;
const nameIn = (logs) => (logs.find((l) => l.startsWith("Program log: ")) ?? "Program log: ").slice(13);

let send;
if (rpcUrl) {
  const rpc = k.createSolanaRpc(rpcUrl);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await rpc.requestAirdrop(payer.address, k.lamports(10_000_000_000n)).send();
  while ((await rpc.getBalance(payer.address, { commitment: "confirmed" }).send()).value === 0n) await wait(400);
  send = async (c) => {
    const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const tx = await sign(value, c);
    const push = () => rpc
      .sendTransaction(k.getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" })
      .send();
    const signature = await push();
    // A busy machine drops packets: the same transaction is sent again until it is in a block.
    for (let i = 1; i < 300; i++) {
      if (i % 15 === 0) await push().catch(() => {}); // refused once it has landed
      const got = await rpc
        .getTransaction(signature, { commitment: "confirmed", encoding: "json", maxSupportedTransactionVersion: 0 })
        .send();
      if (got) {
        if (got.meta.err) throw new Error(`${c.mode} ${c.input}: ${got.meta.logMessages.join("\n")}`);
        return { name: nameIn(got.meta.logMessages), units: Number(got.meta.computeUnitsConsumed), bytes: size(tx) };
      }
      await wait(200);
    }
    throw new Error(`${c.mode} ${c.input}: not confirmed`);
  };
} else {
  const svm = new LiteSVM();
  svm.addProgramFromFile(PROGRAM, so);
  svm.airdrop(payer.address, k.lamports(1_000_000_000n));
  send = async (c) => {
    svm.expireBlockhash();
    const tx = await sign({ blockhash: svm.latestBlockhash(), lastValidBlockHeight: 1n }, c);
    const out = svm.sendTransaction(tx);
    if ("err" in out) throw new Error(`${c.mode} ${c.input}: ${out.meta().logs().join("\n")}`);
    return { name: nameIn(out.logs()), units: Number(out.computeUnitsConsumed()), bytes: size(tx) };
  };
}

const rows = [];
for (const c of cases) rows.push({ ...c, ...(await send(c)) });

for (const mode of ["sample", "greedy"]) {
  const of = rows.filter((r) => r.mode === mode);
  const same = of.filter((r) => r.name === r.want);
  console.log(`${mode}: ${same.length} of ${of.length} names identical to the float original`);
  for (const r of of.filter((r) => r.name !== r.want)) console.log(`  ${r.input}: chain ${r.name}, float ${r.want}`);
}
// Forward passes a transaction made: one per letter given or written, and one for the end mark.
const passes = (r) => Math.min(r.name.length + 1, 16);
const units = rows.map((r) => r.units).sort((a, b) => a - b);
const perLetter = rows.reduce((s, r) => s + r.units, 0) / rows.reduce((s, r) => s + passes(r), 0);
const longest = rows.reduce((a, b) => (passes(b) > passes(a) ? b : a));
console.log(`compute units a transaction: min ${units[0]}, median ${units[units.length >> 1]}, max ${units.at(-1)}`);
console.log(`compute units a letter, mean: ${Math.round(perLetter)}`);
console.log(`longest: ${passes(longest)} passes, ${longest.units} units, name ${longest.name}`);
console.log(`transaction: ${Math.max(...rows.map((r) => r.bytes))} of 1232 bytes; program: ${statSync(so).size} bytes`);
console.log(`${rows.length} transactions, ${rpcUrl ? "validator " + rpcUrl : "litesvm"}`);
