/**
 * Unit checks for the library: CSV generation (byte for byte against
 * examples/cobra.csv), scene and show checks, rebase on conflict, and the
 * sync engine against a fake bridge. Run with:  npm test
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { revFromEtag, driveStateFrom, PutResult } from "../src/api/library";
import { TransportError } from "../src/api/transport";
import { cueNote, eventsOnEmptyCues, parseTimeInput, sceneIssues, showCheck, textProblem, unusedInventory } from "../src/library/checks";
import { packingList, packingText, rowAmount, rowShort } from "../src/library/packing";
import { csvTime, sceneHeader, scenesCsv, showCsv } from "../src/library/csv";
import { LibraryEngine } from "../src/library/engine";
import type { BridgeStatus } from "../src/api/status";
import type { Script } from "../src/api/scripts";
import type { ModuleMsg } from "../src/api/types";
import { channelInfos, plannedFromLive } from "../src/library/channels";
import { calibreText, lengthText, lengthValue, M_PER_FT, parseLength } from "../src/lib/units";
import { validateLibrary } from "../src/library/validate";
import {
  cuePosition,
  movePosition,
  pickVariant,
  positionUses,
  removePosition,
  setModulePosition,
  stockUsage,
} from "../src/library/model";
import { applyView, cueName, cueQty, editShow, setCueQty, isCompound, emptyLibrary, Library, moduleAt, moduleOverlaps, newShow, parseLibrary, plannedModules, removedChannels, removeModule, removeScene, removeStockItem, Scene, setModule, setScene, setShow, showView, sortedEvents, stockUsageByShow, leftText, overText } from "../src/library/model";
import { compareWithRemote, matchingShow, remoteHolds, remoteHoldsText } from "../src/library/remoteCheck";
import { describeKey, differingKeys, invKey, mergeStored, mposKey, posKey, posOrderKey, rebase, resolve, sceneKey, showKey, showModsKey, stableStringify } from "../src/library/sync";
import { emptyStored, StoredLibrary } from "../src/storage/library";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) pass++;
  else {
    fail++;
    console.log(`FAIL ${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
  }
}

// ---------------------------------------------------------------- CSV

const bridgeTest: Scene = {
  id: "bt",
  name: "BridgeTest",
  trigger_channel: 0,
  trigger_button: 1,
  return_channel: 0,
  events: [
    { t: 100, channel: 0, cue: 1, note: "test A1" },
    { t: 200, channel: 0, cue: 2, note: "test A2" },
    { t: 350, channel: 1, cue: 1, note: "test B1" },
    { t: 500, channel: 2, cue: 1, note: "test 18M 1" },
    { t: 500, channel: 2, cue: 18, note: "test 18M 18" },
  ],
};
const example = readFileSync(join(__dirname, "..", "..", "examples", "cobra.csv"), "latin1");
check("csv: BridgeTest is examples/cobra.csv byte for byte", scenesCsv([bridgeTest], emptyLibrary()), example);
{
  // same scene, events out of order and the descriptions from the inventory
  const lib: Library = {
    ...emptyLibrary(),
    inventory: [
      { id: "i1", channel: 0, cue: 1, name: "test A1" },
      { id: "i2", channel: 2, cue: 1, name: "test 18M 1" },
    ],
  };
  const shuffled: Scene = {
    ...bridgeTest,
    events: [bridgeTest.events[3], { t: 100, channel: 0, cue: 1 }, bridgeTest.events[1], bridgeTest.events[2], { ...bridgeTest.events[4] }].map(
      (e, i) => (i === 0 ? { t: e.t, channel: e.channel, cue: e.cue } : e),
    ),
  };
  check("csv: sorted, inventory names as descriptions", scenesCsv([shuffled], lib), example);
}
check("csv: time 0", csvTime(0), "00:00:00.00");
check("csv: time 1 h 2 min 3.45 s", csvTime(372345), "01:02:03.45");
check("csv: header with optional channels absent", sceneHeader({ id: "x", name: "A", trigger_button: "STEP", events: [] }), "0,STEP,,0,,A");
check(
  "csv: empty description",
  scenesCsv([{ id: "x", name: "N", trigger_button: 2, events: [{ t: 5, channel: 3, cue: 4 }] }], emptyLibrary()),
  "0,2,,0,,N\r\n00:00:00.05,3,4,\r\nend\r\n",
);
check(
  "csv: stable sort for equal times",
  sortedEvents([
    { t: 5, channel: 0, cue: 2 },
    { t: 1, channel: 0, cue: 9 },
    { t: 5, channel: 0, cue: 1 },
  ]).map((e) => e.cue),
  [9, 2, 1],
);
{
  const lib: Library = {
    ...emptyLibrary(),
    scenes: [bridgeTest, { ...bridgeTest, id: "b2", name: "Second", trigger_button: 2, events: [{ t: 0, channel: 5, cue: 3, note: "x" }] }],
    shows: [{ id: "sh", name: "Show", scene_ids: ["b2", "missing", "bt"] }],
  };
  const csv = showCsv(lib, lib.shows[0]);
  check("csv: show order, missing skipped, one end", csv.split("\r\n").slice(0, 3), ["0,2,,0,,Second", "00:00:00.00,5,3,x", "0,1,,0,,BridgeTest"]);
  check("csv: one end at the end", csv.endsWith("test 18M 18\r\nend\r\n") && csv.split("end\r\n").length === 2, true);
}

// ---------------------------------------------------------------- checks

check("text: comma", textProblem("a,b") !== null, true);
check("text: quote", textProblem('a"b') !== null, true);
check("text: newline", textProblem("a\nb") !== null, true);
check("text: fine", textProblem("Red peony 3.5 s"), null);
check("time: seconds", parseTimeInput("12"), 1200);
check("time: decimals", parseTimeInput("12.5"), 1250);
check("time: m:ss.cc", parseTimeInput("1:02.25"), 6225);
check("time: h:mm:ss", parseTimeInput("1:00:00"), 360000);
check("time: file form", parseTimeInput("00:00:01.00"), 100);
check("time: bad", [parseTimeInput("x"), parseTimeInput("1.234"), parseTimeInput(""), parseTimeInput("-1")], [null, null, null, null]);
{
  const lib: Library = { ...emptyLibrary(), inventory: [{ id: "i", channel: 0, cue: 1, name: "Peony" }] };
  const s: Scene = {
    id: "s",
    name: "S",
    trigger_button: 1,
    events: [
      { t: 100, channel: 0, cue: 1 },
      { t: 50, channel: 0, cue: 2 },
      { t: 200, channel: 0, cue: 1 },
      { t: 300, channel: 0, cue: 19, note: "a,b" },
    ],
  };
  const iss = sceneIssues(s, lib);
  check("scene: duplicate cue", [...iss.duplicate], [0, 2]);
  check("scene: not in inventory", [...iss.notInInventory], [1, 3]);
  check("scene: out of order", [...iss.outOfOrder], [1]);
  check("scene: invalid cue and note", [...iss.invalid], [3]);
  check("scene: bad name", sceneIssues({ ...s, name: "a,b" }, lib).fields.length, 1);
  check("unused inventory", unusedInventory({ ...lib, scenes: [] }).length, 1);
  check("events on empty cues", eventsOnEmptyCues({ ...lib, scenes: [s] }).map((x) => x.index), [1, 3]);
}
{
  const a: Scene = { id: "a", name: "A", trigger_channel: 0, trigger_button: 1, events: [{ t: 0, channel: 0, cue: 1 }] };
  const b: Scene = { ...a, id: "b", name: "B" };
  const c: Scene = { ...a, id: "c", name: "C", trigger_channel: 1 };
  const lib: Library = { ...emptyLibrary(), scenes: [a, b, c] };
  check("show: shared trigger blocks", showCheck(lib, { id: "s", name: "S", scene_ids: ["a", "b"] }).blockers.length, 1);
  check("show: other channel is fine", showCheck(lib, { id: "s", name: "S", scene_ids: ["a", "c"] }).blockers, []);
  check("show: empty blocks", showCheck(lib, { id: "s", name: "S", scene_ids: [] }).blockers.length, 1);
  const many: Scene[] = Array.from({ length: 101 }, (_, i) => ({ ...a, id: `m${i}`, trigger_channel: i }));
  check(
    "show: over 100 blocks",
    showCheck({ ...lib, scenes: many }, { id: "s", name: "S", scene_ids: many.map((m) => m.id) }).blockers.some((x) => x.includes("100")),
    true,
  );
  check("show: missing scene warns", showCheck(lib, { id: "s", name: "S", scene_ids: ["a", "gone"] }).warnings.length, 2);
  const r = removeScene({ ...lib, shows: [{ id: "s", name: "S", scene_ids: ["a", "b"] }] }, "a");
  check("remove scene: out of shows too", [r.lib.shows[0].scene_ids, r.showsChanged], [["b"], ["s"]]);
}

// ---------------------------------------------------------------- parse / rebase

{
  const raw = { v: 1, extra: { x: 1 }, inventory: [{ id: "i", channel: 0, cue: 1, name: "P", color: "red" }, 5], scenes: [{ id: "s", name: "S", trigger_button: 1 }], shows: [] };
  const lib = parseLibrary(raw);
  const inv0 = lib.shows[0]?.inventory ?? [];
  check("parse: unknown fields kept (old inventory moved into a default show)", [lib.extra, inv0[0]?.color], [{ x: 1 }, "red"]);
  check("parse: non-objects dropped, events defaulted", [inv0.length, lib.scenes[0].events, lib.inventory], [1, [], []]);
  check("parse: default show", [lib.shows[0].id, lib.shows[0].name, lib.shows[0].scene_ids], ["main", "Main show", []]);
  check("parse: junk", parseLibrary("nope"), emptyLibrary());
  check("stable stringify ignores key order", stableStringify({ b: 1, a: [1, { d: 1, c: 2 }] }), stableStringify({ a: [1, { c: 2, d: 1 }], b: 1 }));
}
{
  const s1: Scene = { id: "s1", name: "One", trigger_button: 1, events: [] };
  const s2: Scene = { id: "s2", name: "Two", trigger_button: 2, events: [] };
  const base: Library = { ...emptyLibrary(), scenes: [s1, s2] };
  const local = setScene(base, { ...s1, name: "One local" });
  const remote = { ...setScene(base, { ...s2, name: "Two remote" }), extra: "kept" };
  const r = rebase(base, local, remote, [sceneKey("s1")]);
  check("rebase: other item changed remotely, no conflict", r.conflicts, []);
  check("rebase: both changes kept", r.merged.scenes.map((s) => s.name), ["One local", "Two remote"]);
  check("rebase: remote extras kept", r.merged.extra, "kept");
  const remote2 = setScene(base, { ...s1, name: "One remote" });
  const r2 = rebase(base, local, remote2, [sceneKey("s1")]);
  check("rebase: same item changed both sides is a conflict", r2.conflicts, ["scene:s1"]);
  check("resolve mine", resolve(r2.merged, local, r2.conflicts, "mine").scenes[0].name, "One local");
  check("resolve theirs", resolve(r2.merged, local, r2.conflicts, "theirs").scenes[0].name, "One remote");
  const deleted = { ...base, scenes: [s2] };
  const r3 = rebase(base, deleted, remote, [sceneKey("s1")]);
  check("rebase: local delete applied", r3.merged.scenes.map((s) => s.id), ["s2"]);
  const r4 = rebase(base, local, { ...base, scenes: [s2] }, [sceneKey("s1")]);
  check("rebase: edited here, deleted there is a conflict", r4.conflicts, ["scene:s1"]);
}

// ---------------------------------------------------------------- cue maps per show

{
  // migration: the old global cue map goes into every show; old files load
  const old = {
    v: 1,
    inventory: [{ id: "i1", channel: 0, cue: 1, name: "Cake", position_id: "p1" }],
    positions: [{ id: "p1", name: "Left", x_m: -10 }],
    modules: [{ channel: 0, type: "18M", position_id: "p1" }],
    stock: [{ id: "st1", name: "Cake", qty: 2 }],
    scenes: [],
    shows: [
      { id: "a", name: "A", scene_ids: [] },
      { id: "b", name: "B", scene_ids: [] },
    ],
  };
  const lib = parseLibrary(old);
  check("migrate: each show gets the cue map", lib.shows.map((x) => [x.inventory?.length, x.positions?.length, x.module_positions]), [
    [1, 1, [{ channel: 0, position_id: "p1" }]],
    [1, 1, [{ channel: 0, position_id: "p1" }]],
  ]);
  check("migrate: legacy fields emptied", [lib.inventory, "positions" in lib, lib.modules?.[0].position_id, lib.stock?.[0]], [[], false, undefined, { id: "st1", name: "Cake", qty: 2 }]);
  check("migrate: idempotent", parseLibrary(JSON.parse(JSON.stringify(lib))), lib);
  check("migrate: copies are separate", lib.shows[0].inventory === lib.shows[1].inventory, false);

  // a view and back
  const v = showView(lib, "a");
  check("view: show's cue map", [v.inventory[0].id, v.positions?.[0].id, v.modules?.[0].position_id], ["i1", "p1", "p1"]);
  check("view: round trip is a no-op", applyView(lib, "a", v), lib);
  const edited = editShow(lib, "b", (x) => ({ ...x, inventory: [...x.inventory, { id: "i2", channel: 0, cue: 2, name: "Mine" }] }));
  check("editShow: only that show", edited.shows.map((x) => x.inventory?.length), [1, 2]);
  check("editShow keys", differingKeys(lib, edited), [invKey("b", "i2")]);
  const noShow = editShow(lib, null, (x) => ({ ...x, inventory: [{ id: "z", channel: 1, cue: 1, name: "Lost" }] }));
  check("editShow with no show keeps only shared parts", noShow, lib);
  const moved = editShow(lib, "a", (x) => ({ ...x, modules: x.modules?.map((m) => ({ ...m, position_id: undefined })).map((m) => { const c = { ...m }; delete c.position_id; return c; }) }));
  check("module position is per show", [moved.shows[0].module_positions ?? [], moved.shows[1].module_positions], [[], [{ channel: 0, position_id: "p1" }]]);
  check("module position key", differingKeys(lib, moved), [mposKey("a", 0)]);

  // each show's own modules: changing them in one show leaves the others and the library's list alone
  const racked: Library = { ...lib, shows: lib.shows.map((x) => ({ ...x, rack_modules: [{ rack_id: "r", channel: 0 }] })) };
  const without = editShow(racked, "a", (x) => removeModule(x, 0));
  const chans = (l: Library, id: string) => plannedModules(showView(l, id)).map((m) => m.channel);
  check("modules: removed in one show only", [chans(without, "a"), chans(without, "b"), without.modules, without.shows[1]], [[], [0], racked.modules, racked.shows[1]]);
  check("modules: removed one leaves its position and rack", [without.shows[0].module_positions, without.shows[0].rack_modules], [[], []]);
  check("modules: position alone makes no own list", "modules" in moved.shows[0], false);
  const added = editShow(racked, "b", (x) => setModule(x, { channel: 3, type: "36M" }));
  check("modules: added in one show only", [chans(added, "a"), chans(added, "b"), added.shows[1].rack_modules?.length], [[0], [0, 3], 1]);
  check("modules: read back the same", parseLibrary(JSON.parse(JSON.stringify(added))), added);
  const both = rebase(racked, without, added, differingKeys(racked, without));
  check("modules: edits to two shows merge", [both.conflicts, chans(both.merged, "a"), chans(both.merged, "b")], [[], [], [0, 3]]);
  const clash = editShow(racked, "a", (x) => setModule(x, { channel: 5, type: "18M" }));
  const rm = rebase(racked, without, clash, differingKeys(racked, without));
  check("modules: same show on two devices conflicts", [rm.conflicts, chans(rm.merged, "a"), chans(resolve(rm.merged, without, rm.conflicts, "mine"), "a")], [[showModsKey("a")], [0, 5], []]);
  check("modules: conflict in words", describeKey(showModsKey("a"), without, clash), 'Modules in "A"');
  const back = rebase(without, racked, without, differingKeys(without, racked));
  check("modules: own list undone", ["modules" in back.merged.shows[0], chans(back.merged, "a")], [false, [0]]);
  check("modules: copied to a new show", newShow(without, "D", "a").modules, []);

  // new show: empty or a copy
  const fresh = newShow(lib, "C");
  check("new show empty", [fresh.inventory, fresh.positions, fresh.scene_ids], [undefined, undefined, []]);
  const copy = newShow(lib, "C", "a");
  check("new show copies the cue map", [copy.inventory?.[0].name, copy.positions?.[0].name, copy.module_positions?.length, copy.inventory === lib.shows[0].inventory], ["Cake", "Left", 1, false]);

  // stock per show: owned 2; A uses 1, B uses 3
  const busy = editShow(lib, "b", (x) => ({
    ...x,
    inventory: [
      { ...x.inventory[0], stock_id: "st1" },
      { id: "i3", channel: 0, cue: 3, name: "Cake", stock_id: "st1" },
      { id: "i4", channel: 0, cue: 4, name: "Cake", stock_id: "st1" },
    ],
  }));
  const busy2 = editShow(busy, "a", (x) => ({ ...x, inventory: [{ ...x.inventory[0], stock_id: "st1" }] }));
  const u = stockUsageByShow(busy2)[0];
  check("stock by show: left is owned minus every show together", [u.shows.map((x) => [x.show.id, x.used]), u.used, u.left, leftText(u), overText(u)], [[["a", 1], ["b", 3]], 4, -2, "over by 2", "over by 2: A 1 + B 3, you own 2"]);
  const gone = removeStockItem(busy2, "st1");
  check("remove stock unlinks in every show", [gone.cuesChanged.length, gone.lib.shows.flatMap((x) => x.inventory ?? []).some((i) => i.stock_id)], [4, false]);

  // rebase with per-show keys: same cue id in two shows are different items
  const mine = editShow(lib, "a", (x) => ({ ...x, inventory: [{ ...x.inventory[0], name: "Mine A" }] }));
  const theirs = editShow(lib, "b", (x) => ({ ...x, inventory: [{ ...x.inventory[0], name: "Theirs B" }] }));
  const rb = rebase(lib, mine, theirs, differingKeys(lib, mine));
  check("rebase: per-show cue edits merge", [rb.conflicts, rb.merged.shows.map((x) => x.inventory?.[0].name)], [[], ["Mine A", "Theirs B"]]);
  const theirsA = editShow(lib, "a", (x) => ({ ...x, inventory: [{ ...x.inventory[0], name: "Theirs A" }] }));
  const rb2 = rebase(lib, mine, theirsA, differingKeys(lib, mine));
  check("rebase: same cue in the same show conflicts", rb2.conflicts, [invKey("a", "i1")]);
  check("describe a per-show key", describeKey(invKey("a", "i1"), mine, theirsA).includes('"A"'), true);

  // show edits do not touch its cue map, and the reverse
  const renamed = setShow(lib, { ...lib.shows[0], name: "A2" });
  const rb3 = rebase(lib, renamed, mine, [showKey("a")]);
  check("rebase: show rename keeps the other side's cue edit", [rb3.conflicts, rb3.merged.shows[0].name, rb3.merged.shows[0].inventory?.[0].name], [[], "A2", "Mine A"]);

  // position order syncs as its own key
  const two = editShow(lib, "a", (x) => ({ ...x, positions: [...(x.positions ?? []), { id: "p2", name: "Right", x_m: 10 }] }));
  const swapped = editShow(two, "a", (x) => movePosition(x, "p2", -1));
  check("position order key", differingKeys(two, swapped), [posOrderKey("a")]);
  const otherSide = editShow(two, "b", (x) => ({ ...x, inventory: [] }));
  const rb4 = rebase(two, swapped, otherSide, differingKeys(two, swapped));
  check("rebase: reorder kept", [rb4.conflicts, rb4.merged.shows[0].positions?.map((p) => p.id), rb4.merged.shows[1].inventory], [[], ["p2", "p1"], []]);
  check("pos key", differingKeys(lib, two), [posOrderKey("a"), posKey("a", "p2")]);

  // validation: per-show messages; events checked against each holding show
  const sc: Scene = { id: "s", name: "S", trigger_button: 1, events: [{ t: 0, channel: 0, cue: 9 }] };
  const vlib = { ...lib, scenes: [sc], shows: [{ ...lib.shows[0], scene_ids: ["s"] }, lib.shows[1]] };
  const vr = validateLibrary(JSON.parse(JSON.stringify(vlib)));
  check("validate: event not in the holding show's cue map", vr.warnings.some((w) => w.includes("cue map") && w.includes('"A"')), true);
  check("validate: migrated library has no errors", vr.errors, []);
}

// ---------------------------------------------------------------- sections and compounds

{
  const sections = { id: "dw", name: "Dream Weaver 84 Shot", shots: 84, segments: [{ shots: 30 }, { shots: 30 }, { shots: 24 }] };
  check("sections: one cake is not a compound", isCompound(sections), false);
  check("compound by flag", isCompound({ ...sections, compound: true }), true);
  check("compound by name, no segments", [isCompound({ name: "Compound Cake 200s" }), isCompound({ name: "Compounding" })], [true, false]);
  const bad = validateLibrary({ v: 1, stock: [{ id: "x", name: "X", compound: "yes" }], inventory: [], scenes: [], shows: [] });
  check("compound must be true or false", bad.errors.some((e) => e.includes("compound")), true);
}

// ---------------------------------------------------------------- api helpers

check("etag", [revFromEtag('"12"'), revFromEtag('W/"3"'), revFromEtag(null)], [12, 3, null]);
check(
  "drive state",
  driveStateFrom('{"t":"drive","mode":"normal","armed":true,"csv":{"bytes":158}}\n{"t":"drive_last","file_read":true,"exit":"host_gone","mounts":1}\n'),
  { mode: "normal", armed: true, csvBytes: 158, session: { live: false, fileRead: true, exit: "host_gone", enumerated: true } },
);

// ---------------------------------------------------------------- engine against a fake bridge

class FakeBridge {
  doc: Library = emptyLibrary();
  rev = 0;
  up = true;
  puts = 0;
  device: string | null = null;
  private gate() {
    if (!this.up) throw new TransportError("Cannot reach fake", "unreachable");
  }
  async get() {
    this.gate();
    return { lib: parseLibrary(JSON.parse(JSON.stringify(this.doc))), rev: this.rev };
  }
  async info() {
    this.gate();
    return { rev: this.rev, bytes: null, maxBytes: null, device: this.device };
  }
  async put(lib: Library, rev: number): Promise<PutResult> {
    this.gate();
    this.puts++;
    if (rev !== this.rev) return { kind: "conflict", rev: this.rev };
    this.doc = JSON.parse(JSON.stringify(lib));
    this.rev++;
    return { kind: "ok", rev: this.rev };
  }
  /** Another writer (the assistant on the Mac). */
  write(fn: (l: Library) => Library) {
    this.doc = fn(this.doc);
    this.rev++;
  }
}

