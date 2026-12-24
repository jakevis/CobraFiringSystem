/**
 * Racks: which shell sits in which tube, where the modules stand, and which
 * e-match reaches (docs/scene-library.md, "Racks and wire"). Pure.
 *
 * The wire is an estimate: from the tube's top (the match goes into the
 * shell's fuse there) straight across to the module, down the rack's
 * height to the ground, plus slack.
 *
 * Nothing here changes the script file or the stock.
 */
import { Units, wireText } from "../lib/units";
import { showScenes } from "./csv";
import {
  cuePosition,
  cueQty,
  editShow,
  EmatchStock,
  InventoryItem,
  Library,
  moduleAt,
  moduleChannels,
  Rack,
  RackAngle,
  RACK_CORNERS,
  RACK_MAX,
  RACK_SIDES,
  RackModule,
  RackSide,
  setShow,
  Show,
  showById,
  showView,
  sortedEvents,
  stockById,
  TubeRef,
} from "./model";

/** Used where nothing is recorded; the app marks them as defaults to check. */
export const DEFAULT_SPACING_M = 0.075;
export const DEFAULT_HEIGHT_M = 0.3;
export const DEFAULT_GAP_M = 0.3;
export const DEFAULT_SLACK_M = 0.3;
export const DEFAULT_RACK_GAP_M = 0.3;
/** With no e-matches recorded: 1 m ones, plenty. */
export const DEFAULT_EMATCHES: EmatchStock[] = [{ length_m: 1 }];

const above0 = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const from0 = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const dim = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? Math.min(v, RACK_MAX) : 1);

// ---------------------------------------------------------------- racks

export const rackById = (lib: Library, id: unknown): Rack | null => (lib.racks ?? []).find((r) => r.id === id) ?? null;
export const rackSize = (r: Rack) => dim(r.rows) * dim(r.cols);
export const rackHeight = (r: Rack) => (above0(r.height_m) ? r.height_m : DEFAULT_HEIGHT_M);
export function rackSpacing(r: Rack): { across: number; depth: number } {
  const across = above0(r.spacing_m) ? r.spacing_m : DEFAULT_SPACING_M;
  return { across, depth: above0(r.spacing_depth_m) ? r.spacing_depth_m : across };
}

/** Tube number -> its place: `row` 0 is the front row, `col` 0 the left. Null when the rack has no such tube. */
export function tubePlace(r: Rack, tube: number): { row: number; col: number } | null {
  const [rows, cols] = [dim(r.rows), dim(r.cols)];
  if (!Number.isInteger(tube) || tube < 1 || tube > rows * cols) return null;
  const i = tube - 1;
  const [a, b] = r.numbering === "columns" ? [i % rows, Math.floor(i / rows)] : [Math.floor(i / cols), i % cols];
  const corner = r.first_tube && RACK_CORNERS.includes(r.first_tube) ? r.first_tube : "front-left";
  return { row: corner.startsWith("back") ? rows - 1 - a : a, col: corner.endsWith("right") ? cols - 1 - b : b };
}

/** The tube numbers as they lie on the ground: front row first, each left to right. */
export function rackGrid(r: Rack): number[][] {
  const grid = Array.from({ length: dim(r.rows) }, () => new Array<number>(dim(r.cols)).fill(0));
  for (let n = 1; n <= rackSize(r); n++) {
    const p = tubePlace(r, n)!;
    grid[p.row][p.col] = n;
  }
  return grid;
}

/** A, B, C... then "Rack 27": the first name no rack has. */
export function nextRackName(lib: Library): string {
  const used = new Set((lib.racks ?? []).map((r) => String(r.name).trim().toLowerCase()));
  for (let i = 0; i < 26; i++) if (!used.has(String.fromCharCode(97 + i))) return String.fromCharCode(65 + i);
  for (let n = 27; ; n++) if (!used.has(`rack ${n}`)) return `Rack ${n}`;
}

/** A short id from the name ("rack-a"): every loaded tube repeats it, so it is kept small. */
export function newRackId(lib: Library, name: string): string {
  const base = `rack-${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "x"
  }`;
  const used = new Set((lib.racks ?? []).map((r) => r.id));
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!used.has(id)) return id;
  }
}

export function setRack(lib: Library, rack: Rack): Library {
  const list = lib.racks ?? [];
  return { ...lib, racks: list.some((r) => r.id === rack.id) ? list.map((r) => (r.id === rack.id ? rack : r)) : [...list, rack] };
}

