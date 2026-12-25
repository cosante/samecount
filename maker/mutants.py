#!/usr/bin/env python3
"""Plants one fault at a time in the staged copy and asks the tests to go red. Run ./test.sh once first.

    python3 -I mutants.py [name ...]
"""
import subprocess, sys, shutil, pathlib
M = pathlib.Path(__file__).resolve().parent
S = M / ".stage" / "maker"
muts = [
 ("stopped not sticky","engine.blood","if s.stopped != OK { return s.stopped }",""),
 ("no backwards stop","engine.blood","s.stopped = CLOCK\n","s.quiet_until = 0\n"),
 ("no gap cooldown","engine.blood","s.quiet_until = t + cfg.cooldown","s.quiet_until = 0"),
 ("no best ratchet","engine.blood","if ahead > s.best { s.best = ahead }",""),
 ("no loss stop","engine.blood","{ s.stopped = LOSS }","{ }"),
 ("no VOL","engine.blood","{ return VOL }","{ }"),
 ("no WARMUP","engine.blood","{ return WARMUP }","{ }"),
 ("no WIDE","engine.blood","{ return WIDE }","{ }"),
 ("stale<1","engine.blood","fair.fresh < 2","fair.fresh < 1"),
 ("never pull","engine.blood","let send: bool = s.quote != NO_QUOTE","let send: bool = false"),
 ("no inventory bound","engine.blood","if q >= bound { 0u64 } else","if q >= bound * 1000 { 0u64 } else"),
 ("median->first","market.blood","p[n / 2]","p[0]"),
 ("ask not post-only","venue_clmm.blood","if lo < least { least } else { lo }","lo"),
 ("principal rounds up","venue_clmm.blood","lo, hi, l, true)?","lo, hi, l, false)?"),
 ("bins holdings +1","venue_bins.blood","out.sol += bins.pro_rata(bin.x, v.ours[k], bin.supply)?","out.sol += bins.pro_rata(bin.x, v.ours[k], bin.supply)? + 1"),
 ("fees dropped","venue_clmm.blood","b.sol += out.principal.amount_0 + out.fees.amount_0","b.sol += out.principal.amount_0"),
 ("replay reason only","run.blood","if again.view_of() != j[at + OBS_BYTES..at + ENTRY] {","if again.view_of()[0..1] != j[at + OBS_BYTES..at + OBS_BYTES + 1] {"),
 ("orders land same step","run.blood","pending[(i + delay) % 16] = d.quote\n            waiting[(i + delay) % 16] = true","if w.venue == BINS { bins_place(mut b, mut v, d.quote, tick.t)? } else { clmm_place(mut b, d.quote, fair.price)? }"),
 ("tx costs free","run.blood","out.costs += w.tx_cost","out.costs += 0"),
 ("floor off","engine.blood","if cfg.strategy != FLOOR { return out }","return out"),
]
only = sys.argv[1:]
for name, f, a, b in muts:
    if only and name not in only: continue
    p = S / f
    orig = (M / f).read_text()
    if a not in orig: print(f"{name:24} PATTERN MISSING"); continue
    p.write_text(orig.replace(a, b, 1))
    r = subprocess.run(["blood", "test"], cwd=M/".stage"/"maker", capture_output=True, text=True)
    out = r.stdout + r.stderr
    last = [l for l in out.splitlines() if l.startswith(("ok ", "FAIL", "failed", "error")) or "failed=" in l]
    print(f"{name:24} {'RED ' if r.returncode else 'green'} {last[-1][:150] if last else out[-200:]}", flush=True)
    p.write_text(orig)
