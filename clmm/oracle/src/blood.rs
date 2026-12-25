//! The Blood side: `clmm/native` built with `tool/build.py clmm/native --for native --lib`.

extern "C" {
    fn clmm_math(op: u64, args: u64, out: u64) -> u64;
    fn clmm_op(pool: u64, op: u64, args: u64, out: u64) -> u64;
}

pub const POOL_WORDS: usize = 1112;

/// What the library answers when it has done the operation. 0 is a trap.
const DONE: u64 = 1;

/// The math functions of `native/abi.blood`; `Err` carries the refusal's number, 0 for a trap.
pub fn math(op: u64, args: &[u64]) -> Result<[u64; 8], u64> {
    let mut a = [0u64; 16];
    a[..args.len()].copy_from_slice(args);
    let mut out = [0u64; 8];
    // SAFETY: both arrays are longer than any operation reads or writes.
    match unsafe { clmm_math(op, a.as_ptr() as u64, out.as_mut_ptr() as u64) } {
        DONE => Ok(out),
        code => Err(code),
    }
}

#[derive(Clone, PartialEq)]
pub struct Pool {
    pub words: Vec<u64>,
}

impl Default for Pool {
    fn default() -> Self {
        Pool { words: vec![0; POOL_WORDS] }
    }
}

impl Pool {
    /// One operation; a refused one leaves the words as they were, as a chain does.
    pub fn op(&mut self, op: u64, args: &[u64]) -> Result<[u64; 8], u64> {
        let mut a = [0u64; 16];
        a[..args.len()].copy_from_slice(args);
        let mut out = [0u64; 8];
        let before = self.words.clone();
        // SAFETY: the Blood layer refuses any word index past POOL_WORDS.
        let code = unsafe {
            clmm_op(self.words.as_mut_ptr() as u64, op, a.as_ptr() as u64, out.as_mut_ptr() as u64)
        };
        if code == DONE {
            Ok(out)
        } else {
            self.words = before;
            Err(code)
        }
    }
    pub fn u128(&self, at: usize) -> u128 {
        self.words[at] as u128 | ((self.words[at + 1] as u128) << 64)
    }
}

pub fn lo(x: u128) -> u64 {
    x as u64
}
pub fn hi(x: u128) -> u64 {
    (x >> 64) as u64
}
pub fn pack_tick(t: i32) -> u64 {
    (t as i64 + (1 << 20)) as u64
}
pub fn unpack_tick(v: u64) -> i32 {
    (v as i64 - (1 << 20)) as i32
}

// Word positions, as in core/store.blood.
pub const P_PRICE: usize = 6;
pub const P_TICK: usize = 8;
pub const P_LIQUIDITY: usize = 9;
pub const P_GROWTH_0: usize = 11;
pub const P_GROWTH_1: usize = 13;
pub const P_PROTOCOL_0: usize = 15;
pub const P_PROTOCOL_1: usize = 16;
pub const P_FUND_0: usize = 17;
pub const P_FUND_1: usize = 18;
pub const P_VAULT_0: usize = 19;
pub const P_VAULT_1: usize = 20;
pub const P_TICKS: usize = 21;
pub const TICKS_AT: usize = 24;
pub const TICK_WORDS: usize = 10;
pub const POSITIONS_AT: usize = 664;
pub const POSITION_WORDS: usize = 14;
pub const MAX_POSITIONS: usize = 32;
