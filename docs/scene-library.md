# Scene library

The scenes, shows, planned modules and cue inventory live on the bridge as
one JSON document, "the library". The phone app and `tools/scenes.py` (on
a Mac) both read and write it over WiFi. The bridge stores the document as
it is sent: it checks only that it is valid JSON with `"v":1` at the top,
and does not look inside. Everything else in this file is the agreement
between the app and the tool.

A show becomes a COBRA script file (`cobra.csv`, see
[script-format.md](script-format.md)) that the remote loads from a USB
drive at power-on: `tools/scenes.py send` stores it on the bridge, and
drive mode (`tools/drive.py start`, firmware/README.md "Drive mode")
serves it to the remote.

## HTTP API

On the bridge, both interfaces, no authentication (trusted network only).
Every response carries `Access-Control-Allow-Origin: *` and
`Access-Control-Expose-Headers: ETag`; the preflight
(`OPTIONS /api/library`) allows `PUT` and the `If-Match` header.

| Request | Reply |
|---|---|
| `GET /api/library` | 200, the stored document exactly as stored (`application/json`), header `ETag: "<rev>"`. If nothing is stored: `{"v":1,"inventory":[],"scenes":[],"shows":[]}` with `ETag: "0"`. |
| `PUT /api/library` | the whole document as the body, header `If-Match: "<rev>"` |
| `GET /api/library/info` | `{"rev":N,"bytes":N,"max_bytes":N}` (also with the ETag header) |

`rev` is a whole number that goes up by one on every successful write.

`PUT` answers:

- 200 `{"ok":true,"rev":<new>}`.
- 409 `{"ok":false,"error":"conflict","rev":<current>}` when `If-Match`
  is missing or is not the current rev. Nothing is written: read the
  library again, redo the change, and send it with the new rev.
- 400 `{"ok":false,"error":"bad_json","detail":"..."}` when the body is
  empty, not valid JSON (strict: no trailing commas, UTF-8 only, nesting at
  most 64 deep), not an object at the top, or has no top-level `"v"` whose
  value is exactly `1`.
- 413 `{"ok":false,"error":"too_large","bytes":N,"max_bytes":126976}`.
- 503 `{"ok":false,"error":"in_drive_mode",...}` in drive mode (a flash
  write would stall the USB drive; `GET` still works), and
  `{"ok":false,"error":"busy",...}` during an OTA upload.
- 507 `slot_full` if the firmware image has grown into the library area
  (see "Where it is kept").

`If-Match` takes `"N"` (as the ETag), and also `W/"N"` or a bare `N`.
`*` is not accepted.

## The document (v 1)

```
{"v":1,
 "modules":[{"channel":0,"type":"18M","name":"str"}],
 "inventory":[{"id":"str","channel":0,"cue":1,"name":"str","duration_s":3.5,"notes":"str","wired":true}],
 "scenes":[{"id":"str","name":"str","trigger_channel":0,"trigger_button":1,"return_channel":0,
            "events":[{"t":100,"channel":0,"cue":1,"note":"str"}]}],
 "shows":[{"id":"str","name":"str","scene_ids":["..."]}]}
```

- `modules` (optional): the planned modules, so scenes can be built with
  the remote off. One entry is one physical module. `channel` 0-199;
  `type` is free text (known values `18M`, `36M`); `name` optional. A `36M`
  covers two channels, `channel` (bank A) and `channel + 1` (bank B), which
  is how the real hardware presents it (docs/protocol/verified.md); an
  `18M` or any other type covers one channel. Modules must not overlap (no
  channel covered twice), so a `36M` cannot sit on channel 199.
- `inventory`: what is loaded on which cue. `channel` 0-199, `cue` 1-18,
  at most one entry per channel and cue. `duration_s`, `notes` and `wired`
  (true / false) are optional.
- `scenes`: one scene is one script on the remote. `trigger_button` is
  1-18 or the strings `"STEP"` / `"AUTO-FIRE"`. `trigger_channel` and
  `return_channel` (0-199) are optional. `events[].t` is the time from the
  trigger press in **hundredths of a second** (a whole number); `channel`
  0-199, `cue` 1-18, `note` optional.
