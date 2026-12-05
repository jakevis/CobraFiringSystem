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
| `wiring.json` | Six inventory entries with `stock_id`, for stock from the order | Add: `c0-1` is updated (its `duration_s` is kept, `stock_id` added); `back-cake-1` takes channel 2 cue 1, so `c2-1` is removed. On `examples/library.json` (no stock) every `stock_id` is a warning, not an error. Replace: the inventory becomes just these six (warnings for scene cues no longer in the inventory) |
| `wiring.json` on `stock-order.add.expected.json` | The same, after the stock is loaded | No warnings; `tools/scenes.py stock --file wiring-on-stock.add.expected.json` shows used and left |
| `modules.json` | An 18M on channel 0 and a 36M on channel 1 | Add: channel 0 is updated from 36M to 18M, which frees channel 1; the new 36M covers 1 and 2, so the 18M on channel 2 is removed |
| `mixed.txt` | An assistant's answer: prose (with braces in it), a ```` ```json ```` fence, then a summary | Finding the document in text. Add: 2 stock items and a scene added, the `evening` show updated. Replace: refused, because the replaced `scenes` no longer hold `bridgetest` and `finale`, which the replaced `evening` show needs |
| `stock-recount.json` on `stock-order.add.expected.json` | Three stock items: two ids already there with fewer fields, one new | Add: fields in the import replace, the others (`supplier`, `sku`, `price`, ...) are kept. Replace: the stock becomes just these three |
| `bad.json` | Broken on purpose | Refused in both modes: a comma in a name, a duplicate stock id, `qty` -2, `shots` 0, `calibre_mm` 0, `duration_s` as text, a stock item with no id, cue 19 |

`kind` and `source` are never copied into the library.

Regenerating an expected file is a deliberate change to the contract:
check the difference by hand, and tell whoever maintains the other side.
