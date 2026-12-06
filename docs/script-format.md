# COBRA script file format

Summarised from COBRA's public help centre (links at the bottom). This is
the file the 18R2 reads from a USB drive. A small test file
(`examples/cobra.csv`) has been loaded successfully on firmware 6.1.9.

## The file

- Plain CSV: comma-separated ASCII text. Finale 3D's exporter uses CRLF line
  endings.
- Name: `cobra.csv` on firmware 5.0.2 and older. Custom names are allowed on
  5.1.x (up to 42 characters) and 6.0+ (up to 32 characters).
- One file can hold several scripts. Each script is a header row followed by
  its event rows. The word `end` in column A appears once, on the last line
  of the file.
- The 18R2 stores up to 100 scripts. Loading a file **erases the scripts
  already on the remote** and replaces them.

## Loading it

1. Save the file to a USB drive.
2. Power the 18R2 off and insert the drive.
3. Power on. After boot the LEDs circle while it loads (seconds to minutes).
4. Cue LEDs 1-18 all green means success; all red means failure, with error
   codes and line numbers cycling on the displays.

The load happens at power-on, so it always involves a person at the remote.

## Header row (one per script)

| Col | Field            | Values                                              | Notes |
|-----|------------------|-----------------------------------------------------|-------|
| A   | Trigger channel  | 0-199 (fw 6.0+), 0-99 (fw 5.1 and lower)            | Channel the remote must be on to start the script. Documented as optional, but **required on fw 6.1.9**: an empty one gets `Er 001` and the whole file is refused (verified 2026-12-05). |
| B   | Trigger button   | 1-18, `STEP`, or `AUTO-FIRE`                        | Button that starts the script. |
| C   | Deadman button   | 1-18, or `deadman` for the COBRA Deadman accessory  | Optional. Must differ from the trigger button. |
| D   | Return channel   | channel number                                      | Channel the remote returns to when the script ends. |
| E   | Audio filename   | e.g. `show.mp3`                                     | Optional. Up to 31 characters on fw 6.0+, `.mp3` included. Letters, digits, `-`, space (not first). |
| F   | Script name      | text                                                | Optional, fw 5.0+. |
| G   | Disable-firing button | 1-18                                           | Optional, fw 5.0+. Stops modules firing while script and audio continue. |
| H   | Alternate firing button 1 | 1-18                                       | Optional, fw 4.0+. |
| I   | Alternate firing button 2 | 1-18                                       | Optional, fw 5.0+. |
| J   | SMPTE timecode   | timecode1 / timecode2                               | Optional, fw 5.1+. |
| K   | Script timeout   | seconds: 10-300, or 0 to disable                    | Optional, fw 8.0 beta+. |

## Event rows

| Col | Field         | Values                                   | Notes |
|-----|---------------|------------------------------------------|-------|
| A   | Event time    | `hh:mm:ss.ss`, loosely parsed (`1.5` is fine), or `STEP` | 1/100 s resolution on fw 5.0+. Time counts from the trigger press. |
| B   | Channel       | 0-199 (fw 6.0+), 0-99 (older)            | |
| C   | Cue           | 0-18                                     | |
| D   | Description   | text                                     | Optional. |
| E   | Disable group | up to 64 chars, a-z A-Z 0-9              | Optional, fw 7.1+. Up to 10 groups per script. |
| F   | Pulse time    | up to 20 s, 1/100 s resolution           | Optional. Blank uses the module's own firing mode. |
| G   | AUX data      |                                          | Not used. |
| H   | DMX universe  | 1-99                                     | DMX events only. |
| I   | DMX channel   | 0-200                                    | DMX events only. |
| J   | DMX value     | 0-255                                    | DMX events only. |
| K   | DMX pulse     | `MM:SS.XX`, up to 10 minutes             | Optional. Blank holds the value until changed. |

`STEP` in the time column pauses the script until the operator presses STEP.
Times after a STEP row restart from zero.

## Example

```
0,1,,1,audiobox,My Script
00:00:01.0s,2,1,shell
00:00:02.0s,2,2,shell
00:00:03.0s,2,3,shell
end
```

Trigger channel 0, trigger button 1, return channel 1, then three cues on
channel 2 one second apart.

## Limits worth knowing

- On firmware 6.1 and lower, only the first script in a multi-script file
  can fire unlimited channels at once; later scripts are limited to two
  channels per 0.4 s window.
- Firmware 7.1+ supports up to 32 scripts per file.

## Validation rules implied by the remote's error codes

The older Android app lists the 18R2's script error codes. They imply these
rules (from an older firmware generation, so limits may have grown):

- Up to 1,000 events per script, in time order.
- Event rows need at least 3 fields and at most 20 columns.
- Description up to 540 characters with at most 10 commas.
- Trigger, deadman, disable and alternate buttons must all be different.
- Up to 18 alternate events.
- The channel-window limit is quoted there as 0.3 s rather than 0.4 s.
- Errors show on the remote as `Er` plus the offending line number.

The official apps never send a script to the remote over the serial link;
they only read stored scripts back. The USB drive is the only documented way
in.

## What this means for the bridge

The phone app can generate this CSV directly. To deliver it, the bridge
presents itself to the 18R2 as a USB drive containing the file, and the
operator power-cycles the remote to load it. That uses the documented path
and needs no undocumented serial commands.

The bridge firmware has this as **drive mode** (firmware/README.md, "Drive
mode"; `tools/drive.py`): the CSV is uploaded over WiFi and stored on the
bridge, and on request the bridge restarts as a USB drive holding one file,
`cobra.csv`, on a FAT32 or FAT16 disk, with or without an MBR, until a
timeout, a stop request, or the host has read the file. It records what the
host did (enumeration, which sectors were read).

**Verified on fw 6.1.9 (2026-12-05):** with the bridge cabled straight to
the 18R2 and the remote powered on, the remote loaded the file from the
bridge, and the script read back correctly afterwards. Layout: FAT32 with an
MBR and the long file name; the other layouts were not tried. Detail:
`docs/protocol/verified.md`.

Open points:

- The 18R2 uses the same USB port for both. Observed on fw 6.1.9: it powers
  the port while booting (host role, looking for a drive) and stops powering
  it once booted (device role, the Control Panel link). So a bridge posing as
  a drive is powered by the remote at boot, but must bring its own 5 V to
  act as host afterwards. How the remote decides the role is still unknown.
- The load does not work through the USB hub used for bridge operation
  (bridge on the hub's host connector, remote on a device port): the remote
  must be the host, so the bridge has to be cabled straight to it. A load
  therefore means moving the cable and power-cycling the remote by hand.
- Whether the remote's port can power the bridge with WiFi on from the
  start (the verified load held WiFi off for two minutes).
- Whether the 18R2 also accepts FAT16, no MBR, or an 8.3-only file name
  (not needed).

## Sources

- [Script Format](https://help.cobrafiringsystems.com/hc/en-us/articles/5716119268251)
- [Create and Load Scripts to the 18R2 Controller](https://help.cobrafiringsystems.com/hc/en-us/articles/5716324900251)
- [How do I create and load multiple scripts into the 18R2?](https://help.cobrafiringsystems.com/hc/en-us/articles/5717998278043)
- [Finale 3D: COBRA script file format](https://finale3d.com/documentation/cobra-script-file-format/)
