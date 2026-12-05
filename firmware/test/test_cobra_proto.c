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
    static const uint8_t allowed[] = { 0x31, 0x60, 0x61, 0x63, 0x66, 0x6c, 0x23, 0x27, 0x80, 0x81,
                                       0x21, 0x22, 0x25, 0x67, 0x71 };
    int refused = 0, total = 0;
    for (int op = 0; op < 256; op++) {
        if (memchr(allowed, op, sizeof allowed)) continue;
        for (size_t len = 0; len <= 6; len++) {
            for (unsigned fl = 0; fl <= (COBRA_TX_AUTH_SETTINGS | COBRA_TX_AUTH_FIRING); fl++) {
                memset(out, 0xa5, sizeof out);
                n = 99;
                total++;
                if (cobra_build_tx_auth((uint8_t)op, pl, len, fl, out, sizeof out, &n) == COBRA_TX_REFUSED_OPCODE
                    && n == 0 && out[0] == 0xa5 && cobra_tx_class((uint8_t)op) == COBRA_CLASS_NONE)
                    refused++;
            }
        }
    }
    CHECK(refused == total && total == 241 * 7 * 4);
    CHECK(strcmp(cobra_tx_name(0x68), "?") == 0);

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

    /* Every other arming, script, step, jump, clear, upload and reboot opcode: refused even with
       both flags. */
    static const uint8_t DANGER[] = { 0x24, 0x26, 0x28, 0x29, 0x2A, 0x2B, 0x2C, 0x32, 0x46,
                                      0x48, 0x49, 0x50, 0x51, 0x62, 0x64, 0x65, 0x68, 0x69, 0x6A, 0x6B,
                                      0x6D, 0x6E, 0x6F, 0x70, 0x72, 0x73, 0x74, 0x75, 0x77, 0x78, 0x79 };
    uint8_t pl[8] = { 0 };
    for (size_t i = 0; i < sizeof DANGER; i++)
        for (size_t len = 0; len <= 6; len++)
            CHECK(cobra_build_tx_auth(DANGER[i], pl, len, COBRA_TX_AUTH_SETTINGS | COBRA_TX_AUTH_FIRING, out,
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

    printf("%d checks, %d failed (settings %s, firing %s)\n", passes + fails, fails,
           cobra_settings_enabled() ? "compiled in" : "compiled out",
           cobra_firing_enabled() ? "compiled in" : "compiled out");
    printf("%s\n", fails ? "FAILED" : "ALL PASSED");
    return fails ? 1 : 0;
}
