![Your bot and your Solana program compute the same number.](brand/covers/cover-16x9.png)

# Samecount

**Your bot and your Solana program compute the same number.** Version 0.1.2, proven on Blood 0.0.25.

Concentrated-liquidity pools, price-bin pools and perpetual margin maths, written once in
[Blood](https://github.com/anomalyco/blood) and built three ways: a native library for a bot, a Solana program
and an Arbitrum Stylus module. A paper market maker runs on the same pool code.

```sh
npm install && sh bins/check.sh
```

Builds the bin pool three ways, then runs its model check, differential test, attacks and costs. Needs Blood
0.0.25 (`blood toolchain install 0.0.25`; the build tool pins it), Node, Python 3, LLVM with `wasm-ld`, and Solana's platform tools 1.57. Only tried on macOS on Apple
silicon; set `LLVM_BIN`, `SOLANA_LLVM_BIN` or `BLOOD_WASM_LD` if yours are elsewhere.

## What is inside

- Raydium's concentrated-liquidity maths ported to Blood and compared with Raydium's own crate, answer by
  answer (`clmm/core/`, `clmm/oracle/`).
- A function's type says which rights it uses; a transfer or a call it did not ask for does not compile
  (`chain/`, `perp/test/rights.py`).
- A build tool that turns one source into an sBPF program, a Stylus module or a native library
  (`tool/build.py`).
- A margin venue where a delegated key can lose at most a fixed dollar amount a day, within the limits listed
  below (`perp/core/mandate.blood`).
- A market maker whose decisions can be replayed byte for byte from its journal (`maker/engine.blood`).

- A GPT of 4,192 parameters that writes a name inside one Solana transaction, in integers, with the same
  answers as the float program it came from on 210 inputs (`gpt/`).

![One maths core, three builds, three references](brand/ARCHITECTURE.svg)

## One measurement

Ten swaps, sent once to the native library and once to the Solana program in litesvm, 28 December 2026, Blood 0.0.25.
Neither side is given the other's answer.

```
ticks crossed    native library    Solana program    difference    compute units
            2     4,489,666,194     4,489,666,194             0           28,458
           12    36,599,043,619    36,599,043,619             0          118,010
(first and last of ten; amounts are the tokens paid out, in base units)
```

The same swaps on Raydium's program moved the same amounts, at 41,680 and 125,361 compute units (measured 25 December). That is not
like for like: it checks more accounts and writes a price oracle. To repeat it: run `clmm/prove.sh`, put
Raydium's built program at `clmm/out/raydium_clmm.so` (see `clmm/README.md`), then
`python3 brand/src/record/record.py`.

## Open weaknesses in 0.1

Do not put money on this. Nothing is audited, Blood is pre-alpha with known gaps in its ownership checker, and
everything here ran on local simulators and a mock Stylus host, not on a validator or a Stylus node.

| Where | What still works against it |
|---|---|
| Pool | 32 positions of one unit each close it to new liquidity |
| Pool | its creator chooses fee and tokens; a token that takes a fee on transfer leaves the vault short |
| Pool | protocol and fund fees are counted but there is no instruction to take them out |
| Bins, margin (Stylus) | the first caller of `initialise` or `init` owns the settings |
| Bins | a deposit has no least-shares bound; 18-decimal tokens do not fit |
| Margin | profit cannot be withdrawn; a new grant restarts the key's daily limit |
| Maker | paper only; its profit figures depend on assumed takers, and against arbitrageurs alone it loses |
| Language | `std.perf` can read a clock without asking for the right to |

In full, with how to reproduce: [clmm](clmm/ATTACKS.md), [bins](bins/ATTACKS.md), [perp](perp/ATTACKS.md),
[maker](maker/ATTACKS.md).

## Controls

There is no interface to operate: each part is a library, a program or a command. Start with
[tool/README.md](tool/README.md), then the README in `clmm/`, `bins/`, `perp/` or `maker/`.
`brand/screens/match.html` and `rights.html` show the recorded runs in a browser.

## Changes

0.1.2, 28 December 2026: moved to Blood 0.0.25 with no source change needed; the build pins that release.
New: `gpt/`.

0.1.1, 25 December 2026: the maker's results on the bin pool were too good. Re-centring the pool had moved the
bot's stale ranges out of the arbitrageurs' way. Fixed, every run repeated, all tables replaced: the best setting
fell from 843.98 to 724.60 dollars over the out-of-sample days, still on assumed takers.

## How it was made

The code was written with AI coding models in December 2026 and checked by running it against the originals named
above. On 28 December 2026 the tests of every part, the Rust comparison tests and those of `perp/check.sh` included,
were run again from a fresh clone on Blood 0.0.25. The market maker's walk-forward tables were not: their
price files are not in this repository.

## Licence

MIT (`LICENSE`). The pool maths is ported from Raydium and the margin maths from Drift's former protocol-v2,
both Apache-2.0; see `THIRD_PARTY_NOTICES.md`.