async function engineChecks() {
  let clock = 1_000_000;
  const now = () => clock;
  const fake = new FakeBridge();
  let stored: StoredLibrary = emptyStored();
  const e = new LibraryEngine(fake, (s) => (stored = s), now);
  e.load(emptyStored(), fake);

  // offline: edits stay local and pending
  fake.up = false;
  const sA: Scene = { id: "a", name: "A", trigger_button: 1, events: [] };
  e.mutate([sceneKey("a")], (l) => setScene(l, sA));
  await e.sync();
  check("engine: offline edit kept", [e.state.local.scenes.length, e.state.touched, e.state.reach], [1, ["scene:a"], "unreachable"]);
  check("engine: stored on the device", stored.local.scenes[0]?.name, "A");

  // the store had something already (never synced): rebased onto it
  fake.up = true;
  fake.write((l) => ({ ...l, scenes: [{ id: "m", name: "From Mac", trigger_button: 2, events: [] }], future: 1 }));
  clock += 10000;
  await e.sync();
  check("engine: first sync merges", [fake.doc.scenes.map((s) => s.id), e.state.touched, fake.doc.future], [["m", "a"], [], 1]);

  // remote change, nothing pending: picked up
  fake.write((l) => setScene(l, { id: "m", name: "Mac 2", trigger_button: 2, events: [] }));
  await e.sync();
  check("engine: pull", e.state.local.scenes.find((s) => s.id === "m")?.name, "Mac 2");

  // 409, other item: rebased and saved at once
  e.mutate([sceneKey("a")], (l) => setScene(l, { ...sA, name: "A2" }));
  fake.write((l) => setScene(l, { id: "m", name: "Mac 3", trigger_button: 2, events: [] }));
  await e.sync();
  check("engine: 409 auto-rebase", [fake.doc.scenes.map((s) => s.name), e.state.touched, e.state.conflict], [["Mac 3", "A2"], [], null]);

  // 409, same item: conflict, then choose
  e.mutate([sceneKey("a")], (l) => setScene(l, { ...sA, name: "Mine" }));
  fake.write((l) => setScene(l, { ...sA, name: "Theirs" }));
  await e.sync();
  check("engine: conflict found", e.state.conflict?.keys, ["scene:a"]);
  e.resolveConflict("mine");
  await new Promise((r) => setTimeout(r, 0));
  await e.sync();
  check("engine: keep mine saved", [fake.doc.scenes.find((s) => s.id === "a")?.name, e.state.touched], ["Mine", []]);

  e.mutate([sceneKey("a")], (l) => setScene(l, { ...sA, name: "Mine again" }));
  fake.write((l) => setScene(l, { ...sA, name: "Newer" }));
  await e.sync();
  e.resolveConflict("theirs");
  await new Promise((r) => setTimeout(r, 0));
  check("engine: take theirs", [e.state.local.scenes.find((s) => s.id === "a")?.name, e.state.touched], ["Newer", []]);

  // inventory unknown fields survive a rewrite by the app
  fake.write((l) => ({ ...l, shows: [{ id: "m", name: "M", scene_ids: [], inventory: [{ id: "i", channel: 0, cue: 1, name: "P", supplier: "x" }] }] }));
  await e.sync();
  e.mutate([], (l) => editShow(l, "m", (v) => ({ ...v, inventory: v.inventory.map((i) => ({ ...i, wired: true })) })));
  check("engine: per-show key touched", e.state.touched, [invKey("m", "i")]);
  clock += 1000;
  await e.sync();
  check("engine: unknown fields preserved", fake.doc.shows[0].inventory?.[0], { id: "i", channel: 0, cue: 1, name: "P", supplier: "x", wired: true });
}

