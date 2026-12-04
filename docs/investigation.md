# Investigation plan

Goal of this phase: learn the 18R2's serial protocol well enough to read
status, and find the safest way to load scripts. No product code yet.

## Verified vs assumed

**Verified** (read from USB descriptors on a Mac, nothing sent):

- The device enumerates as `COBRA FIRING SYSTEMS` / `COBRA 18R2`,
  VID 0x2504, PID 0x0300.
- It is a USB **device** exposing standard CDC-ACM (one comm interface, one
  data interface). macOS binds its stock serial driver.

**Not yet known:**

- Whether those descriptors come from the 18R2 itself or from a chip inside
  the Control Panel OTG harness. This decides the hardware:
  - Descriptors from the 18R2: the ESP32 must be a USB host (ESP32-S3).
  - Descriptors from a bridge chip in the harness: there is a plain UART on
    the remote side that any ESP32 can tap, including RX-only.
- Baud rate (irrelevant if it is native USB CDC), framing, checksums,
  handshake, command set.
- Whether the remote sends status unprompted or only when polled.
- How scripts get onto the remote over this link, if at all.

## Step 1: passive listening (Mac as host)

The Mac is already a working USB host for the link, so no logic analyser is
needed to start.

```
tools/capture.py idle-disarmed
```

The tool opens the port read-only, timestamps every chunk, and takes typed
markers. Run one capture per action, each from a fresh start:

| Label              | Action during capture                                  |
|--------------------|--------------------------------------------------------|
| `connect-idle`     | Plug in, do nothing for 60 s                           |
| `power-cycle`      | Start capture, then power the 18R2 on                  |
| `module-key`       | Turn a module's key OFF -> TEST, wait, back to OFF     |
| `sync`             | Press SYNC                                             |
| `channel-change`   | Change channel up and down                             |
| `menu`             | Walk the menus                                         |

Rules for every capture: no e-matches or product on any module, and type a
marker at the moment of each physical action.

**Result:** the remote repeats one unacknowledged status-change notice and
nothing else, whatever happens on the remote or modules. Details have to be
requested. See [protocol.md](protocol/overview.md).

## Step 2: learn what the host sends

Without the Android app in hand, options in order of preference:

1. Read the official Control Panel APK to see the frames it builds and how
   it parses replies.
2. Borrow an Android device once, run the real app, and capture USB traffic.
3. Only as a last resort, probe the remote with guessed read-only queries.

## Step 3: harness inspection

Photos of the OTG harness (both ends, any moulded lump, part numbers) and a
note of which cable was used for the capture above. If the harness has a
bridge chip, measure the remote-side connector: pinout, idle voltage, then
baud by shortest pulse width.

## Scripts ("scenes")

Two candidate routes, to be compared once step 2 is done:

- **Over the serial link**, if the Control Panel protocol supports it.
- **As a file**, if the 18R2 loads scripts from a USB flash drive: an
  ESP32-S3 can present itself as a flash drive holding a script the phone
  wrote. This avoids writing to the control protocol at all. Needs checking
  against the 18R2 manual and a real exported script file.

Either way the human loads and starts the script at the remote.
