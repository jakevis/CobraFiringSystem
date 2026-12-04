# COBRA 18R2: messages from the remote to the host

Specification of every message a COBRA 18R2 sends to its host over USB
serial, as the official Android Control Panel app decodes it.

Unofficial. Built from static reading of two generations of the Android app
("Gen 1", older, plain Java; "Gen 2", current, Kotlin). Nothing here has been
checked against a live remote except the one captured 0x30 frame. Firmware
6.1 is the target; other firmware paths are mentioned only where they differ.

## Confidence tags

Every claim carries one of these:

- **[code]** read directly in readable decompiled source.
- **[bytecode]** read in the Gen 2 message parser, which the decompiler could
  not turn back into source; read from its register-level output instead.
  Equally firm as [code] for *what the app does*, but easier to misread.
- **[inferred]** deduced from names, log strings, UI use or analogy with
  the other app generation. Not proven.
- **[unknown]** cannot be settled statically. Each has a resolving test in
  the last section.

"What the app does" and "what the remote means" are different things. Where
the app looks buggy, both are stated, and the recommended behaviour for a new
implementation is given.

## Conventions

- Byte positions are **raw indices** into the complete frame as it arrives:
  `raw[0]` is the type byte, `raw[1]` the length byte. Field tables use the
  same numbering throughout.
- "BE16" / "BE32" mean big-endian unsigned 16 / 32-bit integers.
- All bytes are treated as unsigned (0-255) unless a quirk says otherwise.
  The app reads some bytes as signed Java bytes; those cases are flagged.
- Firmware version: the remote reports `major.minor.revision` (see 0x61).
  The app compares it as a string prefix ("5.0", "5.1", "6.0", anything
  else) and also as a number made by deleting the dots (6.1.0 becomes 610).
  Thresholds used: 609 (DMX), 720 and 810 (script header). A revision of
  10 or more would give a four-digit number; the app does not guard this.
  [code]

---

## 1. Framing

### 1.1 Frame layout [code, consistent with capture]

```
offset  0      1          2          3           4 ... n-2   n-1
        type   total len  frag no.   frag count  data        checksum
```

- `total len` (`raw[1]`) is the length of the whole frame including the
  type byte and the checksum. Data length is therefore `total len - 5`.
- `frag no.` counts from 1. `frag count` is the number of fragments in this
  message. A single-frame message has `01 01`.
- Checksum: low 8 bits of the sum of every byte before it
  (`raw[0]` .. `raw[n-2]`).
- The maximum message size constant in the app is 100 bytes. Whether this
  limits the frame length on the wire is [unknown].

Host-to-remote frames have no length or fragment bytes. They are out of
scope here except where a reply is described.

### 1.2 Byte-stream reframing (what Gen 2 does) [code]

The USB layer collects incoming bytes in a buffer and repeatedly:

1. Waits until at least 2 bytes are buffered.
2. Reads `raw[1]` as the frame length and waits until that many bytes are
   buffered.
3. Removes exactly that many bytes as one frame.

There is no start-of-frame marker, no resynchronisation, and no check that
the length is sane. A length byte of 0 or 1 would stall the loop for good. A
single dropped or extra byte misaligns every later frame.

### 1.3 Duplicate-frame suppression (what Gen 2 does) [code]

After reframing, Gen 2 converts each frame to hex text and **drops it if it
is byte-for-byte identical to the immediately preceding frame**. The
remembered frame is never cleared, so a frame is dropped however much time
has passed, as long as no different frame arrived in between.

Consequences:

- The remote repeats its 0x30 notice about once per second until it is
  acknowledged [capture]. Gen 2 acts on the first copy only.
- If two genuinely separate events produce identical frames back to back
  (for example two identical 0x30 notices with nothing between them), Gen 2
  ignores the second.

### 1.4 Checksum handling

- Gen 2 computes a checksum flag but sums one byte too many (it includes the
  checksum byte itself), so the flag is always false. The flag is never
  read. **Gen 2 does not verify checksums at all.** [code]
- Gen 1 verifies correctly and discards a frame whose checksum fails. [code]

