#!/usr/bin/env python3
"""build <package> --for sbf|stylus|native|test

sbf     a Solana program (.so) from Blood's LLVM IR, compiled with Solana's LLVM
stylus  an Arbitrum Stylus module (.wasm) whose host functions come from vm_hooks, checked against Nitro's rules
native  an executable, or with --lib a static library and its C header
test    `blood test` on the package and its path dependencies

The sbf path is forked from sbf/build.py of github.com/arihantbansal/blood-token (MIT), see
tool/LICENSE.blood-token. Changed: any package, writable runtime state lives in Solana's heap, traps say
their name, a heap and memory functions, path dependencies, a WebAssembly target.

Paths to the tools come from the environment: LLVM_BIN, SOLANA_LLVM_BIN, BLOOD_CC, BLOOD_WASM_LD. The package is copied with its path dependencies into .build/, so one broken package
never stops another one's build.
"""
import argparse
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tool"
LLVM = Path(os.environ.get("LLVM_BIN", "/opt/homebrew/opt/llvm/bin"))
SOLANA = Path(os.environ.get("SOLANA_LLVM_BIN", Path.home() / ".cache/solana/v1.57/platform-tools/llvm/bin"))
WASM_OPT = shutil.which("wasm-opt")
BLOOD_VERSION = "0.0.25"  # the release everything here is proven on; `blood toolchain install` gets it
HEAP = 0x3_0000_0000
HEAP_END = HEAP + 32 * 1024
STATE_AT = HEAP + 16


def fail(message):
    sys.exit(f"build: {message}")


def run(*args, cwd=None, quiet=True):
    done = subprocess.run([str(a) for a in args], capture_output=True, text=True, stdin=subprocess.DEVNULL, cwd=cwd)
    # Solana's clang reports a too-large stack frame as an error but still exits 0.
    if done.returncode or re.search(r"(^|\s)error:", done.stderr):
        fail(f"{' '.join(str(a) for a in args)}\n{done.stdout}{done.stderr}")
    if not quiet:
        print(done.stdout + done.stderr, end="")
    return done.stdout


# ---------------------------------------------------------------- staging

def closure(package):
    """The package directory and every `path:` dependency of it, transitively."""
    seen, todo = [], [package]
    while todo:
        here = todo.pop().resolve()
        if here in seen:
            continue
        manifest = here / "package.blood"
        if not manifest.is_file():
            fail(f"no package.blood in {here}")
        if ROOT not in here.parents:
            fail(f"{here} is outside {ROOT}")
        seen.append(here)
        text = re.sub(r"//.*", "", manifest.read_text())
        todo += [here / p for p in re.findall(r'path:\s*"([^"]+)"', text)]
    return seen


def stage(package, target):
    packages = closure(package)
    name = re.sub(r"\W+", "-", str(packages[0].relative_to(ROOT))) + "-" + target
    where = ROOT / ".build" / name
    for old in where.glob("*"):  # keep the store (.blood), renew the sources
        if old.name != ".blood":
            shutil.rmtree(old) if old.is_dir() else old.unlink()
    members = []
    for source in packages:
        relative = source.relative_to(ROOT)
        members.append(str(relative))
        others = [p.parent for p in source.rglob("package.blood") if p.parent != source]
        for file in source.rglob("*"):
            if file.suffix not in (".blood", ".c", ".h") or not file.is_file():
                continue
            if any(part.startswith(".") for part in file.relative_to(source).parts):
                continue
            if any(o in file.parents for o in others):
                continue
            copy = where / relative / file.relative_to(source)
            copy.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(file, copy)
    listed = ", ".join(f'"{m}"' for m in members)
    (where / "workspace.blood").write_text(f'Workspace {{\n    toolchain: "{BLOOD_VERSION}"\n    members: [{listed}]\n}}\n')
    return where, where / members[0]


def entry_of(package_dir):
    text = (package_dir / "package.blood").read_text()
    found = re.search(r'entry:\s*"([^"]+)"', text)
    return found[1] if found else None


