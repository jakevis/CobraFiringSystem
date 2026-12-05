/*
 * Host unit tests for main/library_logic.c (the scene library store):
 *   - the streaming JSON check: valid and invalid documents, fed whole, one
 *     byte at a time and in uneven pieces; the top-level object and "v":1 rule;
 *   - examples/library.json passes;
 *   - the If-Match parser;
 *   - which copy is the newest and which one a write may overwrite.
 *     make -C firmware/test
 */
#include "library_logic.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int fails, passes;

#define CHECK(cond) do { \
    if (cond) passes++; \
    else { fails++; printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } \
} while (0)

/* Check a document fed in pieces of `piece` bytes (0 = whole). NULL = valid. */
static const char *check_doc(const char *doc, size_t len, size_t piece)
{
    static char buf[160];
    libj_t j;
    libj_init(&j);
    if (!piece) piece = len ? len : 1;
    for (size_t i = 0; i < len; i += piece) {
        size_t n = len - i < piece ? len - i : piece;
        libj_feed(&j, (const uint8_t *)doc + i, n);
    }
    return libj_end(&j, buf, sizeof buf);
}

/* Same verdict whole, byte by byte and in 3- and 7-byte pieces. */
static bool ok(const char *doc)
{
    size_t len = strlen(doc);
    bool v = check_doc(doc, len, 0) == NULL;
    static const size_t pieces[] = { 1, 3, 7 };
    for (size_t i = 0; i < 3; i++)
        if ((check_doc(doc, len, pieces[i]) == NULL) != v) {
            printf("  piece size %zu disagrees on: %s\n", pieces[i], doc);
            fails++;
        }
    return v;
}

static void test_valid(void)
{
    CHECK(ok("{\"v\":1}"));
    CHECK(ok("{\"v\":1,\"inventory\":[],\"scenes\":[],\"shows\":[]}"));
    CHECK(ok("  \r\n{ \"v\" : 1 , \"x\" : [ ] } \n"));
    CHECK(ok("{\"inventory\":[{\"id\":\"a\",\"channel\":0,\"cue\":1,\"duration_s\":3.5,\"wired\":true}],\"v\":1}"));
    CHECK(ok("{\"v\":1,\"n\":[-0,0.5,1e3,1E+3,2e-2,-12.75e10,0,10]}"));
    CHECK(ok("{\"v\":1,\"s\":\"a\\\"b\\\\c\\/d\\b\\f\\n\\r\\t\\u00e9\\uD83D\"}"));
    CHECK(ok("{\"v\":1,\"s\":\"caf\xc3\xa9 \xe2\x9c\x93 \xf0\x9f\x8e\x86\"}"));
    CHECK(ok("{\"v\":1,\"a\":[[[]],{},{\"b\":{\"c\":null}},true,false,null]}"));
    CHECK(ok("{\"v\":1,\"deep\":{\"v\":2}}"));                 /* only the top-level "v" counts */
    CHECK(ok("{\"x\":{\"v\":\"no\"},\"v\":1}"));
    CHECK(ok("{\"v\":1,\"v\":1}"));
}