/** The shows with shells in this rack, and how many. */
export function rackUses(lib: Library, rackId: string): { show: Show; tubes: number }[] {
  return lib.shows
    .map((show) => ({ show, tubes: (show.inventory ?? []).reduce((n, i) => n + cueTubes(i).filter((t) => t.rack_id === rackId).length, 0) }))
    .filter((u) => u.tubes > 0);
}

/** Removes a rack, and in every show its loaded tubes and module places. The cues stay. */
export function removeRack(lib: Library, rackId: string): Library {
  return {
    ...lib,
    racks: (lib.racks ?? []).filter((r) => r.id !== rackId),
    shows: lib.shows.map((s) => {
      const next = { ...s };
      if (s.inventory?.some((i) => cueTubes(i).some((t) => t.rack_id === rackId)))
        next.inventory = s.inventory.map((i) => withTubes(i, cueTubes(i).filter((t) => t.rack_id !== rackId)));
      if (s.rack_modules?.some((m) => m.rack_id === rackId)) next.rack_modules = s.rack_modules.filter((m) => m.rack_id !== rackId);
      if (s.rack_angles?.some((m) => m.rack_id === rackId)) next.rack_angles = s.rack_angles.filter((m) => m.rack_id !== rackId);
      return next;
    }),
  };
}

// ---------------------------------------------------------------- tubes on cues

/** A cue's tubes, read tolerantly. */
export function cueTubes(item: { tubes?: unknown } | null | undefined): TubeRef[] {
  return Array.isArray(item?.tubes)
    ? item.tubes.filter((t): t is TubeRef => typeof t === "object" && t !== null && typeof t.rack_id === "string" && typeof t.tube === "number")
    : [];
}

export function withTubes(item: InventoryItem, tubes: TubeRef[]): InventoryItem {
  const next = { ...item };
  if (tubes.length) next.tubes = tubes;
  else delete next.tubes;
  return next;
}

export const tubeKey = (t: TubeRef) => `${t.rack_id}/${t.tube}`;

/** Tubes in rack order, then by number. */
export function sortTubes(lib: Library, tubes: TubeRef[]): TubeRef[] {
  const order = new Map((lib.racks ?? []).map((r, i) => [r.id, i]));
  const at = (t: TubeRef) => order.get(t.rack_id) ?? order.size;
  return [...tubes].sort((a, b) => at(a) - at(b) || a.rack_id.localeCompare(b.rack_id) || a.tube - b.tube);
}

/** "A49-A50, B1". A rack that is gone reads "?". */
export function tubesText(lib: Library, tubes: TubeRef[]): string {
  const out: string[] = [];
  const list = sortTubes(lib, tubes);
  for (let i = 0; i < list.length; ) {
    let j = i;
    while (j + 1 < list.length && list[j + 1].rack_id === list[i].rack_id && list[j + 1].tube === list[j].tube + 1) j++;
    const name = rackById(lib, list[i].rack_id)?.name ?? "?";
    const label = (n: number) => (/\d$/.test(name) ? `${name} no. ${n}` : `${name}${n}`);
    out.push(i === j ? label(list[i].tube) : `${label(list[i].tube)}-${/\d$/.test(name) ? "" : name}${list[j].tube}`);
    i = j + 1;
  }
  return out.join(", ");
}

/** A cue's name without the tube label ("Gold crown (A1-A4)" -> "Gold crown"). */
export const plainName = (name: string) => name.replace(/\s*\([^()]*\d\)\s*$/, "").trim() || name;

/** What a cue's shells are, for colours and counts: the stock item, else the name. */
export function shellType(lib: Library, item: InventoryItem): { key: string; name: string } {
  const s = stockById(lib, item.stock_id);
  if (s) return { key: s.id, name: s.name };
  const name = plainName(String(item.name ?? "?"));
  return { key: `name:${name.toLowerCase()}`, name };
}

/** Whether a cue's firework goes in a rack: a shell by its stock category, else by the words in its name. */
export function isShellCue(lib: Library, item: InventoryItem): boolean {
  if (cueTubes(item).length) return true;
  const cat = stockById(lib, item.stock_id)?.category;
  if (typeof cat === "string" && cat.trim()) return cat.trim().toLowerCase() === "shell";
  const name = String(item.name ?? "");
  return /\b(shells?|canisters?|break)\b/i.test(name) && !/\b(cakes?|\d+\s?s|\d+ shots?)\b/i.test(name);
}

// ---------------------------------------------------------------- modules beside racks

