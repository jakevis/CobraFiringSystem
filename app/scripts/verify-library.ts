/**
 * Unit checks for the library: CSV generation (byte for byte against
 * examples/cobra.csv), scene and show checks, rebase on conflict, and the
 * sync engine against a fake bridge. Run with:  npm test
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { revFromEtag, driveStateFrom, PutResult } from "../src/api/library";
import { TransportError } from "../src/api/transport";
import { eventsOnEmptyCues, parseTimeInput, sceneIssues, showCheck, textProblem, unusedInventory } from "../src/library/checks";
import { csvTime, sceneHeader, scenesCsv, showCsv } from "../src/library/csv";
import { LibraryEngine } from "../src/library/engine";
import type { BridgeStatus } from "../src/api/status";
import type { Script } from "../src/api/scripts";
import type { ModuleMsg } from "../src/api/types";
import { channelInfos, plannedFromLive } from "../src/library/channels";
import { emptyLibrary, Library, moduleAt, moduleOverlaps, parseLibrary, plannedModules, removedChannels, removeModule, removeScene, Scene, setScene, sortedEvents } from "../src/library/model";
import { compareWithRemote } from "../src/library/remoteCheck";
import { invKey, mergeStored, rebase, resolve, sceneKey, stableStringify } from "../src/library/sync";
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
  check("parse: unknown fields kept", [lib.extra, lib.inventory[0].color], [{ x: 1 }, "red"]);
  check("parse: non-objects dropped, events defaulted", [lib.inventory.length, lib.scenes[0].events], [1, []]);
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
  fake.write((l) => ({ ...l, inventory: [{ id: "i", channel: 0, cue: 1, name: "P", supplier: "x" }] }));
  await e.sync();
  e.mutate([invKey("i")], (l) => ({ ...l, inventory: l.inventory.map((i) => ({ ...i, wired: true })) }));
  clock += 1000;
  await e.sync();
  check("engine: unknown fields preserved", fake.doc.inventory[0], { id: "i", channel: 0, cue: 1, name: "P", supplier: "x", wired: true });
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

engineChecks().then(deviceChecks).then(() => {
  console.log(`library: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