### 1.5 Fragment reassembly

**Gen 2 [code]:**

| Fragment | What is kept |
|---|---|
| Only fragment (count <= 1) | Whole frame, *checksum included*, passed straight to the parser. |
| 1 of N | Bytes `0 .. n-2` (header and data; checksum dropped). |
| 2 .. N | Bytes `4 .. n-3`: header dropped, checksum dropped, **and the last data byte dropped too**. |

When the last fragment arrives the merged buffer is parsed. It has no
checksum, and its `raw[1]` is the first fragment's length, not the total.

**Gen 1 [code]:** for every fragment it keeps bytes `4 .. n-2`, i.e. only the
header and checksum are removed, then parses `type + all data`.

**The trailing-byte discrepancy.** Gen 2 throws away one more byte from each
later fragment than Gen 1 does. Either the remote pads every non-first
fragment with one extra byte (and Gen 1 keeps that padding), or Gen 2 has an
off-by-one and loses a real byte per fragment. Which is true is [unknown]:
no multi-fragment frame has been captured. Indices in later fragments of a
long message (script names, event descriptions) are affected only by a byte
or two, which is why the bug, if it is one, would go unnoticed.

A second consequence: for a single-frame message the parser sees the checksum
as the last array element; for a multi-fragment message it does not. Fields
read "if the frame is longer than N" can therefore pick up the checksum
byte. This is flagged per message below.

### 1.6 Recommended behaviour for a new implementation

1. Reframe on `raw[1]`. Reject lengths below 5 (and above a sane cap, for
   example 255) by discarding one byte and trying again.
2. Verify the checksum. On failure, discard one byte and resynchronise.
3. **Do not suppress duplicates.** Treat a repeat 0x30 as "still not
   acknowledged" and acknowledge it again. If de-duplication is wanted for
   load reasons, limit it to a short window (for example 200 ms).
4. Reassemble fragments by concatenating the data portion
   (`raw[4] .. raw[n-2]`) of every fragment in order, keyed on type, and
   abandon a partial message if fragment numbers skip or a different type
   arrives. Keep the trailing-byte question open: log the raw fragments
   until a capture settles it (test T1).
5. Parse field offsets against the reassembled message as
   `[type, len, 1, count, data...]` so that the raw indices in this document
   apply unchanged. Never treat the checksum as data.

---

## 2. Summary of inbound types

"Reply to" names the host command that causes the message. Host commands are
listed by value and the app's constant name.

| Dec | Hex | Constant | Length | Purpose | Unsolicited / reply | Conf. |
|---|---|---|---|---|---|---|
| 48 | 0x30 | ACK_REQ_DEVICE_STATUS | fixed, 9 | "Something changed" notice with three change flags | Unsolicited; repeats until acked with 0x31 | code + capture |
| 65 | 0x41 | VCOM_DEVICE_STATUS | fixed; 16 on fw 6.1 [inferred] | Remote channel, battery, mode and script state | Reply to 0x66 REQ_DEVICE_STATUS | bytecode |
| 66 | 0x42 | VCOM_FIREDCUES_DATA | fixed, >= 13 | Fired and last-fired cues for one channel | Reply; the requesting command is [unknown] | bytecode |
| 67 | 0x43 | VCOM_SCRIPTCUES_DATA | fixed, >= 10 | Cues used by scripts on one channel | Reply; requesting command [unknown] | bytecode |
| 68 | 0x44 | VCOM_SCRIPT_DATA | variable (strings) | One script's header, audio filename, name | Reply to 0x48 REQ_NEXT_SCRIPT_DATA | bytecode |
| 69 | 0x45 | VCOM_MODULE_DATA | fixed, 17 seen | One firing module (or one bank of a banked module) | Reply to 0x6C REQ_QUEUED_MODULE_DATA | bytecode |
| 70 | 0x46 | VCOM_SCRIPT_PING | 16 or more on fw 6.1 (18 with row index) | Running-script position ping | Unsolicited while a script runs [inferred] | bytecode |
| 71 | 0x47 | VCOM_CLEAR_MODULES | fixed | Clear the module list | Unsolicited [inferred] | bytecode |
| 80 | 0x50 | VCOM_REQ_GROUP_STR | variable (string) | One disable-group name | Reply to 0x50 REQ_GROUP_STR | bytecode |
| 82 | 0x52 | VCOM_DISABLE_GROUPS_DATA | not read | Confirms a disable-group change | Reply to 0x28 SET_DISABLE_GROUP [inferred] | bytecode |
| 83 | 0x53 | VCOM_DISABLE_MODULES_DATA | not read | Confirms a module-disable change | Reply to 0x32 SET_MODULE_DISABLE [inferred] | bytecode |
| 97 | 0x61 | VCOM_REQ_DEVICE_INFO | 10 to 18 | Device type, firmware, script id and count, device id | Reply to 0x61 REQ_DEVICE_INFO | bytecode |
| 101 | 0x65 | VCOM_REQ_ALL_EVENT_DATA | variable (string) | One pyro event of a script | Reply to 0x49 REQ_NEXT_EVENT_DATA | bytecode |
| 118 | 0x76 | VCOM_DMX_SCRIPTCUES_DATA | variable (string) | One DMX event of a script | Reply to 0x51 REQ_DMX_NEXT_EVENT_DATA | bytecode |
| 121 | 0x79 | VCOM_REQ_ALTERNATE_EVENT | variable (string) | One alternate-event entry | Reply to 0x79 REQ_ALTERNATE_EVENT | bytecode |

