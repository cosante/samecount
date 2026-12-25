"""Runs the recorded ladder of swaps twice, on the native library and on the Solana program, and
writes what each one answered: native.json, chain.json, raydium.json. Neither side sees the other.

From brand/: python3 src/record/record.py
Needs the build outputs of clmm (libnative.a, sbf.so, vectors.json), a C compiler and Node.
FENCE=<sandbox script> runs everything that executes built code through it: FENCE <folder> <command>.
"""
import json
import os
import re
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
BRAND = HERE.parent.parent
CLMM = BRAND.parent / "clmm"
TMP = BRAND / ".tmp"


def run(args, feed=None):
    fence = [os.environ["FENCE"], str(BRAND)] if os.environ.get("FENCE") else []
    return subprocess.run(fence + args, input=feed, capture_output=True, text=True, check=True).stdout


def operations(pool):
    """The inputs of the last recorded pool, in the word order of clmm/native/abi.blood."""
    split = lambda n: [int(n) & (2**64 - 1), int(n) >> 64]
    lines = [[0, pool["spacing"], pool["fee"], pool["protocol"], pool["fund"], pool["feeOn"], *split(pool["price"])]]
    for x in pool["actions"]:
        if x["kind"] == 1:
            lines.append([1, x["slot"], 1, x["lower"], x["upper"], *split(x["size"]), x["b0"], x["b1"]])
        else:
            lines.append([4, x["amount"], *split(x["size"]), x["flags"] & 1, x["flags"] >> 1])
    return "".join(f"{op} {len(rest)} {' '.join(map(str, rest))}\n" for op, *rest in lines)


def native(pool):
    TMP.mkdir(exist_ok=True)
    binary = str(TMP / "native")
    run(["cc", "-O2", "-I", str(CLMM / "native/out"), str(HERE / "native.c"), str(CLMM / "native/out/libnative.a"), "-o", binary])
    swaps = [x for x in pool["actions"] if x["kind"] == 4]
    rows = [line.split() for line in run([binary], operations(pool)).split("\n") if line]
    if len(rows) != len(swaps):
        raise SystemExit("the native build answered a different number of swaps")
    return [{"amounts": [a, b], "hash": h} for a, b, h in rows]


def main():
    pool = json.loads((CLMM / "out/vectors.json").read_text())[-1]
    (HERE / "native.json").write_text(json.dumps(native(pool), indent=1) + "\n")
    print(run(["node", str(HERE / "chain.mjs")]).strip())
    printed = run(["node", str(CLMM / "sbf/raydium.mjs"), str(CLMM / "out/raydium_clmm.so")])
    units = [{"ticks": int(t), "units": int(u)} for t, u in re.findall(r"^\s+(\d+) \| (\d+) \|", printed, re.M)]
    if "moved the same amounts" not in printed or not units:
        raise SystemExit("Raydium's replay did not confirm the amounts:\n" + printed)
    (HERE / "raydium.json").write_text(json.dumps(units, indent=1) + "\n")
    print(f"raydium: {len(units)} swaps")


if __name__ == "__main__":
    main()
