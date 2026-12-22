/**
 * Unit checks for archived and fired shows (stock left, the archive /
 * unarchive story, validation) and for export files (what a show export
 * holds, the merge rules, round trips, a whole-library replace, the size
 * limit). Run with:  npm test
 */
import {
  applyExportFile,
  deleteShowAndScenes,
  exportFileName,
  exportLibrary,
  exportShow,
  exportText,
  ExportFile,
  libraryBytes,
  readExport,
  replaceWholeLibrary,
  scenesOnlyIn,
} from "../src/library/exportDoc";
import { findImport } from "../src/library/importDoc";
import { archiveShow, freeTriggerButton, scenesActiveFirst, showsWithScene, Library, overText, parseLibrary, stockUsageByShow, unarchiveShow, leftText } from "../src/library/model";
import { stableStringify } from "../src/library/sync";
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
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const META = { appVersion: "9.9.9", rev: 12, date: "2026-12-21" };

// Christmas uses 36 of 96 shells (3 cues of 12) and a cake; New Year uses 30 shells.
const base: Library = parseLibrary({
  v: 1,
  inventory: [],
  modules: [
    { channel: 0, type: "36M", name: "Rack" },
    { channel: 2, type: "18M", name: "Small" },
    { channel: 5, type: "18M", name: "Far" },
  ],
  stock: [
    { id: "shell", name: "Red shell", qty: 4, per_pack: 24, category: "shell" },
    { id: "cake", name: "Gold cake", qty: 2, category: "cake", duration_s: 20 },
    { id: "comet", name: "Blue comet", qty: 5 },
  ],
  scenes: [
    {
      id: "x-open",
      name: "Xmas open",
      trigger_channel: 0,
      trigger_button: 1,
      events: [
        { t: 0, channel: 0, cue: 1 },
        { t: 100, channel: 1, cue: 1 },
      ],
    },
    {
      id: "x-fin",
      name: "Xmas finale",
      trigger_channel: 0,
      trigger_button: 2,
      events: [
        { t: 0, channel: 0, cue: 2 },
        { t: 50, channel: 0, cue: 3 },
      ],
    },
    { id: "ny", name: "New Year", trigger_channel: 0, trigger_button: 3, events: [{ t: 0, channel: 2, cue: 1 }] },
    { id: "shared", name: "Shared intro", trigger_channel: 0, trigger_button: 4, events: [{ t: 0, channel: 0, cue: 4 }] },
  ],
  shows: [
    {
      id: "xmas",
      name: "Christmas",
      scene_ids: ["x-open", "x-fin", "shared"],
      positions: [{ id: "p1", name: "Left", x_m: 0 }],
      module_positions: [{ channel: 0, position_id: "p1" }],
      inventory: [
        { id: "i1", channel: 0, cue: 1, name: "Red shell", stock_id: "shell", qty: 12 },
        { id: "i2", channel: 0, cue: 2, name: "Red shell", stock_id: "shell", qty: 12 },
        { id: "i3", channel: 0, cue: 3, name: "Red shell", stock_id: "shell", qty: 12 },
        { id: "i4", channel: 1, cue: 1, name: "Gold cake", stock_id: "cake" },
        { id: "i5", channel: 0, cue: 4, name: "Loose" },
      ],
    },
    {
      id: "nye",
      name: "New Year",
      scene_ids: ["ny", "shared"],
      inventory: [
        { id: "n1", channel: 2, cue: 1, name: "Red shell", stock_id: "shell", qty: 30 },
        { id: "n2", channel: 0, cue: 4, name: "Loose" },
      ],
    },
  ],
});
const use = (lib: Library, id: string) => stockUsageByShow(lib).find((u) => u.item.id === id)!;
const shell = (lib: Library) => {
  const u = use(lib, "shell");
  return {
    units: u.units,
    fired: u.fired,
    used: u.used,
    left: u.left,
    shows: u.shows.map((x) => `${x.show.id}:${x.used}`),
    archived: u.archived.map((x) => `${x.show.id}:${x.used}`),
  };
};

// ---------------------------------------------------------------- backward compatible: no new fields, same as before

