# Verified on hardware

What has actually been observed on a real 18R2, as opposed to read from the
app. Everything in the other protocol documents is unverified unless it is
listed here.

## Setup

- 18R2 remote, firmware 6.1.9, in TEST mode, channel 0.
- One 36M on channels 0 and 1, one 18M on channel 2, both keyed to TEST.
- Nothing connected to any cue.
- Host: a Mac, port opened at 115200 8N1. Tool: `tools/probe.py`, which can
  only send read-only requests.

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

## Script load and read-back (2026-12-04)

`examples/cobra.csv` (one script, "BridgeTest", five events, last at 5.00 s)
was loaded from a USB drive at power-on. All cue LEDs went green, so firmware
6.1.9 accepts the documented CSV format, CRLF line endings included.

After the load:

- Device info bytes 9-13 changed from `00 00 00 03 00` to `00 00 00 04 01`.
  Byte 13 is the script count (0, then 1). Byte 12 went up by one, so it
  looks like a load counter or script-set id rather than a script id.
- Remote status byte 13 changed from `00` to `01`.

`48 ff 47` (first script) was answered with a script header in **two
fragments**:

```
RX  44 2d 01 02 00 00 ff 00 00 00 00 ff 00 ff ff 00 00 05 00 00 01 f4
       00 00 ff 00 00 00 05 00 00 00 00 00 42 72 69 64 67 65 54 65 73 74 5b
RX  44 07 02 02 00 14 be
```

- **Fragment checksums are chained.** Fragment 1's checksum is the plain sum
  of its bytes. Fragment 2's checksum is fragment 1's checksum plus the sum
  of fragment 2's bytes (`5b` + `63` = `be`). A second request gave
  `44 07 02 02 00 28 d2`, which fits the same rule. Only two-fragment
  messages have been seen.
- The message data is the fragments' data joined: 40 + 2 bytes here.
- The header carries the script number (0), event count (5), the name in
  ASCII, and a length of `01f4` = 500 for a 5.00 s script, so length is in
  **hundredths of a second**.
- The last two data bytes read `00 14`, `00 28`, then `00 28` again on
  three requests. Meaning unknown; the `00` may just end the name.
- Asking for the script after the last (`48 00`) returns a single-fragment
  0x44 with id `ff`: end of list.

The five events were then read with 0x49, one reply each:

```
TX  49 00 ff ff 47
RX  65 1e 01 01 00 00 00 00 00 00 64 00 00 00 00 00 01 00 00 02
       74 65 73 74 20 41 31 00 00 3e                             1.00 s ch 0 cue 1  "test A1"
RX  65 1e 01 01 00 00 01 00 00 00 c8 00 00 00 00 00 02 00 00 03 ...  2.00 s ch 0 cue 2
RX  65 1e 01 01 00 00 02 00 00 01 5e 00 01 00 00 00 01 00 00 04 ...  3.50 s ch 1 cue 1
RX  65 21 01 01 00 00 03 00 00 01 f4 00 02 00 00 00 01 00 00 05 ...  5.00 s ch 2 cue 1
RX  65 22 01 01 00 00 04 00 00 01 f4 00 02 00 02 00 00 00 00 06 ...  5.00 s ch 2 cue 18
```

- Every field matches the CSV: the read-back is a faithful round trip.
- Event time is in **hundredths of a second** (the app treats it as tenths).
- Each next request carries the previous reply's event index; the first
  uses `ffff`.
- Cue is a 32-bit mask, bit 0 = cue 1 (cue 18 = `00 02 00 00`).
- Bytes 18-19 are the event's line number in the CSV file (2 to 6).
- 0x51 (DMX) with no DMX events returns a 0x76 with index `ffff`.
- 0x79 (alternate events) gets **no reply at all** when the script has none.

## Continuity and module list behaviour (2026-12-04)

A bare wire was put across one cue of the 18M (module keyed to TEST, cue
testing green on the module), and the module record read each time.

| Wire on | 18M bytes 6-8 |
|---------|---------------|
| nothing | `00 00 40`    |
| cue 1   | `01 00 40`    |
| cue 18  | `00 00 60`    |

- **Continuity layout confirmed.** Each of bytes 6-8 carries six cues in its
  low six bits, lowest bit first: byte 6 = cues 1-6, byte 7 = cues 7-12,
  byte 8 = cues 13-18. The upper bits are type flags (`40` in byte 8 is set
  on the 18M and on 36M bank B).
