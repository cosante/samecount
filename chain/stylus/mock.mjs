// A Stylus host small enough to read, for tests. It is a mock: no gas, no ink, no ArbOS. A transaction
// that returns non-zero or traps leaves storage and balances as they were, as the chain's revert does.
import { readFileSync } from "node:fs";
import { keccak_256 } from "@noble/hashes/sha3";

const hex = (b) => Buffer.from(b).toString("hex");
const word = (n) => { const b = Buffer.alloc(32); b.writeBigUInt64BE(BigInt(n), 24); return b; };
export { word };

export function chain(wasmPath) {
  const module = new WebAssembly.Module(readFileSync(wasmPath));
  let storage = new Map();
  let balances = new Map();
  const state = { time: 1_700_000_000n, onCall: null };

  function execute(from, data, value) {
    let mem, result = Buffer.alloc(0), returned = Buffer.alloc(0);
    const cache = new Map();
    const u8 = (p, n) => new Uint8Array(mem.buffer, p >>> 0, n >>> 0);
    const flush = (clear) => { for (const [k, v] of cache) storage.set(k, v); if (clear) cache.clear(); };
    const hooks = {
      read_args: (p) => u8(p, data.length).set(data),
      write_result: (p, n) => { result = Buffer.from(u8(p, n)); },
      storage_load_bytes32: (k, d) => {
        const key = hex(u8(k, 32));
        u8(d, 32).set(cache.get(key) ?? storage.get(key) ?? new Uint8Array(32));
      },
      storage_cache_bytes32: (k, v) => cache.set(hex(u8(k, 32)), u8(v, 32).slice()),
      storage_flush_cache: (clear) => flush(clear),
      msg_sender: (p) => u8(p, 20).set(from),
      msg_value: (p) => u8(p, 32).set(word(value)),
      block_timestamp: () => state.time,
      native_keccak256: (p, n, d) => u8(d, 32).set(keccak_256(u8(p, n).slice())),
      emit_log: () => {},
      pay_for_memory_grow: () => {},
      call_contract: (to, p, n, v, _gas, lenPtr) => {
        const target = Buffer.from(u8(to, 20));
        const amount = BigInt("0x" + hex(u8(v, 32)));
        const calldata = Buffer.from(u8(p, n));
        new DataView(mem.buffer).setUint32(lenPtr >>> 0, 0, true);
        if ((balances.get("contract") ?? 0n) < amount) return 1;
        balances.set("contract", balances.get("contract") - amount);
        balances.set(hex(target), (balances.get(hex(target)) ?? 0n) + amount);
        if (state.onCall) returned = Buffer.from(state.onCall({ to: target, data: calldata, value: amount }) ?? []);
        new DataView(mem.buffer).setUint32(lenPtr >>> 0, returned.length, true);
        return 0;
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
    balanceOf: (who) => balances.get(who === "contract" ? who : hex(who)) ?? 0n,
    send(from, data, value = 0n) {
      const before = [new Map(storage), new Map(balances)];
      balances.set("contract", (balances.get("contract") ?? 0n) + BigInt(value));
      try {
        const out = execute(from, Buffer.from(data), BigInt(value));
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
