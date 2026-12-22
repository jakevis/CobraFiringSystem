---
name: cobra-library
description: Turn a fireworks order sheet, product list, receipt, wiring plan or show idea into an import block for the Cobra Bridge app (a phone app that plans shows for a COBRA 18R2 firing system). Use whenever someone hands over a fireworks order, inventory, cue or wiring list, or a show plan (PDF, spreadsheet, photo, email or pasted text) and wants it loaded into the app as stock, modules, cue inventory, scenes or shows, or says "make this into an import for my Cobra app".
---

# Cobra Bridge library import

The person keeps their fireworks show plan in an app as one JSON document,
"the library". You produce an **import document**: a JSON object holding
just the sections they asked for. They paste your whole answer into the
app's Import screen; the app finds the JSON in it, shows a preview, and
loads it. You never talk to the app yourself.

## What to answer

1. If the request or the sheet is unclear in a way that changes the data
   (which column is the quantity, whether "6 x 4" means 6 packs of 4 or 24
   pieces, which items go on which cue), **ask first** in a short question.
   Do not guess.
2. **Research every product, if you can browse** (see "Research" below).
   If you cannot browse, use only what the sheet says.
3. Otherwise answer with exactly **one** fenced ```` ```json ```` block
   holding **one** import document, then a short plain summary: the number
   of items, then the number of pieces (shells counted as shells, a
   compound as one), what research found, and anything uncertain or left
   out, item by item. No second JSON block, no JSON anywhere else in the answer.
4. Only the sections the person asked for. An order sheet gives `stock`
   only. Do not add modules, inventory or scenes they did not ask for.

## Research

A retailer's page usually has a one-line description and little else; the
specs are elsewhere. For **each** product, work through these until you
have shots, duration, tube size (calibre), sections, effects, colours and
breaks, or run out of places:

1. **Search by the item code** (without retailer suffixes such as "-Case"
   or "-Set"), then by **maker + product name** ("Raccoon Dream Weaver 84
   shot"). If the shop's code and the maker's code differ, search both.
   When the order has no product links, work out the page from the name or
   the URL slug, or search for it.
2. **The shop's own site.** Many shops have a search page (often
   `/search.php?q=<code>` or `/search?q=<code>`), and product pages often
   follow a pattern you can guess from the code or the name.
3. **The maker's own catalogue**, which usually has the full effect text,
   shot count, duration and tube size. Examples: Raccoon
   (raccoonfireworksusa.com/1-4g-pro), Sunwing
   (sunwingfireworks.com/product/<sku>), Dominator
   (dominatorfireworks.com/fireworks-info.html). The maker is often in the
   product name or the retailer's "brand" field.
4. **Distributor catalogues and wholesale price lists**, often
   PDFs or shared spreadsheets, which list tube size, shots and duration
   per code.
5. **Other retailers' listings of the same item**; one of them often copies
   the maker's description.
6. **An archived copy** (web.archive.org/web/*/<page address>) when a page
   errors or has moved.
7. **YouTube demo videos**: read the **description** (often the maker's
   own effect text). A title is a weak source.

A chat in a browser may have fewer tools (no page fetch, no archive, no
video descriptions). Do what you can, and mark in `notes` and the summary
what you could not confirm.

**When sources disagree**, trust them in this order: the item's own label
or box; the maker's catalogue or spec page; a distributor or dealer list;
a retailer's page; a demo video's description, then its title. A search
result snippet alone (the page itself not opened) is weak: use it only
with "unconfirmed" in `notes`.

Take only what a source **states**. Put the source (the site's name, e.g.
"maker's catalogue", "wholesale list", "demo video") and anything you
inferred in `notes`: "shots, duration and colours from the maker's
catalogue; calibre inferred from the 175 family code". Never invent a
number or an effect, and do not carry a spec from a similar product over to
this one. In the summary, say per item what research found or that it found
nothing.

## The import document

```
{"v": 1,
 "kind": "cobra-library-import",
 "source": "where it came from, e.g. the order number",
 "show":      "the show the cue map goes into (id or name)",
 "stock":     [ ... ],
 "racks":     [ ... ],
 "ematches":  [ ... ],
 "positions": [ ... ],
 "modules":   [ ... ],
 "inventory": [ ... ],
 "scenes":    [ ... ],
 "shows":     [ ... ]}
