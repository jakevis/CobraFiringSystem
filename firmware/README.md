# Bridge firmware

ESP32-S3 firmware that acts as USB host to a COBRA 18R2 remote, holds the
status conversation described in
[../docs/protocol/verified.md](../docs/protocol/verified.md), and exposes the
status and the remote's controls over WiFi (HTTP) and status over Bluetooth
LE. The phone app is in [../app/](../app/README.md).

What it does:

- USB host to the 18R2 (CDC-ACM, VID 0x2504 PID 0x0300).
- Read-only session: acknowledge change notices, request device info and
  status (with pingback), keep a module table (see "Module list" below).
- One status page on a WiFi soft-AP. Logs on the UART pads.
- The same status, read-only, over Bluetooth LE (see "Bluetooth LE
  interface"), read on a Mac with `tools/ble_status.py`.
- Optionally joins the home WiFi as well (see "WiFi setup"): status page and
  a read-only JSON API on `http://cobra-bridge.local/` (see "HTTP API").
- Signed over-the-air updates with rollback (see "Over-the-air updates"),
  pushed from a Mac with `tools/deploy.py`.
- Bench control over HTTP, driven from a Mac with `tools/bridge_ctl.py`:
  `POST /api/control/send` sends settings messages (Kconfig
  `BRIDGE_CONTROL_SETTINGS`), **firing and script-control** messages (fire
  cues, play, pause, step, ...; Kconfig `BRIDGE_CONTROL_FIRING`), two
  maintenance messages (reboot remote, clear all scripts; Kconfig
  `BRIDGE_CONTROL_MAINT`) and reads (module refresh, fired cues, scripts).
  All on by default. **Unauthenticated, trusted network and bench only;
  messages go straight to the remote.** The remote cannot be armed over USB:
  a person at the remote always arms it (see "Control").
- Fired cues (0x42) and the scripts stored on the remote (0x44/0x65/0x50)
  are read and shown (status page, `/api/status`, `/api/scripts`).
- **Drive mode** (see "Drive mode"): on request the bridge restarts as a USB
  drive holding one file, `cobra.csv`, uploaded over WiFi, so the remote can
  load a script from it at power-on. Driven with `tools/drive.py`. Verified
  with the 18R2 on firmware 6.1.9, cabled straight to it (not through the
  hub).
- **Scene library** (see "Scene library"): one JSON document with scenes,
  shows, planned modules and the cue inventory, stored on the bridge and
  shared by the phone app and `tools/scenes.py`.

**Status: runs on hardware.** On an ESP32-S3 Super Mini (HW-747) with the
remote on a self-powered USB-C hub, against an 18R2 on remote firmware
6.1.9: the status session, module list and continuity, settings, firing
(armed by hand), script play and stop, script read-back, WiFi, the HTTP API
and signed OTA updates have all been used. What was seen is in
[../docs/protocol/verified.md](../docs/protocol/verified.md), including what
is not yet tested (pause, resume, step and jump during a script, among
others). The Bluetooth LE link is built and unit-tested but has not yet been
run against the real radio. Host unit tests: `make -C test`.

## What it can send

Thirty-five messages, fixed at compile time in
`components/cobra_proto/cobra_proto.c` (`POLICY[]`), in four classes, each
with an exact payload length and value checks. The read class, which the
status session sends by itself:

| Opcode | Payload | Meaning |
|---|---|---|
| 0x31 | 3 bytes, each 0 or 1 | acknowledge change notice (see "Acknowledging" below) |
| 0x60 | none | status pingback (after each 0x41) |
| 0x61 | none | request device info |
| 0x63 | none | request module refresh (at connect, every 30 s, and on request) |
| 0x66 | none | request device status |
| 0x6C | 2 bytes (module id) | request module data |
| 0x48 | script id (0xFF = first) | request the next script header (0x44 reply) |
| 0x49 | script id, event index BE16 (0xFFFF = first) | request the next pyro event (0x65 reply) |
| 0x50 | script id, group number | request a group name (0x50 reply) |
| 0x6B | channel 0-199: 1 byte below remote firmware 7.0 (verified on 6.1.9), BE16 from 7.0 (assumed) | request the fired cues of one channel (0x42 reply) |
| 0x6D | channel (0xFF = first) | request the next channel's fired cues (0x42 reply; always the empty end marker on 6.1.9) |

The settings class, sent only on request through "Control" below,
and only in a build with `BRIDGE_CONTROL_SETTINGS` (payloads for remote
firmware 6.1.9, same ranges as `tools/probe.py`):

| Opcode | Payload | Meaning |
|---|---|---|
| 0x81 | module address BE16 (0-0xFFFD), enabled 0/1 | flash a module's cue LEDs (identify); remote firmware 7.2+ |
| 0x23 | channel BE16, 0-199 | set the remote's radio channel |
| 0x80 | module address BE16, channel BE16 0-199, bank 0-4 | move a module (bank) to a channel; remote firmware 7.2+ |
| 0x27 | module address BE16, mode 0-4 or 8-12 (voltage code, +8 e-match) | module output type and voltage |
| 0x28 | group, script 0-254, flag 0/1 | disable a group of a script (`28 01 00 01 2A`) |
| 0x29 | script 0-254, source 0, 1-18, 23 or 29 | script deadman source (`29 00 03 2C`) |
| 0x2A | script 0-254, source 0-2 | script timecode source (`2A 00 01 2B`) |
| 0x32 | module address BE16 (0-0xFFFD), flag 0/1 | disable a module (`32 00 12 01 45`) |

The firing class, sent only on request through "Control" below, and only in
a build with `BRIDGE_CONTROL_FIRING` (firmware 6.x forms, host-to-remote.md
sections 6 and 7). Bench testing only:

| Opcode | Payload | Meaning |
|---|---|---|
| 0x21 | none | set TEST mode (`21 21`) |
| 0x22 | none | set ARM/FIRE mode (`22 22`); the remote ignores it over USB |
| 0x67 | channel BE16 0-199, cue mask c0 c1 c2 (24-bit little-endian, cue n = bit n-1, cues 1-18, at least one) | fire cues (`67 00 05 01 00 02 6F` = channel 5, cues 1 and 18) |
| 0x71 | none | stop (`71 71`) |
| 0x25 | 0/1 | fire disable on (`25 01 26`) / off (`25 00 25`) |
| 0x78 | script 0-254, paused 0/1, row BE16, event type 0 | play from a row (`78 01 00 00 00 00 79`) |
| 0x68 | script 0-254, paused 0/1 | play, older form (`68 00 00 68`) |
| 0x69 | none | pause (`69 69`) |
| 0x70 | none | resume (`70 70`) |
| 0x64 | none | step (`64 64`) |
| 0x72 | time BE32 | jump to time (`72 00 00 02 58 CC`; unit not verified) |
| 0x73 | row BE16, 0, script 0-254 | jump to event, firmware 6.1 form (`73 00 03 00 00 76`) |
| 0x74 / 0x75 | none | alternate event 1 / 2 |

The maintenance class, sent only on request, only in a build with
`BRIDGE_CONTROL_MAINT`:

| Opcode | Payload | Meaning |
|---|---|---|
| 0x24 | none | reboot the remote (`24 24`) |
| 0x77 | none | clear all scripts on the remote (`77 77`) |

0x80 and 0x81 are also refused below remote firmware 7.2.0 (COBRA's app
hides them there): `firmware_too_old`, "needs remote firmware 7.2 or later".
Every other opcode is refused, among them 0x26, 0x2B, 0x2C (script upload and
settings), 0x46, 0x62, 0x65, 0x6A, 0x6E, 0x6F, 0x51 and 0x79. (Older docs list
0x46 as a host-side "script ping"; the remote also sends 0x46 by itself as
script progress, see "Script progress" below. The bridge never sends it.)

### Acknowledging

The bytes of the 0x30 heartbeat are not plain 0/1 flags: the module byte reads
0, 1 or 2 and changes by itself, and the device byte has been seen as 1 with
module 2. Acks have only ever been sent with 0/1 values, so the bridge sends 1
for a byte that is exactly 1 and 0 for anything else, and sends no ack at all
when no byte is exactly 1 (`cobra_ack_payload()`): `00 01 00` gives
`31 00 01 00`, `01 02 00` gives `31 01 00 00`, `00 02 00` gives nothing.

`cobra_build_tx_auth()` is the only way to build an outbound frame and
refuses anything else (wrong opcode, wrong length, a field out of range).
A settings opcode is refused unless the caller passes
`COBRA_TX_AUTH_SETTINGS`, a firing opcode unless it passes
`COBRA_TX_AUTH_FIRING` (neither flag unlocks the other class);
`cobra_build_tx()`, which the status session uses, passes neither. In a
build without `BRIDGE_CONTROL_SETTINGS` (`BRIDGE_CONTROL_FIRING`) that
class is refused whatever the caller passes.
`bridge_transmit()` in `main/usb_bridge.c` is the only function that writes
to the USB device; a refusal is logged on the UART, counted and shown on the
page. The status page cannot trigger a transmission. The Bluetooth LE link is
read-only: it reads the shared state and never calls into the USB transmit
path. Widening the table is a deliberate code change, per the project README.

## Module list

Bench tests (verified.md, "Continuity and module list behaviour") showed a
plain walk with 0x6C cannot be trusted to list every module: without a
refresh it returns a rotating queue with no start/end markers that can start
anywhere and skip a module; after a refresh (`63 63`) it returns a clean
`FFFE` ... `FFFF` list, but only of modules that have reported again since.

So the module table is a **merge-by-id store**, not "the latest walk"
(`cobra_module_table_t` and `cobra_walk_t` in `components/cobra_proto`,
host-tested):

- Each entry keeps the latest record for its id and when it was heard. A walk
  only updates the entries it returned; the `FFFE`/`FFFF` markers are never
  stored.
- A walk sends 0x6C `FFFF`, then each returned id back. It ends on the `FFFF`
  marker, on an id already returned in the same walk, on no reply within
  1.5 s, or after 42 replies.
- **On connect:** device info, status, refresh (0x63), wait
  `BRIDGE_REFRESH_WAIT_MS` (default 5 s), walk.
- **After that:** a walk (no refresh) whenever a heartbeat arrives with a
  non-zero module byte, at most every `BRIDGE_WALK_MIN_INTERVAL_MS` (default
  5 s).
- **Every 30 s** (`BRIDGE_PERIODIC_REFRESH_S`, 0 = never): refresh, wait,
  walk, so modules that do not change are heard again and do not show as
  stale. Skipped while a control request is being sent or its follow-up
  reads are pending.
- An entry not heard for 30 s (`COBRA_MODULE_STALE_MS`) is shown dimmed as
  "not heard for N s", with its last values; after 5 minutes
  (`COBRA_MODULE_DROP_MS`) it is removed. The table is cleared whenever the
  USB device is opened or closed (unplug, replug, watchdog re-open).

The three timings are in `pio run -t menuconfig` -> Cobra bridge.

## Layout

```
firmware/
  platformio.ini            PlatformIO project (ESP-IDF framework, env esp32s3)
  CMakeLists.txt            ESP-IDF project file
  sdkconfig.defaults        flash size, UART console, partition table, app rollback
  partitions.csv            two 1984 KB OTA app slots, otadata, 64 KB NVS (4 MB flash)
  dependencies.lock         pinned managed components (tracked)
  keys/                     OTA signing key (git-ignored, see "Over-the-air updates")
  scripts/git_ceiling.py    build workaround, see "Build" below
  scripts/ota_build.py      build version, OTA public key header, signs firmware.bin
  scripts/ota_sign.py       ECDSA P-256 signing / checking (also usable by hand)
  components/cobra_proto/   protocol core: plain C, no ESP-IDF dependency
  main/
    main.c                  start-up, 30 s summary line on the UART
    usb_bridge.c            USB host, CDC-ACM, session, watchdog
    bridge_state.c/.h       shared state for the page (mutex)
    page.c/.h               the status page and the WiFi page, CSS and script inline (host-buildable)
    status_led_logic.c/.h   status LED meanings: state -> colour (host-buildable)
    status_led.c/.h         status LED task and WS2812 driver (RMT)
    web.c                   WiFi (soft-AP + station), HTTP server and its URIs
    wifi_sta.c/.h           home network: saved credentials, reconnect, network scan, mDNS
    net_api.c/.h            WiFi form, soft-AP check, scan list, WiFi page JSON, API lines (host-buildable)
    ota.c/.h                POST /api/ota, GET /api/version, rollback guard
    ota_verify.c/.h         ECDSA P-256 check (mbedtls, host-buildable)
    version.c/.h            per-build version string (main/generated/, git-ignored)
    ble_json.c/.h           BLE status lines (JSON), chunking, command parser (host-buildable)
    ble_link.c/.h           BLE peripheral (NimBLE): advertising, GATT service, status task
    drive.c/.h              drive mode: CSV store, USB drive, its API
    drive_logic.c/.h, vdisk.c/.h   drive-mode options, CSV checks, the FAT disk (host-buildable)
    library.c/.h            the scene library: storage and /api/library
    library_logic.c/.h      its JSON check, If-Match, copy choice (host-buildable)
    Kconfig.projbuild       soft-AP password override, hostname, module list timings, LED pin/order
  test/
    test_cobra_proto.c      host unit tests (frames from verified.md)
    test_status_led.c       host unit tests for the status LED states and blinking
    test_ble_json.c         host unit tests for the BLE lines, chunking and commands
    test_net_api.c          host unit tests for the WiFi form, soft-AP check, scan list, WiFi page JSON, API lines
    test_ota_verify.c       the firmware's ECDSA check against ESP-IDF's mbedtls, on the host
    test_vdisk.c            host unit tests for drive mode's disk and options
    test_library.c          host unit tests for the scene library's JSON check and copies
    render_page.c           renders the status and WiFi pages on the host for review
    Makefile
```

## Build

Versions used: PlatformIO Core 6.1.19, platform `espressif32@6.12.0`, ESP-IDF
5.5.0, managed components `espressif/usb_host_cdc_acm` 2.4.1 (the USB Host
Library itself is part of ESP-IDF 5.5) and `espressif/led_strip` 3.1.1.

```
cd firmware
pio run                     # or ~/.platformio/penv/bin/pio run
```

The first build downloads the ESP-IDF framework and toolchain (a few hundred
MB). Output: `.pio/build/esp32s3/firmware.bin`.

`scripts/git_ceiling.py` stops `git` from searching above PlatformIO's folder
while ESP-IDF's CMake works out its own version. Without it the build fails
with a `grabRef.cmake ... head-ref` error on machines where a parent folder
(such as the home folder) is a git repository with no commits.

Host tests (any C compiler, no ESP-IDF):

```
make -C test                # protocol core: framing, decoders, transmit policy,
                            # module table merge/ageing, walk end rules, ack rule;
                            # status LED states and blink timing; BLE JSON lines
                            # (valid JSON, < 512 bytes with 40 modules), chunking
                            # at MTU 23 and 185, command parsing; WiFi form rules,
                            # soft-AP-only check, API lines; ECDSA check (builds
                            # ESP-IDF's mbedtls from ~/.platformio, skipped if absent)
make -C test page           # writes test/build/page.html from the verified session,
                            # and wifi.html / wifi_lan.html (the WiFi settings page)
```

### Flash size, PSRAM

The exact module on the board is not known. The build assumes **4 MB flash and
no PSRAM** (nothing here uses PSRAM). The boot log prints the flash size the
chip reports. For a bigger flash, change `board_upload.flash_size` and
`board_upload.maximum_size` in `platformio.ini` and
`CONFIG_ESPTOOLPY_FLASHSIZE_4MB` in `sdkconfig.defaults`, then delete
`sdkconfig.esp32s3` and rebuild.

### Soft-AP password

The SSID is `cobra-bridge-XXXX` (last two bytes of the AP MAC address). The
WPA2 password is derived per device from the factory MAC and printed on the
UART at boot:

```
I (...) web: WiFi soft-AP up: SSID "cobra-bridge-XXXX", password "xxxxxxxxxxxx"
```

Note: the derivation is in this public repository and the MAC is close to the
broadcast BSSID, so anyone who reads the code can work the password out. It
keeps casual passers-by off a read-only page and nothing more. To set your
own (8-63 characters):

```
pio run -t menuconfig       # Cobra bridge -> Soft-AP WPA2 password override
```

This lands in `sdkconfig.esp32s3`, which is git-ignored.

## First flash (over the USB-C port)

Before this firmware runs, the USB-C port is the S3's own USB device port, so
the ROM bootloader can be reached through it.

1. Unplug the 18R2 from the computer, so the only new serial port is the
   board's (both show up as `/dev/cu.usbmodem*` on a Mac).
2. Plug the board into the computer with a USB-C data cable.
3. Enter download mode: hold **BOOT** (GPIO0), press and release **RESET**,
   then release BOOT. (If the board has no reset button, hold BOOT while
   plugging the cable in.) A new `/dev/cu.usbmodem*` port appears.
4. `pio run -t upload --upload-port /dev/cu.usbmodemXXXX`
5. Press RESET (or replug) to run it.

Once this firmware is running, the USB-C port is a **host** port and the board
no longer shows up on a computer. To flash again, use the same BOOT/RESET
sequence (the ROM bootloader runs before the firmware and still answers on
USB), or a USB-serial adapter on TX/RX with GPIO0 held low at reset.
After that, updates go over WiFi: see "Over-the-air updates".

**Moving from the single-app layout to OTA** (once): the partition table and
the bootloader change, so this must be a full cable flash, as above:

```
pio run -t upload --upload-port /dev/cu.usbmodemXXXX
```

That writes the bootloader, the new partition table, an empty `otadata` and
the app into `ota_0`. No erase is needed: the old app area becomes `ota_0`,
`otadata` is written blank, and NVS moved to the end of flash, where the
firmware formats it on first boot if it holds anything else. (The old NVS
area, 0x9000-0xD000, is simply unused; `pio run -t erase` before the upload
is harmless if you want a clean slate. The only thing NVS held was PHY
calibration data, which is rebuilt.)

## Logs (UART)

Logs go to UART0 at 115200 8N1. On ESP32-S3, UART0 defaults to GPIO43 (TX)
and GPIO44 (RX); the board's pads labelled TX and RX are expected to be those,
but check against your board before relying on it. Use a **3.3 V** USB-serial
adapter: adapter RX to board TX, adapter GND to board GND (adapter TX to
board RX only if you want to send to it; nothing reads it). Then:

```
pio device monitor -p /dev/cu.<adapter> -b 115200
```

## WiFi setup

The soft-AP (`cobra-bridge-XXXX`, 192.168.4.1) is always on. The bridge can
also join a home network as a station at the same time (APSTA mode):

1. Join `cobra-bridge-XXXX` and open `http://192.168.4.1/wifi` ("WiFi" at
   the top of every page).
2. The page scans for networks when it opens (or with "Scan again") and lists
   them strongest first, with open/secured and the signal in words. Tap one to
   fill in its name; for a hidden network type the name instead. Networks the
   bridge cannot join (WEP, WPA1-only, Enterprise) are listed greyed out.
   Enter the password ("Show" reveals it; 8-63 characters, or the 64-digit hex
   key; an open network needs none) and press "Save and connect".
3. The card at the top follows the connection by itself (it polls
   `GET /wifi/state` every 1-3 s): connecting, joined and getting an address,
   then connected with the bridge's address on that network and the links
   `http://cobra-bridge.local/` and `http://<address>/`, or "Can't connect"
   with the reason in words (wrong password, network not found, ...) and when
   the next attempt is. If the phone loses the soft-AP (it moves channel when
   the station connects, below), the card says so and carries on once the
   phone is back. On the home network the bridge answers as
   `http://cobra-bridge.local/` (mDNS, `_http._tcp` advertised; change the
   name with `pio run -t menuconfig` -> Cobra bridge -> Hostname). Without
   JavaScript the page is a plain form and a state table, as before.

Details:

- Credentials are stored in NVS (namespace `sta`), in plain text like any
  ESP32 WiFi credentials without flash encryption: someone with the board and
  a USB-serial adapter can read them out. They are never logged, and the
  page and API never show the password, only the SSID and "password set".
  The WiFi driver's own copy is kept in RAM only.
- "Forget network" erases them and disconnects.
- **Only the soft-AP can change them.** `POST /wifi` and `POST /wifi/forget`
  are refused unless the request arrived on the soft-AP: the connection's
  local address must be the soft-AP's (192.168.4.1) *and* the client must be
  in the soft-AP subnet. (lwIP would accept a packet for 192.168.4.1 that a
  LAN host routes via the bridge's LAN address; checking the client address
  as well stops that, because the TCP replies then go out of the soft-AP.)
  Browser requests must also come from the bridge's own page
  (`http://192.168.4.1` or `http://cobra-bridge.local`; Origin/Referer check). Over the LAN, `/wifi` shows the state but no forms.
  The network scan follows the same rule: `POST /wifi/scan` needs the
  soft-AP and the bridge's own page, `GET /wifi/scan` the soft-AP.
- The bridge's radio is 2.4 GHz only: a 5 GHz-only network never shows up in
  the scan, and saving one ends in "network not found".
- If the network drops or the password is wrong, the station retries after
  1, 2, 4 ... up to 60 s. The soft-AP stays up throughout.
- In APSTA mode both interfaces share one radio channel: once the station is
  connected, the soft-AP moves to the home network's channel (phones on the
  soft-AP normally follow; some reconnect). While the station is retrying it
  scans, which can briefly disturb soft-AP clients.
