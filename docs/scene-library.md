# Scene library

The scenes, shows, planned modules, each show's cue map and the stock live
on the bridge as one JSON document, "the library". The phone app and `tools/scenes.py` (on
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
           "shots":25,"calibre_mm":30,"supplier":"str","sku":"str","notes":"str","fired":0}],
 "modules":[{"channel":0,"type":"18M","name":"str"}],
 "racks":[{"id":"rack-a","name":"A","rows":5,"cols":10,"spacing_m":0.075,"height_m":0.3}],
 "ematches":[{"length_m":1},{"length_m":2,"count":120}],
 "inventory":[],
 "scenes":[{"id":"str","name":"str","trigger_channel":0,"trigger_button":1,"return_channel":0,
            "events":[{"t":100,"channel":0,"cue":1,"note":"str"}]}],
 "shows":[{"id":"str","name":"str","scene_ids":["..."],
           "archived":true,"fired":"2026-12-25","fired_pieces":{"stock id":36},"last_fired":"2025-12-25",
           "positions":[{"id":"str","name":"str","x_m":15,"depth_m":3}],
           "module_positions":[{"channel":0,"position_id":"str"}],
           "rack_modules":[{"rack_id":"rack-a","channel":0,"side":"front","gap_m":0.3}],"wire_slack_m":0.3,
           "inventory":[{"id":"str","channel":0,"cue":1,"name":"str","duration_s":3.5,"notes":"str","wired":true,
                         "stock_id":"str","qty":4,"variant":"str","position_id":"str",
                         "tubes":[{"rack_id":"rack-a","tube":1}]}]}]}
