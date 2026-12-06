/*
 * Host unit tests for components/cobra_proto. No ESP-IDF needed:
 *     make -C firmware/test
 *
 * Inbound frames are the real session from docs/protocol/verified.md. The
 * device-info frame there has its three device-id bytes and checksum
 * redacted; the test fills the id with zeros and computes the checksum.
 */
#include "cobra_proto.h"

#include <stdio.h>
#include <string.h>

static int fails, passes;

#define CHECK(cond) do { \
    if (cond) passes++; \
    else { fails++; printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } \
} while (0)

/* ---------------------------------------------------- frames from verified.md */

static const uint8_t NOTICE_SET[]   = { 0x30,0x09,0x01,0x01,0x01,0x01,0x00,0x20,0x5d };
static const uint8_t NOTICE_CLEAR[] = { 0x30,0x09,0x01,0x01,0x00,0x00,0x00,0x20,0x5b };
static uint8_t DEVINFO[] = { 0x61,0x13,0x01,0x01,0x01,0x06,0x01,0x09,0x72,0x00,0x00,0x00,0x03,
                             0x00, 0x00,0x00,0x00, 0x00, 0x00 /* checksum filled in main() */ };
static const uint8_t STATUS[] = { 0x41,0x10,0x01,0x01,0x00,0x00,0x09,0x01,0x00,0x00,0x00,0x00,
                                  0x01,0x00,0x65,0xc3 };
static const uint8_t MOD_START[] = { 0x45,0x13,0x01,0x01,0xff,0xfe,0x00,0x00,0x00,0x00,0x00,0x00,
                                     0x00,0x00,0x00,0xff,0xff,0xa4,0xf9 };
static const uint8_t MOD_36A[] = { 0x45,0x13,0x01,0x01,0x00,0x00,0x80,0x00,0x00,0x07,0x00,0x00,
                                   0x99,0x0a,0x00,0x00,0x00,0xa4,0x28 };
static const uint8_t MOD_36B[] = { 0x45,0x13,0x01,0x01,0x00,0x01,0x80,0x00,0x40,0x07,0x00,0x01,
                                   0x99,0x0a,0x00,0x00,0x00,0xa4,0x6a };
static const uint8_t MOD_18M[] = { 0x45,0x13,0x01,0x01,0x00,0x02,0x00,0x00,0x40,0x16,0x00,0x02,
                                   0x88,0x0a,0x00,0x00,0x02,0xa4,0xec };
static const uint8_t MOD_END[] = { 0x45,0x13,0x01,0x01,0xff,0xff,0x00,0x00,0x00,0x00,0x00,0x00,
                                   0x00,0x00,0x00,0xff,0xff,0xa4,0xfa };

/*
 * Real two-fragment 0x44 reply to 48 ff 47 (request first script), captured
 * from an 18R2. Fragment 2's checksum is chained: 0x5b + sum(44 07 02 02 00 14)
 * = 0xbe. A second request 2 s later gave the same fragment 1 and FRAG2_B.
 */
static const uint8_t S44_FRAG1[] = {
    0x44,0x2d,0x01,0x02,0x00,0x00,0xff,0x00,0x00,0x00,0x00,0xff,0x00,0xff,0xff,0x00,
    0x00,0x05,0x00,0x00,0x01,0xf4,0x00,0x00,0xff,0x00,0x00,0x00,0x05,0x00,0x00,0x00,
    0x00,0x00,0x42,0x72,0x69,0x64,0x67,0x65,0x54,0x65,0x73,0x74,0x5b };
static const uint8_t S44_FRAG2_A[] = { 0x44,0x07,0x02,0x02,0x00,0x14,0xbe };
static const uint8_t S44_FRAG2_B[] = { 0x44,0x07,0x02,0x02,0x00,0x28,0xd2 };

/* ------------------------------------------------------- reader test harness */

#define MAX_GOT 32
static struct { uint8_t b[COBRA_MAX_FRAME]; size_t n; bool chained; } got[MAX_GOT];
static size_t ngot;

static void collect(const uint8_t *f, size_t n, void *ctx)
{
    const cobra_reader_t *r = ctx;
    if (ngot < MAX_GOT) {
        memcpy(got[ngot].b, f, n);
        got[ngot].n = n;
        got[ngot].chained = r ? r->chained : false;
    }
    ngot++;
}

static bool got_is(size_t i, const uint8_t *f, size_t n)
{
    return i < ngot && got[i].n == n && memcmp(got[i].b, f, n) == 0;
}
#define GOT_IS(i, arr) got_is(i, arr, sizeof(arr))

static void feed(cobra_reader_t *r, const uint8_t *d, size_t n)
{
    cobra_reader_feed(r, d, n, collect, r);
}

static size_t append(uint8_t *dst, size_t at, const uint8_t *src, size_t n)
{
    memcpy(dst + at, src, n);
    return at + n;
}

/* --------------------------------------------------------------------- tests */

static void test_checksums_of_real_frames(void)
{
    const struct { const uint8_t *f; size_t n; } all[] = {
        { NOTICE_SET, sizeof NOTICE_SET }, { NOTICE_CLEAR, sizeof NOTICE_CLEAR },
        { STATUS, sizeof STATUS }, { MOD_START, sizeof MOD_START }, { MOD_36A, sizeof MOD_36A },
        { MOD_36B, sizeof MOD_36B }, { MOD_18M, sizeof MOD_18M }, { MOD_END, sizeof MOD_END },
    };
    for (size_t i = 0; i < sizeof all / sizeof all[0]; i++) {
        CHECK(cobra_checksum(all[i].f, all[i].n - 1) == all[i].f[all[i].n - 1]);
        CHECK(all[i].f[1] == all[i].n);
    }
}

static void test_reader_whole_session(void)
{
    /* Every inbound frame of the verified session, back to back in one buffer. */
    uint8_t s[256];
    size_t n = 0;
    n = append(s, n, NOTICE_SET, sizeof NOTICE_SET);
    n = append(s, n, DEVINFO, sizeof DEVINFO);
    n = append(s, n, STATUS, sizeof STATUS);
    n = append(s, n, MOD_START, sizeof MOD_START);
    n = append(s, n, MOD_36A, sizeof MOD_36A);
    n = append(s, n, MOD_36B, sizeof MOD_36B);
    n = append(s, n, MOD_18M, sizeof MOD_18M);
    n = append(s, n, MOD_END, sizeof MOD_END);
    n = append(s, n, NOTICE_CLEAR, sizeof NOTICE_CLEAR);

    cobra_reader_t r;
    cobra_reader_init(&r);
    ngot = 0;
    feed(&r, s, n);
    CHECK(ngot == 9);
    CHECK(GOT_IS(0, NOTICE_SET) && GOT_IS(1, DEVINFO) && GOT_IS(2, STATUS));
    CHECK(GOT_IS(3, MOD_START) && GOT_IS(7, MOD_END) && GOT_IS(8, NOTICE_CLEAR));
    CHECK(r.junk == 0 && r.len == 0);

    /* Same stream one byte at a time. */
    cobra_reader_init(&r);
    ngot = 0;
    for (size_t i = 0; i < n; i++) feed(&r, s + i, 1);
    CHECK(ngot == 9 && GOT_IS(4, MOD_36A) && GOT_IS(6, MOD_18M));
    CHECK(r.junk == 0);
}

static void test_reader_resync(void)
{
    cobra_reader_t r;
    uint8_t s[64];
    size_t n;

    /* Leading garbage, including a length byte below 5. */
    cobra_reader_init(&r);
    ngot = 0;
    n = 0;
    s[n++] = 0xaa; s[n++] = 0x02; s[n++] = 0x00;
    n = append(s, n, NOTICE_SET, sizeof NOTICE_SET);
    feed(&r, s, n);
    /* "00 30" reads as a 48-byte frame, so the reader waits until the line idles. */
    CHECK(ngot == 0);
    cobra_reader_flush(&r, collect, NULL);
    CHECK(ngot == 1 && GOT_IS(0, NOTICE_SET) && r.junk == 3);

    /* Corrupted frame (bad checksum), then a good one: the good one survives. */
    cobra_reader_init(&r);
    ngot = 0;
    n = append(s, 0, NOTICE_SET, sizeof NOTICE_SET);
    s[n - 1] ^= 0x01;
    n = append(s, n, NOTICE_CLEAR, sizeof NOTICE_CLEAR);
    feed(&r, s, n);
    cobra_reader_flush(&r, collect, NULL);
    CHECK(ngot == 1 && GOT_IS(0, NOTICE_CLEAR));
    CHECK(r.junk == sizeof NOTICE_SET && r.len == 0);

    /* Truncated frame left in the buffer: flush discards it, later frames still parse. */
    cobra_reader_init(&r);
    ngot = 0;
    feed(&r, STATUS, 7);
    CHECK(ngot == 0 && r.len == 7);
    cobra_reader_flush(&r, collect, NULL);
    CHECK(r.len == 0 && r.junk == 7);
    feed(&r, NOTICE_SET, sizeof NOTICE_SET);
    CHECK(ngot == 1 && GOT_IS(0, NOTICE_SET));

    /* Duplicates are delivered, not suppressed. */
    cobra_reader_init(&r);
    ngot = 0;
    feed(&r, NOTICE_SET, sizeof NOTICE_SET);
    feed(&r, NOTICE_SET, sizeof NOTICE_SET);
    CHECK(ngot == 2);

    /* A large burst of garbage bigger than the internal buffer, then a frame. */
    cobra_reader_init(&r);
    ngot = 0;
    uint8_t big[1200];
    memset(big, 0xee, sizeof big);
    feed(&r, big, sizeof big);
    feed(&r, MOD_18M, sizeof MOD_18M);
    cobra_reader_flush(&r, collect, NULL);
    CHECK(ngot == 1 && GOT_IS(0, MOD_18M));
}

