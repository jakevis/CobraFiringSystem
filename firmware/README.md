# Bridge firmware, milestone 1

ESP32-S3 firmware that acts as USB host to a COBRA 18R2 remote, holds the
read-only status conversation described in
[../docs/protocol/verified.md](../docs/protocol/verified.md), and shows the
result on a phone browser over the board's own WiFi.

Scope of this milestone:

- USB host to the 18R2 (CDC-ACM, VID 0x2504 PID 0x0300).
- Read-only session: acknowledge change notices, request device info and
  status (with pingback), keep a module table (see "Module list" below).
- One status page on a WiFi soft-AP. Logs on the UART pads.
- No BLE, no phone app, nothing that sets, arms or fires.

**Status: builds, host unit tests pass. Not yet run on hardware.** Nothing
below about the USB wiring has been tried; the open questions are listed as
questions.

## What it can send

Exactly six messages, fixed at compile time in
`components/cobra_proto/cobra_proto.c` (`POLICY[]`):

| Opcode | Payload | Meaning |
|---|---|---|
| 0x31 | 3 bytes, each 0 or 1 | acknowledge change notice (see "Acknowledging" below) |
| 0x60 | none | status pingback (after each 0x41) |
| 0x61 | none | request device info |
| 0x63 | none | request module refresh (at connect; optionally periodic) |
| 0x66 | none | request device status |
| 0x6C | 2 bytes (module id) | request module data |

### Acknowledging

The bytes of the 0x30 heartbeat are not plain 0/1 flags: the module byte reads
0, 1 or 2 and changes by itself, and the device byte has been seen as 1 with
module 2. Acks have only ever been sent with 0/1 values, so the bridge sends 1
for a byte that is exactly 1 and 0 for anything else, and sends no ack at all
when no byte is exactly 1 (`cobra_ack_payload()`): `00 01 00` gives
`31 00 01 00`, `01 02 00` gives `31 01 00 00`, `00 02 00` gives nothing.

`cobra_build_tx()` is the only way to build an outbound frame and refuses
anything else (wrong opcode, wrong length, 0x31 flag above 1).
`bridge_transmit()` in `main/usb_bridge.c` is the only function that writes
to the USB device; a refusal is logged on the UART, counted and shown on the
page. The web page has one URI (`GET /`), no forms, and cannot trigger a
transmission. Widening the table is a deliberate code change, per the
project README.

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
  5 s). `BRIDGE_PERIODIC_REFRESH_S` adds a refresh-wait-walk cycle on a timer;
  it defaults to 0 (never), because whether a refresh disturbs the remote is
  not known yet.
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
  sdkconfig.defaults        flash size, UART console, partition table
  partitions.csv            single 1.9 MB app partition (4 MB flash)
  dependencies.lock         pinned managed components (tracked)
  scripts/git_ceiling.py    build workaround, see "Build" below
  components/cobra_proto/   protocol core: plain C, no ESP-IDF dependency
  main/
    main.c                  start-up, 30 s summary line on the UART
    usb_bridge.c            USB host, CDC-ACM, session, watchdog
    bridge_state.c/.h       shared state for the page (mutex)
    page.c/.h               the HTML page (host-buildable)
    status_led_logic.c/.h   status LED meanings: state -> colour (host-buildable)
    status_led.c/.h         status LED task and WS2812 driver (RMT)
    web.c                   soft-AP and HTTP server
    Kconfig.projbuild       soft-AP password override, module list timings, LED pin/order
  test/
    test_cobra_proto.c      host unit tests (frames from verified.md)
    test_status_led.c       host unit tests for the status LED states and blinking
    render_page.c           renders the page on the host for review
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
                            # status LED states and blink timing
make -C test page           # writes test/build/page.html from the verified session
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
Over-the-air updates are not part of this milestone.

## Logs (UART)

Logs go to UART0 at 115200 8N1. On ESP32-S3, UART0 defaults to GPIO43 (TX)
and GPIO44 (RX); the board's pads labelled TX and RX are expected to be those,
but check against your board before relying on it. Use a **3.3 V** USB-serial
adapter: adapter RX to board TX, adapter GND to board GND (adapter TX to
board RX only if you want to send to it; nothing reads it). Then:

```
pio device monitor -p /dev/cu.<adapter> -b 115200
```

## Status page

Join the `cobra-bridge-XXXX` network and open `http://192.168.4.1/`. It
refreshes every 2 seconds and shows: USB state and VID:PID, remote firmware,
channel, mode and battery, the module table (type, bank, channel, batteries,
signal, igniter mode and voltage, key, armed, continuity per cue, when last
heard; modules not heard for 30 s are dimmed), frame counters,
watchdog and connection events, and the last 50 frames in hex with direction
and time since boot.

Signal is shown as negative dBm; lower numbers are better (verified.md).
Batteries are the remote's 0-9 levels.

The top of the page also shows the status LED's current state in words
(for example `LED: green (remote answering)`), so the page and the light can
be compared.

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
physical unplug/replug brought it back. The firmware's watchdog:

1. No valid frame for 5 s while open: log it, close the CDC device, open it
   again (DTR/RTS and line coding are set again).
2. Still nothing after that: power the root port off for 1 s and on again with
   `usb_host_lib_set_root_port_power()`. This makes the USB Host Library drop
   the device and enumerate it again, with a bus reset.
3. This repeats (re-open, then port power cycle) for as long as the remote
   stays silent, and every step is listed on the page.
4. Behind a hub, a root port power cycle resets the hub and everything on
   it, so when the latest USB scan shows a hub the watchdog closes and
   re-opens up to 5 times (watchdog trips or failed re-opens in a row)
   before it power-cycles the root port.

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
drive. Whether a bus reset is enough to wake the remote, or whether it needs
VBUS to drop the way an unplug does, is unknown. If it needs VBUS to drop, the
fix is external hardware: a high-side load switch (or P-MOSFET) between the
5 V supply and the port's VBUS, controlled by a spare GPIO, switched off for
about a second in `reenumerate()`.

## Bring-up checklist

Remote disarmed, no e-matches or product on any module, as in the project
README. UART adapter connected. Log lines below are what the code prints;
`...` stands for timestamps and varying values.

1. **Boot, nothing on the USB-C port.**
   ```
   I (...) main: cobra bridge milestone 1 (read-only); chip rev 0.x, 2 core(s), flash 4 MB
   I (...) web: WiFi soft-AP up: SSID "cobra-bridge-XXXX", password "..."
   I (...) web: status page: http://192.168.4.1/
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
   W (...) state: event: watchdog: no valid frame for 5 s; close and re-open (1 of 2)
   W (...) state: event: watchdog: no valid frame for 5 s; port power cycle (2 fails)
   ```
   Note whether the remote comes back after the port power cycle. That
   answers whether a VBUS switch is needed (section 5).
8. **Refusal counter** on the page stays at 0.

Every 30 s the UART also prints one summary line:

```
I (...) main: usb open | rx 312 tx 18 junk 0 refused 0 | modules 3 (0 not heard recently) | watchdog trips 0
```
