# Host-to-remote messages (18R2)

Everything the official COBRA Android apps can send to an 18R2 remote over
the USB serial link. Written for interoperability with hardware I own.

This comes from **static analysis only** of two app generations:

- **Gen 2**: the current app ("Cobra Second Gen").
- **Gen 1**: the older "Cobra Firing Systems" app.

Nothing here has been transmitted to a remote. Remote-side behaviour,
including replies, is what the app *expects*. It has not been observed.

**Safety.** Several of these messages fire cues, start scripts, change
interlocks, or erase data on the remote. Each one is tagged with a category
below. Do not send anything outside the `read` and `ack` categories to a
remote that has igniters connected. Bench-test everything else with no
igniters attached and modules keyed to TEST or OFF.

## Confidence tags

| Tag | Meaning |
|-----|---------|
| **code** | Read directly from decompiled source that decompiled cleanly. |
| **bytecode** | Recovered from the Dalvik bytecode. The frame builder decompiles badly in both apps, so payload lengths were checked against the raw bytecode switch tables. |
| **inferred** | Follows from how the UI uses the value, not from an explicit encoding. |
| **unknown** | Cannot be determined statically. Each one says what test would settle it. |

## 1. Framing and transport

```
[opcode] [payload: fixed length per opcode and firmware] [checksum]
```

- **No length byte, no sync byte, no sequence number.** The remote must
  know each opcode's length. (code, bytecode)
- **Checksum** = low 8 bits of the sum of every preceding byte, opcode
  included. (code)
- **Byte order.** Multi-byte numbers are big-endian. The one exception is
  the cue mask in opcode 103, which is little-endian. (code)
- **Firmware branches.** The app chooses some layouts from the firmware
  version the remote reports in its device-info reply (0x61):
  - **"Legacy 5.x"** means the version string starts with `5.0` or `5.1`.
  - **"fw >= 610"** means `major*100 + minor*10 + revision` >= 610, so
    6.1.0 and later.
  - Opcode 107 tests whether the version string *contains* `6.0`.
- **One write per message.** Each message goes out as a single USB bulk
  write with a 200 ms write timeout. If the link is not marked connected,
  the write is silently dropped. A write timeout is swallowed and not
  retried. (code)
- **Line settings.** 19200 8N1, DTR and RTS asserted. (code)
- **Retries are app-level.** All retries are timers in the app logic; the
  link layer never retries. They are listed per opcode.
- **No remote ACK at this layer.** No message gets a generic "OK" reply.
  The app confirms a change by waiting for the remote to raise a 0x30
  status-change notice, then reading the state back.

## 2. Summary table

The **Gen 2 len** column is the payload length: bytes between the opcode
and the checksum. The whole frame is that plus 2.

The **Gen 2 sent?** column means:

- **yes**: the app sends it in normal use.
- **no caller**: there is a builder, but no UI path reaches it.
- **throws**: the frame builder raises "Invalid or non-implemented
  command", so nothing is ever written.