static void test_reader_fragments(void)
{
    cobra_reader_t r;
    uint8_t s[128];
    size_t n;

    /* The real exchange, both variants, contiguous on the wire. */
    const uint8_t *frag2[] = { S44_FRAG2_A, S44_FRAG2_B };
    for (int v = 0; v < 2; v++) {
        n = append(s, 0, S44_FRAG1, sizeof S44_FRAG1);
        n = append(s, n, frag2[v], 7);
        CHECK(cobra_checksum(S44_FRAG1, sizeof S44_FRAG1 - 1) == 0x5b);
        CHECK(cobra_checksum(frag2[v], 6) != frag2[v][6]);   /* not valid standalone */

        cobra_reader_init(&r);
        ngot = 0;
        feed(&r, s, n);
        CHECK(ngot == 2 && GOT_IS(0, S44_FRAG1) && got_is(1, frag2[v], 7));
        CHECK(!got[0].chained && got[1].chained);
        CHECK(r.junk == 0 && r.len == 0 && !r.chain_open);

        /* Byte at a time. */
        cobra_reader_init(&r);
        ngot = 0;
        for (size_t i = 0; i < n; i++) feed(&r, s + i, 1);
        CHECK(ngot == 2 && got[1].chained && r.junk == 0);
    }

    /* Fragment 2 with no fragment 1 before it: rejected as junk. */
    cobra_reader_init(&r);
    ngot = 0;
    feed(&r, S44_FRAG2_A, sizeof S44_FRAG2_A);
    cobra_reader_flush(&r, collect, &r);
    CHECK(ngot == 0 && r.junk == sizeof S44_FRAG2_A);

    /* Fragment 2 after a frame of another type: the chain is broken, rejected. */
    cobra_reader_init(&r);
    ngot = 0;
    n = append(s, 0, S44_FRAG1, sizeof S44_FRAG1);
    n = append(s, n, NOTICE_SET, sizeof NOTICE_SET);
    n = append(s, n, S44_FRAG2_A, sizeof S44_FRAG2_A);
    feed(&r, s, n);
    cobra_reader_flush(&r, collect, &r);
    CHECK(ngot == 2 && GOT_IS(0, S44_FRAG1) && GOT_IS(1, NOTICE_SET));
    CHECK(r.junk == sizeof S44_FRAG2_A);

    /* Chain broken explicitly (assembler timeout): late fragment 2 rejected. */
    cobra_reader_init(&r);
    ngot = 0;
    feed(&r, S44_FRAG1, sizeof S44_FRAG1);
    cobra_reader_break_chain(&r);
    feed(&r, S44_FRAG2_A, sizeof S44_FRAG2_A);
    cobra_reader_flush(&r, collect, &r);
    CHECK(ngot == 1 && r.junk == sizeof S44_FRAG2_A);

    /* A continuation whose checksum is valid standalone but not chained is
       accepted by the standalone rule only (chained flag clear). */
    uint8_t alone[7];
    memcpy(alone, S44_FRAG2_A, 7);
    alone[6] = cobra_checksum(alone, 6);
    CHECK(alone[6] != S44_FRAG2_A[6]);
    cobra_reader_init(&r);
    ngot = 0;
    n = append(s, 0, S44_FRAG1, sizeof S44_FRAG1);
    n = append(s, n, alone, sizeof alone);
    feed(&r, s, n);
    CHECK(ngot == 2 && got_is(1, alone, 7) && !got[1].chained && r.junk == 0);

    /* Chained checksum but wrong sequence (fragment 2/3 header after 1/2): rejected. */
    uint8_t wrongm[7];
    memcpy(wrongm, S44_FRAG2_A, 7);
    wrongm[3] = 3;
    wrongm[6] = (uint8_t)(0x5b + cobra_checksum(wrongm, 6));
    cobra_reader_init(&r);
    ngot = 0;
    n = append(s, 0, S44_FRAG1, sizeof S44_FRAG1);
    n = append(s, n, wrongm, sizeof wrongm);
    feed(&r, s, n);
    cobra_reader_flush(&r, collect, &r);
    CHECK(ngot == 1 && r.junk == sizeof wrongm);

    /* Three fragments chained (the fragment 3+ rule is an assumption). */
    uint8_t f1[6] = { 0x44, 6, 1, 3, 0xaa, 0 }, f2[6] = { 0x44, 6, 2, 3, 0xbb, 0 },
            f3[6] = { 0x44, 6, 3, 3, 0xcc, 0 };
    f1[5] = cobra_checksum(f1, 5);
    f2[5] = (uint8_t)(f1[5] + cobra_checksum(f2, 5));
    f3[5] = (uint8_t)(f2[5] + cobra_checksum(f3, 5));
    cobra_reader_init(&r);
    ngot = 0;
    n = append(s, 0, f1, 6);
    n = append(s, n, f2, 6);
    n = append(s, n, f3, 6);
    feed(&r, s, n);
    CHECK(ngot == 3 && got[1].chained && got[2].chained && r.junk == 0);
}

static void test_assembler(void)
{
    static cobra_assembler_t a;
    cobra_asm_init(&a, COBRA_ASM_TIMEOUT_MS);

    /* Real two-fragment 0x44, both variants: 40 + 2 = 42 data bytes. */
    const uint8_t *frag2[] = { S44_FRAG2_A, S44_FRAG2_B };
    const uint8_t tail[] = { 0x14, 0x28 };
    for (int v = 0; v < 2; v++) {
        CHECK(cobra_asm_push(&a, S44_FRAG1, sizeof S44_FRAG1, 100) == COBRA_ASM_PARTIAL);
        CHECK(cobra_asm_push(&a, frag2[v], 7, 110) == COBRA_ASM_COMPLETE);
        CHECK(a.msg.type == 0x44 && a.msg.frags == 2 && a.msg.len == 42);
        CHECK(memcmp(a.msg.data, S44_FRAG1 + 4, 40) == 0);
        CHECK(a.msg.data[40] == 0x00 && a.msg.data[41] == tail[v]);
        /* Script length, raw[18-21] = data[14-17]: 500 (hundredths, 5.00 s). */
        CHECK((a.msg.data[14] << 24 | a.msg.data[15] << 16 | a.msg.data[16] << 8 | a.msg.data[17]) == 500);
    }
    CHECK(a.abandoned == 0);

    /* Single-frame messages pass straight through. */
    CHECK(cobra_asm_push(&a, NOTICE_SET, sizeof NOTICE_SET, 200) == COBRA_ASM_COMPLETE);
    CHECK(a.msg.type == 0x30 && a.msg.frags == 1 && a.msg.len == 4);

    /* Fragment 2 with no fragment 1: rejected, nothing abandoned. */
    CHECK(cobra_asm_push(&a, S44_FRAG2_A, 7, 300) == COBRA_ASM_REJECTED);
    CHECK(a.abandoned == 0);

    /* Another frame between the fragments abandons the partial message. */
    CHECK(cobra_asm_push(&a, S44_FRAG1, sizeof S44_FRAG1, 400) == COBRA_ASM_PARTIAL);
    CHECK(cobra_asm_push(&a, NOTICE_SET, sizeof NOTICE_SET, 410) == COBRA_ASM_COMPLETE);
    CHECK(a.abandoned == 1 && a.last_abandon == COBRA_ABANDON_MISMATCH);
    CHECK(cobra_asm_push(&a, S44_FRAG2_A, 7, 420) == COBRA_ASM_REJECTED);

    /* A new fragment 1 while one is open abandons the old one. */
    CHECK(cobra_asm_push(&a, S44_FRAG1, sizeof S44_FRAG1, 500) == COBRA_ASM_PARTIAL);
    CHECK(cobra_asm_push(&a, S44_FRAG1, sizeof S44_FRAG1, 510) == COBRA_ASM_PARTIAL);
    CHECK(a.abandoned == 2);
    CHECK(cobra_asm_push(&a, S44_FRAG2_A, 7, 520) == COBRA_ASM_COMPLETE && a.msg.len == 42);

    /* Timeout: 1 s without the next fragment. */
    CHECK(cobra_asm_push(&a, S44_FRAG1, sizeof S44_FRAG1, 1000) == COBRA_ASM_PARTIAL);
    CHECK(!cobra_asm_expire(&a, 1999));
    CHECK(cobra_asm_expire(&a, 2000));
    CHECK(a.abandoned == 3 && a.last_abandon == COBRA_ABANDON_TIMEOUT && !a.open);
    CHECK(cobra_asm_push(&a, S44_FRAG2_A, 7, 2001) == COBRA_ASM_REJECTED);
    /* ... also when the late fragment itself triggers the expiry. */
    CHECK(cobra_asm_push(&a, S44_FRAG1, sizeof S44_FRAG1, 3000) == COBRA_ASM_PARTIAL);
    CHECK(cobra_asm_push(&a, S44_FRAG2_A, 7, 4500) == COBRA_ASM_REJECTED);
    CHECK(a.abandoned == 4 && a.last_abandon == COBRA_ABANDON_TIMEOUT);

    /* Wrong fragment count abandons. */
    uint8_t wrongm[7];
    memcpy(wrongm, S44_FRAG2_A, 7);
    wrongm[3] = 3;
    CHECK(cobra_asm_push(&a, S44_FRAG1, sizeof S44_FRAG1, 5000) == COBRA_ASM_PARTIAL);
    CHECK(cobra_asm_push(&a, wrongm, 7, 5010) == COBRA_ASM_REJECTED);
    CHECK(a.abandoned == 5 && a.last_abandon == COBRA_ABANDON_MISMATCH);
    CHECK(strcmp(cobra_abandon_str(COBRA_ABANDON_TIMEOUT), "?") != 0);
}

static void test_decode_notice(void)
{
    cobra_notice_t n;
    CHECK(cobra_decode_notice(NOTICE_SET, sizeof NOTICE_SET, &n));
    CHECK(n.device == 1 && n.module == 1 && n.fired == 0 && n.extra == 0x20);
    CHECK(cobra_decode_notice(NOTICE_CLEAR, sizeof NOTICE_CLEAR, &n));
    CHECK(n.device == 0 && n.module == 0 && n.fired == 0 && n.extra == 0x20);
    CHECK(!cobra_decode_notice(STATUS, sizeof STATUS, &n));        /* wrong type */
    CHECK(!cobra_decode_notice(NOTICE_SET, 8, &n));                 /* length mismatch */
}

static void test_decode_devinfo(void)
{
    cobra_devinfo_t d;
    CHECK(cobra_decode_devinfo(DEVINFO, sizeof DEVINFO, &d));
    CHECK(d.device_type == 1);
    CHECK(d.fw_major == 6 && d.fw_minor == 1 && d.fw_rev == 9 && d.fw_sub == 'r');
}

static void test_decode_status(void)
{
    cobra_status_t s;
    CHECK(cobra_decode_status(STATUS, sizeof STATUS, &s));
    CHECK(s.channel == 0 && s.battery == 9 && s.mode == 0x01);
    CHECK(s.test && !s.armed);
    /* raw[8..15] kept as received (the checksum is raw[15] in the 16-byte form). */
    CHECK(s.raw8_n == 8 && !memcmp(s.raw8, STATUS + 8, 8));
    uint8_t shortf[10] = { 0x41, 0x0a, 0x01, 0x01, 0x00, 0x05, 0x09, 0x02, 0x33, 0 };
    shortf[9] = cobra_checksum(shortf, 9);
    CHECK(cobra_decode_status(shortf, sizeof shortf, &s) && s.armed && s.raw8_n == 2 && s.raw8[0] == 0x33);
}

