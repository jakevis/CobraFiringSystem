#!/bin/sh
# Package each skill for upload: dist/<skill>.zip with the skill's folder at the top of the zip
# (Claude looks for <skill>/SKILL.md inside the archive).
set -eu
cd "$(dirname "$0")/.."
mkdir -p dist
for dir in skills/*/; do
    name=$(basename "$dir")
    [ -f "skills/$name/SKILL.md" ] || continue
    rm -f "dist/$name.zip"
    (cd skills && zip -qr -X "../dist/$name.zip" "$name" -x '*/__pycache__/*' '*.pyc' '*/.DS_Store')
    echo "dist/$name.zip"
done
