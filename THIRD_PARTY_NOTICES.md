# Third-party notices

| What | Where | Licence | Licence text |
|---|---|---|---|
| raydium-io/raydium-clmm at 7eb1844, ported to Blood | clmm/core, clmm/oracle | Apache-2.0 | clmm/core/LICENSE.raydium-clmm, details in clmm/THIRD_PARTY_NOTICES.md |
| velocity-exchange/protocol-v2 (former Drift code) at 13e8e9b, maths ported to Blood | perp/core | Apache-2.0 | perp/LICENSE-APACHE, perp/NOTICE |
| sbf/ of arihantbansal/blood-token at fe1ea2d7, forked | tool/build.py, tool/sbf/program.ld | MIT, Copyright (c) 2026 arihantbansal | tool/LICENSE.blood-token |
| anomalyco/blood (compiler and std, linked into every build) | build time | MIT; ships UNICODE-LICENSE.txt for its Unicode data | in the Blood release |
| IBM Plex Mono | brand/fonts | SIL OFL 1.1 | brand/fonts/OFL-IBMPlexMono.txt |
| Schibsted Grotesk | brand/fonts | SIL OFL 1.1 | brand/fonts/OFL-SchibstedGrotesk.txt |
| vixhal-baraiya/microgpt-blood at 4047c58: model, training and float decoder; data/names.txt | gpt/train, gpt/core, gpt/data | MIT, Copyright (c) 2026 Vishal (TheVixhal) | gpt/LICENSE.microgpt-blood |

tool/stylus_check.py is written here from the rules in OffchainLabs/nitro at b72783f5. The rules were read;
no code was copied. Nitro is under the Business Source License.

npm development dependencies (litesvm, @solana/kit, @noble/hashes and others) are not shipped in any
program; each is under its own licence.