check("no new fields: shell", shell(base), { units: 96, fired: 0, used: 66, left: 30, shows: ["xmas:36", "nye:30"], archived: [] });
check("no new fields: valid", validateLibrary(base), { errors: [], warnings: [] });

// ---------------------------------------------------------------- the story

// archive Christmas (not fired): it claims nothing, its pieces stay owned
const plain = archiveShow(base, "xmas");
check("archive: show marked", plain.lib.shows[0].archived, true);
check("archive: no stock changed", plain.stockChanged, []);
check("archive: shell", shell(plain.lib), { units: 96, fired: 0, used: 30, left: 66, shows: ["nye:30"], archived: ["xmas:36"] });
check("archive: cake free", leftText(use(plain.lib, "cake")), "2 left");
check("archive: valid", validateLibrary(plain.lib).errors, []);
const back = unarchiveShow(plain.lib, "xmas");
{
  // archived shows take their own scenes with them, not the shared ones or those in no show
  const sc = (id: string, trigger_button: number) => ({ id, name: id, trigger_channel: 7, trigger_button, return_channel: 0, events: [] });
  const l: Library = { v: 1, inventory: [], scenes: [sc("old", 1), sc("both", 2), sc("loose", 3)], shows: [{ id: "a", name: "A", scene_ids: ["old", "both"], archived: true }, { id: "b", name: "B", scene_ids: ["both"] }] };
  const f = scenesActiveFirst(l);
  check("archived scenes: only those in no current show", [f.active.map((s) => s.id), f.archived.map((s) => s.id)], [["both", "loose"], ["old"]]);
  check("archived scenes: the button is free again", freeTriggerButton(l, 7), 1);
  check("scene's shows: current one first", showsWithScene(l, "both").map((s) => s.id), ["b", "a"]);
}
check("unarchive plain: as before", stableStringify(back.lib), stableStringify(base));

// fire Christmas (36 shells of 96) and archive it as fired
const fired = archiveShow(base, "xmas", "2026-12-25");
check("fired: stock changed", fired.stockChanged.sort(), ["cake", "shell"]);
check("fired: stamps", [fired.lib.shows[0].fired, fired.lib.shows[0].fired_pieces], ["2026-12-25", { shell: 36, cake: 1 }]);
check("fired: shell", shell(fired.lib), { units: 96, fired: 36, used: 30, left: 30, shows: ["nye:30"], archived: ["xmas:36"] });
check(
  "fired: stock field",
  fired.lib.stock!.map((s) => s.fired ?? 0),
  [36, 1, 0],
);
check("fired: cake one left", leftText(use(fired.lib, "cake")), "1 left");
check("fired: valid, no warnings", validateLibrary(fired.lib), { errors: [], warnings: [] });

// next year: unarchive without putting stock back: it claims 36 again on top of the 36 fired
const again = unarchiveShow(fired.lib, "xmas", false);
check(
  "again: archived and fired gone, last_fired kept",
  [again.lib.shows[0].archived, again.lib.shows[0].fired, again.lib.shows[0].fired_pieces, again.lib.shows[0].last_fired],
  [undefined, undefined, undefined, "2026-12-25"],
);
check("again: shell over by 6", shell(again.lib), { units: 96, fired: 36, used: 66, left: -6, shows: ["xmas:36", "nye:30"], archived: [] });
check("again: over text", overText(use(again.lib, "shell")), "over by 6: Christmas 36 + New Year 30, you own 96, 36 fired");
check("again: validation warns", validateLibrary(again.lib).warnings, ['Stock "Red shell" is over by 6: Christmas 36 + New Year 30, you own 96, 36 fired.']);
check("again: no stock changed", again.stockChanged, []);
// buying another box fixes it
const bought = clone(again.lib);
bought.stock![0].qty = 5;
check("again, bought a box: 18 left", leftText(use(bought, "shell")), "18 left");
// archive it as fired a second time: fired goes up again
const twice = archiveShow(again.lib, "xmas", "2027-12-25");
check("fired twice: 72 fired", use(twice.lib, "shell").fired, 72);
check("fired twice: last_fired kept as history", twice.lib.shows[0].last_fired, "2026-12-25");

