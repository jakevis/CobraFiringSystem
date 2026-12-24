/**
 * Unit checks for racks, tubes and e-match lengths: how tubes are numbered,
 * the wire estimate, who gets which match, filling tubes, and that all of it
 * survives saving, syncing, copying, exporting and importing without
 * touching the CSV or the stock. Run with:  npm test
 */
import { parseShort, shortText, wireText } from "../src/lib/units";
import { showCsv } from "../src/library/csv";
import { applyExportFile, exportLibrary, exportShow, exportText, ExportFile, readExport } from "../src/library/exportDoc";
import { applyImport, findImport } from "../src/library/importDoc";
import { editShow, emptyLibrary, InventoryItem, Library, newShow, parseLibrary, Rack, setShow, showById, showView, stockUsageByShow } from "../src/library/model";
import {
  anglesText,
  applyFill,
  assignWires,
  clearTubes,
  countsText,
  cueTubes,
  cueWireText,
  ematchLengths,
  fillFromLabels,
  fillInOrder,
  isShellCue,
  neededLength,
  rackHeight,
  rackSpacing,
  newRackId,
  nextRackName,
  plainName,
  rackGrid,
  rackUses,
  readLabel,
  removeRack,
  clearRackSpot,
  rackAngles,
  setRackSpot,
  setShowRackAngles,
  tubeLean,
  sideOptions,
  tubePlace,
  tubesText,
  wireLabel,
  wirePlan,
} from "../src/library/racks";
import { describeKey, differingKeys, itemKeys, rebase, stableStringify } from "../src/library/sync";
import { applyLayout, assign, showLayouts } from "../src/library/layout";
import { cueLeans } from "../src/sim/effects";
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

// ---------------------------------------------------------------- tube numbering

const r23: Rack = { id: "r", name: "R", rows: 2, cols: 3 };
check("grid: front left, along rows (front row first)", rackGrid(r23), [[1, 2, 3], [4, 5, 6]]);
check("grid: front right", rackGrid({ ...r23, first_tube: "front-right" }), [[3, 2, 1], [6, 5, 4]]);
check("grid: back left", rackGrid({ ...r23, first_tube: "back-left" }), [[4, 5, 6], [1, 2, 3]]);
check("grid: columns", rackGrid({ ...r23, numbering: "columns" }), [[1, 3, 5], [2, 4, 6]]);
check("grid: columns from the back right", rackGrid({ ...r23, first_tube: "back-right", numbering: "columns" }), [[6, 4, 2], [5, 3, 1]]);
check("place: outside the rack", [tubePlace(r23, 0), tubePlace(r23, 7), tubePlace(r23, 1.5)], [null, null, null]);

// ---------------------------------------------------------------- wire needed

const r510: Rack = { id: "rack-a", name: "A", rows: 5, cols: 10, spacing_m: 0.1, height_m: 0.3 };
const near = (a: number, b: number) => Math.abs(a - b) < 0.0011;
// rack 1.0 x 0.5 m; module at the front, 0.3 m out, on the middle: tube 5 is 0.05 across, 0.35 away
check("need: front, middle tube", near(neededLength(r510, 5, "front", 0.3, 0.3), Math.hypot(0.05, 0.35) + 0.6), true);
check("need: front, far corner", near(neededLength(r510, 50, "front", 0.3, 0.3), Math.hypot(0.45, 0.75) + 0.6), true);
check("need: left end", near(neededLength(r510, 1, "left", 0.3, 0), Math.hypot(0.35, 0.2) + 0.3), true);
check("need: right end mirrors the left", neededLength(r510, 10, "right", 0.3, 0), neededLength(r510, 1, "left", 0.3, 0));
check("need: back mirrors the front", neededLength(r510, 45, "back", 0.3, 0), neededLength(r510, 5, "front", 0.3, 0));
check("need: spacing front to back", near(neededLength({ ...r510, spacing_depth_m: 0.2 }, 45, "front", 0, 0), Math.hypot(0.05, 0.9) + 0.3), true);
check("need: defaults (0.075 apart, 0.3 tall)", near(neededLength({ id: "x", name: "X", rows: 1, cols: 1 }, 1, "front", 0.3, 0.3), 0.0375 + 0.3 + 0.6), true);

// ---------------------------------------------------------------- who gets which match

