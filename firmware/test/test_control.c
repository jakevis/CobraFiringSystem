/*
 * Host unit tests for main/control.c (bench control path: settings, firing, refresh):
 *   - the strict JSON request parser: every command, ranges, unknown keys,
 *     wrong types, missing fields, duplicates, extra data;
 *   - the module address rule (parent for a bank of a multi-bank module);
 *   - payloads, end to end through cobra_build_tx_auth(): the doc examples.
 *     make -C firmware/test
 */
#include "control.h"

#include <stdio.h>
#include <string.h>

static int fails, passes;

#define CHECK(cond) do { \
    if (cond) passes++; \
    else { fails++; printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } \
} while (0)

static ctl_cmd_t cmd;

static ctl_parse_t P(const char *body)
{
    memset(&cmd, 0x5a, sizeof cmd);   /* garbage: outputs are always written */
    return ctl_parse(body, strlen(body), &cmd);
}

static bool zeroed(void)
{
    const uint8_t *p = (const uint8_t *)&cmd;
    for (size_t i = 0; i < sizeof cmd; i++)
        if (p[i]) return false;
    return true;
}

static void test_parse_ok(void)
{
    CHECK(P("{\"cmd\":\"flash\",\"module\":2,\"on\":true}") == CTL_PARSE_OK);
    CHECK(cmd.kind == CTL_CMD_FLASH && cmd.module == 2 && cmd.on);
    CHECK(P(" { \"on\" : false , \"cmd\" : \"flash\" , \"module\" : 0 } \n") == CTL_PARSE_OK);   /* order, spaces */
    CHECK(cmd.kind == CTL_CMD_FLASH && cmd.module == 0 && !cmd.on);
    CHECK(P("{\"cmd\":\"remote_channel\",\"channel\":5}") == CTL_PARSE_OK);
    CHECK(cmd.kind == CTL_CMD_REMOTE_CHANNEL && cmd.channel == 5);
    CHECK(P("{\"cmd\":\"module_channel\",\"module\":2,\"channel\":5,\"bank\":0}") == CTL_PARSE_OK);
    CHECK(cmd.kind == CTL_CMD_MODULE_CHANNEL && cmd.module == 2 && cmd.channel == 5 && cmd.bank == 0);
    CHECK(P("{\"cmd\":\"module_mode\",\"module\":2,\"ematch\":true,\"volts\":\"14.8\"}") == CTL_PARSE_OK);
    CHECK(cmd.kind == CTL_CMD_MODULE_MODE && cmd.module == 2 && cmd.ematch && cmd.volts == 2);
    static const char *const V[] = { "9", "12", "14.8", "18", "24" };
    for (unsigned v = 0; v < 5; v++) {
        char b[96];
        snprintf(b, sizeof b, "{\"cmd\":\"module_mode\",\"module\":7,\"ematch\":false,\"volts\":\"%s\"}", V[v]);
        CHECK(P(b) == CTL_PARSE_OK && cmd.volts == v && !cmd.ematch);
    }
    /* Range edges. */
    CHECK(P("{\"cmd\":\"remote_channel\",\"channel\":199}") == CTL_PARSE_OK && cmd.channel == 199);
    CHECK(P("{\"cmd\":\"module_channel\",\"module\":65533,\"channel\":0,\"bank\":4}") == CTL_PARSE_OK);
    CHECK(cmd.module == 65533 && cmd.bank == 4);
}

