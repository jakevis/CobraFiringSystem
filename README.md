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
- USB host hardware: the classic ESP32 in the Core2/Tough has no USB host
  port, so it needs a MAX3421E host module, or an ESP32-S3 board instead.

## Safety

This is pyrotechnic firing equipment. Ground rules for all work here:

- Protocol work is done with the remote **disarmed** and **no modules with
  e-matches or product connected**.
- Listen before talking. Nothing is written to the remote until the traffic
  is understood.
- The bridge never bypasses the remote's own arming key and fire controls.
