#!/usr/bin/env bash
# Build a signed Release archive of the app and export an App Store Connect
# IPA; with --upload, also upload that archive to App Store Connect for
# TestFlight.
#
#   scripts/testflight.sh                     # archive + export IPA (no upload)
#   scripts/testflight.sh --build-number 7    # set CFBundleVersion explicitly
#   scripts/testflight.sh --upload            # archive + export + upload
#   scripts/testflight.sh --upload-only       # upload the last archive again
#
# The team id comes from APPLE_TEAM_ID in the environment or in app/.env.local
# (git-ignored). Signing is Xcode automatic signing. With an App Store Connect
# API key it runs unattended (no Apple account in Xcode needed): put asc.env
# (ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH) and the AuthKey_<id>.p8 file in
# ASC_CREDS_DIR (default ~/.wooftracks/ios-credentials). Without that file the
# Apple account signed in to Xcode (Xcode > Settings > Accounts) is used.
# Optional KEYCHAIN_PASSWORD unlocks the login keychain for headless runs.
# Output and xcodebuild logs go to ios/build/testflight/ (ios/ is git-ignored).
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"
export LANG=en_US.UTF-8

BUILD_NUMBER=""
UPLOAD=0
UPLOAD_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --build-number) BUILD_NUMBER="${2:?--build-number needs a value}"; shift 2 ;;
    --upload) UPLOAD=1; shift ;;
    --upload-only) UPLOAD=1; UPLOAD_ONLY=1; shift ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

if [ -z "${APPLE_TEAM_ID:-}" ] && [ -f .env.local ]; then
  APPLE_TEAM_ID="$(sed -n 's/^APPLE_TEAM_ID=//p' .env.local | tr -d '[:space:]"' | head -n1)"
