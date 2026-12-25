// node clmm/stylus/test.mjs   (after tool/build.py clmm/stylus --for stylus and the oracle's vectors)
// The Stylus module on a small mock host with two ERC-20 tokens: every vector is replayed and the
// pool's words and both balances must be exactly the ones Raydium's code gives. A mock: no gas, no
// ink, no ArbOS, no activation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const module_ = new WebAssembly.Module(readFileSync(new URL("out/stylus.wasm", import.meta.url)));
const vectors = JSON.parse(readFileSync(new URL("../out/vectors.json", import.meta.url)));
const hex = (b) => Buffer.from(b).toString("hex");
const SELF = Buffer.alloc(20, 0xcc), USER = Buffer.alloc(20, 0x11), THIEF = Buffer.alloc(20, 0x99);
const TOKENS = [Buffer.alloc(20, 0xa0), Buffer.alloc(20, 0xa1)];
const RICH = 1n << 62n;

function chain() {
  let storage = new Map();
  let balances = new Map();
  for (const t of TOKENS) balances.set(hex(t) + hex(USER), RICH);
  const hooksUsed = { load: 0, store: 0 };
  const state = { reenter: null, refuseTransfers: false, value: 0 };

  function execute(from, data) {
    let mem, result = Buffer.alloc(0), returned = Buffer.alloc(0);
    const cache = new Map();
    const u8 = (p, n) => new Uint8Array(mem.buffer, p >>> 0, n >>> 0);
    const flush = (clear) => { for (const [k, v] of cache) storage.set(k, v); if (clear) cache.clear(); };
    const token = (address, calldata) => {
      const move = (a, b, amount) => {
        const k = hex(address);
        if (state.refuseTransfers || (balances.get(k + a) ?? 0n) < amount) return false;
        balances.set(k + a, balances.get(k + a) - amount);
        balances.set(k + b, (balances.get(k + b) ?? 0n) + amount);
        return true;
      };
      const word = (i) => calldata.subarray(4 + 32 * i, 36 + 32 * i);
      const who = (i) => hex(word(i).subarray(12));
      const selector = hex(calldata.subarray(0, 4));
      let ok = false;
      if (selector === "23b872dd") ok = move(who(0), who(1), BigInt("0x" + hex(word(2))));
      else if (selector === "a9059cbb") ok = move(hex(SELF), who(0), BigInt("0x" + hex(word(1))));
      else assert.fail(`unknown selector ${selector}`);
      const answer = Buffer.alloc(32);
      answer[31] = ok ? 1 : 0;
      return answer;
    };
    const hooks = {
      read_args: (p) => u8(p, data.length).set(data),
      write_result: (p, n) => { result = Buffer.from(u8(p, n)); },
      storage_load_bytes32: (k, d) => {
        hooksUsed.load++;
        const key = hex(u8(k, 32));
        u8(d, 32).set(cache.get(key) ?? storage.get(key) ?? new Uint8Array(32));
      },
      storage_cache_bytes32: (k, v) => { hooksUsed.store++; cache.set(hex(u8(k, 32)), u8(v, 32).slice()); },
      storage_flush_cache: (clear) => flush(clear),
      msg_sender: (p) => u8(p, 20).set(from),
      msg_value: (p) => { u8(p, 32).fill(0); u8(p, 32)[31] = state.value; },
      account_code_size: (p) => (TOKENS.some((t) => t.equals(Buffer.from(u8(p, 20)))) ? 100 : 0),
      contract_address: (p) => u8(p, 20).set(SELF),
      pay_for_memory_grow: () => {},
      call_contract: (to, p, n, _value, _gas, lenPtr) => {
        const target = Buffer.from(u8(to, 20));
        const calldata = Buffer.from(u8(p, n));
        assert.ok(TOKENS.some((t) => t.equals(target)), "a call to something that is not a token");
        if (state.reenter) state.reenter();
        returned = token(target, calldata);
        new DataView(mem.buffer).setUint32(lenPtr >>> 0, returned.length, true);
        return 0;
      },
      read_return_data: (d, offset, size) => {
        const part = returned.subarray(offset, offset + size);
        u8(d, part.length).set(part);
        return part.length;
      },
    };
    const instance = new WebAssembly.Instance(module_, { vm_hooks: hooks });
    mem = instance.exports.memory;
    const status = instance.exports.user_entrypoint(data.length);
    if (status === 0) flush(false);
    return { status, code: status === 0 ? 0 : Number(BigInt("0x" + (hex(result) || "0"))) };
  }

  return {
    state,
    hooksUsed,
    send(from, data) {
      const before = [new Map(storage), new Map(balances)];
      let out;
      try {
        out = execute(from, Buffer.from(data));
      } catch (error) {
        if (!(error instanceof WebAssembly.RuntimeError)) throw error;
        out = { status: -1, code: -1, trap: error.message };
      }
      if (out.status !== 0) [storage, balances] = before;
      return out;
    },
    balance: (t, who) => balances.get(hex(TOKENS[t]) + hex(who)) ?? 0n,
    /** The pool's words, four to a slot, little-endian lanes. */
    words() {
      const out = Buffer.alloc(1112 * 8);
      for (let slot = 0; slot < 278; slot++) {
        const key = Buffer.alloc(32);
        key.writeBigUInt64BE(BigInt(slot), 24);
        const word = storage.get(hex(key));
        if (word) out.set(word, slot * 32);
      }
      return out;
    },
  };
}