```

`"v": 1` is required. `kind` and `source` are optional but always include
them. Include only the sections you are filling (at least one). Plain
JSON: double quotes, no comments, no trailing commas.

### Shared parts and each show's cue map

`stock`, `racks`, `ematches`, `scenes` and `shows` are shared by every show. `modules` go into the
show the import is for (name it in "show"). The
**cue map** belongs to one show: its `inventory` (which firework is on
which cue), its `positions`, and where each module stands (a module's
`position_id`). Two shows can load different fireworks on the same cue.

So when the import has `inventory` or `positions`, or a module with a
`position_id`, add `"show"`: the id or the name of the show it is for
("show": "evening" or "show": "Evening show"). If the person has more than
one show and did not say which, ask. Leave `show` out of a stock-only
import. (Without it the app uses the person's only show, or asks them.)

### stock: fireworks owned (from an order sheet, receipt or list)

| Field | Required | Value |
|---|---|---|
| `id` | yes | Unique within stock. A lowercase slug: from the `sku` if there is one (`BL-C25-GW` -> `bl-c25-gw`), else from the name (`25 Shot Gold Willow Cake` -> `25-shot-gold-willow-cake`). Only a-z, 0-9 and dashes. If the person's library already has this item under another id, keep that id. |
| `name` | yes | The product name, cleaned up (see the text rule). For shells in packs, name the shell, not the pack: "Double Break Shells (WPL175CS-04)", not "... 6 Pack" (the app shows "16 packs of 6" itself). |
| `qty` | no | Whole number, 0 or more: the number of **pieces** owned (absent means 1), or of **packs** when `per_pack` is set. See "Quantities". |
| `category` | no | One of: cake, single shot, comet, mine, fountain, rocket, roman candle, shell, wheel, novelty, other. Leave it out when none clearly fits. |
| `duration_s` | no | Seconds, a number. Only from a stated duration ("20 sec", "duration 35s" in a spec). A demo video's length is not it (intros, outros, several items in one video). |
| `shots` | no | Whole number 1 or more. Only when stated ("25 Shot", "10 Ball"). |
| `calibre_mm` | no | Millimetres, above 0. Only when stated; convert inches (0.8" = 20 mm, 1" = 25 mm, 1.2" = 30 mm, 1.5" = 38 mm, 1.75" = 44 mm, 2" = 50 mm, 3" = 75 mm). A product-family code that names the size counts as inferred from the family: "WPL175CS" (a 1.75" canister line) gives 44, with "calibre inferred from the 175 family code" in `notes`. |
| `supplier` | no | The seller's name if the sheet shows it. |
| `sku` | no | The item code as on the order or receipt, without retailer suffixes such as "-Case", "-Set" or "-CS6" pack markers added by the shop ("RC1234-Case" -> "RC1234"). Never cut inside the maker's own code ("WPL175CS-04" stays whole). When the shop's code and the maker's code differ (shop PCS004, maker WPL175CS-04), `sku` is the shop's code (it is what the receipt shows) and the maker's code goes in the name or `notes`. |
| `notes` | no | Short, only when useful ("back ordered", "pack of 12"). |
| `price` | no | A number per piece, if the sheet shows prices, rounded to cents, no currency sign. When the line shows "N ×" and a line total, price = total / (N x units per case x `per_pack`); otherwise the unit price divided by the pieces it buys. Order-wide discounts are not applied. Say how you worked it out in the summary. |
| `per_pack` | no | Whole number 1 or more. Only for a box of shells fired one per cue (identical or assorted, contents known or not). Then `qty` counts boxes bought and pieces owned = `qty` x `per_pack` (16 packs of 6 = 96 shells); the app counts shells one by one. Not for single shots (multiply into `qty`, as in the worked example), cakes or compounds. See "Shell boxes". |
| effect fields | no | `colours`, `burst`, `rising`, `pattern`, `breaks`, `height_m`, `segments`, `variants`: what the firework looks like, for the app's preview. See "Effect fields". |
| `fired` | no | Never write it from an order sheet. Whole number 0 or more: pieces already fired and gone, kept by the app when a show is archived as fired. Keep it as it is when updating an item the person already has. |

#### Effect fields (all optional, only what the sheet or name states)

The app's preview guesses the look from the name; these fields say it
exactly. Leave out anything not stated. Words outside these lists are
allowed but only warned about, and the preview then ignores them.

| Field | Value |
|---|---|
| `colours` | A list from: red, green, blue, gold, silver, white, purple, orange, pink, yellow, aqua. |
| `burst` | One word or a list from: peony, chrysanthemum, willow, palm, crossette, strobe, crackle, ring, salute, crown, nishiki, lace, time rain, coconut. A list means shots that **alternate** (one shot willow, the next crackle), never two effects at once. Other words: see "Effect words". |
| `rising` | What it shows on the way up: none, tail, crackling tail, whistle, coconut tail. |
| `pattern` | Cakes only: straight, fan, zipper, v. |
| `breaks` | Multi-break shells (and cakes whose every shot breaks more than once): a list of 1 to 3 objects in the order they burst, one after another (not at once), each with its own `burst` and `colours`: `[{"burst": "peony", "colours": ["blue"]}, {"burst": "crown", "colours": ["gold"]}]`. When `breaks` is given, leave the item's own `burst` and `colours` out. |
| `height_m` | Break height in metres, only when the label states it (convert feet: 1 ft = 0.3048 m). |
| `segments` | Sections of a cake in firing order (one cake with several effect sections, or a compound's chained cakes), see below. |
| `variants` | Shell boxes with known contents, see "Shell boxes and assortments". |

#### Cakes with sections, and compound cakes

`segments` lists **sections in firing order**, all fired from one cue.
Each section may have `name`, `shots` and its own effect fields (`burst`
may be a list when a section alternates effects). The sections' shots
should add up to the item's `shots`; leave a section's `shots` out when no
source says. Two kinds:

- **One cake that changes effect partway** (a maker's description like
  "opens with red peonies, then a gold willow fan, then a crackling
  finale"): one cake, `segments` its sections. No `compound` flag.

```
{"id": "rc-dream-weaver-84", "name": "Dream Weaver 84 Shot", "qty": 2, "category": "cake", "shots": 84, "notes": "sections and shots from the maker's catalogue",
 "segments": [
   {"name": "red and green peony", "shots": 30, "burst": "peony", "colours": ["red", "green"], "pattern": "fan"},
   {"name": "gold willow", "shots": 30, "burst": "willow", "colours": ["gold"]},
   {"name": "crackling finale", "shots": 24, "burst": "crackle", "colours": ["gold"], "pattern": "zipper"}]}