// ---------------------------------------------------------------- modules (one entry per physical module)

{
  const lib: Library = { ...emptyLibrary(), modules: [{ channel: 0, type: "36M", name: "Rack" }, { channel: 2, type: "18M" }] };
  const infos = channelInfos(lib, null);
  check("36M covers N and N+1", infos.map((i) => [i.channel, i.label]), [
    [0, "36M Rack bank A"],
    [1, "36M Rack bank B"],
    [2, "18M"],
  ]);
  check("moduleAt bank B", [moduleAt(lib, 1)?.module.channel, moduleAt(lib, 1)?.bank], [0, "B"]);
  check("overlap: 18M on a 36M's bank B", moduleOverlaps(lib, { channel: 1, type: "18M" }).map((m) => m.channel), [0]);
  check("overlap: 36M onto an 18M", moduleOverlaps(lib, { channel: 1, type: "36M" }).map((m) => m.channel), [0, 2]);
  check("no overlap", moduleOverlaps(lib, { channel: 3, type: "36M" }), []);

  // an older document with a 36M as two entries reads as one
  const old: Library = {
    ...emptyLibrary(),
    modules: [
      { channel: 4, type: "36M", name: "Left bank A" },
      { channel: 5, type: "36M", name: "Left bank B" },
    ],
  };
  check("legacy pair read as one", plannedModules(old), [{ channel: 4, type: "36M", name: "Left" }]);
  check("legacy pair labels", channelInfos(old, null).map((i) => i.label), ["36M Left bank A", "36M Left bank B"]);
  check("legacy pair removed together", [removedChannels(old, 4), removeModule(old, 4).modules], [[4, 5], []]);

  // live: the two records of a 36M (ids 0 and 1, banks A and B) are one module
  const mod = (id: number, type: string, bank: string | null, channel: number): ModuleMsg => ({
    t: "module", id, type, bank, channel, batt: [9, 9], signal_dbm: null, igniter: null, volts: null, key: "TEST", armed: false, cont: [], heard_ms: 0, stale: false,
  });
  const status = { remote: {}, modules: [mod(0, "36M", "A", 0), mod(1, "36M", "B", 1), mod(2, "18M", null, 2)] } as unknown as BridgeStatus;
  check("from live: 36M is one entry", plannedFromLive(emptyLibrary(), status), [{ channel: 0, type: "36M" }, { channel: 2, type: "18M" }]);
  check("from live: skips planned", plannedFromLive(lib, status), []);
  check("from live: only bank B seen", plannedFromLive(emptyLibrary(), { remote: {}, modules: [mod(7, "36M", "B", 9)] } as unknown as BridgeStatus), [{ channel: 8, type: "36M" }]);
}