```

**Shared and per show.** `stock`, `racks`, `ematches`, `scenes` and the
show list are shared. The top-level `modules` are used by every show
without a `modules` list of its own. Each show has its own **cue map**: its `inventory` (which
firework is on which cue), its `positions`, and `module_positions` (where
each planned module stands in that show). So two shows can load different
fireworks on the same cue, or set the same module up in different places.
The top-level `inventory` is kept as an empty list (older readers expect
it); the top-level `positions` and a module's `position_id` are no longer
written.

**Older files** (one global `inventory`, top-level `positions`, a module's
`position_id`) still load: on reading, the app and the tool copy the global
inventory and positions, and each module's `position_id`, into **every**
existing show, or into a new show `{"id":"main","name":"Main show"}` when
there are none, then empty the global ones. Doing it again changes
nothing. An app from before this change that writes a global inventory
again would have it copied into every show on the next read; update every
device.

- `stock` (optional): the fireworks owned, not tied to a cue. `id` and
  `name` are required, `id` unique within the stock; everything else is
  optional. `qty` is a whole number 0 or more (absent means 1);
  `category` is free text (suggested: cake, single shot, comet, mine,
  fountain, rocket, roman candle, shell, wheel, novelty, other);
  `duration_s` a number 0 or more; `shots` a whole number 1 or more;
  `calibre_mm` a number above 0; `supplier`, `sku` and `notes` free text.
  Other fields (for example `price`) are allowed and kept. Stock does not
  change the CSV.
  - `per_pack` (whole number 1 or more, absent means 1): pieces in each
    pack, for packs whose pieces go on separate cues (a box of assorted
    shells). The item then owns `qty x per_pack` pieces.
  - `fired` (whole number 0 or more, absent means 0): pieces already fired
    and gone. The app adds a show's pieces here when the show is archived
    as fired (below) and the owner can correct it by hand in the stock
    editor. It counts pieces, not packs.
  - Effect fields, all optional, read only by the preview
    (docs/simulation.md): `colours` (list of red, green, blue, gold,
    silver, white, purple, orange, pink, yellow, aqua); `burst` (one word
    or a list, alternated shot by shot: peony, chrysanthemum, willow,
    palm, crossette, strobe, crackle, ring, salute, crown, nishiki, lace,
    time rain, coconut; brocade and kamuro read as willow, report as
    salute); `rising` (none, tail, crackling tail, whistle, coconut tail);
    `pattern` (cakes: straight, fan, zipper, v); `breaks` (1-3 objects,
    each with its own `burst` and `colours`, in burst order); `height_m`
    (break height in metres, above 0).
  - `segments`: the sections of a cake in firing order, all from one
    cue: a non-empty list of `{"name":"str","shots":70, ...effect
    fields}`. Either the effect sections of one cake (a cake that changes
    effect partway), or the chained cakes of a compound. The item's
    `shots` is the total.
  - `compound` (true / false, optional): the item is a compound cake, 2
    or 3 cakes chained and fired from one cue as one unit; `qty` counts
    compounds. The word "compound" in the name counts as `true` too. Its
    `segments` (when known) are its cakes. The app says "compound of N"
    only for a compound, "N sections" otherwise.
  - `variants` (shell assortments): a non-empty list of
    `{"name":"str", ...effect fields, "calibre_mm":150, "height_m":120}`,
    `name` required and unique (case ignored).
  - Unknown words in the effect fields are warnings, wrong types errors.
- A show's `positions` (optional): firing positions, left to right in list order.
  `id` unique within the show, `name` text, `x_m` metres along the front (any zero point,
  negative allowed), `depth_m` optional metres back. The app shows and
  takes feet if the device is set to feet, but always stores metres.
- `modules` (optional): the planned modules, so scenes can be built with
  the remote off. One entry is one physical module. `channel` 0-199;
  `type` is free text (known values `18M`, `36M`); `name` optional. A `36M`
  covers two channels, `channel` (bank A) and `channel + 1` (bank B), which
  is how the real hardware presents it (docs/protocol/verified.md); an
  `18M` or any other type covers one channel. Modules must not overlap (no
  channel covered twice), so a `36M` cannot sit on channel 199.
- A show's `modules` (optional): that show's own planned modules, same
  shape and rules. The app writes it the first time modules are changed in
  a show; other shows and the top-level list stay as they are. An empty
  list means no modules. Absent: the show uses the top-level `modules`.
- A show's `module_positions` (optional): `{"channel":N,"position_id":"str"}`,
  at most one per channel: the position (in that show) of the planned
  module on that channel.
- `racks` (optional): the mortar racks owned. `id` (unique), `name`,
  `rows` (front to back) and `cols` (tubes in a row), both 1-50, are
  required. Optional: `spacing_m` (tube centre to tube centre, both ways),
  `spacing_depth_m` (front to back, when it differs), `height_m` (ground
  to the top of the tubes), all above 0; `first_tube` (the corner tube 1
  is at: front-left, front-right, back-left, back-right; absent means
  front-left); `numbering` (`rows`: numbers run along a row, then the next
  row; `columns`: along the depth, then the next column; absent means
  rows); `lean_deg` (-45 to 45: the whole rack leans sideways, plus is
  right seen from the front) and `fan_deg` (0-45: the end tubes lean
  outwards by this much, the middle ones stay straight), both for the
  preview, absent means straight up; `notes`. An absent length has not been measured.
- `ematches` (optional): the e-matches owned: `length_m` (above 0, each
  length once) and `count` (a whole number 0 or more; absent means plenty).
- A show's `rack_angles` (optional): racks angled differently in that show:
  `rack_id` (each rack once), `lean_deg` and `fan_deg` as on the rack. An
  entry replaces both of the rack's own angles; an absent one is 0, so
  `{"rack_id":"rack-a"}` is straight up in that show.
- A show's `rack_modules` (optional): where a planned module stands beside
  a rack in that show: `rack_id`, `channel` (the module's first channel),
  `side` (front, left, right, back) and `gap_m` (0 or more, from the rack's
  edge); at most one per rack and channel. A module between two
  racks has an entry for each (the front of one, the back of the other). A
  rack it serves without an entry reaches across to the one with an entry
  (with several, the one with most of its tubes). `rack_gap_m` (optional, 0 or more): space between
  racks, which stand in a row in `racks` order, fronts in line. `wire_slack_m` (optional, 0 or
  more): spare wire allowed per e-match. See "Racks and wire".
- A show's `inventory`: what is loaded on which cue in that show. `channel` 0-199, `cue` 1-18,
  at most one entry per channel and cue. `duration_s`, `notes` and `wired`
  (true / false) are optional. `stock_id` (optional) is the id of the
  stock item on that cue; the entry still carries its own `name` (copied
  from the stock item when it is assigned), so the CSV and older readers
  keep working. `qty` (optional, a whole number 1 or more, absent means
  1) is how many pieces of that stock item are on this cue: four shells
  wired to one cue, or a mirrored pair of cakes, is one entry with `qty`
  4 or 2. `variant` (optional) names which of the stock item's
  `variants` is on this cue. `position_id` (optional) moves just this cue
  to another position (a cable or breakout); otherwise the cue fires from
  its module's position. `tubes` (optional) is a list of
  `{"rack_id":"str","tube":1}`, one per shell: the rack tubes this cue's
  shells sit in. A tube holds one shell, so the same tube twice in one
  show is an error. Not stored but worked out: a stock item's `used`
  is the sum of `qty` over the inventory entries whose `stock_id` is its
  id (an entry without `qty` counts 1), counted per show and added up
  over **all shows**. Every show fires for real and uses up what is on
  its cues, so a piece on a cue in one show is not there for another:
  `left` is `qty x per_pack` minus `fired` minus the pieces on cues in all
  shows that are **not archived**. The app shows "used by Bench: 3,
  Evening: 2 · you own 10" (and "fired 4" when some are fired) and "5
  left", "none left" or "over by N"; when the shows together need more
  than is owned and not fired that is a warning naming them ("over by 2:
  Bench 3 + Evening 1, you own 6, 4 fired").
- A show's `archived` (true / false, optional, absent means false): the
  show is kept, viewable and editable (and can still be sent), but claims
  no stock: its cues are left out of used, left and the over warnings.
  `fired` (optional, a date `YYYY-MM-DD`): the show was archived as fired
  that day; `fired_pieces` (optional, `{"stock id": pieces}`): what was
  added to each stock item's `fired` then, so a mistaken "archive as
  fired" can be put back exactly. `last_fired` (optional, a date): when an
  archived-as-fired show is unarchived to fire again, its `fired` date
  moves here (history only) and its pieces stay fired. A `fired` date on a
  show that is not archived is a warning. The story: fire Christmas (36
  shells of 96), archive it as fired: fired 36, left 60 minus what the
  other shows claim; next year unarchive it ("No, they were fired"): it
  claims 36 again on top of the 36 fired, so Stock says what is short.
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
  rewrites the document (the app and the tool both do). An app from
  before archiving keeps `archived`, `fired`, `fired_pieces`, `last_fired`
  and a stock item's `fired` when it saves, but ignores them: it counts an
  archived show's cues as claims and does not take `fired` off "left".

`tools/scenes.py validate` checks all of this, plus: ids unique (scenes,
shows, stock; and within each show its inventory and positions), every
scene id in a show exists, no show with more than 100 scenes. Each show's
cue map is checked on its own; its messages start `Show "name":`.
Warnings (not errors): an event whose channel and cue are not in the cue
map of a show that holds the scene, a channel used by a cue map or an event
that no planned module covers (only when `modules` lists any), a module
position for a channel with no planned module, a scene with no
events or more than 1000, a show with no scenes, names outside plain
ASCII, an inventory `stock_id` that is not in the stock, a stock item with
`used` above `qty x per_pack`, a `position_id` that is not a position, an
inventory `variant` that is not one of its stock item's variants, a
compound whose segment shots do not add up to its `shots`, effect words
outside the lists, a rack id (in `tubes`, `rack_modules` or `rack_angles`) that is not in
`racks`, a tube the rack does not have (a rack made smaller keeps the
tubes assigned, so they can be fixed), a number of tubes that is not the
cue's `qty`, two racks with one name, and a `rack_modules` channel that is
no planned module's first channel.

The rules are written once, in `skills/cobra-library/validate_import.py`
(the AI skill's own checker); `tools/scenes.py` imports them from there.

## Racks and wire

The app's loading map (Modules > Wire up > Loading map) works out which
e-match each tube needs (`app/src/library/racks.ts`). Racks, tubes and
e-matches never change the CSV or the stock.

- The match goes into the fuse at the top of the tube. Wire needed =
  straight across from the tube to the module + the rack's height + the
  show's slack. The module is on the middle of its side, `gap_m` out from
  the rack's edge (half a spacing beyond the outer tubes).
- A module that serves several racks stands at one of them; tubes in the
  others are measured across to it, with `rack_gap_m` between racks (0.30 m
  when absent).
- Defaults where nothing is recorded: tubes 0.075 m apart, 0.30 m tall,
  module at the front with a 0.30 m gap, 0.30 m slack, 1 m e-matches with
  plenty of them. The app marks spacing, height and gap as defaults to check.
- Each tube takes the shortest length that reaches. When a length runs
  out, the farthest tubes it reaches get it and the others move on to the
  next length; what is left gets wire spliced onto the longest match
  still to be had, rounded up to 0.1 m. Counts are for one show at a time.
- It is an estimate: wires do not run dead straight. Try one first.
- Filling tubes only touches cues that have none: from the label in the
  cue's name ("(A4)", "(A1-A4)", "(A49-B1)" running on into the next rack
  in the list), or in firing order, where cues at different firing
  positions never share a rack.
- **Layout** lays out the whole show again, each firing position in its own
  racks: *shortest wires* (fewest tubes that need more than the shortest
  e-match, then fewest metres), *grouped by shell type* (each rack sorted by
  kind) or *firing order*. Only `tubes` change, and a tube label in a cue's
  name and notes; shells of one cue that are apart read "(A1 + A5-A6)".

## Import

An import document is what an AI assistant (see `skills/`) or a person
produces to load into the library: the same JSON as the library, with
`"v":1` and **any subset** of the sections `stock`, `racks`, `ematches`,
`positions`, `modules`,
`inventory`, `scenes`, `shows`. Optional extra top-level fields:
`"kind":"cobra-library-import"`, `"source":"str"` (free text, for
example the order sheet's name) and `"show":"str"` (below). None of them,
nor any other top-level field, is copied into the library.

`positions` and `inventory`, and a module's `position_id`, are a cue map
and go into **one show**: the show the person picks (the app's Import
screen, `tools/scenes.py import --show`), else the import's `"show"` (an
id, or a name with case ignored), else the library's only show, else (no
shows) a new `Main show`. With several shows and none of these, or a
`"show"` that is not in the library, the import is refused and says why.
Positions, modules and inventory are applied after `shows`, so an import
can create a show and fill its cue map. Replacing the `shows` section keeps
a kept show's cue map unless the import carries one. Each item in a section is a whole
item, valid on its own as in the library.

Pasted text may have prose or a ```` ```json ```` fence around the JSON:
the first top-level JSON object in the text whose `"v"` is 1 is the import.

