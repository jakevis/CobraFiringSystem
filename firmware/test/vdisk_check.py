#!/usr/bin/env python3
"""Independent check of the disk images test_vdisk writes (build/vdisk/manifest.txt).

Written from the FAT specification, separately from main/vdisk.c: reads the MBR (if any), the
boot sector, works the FAT type out from the cluster count, checks FSInfo, the backup boot
sector and that both FATs match, walks the root directory (long-name checksum included),
follows the file's cluster chain and compares the bytes with the CSV the image was built from.
Standard library only. Exit status 0 if every image passes.
"""
import mmap
import struct
import sys

SECTOR = 512


def u16(b, o):
    return struct.unpack_from("<H", b, o)[0]


def u32(b, o):
    return struct.unpack_from("<I", b, o)[0]


class Bad(Exception):
    pass


def need(cond, what):
    if not cond:
        raise Bad(what)


def lfn_sum(name11):
    s = 0
    for c in name11:
        s = (((s & 1) << 7) + (s >> 1) + c) & 0xFF
    return s


def check(img_path, csv_path, fat_want, mbr_want, cluster_want, names, size_want):
    with open(img_path, "rb") as fh:
        img = mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ)
    want = open(csv_path, "rb").read()
    need(len(want) == size_want, "manifest size differs from the CSV")
    need(len(img) % SECTOR == 0, "image length not a whole number of sectors")

    def sec(n, count=1):
        return img[n * SECTOR:(n + count) * SECTOR]

    start = 0
    if mbr_want:
        m = sec(0)
        need(m[510:512] == b"\x55\xaa", "MBR signature")
        e = m[0x1BE:0x1CE]
        ptype = e[4]
        need(ptype in ((0x0B, 0x0C) if fat_want == 32 else (0x04, 0x06, 0x0E)), "partition type 0x%02X" % ptype)
        start, count = u32(e, 8), u32(e, 12)
        need(start > 0 and start + count <= len(img) // SECTOR, "partition outside the disk")
        need(all(b == 0 for b in m[0x1CE:0x1FE]), "only one partition entry expected")
    vbr = sec(start)
    need(vbr[510:512] == b"\x55\xaa", "boot sector signature")
    need(vbr[0] in (0xEB, 0xE9), "boot sector jump")
    bps, spc, rsvd, nfats, root_ent = u16(vbr, 11), vbr[13], u16(vbr, 14), vbr[16], u16(vbr, 17)
    tot16, media, fatsz16, hidden, tot32 = u16(vbr, 19), vbr[21], u16(vbr, 22), u32(vbr, 28), u32(vbr, 32)
    need(bps == 512, "bytes per sector")
    need(spc in (1, 2, 4, 8, 16, 32, 64, 128), "sectors per cluster")
    need(nfats == 2 and rsvd >= 1, "FAT count / reserved sectors")
    need(hidden == start, "hidden sectors = partition start")
    fatsz = fatsz16 if fatsz16 else u32(vbr, 36)
    tot = tot16 if tot16 else tot32
    need(start + tot <= len(img) // SECTOR, "volume larger than the disk")
    root_secs = (root_ent * 32 + bps - 1) // bps
    first_data = rsvd + nfats * fatsz + root_secs
    clusters = (tot - first_data) // spc
    ftype = 12 if clusters < 4085 else 16 if clusters < 65525 else 32
    need(ftype == fat_want, "cluster count %d means FAT%d, wanted FAT%d" % (clusters, ftype, fat_want))
    need(spc * 512 == cluster_want, "cluster size")
    need(media == 0xF8, "media byte")
    need((clusters + 2) * (4 if ftype == 32 else 2) <= fatsz * 512, "FAT too small for the clusters")
    if ftype == 32:
        need(root_ent == 0 and tot16 == 0 and fatsz16 == 0, "FAT32 BPB fields that must be 0")
        need(vbr[0x42] == 0x29 and vbr[0x52:0x5A] == b"FAT32   ", "FAT32 extended BPB")
        fsi_n, bk = u16(vbr, 48), u16(vbr, 50)
        fsi = sec(start + fsi_n)
        need(u32(fsi, 0) == 0x41615252 and u32(fsi, 484) == 0x61417272 and u32(fsi, 508) == 0xAA550000, "FSInfo")
        need(sec(start + bk) == vbr, "backup boot sector differs")
        need(sec(start + bk + 1) == fsi, "backup FSInfo differs")
        root_clus = u32(vbr, 44)
    else:
        need(vbr[0x26] == 0x29 and vbr[0x36:0x3E] == b"FAT16   ", "FAT16 extended BPB")
        root_clus = None

    fat_a = sec(start + rsvd, fatsz)
    fat_b = sec(start + rsvd + fatsz, fatsz)
    need(fat_a == fat_b, "the two FATs differ")

    if ftype == 32:
        def ent(i):
            return u32(fat_a, 4 * i) & 0x0FFFFFFF
        eoc_min = 0x0FFFFFF8
    else:
        def ent(i):
            return u16(fat_a, 2 * i)
        eoc_min = 0xFFF8
    need(ent(0) & 0xFF == media, "FAT[0] media")

    def chain(c):
        out, seen = [], set()
        while True:
            need(2 <= c < clusters + 2, "cluster %d out of range" % c)
            need(c not in seen, "cluster chain loops")
            seen.add(c)
            out.append(c)
            nxt = ent(c)
            if nxt >= eoc_min:
                return out
            need(nxt != 0, "chain runs into a free cluster")
            c = nxt

    def clus_data(c):
        return sec(start + first_data + (c - 2) * spc, spc)

    if ftype == 32:
        root = b"".join(clus_data(c) for c in chain(root_clus))
    else:
        root = sec(start + rsvd + nfats * fatsz, root_secs)

    label, lfn, entries = None, [], []
    for off in range(0, len(root), 32):
        e = root[off:off + 32]
        if e[0] == 0x00:
            break
        if e[0] == 0xE5:
            lfn = []
            continue
        attr = e[11]
        if attr == 0x0F:
            lfn.append(e)
            continue
        if attr & 0x08:
            label = e[0:11]
            lfn = []
            continue
        long_name = None
        if lfn:
            parts = sorted(lfn, key=lambda x: x[0] & 0x1F)
            need(lfn[0][0] & 0x40, "first long-name entry stored must carry the last flag")
            for p in parts:
                need(p[13] == lfn_sum(e[0:11]), "long-name checksum")
            chars = b"".join(p[1:11] + p[14:26] + p[28:32] for p in parts)
            name = []
            for i in range(0, len(chars), 2):
                ch = u16(chars, i)
                if ch in (0x0000, 0xFFFF):
                    break
                name.append(chr(ch))
            long_name = "".join(name)
        entries.append((e, long_name))
        lfn = []
    need(label == b"COBRA      ", "volume label entry")
    need(len(entries) == 1, "exactly one file expected, found %d" % len(entries))
    e, long_name = entries[0]
    need(e[0:11] == b"COBRA   CSV", "short name")
    need(e[11] & 0x18 == 0, "file attributes")
    if names == "lfn":
        need(long_name == "cobra.csv", "long name %r" % long_name)
        need(e[12] == 0, "NT case flags with a long name")
    elif names == "short":
        need(long_name is None and e[12] == 0, "short name only")
    else:
        need(long_name is None and e[12] == 0x18, "NT lower-case flags")
    size = u32(e, 28)
    first = (u16(e, 20) << 16) | u16(e, 26)
    need(size == len(want), "directory size %d, file %d" % (size, len(want)))
    if size == 0:
        need(first == 0, "empty file with a cluster")
        got = b""
    else:
        cl = chain(first)
        need(len(cl) == (size + spc * 512 - 1) // (spc * 512), "chain length")
        got = b"".join(clus_data(c) for c in cl)[:size]
    need(got == want, "file bytes differ")
    # Every other cluster is free.
    used = 1 + (len(chain(first)) if size else 0) if ftype == 32 else (len(chain(first)) if size else 0)
    free = sum(1 for i in range(2, clusters + 2) if ent(i) == 0)
    need(free == clusters - used, "free cluster count")
    if ftype == 32:
        need(u32(sec(start + u16(vbr, 48)), 488) == free, "FSInfo free count")
    return "FAT%d, %d clusters of %d B, %s" % (ftype, clusters, spc * 512, long_name or e[0:11].decode())


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "build/vdisk/manifest.txt"
    bad = 0
    n = 0
    for line in open(path):
        f = line.split()
        if not f:
            continue
        img, csv, fat, mbr, cluster, names, size = f
        n += 1
        try:
            what = check(img, csv, int(fat), mbr == "1", int(cluster), names, int(size))
            print("ok   %s: %s" % (img, what))
        except Bad as ex:
            bad += 1
            print("FAIL %s: %s" % (img, ex))
    print("vdisk_check: %d image(s), %d failed" % (n, bad))
    return 1 if bad or not n else 0


if __name__ == "__main__":
    sys.exit(main())
