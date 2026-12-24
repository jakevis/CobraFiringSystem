/**
 * Which shell goes in which tube, for a whole show: fewest longer wires,
 * shells of a kind together, or in firing order. Only the tubes change;
 * cues, timing and scripts stay as they are. Each firing position keeps to
 * its own racks.
 */
import { cuePosition, cueQty, editShow, InventoryItem, Library, Rack, Show, showById, showView, TubeRef } from "./model";
import {
  cueTubes,
  ematchLengths,
  firingOrder,
  isShellCue,
  moduleChannelOf,
  neededLength,
  rackById,
  rackRow,
  rackSize,
  rackSpot,
  readLabel,
  shellType,
  showRackGap,
  showSlack,
  sortTubes,
  tubeKey,
  tubePlace,
  tubesText,
  WirePlan,
  wirePlan,
  withTubes,
} from "./racks";

export type LayoutKind = "wires" | "types" | "order";
export const LAYOUT_KINDS: LayoutKind[] = ["wires", "types", "order"];

/** Tubes per cue id. */
type Tubes = Map<string, TubeRef[]>;

export interface LayoutFacts {
  /** Tubes that need more than the shortest e-match. */
  longer: number;
  /** How often the kind of shell changes from one tube to the next. */
  changes: number;
}

export interface Layout extends LayoutFacts {
  kind: LayoutKind;
  tubes: Tubes;
  /** Cues that do not fit in the racks. */
  skipped: InventoryItem[];
  /** Cues whose tubes change, and how many of those are ticked as wired. */
  moved: number;
  wired: number;
}

export interface ShowLayouts {
  now: LayoutFacts;
  /** Some shells are in tubes already. */
  loaded: boolean;
  layouts: Layout[];
}

/** Firing positions that share no rack: their shell cues in firing order, and the racks they fill. */
interface Group {
  cues: InventoryItem[];
  racks: Rack[];
}

/** Each position keeps the racks it uses now, then takes free ones, left to right, until its shells fit. */
function groupsOf(lib: Library, show: Show, view: Library): { groups: Group[]; skipped: InventoryItem[] } {
  const racks = lib.racks ?? [];
  const cues = firingOrder(lib, show).filter((i) => cueQty(i) > 0 && isShellCue(lib, i));
  const place = (i: InventoryItem) => cuePosition(view, i.channel, i.cue)?.position.id ?? "";
  let groups: { places: Set<string>; racks: Set<string> }[] = [];
  for (const p of [...(view.positions ?? []).map((x) => x.id), ""]) {
    const mine = cues.filter((i) => place(i) === p);
    if (!mine.length) continue;
    const g = { places: new Set([p]), racks: new Set(mine.flatMap((i) => cueTubes(i).map((t) => t.rack_id)).filter((id) => racks.some((r) => r.id === id))) };
    // positions that share a rack are laid out together
    for (const o of groups.filter((x) => [...x.racks].some((id) => g.racks.has(id)))) {
      o.places.forEach((x) => g.places.add(x));
      o.racks.forEach((x) => g.racks.add(x));
      groups = groups.filter((x) => x !== o);
    }
    groups.push(g);
  }
  const taken = new Set(groups.flatMap((g) => [...g.racks]));
  const skipped: InventoryItem[] = [];
  const out = groups.map((g) => {
    const mine = cues.filter((i) => g.places.has(place(i)));
    const need = mine.reduce((n, i) => n + cueQty(i), 0);
    const room = () => racks.filter((r) => g.racks.has(r.id)).reduce((n, r) => n + rackSize(r), 0);
    for (const r of racks) {
      if (room() >= need) break;
      if (taken.has(r.id)) continue;
      taken.add(r.id);
      g.racks.add(r.id);
    }
    let left = room();
    const fit = mine.filter((i) => {
      if (cueQty(i) > left) {
        skipped.push(i);
        return false;
      }
      left -= cueQty(i);
      return true;
    });
    return { cues: fit, racks: racks.filter((r) => g.racks.has(r.id)) };
  });
  return { groups: out, skipped };
}

const tubesOf = (racks: Rack[]): TubeRef[] => racks.flatMap((r) => Array.from({ length: rackSize(r) }, (_, k) => ({ rack_id: r.id, tube: k + 1 })));

function inOrder(groups: Group[]): Tubes {
  const out: Tubes = new Map();
  for (const g of groups) {
    const free = tubesOf(g.racks);
    for (const i of g.cues) out.set(i.id, free.splice(0, cueQty(i)));
  }
  return out;
}

/**
 * The cheapest tube for every row (rows <= columns): the Hungarian method.
 * cost[row][column]; returns the column of each row.
 */