/** The first channel of the planned module covering a channel (the channel itself when none does). */
export const moduleChannelOf = (view: Library, channel: number) => moduleAt(view, channel)?.module.channel ?? channel;

export interface RackSpot {
  side: RackSide;
  gap: number;
  /** Nothing recorded: the default place. */
  assumed: boolean;
}

export function rackSpot(show: Show | null, rackId: string, moduleChannel: number): RackSpot {
  const m = (show?.rack_modules ?? []).find((x) => x.rack_id === rackId && x.channel === moduleChannel);
  return {
    side: m?.side && RACK_SIDES.includes(m.side) ? m.side : "front",
    gap: from0(m?.gap_m) ? m.gap_m : DEFAULT_GAP_M,
    assumed: !m,
  };
}

export function setRackSpot(lib: Library, showId: string, rackId: string, channel: number, side: RackSide, gap: number): Library {
  const show = showById(lib, showId);
  if (!show) return lib;
  const list = show.rack_modules ?? [];
  const same = (m: RackModule) => m.rack_id === rackId && m.channel === channel;
  const entry: RackModule = { ...(list.find(same) ?? {}), rack_id: rackId, channel, side, gap_m: gap };
  // a module between two racks has a place at each (the front of one, the back of the other): the others stay
  return setShow(lib, { ...show, rack_modules: list.some(same) ? list.map((m) => (same(m) ? entry : m)) : [...list, entry] });
}

/** The module no longer stands at this rack. */
export function clearRackSpot(lib: Library, showId: string, rackId: string, channel: number): Library {
  const show = showById(lib, showId);
  if (!show?.rack_modules) return lib;
  return setShow(lib, { ...show, rack_modules: show.rack_modules.filter((m) => m.rack_id !== rackId || m.channel !== channel) });
}

/** Angles of a rack, degrees. */
export interface Angles {
  lean: number;
  fan: number;
}
const degrees = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const anglesOf = (x: Rack | RackAngle): Angles => ({ lean: degrees(x.lean_deg), fan: degrees(x.fan_deg) });

/** A rack's angles in a show (or show view): the show's own, else the rack's. */
export function rackAngles(r: Rack, show: { rack_angles?: RackAngle[] } | null | undefined): Angles & { own: boolean } {
  const own = show?.rack_angles?.find((a) => a.rack_id === r.id);
  return { ...anglesOf(own ?? r), own: !!own };
}

/** Sets a rack's angles in one show; null: back to the rack's own. */
export function setShowRackAngles(lib: Library, showId: string, rackId: string, angles: Angles | null): Library {
  const show = showById(lib, showId);
  if (!show || (!angles && !show.rack_angles)) return lib;
  const rest = (show.rack_angles ?? []).filter((a) => a.rack_id !== rackId);
  if (!angles) return setShow(lib, { ...show, rack_angles: rest });
  const entry: RackAngle = { rack_id: rackId, ...(angles.lean ? { lean_deg: angles.lean } : {}), ...(angles.fan ? { fan_deg: angles.fan } : {}) };
  return setShow(lib, { ...show, rack_angles: [...rest, entry] });
}

/** "Straight up", "Leans 20° left, fan 10°". */
export function anglesText(a: Angles): string {
  const parts = [...(a.lean ? [`leans ${Math.abs(a.lean)}° ${a.lean < 0 ? "left" : "right"}`] : []), ...(a.fan ? [`fan ${a.fan}°`] : [])];
  const text = parts.join(", ") || "straight up";
  return text[0].toUpperCase() + text.slice(1);
}

/** The angle a tube leans sideways, degrees from straight up (negative: to the left, seen from the front). */
export function tubeLean(r: Rack, tube: number, angles: Angles = anglesOf(r)): number {
  const p = tubePlace(r, tube);
  if (!p) return 0;
  const out = dim(r.cols) > 1 ? (2 * p.col) / (dim(r.cols) - 1) - 1 : 0;
  return Math.min(80, Math.max(-80, angles.lean + angles.fan * out));
}

export const showRackGap = (show: Show | null) => (from0(show?.rack_gap_m) ? show.rack_gap_m : DEFAULT_RACK_GAP_M);

/** The rack a module serves the racks it has no place at from: of those with a recorded place (else of all it serves), the one with most of its tubes. */
function homeRack(show: Show | null, channel: number, tubes: Map<string, number>): string {
  const placed = (show?.rack_modules ?? []).filter((m) => m.channel === channel && tubes.has(m.rack_id)).map((m) => m.rack_id);
  const from = placed.length ? placed : [...tubes.keys()];
  return from.reduce((a, b) => (tubes.get(b)! > tubes.get(a)! ? b : a));
}