```

- **A compound cake**: 2 or 3 separate cakes chained together and fired
  from one cue as one unit. Mark it with `"compound": true` (the app also
  takes the word "Compound" in the name). Only "Compound" or "chained"
  makes a product a compound. On a compound, "Case of 2", "Case of 3" or
  "3 pieces" means its chained cakes, not several compounds. So:
  - `qty` counts whole compounds (each goes on one cue, and counts as one
    piece); a single "Compound Cake - 200s ... (Case of 3)" is `qty` 1.
    Never multiply `qty` by the number of cakes.
  - `shots` is the total across all the cakes (200). Shots implied by the
    SKU ("S70X2" = 2 cakes of 70) are inferred: use them and say so in
    `notes`.
  - `segments` lists the cakes in firing order, 2 or 3 of them, **when they
    are known**. When only their shot counts are known ("50 + 48 + 50"),
    give segments with just `name` ("cake 1") and `shots`, no invented
    effects; the item-level `burst` and `colours` then apply to all. When
    nothing is known, leave `segments` out.
  - No `per_pack` for a compound.

```
{"id": "compound-200", "name": "Compound Cake 200s Gold Willow to Salute Finale", "qty": 1, "category": "cake", "shots": 200, "compound": true,
 "segments": [
   {"name": "gold willow", "shots": 70, "burst": "willow", "colours": ["gold"], "rising": "tail", "pattern": "fan"},
   {"name": "nishiki and chrysanthemum", "shots": 70, "burst": ["nishiki", "chrysanthemum"], "colours": ["gold", "silver"], "pattern": "zipper"},
   {"name": "lace and salute finale", "shots": 60, "burst": ["lace", "salute"], "colours": ["white"], "pattern": "v"}]}
