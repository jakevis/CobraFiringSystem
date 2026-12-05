# CobraFiringSystem

An unofficial bridge between a COBRA 18R2 remote and a phone, using an ESP32
(M5Stack Core2 / Tough) in place of the Android tablet that the official
COBRA Control Panel app needs.

Not affiliated with or endorsed by COBRA Firing Systems. Early days: nothing
here controls anything yet.

## Idea

```
18R2 remote  <--USB-->  ESP32 (USB host)  <--BLE / WiFi-->  phone (web or app UI)
```

The official Control Panel talks to the 18R2 over a USB OTG cable, with the
Android device as the USB host. The ESP32 takes the host role and re-exposes
the link wirelessly to any phone.

## What is known so far

Read from the USB descriptors only (no data sent to the remote):

| Field        | Value                              |
|--------------|------------------------------------|
| Vendor       | `COBRA FIRING SYSTEMS` (VID 0x2504)|
| Product      | `COBRA 18R2` (PID 0x0300)          |
| Interface 0  | CDC Communications, ACM (class 2/2), 1 endpoint |
| Interface 1  | CDC Data (class 10), 2 endpoints   |

So the remote is a standard USB CDC-ACM serial device. It shows up as
`/dev/cu.usbmodem*` on macOS with no driver.

## Open questions

- The serial protocol itself: framing, baud (if it matters), handshake.
- Whether the remote speaks first or waits for the host.
- USB host wiring on the chosen board (below): supplying 5 V to the port, and
  whether the 18R2 needs to see bus power before it enumerates.

## Hardware

- **Bridge:** ESP32-S3 Super Mini (HW-747 V0.0.2). The S3 has native USB
  host, BLE and WiFi.
- Its single USB-C port becomes the link to the 18R2, so flashing after the
  first load is over the air, and debug logs come out of the TX/RX pins.
- In host mode the board does not power the port by itself; 5 V is fed in on
  the 5V pin (battery pads B+/B- are also available).

## Goals

1. Read status from the 18R2 (modules, continuity, battery, signal, mode) and
   show it on a phone.
2. Write scripts ("scenes") to the 18R2 from the phone.
3. Optionally forward status from the phone to an internet endpoint.

## Approach to scope

The protocol is documented in full: everything the official Control Panel
software can send or decode, including firing, sequencing and arming
messages. See [docs/protocol/](docs/protocol/) and
[docs/script-format.md](docs/script-format.md).

What the bridge and phone app actually *do* with that is a separate, explicit
policy decided feature by feature as the software is built:

- **Arming is always a person at the hardware.** Verified on firmware
  6.1.9: the 18R2 ignores the arm command over USB, and each module also
  needs its key turned to ARM. Nothing fires unless someone has pressed ARM
  on the remote and keyed the module.
- Because of that, the phone app may be allowed everything else the official
  software can do: settings, script control and firing. The firmware still
  holds the table of messages that exist to be sent; the app cannot widen it.
- The bench control path on the bridge is unauthenticated, for a trusted
  network. The phone app's control channel will be paired.
- The serial link has no authentication, so the bridge's policy table is the
  only gate between the phone and the remote.
- Firmware updates are signed. WiFi is allowed for updates and downloads.
- The internet endpoint only receives status. The bridge never fetches
  commands from it.

## Safety during development

This is pyrotechnic firing equipment.

- Protocol work is done with the remote **disarmed** and **no e-matches or
  product connected** to any module.
- Listen before talking. Nothing is written to the remote until the traffic
  is understood.

See [docs/investigation.md](docs/investigation.md) for the capture plan.