static void test_parse_refused(void)
{
    /* Ranges. */
    CHECK(P("{\"cmd\":\"remote_channel\",\"channel\":200}") == CTL_PARSE_RANGE && zeroed());
    CHECK(P("{\"cmd\":\"remote_channel\",\"channel\":99999999999999999999}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"module_channel\",\"module\":2,\"channel\":5,\"bank\":5}") == CTL_PARSE_RANGE && zeroed());
    CHECK(P("{\"cmd\":\"module_channel\",\"module\":2,\"channel\":200,\"bank\":0}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"flash\",\"module\":65534,\"on\":true}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"flash\",\"module\":65535,\"on\":true}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"module_mode\",\"module\":2,\"ematch\":true,\"volts\":\"13\"}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"module_mode\",\"module\":2,\"ematch\":true,\"volts\":\"14.80\"}") == CTL_PARSE_RANGE);

    /* Unknown command / keys. */
    CHECK(P("{\"cmd\":\"fire\",\"module\":2}") == CTL_PARSE_UNKNOWN_KEY && zeroed());
    CHECK(P("{\"cmd\":\"play\",\"script\":0}") == CTL_PARSE_MISSING && zeroed());   /* row, paused */
    CHECK(P("{\"cmd\":\"upload\"}") == CTL_PARSE_UNKNOWN_CMD && zeroed());
    CHECK(P("{\"cmd\":\"arm\"}") == CTL_PARSE_UNKNOWN_CMD);
    CHECK(P("{\"cmd\":\"FLASH\",\"module\":2,\"on\":true}") == CTL_PARSE_UNKNOWN_CMD);
    CHECK(P("{\"cmd\":\"flash\",\"module\":2,\"on\":true,\"x\":1}") == CTL_PARSE_UNKNOWN_KEY && zeroed());
    CHECK(P("{\"cmd\":\"remote_channel\",\"channel\":5,\"module\":2}") == CTL_PARSE_UNKNOWN_KEY);
    CHECK(P("{\"cmd\":\"flash\",\"module\":2,\"on\":true,\"a\":1,\"b\":2,\"c\":3,\"d\":4}") == CTL_PARSE_UNKNOWN_KEY);

    /* Missing fields. */
    CHECK(P("{\"module\":2,\"on\":true}") == CTL_PARSE_MISSING);
    CHECK(P("{\"cmd\":\"flash\",\"module\":2}") == CTL_PARSE_MISSING && zeroed());
    CHECK(P("{\"cmd\":\"flash\",\"on\":true}") == CTL_PARSE_MISSING);
    CHECK(P("{\"cmd\":\"module_channel\",\"module\":2,\"channel\":5}") == CTL_PARSE_MISSING);
    CHECK(P("{\"cmd\":\"module_mode\",\"module\":2,\"ematch\":true}") == CTL_PARSE_MISSING);
    CHECK(P("{}") == CTL_PARSE_MISSING);

    /* Wrong types. */
    CHECK(P("{\"cmd\":1}") == CTL_PARSE_TYPE);
    CHECK(P("{\"cmd\":\"flash\",\"module\":\"2\",\"on\":true}") == CTL_PARSE_TYPE && zeroed());
    CHECK(P("{\"cmd\":\"flash\",\"module\":2,\"on\":1}") == CTL_PARSE_TYPE);
    CHECK(P("{\"cmd\":\"flash\",\"module\":2,\"on\":\"true\"}") == CTL_PARSE_TYPE);
    CHECK(P("{\"cmd\":\"module_mode\",\"module\":2,\"ematch\":true,\"volts\":14.8}") == CTL_PARSE_SYNTAX);
    CHECK(P("{\"cmd\":\"module_mode\",\"module\":2,\"ematch\":true,\"volts\":12}") == CTL_PARSE_TYPE);
    CHECK(P("{\"cmd\":\"remote_channel\",\"channel\":true}") == CTL_PARSE_TYPE);

    /* Duplicates. */
    CHECK(P("{\"cmd\":\"flash\",\"module\":2,\"on\":true,\"on\":false}") == CTL_PARSE_DUPLICATE && zeroed());
    CHECK(P("{\"cmd\":\"flash\",\"cmd\":\"flash\",\"module\":2,\"on\":true}") == CTL_PARSE_DUPLICATE);

    /* Syntax: not a flat object of strings, integers, booleans; extra data. */
    static const char *const BAD[] = {
        "", " ", "[]", "null", "{", "}", "{\"cmd\"}", "{\"cmd\":}", "{\"cmd\":\"flash\",}",
        "{\"cmd\":\"flash\" \"module\":2}", "{'cmd':'flash'}", "{cmd:\"flash\"}",
        "{\"cmd\":\"remote_channel\",\"channel\":-1}", "{\"cmd\":\"remote_channel\",\"channel\":05}",
        "{\"cmd\":\"remote_channel\",\"channel\":5.0}", "{\"cmd\":\"remote_channel\",\"channel\":5e0}",
        "{\"cmd\":\"remote_channel\",\"channel\":null}", "{\"cmd\":\"remote_channel\",\"channel\":[5]}",
        "{\"cmd\":\"remote_channel\",\"channel\":{\"a\":5}}", "{\"cmd\":\"flash\",\"module\":2,\"on\":tru}",
        "{\"cmd\":\"flash\",\"module\":2,\"on\":truex}", "{\"cmd\":\"fl\\u0061sh\",\"module\":2,\"on\":true}",
        "{\"cmd\":\"remote_channel\",\"channel\":5}{}", "{\"cmd\":\"remote_channel\",\"channel\":5} x",
        "{\"cmd\":\"remote_channel\",\"channel\":5}}", "{\"cmd\":\"remote\tchannel\",\"channel\":5}",
        "{\"cmd\":\"remote_channel\",\"channel\":5", "{\"cmd\":\"a_string_much_longer_than_any_value\"}",
    };
    for (size_t i = 0; i < sizeof BAD / sizeof BAD[0]; i++) {
        ctl_parse_t e = P(BAD[i]);
        if (e != CTL_PARSE_SYNTAX) printf("  (case %zu: %s -> %s)\n", i, BAD[i], ctl_parse_code(e));
        CHECK(e == CTL_PARSE_SYNTAX && zeroed());
    }
    /* An embedded NUL is extra data, not the end. */
    const char nul[] = "{\"cmd\":\"remote_channel\",\"channel\":5}\0x";
    memset(&cmd, 0x5a, sizeof cmd);
    CHECK(ctl_parse(nul, sizeof nul - 1, &cmd) == CTL_PARSE_SYNTAX && zeroed());
    CHECK(ctl_parse(NULL, 0, &cmd) == CTL_PARSE_SYNTAX);

    /* Too long. */
    char big[CTL_BODY_MAX + 2];
    memset(big, ' ', sizeof big);
    const char *small_body = "{\"cmd\":\"remote_channel\",\"channel\":5}";
    memcpy(big, small_body, strlen(small_body));
    CHECK(ctl_parse(big, CTL_BODY_MAX, &cmd) == CTL_PARSE_OK);       /* trailing spaces up to the limit */
    CHECK(ctl_parse(big, CTL_BODY_MAX + 1, &cmd) == CTL_PARSE_TOO_LONG);

    for (int e = CTL_PARSE_OK; e <= CTL_PARSE_RANGE; e++) {
        CHECK(strcmp(ctl_parse_code((ctl_parse_t)e), "?") != 0);
        CHECK(strcmp(ctl_parse_text((ctl_parse_t)e), "?") != 0);
    }
}