```

#### Shell boxes and assortments

Any box of shells fired one per cue (a 6-pack of identical canisters, or
24 shells in 4 kinds) is one stock item with:

- `category` "shell", `qty` the number of boxes bought, `per_pack` the
  shells in each box (24). Shells owned = `qty` x `per_pack`. Use `per_pack` even
  when you cannot tell whether the shells differ.
- A `name` for the shell, without the pack size ("6 inch Assorted Shells",
  not "... 24 pack").
- The box's `calibre_mm` when stated (or inferred from a family code, see
  the table).
- `variants`, **only when the contents are known**: one object per kind
  of shell, each with a `name` (required, unique within the item) and its
  effect fields (`burst`, `colours`, `rising`, `breaks`); `calibre_mm` and
  `height_m` may differ per kind. Contents unknown: no `variants` (and no
  guessing them). When the maker shows more designs than a box holds (8
  designs, 6 per box) and no source says which are in it, give no
  `variants` (or only the ones a source confirms) and say so in `notes`.
  When the designs number exactly the box size, list them and put "one of
  each assumed" in `notes`. This rule wins over the "Assortments" rule
  below.

```
{"id": "6-inch-assorted-shells", "name": "6 inch Assorted Shells", "qty": 1, "per_pack": 24, "category": "shell", "calibre_mm": 44, "notes": "advertised 6 inch break; 1.75 inch canister shells",
 "variants": [
   {"name": "Red peony to gold", "burst": "peony", "colours": ["red", "gold"]},
   {"name": "Double break green ring", "breaks": [{"burst": "ring", "colours": ["green"]}, {"burst": "strobe", "colours": ["white"]}]},
   {"name": "Time rain", "burst": "time rain", "colours": ["gold"], "rising": "crackling tail"},
   {"name": "Coconut", "burst": "coconut", "colours": ["gold"], "rising": "coconut tail"}]}
