/*
 * Virtual FAT disk for drive mode. See vdisk.h.
 *
 * Layout (sector numbers relative to the volume; with an MBR the volume
 * starts at VDISK_PART_START and sectors 1..2047 read as zeros):
 *
 *   FAT32: 0 boot sector, 1 FSInfo, 2 empty with signature, 6-8 backups of
 *          0-2; 32 reserved sectors; two FATs; data. Cluster 2 is the root
 *          directory, the file starts at cluster 3.
 *   FAT16: 0 boot sector; 1 reserved sector; two FATs; 512-entry root
 *          directory (32 sectors); data. The file starts at cluster 2.
 *
 * The file's clusters are contiguous. The FAT type follows from the cluster
 * count, as the FAT specification defines it, so the geometry is checked to
 * land well inside the range for the requested type.
 */
#include "vdisk.h"

#include <string.h>

#define FAT16_ROOT_ENTRIES 512u
#define FAT32_RSVD         32u
#define FAT16_RSVD         1u
#define NFATS              2u
#define COUNT_MARGIN       16u      /* keep clear of the FAT12/16/32 boundaries (off-by-one readers) */
#define FAT16_MIN_CLUSTERS (4085u + COUNT_MARGIN)
#define FAT16_MAX_CLUSTERS (65525u - COUNT_MARGIN)
#define FAT32_MIN_CLUSTERS (65525u + COUNT_MARGIN)
#define FAT32_MAX_CLUSTERS 0x0FFFFFF5u

/* Fixed timestamp for every entry: 2026-01-01 12:00:00. */
#define DOS_DATE ((uint16_t)(((2026u - 1980u) << 9) | (1u << 5) | 1u))
#define DOS_TIME ((uint16_t)(12u << 11))

static const char VOL_LABEL[11] = { 'C', 'O', 'B', 'R', 'A', ' ', ' ', ' ', ' ', ' ', ' ' };
static const char SHORT_NAME[11] = { 'C', 'O', 'B', 'R', 'A', ' ', ' ', ' ', 'C', 'S', 'V' };
static const char LONG_NAME[] = "cobra.csv";

static void put16(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
}

static void put32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
}

/* Cluster size Windows picks for a disk of this size (bytes). */
static uint32_t default_cluster(vdisk_fat_t fat, uint32_t mb)
{
    if (fat == VDISK_FAT16) {
        if (mb <= 32) return 512;
        if (mb <= 64) return 1024;
        if (mb <= 128) return 2048;
        if (mb <= 256) return 4096;
        if (mb <= 512) return 8192;
        if (mb <= 1024) return 16384;
        return 32768;
    }
    if (mb <= 64) return 512;
    if (mb <= 128) return 1024;
    if (mb <= 256) return 2048;
    if (mb <= 8192) return 4096;
    if (mb <= 16384) return 8192;
    return 16384;
}

/* FAT sectors needed for the clusters left over when each FAT has `fat` sectors. */
static uint32_t fat_need(const vdisk_t *d, uint32_t fat, uint32_t entry)
{
    uint32_t used = d->rsvd + NFATS * fat + d->root_sectors;
    if (used >= d->vol_sectors) return 0;
    uint32_t clusters = (d->vol_sectors - used) / d->spc;
    uint64_t bytes = ((uint64_t)clusters + 2u) * entry;
    return (uint32_t)((bytes + VDISK_SECTOR - 1) / VDISK_SECTOR);
}