/* ------------------------------------------------------------ address rule */

static cobra_module_t module(uint16_t id, cobra_module_type_t t, bool has_parent, uint16_t parent)
{
    cobra_module_t m;
    memset(&m, 0, sizeof m);
    m.id = id;
    m.type = t;
    m.has_parent = has_parent;
    m.parent_id = parent;
    return m;
}

static void test_address(void)
{
    ctl_addr_rule_t rule;
    uint8_t bank;
    cobra_module_t m;

    m = module(1, COBRA_MOD_36M, true, 0);   /* bank B of a 36M at 0 (verified.md) */
    CHECK(ctl_module_address(1, &m, &rule, &bank) == 0 && rule == CTL_ADDR_PARENT && bank == 1);
    m = module(0, COBRA_MOD_36M, true, 0);   /* bank A: the parent itself */
    CHECK(ctl_module_address(0, &m, &rule, &bank) == 0 && rule == CTL_ADDR_OWN && bank == 0);
    m = module(24, COBRA_MOD_90M, true, 20);  /* bank E */
    CHECK(ctl_module_address(24, &m, &rule, &bank) == 20 && rule == CTL_ADDR_PARENT && bank == 4);
    m = module(25, COBRA_MOD_90M, true, 20);  /* too far from the parent: not a bank */
    CHECK(ctl_module_address(25, &m, &rule, &bank) == 25 && rule == CTL_ADDR_OWN && bank == 0xFF);
    m = module(2, COBRA_MOD_18M, true, 2);    /* 18M, its own parent */
    CHECK(ctl_module_address(2, &m, &rule, &bank) == 2 && rule == CTL_ADDR_OWN && bank == 0xFF);
    m = module(3, COBRA_MOD_18M, true, 2);    /* single-bank type with another parent: own address */
    CHECK(ctl_module_address(3, &m, &rule, &bank) == 3 && rule == CTL_ADDR_OWN);
    m = module(1, COBRA_MOD_36M, false, 0);   /* short record, no parent bytes */
    CHECK(ctl_module_address(1, &m, &rule, &bank) == 1 && rule == CTL_ADDR_OWN);
    CHECK(ctl_module_address(9, NULL, &rule, &bank) == 9 && rule == CTL_ADDR_NOT_IN_TABLE && bank == 0xFF);
}

/* ---------------------------------------------------- payloads, end to end */

static void frame_for(const char *json, uint16_t addr, const char *want, size_t want_n)
{
    CHECK(P(json) == CTL_PARSE_OK);
    uint8_t p[8], out[COBRA_MAX_TX];
    size_t n = ctl_payload(&cmd, addr, p, sizeof p), fn = 0;
    CHECK(n + 2 == want_n);
    cobra_tx_result_t r = cobra_build_tx_auth(ctl_cmd_op(&cmd), p, n, ctl_cmd_auth(cmd.kind), out,
                                              sizeof out, &fn);
    CHECK(r == COBRA_TX_OK && fn == want_n && memcmp(out, want, want_n) == 0);
}