// ---------------------------------------------------------------- check the remote after a send

{
  const sc = (name: string, button: number, events: [number, number, number][]): Scene => ({
    id: name, name, trigger_channel: 0, trigger_button: button, return_channel: 0, events: events.map(([t, channel, cue]) => ({ t, channel, cue })),
  });
  const rs = (id: number, name: string, events: number, length: number, button: number): Script => ({
    t: "script", id, name, events, length, extra: { trigger_channel: 0, button }, timeline: [],
  });
  const a = sc("Opener", 1, [[100, 0, 1], [200, 0, 2]]);
  const b = sc("Finale", 2, [[0, 2, 1]]);
  check("remote match", compareWithRemote([a, b], [rs(0, "Opener", 2, 200, 1), rs(1, "Finale", 1, 0, 2)]), { match: true, diffs: [] });
  const old = compareWithRemote([a, b], [rs(0, "Opener", 3, 450, 1), rs(1, "Finale", 1, 0, 2)]);
  check("same name, older script", old.match, false);
  check("says what differs", old.diffs, [
    'Scene 1 "Opener": 3 events on the remote, 2 in the show.',
    'Scene 1 "Opener": 00:04.50 long on the remote, 00:02.00 in the show.',
  ]);
  check("count differs", compareWithRemote([a, b], [rs(0, "Opener", 2, 200, 1)]).diffs[0], "The remote has 1 script; this show has 2 scenes.");
  check("trigger differs", compareWithRemote([a], [rs(0, "Opener", 2, 200, 5)]).diffs, ['Scene 1 "Opener": Button 5 on the remote, Button 1 in the show.']);
  const withTimeline: Script = {
    ...rs(0, "Opener", 2, 200, 1),
    timeline: [
      { t: "event", script: 0, index: 0, time: 100, step: false, channel: 0, cues: [1], row: 2, description: null },
      { t: "event", script: 0, index: 1, time: 200, step: false, channel: 0, cues: [3], row: 3, description: null },
    ],
  };
  check("event differs", compareWithRemote([a], [withTimeline]).diffs, ['Scene 1 "Opener", event 2: 00:02.00 ch 0 cue 3 on the remote, 00:02.00 ch 0 cue 2 in the show.']);

  // Wire up: what each cue says.
  check("wire: unknown continuity says nothing", cueNote(true, true, null), null);
  check("wire: not wired, no continuity is quiet", cueNote(true, false, false), { text: "Not wired", tone: "quiet" });
  check("wire: wired, no continuity is the problem", cueNote(true, true, false), { text: "Wired, but no continuity", tone: "danger" });
  check("wire: wired with continuity is fine", cueNote(true, true, true), null);
  check("wire: continuity on an empty cue", cueNote(false, false, true), { text: "Continuity, but nothing planned here", tone: "warning" });
  check("wire: empty and open is fine", cueNote(false, false, false), null);

  // At a glance, on the show page and the Scripts list.
  const exact = [rs(0, "Opener", 2, 200, 1), rs(1, "Finale", 1, 0, 2)];
  check("holds: match", remoteHolds([a, b], exact), { kind: "match" });
  check("holds: match text", remoteHoldsText(remoteHolds([a, b], exact)), "On the remote");
  const older = remoteHolds([a, b], [rs(0, "Opener", 3, 450, 1), rs(1, "Finale", 1, 0, 2)]);
  check("holds: one scene differs", older, { kind: "differs", scenes: 1, extra: 0 });
  check("holds: differs text", remoteHoldsText(older), "Remote has a different version (1 scene differs)");
  check("holds: a scene missing counts", remoteHolds([a, b], [rs(0, "Opener", 2, 200, 1)]), { kind: "differs", scenes: 1, extra: 0 });
  const extra = remoteHolds([a], exact);
  check("holds: extra scripts", extra, { kind: "differs", scenes: 0, extra: 1 });
  check("holds: extra text", remoteHoldsText(extra), "Remote has a different version (1 more script on the remote)");
  check("holds: two differ", remoteHoldsText(remoteHolds([a, b], [rs(0, "Opener", 1, 200, 1), rs(1, "Finale", 3, 0, 2)])), "Remote has a different version (2 scenes differ)");
  check("holds: absent", remoteHolds([a, b], [rs(0, "Other", 2, 200, 1)]), { kind: "absent" });
  check("holds: absent text", remoteHoldsText({ kind: "absent" }), "Not on the remote");
  check("holds: empty remote", remoteHolds([a], []), { kind: "absent" });
  const shows = [
    { name: "Empty", scenes: [] as Scene[] },
    { name: "Just opener", scenes: [a] },
    { name: "Both", scenes: [a, b] },
  ];
  check("matching show", matchingShow(shows, exact)?.name, "Both");
  check("no matching show", matchingShow(shows, [rs(0, "Other", 2, 200, 1)]), null);
  check("an empty show never matches", matchingShow(shows, []), null);
}

