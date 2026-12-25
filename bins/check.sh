#!/bin/sh
# Builds the pool three ways and runs every proof in bins/README.md: model checker, differential test,
# attacks, measurements. From the repository root: sh bins/check.sh
set -eu
cd "$(dirname "$0")/.."
python3 tool/build.py bins/sol --for sbf
python3 tool/build.py bins/stylus --for stylus
python3 tool/build.py bins/native --for native
python3 bins/model/run.py --dev --show-output --engine native --timeout 900 -k bins_model 2>&1 | tee bins/.model.log
grep -q "failed=0 skipped=0 refused=0" bins/.model.log
# Each script ends in a pipe, so it says its own last line; a missing one is a failure.
node bins/test/diff.mjs 3000 400 40 300 | tee bins/.diff.log
grep -q "^no difference" bins/.diff.log
node bins/test/attacks.mjs | tee bins/.attacks.log
grep -q "checks passed" bins/.attacks.log
node bins/test/measure.mjs
rm bins/.model.log bins/.diff.log bins/.attacks.log