- A home network that itself uses 192.168.4.0/24 clashes with the soft-AP
  subnet; use the bridge on a LAN with another range.
- WPA2/WPA3-Personal only (no enterprise/802.1X). With a password set, the
  bridge refuses to join an open or WEP network of the same name.
- A scan runs as an APSTA scan (ESP-IDF 5.5): active, all channels, up to
  120 ms each with 30 ms back on the home channel in between, about 2 s in
  all; soft-AP clients see a short gap but normally stay joined. While the
  station is connecting, ESP-IDF refuses to scan (`409`, `"busy"`); the page
  tries again every 3 s. A reconnect that comes due during a scan waits for
  it to finish; saving or forgetting a network stops a running scan. The
  page reuses a result less than 30 s old instead of scanning again.
- No captive portal: a phone that joins the soft-AP is not sent to the page
  by itself; open `http://192.168.4.1/wifi` by hand.

### WiFi page requests

Not under `/api/`, no CORS headers. All replies are JSON with a final
newline, `Cache-Control: no-store`.

| Request | Where | Reply |
|---|---|---|
| `GET /wifi/state` | both | `{"sta":"retry_wait","step":null,"ssid":"Home","pass_set":true,"ip":null,"rssi":null,"reason":15,"why":"wrong password","password_problem":true,"retries":2,"retry_in_s":4,"hostname":"cobra-bridge","mdns":true,"ap_ssid":"cobra-bridge-XXXX"}`. `sta` as in the `net` line; `step` is `"joining"` or `"address"` (associated, waiting for DHCP) while connecting, else `null`; `reason`/`why`/`password_problem` describe the last failed attempt while retrying or reconnecting after one, else `null`/`false`; `retry_in_s` only in `retry_wait`. Never the password. |
| `GET /wifi/scan` | soft-AP | `{"scan":"done","age_s":3,"networks":[{"ssid":"Workshop","rssi":-52,"sec":"wpa2","ok":true,"ch":6},...],"skipped":1}`. `scan`: `none`, `running`, `done`, `failed` (driver failure, interrupted by a save/forget, or no result after 15 s). Up to 20 networks, one per name (its strongest record), strongest first. `sec`: `open`, `wpa2` (incl. WPA/WPA2 mixed), `wpa3` (incl. WPA2/WPA3), `wep`, `wpa` (WPA1 only), `enterprise`, `other`; `ok` is false for those the bridge cannot join. Hidden networks and names that are not valid UTF-8 are left out and counted in `skipped`. Names are plain-ASCII JSON (`\uXXXX` for non-ASCII and `< > &`). Over the LAN: `403`, `{"scan":"refused",...}`. |
| `POST /wifi/scan` | soft-AP, own page | starts a scan: `202 {"scan":"running"}` (also when one is already running); `409 {"scan":"busy",...}` while the station is connecting; `403 {"scan":"refused",...}` |
| `POST /wifi` with `Accept: application/json` | soft-AP, own page | as the form post, but replies `{"ok":true,"result":"Saved. Connecting now."}` or `{"ok":false,"error":"..."}` (same status codes) instead of the page |