| Dec | Hex | Constant | Gen 2 len | Purpose | Category | Gen 2 sent? |
|----:|-----|----------|-----------|---------|----------|-------------|
| 33 | 0x21 | VCOM_SET_TEST_MODE | 0 | Put remote in TEST mode | arming | no caller |
| 34 | 0x22 | VCOM_SET_FIRE_MODE | 0 | Put remote in ARM/FIRE mode | arming | no caller |
| 35 | 0x23 | VCOM_SET_CHANNEL | 1 (5.x) / 2 | Set the remote's radio channel | config | yes |
| 36 | 0x24 | VCOM_DEVICE_REBOOT | - | Reboot remote | destructive | throws (Gen 1 only) |
| 37 | 0x25 | VCOM_SET_FIRE_DISABLED | 1 | Global firing disable on/off | arming | yes |
| 38 | 0x26 | VCOM_UPLOAD_SCRIPT | 1 | "Upload script" by slot number | script | no caller |
| 39 | 0x27 | VCOM_SET_MODULE_MODES | 3 | Module output type and voltage | config | yes |
| 40 | 0x28 | VCOM_SET_DISABLE_GROUP | 3 | Enable/disable a group in a script | arming | yes |
| 41 | 0x29 | VCOM_SET_SCRIPT_DEADMAN | 2 | Script's deadman trigger | arming | yes |
| 42 | 0x2A | VCOM_SET_SCRIPT_TIMECODE | 2 | Script's SMPTE timecode source | script | yes |
| 43 | 0x2B | VCOM_SET_SCRIPT_AUDIOBOX | 1 + n | Script's audio-box file name | script | yes |
| 44 | 0x2C | VCOM_SET_PING_TIMEOUT | 3 | Module script-timeout seconds | config | yes (fw >= 7.2) |
| 49 | 0x31 | VCOM_ACKNOWLEDGE_STATUS_CHANGE | 3 | Acknowledge a 0x30 notice | ack | yes |
| 50 | 0x32 | VCOM_SET_MODULE_DISABLE | 3 | Enable/disable one module | arming | yes |
| 70 | 0x46 | VCOM_SCRIPT_PING | 0 | Unknown | unknown | no caller |
| 72 | 0x48 | VCOM_REQ_NEXT_SCRIPT_DATA | 1 | Walk the script index | read | yes |
| 73 | 0x49 | VCOM_REQ_NEXT_EVENT_DATA | 3 | Walk a script's events | read | yes |
| 80 | 0x50 | VCOM_REQ_GROUP_STR | 2 | Read a group name | read | yes |
| 81 | 0x51 | VCOM_REQ_DMX_NEXT_EVENT_DATA | 2 / 3 | Walk DMX events | read | yes |
| 96 | 0x60 | VCOM_STATUS_PINGBACK | 0 | Answer a status (0x41) report | ack | yes |
| 97 | 0x61 | VCOM_REQ_DEVICE_INFO | 0 | Read device info | read | yes |
| 98 | 0x62 | VCOM_REQ_ALL_DATA_REFRESH | - | Refresh everything | read | throws (Gen 1 only) |
| 99 | 0x63 | VCOM_REQ_MODULE_DATA_REFRESH | 0 | Ask remote to refresh modules | read | yes |
| 100 | 0x64 | VCOM_REQ_STEP_NEXT | 0 | Step to the next script event (fires it) | firing | yes |
| 101 | 0x65 | VCOM_REQ_ALL_EVENT_DATA | - | Not implemented in either app | unknown | throws |
| 102 | 0x66 | VCOM_REQ_DEVICE_STATUS | 0 | Read remote status | read | yes |
| 103 | 0x67 | VCOM_REQ_FIRE_CUES | 4 (5.x) / 5 | Fire cues on a channel | firing | yes |
| 104 | 0x68 | VCOM_REQ_PLAY_SCRIPT | 2 | Start a script | firing | yes (fw < 610) |
| 105 | 0x69 | VCOM_REQ_PAUSE_SCRIPT | 0 | Pause the running script | firing | yes |
| 106 | 0x6A | VCOM_REQ_MODULE_DATA | - | Old module read | read | throws (Gen 1 only) |
| 107 | 0x6B | VCOM_REQ_FIREDCUES_DATA | 2 ("6.0") / 1 | Read fired cues for a channel | read | no caller |
| 108 | 0x6C | VCOM_REQ_QUEUED_MODULE_DATA | 2 | Walk the module list | read | yes |
| 109 | 0x6D | VCOM_REQ_QUEUED_FIREDCUES_DATA | 1 | Walk fired cues | read | called, but crashes before writing |
| 110 | 0x6E | VCOM_OWN_ACK_FLAG_STATUS | 3 | Unknown "own ack flags" | unknown | no caller |
| 111 | 0x6F | VCOM_SET_DUMMY_MODE | - | Demo/dummy mode | config | throws (Gen 1 only) |
| 112 | 0x70 | VCOM_REQ_RESUME | 0 | Resume a paused script | firing | yes |
| 113 | 0x71 | VCOM_REQ_STOP | 0 | Stop the running script | firing (safe direction) | yes |
| 114 | 0x72 | VCOM_REQ_JUMPTO_TIME | 4 | Seek the script to a time | firing | yes |
| 115 | 0x73 | VCOM_REQ_JUMPTO_EVENT | 2 / 4 (fw >= 610) | Seek the script to an event | firing | yes |
| 116 | 0x74 | VCOM_REQ_NEXT_ALTERNATE_EVENT | 0 | Fire alternate event 1 | firing | yes |
| 117 | 0x75 | VCOM_REQ_NEXT_ALTERNATE_EVENT_TWO | 0 | Fire alternate event 2 | firing | yes |
| 119 | 0x77 | VCOM_REQ_CLEAR_SCRIPT | 0 | Erase all scripts on the remote | destructive | yes |
| 120 | 0x78 | VCOM_REQ_PLAY_SCRIPT_JUMP | 5 | Start a script at a row | firing | yes (fw >= 610) |
| 121 | 0x79 | VCOM_REQ_ALTERNATE_EVENT | 3 | Walk alternate events | read | yes |
| 128 | 0x80 | VCOM_UPDATE_MODULE_CHANNEL | 5 | Move a module to a channel/bank | config | yes (fw >= 7.2) |
| 129 | 0x81 | VCOM_SET_MODULE_FLASH_CUES | 3 | Blink a module's cue LEDs | config | yes (fw >= 7.2) |