/** Left edge of each rack, standing in a row with their fronts in line. */
export function rackRow(racks: Rack[], gap: number): Map<string, number> {
  const at = new Map<string, number>();
  let x = 0;
  for (const r of racks) {
    at.set(r.id, x);
    x += dim(r.cols) * rackSpacing(r).across + gap;
  }
  return at;
}

export const showSlack = (show: Show | null) => (from0(show?.wire_slack_m) ? show.wire_slack_m : DEFAULT_SLACK_M);

// ---------------------------------------------------------------- wire

/**
 * Wire needed from a tube's top to a module at `side`, `gap` from the edge of
 * the rack it stands at (`home`, whose left edge is `homeX` from this rack's), on its middle.
 */
export function neededLength(r: Rack, tube: number, side: RackSide, gap: number, slack: number, home: Rack = r, homeX = 0): number {
  const p = tubePlace(r, tube);
  if (!p) return NaN;
  const { across, depth } = rackSpacing(r);
  const x = (p.col + 0.5) * across;
  const y = (p.row + 0.5) * depth;
  const s = rackSpacing(home);
  const [w, d] = [dim(home.cols) * s.across, dim(home.rows) * s.depth];
  const mx = homeX + (side === "left" ? -gap : side === "right" ? w + gap : w / 2);
  const my = side === "front" ? -gap : side === "back" ? d + gap : d / 2;
  return Math.round((Math.hypot(x - mx, y - my) + rackHeight(r) + slack) * 1000) / 1000;
}

/** The recorded lengths, shortest first, one entry per length (none recorded: 1 m, plenty). */
export function ematchLengths(lib: Library): { length_m: number; count: number | null }[] {
  const by = new Map<number, number | null>();
  for (const e of lib.ematches ?? []) {
    if (!above0(e.length_m)) continue;
    const n = typeof e.count === "number" && Number.isInteger(e.count) && e.count >= 0 ? e.count : null;
    const had = by.get(e.length_m);
    by.set(e.length_m, had === undefined ? n : had === null || n === null ? null : had + n);
  }
  if (!by.size) for (const e of DEFAULT_EMATCHES) by.set(e.length_m, null);
  return [...by].map(([length_m, count]) => ({ length_m, count })).sort((a, b) => a.length_m - b.length_m);
}

/** Which match a tube gets: `base` metres (null: none left), and wire spliced on (0: none). */
export interface Wire {
  base: number | null;
  splice: number;
}

const EPS = 1e-9;
const up10 = (m: number) => Math.max(1, Math.ceil(m * 10 - 1e-6)) / 10;

/**
 * Hands out the matches. Each tube takes the shortest length that reaches.
 * When a length runs out, the farthest tubes it reaches get it, and the
 * others move on to the next length; what no length is left for is spliced
 * onto the longest match still to be had.
 */
export function assignWires(needs: number[], lengths: { length_m: number; count: number | null }[]): Wire[] {
  const out: (Wire | null)[] = needs.map(() => null);
  const left = lengths.map((l) => l.count ?? Infinity);
  const far = needs.map((_, i) => i).sort((a, b) => needs[b] - needs[a] || a - b);
  lengths.forEach((l, k) => {
    for (const i of far) {
      if (left[k] <= 0) break;
      if (out[i] || needs[i] > l.length_m + EPS) continue;
      out[i] = { base: l.length_m, splice: 0 };
      left[k]--;
    }
  });
  for (const i of far) {
    if (out[i]) continue;
    let k = lengths.length - 1;
    while (k >= 0 && left[k] <= 0) k--;
    if (k < 0) out[i] = { base: null, splice: 0 };
    else {
      left[k]--;
      out[i] = { base: lengths[k].length_m, splice: up10(needs[i] - lengths[k].length_m) };
    }
  }
  return out as Wire[];
}

export interface LoadedTube {
  rack: Rack;
  tube: number;
  item: InventoryItem;
  type: string;
  /** First channel of the module it is wired to. */
  module: number;
  need: number;
  /** The rack its module stands at, and that rack's left edge seen from this one's. */
  home: Rack;
  homeX: number;
  wire: Wire;
}

export interface WireCounts {
  /** Per length used without a splice, shortest first. */
  plain: { length_m: number; n: number }[];
  /** Tubes that need wire spliced on. */
  splice: number;
  /** Tubes no match is left for. */
  none: number;
}

