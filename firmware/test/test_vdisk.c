/*
 * Host tests for drive mode's virtual disk (main/vdisk.c) and its helpers
 * (main/drive_logic.c): geometry for every layout, the file read back through
 * the sector generator, the options parser, the CSV check and the JSON lines.
 *
 * It also writes every layout out as a (sparse) disk image under
 * build/vdisk/, with the CSV next to it, for the independent readers:
 *     vdisk_check.py       (run by `make test`: parses MBR/BPB/FAT/directory itself)
 *     vdisk_mount.sh       (`make vdisk-mount`, macOS: hdiutil + fsck_msdos + mount + cmp)
 *     make -C firmware/test
 */
#include "drive_logic.h"
#include "vdisk.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "json_check.h"

static int fails, passes;

#define CHECK(cond) do { \
    if (cond) passes++; \
    else { fails++; printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } \
} while (0)

/* --------------------------------------------------------------- files */

typedef struct {
    const char *name;
    uint8_t *data;
    uint32_t len;
} file_t;

static bool rd_mem(void *ctx, uint32_t off, uint8_t *dst, uint32_t len)
{
    const file_t *f = ctx;
    if (off > f->len || len > f->len - off) return false;
    memcpy(dst, f->data + off, len);
    return true;
}

static file_t load_file(const char *path, const char *name)
{
    file_t f = { name, NULL, 0 };
    FILE *fp = fopen(path, "rb");
    if (!fp) {
        printf("cannot open %s\n", path);
        exit(1);
    }
    fseek(fp, 0, SEEK_END);
    long n = ftell(fp);
    fseek(fp, 0, SEEK_SET);
    f.data = malloc((size_t)n + 1);
    f.len = (uint32_t)n;
    if (fread(f.data, 1, (size_t)n, fp) != (size_t)n) exit(1);
    fclose(fp);
    return f;
}

/* A script file of at least `min` bytes (a little more): one header row, events, end. */
static file_t big_file(uint32_t min)
{
    file_t f = { "big", malloc(min + 256), 0 };
    char line[96];
    int n = snprintf(line, sizeof(line), "0,1,,0,,Big Test\r\n");
    memcpy(f.data, line, (size_t)n);
    f.len = (uint32_t)n;
    for (unsigned i = 0; f.len + 5 < min; i++) {
        n = snprintf(line, sizeof(line), "00:%02u:%02u.%02u,%u,%u,event %u\r\n", (i / 6000) % 60, (i / 100) % 60, i % 100,
                     i % 200, i % 18 + 1, i);
        memcpy(f.data + f.len, line, (size_t)n);
        f.len += (uint32_t)n;
    }
    memcpy(f.data + f.len, "end\r\n", 5);
    f.len += 5;
    return f;
}

static file_t text_file(const char *name, const char *text)
{
    file_t f = { name, (uint8_t *)strdup(text), (uint32_t)strlen(text) };
    return f;
}

/* ------------------------------------------------------------ geometry */

