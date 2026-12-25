# tool/build.py, chain/, num/ (Blood 0.0.22: pre-alpha, gaps in its ownership checker, unaudited; test networks only)
From the repository root: `python3 tool/build.py <folder> --for sbf|stylus|native [--lib]|test` Run tests with `node x.mjs`.
Your folder: package.blood with `entry: "<ns>.main"` and path deps; write no `main` (the tool adds it); output in `<folder>/out/`.
chain/sol: `parse(input)`, rights `Reads Writes Tokens Calls Log Clock`, each with `.Live`. chain/stylus: `Reads Writes Env Out Tokens Calls`, `stylus.Base`.
num: `U256`, `add sub mul div rem mul_div_down mul_div_up sqrt from_u64 from_u128 to_u64`; fails `num.MathError`, never wraps.
sbf has no Vec/Map/Box/built strings (the build says so): arrays, or `std.slice.new` in `provide { std.mem.Arena }` (under 32 KiB).
A function can do what its `needs` names. `std.Unsafe`, `sol.Base/Cpi/Sys`, `stylus.Base` or an own `extern service` can do anything: review those.
Attack tests to copy: chain/examples/vault_sol, vault_stylus (mock: chain/stylus/mock.mjs). Complete program, `myquote/`:
```
// myquote/package.blood
Package { name: "myquote", entry: "myquote.main", ffi: Ffi { symbols: ["entrypoint"] }, deps: [
    Dep { name: "sol", source: .Path { path: "../chain/sol" }, allow_ffi: true }, Dep { name: "num", source: .Path { path: "../num" } } ] }
// myquote/quote.blood
namespace myquote
pub fn quote(x: u64) needs { sol.Log } {
    let y = num.mul_div_down(num.from_u64(x), num.from_u64(997), num.from_u64(1000)) ?? num.ZERO
    sol.Log.nums(x, num.to_u64(y) ?? 0u64)
}
@export("entrypoint")
pub fn entrypoint(input: u64) -> u64 {
    provide { std.Unsafe, sol.Base } { provide { sol.Log.Live } {
        try { quote(sol.parse(input)?.u64(0)?); 0u64 } catch { fault => fault.code() }
    } }
}
```