static void test_payloads(void)
{
    /* host-to-remote.md examples, module 0x0012 = 18. */
    frame_for("{\"cmd\":\"flash\",\"module\":18,\"on\":true}", 18, "\x81\x00\x12\x01\x94", 5);
    frame_for("{\"cmd\":\"remote_channel\",\"channel\":5}", 0, "\x23\x00\x05\x28", 4);
    frame_for("{\"cmd\":\"module_channel\",\"module\":18,\"channel\":5,\"bank\":0}", 18,
              "\x80\x00\x12\x00\x05\x00\x97", 7);
    frame_for("{\"cmd\":\"module_mode\",\"module\":18,\"ematch\":true,\"volts\":\"12\"}", 18, "\x27\x00\x12\x09\x42", 5);
    /* The address argument is what goes on the wire (parent rule applied by the caller). */
    frame_for("{\"cmd\":\"flash\",\"module\":1,\"on\":false}", 0, "\x81\x00\x00\x00\x81", 5);
    frame_for("{\"cmd\":\"module_mode\",\"module\":2,\"ematch\":false,\"volts\":\"24\"}", 2, "\x27\x00\x02\x04\x2d", 5);

    CHECK(P("{\"cmd\":\"flash\",\"module\":1,\"on\":false}") == CTL_PARSE_OK && ctl_cmd_sends(&cmd) == 3);
    CHECK(P("{\"cmd\":\"flash\",\"module\":1,\"on\":true}") == CTL_PARSE_OK && ctl_cmd_sends(&cmd) == 1);
    CHECK(P("{\"cmd\":\"remote_channel\",\"channel\":1}") == CTL_PARSE_OK && ctl_cmd_sends(&cmd) == 1);
    CHECK(!ctl_cmd_has_module(cmd.kind) && ctl_cmd_has_module(CTL_CMD_FLASH));

    char d[40];
    CHECK(P("{\"cmd\":\"module_channel\",\"module\":2,\"channel\":5,\"bank\":1}") == CTL_PARSE_OK);
    ctl_cmd_describe(&cmd, d, sizeof d);
    CHECK(!strcmp(d, "module 2 bank B channel 5") && !strcmp(ctl_cmd_name(cmd.kind), "module_channel"));
    CHECK(P("{\"cmd\":\"module_mode\",\"module\":2,\"ematch\":true,\"volts\":\"14.8\"}") == CTL_PARSE_OK);
    ctl_cmd_describe(&cmd, d, sizeof d);
    CHECK(!strcmp(d, "module 2 mode ematch 14.8 V"));
    uint8_t small[2];
    CHECK(ctl_payload(&cmd, 2, small, sizeof small) == 0);
}

/* ------------------------------------------------------ firing and refresh */

static void test_firing_parse(void)
{
    CHECK(P("{\"cmd\":\"mode\",\"mode\":\"test\"}") == CTL_PARSE_OK && cmd.kind == CTL_CMD_MODE_TEST);
    CHECK(P("{\"cmd\":\"mode\",\"mode\":\"arm\"}") == CTL_PARSE_OK && cmd.kind == CTL_CMD_MODE_ARM);
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[1]}") == CTL_PARSE_OK);
    CHECK(cmd.kind == CTL_CMD_FIRE && cmd.channel == 2 && cmd.cues == 1);
    CHECK(P(" { \"cues\" : [ 18 , 1 ] , \"channel\" : 199 , \"cmd\" : \"fire\" } ") == CTL_PARSE_OK);
    CHECK(cmd.kind == CTL_CMD_FIRE && cmd.channel == 199 && cmd.cues == (1u | 1u << 17));
    CHECK(P("{\"cmd\":\"fire\",\"channel\":0,\"cues\":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18]}") ==
          CTL_PARSE_OK && cmd.cues == 0x3FFFF);
    CHECK(P("{\"cmd\":\"fire\",\"channel\":0,\"cues\":[3,3]}") == CTL_PARSE_OK && cmd.cues == 4);   /* set */
    CHECK(P("{\"cmd\":\"stop\"}") == CTL_PARSE_OK && cmd.kind == CTL_CMD_STOP);
    CHECK(P("{\"cmd\":\"fire_disable\",\"on\":true}") == CTL_PARSE_OK && cmd.kind == CTL_CMD_FIRE_DISABLE && cmd.on);
    CHECK(P("{\"cmd\":\"fire_disable\",\"on\":false}") == CTL_PARSE_OK && !cmd.on);
    CHECK(P("{\"cmd\":\"refresh\"}") == CTL_PARSE_OK && cmd.kind == CTL_CMD_REFRESH);

    /* Ranges. */
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[0]}") == CTL_PARSE_RANGE && zeroed());
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[19]}") == CTL_PARSE_RANGE && zeroed());
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[1,19]}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[99999999999]}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[]}") == CTL_PARSE_RANGE && zeroed());
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[ ]}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"fire\",\"channel\":200,\"cues\":[1]}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"mode\",\"mode\":\"ARM\"}") == CTL_PARSE_RANGE && zeroed());
    CHECK(P("{\"cmd\":\"mode\",\"mode\":\"fire\"}") == CTL_PARSE_RANGE);

    /* Missing, wrong type, unknown keys. */
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2}") == CTL_PARSE_MISSING && zeroed());
    CHECK(P("{\"cmd\":\"fire\",\"cues\":[1]}") == CTL_PARSE_MISSING);
    CHECK(P("{\"cmd\":\"mode\"}") == CTL_PARSE_MISSING);
    CHECK(P("{\"cmd\":\"fire_disable\"}") == CTL_PARSE_MISSING);
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":1}") == CTL_PARSE_TYPE && zeroed());
    CHECK(P("{\"cmd\":\"fire\",\"channel\":\"2\",\"cues\":[1]}") == CTL_PARSE_TYPE);
    CHECK(P("{\"cmd\":\"mode\",\"mode\":1}") == CTL_PARSE_TYPE);
    CHECK(P("{\"cmd\":\"fire_disable\",\"on\":1}") == CTL_PARSE_TYPE);
    CHECK(P("{\"cmd\":\"stop\",\"channel\":1}") == CTL_PARSE_UNKNOWN_KEY && zeroed());
    CHECK(P("{\"cmd\":\"refresh\",\"x\":true}") == CTL_PARSE_UNKNOWN_KEY);
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[1],\"module\":2}") == CTL_PARSE_UNKNOWN_KEY);
    CHECK(P("{\"cmd\":\"flash\",\"module\":2,\"on\":true,\"cues\":[1]}") == CTL_PARSE_UNKNOWN_KEY);
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[1],\"cues\":[2]}") == CTL_PARSE_DUPLICATE);

    /* Syntax: arrays only for "cues", integers only inside. */
    static const char *const BAD[] = {
        "{\"cmd\":\"fire\",\"channel\":[2],\"cues\":[1]}", "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[1,]}",
        "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[,1]}", "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[1 2]}",
        "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[1}", "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[\"1\"]}",
        "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[true]}", "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[-1]}",
        "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[1.0]}", "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[01]}",
        "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[[1]]}", "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[null]}",
        "{\"cmd\":\"fire\",\"channel\":2,\"cues\":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1]}",
    };
    for (size_t i = 0; i < sizeof BAD / sizeof BAD[0]; i++) {
        ctl_parse_t e = P(BAD[i]);
        if (e != CTL_PARSE_SYNTAX) printf("  (case %zu: %s -> %s)\n", i, BAD[i], ctl_parse_code(e));
        CHECK(e == CTL_PARSE_SYNTAX && zeroed());
    }
    /* 32 elements is the most read. */
    CHECK(P("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1]}") ==
          CTL_PARSE_OK && cmd.cues == 1);
}

