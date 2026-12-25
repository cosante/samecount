#!/bin/sh
# What keeps the decision replayable, in two parts, because the compiler does only one of them.
#  1. A service the decision does not hold is refused by the compiler: put `std.time.wall_ns()` into
#     `decide` in a throw-away copy and the build must say std.sys.Clock is missing.
#  2. `std.perf` (a clock, process counters), `dbg` and `asm` need no row in Blood 0.0.22, so the
#     compiler accepts them there (ATTACKS.md). This script refuses them by their names in the sources
#     the decision is made of. A text check, not a type.
cd "$(dirname "$0")" || exit 1
if grep -nE 'std\.perf|dbg *\(|(^|[^a-z_])asm([^a-z_]|$)|std\.Unsafe' engine.blood fx.blood market.blood ../num/*.blood |
        grep -vE '^[^:]*:[0-9]+: *//'; then
    echo "NOT replayable: the lines above read or write something the compiler does not ask a right for"
    exit 1
fi
./test.sh -k "ln, exp" >/dev/null 2>&1     # stages the sources in .stage
grep -q 'let fair: Fair = observe(mut s.venues' .stage/maker/engine.blood || { echo "cannot find the line to change"; exit 1; }
sed -i '' 's/    let fair: Fair = observe(mut s.venues.*/&\
    let _ = std.time.wall_ns()/' .stage/maker/engine.blood
out=$(cd .stage/maker && blood check 2>&1)
cp engine.blood .stage/maker/engine.blood
echo "$out" | grep -m2 -E "needs .std\.sys\.Clock" || { echo "NOT refused:"; echo "$out"; exit 1; }