const L = (length_m: number, count: number | null = null) => ({ length_m, count });
const w = (base: number | null, splice = 0) => ({ base, splice });
check("assign: shortest that reaches, exact counts as reaching", assignWires([0.8, 1, 1.01, 2], [L(1), L(2)]), [w(1), w(1), w(2), w(2)]);
check("assign: beyond the longest is spliced, rounded up", assignWires([2.01, 2.4, 2.41], [L(1), L(2)]), [w(2, 0.1), w(2, 0.4), w(2, 0.5)]);
check("assign: only 1 m ones", assignWires([1.32], [L(1)]), [w(1, 0.4)]);
// one 2 m left for three tubes: the farthest it reaches gets it, the others splice onto 1 m
check("assign: a limited length goes to the farthest", assignWires([1.2, 1.6, 1.4], [L(1), L(2, 1)]), [w(1, 0.2), w(2), w(1, 0.4)]);
check("assign: 1 m run out, the next length is used", assignWires([0.5, 0.9], [L(1, 1), L(2)]), [w(2), w(1)]);
check("assign: too far for any does not take the last long one", assignWires([1.5, 2.5], [L(1), L(2, 1)]), [w(2), w(1, 1.5)]);
check("assign: none left at all", assignWires([0.5, 0.6], [L(1, 1)]), [w(null), w(1)]);
check("lengths: none recorded is 1 m, plenty", ematchLengths(emptyLibrary()), [L(1)]);
check("lengths: sorted, counts read", ematchLengths({ ...emptyLibrary(), ematches: [{ length_m: 2, count: 120 }, { length_m: 1 }] }), [L(1), L(2, 120)]);
check("wire words", [wireLabel(w(2), "m"), wireLabel(w(1, 0.4), "m"), wireLabel(w(1, 0.4), "ft"), wireLabel(w(null), "m")], ["2 m", "1 m + 0.4 m", "1 m + 16 in", "no match left"]);

// ---------------------------------------------------------------- units

check("short lengths", [shortText(0.075, "m"), shortText(0.0762, "ft"), wireText(0.31, "m"), wireText(0.3, "m")], ["0.075 m", "3 in", "0.4 m", "0.3 m"]);
check("short lengths typed", [parseShort("0,075", "m"), parseShort("3", "ft"), parseShort("", "m"), parseShort("0", "m").ok, parseShort("0", "m", true), parseShort("-1", "m").ok], [
  { ok: true, value: 0.075 },
  { ok: true, value: 0.0762 },
  { ok: true },
  false,
  { ok: true, value: 0 },
  false,
]);

// ---------------------------------------------------------------- a show

const cue = (channel: number, n: number, name: string, extra: Partial<InventoryItem> = {}): InventoryItem => ({ id: `c${channel}-${n}`, channel, cue: n, name, ...extra });
const base: Library = parseLibrary({
  v: 1,
  inventory: [],
  modules: [
    { channel: 0, type: "36M" },
    { channel: 2, type: "18M" },
  ],
  stock: [
    { id: "break", name: "Breaks", qty: 60, category: "shell" },
    { id: "cake", name: "Big cake", qty: 2, category: "cake" },
  ],
  racks: [
    { id: "rack-a", name: "A", rows: 5, cols: 10 },
    { id: "rack-b", name: "B", rows: 5, cols: 10 },
  ],
  ematches: [{ length_m: 1 }, { length_m: 2, count: 2 }],
  scenes: [
    {
      id: "s",
      name: "Scene",
      trigger_button: 1,
      events: [
        { t: 300, channel: 0, cue: 1 },
        { t: 100, channel: 1, cue: 2 },
        { t: 200, channel: 2, cue: 1 },
      ],
    },
  ],
  shows: [
    {
      id: "x",
      name: "Xmas",
      scene_ids: ["s"],
      positions: [
        { id: "l", name: "Left", x_m: 0 },
        { id: "r", name: "Right", x_m: 15 },
      ],
      module_positions: [
        { channel: 0, position_id: "l" },
        { channel: 2, position_id: "r" },
      ],
      inventory: [
        cue(0, 1, "Assorted break (A1-A4)", { stock_id: "break", qty: 4 }),
        cue(1, 2, "Mine to break (A49-B1)", { stock_id: "break", qty: 3 }),
        cue(2, 1, "Double break (B2)", { stock_id: "break" }),
        cue(2, 2, "Big cake (200s)", { stock_id: "cake" }),
      ],
    },
  ],
});
const tubesOf = (lib: Library, id: string) => tubesText(lib, cueTubes(showById(lib, "x")!.inventory!.find((i) => i.id === id)));

check("label: one", readLabel(base, "Mine to Huge Break (A4)"), { tubes: [{ rack_id: "rack-a", tube: 4 }] });
check("label: A49-B1 runs on into the next rack", readLabel(base, "x (A49-B1)"), {
  tubes: [
    { rack_id: "rack-a", tube: 49 },
    { rack_id: "rack-a", tube: 50 },
    { rack_id: "rack-b", tube: 1 },
  ],
});
check("label: (a1-3), case and short range", (readLabel(base, "x (a1-3)") as { tubes: unknown[] }).tubes.length, 3);
check("label: none", readLabel(base, "Gold crown"), null);
check("label: not in the rack, no such rack, backwards", ["x (A51)", "x (D1)", "x (A5-A2)", "x (B1-A2)"].map((n) => "error" in readLabel(base, n)!), [true, true, true, true]);
{
  const named: Library = { ...base, racks: [{ id: "r1", name: "Rack 1", rows: 1, cols: 20 }, { id: "r-1", name: "Long-rack", rows: 1, cols: 9 }] };
  check("label: rack names with digits and dashes", [readLabel(named, "x (Rack 1 12)"), readLabel(named, "x (Long-rack2-Long-rack3)")], [
    { tubes: [{ rack_id: "r1", tube: 12 }] },
    { tubes: [{ rack_id: "r-1", tube: 2 }, { rack_id: "r-1", tube: 3 }] },
  ]);
}
check("plain name", [plainName("Assorted break (A1-A4)"), plainName("Gold crown")], ["Assorted break", "Gold crown"]);
check("shell cues: by stock, by name", [isShellCue(base, cue(0, 1, "x", { stock_id: "break" })), isShellCue(base, cue(0, 1, "x", { stock_id: "cake" })), isShellCue(base, cue(0, 1, "6in Shell")), isShellCue(base, cue(0, 1, "Comet"))], [
  true,
  false,
  true,
  false,
]);