There are 45 opcodes in total. 101 is the only one that neither app can
build.

Constants that are **not** opcodes:

- **Voltage codes:** 0 = 9 V, 1 = 12 V, 2 = 14.8 V, 3 = 18 V, 4 = 24 V.
- **MODULE_MODE = 8:** a flag added to the voltage code.

## 3. Read and acknowledge messages

### 97 (0x61) Request device info

- **Payload:** none. The frame is `61 61`. (code, bytecode)
- **When the app sends it:**
  - Gen 2 sends it as soon as the serial link opens, from the connection
    screen and again on reconnect.
  - It is resent while the app still has no firmware version.
- **Reply:** a 0x61 frame with device type, firmware version, script count
  and device id. The firmware version sets every firmware branch in this
  document, so send 97 first.
- **Gen 1:** same.
- **Confidence:** code.

### 102 (0x66) Request device status

- **Payload:** none. The frame is `66 66`. (code, bytecode)
- **When the app sends it:** after acknowledging a 0x30 notice whose
  *device* flag is set.
  - The app retries every 500 ms until a 0x41 status reply arrives.
  - It gives up after 4 tries.
- **Reply:** a 0x41 frame with the remote's channel, battery level and
  mode. The ARMED state the app uses to gate firing comes from this frame:
  the low 2 bits of data byte 7 equal 2 when armed.
- **Gen 1:** same.
- **Confidence:** code.

### 96 (0x60) Status pingback

- **Payload:** none. The frame is `60 60`. (code, bytecode)
- **When the app sends it:** in reply to each inbound 0x41 status frame.
- **Reply:** none expected.
- **Gen 1:** same.
- **Confidence:** code. The remote-side purpose is **unknown**. A likely
  role is a host-presence heartbeat. A passive capture of the official app
  would confirm it.

### 49 (0x31) Acknowledge status change

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1 | device-changed | 0 or 1 |
  | 2 | module-changed | 0 or 1 |
  | 3 | fired-cues-changed | 0 or 1 |

- **When the app sends it:** after each inbound 0x30 notice. It echoes the
  three change flags from the notice.
- **Gen 2 always sends 3 flag bytes.** The builder has a 1-byte form, but
  the flag that would select it is never set. Every call path passes
  "not single". (code, bytecode)
- **Gen 1 can send either form:**
  - `31 first ck`: 1-byte form, chosen by a global "single data" flag.
  - `31 a b c ck`: 3-byte form.
- **Expected effect:** the remote stops repeating that 0x30 notice. A
  capture shows it repeats once a second until acknowledged.
- **What the app does next, by flag:**

  | Flag set | Next action |
  |----------|-------------|
  | device | 102 (status read) |
  | module | module walk with 108 |
  | fired-cues | Gen 2: attempts 109, which crashes (see 109). Gen 1: sends 109. |

- **Example:** device flag only: `31 01 00 00 32`.
- **Confidence:** code for the layout. The exact meaning of each byte on
  the remote is **inferred** from how the app maps the flags to follow-up
  reads.

### 99 (0x63) Request module data refresh

- **Payload:** none. The frame is `63 63`. (code, bytecode)
- **When the app sends it:** the dashboard refresh action.
- **Expected effect:** the remote re-polls its modules and raises 0x30 with
  the module flag. The app then walks the list with 108.
- **Gen 1:** same.
- **Confidence:** code for the frame. The remote-side effect is
  **inferred**.

### 108 (0x6C) Request queued module data (module walk)

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1-2 | module id | big-endian. 0xFFFF means "first". |

- **Sequence:**
  1. Send `6C FF FF 6A`.
  2. Each reply (0x45) describes one module and carries its id.
  3. Ask again with that id.
  4. Stop when a reply's id is 0xFFFF.
- **Retry:** if the module list is still empty after scripts have loaded,
  the app restarts the walk every 3 s.