export function assign(cost: number[][]): number[] {
  const n = cost.length;
  const m = n ? cost[0].length : 0;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(m + 1).fill(0);
  const row = new Array<number>(m + 1).fill(0);
  const way = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    row[0] = i;
    let j0 = 0;
    const min = new Array<number>(m + 1).fill(Infinity);
    const done = new Array<boolean>(m + 1).fill(false);
    do {
      done[j0] = true;
      const i0 = row[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (done[j]) continue;
        const c = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (c < min[j]) {
          min[j] = c;
          way[j] = j0;
        }
        if (min[j] < delta) {
          delta = min[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (done[j]) {
          u[row[j]] += delta;
          v[j] -= delta;
        } else min[j] -= delta;
      }
      j0 = j1;
    } while (row[j0] !== 0);
    do {
      const j1 = way[j0];
      row[j0] = row[j1];
      j0 = j1;
    } while (j0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (row[j]) out[row[j] - 1] = j - 1;
  return out;
}

/** Hands `free` (sorted) to the cues, each cue's shells side by side in a row where it can. */
function together(lib: Library, cues: InventoryItem[], free: TubeRef[]): { tubes: Tubes; apart: number } {
  const left = [...free];
  const tubes: Tubes = new Map();
  let apart = 0;
  const next = (a: TubeRef, b: TubeRef) => a.rack_id === b.rack_id && b.tube === a.tube + 1;
  const row = (t: TubeRef) => tubePlace(rackById(lib, t.rack_id)!, t.tube)?.row;
  const find = (q: number, ok: (a: TubeRef, b: TubeRef) => boolean) => {
    for (let s = 0; s + q <= left.length; s++) {
      let k = 1;
      while (k < q && ok(left[s + k - 1], left[s + k])) k++;
      if (k >= q) return s;
    }
    return -1;
  };
  for (const i of cues) {
    const q = cueQty(i);
    let s = find(q, (a, b) => next(a, b) && row(a) === row(b));
    if (s < 0) s = find(q, next);
    if (s < 0) {
      apart++;
      s = Math.max(0, find(q, (a, b) => a.rack_id === b.rack_id));
    }
    tubes.set(i.id, left.splice(s, q));
  }
  return { tubes, apart };
}

function shortest(lib: Library, show: Show, view: Library, groups: Group[], base: Tubes): Tubes {
  const lengths = ematchLengths(lib).map((l) => l.length_m);
  const slack = showSlack(show);
  const at = rackRow((lib.racks ?? []).filter((r) => groups.some((g) => g.racks.includes(r))), showRackGap(show));
  const out: Tubes = new Map();
  for (const g of groups) {
    const free = tubesOf(g.racks);
    const mods = [...new Set(g.cues.map((i) => moduleChannelOf(view, i.channel)))];
    const cost = new Map<number, number[]>();
    for (const ch of mods) {
      // where the module stands: at the racks it has a place at, else at the one with most of its shells
      const placed = g.racks.filter((r) => (show.rack_modules ?? []).some((m) => m.channel === ch && m.rack_id === r.id));
      const count = (r: Rack) =>
        g.cues.filter((i) => moduleChannelOf(view, i.channel) === ch).reduce((n, i) => n + (base.get(i.id) ?? []).filter((t) => t.rack_id === r.id).length, 0);
      const home = (placed.length ? placed : g.racks).reduce((a, b) => (count(b) > count(a) ? b : a));
      cost.set(
        ch,
        free.map((t) => {
          const r = rackById(lib, t.rack_id)!;
          const h = placed.includes(r) ? r : home;
          const spot = rackSpot(show, h.id, ch);
          const need = neededLength(r, t.tube, spot.side, spot.gap, slack, h, at.get(h.id)! - at.get(r.id)!);
          const step = lengths.findIndex((l) => need <= l + 1e-9);
          // a longer match first of all, then the metres
          return (step < 0 ? lengths.length : step) * 1000 + need;
        }),
      );
    }
    const shells = g.cues.flatMap((i) => Array.from({ length: cueQty(i) }, () => moduleChannelOf(view, i.channel)));
    let col: number[];
    if (mods.length === 1) {
      const c = cost.get(mods[0])!;
      col = free.map((_, k) => k).sort((a, b) => c[a] - c[b] || a - b).slice(0, shells.length);
    } else col = assign(shells.map((ch) => cost.get(ch)!));
    for (const ch of mods) {
      const mine = g.cues.filter((i) => moduleChannelOf(view, i.channel) === ch);
      const tubes = col.filter((_, k) => shells[k] === ch).sort((a, b) => a - b).map((k) => free[k]);
      const a = together(lib, mine, tubes);
      const b = a.apart ? together(lib, [...mine].sort((x, y) => cueQty(y) - cueQty(x)), tubes) : a;
      (b.apart < a.apart ? b : a).tubes.forEach((t, id) => out.set(id, t));
    }
  }
  return out;
}

/** The same shells in the same racks as `from`, but each rack sorted by kind of shell (the most common kind first). */
function byType(lib: Library, groups: Group[], from: Tubes): Tubes {
  const cues = groups.flatMap((g) => g.cues);
  const total = new Map<string, number>();
  for (const i of cues) total.set(shellType(lib, i).key, (total.get(shellType(lib, i).key) ?? 0) + cueQty(i));
  const rank = [...total].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const sorted = [...cues].sort((a, b) => rank.indexOf(shellType(lib, a).key) - rank.indexOf(shellType(lib, b).key));
  const out: Tubes = new Map(cues.map((i) => [i.id, []]));
  for (const r of groups.flatMap((g) => g.racks)) {
    const here = (i: InventoryItem) => from.get(i.id)!.filter((t) => t.rack_id === r.id);
    const free = cues.flatMap(here).sort((a, b) => a.tube - b.tube);
    for (const i of sorted) out.get(i.id)!.push(...free.splice(0, here(i).length));
  }
  return out;
}

function write(lib: Library, showId: string, tubes: Tubes, skipped: InventoryItem[]): Library {
  const none = new Set(skipped.map((i) => i.id));
  return editShow(lib, showId, (v) => ({
    ...v,
    inventory: v.inventory.map((i) => {
      const t = tubes.get(i.id) ?? (none.has(i.id) ? [] : null);
      return t ? relabel(lib, i, sortTubes(lib, t)) : i;
    }),
  }));
}

/** Puts a cue in other tubes; a tube label in its name, and the same one in its notes, follows. */
function relabel(lib: Library, item: InventoryItem, tubes: TubeRef[]): InventoryItem {
  if (same(cueTubes(item), tubes)) return item;
  const next = withTubes(item, tubes);
  const m = /\(([^()]*\d)\)\s*$/.exec(String(item.name ?? ""));
  if (!m || !tubes.length) return next;
  const label = readLabel(lib, item.name);
  if (!label || "error" in label) return next;
  const text = tubesText(lib, tubes).replace(/, /g, " + "); // no commas in names and notes
  next.name = `${item.name.slice(0, m.index)}(${text})`;
  if (typeof item.notes === "string") next.notes = item.notes.split(/(\btubes? )/i).map((s, k, all) => (k && /^tubes? $/i.test(all[k - 1]) && s.startsWith(m[1]) && !/^\d/.test(s.slice(m[1].length)) ? text + s.slice(m[1].length) : s)).join("");
  return next;
}

const same = (a: TubeRef[], b: TubeRef[]) => a.length === b.length && a.every((t) => b.some((x) => tubeKey(x) === tubeKey(t)));

function factsOf(plan: WirePlan): LayoutFacts {
  let changes = 0;
  for (const r of plan.racks) r.loaded.forEach((t, k) => (changes += k && r.loaded[k - 1].type !== t.type ? 1 : 0));
  return { longer: [...plan.byTube.values()].filter((t) => t.need > plan.shortest + 1e-9).length, changes };
}

/** How good the wires are: spliced or missing ones first, then longer ones, then metres. */
function wireScore(plan: WirePlan): number {
  const all = [...plan.byTube.values()];
  const poor = all.filter((t) => t.wire.base === null || t.wire.splice > 0).length;
  return poor * 1e8 + factsOf(plan).longer * 1e4 + all.reduce((n, t) => n + t.need, 0);
}

/** The three layouts of a show, with what each would mean. */
export function showLayouts(lib: Library, showId: string): ShowLayouts {
  const show = showById(lib, showId);
  const plan = wirePlan(lib, showId);
  const now = factsOf(plan);
  const loaded = plan.byTube.size > 0;
  if (!show) return { now, loaded, layouts: LAYOUT_KINDS.map((kind) => ({ kind, tubes: new Map(), skipped: [], moved: 0, wired: 0, longer: 0, changes: 0 })) };
  const view = showView(lib, showId);
  const { groups, skipped } = groupsOf(lib, show, view);
  const cues = groups.flatMap((g) => g.cues);
  const order = inOrder(groups);
  let wires = shortest(lib, show, view, groups, order);
  const types = byType(lib, groups, wires);
  const planOf = (t: Tubes) => wirePlan(write(lib, showId, t, skipped), showId);
  // never offer as shortest what the other layouts, or the tubes as they are, beat
  const asIs: Tubes = new Map(cues.map((i) => [i.id, cueTubes(i)]));
  let best = wireScore(planOf(wires));
  let settled = false; // as good and nothing to move (or plain firing order): take that
  for (const [t, plain] of [...(!plan.problems.length && !plan.unplaced.length ? [[asIs, true] as const] : []), [order, true] as const, [types, false] as const]) {
    const s = wireScore(planOf(t));
    if (s < best - 1e-6 || (plain && !settled && s < best + 1e-6)) {
      [wires, best] = [t, s];
      settled = plain;
    }
  }
  const make = (kind: LayoutKind, tubes: Tubes): Layout => {
    const moved = [...cues.filter((i) => !same(cueTubes(i), tubes.get(i.id)!)), ...skipped.filter((i) => cueTubes(i).length)];
    return { kind, tubes, skipped, moved: moved.length, wired: moved.filter((i) => i.wired === true).length, ...factsOf(planOf(tubes)) };
  };
  return { now, loaded, layouts: [make("wires", wires), make("types", types), make("order", order)] };
}

/** Writes a layout into the show. */
export function applyLayout(lib: Library, showId: string, kind: LayoutKind): Library {
  if (!showById(lib, showId)) return lib;
  const l = showLayouts(lib, showId).layouts.find((x) => x.kind === kind)!;
  return write(lib, showId, l.tubes, l.skipped);
}