const labels = fillFromLabels(base, "x");
check("fill from labels", labels.fill.map((f) => [f.item.id, tubesText(base, f.tubes)]), [["c0-1", "A1-A4"], ["c1-2", "A49-A50, B1"], ["c2-1", "B2"]]);
check("fill from labels: the cake is not a miss", labels.skipped, []);
const loaded = applyFill(base, "x", labels.fill);
check("fill: written", [tubesOf(loaded, "c0-1"), tubesOf(loaded, "c1-2"), tubesOf(loaded, "c2-1"), tubesOf(loaded, "c2-2")], ["A1-A4", "A49-A50, B1", "B2", ""]);
check("fill: again changes nothing", [fillFromLabels(loaded, "x").fill, fillInOrder(loaded, "x").fill], [[], []]);
check("fill: never overwrites", tubesOf(applyFill(loaded, "x", [{ item: showById(loaded, "x")!.inventory![0], tubes: [{ rack_id: "rack-b", tube: 9 }] }]), "c0-1"), "A1-A4");
{
  const clash = editShow(base, "x", (v) => ({ ...v, inventory: v.inventory.map((i) => (i.id === "c2-1" ? { ...i, tubes: [{ rack_id: "rack-a", tube: 2 }] } : i)) }));
  const f = fillFromLabels(clash, "x");
  check("fill from labels: a taken tube is skipped and said", [f.fill.map((x) => x.item.id), f.skipped.map((s) => [s.item.id, s.why])], [["c1-2"], [["c0-1", "A2: another cue is in it"]]]);
}
// firing order: 1/2 at 1 s, 2/1 at 2 s, 0/1 at 3 s; channel 2 stands somewhere else, so it has its own rack
check("fill in firing order, a rack per firing position", fillInOrder(base, "x").fill.map((f) => [f.item.id, tubesText(base, f.tubes)]), [["c1-2", "A1-A3"], ["c0-1", "A4-A7"], ["c2-1", "B1"]]);
{
  const small: Library = { ...base, racks: [{ id: "rack-a", name: "A", rows: 1, cols: 5 }] };
  const f = fillInOrder(small, "x");
  check("fill in order: what does not fit is said", [f.fill.map((x) => x.item.id), f.skipped.map((s) => s.item.id)], [["c1-2"], ["c0-1", "c2-1"]]);
}

// ---------------------------------------------------------------- the plan