static void test_geometry(void)
{
    vdisk_t d;
    vdisk_opts_t o = { .fat = VDISK_FAT32, .mbr = true, .size_mb = 64, .names = VDISK_NAMES_LFN, .file_size = 158 };
    CHECK(vdisk_setup(&d, &o) == NULL);
    CHECK(d.disk_sectors == 131072);
    CHECK(d.part_start == 2048);
    CHECK(d.vol_sectors == 131072 - 2048);
    CHECK(d.spc == 1);                       /* 512-byte clusters at 64 MB, as Windows */
    CHECK(d.rsvd == 32);
    CHECK(d.clusters >= 65541);
    CHECK(d.file_cluster == 3 && d.file_clusters == 1 && d.file_sectors == 1);
    CHECK((d.clusters + 2) * 4 <= d.fat_sectors * 512);
    CHECK((d.clusters + 2) * 4 > (d.fat_sectors - 1) * 512);   /* no larger than needed */

    o.fat = VDISK_FAT16;
    CHECK(vdisk_setup(&d, &o) == NULL);
    CHECK(d.spc == 2 && d.rsvd == 1 && d.root_sectors == 32);
    CHECK(d.clusters >= 4101 && d.clusters <= 65509);
    CHECK(d.file_cluster == 2);

    o.mbr = false;
    CHECK(vdisk_setup(&d, &o) == NULL);
    CHECK(d.part_start == 0 && d.vol_sectors == 131072);

    /* Sizes and clusters that cannot work are refused, with a reason. */
    o.fat = VDISK_FAT32; o.mbr = true; o.size_mb = 16;
    CHECK(vdisk_setup(&d, &o) != NULL);                       /* too few clusters for FAT32 */
    o.size_mb = 64; o.cluster = 4096;
    CHECK(vdisk_setup(&d, &o) != NULL);
    o.cluster = 0; o.size_mb = 32768;
    CHECK(vdisk_setup(&d, &o) == NULL && d.spc == 32);
    o.fat = VDISK_FAT16; o.size_mb = 4096;
    CHECK(vdisk_setup(&d, &o) != NULL);
    o.size_mb = 2048;
    CHECK(vdisk_setup(&d, &o) == NULL && d.spc == 64);
    o.size_mb = 64; o.cluster = 512;
    CHECK(vdisk_setup(&d, &o) != NULL);                       /* 128k clusters: too many for FAT16 */
    o.cluster = 1000;
    CHECK(vdisk_setup(&d, &o) != NULL);
    o.cluster = 0; o.size_mb = 4;
    CHECK(vdisk_setup(&d, &o) != NULL);
    o.size_mb = 8;
    CHECK(vdisk_setup(&d, &o) == NULL);
    o.file_size = 0;
    CHECK(vdisk_setup(&d, &o) == NULL && d.file_clusters == 0 && d.file_cluster == 0);

    /* Areas. */
    o = (vdisk_opts_t){ .fat = VDISK_FAT32, .mbr = true, .size_mb = 64, .file_size = 1000 };
    vdisk_setup(&d, &o);
    uint32_t fs = 99;
    CHECK(vdisk_area(&d, 0, NULL) == VDISK_AREA_MBR);
    CHECK(vdisk_area(&d, 1, NULL) == VDISK_AREA_UNUSED);
    CHECK(vdisk_area(&d, 2048, NULL) == VDISK_AREA_BOOT);
    CHECK(vdisk_area(&d, 2048 + 32, NULL) == VDISK_AREA_FAT);
    CHECK(vdisk_area(&d, 2048 + d.data_start, NULL) == VDISK_AREA_DIR);
    CHECK(vdisk_area(&d, 2048 + d.data_start + 1, &fs) == VDISK_AREA_FILE && fs == 0);
    CHECK(vdisk_area(&d, 2048 + d.data_start + 2, &fs) == VDISK_AREA_FILE && fs == 1);
    CHECK(vdisk_area(&d, 2048 + d.data_start + 3, NULL) == VDISK_AREA_UNUSED);
    CHECK(vdisk_area(&d, d.disk_sectors, NULL) == VDISK_AREA_UNUSED);
}

/* ---------------------------------------------------------- the images */

typedef struct {
    const char *name;
    vdisk_fat_t fat;
    bool mbr;
    uint32_t size_mb, cluster;
    vdisk_names_t names;
} layout_t;

static const layout_t LAYOUTS[] = {
    { "fat32_mbr", VDISK_FAT32, true, 64, 0, VDISK_NAMES_LFN },
    { "fat32", VDISK_FAT32, false, 64, 0, VDISK_NAMES_LFN },
    { "fat16_mbr", VDISK_FAT16, true, 64, 0, VDISK_NAMES_LFN },
    { "fat16", VDISK_FAT16, false, 64, 0, VDISK_NAMES_LFN },
};

static const layout_t EXTRA[] = {
    { "fat32_mbr_short", VDISK_FAT32, true, 64, 0, VDISK_NAMES_SHORT },
    { "fat16_mbr_lower", VDISK_FAT16, true, 64, 0, VDISK_NAMES_LOWER },
    { "fat32_mbr_256m", VDISK_FAT32, true, 256, 0, VDISK_NAMES_LFN },
    { "fat32_mbr_4k", VDISK_FAT32, true, 1024, 4096, VDISK_NAMES_LFN },
    { "fat16_mbr_8m", VDISK_FAT16, true, 8, 0, VDISK_NAMES_LFN },
};