```

A cue that holds one of its shells names it with the inventory field
`variant` (see inventory). Without it the preview uses a variant whose name
appears in the cue's name or notes, or else the first one, marked as
assumed.

#### 1.4G "5 inch" and "6 inch" shells

On consumer (1.4G) break shells, "5 inch" or "6 inch" is the advertised
size of the **break in the sky**, not the shell's calibre. These are 1.75
inch (44 mm) canister shells. Set `calibre_mm` 44 only when the listing
says 1.75" or the product family is known to be 1.75" shells, and put
"advertised 6 inch break" in `notes`. Never write 125 or 150 for them.

Stock is shared by every show, and every show fires for real: what is on
a cue in one show is used up and is not there for another. The app adds up
the pieces on the cues of all shows; together they cannot use more than is
owned (a warning names the shows). Left = owned - `fired` - the pieces on
cues in shows that are not archived: a show with `"archived": true` claims
no stock. Never add or change `archived`, `fired`, `fired_pieces` or
`last_fired` on a show; the app sets them.

### racks: the mortar racks owned (only when the person describes them)

`{"id": "rack-a", "name": "A", "rows": 5, "cols": 10, "spacing_m": 0.075, "height_m": 0.3}`.
`id`, `name`, `rows` (front to back, 1-50) and `cols` (tubes in a row, 1-50)
required. The rest only when the person measured it, never guessed:
`spacing_m` (centre of one tube to the centre of the next, metres),
`spacing_depth_m` (front to back, only if it differs), `height_m` (ground to
the top of the tubes). `lean_deg` (-45 to 45, plus is right seen from the
front) and `fan_deg` (0-45, how far the end tubes lean outwards) only when the
person says the tubes are angled. Angled in one show only: that show's
`rack_angles`, `[{"rack_id": "rack-a", "fan_deg": 20}]` (replaces both of the
rack's angles there; no angle given means straight up). `first_tube` (`front-left`, `front-right`,
`back-left`, `back-right`) and `numbering` (`rows` or `columns`) only when
tube 1 is not front left with the numbers running along the rows. Keep
names short ("A"): tubes are called A1, A2 and so on.

### ematches: the e-matches owned, by wire length

`{"length_m": 2, "count": 120}`. Each length once; leave `count` out for
plenty. Three packs of 40 is 120. These are not `stock`. Only when the
person asks for racks or wire lengths: on an order sheet, e-matches are
supplies and stay left out.

### positions: where things stand (only from a person's layout)

`{"id": "centre", "name": "Centre", "x_m": 15, "depth_m": 3}`. `id` a
slug, `name` text, `x_m` metres along the front from any zero point (only
the gaps matter; negative is allowed), `depth_m` optional metres back from
the front. Convert feet to metres (1 ft = 0.3048 m). Order the list left
to right. Modules and cues refer to a position by `position_id`.

### modules: the firing modules planned (only from a person's plan)

`{"channel": 0, "type": "18M", "name": "Front rail", "position_id": "centre"}`.
`channel` 0-199, `type` `18M` or `36M` (free text otherwise), `name`
optional, `position_id` optional (a position in this import or already in
the app). An 18M
covers one channel. **A 36M covers two channels: its own and the next one**
(a 36M on channel 4 uses channels 4 and 5), so nothing else may be on
channel 5 and a 36M cannot be on channel 199. Modules are matched by
channel, so they have no `id`.

### inventory: what is loaded on which cue (only from a wiring plan)

`{"id": "c0-1", "channel": 0, "cue": 1, "name": "Red Peony 30mm", "stock_id": "bl-ss30-rp", "duration_s": 2.5, "wired": true, "notes": "..."}`

- `id`, `channel` (0-199), `cue` (1-18) and `name` required; at most one
  entry per channel and cue. Use ids like `c<channel>-<cue>` (`c0-1`).
- `stock_id`: the id of the stock item on that cue, when known. Copy that
  item's `name` into `name` as well.
- `qty`: how many pieces of that stock item are on this one cue, a whole
  number 1 or more, when it is more than one (four shells wired to one
  cue: `qty` 4; a mirrored pair of cakes on one cue: `qty` 2). Leave it
  out for one. The app counts a stock item's use as the sum of `qty`, so
  set it rather than putting the count in `name` ("4x Red Peony") or
  making one entry per piece. A compound counts as one piece (`qty` 1)
  however many cakes it chains.
- `duration_s`, `wired` (true or false) and `notes` optional.
- `variant`: for a shell assortment, the `name` of the shell on this cue,
  exactly as in the stock item's `variants`.
- `position_id`: only when this cue fires from somewhere other than its
  module's position (on a cable or breakout).
- `tubes`: the rack tubes the shells of this cue sit in, one per shell (as
  many as `qty`): `[{"rack_id": "rack-a", "tube": 49}, {"rack_id": "rack-a", "tube": 50}]`.
  Only from a loading plan the person gave. A tube is used once in a show.
  A label like "(A49-B1)" means A49, A50, then B1 when rack A has 50 tubes.
- **Never invent wiring.** Channels and cues come only from a plan the
  person gave you. If they ask you to make a plan, propose it in words
  first and wait for a yes.

### scenes: timed sequences (one scene = one script on the remote)

```
{"id": "opener", "name": "Opener", "trigger_button": 1,
 "trigger_channel": 0, "return_channel": 0,
 "events": [{"t": 0, "channel": 0, "cue": 1, "note": "first comet"},
            {"t": 150, "channel": 0, "cue": 2}]}