fi
if ! [[ "${APPLE_TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ ]]; then
  echo "Set APPLE_TEAM_ID (10 characters) in the environment or in app/.env.local." >&2
  exit 2
fi
export APPLE_TEAM_ID

# App Store Connect API key, if there is one. AUTH stays empty otherwise and
# xcodebuild falls back to the account signed in to Xcode.
ASC_CREDS_DIR="${ASC_CREDS_DIR:-$HOME/.wooftracks/ios-credentials}"
AUTH=()
ASC_KEY_ID="" ASC_ISSUER_ID="" ASC_KEY_PATH=""
if [ -f "$ASC_CREDS_DIR/asc.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ASC_CREDS_DIR/asc.env"
  set +a
  [ -n "$ASC_KEY_ID" ] || { echo "ASC_KEY_ID missing from $ASC_CREDS_DIR/asc.env" >&2; exit 2; }
  [ -n "$ASC_ISSUER_ID" ] || { echo "ASC_ISSUER_ID missing from $ASC_CREDS_DIR/asc.env" >&2; exit 2; }
  ASC_KEY_PATH="${ASC_KEY_PATH:-AuthKey_$ASC_KEY_ID.p8}"
  case "$ASC_KEY_PATH" in /*) ;; *) ASC_KEY_PATH="$ASC_CREDS_DIR/$ASC_KEY_PATH" ;; esac
  [ -f "$ASC_KEY_PATH" ] || { echo "API key file named in $ASC_CREDS_DIR/asc.env not found." >&2; exit 2; }
  AUTH=(-authenticationKeyPath "$ASC_KEY_PATH"
        -authenticationKeyID "$ASC_KEY_ID"
        -authenticationKeyIssuerID "$ASC_ISSUER_ID")
  echo "Signing with the App Store Connect API key from $ASC_CREDS_DIR"
else
  echo "No $ASC_CREDS_DIR/asc.env; signing with the Apple account in Xcode"
fi

OUT="ios/build/testflight"
ARCHIVE="$OUT/CobraBridge.xcarchive"
WORKSPACE="ios/CobraBridge.xcworkspace"
PLIST="ios/CobraBridge/Info.plist"

# Runs a command with its output in a log file. xcodebuild prints the team id,
# key id, issuer id and key path on its command line; they stay in the
# (git-ignored) log and are masked in anything shown on screen.
run_logged() {
  local log="$1"; shift
  if "$@" >"$log" 2>&1; then
    return 0
  fi
  echo "error: step failed; last lines of $APP_DIR/$log (identifiers masked):" >&2
  tail -40 "$log" | mask >&2
  exit 1
}
mask() {
  local args=() v
  for v in "$ASC_KEY_PATH" "$ASC_ISSUER_ID" "$ASC_KEY_ID" "$APPLE_TEAM_ID"; do
    [ -n "$v" ] && args+=(-e "s|$v|<redacted>|g")
  done
  sed "${args[@]}"
}

# Keychain (headless runs only).
if [ -n "${KEYCHAIN_PASSWORD:-}" ]; then
  KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
  security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
  # Lets codesign use the signing key without the "allow access?" prompt.
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KEYCHAIN_PASSWORD" "$KEYCHAIN" >/dev/null
  echo "==> login keychain unlocked"
fi

export_options() { # $1 = export | upload
  cat > "$OUT/ExportOptions-$1.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$1</string>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
EOF
  echo "$OUT/ExportOptions-$1.plist"
}

if [ "$UPLOAD_ONLY" -eq 0 ]; then
  # Bring ios/ in step with app.json and package.json (also writes the team
  # into the project through plugins/withLocalAppleTeam.js and runs pod install).
  npx expo prebuild --platform ios

  # Build numbers must go up for every upload of the same version. Default:
  # UTC date and time, e.g. 202612050314.
  [ -n "$BUILD_NUMBER" ] || BUILD_NUMBER="$(date -u +%Y%m%d%H%M)"
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD_NUMBER" "$PLIST"
  VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$PLIST")"
  echo "Version $VERSION, build $BUILD_NUMBER"

  rm -rf "$OUT"
  mkdir -p "$OUT"

  # A headless session (SSH, launchd) may not see the login keychain, so the
  # development key Xcode signs the archive with is out of reach ("its private
  # key is not installed in your keychain"). With an API key the archive can
  # then be built unsigned: the export signs everything with a cloud-managed
  # distribution certificate, which needs no local key. An unsigned archive
  # carries no entitlements, so this is refused once the app has any.
  SIGNING=(CODE_SIGN_STYLE=Automatic)
  if [ ${#AUTH[@]} -gt 0 ] && ! security find-identity -v -p codesigning | grep -q 'Apple \(Development\|Distribution\)'; then
    ENTITLEMENTS="ios/CobraBridge/CobraBridge.entitlements"
    if [ -f "$ENTITLEMENTS" ] && [ "$(plutil -convert json -o - "$ENTITLEMENTS")" != "{}" ]; then
      echo "No signing identity in this session's keychains, and the app has entitlements," >&2
      echo "so it cannot be archived unsigned. Run from a logged-in session or set KEYCHAIN_PASSWORD." >&2
      exit 1
    fi
    echo "No signing identity in this session's keychains: archiving unsigned; the export signs it."
    SIGNING=(CODE_SIGNING_ALLOWED=NO)
  fi

  echo "Archiving (Release); log: $APP_DIR/$OUT/archive.log"
  run_logged "$OUT/archive.log" xcodebuild archive \
    -workspace "$WORKSPACE" -scheme CobraBridge -configuration Release \
    -destination 'generic/platform=iOS' \
    -archivePath "$ARCHIVE" \
    -derivedDataPath ios/build/release \
    DEVELOPMENT_TEAM="$APPLE_TEAM_ID" "${SIGNING[@]}" \
    -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"}

  # xcodebuild copies the archive with the first rsync on PATH; a Homebrew
  # rsync rejects the flags it passes ("Copy failed"). Pin Apple's tools.
  echo "Exporting IPA; log: $APP_DIR/$OUT/export.log"
  PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH" run_logged "$OUT/export.log" xcodebuild -exportArchive \
    -archivePath "$ARCHIVE" \
    -exportOptionsPlist "$(export_options export)" \
    -exportPath "$OUT/export" \
    -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"}
  echo "IPA: $APP_DIR/$OUT/export/"
fi

if [ "$UPLOAD" -eq 1 ]; then
  [ -d "$ARCHIVE" ] || { echo "No archive at $ARCHIVE; run without --upload-only first." >&2; exit 1; }
  mkdir -p "$OUT/upload"
  echo "Uploading; log: $APP_DIR/$OUT/upload.log"
  PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH" run_logged "$OUT/upload.log" xcodebuild -exportArchive \
    -archivePath "$ARCHIVE" \
    -exportOptionsPlist "$(export_options upload)" \
    -exportPath "$OUT/upload" \
    -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"}
  echo "Uploaded. The build appears in App Store Connect > TestFlight after processing."
fi
