# A GPT inside one Solana transaction

A character-level transformer of 4,192 parameters writes a name inside one transaction: one layer, four
heads, 16-wide embeddings, up to 16 letters. No accounts, no oracle, no second transaction. It is
[microGPT-Blood](https://github.com/vixhal-baraiya/microgpt-blood) (MIT) trained as its author trains it,
with its float decoder rewritten in integers for sBPF.

It is not the first GPT on Solana. [p-gpt](https://github.com/GabrielePicco/p-gpt) runs the same model
shape in Rust (its README: at most about 834K compute units to write 16 tokens). Here it is in Blood, and
every answer is compared with the float program it came from.

## Measured

Blood 0.0.25, 28 December 2026. `node gpt/test.mjs` prints these; litesvm and `solana-test-validator` 4.4.2 give
the same numbers.

| What | Result |
|---|---|
| Names identical to the float decoder, sampled at temperature 0.5 | 100 of 100 |
| Names identical, most likely letter each time | 110 of 110 |
| Compute units a transaction: median, largest | 252,344 and 832,684 (limit: 1,400,000) |
| Largest case | 16 forward passes, 15 letters given |
| Compute units a letter, mean | 42,417 |
| Transaction | 235 of 1,232 bytes |
| Program, weights included | 39,968 bytes |

## Run it

```sh
npm install
python3 tool/build.py gpt/train --for native && (cd gpt && ./train/out/train)   # weights and reference answers
python3 tool/build.py gpt/sbf --for sbf
node gpt/test.mjs
```

Against a validator: start `solana-test-validator --bpf-program GPT4192111111111111111111111111111111111111
gpt/sbf/out/sbf.so`, then `node gpt/test.mjs --rpc http://127.0.0.1:8899`.

## Instruction data

| Byte 0 | Then | What the program logs |
|---|---|---|
| 0 | u64 seed, not 0 | a name sampled with the original's random generator |
| 1 | u64 length (up to 15), then that many letters `a`-`z` | the name that starts with them |

A transaction needs `SetComputeUnitLimit` above the default 200,000. Anything else is refused with 200
(bad input) or 103 (too short).

## How it fits

- Weights are Q14, kept as `u16` plus 32768: an unsigned load is one instruction on sBPF, a signed one three.
- Activations are Q20 in `i64`; sBPF multiplies 64 bits in one instruction, and has no floats and no signed
  division.
- The float program's fast exponential writes bits into a float. It is `2^floor(y) * (1 + fraction)`, which
  integers give directly.
- Keys and values of earlier letters stay in the 32 KiB heap, so each letter is one pass.

## Not covered

- The model knows names and nothing else. A larger one does not fit: this one already uses 833K of 1.4M
  units for 16 letters, about 52K a letter.
- 210 inputs agree. That is evidence about these inputs, not a proof for every seed.
- Not audited. Local simulators only; nothing is deployed to a public network.
- Integers only on Solana; the Stylus (Arbitrum) build of it has not been made.
