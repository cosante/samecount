//! SplitMix64 with draws that favour the edges: zero, one, powers of two and their neighbours,
//! and values of every bit length.

pub struct Rng(pub u64);

impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    pub fn flag(&mut self) -> bool {
        self.next() & 1 == 1
    }
    pub fn pick<T: Copy>(&mut self, from: &[T]) -> T {
        from[self.below(from.len() as u64) as usize]
    }
    /// A number of at most `max_bits` bits.
    pub fn wide(&mut self, max_bits: u32) -> u128 {
        let all = if max_bits >= 128 { u128::MAX } else { (1u128 << max_bits) - 1 };
        match self.below(16) {
            0 => self.below(4) as u128,
            1 => all - self.below(4) as u128,
            2 => {
                let p = 1u128 << self.below(max_bits as u64);
                p.wrapping_add(self.below(3) as u128).wrapping_sub(1) & all
            }
            _ => {
                let bits = 1 + self.below(max_bits as u64) as u32;
                let raw = ((self.next() as u128) << 64) | self.next() as u128;
                (raw >> (128 - bits)) | (1u128 << (bits - 1))
            }
        }
    }
    pub fn amount(&mut self) -> u64 {
        self.wide(64) as u64
    }
}