export interface RackPlan {
  rack: Rack;
  loaded: LoadedTube[];
  types: { key: string; name: string; n: number }[];
  counts: WireCounts;
  modules: { channel: number; label: string; spot: RackSpot; home: Rack; /** Where to draw it at this rack: the end nearest the rack it stands at, or its side there. */ draw: RackSide; tubes: number; longer: number }[];
}

export interface TubeProblem {
  item: InventoryItem;
  /** gone: the rack was deleted; range: the rack has no such tube; taken: another cue has it; count: tubes and shells differ. */
  kind: "gone" | "range" | "taken" | "count";
  text: string;
  /** The tubes that cannot be used (not for count). */
  tubes: TubeRef[];
}

export interface WirePlan {
  racks: RackPlan[];
  /** By tubeKey. */
  byTube: Map<string, LoadedTube>;
  /** Shell types in first-seen order (rack by rack), for the legend. */
  types: { key: string; name: string; n: number }[];
  counts: WireCounts;
  /** Per recorded length: how many this show takes (spliced ones too) and how many are owned (null: plenty). */
  matches: { length_m: number; used: number; owned: number | null }[];
  problems: TubeProblem[];
  /** Shell cues with no tubes. */
  unplaced: InventoryItem[];
  /** Pieces on cues that do not go in a rack (cakes): a match each, not worked out here. */
  others: number;
  shortest: number;
  slack: number;
  rackGap: number;
  /** A module serves a rack it has no place at, so the space between racks counts. */
  shared: boolean;
}

const cueOrder = (a: InventoryItem, b: InventoryItem) => a.channel - b.channel || a.cue - b.cue;

function countWires(list: LoadedTube[]): WireCounts {
  const plain = new Map<number, number>();
  let splice = 0;
  let none = 0;
  for (const { wire } of list) {
    if (wire.base === null) none++;
    else if (wire.splice > 0) splice++;
    else plain.set(wire.base, (plain.get(wire.base) ?? 0) + 1);
  }
  return { plain: [...plain].map(([length_m, n]) => ({ length_m, n })).sort((a, b) => a.length_m - b.length_m), splice, none };
}

const tally = (list: LoadedTube[], names: Map<string, string>) => {
  const n = new Map<string, number>();
  for (const t of list) n.set(t.type, (n.get(t.type) ?? 0) + 1);
  return [...n].map(([key, k]) => ({ key, name: names.get(key) ?? key, n: k }));
};

export function moduleLabel(view: Library, channel: number): string {
  const m = moduleAt(view, channel)?.module;
  if (!m) return `Ch ${channel}`;
  return `${[m.type, m.name].filter(Boolean).join(" ")} · Ch ${moduleChannels(m).join("-")}`;
}