static void test_firing_frames(void)
{
    /* host-to-remote.md examples, end to end through cobra_build_tx_auth() with the command's own flag. */
    frame_for("{\"cmd\":\"mode\",\"mode\":\"test\"}", 0, "\x21\x21", 2);
    frame_for("{\"cmd\":\"mode\",\"mode\":\"arm\"}", 0, "\x22\x22", 2);
    frame_for("{\"cmd\":\"fire\",\"channel\":5,\"cues\":[1]}", 0, "\x67\x00\x05\x01\x00\x00\x6d", 7);
    frame_for("{\"cmd\":\"fire\",\"channel\":5,\"cues\":[1,18]}", 0, "\x67\x00\x05\x01\x00\x02\x6f", 7);
    frame_for("{\"cmd\":\"stop\"}", 0, "\x71\x71", 2);
    frame_for("{\"cmd\":\"fire_disable\",\"on\":true}", 0, "\x25\x01\x26", 3);
    frame_for("{\"cmd\":\"fire_disable\",\"on\":false}", 0, "\x25\x00\x25", 3);
    frame_for("{\"cmd\":\"refresh\"}", 0, "\x63\x63", 2);
    /* Cue mask edges through the parser. */
    frame_for("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[8]}", 0, "\x67\x00\x02\x80\x00\x00\xe9", 7);
    frame_for("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[9]}", 0, "\x67\x00\x02\x00\x01\x00\x6a", 7);
    frame_for("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[16]}", 0, "\x67\x00\x02\x00\x80\x00\xe9", 7);
    frame_for("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[17]}", 0, "\x67\x00\x02\x00\x00\x01\x6a", 7);
    frame_for("{\"cmd\":\"fire\",\"channel\":2,\"cues\":[2,9,17]}", 0, "\x67\x00\x02\x02\x01\x01\x6d", 7);

    /* Classes and flags. */
    CHECK(ctl_cmd_auth(CTL_CMD_FIRE) == COBRA_TX_AUTH_FIRING && ctl_cmd_auth(CTL_CMD_MODE_ARM) == COBRA_TX_AUTH_FIRING);
    CHECK(ctl_cmd_auth(CTL_CMD_STOP) == COBRA_TX_AUTH_FIRING && ctl_cmd_auth(CTL_CMD_FIRE_DISABLE) == COBRA_TX_AUTH_FIRING);
    CHECK(ctl_cmd_auth(CTL_CMD_MODE_TEST) == COBRA_TX_AUTH_FIRING && ctl_cmd_auth(CTL_CMD_REFRESH) == COBRA_TX_AUTH_NONE);
    CHECK(ctl_cmd_auth(CTL_CMD_FLASH) == COBRA_TX_AUTH_SETTINGS && ctl_cmd_auth(CTL_CMD_MODULE_MODE) == COBRA_TX_AUTH_SETTINGS);
    for (int k = CTL_CMD_FLASH; k <= CTL_CMD_REFRESH; k++) {
        ctl_kind_t kind = (ctl_kind_t)k;
        CHECK(cobra_tx_class(ctl_cmd_opcode(kind)) == (ctl_cmd_is_firing(kind) ? COBRA_CLASS_FIRING
                                                      : kind == CTL_CMD_REFRESH ? COBRA_CLASS_READ : COBRA_CLASS_SETTINGS));
        CHECK(strcmp(ctl_cmd_name(kind), "?") != 0);
    }
    CHECK(!ctl_cmd_has_module(CTL_CMD_FIRE) && !ctl_cmd_has_module(CTL_CMD_REFRESH) && !ctl_cmd_has_module(CTL_CMD_STOP));

    /* The settings flag never sends a firing command, and the firing flag never a settings one. */
    uint8_t p[8], out[COBRA_MAX_TX];
    size_t fn;
    CHECK(P("{\"cmd\":\"fire\",\"channel\":5,\"cues\":[1]}") == CTL_PARSE_OK);
    size_t n = ctl_payload(&cmd, 0, p, sizeof p);
    CHECK(cobra_build_tx_auth(0x67, p, n, COBRA_TX_AUTH_SETTINGS, out, sizeof out, &fn) == COBRA_TX_REFUSED_UNAUTHORISED);
    CHECK(cobra_build_tx_auth(0x67, p, n, COBRA_TX_AUTH_NONE, out, sizeof out, &fn) == COBRA_TX_REFUSED_UNAUTHORISED);
    CHECK(P("{\"cmd\":\"flash\",\"module\":2,\"on\":true}") == CTL_PARSE_OK);
    n = ctl_payload(&cmd, 2, p, sizeof p);
    CHECK(cobra_build_tx_auth(0x81, p, n, COBRA_TX_AUTH_FIRING, out, sizeof out, &fn) == COBRA_TX_REFUSED_UNAUTHORISED);

    /* Descriptions (fit CTL_DESC_MAX, the longest one included). */
    char d[CTL_DESC_MAX];
    CHECK(P("{\"cmd\":\"fire\",\"channel\":5,\"cues\":[18,1]}") == CTL_PARSE_OK);
    ctl_cmd_describe(&cmd, d, sizeof d);
    CHECK(!strcmp(d, "fire channel 5 cues 1,18") && ctl_cmd_sends(&cmd) == 1);
    CHECK(P("{\"cmd\":\"fire\",\"channel\":199,\"cues\":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18]}") ==
          CTL_PARSE_OK);
    ctl_cmd_describe(&cmd, d, sizeof d);
    CHECK(!strcmp(d, "fire channel 199 cues 1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18"));
    CHECK(P("{\"cmd\":\"mode\",\"mode\":\"arm\"}") == CTL_PARSE_OK);
    ctl_cmd_describe(&cmd, d, sizeof d);
    CHECK(!strcmp(d, "mode ARM") && !strcmp(ctl_cmd_name(cmd.kind), "mode"));
    CHECK(P("{\"cmd\":\"fire_disable\",\"on\":true}") == CTL_PARSE_OK);
    ctl_cmd_describe(&cmd, d, sizeof d);
    CHECK(!strcmp(d, "fire disable on"));
    CHECK(P("{\"cmd\":\"refresh\"}") == CTL_PARSE_OK);
    ctl_cmd_describe(&cmd, d, sizeof d);
    CHECK(!strcmp(d, "module refresh"));
    char tiny[8];
    CHECK(P("{\"cmd\":\"fire\",\"channel\":199,\"cues\":[1,2,3]}") == CTL_PARSE_OK);
    ctl_cmd_describe(&cmd, tiny, sizeof tiny);   /* cut, not overrun */
    CHECK(strlen(tiny) == sizeof tiny - 1);
}