const char *vdisk_setup(vdisk_t *d, const vdisk_opts_t *o)
{
    memset(d, 0, sizeof(*d));
    d->o = *o;
    if (o->fat != VDISK_FAT16 && o->fat != VDISK_FAT32) return "fat must be 16 or 32";
    if (o->names != VDISK_NAMES_LFN && o->names != VDISK_NAMES_SHORT && o->names != VDISK_NAMES_LOWER)
        return "unknown names style";
    if (o->size_mb < VDISK_SIZE_MB_MIN || o->size_mb > VDISK_SIZE_MB_MAX) return "size_mb must be 8-32768";
    if (o->fat == VDISK_FAT16 && o->size_mb > 2048) return "FAT16 volumes are at most 2048 MB";
    if (o->file_size > VDISK_FILE_MAX) return "file too large";

    uint32_t cluster = o->cluster ? o->cluster : default_cluster(o->fat, o->size_mb);
    if (cluster < 512 || cluster > 32768 || (cluster & (cluster - 1))) return "cluster must be 512-32768 bytes, a power of two";
    d->spc = cluster / VDISK_SECTOR;

    d->disk_sectors = o->size_mb * 2048u;
    d->part_start = o->mbr ? VDISK_PART_START : 0;
    d->vol_sectors = d->disk_sectors - d->part_start;
    bool f32 = o->fat == VDISK_FAT32;
    d->rsvd = f32 ? FAT32_RSVD : FAT16_RSVD;
    d->root_sectors = f32 ? 0 : FAT16_ROOT_ENTRIES * 32u / VDISK_SECTOR;
    uint32_t entry = f32 ? 4u : 2u;

    /* Smallest FAT that covers the clusters left after it: iterate up to a size that is enough,
       then step back while one sector less still is. */
    uint32_t fat = 1;
    for (int i = 0; i < 64; i++) {
        uint32_t used = d->rsvd + NFATS * fat + d->root_sectors;
        if (used >= d->vol_sectors) return "disk too small for this layout";
        uint32_t need = fat_need(d, fat, entry);
        if (need <= fat) break;
        fat = need;
    }
    while (fat > 1 && fat_need(d, fat - 1, entry) <= fat - 1) fat--;
    d->fat_sectors = fat;
    d->data_start = d->rsvd + NFATS * fat + d->root_sectors;
    d->clusters = (d->vol_sectors - d->data_start) / d->spc;
    /* The FAT must hold an entry for every cluster (the loop guarantees it; check anyway). */
    if (((uint64_t)d->clusters + 2u) * entry > (uint64_t)fat * VDISK_SECTOR) return "FAT too small (internal)";

    if (f32 && d->clusters < FAT32_MIN_CLUSTERS)
        return "too few clusters for FAT32 at this size: use a larger disk or a smaller cluster";
    if (f32 && d->clusters > FAT32_MAX_CLUSTERS) return "too many clusters for FAT32";
    if (!f32 && d->clusters < FAT16_MIN_CLUSTERS)
        return "too few clusters for FAT16 at this size: use a larger disk or a smaller cluster";
    if (!f32 && d->clusters > FAT16_MAX_CLUSTERS)
        return "too many clusters for FAT16 at this size: use a smaller disk or a larger cluster";

    uint32_t cbytes = d->spc * VDISK_SECTOR;
    d->file_sectors = (o->file_size + VDISK_SECTOR - 1) / VDISK_SECTOR;
    d->file_clusters = (o->file_size + cbytes - 1) / cbytes;
    d->file_cluster = d->file_clusters ? (f32 ? 3u : 2u) : 0u;
    uint32_t first_free = f32 ? 3u : 2u;
    if (first_free - 2u + d->file_clusters > d->clusters) return "file does not fit on the volume";
    return NULL;
}

vdisk_area_t vdisk_area(const vdisk_t *d, uint32_t lba, uint32_t *file_sector)
{
    if (lba >= d->disk_sectors) return VDISK_AREA_UNUSED;
    if (d->o.mbr && lba == 0) return VDISK_AREA_MBR;
    if (lba < d->part_start) return VDISK_AREA_UNUSED;
    uint32_t r = lba - d->part_start;
    if (r < d->rsvd) return VDISK_AREA_BOOT;
    if (r < d->rsvd + NFATS * d->fat_sectors) return VDISK_AREA_FAT;
    if (r < d->data_start) return VDISK_AREA_DIR;   /* FAT16 root directory */
    uint32_t k = r - d->data_start;
    uint32_t c = 2u + k / d->spc;
    if (c >= 2u + d->clusters) return VDISK_AREA_UNUSED;
    if (d->o.fat == VDISK_FAT32 && c == 2u) return VDISK_AREA_DIR;
    if (d->file_clusters && c >= d->file_cluster && c < d->file_cluster + d->file_clusters) {
        uint32_t fs = (c - d->file_cluster) * d->spc + k % d->spc;
        if (fs < d->file_sectors) {
            if (file_sector) *file_sector = fs;
            return VDISK_AREA_FILE;
        }
    }
    return VDISK_AREA_UNUSED;
}

/* ------------------------------------------------------------- sectors */

/* CHS for an MBR entry (255 heads, 63 sectors per track); past cylinder 1023: 1023/254/63. */
static void chs(uint8_t *p, uint32_t lba)
{
    uint32_t c = lba / (255u * 63u), h = (lba / 63u) % 255u, s = lba % 63u + 1u;
    if (c > 1023) { c = 1023; h = 254; s = 63; }
    p[0] = (uint8_t)h;
    p[1] = (uint8_t)(s | ((c >> 2) & 0xC0u));
    p[2] = (uint8_t)c;
}