/** The whole loading map of a show: every loaded tube with its wire, counts per rack and in all, and what is wrong. */
export function wirePlan(lib: Library, showId: string | null): WirePlan {
  const show = showById(lib, showId);
  const view = showView(lib, showId);
  const slack = showSlack(show);
  const lengths = ematchLengths(lib);
  const shortest = lengths[0].length_m;
  const items = [...view.inventory].sort(cueOrder);
  const byTube = new Map<string, LoadedTube>();
  const names = new Map<string, string>();
  const problems: TubeProblem[] = [];
  const unplaced: InventoryItem[] = [];
  let others = 0;
  for (const item of items) {
    const tubes = sortTubes(lib, cueTubes(item));
    if (!tubes.length) {
      if (isShellCue(lib, item)) unplaced.push(item);
      else others += cueQty(item);
      continue;
    }
    const type = shellType(lib, item);
    names.set(type.key, type.name);
    const module = moduleChannelOf(view, item.channel);
    const bad: Record<"gone" | "range" | "taken", TubeRef[]> = { gone: [], range: [], taken: [] };
    for (const t of tubes) {
      const rack = rackById(lib, t.rack_id);
      if (!rack) bad.gone.push(t);
      else if (!tubePlace(rack, t.tube)) bad.range.push(t);
      else if (byTube.has(tubeKey(t))) bad.taken.push(t);
      else {
        byTube.set(tubeKey(t), { rack, tube: t.tube, item, type: type.key, module, need: 0, home: rack, homeX: 0, wire: { base: null, splice: 0 } });
      }
    }
    if (bad.gone.length) problems.push({ item, kind: "gone", tubes: bad.gone, text: "Its rack was deleted" });
    if (bad.range.length) problems.push({ item, kind: "range", tubes: bad.range, text: `${tubesText(lib, bad.range)}: the rack has no such tube` });
    if (bad.taken.length) problems.push({ item, kind: "taken", tubes: bad.taken, text: `${tubesText(lib, bad.taken)}: another cue is in it` });
    const qty = cueQty(item);
    if (tubes.length !== qty)
      problems.push({ item, kind: "count", tubes: [], text: `${qty} shell${qty === 1 ? "" : "s"} but ${tubes.length} tube${tubes.length === 1 ? "" : "s"}` });
  }
  const all = [...byTube.values()];
  const rackGap = showRackGap(show);
  const row = rackRow((lib.racks ?? []).filter((r) => all.some((t) => t.rack.id === r.id)), rackGap);
  const homes = new Map<number, Rack>();
  for (const channel of new Set(all.map((t) => t.module))) {
    const per = new Map<string, number>();
    for (const t of all) if (t.module === channel) per.set(t.rack.id, (per.get(t.rack.id) ?? 0) + 1);
    homes.set(channel, rackById(lib, homeRack(show, channel, per))!);
  }
  for (const t of all) {
    const here = (show?.rack_modules ?? []).some((m) => m.channel === t.module && m.rack_id === t.rack.id);
    t.home = here ? t.rack : homes.get(t.module)!;
    t.homeX = row.get(t.home.id)! - row.get(t.rack.id)!;
    const spot = rackSpot(show, t.home.id, t.module);
    t.need = neededLength(t.rack, t.tube, spot.side, spot.gap, slack, t.home, t.homeX);
  }
  const shared = all.some((t) => t.home.id !== t.rack.id);
  const wires = assignWires(
    all.map((t) => t.need),
    lengths,
  );
  all.forEach((t, i) => (t.wire = wires[i]));

  const racks: RackPlan[] = (lib.racks ?? [])
    .map((rack) => {
      const loaded = all.filter((t) => t.rack.id === rack.id).sort((a, b) => a.tube - b.tube);
      const channels = [...new Set(loaded.map((t) => t.module))].sort((a, b) => a - b);
      return {
        rack,
        loaded,
        types: tally(loaded, names),
        counts: countWires(loaded),
        modules: channels.map((channel) => {
          const mine = loaded.filter((t) => t.module === channel);
          const { home, homeX } = mine[0];
          const spot = rackSpot(show, home.id, channel);
          return {
            channel,
            label: moduleLabel(view, channel),
            spot,
            home,
            draw: home.id === rack.id ? spot.side : homeX < 0 ? "left" : "right",
            tubes: mine.length,
            longer: mine.filter((t) => t.need > shortest + EPS).length,
          };
        }),
      };
    })
    .filter((r) => r.loaded.length > 0);
  return {
    racks,
    byTube,
    types: tally(
      racks.flatMap((r) => r.loaded),
      names,
    ),
    counts: countWires(all),
    matches: lengths.map((l) => ({ length_m: l.length_m, used: all.filter((t) => t.wire.base === l.length_m).length, owned: l.count })),
    problems,
    unplaced,
    others,
    shortest,
    slack,
    rackGap,
    shared,
  };
}

/** For each side of its rack (`rackId`) the module could be on: how many of the tubes wired to it there need more than the shortest match, and the longest wire. */
export function sideOptions(plan: WirePlan, rackId: string, channel: number, gap: number): { side: RackSide; longer: number; longest: number }[] {
  const all = plan.racks.flatMap((r) => r.loaded).filter((t) => t.module === channel);
  const home = all.filter((t) => t.home.id === rackId);
  // not standing there yet: that rack's own shells, as if it did
  const mine = home.length ? home : all.filter((t) => t.rack.id === rackId).map((t) => ({ ...t, home: t.rack, homeX: 0 }));
  return RACK_SIDES.map((side) => {
    const needs = mine.map((t) => neededLength(t.rack, t.tube, side, gap, plan.slack, t.home, t.homeX));
    return { side, longer: needs.filter((n) => n > plan.shortest + EPS).length, longest: Math.max(0, ...needs) };
  });
}

// ---------------------------------------------------------------- wire in words

/** "2 m", "1 m + 0.4 m" (a 1 m match with 0.4 m spliced on), "no match left". */
export function wireLabel(w: Wire, u: Units): string {
  if (w.base === null) return "no match left";
  return w.splice > 0 ? `${w.base} m + ${wireText(w.splice, u)}` : `${w.base} m`;
}

