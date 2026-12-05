#!/usr/bin/env bash
# Build the app for this Mac (Apple silicon) as "Designed for iPad": the iOS
# app, Release configuration with the JavaScript bundle compiled in, so it
# runs without Metro. Signed with the team's Apple Development certificate
# (Xcode automatic signing; the first build registers this Mac as a
# development device).
#
#   scripts/mac.sh            # prebuild, build, then open the app
#   scripts/mac.sh --no-open  # build only
#   scripts/mac.sh --open     # open the last build, no rebuild
#
# The team id comes from APPLE_TEAM_ID in the environment or in app/.env.local
# (git-ignored). The app ends up in
# ios/build/mac/Build/Products/Release-iphoneos/CobraBridge.app; the
# xcodebuild log (which contains the team id) in ios/build/mac/build.log.
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"
export LANG=en_US.UTF-8

OPEN=1
BUILD=1
while [ $# -gt 0 ]; do
  case "$1" in
    --no-open) OPEN=0; shift ;;
    --open) BUILD=0; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

OUT="ios/build/mac"
APP="$OUT/Build/Products/Release-iphoneos/CobraBridge.app"

if [ "$BUILD" -eq 1 ]; then
  if [ -z "${APPLE_TEAM_ID:-}" ] && [ -f .env.local ]; then
    APPLE_TEAM_ID="$(sed -n 's/^APPLE_TEAM_ID=//p' .env.local | tr -d '[:space:]"' | head -n1)"
  fi
  if ! [[ "${APPLE_TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ ]]; then
    echo "Set APPLE_TEAM_ID (10 characters) in the environment or in app/.env.local." >&2
    exit 2
  fi
  export APPLE_TEAM_ID

  # Bring ios/ in step with app.json and package.json.
  npx expo prebuild --platform ios

  mkdir -p "$OUT"
  LOG="$OUT/build.log"
  echo "Building (Release, Designed for iPad on this Mac); log: $APP_DIR/$LOG"
  if ! xcodebuild build \
      -workspace ios/CobraBridge.xcworkspace -scheme CobraBridge -configuration Release \
      -destination 'platform=macOS,arch=arm64,variant=Designed for iPad' \
      -derivedDataPath "$OUT" \
      DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic \
      -allowProvisioningUpdates -allowProvisioningDeviceRegistration >"$LOG" 2>&1; then
    echo "error: build failed; last lines of $APP_DIR/$LOG (team id masked):" >&2
    tail -40 "$LOG" | sed "s|$APPLE_TEAM_ID|<redacted>|g" >&2
    exit 1
  fi
  echo "App: $APP_DIR/$APP"
fi

[ -d "$APP" ] || { echo "No build at $APP; run without --open first." >&2; exit 1; }
if [ "$OPEN" -eq 1 ]; then
  # macOS will not open an iphoneos bundle directly ("incorrect executable
  # format"). It runs one inside the wrapper layout it uses for iOS apps from
  # the App Store: Outer.app/Wrapper/<app>.app plus a WrappedBundle symlink.
  WRAPPED="$OUT/Wrapped/CobraBridge.app"
  pkill -f "Wrapper/CobraBridge.app/CobraBridge" 2>/dev/null || true
  rm -rf "$OUT/Wrapped"
  mkdir -p "$WRAPPED/Wrapper"
  cp -R "$APP" "$WRAPPED/Wrapper/"
  ln -s Wrapper/CobraBridge.app "$WRAPPED/WrappedBundle"
  open "$WRAPPED"
  echo "Opened $APP_DIR/$WRAPPED"
fi