// ---------------------------------------------------------------- device id: migration and a wiped store

async function deviceChecks() {
  const sc = (id: string, name: string): Scene => ({ id, name, trigger_button: 1, events: [] });
  const withScenes = (...xs: Scene[]): Library => ({ ...emptyLibrary(), scenes: xs });
  {
    // pure migration
    const addr: StoredLibrary = { local: withScenes(sc("a", "A edited"), sc("n", "New")), base: withScenes(sc("a", "A")), baseRev: 3, touched: [sceneKey("a"), sceneKey("n")], syncedAt: 1 };
    check("migrate: nothing at the device key: the address copy moves as it is", mergeStored(addr, null), addr);
    check("migrate: blank device copy", mergeStored(addr, emptyStored()), addr);
    const dev: StoredLibrary = { local: withScenes(sc("a", "A"), sc("b", "B mine")), base: withScenes(sc("a", "A"), sc("b", "B")), baseRev: 5, touched: [sceneKey("b")], syncedAt: 2 };
    const m = mergeStored(addr, dev);
    check("migrate: both edited: address edits put onto the device copy, all pending", [m.local.scenes.map((x) => x.name), m.touched, m.baseRev], [["A edited", "B mine", "New"], ["scene:b", "scene:a", "scene:n"], 5]);
    const clean = { ...addr, local: addr.base, touched: [] };
    check("migrate: no edits here, device copy kept", mergeStored(clean, dev), dev);
    check("migrate: no edits anywhere, newer rev wins", mergeStored({ ...clean, baseRev: 9 }, { ...dev, local: dev.base, touched: [] }).baseRev, 9);
  }
  {
    // engine: device id seen on the first sync of an address-keyed copy, with unsaved edits
    const fake = new FakeBridge();
    fake.device = "0123456789ab";
    fake.write((l) => setScene(l, sc("a", "A")));
    let stored: StoredLibrary = emptyStored();
    const e = new LibraryEngine(fake, (s) => (stored = s), () => 0);
    const atDevice: StoredLibrary = { local: withScenes(sc("a", "A")), base: withScenes(sc("a", "A")), baseRev: 1, touched: [], syncedAt: 0 };
    const seen: [string, string | null][] = [];
    e.onDevice = async (device, previous) => {
      seen.push([device, previous.device]);
      e.adoptDevice(device, atDevice);
    };
    e.load(emptyStored(), fake);
    e.mutate([sceneKey("x")], (l) => setScene(l, sc("x", "Offline edit")));
    await e.sync();
    check("engine: device seen once, from an address copy", seen, [["0123456789ab", null]]);
    check("engine: edit survives the move and is saved", [e.state.device, e.state.touched, fake.doc.scenes.map((x) => x.name), stored.local.scenes.length], ["0123456789ab", [], ["A", "Offline edit"], 2]);
    await e.sync();
    check("engine: same device: no second move", seen.length, 1);
    // older firmware: no device, the copy stays address-keyed
    const old = new FakeBridge();
    const e2 = new LibraryEngine(old, () => undefined, () => 0);
    let called = false;
    e2.onDevice = async () => {
      called = true;
    };
    e2.load(emptyStored(), old);
    await e2.sync();
    check("engine: no device id: nothing moves", [called, e2.state.device], [false, null]);
  }
  {
    // engine: the bridge's store was wiped (rev went back)
    const fake = new FakeBridge();
    const e = new LibraryEngine(fake, () => undefined, () => 0);
    e.load(emptyStored(), fake);
    e.mutate([sceneKey("a")], (l) => setScene(l, sc("a", "A")));
    await e.sync();
    e.mutate([sceneKey("b")], (l) => setScene(l, sc("b", "B")));
    await e.sync();
    check("wipe: set up at rev 2", [fake.rev, e.state.baseRev], [2, 2]);
    fake.doc = emptyLibrary();
    fake.rev = 0;
    await e.sync();
    check("wipe: found, nothing overwritten", [e.state.wiped?.remoteRev, e.state.wiped?.localRev, e.state.local.scenes.length, fake.doc.scenes.length, fake.puts], [0, 2, 2, 0, 2]);
    e.tick();
    await e.sync();
    check("wipe: stays stopped until the person chooses", fake.puts, 2);
    e.resolveWiped("mine");
    await new Promise((r) => setTimeout(r, 0));
    await e.sync();
    check("wipe: mine puts this copy on the bridge", [e.state.wiped, fake.doc.scenes.map((x) => x.id), e.state.touched, fake.rev], [null, ["a", "b"], [], 1]);

    // wiped while this device has unsaved edits, then "use the bridge's"
    fake.doc = withScenes(sc("z", "Other"));
    fake.rev = 0;
    e.mutate([sceneKey("a")], (l) => setScene(l, sc("a", "A changed")));
    await e.sync();
    check("wipe: found on save (409 with a lower rev)", e.state.wiped?.remoteRev, 0);
    e.resolveWiped("theirs");
    await new Promise((r) => setTimeout(r, 0));
    check("wipe: theirs takes the bridge's copy", [e.state.wiped, e.state.local.scenes.map((x) => x.id), e.state.touched, fake.doc.scenes.map((x) => x.id)], [null, ["z"], [], ["z"]]);

    // nothing here to lose: follows the bridge without asking
    const e3 = new LibraryEngine(fake, () => undefined, () => 0);
    e3.load({ ...emptyStored(), baseRev: 7 }, fake);
    await e3.sync();
    check("wipe: empty copy just follows the bridge", [e3.state.wiped, e3.state.baseRev, e3.state.local.scenes.length], [null, 0, 1]);
  }
}

