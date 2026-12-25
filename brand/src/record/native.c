/* The bot's side: the C library built from clmm/core, linked into a plain program.
   Reads one operation per line (op, then its words) and prints the two amounts of every swap
   and a hash of the pool's words after it. It is never given the expected answers. */
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
#include "native.h"

#define POOL_WORDS 1112

static uint64_t hash(const uint64_t *w) {
    uint64_t h = 0xcbf29ce484222325u;
    for (int i = 0; i < POOL_WORDS; i++) {
        if (i >= 664 && (i - 664) % 14 < 4) continue; /* owner words: a real address on chain */
        for (int b = 0; b < 8; b++) h = (h ^ ((w[i] >> (8 * b)) & 0xff)) * 0x100000001b3u;
    }
    return h;
}

int main(void) {
    static uint64_t pool[POOL_WORDS], args[16], out[8];
    unsigned op;
    int n;
    while (scanf("%u %d", &op, &n) == 2) {
        memset(args, 0, sizeof args);
        for (int i = 0; i < n && i < 16; i++)
            if (scanf("%" SCNu64, &args[i]) != 1) return 2;
        if (clmm_op((uint64_t)pool, op, (uint64_t)args, (uint64_t)out) != 1) {
            fprintf(stderr, "operation %u refused\n", op);
            return 1;
        }
        if (op == 4) printf("%" PRIu64 " %" PRIu64 " %" PRIu64 "\n", out[0], out[1], hash(pool));
    }
    return 0;
}