- A wire too short to make contact showed nothing, on the module or in the
  data, so the record follows what the module itself detects.

The same runs showed the module list is less tidy than the first session
suggested:

- The module byte of the 0x30 heartbeat is not a 0/1 flag. It reads 1 or 2
  and changes by itself between heartbeats.
- Walking with 0x6C **without** a refresh returns a rotating queue of module
  records with no start or end marker; it can start anywhere and leave a
  module out. The walk has to stop when an id repeats.
- After a refresh request (`63 63`) the walk returns a clean list with the
  `FFFE` and `FFFF` markers, but only holds modules that have reported since
  the refresh. The 36M was back within 3 s; the 18M was not.
- A reliable reader should refresh, wait several seconds, then walk, and
  treat a missing module as "not heard yet" rather than gone.
- Byte 7 of the heartbeat read `73` instead of `20` for a single heartbeat
  every few seconds in these runs. Meaning unknown.
- Remote status bytes 4-5 followed the remote's channel when it was changed
  from 0 to 2.

## Settings messages (2026-12-04)

Sent through the bridge to the 18R2 on firmware 6.1.9, 18M keyed to TEST.

| Message | Sent | Result |
|---------|------|--------|
| 0x23 set remote channel | `23 00 05 28`, `23 00 02 25` | Works. Remote status bytes 4-5 follow. |
| 0x27 set module mode | `27 00 02 09 32` (eMatch 12 V) | Works. Module record byte 13 went `0a` to `09`. |
| 0x27 set module mode | `27 00 02 02 2b` (clip-on 14.8 V) | Works. Byte 13 went to `02` and held. |
| 0x80 update module channel | `80 00 02 00 05 00 87` | No effect. The module stayed on channel 2. |
| 0x81 flash cues | `81 00 02 01 84` | No visible effect on the module. |

- 0x80 and 0x81 are features of remote firmware 7.2 and later. COBRA's app
  hides both below 7.2, so on 6.1.9 "no effect" is the expected result. On
  this firmware a module's channel is set at the module.
- 0x27 uses the module id from record bytes 4-5 (the parent id for a
  multi-bank module) and has no firmware gate.
- Record byte 13: low bits are the voltage code (0-4 = 9, 12, 14.8, 18,
  24 V) and `08` is set for eMatch, clear for clip-on.
- **The battery level is relative to the voltage setting.** The 18M read
  5/5 at 14.8 V and 9/9 at 12 V, with nothing else changed.
- The byte read as signal strength (byte 9) also moved with the setting
  (about 28 at 14.8 V, 14 at 12 V, both ways), so it may not be purely
  signal strength.
- Viewing the igniter setting on the 18M itself means pressing its button,
  which changes the setting. Read it from the record instead.

## Arming and firing (2026-12-04)

Sent through the bridge to the 18R2 on firmware 6.1.9. 18M on channel 2 in
eMatch mode at 14.8 V; remote on channel 2.

| Step | Sent | Result |
|------|------|--------|
| Fire cue 18, remote and module in TEST | `67 00 02 00 00 02 6b` | Remote accepted it and showed cue 18 flashing red. Nothing fired. |
| Arm over USB | `22 22` | Ignored. The remote stayed in TEST. |
| Fire cue 18, remote and 18M armed by hand | `67 00 02 00 00 02 6b` | Fired: cue 18 flashed red, then went solid red. |
| Fire cue 1 (live igniter), armed | `67 00 02 01 00 00 6a` | Fired: the igniter went off. |

- **The remote cannot be armed over USB.** Arming takes the ARM button on
  the remote and the key on the module. COBRA's app never sends 0x22 either.
- **0x67 fires when armed**, one send, no reply frame. Frame layout as
  documented: channel BE16, then a 24-bit little-endian cue mask.
- The remote does not enforce ARMED on 0x67: in TEST it accepts the message
  and marks the cue on its own display, but modules in TEST do not fire.
- The 0x30 fired flag stayed 0 after every fire. One byte near the end of
  the 0x41 status reply stepped up by one after each fire (3 to 4). Fired-cue
  state is read with 0x6B: see "Fired-cue record" below.
- Armed state in the data: remote status byte 7 = `02`; in the module record
  byte 9 bit 7 is set and byte 10 reads `08`.