static void test_decode_modules(void)
{
    cobra_module_t m;

    CHECK(cobra_decode_module(MOD_START, sizeof MOD_START, &m));
    CHECK(m.id == COBRA_MODULE_START && m.is_marker);
    CHECK(cobra_decode_module(MOD_END, sizeof MOD_END, &m));
    CHECK(m.id == COBRA_MODULE_END && m.is_marker);

    CHECK(cobra_decode_module(MOD_36A, sizeof MOD_36A, &m));
    CHECK(m.id == 0 && !m.is_marker && m.type == COBRA_MOD_36M);
    CHECK(strcmp(cobra_module_type_name(m.type), "36M") == 0);
    CHECK(m.channel == 0 && !m.armed && !m.key_arm && m.signal_dbm == 7);
    CHECK(m.batt1 == 9 && m.batt2 == 9);
    CHECK(m.ematch && m.volts_x10 == 148 && m.dmx == 0);
    CHECK(m.continuity == 0);
    CHECK(m.has_parent && m.parent_id == 0);

    CHECK(cobra_decode_module(MOD_36B, sizeof MOD_36B, &m));
    CHECK(m.id == 1 && m.type == COBRA_MOD_36M && m.channel == 1);
    CHECK(m.signal_dbm == 7 && m.has_parent && m.parent_id == 0);
    CHECK(m.continuity == 0);   /* 0x40 in raw[8] is a type bit, not a cue */

    CHECK(cobra_decode_module(MOD_18M, sizeof MOD_18M, &m));
    CHECK(m.id == 2 && m.type == COBRA_MOD_18M && m.channel == 2);
    CHECK(m.signal_dbm == 22 && !m.key_arm && !m.armed);
    CHECK(m.batt1 == 8 && m.batt2 == 8);
    CHECK(m.ematch && m.volts_x10 == 148);
    CHECK(m.has_parent && m.parent_id == 2);
    CHECK(m.continuity == 0);

    /* Synthetic: continuity on cues 1, 7 and 18, armed bit on channel 5, key at ARM. */
    uint8_t x[19];
    memcpy(x, MOD_18M, sizeof x);
    x[6] = 0x01; x[7] = 0x01; x[8] = 0x40 | 0x20; x[9] = 0x80 | 30; x[10] = 0x08; x[11] = 0x05;
    x[18] = cobra_checksum(x, 18);
    CHECK(cobra_decode_module(x, sizeof x, &m));
    CHECK(m.continuity == ((1u << 0) | (1u << 6) | (1u << 17)));
    CHECK(m.armed && m.channel == 5 && m.key_arm && m.signal_dbm == 30);

    /* A 17-byte frame (the app's demo layout) has no parent id: raw[16] is the checksum. */
    static const uint8_t DEMO[] = { 0x45,0x11,0x01,0x01,0x00,0x25,0x00,0x00,0x40,0x86,0x00,0x0e,
                                    0x99,0x02,0x00,0x00,0xec };
    CHECK(cobra_decode_module(DEMO, sizeof DEMO, &m));
    CHECK(m.id == 0x25 && m.channel == 14 && !m.has_parent && !m.ematch && m.volts_x10 == 148);
}

static void test_tx_allowed(void)
{
    uint8_t out[COBRA_MAX_TX];
    size_t n;
    static const uint8_t ACK[] = { 1, 1, 0 }, FIRST[] = { 0xff, 0xff }, NEXT[] = { 0x00, 0x02 };

    CHECK(cobra_build_tx(COBRA_TX_DEVINFO, NULL, 0, out, sizeof out, &n) == COBRA_TX_OK);
    CHECK(n == 2 && out[0] == 0x61 && out[1] == 0x61);
    CHECK(cobra_build_tx(COBRA_TX_ACK, ACK, 3, out, sizeof out, &n) == COBRA_TX_OK);
    CHECK(n == 5 && memcmp(out, "\x31\x01\x01\x00\x33", 5) == 0);
    CHECK(cobra_build_tx(COBRA_TX_STATUS, NULL, 0, out, sizeof out, &n) == COBRA_TX_OK);
    CHECK(n == 2 && out[0] == 0x66 && out[1] == 0x66);
    CHECK(cobra_build_tx(COBRA_TX_PINGBACK, NULL, 0, out, sizeof out, &n) == COBRA_TX_OK);
    CHECK(n == 2 && out[0] == 0x60 && out[1] == 0x60);
    CHECK(cobra_build_tx(COBRA_TX_MODULE, FIRST, 2, out, sizeof out, &n) == COBRA_TX_OK);
    CHECK(n == 4 && memcmp(out, "\x6c\xff\xff\x6a", 4) == 0);
    CHECK(cobra_build_tx(COBRA_TX_MODULE, NEXT, 2, out, sizeof out, &n) == COBRA_TX_OK);
    CHECK(n == 4 && memcmp(out, "\x6c\x00\x02\x6e", 4) == 0);
    CHECK(cobra_build_tx(COBRA_TX_REFRESH, NULL, 0, out, sizeof out, &n) == COBRA_TX_OK);
    CHECK(n == 2 && out[0] == 0x63 && out[1] == 0x63);
}

