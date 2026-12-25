// node chain/examples/vault_stylus/test.mjs  (after tool/build.py chain/examples/vault_stylus --for stylus)
import assert from "node:assert/strict";
import { chain, word } from "../../stylus/mock.mjs";

const evm = chain(new URL("out/vault_stylus.wasm", import.meta.url).pathname);
const alice = Buffer.alloc(20, 0xa1), mallory = Buffer.alloc(20, 0xbb);
const deposit = [0], withdraw = (n) => Buffer.concat([Buffer.from([1]), word(n)]), balance = [2];
const amount = (r) => { assert.equal(r.status, 0); return BigInt("0x" + r.result.toString("hex")); };
let passed = 0;
const check = (name, run) => { run(); passed += 1; console.log("ok", name); };

check("deposit and withdraw move exactly the amounts", () => {
  assert.equal(amount(evm.send(alice, deposit, 500n)), 500n);
  assert.equal(amount(evm.send(alice, withdraw(200))), 300n);
  assert.equal(evm.balanceOf("contract"), 300n);
  assert.equal(evm.balanceOf(alice), 200n);
});
check("more than the balance is refused", () => assert.equal(evm.send(alice, withdraw(301)).status, 1));
check("another caller cannot take it (wrong owner)", () => {
  assert.equal(evm.send(mallory, withdraw(1)).status, 1);
  assert.equal(amount(evm.send(mallory, balance)), 0n);
});
check("short calldata is refused", () => {
  for (const data of [[], [1], Buffer.concat([Buffer.from([1]), Buffer.alloc(31)])]) assert.equal(evm.send(alice, data).status, 1);
});
check("too long calldata and unknown calls are refused", () => {
  assert.equal(evm.send(alice, Buffer.alloc(34)).status, 1);
  assert.equal(evm.send(alice, [9]).status, 1);
});
check("an amount above 64 bits is refused, not cut", () => {
  const high = withdraw(1);
  high[1] = 1;
  assert.equal(evm.send(alice, high).status, 1);
});
check("ether with a withdrawal is refused and returned", () => {
  assert.equal(evm.send(alice, withdraw(1), 5n).status, 1);
  assert.equal(evm.balanceOf("contract"), 300n);
});
check("a receiver that calls back cannot withdraw twice", () => {
  let inner;
  evm.state.onCall = () => { evm.state.onCall = null; inner = evm.send(alice, withdraw(300)); };
  assert.equal(amount(evm.send(alice, withdraw(300))), 0n);
  assert.equal(inner.status, 1);
  assert.equal(evm.balanceOf("contract"), 0n);
  assert.equal(evm.balanceOf(alice), 500n);
});
console.log(`${passed} checks passed (mock host, not a Stylus node)`);
