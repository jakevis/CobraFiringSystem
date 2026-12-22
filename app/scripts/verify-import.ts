/**
 * Unit checks for stock and import by paste: used/left, validation
 * (errors and warnings, stock rules), finding the import in pasted text,
 * and every merge rule of the contract (docs/scene-library.md). Then the
 * shared fixtures in examples/import/: each <name>.json or <name>.txt
 * applied to examples/library.json must equal <name>.add.expected.json
 * and <name>.replace.expected.json (compared as JSON). Run with:  npm test
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { applyImport, changeTotals, findImport, ImportDoc, needsShow } from "../src/library/importDoc";
import { assignStock, emptyLibrary, Library, parseLibrary, removeStockItem, stockUsage } from "../src/library/model";
import { findItem, putItem, rebase, stableStringify, stockKey } from "../src/library/sync";
import { validateLibrary } from "../src/library/validate";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  if (stableStringify(actual) === stableStringify(expected)) pass++;
  else {
    fail++;
    console.log(`FAIL ${name}:\n  got  ${stableStringify(actual)}\n  want ${stableStringify(expected)}`);
  }
}
const doc = (o: Record<string, unknown>): ImportDoc => {
  const r = findImport(JSON.stringify({ v: 1, ...o }));
  if (!r.ok) throw new Error(r.error);
  return r.doc;
};

// ---------------------------------------------------------------- stock model

const base: Library = {
  ...emptyLibrary(),
  modules: [{ channel: 0, type: "36M", name: "Rack 1" }, { channel: 2, type: "18M" }],
  stock: [
    { id: "cake25", name: "Red cake 25", qty: 2, category: "cake", duration_s: 18, price: 30 },
    { id: "comet", name: "Blue comet", category: "comet" },
  ],
  inventory: [
    { id: "i1", channel: 0, cue: 1, name: "Red cake 25", stock_id: "cake25" },
    { id: "i2", channel: 0, cue: 2, name: "Red cake 25", stock_id: "cake25", wired: true },
    { id: "i3", channel: 2, cue: 1, name: "Loose mine" },
  ],
  scenes: [{ id: "s1", name: "Opener", trigger_channel: 0, trigger_button: 1, return_channel: 0, events: [{ t: 0, channel: 0, cue: 1 }] }],
  shows: [{ id: "sh", name: "Evening", scene_ids: ["s1"] }],
};

check(
  "stock: used on one cue map (qty absent = 1)",
  stockUsage(base).map((u) => [u.item.id, u.qty, u.units, u.used]),
  [
    ["cake25", 2, 2, 2],
    ["comet", 1, 1, 0],
  ],
);
check("stock: parse keeps stock and unknown fields", parseLibrary(JSON.parse(JSON.stringify(base))).stock?.[0].price, 30);
check("stock: parse without stock leaves it absent", "stock" in parseLibrary({ v: 1, inventory: [], scenes: [], shows: [] }), false);
check(
  "stock: assign copies name and duration, keeps the rest",
  assignStock({ id: "x", channel: 1, cue: 3, name: "old", notes: "n", wired: true }, base.stock![0]),
  { id: "x", channel: 1, cue: 3, name: "Red cake 25", notes: "n", wired: true, stock_id: "cake25", duration_s: 18 },
);
{
  const r = removeStockItem(base, "cake25");
  check("stock: delete unlinks its cues, names stay", [r.cuesChanged, r.lib.inventory.map((i) => [i.name, i.stock_id ?? null]), r.lib.stock?.length], [
    ["i1", "i2"],
    [
      ["Red cake 25", null],
      ["Red cake 25", null],
      ["Loose mine", null],
    ],
    1,
  ]);
}
{
  // sync keys for stock: put / find / rebase
  const withStock = putItem(emptyLibrary(), stockKey("a"), { id: "a", name: "A" });
  check("sync: stock key put + find", findItem(withStock, stockKey("a")), { id: "a", name: "A" });
  check("sync: removing from an absent stock list leaves it absent", "stock" in putItem(emptyLibrary(), stockKey("a"), null), false);
  const remote = { ...base, scenes: [] };
  const local = { ...base, stock: [...base.stock!, { id: "new", name: "New" }] };
  const r = rebase(base, local, remote, [stockKey("new")]);
  check("sync: rebase puts a new stock item back", [r.conflicts, r.merged.stock?.map((s) => s.id), r.merged.scenes.length], [[], ["cake25", "comet", "new"], 0]);
}

// ---------------------------------------------------------------- validation

check("validate: base is clean", validateLibrary(base), { errors: [], warnings: [] });
{
  const bad = {
    ...base,
    stock: [
      { id: "a", name: "A, red", qty: -1 },
      { id: "a", name: "B", shots: 0, calibre_mm: 0, duration_s: -2, qty: 1.5 },
      { name: "no id" },
    ],
  };
  const v = validateLibrary(bad);
  check("validate: stock errors", v.errors.length, 8);
  check("validate: stock comma", v.errors.some((e) => e.includes("contains a comma")), true);
  check("validate: stock duplicate id", v.errors.some((e) => e.includes('stock id "a" is used twice')), true);
}
{
  const v = validateLibrary({ ...base, inventory: [...base.inventory, { id: "i4", channel: 2, cue: 2, name: "X", stock_id: "nope" }, { id: "i5", channel: 2, cue: 3, name: "Y", stock_id: "cake25" }] });
  check("validate: unknown stock_id and over-used stock are warnings", [v.errors, v.warnings.length, v.warnings.some((w) => w.includes("3 are on cues but only 2"))], [[], 2, true]);
}
{
  const v = validateLibrary({ ...base, stock: "x" });
  check("validate: stock not a list", v.errors, ['"stock": not a list.']);
  const v2 = validateLibrary({ ...base, inventory: [...base.inventory, { id: "i9", channel: 0, cue: 1, name: "dup" }] });
  check("validate: two entries on one cue", v2.errors.length, 1);
  const v3 = validateLibrary({ ...base, modules: [{ channel: 0, type: "36M" }, { channel: 1, type: "18M" }] });
  check("validate: overlapping modules", v3.errors.length, 1);
  const v4 = validateLibrary({ ...base, shows: [{ id: "sh", name: "E", scene_ids: ["gone"] }] });
  check("validate: show with a missing scene", v4.errors.length, 1);
  const v5 = validateLibrary({ ...base, v: 2 });
  check("validate: v must be 1", v5.errors, ['"v" is 2, not 1.']);
}

// ---------------------------------------------------------------- finding the import

{
  const body = '{"v":1,"kind":"cobra-library-import","source":"Order 1","stock":[{"id":"a","name":"A"}]}';
  const r = findImport(`Here you go!\n\n\`\`\`json\n${body}\n\`\`\`\n\nLet me know {if} you need more.`);
  check("find: prose + fence", r.ok && [Object.keys(r.doc.sections), r.doc.source], [["stock"], "Order 1"]);
  const r2 = findImport(`Some {braces} first, and {"x":1}, then ${body}`);
  check("find: skips other objects and braces", r2.ok, true);
  const r3 = findImport(`{"v":1,"stock":[{"id":"a","name":"A",}]}`);
  check("find: invalid JSON is reported", !r3.ok && r3.error.startsWith("The import is not valid JSON"), true);
  const r4 = findImport("Sorry, I could not read the order sheet.");
  check("find: nothing found", !r4.ok && r4.error.startsWith("No import found"), true);
  const r5 = findImport('{"v":2,"stock":[]}');
  check("find: wrong v", !r5.ok && r5.error.includes('"v":1'), true);
  const r6 = findImport('{"v":1,"stock":{"id":"a"}}');
  check("find: section not a list", !r6.ok && r6.error.includes('"stock" is not a list'), true);
  const r7 = findImport('{"v":1,"kind":"cobra-library-import"}');
  check("find: no sections", !r7.ok && r7.error.includes("nothing to apply"), true);
  const r8 = findImport("“v”: nothing\n{“v”:1,“stock”:[{“id”:“a”,“name”:“A”}]}");
  check("find: smart quotes are straightened", r8.ok && r8.doc.sections.stock?.[0].name, "A");
  const r9 = findImport('{"v":1,"stock":[{"id":"a","name":"A"}');
  check("find: cut off", !r9.ok && r9.error.includes("never closes"), true);
  const r10 = findImport('{"note":"a { brace \\" in a string"} {"v":1,"shows":[]}');
  check("find: braces and escaped quotes inside strings", r10.ok && Object.keys(r10.doc.sections), ["shows"]);
  const r11 = findImport('{"outer":{"v":1,"stock":[]}} {"v":1,"scenes":[]}');
  check("find: first top-level object, not a nested one", r11.ok && Object.keys(r11.doc.sections), ["scenes"]);
}

// The library as the app holds it: parsed, so the old global inventory sits
// in the one show's cue map (cue maps are per show).
const lib = parseLibrary(JSON.parse(JSON.stringify(base)));
const inv = (l: Library) => l.shows[0]?.inventory ?? [];
check("migrated base: the cue map is the show's", [inv(lib).map((x) => x.id), lib.inventory], [["i1", "i2", "i3"], []]);

// ---------------------------------------------------------------- add

{
  const d = doc({
    kind: "cobra-library-import",
    source: "Order",
    stock: [
      { id: "cake25", qty: 4, sku: "RC25" }, // update: fields replaced, others kept
      { id: "fount", name: "Gold fountain", qty: 6, category: "fountain" }, // new
    ],
  });
  const r = applyImport(lib, d, "add");
  check("add: stock updated + appended, other fields kept", r.lib.stock, [
    { id: "cake25", name: "Red cake 25", qty: 4, category: "cake", duration_s: 18, price: 30, sku: "RC25" },
    { id: "comet", name: "Blue comet", category: "comet" },
    { id: "fount", name: "Gold fountain", qty: 6, category: "fountain" },
  ]);
  check("add: sections not in the paste untouched", [inv(r.lib), r.lib.scenes, r.lib.shows, r.lib.modules], [inv(lib), lib.scenes, lib.shows, lib.modules]);
  check("add: kind and source not copied", ["kind" in r.lib, "source" in r.lib], [false, false]);
  check("add: preview", r.changes, [{ section: "stock", added: ["Gold fountain"], updated: ["Red cake 25"], unchanged: 0, removed: [] }]);
  check("add: keys", r.keys.sort(), ["stock:cake25", "stock:fount"]);
  check("add: valid", [r.errors, r.warnings], [[], []]);
  check("add: totals", changeTotals(r.changes), { added: 1, updated: 1, removed: 0 });
}
{
  // add into a library with no stock section at all
  const r = applyImport(emptyLibrary(), doc({ stock: [{ id: "a", name: "A" }] }), "add");
  check("add: creates the stock section", r.lib.stock, [{ id: "a", name: "A" }]);
}
{
  // inventory: a pasted entry takes a cue held by another id; same id updates
  const d = doc({
    inventory: [
      { id: "n1", channel: 0, cue: 1, name: "Blue comet", stock_id: "comet" },
      { id: "i3", wired: true },
    ],
  });
  const r = applyImport(lib, d, "add");
  check("add: cue taken over", inv(r.lib).map((i) => i.id), ["i2", "i3", "n1"]);
  check("add: cue update merges", inv(r.lib).find((i) => i.id === "i3"), { id: "i3", channel: 2, cue: 1, name: "Loose mine", wired: true });
  check("add: taken-over cue listed as removed", r.changes[0].removed, ["0/1 Red cake 25"]);
  check("add: keys include the removed cue", r.keys.sort(), ["inv:sh/i1", "inv:sh/i3", "inv:sh/n1"]);
  check("add: an event still points at 0/1, so no warning", r.warnings, []);
}
{
  // inventory: a pasted entry moving onto another cue's place
  const d = doc({ inventory: [{ id: "i3", channel: 0, cue: 2 }] });
  const r = applyImport(lib, d, "add");
  check("add: moved entry displaces the other", inv(r.lib).map((i) => `${i.id}@${i.channel}/${i.cue}`), ["i1@0/1", "i3@0/2"]);
}
{
  // two pasted entries on one cue: a validation error, nothing applied
  const d = doc({ inventory: [{ id: "a", channel: 5, cue: 1, name: "A" }, { id: "b", channel: 5, cue: 1, name: "B" }] });
  const r = applyImport(lib, d, "add");
  check("add: two pasted on one cue is an error", r.errors.length, 1);
}
{
  // modules: matched by channel, update merges; a 36M overlapping others replaces them
  const d = doc({
    modules: [
      { channel: 0, name: "Front rack" },
      { channel: 2, type: "36M" }, // was an 18M on 2; now covers 2 and 3
      { channel: 3, type: "18M" }, // overlaps the 36M pasted on 2: both pasted, a validation error
    ],
  });
  const r = applyImport(lib, d, "add");
  check("add: pasted modules overlapping each other fail validation", r.errors.length, 1);
  const d2 = doc({ modules: [{ channel: 1, type: "18M", name: "Side" }, { channel: 2, name: "Back" }] });
  const r2 = applyImport(lib, d2, "add");
  check("add: module overlapping a 36M replaces it", r2.lib.modules, [
    { channel: 2, type: "18M", name: "Back" },
    { channel: 1, type: "18M", name: "Side" },
  ]);
  check("add: module preview", r2.changes[0], { section: "modules", added: ["Ch 1 18M Side"], updated: ["Ch 2 18M Back"], unchanged: 0, removed: ["Ch 0 36M Rack 1"] });
  check("add: module keys", r2.keys.sort(), ["mod:0", "mod:1", "mod:2"]);
  // channel 0 now has inventory but no module: a new warning
  check("add: new warning for the uncovered channel", r2.warnings.length, 1);
  const d3 = doc({ modules: [{ channel: 6, type: "36M" }] });
  const lib3 = { ...lib, modules: [...lib.modules!, { channel: 5, type: "18M" }, { channel: 7, type: "18M" }] };
  check("add: a 36M replaces the module on its bank B channel only", applyImport(lib3, d3, "add").lib.modules?.map((m) => m.channel), [0, 2, 5, 6]);
}
{
  // scenes and shows: id match, update, append
  const d = doc({
    scenes: [
      { id: "s1", name: "Opener 2" },
      { id: "s2", name: "Finale", trigger_channel: 0, trigger_button: 2, events: [{ t: 100, channel: 0, cue: 2 }] },
    ],
    shows: [{ id: "sh", scene_ids: ["s1", "s2"] }],
  });
  const r = applyImport(lib, d, "add");
  check("add: scene update keeps events", r.lib.scenes[0], { ...lib.scenes[0], name: "Opener 2" });
  check("add: show updated", r.lib.shows[0].scene_ids, ["s1", "s2"]);
  check("add: preview order follows sections", r.changes.map((c) => c.section), ["scenes", "shows"]);
  check("add: valid", r.errors, []);
}
{
  // unchanged items are not keys
  const r = applyImport(lib, doc({ stock: [{ id: "comet", name: "Blue comet" }] }), "add");
  check("add: unchanged item", [r.keys, r.changes[0].unchanged], [[], 1]);
}

// ---------------------------------------------------------------- replace

{
  const d = doc({ stock: [{ id: "x", name: "Only this", qty: 3 }, { id: "comet", name: "Blue comet", qty: 2 }] });
  const r = applyImport(lib, d, "replace");
  check("replace: stock swapped, rest untouched", [r.lib.stock, inv(r.lib), r.lib.modules], [d.sections.stock, inv(lib), lib.modules]);
  check("replace: preview", r.changes, [{ section: "stock", added: ["Only this"], updated: ["Blue comet"], unchanged: 0, removed: ["Red cake 25"] }]);
  check("replace: keys", r.keys.sort(), ["stock:cake25", "stock:comet", "stock:x"]);
  check("replace: cues now point at stock that is gone: warnings, not errors", [r.errors, r.warnings.length], [[], 2]);
}
{
  const d = doc({ inventory: [] });
  const r = applyImport(lib, d, "replace");
  check("replace: empty inventory empties it", inv(r.lib), []);
  check("replace: events on missing cues are new warnings", [r.errors, r.warnings.length], [[], 1]);
}
{
  const r = applyImport(lib, doc({ scenes: [] }), "replace");
  check("replace: removing a scene a show uses is an error", r.errors.length, 1);
}
{
  const before = JSON.stringify(lib);
  applyImport(lib, doc({ stock: [], inventory: [], modules: [] }), "replace");
  applyImport(lib, doc({ stock: [{ id: "cake25", qty: 9 }] }), "add");
  check("apply does not change the library it was given", JSON.stringify(lib), before);
}

// ---------------------------------------------------------------- cue maps go into one show

{
  const two: Library = { ...lib, shows: [...lib.shows, { id: "late", name: "Late show", scene_ids: [] }] };
  const d = doc({ inventory: [{ id: "n", channel: 2, cue: 5, name: "Gold mine" }] });
  const r = applyImport(two, d, "add");
  check("show: several shows and none named is an error", [r.errors.length, r.errors[0]?.includes("say which"), r.show, r.keys], [1, true, null, []]);
  check("show: needsShow", [needsShow(d), needsShow(doc({ stock: [] })), needsShow(doc({ modules: [{ channel: 0, position_id: "p" }] }))], [true, false, true]);
  const byName = applyImport(two, doc({ show: "late show", inventory: [{ id: "n", channel: 2, cue: 5, name: "Gold mine" }] }), "add");
  check("show: named by name, case ignored", [byName.errors, byName.show, byName.lib.shows[1].inventory?.map((x) => x.id), inv(byName.lib).length], [[], { id: "late", name: "Late show" }, ["n"], 3]);
  check("show: keys are the show's", byName.keys, ["inv:late/n"]);
  const picked = applyImport(two, d, "add", "late");
  check("show: the person's pick", [picked.errors, picked.show?.id], [[], "late"]);
  const wrong = applyImport(two, doc({ show: "nope", inventory: [] }), "add");
  check("show: unknown show is an error", wrong.errors.some((e) => e.includes('"nope"')), true);
  const none = applyImport(emptyLibrary(), d, "add");
  check("show: no shows makes the Main show", [none.errors, none.show, none.lib.shows.map((x) => [x.id, x.inventory?.length])], [[], { id: "main", name: "Main show" }, [["main", 1]]]);
  const stockOnly = applyImport(two, doc({ stock: [{ id: "z", name: "Z" }] }), "add");
  check("show: stock alone needs no show", [stockOnly.errors, stockOnly.show], [[], null]);
  const shows = applyImport(lib, doc({ shows: [{ id: "sh", name: "Evening 2", scene_ids: ["s1"] }] }), "replace");
  check("show: replacing shows keeps a kept show's cue map", [shows.errors, shows.lib.shows[0].name, inv(shows.lib).length], [[], "Evening 2", 3]);
  const own: Library = { ...lib, shows: [{ ...lib.shows[0], modules: [{ channel: 0, type: "36M" }] }, { id: "other", name: "Other", scene_ids: [] }] };
  const mdoc = doc({ modules: [{ channel: 4, type: "18M" }] });
  const intoOwn = applyImport(own, mdoc, "add", lib.shows[0].id);
  check("show: modules go into the picked show only", [needsShow(mdoc, own), needsShow(mdoc, lib), intoOwn.errors, intoOwn.lib.shows[0].modules?.map((m) => m.channel), intoOwn.lib.shows[1].modules, intoOwn.lib.modules], [true, false, [], [0, 4], undefined, own.modules]);
  const mods = applyImport(lib, doc({ positions: [{ id: "p", name: "Left", x_m: 0 }], modules: [{ channel: 0, position_id: "p" }] }), "add");
  check("show: module position goes into the show", [mods.errors, mods.lib.modules?.[0].position_id, mods.lib.shows[0].module_positions, mods.lib.shows[0].positions?.[0].id], [[], undefined, [{ channel: 0, position_id: "p" }], "p"]);
}

// ---------------------------------------------------------------- shared fixtures

{
  // examples/import/cases.json: import, base library, mode, expected library or "error".
  // Without it: each <name>.json/.txt on examples/library.json against <name>.<mode>.expected.json.
  const dir = join(__dirname, "..", "..", "examples", "import");
  type Case = { import: string; base: string; mode: "add" | "replace"; expected: string };
  let cases: Case[] = [];
  if (existsSync(join(dir, "cases.json"))) cases = JSON.parse(readFileSync(join(dir, "cases.json"), "utf8")) as Case[];
  else if (existsSync(dir))
    for (const f of readdirSync(dir).filter((x) => /\.(json|txt)$/.test(x) && !/\.expected\.json$/.test(x)))
      for (const mode of ["add", "replace"] as const) {
        const expected = `${f.replace(/\.(json|txt)$/, "")}.${mode}.expected.json`;
        if (existsSync(join(dir, expected))) cases.push({ import: f, base: "../library.json", mode, expected });
      }
  for (const c of cases) {
    const name = `fixture ${c.import} on ${c.base} (${c.mode})`;
    const lib = parseLibrary(JSON.parse(readFileSync(join(dir, c.base), "utf8")));
    const found = findImport(readFileSync(join(dir, c.import), "utf8"));
    const r = found.ok ? applyImport(lib, found.doc, c.mode) : null;
    if (c.expected === "error") {
      check(`${name}: refused`, !r || r.errors.length > 0, true);
      continue;
    }
    if (!r) {
      check(`${name}: import found`, found.ok ? "" : found.error, "an import");
      continue;
    }
    check(`${name}: valid`, r.errors, []);
    check(`${name}: result`, JSON.parse(JSON.stringify(r.lib)), JSON.parse(readFileSync(join(dir, c.expected), "utf8")));
  }
  console.log(`import fixtures: ${cases.length} case(s) from examples/import${existsSync(join(dir, "cases.json")) ? "/cases.json" : ""}`);
}

console.log(`verify-import: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