- **Gen 1:** same.
- **Confidence:** code.

### 72 (0x48) Request next script data (script index walk)

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1 | script id | 0xFF means "first" |

- **Sequence:**
  1. Send `48 FF 47`.
  2. Each reply describes one script slot.
  3. Ask again with the returned script id.
  4. Stop when the reply's script id is 0xFF.
- **Gen 1:** same.
- **Confidence:** code.

### 73 (0x49) Request next event data (script event walk)

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1 | script id | values of 0 or below are clamped to 0 |
  | 2-3 | event index | big-endian. 0xFFFF means "first". |

- **Sequence:** run per script once the script index is loaded.
- **Retry:** every 2 s if no reply, up to 5 times.
- **Example:** script 0, first event: `49 00 FF FF 47`.
- **Gen 1:** same layout.
- **Confidence:** code, bytecode.

### 80 (0x50) Request group string

- **Payload:**

  | Byte | Field |
  |-----:|-------|
  | 1 | script number |
  | 2 | group number |

- **When the app sends it:** after the event walk, to read each group's
  name.
- **Retry:** every 2 s, up to 5 times.
- **Example:** script 0, group 1: `50 00 01 51`.
- **Gen 1:** same.
- **Confidence:** code.

### 81 (0x51) Request DMX next event data

- **Payload:**

  | Firmware | Bytes |
  |----------|-------|
  | below 610 | `evH evL` (2) |
  | 610 and later | `script evH evL` (3) |

  The event index is big-endian; 0xFFFF means "first".
- **When the app sends it:** after the group strings.
- **Retry:** every 2 s, up to 5 times.
- **Examples:**
  - fw >= 610, script 0: `51 00 FF FF 4F`.
  - Older firmware: `51 FF FF 4F`.
- **Gen 1:** always the 2-byte form.
- **Confidence:** bytecode for the length branch, code for the fields.

### 121 (0x79) Request alternate event

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1 | script number | |
  | 2-3 | event index | big-endian. 0xFFFF means "first". |

- **Sequence:** the last step of script loading.
  - Each 0x79 reply carries an event index.
  - The app asks again with it.
  - It stops when the returned index exceeds 65000.
- **Example:** script 0: `79 00 FF FF 77`.
- **Gen 1:** not present.
- **Confidence:** code, bytecode. This **is** sent on every script load.
  It is a read, not a firing command, despite its name.

### 107 (0x6B) Request fired-cues data

- **Payload:**

  | Firmware string | Payload |
  |-----------------|---------|
  | contains `6.0` | `chH chL` |
  | otherwise | `ch` |

- **Gen 2:** builder exists, but nothing sends it. (code, bytecode)
- **Gen 1:**
  - It is sent only from the debug "test commands" screen, which appears
    unreachable.
  - Its builder sets no channel field, so it would reuse whatever channel
    value an earlier command left behind.
- **Examples:**
  - "6.0" firmware, channel 5: `6B 00 05 70`.
  - Other firmware: `6B 05 70`.
- **Confidence:** code for the layout. The reply format is **unknown**.

### 109 (0x6D) Request queued fired-cues data

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1 | channel | 0xFF means "first" |

- **Gen 2:** the builder passes no field map, so building the frame throws
  a null-pointer error. The app's checker thread catches it and nothing is
  written. In practice, **Gen 2 never reads fired-cue data**. (code)
- **Gen 1 walk:**
  1. After the fired-cues flag in 0x30, send `6D FF 6C`.
  2. Each fired-cues reply carries a channel number plus that channel's
     fired and last-fired cue masks.
  3. Ask again with that channel.
  4. Stop when the returned channel is 0xFF.
- **Confidence:** code (Gen 1 walk).
- **Unknown:** the exact reply layout. Gen 1 has two parsers, for 1-byte
  and 2-byte channel numbers.
- **Test to settle it:** passive capture of the Gen 1 app after firing a
  cue in TEST mode with no igniters connected.

## 4. Configuration messages

All of these change remote or module settings. They do not fire anything.
They can still change which channel a module listens on, which affects
what later firing commands reach.

### 35 (0x23) Set channel

- **Payload:**

  | Firmware | Payload |
  |----------|---------|
  | Legacy 5.x | `ch` (1 byte, 0-99; the app refuses values above 99) |
  | Otherwise | `chH chL` (big-endian) |

- **When the app sends it:** from the manual-firing screen and the
  signal-list screen.
