/*
 * Drive mode's virtual disk: a FAT16 or FAT32 volume, with or without an MBR
 * partition table, holding one file, cobra.csv. Nothing is stored: every
 * sector is generated when it is read. The boot sector, FSInfo, FATs and the
 * root directory come from the geometry below; the file's clusters come from
 * a read callback (drive.c reads the stored CSV from flash); everything else
 * reads as zeros.
 *
 * Plain C, no ESP-IDF headers, so it is host-tested (firmware/test/test_vdisk.c
 * writes every layout out as an image and an independent reader checks it).
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define VDISK_SECTOR      512u
#define VDISK_SIZE_MB_MIN 8u
#define VDISK_SIZE_MB_MAX 32768u        /* 32 GB */
#define VDISK_FILE_MAX    (16u << 20)   /* the generator's own limit; drive.c's store is smaller */
#define VDISK_PART_START  2048u         /* first sector of the volume with an MBR (1 MB aligned) */

typedef enum { VDISK_FAT16 = 16, VDISK_FAT32 = 32 } vdisk_fat_t;

/* How the file is named in the root directory. */
typedef enum {
    VDISK_NAMES_LFN,     /* 8.3 entry COBRA.CSV plus a long-name entry "cobra.csv" (default) */
    VDISK_NAMES_SHORT,   /* 8.3 entry COBRA.CSV only */
    VDISK_NAMES_LOWER,   /* 8.3 entry with the NT lower-case flags (shows as cobra.csv), no long name */
} vdisk_names_t;

typedef struct {
    vdisk_fat_t fat;
    bool mbr;              /* MBR with one partition at VDISK_PART_START; false = volume from sector 0 */
    uint32_t size_mb;      /* whole disk, MiB */
    uint32_t cluster;      /* cluster size in bytes, 0 = the usual for the size (as Windows formats) */
    vdisk_names_t names;
    uint32_t file_size;    /* bytes of cobra.csv (0 allowed) */
    uint32_t volume_id;    /* volume serial number in the boot sector */
} vdisk_opts_t;

typedef struct {
    vdisk_opts_t o;
    uint32_t disk_sectors;     /* whole disk */
    uint32_t part_start;       /* first sector of the volume: VDISK_PART_START with an MBR, else 0 */
    uint32_t vol_sectors;      /* sectors in the volume */
    uint32_t rsvd;             /* reserved sectors (boot sector ...) */
    uint32_t spc;              /* sectors per cluster */
    uint32_t fat_sectors;      /* per FAT (two FATs) */
    uint32_t root_sectors;     /* FAT16 fixed root directory; 0 on FAT32 */
    uint32_t data_start;       /* first data sector, relative to the volume */
    uint32_t clusters;         /* data clusters (numbered from 2) */
    uint32_t file_cluster;     /* first cluster of the file, 0 if it is empty */
    uint32_t file_clusters;
    uint32_t file_sectors;     /* sectors holding file bytes: ceil(file_size / 512) */
} vdisk_t;

typedef enum {
    VDISK_AREA_UNUSED,   /* zeros: gap before the volume, unused clusters, slack, past the end */
    VDISK_AREA_MBR,
    VDISK_AREA_BOOT,     /* reserved sectors: boot sector, FSInfo, backups */
    VDISK_AREA_FAT,
    VDISK_AREA_DIR,      /* root directory */
    VDISK_AREA_FILE,     /* a sector holding bytes of cobra.csv */
} vdisk_area_t;

/* Work out the geometry. Returns NULL if it is valid, else why not (fixed text). */
const char *vdisk_setup(vdisk_t *d, const vdisk_opts_t *o);

/* Which area a sector is in; for VDISK_AREA_FILE, *file_sector (may be NULL) is the file's sector index. */
vdisk_area_t vdisk_area(const vdisk_t *d, uint32_t lba, uint32_t *file_sector);

/*
 * Fill out (512 bytes) with sector lba. File bytes come from rd(ctx, offset, dst, len); if it
 * returns false the sector is zeros and *ok (may be NULL) is set false. A sector past the end of
 * the disk reads as zeros. Returns the sector's area.
 */
typedef bool (*vdisk_read_fn)(void *ctx, uint32_t offset, uint8_t *dst, uint32_t len);
vdisk_area_t vdisk_read(const vdisk_t *d, uint32_t lba, uint8_t out[VDISK_SECTOR], vdisk_read_fn rd, void *ctx,
                        bool *ok);

const char *vdisk_area_name(vdisk_area_t a);
const char *vdisk_names_word(vdisk_names_t n);   /* "lfn", "short", "lower" */
