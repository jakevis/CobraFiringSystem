#!/bin/sh
# macOS only. For every image in the manifest test_vdisk writes: attach it read-only (hdiutil, no
# mount), run fsck_msdos -n on the volume, mount it read-only, check the file name the Finder shows
# and compare cobra.csv byte for byte with the CSV the image was built from, then detach.
#     make -C firmware/test vdisk-mount
set -u
manifest=${1:-build/vdisk/manifest.txt}
mnt=$(mktemp -d "${TMPDIR:-/tmp}/vdisk-mnt.XXXXXX")
fails=0
n=0
while read -r img csv fat mbr cluster names size; do
    [ -n "$img" ] || continue
    n=$((n + 1))
    dev=$(hdiutil attach -readonly -nomount -imagekey diskimage-class=CRawDiskImage "$img" | awk 'NR==1 {print $1}')
    if [ -z "$dev" ]; then echo "FAIL $img: hdiutil attach"; fails=$((fails + 1)); continue; fi
    vol=$dev
    [ "$mbr" = 1 ] && vol=${dev}s1
    why=""
    # fsck_msdos -n exits 0 even when it finds problems: a clean run prints only its "**" phase lines
    # and the "Warning: N files, ... free" summary, so anything else is a problem.
    if ! fsck_msdos -n "$vol" > "$mnt.fsck" 2>&1; then why="fsck_msdos failed: $(tr '\n' ' ' < "$mnt.fsck")"
    elif grep -v '^\*\* ' "$mnt.fsck" | grep -qv '^Warning: 1 files, .* free'; then
        why="fsck_msdos: $(grep -v '^\*\* ' "$mnt.fsck" | tr '\n' ' ')"
    fi
    if [ -z "$why" ]; then
        if diskutil mount readOnly -mountPoint "$mnt" "$vol" > /dev/null 2>&1; then
            listing=$(ls "$mnt" | tr '\n' ' ')
            case $names in
                short) want="COBRA.CSV" ;;
                *) want="cobra.csv" ;;
            esac
            if [ ! -f "$mnt/$want" ] || ! ls "$mnt" | grep -qx "$want"; then
                why="listing is '$listing', expected $want"
            elif ! cmp -s "$mnt/$want" "$csv"; then
                why="file differs from $csv"
            fi
            diskutil unmount "$mnt" > /dev/null 2>&1 || umount "$mnt"
        else
            why="diskutil mount failed"
        fi
    fi
    hdiutil detach "$dev" > /dev/null 2>&1 || hdiutil detach -force "$dev" > /dev/null
    if [ -n "$why" ]; then
        echo "FAIL $img: $why"
        fails=$((fails + 1))
    else
        echo "ok   $img: fsck clean, mounted, $size bytes identical"
    fi
done < "$manifest"
rm -rf "$mnt" "$mnt.fsck"
echo "vdisk_mount: $n image(s), $fails failed"
[ "$fails" = 0 ] && [ "$n" -gt 0 ]
