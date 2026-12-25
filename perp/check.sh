#!/bin/sh
# Everything perp/ claims, from nothing: fetches upstream at its pinned commit, builds both sides, runs
# the tests. Needs network once (git, cargo), about 10 minutes and under 200 MB. sh perp/check.sh
set -eu
cd "$(dirname "$0")/.."
python3 perp/oracle-rs/gen.py
(cd perp/oracle-rs && CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0 cargo build --release --quiet 2>/dev/null)
python3 tool/build.py perp/probe/native --for native
python3 tool/build.py perp/probe/stylus --for stylus
python3 tool/build.py perp/probe/sbf --for sbf
python3 tool/build.py perp/venue/stylus --for stylus
python3 tool/build.py perp/venue/sol --for sbf
python3 tool/build.py perp/core --for test --seeds 0:50
python3 tool/build.py perp/core --for test
for seed in 1 2 3 4 5 6; do node perp/test/diff.mjs 200000 50000 $seed 2>&1 | cat; done | tee perp/test/diff.log
node perp/test/edge.mjs 100 1 2>&1 | tee perp/test/edge.log
node perp/test/chains.mjs 120000 120000 2>&1 | tee perp/test/chains.log
node perp/test/venue.mjs 2>&1 | tee perp/test/venue.log
python3 perp/test/rights.py | tee perp/test/rights.log
# A pipe hides a failure, so read the logs.
test "$(grep -c '^no differences' perp/test/diff.log)" = 6
test "$(grep -c ', 0 differences' perp/test/chains.log)" = 2
grep -q '^edge: .*, 0 differences' perp/test/edge.log
grep -q '^29 refusal checks passed' perp/test/venue.log
grep -q '^compute units on Solana' perp/test/venue.log
test "$(grep -c '^refused' perp/test/rights.log)" = 4
echo "perp: all checks passed"