function hash(data) {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < 1112; i++) {
    if (i >= 664 && (i - 664) % 14 < 4) continue; // owner words
    for (let b = 0; b < 8; b++) h = ((h ^ BigInt(data[i * 8 + b])) * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h;
}

const le = (n, bytes) => Array.from({ length: bytes }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
const u64 = (n) => le(n, 8);
const create = (v) => [0, ...u64(v.spacing), ...u64(v.fee), ...u64(v.protocol), ...u64(v.fund), v.feeOn, ...le(v.price, 16), ...TOKENS[0], ...TOKENS[1]];
const encode = (x) => {
  if (x.kind === 1) return [1, x.slot, ...u64(x.lower), ...u64(x.upper), ...le(x.size, 16), ...u64(x.b0), ...u64(x.b1)];
  if (x.kind === 2 || x.kind === 3) return [x.kind, x.slot, ...le(x.size, 16), ...u64(x.b0), ...u64(x.b1)];
  return [4, x.flags, ...u64(x.amount), ...le(x.size, 16), ...u64(x.b0)];
};

let replayed = 0, refusedAlike = 0;
for (const v of vectors) {
  const c = chain();
  assert.equal(c.send(USER, create(v)).status, 0, "create");
  assert.equal(hash(c.words()), BigInt(v.start), "a new pool's words");
  for (const [i, x] of v.actions.entries()) {
    const before = [c.balance(0, USER), c.balance(1, USER)];
    const r = c.send(USER, encode(x));
    const what = `action ${i} ${JSON.stringify(x)}: ${JSON.stringify(r)}`;
    if (x.code) {
      assert.equal(r.code, x.code, what);
      refusedAlike++;
    } else {
      assert.equal(r.status, 0, what);
      const moved = [c.balance(0, USER) - before[0], c.balance(1, USER) - before[1]];
      const o = x.out.map(BigInt);
      const expected = x.kind === 3 ? [o[0] + o[2], o[1] + o[3]]
        : x.kind === 4 ? (x.flags & 1 ? [-o[0], o[1]] : [o[0], -o[1]])
        : [-o[0], -o[1]];
      assert.deepEqual(moved, expected, what);
    }
    assert.equal(hash(c.words()), BigInt(x.hash), `the pool's words after ${what}`);
    replayed++;
  }
}
console.log(`replayed ${replayed} actions on ${vectors.length} pools, ${refusedAlike} of them refused with the same number as native`);

// Attacks.
const v = vectors[0];
// A call to an address without code succeeds and answers nothing: such a "token" would be paid with air.
const withTokens = (a, b) => [...create(v).slice(0, 50), ...a, ...b];
for (const [what, a, b] of [["token 0 has no code", THIEF, TOKENS[1]], ["token 1 has no code", TOKENS[0], THIEF], ["one token twice", TOKENS[0], TOKENS[0]]]) {
  assert.equal(chain().send(USER, withTokens(a, b)).code, 303, what);
}
const c = chain();
assert.equal(c.send(USER, create(v)).status, 0);
assert.notEqual(c.send(THIEF, create(v)).status, 0, "create twice");
const open = v.actions[0];
assert.equal(c.send(USER, encode(open)).status, 0);
const remove = [3, open.slot, ...le(open.size, 16), ...u64(0), ...u64(0)];
const same = () => [hash(c.words()), c.balance(0, SELF), c.balance(1, SELF)].join();
let before = same();
assert.equal(c.send(THIEF, remove).code, 216, "another caller removes the position");
assert.equal(same(), before);
assert.equal(c.send(USER, [4, 3, ...u64(1), ...le(0, 16), ...u64(0)]).code, 217, "a swap that takes the input and gives nothing");
assert.equal(same(), before);
c.state.refuseTransfers = true;
assert.equal(c.send(USER, remove).code, 301, "a token that answers false");
assert.equal(same(), before);
c.state.refuseTransfers = false;
let inner;
c.state.reenter = () => {
  c.state.reenter = null;
  // The inner call sees the lock that the outer one has written and flushed.
  inner = c.send(USER, remove);
};
assert.equal(c.send(USER, remove).status, 0);
assert.equal(inner.code, 302, "a token that calls back in");
c.state.value = 1;
assert.equal(c.send(USER, encode(open)).code, 300, "a call that sends ether");
c.state.value = 0;
assert.equal(c.send(USER, [9, 0]).code, 300, "an unknown call");
assert.equal(c.send(USER, [4, 3, 1]).code, 300, "short calldata");
console.log("11 attacks refused");
console.log(`hostio: ${c.hooksUsed.load} storage loads and ${c.hooksUsed.store} storage writes in the attack run`);