static void test_invalid(void)
{
    CHECK(!ok(""));
    CHECK(!ok("   "));
    CHECK(!ok("[]"));
    CHECK(!ok("1"));
    CHECK(!ok("\"v\""));
    CHECK(!ok("{}"));                          /* no v */
    CHECK(!ok("{\"v\":2}"));
    CHECK(!ok("{\"v\":1.0}"));
    CHECK(!ok("{\"v\":10}"));
    CHECK(!ok("{\"v\":\"1\"}"));
    CHECK(!ok("{\"v\":true}"));
    CHECK(!ok("{\"v\":[1]}"));
    CHECK(!ok("{\"v\":1,\"v\":2}"));
    CHECK(!ok("{\"\\u0076\":1}"));             /* an escaped "v" is not taken as "v" */
    CHECK(!ok("{\"v\":1"));
    CHECK(!ok("{\"v\":1}}"));
    CHECK(!ok("{\"v\":1} x"));
    CHECK(!ok("{\"v\":1}{}"));
    CHECK(!ok("{\"v\":1,}"));
    CHECK(!ok("{\"v\":1,\"a\":[1,]}"));
    CHECK(!ok("{\"v\":1,\"a\":[,1]}"));
    CHECK(!ok("{\"v\" 1}"));
    CHECK(!ok("{v:1}"));
    CHECK(!ok("{'v':1}"));
    CHECK(!ok("{\"v\":01}"));
    CHECK(!ok("{\"v\":1,\"n\":-}"));
    CHECK(!ok("{\"v\":1,\"n\":1.}"));
    CHECK(!ok("{\"v\":1,\"n\":.5}"));
    CHECK(!ok("{\"v\":1,\"n\":1e}"));
    CHECK(!ok("{\"v\":1,\"n\":+1}"));
    CHECK(!ok("{\"v\":1,\"n\":NaN}"));
    CHECK(!ok("{\"v\":1,\"t\":tru}"));
    CHECK(!ok("{\"v\":1,\"t\":True}"));
    CHECK(!ok("{\"v\":1,\"s\":\"a\nb\"}"));    /* raw newline in a string */
    CHECK(!ok("{\"v\":1,\"s\":\"\\x\"}"));
    CHECK(!ok("{\"v\":1,\"s\":\"\\u12g4\"}"));
    CHECK(!ok("{\"v\":1,\"s\":\"\xff\"}"));
    CHECK(!ok("{\"v\":1,\"s\":\"\xc3\"}"));
    CHECK(!ok("{\"v\":1,\"s\":\"abc}"));
    CHECK(!ok("{\"v\":1,\"a\":[}"));
    CHECK(!ok("{\"v\":1,\"a\":{]}"));
    CHECK(!ok("\xef\xbb\xbf{\"v\":1}"));       /* byte-order mark */

    /* Nesting: 64 levels is the limit (the top object counts as one). */
    char deep[256];
    size_t k = 0;
    k += (size_t)snprintf(deep + k, sizeof deep - k, "{\"v\":1,\"a\":");
    for (int i = 0; i < 63; i++) deep[k++] = '[';
    for (int i = 0; i < 63; i++) deep[k++] = ']';
    deep[k++] = '}';
    deep[k] = 0;
    CHECK(ok(deep));
    k = 0;
    k += (size_t)snprintf(deep + k, sizeof deep - k, "{\"v\":1,\"a\":");
    for (int i = 0; i < 64; i++) deep[k++] = '[';
    for (int i = 0; i < 64; i++) deep[k++] = ']';
    deep[k++] = '}';
    deep[k] = 0;
    CHECK(!ok(deep));

    /* Messages. */
    const char *m = check_doc("{\"v\":1,}", 8, 0);
    CHECK(m && strstr(m, "byte 7"));
    m = check_doc("[1]", 3, 0);
    CHECK(m && strstr(m, "not an object"));
    m = check_doc("{\"a\":1}", 7, 0);
    CHECK(m && strstr(m, "no \"v\""));
    m = check_doc("{\"v\":2}", 7, 0);
    CHECK(m && strstr(m, "not 1"));
    m = check_doc("{\"v\":1", 6, 0);
    CHECK(m && strstr(m, "ends early"));
}

static void test_example_file(void)
{
    FILE *f = fopen("../../examples/library.json", "rb");
    CHECK(f != NULL);
    if (!f) return;
    char *buf = malloc(200000);
    size_t n = fread(buf, 1, 200000, f);
    fclose(f);
    CHECK(n > 100);
    CHECK(check_doc(buf, n, 0) == NULL);
    CHECK(check_doc(buf, n, 1) == NULL);
    CHECK(check_doc(buf, n, 4096) == NULL);
    /* Cut anywhere: never valid. */
    int cut_ok = 0;
    for (size_t i = 0; i + 1 < n; i += 37)
        if (check_doc(buf, i, 0) == NULL) cut_ok++;
    CHECK(cut_ok == 0);
    free(buf);
}