// a mistaken "archive as fired": unarchive and put the fireworks back
const undo = unarchiveShow(fired.lib, "xmas", true);
check("put back: as before", stableStringify(undo.lib), stableStringify(base));
check("put back: stock changed", undo.stockChanged.sort(), ["cake", "shell"]);
// the cue map was edited while archived: put back takes what was fired, not what is on the cues now
const edited = clone(fired.lib);
edited.shows[0].inventory = edited.shows[0].inventory!.filter((i) => i.id !== "i3");
check(
  "put back after an edit: exact",
  unarchiveShow(edited, "xmas", true).lib.stock!.map((s) => s.fired ?? 0),
  [0, 0, 0],
);
// fired corrected by hand meanwhile: never below 0
const low = clone(fired.lib);
low.stock![0].fired = 10;
check("put back: not below 0", unarchiveShow(low, "xmas", true).lib.stock![0].fired, undefined);
// fired more than owned (by hand): over, and named
const most = clone(base);
most.stock![2].fired = 7;
check("fired above owned: over", overText(use(most, "comet")), "over by 2: you own 5, 7 fired");

// ---------------------------------------------------------------- validation of the new fields

const bad = clone(fired.lib) as unknown as Record<string, Record<string, unknown>[]>;
bad.stock[0].fired = -1;
bad.stock[1].fired = "3";
bad.shows[0].archived = "yes";
bad.shows[0].fired = 20261225;
bad.shows[1].last_fired = "Christmas";
bad.shows[0].fired_pieces = { shell: "x" };
check("bad fields: errors", validateLibrary(bad).errors, [
  'Stock "Red shell" fired: -1 is not a whole number 0 or more.',
  'Stock "Gold cake" fired: "3" is not a whole number 0 or more.',
  'Show "Christmas" archived: "yes" is not true or false.',
  'Show "Christmas" fired: 20261225 is not a date.',
  'Show "Christmas" fired_pieces: not an object of whole numbers 0 or more.',
]);
check("bad fields: warnings", validateLibrary(bad).warnings, [
  'Show "Christmas": has a fired date but is not archived.',
  'Show "New Year" last_fired: "Christmas" is not a date like 2026-12-31.',
]);

// ---------------------------------------------------------------- export a show

const xdoc = exportShow(fired.lib, "xmas", META)!;
check(
  "export: header",
  [xdoc.cobra_export, xdoc.kind, xdoc.exported, xdoc.app_version, xdoc.source_rev, xdoc.show_name, xdoc.v],
  [1, "show", "2026-12-21", "9.9.9", 12, "Christmas", 1],
);
check(
  "export: scenes",
  (xdoc.scenes as { id: string }[]).map((s) => s.id),
  ["x-open", "x-fin", "shared"],
);
check(
  "export: stock used, whole",
  (xdoc.stock as { id: string; fired?: number }[]).map((s) => [s.id, s.fired]),
  [
    ["shell", 36],
    ["cake", 1],
  ],
);
check(
  "export: modules it needs",
  (xdoc.modules as { channel: number }[]).map((m) => m.channel),
  [0],
);
check("export: the show, archived and fired", (xdoc.shows as Record<string, unknown>[])[0], fired.lib.shows[0]);
check("export: a valid library by itself", validateLibrary(xdoc).errors, []);
check("export: file name", exportFileName("show", "Christmas Eve!", "2026-12-21"), "cobra-show-christmas-eve-2026-12-21.json");
check("export: library file name", exportFileName("library", null, "2026-12-21"), "cobra-library-2026-12-21.json");
const text = exportText(xdoc);
const read = readExport(text);
if (read.ok !== true) throw new Error("export not read back");
const xfile: ExportFile = read.file;
check("read: kind and name", [xfile.kind, xfile.showName, xfile.exported, xfile.sourceRev], ["show", "Christmas", "2026-12-21", 12]);
check(
  "read: no header in the library",
  ["cobra_export", "kind", "exported", "app_version", "source_rev", "show_name"].filter((k) => k in xfile.lib),
  [],
);
// pasted with prose around it, and through the paste box's finder
check("read: pasted with prose", (readExport(`Here it is:\n\`\`\`json\n${text}\`\`\`\nbye`) as { ok: boolean }).ok, true);
check("read: plain import is not an export", readExport('{"v":1,"stock":[]}').ok, "not-export");
check("read: newer version refused", (readExport('{"v":1,"cobra_export":2,"kind":"show","scenes":[],"shows":[]}') as { ok: boolean }).ok, false);
check("paste finder still finds it", findImport(text).ok, true);

