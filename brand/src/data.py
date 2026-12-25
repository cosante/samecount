"""Writes screens/data.js from the repository: what each build answered (src/record/) and real
signatures. From brand/: python3 src/record/record.py, then python3 src/data.py"""
import json
import re
from pathlib import Path

BRAND = Path(__file__).resolve().parent.parent
REPO = BRAND.parent
FUNCTIONS = [
    ("bins/core/swap.blood", "quote"), ("bins/core/swap.blood", "swap"), ("bins/core/liquidity.blood", "add"),
    ("perp/core/mandate.blood", "check_fill"), ("maker/engine.blood", "decide"),
    ("clmm/core/pool.blood", "swap"), ("clmm/core/pool.blood", "open"), ("clmm/core/pool.blood", "create"),
    ("bins/sol/state.blood", "load"), ("bins/sol/program.blood", "check_vault"), ("bins/sol/program.blood", "now"),
    ("bins/sol/program.blood", "add"), ("bins/sol/program.blood", "swap"),
    ("perp/venue/sol/program.blood", "run"), ("chain/sol/parse.blood", "parse"),
]


def swaps():
    pool = json.loads((REPO / "clmm/out/vectors.json").read_text())[-1]
    inputs = [a for a in pool["actions"] if a["kind"] == 4]
    native, chain, raydium = (json.loads((BRAND / f"src/record/{n}.json").read_text()) for n in ("native", "chain", "raydium"))
    if not len(inputs) == len(native) == len(chain) == len(raydium):
        raise SystemExit("the recorded runs do not match the ladder: run src/record/record.py")
    rows = []
    for action, bot, program, theirs in zip(inputs, native, chain, raydium):
        if action["ticks"] != theirs["ticks"]:
            raise SystemExit("Raydium's replay is of another ladder: run src/record/record.py")
        a_to_b = bool(action["flags"] & 1)
        paid = 0 if a_to_b else 1
        side = lambda r: {"paid": r["amounts"][paid], "got": r["amounts"][1 - paid], "state": r["hash"]}
        rows.append({"from": "A" if a_to_b else "B", "to": "B" if a_to_b else "A", "ticks": action["ticks"],
                     "bot": side(bot), "program": side(program), "units": program["units"], "raydium": theirs["units"]})
    return rows


def signature(path, name):
    lines = (REPO / path).read_text().splitlines()
    start = next(i for i, l in enumerate(lines) if re.match(rf"(pub |priv )?fn {name}\(", l))
    taken = []
    for line in lines[start:]:
        taken.append(line)
        if line.rstrip().endswith("{") or line.strip().startswith("ensures"):
            break
    text = "\n".join(taken).rstrip(" {")
    needs = re.search(r"needs \{([^}]*)\}", text)
    rights = [r.strip().split(".")[-1] for r in needs.group(1).split(",")] if needs else []
    return {"file": path, "line": start + 1, "name": name, "code": text, "rights": rights}


if __name__ == "__main__":
    data = {"swaps": swaps(), "functions": [signature(*f) for f in FUNCTIONS]}
    (BRAND / "screens/data.js").write_text("window.DATA = " + json.dumps(data, indent=1) + ";\n")
    print(len(data["swaps"]), "swaps,", len(data["functions"]), "functions")
    for f in data["functions"]:
        print(f["file"], f["name"], f["rights"])