def add_main(package_dir, export):
    """Blood compiles only what `main` reaches, so a generated `main` mentions the export."""
    entry = entry_of(package_dir)
    if not entry or not entry.endswith(".main"):
        fail('package.blood needs entry: "<namespace>.main"')
    pattern = re.compile(rf'^@export\("{export}"\)\s*\n\s*pub fn (\w+)\(', re.M)
    for file in sorted(package_dir.rglob("*.blood")):
        text = file.read_text()
        if found := pattern.search(text):
            namespace = re.findall(r"^namespace\s+([\w.]+)", text[: found.start()], re.M)
            if not namespace:
                fail(f"{file.name}: declare a namespace above @export")
            call = f"{namespace[-1]}.{found[1]}(0)"
            (package_dir / "zz_build_main.blood").write_text(
                f"namespace {entry[:-5]}\n\npub fn main() {{ if std.perf.now_ns() == 0 {{ let _ = {call} }} }}\n"
            )
            return entry
    fail(f'no `@export("{export}") pub fn` in {package_dir.name}')


def emit_ir(where, entry, triple):
    out = where / "ir"
    run("blood", "build", entry, "--target", triple, "--emit", "ir", "-o", out, cwd=where)
    return sorted(out.glob("*.ll"))


def link_ir(where, files):
    linked = where / "linked.ll"
    run(LLVM / "llvm-link", "-S", *files, "-o", linked)
    return linked.read_text()


def shake(where, ir, keep, passes="internalize,globaldce"):
    source, final = where / "in.ll", where / "out.ll"
    source.write_text(ir)
    api = "-internalize-public-api-list=" + ",".join(keep)
    run(LLVM / "opt", "-S", f"-passes={passes}", api, source, "-o", final)
    return final.read_text()


def strip_host_attributes(ir):
    ir = re.sub(r"^target (triple|datalayout).*\n", "", ir, flags=re.M)
    ir = re.sub(r'"(target-cpu|target-features|tune-cpu|probe-stack|stack-probe-size|frame-pointer)"="[^"]*"', "", ir)
    return ir


# ---------------------------------------------------------------- Solana

def size_of(ty):
    ty = ty.strip()
    if found := re.match(r"\[(\d+) x (.*)\]$", ty):
        return int(found[1]) * size_of(found[2])
    return {"i1": 1, "i8": 1, "i32": 4, "i64": 8, "ptr": 8}.get(ty)


def place_state(ir, host_rt):
    """A Solana program has no writable globals. Blood's runtime counters move to the start of the heap."""
    ir = re.sub(r"thread_local(\([a-z]+\))? ", "", ir)
    ir = re.sub(
        r'call [\w() ]*?ptr @llvm\.threadlocal\.address\.p0\(ptr [^@]*(@[\w.$"]+)\)', r"getelementptr i8, ptr \1, i64 0", ir
    )
    ir = re.sub(r"^declare .*@llvm\.threadlocal.*\n", "", ir, flags=re.M)
    ir = re.sub(r"\b(store|load) volatile ([^\n]*ptr %cs_save\b)", r"\1 \2", ir)
    at, inits, addresses = STATE_AT, [], {}
    for name, ty in re.findall(r"^(@__blood_[\w.]+) = external [^\n]*?\bglobal (\[[^\]]*\]|\w+)", ir, flags=re.M):
        size = size_of(ty)
        if size is None:
            fail(f"do not know the size of {name}: {ty}")
        address = f"inttoptr (i64 {at} to ptr)"
        addresses[name] = address
        ir = re.sub(rf"^{re.escape(name)} = external .*\n", "", ir, flags=re.M)
        ir = re.sub(rf"{re.escape(name)}(?![\w.])", address, ir)
        start = re.search(rf"^{re.escape(name)} = [^\n]*?\bglobal i64 (-?\d+)", host_rt, flags=re.M)
        if start and start[1] != "0":
            inits.append(f"  store i64 {start[1]}, ptr {address}")
        if name == "@__blood_rt_tls":
            inits.append(f"  store i64 4294967296, ptr {address}")
        at += (size + 15) // 16 * 16
    return arena(ir, inits, addresses, at)


