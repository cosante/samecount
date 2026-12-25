// A Stylus host for the pool's tests: chain/stylus/mock.mjs (the shared mock, same revert rule) plus
// what this program needs and the shared one lacks: `contract_address`, two ERC-20 tokens behind
// `call_contract`, and a count of storage reads and writes. A mock: no gas, no ink, no ArbOS.
import { readFileSync } from "node:fs";
import { keccak_256 } from "@noble/hashes/sha3";

const hex = (b) => Buffer.from(b).toString("hex");
export const CONTRACT = Buffer.alloc(20, 0xcc);

export function chain(wasmPath, tokenAddresses) {
  const module = new WebAssembly.Module(readFileSync(wasmPath));
  let storage = new Map();
  let balances = new Map(); // "token:holder" -> BigInt
  const state = { time: 1_700_000_000n, loads: 0, stores: 0, beforeTransfer: null, value: 0n, answerFalse: false };
  const key = (token, who) => `${hex(token)}:${hex(who)}`;

  function erc20(token, data) {
    const selector = hex(data.subarray(0, 4));
    const address = (at) => data.subarray(at + 12, at + 32);
    const amount = (at) => BigInt("0x" + hex(data.subarray(at, at + 32)));
    let from, to, value;
    if (selector === "23b872dd") [from, to, value] = [address(4), address(36), amount(68)];
    else if (selector === "a9059cbb") [from, to, value] = [CONTRACT, address(4), amount(36)];
    else return null;
    const has = balances.get(key(token, from)) ?? 0n;
    if (has < value) return null;
    balances.set(key(token, from), has - value);
    balances.set(key(token, to), (balances.get(key(token, to)) ?? 0n) + value);
    return Buffer.concat([Buffer.alloc(31), Buffer.from([1])]);
  }

  function execute(from, data) {
    let mem, result = Buffer.alloc(0), returned = Buffer.alloc(0);
    const cache = new Map();
    const u8 = (p, n) => new Uint8Array(mem.buffer, p >>> 0, n >>> 0);
    const flush = (clear) => { for (const [k, v] of cache) storage.set(k, v); if (clear) cache.clear(); };
    const hooks = {
      read_args: (p) => u8(p, data.length).set(data),
      write_result: (p, n) => { result = Buffer.from(u8(p, n)); },
      storage_load_bytes32: (k, d) => {
        const at = hex(u8(k, 32));
        state.loads += 1;
        u8(d, 32).set(cache.get(at) ?? storage.get(at) ?? new Uint8Array(32));
      },
      storage_cache_bytes32: (k, v) => { state.stores += 1; cache.set(hex(u8(k, 32)), u8(v, 32).slice()); },
      storage_flush_cache: (clear) => flush(clear),
      msg_sender: (p) => u8(p, 20).set(from),
      msg_value: (p) => { u8(p, 32).fill(0); u8(p, 32)[31] = Number(state.value & 0xffn); },
      account_code_size: (p) => (tokenAddresses.some((t) => t.equals(Buffer.from(u8(p, 20)))) ? 100 : 0),
      contract_address: (p) => u8(p, 20).set(CONTRACT),
      block_timestamp: () => state.time,
      native_keccak256: (p, n, d) => u8(d, 32).set(keccak_256(u8(p, n).slice())),
      pay_for_memory_grow: () => {},
      call_contract: (to, p, n, _value, _gas, lenPtr) => {
        const target = Buffer.from(u8(to, 20)), calldata = Buffer.from(u8(p, n));
        if (state.beforeTransfer) state.beforeTransfer();
        const known = tokenAddresses.some((t) => t.equals(target));
        // As on the EVM, a call to an address without code succeeds and answers nothing.
        const answer = !known ? Buffer.alloc(0) : state.answerFalse ? Buffer.alloc(32) : erc20(target, calldata);
        returned = answer ?? Buffer.alloc(0);
        new DataView(mem.buffer).setUint32(lenPtr >>> 0, returned.length, true);
        return answer ? 0 : 1;
      },
      read_return_data: (d, offset, size) => {
        const part = returned.subarray(offset, offset + size);
        u8(d, part.length).set(part);
        return part.length;
      },
    };
    const imports = { vm_hooks: {} };
    for (const i of WebAssembly.Module.imports(module)) {
      if (!hooks[i.name]) throw new Error(`the mock host has no ${i.name}`);
      imports.vm_hooks[i.name] = hooks[i.name];
    }
    const instance = new WebAssembly.Instance(module, imports);
    mem = instance.exports.memory;
    const status = instance.exports.user_entrypoint(data.length);
    if (status === 0) flush(false);
    return { status, result };
  }

  return {
    state,
    mint: (token, who, amount) => balances.set(key(token, who), (balances.get(key(token, who)) ?? 0n) + amount),
    balanceOf: (token, who) => balances.get(key(token, who)) ?? 0n,
    send(from, data) {
      const before = [new Map(storage), new Map(balances)];
      try {
        const out = execute(from, Buffer.from(data));
        if (out.status !== 0) [storage, balances] = before;
        return out;
      } catch (error) {
        if (!(error instanceof WebAssembly.RuntimeError)) throw error;
        [storage, balances] = before;
        return { status: -1, result: Buffer.alloc(0), trap: error.message };
      }
    },
  };
}