/** "34 × 1 m, 14 × 2 m, 2 to splice". */
export function countsText(c: WireCounts): string {
  return [...c.plain.map((p) => `${p.n} × ${p.length_m} m`), c.splice ? `${c.splice} to splice` : "", c.none ? `${c.none} with no match left` : ""].filter(Boolean).join(", ");
}

/** The wires of one cue: "2 m" when they are all alike, else "3 × 1 m, 2 m". Empty with no usable tubes. */
export function cueWireText(plan: WirePlan, item: InventoryItem, u: Units): string {
  const by = new Map<string, number>();
  for (const t of cueTubes(item)) {
    const l = plan.byTube.get(tubeKey(t));
    if (l && l.item.id === item.id) by.set(wireLabel(l.wire, u), (by.get(wireLabel(l.wire, u)) ?? 0) + 1);
  }
  const parts = [...by];
  return parts.map(([label, n]) => (parts.length === 1 || n === 1 ? label : `${n} × ${label}`)).join(", ");
}

// ---------------------------------------------------------------- filling tubes

export interface TubeFill {
  fill: { item: InventoryItem; tubes: TubeRef[] }[];
  skipped: { item: InventoryItem; why: string }[];
}

type Label = { tubes: TubeRef[] } | { error: string };

/**
 * The tube label in a cue's name: "(A4)", "(A1-A4)", "(A1-4)", "(A49-B1)"
 * (through the end of A into the next rack in the list). Null when the name
 * has none.
 */
export function readLabel(lib: Library, name: string): Label | null {
  const racks = lib.racks ?? [];
  const m = /\(([^()]*\d)\)\s*$/.exec(name);
  if (!m) return null;
  const text = m[1].trim();
  const one = (s: string): TubeRef | null => {
    const t = s.trim().toLowerCase();
    // the longest rack name first, so "Rack 1" wins over "Rack"
    for (const r of [...racks].sort((a, b) => b.name.length - a.name.length)) {
      const n = r.name.trim().toLowerCase();
      if (!t.startsWith(n)) continue;
      const rest = t.slice(n.length);
      if (/^\s*\d+$/.test(rest) && !(/\d$/.test(n) && /^\d/.test(rest))) return { rack_id: r.id, tube: Number(rest) };
    }
    return null;
  };
  const why = (refs: TubeRef[]): string | null => {
    const out = refs.find((t) => !tubePlace(rackById(lib, t.rack_id)!, t.tube));
    return out ? `${text}: rack ${rackById(lib, out.rack_id)!.name} has only ${rackSize(rackById(lib, out.rack_id)!)} tubes` : null;
  };
  // "(A1 + A5-A6)": a cue whose shells are apart (a comma cannot be in a name)
  if (/[+,]/.test(text)) {
    const parts = text.split(/[+,]/).map((s) => readLabel(lib, `(${s.trim()})`) ?? { error: `${text}: no rack with that name` });
    const bad = parts.find((p) => "error" in p);
    return bad ?? { tubes: parts.flatMap((p) => ("tubes" in p ? p.tubes : [])) };
  }
  const single = one(text);
  if (single) {
    const e = why([single]);
    return e ? { error: e } : { tubes: [single] };
  }
  for (let i = 1; i < text.length - 1; i++) {
    if (!/[-\u2013]/.test(text[i])) continue;
    const a = one(text.slice(0, i));
    const tail = text.slice(i + 1).trim();
    const b = a && /^\d+$/.test(tail) ? { rack_id: a.rack_id, tube: Number(tail) } : one(tail);
    if (!a || !b) continue;
    const e = why([a, b]);
    if (e) return { error: e };
    const [ia, ib] = [racks.findIndex((r) => r.id === a.rack_id), racks.findIndex((r) => r.id === b.rack_id)];
    if (ib < ia || (ia === ib && b.tube < a.tube)) return { error: `${text}: runs backwards` };
    const tubes: TubeRef[] = [];
    for (let k = ia; k <= ib; k++) {
      const [lo, hi] = [k === ia ? a.tube : 1, k === ib ? b.tube : rackSize(racks[k])];
      for (let t = lo; t <= hi; t++) tubes.push({ rack_id: racks[k].id, tube: t });
    }
    return { tubes };
  }
  return { error: `${text}: no rack with that name` };
}

const usedTubes = (view: Library) => new Set(view.inventory.flatMap((i) => cueTubes(i).map(tubeKey)));