def arena(ir, inits, addresses, floor):
    """`provide { std.mem.Arena }` is Blood's bump allocator. It gets the rest of the 32 KiB heap region."""
    floor = (floor + 63) // 64 * 64
    ir = re.sub(r"^(@__blood_arena_cap = )external hidden (.*?)constant i64(.*)$",
                rf"\1internal \2constant i64 {HEAP_END - floor}\3", ir, flags=re.M)
    # Blood's way to grow an arena is mmap; on Solana a full arena ends the transaction.
    ir = re.sub(
        r'^(define [^\n]*@"blood\$std\.rt\.arena_slow\$\w+"\([^\n]*\{)\n.*?^\}',
        lambda m: m[1] + "\n  call void @__blood_trap_arena_out_of_memory(ptr null)\n  unreachable\n}",
        ir, flags=re.M | re.S)
    if "@__blood_trap_arena_out_of_memory(" in ir and not re.search(r"^declare [^\n]*@__blood_trap_arena_out_of_memory\(", ir, re.M):
        ir += "\ndeclare void @__blood_trap_arena_out_of_memory(ptr)\n"
    if base := addresses.get("@__blood_arena_base"):
        inits.append(f"  store ptr inttoptr (i64 {floor} to ptr), ptr {base}")
    mark = addresses.get("@__blood_arena_wm")
    restore = f"  store i64 %mark, ptr {mark}\n  ret void" if mark else "  ret void"
    ir = re.sub(r"^declare [^\n@]*void @__blood_arena_restore\(i64[^\n]*$",
                lambda m: f"define internal void @__blood_arena_restore(i64 %mark) {{\n{restore}\n}}", ir, flags=re.M)
    ir = re.sub(r"^declare [^\n@]*void @__blood_arena_foreign_exit\(\)[^\n]*$",
                "define internal void @__blood_arena_foreign_exit() {\n  ret void\n}", ir, flags=re.M)
    return ir, inits


def solana_traps(ir):
    """Every Blood trap ends the transaction and says which one; blame and export bookkeeping do nothing."""
    texts = []

    def define(found):
        name, args = found[1], found[2]
        if name.startswith("__blood_trap_"):
            short = name[len("__blood_trap_"):]
            line = f"blood trap: {short}"
            texts.append(f'@.trap.{short} = private constant [{len(line)} x i8] c"{line}"')
            body = f"  call void @sol_log_(ptr @.trap.{short}, i64 {len(line)})\n  call void @abort()\n  unreachable"
        else:
            body = "  ret void"
        return f"define internal void @{name}({args}) {{\n{body}\n}}"

    ir = re.sub(
        r"^declare [^\n@]*void @(__blood_(?:trap_\w+|blame|export_enter|export_leave))\((.*?)\)[^)\n]*$",
        define, ir, flags=re.M,
    )
    extra = texts + ["declare void @abort() noreturn"]
    if "@sol_log_(" in ir and not re.search(r"^declare [^\n]*@sol_log_\(", ir, re.M):
        extra.append("declare void @sol_log_(ptr, i64)")
    elif texts and "@sol_log_(" not in ir.split("define internal")[0]:
        extra.append("declare void @sol_log_(ptr, i64)")
    declared = re.search(r"^declare [^\n]*@sol_log_\(", ir, re.M)
    if declared and "declare void @sol_log_(ptr, i64)" in extra:
        extra.remove("declare void @sol_log_(ptr, i64)")
    return ir + "\n" + "\n".join(extra) + "\n"


