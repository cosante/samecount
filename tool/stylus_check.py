"""Checks a .wasm against the rules Nitro applies when a Stylus program is activated.

Read from github.com/OffchainLabs/nitro at b72783f5 (crates/prover/src/...):
  binary.rs parse_with_limits  features: no SIMD, reference types, threads, tail calls, exceptions, memory64,
                               multi-memory, GC; sign extension, saturating truncation, mutable globals and
                               bulk memory are on; multi-value is off from Stylus version 3; imports are
                               functions only; no name starts with "stylus"; no export is named like an import
  binary.rs parse_user         exported memory named "memory" of at most 128 pages (arbos/programs/params.go
                               initialPageLimit); memories 1, datas 128, elements 128, exports 1024,
                               functions 4096, globals 32768, imports 513, locals 348, ops per body 65536,
                               table entries 4096, names 512 bytes; no start function;
                               user_entrypoint (i32) -> i32
  programs/meter.rs            floating point opcodes have no price (refused); of bulk memory only
                               memory.copy and memory.fill have one
  programs/heap.rs             a memory whose maximum is not its initial size needs the import
                               vm_hooks.pay_for_memory_grow (i32)
  arbos/programs/params.go     at most 128 KiB decompressed before ArbOS 60, 256 KiB after
  EIP-170                      the deployed code, which is the brotli output plus a 4-byte prefix, is at most
                               24,576 bytes (fragmented programs from ArbOS 60 are not considered)
Not checked here: stack depth and frame size (programs/depth.rs), ink price, the list of hooks' signatures,
and activation on a real node.
"""


class Reader:
    def __init__(self, data, at=0):
        self.data, self.at = data, at

    def byte(self):
        self.at += 1
        return self.data[self.at - 1]

    def take(self, n):
        self.at += n
        return self.data[self.at - n:self.at]

    def uint(self):
        value = shift = 0
        while True:
            b = self.byte()
            value |= (b & 0x7F) << shift
            shift += 7
            if not b & 0x80:
                return value

    def name(self):
        return self.take(self.uint()).decode()

    def done(self):
        return self.at >= len(self.data)


def sections(wasm):
    if wasm[:8] != b"\0asm\x01\0\0\0":
        raise ValueError("not a version 1 WebAssembly module")
    r = Reader(wasm, 8)
    while not r.done():
        kind = r.byte()
        yield kind, Reader(r.take(r.uint()))


def limits(r):
    flag = r.uint()
    low = r.uint()
    return flag, low, r.uint() if flag & 1 else None


def memory_of(wasm):
    for kind, r in sections(wasm):
        if kind == 5 and r.uint():
            return limits(r)
    return 0, 0, None


def pages(wasm):
    return memory_of(wasm)[1]


ONE_INDEX = {0x0C, 0x0D, 0x10, 0x20, 0x21, 0x22, 0x23, 0x24, 0x41, 0x42}
PLAIN = {0x00, 0x01, 0x05, 0x0B, 0x0F, 0x1A, 0x1B} | set(range(0x45, 0x5B)) | set(range(0x67, 0x8B)) \
    | {0xA7, 0xAC, 0xAD} | set(range(0xC0, 0xC5))
FLOAT = {0x2A, 0x2B, 0x38, 0x39, 0x43, 0x44} | set(range(0x5B, 0x67)) | set(range(0x8B, 0xA7)) \
    | set(range(0xA8, 0xAC)) | set(range(0xAE, 0xC0))


def opcodes(r, end):
    """Yields every opcode of a function body; an opcode Stylus does not take is yielded as a reason."""
    while r.at < end:
        op = r.byte()
        if op in FLOAT:
            yield op, f"floating point opcode 0x{op:02x}"
            if op in (0x2A, 0x2B, 0x38, 0x39):
                r.uint(), r.uint()
            elif op in (0x43, 0x44):
                r.take(4 if op == 0x43 else 8)
        elif op in PLAIN:
            yield op, None
        elif op in (0x02, 0x03, 0x04):
            block = r.byte()
            yield op, None if block in (0x40, 0x7F, 0x7E) else f"block type 0x{block:02x} (float, vector or multi-value)"
        elif op in ONE_INDEX:
            r.uint()
            yield op, None
        elif 0x28 <= op <= 0x3E:
            r.uint(), r.uint()
            yield op, None
        elif op == 0x0E:
            for _ in range(r.uint() + 1):
                r.uint()
            yield op, None
        elif op == 0x11:
            r.uint(), r.uint()
            yield op, None
        elif op in (0x3F, 0x40):
            r.uint()
            yield op, None
        elif op == 0xFC:
            sub = r.uint()
            if sub == 10:
                r.uint(), r.uint()
            elif sub == 11:
                r.uint()
            yield (0xFC, sub), None if sub in (10, 11) else f"opcode 0xfc {sub}"
            if sub not in (10, 11):
                return
        else:
            yield op, f"opcode 0x{op:02x} (not MVP or sign extension)"
            return