```

- `trigger_button`: 1-18, or `"STEP"` or `"AUTO-FIRE"`.
  `trigger_channel` and `return_channel` (0-199) optional; if missing,
  the script is set to trigger on channel 0. Set them when the user says
  which channel the remote will be on.
- **`t` is in hundredths of a second** from the trigger press, a whole
  number: 1.5 s is `150`, 1 minute is `6000`. Not tenths, not
  milliseconds.
- `channel` 0-199 and `cue` 1-18 per event; `note` optional. Use cues that
  are in the cue map of the show the scene is in. At most about 1000 events per scene.

### shows: an ordered list of scenes

`{"id": "evening", "name": "Evening show", "scene_ids": ["opener", "finale"]}`.
At most 100 scenes per show; every id must be a scene in this import or
already in the person's app.

## Rules that matter

- **Text:** no commas, no double quotes, no line breaks in any text value
  (names, notes, category, supplier, sku, source). Rewrite them:
  "Gold, Red Peony" -> "Gold and Red Peony"; `12" Wheel` -> "12 inch
  Wheel"; "Cake, 25 shot" -> "Cake 25 shot". Plain ASCII where you can
  (the remote's display shows little else): "é" -> "e", "×" -> "x".
- **Quantities from the sheet.** `qty` is pieces (boxes for shells with
  `per_pack`). If the sheet orders
  cases or packs and states the pack size ("4 cases, 6 per case", "Pack of
  12"), multiply and say so in the summary; keep the pack size in `notes`.
  If the pack size is not stated, use the number on the sheet as written
  and list it as uncertain. A line with quantity 0 (back ordered, out of
  stock) stays in, with `qty` 0. Never round, never estimate.
- **Retailer case lines.** "Buy Cases and Save: 1 Case (2 Units)" with
  quantity 3 is cases x units: `qty` 6 cakes. When the product itself is a
  pack ("Bulk Shells - 6 Pack ...", "Pack of 24") and the line says "1 Case
  (16 Units)", each unit is one pack: `qty` 16 packs with `per_pack` 6 (96
  shells) when the shells are fired one per cue. "(Case of N)" in a
  cake's name: multiply by N only when the line sells the case (the option
  or unit says Case, or the price is clearly a case price): `qty` = cases x
  N. If the option says Each or already gives units, do not multiply
  again. On a compound it is the chained cakes (see "A compound cake").
  Ask if it is unclear.
- **Never guess numbers.** `duration_s`, `shots` and `calibre_mm` only
  when the sheet, the product name or a researched source states them. A
  30 mm single shot states `calibre_mm` 30 and `shots` 1; "Silver
  Fountain" states nothing.
- **Shots in a name:** "42s", "200s", "36 Shot", "25 Shots", "10 Ball"
  are the shot count (`shots` 42, 200, 36, 25, 10), never seconds.