// ---------------------------------------------------------------- units (metres stored, feet shown on request)

check("units: metres to 0.1", [lengthValue(12.345, "m"), lengthText(12, "m"), lengthValue(-0.04, "m")], ["12.3", "12 m", "0"]);
check("units: feet to the whole foot", [lengthValue(12, "ft"), lengthText(30.48, "ft")], ["39", "100 ft"]);
check("units: typed metres stored to the cm", parseLength("12.345", "m"), { ok: true, value: 12.35 });
check("units: typed feet stored as metres", parseLength("100", "ft"), { ok: true, value: 30.48 });
check("units: feet round trip shows what was typed", ["7", "39", "41", "250"].map((t) => lengthValue((parseLength(t, "ft") as { value: number }).value, "ft")), ["7", "39", "41", "250"]);
check("units: empty is none, negative allowed for places, comma decimal", [parseLength(" ", "m"), parseLength("-5", "ft").ok, parseLength("2,5", "m")], [{ ok: true, value: undefined }, true, { ok: true, value: 2.5 }]);
check("units: heights must be above 0; text refused", [parseLength("0", "m", true).ok, parseLength("abc", "ft").ok], [false, false]);
check("units: calibre stays mm, inches beside in feet", [calibreText(75, "m"), calibreText(75, "ft"), calibreText(150, "ft")], ["75 mm", "75 mm (3 in)", "150 mm (6 in)"]);
check("units: foot constant", M_PER_FT, 0.3048);

// ---------------------------------------------------------------- firing positions and new stock fields (model + validation)

{
  // an old file (global cue map): seen through the default show it migrates into
  const full = parseLibrary({
    v: 1,
    positions: [
      { id: "l", name: "Left", x_m: 0 },
      { id: "r", name: "Right", x_m: 20, depth_m: 5 },
    ],
    modules: [{ channel: 0, type: "36M", position_id: "l" }],
    inventory: [
      { id: "a", channel: 0, cue: 1, name: "A" },
      { id: "b", channel: 1, cue: 2, name: "B", position_id: "r" },
    ],
    scenes: [],
    shows: [],
  });
  const lib: Library = showView(full, "main");
  check("positions: a cue takes its module's (36M bank B too)", [cuePosition(lib, 0, 1)?.position.id, cuePosition(lib, 1, 1)?.from], ["l", "module"]);
  check("positions: a cue override wins", [cuePosition(lib, 1, 2)?.position.id, cuePosition(lib, 1, 2)?.from], ["r", "cue"]);
  check("positions: no module, no override = none", cuePosition(lib, 5, 1), null);
  const uses = positionUses(lib, "r");
  check("positions: uses", [positionUses(lib, "l").modules.length, uses.cues.map((c) => c.id)], [1, ["b"]]);
  const gone = removePosition(lib, "l");
  check("positions: delete clears the references", [gone.lib.positions?.map((p) => p.id), gone.modulesChanged, gone.lib.modules?.[0].position_id, gone.cuesChanged], [["r"], [0], undefined, []]);
  check("positions: move down / at the end", [movePosition(lib, "l", 1).positions?.map((p) => p.id), movePosition(lib, "r", 1).positions?.map((p) => p.id)], [["r", "l"], ["l", "r"]]);
  check("positions: module position set / cleared", [setModulePosition(lib, 0, "r").modules?.[0].position_id, setModulePosition(lib, 0, null).modules?.[0].position_id], ["r", undefined]);
  check("positions: valid", validateLibrary(full), { errors: [], warnings: ['Show "Main show": no scenes.'] });
  const bad = validateLibrary({ ...lib, positions: [{ id: "l", name: "A, B", x_m: "3" }, { id: "l", name: "C", x_m: 1, depth_m: "x" }], modules: [{ channel: 0, type: "18M", position_id: "nope" }] });
  check("positions: errors", bad.errors.length >= 4 && bad.errors.some((e) => e.includes("x_m")) && bad.errors.some((e) => e.includes("used twice")) && bad.errors.some((e) => e.includes("depth_m")), true);
  check("positions: unknown position id is a warning", bad.warnings.some((w) => w.includes('position "nope"')), true);
}
{
  const lib = (stock: Record<string, unknown>, inv: Record<string, unknown> = {}) =>
    ({ v: 1, stock: [{ id: "s", name: "S", ...stock }], inventory: [{ id: "c", channel: 0, cue: 1, name: "C", stock_id: "s", ...inv }], scenes: [], shows: [] }) as unknown as Library;
  const okFx = validateLibrary(
    lib({
      colours: ["red", "Gold"],
      burst: ["peony", "salute"],
      rising: "crackling tail",
      pattern: "V",
      height_m: 60,
      breaks: [{ burst: "peony" }, { colours: ["white"] }],
      per_pack: 6,
      segments: [{ name: "gold willow", shots: 10, burst: "time rain" }],
      variants: [{ name: "One", calibre_mm: 150, height_m: 120 }, { name: "Two", breaks: [{}, {}, {}] }],
    }, { variant: "two" }),
  );
  check("stock effect: all fields valid", okFx, { errors: [], warnings: [] });
  const badFx = validateLibrary(lib({ colours: "red", burst: 5, rising: 3, height_m: 0, breaks: [{}, {}, {}, {}], per_pack: 0, segments: [], variants: [{ name: "A" }, { name: "a" }, {}] }));
  check("stock effect: wrong types are errors", ["colours", "burst", "rising", "height_m", "breaks", "per_pack", "segments", "used twice", "variant 3 name"].map((k) => badFx.errors.some((e) => e.includes(k))), Array(9).fill(true));
  const odd = validateLibrary(lib({ colours: ["mauve"], burst: "sparkle", rising: "loud", pattern: "spiral", shots: 30, segments: [{ shots: 10 }, { shots: 10 }] }, { variant: "x" }));
  check("stock effect: unknown words and a sum that differs are warnings", [odd.errors, ["mauve", "sparkle", "loud", "spiral", "add up to 20", 'variant "x"'].map((k) => odd.warnings.some((w) => w.includes(k)))], [[], Array(6).fill(true)]);
  const packs = lib({ qty: 2, per_pack: 6 });
  check("per pack: owned and used count pieces", stockUsage(packs).map((u) => [u.qty, u.perPack, u.units, u.used]), [[2, 6, 12, 1]]);
  check("per pack: more cues than pieces warns in pieces", validateLibrary(lib({ qty: 0, per_pack: 6 })).warnings.some((w) => w.includes("only 0 are owned")), true);
  const v = { variants: [{ name: "Red peony" }, { name: "Green ring" }] } as never;
  check("variant: by name, by notes, else the first (assumed)", [pickVariant(v, { variant: "GREEN RING", name: "x" }), pickVariant(v, { name: "x", notes: "red peony here" }), pickVariant(v, { name: "x" })].map((p) => p && [p.variant.name, p.assumed]), [
    ["Green ring", false],
    ["Red peony", false],
    ["Red peony", true],
  ]);
  check("variant: none on a plain item", pickVariant({ id: "s", name: "S" }, { name: "x" }), null);
}