def bodies(wasm):
    for kind, r in sections(wasm):
        if kind == 10:
            for _ in range(r.uint()):
                size = r.uint()
                end = r.at + size
                locals_count = 0
                types = []
                for _ in range(r.uint()):
                    locals_count += r.uint()
                    types.append(r.byte())
                yield locals_count, types, list(opcodes(r, end))
                r.at = end


def grows_memory(wasm):
    return any(op == 0x40 for _, _, ops in bodies(wasm) for op, _ in ops)


def check(wasm, compressed):
    errors, imports, exports, types, functions = [], [], {}, [], []
    memory = None
    for kind, r in sections(wasm):
        if kind == 1:
            for _ in range(r.uint()):
                r.byte()
                params = list(r.take(r.uint()))
                results = list(r.take(r.uint()))
                types.append((params, results))
                if len(results) > 1:
                    errors.append("multi-value function type")
                if set(params + results) - {0x7F, 0x7E}:
                    errors.append("a function type with a float, vector or reference")
        elif kind == 2:
            for _ in range(r.uint()):
                module, name, what = r.name(), r.name(), r.byte()
                if what != 0:
                    errors.append(f"import {module}.{name} is not a function")
                    break
                functions.append(r.uint())
                imports.append((module, name))
        elif kind == 3:
            count = r.uint()
            if count > 4096:
                errors.append(f"{count} functions, at most 4096")
            functions += [r.uint() for _ in range(count)]
        elif kind == 4:
            for _ in range(r.uint()):
                r.byte()
                if limits(r)[1] > 4096:
                    errors.append("more than 4096 table entries")
        elif kind == 5:
            count = r.uint()
            if count != 1:
                errors.append(f"{count} memories, exactly 1")
            memory = limits(r) if count else None
        elif kind == 6 and r.uint() > 32768:
            errors.append("more than 32768 globals")
        elif kind == 7:
            for _ in range(r.uint()):
                name = r.name()
                exports[name] = (r.byte(), r.uint())
        elif kind == 8:
            errors.append("a start function")
        elif kind == 9 and r.uint() > 128:
            errors.append("more than 128 element segments")
        elif kind == 11 and r.uint() > 128:
            errors.append("more than 128 data segments")
    for module, name in imports:
        if module != "vm_hooks":
            errors.append(f"import {module}.{name}: only vm_hooks is provided")
        if name.startswith("stylus") or name in {e.rsplit('__')[-1] for e in exports}:
            errors.append(f"reserved or re-exported name {name}")
    if len(imports) > 513 or len(exports) > 1024:
        errors.append("too many imports or exports")
    if any(n.startswith("stylus") or len(n) > 512 for n in exports):
        errors.append("a reserved or too long export name")
    if exports.get("memory", (None,))[0] != 2:
        errors.append('no exported memory named "memory"')
    if extra := set(exports) - {"memory", "user_entrypoint", "mark_used"}:
        errors.append(f"unexpected exports {sorted(extra)}")
    entry = exports.get("user_entrypoint")
    if not entry or entry[0] != 0 or types[functions[entry[1]]] != ([0x7F], [0x7F]):
        errors.append("user_entrypoint (i32) -> i32 is missing")
    if memory:
        _, low, high = memory
        if low > 128:
            errors.append(f"{low} memory pages, at most 128")
        if high != low and ("vm_hooks", "pay_for_memory_grow") not in imports:
            errors.append("memory can grow but vm_hooks.pay_for_memory_grow is not imported")
    for locals_count, local_types, ops in bodies(wasm):
        if locals_count > 348:
            errors.append(f"{locals_count} locals in a function, at most 348")
        if set(local_types) - {0x7F, 0x7E}:
            errors.append("a float, vector or reference local")
        if len(ops) > 65536:
            errors.append(f"{len(ops)} opcodes in a function, at most 65536")
        errors += [reason for _, reason in ops if reason]
    if len(wasm) > 128 * 1024:
        errors.append(f"{len(wasm)} bytes, at most 131072 before ArbOS 60")
    if compressed + 4 > 24576:
        errors.append(f"{compressed} compressed bytes, at most 24572 for one contract")
    return {
        "errors": sorted(set(errors)),
        "imports": [f"{m}.{n}" for m, n in imports],
        "exports": sorted(exports),
    }