/** Tubes for the cues that have none, read from the labels in their names. Cues that already have tubes are left alone. */
export function fillFromLabels(lib: Library, showId: string): TubeFill {
  const view = showView(lib, showId);
  const used = usedTubes(view);
  const out: TubeFill = { fill: [], skipped: [] };
  for (const item of [...view.inventory].sort(cueOrder)) {
    if (cueTubes(item).length) continue;
    const label = readLabel(lib, String(item.name ?? ""));
    if (!label) {
      if (isShellCue(lib, item)) out.skipped.push({ item, why: "no tubes in its name" });
      continue;
    }
    if ("error" in label) {
      if (isShellCue(lib, item)) out.skipped.push({ item, why: label.error });
      continue;
    }
    const clash = label.tubes.filter((t) => used.has(tubeKey(t)));
    if (clash.length) {
      out.skipped.push({ item, why: `${tubesText(lib, clash)}: another cue is in it` });
      continue;
    }
    label.tubes.forEach((t) => used.add(tubeKey(t)));
    out.fill.push({ item, tubes: label.tubes });
  }
  return out;
}

/** The show's cues in the order they fire (first use; ties in list order), then the cues no scene uses. */
export function firingOrder(lib: Library, show: Show): InventoryItem[] {
  const at = new Map((show.inventory ?? []).map((i) => [`${i.channel}/${i.cue}`, i]));
  const seen = new Set<InventoryItem>();
  for (const s of showScenes(lib, show))
    for (const e of sortedEvents(s.events)) {
      const i = at.get(`${e.channel}/${e.cue}`);
      if (i) seen.add(i);
    }
  return [...seen, ...(show.inventory ?? []).filter((i) => !seen.has(i)).sort(cueOrder)];
}

/**
 * Tubes for the shell cues that have none, in firing order. Cues at
 * different firing positions never share a rack: each position, left to
 * right, takes the racks its own cues already use, then the next free ones.
 */
export function fillInOrder(lib: Library, showId: string): TubeFill {
  const out: TubeFill = { fill: [], skipped: [] };
  const show = showById(lib, showId);
  if (!show) return out;
  const view = showView(lib, showId);
  const racks = lib.racks ?? [];
  const used = usedTubes(view);
  const place = (i: InventoryItem) => cuePosition(view, i.channel, i.cue)?.position.id ?? "";
  const owner = new Map<string, string>();
  for (const i of view.inventory) for (const t of cueTubes(i)) if (!owner.has(t.rack_id)) owner.set(t.rack_id, place(i));
  const cues = firingOrder(lib, show).filter((i) => !cueTubes(i).length && isShellCue(lib, i));
  const places = [...(view.positions ?? []).map((p) => p.id), ""];
  for (const p of places) {
    const mine = cues.filter((i) => place(i) === p);
    const free: TubeRef[] = [];
    const take = (r: Rack) => {
      for (let n = 1; n <= rackSize(r); n++) if (!used.has(`${r.id}/${n}`)) free.push({ rack_id: r.id, tube: n });
    };
    const total = mine.reduce((n, i) => n + cueQty(i), 0);
    for (const r of racks) if (owner.get(r.id) === p) take(r);
    for (const r of racks) {
      if (free.length >= total) break;
      if (owner.has(r.id)) continue;
      owner.set(r.id, p);
      take(r);
    }
    for (const item of mine) {
      const q = cueQty(item);
      if (free.length < q) out.skipped.push({ item, why: "no room left in the racks" });
      else out.fill.push({ item, tubes: free.splice(0, q) });
    }
  }
  return out;
}

/** Writes a fill into the show, only where a cue still has no tubes. */
export function applyFill(lib: Library, showId: string, fill: TubeFill["fill"]): Library {
  const by = new Map(fill.map((f) => [f.item.id, f.tubes]));
  return editShow(lib, showId, (v) => ({
    ...v,
    inventory: v.inventory.map((i) => (by.has(i.id) && !cueTubes(i).length ? withTubes(i, by.get(i.id)!) : i)),
  }));
}

/** Takes tubes off the show's cues: all of them, or only the ones in `only`. */
export function clearTubes(lib: Library, showId: string, only?: TubeProblem[]): Library {
  return editShow(lib, showId, (v) => ({
    ...v,
    inventory: v.inventory.map((i) => {
      if (!cueTubes(i).length) return i;
      if (!only) return withTubes(i, []);
      const bad = new Set(only.filter((p) => p.item.id === i.id).flatMap((p) => p.tubes.map(tubeKey)));
      return bad.size ? withTubes(i, cueTubes(i).filter((t) => !bad.has(tubeKey(t)))) : i;
    }),
  }));
}