- **Example:** channel 5, firmware 6.x: `23 00 05 28`.
- **Expected effect:** the remote changes its radio channel and raises
  0x30 with the device flag.
- **Gen 1:** same branch.
- **Confidence:** code.

### 39 (0x27) Set module mode / voltage

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1-2 | module address | big-endian |
  | 3 | mode | voltage code 0-4, plus 8 for e-match output (0 for clip-on) |

- **Address:** for a sub-unit, the parent module's address is used.
- **Precondition:** none beyond being connected.
- **Retry:** the dialog checks the module record after 4 s and resends if
  unchanged, up to 5 tries.
- **Example:** module 0x0012, e-match at 12 V (1 + 8 = 9):
  `27 00 12 09 42`.
- **Gen 1:** same layout.
- **Confidence:** code for the layout. The meaning of mode values above 12
  is **unknown**.

### 128 (0x80) Update module channel

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1-2 | module address | big-endian |
  | 3-4 | channel | big-endian; the UI allows 0-999 |
  | 5 | bank index | 0-4 = banks A-E |

- **Retry:** rechecks every 4 s, up to 5 tries.
- **Precondition:** remote firmware 7.2 or later, remote in TEST. No effect on 6.1.9 (verified).
- **Example:** module 0x0012 to channel 5, bank A:
  `80 00 12 00 05 00 97`.
- **Gen 1:** not present.
- **Confidence:** code, bytecode.

### 129 (0x81) Set module flash cues

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1-2 | (parent) module address | big-endian |
  | 3 | enabled | 1 = start blinking, 0 = stop |

- **Purpose:** an "identify" blink.
- **Retry:** start and stop are each sent 3 times, 500 ms apart.
- **Precondition:** remote firmware 7.2 or later, remote in TEST. No effect on 6.1.9 (verified).
- **Example:** `81 00 12 01 94`.
- **Gen 1:** not present.
- **Confidence:** code, bytecode. How the address applies to multi-bank
  modules is **unknown**.

### 44 (0x2C) Set ping (script) timeout

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1 | script index | |
  | 2-3 | seconds | big-endian |

- **Values the UI offers:** 10, 20, 30, 60 (marked recommended), 120, 300,
  plus the current value.
- **Precondition:** the setting is shown only on firmware 7.2.0 and later.
  Like the other script attributes, it is editable only while the remote
  reports TEST mode.
- **Example:** script 0, 60 s: `2C 00 00 3C 68`.
- **Gen 1:** not present.
- **Confidence:** code, bytecode. What the module does when the timeout
  expires is **unknown**; by its name, it stops a script when the remote
  goes silent.

### 111 (0x6F) Set dummy mode

- **Gen 2:** in demo (non-basic) mode the app tries to send it in place of
  99, but the frame builder throws, so it never goes out.
- **Gen 1:** in demo (non-basic) mode, the module refresh sends 111
  instead of 99. Opcode only, no payload: `6F 6F`.
- **Confidence:** code. The effect is **unknown**. It is presumably
  "simulate modules" on the remote.

## 5. Script attribute messages

These change stored per-script settings on the remote. The Gen 2 script
attribute dialog enables them **only while the remote reports TEST mode**
(mode value 1).

### 41 (0x29) Set script deadman

- **Payload:**

  | Byte | Field |
  |-----:|-------|
  | 1 | script index |
  | 2 | deadman source (values below) |

- **Deadman source values:**

  | Value | Meaning |
  |------:|---------|
  | 0 | none |
  | 1-18 | that remote button is the deadman |
  | 23 | auto fire |
  | 29 | external deadman trigger |

- **Example:** script 0, button 3: `29 00 03 2C`.
- **Gen 1:** same layout. Its UI offers 0 and 29 and a button picker.
- **Confidence:** code for the layout, inferred for the meanings from the
  dialog's labels.
- **Safety:** this is a firing interlock. Setting 0 or 23 removes the
  need for a held button.

### 42 (0x2A) Set script timecode

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1 | script index | |
  | 2 | timecode source | 0 = off, 1 = Timecode 1, 2 = Timecode 2 |

- **Example:** `2A 00 01 2B`.
- **Gen 1:** same.
- **Confidence:** code, plus inferred labels.

### 43 (0x2B) Set script audio-box file

- **Payload:**

  | Byte | Field |
  |-----:|-------|
  | 1 | script index |
  | 2.. | name: ISO-8859-1 bytes, then one 0x00 terminator |

  Payload length = 1 + name length + 1.