const plan = wirePlan(loaded, "x");
check("plan: racks and loads", plan.racks.map((r) => [r.rack.name, r.loaded.length, r.modules.map((m) => [m.channel, m.tubes])]), [["A", 6, [[0, 6]]], ["B", 2, [[0, 1], [2, 1]]]]);
check("plan: clean, cake counted apart", [plan.problems, plan.unplaced, plan.others], [[], [], 1]);
check("plan: only two 2 m ones, the farthest get them", [plan.byTube.get("rack-b/1")?.wire, plan.byTube.get("rack-a/50")?.wire, plan.counts.splice > 0], [w(2), w(2), true]);
check("plan: matches add up to the shells", plan.matches.reduce((n, m) => n + m.used, 0), 8);
check("plan: texts", [countsText(plan.counts), cueWireText(plan, showById(loaded, "x")!.inventory![1], "m")], [
  countsText(plan.counts),
  `${wireLabel(plan.byTube.get("rack-a/49")!.wire, "m")}, 2 × 2 m`,
]);
{
  const moved = setRackSpot(loaded, "x", "rack-a", 0, "back", 0);
  const p = wirePlan(moved, "x");
  const m = p.racks[0].modules[0];
  check("spot: stored and used", [showById(moved, "x")!.rack_modules, m.spot], [[{ rack_id: "rack-a", channel: 0, side: "back", gap_m: 0 }], { side: "back", gap: 0, assumed: false }]);
  check("sides: count agrees with the plan", sideOptions(p, "rack-a", 0, 0).find((s) => s.side === "back")!.longer, m.longer + p.racks[1].modules[0].longer);
  check("spot: changed in place", showById(setRackSpot(moved, "x", "rack-a", 0, "left", 1), "x")!.rack_modules!.length, 1);
  const slack = setShow(loaded, { ...showById(loaded, "x")!, wire_slack_m: 1 });
  check("slack: added to every wire", near(wirePlan(slack, "x").byTube.get("rack-a/1")!.need - plan.byTube.get("rack-a/1")!.need, 0.7), true);
}
{
  // the module on channel 0 feeds racks A and B: it stands at A, and B's tube reaches across
  const at = (side: "front" | "right", gap: number, rackGap: number) =>
    wirePlan(setShow(setRackSpot(loaded, "x", "rack-a", 0, side, gap), { ...showById(setRackSpot(loaded, "x", "rack-a", 0, side, gap), "x")!, rack_gap_m: rackGap }), "x");
  const [ra, rb] = loaded.racks!;
  const width = ra.cols * rackSpacing(ra).across;
  const b1 = { x: rackSpacing(rb).across / 2, y: rackSpacing(rb).depth / 2 };
  const need = (p: ReturnType<typeof wirePlan>) => p.byTube.get("rack-b/1")!.need - rackHeight(rb) - p.slack;
  check("shared: seen", [plan.shared, plan.racks[1].modules[0].home.name, plan.racks[1].modules[0].draw, plan.racks[1].modules[1].home.name], [true, "A", "left", "B"]);
  check("shared: front of A, from B", near(need(at("front", 0.1, 0.4)), Math.hypot(width / 2 + 0.4 + b1.x, b1.y + 0.1)), true);
  check("shared: between the racks", near(need(at("right", 0.2, 0.4)), Math.hypot(0.2 + b1.x, (rb.rows * rackSpacing(ra).depth) / 2 - b1.y)), ra.rows === rb.rows);
  const toB = setRackSpot(setRackSpot(loaded, "x", "rack-a", 0, "front", 0.1), "x", "rack-b", 0, "left", 0.2);
  const both = wirePlan(toB, "x");
  check("between racks: a place at each", [showById(toB, "x")!.rack_modules, both.racks.map((r) => [r.modules[0].home.name, r.modules[0].draw]), both.shared], [
    [{ rack_id: "rack-a", channel: 0, side: "front", gap_m: 0.1 }, { rack_id: "rack-b", channel: 0, side: "left", gap_m: 0.2 }],
    [["A", "front"], ["B", "left"]],
    false,
  ]);
  check("between racks: each rack's wires go to its own side", near(need(both), Math.hypot(0.2 + b1.x, (rb.rows * rackSpacing(rb).depth) / 2 - b1.y)), true);
  const onlyB = wirePlan(clearRackSpot(toB, "x", "rack-a", 0), "x");
  check("between racks: taken away from one, it serves it from the other", [onlyB.racks[0].modules[0].home.name, onlyB.racks[0].modules[0].draw, onlyB.shared], ["B", "right", true]);
  {
    const two: Library = { ...loaded, shows: [...loaded.shows, { ...showById(loaded, "x")!, id: "y", name: "Y" }], racks: loaded.racks!.map((r) => (r.id === "rack-a" ? { ...r, fan_deg: 20 } : r)) };
    const set = setShowRackAngles(two, "x", "rack-a", { lean: 0, fan: 0 });
    const a = set.racks!.find((r) => r.id === "rack-a")!;
    const of = (l: Library, id: string) => rackAngles(a, showView(l, id));
    check("show angle: vertical in one show, a fan in the other", [of(set, "x"), of(set, "y")], [{ lean: 0, fan: 0, own: true }, { lean: 0, fan: 20, own: false }]);
    check("show angle: seen by the preview", [cueLeans(showView(set, "x"), 0, 1), cueLeans(showView(set, "y"), 0, 1)].map((l) => l.some((d) => d !== 0)), [false, true]);
    check("show angle: an edit of the show keeps it and leaks nothing", stableStringify(editShow(set, "x", (v) => v)), stableStringify(set));
    check("show angle: back to the rack's own", of(setShowRackAngles(set, "x", "rack-a", null), "x"), { lean: 0, fan: 20, own: false });
    check("show angle: one item to sync", differingKeys(two, set), ["rang:x/rack-a"]);
    check("show angle: copied to a new show, gone with the rack", [newShow(set, "Z", "x").rack_angles, removeRack(set, "rack-a").shows[0].rack_angles], [[{ rack_id: "rack-a" }], []]);
    check("show angle: valid", validateLibrary(set).errors, []);
    const bad = { ...set, shows: set.shows.map((s) => ({ ...s, rack_angles: [{ rack_id: "rack-a", fan_deg: 60 }, { rack_id: "rack-a" }] })) };
    check("show angle: too big, or a rack twice", validateLibrary(bad).errors.length, 4);
    check("angle in words", [{ lean: 0, fan: 0 }, { lean: -20, fan: 10 }].map(anglesText), ["Straight up", "Leans 20° left, fan 10°"]);
  }
  // ---- layouts: two racks, a 36M between them (front of A, back of B) and an 18M at the right end of B
  {
    const racks: Rack[] = ["a", "b"].map((k) => ({ id: `rack-${k}`, name: k.toUpperCase(), rows: 5, cols: 10, spacing_m: 0.068, height_m: 0.305 }));
    const types = ["s1", "s2", "s3"];
    const inventory: InventoryItem[] = Array.from({ length: 54 }, (_, k) => {
      const [channel, cue] = [Math.floor(k / 18), (k % 18) + 1];
      return { id: `c${channel}-${cue}`, channel, cue, name: `Shell (${k})`, stock_id: types[k % 3], ...(k % 18 < 15 ? { qty: 2 } : {}) } as InventoryItem;
    });
    const events = inventory.map((i, k) => ({ t: ((k * 7) % 54) * 100, channel: i.channel, cue: i.cue }));
    const lib0: Library = {
      ...emptyLibrary(),
      racks,
      stock: types.map((id) => ({ id, name: `Kind ${id}`, qty: 99, category: "shell" })),
      ematches: [{ length_m: 1 }, { length_m: 2 }],
      scenes: [{ id: "s", name: "S", trigger_channel: 10, trigger_button: 1, return_channel: 0, events }] as Library["scenes"],
      shows: [
        {
          id: "x", name: "X", scene_ids: ["s"], inventory, wire_slack_m: 0.2,
          modules: [{ channel: 0, type: "36M" }, { channel: 2, type: "18M" }],
          rack_modules: [{ rack_id: "rack-a", channel: 0, side: "front", gap_m: 0.2 }, { rack_id: "rack-b", channel: 0, side: "back", gap_m: 0.2 }, { rack_id: "rack-b", channel: 2, side: "right", gap_m: 0.1 }],
        },
      ],
    };
    const cues = (l: Library) => showById(l, "x")!.inventory!;
    const whole = (l: Library) => {
      const t = cues(l).flatMap((i) => cueTubes(i).map((r) => `${r.rack_id}/${r.tube}`));
      return [t.length, new Set(t).size, cues(l).every((i) => cueTubes(i).length === (i.qty ?? 1)), wirePlan(l, "x").problems.length];
    };
    const l0 = showLayouts(lib0, "x");
    const by = Object.fromEntries(l0.layouts.map((l) => [l.kind, l]));
    check("layout: nothing loaded yet, every cue placed once", [l0.loaded, ...["wires", "types", "order"].map((k) => whole(applyLayout(lib0, "x", k as "wires")))], [false, ...[0, 1, 2].map(() => [99, 99, true, 0])]);
    check("layout: shortest has the fewest longer wires", [by.wires.longer < by.order.longer, by.wires.longer <= by.types.longer], [true, true]);
    check("layout: by type changes kind least", [by.types.changes <= 4, by.types.changes < by.order.changes], [true, true]);
    check("layout: the numbers shown are what you get", (["wires", "types", "order"] as const).map((k) => showLayouts(applyLayout(lib0, "x", k), "x").now.longer), [by.wires.longer, by.types.longer, by.order.longer]);
    check("layout: choosing it again moves nothing", (["wires", "types", "order"] as const).map((k) => showLayouts(applyLayout(lib0, "x", k), "x").layouts.find((l) => l.kind === k)!.moved), [0, 0, 0]);
    check("layout: firing order is the old fill", cues(applyLayout(lib0, "x", "order")).map((i) => tubesText(lib0, cueTubes(i))), cues(applyFill(lib0, "x", fillInOrder(lib0, "x").fill)).map((i) => tubesText(lib0, cueTubes(i))));
    check("layout: scenes and cues untouched", [stableStringify(applyLayout(lib0, "x", "wires").scenes), cues(applyLayout(lib0, "x", "types")).map((i) => [i.id, i.channel, i.cue])], [stableStringify(lib0.scenes), inventory.map((i) => [i.id, i.channel, i.cue])]);
    // names, notes and ticks
    const named = applyLayout(lib0, "x", "order");
    const lab: Library = { ...named, shows: named.shows.map((s) => ({ ...s, inventory: s.inventory!.map((i) => ({ ...i, wired: true, name: `Shell (${tubesText(named, cueTubes(i)).replace(/, /g, " + ")})`, notes: `Rack tubes ${tubesText(named, cueTubes(i))}. Loud` })) })) };
    const re = applyLayout(lab, "x", "wires");
    check("layout: labels in names follow the tubes", cues(re).every((i) => { const l = readLabel(re, i.name); return l !== null && "tubes" in l && tubesText(re, l.tubes) === tubesText(re, cueTubes(i)); }), true);
    check("layout: and the ones in notes", cues(re).filter((i) => cueTubes(i).length > 1 && !String(i.name).includes("+")).every((i) => i.notes === `Rack tubes ${tubesText(re, cueTubes(i))}. Loud`), true);
    check("layout: no name the script file refuses", validateLibrary(re).errors, []);
    check("layout: says how many wired cues move", showLayouts(lab, "x").layouts.map((l) => l.wired === l.moved), [true, true, true]);
    check("label: shells apart", ((l) => l && "tubes" in l && tubesText(lib0, l.tubes))(readLabel(lib0, "Shell (A1 + A5-A6)")), "A1, A5-A6");
    // too small, and spots that keep their own rack
    const small = { ...lib0, racks: [{ ...racks[0] }] };
    const s = showLayouts(small, "x").layouts;
    check("layout: what does not fit is said, the rest is placed", s.map((l) => [l.skipped.length > 0, whole(applyLayout(small, "x", l.kind))[0]]), [[true, 50], [true, 50], [true, 50]]);
    const spots = { ...lib0, shows: lib0.shows.map((x) => ({ ...x, positions: [{ id: "l", name: "L", x_m: -5 }, { id: "r", name: "R", x_m: 5 }], module_positions: [{ channel: 0, position_id: "l" }, { channel: 2, position_id: "r" }], inventory: x.inventory!.filter((i) => i.channel !== 1) })) };
    check("layout: a firing position keeps its own rack", (["wires", "types", "order"] as const).map((k) => cues(applyLayout(spots, "x", k)).every((i) => cueTubes(i).every((t) => t.rack_id === (i.channel === 0 ? "rack-a" : "rack-b")))), [true, true, true]);
    check("layout: no show, no harm", [applyLayout(lib0, "nope", "wires") === lib0, showLayouts(lib0, "nope").layouts.length], [true, 3]);
    // the assignment itself, against trying everything
    let bad = 0;
    for (let n = 0; n < 60; n++) {
      const cost = Array.from({ length: 4 }, (_, i) => Array.from({ length: 5 }, (_, j) => (n * 31 + i * i * 17 + j * 13 * (i + 1) + n * j * 7) % 23));
      const tryAll = (i: number, used: number[]): number => (i === 4 ? 0 : Math.min(...[0, 1, 2, 3, 4].filter((j) => !used.includes(j)).map((j) => cost[i][j] + tryAll(i + 1, [...used, j]))));
      const got = assign(cost);
      if (new Set(got).size !== 4 || got.reduce((a, j, i) => a + cost[i][j], 0) !== tryAll(0, [])) bad++;
    }
    check("assign: always the cheapest", bad, 0);
  }
  const r10 = { ...ra, rows: 1, cols: 3 };
  check("tube angle: straight unless set", [1, 2, 3].map((t) => tubeLean(r10, t)), [0, 0, 0]);
  check("tube angle: fan and lean", [1, 2, 3].map((t) => tubeLean({ ...r10, fan_deg: 20, lean_deg: 5 }, t)), [-15, 5, 25]);
}
{
  // a smaller rack keeps the numbers and flags what no longer fits
  const shrunk: Library = { ...loaded, racks: loaded.racks!.map((r) => (r.id === "rack-a" ? { ...r, rows: 4 } : r)) };
  const p = wirePlan(shrunk, "x");
  check("shrunk rack: tubes stay as assigned", tubesOf(shrunk, "c1-2"), "A49-A50, B1");
  check("shrunk rack: flagged", p.problems.map((x) => [x.item.id, x.kind, x.tubes.length]), [["c1-2", "range", 2]]);
  check("shrunk rack: valid, with a warning", [validateLibrary(shrunk).errors, validateLibrary(shrunk).warnings.filter((x) => /has only 40 tubes/.test(x)).length], [[], 2]);
  const fixed = clearTubes(shrunk, "x", p.problems);
  check("shrunk rack: only the bad ones taken out", [tubesOf(fixed, "c1-2"), tubesOf(fixed, "c0-1")], ["B1", "A1-A4"]);
  check("clear all", wirePlan(clearTubes(loaded, "x"), "x").byTube.size, 0);
}
{
  check("rack: used in", rackUses(loaded, "rack-a").map((u) => [u.show.id, u.tubes]), [["x", 6]]);
  const gone = removeRack(setRackSpot(loaded, "x", "rack-a", 0, "left", 1), "rack-a");
  check("rack: deleting takes its tubes and places, keeps the cues", [gone.racks!.length, tubesOf(gone, "c0-1"), tubesOf(gone, "c1-2"), showById(gone, "x")!.rack_modules, showById(gone, "x")!.inventory!.length], [1, "", "B1", [], 4]);
  check("rack: names and ids", [nextRackName(base), newRackId(base, "A"), newRackId(base, "Big one")], ["C", "rack-a-2", "rack-big-one"]);
}

