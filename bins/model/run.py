#!/usr/bin/env python3
"""python3 bins/model/run.py [blood test arguments]: the model checker on the pool.

tool/build.py --for test does not copy a lock file, which the verify package needs, so this stages the
packages the same way and locks before testing.
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tool"))
import build  # noqa: E402

where, package = build.stage(ROOT / "bins/model", "model")
for command in (["blood", "pkg", "lock"], ["blood", "test", *sys.argv[1:]]):
    done = subprocess.run(command, cwd=package, stdin=subprocess.DEVNULL)
    if done.returncode:
        sys.exit(done.returncode)