static void test_etag(void)
{
    uint32_t r = 99;
    CHECK(lib_parse_etag("\"0\"", &r) && r == 0);
    CHECK(lib_parse_etag("\"17\"", &r) && r == 17);
    CHECK(lib_parse_etag(" \"4294967295\" ", &r) && r == 4294967295u);
    CHECK(lib_parse_etag("W/\"5\"", &r) && r == 5);
    CHECK(lib_parse_etag("12", &r) && r == 12);
    CHECK(!lib_parse_etag("", &r));
    CHECK(!lib_parse_etag(NULL, &r));
    CHECK(!lib_parse_etag("*", &r));
    CHECK(!lib_parse_etag("\"\"", &r));
    CHECK(!lib_parse_etag("\"5", &r));
    CHECK(!lib_parse_etag("5\"", &r));
    CHECK(!lib_parse_etag("\"5\", \"6\"", &r));
    CHECK(!lib_parse_etag("\"-1\"", &r));
    CHECK(!lib_parse_etag("\"4294967296\"", &r));
    CHECK(!lib_parse_etag("\"abc\"", &r));
}

static void test_copies(void)
{
    lib_copy_t c[LIB_COPIES];
    memset(c, 0, sizeof c);
    CHECK(lib_newest(c) == -1);
    CHECK(lib_target(c, 0) == 0);
    CHECK(lib_target(c, 1) == 2);

    c[0] = (lib_copy_t){ true, 5, 10 };
    CHECK(lib_newest(c) == 0);
    CHECK(lib_target(c, 0) == 1);        /* never the newest */
    CHECK(lib_target(c, 1) == 2);

    c[1] = (lib_copy_t){ true, 6, 10 };
    CHECK(lib_newest(c) == 1);
    CHECK(lib_target(c, 0) == 0);

    /* After an OTA update the newest is in the slot that now runs (1): write in slot 0, the lower seq. */
    memset(c, 0, sizeof c);
    c[0] = (lib_copy_t){ true, 3, 1 };
    c[1] = (lib_copy_t){ true, 2, 1 };
    c[2] = (lib_copy_t){ true, 9, 1 };
    c[3] = (lib_copy_t){ false, 50, 1 };   /* invalid copies never count, whatever their seq */
    CHECK(lib_newest(c) == 2);
    CHECK(lib_target(c, 0) == 1);
    CHECK(lib_target(c, 1) == 3);
    c[1].valid = false;
    CHECK(lib_target(c, 0) == 1);
    c[1].valid = true;
    c[0].valid = false;
    CHECK(lib_target(c, 0) == 0);
}

static void test_store_limits(void)
{
    const uint32_t slot = 0x1F0000;   /* partitions.csv: 1984 KB */
    char buf[220];
    CHECK(store_image_max(slot) == 1472u * 1024u);
    CHECK(store_csv_from(slot) == 1728u * 1024u);
    CHECK(store_image_max(STORE_CSV_AREA + STORE_LIB_AREA) == 0);
    CHECK(store_image_check(1254208, slot, buf, sizeof buf) == NULL);   /* today's image */
    CHECK(store_image_check(1472u * 1024u, slot, buf, sizeof buf) == NULL);   /* exactly the limit */
    const char *m = store_image_check(1472u * 1024u + 1, slot, buf, sizeof buf);
    CHECK(m && strstr(m, "1 bytes over the limit of 1507328") && strstr(m, "scene library") && !strstr(m, "cobra.csv"));
    m = store_image_check(1728u * 1024u, slot, buf, sizeof buf);
    CHECK(m && !strstr(m, "cobra.csv"));
    m = store_image_check(1728u * 1024u + 1, slot, buf, sizeof buf);
    CHECK(m && strstr(m, "scene library and the stored cobra.csv"));
    CHECK(strlen(store_image_check(0xFFFFFFFFu, slot, buf, sizeof buf)) < sizeof buf - 1);
    /* The library area starts where the image limit ends, and both stores fit the slot exactly. */
    CHECK(store_image_max(slot) + STORE_LIB_AREA == store_csv_from(slot));
    CHECK(store_csv_from(slot) + STORE_CSV_AREA == slot);
}

int main(void)
{
    test_valid();
    test_invalid();
    test_example_file();
    test_etag();
    test_copies();
    test_store_limits();
    printf("test_library: %d checks, %d failed\n", passes + fails, fails);
    printf("%s\n", fails ? "FAILED" : "ALL PASSED");
    return fails ? 1 : 0;
}