Any other type byte is ignored by Gen 2. [bytecode]

Note that 0x50, 0x61, 0x65 and 0x79 reuse the number of the host request
they answer. 0x52 and 0x53 were described as plain acks in earlier notes;
their constant names show they are data-change confirmations.

---

## 3. Message details

### 3.1 0x30 ACK_REQ_DEVICE_STATUS: change notice

Unsolicited. The remote sends it when something changes and repeats it
about once a second until the host acknowledges with 0x31. [capture for
repetition; code for the ack]

| Raw | Field | Meaning |
|---|---|---|
| 4 | device flag | 1 = remote status changed (channel, mode, battery, script state) |
| 5 | module flag | 1 = module list or a module's state changed |
| 6 | fired-cue flag | 1 = fired-cue data changed |
| 7 | unread | Not read by either app generation. [unknown] |

Gen 1 requires at least 4 data bytes before it will act (its minimum length
constant for this type is 5 = type + 4 data). That is why the frame is 9
bytes long, not 8: four data bytes, not three. [code]

**What the app does with it (Gen 2):** [bytecode, code]

- Ignored while a script download is in progress (scripts flag 2 or 10).
- If the module flag is 1 and no module walk has started, the app records a
  pending module change.
- If the device flag is 1: it raises the "device" event, combined with the
  fired-cue flag only. The module flag is not used in this branch.
- If the device flag is 0: it raises the event for the combination of
  module and fired-cue flags.
- Events, by (device, module, fired) flags: 1,1,1 = 20; 1,1,0 = 21;
  1,0,1 = 22; 1,0,0 = 17; 0,1,1 = 23; 0,1,0 = 18; 0,0,1 = 19.

Reactions to those events are in the state machine, section 4.

**Captured frame, byte by byte:**

```
30 09 01 01 01 01 00 20 5D
```

| Byte | Value | Meaning |
|---|---|---|
| 0 | 30 | Type 0x30, change notice |
| 1 | 09 | Total frame length 9 (type, length, 2 fragment bytes, 4 data bytes, checksum) |
| 2 | 01 | Fragment 1 |
| 3 | 01 | of 1 |
| 4 | 01 | Device flag set: remote status changed |
| 5 | 01 | Module flag set: module data changed |
| 6 | 00 | Fired-cue flag clear |
| 7 | 20 | Fourth data byte. Read by neither app. Meaning [unknown]: 0x20 is bit 5; it may be a status bitmap (in the 0x41 mode byte, 0x20 is "script running", but no evidence links the two). |
| 8 | 5D | Checksum: 30+09+01+01+01+01+00+20 = 0x5D |