## HTTP API

Served on both interfaces (soft-AP and home network), port 80, no
authentication:

| Request | Reply |
|---|---|
| `GET /api/status` | newline-delimited JSON (`application/x-ndjson`): `hello`, `net`, `bridge`, `remote`, `show`, one `module` per module, `modules_end`, one `fired` per channel with fired cues read, `fired_session`, one `fired_cues` per channel in it, one `usbdev` per USB device |
| `GET /api/scripts` | the scripts read from the remote: per script a `script` line and its `event` lines, then `scripts_end` |
| `GET /api/frames` | the raw frame log, oldest first: `frame` lines, then `frames_end` |
| `GET /api/version` | one JSON object, see below |
| `POST /api/ota` | signed firmware update, see "Over-the-air updates" |
| `POST /api/control/send` | one control message, see "Control" (404 in a build with no control class) |
| `POST /api/restart` | restart the bridge: USB taken down cleanly (as before an OTA reboot), restart 1 s later; `{"ok":true,"restarting_in_ms":1000}` |
| `POST /api/restart?hard=1` | full chip reset through the RTC watchdog (USB PHY and pads too, as the RESET button); `{"ok":true,"hard":true}` |
| `GET /api/drive` | drive mode state and the session record, see "Drive mode" |
| `GET /api/drive/csv` | the stored `cobra.csv` (`text/csv`); 404 if none |
| `POST /api/drive/csv` | store the request body as `cobra.csv` |
| `POST /api/drive/start` | restart into drive mode (or arm it for the next boot); `?reboot_remote=1` sends 0x24 first |
| `POST /api/drive/stop` | leave drive mode (restart), or disarm a pending start |
| `GET /api/drive/image?lba=N&count=M` | raw sectors of the virtual disk, for checking it over WiFi |
| `GET /api/library` | the scene library document, `ETag: "<rev>"`, see "Scene library" |
| `PUT /api/library` | replace it (`If-Match: "<rev>"` required) |
| `GET /api/library/info` | `{"rev":N,"bytes":N,"max_bytes":N,"device":"xxxxxxxxxxxx"}` |
| `OPTIONS /api/...` | CORS preflight: 204 with `Access-Control-Allow-Methods: GET, POST, PUT, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, If-Match` (not for `/api/ota`) |

**CORS.** Every `/api/*` response except `/api/ota` (errors included, e.g. a
refused control request or a 404/405 under `/api/`) carries
`Access-Control-Allow-Origin: *`, so a browser build of the phone app can
use the API from any origin. Preflights are cached for 10 minutes
(`Access-Control-Max-Age: 600`). The WiFi page and its requests (`/wifi...`,
see "WiFi setup") and `/api/ota` send no CORS headers. An unknown path under `/api/` answers 405, not 404 (the
`OPTIONS /api/*` handler matches every path).

`/api/restart` is unauthenticated, like the rest; the status page footer
lists both forms.

The status lines are exactly the Bluetooth LE ones (see "Messages" below),
made by the same code (`ble_json.c`), so `tools/ble_status.py`'s parsing
applies. `hello.fw_ver` is the build version, `hello.device` the device id
(below). Line order: `hello`, `net`,
`control`, `bridge`, `remote`, `show`, `module`..., `modules_end`, `fired`...,
`fired_session`, `fired_cues`..., `usbdev`... Two extra line types, only here:

```
{"t":"net","sta":"connected","ssid":"Home","ip":"192.168.1.50","rssi":-61,
 "bssid":"a4:2b:b0:01:fe:0c","channel":6,"retries":0,"reason":0,
 "hostname":"cobra-bridge","mdns":true,"ap_ssid":"cobra-bridge-1A2B"}
```

`sta` is `not_configured`, `connecting`, `connected` or `retry_wait`;
`ssid` is null when none is saved; `ip`/`rssi` null unless connected;
`bssid`/`channel` are the access point joined and its channel (null unless
connected); `reason` is the last disconnect reason (`wifi_err_reason_t`).

```
{"t":"control","enabled":true,"settings":true,"firing":true,"maint":true,"auth":"none","accepted":2,"refused":1,
 "last":{"cmd":"fire channel 5 cues 1,18","result":"sent 1x; status read at 0.3 s and 1.5 s, module walk at 0.6 s",
         "frame":"67 00 05 01 00 02 6f","src":"192.168.1.20","ago_ms":30000}}
```

`enabled` is whether the firmware has the control endpoint, `settings`,
`firing` and `maint` which classes it was built with;
`accepted`/`refused` count requests since boot; `last` is the latest request
(null if none): what it was, the result, the frame sent (null if nothing was
sent), who sent it and when.

Fired cues (one line per channel read, cues 1-based; `last` is the 0x42's
"last fired" mask):

```
{"t":"fired","channel":2,"fired":[1,18],"last":[1],"heard_ms":1200}
```

Fired this session: the bridge's own record of what has fired since the
remote last (re)started, with where each fire came from. One summary line,
always sent, then one line per channel with cues in it:

```
{"t":"fired_session","channels":1,"cues":3,"refused":0,"cleared":"remote reconnected","cleared_ago_ms":95000}
{"t":"fired_cues","channel":2,"cues":[10,11,15],"ago_ms":[600000,540000,535000],"app":[10],"remote":[11,15],
 "script":[],"pending":[],"read_ms":1800}
```

- `cleared` says why the record was last emptied: `boot`, `reboot_remote`
  (the 0x24 was sent) or `remote reconnected` (the remote came back on USB
  after dropping off it, which is when it has forgotten its own record).
  The drive-route restart (`/api/drive/start?reboot_remote=1`) restarts the
  bridge too, so afterwards it reads `boot`.
  `refused` counts marks dropped because the table was full (16 channels).
- `ago_ms` is per cue, in the order of `cues`: when the bridge first saw
  it fired.
- Source, one of `app` (a fire command through the bridge), `script` (the
  remote listed it while, or within 5 s after, a script was playing: the
  0x46 progress frames; the bridge also marks each script event as its time
  passes) or `remote` (listed by the remote with no command or script to
  explain it: pressed on the remote while it was armed). After a bridge
  restart everything the remote still lists comes back as `remote`.
- `pending`: marked by the bridge on a fire command but not yet listed by
  the remote. A pending cue the remote does not list within 3 s is dropped;
  the remote's record is the truth.
- `read_ms`: when this channel was last read with 0x6B (null if not yet).

`/api/scripts` (not in `/api/status`):

```
{"t":"script","id":0,"name":"BridgeTest","trigger_channel":0,"button":null,"button2_raw":-1,"events":5,
 "length_cs":500,"step":false,"timecode":0,"stored":5,"events_truncated":false,"events_lost":false,"groups":[]}
{"t":"event","script":0,"index":0,"time_cs":100,"step":false,"channel":0,"cues":[1],"group":0,"row":2,
 "desc":"test A1"}
{"t":"scripts_end","n":1,"truncated":false,"reading":false,"end":"done"}
```

Times and lengths are hundredths of a second. Up to 8 scripts and 200
events per script are kept; beyond that `truncated` / `events_truncated` is
set. Each script's events get their own heap block, sized from its header;
if that allocation fails the events are counted in `stored` but not kept
and `events_lost` is true. Event descriptions are kept up to 47 characters. `trigger_channel` (bytes 7-8 as BE16) and `button` are decoded but not
verified on hardware. The `remote` line has a `script` object when the last
0x41 shows a started or running script (mode bits 0x10/0x20), otherwise
null: `{"started":true,"running":true,"awaiting_timecode":false,
"awaiting_deadman":false,"alt1":0,"alt2":0,"event_index":3}`. `alt1`/`alt2`
(bytes 8-9) and `event_index` (bytes 10-11, little-endian as the app reads
it) are not verified; `status_hex` still carries the raw bytes.

`/api/version`:

```
{"project":"cobra_bridge","device":"0123456789ab","version":"d8d8ed6-dirty+20261204.153012","build_time":"2026-12-04T15:30:12Z",
 "idf":"v5.5","partition":"ota_0","state":"valid","pending_verify":false,"verified":true,
 "rolled_back_from":null,"key":"450b110195a28cc8","up_ms":123456}
```

**Device id.** `device` (in `/api/version`, `/api/library/info` and the
`hello` status line, HTTP and Bluetooth) is the board's factory MAC from
eFuse as 12 lowercase hex characters with no separators, e.g.
`0123456789ab`. It never changes with restarts, updates or the network the
bridge is on, so a client keys its per-bridge data (such as its copy of the
scene library) on it instead of on the bridge's address.

`version` is `<git describe --dirty>+<UTC build time>` and changes with every
build. `state` is the running image's OTA state (`undefined` for an image
flashed over the cable). `rolled_back_from` names a slot whose image was
rejected or rolled back. `key` is the fingerprint of the OTA public key this
firmware trusts.

Print it on a Mac (no extra packages):

```
python3 tools/deploy.py --status            # summary: firmware, network, USB, remote, modules
python3 tools/deploy.py --status --frames   # ... and the raw frame log
python3 tools/deploy.py --status --json     # the raw lines
python3 tools/deploy.py --status --host 192.168.1.50   # if .local does not resolve
```

