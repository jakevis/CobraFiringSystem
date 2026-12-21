# AGENTS.md

Working instructions for an AI agent (or a person) picking this project up in
a fresh session. Read this first; it is meant to replace the long history.

## What this is

- **Bridge firmware** (`firmware/`): an ESP32-S3 that is USB host to a COBRA
  18R2 firing remote and exposes its status and control over WiFi (HTTP API,
  newline-delimited JSON) and Bluetooth LE (status only so far). ESP-IDF
  built through PlatformIO. Details: `firmware/README.md`.
- **Mac tools** (`tools/`): deploy, bench control, direct probing of the
  remote, BLE reader.
- **App** (`app/`): React Native + Expo, for iPhone, iPad and a web build.
  Details: `app/README.md`.
- **Protocol docs** (`docs/protocol/`): `verified.md` is what has been seen
  on real hardware; everything else there is unverified until listed in it.
  Script file format: `docs/script-format.md`.
- **Open work** lives in GitHub issues:
  https://github.com/jakevis/CobraFiringSystem/issues (not in TODO.md).

`reference/` and `captures/private/` are git-ignored private material
(decompiled vendor apps, manuals, raw captures). Never quote them in docs,
issues or commits, and never commit them.

## Safety model

Verified on remote firmware 6.1.9:

- The remote ignores the arm command (0x22) over USB, and each module also
  needs its key turned to ARM. So a person at the hardware always arms.
- Given that, the app may do everything else: settings, script control,
  firing.
- In TEST the remote accepts fire and play, but nothing fires.
- The bench HTTP control path is unauthenticated, for a trusted network.

Owner's standing preference: do not build throwaway security or safety
scaffolding for bench testing. Learn fast, then build the proper thing.
Pairing and authentication belong in the final phone control channel.

## Never do

- Send the remote reboot opcode **0x24** on its own, behind the hub or
  cabled straight. With no drive there, the remote can stay off USB until
  someone power-cycles it at its own power button: always behind the hub,
  and in two of three tries on the Y cable too (2026-12-05). The one safe
  way: `tools/drive.py start --reboot-remote`
  (`POST /api/drive/start?reboot_remote=1`), which sends 0x24 and switches
  the bridge into drive mode at once; the remote then loads `cobra.csv`
  and comes back by itself in about 30 s (verified three times, bridge
  cabled straight). That reload **replaces the remote's scripts** with the
  stored CSV, so check the stored CSV holds what the remote has (the app's
  Restart remote button refuses otherwise).
- Send unknown or random bytes to the remote.
- Send clear-scripts (**0x77**) unless the owner asks.
- Flash or probe the wrong serial port. The ESP32 is USB `303A:1001`, the
  remote is `2504:0300`, and the `/dev/cu.usbmodem*` names swap. Run
  `pio device list` every time.
- Commit signing keys (`firmware/keys/` is ignored), captures, or anything
  from `reference/`.

## Working at the bench

The bridge is reached as `cobra-bridge.local` (slow from macOS: 3-5 s per
lookup), or by its IP, which is in the `net` line of `/api/status` and much
faster. On its own soft-AP it is `192.168.4.1`.

```
python3 tools/deploy.py                 # build, sign, upload over WiFi, wait for verify (~1 min)
python3 tools/deploy.py --no-build      # upload the last build
python3 tools/deploy.py --status        # status summary (--json for raw lines)
python3 tools/deploy.py --restart       # clean restart
python3 tools/deploy.py --hard-restart  # full chip reset, like the RESET button
python3 tools/deploy.py --host <ip>     # skip the slow name lookup
python3 tools/bridge_ctl.py --help      # settings / fire / script / fired / refresh commands
python3 tools/bridge_ctl.py refresh     # each command prints a before/after diff
python3 tools/scenes.py --help          # scene library on the bridge (docs/scene-library.md)
python3 tools/scenes.py import answer.txt --add   # load an AI-made import (skills/README.md); --yes to write
```

- `tools/probe.py` talks to the remote directly over the Mac's USB. Only
  when the remote's cable is on the Mac, not on the hub.
- `tools/ble_status.py` reads status over BLE. Needs macOS Bluetooth
  permission; never yet run against the real radio.
- Every tool has `--selftest` (offline, never touches hardware).

Cable flashing is only needed if OTA is broken:

```
pio device list                          # find the 303A:1001 port
# hold BOOT, tap RESET, release BOOT
cd firmware && pio run -t upload --upload-port /dev/cu.usbmodemXXXX
# tap RESET to run it
```

Host tests and the rendered status page:

```
make -C firmware/test
make -C firmware/test page               # writes firmware/test/build/page.html
```

Build gotchas:

- After Kconfig changes: `touch firmware/CMakeLists.txt`.
- `firmware/sdkconfig.esp32s3` is generated and can hold stale values.
  Delete it to re-read `sdkconfig.defaults`.