Gen 2's reaction: device flag 1, so event 17 (the module flag is not
combined in this branch). It sends the acknowledgement `31 01 00 00 32`,
then requests device status with 0x66. Because the module flag was also set,
it records a pending module change. [bytecode, code]

The capture showed this frame unchanged through a channel change and a
module being keyed on and off. That is consistent with the remote
repeating an unacknowledged notice rather than reporting each change.
[capture; interpretation inferred]

### 3.2 0x41 VCOM_DEVICE_STATUS: remote status

Reply to 0x66. Firmware 6.1 layout [bytecode]:

| Raw | Field | Notes |
|---|---|---|
| 4-5 | Remote channel, BE16 | |
| 6 | Remote battery | Raw value; the app displays it as "P" followed by the number. Scaling [unknown]. |
| 7 | Mode byte | See below |
| 8 | Alternate event 1 fired number | Meaning [inferred] from name |
| 9 | Alternate event 2 fired number | [inferred] |
| 10 | SMPTE / timecode status | Name only; meaning [unknown] |
| 10-11 | EventIndex | Read **little-endian**: `raw[11]` high, `raw[10]` low. Overlaps the SMPTE byte. Same in Gen 1. Correct layout [unknown]. |
| 12 | unread | |
| 13 | GPS status | Name only. If the frame length is exactly 16, the same byte is also stored as a "script status value". [unknown] |
| 14 | unread | |

Mode byte, `raw[7]`: [code for masks; meanings from constant names]

| Bits | Meaning |
|---|---|
| bits 0-1 | 1 = TEST, 2 = ARMED. The app logs these as TEST / ARM key events. |
| 0x08 | Firing mode (meaning of set/clear [unknown]) |
| 0x10 | Script started |
| 0x20 | Script running |
| 0x40 | Awaiting timecode |
| 0x80 | Awaiting deadman |

After every 0x41 the app sends `60 60` (status pingback). [bytecode]

Firmware 6.0 has the same layout without the GPS byte; 5.x differs and is
out of scope.

### 3.3 0x42 VCOM_FIREDCUES_DATA: fired cues

Ignored while the scripts flag is 2. Firmware 6.x layout [bytecode]:

| Raw | Field | Notes |
|---|---|---|
| 4-5 | Channel | Combined from `raw[4]` and `raw[5]` **without masking to unsigned**, so a byte of 0x80 or more sign-extends. A value of -1 or 255 means "no more data". |
| 6-8 | Fired cues | 6 bits per byte: cues 1-6 in `raw[6]` bits 0-5, cues 7-12 in `raw[7]`, cues 13-18 in `raw[8]` |
| 9-11 | Last fired cues | Same 6-bit packing |

Cue numbering: bit k of the 18-bit value is cue k+1. [code]

On a valid channel the app stores the two lists and sets the fired-cue flag
to 2; on the end marker it sets it to 0. It also stores `raw[6..8]` a second
time with **8-bit** packing (`raw[6] | raw[7]<<8 | raw[8]<<16`), which is
inconsistent with the 6-bit lists; the 6-bit form matches how module
continuity is packed. [bytecode]

How the app obtains 0x42 is [unknown]: its fired-cue request (0x6D) crashes
before sending (section 4.5). The remote may send 0x42 on its own after the
0x30 fired-cue flag.

### 3.4 0x43 VCOM_SCRIPTCUES_DATA: script cues

Firmware 6.x layout [bytecode]:

| Raw | Field |
|---|---|
| 4-5 | Channel, BE16 |
| 6-8 | Cue mask, 8-bit packing: `raw[6] | raw[7]<<8 | raw[8]<<16` |

The app stores the mask as "script cues" for that channel, keeping the
channel's previous fired cues. The length check only requires 5 bytes, so a
short frame would throw. Whether the mask is 8-bit or 6-bit packed on the
wire is [unknown] (Gen 1 uses the same 8-bit form). The trigger for this
message is [unknown].

### 3.5 0x44 VCOM_SCRIPT_DATA: script header

Reply to 0x48 REQ_NEXT_SCRIPT_DATA. Long, so normally fragmented. Firmware
6.1 path [bytecode]. Bytes are read as **signed** in several fields, so
0xFF reads as -1.