// ---------------------------------------------------------------- round trip: export, delete, import

check(
  "only-in scenes",
  scenesOnlyIn(fired.lib, "xmas").map((s) => s.id),
  ["x-open", "x-fin"],
);
const deleted = deleteShowAndScenes(fired.lib, "xmas");
check(
  "deleted: shared scene stays",
  deleted.scenes.map((s) => s.id),
  ["ny", "shared"],
);
check("deleted: smaller", libraryBytes(deleted) < libraryBytes(fired.lib), true);
const rt = applyExportFile(deleted, xfile);
check("round trip: no errors", rt.errors, []);
check(
  "round trip: show equal",
  rt.lib.shows.find((s) => s.id === "xmas"),
  fired.lib.shows[0],
);
check(
  "round trip: scenes equal",
  ["x-open", "x-fin", "shared"].map((id) => rt.lib.scenes.find((s) => s.id === id)),
  ["x-open", "x-fin", "shared"].map((id) => fired.lib.scenes.find((s) => s.id === id)),
);
check("round trip: stock and modules untouched", [rt.lib.stock, rt.lib.modules], [fired.lib.stock, fired.lib.modules]);
check(
  "round trip: plan",
  rt.items.map((i) => `${i.section}:${i.name}:${i.action}`),
  [
    "stock:Red shell:skip",
    "stock:Gold cake:skip",
    "modules:Ch 0 36M Rack:skip",
    "scenes:Xmas open:add",
    "scenes:Xmas finale:add",
    "scenes:Shared intro:skip",
    "shows:Christmas:add",
  ],
);
check("round trip: valid", validateLibrary(rt.lib).errors, []);
// again: everything is already here
const twiceIn = applyExportFile(rt.lib, xfile);
check("import again: nothing to do", [twiceIn.keys, twiceIn.items.every((i) => i.action === "skip")], [[], true]);

// into an empty library: everything new, counts from the file
const fresh = applyExportFile(parseLibrary({ v: 1 }), xfile);
check("into empty: valid", fresh.errors, []);
check(
  "into empty: stock with its counts",
  fresh.lib.stock!.map((s) => [s.id, s.qty, s.fired]),
  [
    ["shell", 4, 36],
    ["cake", 2, 1],
  ],
);
check("into empty: show archived", fresh.lib.shows[0].archived, true);

// ---------------------------------------------------------------- conflicts

