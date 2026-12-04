# 18R2 serial protocol: overview

Short summary. The full specifications are [host-to-remote.md](host-to-remote.md)
and [remote-to-host.md](remote-to-host.md). What has been confirmed on real
hardware is in [verified.md](verified.md), which wins where they disagree.

Working notes for interoperability with a COBRA 18R2 on firmware 6.1.
Unofficial and incomplete. Each item is marked:

- **[capture]** seen on the wire from a real 18R2
- **[app]** read from the official Android Control Panel app's code
- **[manual]** from COBRA's 18R2 user guide
- **[open]** not yet known

The six read-only messages below have now been exercised on hardware; see
[verified.md](verified.md).

## How the hardware behaves [manual]

- The **remote's** key switch is only OFF/ON. The remote powers up in TEST
  mode. TEST and ARM/FIRE are buttons.
- Each **module's** key switch is OFF / TEST / ARM.
- Arming: module key to ARM, then the ARM/FIRE button on the remote.
- Pressing TEST on the remote puts all synced modules back in TEST mode and
  stops any firing.
- The remote caches continuity for all modules and channels.
- Scripts (up to 100) are loaded onto the 18R2 by USB.

## Link

- USB CDC-ACM serial device, VID 0x2504, PID 0x0300. **[capture]**
- The app opens it at 19200 8N1 with DTR and RTS on. **[app]** The Mac
  capture used 115200 and worked, so baud likely does not matter. **[capture]**
- No authentication, licence check, or sequence numbers on the wire. **[app]**

## Framing

Remote to host **[app]**, consistent with **[capture]**:

```
[type] [total length] [fragment no.] [fragment count] [data ...] [checksum]
```

Host to remote **[app]**:

```
[command] [payload ...] [checksum]        (no length byte)
```

Checksum: low 8 bits of the sum of all preceding bytes. **[app] [capture]**

## What the remote sends unprompted

One frame per second **[capture]**. It is a heartbeat; acknowledging it
clears the change flags but it keeps coming:

```
30 09 01 01 01 01 00 20 5d
|  |  |  |  '---------' '- checksum (0x5D = sum of the first 8 bytes)
|  |  |  |       '-------- data: change flags, exact meaning [open]
|  |  |  '---------------- fragment count
|  |  '------------------- fragment number
|  '---------------------- total length (9)
'------------------------- 0x30 status-change notice
```

This frame did not change during a channel change on the remote or while a
module was keyed on and off. **[capture]** That fits the app's model: 0x30
only says "something changed", and the details have to be requested.
Listening alone is therefore not enough to read status.

## Read-only messages (bridge allowlist)

All confirmed on hardware.

| Dec | Hex  | Name                  | Sent as            | Reply                          |
|-----|------|-----------------------|--------------------|--------------------------------|
| 49  | 0x31 | Acknowledge change    | `31 flags.. ck`    | none                           |
| 96  | 0x60 | Status pingback       | `60 60`            | none                           |
| 97  | 0x61 | Request device info   | `61 61`            | 0x61: type, firmware, script count, device id |
| 99  | 0x63 | Refresh module data   | `63 63`            | module list is re-sent         |
| 102 | 0x66 | Request device status | `66 66`            | 0x41: channel, battery, mode   |
| 108 | 0x6C | Request module data   | `6C idH idL ck`    | 0x45: one module per reply     |

Module walk: start with id 0xFFFF, then ask again with each returned id
until 0xFFFF comes back. Each module record carries address, type, key
position, signal strength, channel, armed flag, two battery readings and
continuity for 18 cues.

Script read-back (remote to host only): 72, 73, 80, 81.

## Everything else

Config, script, arming, firing and destructive messages are specified in
[host-to-remote.md](host-to-remote.md). None has been sent to a remote yet.
Which of them the bridge may send is set by its policy table (see the
README), and all start disabled.

## Scripts ("scenes")

- The Android app never uploads a script to the remote; it only reads them
  back. **[app]**
- Scripts reach the 18R2 from a USB flash drive. **[manual] [app]**
- The file format on the drive is **[open]**; it is not in the app.
- An "upload script" command exists in the app but is never used and its
  payload is unknown. Not something to experiment with on firing equipment.

So the realistic route for phone-written scenes is the flash-drive path:
obtain a real script file exported by COBRA's software, learn the format,
and have the bridge present it to the remote as a drive.

## Open questions

- Meaning of the four data bytes in the 0x30 notice.
- Scaling of battery readings.
- Flash-drive script file format.
- Whether the 18R2 uses the same USB port for the Control Panel link and
  for flash drives.