The import itself is checked first: the same rules as the library, except
that no section is required (at least one must be there), and references
to things outside the import (a show's scene, an event's cue, an inventory
entry's stock item) are left to the check of the result.

The person chooses one of two ways to apply it.

**Add items** (merge). For each section in the import:

- `ematches` are matched by `length_m`; `stock`, `racks`, `positions`,
  `inventory`, `scenes`, `shows` by `id`
  (positions and inventory within the target show). An item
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
- `modules` are matched by `channel`, with the same update rule. In a
  library with several shows, an import that is for a show (it has a
  "show", a cue map or a `position_id`, or some show has its own modules)
  changes only that show's modules. Once all
  are added or updated, any library module that is not in the import and
  covers a channel that an imported module covers is removed (a `36M`
  covers N and N+1). An imported `18M` on channel 0 that updates a `36M`
  on channel 0 therefore frees channel 1 for an imported module there.

**Replace with**: each section in the import replaces that whole section
of the library (`positions` and `inventory`: of the target show). Sections not in the import stay as they are (so a stock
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

## Export files

An export file is a library document with a small header, so it is also a
valid library (`tools/scenes.py validate` reads it) and the same JSON can
be pasted into the app's import box:

```
{"cobra_export":1,"kind":"show","exported":"2026-12-21","app_version":"0.1.0",
 "source_rev":12,"show_name":"Christmas",
 "v":1,"stock":[...],"modules":[...],"scenes":[...],"shows":[{...}],"inventory":[]}
```

- `cobra_export`: the export format version, 1. A file with another
  version is refused ("Update the app").
- `kind`: `"show"` (one show) or `"library"` (the whole document).
- `exported` (date), `app_version` (the app's version, or
  `tools/scenes.py`), `source_rev` (the bridge rev the library was read
  at, null if never saved there), and for a show `show_name`. None of the
  header fields is ever copied into a library.
- A show export holds the show as it is (cue map, positions, module
  positions, `archived` / `fired` / `fired_pieces` / `last_fired`), its
  scenes in show order, the stock items its cues use (whole, with `qty`
  and `fired`) and the planned modules covering any channel its cues,
  module positions or scenes use, and the racks its tubes and
  `rack_modules` use (not the e-matches owned). A library export is the whole document.
- File names: `cobra-show-<name>-<date>.json`,
  `cobra-library-<date>.json`. The app writes indented JSON.

Importing an export never overwrites without being asked. Each item in the
file is matched with the library: stock, scenes and shows by id, then by
name (case ignored); modules by channel, and any module covering one of
its channels. Then:

- **the same** (stock: the same definition, the owned `qty` and `fired`
  not compared): skipped. Matched by name, the file's references follow
  to the library's id.
- **new**: added with its own id (a new stock item with the file's `qty`
  and `fired`).
- **different show or scene** (same id or name): added as a copy, " (imported)"
  on its name ("(imported 2)" if that is taken) and, when the id was
  the clash, a new id; the copied show points at the copied scenes.
  Unless Replace is picked for it: the library's item is replaced in place
  and keeps its id.
- **different stock item** (same id): the library's is kept. Replace takes
  the file's definition but keeps the library's `qty` and `fired` (an
  import never changes owned counts).
- **different module** (same channel, or overlapping channels): the
  library's is kept. Replace puts the file's in place of the ones it
  overlaps.
- **racks**: matched by id, then by name; the show's tubes follow to the
  library's id. A different one is kept unless Replace is picked.
- **e-matches** (library files): lengths the library does not have are
  added; its own counts never change.
- A library export onto a library that is not empty can instead **replace
  the whole library** (the file's document, header removed), behind a
  separate confirm.

The result is validated (errors block, warnings are shown, for example
stock over-allocated once a copy claims it), checked against the bridge's
size limit (`max_bytes`), and written as one library edit. A round trip is
lossless: export a show, delete it and its scenes, import the file, and
the show and scenes come back the same, with the same ids.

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

The description is the event's `note`, or if it has none the name on that
channel and cue in **that show's** cue map, or empty. Then one last line `end`. Every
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
python3 tools/scenes.py --host <ip> import order.json --add      # preview only (or --replace); --show S for a cue map
python3 tools/scenes.py --host <ip> import order.json --add --yes   # apply: one write with the rev it read
python3 tools/scenes.py --host <ip> stock                   # stock with qty, used, left and fired (archived shows claim nothing); --show S: used in S
python3 tools/scenes.py --host <ip> export christmas -o xmas.json   # one show as an export file (or --all: the whole library)
python3 tools/scenes.py --host <ip> import xmas.json        # an export file: preview (new / already here / copy / kept)
python3 tools/scenes.py --host <ip> import xmas.json --overwrite shows:christmas --yes   # Replace that item; --whole: a library file replaces everything
python3 tools/scenes.py --host <ip> put lib.json --rev 7    # refused if the bridge is no longer at rev 7
python3 tools/scenes.py --host <ip> add-scene scene.json    # add, or replace the scene with that id
python3 tools/scenes.py --host <ip> remove-scene finale     # also drops it from every show
python3 tools/scenes.py --host <ip> set-inventory inv.json --show evening  # a JSON array, or a library file
python3 tools/scenes.py --host <ip> set-modules mods.json   # --show S when they carry position_id
python3 tools/scenes.py --host <ip> add-show evening "Evening show" bridgetest finale  # --copy-from bench copies a cue map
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
  With `--file LIB` it works on a local file. An import document needs
  `--add` or `--replace`; an export file (it has `"cobra_export"`) takes
  neither: it follows the export rules above, `--overwrite KEY` (as the
  preview prints it, e.g. `shows:christmas`, `stock:cake25`, `modules:4`)
  picks Replace for one item, and `--whole` replaces the whole library
  with a library export.
- `export` writes indented JSON to `-o FILE` (default
  `cobra-show-<name>-<date>.json` / `cobra-library-<date>.json`), from the
  bridge or from `--file LIB`.
- `--show` takes a show id or name. Commands that change a cue map
  (`set-inventory`, `set-modules` with positions, `import` with inventory or
  positions) need it when the library has more than one show.
- `put` without `--rev` uses the bridge's current rev, so it overwrites
  whatever is there; with the rev that `get` printed it is refused if
  anything changed since.
- `csv` and `send` take a show id (or its name) and work on the bridge's
  library, or on a local file with `--file LIB`. A library with errors is
  refused; warnings are printed.
- `send` replaces the CSV stored on the bridge. Loading it on the remote
  still needs drive mode and a person at the remote.