static void build_mbr(const vdisk_t *d, uint8_t *b)
{
    put32(b + 0x1B8, d->o.volume_id ^ 0x5A5A5A5Au);   /* disk signature */
    uint8_t *e = b + 0x1BE;
    e[0] = 0x00;                                       /* not bootable */
    chs(e + 1, d->part_start);
    e[4] = d->o.fat == VDISK_FAT32 ? 0x0C : 0x06;      /* FAT32 LBA / FAT16 (>= 32 MB) */
    chs(e + 5, d->part_start + d->vol_sectors - 1);
    put32(e + 8, d->part_start);
    put32(e + 12, d->vol_sectors);
    b[510] = 0x55;
    b[511] = 0xAA;
}

static void build_boot(const vdisk_t *d, uint8_t *b)
{
    bool f32 = d->o.fat == VDISK_FAT32;
    b[0] = 0xEB;
    b[1] = f32 ? 0x58 : 0x3C;
    b[2] = 0x90;
    memcpy(b + 3, "MSDOS5.0", 8);
    put16(b + 0x0B, VDISK_SECTOR);
    b[0x0D] = (uint8_t)d->spc;
    put16(b + 0x0E, d->rsvd);
    b[0x10] = NFATS;
    put16(b + 0x11, f32 ? 0 : FAT16_ROOT_ENTRIES);
    if (!f32 && d->vol_sectors < 65536u) put16(b + 0x13, d->vol_sectors);
    else put32(b + 0x20, d->vol_sectors);
    b[0x15] = 0xF8;                                    /* fixed media */
    if (!f32) put16(b + 0x16, d->fat_sectors);
    put16(b + 0x18, 63);                               /* sectors per track */
    put16(b + 0x1A, 255);                              /* heads */
    put32(b + 0x1C, d->part_start);                    /* hidden sectors */
    uint8_t *x = b + 0x24;                             /* extended BPB */
    if (f32) {
        put32(b + 0x24, d->fat_sectors);
        put16(b + 0x28, 0);                            /* both FATs mirrored */
        put16(b + 0x2A, 0);                            /* version 0.0 */
        put32(b + 0x2C, 2);                            /* root directory cluster */
        put16(b + 0x30, 1);                            /* FSInfo sector */
        put16(b + 0x32, 6);                            /* backup boot sector */
        x = b + 0x40;
    }
    x[0] = 0x80;                                       /* drive number */
    x[2] = 0x29;                                       /* extended boot signature */
    put32(x + 3, d->o.volume_id);
    memcpy(x + 7, VOL_LABEL, 11);
    memcpy(x + 18, f32 ? "FAT32   " : "FAT16   ", 8);
    b[510] = 0x55;
    b[511] = 0xAA;
}

static void build_fsinfo(const vdisk_t *d, uint8_t *b)
{
    put32(b, 0x41615252u);
    put32(b + 484, 0x61417272u);
    put32(b + 488, d->clusters - 1u - d->file_clusters);   /* free: all but the root and the file */
    put32(b + 492, 3u + d->file_clusters);                  /* next free cluster */
    put32(b + 508, 0xAA550000u);
}

/* FAT entry for cluster number i. */
static uint32_t fat_entry(const vdisk_t *d, uint32_t i)
{
    bool f32 = d->o.fat == VDISK_FAT32;
    uint32_t eoc = f32 ? 0x0FFFFFFFu : 0xFFFFu;
    if (i == 0) return f32 ? 0x0FFFFFF8u : 0xFFF8u;
    if (i == 1) return eoc;                            /* clean, no errors */
    if (f32 && i == 2) return eoc;                     /* root directory: one cluster */
    if (d->file_clusters && i >= d->file_cluster && i < d->file_cluster + d->file_clusters)
        return i + 1 == d->file_cluster + d->file_clusters ? eoc : i + 1;
    return 0;
}

static void build_fat(const vdisk_t *d, uint32_t s, uint8_t *b)
{
    bool f32 = d->o.fat == VDISK_FAT32;
    uint32_t per = f32 ? 128u : 256u;
    uint32_t last = d->clusters + 2u;                  /* entries past the last cluster stay 0 */
    for (uint32_t j = 0; j < per; j++) {
        uint32_t i = s * per + j;
        if (i >= last) break;
        uint32_t v = fat_entry(d, i);
        if (!v) continue;
        if (f32) put32(b + 4 * j, v);
        else put16(b + 2 * j, v);
    }
}

