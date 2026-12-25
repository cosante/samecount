#!/usr/bin/env python3
"""The venue cannot move money, and the compiler is what says so: put a transfer and then a call into
the `run` of the Stylus contract and of the Solana program,, whose `needs` names neither, and the build has to be refused.

python3 perp/test/rights.py
"""
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
COPY = HERE / "venue/.rights"
# (chain, build target, the line of `run` to write after, what is written there and the service it names)
CASES = [
    ("Stylus", "stylus", "stylus", "    let op: u8 = data[0]\n", [
        ("a transfer", "    stylus.Tokens.send(sender, data[1..33]) ?? ()\n", "Tokens"),
        ("a call", "    let _ = stylus.Calls.call(sender, data[0..4], data[1..33], mut data[33..65]) ?? 0u64\n", "Calls"),
    ]),
    ("Solana", "sol", "sbf", "    let account = c.account(1)?\n", [
        ("a transfer", "    sol.Tokens.send(caller, caller, account, 1u64)?\n", "Tokens"),
        ("a call", "    sol.Calls.invoke(account, [sol.Meta { account: caller, writable: false, signer: false }], b\"x\")?\n", "Calls"),
    ]),
]
failed = 0
for chain, folder, target, mark, inserts in CASES:
    for name, line, service in inserts:
        shutil.rmtree(COPY, ignore_errors=True)
        shutil.copytree(HERE / "venue" / folder, COPY, ignore=shutil.ignore_patterns("out"))
        program = (COPY / "program.blood").read_text()
        assert program.count(mark) == 1
        (COPY / "program.blood").write_text(program.replace(mark, mark + line))
        done = subprocess.run([sys.executable, str(HERE.parent / "tool/build.py"), str(COPY), "--for", target],
                              capture_output=True, text=True)
        said = next((l for l in (done.stdout + done.stderr).splitlines() if "rejected" in l), "")
        refused = done.returncode != 0 and "service_wiring" in said and service in said
        failed += not refused
        print(f"{'refused' if refused else 'NOT REFUSED'}: {name} on {chain}\n  {said.strip() or done.stdout[-500:] + done.stderr[-500:]}")
shutil.rmtree(COPY, ignore_errors=True)
sys.exit(1 if failed else 0)