**Security note.** `/api/status`, `/api/frames` and `/api/version` are
unauthenticated, read-only data: anyone on the home LAN (or on the soft-AP)
can read the remote's state, module list and raw frames. **`POST
/api/control/send` is unauthenticated too**: anyone who can reach the bridge
can make it send the settings messages, **fire cues, play scripts, reboot
the remote and erase its scripts** (see "Control"). It is a bench tool for a
trusted network with modules on a bench and no live product; build with
`BRIDGE_CONTROL_FIRING`, `BRIDGE_CONTROL_SETTINGS` and `BRIDGE_CONTROL_MAINT`
off for anything else. Real control needs proper
pairing and authentication, planned with the phone control channel. The
other write endpoints are the WiFi form (soft-AP only) and `POST /api/ota`
(accepts only images signed with the OTA key; see below for what that does
and does not protect against).

## Control

An **unauthenticated bench control path**, for testing on a trusted home
network with modules on a bench (a bare wire on a cue, no live product).
Three Kconfig options, all on by default (`main/Kconfig.projbuild`, `pio run
-t menuconfig` -> "Cobra bridge"): `BRIDGE_CONTROL_SETTINGS`,
`BRIDGE_CONTROL_FIRING` and `BRIDGE_CONTROL_MAINT`. With all three off,
`POST /api/control/send` answers 404; with one off, its commands are refused
(`disabled`, 403) and the policy refuses its opcodes. Each class has its own
flag: one class's flag never unlocks another's messages.

**Safety model, plainly.** The remote cannot be armed over USB: it ignores
the USB arm command (0x22), so a person at the remote always arms it with
its key. On this bench path the bridge sends whatever it is asked, exactly
as asked: no authentication, no confirmation prompts, no armed check, no
other gate beyond the policy's value checks and the remote firmware gate.
What the remote does with a message is up to the remote.

**Enabled:**

- settings: 0x81 flash cues, 0x23 remote channel, 0x80 module channel, 0x27
  module mode, 0x28 group disable, 0x29 deadman, 0x2A timecode, 0x32 module
  disable;
- firing and script control: 0x21 TEST mode, 0x22 ARM/FIRE mode (ignored by
  the remote over USB), 0x67 fire cues, 0x71 stop, 0x25 fire disable, 0x78
  play from row, 0x68 play (older form), 0x69 pause, 0x70 resume, 0x64 step,
  0x72 jump to time, 0x73 jump to event, 0x74/0x75 alternate event 1/2;
- maintenance: 0x24 reboot remote, 0x77 clear all scripts (the only command
  that needs `"confirm":"erase"` in its JSON);
- reads: 0x63 module refresh, 0x6B fired cues of one channel, 0x6D fired-cue
  walk, 0x48 script read (tables in "What it can send").

**Deliberately not enabled:** 0x26, 0x2B and 0x2C (script upload and its
settings), 0x46, 0x62, 0x65, 0x6A, 0x6E, 0x6F, DMX and alternate-event
reads (0x51, 0x79), and everything else in host-to-remote.md. 0x80 and 0x81
are refused when the remote reports firmware below 7.2.0 (`firmware_too_old`,
412; also while device info has not arrived).

**Request:** `POST /api/control/send`, body one flat JSON object, one of:

```
{"cmd":"flash","module":2,"on":true}
{"cmd":"remote_channel","channel":5}
{"cmd":"module_channel","module":2,"channel":5,"bank":0}
{"cmd":"module_mode","module":2,"ematch":true,"volts":"14.8"}
{"cmd":"mode","mode":"test"}                 ("test" -> 0x21, "arm" -> 0x22)
{"cmd":"fire","channel":2,"cues":[1]}        (cues 1-18, at least one)
{"cmd":"stop"}
{"cmd":"fire_disable","on":true}             (true -> 25 01, false -> 25 00)
{"cmd":"refresh"}
{"cmd":"fired","channel":2}                  (0x6B)
{"cmd":"fired_walk"}                         (0x6D from 0xFF)
{"cmd":"scripts"}                            (read the scripts again: GET /api/scripts)
{"cmd":"play","script":0,"row":0,"paused":false}
{"cmd":"play_legacy","script":0,"paused":false}
{"cmd":"pause"}  {"cmd":"resume"}  {"cmd":"step"}
{"cmd":"jump_time","t":600}                  (raw BE32; the unit is not verified)
{"cmd":"jump_event","script":0,"row":3}
{"cmd":"alternate","n":1}                    (1 -> 0x74, 2 -> 0x75)
{"cmd":"group_disable","script":0,"group":1,"on":true}
{"cmd":"deadman","script":0,"value":3}       (0, 1-18, 23 or 29)
{"cmd":"timecode","script":0,"value":1}      (0-2)
{"cmd":"module_disable","module":2,"on":true}
{"cmd":"reboot_remote"}
{"cmd":"clear_scripts","confirm":"erase"}    (refused without that exact field)
```

The parser (`main/control.c`) is strict: unknown keys, duplicate keys, wrong
types, missing fields, non-integer or out-of-range numbers (module 0-65533,
channel 0-199, bank 0-4, volts `9` `12` `14.8` `18` `24`, mode `test`/`arm`,
cues 1-18 and not empty, script 0-254, row 0-65535, t 0-1000000, n 1-2,
group 0-255), arrays anywhere but `cues` and anything after the object are
refused with 400 and nothing is sent.

**What happens:** the web handler never transmits. It parses the request and
places it in a single slot (`main/control_slot.c`) owned by the USB task,
then waits. The USB task takes it, checks the 18R2 is open over USB
(otherwise `usb_down`, 503), resolves the module address, and sends the
message **exactly once** through `bridge_transmit()` with the command's own
flag (`COBRA_TX_AUTH_SETTINGS`, `COBRA_TX_AUTH_FIRING` or
`COBRA_TX_AUTH_MAINT`; none for reads), where the policy checks it again. No retries; the one exception is "flash off", sent three
times 500 ms apart as COBRA's app does. A second request while one is
waiting or running gets `busy` (409). Afterwards:

- settings: one status request (0x66), so a channel change shows sooner;
- firing class: status requests at 0.3 s and 1.5 s, so the remote's mode
  shows promptly, and a module walk at 0.6 s; after fire, step, play,
  play_legacy and alternate also a fired-cue read (0x6B per channel) at
  once;
- refresh: the 0x63 is the frame sent; the module walk follows after
  `BRIDGE_REFRESH_WAIT_MS`, as at connect;
- fired: the 0x42 reply goes into the fired table; fired_walk: the walk
  continues (below);
- scripts: the script read continues (below);
- reboot_remote: the fired-this-session record is cleared. The remote
  restarts and drops off USB. The bridge treats that as a normal disconnect
  and reopens it when it is back; a silent link or failed write within 30 s
  of the 0x24 is treated the same way (no root port power cycle). **The
  remote does not always come back by itself:** see
  `docs/protocol/verified.md`;
- clear_scripts: the scripts are read again 10 s later.

**Fired cues.** The remote keeps a per-channel record of fired cues, read
with 0x6B. The bridge reads it one channel at a time (the channels of the
module table plus those in the fired-this-session table): every 5 s when
idle, every 2 s while a script plays, at once after a fire, step, play or
alternate command, and when a 0x30 arrives with the fired byte set. A read
is held while a control command, script read, module walk or walk is
running, and waits up to 1.5 s for its reply. Every 0x42 is merged into a
per-channel table (32 channels; `fired` lines, the page's "Fired cues"
table) and into the fired-this-session table (above); a reply that changes
the record goes to the event log with its data bytes.

0x42 layout (VERIFIED on 6.1.9, 2026-12-05, after real fires): 14 bytes,
`42 0e 01 01`, channel BE16 (bytes 4-5), fired cues bytes 6-8, last fired
bytes 9-11 (each 3 bytes x six cues in the low bits, lowest cue first),
byte 12 unknown (seen 00 and 01), checksum. Real frame, channel 2, cues 10,
11 and 15 fired, 15 last: `42 0e 01 01 00 02 00 18 04 00 00 04 00 74`.
"Last fired" is one cue for the whole remote: it moves to the newest
channel. A channel byte of 0xFF (or channel 0x00FF) is the end marker and
is never stored (`42 0e 01 01 ff 00 .. 51`).

The 0x6D walk (`{"cmd":"fired_walk"}`, on command only) sends 0x6D FF,
then 0x6D with each returned channel, until an end marker, 20 replies, a
repeated channel or no reply for 1.5 s. On 6.1.9 it always returns the end
marker at once, even with cues recorded, so it is useless there.

**0x6B channel width.** Remote firmware 6.1.9 reads one channel byte: it
answered `6b 00 02` with the record for channel 0. The bridge sends 0x6B
with a 1-byte channel below remote firmware 7.0.0 (and while the firmware
is not known yet), and the BE16 form from 7.0.0. Which newer version (if
any) reads two bytes is not known: 7.0.0 is a guess.

**Script progress.** While a script plays, the remote (verified on 6.1.9)
sends a 19-byte 0x46 by itself about every 100 ms, e.g.
`46 13 01 01 00 00 01 e3 00 00 03 00 00 00 00 00 05 57 9e`. Bytes 4-7 are
the elapsed time (BE32, hundredths of a second: 0x1e3 = 4.83 s), bytes 9-10
the next event index (the event count once past the last one, 0xFFFF when
finished). Byte 8, bytes 11-14, bytes 15-16 (5, then 0xFFFF: the event
count?) and byte 17 are unknown. Every 0x46 updates the `show` line and is
counted; at most one a second goes into the 50-frame log, and the start and
end of a run go to the event log. `running` is true while a 0x46 arrived
within the last second. `script` is the id the bridge last sent play
(0x78 / 0x68) for, cleared by stop (0x71) or when a run ends with next
event 0xFFFF; null if not known (for example a script started at the
remote).

**Scripts.** Read once after the first module walk of a connection and on
`{"cmd":"scripts"}`, as `tools/probe.py` walk_scripts does: the index with
0x48 (from 0xFF, feeding back each id), then per script its events with 0x49
(from 0xFFFF, feeding back each index, up to the header's count) and its
group names with 0x50 (when the header has groups). Multi-fragment replies
are joined (chained checksums). DMX events and alternates are not read. Each
request waits 2 s for its reply and is asked twice at most; nothing is sent
while a control request is in flight. Up to 8 scripts x 200 events are kept
(about 70 KB, allocated on first use); beyond that the truncation flags are
set. Script headers are in the page's "Scripts" table; headers and events in
`GET /api/scripts`.

Every 0x30 heartbeat whose fired byte changes is written to the event log
(`heartbeat fired byte 0 -> 1 ...`), and so is every frame of a type the
session does not ask for (`rx unrequested type ...`); all frames are in the
frame log (`/api/frames`). The `remote` status line carries `mode_raw`,
`status_hex` (bytes 8-15 of the last 0x41) and the `script` object.

**Module address:** for a bank of a multi-bank module (36M-90M, banks B-E)
the parent's address from the record (bytes 15-16) is sent, as COBRA's app
does. A module id that is not in the bridge's module table is sent as given.
The reply says which (`address`, `address_rule`: `own`, `parent`,
`not_in_table`). For 0x80 the bank is sent as given; if it differs from the
bank the module id is, the reply's `detail` says so.

**Reply:** JSON, e.g.

```
{"ok":true,"result":"sent","detail":null,"cmd":"flash","module":1,"address":0,
 "address_rule":"parent","frame":"81 00 00 00 81","sends":3}
{"ok":false,"error":"usb_down","detail":"the 18R2 is not open over USB","cmd":"flash",...}
```

Errors: `bad_json`, `unknown_key`, `duplicate_key`, `missing_field`,
`wrong_type`, `out_of_range`, `unknown_cmd`, `too_long`, `confirm_required`
(400); `disabled` (403, class not built in); `busy` (409);
`firmware_too_old` (412); `usb_down` (503); `policy_refused` (500);
`tx_failed` (502); `not_taken`, `timeout` (504; after `timeout` the outcome
is in the event log).

**Visibility:** every request, sent or refused, goes to the event log
(`ctl <source address> <command>: <result>`), the page's "Control" table
(enabled, counts, last command, result, frame sent) and the `control` status
line. The `hello` line says
`"read_only":false,"control":"settings,firing,maint"` (or the classes built
in, comma-joined) when this is built in
(`"read_only":true,"control":"none"` otherwise), over HTTP and Bluetooth
alike; the Bluetooth link itself stays read-only.

**Limits:** no authentication. Anyone on the LAN or the soft-AP can send
these messages, including fire, play, reboot and clear all scripts, and
plain HTTP means requests are visible on the network. A module channel change alters which modules later
firing commands reach, so check the module table afterwards. Proper pairing
and authentication come with the real phone control channel.

**From a Mac:** `tools/bridge_ctl.py` (standard library only):

```
python3 tools/bridge_ctl.py flash 2 on                 # identify blink
python3 tools/bridge_ctl.py flash 2 off                # sent 3x, 500 ms apart
python3 tools/bridge_ctl.py remote-channel 5
python3 tools/bridge_ctl.py module-channel 2 5 A       # bank A-E or 0-4
python3 tools/bridge_ctl.py module-mode 2 ematch 14.8  # or clip; volts 9/12/14.8/18/24
python3 tools/bridge_ctl.py mode test                  # or arm
python3 tools/bridge_ctl.py fire 5 1 18                # channel 5, cues 1 and 18, sent once
python3 tools/bridge_ctl.py stop
python3 tools/bridge_ctl.py fire-disable on            # or off
python3 tools/bridge_ctl.py --wait 8 refresh           # walk comes after the 5 s refresh wait
python3 tools/bridge_ctl.py fired 2                    # 0x6B, fired lines in the diff
python3 tools/bridge_ctl.py fired-walk                 # 0x6D walk (always empty on 6.1.9)
python3 tools/bridge_ctl.py watch 120                  # read-only: new frames, mode and fired changes, 2 min
python3 tools/bridge_ctl.py play 0 --row 3 --paused    # 0x78
python3 tools/bridge_ctl.py pause                      # also resume, step
python3 tools/bridge_ctl.py jump-time 600              # 0x72 (raw value)
python3 tools/bridge_ctl.py jump-event 0 3             # 0x73
python3 tools/bridge_ctl.py alt 1                      # 0x74 (2 -> 0x75)
python3 tools/bridge_ctl.py group 0 1 on               # 0x28
python3 tools/bridge_ctl.py deadman 0 3                # 0x29
python3 tools/bridge_ctl.py timecode 0 1               # 0x2A
python3 tools/bridge_ctl.py module-disable 2 on        # 0x32
python3 tools/bridge_ctl.py --wait 15 reboot-remote    # plain 0x24: can leave the remote off USB; use drive.py start --reboot-remote
python3 tools/bridge_ctl.py clear-scripts --erase      # 0x77, erases every script
python3 tools/bridge_ctl.py --wait 8 scripts           # re-read, then prints /api/scripts
python3 tools/bridge_ctl.py --confirm --host 192.168.1.50 remote-channel 5
python3 tools/bridge_ctl.py --selftest                 # offline, against a fake bridge
```

It reads `/api/status` (before), prints the frame and the expected effect,
sends immediately (`--confirm` asks for a typed `yes` first), prints the
bridge's reply (frame sent, address used), waits 8 s for settings and 4 s
for everything else (`--wait`), reads the status again and prints the
changed fields of the remote line (mode, `mode_raw`, `status_hex`, heartbeat
bytes, script state), each module line and each fired line. For everything
but settings it also prints every frame from `/api/frames` received since
the send that is not 0x30/0x41/0x45 (0x42 replies and unknown types
included), and the 0x30 heartbeat bytes seen. Exit status: 0 sent, 1 bad arguments / not confirmed, 2 bridge
unreachable or without that control class, 3 refused or not sent.

## Drive mode

The 18R2 loads scripts only from a CSV on a USB drive at power-on
([../docs/script-format.md](../docs/script-format.md)). In drive mode the
bridge is that drive: it restarts as a USB mass-storage device holding one
file, `cobra.csv`, whose contents were uploaded over WiFi. Code:
`main/drive.c` (role switch, storage, USB, API), `main/vdisk.c` (the FAT
disk, made up on the fly) and `main/drive_logic.c` (options, CSV checks,
session record); the last two are host-tested in `test/test_vdisk.c`.

**Verified with the 18R2 (fw 6.1.9, 2026-12-05).** With the bridge cabled
straight to the remote and the remote powered on, it loaded `cobra.csv`
from the default layout (FAT32 with an MBR, long file name); the other
layouts were not tried. It does not work through the hub used for bridge
operation, because the remote has to be the USB host. The verified load
used `--wifi-delay 120`, so the remote's port did not have to power WiFi.
Detail: [../docs/protocol/verified.md](../docs/protocol/verified.md).
Nothing in drive mode sends anything to the remote.

### How it works

- **Entering is boot-only.** `POST /api/drive/start` stores a one-shot "arm"
  record in NVS and restarts. At boot, before anything else, the bridge
  reads the record, erases it, commits the erase and checks it is gone; only
  then does it start drive mode. So whatever happens in drive mode (crash,
  watchdog, brown-out, power cut), the next boot is the normal bridge. If
  the erase cannot be confirmed it stays the normal bridge. An arm record is
  also not used (and the reason recorded) if the running image is not yet
  verified after an update, if no valid CSV is stored, or if the layout
  cannot be built.
- **Leaving is a restart**, into the normal bridge: on `POST /api/drive/stop`,
  when the timeout runs out (default 300 s), when the host has read the
  whole file and gone away (option `leave_when_done`, on by default: every
  sector of the file read, then the host suspended the bus, unconfigured the
  device or ejected it, for `done_grace_s`), or on any other restart (OTA
  update, `POST /api/restart`). By default the exit is a full chip reset
  through the RTC watchdog (as the RESET button), so the next boot reports
  reset reason `wdt`; option `exit: soft` uses a software restart instead.
  Before restarting, the bridge drops off USB so the host sees the drive go.
- **What runs in drive mode:** the USB drive (TinyUSB, device role), the LED,
  WiFi (soft-AP and home network), the HTTP API and OTA updates. Not
  started: the USB host stack and the 18R2 session, and Bluetooth LE.
- **Reboot the remote into it.** `POST /api/drive/start?reboot_remote=1`
  (`tools/drive.py start --reboot-remote`) stores the arm record, sends
  the remote reboot (0x24) through the USB task, then restarts at once,
  skipping the 1.5 s port-off wait, so the drive is up when the rebooted
  remote looks for one. Verified on 6.1.9 (2026-12-05), bridge cabled
  straight to the remote: the remote loaded the file and the bridge was
  back in bridge mode with the remote answering about 26 s after the
  request, with no hands. Without a drive there, 0x24 leaves the remote
  off USB until its power button is pressed.
- **Arm only.** With `"restart": false` the start request only stores the
  arm record; drive mode begins at the next boot, whatever causes it (a
  power cycle, `POST /api/restart`). This is for the case where the remote's
  own USB power starts the bridge: arm it, power the bridge down, connect
  it to the remote, power the remote on.
- **Timing.** The USB device is up about 0.1 s after the app starts (before
  WiFi), since a host that powers the bridge looks for a drive soon after
  power-on. Over WiFi, the bridge answers in drive mode about 8 s after the
  start request. `wifi_delay_s` holds WiFi back if its start-up current is
  a problem on a weak supply.

### Where the CSV is kept

The partition table cannot change over OTA, so there is no partition for
it. The CSV lives in the **last 256 KB of an OTA app slot**: a 4 KB header
(magic, length, CRC-32, sequence number, header CRC) and up to 258048 bytes
of file. An upload goes to the slot that is not running, and only if the
image in that slot ends before the store (it is checked); the header is
written last, after the data has been read back and checked. On reading,
the valid copy with the highest sequence number in either slot is used.

An OTA update writes the slot that is not running, which may hold the CSV.
`ota.c` uses sequential writes, which erase only as far as the new image
reaches, so the CSV survives as long as the image stays under 1728 KB (it is
about 1225 KB now). A bigger image would overwrite the CSV; the bridge then
reports no CSV, and it has to be uploaded again. The scene library sits
just below the CSV and sets the tighter limit, 1472 KB (see "Scene
library").

**Checks on upload:** an empty file, a file with NUL bytes, or one with only
blank lines is refused. Things the format document is unsure about come
back as warnings, and the file is stored anyway: non-ASCII bytes, no `end`
line, `end` not on the last line, more than one `end` line, LF-only line
endings (the examples use CRLF), no final line ending, a line over 600
bytes.

### The disk

| Option | Values | Default |
|---|---|---|
| `layout` | `fat32_mbr`, `fat32`, `fat16_mbr`, `fat16` (FAT32 or FAT16, with an MBR partition table or a bare volume) | `fat32_mbr` |
| `size_mb` | 8..32768 (FAT16 up to its cluster limit) | 64 |
| `cluster` | bytes, 0 = the Windows default for the size and FAT type | 0 (512 B for FAT32 64 MB, 1 KB for FAT16 64 MB) |
| `names` | `lfn`: 8.3 entry `COBRA.CSV` plus a long name `cobra.csv`; `short`: `COBRA.CSV` only; `lower`: 8.3 entry with the lower-case flags, shows as `cobra.csv`, no long name | `lfn` |
| `readonly` | true: the drive refuses writes | false |

The disk is made up sector by sector as the host reads it; only the CSV is
stored. Volume label `COBRA`; the volume serial comes from the board's MAC
and the file's CRC. With an MBR the partition starts at sector 2048 (type
0x0C for FAT32, 0x06 for FAT16). The file is in the root directory, dated
2026-01-01. Host writes (some hosts update metadata) go to a RAM overlay of
up to 128 sectors, so the host reads back what it wrote; beyond that they
are dropped and counted, and all of it is gone after drive mode. The CSV in
flash never changes through USB.

USB identity: VID 0x303A (Espressif) PID 0x4002, strings "Generic" / "USB
Flash Disk", serial from the MAC; full speed; one SCSI LUN answering INQUIRY
as "Generic" "Flash Disk" "1.00".

### API

All replies are newline-delimited JSON with CORS like the rest of `/api/*`,
and there is no authentication.

`POST /api/drive/csv` with the raw file as the body:

```
{"ok":true,"bytes":158,"crc":"d9bba795","seq":1,"slot":"ota_1","lines":7,"end_line":true,"warnings":[]}
```

Refused (409) in drive mode, during an OTA upload, or while another drive
request runs; 400 for a refused file (`"error":"empty"` for an empty body,
`"bad_csv"` with the reason otherwise).

`POST /api/drive/start` with a JSON object; every key is optional, unknown
keys are refused:

| Key | Meaning | Default |
|---|---|---|
| `layout`, `size_mb`, `cluster`, `names`, `readonly` | the disk, see above | |
| `timeout_s` | leave after this many seconds, 10..3600 | 300 |
| `leave_when_done` | leave once the host has read the file and gone away | true |
| `done_grace_s` | how long "gone away" must last | 5 |
| `wifi_delay_s` | start WiFi this many seconds after USB (WiFi also starts once the file is read) | 0 |
| `exit` | `hard` (chip reset) or `soft` (software restart) | `hard` |
| `restart` | false: only arm, for the next boot | true |

```
{"ok":true,"armed":true,"restarting":true,"cfg":{"layout":"fat32_mbr","size_mb":64,"cluster":512,"names":"lfn","readonly":false,"timeout_s":600,"leave_when_done":false,"done_grace_s":5,"wifi_delay_s":0,"exit":"hard"},"csv_bytes":158}
```

Refused with 409 when no CSV is stored or the bridge is already in drive
mode, 503 in the 20 s before a new image is verified, 400 for a bad option.

`POST /api/drive/stop`: in drive mode `{"ok":true,"leaving":true}` and a
restart; otherwise it clears a pending arm record (`{"ok":true,"disarmed":true}`).

`GET /api/drive`: a `drive` line, then the session record: `drive_session`
(live, in drive mode) or `drive_last` (the last session, otherwise).

```
{"t":"drive","mode":"drive","armed":false,"arm":null,"csv":{"bytes":158,"crc":"d9bba795","seq":3,"slot":"ota_0"},"csv_max":258048,"cfg":{...},"remaining_s":112,"disk_sectors":131072,"usb_task_loops":83,"usb_events_waiting":false,"reset":"software","up_ms":8000,"heap_free":182168}
{"t":"drive_session","live":true,"session":15,"reset":"software","exit":"running",...}
```

The session record says what the host did. It is kept in NVS, so it is
still there after drive mode ends:

- `exit`: `running` (never left cleanly: power was cut or the chip was reset
  in drive mode), `api`, `timeout`, `host_gone`, `restart`, or
  `skipped: <reason>` (an arm record was not used).
- Bus level, before enumeration finishes: `bus_resets`, `setups` (SETUP
  packets on endpoint 0), `get_descriptor` (`device`, `config`, `string`
  requests answered), `first_bus_reset_ms`, `last_setup_ms`. These tell "the
  host saw the drive but never configured it" from "nothing happened".
- `enumerated` / `mounts` (the host configured the device), `umounts`,
  `suspends`, `resumes`, `mounted`, `suspended`.
- SCSI: `inquiries`, `capacity`, `tur`, `reads`, `read_sectors`,
  `sectors_by_area` (`mbr`, `boot`, `fat`, `dir`, `file`, `unused`),
  `unsupported` (commands answered "invalid").
- The file: `file_read` (every sector of it read at least once),
  `file_sectors_read` / `file_sectors`, `first_read_ms`,
  `first_file_read_ms`, `file_done_ms`, `last_activity_ms` (times are ms
  since that boot).
- `writes`, `write_sectors`, `writes_dropped`, `ejects`.

The record is written when the session starts, at milestones (enumerated,
first read, first file sector, file complete), every 2 s while it changes,
and at the exit. A flash write stalls the CPU for tens of ms, and during
enumeration that is enough to make a host give up, so every write after
the start waits until the bus has been quiet for 500 ms; the exit drops off
USB before writing.

`GET /api/drive/image?lba=N&count=M` (count 1..64) returns raw sectors of the
virtual disk: in drive mode the disk the USB host sees, otherwise the disk
drive mode would build from the stored CSV, with `layout`, `names`,
`size_mb` and `cluster` taken from the query. `tools/drive.py image` uses it
to check the disk with an ordinary FAT reader without a USB host.

### Tool

```
python3 tools/drive.py --host <ip> upload examples/cobra.csv   # store, read back
python3 tools/drive.py --host <ip> start --wait                # default layout, 300 s
python3 tools/drive.py --host <ip> start --layout fat16 --names short --timeout 600 --stay --wait
python3 tools/drive.py --host <ip> start --no-restart          # drive mode at the next boot
python3 tools/drive.py --host <ip> status                      # live or last session, in words
python3 tools/drive.py --host <ip> stop --wait
python3 tools/drive.py --host <ip> image disk.img --check --layout fat16_mbr
python3 tools/drive.py --selftest
```

`image --check` fetches the parts of the disk that hold data (about 1 MB for
the default layout, a minute over WiFi) into a sparse image file and runs
the independent FAT reader `test/vdisk_check.py` on it. The image also
mounts on a Mac (`hdiutil attach -readonly -imagekey diskimage-class=CRawDiskImage disk.img`).

### What has been tested

- Host tests (`make -C test`): every layout, with a tiny file, the example
  file, a 64 KB file and a 250 KB file, plus the other name forms, sizes and
  cluster sizes. Each image is checked by an independent FAT reader
  (`test/vdisk_check.py`) and, with `make -C test vdisk-mount` on a Mac, by
  `fsck_msdos` and a real mount with a byte-for-byte compare.
- On the board: upload and read-back; the disk built on the board, fetched
  over WiFi, for all four layouts with the example file and two layouts
  with a 64 KB file, passing the independent reader and `fsck_msdos`, and
  mounting on macOS with the file identical. Leaving by API, by timeout, by
  an OTA update in drive mode, and by a full chip reset in drive mode
  (record left at `running`); arm only, then a restart; each time back to
  the normal bridge (USB waiting, no crash). The CSV survived several OTA
  updates.
- A Mac as the USB host: the Mac read the drive's descriptors, but that Mac
  was locked and did not configure the device (macOS on Apple silicon holds
  new accessories until it is unlocked and they are allowed). So the full
  USB path (SCSI reads of the file) has not yet run against a real host.
  `leave_when_done` therefore has not run either.

### Limits and open points

- The remote's acceptance, its preferred layout, and whether it needs the
  long name or the 8.3 name: untested.
- Power: when the remote powers the bridge at boot, the bridge must start
  drive mode from that power-on (arm it first with `--no-restart`), and
  WiFi's start-up current may be too much for the remote's port
  (`wifi_delay_s`).
- After leaving drive mode the normal bridge needs the remote in device
  role, with the bridge supplying 5 V (see "Wiring for host mode").
- One file only, in the root directory; the drive's contents cannot be
  changed through USB.

## Scene library

Scenes, shows, the planned modules and the cue inventory are kept on the
bridge as one JSON document, so the phone app and `tools/scenes.py` on a
Mac can both read and write it. The bridge stores it as sent; it checks
only that the body is valid JSON with `"v":1` at the top. The document
format, the CSV made from a show, and the tool:
[../docs/scene-library.md](../docs/scene-library.md). Code:
`main/library.c` (storage, API) and `main/library_logic.c` (JSON check,
If-Match, which copy to use; host-tested in `test/test_library.c`).

| Request | Reply |
|---|---|
| `GET /api/library` | 200, the document as stored, `ETag: "<rev>"`; nothing stored: `{"v":1,"inventory":[],"scenes":[],"shows":[]}` and `ETag: "0"` |
| `PUT /api/library` | body = the whole document, `If-Match: "<rev>"`. 200 `{"ok":true,"rev":<new>}`; 409 `{"ok":false,"error":"conflict","rev":<current>}` if `If-Match` is missing or not the current rev; 400 `bad_json` (with a reason and byte offset); 413 `too_large` with `max_bytes`; 503 in drive mode or during an OTA upload |
| `GET /api/library/info` | `{"rev":N,"bytes":N,"max_bytes":126976,"device":"0123456789ab"}` (`device`: see "Device id") |

The library responses also carry `Access-Control-Expose-Headers: ETag`, so
a browser build of the app can read the rev.

**Where it is kept.** In the tail of the OTA app slots, below the CSV
store: in each slot, copy A at `size - 512 KB` and copy B at
`size - 384 KB`, 128 KB each (4 KB header with magic, length, CRC-32, rev
and header CRC; up to 126976 bytes of document). A write goes to the slot
that is not running (ESP-IDF refuses writes to the running app), to its
copy that is not the newest, and only if the image in that slot ends
before the library area. The header is erased first and written last,
after the document has been read back and its CRC checked, so a power cut
mid-write leaves the previous rev. A read takes the valid copy with the
highest rev of the four. The body is checked as it arrives (it is never
held in RAM whole).

It survives restarts and OTA updates as long as the firmware image stays
under 1472 KB (about 1225 KB now). A bigger image is refused by the board
and by `deploy.py` unless forced (see "Over-the-air updates", "Image size
guard"); forced, it overwrites the copies in the slot it goes to, and an
older rev (or nothing) is left. Erasing the
flash, or a cable flash that covers the slots, also loses it. Drive mode
and the CSV store do not touch it; in drive mode the library can be read
but not written.

**Tested on the board:** empty store (rev 0 and the empty document);
write and read back; wrong and missing `If-Match` (409, nothing written);
bad JSON, `"v":2`, an array, an empty body (400); 126995 bytes (413) and
126975 bytes (stored and read back identical, about 4 s); an upload cut
off halfway (previous rev intact); a restart; two OTA updates, one into
each slot, each time with the newest copy in the slot being written (the
library and the stored CSV both intact). The CORS preflight answers as
above. Not tested on the board: the drive-mode refusal, and a browser
reading the ETag.

## Over-the-air updates

After the one cable flash above, updates go over WiFi:

```
python3 tools/deploy.py              # build, upload to cobra-bridge.local, wait until verified
python3 tools/deploy.py --no-build   # upload the last build
python3 tools/deploy.py --host 192.168.1.50
python3 tools/deploy.py --selftest   # offline checks against a fake board on 127.0.0.1
```

It runs `pio run`, checks the board is reachable and its current image is
verified, uploads `firmware.bin` with its signature, waits for the reboot, and
polls `/api/version` until the board reports the new version and
`"verified":true` (about 25-30 s in all). It exits non-zero with a message if
the build fails (1), the board is unreachable (2), rejects the image (3),
**rolls back to the previous version** (4), or does not come back verified in
time (5).

**Image size guard.** The scene library and the drive-mode `cobra.csv` live
in the tail of the slot an update goes to, so an image may be at most 1472 KB
(`slot size - 512 KB`). `/api/version` reports that limit as `image_max`
(and `csv_from`, where the CSV store starts); `deploy.py` takes it from
there, prints the headroom on every deploy ("image 1225 KB, limit 1472 KB:
246 KB to spare"), and refuses a bigger image before sending anything,
naming what would be lost. The board refuses it too (507, "image would
overwrite stored data") unless the request carries `X-Overwrite-Data: yes`;
`deploy.py --overwrite-data` sends that, so a board can still be recovered
over WiFi with a big image. `--test-image-max BYTES` tries the refusal with
a lower limit on the tool side only.

### Signing

The board only boots an uploaded image that is signed with the project's
private key. The scheme is our own, not ESP-IDF's "signed app images":
on the ESP32-S3, ESP-IDF's signed apps without secure boot only offer RSA-3072
(Secure Boot V2 scheme); its ECDSA scheme is ESP32-only, and PlatformIO's
builder refuses it anyway. So:

- **Key:** `firmware/keys/ota_signing_key.pem`, an ECDSA P-256
  (prime256v1) private key, **not in git** (`firmware/.gitignore` has
  `keys/`). Created with
  `openssl ecparam -name prime256v1 -genkey -noout -out keys/ota_signing_key.pem`
  (the same key type `espsecure.py generate_signing_key --version 1` makes).
  Keep a copy somewhere safe (password manager, encrypted backup). The build
  stops with instructions if it is missing.
- **Build:** `scripts/ota_build.py` (PlatformIO post-script) writes
  `main/generated/ota_pubkey.h` with the public key (65-byte uncompressed
  point, compiled into the firmware), and after linking signs `firmware.bin`:
  `firmware.bin.sig` holds the ECDSA P-256 signature over SHA-256 of the
  whole file, as 128 hex digits (r || s). The build log shows
  `ota_sign: signed firmware.bin (... bytes, sha256 ...)` and the key
  fingerprint. Check a signature by hand with
  `scripts/ota_sign.py verify keys/ota_signing_key.pem .pio/build/esp32s3/firmware.bin .pio/build/esp32s3/firmware.bin.sig`
  (needs Python with `cryptography`; PlatformIO's
  `~/.platformio/penv/.espidf-5.5.0/bin/python` has it).
- **Upload:** `POST /api/ota`, body = the raw `firmware.bin`, `Content-Length`
  required, header `X-Signature: <the 128 hex digits>`. The board streams the
  body into the inactive OTA slot while hashing it, then (1) `esp_ota_end`
  checks it is a complete, valid app image, (2) the signature is checked
  with mbedtls against the compiled-in public key, (3) the project name must
  match; only then is the boot slot switched. It replies with JSON
  (`{"ok":true,...}` or `{"ok":false,"error":...}`, HTTP 4xx/5xx) and reboots
  1 s after a success. An unsigned or wrongly signed image is rejected with
  403 and the boot slot is not touched; after any rejected or broken upload
  the first 4 KB of the inactive slot are erased, so the bootloader (which
  does not check signatures) can never fall back to what was written there. A second upload while one is running
  (or while the reboot is pending) gets 409; an upload in the first 20 s after
  an update (image not yet verified) gets 503. While an upload runs, the web
  server answers nothing else.

What the signature does not do: the bootloader does not check signatures
(no secure boot, no eFuses burnt, nothing irreversible), so anyone with the
board and a USB cable can still flash anything. And any image ever signed
with the key stays acceptable: someone on the LAN who has kept an old signed
`firmware.bin` can upload it again (a downgrade). There is no version
anti-rollback.

**If the key is lost:** the boards keep running and keep refusing OTA images
signed with any other key. Make a new key (command above), rebuild, and flash
each board **once over the cable** (see "First flash"); from then on OTA
works with the new key. If the key leaks, do the same: the old public key is
compiled into the running firmware, so only a new firmware built with a new
key stops the leaked one from being accepted.

### Rollback

ESP-IDF app rollback is on (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`). A new
image boots in "pending verify". The firmware marks it valid only after it
has started the web server and the USB host tasks and then run for 20 s
since boot (`ota.c`). If it resets before that (crash, panic, watchdog,
brown-out, power cut), the bootloader returns to the previous image on the
next boot and the failed slot is marked invalid (`/api/version` then shows
the old version and `rolled_back_from`). If the web server or USB host have
not come up after 60 s, the firmware rolls back on its own. An image that
hangs without resetting and without blocking that check is not caught.
`deploy.py` reports a rollback as "board rolled back to previous version".

The status page header and its "Firmware" table show the running version,
slot, whether it is still pending verification, and the last upload result.

## Status page

Join the `cobra-bridge-XXXX` network and open `http://192.168.4.1/`. It
refreshes every 2 seconds and shows: USB state and VID:PID, remote firmware,
channel, mode and battery, the module table (type, bank, channel, batteries,
signal, igniter mode and voltage, key, armed, continuity per cue, when last
heard; modules not heard for 30 s are dimmed), the remote's script state
when one is started or running, a "Script progress" table (from the 0x46
frames: running, script, elapsed time, next event, the last frame), a
"Fired cues" table (per channel: cues
fired, last fired, when read, and the number of reads since boot), a
"Fired this session" table (channel, cue, source, since, whether the
remote has listed it yet, and why it was last cleared), a "Scripts" table (one row per script: id,
name, trigger, events, length, groups, events read), frame counters,
watchdog and connection events, and the last 50 frames in hex with direction
and time since boot.

Signal is shown as negative dBm; lower numbers are better (verified.md).
Batteries are the remote's 0-9 levels.

A "Bluetooth" table shows the advertised name, whether a client is
connected (with its MTU), and how many lines were sent and commands received.
A "Control" table shows whether settings, firing and maintenance control are built in, how many
requests were sent and refused, and the last command, its result and the
frame sent. A "Network" table shows the soft-AP and the home-network station
(state, SSID, IP address, RSSI, the access point's BSSID and channel,
hostname) with a link to the WiFi settings, and a "Firmware" table the
running version and OTA state. Over the home network
the same page is at `http://cobra-bridge.local/`.

The footer names the two restart requests, `POST /api/restart` and
`POST /api/restart?hard=1` (text only, no buttons).

The top of the page also shows the status LED's current state in words
(for example `LED: green (remote answering)`), so the page and the light can
be compared.

Both pages share a bar at the top ("Status", "WiFi") and follow the phone's
light or dark setting; wide tables scroll sideways on a phone. Under the
LED line, "Home WiFi" sums up the station in one line (connected to which
network and its address, connecting, or can't connect and why) with a link
to the WiFi page. Nothing is loaded from elsewhere: the pages work on the
soft-AP with no internet.

## Status LED

The on-board WS2812 shows whether the remote is on USB and answering. **It
says nothing about armed or safe state, of the remote or of any module.** A
green light does not mean safe and does not mean armed; check the remote and
the modules themselves.

| LED | Meaning |
|---|---|
| Blue, solid | Starting up (WiFi soft-AP and USB host not up yet) |
| Red, slow blink (0.5 s on, 0.5 s off) | No remote on USB: nothing open, including while the watchdog re-opens or re-enumerates |
| Yellow, solid | USB device open, but no valid frame from it since it was opened, or the last one is more than 3 s old |
| Green, solid | Remote answering (valid frame within 3 s) and every module in the table heard within 30 s |
| Green with a short off-blink every 3 s | Remote answering, but the module table is empty or at least one module has not been heard for 30 s |
| Blue and white alternating, 1 s each | Drive mode: the bridge is a USB drive and the host has not yet read all of `cobra.csv` |
| White, solid | Drive mode: the host has read every sector of `cobra.csv` |

In drive mode the remote is not on the bridge's USB at all (the bridge is
the drive), so the two drive-mode patterns replace the others.

The table and timings are in `main/status_led_logic.c` / `.h` (a pure
function, host-tested in `test/test_status_led.c`). The LED runs dim (level
24 of 255). A task polls the shared state about 10 times a second and writes
the LED only when the colour changes; it reads state only and never touches
USB.

Options (`pio run -t menuconfig` -> Cobra bridge):

- `BRIDGE_LED_GPIO` (default 48): the WS2812 data pin. 48 on the ESP32-S3
  Super Mini.
- `BRIDGE_LED_RG_SWAPPED` (default on): the LED on this board takes red
  before green (RGB order), the opposite of a normal WS2812 (GRB). With the
  wrong setting, green shows as red and red as green (blue and yellow look
  right), so check this first if the colours look wrong. Turn it off for a
  board with a normal WS2812.

## Bluetooth LE interface

The bridge also serves its status over Bluetooth LE, so a Mac (and later an
iPhone/iPad app) can read it without joining the soft-AP. It runs alongside
the WiFi soft-AP (software coexistence). Code: `main/ble_link.c` (NimBLE) and
`main/ble_json.c` (the lines; host-tested in `test/test_ble_json.c`).

**Read-only.** The link only reads the shared state. Nothing received over
Bluetooth can cause a transmission to the 18R2: the BLE code does not call
into the USB transmit path at all (`ble_link.c` does not include
`usb_bridge.h`), and the commands below only choose which status lines are
sent back.

**No pairing or bonding.** Anyone in range can connect and read the status
(remote, module table, raw frames, USB devices). That is accepted for
read-only status. Any future feature that writes or changes anything must
first require an authenticated, bonded (LE Secure Connections) link; do not
add one to this unauthenticated service.

One client at a time. Advertising restarts when it disconnects.

### Advertising and GATT

| | |
|---|---|
| Name | `cobra-bridge-XXXX`, same suffix as the soft-AP SSID (in the scan response) |
| Service | `d1221a04-aec7-4c9b-9290-d1d237f1a73b` (in the advertising data) |
| TX characteristic (notify) | `ca92cb9d-05fa-421e-baf2-9f3e1beb4b53`: bridge to client |
| RX characteristic (write, write without response) | `f97195f8-417e-43f9-812b-e622042fce68`: client to bridge |

TX carries newline-delimited compact JSON, one message per line, each line
under 512 bytes (the longest possible, with 40 modules and every counter at
its maximum, is about 450). A line is split across as many notifications as
it needs, each at most MTU - 3 bytes (20 at the default MTU of 23; the bridge
offers 256). A notification never holds bytes of two lines. Clients append
notification payloads and split on `\n`.

### Commands (RX)

ASCII, one per line, ending in `\n` (a `\r` before it and surrounding spaces
are ignored; blank lines are ignored). Lines over 32 bytes are rejected.

| Command | Reply |
|---|---|
| `snapshot` | `bridge`, `remote`, `show`, one `usbdev` per USB device, one `fired` per channel read, `fired_session`, one `fired_cues` per channel in it, one `module` per module, `modules_end` |
| `frames` | one `frame` per logged frame (up to 50, oldest first), then `frames_end` |
| `ping` | `pong` |
| anything else | `{"t":"error","msg":"unknown command","cmd":"..."}` (or `"command too long"`) |

### When lines are sent

- **On subscribe** (client turns on TX notifications): `hello`, then a full
  snapshot as for `snapshot`.
- **Changes:** about 4 times a second the bridge compares each `bridge`,
  `remote` and `module` line with the last one sent (leaving out uptime, ages
  and frame counters, which change all the time) and sends the ones that
  changed. If a module was added or removed, it sends the whole module list
  and `modules_end` again. The `show` line changes about every 100 ms while
  a script plays; it is sent at most 5 times a second (in practice at each
  check, about 4).
- **Heartbeat:** a `bridge` line at least every 5 s, so a client can tell a
  dead link (nothing for 15 s) from a quiet one.

### Messages

Every line is a JSON object; `t` is the message type. Times are
milliseconds; `up_ms` is the bridge's uptime, fields ending `_ago_ms` /
`_age_ms` / `heard_ms` are how long ago, at the moment the line was built.
`null` means not known yet. Examples are real output of `ble_json.c` for the
same state as the page rendered by `make -C test page`.

**hello**: `v` protocol version (1), `fw` firmware (project) name, `fw_ver`
firmware version (git describe), `device` the device id (see "Device id"), `up_ms`, `read_only` and `control`: false
and `"settings,firing"` (or `"settings"`, `"firing"`) when the firmware has
the HTTP control path (see "Control"), true and `"none"` otherwise. The Bluetooth link
itself is read-only either way.

```
{"t":"hello","v":1,"fw":"cobra_bridge","fw_ver":"d8d8ed6-dirty","device":"0123456789ab","up_ms":1530900,"read_only":false,"control":"settings,firing"}
```

**bridge**: `up_ms`; `usb` (`starting`, `waiting`, `open`, `reenumerating`,
`error`); `vid`, `pid` of the open device (hex strings, or null); `led`
(`starting`, `no_remote`, `not_answering`, `answering`, `modules_stale`;
`drive_waiting`, `drive_read` in drive mode) and
`led_words` (as on the page; the LED says nothing about armed/safe);
`opens`; `first_rx_ms` (boot to the first valid frame, null until then);
`rx`, `tx` (valid frames), `junk` (bytes); `last_rx_ago_ms`;
`refused` (transmissions refused by the policy table), `tx_err`, `watchdog`
(trips); `modules`, `stale` (entries in the table, of which not heard for
30 s); `open_err` (last USB open error name or null) and `open_err_ago_ms`.

```
{"t":"bridge","up_ms":1530900,"usb":"open","vid":"2504","pid":"0300","led":"modules_stale","led_words":"green, off-blink every 3 s (remote answering; no modules listed or a module not heard for 30 s)","opens":2,"first_rx_ms":2350,"rx":1534,"tx":41,"junk":0,"last_rx_ago_ms":900,"refused":0,"tx_err":0,"watchdog":1,"modules":2,"stale":1,"open_err":"ESP_ERR_NOT_FOUND","open_err_ago_ms":130900}
```

**remote**: `type` (raw device type, 1 = 18R2), `type_name`, `fw`
(firmware, e.g. `6.1.9r`); `channel`, `mode` (`TEST`, `ARMED` or
`unknown`), `mode_raw`, `battery` (0-9), `status_hex` (bytes 8-15 of the
last 0x41 as hex, meaning mostly unknown; for diffing), `status_age_ms`;
`hb`: the last
0x30 heartbeat bytes `device`, `module`, `fired`, `extra` (raw values, see
"Acknowledging").

```
{"t":"remote","type":1,"type_name":"18R2","fw":"6.1.9r","channel":0,"mode":"TEST","mode_raw":1,"battery":9,"status_hex":"00 00 00 00 01 00 65 c3","status_age_ms":400,"hb":{"device":0,"module":2,"fired":0,"extra":32}}
```

**show**: script progress from the remote's 0x46 frames (see "Script
progress" under "Control"). `running` (a 0x46 within the last second),
`script` (id the bridge last sent play for, or null), `elapsed_cs`
(hundredths of a second), `next_event` (null when finished), `age_ms` since
the last 0x46, `count` (0x46 frames since the USB open), `raw` (the last
0x46 in hex). The numbers are null, and `raw` null, before any 0x46.

```
{"t":"show","running":true,"script":0,"elapsed_cs":483,"next_event":3,"age_ms":40,"count":48,"raw":"46 13 01 01 00 00 01 e3 00 00 03 00 00 00 00 00 05 57 9e"}
```

**module** (one per module): `id`, `type` (`18M`, `36M`, ..., `WSQP`,
`AUDIOBOX`), `bank` (`A`-`E` for a bank of a 36M-90M, else null),
`channel`, `batt` (two 0-9 levels), `signal_dbm` (negative; closer to 0 is
stronger), `igniter` (`eMatch` or `clip-on`), `volts`, `key` (`ARM` or
`TEST`), `armed` (bool), `cont` (cue numbers 1-18 with continuity),
`heard_ms` (since this record was heard), `stale` (not heard for 30 s; the
values are the last ones heard; the entry is dropped after 5 minutes).

```
{"t":"module","id":0,"type":"36M","bank":"A","channel":0,"batt":[9,9],"signal_dbm":-7,"igniter":"clip-on","volts":14.8,"key":"TEST","armed":false,"cont":[2,18],"heard_ms":3099,"stale":false}
{"t":"module","id":2,"type":"18M","bank":null,"channel":0,"batt":[8,8],"signal_dbm":-22,"igniter":"clip-on","volts":9.0,"key":"TEST","armed":false,"cont":[1],"heard_ms":42100,"stale":true}
```

**modules_end**: `n` (entries in the table) and `ids`, the complete list
of module ids. A client should drop any module whose id is not listed.

```
{"t":"modules_end","n":2,"ids":[0,2]}
```

**usbdev** (one per device the USB host library has enumerated): `addr`,
`vid`, `pid` (hex strings), `class` (bDeviceClass), `speed` (`low`, `full`,
`high`), `parent` (hub address, 0 = root port, null = unknown), `port`,
`ifaces` (interface classes, up to 6), `n_if`, `mfr`, `product`, `cobra`
(true for 2504:0300). A device that could not be opened has only `addr` and
`err`.

```
{"t":"usbdev","addr":3,"vid":"2504","pid":"0300","class":2,"speed":"full","parent":1,"port":4,"ifaces":[2,10],"n_if":2,"mfr":"COBRA FIRING SYSTEMS","product":"COBRA 18R2","cobra":true}
```

**frame** (reply to `frames`): `t_ms` (uptime when logged; `t` is taken by
the message type), `dir` (`rx` or `tx`), `len` (real frame length), `hex`
(first 40 bytes at most), `cut` (true if longer than 40). **frames_end**:
`n` frames sent.

```
{"t":"frame","t_ms":1530000,"dir":"rx","len":9,"hex":"30090101000200205d","cut":false}
{"t":"frames_end","n":50}
```

**pong**: `up_ms`. **error**: `msg` and `cmd` (the offending line, cut to
32 characters, non-printable bytes as `?`).

```
{"t":"pong","up_ms":1530900}
{"t":"error","msg":"unknown command","cmd":"arm"}
```

### Mac reader: tools/ble_status.py

Python 3 with [bleak](https://github.com/hbldh/bleak), in a virtualenv:

```
python3 -m venv .venv                       # at the project root (git-ignored)
.venv/bin/pip install -r tools/requirements.txt
.venv/bin/python tools/ble_status.py        # summary of remote and modules
.venv/bin/python tools/ble_status.py --json     # raw JSON lines
.venv/bin/python tools/ble_status.py --frames   # also the raw frame log
.venv/bin/python tools/ble_status.py --watch    # keep printing changes (Ctrl-C)
.venv/bin/python tools/ble_status.py --selftest # reassembly and formatting, no Bluetooth
```

It scans for the service UUID (or a name starting `cobra-bridge-`),
connects, subscribes, sends `ping` then `snapshot` (the `pong` marks where the
requested snapshot starts), and prints it. The first run triggers the macOS
Bluetooth permission prompt for the app running Python. Exit codes: 2 no
bridge found, 3 Bluetooth off or permission denied, 4 timed out or link lost.

## Wiring for host mode: open questions

Observed on the bench: the 18R2 powers its USB port only while booting. Once
booted it is a USB device and supplies nothing, so the bridge needs its own
5 V supply (a power bank is enough), and that 5 V should also reach the
remote's VBUS pin.

**Working bench setup (verified):** a USB-C hub with a charging port.
Charger or power bank into the hub's charging port, the ESP32 board on the
hub's host ("PC") connector, and the 18R2 on one of the hub's device ports
(a USB-C port needed an A-to-C OTG adapter for the remote's cable). The hub
powers the board and the remote's side, and the bridge opens the 18R2 through
it. With the board on any other hub port the host sees no devices at all.

On-board checks done so far: boot, soft-AP, status page and the status LED
(blue at start, red blink with no remote, green with the remote answering)
all work on a HW-747 board, including USB host mode through a hub. The
default red/green order is right for it.

None of this has been checked on the board. These are the things to find out,
and how.

### 1. Powering the board

When the USB-C port is the host port, nothing powers the board through it.
Candidates:

- **5V pad.** Normally the input to the board's 3.3 V regulator. Feed a
  regulated 5 V supply here.
- **B+ / B- pads.** Presumably for a single-cell lithium battery. Whether the
  board has a charger, a protection circuit, or a boost to 5 V is not known;
  do not assume B+ produces 5 V anywhere.

Never feed 5 V into the 5V pad while the board is also plugged into a
computer: depending on question 2, the two supplies may be tied together.

### 2. Does 5 V on the 5V pad reach the USB-C VBUS pin?

Unknown. On boards of this kind the USB-C VBUS line reaches the 5V pad either
directly, through a Schottky diode (VBUS to 5V only), or through a fuse. Only
a direct link or a fuse would put 5 V on the port when powering from the pad.

How to check, board unpowered, nothing connected:

1. Get at the USB-C VBUS pins: a USB-C breakout board or a cut cable is
   easiest (VBUS is pins A4/A9/B4/B9 of the receptacle).
2. Multimeter in diode mode, red on VBUS, black on the 5V pad, then reversed.
   - About 0 V both ways (or continuity beep): direct link or fuse.
   - About 0.2-0.4 V one way and open the other: a diode. 5 V fed into the
     5V pad will then **not** appear on VBUS.
3. Then, with a current-limited 5 V supply (for example 100 mA) on the 5V pad
   and GND, measure VBUS to GND on the breakout.

If VBUS stays at 0 V, 5 V has to be brought to the port's VBUS separately, for
example through a USB-C breakout or an adapter with a power input.

### 3. Does the 18R2 need VBUS before it enumerates?

Unknown. It runs on its own batteries, but USB self-powered devices are
expected to watch VBUS and only connect when it is present, so it is likely.
The test: with the board powered and the 18R2 attached, measure VBUS at the
18R2 end; if it is absent and the log never shows `USB device enumerated`,
supply VBUS (question 2) and try again.

### 4. USB-C CC pins and the cable

The board's USB-C is wired as a *device* port. It most likely has 5.1 kΩ
pull-down resistors (Rd) on CC1 and CC2, which ask a host to supply power; it
has no USB-C controller that could act as a host (Rp pull-ups, VBUS switch).
In host mode the ESP32-S3 does not read CC at all, so for this board the CC
pins only matter to whatever is on the other end:

- **USB-C (male) to USB-A (female) OTG adapter** on the board, then the cable
  normally used between the 18R2 and a computer. The adapter itself contains
  an Rd, the remote side has no CC, and VBUS passes straight through. This is
  the most predictable route, provided VBUS is present (question 2).
- **USB-C to USB-C cable** (only if the 18R2 has a USB-C socket, which is not
  known): both ends would present Rd and neither Rp, so a remote that waits
  for a USB-C source before connecting may never connect. Avoid unless the
  other options fail.

### 5. Recovering a silent remote

verified.md records the 18R2 going silent while still enumerated, and only a
physical unplug/replug brought it back. On the bench (18R2 behind a
self-powered hub) the same happened after a software restart: the remote
enumerated and opened but sent nothing and every write failed, while a cold
power-up worked at once. Closing and re-opening the CDC device did not help;
root port power cycles did. So the firmware:

1. **At every boot** installs the USB host with the root port unpowered and
   holds it off for `BRIDGE_USB_PORT_OFF_MS` (menuconfig -> Cobra bridge,
   default 1500 ms) before powering it on. This covers crashes, panics and
   watchdog resets.
2. **Before a planned restart** (after an OTA upload) `usb_bridge_shutdown()`
   drops DTR/RTS, closes the CDC device, powers the root port off and waits
   the same time, so the remote sees the host leave. It is bounded: if the
   USB task does not answer within 2 s the port is powered off anyway and
   the restart goes ahead.
3. **While open**, no valid frame for 5 s (watchdog) or any failed USB write
   ends the session at once (no more writes to a dead link) and the root
   port is power cycled straight away: off for `BRIDGE_USB_PORT_OFF_MS`
   with `usb_host_lib_set_root_port_power()`, then on. The USB Host Library
   drops the hub and everything behind it and enumerates them again, with a
   bus reset. After power-on the hub gets 3 s to enumerate before the next
   open; failed opens meanwhile are not counted as failures.
4. If the remote is still silent after that, further cycles in the same
   recovery wait 5 s, 10 s, 20 s, then 30 s (repeating) after the previous
   one. If the 18R2 has not come back at all 20 s after a cycle, that counts
   as silent too. The first valid frame ends the recovery; an unplug
   (`device disconnected`) also resets it.

The page's "USB host" table shows the recovery state (power cycles so far,
when the last one was, when the next is allowed), root port power cycles
since boot, sessions ended by a failed write, and "first frame after boot"
(also `first_rx_ms` in the `bridge` status line).

While the 18R2 is not open, the firmware tries `cdc_acm_host_open()` for
2504:0300, at any address, every 2 s, whatever else enumerates. It does not
open other CDC-ACM devices. The page's "USB host" and "USB devices seen"
sections show the open attempts and last error, the CDC driver's
new-device callbacks, the host library's event flags, and every device the
host library has enumerated (address, VID:PID, class, speed, parent hub and
port, interface classes, strings), with an estimate of the 8 host channels
in use (1 per device, +1 per hub, +3 for the open 18R2).

What the stack can **not** do: remove 5 V from VBUS. The root port power state
is internal to the USB controller; this board has no VBUS switch for it to
drive. With a self-powered hub the remote keeps its 5 V regardless. If a
port power cycle ever proves not enough, the fix is external hardware: a
high-side load switch (or P-MOSFET) between the 5 V supply and the port's
VBUS, controlled by a spare GPIO, switched off in `recover_power_cycle()`.

## Bring-up checklist

Remote disarmed, no e-matches or product on any module, as in the project
README. UART adapter connected. Log lines below are what the code prints;
`...` stands for timestamps and varying values.

1. **Boot, nothing on the USB-C port.**
   ```
   I (...) main: cobra bridge milestone 1 (read-only); chip rev 0.x, 2 core(s), flash 4 MB
   I (...) web: WiFi soft-AP up: SSID "cobra-bridge-XXXX", password "..."
   I (...) web: status page: http://192.168.4.1/
   I (...) ble: advertising as "cobra-bridge-XXXX" (read-only status, no pairing)
   I (...) usb: waiting for a CDC-ACM device (18R2 is 2504:0300)
   ```
   Check the reported flash size. The LED is blue briefly, then blinks red.
   Join the WiFi network; the page shows `waiting for device`.
2. **Measure VBUS** at the port with the board powered as you intend to run
   it (questions 1 and 2). Expect about 5 V.
3. **Plug in the 18R2** (switched on, TEST mode).
   ```
   I (...) usb: USB device enumerated: VID 0x2504 PID 0x0300
   I (...) usb: opened COBRA 18R2 (2504:0300)
   ```
   followed by the descriptor dump. If nothing appears, go back to questions
   2 to 4. Every enumerated device, the 18R2 or not, is listed under "USB
   devices seen" on the page.
4. **Session.** Expect, within a few seconds (heartbeats with no flags are
   logged only at debug level):
   ```
   I (...) usb: TX 61 61  (request device info)
   I (...) usb: RX 61 13 01 01 01 06 01 09 72 ...  (device info)
   I (...) usb: remote: type 1, firmware 6.1.9r
   I (...) usb: RX 30 09 01 01 01 01 00 20 5d  (change notice)
   I (...) usb: TX 31 01 01 00 33  (ack status change)
   I (...) usb: TX 66 66  (request device status)
   I (...) usb: RX 41 10 01 01 ...  (device status)
   I (...) usb: TX 60 60  (status pingback)
   I (...) usb: TX 63 63  (request module refresh)
   ... about 5 s ...
   I (...) usb: module walk (after refresh)
   I (...) usb: TX 6c ff ff 6a  (request module data)
   I (...) usb: RX 45 13 01 01 ff fe ...  (module data)
   ...
   I (...) usb: module walk ended (end marker): N record(s) returned, N in the table
   ```
   The first walk may not list every module (only those that reported since
   the refresh). Later walks follow heartbeats with the module byte set and
   fill the table in.
   The exact interleaving depends on when the heartbeat arrives. The page
   should show the remote and module table matching the remote's and modules'
   own displays.
5. **Change something** (channel on the remote, a module key OFF/TEST): a
   0x30 with flags set, an ack if any byte is exactly 1, and a fresh status
   read or module walk. Switch a module off: after 30 s its row is dimmed as
   "not heard for N s", after 5 minutes it disappears.
6. **Unplug and replug** the 18R2: `device disconnected` on the page, then a
   new open and session.
7. **Watchdog**, if the remote goes silent on its own (or switch the remote
   off while plugged in, which may instead look like a disconnect):
   ```
   W (...) state: event: watchdog: no valid frame for 5 s; root port power cycle 1 (off 1500 ms)
   W (...) state: event: remote answering again after 1 root port power cycle(s)
   ```
   Note whether the remote comes back after the port power cycle. That
   answers whether a VBUS switch is needed (section 5).
8. **Refusal counter** on the page stays at 0.
9. **WiFi and OTA** (not yet tried on hardware). After the cable flash the
   log shows `ota: firmware <version> (built ...) on ota_0, state undefined;
   OTA key <fingerprint>`. Save the home network on `http://192.168.4.1/wifi`;
   expect `sta: connected, IP ...` and the page at `http://cobra-bridge.local/`.
   From the Mac: `python3 tools/deploy.py --status`, then
   `python3 tools/deploy.py`; it should end with `OK: ... verified` and the
   board on `ota_1`. To see a rejection without risk, upload with a wrong
   signature: `curl -X POST --data-binary @.pio/build/esp32s3/firmware.bin
   -H "X-Signature: $(printf '0%.0s' {1..128})" http://cobra-bridge.local/api/ota`
   should answer 403 and the board keeps running its image.

Every 30 s the UART also prints one summary line:

```
I (...) main: usb open | rx 312 tx 18 junk 0 refused 0 | modules 3 (0 not heard recently) | watchdog trips 0
```
