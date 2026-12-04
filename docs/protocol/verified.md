# Verified on hardware

What has actually been observed on a real 18R2, as opposed to read from the
app. Everything in the other protocol documents is unverified unless it is
listed here.

## Setup

- 18R2 remote, firmware 6.1.9, in TEST mode, channel 0.
- One 36M on channels 0 and 1, one 18M on channel 2, both keyed to TEST.
- Nothing connected to any cue.
- Host: a Mac, port opened at 115200 8N1. Tool: `tools/probe.py`, which can
  only send the six read-only messages.

## Session (2026-12-04)

Device id bytes are replaced with `xx`.

```
RX  30 09 01 01 01 01 00 20 5d                               change notice
TX  61 61                                                    request device info
RX  61 13 01 01 01 06 01 09 72 00 00 00 03 00 xx xx xx 00 ck device info
TX  31 01 01 00 33                                           acknowledge
TX  66 66                                                    request status
RX  41 10 01 01 00 00 09 01 00 00 00 00 01 00 65 c3          remote status
TX  60 60                                                    status pingback
TX  6c ff ff 6a                                              first module
RX  45 13 01 01 ff fe 00 00 00 00 00 00 00 00 00 ff ff a4 f9 start marker
TX  6c ff fe 69
RX  45 13 01 01 00 00 80 00 00 07 00 00 99 0a 00 00 00 a4 28 36M bank A
TX  6c 00 00 6c
RX  45 13 01 01 00 01 80 00 40 07 00 01 99 0a 00 00 00 a4 6a 36M bank B
TX  6c 00 01 6d
RX  45 13 01 01 00 02 00 00 40 16 00 02 88 0a 00 00 02 a4 ec 18M
TX  6c 00 02 6e
RX  45 13 01 01 ff ff 00 00 00 00 00 00 00 00 00 ff ff a4 fa end marker
RX  30 09 01 01 00 00 00 20 5b                               change notice (flags now clear)
```

Replies arrive within a millisecond or two of the request.

## Confirmed

**Transport**

- Framing, fragment header and the 8-bit sum checksum, in both directions.
- 115200 baud works; the app's 19200 is not required.
- The remote answers requests without any prior handshake.

**0x30 change notice**

- It is a once-a-second heartbeat, not a retry. After the acknowledgement
  the flags drop to `00 00 00` and the notice keeps coming.
- One `31 01 01 00` clears the device and module flags together; the app's
  one-flag-at-a-time sequence is not needed.
- Byte 7 stayed `20` throughout. Meaning still unknown.

**0x61 device info** (19 bytes)

- Byte 4 = 1 for an 18R2.
- Bytes 5-7 = firmware 6.1.9; byte 8 = `72` (ASCII `r`).
- Three device-id bytes sit at 14-16 as the app expects.

**0x41 remote status** (16 bytes)

- Bytes 4-5 = channel (0).
- Byte 6 = battery as a 0-9 level (9), matching the P0-P9 scale in the
  manual.
- Byte 7 = `01` = TEST mode.

**0x45 module record** (19 bytes, not the 17 in the app's demo data)

- The list is bracketed by an `FFFE` start marker and an `FFFF` end marker,
  and walked by sending each returned id back.
- A 36M arrives as two records (ids 0 and 1) that share parent id 0, with
  channels 0 and 1. The parent id really is at bytes 15-16.
- Type bits decode correctly: byte 6 bit 7 set with byte 7 top bits clear is
  a 36M; the 18M has byte 6 bit 7 clear.
- Bytes 10-11 = channel (0, 1, 2), matching how the modules are set.
- Byte 12 = two battery levels as nibbles on the same 0-9 scale (9/9 on the
  36M, 8/8 on the 18M).
- Byte 9 bit 7 clear with the module keyed to TEST.
- Bytes 6-8 low bits all zero with nothing wired: no continuity.
- Byte 9 low 7 bits = signal strength as dBm without the minus sign, so
  **lower is better**. Readings were 7 (36M) and 22 (18M) with the modules
  right next to the remote. The app's rule that 70-99 is "good" is wrong and
  must not be copied. Modules can relay for each other; how a relayed
  module's reading behaves is not yet known.
- Byte 13 = `0a` on all modules, decoded as eMatch mode at 14.8 V. The
  modules' own displays show 14.8, so the voltage bits are confirmed.

## Observed but not yet understood

- Byte 17 of every 0x45 record is `a4`, including the markers. Not read by
  the app.
- Device info bytes 9-13 read `00 00 00 03 00`. The app's reading is script
  id 3 and script count 0, which looks off by one field.
- Remote status bytes 12 and 14 (`01`, `65`).

## The remote can go silent

After about 20 minutes plugged in, during which the antenna was attached and
channels were changed on the remote, the 18R2 stopped sending anything over
USB and ignored all requests, while still enumerated. Toggling DTR/RTS and
changing baud did not help. Unplugging and replugging the USB cable restored
it immediately. Cause unknown. The bridge needs a watchdog on the heartbeat
and a way to re-enumerate the port.

## Not yet tested

Continuity with a cue bridged, armed state, script read-back, every config,
arming and firing message.
