# Compiler faults met while building clmm/ (Blood 0.0.22)

None. Core, native library, Solana program and Stylus module compiled with no wrong code found: every
answer matches Raydium's crate (see README). That is evidence about these inputs, not about the compiler.

## Not faults, but they cost time
- A `catch` arm for one variant must name the type (`Fault.TokenOverflow =>`); a leading dot is refused,
  with a clear message.
- `i64 % i64` on Solana compiles to `__moddi3`, which Solana does not provide; tool/build.py says so.
  Use unsigned remainders.
- A native `staticlib` entry that traps returns zero to its C caller (documented: `blood guide ffi`;
  `blood_last_trap_code()` says which trap). Zero must not mean success in an exported ABI.