const changed = clone(rt.lib);
changed.shows.find((s) => s.id === "xmas")!.name = "Christmas";
changed.shows.find((s) => s.id === "xmas")!.scene_ids = ["x-open"];
changed.scenes.find((s) => s.id === "x-fin")!.events = [];
changed.stock![1] = { ...changed.stock![1], duration_s: 30, qty: 9, fired: 4 };
changed.modules![0] = { channel: 0, type: "18M", name: "Rack" };
const c = applyExportFile(changed, xfile);
check("conflict: no errors", c.errors, []);
const act = Object.fromEntries(c.items.map((i) => [`${i.section}:${i.name}`, i.action]));
check("conflict: actions", act, {
  "stock:Red shell": "skip",
  "stock:Gold cake": "keep",
  "modules:Ch 0 36M Rack": "keep",
  "scenes:Xmas open": "skip",
  "scenes:Xmas finale": "copy",
  "scenes:Shared intro": "skip",
  "shows:Christmas": "copy",
});
const copyShow = c.lib.shows.find((s) => s.name === "Christmas (imported)")!;
const copyScene = c.lib.scenes.find((s) => s.name === "Xmas finale (imported)")!;
check("conflict: copies have new ids", [copyShow.id !== "xmas", copyScene.id !== "x-fin"], [true, true]);
check("conflict: the copy show uses the copy scene", copyShow.scene_ids, ["x-open", copyScene.id, "shared"]);
check(
  "conflict: originals untouched",
  [c.lib.shows.find((s) => s.id === "xmas"), c.lib.scenes.find((s) => s.id === "x-fin")],
  [changed.shows.find((s) => s.id === "xmas"), changed.scenes.find((s) => s.id === "x-fin")],
);
check("conflict: stock kept", c.lib.stock![1], changed.stock![1]);
check("conflict: module kept", c.lib.modules![0], changed.modules![0]);
// Replace picked for each
const r = applyExportFile(changed, xfile, new Set(["shows:xmas", "scenes:x-fin", "stock:cake", "modules:0"]));
check("replace: no errors", r.errors, []);
check(
  "replace: show replaced in place",
  r.lib.shows.find((s) => s.id === "xmas"),
  fired.lib.shows[0],
);
check(
  "replace: scene replaced",
  r.lib.scenes.find((s) => s.id === "x-fin"),
  fired.lib.scenes.find((s) => s.id === "x-fin"),
);
check("replace: stock definition, your counts", r.lib.stock![1], { ...fired.lib.stock![1], qty: 9, fired: 4 });
check("replace: module", r.lib.modules![0], fired.lib.modules![0]);
check("replace: no copies", r.lib.shows.length + r.lib.scenes.length, changed.shows.length + changed.scenes.length);
// same name, other id, different content: a copy keeps its id, gets the suffix
const named = clone(deleted);
named.shows.push({ id: "other", name: "christmas", scene_ids: [] });
const n = applyExportFile(named, xfile);
check(
  "same name: copy keeps its free id",
  n.lib.shows.map((s) => `${s.id}:${s.name}`),
  ["nye:New Year", "other:christmas", "xmas:Christmas (imported)"],
);
// a module that overlaps another one's channels is kept out
const overlap = clone(deleted);
overlap.modules = [{ channel: 1, type: "18M", name: "In the way" }, ...overlap.modules!.slice(1)];
const o = applyExportFile(overlap, xfile);
check("module overlap: kept", [o.items.find((i) => i.section === "modules")!.action, o.lib.modules!.map((m) => m.channel)], ["keep", [1, 2, 5]]);
const o2 = applyExportFile(overlap, xfile, new Set(["modules:0"]));
check(
  "module overlap: replace",
  o2.lib.modules!.map((m) => `${m.channel}${m.type}`),
  ["036M", "218M", "518M"],
);

// ---------------------------------------------------------------- whole library

const ldoc = exportLibrary(fired.lib, META);
check("library export: header", [ldoc.cobra_export, ldoc.kind], [1, "library"]);
const lread = readExport(exportText(ldoc));
if (lread.ok !== true) throw new Error("library export not read back");
check("library export: archived and fired survive", stableStringify(lread.file.lib), stableStringify(fired.lib));
check("library import onto itself: nothing", applyExportFile(fired.lib, lread.file).keys, []);
const whole = replaceWholeLibrary(base, lread.file);
check("replace whole: the file's library", stableStringify(whole.lib), stableStringify(fired.lib));
check(
  "replace whole: no header fields",
  ["cobra_export", "kind", "exported"].filter((k) => k in whole.lib),
  [],
);
const merged = applyExportFile(parseLibrary({ v: 1 }), lread.file);
check("library into empty: equal", stableStringify(merged.lib), stableStringify(fired.lib));

// ---------------------------------------------------------------- size limit

const tight = applyExportFile(deleted, xfile, new Set(), libraryBytes(deleted) + 10);
check("size: refused when it will not fit", tight.errors.length === 1 && /the bridge holds at most/.test(tight.errors[0]), true);
check("size: fits", applyExportFile(deleted, xfile, new Set(), 126976).errors, []);

console.log(`verify-export: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
