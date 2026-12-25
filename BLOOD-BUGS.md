# Compiler faults met (Blood 0.0.22)
One line per fault, with the smallest example that shows it. A refusal with a clear diagnostic is not a fault.

None met so far while building tool/, chain/ and num/ (25 December 2026). Faults and gaps met in other
folders are listed in their own files.

## A gap in the rights model
`std.perf.now_ns()`, `std.perf.thread_id()`, `std.perf.heap_bytes()`, `std.perf.HwCounters.open()` and `dbg`
need no `needs` row, so a function with none can read the clock. `blood check` answers `ok`:
`fn pure(x: u64) -> u64 { x + std.perf.now_ns() % 2 }`. See maker/ATTACKS.md.

## Not faults, but they cost time
- `blood build --emit ir` keeps only what `main` reaches: an `@export` that `main` does not mention is silently absent. tool/build.py generates that `main`.
- A release build links Blood's host allocator (mmap, profiler hooks) into anything that uses `Vec`, `Map`, `Box` or a built `str`, so those do not compile for Solana.
- Only an entry point, a test or `main` can provide a layer or `std.Unsafe`, and no `bundle` may carry `std.Unsafe` (this is what makes the rights hold).
- A closure's failure row forwarded as `fails E` cannot be handled by the callee with `catch`.
