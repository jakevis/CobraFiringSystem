# CobraFiringSystem

An unofficial bridge between a COBRA 18R2 firing remote and a phone. An
ESP32-S3 takes the place of the Android tablet that COBRA's Control Panel
app needs: it is USB host to the remote and exposes its status and controls
over WiFi (and status over Bluetooth LE). An iPhone/iPad app (with a web
build) drives it.

Not affiliated with or endorsed by COBRA Firing Systems. This is pyrotechnic
firing equipment; read the safety model below before using any of it.

```
18R2 remote  <--USB-->  ESP32-S3 bridge  <--WiFi (HTTP) / BLE-->  phone app or Mac tools
```

## What works on real hardware

Tested against an 18R2 on remote firmware 6.1.9, with a 36M and an 18M
module. Details and raw frames: [docs/protocol/verified.md](docs/protocol/verified.md).

- The bridge runs on an ESP32-S3 Super Mini (HW-747), with the remote on a
  self-powered USB-C hub. It holds the status conversation by itself: remote
  mode, channel and battery; the module list with battery, signal, key
  state, igniter type, voltage and per-cue continuity.
- Over WiFi (its own access point, or joined to a LAN as
  `cobra-bridge.local`): a status page and an HTTP API that returns
  newline-delimited JSON, plus a control endpoint.
- Control through the bridge: module igniter type and voltage, remote
  channel, module refresh, fire a cue, script play and stop. Firing was
  confirmed with a live igniter, with the remote and module armed by hand.
- Scripts stored on the remote are read back with their events; the remote's
  script progress frames are shown while a script runs.
- Signed over-the-air firmware updates with automatic rollback.
- A status LED for the USB link to the remote.

Not yet confirmed on hardware: pause, resume, step and jump during a script;
a script played while armed; the fired-cue record after a real fire; the
Bluetooth LE status link against the real radio (built and unit-tested
only). Scripts can only be loaded onto the remote as a CSV on a USB drive
at its power-on ([docs/script-format.md](docs/script-format.md)).

## Safety model

- **Arming is always a person at the hardware.** The remote ignores the arm
  command over USB, and each module also needs its key turned to ARM.
  Nothing fires unless someone has pressed ARM on the remote and keyed the
  module.
- Given that, the app and tools may do everything else: settings, script
  control and firing. The bridge only sends messages from a fixed table, each
  with an exact length and value checks.
- In TEST the remote accepts fire and play commands and shows them, but
  nothing fires.
- The app fires only after a deliberate press-and-hold, sends each fire
  command once, and never resends it. STOP is always available.
- The bridge's HTTP control path has **no authentication**. Use it only on a
  trusted network. Pairing and authentication belong in the final phone
  control channel.
- Some remote messages are dangerous to send (after the reboot opcode the
  remote was off USB until someone handled it). The list is in
  [AGENTS.md](AGENTS.md) under "Never do".

## Repository layout

```
firmware/        ESP32-S3 bridge firmware (ESP-IDF via PlatformIO), host unit tests
app/             iPhone/iPad app and web build (React Native + Expo), mock bridge
tools/           Mac tools: deploy, bench control, direct probing, capture, BLE reader
docs/protocol/   18R2 serial protocol; verified.md is what has been seen on hardware
docs/            script CSV format, original investigation plan
examples/        example library, script CSV, import fixtures
skills/          AI assistant skill for making library imports
AGENTS.md        working notes and rules for anyone picking the project up
```

## Bridge: build and deploy

Needs PlatformIO. Full details (wiring, WiFi setup, HTTP API, control
messages, BLE, signing): [firmware/README.md](firmware/README.md).

```
cd firmware
pio run                                  # build
make -C test                             # host unit tests (any C compiler)
```

The first load is over the board's USB-C port: hold BOOT, tap RESET, release
BOOT, then `pio run -t upload --upload-port /dev/cu.usbmodemXXXX` (check the
port with `pio device list`; the remote also shows up as a
`/dev/cu.usbmodem*`). After that, updates go over WiFi:

```
python3 tools/deploy.py                  # build, sign, upload, wait until verified
python3 tools/deploy.py --status         # status summary
```

Updates must be signed with an ECDSA P-256 key in `firmware/keys/`, which
is not in git; the build explains how to make one. The bridge also has its
own access point, `cobra-bridge-XXXX` at `192.168.4.1`, where it can be
told to join a LAN.

## Tools

All in `tools/`, Python 3. Each has `--help` and `--selftest` (offline,
never touches hardware).

| Tool | What it does |
|---|---|
| `deploy.py` | Build and push signed firmware over WiFi; status, restart |
| `bridge_ctl.py` | Send one control message through the bridge, with a before/after diff |
| `probe.py` | Talk to the remote directly over the Mac's USB (read-only unless `--set`) |
| `capture.py` | Passive, timestamped capture of the remote's serial link |
| `ble_status.py` | Read the bridge's status over Bluetooth LE (needs `bleak`) |
| `scenes.py` | The scene library on the bridge: stock, modules, inventory, scenes, shows; imports, CSV for a show |

AI import: `skills/cobra-library` is a skill that teaches an AI assistant
(Claude, ChatGPT and others) to turn an order sheet, wiring plan or show
idea into a block to paste into the app. Install notes: [skills/README.md](skills/README.md).

## App

React Native + Expo, for iPhone and iPad, plus a web build. It shows the
remote's mode, modules and continuity, and has Fire and Scripts screens.
Details, screens and the mock bridge: [app/README.md](app/README.md).

```
cd app
npm install
npm run mock-bridge                      # fake bridge on port 8787, no hardware needed
npm run web                              # dev server on port 8090
```

Then open `http://localhost:8090/?bridge=localhost:8787`. Against the real
bridge, set the address to `cobra-bridge.local` or its IP. `npm test`,
`npm run typecheck` and `npm run lint` run the checks.

## Open work

Tracked in GitHub issues: https://github.com/jakevis/CobraFiringSystem/issues
