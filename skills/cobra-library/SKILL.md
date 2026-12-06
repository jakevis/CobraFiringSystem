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
2. Otherwise answer with exactly **one** fenced ```` ```json ```` block
   holding **one** import document, then a short plain summary: what is in
   it (counts per section) and anything uncertain or left out, item by
   item. No second JSON block, no JSON anywhere else in the answer.
3. Only the sections the person asked for. An order sheet gives `stock`
   only. Do not add modules, inventory or scenes they did not ask for.

## The import document

```
{"v": 1,
 "kind": "cobra-library-import",
 "source": "where it came from, e.g. the order number",
 "stock":     [ ... ],
 "modules":   [ ... ],
 "inventory": [ ... ],
 "scenes":    [ ... ],
 "shows":     [ ... ]}
```

`"v": 1` is required. `kind` and `source` are optional but always include
them. Include only the sections you are filling (at least one). Plain
JSON: double quotes, no comments, no trailing commas.

### stock: fireworks owned (from an order sheet, receipt or list)

| Field | Required | Value |
|---|---|---|
| `id` | yes | Unique within stock. A lowercase slug: from the SKU / item code if there is one (`BL-C25-GW` -> `bl-c25-gw`), else from the name (`25 Shot Gold Willow Cake` -> `25-shot-gold-willow-cake`). Only a-z, 0-9 and dashes. |
| `name` | yes | The product name, cleaned up (see the text rule). |
| `qty` | no | Whole number, 0 or more: the number of **pieces** owned (absent means 1). See "Quantities". |
| `category` | no | One of: cake, single shot, comet, mine, fountain, rocket, roman candle, shell, wheel, novelty, other. Leave it out when none clearly fits. |
| `duration_s` | no | Seconds, a number. Only when the sheet or the product name states it. |
| `shots` | no | Whole number 1 or more. Only when stated ("25 Shot", "10 Ball"). |
| `calibre_mm` | no | Millimetres, above 0. Only when stated; convert inches (1.2" = 30 mm, 1.5" = 38 mm, 1.75" = 44 mm, 2" = 50 mm, 3" = 75 mm). |
| `supplier` | no | The seller's name if the sheet shows it. |
| `sku` | no | The item code exactly as on the sheet. |
| `notes` | no | Short, only when useful ("back ordered", "pack of 12"). |
| `price` | no | A number per piece, if the sheet shows prices: the line's unit price, divided by the pack size for packs, rounded to cents. No currency sign. Order-wide discounts are not applied. |

### modules: the firing modules planned (only from a person's plan)

`{"channel": 0, "type": "18M", "name": "Front rail"}`. `channel` 0-199,
`type` `18M` or `36M` (free text otherwise), `name` optional. An 18M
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
- `duration_s`, `wired` (true or false) and `notes` optional.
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
  are in the person's inventory. At most about 1000 events per scene.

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
- **Quantities from the sheet.** `qty` is pieces. If the sheet orders
  cases or packs and states the pack size ("4 cases, 6 per case", "Pack of
  12"), multiply and say so in the summary; keep the pack size in `notes`.
  If the pack size is not stated, use the number on the sheet as written
  and list it as uncertain. A line with quantity 0 (back ordered, out of
  stock) stays in, with `qty` 0. Never round, never estimate.
- **Never guess numbers.** `duration_s`, `shots` and `calibre_mm` only
  when the sheet or the product name states them. A 30 mm single shot
  states `calibre_mm` 30 and `shots` 1; "Silver Fountain" states nothing.
- **One item per product.** If the same product appears on two lines, give
  one stock item with the quantities added, and say so.
- **Assortments** (a "finale box", a "variety pack" with no list of
  contents) are one stock item with `category` "other"; say in the summary
  that its contents can be listed separately if the person gives them.
- **No item code:** the id comes from the name, and `sku` is left out.
- **Not fireworks:** delivery, tax, discounts and fees are left out.
  Igniters, e-matches and racks may go in as `category` "other" if the
  person wants them; ask if unsure.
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

## Check before you answer

Run through this list every time:

1. Exactly one ```` ```json ```` block, one object, `"v": 1`, valid JSON
   (no trailing commas, no comments, straight double quotes).
2. Only the sections the person asked for.
3. Every id is a lowercase slug, unique in its section, and comes from the
   SKU or name.
4. No commas, double quotes or line breaks inside any text value.
5. Every `qty` is a whole number of pieces, taken from the sheet (packs
   multiplied only when the pack size is stated); every line of fireworks
   on the sheet is there once; non-fireworks lines are out.
6. `duration_s`, `shots`, `calibre_mm` only where stated.
7. Channels 0-199, cues 1-18, nothing invented; no two inventory entries
   on the same channel and cue; no channel covered by two modules (a 36M
   takes two).
8. Scene times in hundredths of a second, whole numbers.
9. The summary after the block lists counts and every uncertainty.

If you can run Python, save your JSON (or your whole answer) to a file and
run the checker that comes with this skill:

```
python3 validate_import.py answer.txt
```

It prints `OK` or the errors (`ERROR: ...`) and warnings. Fix every error
before answering. Warnings such as "not in this import (it must already be
in the library)" are fine when the person's app already has that item.