static bool all_zero(const uint8_t *b)
{
    for (int i = 0; i < 512; i++)
        if (b[i]) return false;
    return true;
}

/* Write the disk sparsely (only non-zero sectors), check the file through the generator, and record it. */
static void write_image(const layout_t *l, const file_t *f, FILE *manifest)
{
    vdisk_t d;
    vdisk_opts_t o = { .fat = l->fat, .mbr = l->mbr, .size_mb = l->size_mb, .cluster = l->cluster, .names = l->names,
                       .file_size = f->len, .volume_id = 0x1234ABCD };
    const char *err = vdisk_setup(&d, &o);
    CHECK(err == NULL);
    if (err) {
        printf("  %s / %s: %s\n", l->name, f->name, err);
        return;
    }
    char img[160], csv[160];
    snprintf(img, sizeof(img), "build/vdisk/%s__%s.img", l->name, f->name);
    snprintf(csv, sizeof(csv), "build/vdisk/%s__%s.csv", l->name, f->name);
    FILE *fc = fopen(csv, "wb");
    fwrite(f->data, 1, f->len, fc);
    fclose(fc);

    FILE *fp = fopen(img, "wb");
    uint8_t *back = calloc(1, f->len + 512);
    uint8_t sec[512];
    uint32_t written = 0, file_secs = 0;
    bool ok_all = true;
    for (uint32_t lba = 0; lba < d.disk_sectors; lba++) {
        bool ok;
        uint32_t fsec = 0;
        vdisk_area_t a = vdisk_read(&d, lba, sec, rd_mem, (void *)f, &ok);
        if (!ok) ok_all = false;
        if (vdisk_area(&d, lba, &fsec) != a) ok_all = false;
        if (a == VDISK_AREA_FILE) {
            memcpy(back + fsec * 512, sec, 512);
            file_secs++;
        }
        if (all_zero(sec)) continue;
        fseek(fp, (long)lba * 512, SEEK_SET);
        fwrite(sec, 1, 512, fp);
        written++;
    }
    /* The last byte, so the image has its full length. */
    fseek(fp, (long)d.disk_sectors * 512 - 1, SEEK_SET);
    fputc(0, fp);
    fclose(fp);
    CHECK(ok_all);
    CHECK(file_secs == d.file_sectors);
    CHECK(memcmp(back, f->data, f->len) == 0);
    for (uint32_t i = f->len; i < d.file_sectors * 512; i++)
        if (back[i]) { CHECK(back[i] == 0); break; }   /* slack after the file reads as zeros */
    free(back);
    fprintf(manifest, "%s %s %s %u %u %s %u\n", img, csv, l->fat == VDISK_FAT32 ? "32" : "16", l->mbr ? 1u : 0u,
            d.spc * 512, vdisk_names_word(l->names), (unsigned)f->len);
    printf("  %-18s %-8s %7u bytes, %u clusters of %u B, %u non-zero sectors\n", l->name, f->name, (unsigned)f->len,
           (unsigned)d.clusters, (unsigned)(d.spc * 512), (unsigned)written);
}

static void test_images(void)
{
    file_t files[] = {
        text_file("tiny", "end\r\n"),
        load_file("../../examples/cobra.csv", "example"),
        big_file(64 * 1024),
        big_file(250 * 1024),
    };
    files[3].name = "max";
    CHECK(files[2].len >= 64 * 1024 && files[2].len <= 64 * 1024 + 64);
    FILE *m = fopen("build/vdisk/manifest.txt", "w");
    for (size_t i = 0; i < sizeof(LAYOUTS) / sizeof(LAYOUTS[0]); i++)
        for (size_t j = 0; j < 3; j++) write_image(&LAYOUTS[i], &files[j], m);
    for (size_t i = 0; i < sizeof(EXTRA) / sizeof(EXTRA[0]); i++) write_image(&EXTRA[i], &files[1], m);
    write_image(&LAYOUTS[0], &files[3], m);
    write_image(&LAYOUTS[2], &files[3], m);
    file_t empty = { "empty", (uint8_t *)"", 0 };
    write_image(&LAYOUTS[0], &empty, m);
    fclose(m);
    for (size_t j = 0; j < sizeof(files) / sizeof(files[0]); j++) free(files[j].data);
}