- A cue's lights: green for continuity, flashing red while firing, solid red
  once fired. Fuller list under "The remote's cue lights" below.
- Continuity needs a real igniter. A bare wire shorting the terminals reads
  as unconnected on the module (it registered only intermittently in the
  record).
- After the 18R2 was power-cycled while attached to the bridge's hub, the
  bridge re-opened it without help.

## Scripts, progress, fired cues and reboot (2026-12-05)

All with the remote in TEST, sent through the bridge.

- **Play and stop work.** `78 00 00 00 00 00` started script 0 and `71 71`
  stopped it. In TEST the remote runs the script but nothing fires.
- **Start from the beginning with 0x68, not 0x78 (2026-12-18, 6.1.9, in
  TEST, through the bridge).** `78 00 00 00 00 00 78` (0x78, row 0) on
  script 0 skipped the first event (time 0) and fired the second at once;
  the run was 5 s shorter than the script (the elapsed clock started at the
  second event's time). The same script started from the remote's own
  trigger button fired its first event correctly. `68 00 00 68` (0x68, the
  bridge's `play_legacy`) on the same script (events at 0, 5 and 10 s)
  recorded the first event (channel 0 cue 1) as fired at once; the 0x46
  progress then read elapsed 2.13 s with next event index 1, and 7.33 s
  with next event index 2: the clock starts at 0 and nothing is skipped.
  `71 71` stopped it. The bridge's `show` line reads `running:true,
  script:0` after `play_legacy` just as after `play`. So 0x78 is only for a
  start from a chosen row; the app sends 0x68 for a plain start.
- **Script progress frame 0x46.** While a script runs the remote sends an
  unrequested 19-byte frame about every 100 ms:

  ```
  46 13 01 01 00 00 01 e3 00 00 03 00 00 00 00 00 05 57 9e
  46 13 01 01 00 00 01 f7 00 00 05 00 00 00 00 ff ff 9d f3
  46 13 01 01 00 00 02 5b 00 ff ff 00 00 00 00 ff ff 5f 13
  ```

  Bytes 4-7 are the elapsed time in hundredths of a second. Bytes 9-10 look
  like the next event index (`ffff` once the script has finished). The rest
  is not understood. Earlier notes listed 0x46 only as an unused host
  opcode.
- **Pause at the remote (2026-12-18, 6.1.9, remote ARMED with the module
  keys off, script started and paused with the remote's own buttons).**
  While paused (about 20 s) the 0x46 frames kept coming (the bridge's
  `show` line kept `running:true`, `age_ms` 10-80 and `count` rising) with
  the elapsed time frozen: `elapsed_cs` read 6543 on every read, after
  rising 6270 to 6543 while running; after resume it read 6582, 6892,
  7222. The bridge's `remote` line, from the remote's status frame, as
  observed (no meaning given to the bytes here):

  | State | `mode_raw` | `status_hex` | `script` |
  |---|---|---|---|
  | running | 50 | `00 00 00 00 08 01 03 97` | started true, running true |
  | paused | 18 | `00 00 00 00 09 01 01 76` | started true, running false |
  | resumed | 50 | | started true, running true |

  The bridge sends no `paused` field; the app works a pause out from these
  (`app/src/lib/showPause.ts`). Whether the app's pause (0x69) and resume
  (0x70) work on the remote is not yet tested.
- **Fired-cue reads.** `6d ff` (walk from the start) returns a 14-byte 0x42
  whose byte 4 is `ff`: end of list, nothing recorded. A fire sent in TEST
  does not show up there: the walk always returns the end marker on 6.1.9.
  On 6.1.9 the 0x6B request takes a **one-byte** channel: `6b 00 02` was
  answered for channel 0. The reply layout is now confirmed: see
  "Fired-cue record" below.
- **Clear all scripts (`77 77`) works on 6.1.9.** With one script stored,
  one `77 77` left the script list empty: the next read returned only the
  end marker. There is no dedicated reply; one 0x30 heartbeat shortly after
  carried `41` in byte 7 instead of the usual `20`. No power cycle needed.
- **Reboot (`24 24`) restarts the remote, and it then stays off USB until
  it is power-cycled by hand.** Sent twice. The second time, on fresh
  batteries with the owner watching, the remote visibly restarted and came
  up, but never enumerated again behind the powered hub. A clean restart
  and full resets of the bridge did not help, and neither did replugging
  the cable. A power cycle at the remote's own power button brought it
  back, and the bridge reopened it without being restarted. The first time, the remote's
  batteries were also found dead afterwards, which hid this. The cleared
  script list stayed empty across the reboot and the power cycles. Both
  tests were behind the self-powered hub, which keeps power on the
  remote's port whatever the bridge does. With the remote cabled straight
  to a bridge that can switch port power itself, the result may differ;
  untested. Behind the hub, 0x24 always ends with hands on the remote.
  **With a drive there it comes back:** see "Hands-free script load"
  below. **Cabled straight (Y cable), plain 0x24 is not reliable either**
  (2026-12-05): once the remote came back by itself about 13 s later with
  its scripts; in two later tries it re-enumerated briefly within about
  1.3 s of the 0x24 and then stayed off USB (the second time still off
  75 s later, until the owner power-cycled it). Only the drive route
  (`POST /api/drive/start?reboot_remote=1`) is safe.
- **The remote's battery level gave no warning.** It read 9 (P9) in the
  last status before the remote died, and 9 again on fresh batteries. The
  dead set were lithium cells, which hold their voltage until almost empty,
  so a voltage-based level would behave this way. Do not rely on it to show
  a low battery with lithium cells; its behaviour with other cells is
  untested.

## Script load from the bridge as a USB drive (2026-12-05)

The bridge in drive mode (firmware/README.md, "Drive mode") was cabled
straight to the 18R2, with no hub, and the remote was powered on. The remote
had no scripts before (cleared with `77 77`).

- **The 18R2 loads `cobra.csv` from the bridge.** Read back afterwards over
  the normal link: one script, "BridgeTest", five events, 5.00 s, matching
  `examples/cobra.csv` row for row.
- Layout used: FAT32 with an MBR, 64 MB, 512-byte clusters, the file as
  `COBRA.CSV` with the long name `cobra.csv`. The other layouts were not
  tried.
- What the remote did, from the bridge's record (times from the bridge's
  own start): first bus reset at 0.23 s, drive mounted at 0.34 s, first
  sector read at 0.85 s, the file read at 13.6 s. One INQUIRY, one READ
  CAPACITY, no TEST UNIT READY. It read five sectors in all: one MBR, two
  boot area, one directory, one file; none from the FAT. It also wrote one
  sector, which the bridge keeps in RAM only.
- The remote's port powered the bridge board through the load, with the
  bridge's WiFi held off for the first two minutes. With WiFi on from the
  start is untested.
- **It does not work through the hub** as cabled for bridge use (bridge on
  the hub's host connector, remote on a device port): the bridge saw no bus
  reset at all. The remote looks for a drive as a host, and a hub's device
  port cannot be a host. So a load currently means moving the cable and
  power-cycling the remote by hand.

## Hands-free script load: reboot into drive mode (2026-12-05)

Bridge cabled straight to the 18R2 through a Y cable (the bridge powered by
its own charger, data to the remote), remote on in TEST with no scripts.

- **Power cycle by hand, bridge already in drive mode:** the remote read
  the file 13 s after power-on (same five sectors as before), went away,
  and the bridge left drive mode by itself (`host_gone`) and reopened the
  remote as the normal bridge. The bridge on its own power through the Y
  cable works for both roles with no cable moved.
- **That file did not load** (0 scripts afterwards): its second script's
  header had an empty trigger channel (`,STEP,,0,,Finale`). Found with
  one change per run, all hands-free:
  - that script alone: refused (status LED on the remote red);
  - the same with trigger channel 0 (`0,STEP,,0,,F2`): loaded, STEP read
    back as button 24;
  - empty trigger channel with button 3 (`,3,,0,,F3`): refused, the remote
    showed `Er 001` (line 1, the header);
  - the original two-script show with the channel written as 0: both
    scripts loaded.
  So on 6.1.9 the trigger channel is required, although the format
  document calls it optional. **A refused file also wipes the scripts the
  remote already held** (0 afterwards). Channels 1 and 2, STEP and two cues
  at the same time all load fine. The app and `tools/scenes.py` now write
  a missing trigger channel as 0 and a missing return channel as the
  trigger channel.
- **0x24, then drive mode at once** (`tools/drive.py start
  --reboot-remote`): the bridge sent `24 24` and restarted into drive mode
  with no port-off wait. The remote restarted, found the drive, read the
  file 14 s after the bridge's restart, went away, and the bridge returned
  to bridge mode on its own. About 26 s from the request to the remote
  answering again, and the remote then held the new script: "Opener", six
  events, 29.00 s, trigger channel 0, button 2. No hands at any point.
  So the earlier "stays off USB after 0x24" was most likely the remote
  waiting, as a USB host, for a drive that was not there. The drive route
  has since come back by itself three times (about 26-30 s), and it is
  what the app's Restart remote button uses, offered only when the
  bridge's stored CSV holds the remote's current scripts (the reload
  replaces them).

## Fired-cue record (2026-12-05)

Remote and module 18M on channel 2, igniter on cue 1, through the bridge.

- **0x6B reply layout, confirmed.** `6b 02` (one-byte channel on 6.1.9)
  after cues 10, 11 and 15 had been fired (11 pressed by the owner on the
  armed remote):

  ```
  42 0e 01 01 00 02 00 18 04 00 00 04 00 74
  ```

  Bytes 4-5 channel (BE16, 2), bytes 6-8 fired cues (six cues per byte in
  the low bits, lowest cue first: `00 18 04` = cues 10, 11, 15), bytes 9-11
  the last fired cue (`00 00 04` = 15), byte 12 unknown (seen `00` and
  `01`), then the checksum. The 6.1.9 reply is 14 bytes with the two-byte
  channel, although the request takes one byte. "Last fired" is one cue for
  the whole remote: after a later fire on channel 0 the channel 2 reply's
  last-fired bytes were empty.
- **The 0x6D walk is useless on 6.1.9.** `6d ff` always returns the end
  marker `42 0e 01 01 ff 00 00 00 00 00 00 00 00 51`, even with cues
  recorded. Read each channel with 0x6B instead.
- **No unrequested frame marks a fire.** With the frame log watched while
  cues were fired, the 0x30 heartbeat's fired byte stayed 0 and no other
  frame arrived. The record has to be polled; the bridge reads 0x6B per
  channel every 5 s (2 s during a script) and at once after a fire command.
- **What gets recorded:** every fire command (0x67) through the bridge, in
  TEST or ARM, and script fires; a cue pressed on the remote itself only
  while the remote is armed. With the remote and the module in TEST a press
  on the remote was not recorded.
- **Rehearsal set-up:** remote armed by hand, module keys on TEST. Cues
  pressed on the remote are recorded, and nothing fires.
- A fire of cue 12 on channel 2 in TEST from the bridge was listed by the
  next read about 3 s later, with last fired 12; cue 10 again later the
  same way.
- **The record is cleared when the remote restarts:** after a reconnect
  the read came back empty. Scripts stayed.

## The remote's cue lights

- **ARM view:** green = continuity, red = fired, flashing = the last cue
  fired.
- **TEST view:** the 18R2 shows the cues its scripts use: green for those
  with continuity, red for those with no igniter.

The app's cue grids mirror the ARM view (and mark script cues with no
igniter with a red ring).

## The remote and a restarting host

When the USB host restarts while the remote stays powered (for example
behind a self-powered hub), the remote can be opened but stays silent and
every write fails. It recovers once the host has dropped the link properly:
the bridge now closes the port and powers its USB port off for 1.5 s before
a restart and again at boot, and the remote then answers about 3 s after
boot.

## Observed but not yet understood

- Byte 17 of every 0x45 record is `a4`, including the markers. Not read by
  the app.
- Remote status bytes 12 and 14 (`01`, `65`).
- Module signal and battery readings drift between sessions with nothing
  moved (signal 7 to 18 on the 36M, 22 to 42 on the 18M; batteries 9/9 to
  8/8 and 8/8 to 6/6).

## The remote can go silent

After about 20 minutes plugged in, during which the antenna was attached and
channels were changed on the remote, the 18R2 stopped sending anything over
USB and ignored all requests, while still enumerated. Toggling DTR/RTS and
changing baud did not help. Unplugging and replugging the USB cable restored
it immediately. Cause unknown. The bridge needs a watchdog on the heartbeat
and a way to re-enumerate the port.

## Not yet tested

Pause, resume, step and jump during a script; a script played while armed;
fire disable; group and deadman
settings.
