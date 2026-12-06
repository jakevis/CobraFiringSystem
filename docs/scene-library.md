# Scene library

The scenes, shows, planned modules, cue inventory and stock live on the
bridge as one JSON document, "the library". The phone app and `tools/scenes.py` (on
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
 "stock":[{"id":"str","name":"str","qty":12,"category":"cake","duration_s":18,
           "shots":25,"calibre_mm":30,"supplier":"str","sku":"str","notes":"str"}],
 "modules":[{"channel":0,"type":"18M","name":"str"}],
 "inventory":[{"id":"str","channel":0,"cue":1,"name":"str","duration_s":3.5,"notes":"str","wired":true,
               "stock_id":"str"}],
 "scenes":[{"id":"str","name":"str","trigger_channel":0,"trigger_button":1,"return_channel":0,
            "events":[{"t":100,"channel":0,"cue":1,"note":"str"}]}],
 "shows":[{"id":"str","name":"str","scene_ids":["..."]}]}
```

- `stock` (optional): the fireworks owned, not tied to a cue. `id` and
  `name` are required, `id` unique within the stock; everything else is
  optional. `qty` is a whole number 0 or more (absent means 1);
  `category` is free text (suggested: cake, single shot, comet, mine,
  fountain, rocket, roman candle, shell, wheel, novelty, other);
  `duration_s` a number 0 or more; `shots` a whole number 1 or more;
  `calibre_mm` a number above 0; `supplier`, `sku` and `notes` free text.
  Other fields (for example `price`) are allowed and kept. Stock does not
  change the CSV.
- `modules` (optional): the planned modules, so scenes can be built with
  the remote off. One entry is one physical module. `channel` 0-199;
  `type` is free text (known values `18M`, `36M`); `name` optional. A `36M`
  covers two channels, `channel` (bank A) and `channel + 1` (bank B), which
  is how the real hardware presents it (docs/protocol/verified.md); an
  `18M` or any other type covers one channel. Modules must not overlap (no
  channel covered twice), so a `36M` cannot sit on channel 199.
- `inventory`: what is loaded on which cue. `channel` 0-199, `cue` 1-18,
  at most one entry per channel and cue. `duration_s`, `notes` and `wired`
  (true / false) are optional. `stock_id` (optional) is the id of the
  stock item on that cue; the entry still carries its own `name` (copied
  from the stock item when it is assigned), so the CSV and older readers
  keep working. Not stored but worked out: a stock item's `used` is the
  number of inventory entries whose `stock_id` is its id, and its `left` is
  `qty - used`.
- `scenes`: one scene is one script on the remote. `trigger_button` is
  1-18 or the strings `"STEP"` / `"AUTO-FIRE"`. `trigger_channel` and
  `return_channel` (0-199) are optional; in the CSV a missing trigger
  channel is written as 0 and a missing return channel as the trigger
  channel, because the remote refuses a file with an empty trigger channel. `events[].t` is the time from the
  trigger press in **hundredths of a second** (a whole number); `channel`
  0-199, `cue` 1-18, `note` optional.
- `shows`: an ordered list of scene ids. Loading a show's CSV replaces
  every script on the remote, and the remote holds at most 100.
- Names, notes and types (and a stock item's category, supplier and sku)
  must not contain commas, double quotes or line breaks (they end up in a CSV that is not quoted). They are refused, not
  escaped.
- Fields not listed here are allowed and must be kept by anything that
  rewrites the document (the app and the tool both do).

`tools/scenes.py validate` checks all of this, plus: ids unique (scenes,
shows, inventory, stock), every scene id in a show exists, no show with more than
100 scenes. Warnings (not errors): an event whose channel and cue are not
in the inventory, a channel used by the inventory or an event that no
planned module covers (only when `modules` lists any), a scene with no
events or more than 1000, a show with no scenes, names outside plain
ASCII, an inventory `stock_id` that is not in the stock, a stock item with
`used` above `qty`.

The rules are written once, in `skills/cobra-library/validate_import.py`
(the AI skill's own checker); `tools/scenes.py` imports them from there.

## Import

An import document is what an AI assistant (see `skills/`) or a person
produces to load into the library: the same JSON as the library, with
`"v":1` and **any subset** of the sections `stock`, `modules`,
`inventory`, `scenes`, `shows`. Two optional extra top-level fields,
`"kind":"cobra-library-import"` and `"source":"str"` (free text, for
example the order sheet's name), are not copied into the library, and
neither is any other top-level field. Each item in a section is a whole
item, valid on its own as in the library.

Pasted text may have prose or a ```` ```json ```` fence around the JSON:
the first top-level JSON object in the text whose `"v"` is 1 is the import.

The import itself is checked first: the same rules as the library, except
that no section is required (at least one must be there), and references
to things outside the import (a show's scene, an event's cue, an inventory
entry's stock item) are left to the check of the result.

The person chooses one of two ways to apply it.

**Add items** (merge). For each section in the import:

- `stock`, `inventory`, `scenes`, `shows` are matched by `id`. An item
  with a new id is added at the end, in import order. An item with an id
  already there updates it in place: each field in the import replaces the
  same field, and fields only the library's item has are kept. Arrays (a
  scene's `events`, a show's `scene_ids`) are fields, so they are replaced
  whole.
- `inventory` also: once all the entries are added or updated, any library
  entry that is not in the import and sits on the same channel and cue as
  an imported entry is removed (the imported one takes the cue). Doing this
  after the updates means two imported entries that swap cues do not
  remove each other.
- `modules` are matched by `channel`, with the same update rule. Once all
  are added or updated, any library module that is not in the import and
  covers a channel that an imported module covers is removed (a `36M`
  covers N and N+1). An imported `18M` on channel 0 that updates a `36M`
  on channel 0 therefore frees channel 1 for an imported module there.

**Replace with**: each section in the import replaces that whole section
of the library. Sections not in the import stay as they are (so a stock
list imported with Replace swaps the stock and touches nothing else).

Either way the result must pass the full check above; if it does not,
nothing is applied and the errors are shown. Before applying, the app and
the tool show a preview: per section, how many items are added, updated
and removed (with Add, the removed inventory entries and modules are
listed with what took their place), and the warnings. An import is one
library write (one rev).

`examples/import/` holds import documents with the results expected
against `examples/library.json`; `examples/import/README.md` explains
them. The app and `tools/scenes.py --selftest` both check against them.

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
python3 tools/scenes.py validate lib.json                   # offline; also takes an import document
python3 tools/scenes.py --host <ip> import order.json --add      # preview only (or --replace)
python3 tools/scenes.py --host <ip> import order.json --add --yes   # apply: one write with the rev it read
python3 tools/scenes.py --host <ip> stock                   # stock with qty, used and left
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
- `import` reads FILE as text (pasted prose and a ```` ```json ```` fence
  are fine), prints the preview, and refuses if the import or the result
  has errors. It writes only with `--yes`; without it, it is a dry run.
  With `--file LIB` it works on a local file.
- `put` without `--rev` uses the bridge's current rev, so it overwrites
  whatever is there; with the rev that `get` printed it is refused if
  anything changed since.
- `csv` and `send` take a show id (or its name) and work on the bridge's
  library, or on a local file with `--file LIB`. A library with errors is
  refused; warnings are printed.
- `send` replaces the CSV stored on the bridge. Loading it on the remote
  still needs drive mode and a person at the remote.