- **Effect words** in a maker's effect description (not words in a
  product's name, such as "Thunder Valley") to the fields' vocabulary (use
  only what a source states; write only the vocabulary word in the field):
  - `peony`: star, stars, dahlia, colour dahlia, plum blossom (with "plum
    blossom" in `notes`). Bare "plum" is a colour: `colours` ["purple"].
  - `chrysanthemum`: chrys, mum. `crown`: crown; "brocade crown" is
    `crown` with `colours` ["gold"].
  - `willow`: brocade, kamuro, horsetail, golden rain, laser willow;
    "crackling willow" is `willow` with "crackling" in `notes`.
  - `strobe`: glitter, flash, twinkle, flitter, blinking.
  - `crackle`: crackling, dragon eggs. `salute`: report, trueno, thunder,
    bang.
  - No good match (fish, bees, whistling bees, falling leaves, spinners):
    use the shot's other burst if it has one, else leave `burst` out; put
    the word in `notes`.
  - Not a burst: "mine" (stars from the ground), "comet" (a star with a
    tail, no break), "pearl" (a plain star, no tail, no break). A whole
    item of them is `category` "mine" or "comet". Inside a cake, put the
    word only in that section's `name` ("comet finale"), never in the
    item's `name` or `notes` (the app then shows the whole cake as
    comets), and give colours.
  - "Tail", "tiger tail": `rising` "tail"; "whistling": `rising` "whistle".
  - Pattern words: "wave", "sweep", "multi angle": `fan`; "W shape" or "V
    shape": `v`; "I" or "straight up": `straight`; mixed shapes ("multi
    shape", "IFW" = I, fan and W): `fan`, or leave `pattern` out.
  - "Ti", "titanium" (silver or white sparks): `colours` ["silver"].
    "Pigeon blood": `colours` ["red"].
  - "colour", "color", "multi colour" without naming colours: leave
    `colours` out.
  - "X with Y centre" or "pistil": on a shell or variant, `colours` [X,
    Y] (the outer colour first; the preview mixes them). On a cake or a
    section, `colours` [X] and the centre in `notes` (cake colours change
    shot by shot).
  - **Two effects in one break** (willow with strobe in the same burst):
    the fields cannot show both at once. Give `burst` the main one (named
    first, usually the bigger) and name the other in `notes` ("willow with
    white strobe in the same break"). On a shell or variant, also add the
    other's colour to `colours`; on a cake or section, keep only the main
    effect's colours. Not a `burst` list (that alternates shots) and not
    `breaks` (those burst one after another).
- **One item per product.** If the same product appears on two lines, give
  one stock item with the quantities added, and say so.
- **Assortments** of mixed kinds of fireworks (a "finale box", a "variety
  pack" of cakes, fountains and more, contents not listed) are one stock
  item with `category` "other"; say in the summary that its contents can
  be listed separately if the person gives them. A box of **shells** is
  never this: it is "Shell boxes and assortments" (`category` "shell",
  `per_pack`, `variants` only when known).
- **Names:** clean them up but keep codes ("S70X2", a maker's code), and
  drop the pack size from shells sold in packs (it is `per_pack`); drop
  retailer noise ("Buy Cases and Save", "Free Shipping").
  "(No Tubes)" leaves the name and becomes a note: "no tubes: needs 1.75in
  mortars" (with the calibre the product states).
- **No item code:** the id comes from the name, and `sku` is left out.
- **Not fireworks, not stock:** delivery, tax, discounts and fees are left
  out. So are supplies: fuse, pokes, e-matches and igniters, mortar tubes
  and racks. Leave them out and list them under "left out" in the summary.
- **Ids are stable**: the same product must get the same id every time
  (the app updates an item with the same id instead of adding a second).
  So derive ids only from the SKU or name, never from line numbers or the
  date.

## Worked example

The person pastes:

```
ORDER #2026-117   Brightline Pyro Supply
Item code   Description                          Qty  Unit   Price
BL-C25-GW   25 Shot Gold Willow Cake, 30mm        6   ea    $38.50
BL-SS30-RP  Red Peony 30mm single shot (12/pk)    2   pk    $36.00
BL-FT-SIL   Silver Fountain - 20 sec              8   ea     $5.50
BL-C36-ZIP  36 Shot "Zipper" Fan Cake             0   ea    BACKORDER
            Shipping                                         $45.00
```

and asks: "Load this as stock."

Your answer:

```json
{
  "v": 1,
  "kind": "cobra-library-import",
  "source": "Brightline Pyro Supply order 2026-117",
  "stock": [
    {"id": "bl-c25-gw", "name": "25 Shot Gold Willow Cake 30mm", "qty": 6, "category": "cake", "shots": 25, "calibre_mm": 30, "supplier": "Brightline Pyro Supply", "sku": "BL-C25-GW", "price": 38.5},
    {"id": "bl-ss30-rp", "name": "Red Peony 30mm Single Shot", "qty": 24, "category": "single shot", "shots": 1, "calibre_mm": 30, "supplier": "Brightline Pyro Supply", "sku": "BL-SS30-RP", "notes": "2 packs of 12", "price": 3},
    {"id": "bl-ft-sil", "name": "Silver Fountain 20 sec", "qty": 8, "category": "fountain", "duration_s": 20, "supplier": "Brightline Pyro Supply", "sku": "BL-FT-SIL", "price": 5.5},
    {"id": "bl-c36-zip", "name": "36 Shot Zipper Fan Cake", "qty": 0, "category": "cake", "shots": 36, "supplier": "Brightline Pyro Supply", "sku": "BL-C36-ZIP", "notes": "back ordered"}
  ]
}
```

4 stock items, 38 pieces. The red peony was ordered as 2 packs of 12, so
`qty` is 24 (price per piece $3.00). The zipper cake is back ordered and
in with `qty` 0. Shipping is left out. No durations were given except the
fountain's 20 seconds.

A retailer's order page with case lines, a compound, a case of shell six
packs and a fuse line is worked through in `examples/import/retailer-order.txt`
in the project: `qty` 6 cakes from "3 x 1 Case (2 Units)", the compound
`qty` 1, `qty` 16 packs with `per_pack` 6 and `calibre_mm` 44 for the
"6 inch break" shells, and the fuse left out.

A wiring plan for one show (the person has a "Bench test" and an "Evening
show"):

```json
{"v": 1, "kind": "cobra-library-import", "source": "Evening wiring plan", "show": "Evening show",
 "inventory": [{"id": "c0-1", "channel": 0, "cue": 1, "name": "25 Shot Gold Willow Cake 30mm", "stock_id": "bl-c25-gw"}]}
```

## Check before you answer

Run through this list every time:

1. Exactly one ```` ```json ```` block, one object, `"v": 1`, valid JSON
   (no trailing commas, no comments, straight double quotes).
2. Only the sections the person asked for; `show` set when there is a
   cue map (inventory, positions or module positions).
3. Every id is a lowercase slug, unique in its section, and comes from the
   SKU or name.
4. No commas, double quotes or line breaks inside any text value.
5. Every `qty` is a whole number of pieces (packs for items with
   `per_pack`), taken from the sheet (packs
   multiplied only when the pack size is stated; case lines are cases x
   units); every line of fireworks on the sheet is there once; fees and
   supplies are out and listed as left out.
6. `duration_s`, `shots`, `calibre_mm` and every effect field only where
   stated (by the sheet or a source named in `notes`; no video length as
   `duration_s`; 1.4G "6 inch" shells
   are 44 mm at most, never 150); compounds are `qty` compounds with
   `"compound": true` (and `segments` when the cakes are known); a cake
   with effect sections has `segments` and no `compound`; shell boxes are
   `qty` boxes with `per_pack` (and `variants` only when the contents are
   known).
7. Channels 0-199, cues 1-18, nothing invented; no two inventory entries
   on the same channel and cue (several pieces on one cue are one entry
   with `qty`); no channel covered by two modules (a 36M
   takes two); no rack tube used twice, and every tube is in its rack.
8. Scene times in hundredths of a second, whole numbers.
9. The summary after the block counts **items**, then **pieces** (shells
   counted as shells, so a box of 6 is 6; a compound as one; a cake as
   one), lists what research found per item, everything left out, and
   every uncertainty.
10. SKUs without retailer suffixes; prices per piece as described.

If you can run Python, save your JSON (or your whole answer) to a file and
run the checker that comes with this skill:

```
python3 validate_import.py answer.txt
```

It prints `OK` or the errors (`ERROR: ...`) and warnings. Fix every error
before answering. Warnings such as "not in this import (it must already be
in the library)" are fine when the person's app already has that item.
