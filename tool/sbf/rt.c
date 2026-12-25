// Memory functions and the 128-bit multiply that LLVM calls into, on Solana's syscalls.
// The heap itself is Blood's arena, placed in Solana's 32 KiB heap region by build.py.
typedef unsigned long long u64;
extern void abort(void) __attribute__((noreturn));
extern void sol_log_(const char *, u64);
extern void sol_memcpy_(void *, const void *, u64);
extern void sol_memmove_(void *, const void *, u64);
extern void sol_memset_(void *, unsigned char, u64);
extern void sol_memcmp_(const void *, const void *, u64, int *);

void *memcpy(void *d, const void *s, u64 n) { sol_memcpy_(d, s, n); return d; }
void *memmove(void *d, const void *s, u64 n) { sol_memmove_(d, s, n); return d; }
void *memset(void *d, int c, u64 n) { sol_memset_(d, (unsigned char)c, n); return d; }
int memcmp(const void *a, const void *b, u64 n) { int r = 0; sol_memcmp_(a, b, n, &r); return r; }
u64 strlen(const char *s) { u64 n = 0; while (s[n]) n++; return n; }

// 64 x 64 -> 128 and the rest of the 128-bit product, from 32-bit halves (std.u64.mul_wide).
static __int128 join(u64 hi, u64 lo) { return (__int128)(((unsigned __int128)hi << 64) | lo); }
__int128 __multi3(__int128 a, __int128 b) {
    u64 al = (u64)a, ah = (u64)((unsigned __int128)a >> 64), bl = (u64)b, bh = (u64)((unsigned __int128)b >> 64);
    u64 a0 = (unsigned int)al, a1 = al >> 32, b0 = (unsigned int)bl, b1 = bl >> 32;
    u64 p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0;
    u64 mid = (p00 >> 32) + (unsigned int)p01 + (unsigned int)p10;
    u64 lo = (mid << 32) | (unsigned int)p00;
    u64 hi = a1 * b1 + (p01 >> 32) + (p10 >> 32) + (mid >> 32) + al * bh + ah * bl;
    return join(hi, lo);
}

// Calls into other programs and program addresses (package chain/sol). An account is the address of
// its serialized form in the input buffer: flags at +1, key at +8, owner +40, lamports +72, data +88.
typedef struct { const u64 *key; u64 *lamports; u64 data_len; unsigned char *data; const u64 *owner; u64 rent_epoch;
                 _Bool is_signer, is_writable, executable; } Info;
typedef struct { const u64 *key; _Bool is_writable, is_signer; } Meta;
typedef struct { const u64 *program; const Meta *accounts; u64 account_len; const unsigned char *data; u64 data_len; } Ix;
typedef struct { const unsigned char *addr; u64 len; } Seed;
typedef struct { const Seed *seeds; u64 len; } Seeds;
extern u64 sol_invoke_signed_c(const Ix *, const Info *, u64, const Seeds *, u64);
extern u64 sol_create_program_address(const Seed *, u64, const void *, void *);

static u64 seeds_of(Seed *s, unsigned char *bump_byte, const unsigned char *tag, u64 tag_len, u64 a, u64 b, u64 bump) {
    u64 n = 0;
    *bump_byte = (unsigned char)bump;
    s[n].addr = tag; s[n].len = tag_len; n++;
    if (a) { s[n].addr = (const unsigned char *)a; s[n].len = 32; n++; }
    if (b) { s[n].addr = (const unsigned char *)b; s[n].len = 32; n++; }
    s[n].addr = bump_byte; s[n].len = 1; n++;
    return n;
}

static void info_of(Info *i, u64 at) {
    const unsigned char *p = (const unsigned char *)at;
    u64 len = *(const u64 *)(at + 80);
    i->key = (const u64 *)(at + 8);
    i->owner = (const u64 *)(at + 40);
    i->lamports = (u64 *)(at + 72);
    i->data_len = len;
    i->data = (unsigned char *)(at + 88);
    i->rent_epoch = *(const u64 *)((at + 88 + len + 10240 + 7) & ~7ULL);
    i->is_signer = p[1] != 0; i->is_writable = p[2] != 0; i->executable = p[3] != 0;
}

// metas: pairs of (account, flags: 1 writable, 2 signer). bump 256 means no program signature.
u64 bc_invoke(u64 program, const u64 *metas, u64 words, const unsigned char *data, u64 data_len,
              const unsigned char *tag, u64 tag_len, u64 key_a, u64 key_b, u64 bump) {
    u64 n = words / 2;
    Meta m[4]; Info info[5];
    if (n > 4) abort();
    for (u64 i = 0; i < n; i++) {
        u64 at = metas[2 * i], flags = metas[2 * i + 1];
        m[i].key = (const u64 *)(at + 8); m[i].is_writable = flags & 1; m[i].is_signer = (flags >> 1) & 1;
        info_of(&info[i], at);
    }
    info_of(&info[n], program);
    Ix ix = { (const u64 *)(program + 8), m, n, data, data_len };
    Seed s[4]; unsigned char bump_byte;
    Seeds signer = { s, 0 };
    u64 signers = 0;
    if (bump < 256) { signer.len = seeds_of(s, &bump_byte, tag, tag_len, key_a, key_b, bump); signers = 1; }
    return sol_invoke_signed_c(&ix, info, n + 1, &signer, signers);
}

u64 bc_is_pda(u64 account, u64 program_key, const unsigned char *tag, u64 tag_len, u64 key_a, u64 key_b, u64 bump) {
    Seed s[4]; unsigned char bump_byte; u64 out[4];
    if (bump > 255) return 0;
    u64 n = seeds_of(s, &bump_byte, tag, tag_len, key_a, key_b, bump);
    if (sol_create_program_address(s, n, (const void *)program_key, out)) return 0;
    const u64 *k = (const u64 *)(account + 8);
    return out[0] == k[0] && out[1] == k[1] && out[2] == k[2] && out[3] == k[3];
}