- **Values the UI offers:** `audiobox`, or the empty string. Empty sends
  just the terminator.
- **Examples:**
  - Script 0, `audiobox`: `2B 00 61 75 64 69 6F 62 6F 78 00 86`.
  - Script 0, cleared: `2B 00 00 2B`.
- **Gen 1 difference:** same layout in principle. However, Gen 1 computes
  the length from the size of a field map it never clears. Leftover
  entries from earlier commands could make it send extra trailing bytes.
  This is **inferred** from code and not verified.
- **Confidence:** code, bytecode for Gen 2.

### 40 (0x28) Set disable group

- **Payload:**

  | Byte | Field |
  |-----:|-------|
  | 1 | group |
  | 2 | script number |
  | 3 | flag |

- **Flag encoding:** the app sends the *logical inverse* of its own
  "disabled" field. Its UI shows "Disabled" when that field is false, so on
  the wire **1 most likely means "disable this group"**. (inferred)
- **Example:** group 1, script 0, disable: `28 01 00 01 2A`.
- **Gen 1:** same layout.
- **Confidence:** code for the layout, **inferred** for the flag meaning.
- **Test to settle it:** bench test with no igniters connected. Send flag
  1, then read the group state back through the event walk.

### 50 (0x32) Set module disable

- **Payload:**

  | Byte | Field |
  |-----:|-------|
  | 1-2 | module address (big-endian) |
  | 3 | flag (same inversion as 40) |

- **Meaning:** 1 most likely means "disable this module". (inferred)
- **Example:** `32 00 12 01 45`.
- **Gen 1:** same layout.
- **Confidence:** code for the layout, **inferred** for the flag meaning.

### 38 (0x26) Upload script

See section 8.

## 6. Arming and interlock messages

### 37 (0x25) Set fire disabled

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1 | disabled | 1 = disable all firing, 0 = allow firing |

- **When the app sends it:** a "disable all firing" toggle on the show
  control screen.
- **Examples:** `25 01 26` (disable) and `25 00 25` (allow).
- **Gen 1:** same.
- **Confidence:** code.
- **Note:** sending `25 01 26` is the only purely protective command in
  the set. Whether the remote honours it while a script runs is
  **unknown**.

### 33 (0x21) Set test mode / 34 (0x22) Set fire mode

- **Payload:** none.
  - `21 21`: switch to TEST.
  - `22 22`: switch to ARM/FIRE.
- **Gen 2:** there are builders, but nothing calls them. Gen 2 cannot arm
  the remote. It only reads the ARMED state, which the operator sets with
  the button on the remote.
- **Gen 1:** sends them from a debug "test commands" screen. No path to
  that screen was found in the app's navigation or layouts.
- **Confidence:** code for the frames. **Verified on 6.1.9: `22 22` is
  ignored; the remote stays in TEST.** Arming is done at the remote.
- **Test to settle it:** bench test with no igniters connected and modules
  keyed to TEST. The 18R2 manual says arming takes a module key in ARM
  plus the remote's ARM/FIRE button, so a USB-only arm may well be
  rejected.

## 7. Firing and sequencing messages

The app gates every message in this section on the remote **reporting
ARMED** in its last status reply (0x41). This is an app-side check only.
Nothing in the frame proves the remote is armed. Whether the remote
rejects these messages when not armed is **unknown**.

### 103 (0x67) Fire cues

- **Payload:**

  | Firmware | Bytes |
  |----------|-------|
  | Legacy 5.x | `ch c0 c1 c2` (4) |
  | Otherwise | `chH chL c0 c1 c2` (5) |

- **Cue mask:** `c0 c1 c2` is a 24-bit little-endian bit mask. Cue *n*
  (1-based) is bit *n*-1:

  | Cues | Byte | Bits |
  |------|------|------|
  | 1-8 | c0 | bits 0-7 |
  | 9-16 | c1 | bits 0-7 |
  | 17-18 | c2 | bits 0-1 |

  Several bits may be set at once.
- **Callers:** the manual-fire grid and the random show generator. Gen 1
  also checks armed inside the builder.
- **Retry:** none. One write per press.
- **Examples:**
  - Channel 5, cue 1, firmware 6.x: `67 00 05 01 00 00 6D`.
  - Channel 5, cues 1 and 18: `67 00 05 01 00 02 6F`.
- **Gen 1:** same branch.
- **Confidence:** code, bytecode. The reply is **unknown**; the app
  expects a later 0x30 with the fired-cues flag.