// ---------------------------------------------------------------- validation (the same rules as validate_import.py)

const full = parseLibrary(clone(setShow(setRackSpot(loaded, "x", "rack-a", 0, "left", 0.5), { ...showById(setRackSpot(loaded, "x", "rack-a", 0, "left", 0.5), "x")!, wire_slack_m: 0.2 })));
check("valid", validateLibrary(full), { errors: [], warnings: [] });
type Loose = { racks: Record<string, unknown>[]; ematches: Record<string, unknown>[]; shows: { inventory: Record<string, unknown>[]; rack_modules: Record<string, unknown>[] }[] };
const msgs = (change: (x: Loose) => void) => {
  const x = clone(full) as unknown as Loose;
  change(x);
  return validateLibrary(x);
};
const T = (rack_id: string, tube: unknown) => ({ rack_id, tube });
const errors: [string, (x: Loose) => void, RegExp][] = [
  ["rack id twice", (x) => (x.racks[1].id = "rack-a"), /used twice/],
  ["rows 0", (x) => (x.racks[0].rows = 0), /rows/],
  ["cols 51", (x) => (x.racks[0].cols = 51), /cols/],
  ["rows 2.5", (x) => (x.racks[0].rows = 2.5), /rows/],
  ["spacing 0", (x) => (x.racks[0].spacing_m = 0), /spacing_m/],
  ["depth spacing", (x) => (x.racks[0].spacing_depth_m = "x"), /spacing_depth_m/],
  ["height", (x) => (x.racks[0].height_m = -1), /height_m/],
  ["corner", (x) => (x.racks[0].first_tube = "middle"), /first_tube/],
  ["numbering", (x) => (x.racks[0].numbering = "zigzag"), /numbering/],
  ["length 0", (x) => (x.ematches[0].length_m = 0), /length_m/],
  ["length twice", (x) => (x.ematches[0].length_m = 2), /listed twice/],
  ["count", (x) => (x.ematches[1].count = 1.5), /count/],
  ["racks not a list", (x) => ((x as unknown as { racks: unknown }).racks = {}), /not a list/],
  ["tube twice", (x) => (x.shows[0].inventory[0].tubes = [T("rack-a", 1), T("rack-a", 1)]), /already used/],
  ["tube of another cue", (x) => (x.shows[0].inventory[2].tubes = [T("rack-a", 1)]), /already used by Cue 0\/1/],
  ["tube 0", (x) => (x.shows[0].inventory[0].tubes = [T("rack-a", 0)]), /whole number 1/],
  ["tube without a rack", (x) => (x.shows[0].inventory[0].tubes = [{ tube: 1 }]), /rack_id/],
  ["side", (x) => (x.shows[0].rack_modules[0].side = "top"), /side/],
  ["lean", (x) => (x.racks[0].lean_deg = 60), /lean_deg/],
  ["fan", (x) => (x.racks[0].fan_deg = -5), /fan_deg/],
  ["gap", (x) => (x.shows[0].rack_modules[0].gap_m = -1), /gap_m/],
  ["rack module twice", (x) => x.shows[0].rack_modules.push({ rack_id: "rack-a", channel: 0 }), /placed twice/],
  ["rack gap", (x) => ((x.shows[0] as Record<string, unknown>).rack_gap_m = -1), /rack_gap_m/],
  ["slack", (x) => ((x.shows[0] as Record<string, unknown>).wire_slack_m = "x"), /wire_slack_m/],
];
for (const [what, change, re] of errors) check(`error: ${what}`, msgs(change).errors.some((e) => re.test(e)), true);
const warnings: [string, (x: Loose) => void, RegExp][] = [
  ["unknown rack", (x) => x.racks.pop(), /not in the racks list/],
  ["tubes and qty", (x) => (x.shows[0].inventory[0].qty = 2), /4 tubes but qty is 2/],
  ["same name", (x) => (x.racks[1].name = "a"), /same name/],
  ["no module", (x) => (x.shows[0].rack_modules[0].channel = 9), /no planned module on channel 9/],
];
for (const [what, change, re] of warnings) check(`warning: ${what}`, [msgs(change).errors, msgs(change).warnings.some((e) => re.test(e))], [[], true]);
{
  // the plan copes with broken data
  const x = clone(full) as unknown as Loose;
  x.racks[0].rows = "five";
  x.ematches[0].length_m = "long";
  x.shows[0].inventory[0].tubes = [null, 3, T("rack-a", 1), T("nope", 1)];
  check("plan: broken data does not throw", wirePlan(x as unknown as Library, "x").problems.some((p) => p.kind === "gone"), true);
}