/* ------------------------------------------------------------- options */

static const char *parse(const char *body, drive_cfg_t *c, bool *restart)
{
    drive_cfg_default(c);
    *restart = true;
    return drive_cfg_parse(body, strlen(body), c, restart);
}

static void test_options(void)
{
    drive_cfg_t c;
    bool r;
    CHECK(parse("", &c, &r) == NULL && c.fat == 32 && c.mbr == 1 && c.size_mb == 64 && r);
    CHECK(c.timeout_s == 300 && c.leave_when_done == 1 && c.names == VDISK_NAMES_LFN && c.soft_exit == 0);
    CHECK(parse("{}", &c, &r) == NULL);
    CHECK(parse(" { \"layout\" : \"fat16\" , \"timeout_s\":60 }\n", &c, &r) == NULL && c.fat == 16 && c.mbr == 0 &&
          c.timeout_s == 60);
    CHECK(parse("{\"layout\":\"fat16_mbr\",\"names\":\"short\",\"readonly\":true,\"restart\":false}", &c, &r) == NULL &&
          c.fat == 16 && c.mbr == 1 && c.names == VDISK_NAMES_SHORT && c.readonly == 1 && !r);
    CHECK(parse("{\"fat\":16,\"mbr\":false,\"size_mb\":128,\"cluster\":4096,\"exit\":\"soft\"}", &c, &r) == NULL &&
          c.fat == 16 && c.mbr == 0 && c.size_mb == 128 && c.cluster == 4096 && c.soft_exit == 1);
    CHECK(parse("{\"leave_when_done\":false,\"done_grace_s\":10,\"wifi_delay_s\":30}", &c, &r) == NULL &&
          c.leave_when_done == 0 && c.done_grace_s == 10 && c.wifi_delay_s == 30);
    CHECK(parse("{\"layout\":\"fat12\"}", &c, &r) != NULL);
    CHECK(parse("{\"timeout_s\":5}", &c, &r) != NULL);
    CHECK(parse("{\"timeout_s\":3601}", &c, &r) != NULL);
    CHECK(parse("{\"timout_s\":60}", &c, &r) != NULL);         /* typo: refused */
    CHECK(parse("{\"cluster\":1000}", &c, &r) != NULL);
    CHECK(parse("{\"readonly\":1}", &c, &r) != NULL);
    CHECK(parse("{\"layout\":\"fat32\"", &c, &r) != NULL);
    CHECK(parse("{\"layout\":\"fat32\"}x", &c, &r) != NULL);
    CHECK(parse("[1]", &c, &r) != NULL);
    CHECK(parse("{\"size_mb\":99999999999}", &c, &r) != NULL);

    char out[400];
    drive_cfg_default(&c);
    size_t n = drive_cfg_json(out, sizeof(out), &c, 512);
    CHECK(n > 0 && strstr(out, "\"layout\":\"fat32_mbr\"") && strstr(out, "\"cluster\":512"));
    char line[420];
    snprintf(line, sizeof(line), "%s\n", out);
    CHECK(valid_line(line, strlen(line)));
    CHECK(drive_cfg_json(out, 20, &c, 0) == 0 && out[0] == 0);
}

/* ----------------------------------------------------------- CSV check */

static csv_scan_t scan(const char *text)
{
    csv_scan_t s;
    csv_scan_init(&s);
    /* in two pieces, to cross a feed boundary */
    size_t n = strlen(text), h = n / 2;
    csv_scan_feed(&s, (const uint8_t *)text, h);
    csv_scan_feed(&s, (const uint8_t *)text + h, n - h);
    csv_scan_end(&s);
    return s;
}

static bool warns(const csv_scan_t *s, const char *needle)
{
    char out[1024];
    csv_scan_warnings_json(s, out, sizeof(out));
    return needle ? strstr(out, needle) != NULL : strcmp(out, "[]") == 0;
}