def build_sbf(where, package_dir, out):
    entry = add_main(package_dir, "entrypoint")
    shards = emit_ir(where, entry, "linux-arm64")
    host_rt = "".join(p.read_text() for p in shards if p.name.endswith("-rt.ll"))
    ir = link_ir(where, [p for p in shards if not p.name.endswith("-rt.ll")])
    ir = re.sub(r"^@llvm\.global_ctors.*\n", "", ir, flags=re.M)
    ir = strip_host_attributes(ir)
    # BPF is the closest target stock LLVM knows; Solana's clang sets the real one.
    ir = 'target datalayout = "e-m:e-p:64:64-i64:64-i128:128-n32:64-S128"\ntarget triple = "bpfel"\n' + ir
    ir = shake(where, ir, ["entrypoint"])
    ir, inits = place_state(ir, host_rt)
    ir = solana_traps(ir)
    if inits:
        ir, count = re.subn(
            r"^(define [^\n]*@entrypoint\([^\n]*\{\n(?:[\w.]+:[^\n]*\n)?)",
            lambda m: m[1] + "\n".join(inits) + "\n", ir, count=1, flags=re.M,
        )
        if not count:
            fail("no `entrypoint` to initialise the runtime state in")
    ir = shake(where, ir, ["entrypoint"], "internalize,globaldce,default<O3>,globaldce")
    # Padding between functions is zero bytes, which Solana's verifier rejects as an unknown opcode.
    ir = re.sub(r"^(define [^\n]*) align \d+(?=(?: ![\w.]+ !\d+)* \{$)", r"\1", ir, flags=re.M)
    if not re.search(r"^define .*@entrypoint\(", ir, flags=re.M):
        fail("no `entrypoint` in the output")
    if state := re.findall(r"^(@\S+) = (?!external)[^\n]*?\bglobal\b", ir, flags=re.M):
        fail(f"Solana programs cannot have writable globals: {state}")
    if heap := sorted(set(re.findall(r'std\.rt\.(buf_\w+|str_\w*alloc\w*|rt_alloc|str_push_bytes|str_clone_val)', ir))):
        fail("this program uses Blood's host allocator (Vec, Map, Box or a built str), which does not exist on Solana;\n"
             "  keep state in accounts, use fixed arrays, or std.slice.new inside `provide { std.mem.Arena }`: "
             + ", ".join(heap))
    if re.search(r'\basm [^"\n]*"[^"]', ir) or "llvm.aarch64" in ir:
        fail("the program contains Arm-only code")
    final = where / "program.ll"
    final.write_text(re.sub(r"^target (triple|datalayout).*\n", "", ir, flags=re.M))
    flags = ["--target=sbf-solana-solana", "-mcpu=generic", "-O3", "-fPIC", "-ffunction-sections", "-fdata-sections", "-w"]
    obj, rt, so = where / "program.o", where / "rt.o", out / f"{package_dir.name}.so"
    run(SOLANA / "clang", *flags, "-c", "-x", "ir", final, "-o", obj)
    run(SOLANA / "clang", *flags, "-fno-builtin", "-fvisibility=hidden", "-c", TOOL / "sbf/rt.c", "-o", rt)
    run(SOLANA / "ld.lld", "-z", "notext", "-shared", "--Bdynamic", "--gc-sections", "-s", TOOL / "sbf/program.ld",
        "--entry", "entrypoint", "-o", so, obj, rt)
    # Checked last because LLVM can still add calls, such as memcpy, while generating code.
    symbols = run(SOLANA / "llvm-readelf", "--dyn-syms", "--wide", so)
    unknown = {s for s in re.findall(r" UND (\S+)", symbols) if not s.startswith("sol_") and s != "abort"}
    if unknown:
        so.unlink()
        fail(f"the program calls {sorted(unknown)}, which Solana does not provide")
    print(f"{so.relative_to(ROOT)}: {so.stat().st_size:,} bytes")


# ---------------------------------------------------------------- Stylus

def vm_hooks(ir):
    """`extern service` symbols named vm_hooks__x become the import vm_hooks.x."""
    attributes = []

    def tag(found):
        number = 9000 + len(attributes)
        attributes.append(f'attributes #{number} = {{ "wasm-import-module"="vm_hooks" "wasm-import-name"="{found[2]}" }}')
        return f"{found[1]}@vm_hooks__{found[2]}({found[3]}) #{number}"

    ir = re.sub(r"^(declare [^\n@]*)@vm_hooks__(\w+)\(([^)]*)\)[^\n]*$", tag, ir, flags=re.M)
    return ir + "\n" + "\n".join(attributes) + "\n"