// ---------------------------------------------------------------- CSV and stock, sync, copy, export, import

const stripped = clone(full) as Library;
delete stripped.racks;
delete stripped.ematches;
delete stripped.shows[0].rack_modules;
delete stripped.shows[0].wire_slack_m;
stripped.shows[0].inventory!.forEach((i) => delete i.tubes);
check("CSV: the same with and without racks", showCsv(full, showById(full, "x")!), showCsv(stripped, showById(stripped, "x")!));
const used = (lib: Library) => [...stockUsageByShow(lib)].map((u) => [u.item.id, u.used, u.left]);
check("stock: the same with and without racks", used(full), used(stripped));

const keys = ["ematch:1", "ematch:2", "rack:rack-a", "rack:rack-b", "rmod:x/0/rack-a"];
check("sync: every new item has a key", itemKeys(full).filter((k) => /^(rack|ematch|rmod):/.test(k)).sort(), keys);
check("sync: every change is seen", differingKeys(stripped, full).sort(), [...keys, "inv:x/c0-1", "inv:x/c1-2", "inv:x/c2-1", "show:x"].sort());
check("sync: names", keys.map((k) => describeKey(k, full, null)), ["E-matches of 1 m", "E-matches of 2 m", 'Rack "A"', 'Rack "B"', 'Module on channel 0 at rack "A" in "Xmas"']);
{
  const mine: Library = { ...full, racks: full.racks!.map((r) => (r.id === "rack-a" ? { ...r, height_m: 0.4 } : r)) };
  const theirs: Library = { ...full, racks: full.racks!.map((r) => (r.id === "rack-b" ? { ...r, height_m: 0.5 } : r)), ematches: [{ length_m: 1 }, { length_m: 2, count: 80 }] };
  const r = rebase(full, mine, theirs, differingKeys(full, mine));
  check("sync: two devices, two racks", [r.merged.racks!.map((x) => x.height_m), r.merged.ematches, r.conflicts.length], [[0.4, 0.5], theirs.ematches, 0]);
}
{
  const copy = newShow(full, "Copy", "x");
  check("copy: tubes, places and slack come along", [cueTubes(copy.inventory![0]).length, copy.rack_modules, copy.wire_slack_m], [4, full.shows[0].rack_modules, 0.2]);
}
const META = { appVersion: "9", rev: 1, date: "2026-12-21" };
const load = (text: string): ExportFile => {
  const r = readExport(text);
  if (r.ok !== true) throw new Error("not an export");
  return r.file;
};
{
  const withSpare: Library = { ...full, racks: [...full.racks!, { id: "rack-z", name: "Z", rows: 1, cols: 1 }] };
  const doc = exportShow(withSpare, "x", META)!;
  check("export: the racks used, not the e-matches owned", [(doc.racks as Rack[]).map((r) => r.id), "ematches" in doc], [["rack-a", "rack-b"], false]);
  const file = load(exportText(doc));
  const empty = applyExportFile(parseLibrary({ v: 1 }), file);
  check("export: into an empty library", [empty.errors, empty.lib.racks, empty.lib.shows[0]], [[], full.racks, full.shows[0]]);
  // the same rack under another id, and one of the same name but another size
  const other = parseLibrary({ v: 1, racks: [{ id: "mine", name: "a", rows: 5, cols: 10 }, { id: "rack-b", name: "B", rows: 2, cols: 2 }] });
  const kept = applyExportFile(other, file);
  check("import: matched by name, tubes follow; a different rack is kept", [
    kept.items.filter((i) => i.section === "racks").map((i) => i.action),
    kept.lib.racks!.map((r) => [r.id, r.rows]),
    cueTubes(kept.lib.shows[0].inventory![0])[0].rack_id,
    kept.lib.shows[0].rack_modules![0].rack_id,
  ], [["keep", "keep"], [["mine", 5], ["rack-b", 2]], "mine", "mine"]);
  const took = applyExportFile(other, file, new Set(["racks:rack-b"]));
  check("import: Replace takes the file's size, keeps the id", took.lib.racks!.map((r) => [r.id, r.rows]), [["mine", 5], ["rack-b", 5]]);
  const whole = load(exportText(exportLibrary(withSpare, META)));
  check("library export: round trip", applyExportFile(parseLibrary({ v: 1 }), whole).lib, withSpare);
  const counts = applyExportFile(parseLibrary({ v: 1, ematches: [{ length_m: 2, count: 5 }] }), whole).lib.ematches;
  check("library export: owned counts are not changed", counts, [{ length_m: 2, count: 5 }, { length_m: 1 }]);
}
{
  const paste = (doc: object) => {
    const f = findImport(JSON.stringify({ v: 1, ...doc }));
    if (!f.ok) throw new Error(f.error);
    return f.doc;
  };
  const r = applyImport(full, paste({ racks: [{ id: "rack-a", name: "A", rows: 5, cols: 10, height_m: 0.35 }], ematches: [{ length_m: 2, count: 80 }, { length_m: 3 }] }), "add");
  check("paste import: racks by id, e-matches by length", [r.errors, r.lib.racks!.map((x) => x.height_m ?? null), r.lib.ematches], [[], [0.35, null], [{ length_m: 1 }, { length_m: 2, count: 80 }, { length_m: 3 }]]);
  const shows = applyImport(full, paste({ shows: [{ id: "x", name: "Renamed", scene_ids: ["s"] }] }), "replace");
  check("paste import: replaced shows keep their tubes and places", [cueTubes(shows.lib.shows[0].inventory![0]).length, shows.lib.shows[0].rack_modules, shows.lib.shows[0].wire_slack_m], [4, full.shows[0].rack_modules, 0.2]);
}

console.log(`verify-racks: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