| Raw | Field | Notes |
|---|---|---|
| 4 | Script id | -1 (0xFF) = no more scripts |
| 5 | Trigger button 1 | |
| 6 | Trigger button 2 / deadman | 0-17 = button n+1; 22 = autofire; 28 = external deadman trigger; -1 = none [code for the mapping] |
| 7-8 | Trigger channel | App combines with bitwise OR, not a shift: `raw[7] OR raw[8]`. Likely an app bug; real layout probably BE16 [inferred] |
| 9-10 | End channel | Same OR quirk; the app's "-1 = none" test can never fire |
| 11 | Fire-disable button | -1 = none |
| 12 | Number of disable groups | |
| 13 | Alternate fire button 1 | -1 = none |
| 14 | Alternate fire button 2 | -1 = none |
| 15 | Timecode | 0 = none, 1 = timecode 1, 2 = timecode 2 |
| 16-17 | Pyro event count, BE16 | |
| 18-21 | Script length, BE32 | If above 2^24, the app subtracts 2^24 (the 2^24 bit marks a step script, see 0x65). Units: hundredths of a second [verified on fw 6.1.9; the app's tenths reading is wrong]. |
| 22 | Alternate event 1 length | |
| 23 | Alternate event 2 length | |
| 24 | DMX flag | |
| 25-26 | DMX event count, BE16 | |
| 27-28 | Total event count, BE16 | |
| 29-32 | GPS time, BE32 | Units [unknown] |
| 33-34 | Module script timeout, BE16 | Only when firmware number >= 720; default 1 |
| 35-40 | Show code, 6 ASCII bytes | Only when firmware number >= 810; trailing NULs trimmed |
| strings | Audio filename, NUL-terminated, then script name, NUL-terminated | Start at 33 (fw < 720, includes 6.1), 35 (720-809) or 41 (>= 810). The app drops the last byte of the name slice. |

Minimum length accepted: more than 10. Firmware 6.0 is similar with strings
from 29 and no GPS time.

### 3.6 0x45 VCOM_MODULE_DATA: one module

Reply to 0x6C REQ_QUEUED_MODULE_DATA. Firmware 6.1 path [bytecode]:

| Raw | Field | Notes |
|---|---|---|
| 4-5 | Module id, BE16 | 0xFFFE = start-of-list marker; 0xFFFF = end of list |
| 6-8 | Test results / continuity and type bits | See below |
| 9 | Key and signal | Bit 7 clear = key "on" (logged as TEST); bit 7 set logged as ARM. Bits 0-6 = signal strength; 70-99 treated as good. Mapping of the module's 3-position key [unknown] |
| 10-11 | Channel, BE16 | Subtract 2048 if >= 2048 (bit 3 of `raw[10]`) |
| 10 bit 3 | Armed | 0x08 in `raw[10]` = module armed. (Same bit as the 2048 above.) |
| 12 | Batteries | Low nibble = battery 1, high nibble = battery 2. Below 3 is shown as low. Scaling [unknown] |
| 13 | Igniter mode and voltage | Bit 3 clear = "Clip-on" (Talon), set = "eMatch". Voltage: bit 2 = 24 V; else bits 0-1 = 3 is 18 V, bit 1 = 14.8 V, bit 0 = 12 V, else 9 V |
| 14 | DMX value | Passed to the module record as its DMX value [code for the record field] |
| 15-16 | Parent module id, BE16 | Only read if the frame is longer than 16 bytes. See caveat |

**Module type** [bytecode]:

| Condition | Type | Banks |
|---|---|---|
| `raw[6]` bit 7 set, `raw[7] & 0xC0` = 0xC0 | 90M | 5 |
| same, = 0x80 | 72M | 4 |
| same, = 0x40 | 54M | 3 |
| same, = 0x00 | 36M | 2 |
| `raw[6]` bit 7 clear, `raw[8] & 0xC0` = 0x80 | WSQP / LeMaitre | 1 |
| same, `raw[8] & 0xC0` = 0xC0 | 6M | 1 |
| otherwise, `raw[6]` bit 6 set | AudioBox | 1 |
| otherwise | 18M | 1 |

An 18M with the top two bits of both `raw[6]` and `raw[8]` clear is flagged
"18M-A"; 0x40 in those bits is the "18M-B" flag value. [code]

**Continuity, 18M and banked modules** [code]: the low 6 bits of each byte
carry 6 cues. Cue 1-6 = `raw[6]` bits 0-5, cue 7-12 = `raw[7]` bits 0-5,
cue 13-18 = `raw[8]` bits 0-5. A set bit means continuity (shown green).
The top two bits of each byte are the type bits above.

**6M** [bytecode]: the slot is the top two bits of `raw[7]`, read as signed:
slot 0 = cues 1-6 from `raw[6]`, slot 1 = cues 7-12 from `raw[7]`,
otherwise cues 13-18 from `raw[8]`.

**Banked modules (36M to 90M)** [bytecode, code]: each bank arrives as its
own 0x45 record with its own id. Banks have their own channel and their own
cues 1-18; they are **not** cues 19-36 of one channel. The parent id tells
the app which physical module a bank belongs to; bank index = id minus
parent id (0 = bank A, up to E). A record whose id differs from its parent
is stored as a sub-bank.

**Caveat on the parent id** [bytecode, unknown]: all demo records bundled
with the app are 17 bytes. With the checksum kept in the parse array, a
17-byte frame passes the "longer than 16" test and the parent id is built
from `raw[15]` and the **checksum**. Either real banked-module frames are
longer, or the app mis-reads them. Test T4.

**Example** (demo data bundled with the app):

```
45 11 01 01 00 25 00 00 40 86 00 0E 99 02 00 00 EC
```

Id 0x0025; not banked; `raw[8] & 0xC0` = 0x40, `raw[6]` bit 6 clear, so an
18M (B flag); no continuity on any cue; key bit set, signal 6; channel 14,
not armed; batteries 9 and 9; Clip-on, 14.8 V; DMX value 0; checksum 0xEC.

After every record except the markers, the app asks for the next one with
0x6C and that record's id. [bytecode]

### 3.7 0x46 VCOM_SCRIPT_PING: running-script ping

Needs length >= 8; ignored while the scripts flag is 2. Firmware 6.1
[bytecode]:

| Raw | Field |
|---|---|
| 4-7 | Elapsed time, BE32. Units: tenths of a second [inferred] |
| 7 | Also stored separately as an "index"; it duplicates the low byte of the elapsed time [bytecode; purpose unknown] |
| 8 | Script index |
| 9-10 | Event index, BE16 |
| 11-14 | GPS time, BE32 |
| 15-16 | Row index, BE16; -1 if absent |

Firmware 5.x/6.0: the same first fields without GPS time and row index.

The app treats a running script as stopped if no 0x46 arrives for more than
500 ms (section 4.5), which implies the remote sends it at least every half
second while a script runs. [code; rate inferred]

### 3.8 0x47 VCOM_CLEAR_MODULES

No data fields read. The app clears its module list. [bytecode]

### 3.9 0x50 group name

Reply to 0x50 REQ_GROUP_STR. Data from `raw[4]` is a string, the name of the
disable group the app asked for. The app stores it against the current group
index and requests the next one. [bytecode]

### 3.10 0x52 and 0x53: disable confirmations

Neither payload is read. On 0x52 the app refreshes the on-screen state of
the currently selected disable group; on 0x53 it recolours the currently
selected disabled module. Gen 1 only logs them. [code]

### 3.11 0x61 device info

Reply to 0x61 REQ_DEVICE_INFO, which the app sends on connecting.
[bytecode]

| Raw | Field | Notes |
|---|---|---|
| 4 | Device type | 1 = 18R2, anything else = 18R3 |
| 5 | Firmware major | |
| 6 | Firmware minor | |
| 7 | Firmware revision | |
| 8 | Firmware sub-revision | A character |
| 9-12 | Script id, BE32 | Only if the frame is longer than 12 |
| 13 | Script count | Only if the frame is longer than 16 |
| 14-16 | "MAC address", 24-bit | Only if longer than 16. Probably a device id [inferred] |

The same checksum caveat as 0x45 applies to the "longer than" tests. If the
firmware string starts with "5.0" or "6.0", the app reports the remote as
not supported; otherwise it accepts it. Gen 1 needs at least 5 data bytes.

### 3.12 0x65 event data: one pyro event

Reply to 0x49 REQ_NEXT_EVENT_DATA. Firmware 6.1 path [bytecode]:

| Raw | Field | Notes |
|---|---|---|
| 4 | Script index | |
| 5-6 | Event index, BE16 | |
| 7-10 | Time, BE32 | Hundredths of a second [verified on fw 6.1.9; the app formats it as tenths]. Values >= 2^24 mark a **step** event (fired manually) when the event index is below 6000. |
| 11-12 | Channel, BE16 | |
| 13-16 | Cue mask, BE32 | Bit k = cue k+1 |
| 17 | Group number | 0 when the event has no group |
| 18-19 | Row index, BE16 | Line number of the event in the CSV file, counting the header row as line 1 |
| 20 onward | Description string | ASCII, followed by two `00` bytes before the checksum |

Bytes 17 onward are [verified on fw 6.1.9] with a five-event test script:
rows 2-6 came back as `00 02` to `00 06`, descriptions intact, cue 18 as mask
`00 02 00 00`. The app's "event count" and "fire time" readings of bytes
18-23 are wrong. Where a pulse time or DMX data would sit is not yet known
(the test script had none); the two trailing `00` bytes are candidates.

### 3.13 0x76 DMX event

Reply to 0x51 REQ_DMX_NEXT_EVENT_DATA. Firmware 6.1 path [bytecode]:

| Raw | Field | Notes |
|---|---|---|
| 4 | Script index | |
| 5-6 | DMX event number, BE16 | Above 60000 = end of this script's DMX events |
| 7-10 | Time, BE32 | Units: tenths [inferred] |
| 11-12 | DMX channel | The app masks the combined value to 8 bits, so only `raw[12]` survives. DMX channels run to 512, so this is probably an app bug [inferred] |
| 13 | DMX value | |
| 14-15 | Duration | Combined from signed bytes; values with bit 7 set will be wrong |
| 16 | DMX universe | |
| 17-18 | Row index, BE16 | Only if the frame is longer than 16; else -1 |
| 19 onward | Description string | |

The app stores the event number in the "event count" slot too. On firmware
6.0 the layout shifts: event number at 4-5, time 6-9, channel 10, value 11,
duration 12-13, universe 14, event count 15-16, description from 17.
[bytecode; field names from the app's save function]

### 3.14 0x79 alternate event

Reply to 0x79 REQ_ALTERNATE_EVENT. [bytecode]

| Raw | Field |
|---|---|
| 4 | Script index |
| 5 | Alternate event number |
| 6-7 | Event index, BE16. Above 65000 = end of this alternate event's list |
| 8 | Time index (one byte as read; likely too narrow, [unknown]) |
| 9-10 | Channel, BE16 |
| 11 | Cue number |
| 12-13 | Row index, BE16 |
| 14 onward | Description string |

---

## 4. Session state machine (Gen 2 as written)

### 4.1 State the app keeps [code]

| Flag | Values used |
|---|---|
| Firmware | -1 unknown, 1 request outstanding, 0 done |
| Device | 0 idle, 1 change seen, 2 status requested |
| Module | -1 idle, -10 change pending, 1/3 walk starting, 2 walk in progress, 0 done |
| Fired cues | 0 idle, 1 change seen, 2 data received |
| Scripts | 2 or 10 download in progress; 11, 12 later stages |

### 4.2 Connect

1. Open the port (19200 8N1, DTR and RTS on; baud appears not to matter).
2. Send `61 61` (REQ_DEVICE_INFO). The checker resends it on every tick while
   the firmware flag is 1. Separately, any event while the firmware is still
   unknown (flag -1 or 0) and more than 1 s after the last request causes
   another `61 61`.
3. 0x61 arrives: firmware recorded, flag 0, retries stop.

### 4.3 Change notice handling

| Event | Ack sent | Then |
|---|---|---|
| 17 device | `31 01 00 00 32` (only if the device flag was 0) | Device flag 1; checker sends `66 66` |
| 18 module | `31 00 01 00 32` | Module flag 1 then 3; send `6C FF FF` + checksum to start the walk |
| 19 fired cues | `31 00 00 01 32` | Fired-cue flag 1 |
| 20-23 | Combinations of the above | |

### 4.4 Device status

- Checker sees device flag 1: sends `66 66`, sets flag 2.
- While flag 2: if more than 500 ms since the last request, resend `66 66`;
  after 4 resends give up and set flag 0.
- 0x41 arrives: app sends `60 60`; the screen updates and the flag returns
  to 0.

### 4.5 Other timers [code]

- Checker tick: 200, 400 or 600 ms depending on state.
- Module walk: request with 0xFFFF, the remote answers 0xFFFE (start), then
  one 0x45 per module or bank; each is followed by `6C` + that id. 0xFFFF
  ends the walk. If the walk stalls for 3 s, the app restarts it with
  0xFFFF.
- Fired cues: with the fired-cue flag at 1, the checker calls the fired-cue
  request on every tick, but that request reads from an empty map and throws
  (the exception is swallowed). **0x6D is never actually sent.** How 0x42
  then arrives is [unknown].
- Script, event, DMX, group and alternate-event downloads: if no reply within
  2 s, re-request; after 5 tries, report an error.
- Running script: if more than 500 ms passes without a 0x46, the app treats
  the script as stopped.

### 4.6 Recommended behaviour for a new implementation

- Acknowledge every 0x30, including repeats, with 0x31 carrying the flags
  received.
- On the device flag, send 0x66 and retry every 500 ms, up to 4 times.
- On the module flag, walk modules from 0xFFFF; restart after 3 s of
  silence.
- On the fired-cue flag, do not depend on 0x6D until test T3 settles how
  0x42 is obtained.
- Re-request device info (`61 61`) until it is answered; read nothing else
  until the firmware is known, because layouts depend on it.

---

## 5. Unknowns and tests that would settle them

All tests are passive or read-only: they listen, or send only the read
requests already used by the official app. None arms, fires or changes
settings.

| # | Unknown | Resolving test |
|---|---|---|
| T1 | Whether later fragments carry one padding byte (Gen 2 right) or not (Gen 1 right) | Capture any multi-fragment reply (0x44 with a long script name is easiest) and compare the last data byte of fragments 2..N with the known name text |
| T2 | Meaning of `raw[7]` (0x20) in the 0x30 notice | Log 0x30 frames across power-up, key changes, script load and running; see which bits move |
| T3 | How 0x42 (and 0x43) are triggered | Cause a fire-cue change while logging; note whether 0x42 arrives unrequested after the 0x30 ack |
| T4 | Real 0x45 frame length, and where the parent id sits for 36M-90M banks | Walk modules with a banked module present; record frame lengths and compare ids |
| T5 | True 0x65 layout from byte 17 on | Read back a script with known event descriptions, groups and row numbers; align the bytes |
| T6 | Remote battery scale (0x41 `raw[6]`) and module battery nibble scale | Read at several known battery voltages |
| T7 | 0x41 bytes 10-14: SMPTE, EventIndex, GPS status | Read status during idle, a running script, and with timecode set |
| T8 | 0x41 firing-mode bit (0x08) meaning | Toggle firing mode on the remote and read status |
| T9 | Module key bit meaning for a three-position key | Read one module in OFF/TEST/ARM |
| T10 | Units of script length, ping elapsed time and GPS time | Run a script of known length; compare with the pings |
| T11 | 0x76 DMX channel width and duration sign | Read back a DMX script with channels above 255 and durations above 32767 |
| T12 | 0x79 time-index width | Read back an alternate event with a time above 25.5 s |
| T13 | Maximum frame length on the wire | Observe the longest fragment in T1 and T5 |
| T14 | Whether 0x47, 0x46 are ever unsolicited | Log passively during script runs and module power cycles |
