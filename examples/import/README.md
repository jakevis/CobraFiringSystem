# Import fixtures

Import documents (docs/scene-library.md, "Import") and the library each
one must produce. They are shared by `tools/scenes.py --selftest` and the
app's tests, so both apply the same rules. All data is made up.

`cases.json` lists every case: the import, the library it is applied to
(`base`, relative to this folder), the mode (`add` = Add items,
`replace` = Replace with) and the expected library, or `"error"` when the
import must be refused. Compare results as parsed JSON: the order of items
in arrays matters, the order of keys in objects does not.

| Import | What it is | What it exercises |
|---|---|---|
| `stock-order.json` | A supplier order sheet turned into stock: 20 items, mixed categories, `price` as an extra field, one item with `qty` 0 (back ordered) | A section the base library does not have; Add and Replace give the same result |
| `wiring.json` | Six inventory entries with `stock_id`, for stock from the order, for the `evening` show (`"show": "evening"`) | Only the `evening` show's cue map changes; `bench` keeps its own. Add: `c0-1` is updated (its `duration_s` is kept, `stock_id` added); `back-cake-1` takes channel 2 cue 1, so `c2-1` is removed. On `examples/library.json` (no stock) every `stock_id` is a warning, not an error. Replace: the inventory becomes just these six (warnings for scene cues no longer in the inventory) |
| `wiring.json` on `stock-order.add.expected.json` | The same, after the stock is loaded | No warnings; `tools/scenes.py stock --file wiring-on-stock.add.expected.json` shows used and left |
| `modules.json` | An 18M on channel 0 and a 36M on channel 1 | Add: channel 0 is updated from 36M to 18M, which frees channel 1; the new 36M covers 1 and 2, so the 18M on channel 2 is removed |
| `mixed.txt` | An assistant's answer: prose (with braces in it), a ```` ```json ```` fence, then a summary | Finding the document in text. Add: 2 stock items and a scene added, the `evening` show updated. Replace: refused, because the replaced `scenes` no longer hold `bridgetest` and `finale`, which the replaced `evening` show needs |
| `stock-recount.json` on `stock-order.add.expected.json` | Three stock items: two ids already there with fewer fields, one new | Add: fields in the import replace, the others (`supplier`, `sku`, `price`, ...) are kept. Replace: the stock becomes just these three |
| `positions-effects.json` | For the `evening` show: firing positions, modules placed at them (their `position_id` lands in that show's `module_positions`), and a pro order: a compound cake (one cue, 200 shots, three chained pieces as `segments`), a 24-shell assortment (`per_pack`, `variants`), a double-break shell (`breaks`, `height_m`); cues that pick a variant (by `variant`, or named in the notes) and one moved to another position (`position_id`) | Add: positions and stock added, the two modules updated with `position_id` (name and type kept), four cues updated or taking their channel and cue. Replace: those sections become just these items (warnings for scene cues no longer in the inventory) |
| `retailer-order.txt` | A retailer's order page (in the text) and the answer: a "Buy Cases and Save: 1 Case (2 Units)" line, a compound "(Case of 3)", a case of 16 six-packs of 1.75 inch shells advertised as 6 inch breaks, and a fuse line | The SKILL.md rules for case lines (qty = cases x units), compounds (qty 1), pack products (qty packs, `per_pack` 6, `calibre_mm` 44 with the advertised break in `notes`) and supplies (left out). Stock only, so no `show`; Add and Replace give the same result |
| `bad-effects.json` | The new fields broken on purpose | Refused: `x_m` as text, a duplicate position id, `colours` not a list, `height_m` 0, four breaks, `per_pack` 0, an empty `segments`, two variants with one name |
| `racks.json` | Two mortar racks, the e-matches owned, and a cue of the `evening` show with four shells in tubes A49, A50, B1 and B2 | The shared `racks` and `ematches` sections, and `tubes` on an inventory entry |
| `bad-racks.json` | The rack fields broken on purpose | Refused: a rack id twice, 0 rows, 51 tubes in a row, spacing 0, height as text, an unknown corner and numbering, an e-match length of 0 and one listed twice, a count of -1, one tube used twice, tube 0 |
| `bad.json` | Broken on purpose | Refused in both modes: a comma in a name, a duplicate stock id, `qty` -2, `shots` 0, `calibre_mm` 0, `duration_s` as text, a stock item with no id, cue 19 |

`kind` and `source` are never copied into the library.

Cue maps (inventory, positions, module positions) are per show. An
import holding one names its show with `"show"` (id or name); with
several shows and none named it is refused. `examples/library.json` has
two shows that each hold the same cue map: what a file from before cue
maps were per show (one global `inventory`) becomes when it is loaded.

Regenerating an expected file is a deliberate change to the contract:
check the difference by hand, and tell whoever maintains the other side.