### Hardware setup that works

- A self-powered USB-C hub: charger into the hub's charging port, the ESP32
  board on the hub's host ("PC") connector, the remote on a device port.
- The remote powers its own USB port only while booting.
- On any restart the bridge drops the link cleanly and holds the port off
  for 1.5 s; that is what makes the remote answer again.

### Status LED

Says whether the remote is on USB and answering. **It says nothing about
armed or safe state.**

| LED | Meaning |
|---|---|
| Blue, solid | Starting up |
| Red, slow blink | No remote on USB |
| Yellow, solid | USB open, no valid frame in the last 3 s |
| Green, solid | Remote answering, every module heard within 30 s |
| Green, short off-blink every 3 s | Remote answering, module table empty or a module not heard for 30 s |

## Protocol headlines

Detail and raw frames: `docs/protocol/verified.md`. The things learned the
hard way:

- Frame format with an 8-bit sum checksum; in multi-fragment messages the
  checksum is **chained** (fragment 2's = fragment 1's + its own bytes).
- Times are **hundredths** of a second. The vendor app says tenths; it is
  wrong, and wrong elsewhere too. Verify on hardware before trusting static
  analysis.
- The 0x30 heartbeat's module byte is not a flag (reads 1 or 2, changes by
  itself).
- Module list: refresh (0x63), wait several seconds, then walk (0x6C); keep a
  merge-by-id table and treat a missing module as "not heard yet".
- Continuity: bytes 6-8 of the module record, six cues each in the low bits,
  lowest first. Needs a real igniter; a wire short reads open.
- Battery level is relative to the module's voltage setting.
- The remote's own battery level read 9 right up to its batteries dying
  (lithium cells, which hold voltage until almost empty). If the remote
  vanishes from USB, suspect its batteries first.
- Reading a module's igniter setting at the module means pressing a button
  that changes it. Read it from the record (byte 13).
- 0x23 (remote channel) and 0x27 (module mode) work on 6.1.9; 0x80/0x81
  need remote firmware 7.2+.
- 0x67 fires when armed by hand; 0x22 (arm) is ignored.
- Start a script with play (0x68, control command `play_legacy`). 0x78 is a
  jump to a row: with row 0 it skipped the first event on 6.1.9. Stop is
  0x71.
- While a script runs the remote sends 0x46 progress frames about 10 times a
  second, also when it was started at the remote (the bridge then has no
  script number). While paused they continue with the elapsed time frozen.
- Fired cues: read each channel with 0x6B (1-byte channel on 6.1.9). The
  14-byte 0x42 reply has channel BE16 in bytes 4-5, fired cues in bytes 6-8
  and the last fired cue (one for the whole remote) in 9-11, six cues per
  byte. The 0x6D walk always returns empty on 6.1.9, and no frame announces
  a fire: poll. The remote records command fires in any mode, but presses
  on the remote only while it is armed; the record clears when it restarts.
- Scripts reach the remote only as a CSV on a USB drive at the remote's
  power-on (`docs/script-format.md`). The bridge can be that drive
  (`tools/drive.py`, verified on 6.1.9), but only cabled straight to the
  remote, not through the hub.

## App development

```
cd app
npm run mock-bridge     # fake bridge on port 8787
npm run web             # dev server on port 8090
npm test
npm run typecheck
npm run lint
npm run build:web
```

- `?bridge=host:port` on any URL selects the bridge, e.g.
  `http://localhost:8090/?bridge=localhost:8787`.
- In the Expo dev server, `/Status` collides with Metro's own status
  endpoint: open `/` instead.
- The iOS Simulator needs the owner to approve access in the desktop app.
- The real bridge sends CORS headers, so the web build works against it.

## Working with the owner at the bench

- He may not be near the hardware, or may be looking at a different device.
- When asking him to check something: instruction first, name the exact
  device in plain words, one thing to look at, one question.
- Ask before anything that needs his hands (power cycles, keys, cables,
  BOOT/RESET).

## Process

- Implementation is delegated to subagents on the Opus model, with a plain
  brief: goal, what is known, files to read, scope, rules.
- The coordinating session plans and reviews: look at real screens, run the
  thing. Passing tests alone is not a review.
- Keep coordinator turns few; long sessions are expensive. Prefer a fresh
  session per phase, relying on this file, `docs/` and GitHub issues.
- Commit and push only when the owner asks. Commits are SSH-signed and use
  the repo's configured git identity. Check a pushed commit with:

  ```
  gh api repos/jakevis/CobraFiringSystem/commits/<sha> --jq .commit.verification.verified
  ```

- Before every commit, scan the staged diff (`git diff --cached`) for device
  id bytes, personal paths, network names, IP addresses of home networks and
  keys. Public docs mask the remote's device id bytes as `xx`.