static void test_tx_refused(void)
{
    uint8_t out[COBRA_MAX_TX];
    uint8_t pl[8] = { 0 };
    size_t n;

    /* Every opcode in no class is refused, whatever the payload length, with any combination of
       the settings and firing flags. */
    static const uint8_t allowed[] = { 0x31, 0x60, 0x61, 0x63, 0x66, 0x6c, 0x48, 0x49, 0x50, 0x6b, 0x6d,
                                       0x23, 0x27, 0x80, 0x81, 0x28, 0x29, 0x2a, 0x32,
                                       0x21, 0x22, 0x25, 0x67, 0x71, 0x64, 0x68, 0x69, 0x70, 0x72, 0x73, 0x74,
                                       0x75, 0x78, 0x24, 0x77 };
    int refused = 0, total = 0;
    for (int op = 0; op < 256; op++) {
        if (memchr(allowed, op, sizeof allowed)) continue;
        for (size_t len = 0; len <= 6; len++) {
            for (unsigned fl = 0; fl <= (COBRA_TX_AUTH_SETTINGS | COBRA_TX_AUTH_FIRING | COBRA_TX_AUTH_MAINT); fl++) {
                memset(out, 0xa5, sizeof out);
                n = 99;
                total++;
                if (cobra_build_tx_auth((uint8_t)op, pl, len, fl, out, sizeof out, &n) == COBRA_TX_REFUSED_OPCODE
                    && n == 0 && out[0] == 0xa5 && cobra_tx_class((uint8_t)op) == COBRA_CLASS_NONE)
                    refused++;
            }
        }
    }
    CHECK(refused == total && total == 221 * 7 * 8);
    CHECK(strcmp(cobra_tx_name(0x65), "?") == 0);

    /* Allowed opcodes with the wrong payload length. */
    CHECK(cobra_build_tx(0x61, pl, 1, out, sizeof out, &n) == COBRA_TX_REFUSED_LENGTH && n == 0);
    CHECK(cobra_build_tx(0x6c, pl, 1, out, sizeof out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(cobra_build_tx(0x6c, pl, 3, out, sizeof out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(cobra_build_tx(0x31, pl, 1, out, sizeof out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(cobra_build_tx(0x31, pl, 4, out, sizeof out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(cobra_build_tx(0x6c, NULL, 2, out, sizeof out, &n) == COBRA_TX_REFUSED_LENGTH);

    /* 0x31 flags other than 0/1. */
    static const uint8_t BAD_ACK[] = { 2, 0, 0 };
    CHECK(cobra_build_tx(0x31, BAD_ACK, 3, out, sizeof out, &n) == COBRA_TX_REFUSED_VALUE && n == 0);

    /* Buffer too small. */
    CHECK(cobra_build_tx(0x61, NULL, 0, out, 1, &n) == COBRA_TX_NO_ROOM && n == 0);
    CHECK(strcmp(cobra_tx_result_str(COBRA_TX_REFUSED_OPCODE), "ok") != 0);
}

/* ------------------------------------------------------- settings policy */

static cobra_tx_result_t set_tx(uint8_t op, const uint8_t *p, size_t len, uint8_t *out, size_t *n)
{
    return cobra_build_tx_auth(op, p, len, COBRA_TX_AUTH_SETTINGS, out, COBRA_MAX_TX, n);
}

/* Payload with one field changed: check the settings flag lets exactly the in-range values through. */
static bool set_ok(uint8_t op, const uint8_t *p, size_t len)
{
    uint8_t out[COBRA_MAX_TX];
    size_t n;
    return set_tx(op, p, len, out, &n) == COBRA_TX_OK && n == len + 2;
}

static void test_settings_policy(void)
{
    uint8_t out[COBRA_MAX_TX];
    size_t n;
    static const uint8_t FLASH[] = { 0x00, 0x12, 0x01 }, CHAN[] = { 0x00, 0x05 },
                         MCHAN[] = { 0x00, 0x12, 0x00, 0x05, 0x00 }, MODE[] = { 0x00, 0x12, 0x09 };
    static const struct { uint8_t op; const uint8_t *p; size_t len; const char *frame; size_t flen; } DOC[] = {
        { 0x81, FLASH, 3, "\x81\x00\x12\x01\x94", 5 },          /* host-to-remote.md examples */
        { 0x23, CHAN, 2, "\x23\x00\x05\x28", 4 },
        { 0x80, MCHAN, 5, "\x80\x00\x12\x00\x05\x00\x97", 7 },
        { 0x27, MODE, 3, "\x27\x00\x12\x09\x42", 5 },
    };

    for (size_t i = 0; i < 4; i++) {
        CHECK(cobra_tx_class(DOC[i].op) == COBRA_CLASS_SETTINGS);
        CHECK(strncmp(cobra_tx_name(DOC[i].op), "SET ", 4) == 0);
        /* The read-only entry point never builds a settings message. */
        memset(out, 0xa5, sizeof out);
        cobra_tx_result_t r = cobra_build_tx(DOC[i].op, DOC[i].p, DOC[i].len, out, sizeof out, &n);
        CHECK(r == (cobra_settings_enabled() ? COBRA_TX_REFUSED_UNAUTHORISED : COBRA_TX_REFUSED_DISABLED));
        CHECK(n == 0 && out[0] == 0xa5);
        r = cobra_build_tx_auth(DOC[i].op, DOC[i].p, DOC[i].len, COBRA_TX_AUTH_NONE, out, sizeof out, &n);
        CHECK(r != COBRA_TX_OK && n == 0);
        /* With the flag: exactly the documented bytes (or refused if compiled out). */
        r = set_tx(DOC[i].op, DOC[i].p, DOC[i].len, out, &n);
        if (cobra_settings_enabled())
            CHECK(r == COBRA_TX_OK && n == DOC[i].flen && memcmp(out, DOC[i].frame, n) == 0);
        else
            CHECK(r == COBRA_TX_REFUSED_DISABLED && n == 0);
    }
    for (size_t i = 0; i < 6; i++)   /* read class still works with the flag */
        CHECK(cobra_tx_class((const uint8_t[]){ 0x31, 0x60, 0x61, 0x63, 0x66, 0x6c }[i]) == COBRA_CLASS_READ);
    CHECK(cobra_build_tx_auth(0x61, NULL, 0, COBRA_TX_AUTH_SETTINGS, out, sizeof out, &n) == COBRA_TX_OK && n == 2);

    /* The deliberately refused list (README "Control"): refused even with every flag. */
    static const uint8_t DANGER[] = { 0x26, 0x2B, 0x2C, 0x46, 0x51, 0x62, 0x65, 0x6A, 0x6E, 0x6F, 0x79 };
    uint8_t pl[8] = { 0 };
    for (size_t i = 0; i < sizeof DANGER; i++)
        for (size_t len = 0; len <= 6; len++)
            CHECK(cobra_build_tx_auth(DANGER[i], pl, len,
                                      COBRA_TX_AUTH_SETTINGS | COBRA_TX_AUTH_FIRING | COBRA_TX_AUTH_MAINT, out,
                                      sizeof out, &n) == COBRA_TX_REFUSED_OPCODE && n == 0 &&
                  cobra_tx_class(DANGER[i]) == COBRA_CLASS_NONE);
    /* The firing flag does not unlock a settings message. */
    for (size_t i = 0; i < 4; i++) {
        cobra_tx_result_t r = cobra_build_tx_auth(DOC[i].op, DOC[i].p, DOC[i].len, COBRA_TX_AUTH_FIRING, out,
                                                  sizeof out, &n);
        CHECK(r == (cobra_settings_enabled() ? COBRA_TX_REFUSED_UNAUTHORISED : COBRA_TX_REFUSED_DISABLED) && n == 0);
    }
    /* 0x80/0x81 unchanged by the firing class: still settings, same lengths. */
    CHECK(cobra_tx_class(0x80) == COBRA_CLASS_SETTINGS && cobra_tx_class(0x81) == COBRA_CLASS_SETTINGS);

    if (!cobra_settings_enabled()) return;

    /* Lengths. */
    CHECK(set_tx(0x81, FLASH, 2, out, &n) == COBRA_TX_REFUSED_LENGTH && n == 0);
    CHECK(set_tx(0x23, CHAN, 1, out, &n) == COBRA_TX_REFUSED_LENGTH);   /* the 5.x one-byte form */
    CHECK(set_tx(0x80, MCHAN, 4, out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(set_tx(0x27, MODE, 4, out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(set_tx(0x27, NULL, 3, out, &n) == COBRA_TX_REFUSED_LENGTH);

    /* Ranges, as tools/probe.py SETTINGS. */
    CHECK(set_ok(0x81, (const uint8_t[]){ 0xff, 0xfd, 0 }, 3));
    CHECK(!set_ok(0x81, (const uint8_t[]){ 0xff, 0xfe, 0 }, 3) && !set_ok(0x81, (const uint8_t[]){ 0xff, 0xff, 1 }, 3));
    CHECK(!set_ok(0x81, (const uint8_t[]){ 0, 2, 2 }, 3));
    CHECK(set_tx(0x81, (const uint8_t[]){ 0, 2, 2 }, 3, out, &n) == COBRA_TX_REFUSED_VALUE && n == 0);
    CHECK(set_ok(0x23, (const uint8_t[]){ 0, 0 }, 2) && set_ok(0x23, (const uint8_t[]){ 0, 199 }, 2));
    CHECK(!set_ok(0x23, (const uint8_t[]){ 0, 200 }, 2) && !set_ok(0x23, (const uint8_t[]){ 1, 0 }, 2));
    CHECK(set_ok(0x80, (const uint8_t[]){ 0, 2, 0, 199, 4 }, 5));
    CHECK(!set_ok(0x80, (const uint8_t[]){ 0, 2, 0, 200, 0 }, 5) && !set_ok(0x80, (const uint8_t[]){ 0, 2, 0, 5, 5 }, 5));
    CHECK(!set_ok(0x80, (const uint8_t[]){ 0xff, 0xff, 0, 5, 0 }, 5));
    int modes_ok = 0;
    for (int m = 0; m < 256; m++) {
        bool ok = set_ok(0x27, (const uint8_t[]){ 0, 2, (uint8_t)m }, 3);
        bool want = (m >= 0 && m <= 4) || (m >= 8 && m <= 12);
        CHECK(ok == want);
        modes_ok += ok;
    }
    CHECK(modes_ok == 10);
    CHECK(!set_ok(0x27, (const uint8_t[]){ 0xff, 0xfe, 9 }, 3));
}

/* --------------------------------------------------------- firing policy */

static cobra_tx_result_t fire_tx(uint8_t op, const uint8_t *p, size_t len, uint8_t *out, size_t *n)
{
    return cobra_build_tx_auth(op, p, len, COBRA_TX_AUTH_FIRING, out, COBRA_MAX_TX, n);
}

static bool fire_ok(uint8_t op, const uint8_t *p, size_t len)
{
    uint8_t out[COBRA_MAX_TX];
    size_t n;
    return fire_tx(op, p, len, out, &n) == COBRA_TX_OK && n == len + 2;
}

/* 0x67 on channel 5 with the cue mask for the given cues (1-based; 0 ends the list). */
static bool fire_cues_ok(const unsigned *cues, uint8_t want_c0, uint8_t want_c1, uint8_t want_c2)
{
    uint32_t mask = 0;
    for (; *cues; cues++) mask |= 1u << (*cues - 1);
    uint8_t p[5] = { 0, 5, (uint8_t)mask, (uint8_t)(mask >> 8), (uint8_t)(mask >> 16) };
    uint8_t out[COBRA_MAX_TX];
    size_t n;
    if (p[2] != want_c0 || p[3] != want_c1 || p[4] != want_c2) return false;
    if (fire_tx(0x67, p, 5, out, &n) != COBRA_TX_OK || n != 7) return false;
    return out[0] == 0x67 && !memcmp(out + 1, p, 5) && out[6] == cobra_checksum(out, 6);
}

static void test_firing_policy(void)
{
    uint8_t out[COBRA_MAX_TX];
    size_t n;
    static const uint8_t CUE1[] = { 0x00, 0x05, 0x01, 0x00, 0x00 }, CUE1_18[] = { 0x00, 0x05, 0x01, 0x00, 0x02 },
                         ON[] = { 1 }, OFF[] = { 0 };
    static const struct { uint8_t op; const uint8_t *p; size_t len; const char *frame; size_t flen; } DOC[] = {
        { 0x21, NULL, 0, "\x21\x21", 2 },                         /* host-to-remote.md examples */
        { 0x22, NULL, 0, "\x22\x22", 2 },
        { 0x67, CUE1, 5, "\x67\x00\x05\x01\x00\x00\x6d", 7 },
        { 0x67, CUE1_18, 5, "\x67\x00\x05\x01\x00\x02\x6f", 7 },
        { 0x71, NULL, 0, "\x71\x71", 2 },
        { 0x25, ON, 1, "\x25\x01\x26", 3 },
        { 0x25, OFF, 1, "\x25\x00\x25", 3 },
    };
    for (size_t i = 0; i < sizeof DOC / sizeof DOC[0]; i++) {
        CHECK(cobra_tx_class(DOC[i].op) == COBRA_CLASS_FIRING);
        CHECK(strncmp(cobra_tx_name(DOC[i].op), "FIRING ", 7) == 0);
        /* The read-only entry point and the settings flag never build a firing message. */
        memset(out, 0xa5, sizeof out);
        cobra_tx_result_t want_no = cobra_firing_enabled() ? COBRA_TX_REFUSED_UNAUTHORISED : COBRA_TX_REFUSED_DISABLED;
        cobra_tx_result_t r = cobra_build_tx(DOC[i].op, DOC[i].p, DOC[i].len, out, sizeof out, &n);
        CHECK(r == want_no && n == 0 && out[0] == 0xa5);
        r = cobra_build_tx_auth(DOC[i].op, DOC[i].p, DOC[i].len, COBRA_TX_AUTH_SETTINGS, out, sizeof out, &n);
        CHECK(r == want_no && n == 0 && out[0] == 0xa5);
        /* With the firing flag: exactly the documented bytes (or refused if compiled out). */
        r = fire_tx(DOC[i].op, DOC[i].p, DOC[i].len, out, &n);
        if (cobra_firing_enabled())
            CHECK(r == COBRA_TX_OK && n == DOC[i].flen && memcmp(out, DOC[i].frame, n) == 0);
        else
            CHECK(r == COBRA_TX_REFUSED_DISABLED && n == 0);
        /* Both flags together: same as the firing flag alone. */
        r = cobra_build_tx_auth(DOC[i].op, DOC[i].p, DOC[i].len, COBRA_TX_AUTH_SETTINGS | COBRA_TX_AUTH_FIRING, out,
                                sizeof out, &n);
        CHECK(cobra_firing_enabled() ? r == COBRA_TX_OK && n == DOC[i].flen : r == COBRA_TX_REFUSED_DISABLED);
    }
    if (!cobra_firing_enabled()) return;

    /* Lengths (the 5.x 4-byte 0x67 form is refused). */
    uint8_t pl[8] = { 0, 5, 1, 0, 0, 0 };
    CHECK(fire_tx(0x67, pl, 4, out, &n) == COBRA_TX_REFUSED_LENGTH && n == 0);
    CHECK(fire_tx(0x67, pl, 6, out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(fire_tx(0x67, NULL, 5, out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(fire_tx(0x21, pl, 1, out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(fire_tx(0x22, pl, 1, out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(fire_tx(0x71, pl, 1, out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(fire_tx(0x25, pl, 0, out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(fire_tx(0x25, pl, 2, out, &n) == COBRA_TX_REFUSED_LENGTH);

    /* 0x25 values. */
    for (int v = 0; v < 256; v++)
        CHECK(fire_ok(0x25, (const uint8_t[]){ (uint8_t)v }, 1) == (v <= 1));
    CHECK(fire_tx(0x25, (const uint8_t[]){ 2 }, 1, out, &n) == COBRA_TX_REFUSED_VALUE && n == 0);

    /* 0x67 channel range. */
    CHECK(fire_ok(0x67, (const uint8_t[]){ 0, 0, 1, 0, 0 }, 5) && fire_ok(0x67, (const uint8_t[]){ 0, 199, 1, 0, 0 }, 5));
    CHECK(!fire_ok(0x67, (const uint8_t[]){ 0, 200, 1, 0, 0 }, 5) && !fire_ok(0x67, (const uint8_t[]){ 1, 0, 1, 0, 0 }, 5));
    CHECK(fire_tx(0x67, (const uint8_t[]){ 0, 200, 1, 0, 0 }, 5, out, &n) == COBRA_TX_REFUSED_VALUE && n == 0);

    /* Cue mask edges: cue n = bit n-1, little-endian over c0 c1 c2. */
    CHECK(fire_cues_ok((const unsigned[]){ 1, 0 }, 0x01, 0x00, 0x00));
    CHECK(fire_cues_ok((const unsigned[]){ 8, 0 }, 0x80, 0x00, 0x00));
    CHECK(fire_cues_ok((const unsigned[]){ 9, 0 }, 0x00, 0x01, 0x00));
    CHECK(fire_cues_ok((const unsigned[]){ 16, 0 }, 0x00, 0x80, 0x00));
    CHECK(fire_cues_ok((const unsigned[]){ 17, 0 }, 0x00, 0x00, 0x01));
    CHECK(fire_cues_ok((const unsigned[]){ 18, 0 }, 0x00, 0x00, 0x02));
    CHECK(fire_cues_ok((const unsigned[]){ 1, 8, 9, 16, 17, 18, 0 }, 0x81, 0x81, 0x03));
    CHECK(fire_cues_ok((const unsigned[]){ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 0 },
                       0xff, 0xff, 0x03));
    /* No cue, or a bit beyond cue 18 (cue 19 = bit 18, and every higher bit): refused. */
    CHECK(!fire_ok(0x67, (const uint8_t[]){ 0, 5, 0, 0, 0 }, 5));
    CHECK(fire_tx(0x67, (const uint8_t[]){ 0, 5, 0, 0, 0 }, 5, out, &n) == COBRA_TX_REFUSED_VALUE && n == 0);
    for (unsigned bit = 18; bit < 24; bit++) {
        uint8_t p[5] = { 0, 5, 0, 0, (uint8_t)(1u << (bit - 16)) };
        CHECK(!fire_ok(0x67, p, 5));
        p[2] = 1;   /* with a valid cue as well */
        CHECK(!fire_ok(0x67, p, 5));
    }
}

/* ------------------------------------------------- module table, walk, ack */

/* Decoded record for id 0, 1, 2 (the real frames) or a marker. */
static cobra_module_t rec(uint16_t id)
{
    cobra_module_t m;
    memset(&m, 0, sizeof m);
    switch (id) {
    case 0:                  cobra_decode_module(MOD_36A, sizeof MOD_36A, &m); break;
    case 1:                  cobra_decode_module(MOD_36B, sizeof MOD_36B, &m); break;
    case 2:                  cobra_decode_module(MOD_18M, sizeof MOD_18M, &m); break;
    case COBRA_MODULE_START: cobra_decode_module(MOD_START, sizeof MOD_START, &m); break;
    case COBRA_MODULE_END:   cobra_decode_module(MOD_END, sizeof MOD_END, &m); break;
    default: {
        uint8_t x[19];
        memcpy(x, MOD_18M, sizeof x);
        x[4] = (uint8_t)(id >> 8);
        x[5] = (uint8_t)id;
        x[18] = cobra_checksum(x, 18);
        cobra_decode_module(x, sizeof x, &m);
    }
    }
    return m;
}

/* Run one walk whose replies are ids[]; checks each request carries the last id. */
static cobra_walk_state_t walk(cobra_module_table_t *t, const uint16_t *ids, size_t n, uint32_t now,
                               cobra_walk_t *w)
{
    cobra_walk_start(w);
    CHECK(w->next_id == 0xFFFF && cobra_walk_running(w));
    uint16_t prev = 0xFFFF;
    for (size_t i = 0; i < n; i++) {
        CHECK(cobra_walk_running(w) && w->next_id == prev);
        cobra_module_t m = rec(ids[i]);
        cobra_walk_reply(w, t, &m, now);
        prev = ids[i];
    }
    return w->state;
}
#define WALK(t, now, w, ...) \
    walk(t, (const uint16_t[]){ __VA_ARGS__ }, sizeof((const uint16_t[]){ __VA_ARGS__ }) / sizeof(uint16_t), now, w)

static const cobra_module_entry_t *entry(const cobra_module_table_t *t, uint16_t id)
{
    for (int i = 0; i < t->n; i++)
        if (t->e[i].rec.id == id) return &t->e[i];
    return NULL;
}

static void test_walk_merge_real_examples(void)
{
    /* The four walks seen on hardware without a refresh: no markers, rotating
       start, a module left out. Merged in order they give modules 0, 1, 2. */
    static cobra_module_table_t t;
    cobra_walk_t w;
    cobra_table_clear(&t);

    CHECK(WALK(&t, 1000, &w, 0, 2, 0) == COBRA_WALK_REPEAT);
    CHECK(w.n_records == 2 && !w.saw_start);
    CHECK(t.n == 2 && t.e[0].rec.id == 0 && t.e[1].rec.id == 2);

    CHECK(WALK(&t, 6000, &w, 0, 1, 0) == COBRA_WALK_REPEAT);
    CHECK(w.n_records == 2);
    CHECK(t.n == 3 && t.e[0].rec.id == 0 && t.e[1].rec.id == 1 && t.e[2].rec.id == 2);
    CHECK(entry(&t, 2)->heard_ms == 1000);   /* not returned: left alone */
    CHECK(entry(&t, 0)->heard_ms == 6000 && entry(&t, 1)->heard_ms == 6000);

    CHECK(WALK(&t, 11000, &w, 2, 0, 1, 2) == COBRA_WALK_REPEAT);
    CHECK(w.n_records == 3 && t.n == 3);

    CHECK(WALK(&t, 16000, &w, 2, 2) == COBRA_WALK_REPEAT);
    CHECK(w.n_records == 1 && t.n == 3);
    CHECK(entry(&t, 0)->heard_ms == 11000 && entry(&t, 1)->heard_ms == 11000 &&
          entry(&t, 2)->heard_ms == 16000);

    /* The stored records are the real ones. */
    CHECK(entry(&t, 0)->rec.type == COBRA_MOD_36M && entry(&t, 1)->rec.channel == 1);
    CHECK(entry(&t, 2)->rec.type == COBRA_MOD_18M && entry(&t, 2)->rec.signal_dbm == 22);
    CHECK(t.e[0].rec.id == 0 && t.e[1].rec.id == 1 && t.e[2].rec.id == 2);   /* sorted */

    /* A walk updates the record itself, not only the time. */
    uint8_t x[19];
    memcpy(x, MOD_18M, sizeof x);
    x[6] = 0x01;                              /* continuity on cue 1 */
    x[18] = cobra_checksum(x, 18);
    cobra_module_t m;
    CHECK(cobra_decode_module(x, sizeof x, &m));
    cobra_walk_start(&w);
    CHECK(cobra_walk_reply(&w, &t, &m, 17000) == COBRA_WALK_RUNNING && w.next_id == 2);
    CHECK(entry(&t, 2)->rec.continuity == 1u && entry(&t, 2)->heard_ms == 17000 && t.n == 3);
}

static void test_walk_markers(void)
{
    static cobra_module_table_t t;
    cobra_walk_t w;
    cobra_table_clear(&t);

    /* After a refresh: FFFE, records, FFFF. Only the 36M had reported again. */
    CHECK(WALK(&t, 500, &w, 0xFFFE, 0, 1, 0xFFFF) == COBRA_WALK_END_MARKER);
    CHECK(w.saw_start && w.n_records == 2);
    CHECK(t.n == 2 && !entry(&t, 0xFFFE) && !entry(&t, 0xFFFF));

    /* The full verified session: three modules, markers never stored. */
    CHECK(WALK(&t, 600, &w, 0xFFFE, 0, 1, 2, 0xFFFF) == COBRA_WALK_END_MARKER);
    CHECK(t.n == 3 && w.n_records == 3);
    for (int i = 0; i < t.n; i++) CHECK(!t.e[i].rec.is_marker && t.e[i].rec.id < 0xFFFE);

    /* Merging a marker directly is refused. */
    cobra_module_t m = rec(0xFFFF);
    CHECK(!cobra_table_merge(&t, &m, 700) && t.n == 3);
    m = rec(0xFFFE);
    CHECK(!cobra_table_merge(&t, &m, 700) && t.n == 3);

    /* Replies after the walk ended are ignored. */
    m = rec(2);
    CHECK(cobra_walk_reply(&w, &t, &m, 9999) == COBRA_WALK_END_MARKER);
    CHECK(entry(&t, 2)->heard_ms == 600);

    /* No reply ends the walk, keeping what was merged. */
    cobra_table_clear(&t);
    CHECK(WALK(&t, 800, &w, 1) == COBRA_WALK_RUNNING);
    cobra_walk_no_reply(&w);
    CHECK(w.state == COBRA_WALK_NO_REPLY && !cobra_walk_running(&w) && t.n == 1);
    CHECK(strcmp(cobra_walk_state_str(COBRA_WALK_NO_REPLY), "?") != 0);
}

static void test_walk_repeat_and_cap(void)
{
    static cobra_module_table_t t;
    cobra_walk_t w;
    cobra_table_clear(&t);

    /* A repeated id ends the walk even if it is not the first one. */
    CHECK(WALK(&t, 100, &w, 2, 0, 1, 0) == COBRA_WALK_REPEAT);
    CHECK(w.n_seen == 3 && w.n_records == 3);

    /* A queue that never repeats and never ends stops at the reply cap. */
    cobra_table_clear(&t);
    cobra_walk_start(&w);
    uint16_t id = 0;
    while (cobra_walk_running(&w) && id < 1000) {
        cobra_module_t m = rec(id++);
        cobra_walk_reply(&w, &t, &m, 100);
    }
    CHECK(w.state == COBRA_WALK_CAP && id == COBRA_WALK_MAX_REPLIES);
    CHECK(t.n == COBRA_TABLE_MAX && t.refused == COBRA_WALK_MAX_REPLIES - COBRA_TABLE_MAX);
    for (int i = 1; i < t.n; i++) CHECK(t.e[i - 1].rec.id < t.e[i].rec.id);
}

static void test_table_ageing(void)
{
    static cobra_module_table_t t;
    cobra_walk_t w;
    cobra_table_clear(&t);
    const uint32_t T0 = 4000000000u;   /* near the 32-bit wrap of the ms clock */

    CHECK(WALK(&t, T0, &w, 0, 1, 0) == COBRA_WALK_REPEAT);
    CHECK(WALK(&t, T0 + 20000, &w, 2, 2) == COBRA_WALK_REPEAT);

    /* Stale at exactly 30 s, not before. */
    CHECK(!cobra_entry_stale(entry(&t, 0), T0 + COBRA_MODULE_STALE_MS - 1));
    CHECK(cobra_entry_stale(entry(&t, 0), T0 + COBRA_MODULE_STALE_MS));
    CHECK(!cobra_entry_stale(entry(&t, 2), T0 + COBRA_MODULE_STALE_MS));
    CHECK(cobra_table_stale_count(&t, T0 + COBRA_MODULE_STALE_MS) == 2);
    CHECK(cobra_table_stale_count(&t, T0 + 20000 + COBRA_MODULE_STALE_MS) == 3);

    /* Stale entries are kept until 5 minutes. */
    CHECK(cobra_table_age(&t, T0 + COBRA_MODULE_DROP_MS - 1) == 0 && t.n == 3);
    CHECK(cobra_table_age(&t, T0 + COBRA_MODULE_DROP_MS) == 2 && t.n == 1);   /* crosses the wrap */
    CHECK(t.e[0].rec.id == 2);

    /* Heard again: fresh. */
    CHECK(WALK(&t, T0 + COBRA_MODULE_DROP_MS + 1000, &w, 2, 2) == COBRA_WALK_REPEAT);
    CHECK(!cobra_entry_stale(entry(&t, 2), T0 + COBRA_MODULE_DROP_MS + 1000));
    CHECK(cobra_table_age(&t, T0 + 20000 + COBRA_MODULE_DROP_MS) == 0 && t.n == 1);

    cobra_table_clear(&t);
    CHECK(t.n == 0);
}

static void test_ack_rule(void)
{
    uint8_t a[3], out[COBRA_MAX_TX];
    size_t n;
    cobra_notice_t x = { 0, 1, 0, 0x20 };
    CHECK(cobra_ack_payload(&x, a) && a[0] == 0 && a[1] == 1 && a[2] == 0);

    x = (cobra_notice_t){ 1, 2, 0, 0x20 };
    CHECK(cobra_ack_payload(&x, a) && a[0] == 1 && a[1] == 0 && a[2] == 0);

    x = (cobra_notice_t){ 0, 2, 0, 0x20 };
    CHECK(!cobra_ack_payload(&x, a));

    x = (cobra_notice_t){ 0, 0, 0, 0x20 };
    CHECK(!cobra_ack_payload(&x, a));

    x = (cobra_notice_t){ 1, 1, 0, 0x20 };   /* the verified session */
    CHECK(cobra_ack_payload(&x, a) && a[0] == 1 && a[1] == 1 && a[2] == 0);

    /* Every possible notice gives either no ack or one the policy accepts. */
    int bad = 0;
    for (int d = 0; d < 256; d++)
        for (int m = 0; m < 256; m++)
            for (int f = 0; f < 4; f++) {
                x = (cobra_notice_t){ (uint8_t)d, (uint8_t)m, (uint8_t)f, 0 };
                if (cobra_ack_payload(&x, a) &&
                    (cobra_build_tx(COBRA_TX_ACK, a, 3, out, sizeof out, &n) != COBRA_TX_OK ||
                     a[0] > 1 || a[1] > 1 || a[2] > 1 || (a[0] | a[1] | a[2]) == 0))
                    bad++;
            }
    CHECK(bad == 0);
}

/* ------------------------------------- added messages: doc frames, classes, flags */

typedef struct {
    uint8_t op;
    const char *p;          /* payload bytes */
    size_t len;
    const char *frame;      /* host-to-remote.md example */
    size_t flen;
    cobra_tx_class_t cls;
} doc_t;

static const doc_t ADDED[] = {
    { 0x78, "\x01\x00\x00\x00\x00", 5, "\x78\x01\x00\x00\x00\x00\x79", 7, COBRA_CLASS_FIRING },
    { 0x68, "\x00\x00", 2, "\x68\x00\x00\x68", 4, COBRA_CLASS_FIRING },
    { 0x69, "", 0, "\x69\x69", 2, COBRA_CLASS_FIRING },
    { 0x70, "", 0, "\x70\x70", 2, COBRA_CLASS_FIRING },
    { 0x64, "", 0, "\x64\x64", 2, COBRA_CLASS_FIRING },
    { 0x72, "\x00\x00\x02\x58", 4, "\x72\x00\x00\x02\x58\xcc", 6, COBRA_CLASS_FIRING },
    { 0x73, "\x00\x03\x00\x00", 4, "\x73\x00\x03\x00\x00\x76", 6, COBRA_CLASS_FIRING },
    { 0x74, "", 0, "\x74\x74", 2, COBRA_CLASS_FIRING },
    { 0x75, "", 0, "\x75\x75", 2, COBRA_CLASS_FIRING },
    { 0x28, "\x01\x00\x01", 3, "\x28\x01\x00\x01\x2a", 5, COBRA_CLASS_SETTINGS },
    { 0x29, "\x00\x03", 2, "\x29\x00\x03\x2c", 4, COBRA_CLASS_SETTINGS },
    { 0x2A, "\x00\x01", 2, "\x2a\x00\x01\x2b", 4, COBRA_CLASS_SETTINGS },
    { 0x32, "\x00\x12\x01", 3, "\x32\x00\x12\x01\x45", 5, COBRA_CLASS_SETTINGS },
    { 0x24, "", 0, "\x24\x24", 2, COBRA_CLASS_MAINT },
    { 0x77, "", 0, "\x77\x77", 2, COBRA_CLASS_MAINT },
    { 0x6B, "\x05", 1, "\x6b\x05\x70", 3, COBRA_CLASS_READ },          /* fw 6.1.9 form */
    { 0x6D, "\xff", 1, "\x6d\xff\x6c", 3, COBRA_CLASS_READ },
    { 0x48, "\xff", 1, "\x48\xff\x47", 3, COBRA_CLASS_READ },
    { 0x49, "\x00\xff\xff", 3, "\x49\x00\xff\xff\x47", 5, COBRA_CLASS_READ },
    { 0x50, "\x00\x01", 2, "\x50\x00\x01\x51", 4, COBRA_CLASS_READ },
};

static unsigned class_flag(cobra_tx_class_t c)
{
    return c == COBRA_CLASS_SETTINGS ? COBRA_TX_AUTH_SETTINGS : c == COBRA_CLASS_FIRING ? COBRA_TX_AUTH_FIRING
           : c == COBRA_CLASS_MAINT ? COBRA_TX_AUTH_MAINT : COBRA_TX_AUTH_NONE;
}

static bool class_on(cobra_tx_class_t c)
{
    return c == COBRA_CLASS_SETTINGS ? cobra_settings_enabled() : c == COBRA_CLASS_FIRING ? cobra_firing_enabled()
           : c == COBRA_CLASS_MAINT ? cobra_maint_enabled() : true;
}

static void test_added_messages(void)
{
    uint8_t out[COBRA_MAX_TX];
    size_t n;
    for (size_t i = 0; i < sizeof ADDED / sizeof ADDED[0]; i++) {
        const doc_t *d = &ADDED[i];
        const uint8_t *p = (const uint8_t *)d->p;
        CHECK(cobra_tx_class(d->op) == d->cls);
        CHECK(strcmp(cobra_tx_name(d->op), "?") != 0);
        unsigned own = class_flag(d->cls);
        /* Every flag combination: only its own flag (or none for reads) builds it, and only if compiled in. */
        for (unsigned fl = 0; fl <= 7; fl++) {
            memset(out, 0xa5, sizeof out);
            cobra_tx_result_t r = cobra_build_tx_auth(d->op, p, d->len, fl, out, sizeof out, &n);
            bool want_ok = class_on(d->cls) && (own == COBRA_TX_AUTH_NONE || (fl & own));
            if (want_ok) {
                CHECK(r == COBRA_TX_OK && n == d->flen && memcmp(out, d->frame, n) == 0);
            } else {
                CHECK(r == (class_on(d->cls) ? COBRA_TX_REFUSED_UNAUTHORISED : COBRA_TX_REFUSED_DISABLED));
                CHECK(n == 0 && out[0] == 0xa5);
            }
        }
        /* Wrong length (0x6B also takes 2 bytes: 3 is wrong). */
        uint8_t pl[8] = { 0 };
        CHECK(cobra_build_tx_auth(d->op, pl, d->len + (d->op == 0x6B ? 2u : 1u), 7, out, sizeof out, &n) != COBRA_TX_OK &&
              n == 0);
    }
    CHECK(strncmp(cobra_tx_name(0x24), "MAINT ", 6) == 0 && strncmp(cobra_tx_name(0x77), "MAINT ", 6) == 0);
    CHECK(cobra_tx_class(0x21) == COBRA_CLASS_FIRING && cobra_tx_class(0x22) == COBRA_CLASS_FIRING);

    /* Field values. */
    const unsigned ALL = COBRA_TX_AUTH_SETTINGS | COBRA_TX_AUTH_FIRING | COBRA_TX_AUTH_MAINT;
#define OK(op, len, ...) (cobra_build_tx_auth(op, (const uint8_t[]){ __VA_ARGS__ }, len, ALL, out, sizeof out, &n) == COBRA_TX_OK)
    CHECK(OK(0x6B, 2, 0, 199) && !OK(0x6B, 2, 0, 200) && !OK(0x6B, 2, 1, 0));   /* BE16 form (fw 7.0+, assumed) */
    CHECK(OK(0x6B, 1, 0) && OK(0x6B, 1, 199) && !OK(0x6B, 1, 200) && !OK(0x6B, 1, 0xFF));
    CHECK(cobra_build_tx(0x6B, NULL, 0, out, sizeof out, &n) == COBRA_TX_REFUSED_LENGTH);
    CHECK(!OK(0x6B, 3, 0, 0, 5));
    if (cobra_firing_enabled()) {
        CHECK(OK(0x78, 5, 0xFE, 1, 0xFF, 0xFF, 0) && !OK(0x78, 5, 0xFF, 0, 0, 0, 0));
        CHECK(!OK(0x78, 5, 0, 2, 0, 0, 0) && !OK(0x78, 5, 0, 0, 0, 0, 1));
        CHECK(OK(0x68, 2, 3, 1) && !OK(0x68, 2, 0xFF, 0) && !OK(0x68, 2, 0, 2));
        CHECK(OK(0x73, 4, 0xFF, 0xFF, 0, 0xFE) && !OK(0x73, 4, 0, 1, 1, 0) && !OK(0x73, 4, 0, 1, 0, 0xFF));
        CHECK(OK(0x72, 4, 0xFF, 0xFF, 0xFF, 0xFF));
    }
    if (cobra_settings_enabled()) {
        int dm = 0;
        for (int v = 0; v < 256; v++) dm += OK(0x29, 2, 0, (uint8_t)v);
        CHECK(dm == 21 && OK(0x29, 2, 0, 23) && OK(0x29, 2, 0, 29) && !OK(0x29, 2, 0, 19) && !OK(0x29, 2, 0xFF, 0));
        CHECK(OK(0x2A, 2, 0, 2) && !OK(0x2A, 2, 0, 3) && !OK(0x2A, 2, 0xFF, 0));
        CHECK(OK(0x28, 3, 9, 0, 1) && !OK(0x28, 3, 1, 0xFF, 0) && !OK(0x28, 3, 1, 0, 2));
        CHECK(OK(0x32, 3, 0xFF, 0xFD, 1) && !OK(0x32, 3, 0xFF, 0xFE, 0) && !OK(0x32, 3, 0, 2, 2));
    }
#undef OK
}

static void test_firmware_gate(void)
{
    cobra_devinfo_t d = { .device_type = 1, .fw_major = 6, .fw_minor = 1, .fw_rev = 9, .fw_sub = 'r' };
    char why[96] = "";
    CHECK(!cobra_tx_fw_check(0x80, &d, why, sizeof why));
    CHECK(strstr(why, "needs remote firmware 7.2 or later") && strstr(why, "6.1.9"));
    CHECK(!cobra_tx_fw_check(0x81, &d, NULL, 0));
    CHECK(cobra_tx_fw_check(0x23, &d, why, sizeof why) && cobra_tx_fw_check(0x67, &d, NULL, 0));
    d.fw_major = 7, d.fw_minor = 1, d.fw_rev = 99;
    CHECK(!cobra_tx_fw_check(0x80, &d, NULL, 0));
    d.fw_minor = 2, d.fw_rev = 0;
    CHECK(cobra_tx_fw_check(0x80, &d, NULL, 0) && cobra_tx_fw_check(0x81, &d, NULL, 0));
    d.fw_major = 8, d.fw_minor = 0;
    CHECK(cobra_tx_fw_check(0x81, &d, NULL, 0));
    CHECK(!cobra_tx_fw_check(0x81, NULL, why, sizeof why) && strstr(why, "not known"));
    uint8_t ma, mi, re;
    CHECK(cobra_tx_min_fw(0x80, &ma, &mi, &re) && ma == 7 && mi == 2 && re == 0);
    CHECK(!cobra_tx_min_fw(0x6B, &ma, &mi, &re));

    /* 0x6B payload by remote firmware: 1 byte below 7.0 and while unknown, BE16 from 7.0. */
    uint8_t p[2];
    d.fw_major = 6, d.fw_minor = 1, d.fw_rev = 9;
    CHECK(cobra_fired_request(5, NULL, p) == 1 && p[0] == 5);
    CHECK(cobra_fired_request(199, &d, p) == 1 && p[0] == 199);
    d.fw_minor = 99, d.fw_rev = 99;
    CHECK(cobra_fired_request(2, &d, p) == 1 && p[0] == 2);
    d.fw_major = 7, d.fw_minor = 0, d.fw_rev = 0;
    CHECK(cobra_fired_request(2, &d, p) == 2 && p[0] == 0 && p[1] == 2);
    d.fw_major = 6;
    CHECK(cobra_fired_request(300, &d, p) == 1 && p[0] == 0xFF);   /* out of range: refused by the policy */
    uint8_t out[COBRA_MAX_TX];
    size_t n;
    CHECK(cobra_build_tx(0x6B, p, 1, out, sizeof out, &n) == COBRA_TX_REFUSED_VALUE);
}

/* A message from frames through the assembler (frames need not carry valid checksums here). */
static const cobra_msg_t *msg_of(cobra_assembler_t *a, const uint8_t *f, size_t n)
{
    cobra_asm_init(a, COBRA_ASM_TIMEOUT_MS);
    return cobra_asm_push(a, f, n, 1) == COBRA_ASM_COMPLETE ? &a->msg : NULL;
}

/* 0x46 script progress, frames from the fw 6.1.9 remote playing "BridgeTest" (5 events, 5.00 s). */
static void test_progress_decode(void)
{
    static const uint8_t P1[] = { 0x46, 0x13, 0x01, 0x01, 0x00, 0x00, 0x01, 0xe3, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00,
                                  0x00, 0x00, 0x05, 0x57, 0x9e };
    static const uint8_t P2[] = { 0x46, 0x13, 0x01, 0x01, 0x00, 0x00, 0x01, 0xed, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00,
                                  0x00, 0x00, 0x05, 0x57, 0xa8 };
    static const uint8_t P3[] = { 0x46, 0x13, 0x01, 0x01, 0x00, 0x00, 0x01, 0xf7, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00,
                                  0x00, 0x00, 0x05, 0x57, 0xb2 };
    static const uint8_t P4[] = { 0x46, 0x13, 0x01, 0x01, 0x00, 0x00, 0x01, 0xf7, 0x00, 0x00, 0x05, 0x00, 0x00, 0x00,
                                  0x00, 0xff, 0xff, 0x9d, 0xf3 };
    static const uint8_t P5[] = { 0x46, 0x13, 0x01, 0x01, 0x00, 0x00, 0x02, 0x5b, 0x00, 0xff, 0xff, 0x00, 0x00, 0x00,
                                  0x00, 0xff, 0xff, 0x5f, 0x13 };
    static const struct { const uint8_t *f; uint32_t cs; uint16_t next; } W[] = {
        { P1, 483, 3 }, { P2, 493, 3 }, { P3, 503, 3 }, { P4, 503, 5 }, { P5, 603, COBRA_PROGRESS_NONE },
    };
    for (size_t i = 0; i < sizeof W / sizeof W[0]; i++) {
        cobra_progress_t p;
        CHECK(cobra_checksum(W[i].f, 18) == W[i].f[18]);
        CHECK(cobra_decode_progress(W[i].f, 19, &p) && p.elapsed_cs == W[i].cs && p.next_event == W[i].next);
    }
    /* The reader accepts them back to back (they arrive ~100 ms apart). */
    uint8_t stream[5 * 19];
    for (size_t i = 0; i < 5; i++) memcpy(stream + 19 * i, W[i].f, 19);
    cobra_reader_t r;
    cobra_reader_init(&r);
    ngot = 0;
    feed(&r, stream, sizeof stream);
    CHECK(ngot == 5 && r.junk == 0 && got_is(0, P1, sizeof P1) && got_is(4, P5, sizeof P5));
    cobra_progress_t p;
    CHECK(!cobra_decode_progress(P1, 11, &p));          /* too short (and the length byte disagrees) */
    CHECK(!cobra_decode_progress(NOTICE_SET, sizeof NOTICE_SET, &p));
    CHECK(!strcmp(cobra_rx_name(0x46), "script progress"));
    /* Never sent: 0x46 is not in the policy table. */
    uint8_t out[COBRA_MAX_TX];
    size_t n;
    CHECK(cobra_build_tx_auth(0x46, NULL, 0, 7, out, sizeof out, &n) == COBRA_TX_REFUSED_OPCODE);
}

static void test_fired_decode(void)
{
    static cobra_assembler_t a;
    cobra_fired_t f;
    /* 2-byte channel (13-byte frame): channel 2, fired cues 1 and 18, last cue 1. */
    static const uint8_t W2[] = { 0x42, 0x0d, 0x01, 0x01, 0x00, 0x02, 0x01, 0x00, 0x20, 0x01, 0x00, 0x00, 0x00 };
    CHECK(cobra_decode_fired(msg_of(&a, W2, sizeof W2), &f));
    CHECK(f.width == 2 && f.channel == 2 && !f.end && f.fired == (1u | 1u << 17) && f.last == 1u);
    /* 1-byte channel (12-byte frame): channel 7, cues 6, 7, 12 and 13. */
    static const uint8_t W1[] = { 0x42, 0x0c, 0x01, 0x01, 0x07, 0x20, 0x21, 0x01, 0x00, 0x00, 0x00, 0x00 };
    CHECK(cobra_decode_fired(msg_of(&a, W1, sizeof W1), &f));
    CHECK(f.width == 1 && f.channel == 7 && !f.end && f.fired == (1u << 5 | 1u << 6 | 1u << 11 | 1u << 12) && !f.last);
    /* Only 6 bits of each byte count. */
    static const uint8_t HI[] = { 0x42, 0x0d, 0x01, 0x01, 0x00, 0x03, 0xc0, 0xc0, 0xc0, 0xff, 0x00, 0x00, 0x00 };
    CHECK(cobra_decode_fired(msg_of(&a, HI, sizeof HI), &f) && f.fired == 0 && f.last == 0x3f);
    /* End markers, both widths. */
    static const uint8_t E2[] = { 0x42, 0x0d, 0x01, 0x01, 0xff, 0xff, 0, 0, 0, 0, 0, 0, 0 };
    static const uint8_t E1[] = { 0x42, 0x0c, 0x01, 0x01, 0xff, 0, 0, 0, 0, 0, 0, 0 };
    CHECK(cobra_decode_fired(msg_of(&a, E2, sizeof E2), &f) && f.end);
    CHECK(cobra_decode_fired(msg_of(&a, E1, sizeof E1), &f) && f.end && f.width == 1);
    /* 14-byte form, as the fw 6.1.9 remote answers `6b 00` and the 0x6D walk: 2-byte channel. */
    static const uint8_t B0[] = { 0x42, 0x0e, 0x01, 0x01, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0x52 };
    static const uint8_t BE[] = { 0x42, 0x0e, 0x01, 0x01, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0x51 };
    CHECK(cobra_checksum(B0, 13) == 0x52 && cobra_checksum(BE, 13) == 0x51);
    CHECK(cobra_decode_fired(msg_of(&a, B0, sizeof B0), &f));
    CHECK(f.width == 2 && f.channel == 0 && !f.end && !f.fired && !f.last);
    CHECK(cobra_decode_fired(msg_of(&a, BE, sizeof BE), &f) && f.end);   /* not "channel 65280" */
    /* The real reply to `6b 02` on fw 6.1.9 after cue 10 (from the bridge, TEST) and cue 15 (from the remote's own
       buttons) were fired on channel 2 (2026-12-05): channel 2, fired 10, 11 and 15, last fired 15. */
    static const uint8_t REAL[] = { 0x42, 0x0e, 0x01, 0x01, 0x00, 0x02, 0x00, 0x18, 0x04, 0x00, 0x00, 0x04, 0x00, 0x74 };
    CHECK(cobra_checksum(REAL, 13) == 0x74);
    CHECK(cobra_decode_fired(msg_of(&a, REAL, sizeof REAL), &f));
    CHECK(f.width == 2 && f.channel == 2 && !f.end && f.fired == (1u << 9 | 1u << 10 | 1u << 14) && f.last == 1u << 14);
    /* 2-byte layout: 0xFF in the first channel byte is an end marker too. */
    static const uint8_t E3[] = { 0x42, 0x0d, 0x01, 0x01, 0xff, 0x00, 0, 0, 0, 0, 0, 0, 0 };
    CHECK(cobra_decode_fired(msg_of(&a, E3, sizeof E3), &f) && f.end);
    /* The end marker is never stored. */
    static cobra_fired_table_t ft;
    cobra_fired_clear(&ft);
    CHECK(cobra_decode_fired(msg_of(&a, BE, sizeof BE), &f) && !cobra_fired_merge(&ft, &f, 1) && ft.n == 0);
    /* Too short, wrong type. */
    static const uint8_t SHORT[] = { 0x42, 0x0b, 0x01, 0x01, 0x02, 0, 0, 0, 0, 0, 0 };
    CHECK(!cobra_decode_fired(msg_of(&a, SHORT, sizeof SHORT), &f));
    CHECK(!cobra_decode_fired(msg_of(&a, NOTICE_SET, sizeof NOTICE_SET), &f));

    /* The table: sorted by channel, updated in place, end markers ignored, full = refused. */
    static cobra_fired_table_t t;
    cobra_fired_clear(&t);
    cobra_fired_t x = { .channel = 9, .fired = 1, .width = 2 };
    CHECK(cobra_fired_merge(&t, &x, 10));
    x.channel = 2;
    CHECK(cobra_fired_merge(&t, &x, 20));
    x.fired = 3;
    CHECK(cobra_fired_merge(&t, &x, 30));
    CHECK(t.n == 2 && t.e[0].channel == 2 && t.e[0].fired == 3 && t.e[0].heard_ms == 30 && t.e[1].channel == 9);
    x.end = true;
    CHECK(!cobra_fired_merge(&t, &x, 40) && t.n == 2);
    x.end = false;
    for (uint16_t c = 100; c < 100 + COBRA_FIRED_MAX; c++) {
        x.channel = c;
        cobra_fired_merge(&t, &x, 50);
    }
    CHECK(t.n == COBRA_FIRED_MAX && t.refused == 2);
}

/* Fired this session: marks, reads (the remote is the truth), pending window, sources, room. */
static void test_shots(void)
{
    static cobra_shots_t t;
    cobra_shots_clear(&t);
    const uint32_t C10 = 1u << 9, C11 = 1u << 10, C15 = 1u << 14;
    /* The app fires cue 10 on channel 2 at 1 s: pending. */
    CHECK(cobra_shots_mark(&t, 2, C10, COBRA_SHOT_APP, 1000) == 1);
    CHECK(t.n == 1 && t.ch[0].channel == 2 && t.ch[0].mask == C10 && !t.ch[0].confirmed && !t.ch[0].read_ms);
    CHECK(t.ch[0].src[9] == COBRA_SHOT_APP && t.ch[0].t_ms[9] == 1000 && cobra_shots_count(&t) == 1);
    /* Marked again: unchanged (keeps the first source and time). Bits above cue 18 are ignored. */
    CHECK(cobra_shots_mark(&t, 2, C10 | 1u << 20, COBRA_SHOT_SCRIPT, 1500) == 0 && t.ch[0].src[9] == COBRA_SHOT_APP);
    /* A read 0.5 s later that does not list it yet: still pending, kept. */
    CHECK(!cobra_shots_read(&t, 2, 0, COBRA_SHOT_REMOTE, 1500) && t.ch[0].mask == C10 && t.ch[0].read_ms == 1500);
    /* The real read (the frame in test_fired_decode): 10, 11, 15. 10 confirmed (still "app"), 11 and 15 new
       ("remote", first seen now). */
    CHECK(cobra_shots_read(&t, 2, C10 | C11 | C15, COBRA_SHOT_REMOTE, 2000));
    CHECK(t.ch[0].mask == (C10 | C11 | C15) && t.ch[0].confirmed == t.ch[0].mask);
    CHECK(t.ch[0].src[9] == COBRA_SHOT_APP && t.ch[0].t_ms[9] == 1000);
    CHECK(t.ch[0].src[10] == COBRA_SHOT_REMOTE && t.ch[0].src[14] == COBRA_SHOT_REMOTE && t.ch[0].t_ms[14] == 2000);
    CHECK(!cobra_shots_read(&t, 2, C10 | C11 | C15, COBRA_SHOT_REMOTE, 7000));   /* same again: no change */
    /* The remote no longer lists 11 (its record is the truth): dropped although confirmed before. */
    CHECK(cobra_shots_read(&t, 2, C10 | C15, COBRA_SHOT_REMOTE, 8000) && t.ch[0].mask == (C10 | C15));
    CHECK(t.ch[0].src[10] == 0 && cobra_shots_count(&t) == 2);
    /* A mark the remote never confirms is dropped by the first read COBRA_SHOT_PENDING_MS after it. */
    CHECK(cobra_shots_mark(&t, 2, 1u, COBRA_SHOT_SCRIPT, 10000) == 1);
    CHECK(!cobra_shots_read(&t, 2, C10 | C15, COBRA_SHOT_REMOTE, 10000 + COBRA_SHOT_PENDING_MS - 1) &&
          (t.ch[0].mask & 1u));
    CHECK(cobra_shots_read(&t, 2, C10 | C15, COBRA_SHOT_REMOTE, 10000 + COBRA_SHOT_PENDING_MS) &&
          !(t.ch[0].mask & 1u));
    /* An empty read (after a remote restart) removes the channel; a read of an unknown channel with nothing
       fired adds nothing. */
    CHECK(cobra_shots_read(&t, 2, 0, COBRA_SHOT_REMOTE, 20000) && t.n == 0);
    CHECK(!cobra_shots_read(&t, 5, 0, COBRA_SHOT_REMOTE, 20000) && t.n == 0);
    /* Sorted by channel; a read adds a channel too; the source is the caller's choice. */
    CHECK(cobra_shots_mark(&t, 9, 1u << 17, COBRA_SHOT_APP, 1) == 1);
    CHECK(cobra_shots_read(&t, 0, 3u, COBRA_SHOT_SCRIPT, 2) && t.n == 2 && t.ch[0].channel == 0 && t.ch[1].channel == 9);
    CHECK(t.ch[0].src[0] == COBRA_SHOT_SCRIPT && t.ch[0].src[1] == COBRA_SHOT_SCRIPT && cobra_shots_count(&t) == 3);
    CHECK(!strcmp(cobra_shot_src_name(COBRA_SHOT_APP), "app") && !strcmp(cobra_shot_src_name(COBRA_SHOT_REMOTE), "remote") &&
          !strcmp(cobra_shot_src_name(COBRA_SHOT_SCRIPT), "script") && !strcmp(cobra_shot_src_name(0), "?"));
    /* Full: further channels are refused and counted per cue. */
    for (uint16_t c = 100; c < 100 + COBRA_SHOT_CHANNELS; c++) cobra_shots_mark(&t, c, 1u, COBRA_SHOT_APP, 3);
    CHECK(t.n == COBRA_SHOT_CHANNELS && t.refused == 2);
    CHECK(cobra_shots_read(&t, 0, 0, COBRA_SHOT_REMOTE, 4) && t.n == COBRA_SHOT_CHANNELS - 1);
    cobra_shots_clear(&t);
    CHECK(t.n == 0 && !t.refused && cobra_shots_count(&t) == 0);
}

static void test_scripts(void)
{
    static cobra_assembler_t a;
    cobra_asm_init(&a, COBRA_ASM_TIMEOUT_MS);
    /* The real two-fragment header from verified.md. */
    CHECK(cobra_asm_push(&a, S44_FRAG1, sizeof S44_FRAG1, 1) == COBRA_ASM_PARTIAL);
    CHECK(cobra_asm_push(&a, S44_FRAG2_A, sizeof S44_FRAG2_A, 2) == COBRA_ASM_COMPLETE);
    cobra_script_hdr_t h;
    CHECK(cobra_decode_script(&a.msg, &h));
    CHECK(!h.end && h.id == 0 && h.events == 5 && h.length_cs == 500 && !h.step && h.groups == 0);
    CHECK(h.trig_channel == 0 && h.button2 == -1 && strcmp(h.name, "BridgeTest") == 0);
    static const uint8_t END44[] = { 0x44, 0x06, 0x01, 0x01, 0xff, 0x00 };
    CHECK(cobra_decode_script(msg_of(&a, END44, sizeof END44), &h) && h.end);

    /* The real first event: 1.00 s, channel 0, cue 1, row 2, "test A1". */
    static const uint8_t EV0[] = { 0x65, 0x1e, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x64, 0x00, 0x00,
                                   0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x02, 0x74, 0x65, 0x73, 0x74, 0x20, 0x41,
                                   0x31, 0x00, 0x00, 0x3e };
    CHECK(cobra_checksum(EV0, sizeof EV0 - 1) == EV0[sizeof EV0 - 1]);
    cobra_script_event_t e;
    CHECK(cobra_decode_event(msg_of(&a, EV0, sizeof EV0), &e));
    CHECK(e.script == 0 && e.index == 0 && e.time_cs == 100 && !e.step && e.channel == 0 && e.cues == 1);
    CHECK(e.group == 0 && e.row == 2 && strcmp(e.desc, "test A1") == 0);
    /* Cue 18 is 00 02 00 00 (verified.md, event 5). */
    uint8_t ev18[sizeof EV0];
    memcpy(ev18, EV0, sizeof EV0);
    ev18[13] = 0x00, ev18[14] = 0x02, ev18[15] = 0x00, ev18[16] = 0x00;
    CHECK(cobra_decode_event(msg_of(&a, ev18, sizeof ev18), &e) && e.cues == 1u << 17);
    /* End of list: index above 60000. */
    static const uint8_t EVEND[] = { 0x65, 0x08, 0x01, 0x01, 0x00, 0xff, 0xff, 0x00 };
    CHECK(cobra_decode_event(msg_of(&a, EVEND, sizeof EVEND), &e) && e.index > COBRA_EVENT_END_ABOVE);

    /* Store: 8 scripts kept, the 9th flags truncated; 200 events kept per script, then truncated. */
    static cobra_script_index_t ix;
    static cobra_script_events_t ev;
    cobra_scripts_clear(&ix);
    cobra_script_hdr_t sh = { 0 };
    for (int i = 0; i < COBRA_SCRIPTS_MAX; i++) {
        sh.id = (uint8_t)(i * 2);
        CHECK(cobra_scripts_add(&ix, &sh) == i);
    }
    CHECK(!ix.truncated && ix.n == COBRA_SCRIPTS_MAX);
    sh.id = 99;
    CHECK(cobra_scripts_add(&ix, &sh) == -1 && ix.truncated && ix.n == COBRA_SCRIPTS_MAX);
    CHECK(cobra_scripts_find(&ix, 14) == 7 && cobra_scripts_find(&ix, 99) == -1);
    sh.end = true;
    CHECK(cobra_scripts_add(&ix, &sh) == -1);
    /* Per-script blocks: the store itself is small (one 8 x 200 block, about 70 KB, never fitted on the
       bridge's heap, so no event was kept), and one block is at most 200 entries. */
    CHECK(sizeof(cobra_script_events_t) < 256);
    CHECK(cobra_script_events_cap(0) == 1 && cobra_script_events_cap(6) == 6 &&
          cobra_script_events_cap(60000) == COBRA_SCRIPT_EVENTS_MAX);
    CHECK(sizeof(cobra_script_event_t) * cobra_script_events_cap(65535) <= 16 * 1024);
    static cobra_script_event_t block3[COBRA_SCRIPT_EVENTS_MAX];
    ev.e[3] = block3;
    ev.cap[3] = COBRA_SCRIPT_EVENTS_MAX;
    int kept = 0;
    for (int k = 0; k < COBRA_SCRIPT_EVENTS_MAX + 5; k++) {
        e.index = (uint16_t)k;
        kept += cobra_scripts_add_event(&ix, &ev, 3, &e);
    }
    CHECK(kept == COBRA_SCRIPT_EVENTS_MAX && ix.s[3].stored == COBRA_SCRIPT_EVENTS_MAX && ix.s[3].events_truncated);
    CHECK(ev.e[3][199].index == 199 && ev.n[3] == COBRA_SCRIPT_EVENTS_MAX && !ix.s[3].events_lost);
    CHECK(!ix.s[2].events_truncated);
    CHECK(cobra_scripts_add_event(&ix, NULL, 2, &e) && ix.s[2].stored == 1);   /* count-only store */
    CHECK(!ix.s[2].events_lost);
    /* No block for slot 1 (no memory): counted, not kept, and said so. */
    CHECK(cobra_scripts_add_event(&ix, &ev, 1, &e) && ix.s[1].stored == 1 && ev.n[1] == 0 && ix.s[1].events_lost);
    /* A block smaller than the events that arrive: the rest are lost, not written past it. */
    static cobra_script_event_t block0[2];
    ev.e[0] = block0;
    ev.cap[0] = 2;
    for (int k = 0; k < 3; k++) {
        e.index = (uint16_t)(10 + k);
        CHECK(cobra_scripts_add_event(&ix, &ev, 0, &e));
    }
    CHECK(ev.n[0] == 2 && block0[1].index == 11 && ix.s[0].stored == 3 && ix.s[0].events_lost);
    CHECK(!cobra_scripts_add_event(&ix, &ev, 8, &e) && !cobra_scripts_add_event(&ix, &ev, -1, &e));

    /* Group name. */
    static const uint8_t G[] = { 0x50, 0x0b, 0x01, 0x01, 'F', 'r', 'o', 'n', 't', 0x00, 0x00 };
    char name[COBRA_GROUP_NAME_MAX];
    CHECK(cobra_decode_group_name(msg_of(&a, G, sizeof G), name, sizeof name) && strcmp(name, "Front") == 0);

    /* Script state from 0x41: the verified status (mode 1, TEST) has none; mode bit 0x20 = running. */
    cobra_status_t st;
    cobra_script_state_t ss;
    CHECK(cobra_decode_status(STATUS, sizeof STATUS, &st) && !cobra_status_script(&st, &ss));
    st.mode = 0x31;
    CHECK(cobra_status_script(&st, &ss) && ss.running && ss.started && !ss.awaiting_deadman && ss.have_event_index);
}

int main(void)
{
    DEVINFO[sizeof DEVINFO - 1] = cobra_checksum(DEVINFO, sizeof DEVINFO - 1);

    test_checksums_of_real_frames();
    test_reader_whole_session();
    test_reader_resync();
    test_reader_fragments();
    test_assembler();
    test_decode_notice();
    test_decode_devinfo();
    test_decode_status();
    test_decode_modules();
    test_tx_allowed();
    test_tx_refused();
    test_settings_policy();
    test_firing_policy();
    test_walk_merge_real_examples();
    test_walk_markers();
    test_walk_repeat_and_cap();
    test_table_ageing();
    test_ack_rule();
    test_added_messages();
    test_firmware_gate();
    test_fired_decode();
    test_shots();
    test_progress_decode();
    test_scripts();

    printf("%d checks, %d failed (settings %s, firing %s, maint %s)\n", passes + fails, fails,
           cobra_settings_enabled() ? "compiled in" : "compiled out",
           cobra_firing_enabled() ? "compiled in" : "compiled out",
           cobra_maint_enabled() ? "compiled in" : "compiled out");
    printf("%s\n", fails ? "FAILED" : "ALL PASSED");
    return fails ? 1 : 0;
}