// ---------------------------------------------------------------- pieces per cue (qty)
{
  const inv = (id: string, cue: number, extra: Record<string, unknown> = {}) => ({ id, channel: 0, cue, name: "Red peony", stock_id: "sh", ...extra });
  const lib = {
    v: 1,
    stock: [{ id: "sh", name: "Red peony", qty: 2, per_pack: 6, category: "shell" }, { id: "ck", name: "Cake", qty: 1 }],
    inventory: [],
    scenes: [],
    shows: [
      { id: "a", name: "A", scene_ids: [], inventory: [inv("1", 1, { qty: 4 }), inv("2", 2), inv("3", 3, { qty: 4, shells: 9 }), { id: "4", channel: 0, cue: 4, name: "Cake", stock_id: "ck", qty: 2 }] },
      { id: "b", name: "B", scene_ids: [], inventory: [inv("1", 1, { qty: 3 })] },
    ],
  } as unknown as Library;
  check("qty: cueQty absent / valid / invalid", [cueQty({}), cueQty({ qty: 4 }), cueQty({ qty: 0 }), cueQty({ qty: 2.5 }), cueQty({ qty: "4" })], [1, 4, 1, 1, 1]);
  const one = { id: "x", channel: 0, cue: 1, name: "X", qty: 4 };
  check("qty: setCueQty keeps above 1, removes at 1", [setCueQty(one, 3).qty, "qty" in setCueQty(one, 1), setCueQty({ ...one, extra: 1 }, 2).extra], [3, false, 1]);
  check("qty: cueName shows the count once", [cueName({ name: "Red peony", qty: 4 }), cueName({ name: "4x Red peony", qty: 4 }), cueName({ name: "4 × Red peony", qty: 4 }), cueName({ name: "4 inch shell", qty: 4 }), cueName({ name: "Red peony" }), cueName({ name: "2x Red", qty: 4 })], [
    "4 × Red peony",
    "4x Red peony",
    "4 × Red peony",
    "4 × 4 inch shell",
    "Red peony",
    "4 × 2x Red",
  ]);
  const a = stockUsage(showView(lib, "a"));
  check("qty: used is the sum of qty, not the count of cues", a.map((u) => [u.item.id, u.cues.length, u.used]), [
    ["sh", 3, 9],
    ["ck", 1, 2],
  ]);
  const by = stockUsageByShow(lib);
  check("qty: per show and all shows together (9 + 3 of 12: none left)", [by[0].shows.map((x) => [x.show.id, x.used]), by[0].used, by[0].left, leftText(by[0])], [[["a", 9], ["b", 3]], 12, 0, "none left"]);
  check("qty: one show over on its own", [by[1].used, by[1].left, overText(by[1])], [2, -1, "over by 1: A 2, you own 1"]);
  const v = validateLibrary(lib);
  check("qty: valid, over-stock warning counts pieces", [v.errors, v.warnings.filter((w) => w.includes("Stock"))], [[], ['Stock "Cake" is over by 1: A 2, you own 1.']]);
  const bad = validateLibrary(editShow(lib, "a", (x) => ({ ...x, inventory: [inv("1", 1, { qty: 0 }), inv("2", 2, { qty: 1.5 }), inv("3", 3, { qty: "4" })] })));
  check("qty: 0, fractions and text are errors", bad.errors.filter((e) => e.includes(" qty: ")).length, 3);
  check("qty: unknown fields kept (shells)", showView(lib, "a").inventory[2].shells, 9);
}