### 104 (0x68) Play script

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1 | script index | |
  | 2 | start paused | 0 or 1 |

- **Gen 2 behaviour on firmware below 610:**
  - Play sends 104 (always with paused = 0), then 115 to position at the
    selected event.
  - Quick-fire scripts send 104 directly.
- **Gen 2 on firmware 610 and later:** a plain start from the beginning
  still sends 104; 120 is used only when a row was chosen.
- **Example:** script 0, not paused: `68 00 00 68`.
- **Gen 1:** same layout. It always plays this way.
- **Confidence:** code, bytecode; verified on 6.1.9 (2026-12-18): starts
  at the first event, clock from 0 (verified.md).

### 120 (0x78) Play script from row

- **Payload:**

  | Byte | Field | Values |
  |-----:|-------|--------|
  | 1 | script index | |
  | 2 | start paused | 0 or 1 |
  | 3-4 | row index | big-endian |
  | 5 | event type | always 0 |

- **When the app sends it:** Gen 2 on fw >= 610, only when the operator
  picked a row to start from (it replaces the 104+115 pair used for that
  on older firmware). A plain start from the beginning sends 104 on every
  firmware, not 120.
- **Seen on 6.1.9 (2026-12-18):** row 0 skipped the script's first event
  and fired the second at once (see verified.md). It appears to start at
  the event after the given row; only row 0 has been tried.
- **Example:** script 1, row 0: `78 01 00 00 00 00 79`.
- **Gen 1:** not present.
- **Confidence:** code, bytecode. Nonzero event-type values are
  **unknown**.

### 105 (0x69) Pause, 112 (0x70) Resume, 113 (0x71) Stop

| Opcode | Frame | Action |
|-------:|-------|--------|
| 105 | `69 69` | pause |
| 112 | `70 70` | resume |
| 113 | `71 71` | stop |

- **Gen 1:** blocks some status handling for 1.5 s after sending stop.
- **Gen 2:** no retry.
- **Confidence:** code.
- **Note:** stop is safe-direction. The app does not gate it on armed.

### 100 (0x64) Step next

- **Payload:** none. The frame is `64 64`.
- **Effect:** advances a stepped script to its next event, firing it.
- **Precondition:** armed.
- **Gen 1:** same.
- **Confidence:** code.

### 114 (0x72) Jump to time

- **Payload:**

  | Byte | Field |
  |-----:|-------|
  | 1-4 | time index (32-bit big-endian) |

- **Unit:** tenths of a second, the unit the app uses for script event
  times.
- **Precondition:** the jump dialog is offered only when the remote mode
  value is 2 (armed).
- **Example:** 60.0 s = 600 = 0x258: `72 00 00 02 58 CC`.
- **Gen 1:** same.
- **Confidence:** code for the layout, inferred for the unit.

### 115 (0x73) Jump to event

- **Payload:**

  | Firmware | Bytes |
  |----------|-------|
  | 610 and later | `rowH rowL 00 script` (4) |
  | below 610 | `evH evL` (2) |

  Byte 3 in the fw >= 610 form is an event-type field, always 0.
- **Examples:**
  - fw >= 610, row 3, script 0: `73 00 03 00 00 76`.
  - Older firmware, event 3: `73 00 03 76`.
- **Gen 1:** always the 2-byte form.
- **Confidence:** code, bytecode.

### 116 (0x74) / 117 (0x75) Next alternate event (one / two)

- **Payload:** none.
  - `74 74`: fire alternate event 1.
  - `75 75`: fire alternate event 2.
- **When the app sends them:** alternate-event buttons on the show control
  screen, gated on armed.
- **Gen 1:** same.
- **Confidence:** code.

## 8. Destructive and script-transfer messages

### 119 (0x77) Clear all scripts

- **Payload:** none. The frame is `77 77`.
- **Gen 2 behaviour:**
  1. A confirm dialog appears.
  2. The app sends `77 77`.
  3. It shows a 10-second countdown, then reloads the script list.
- **Effect:** erases every script on the remote. Not reversible from the
  app.
- **Gen 1:** not present.
- **Confidence:** code.

### 36 (0x24) Device reboot

- **Gen 1 only:** `24 24`. The app then closes the serial port.
- **Gen 2:** the builder throws.
- **Callers:** none found in Gen 1 outside the API class.
- **Confidence:** code. The remote's behaviour is **unknown**.

