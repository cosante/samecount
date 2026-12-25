window.DATA = {
 "swaps": [
  {
   "from": "A",
   "to": "B",
   "ticks": 2,
   "bot": {
    "paid": "4521217250",
    "got": "4489666194",
    "state": "9774813316105705621"
   },
   "program": {
    "paid": "4521217250",
    "got": "4489666194",
    "state": "9774813316105705621"
   },
   "units": 28311,
   "raydium": 41680
  },
  {
   "from": "B",
   "to": "A",
   "ticks": 2,
   "bot": {
    "paid": "6005730981",
    "got": "6008714883",
    "state": "7772649428286669704"
   },
   "program": {
    "paid": "6005730981",
    "got": "6008714883",
    "state": "7772649428286669704"
   },
   "units": 34863,
   "raydium": 49060
  },
  {
   "from": "A",
   "to": "B",
   "ticks": 3,
   "bot": {
    "paid": "9049241434",
    "got": "8972623461",
    "state": "6592928085871050704"
   },
   "program": {
    "paid": "9049241434",
    "got": "8972623461",
    "state": "6592928085871050704"
   },
   "units": 41074,
   "raydium": 55071
  },
  {
   "from": "B",
   "to": "A",
   "ticks": 3,
   "bot": {
    "paid": "8995111245",
    "got": "9026618324",
    "state": "17755448469655780755"
   },
   "program": {
    "paid": "8995111245",
    "got": "9026618324",
    "state": "17755448469655780755"
   },
   "units": 43152,
   "raydium": 56762
  },
  {
   "from": "A",
   "to": "B",
   "ticks": 5,
   "bot": {
    "paid": "15127471688",
    "got": "14909668230",
    "state": "7295256193991633383"
   },
   "program": {
    "paid": "15127471688",
    "got": "14909668230",
    "state": "7295256193991633383"
   },
   "units": 57426,
   "raydium": 70556
  },
  {
   "from": "B",
   "to": "A",
   "ticks": 5,
   "bot": {
    "paid": "14947035829",
    "got": "15089652999",
    "state": "4513873921294892263"
   },
   "program": {
    "paid": "14947035829",
    "got": "15089652999",
    "state": "4513873921294892263"
   },
   "units": 59475,
   "raydium": 72169
  },
  {
   "from": "A",
   "to": "B",
   "ticks": 9,
   "bot": {
    "paid": "27393883827",
    "got": "26677428669",
    "state": "15940206693434894902"
   },
   "program": {
    "paid": "27393883827",
    "got": "26677428669",
    "state": "15940206693434894902"
   },
   "units": 91208,
   "raydium": 101218
  },
  {
   "from": "B",
   "to": "A",
   "ticks": 9,
   "bot": {
    "paid": "26744289408",
    "got": "27325399102",
    "state": "13956968485878286358"
   },
   "program": {
    "paid": "26744289408",
    "got": "27325399102",
    "state": "13956968485878286358"
   },
   "units": 92415,
   "raydium": 102509
  },
  {
   "from": "A",
   "to": "B",
   "ticks": 12,
   "bot": {
    "paid": "36690770565",
    "got": "35411044371",
    "state": "13182992103513813528"
   },
   "program": {
    "paid": "36690770565",
    "got": "35411044371",
    "state": "13182992103513813528"
   },
   "units": 115586,
   "raydium": 124008
  },
  {
   "from": "B",
   "to": "A",
   "ticks": 12,
   "bot": {
    "paid": "35499793876",
    "got": "36599043619",
    "state": "3611421393549763493"
   },
   "program": {
    "paid": "35499793876",
    "got": "36599043619",
    "state": "3611421393549763493"
   },
   "units": 117318,
   "raydium": 125361
  }
 ],
 "functions": [
  {
   "file": "bins/core/swap.blood",
   "line": 101,
   "name": "quote",
   "code": "pub fn quote(pool: Pool, x_for_y: bool, amount: u64, now: u64) -> Trade fails { Fault, num.MathError }",
   "rights": []
  },
  {
   "file": "bins/core/swap.blood",
   "line": 67,
   "name": "swap",
   "code": "pub fn swap(mut pool: Pool, x_for_y: bool, amount: u64, min_out: u64, now: u64) -> Trade fails { Fault, num.MathError }",
   "rights": []
  },
  {
   "file": "bins/core/liquidity.blood",
   "line": 106,
   "name": "add",
   "code": "pub fn add(mut pool: Pool, id: u64, dx: u64, dy: u64, now: u64) -> u64 fails { Fault, num.MathError }",
   "rights": []
  },
  {
   "file": "perp/core/mandate.blood",
   "line": 99,
   "name": "check_fill",
   "code": "pub fn check_fill(m: Mandate, f: Fill, oracle: i64, oracle_fresh: bool, c: Change, now: u64) -> Mandate fails { Refused, Refusal }",
   "rights": []
  },
  {
   "file": "maker/engine.blood",
   "line": 223,
   "name": "decide",
   "code": "pub fn decide(cfg: Config, mut s: State, obs: Obs) -> Decision\n    ensures { d => d.reason == OK || d.quote == NO_QUOTE }",
   "rights": []
  },
  {
   "file": "clmm/core/pool.blood",
   "line": 244,
   "name": "swap",
   "code": "pub fn swap(amount: u64, limit: num.U256, zero_for_one: bool, base_input: bool) -> Swapped needs { Store } fails { Fault }",
   "rights": [
    "Store"
   ]
  },
  {
   "file": "clmm/core/pool.blood",
   "line": 149,
   "name": "open",
   "code": "pub fn open(slot: u64, owner: [u64; 4], lower: i64, upper: i64, liquidity: num.U256, max_0: u64, max_1: u64) -> Amounts needs { Store } fails { Fault }",
   "rights": [
    "Store"
   ]
  },
  {
   "file": "clmm/core/pool.blood",
   "line": 25,
   "name": "create",
   "code": "pub fn create(config: Config, price: num.U256) needs { Store } fails { Fault }",
   "rights": [
    "Store"
   ]
  },
  {
   "file": "bins/sol/state.blood",
   "line": 26,
   "name": "load",
   "code": "pub fn load(a: sol.Account, mut pool: bins.Pool) needs { sol.Reads }",
   "rights": [
    "Reads"
   ]
  },
  {
   "file": "bins/sol/program.blood",
   "line": 33,
   "name": "check_vault",
   "code": "priv fn check_vault(vault: sol.Account, authority: sol.Account) needs { sol.Reads } fails { sol.Fault }",
   "rights": [
    "Reads"
   ]
  },
  {
   "file": "bins/sol/program.blood",
   "line": 22,
   "name": "now",
   "code": "priv fn now() -> u64 needs { sol.Clock }",
   "rights": [
    "Clock"
   ]
  },
  {
   "file": "bins/sol/program.blood",
   "line": 120,
   "name": "add",
   "code": "priv fn add(c: sol.Context) needs { sol.Reads, sol.Writes, sol.Tokens, sol.Clock } fails { sol.Fault, bins.Fault, num.MathError }",
   "rights": [
    "Reads",
    "Writes",
    "Tokens",
    "Clock"
   ]
  },
  {
   "file": "bins/sol/program.blood",
   "line": 173,
   "name": "swap",
   "code": "priv fn swap(c: sol.Context) needs { sol.Reads, sol.Writes, sol.Tokens, sol.Clock } fails { sol.Fault, bins.Fault, num.MathError }",
   "rights": [
    "Reads",
    "Writes",
    "Tokens",
    "Clock"
   ]
  },
  {
   "file": "perp/venue/sol/program.blood",
   "line": 21,
   "name": "run",
   "code": "pub fn run(c: sol.Context) -> u64 needs { sol.Reads, sol.Writes, sol.Clock } fails { sol.Fault }",
   "rights": [
    "Reads",
    "Writes",
    "Clock"
   ]
  },
  {
   "file": "chain/sol/parse.blood",
   "line": 28,
   "name": "parse",
   "code": "pub fn parse(input: u64) -> Context needs { std.Unsafe } fails { Fault }",
   "rights": [
    "Unsafe"
   ]
  }
 ]
};