static uint8_t lfn_checksum(const char name[11])
{
    uint8_t sum = 0;
    for (int i = 0; i < 11; i++) sum = (uint8_t)(((sum & 1u) << 7) + (sum >> 1) + (uint8_t)name[i]);
    return sum;
}

static void build_dir(const vdisk_t *d, uint8_t *b)
{
    uint8_t *e = b;
    memcpy(e, VOL_LABEL, 11);                          /* volume label entry */
    e[11] = 0x08;
    put16(e + 22, DOS_TIME);
    put16(e + 24, DOS_DATE);
    e += 32;

    if (d->o.names == VDISK_NAMES_LFN) {
        /* One long-name entry: 13 UCS-2 characters, NUL after the name, then 0xFFFF. */
        static const uint8_t POS[13] = { 1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30 };
        size_t n = sizeof(LONG_NAME) - 1;
        e[0] = 0x41;                                   /* last (and first) long entry, order 1 */
        for (size_t i = 0; i < 13; i++) {
            uint16_t ch = (uint16_t)(i < n ? (uint8_t)LONG_NAME[i] : i == n ? 0x0000u : 0xFFFFu);
            put16(e + POS[i], ch);
        }
        e[11] = 0x0F;
        e[13] = lfn_checksum(SHORT_NAME);
        e += 32;
    }

    memcpy(e, SHORT_NAME, 11);
    e[11] = 0x20;                                      /* archive */
    e[12] = d->o.names == VDISK_NAMES_LOWER ? 0x18 : 0x00;   /* NT: base and extension lower case */
    put16(e + 14, DOS_TIME);
    put16(e + 16, DOS_DATE);
    put16(e + 18, DOS_DATE);
    put16(e + 20, d->file_cluster >> 16);
    put16(e + 22, DOS_TIME);
    put16(e + 24, DOS_DATE);
    put16(e + 26, d->file_cluster & 0xFFFFu);
    put32(e + 28, d->o.file_size);
}

vdisk_area_t vdisk_read(const vdisk_t *d, uint32_t lba, uint8_t out[VDISK_SECTOR], vdisk_read_fn rd, void *ctx,
                        bool *ok)
{
    memset(out, 0, VDISK_SECTOR);
    if (ok) *ok = true;
    uint32_t fs = 0;
    vdisk_area_t a = vdisk_area(d, lba, &fs);
    uint32_t r = lba - d->part_start;
    switch (a) {
    case VDISK_AREA_UNUSED:
        break;
    case VDISK_AREA_MBR:
        build_mbr(d, out);
        break;
    case VDISK_AREA_BOOT:
        if (d->o.fat == VDISK_FAT32) {
            uint32_t s = r >= 6 && r <= 8 ? r - 6 : r;   /* 6-8 back up 0-2 */
            if (s == 0) build_boot(d, out);
            else if (s == 1) build_fsinfo(d, out);
            else if (s == 2) { out[510] = 0x55; out[511] = 0xAA; }
        } else if (r == 0) {
            build_boot(d, out);
        }
        break;
    case VDISK_AREA_FAT:
        build_fat(d, (r - d->rsvd) % d->fat_sectors, out);
        break;
    case VDISK_AREA_DIR:
        if (r == d->rsvd + NFATS * d->fat_sectors || r == d->data_start) build_dir(d, out);   /* first sector */
        break;
    case VDISK_AREA_FILE: {
        uint32_t off = fs * VDISK_SECTOR;
        uint32_t n = d->o.file_size - off < VDISK_SECTOR ? d->o.file_size - off : VDISK_SECTOR;
        if (!rd || !rd(ctx, off, out, n)) {
            memset(out, 0, VDISK_SECTOR);
            if (ok) *ok = false;
        }
        break;
    }
    }
    return a;
}

const char *vdisk_area_name(vdisk_area_t a)
{
    switch (a) {
    case VDISK_AREA_UNUSED: return "unused";
    case VDISK_AREA_MBR:    return "mbr";
    case VDISK_AREA_BOOT:   return "boot";
    case VDISK_AREA_FAT:    return "fat";
    case VDISK_AREA_DIR:    return "dir";
    case VDISK_AREA_FILE:   return "file";
    }
    return "?";
}

const char *vdisk_names_word(vdisk_names_t n)
{
    switch (n) {
    case VDISK_NAMES_LFN:   return "lfn";
    case VDISK_NAMES_SHORT: return "short";
    case VDISK_NAMES_LOWER: return "lower";
    }
    return "?";
}