- `shows`: an ordered list of scene ids. Loading a show's CSV replaces
  every script on the remote, and the remote holds at most 100.
- Names, notes and types must not contain commas, double quotes or line
  breaks (they end up in a CSV that is not quoted). They are refused, not
  escaped.
- Fields not listed here are allowed and must be kept by anything that
  rewrites the document (the app and the tool both do).

`tools/scenes.py validate` checks all of this, plus: ids unique (scenes,
shows, inventory), every scene id in a show exists, no show with more than
100 scenes. Warnings (not errors): an event whose channel and cue are not
in the inventory, a channel used by the inventory or an event that no
planned module covers (only when `modules` lists any), a scene with no
events or more than 1000, a show with no scenes, names outside plain
ASCII.

## CSV for a show

For each scene in show order: a header row

```
trigger_channel,trigger_button,,return_channel,,name
```

(an absent field is left empty), then its events sorted by `t` (events
with the same `t` keep their order in the document):

```
hh:mm:ss.ss,channel,cue,description
```

The description is the event's `note`, or if it has none the inventory
name for that channel and cue, or empty. Then one last line `end`. Every
line ends in CR LF, the last one too. The `bench` show in
`examples/library.json` gives exactly `examples/cobra.csv`.

## Where it is kept

The partition table cannot change over OTA, so the library lives in the
tail of the two OTA app slots, below the drive-mode CSV
(firmware/README.md, "Scene library"):

```
slot size - 512 KB   library copy A   128 KB: 4 KB header, up to 126976 bytes
slot size - 384 KB   library copy B   128 KB
slot size - 256 KB   cobra.csv store  (drive mode)
```

That is four places in all. A write goes to the slot that is not running,
to the copy there that is not the newest, header last; a read takes the
valid copy with the highest rev. So a power cut during a write leaves the
previous rev, and restarts and OTA updates keep the library.

What can destroy it:

- A firmware image larger than 1472 KB (it is about 1225 KB now), forced
  through with `deploy.py --overwrite-data` (the board and `deploy.py`
  refuse it otherwise): it writes over the copies in the slot it goes to.
  If the newest copy was there, an older rev (or nothing) is what is left.
- Erasing the whole flash, or flashing a full image over the cable that
  covers the slots.
- Nothing else in the firmware writes there; drive mode and the CSV store
  do not touch it.

## Tool: tools/scenes.py

Python 3, standard library only. `--host` as the other tools
(`cobra-bridge.local` by default; the IP from `deploy.py --status` is
faster).

```
python3 tools/scenes.py --host <ip> info                    # rev, size, limit
python3 tools/scenes.py --host <ip> get -o lib.json         # prints the rev
python3 tools/scenes.py validate lib.json                   # offline
python3 tools/scenes.py --host <ip> put lib.json --rev 7    # refused if the bridge is no longer at rev 7
python3 tools/scenes.py --host <ip> add-scene scene.json    # add, or replace the scene with that id
python3 tools/scenes.py --host <ip> remove-scene finale     # also drops it from every show
python3 tools/scenes.py --host <ip> set-inventory inv.json  # a JSON array, or a library file
python3 tools/scenes.py --host <ip> set-modules mods.json
python3 tools/scenes.py --host <ip> add-show evening "Evening show" bridgetest finale
python3 tools/scenes.py --host <ip> remove-show evening
python3 tools/scenes.py --host <ip> csv evening -o show.csv
python3 tools/scenes.py --host <ip> send evening            # store as cobra.csv; does NOT start drive mode
python3 tools/scenes.py --selftest                          # offline, fake bridge
```

- The editing commands read the library, change it, validate it, and
  write it back with the rev they read; if the app wrote in between, the
  bridge refuses (409) and nothing changes: run the command again. With
  `--file LIB` they edit a local file instead, with no bridge.
- `put` without `--rev` uses the bridge's current rev, so it overwrites
  whatever is there; with the rev that `get` printed it is refused if
  anything changed since.
- `csv` and `send` take a show id (or its name) and work on the bridge's
  library, or on a local file with `--file LIB`. A library with errors is
  refused; warnings are printed.
- `send` replaces the CSV stored on the bridge. Loading it on the remote
  still needs drive mode and a person at the remote.