static void test_csv(void)
{
    csv_scan_t s = scan("0,1,,1,audiobox,My Script\r\n00:00:01.0s,2,1,shell\r\nend\r\n");
    CHECK(csv_scan_error(&s) == NULL && s.lines == 3 && s.end_lines == 1 && s.crlf == 3 && warns(&s, NULL));
    s = scan("");
    CHECK(csv_scan_error(&s) != NULL);
    s = scan("\r\n  \r\n,,,\r\n");
    CHECK(csv_scan_error(&s) != NULL);
    char nul[] = "a,b\0c\r\nend\r\n";
    csv_scan_init(&s);
    csv_scan_feed(&s, (const uint8_t *)nul, sizeof(nul) - 1);
    csv_scan_end(&s);
    CHECK(csv_scan_error(&s) != NULL);
    s = scan("0,1\nend\n");
    CHECK(csv_scan_error(&s) == NULL && s.lf_only == 2 && warns(&s, "LF only"));
    s = scan("0,1\r\n00:00:01,2,1\r\n");
    CHECK(csv_scan_error(&s) == NULL && warns(&s, "no end line"));
    s = scan("0,1\r\nend\r\n00:00:01,2,1\r\n");
    CHECK(warns(&s, "not on the last line"));
    s = scan("0,1\r\n END ,,,\r\n\r\n");
    CHECK(s.end_lines == 1 && warns(&s, NULL));             /* case, spaces, trailing commas, blank line after */
    s = scan("0,1\r\nend\r\nend\r\n");
    CHECK(warns(&s, "2 lines"));
    s = scan("0,1\r\nend");
    CHECK(s.end_lines == 1 && warns(&s, "no line ending"));
    s = scan("0,1,caf\xc3\xa9\r\nend\r\n");
    CHECK(s.non_ascii == 2 && warns(&s, "non-ASCII"));
    s = scan("0,1\r\nendx\r\n");
    CHECK(s.end_lines == 0);
    char out[1024];
    s = scan("0,1\n00:00:01,2,1\nendless\n\xff");
    size_t n = csv_scan_warnings_json(&s, out, sizeof(out));
    char line[1100];
    snprintf(line, sizeof(line), "{\"w\":%s}\n", out);
    CHECK(n > 0 && valid_line(line, strlen(line)));

    CHECK(drive_crc32(0, (const uint8_t *)"123456789", 9) == 0xCBF43926u);
    CHECK(drive_crc32(drive_crc32(0, (const uint8_t *)"1234", 4), (const uint8_t *)"56789", 5) == 0xCBF43926u);
}

/* -------------------------------------------------------- JSON record */

static bool valid_long_line(const char *line, size_t len)
{
    if (len < 3 || strlen(line) != len || line[len - 1] != '\n' || memchr(line, '\n', len - 1)) return false;
    jv_t v = { .p = line, .end = line + len - 1, .depth = 0 };
    return value(&v) && v.p == v.end;
}

static void test_stats(void)
{
    drive_stats_t s;
    memset(&s, 0, sizeof(s));
    s.version = DRIVE_STATS_VERSION;
    drive_cfg_default(&s.cfg);
    snprintf(s.reset, sizeof(s.reset), "sw");
    snprintf(s.exit, sizeof(s.exit), "running");
    s.file_sectors = 3;
    char out[1600];
    size_t n = drive_stats_json(out, sizeof(out), "drive_session", &s, true, 5000);
    CHECK(n > 0 && valid_long_line(out, n));
    CHECK(strstr(out, "\"enumerated\":false") && strstr(out, "\"file_read\":false") && strstr(out, "\"up_ms\":5000"));
    s.mounts = 1; s.first_mount_ms = 1200; s.file_sectors_read = 3; s.last_activity_ms = 4000; s.unsupported = 2;
    s.last_unsupported_op = 0x5A;
    snprintf(s.exit, sizeof(s.exit), "skipped: \"quote\"");
    n = drive_stats_json(out, sizeof(out), "drive_last", &s, false, 0);
    CHECK(n > 0 && valid_long_line(out, n));
    CHECK(strstr(out, "\"enumerated\":true") && strstr(out, "\"file_read\":true") &&
          strstr(out, "\"last_activity_ago_ms\":null") && strstr(out, "\"last_unsupported_op\":\"5A\""));
    CHECK(drive_stats_json(out, 100, "x", &s, false, 0) == 0);
}

int main(void)
{
    test_geometry();
    test_images();
    test_options();
    test_csv();
    test_stats();
    printf("test_vdisk: %d passed, %d failed\n", passes, fails);
    return fails ? 1 : 0;
}
