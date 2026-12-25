#!/bin/sh
# clmm/prove.sh: everything the README claims, from a clean tree. Needs about 700 MB while it runs.
set -e
C=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$C/.." && pwd)
"$C/oracle/run.sh"                                              # Raydium's crate against native Blood
python3 "$ROOT/tool/build.py" "$C/sbf" --for sbf                # the Solana program
python3 "$ROOT/tool/build.py" "$C/stylus" --for stylus          # the Stylus module
cd "$ROOT"
node clmm/sbf/test.mjs                                          # litesvm: vectors, attacks, compute units
node clmm/stylus/test.mjs                                       # mock host: vectors, attacks
# With Raydium's program built from source (see README), the same swaps on it:
if [ -n "$RAYDIUM_SO" ]; then node clmm/sbf/raydium.mjs "$RAYDIUM_SO"; fi