/* ------------------------------------------- script, maintenance and reads */

static void test_script_commands(void)
{
    /* host-to-remote.md examples, end to end. */
    frame_for("{\"cmd\":\"play\",\"script\":1,\"row\":0,\"paused\":false}", 0, "\x78\x01\x00\x00\x00\x00\x79", 7);
    frame_for("{\"cmd\":\"play\",\"script\":0,\"row\":258,\"paused\":true}", 0, "\x78\x00\x01\x01\x02\x00\x7c", 7);
    frame_for("{\"cmd\":\"play_legacy\",\"script\":0,\"paused\":false}", 0, "\x68\x00\x00\x68", 4);
    frame_for("{\"cmd\":\"pause\"}", 0, "\x69\x69", 2);
    frame_for("{\"cmd\":\"resume\"}", 0, "\x70\x70", 2);
    frame_for("{\"cmd\":\"step\"}", 0, "\x64\x64", 2);
    frame_for("{\"cmd\":\"jump_time\",\"t\":600}", 0, "\x72\x00\x00\x02\x58\xcc", 6);
    frame_for("{\"cmd\":\"jump_event\",\"script\":0,\"row\":3}", 0, "\x73\x00\x03\x00\x00\x76", 6);
    frame_for("{\"cmd\":\"alternate\",\"n\":1}", 0, "\x74\x74", 2);
    frame_for("{\"cmd\":\"alternate\",\"n\":2}", 0, "\x75\x75", 2);
    frame_for("{\"cmd\":\"group_disable\",\"script\":0,\"group\":1,\"on\":true}", 0, "\x28\x01\x00\x01\x2a", 5);
    frame_for("{\"cmd\":\"deadman\",\"script\":0,\"value\":3}", 0, "\x29\x00\x03\x2c", 4);
    frame_for("{\"cmd\":\"timecode\",\"script\":0,\"value\":1}", 0, "\x2a\x00\x01\x2b", 4);
    frame_for("{\"cmd\":\"module_disable\",\"module\":18,\"on\":true}", 18, "\x32\x00\x12\x01\x45", 5);
    frame_for("{\"cmd\":\"reboot_remote\"}", 0, "\x24\x24", 2);
    frame_for("{\"cmd\":\"clear_scripts\",\"confirm\":\"erase\"}", 0, "\x77\x77", 2);
    frame_for("{\"cmd\":\"fired\",\"channel\":5}", 0, "\x6b\x05\x70", 3);   /* 1-byte form (fw < 7.0) */
    frame_for("{\"cmd\":\"fired\",\"channel\":199}", 0, "\x6b\xc7\x32", 3);
    frame_for("{\"cmd\":\"fired_walk\"}", 0, "\x6d\xff\x6c", 3);
    frame_for("{\"cmd\":\"scripts\"}", 0, "\x48\xff\x47", 3);

    /* Classes: each command's flag matches its opcode's policy class. */
    for (int k = CTL_CMD_FLASH; k <= CTL_CMD_CLEAR_SCRIPTS; k++) {
        ctl_kind_t kind = (ctl_kind_t)k;
        cobra_tx_class_t c = cobra_tx_class(ctl_cmd_opcode(kind));
        unsigned a = ctl_cmd_auth(kind);
        CHECK(c == (a == COBRA_TX_AUTH_FIRING ? COBRA_CLASS_FIRING : a == COBRA_TX_AUTH_SETTINGS ? COBRA_CLASS_SETTINGS
                    : a == COBRA_TX_AUTH_MAINT ? COBRA_CLASS_MAINT : COBRA_CLASS_READ));
        CHECK(strcmp(ctl_cmd_name(kind), "?") != 0);
    }
    CHECK(ctl_cmd_auth(CTL_CMD_REBOOT) == COBRA_TX_AUTH_MAINT && ctl_cmd_auth(CTL_CMD_CLEAR_SCRIPTS) == COBRA_TX_AUTH_MAINT);
    CHECK(ctl_cmd_auth(CTL_CMD_PLAY) == COBRA_TX_AUTH_FIRING && ctl_cmd_auth(CTL_CMD_DEADMAN) == COBRA_TX_AUTH_SETTINGS);
    CHECK(ctl_cmd_auth(CTL_CMD_FIRED) == COBRA_TX_AUTH_NONE && ctl_cmd_auth(CTL_CMD_SCRIPTS) == COBRA_TX_AUTH_NONE);
    CHECK(ctl_cmd_fires(CTL_CMD_FIRE) && ctl_cmd_fires(CTL_CMD_STEP) && ctl_cmd_fires(CTL_CMD_PLAY) &&
          ctl_cmd_fires(CTL_CMD_PLAY_LEGACY) && ctl_cmd_fires(CTL_CMD_ALT));
    CHECK(!ctl_cmd_fires(CTL_CMD_PAUSE) && !ctl_cmd_fires(CTL_CMD_STOP) && !ctl_cmd_fires(CTL_CMD_JUMP_TIME));
    CHECK(ctl_cmd_has_module(CTL_CMD_MODULE_DISABLE) && !ctl_cmd_has_module(CTL_CMD_GROUP_DISABLE));

    /* The maint flag alone does not send a firing or settings command, and the reverse. */
    uint8_t p[8], out[COBRA_MAX_TX];
    size_t fn;
    CHECK(cobra_build_tx_auth(0x24, NULL, 0, COBRA_TX_AUTH_SETTINGS | COBRA_TX_AUTH_FIRING, out, sizeof out, &fn) ==
          COBRA_TX_REFUSED_UNAUTHORISED && fn == 0);
    CHECK(P("{\"cmd\":\"play\",\"script\":0,\"row\":0,\"paused\":false}") == CTL_PARSE_OK);
    size_t n = ctl_payload(&cmd, 0, p, sizeof p);
    CHECK(cobra_build_tx_auth(0x78, p, n, COBRA_TX_AUTH_MAINT | COBRA_TX_AUTH_SETTINGS, out, sizeof out, &fn) ==
          COBRA_TX_REFUSED_UNAUTHORISED);

    /* clear_scripts: only with the literal confirm. */
    CHECK(P("{\"cmd\":\"clear_scripts\"}") == CTL_PARSE_CONFIRM && zeroed());
    CHECK(P("{\"cmd\":\"clear_scripts\",\"confirm\":\"yes\"}") == CTL_PARSE_CONFIRM);
    CHECK(P("{\"cmd\":\"clear_scripts\",\"confirm\":\"ERASE\"}") == CTL_PARSE_CONFIRM);
    CHECK(P("{\"cmd\":\"clear_scripts\",\"confirm\":true}") != CTL_PARSE_OK);
    CHECK(P("{\"cmd\":\"clear_scripts\",\"confirm\":\"erase\",\"x\":1}") == CTL_PARSE_UNKNOWN_KEY);
    CHECK(!strcmp(ctl_parse_code(CTL_PARSE_CONFIRM), "confirm_required"));
    CHECK(P("{\"cmd\":\"reboot_remote\",\"confirm\":\"erase\"}") == CTL_PARSE_UNKNOWN_KEY);   /* the only one */

    /* Ranges. */
    CHECK(P("{\"cmd\":\"play\",\"script\":254,\"row\":65535,\"paused\":true}") == CTL_PARSE_OK);
    CHECK(cmd.script == 254 && cmd.row == 65535 && cmd.paused);
    CHECK(P("{\"cmd\":\"play\",\"script\":255,\"row\":0,\"paused\":true}") == CTL_PARSE_RANGE && zeroed());
    CHECK(P("{\"cmd\":\"play\",\"script\":0,\"row\":65536,\"paused\":true}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"play\",\"script\":0,\"row\":0,\"paused\":1}") == CTL_PARSE_TYPE);
    CHECK(P("{\"cmd\":\"jump_time\",\"t\":1000000}") == CTL_PARSE_OK && cmd.t == 1000000);
    CHECK(P("{\"cmd\":\"jump_time\",\"t\":1000001}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"alternate\",\"n\":0}") == CTL_PARSE_RANGE && P("{\"cmd\":\"alternate\",\"n\":3}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"fired\",\"channel\":200}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"timecode\",\"script\":0,\"value\":3}") == CTL_PARSE_RANGE);
    int dm = 0;
    for (int v = 0; v < 40; v++) {
        char b[80];
        snprintf(b, sizeof b, "{\"cmd\":\"deadman\",\"script\":1,\"value\":%d}", v);
        dm += P(b) == CTL_PARSE_OK;
    }
    CHECK(dm == 21);
    CHECK(P("{\"cmd\":\"group_disable\",\"script\":0,\"group\":256,\"on\":true}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"module_disable\",\"module\":65534,\"on\":true}") == CTL_PARSE_RANGE);
    CHECK(P("{\"cmd\":\"pause\",\"script\":0}") == CTL_PARSE_UNKNOWN_KEY);

    /* Descriptions. */
    char d[CTL_DESC_MAX];
    CHECK(P("{\"cmd\":\"play\",\"script\":2,\"row\":7,\"paused\":true}") == CTL_PARSE_OK);
    ctl_cmd_describe(&cmd, d, sizeof d);
    CHECK(!strcmp(d, "play script 2 from row 7 paused"));
    CHECK(P("{\"cmd\":\"clear_scripts\",\"confirm\":\"erase\"}") == CTL_PARSE_OK);
    ctl_cmd_describe(&cmd, d, sizeof d);
    CHECK(!strcmp(d, "CLEAR ALL SCRIPTS"));
}

int main(void)
{
    test_parse_ok();
    test_parse_refused();
    test_address();
    test_payloads();
    test_firing_parse();
    test_firing_frames();
    test_script_commands();
    printf("%d checks, %d failed (settings %s, firing %s)\n", passes + fails, fails,
           cobra_settings_enabled() ? "compiled in" : "compiled out",
           cobra_firing_enabled() ? "compiled in" : "compiled out");
    printf("%s\n", fails ? "FAILED" : "ALL PASSED");
    return fails ? 1 : 0;
}