// ---------------------------------------------------------------- stock left across shows (every show uses up its cues)
{
  const cue = (id: string, channel: number, cue: number, stock_id?: string, qty?: number) => ({ id, channel, cue, name: id, ...(stock_id ? { stock_id } : {}), ...(qty ? { qty } : {}) });
  // the owner's numbers: two shows, the same stock
  const lib = {
    v: 1,
    stock: [
      { id: "gc", name: "49s Gold Crown", qty: 2, category: "cake" },
      { id: "db", name: "Double Break", qty: 4, per_pack: 24, category: "shell" },
      { id: "mh", name: "Mine to Huge", qty: 5, per_pack: 24, category: "shell" },
      { id: "as", name: "Assorted", qty: 4, per_pack: 24, category: "shell" },
      { id: "fn", name: "Fountain", qty: 3, category: "fountain" },
      { id: "tw", name: "Twin cake", qty: 2, category: "cake" },
    ],
    inventory: [],
    scenes: [],
    shows: [
      {
        id: "xmas",
        name: "Christmas",
        scene_ids: [],
        inventory: [cue("x1", 0, 1, "gc"), cue("x2", 0, 2, "db", 28), cue("x3", 0, 3, "mh", 36), cue("x4", 0, 4, "as", 36), cue("x5", 0, 5, "tw", 3), cue("x6", 0, 6), cue("x7", 0, 7)],
      },
      { id: "nye", name: "New Years", scene_ids: [], inventory: [cue("n1", 0, 1, "gc"), cue("n2", 0, 2, "db", 52), cue("n3", 0, 3, "mh", 54), cue("n4", 0, 4, "as", 44), cue("n5", 0, 5, "tw"), cue("n6", 0, 6, undefined, 4)] },
    ],
  } as unknown as Library;
  const by = stockUsageByShow(lib);
  check(
    "left across shows: owned minus every show's cues",
    by.map((u) => [u.item.id, u.units, u.shows.map((x) => `${x.show.name}: ${x.used}`), u.used, u.left, leftText(u)]),
    [
      ["gc", 2, ["Christmas: 1", "New Years: 1"], 2, 0, "none left"],
      ["db", 96, ["Christmas: 28", "New Years: 52"], 80, 16, "16 left"],
      ["mh", 120, ["Christmas: 36", "New Years: 54"], 90, 30, "30 left"],
      ["as", 96, ["Christmas: 36", "New Years: 44"], 80, 16, "16 left"],
      ["fn", 3, [], 0, 3, "3 left"],
      ["tw", 2, ["Christmas: 3", "New Years: 1"], 4, -2, "over by 2"],
    ],
  );
  check("left across shows: over names each show", overText(by[5]), "over by 2: Christmas 3 + New Years 1, you own 2");
  check("left across shows: cues without stock_id count for nothing", by.reduce((n, u) => n + u.used, 0), 2 + 80 + 90 + 80 + 4);
  // the show checks: each show that uses an over item warns, naming every show
  const warn = (id: string) => showCheck(lib, lib.shows.find((s) => s.id === id)!).warnings.filter((w) => w.startsWith("Stock"));
  check("show check: over across shows warns in each show using it", [warn("xmas"), warn("nye")], [
    ['Stock "Twin cake" is over by 2: Christmas 3 + New Years 1, you own 2.'],
    ['Stock "Twin cake" is over by 2: Christmas 3 + New Years 1, you own 2.'],
  ]);
  const fine = { ...lib, stock: lib.stock!.map((s) => (s.id === "tw" ? { ...s, qty: 4 } : s)) } as Library;
  check("show check: shared exactly is no warning", showCheck(fine, fine.shows[0]).warnings.filter((w) => w.startsWith("Stock")), []);
  check("show check: a show not using the over item does not warn", showCheck(lib, { id: "other", name: "Other", scene_ids: [] }).warnings.filter((w) => w.startsWith("Stock")), []);
  const v = validateLibrary(lib);
  check("validate: over across shows is one warning naming the shows", v.warnings.filter((w) => w.includes("Stock")), ['Stock "Twin cake" is over by 2: Christmas 3 + New Years 1, you own 2.']);
  check("validate: shared exactly is no warning", validateLibrary(fine).warnings.filter((w) => w.includes("Stock")), []);
}

// ---------------------------------------------------------------- packing list
{
  const lib = {
    v: 1,
    stock: [
      { id: "fan", name: "Fountain", category: "fountain", qty: 4 },
      { id: "sh", name: "Assorted shells", category: "Shell", qty: 10, per_pack: 6, sku: "SH-6", supplier: "Acme" },
      { id: "ck", name: "Gold cake", category: "cake", qty: 2 },
      { id: "ck2", name: "Red cake", category: "cake", qty: 5 },
      { id: "even", name: "Even shells", category: "shell", qty: 2, per_pack: 6 },
      { id: "nocat", name: "Thing" },
      { id: "unused", name: "Unused", category: "cake" },
    ],
    modules: [{ channel: 0, type: "36M" }, { channel: 2, type: "18M", name: "Front" }, { channel: 9, type: "18M" }],
    inventory: [],
    scenes: [],
    shows: [
      {
        id: "ny",
        name: "New Years",
        scene_ids: [],
        inventory: [
          ...Array.from({ length: 13 }, (_, k) => ({ id: `s${k}`, channel: k < 9 ? 0 : 1, cue: (k % 9) + 1, name: "Assorted shells", stock_id: "sh", qty: 4 })),
          { id: "c1", channel: 1, cue: 10, name: "Red cake", stock_id: "ck2", qty: 2 },
          { id: "c2", channel: 1, cue: 11, name: "Gold cake", stock_id: "ck" },
          { id: "c3", channel: 1, cue: 12, name: "Gold cake", stock_id: "ck", qty: 2 },
          { id: "e1", channel: 2, cue: 1, name: "Even shells", stock_id: "even", qty: 6 },
          { id: "f1", channel: 2, cue: 2, name: "Fountain", stock_id: "fan" },
          { id: "n1", channel: 2, cue: 3, name: "Thing", stock_id: "nocat" },
          { id: "x1", channel: 5, cue: 1, name: "Red flare", qty: 2 },
          { id: "x2", channel: 5, cue: 2, name: "Red flare" },
          { id: "x3", channel: 5, cue: 3, name: "Bengal" },
        ],
      },
      { id: "other", name: "Other", scene_ids: [] },
    ],
  } as unknown as Library;
  const p = packingList(lib, "ny")!;
  check("packing: groups cakes, shells, the rest A-Z, no category last", p.groups.map((g) => [g.title, g.rows.map((r) => r.stockId)]), [
    ["cake", ["ck", "ck2"]],
    ["shell", ["sh", "even"]],
    ["fountain", ["fan"]],
    ["No category", ["nocat"]],
  ]);
  const sh = p.groups[1].rows[0];
  check("packing: qty sums, packs rounded up, spare", [sh.pieces, sh.cues, sh.packs, sh.spare, rowAmount(sh), sh.sku, sh.supplier], [52, 13, 9, 2, "52 shells · pull 9 packs of 6 (2 spare)", "SH-6", "Acme"]);
  check("packing: whole packs have no spare", rowAmount(p.groups[1].rows[1]), "6 shells · pull 1 pack of 6");
  check("packing: not packed, short of stock", [rowAmount(p.groups[0].rows[0]), rowShort(p.groups[0].rows[0]), rowShort(p.groups[0].rows[1])], ["3 cakes", "only 2 owned", null]);
  check("packing: entries without stock, by name with their count", p.notInStock.map((r) => [r.key, r.name, r.pieces, r.cues]), [
    ["name:bengal", "Bengal", 1, 1],
    ["name:red flare", "Red flare", 3, 2],
  ]);
  check("packing: also: cues per planned module, loose channels, igniters", [p.modules, p.cues, p.igniters], [
    [
      { label: "36M ch 0-1", cues: 16 },
      { label: "Front (18M ch 2)", cues: 3 },
      { label: "Channel 5 (no planned module)", cues: 3 },
    ],
    22,
    52 + 2 + 3 + 6 + 1 + 1 + 3 + 1,
  ]);
  const t = packingText(p, new Set(["sh"]));
  check("packing: text", [t.split("\n")[0], t.includes("[x] Assorted shells (SH-6, Acme): 52 shells · pull 9 packs of 6 (2 spare)"), t.includes("[ ] Gold cake: 3 cakes - only 2 owned"), t.trim().endsWith("igniters: 69 (one per piece)")], [
    "Packing list: New Years",
    true,
    true,
    true,
  ]);
  const empty = packingList(lib, "other")!;
  check("packing: empty show, unknown show", [empty.groups.length, empty.notInStock.length, empty.igniters, packingList(lib, "nope")], [0, 0, 0, null]);
}

engineChecks().then(deviceChecks).then(() => {
  console.log(`library: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