def build_stylus(where, package_dir, out):
    import stylus_check

    entry = add_main(package_dir, "user_entrypoint")
    ir = link_ir(where, emit_ir(where, entry, "wasm32-unknown-unknown"))
    ir = re.sub(r"^@llvm\.(global_ctors|used|compiler\.used).*\n", "", ir, flags=re.M)
    head = "\n".join(re.findall(r"^target .*", ir, flags=re.M)[:2])
    ir = head + "\n" + strip_host_attributes(ir)
    ir = vm_hooks(ir)
    libcalls = ["memcpy", "memmove", "memset", "memcmp", "__multi3", "__ashlti3", "__lshrti3", "__udivti3", "__umodti3"]
    ir = shake(where, ir, ["user_entrypoint", *libcalls])
    final = where / "program.ll"
    final.write_text(ir)
    obj, wasm = where / "program.o", out / f"{package_dir.name}.wasm"
    cpu = ["-mcpu=mvp", "-msign-ext", "-mmutable-globals", "-mbulk-memory", "-mno-simd128", "-mno-reference-types",
           "-mno-multivalue"]
    wasm_ld = os.environ.get("BLOOD_WASM_LD") or shutil.which("wasm-ld") or fail("set BLOOD_WASM_LD to a wasm-ld")
    run(LLVM / "clang", "--target=wasm32-unknown-unknown", *cpu, "-Oz", "-ffunction-sections", "-fdata-sections",
        "-Wno-override-module", "-c", "-x", "ir", final, "-o", obj)

    def link(memory_flags, extra):
        run(wasm_ld, "--no-entry", "--export=user_entrypoint", "--export-memory", "--gc-sections", "--strip-all",
            "-z", "stack-size=16384", *memory_flags, "-o", wasm, obj, *extra)

    link([], [])
    if stylus_check.grows_memory(wasm.read_bytes()):
        # Stylus prices heap growth through this import; a module that can grow has to declare it.
        marker = where / "mark_used.o"
        run(LLVM / "clang", "--target=wasm32-unknown-unknown", *cpu, "-Oz", "-c", TOOL / "stylus/mark_used.c", "-o", marker)
        link(["--export=mark_used"], [marker])
    else:
        pages = stylus_check.pages(wasm.read_bytes())
        link([f"--initial-memory={pages * 65536}", f"--max-memory={pages * 65536}"], [])
    if WASM_OPT:
        run(WASM_OPT, "-Oz", "--mvp-features", "--enable-sign-ext", "--enable-mutable-globals",
            "--enable-bulk-memory-opt", "--strip-producers", "--strip-target-features", wasm, "-o", wasm)
    size = run("node", "-e",
               "const z=require('zlib'),b=require('fs').readFileSync(process.argv[1]);console.log(z.brotliCompressSync("
               "b,{params:{[z.constants.BROTLI_PARAM_QUALITY]:11}}).length)", wasm).strip()
    report = stylus_check.check(wasm.read_bytes(), int(size))
    print(f"{wasm.relative_to(ROOT)}: {wasm.stat().st_size:,} bytes, {int(size):,} after brotli (quality 11)")
    print(f"imports: {' '.join(report['imports'])}")
    print(f"exports: {' '.join(report['exports'])}")
    if report["errors"]:
        wasm.unlink()
        fail("Stylus would refuse this module:\n  " + "\n  ".join(report["errors"]))
    print("stylus rules: ok (tool/stylus_check.py, not an activation on a node)")


# ---------------------------------------------------------------- native and test

def build_native(where, package_dir, out, lib):
    entry = entry_of(package_dir)
    name = package_dir.name
    if lib:
        if not entry:
            fail("a library still needs an entry namespace in package.blood")
        if not any(re.search(r"^pub fn main\(", p.read_text(), re.M) for p in package_dir.rglob("*.blood")):
            (package_dir / "zz_build_main.blood").write_text(f"namespace {entry[:-5]}\n\npub fn main() {{}}\n")
        target = out / f"lib{name}.a"
        run("blood", "build", entry, "--emit", "staticlib", "--emit-header", out / f"{name}.h", "-o", target, cwd=where)
    else:
        if not entry:
            fail("package.blood needs an entry")
        target = out / name
        run("blood", "build", entry, "--release", "-o", target, cwd=where)
    print(f"{target.relative_to(ROOT)}: {target.stat().st_size:,} bytes")


def main():
    os.environ.setdefault("BLOOD_CC", str(LLVM / "clang"))
    parser = argparse.ArgumentParser(prog="build.py", description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    parser.add_argument("package", help="folder with package.blood")
    parser.add_argument("--for", dest="target", required=True, choices=["sbf", "stylus", "native", "test"])
    parser.add_argument("--lib", action="store_true", help="native: a static library and header")
    parser.add_argument("--out", help="output folder (default <package>/out)")
    args, rest = parser.parse_known_args()
    if rest and args.target != "test":
        fail(f"unknown arguments {rest}")
    package = Path(args.package).resolve()
    where, package_dir = stage(package, args.target)
    out = (Path(args.out).resolve() if args.out else package / "out")
    if args.target == "test":
        done = subprocess.run(["blood", "test", *rest], cwd=package_dir, stdin=subprocess.DEVNULL)
        sys.exit(done.returncode)
    out.mkdir(parents=True, exist_ok=True)
    if args.target == "sbf":
        build_sbf(where, package_dir, out)
    elif args.target == "stylus":
        build_stylus(where, package_dir, out)
    else:
        build_native(where, package_dir, out, args.lib)
    shutil.rmtree(where / "ir", ignore_errors=True)


if __name__ == "__main__":
    main()