### 38 (0x26) Upload script

What the code establishes:

- **Payload:** exactly **1 byte**, the script slot number (0-99). Gen 1
  rejects numbers above 99. (code, bytecode in both apps)
- **Example:** slot 1: `26 01 27`.
- **No script data travels with it.** No other opcode carries event,
  timing or cue data from the app to the remote. Neither app has a
  builder that serialises script events. Messages 72, 73, 80, 81 and 121
  are reads only.
- **No caller in either app.** Gen 2 has the builder only. In Gen 1 the
  method that sends it has no callers anywhere in the app.
- **Scripts reach the remote from a USB flash drive** (18R2 manual). The
  apps only read them back.

What remains unknown:

1. **What 38 does on the remote.** Plausible readings:
   - "load script *n* from the attached flash drive into memory";
   - "begin a transfer for slot *n*", with a follow-on protocol that
     neither app implements.

   Static analysis cannot choose between them.
2. **Whether a reply or a follow-on data phase is expected** after 38.
3. **The flash-drive script file format.** It is not in either app.
4. **Whether the remote's USB port acts as a host for flash drives** while
   also serving as the CDC serial device. This determines whether a bridge
   could present a drive.

Tests that would settle them, in order of safety:

1. Obtain a script file exported by COBRA's desktop software and study its
   format offline.
2. Capture the remote's USB traffic while it loads a drive.
3. As a last resort, a bench test of `26 nn ck` with:
   - no modules synced;
   - no igniters anywhere;
   - a spare slot number;
   - the script list read back with 72 before and after.

## 9. Opcodes that are defined but not usable

| Opcode | Status |
|--------|--------|
| 70 (0x46) Script ping | Constant only. No builder case in Gen 1, and no caller in Gen 2. Gen 2's builder accepts it with no payload (`46 46`). Whether it is outbound, inbound, or both is **unknown**. |
| 101 (0x65) All event data | Throws in both apps. Not sendable. |
| 110 (0x6E) Own ack flag status | Payload `device module scripts`, 3 bytes, e.g. `6E 01 00 00 6F`. Its Gen 2 handler bodies are empty and nothing sends it. Its purpose is **unknown**. |
| 98 (0x62) All data refresh | Gen 1 only, `62 62`. Sent only from the debug screen, which appears unreachable. |
| 106 (0x6A) Module data | Gen 1 only, `6A 6A`. Sent only from the debug screen. Superseded by 108. |

## 10. What the app sends, in order

This is the Gen 2 flow, to help a bridge imitate the app's read path:

1. **Connect.** Send 97. Repeat until a firmware version is known.
2. **On each 0x30 notice:**
   1. Send 49 echoing its three flags.
   2. **Device flag:** send 102. Retry every 500 ms, up to 4 tries.
      Answer each 0x41 with 96.
   3. **Module flag:** walk with 108 from 0xFFFF.
3. **Load scripts:**
   1. 72 from 0xFF until 0xFF comes back.
   2. For each script, 73 from 0xFFFF (retry every 2 s, up to 5 times).
   3. 80 for each group (same retry).
   4. 81 for DMX (same retry).
   5. 121 from 0xFFFF until an index above 65000 comes back.
4. **If no modules have arrived by then,** restart the 108 walk every 3 s.

Every message in that flow is `read` or `ack`.

## 11. Unknowns

| Unknown | How to settle it |
|---------|------------------|
| Remote response to 33, 34, 36, 38, 70, 98, 106, 110, 111 | Bench test, no igniters, modules in TEST. Passive capture is not possible for Gen 2: it never sends them. |
| 38's purpose and any data phase; the flash-drive script format | See section 8. |
| Wire meaning of the flag byte in 40 and 50 (inferred 1 = disable) | Bench test with read-back. |
| Replies to configuration messages 35, 39, 44, 128, 129, beyond the expected 0x30 | Passive capture of the official app. |
| Whether 70 is ever outbound | Capture. |
| 109's reply format | Capture of the Gen 1 app. |
| How 129's address applies to multi-bank modules | Bench test. |
| Whether the remote validates payload length against its own firmware branch (for example, a 5-byte 103 sent to 5.x firmware) | Bench test, no igniters. |
| Whether the remote enforces ARMED for 100, 103, 104, 114-117, 120 | Bench test, no igniters, remote in TEST. Expect a rejection. |
| Unit of 114 (tenths of a second is inferred) | Capture of a jump in the official app. |
