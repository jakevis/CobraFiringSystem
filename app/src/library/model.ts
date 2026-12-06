/**
 * The library: scenes, shows, the cue inventory and the planned modules,
 * kept on the bridge as one JSON document (GET/PUT /api/library).
 *
 * Every object may carry fields this app does not know (another tool, a
 * newer app, the assistant on the Mac). They are kept: edits spread the
 * original object and change only the known fields.
 *
 * Times (`t`) are hundredths of a second. Channels 0-199, cues 1-18.
 */

export type TriggerButton = number | "STEP" | "AUTO-FIRE";

export interface InventoryItem {
  id: string;
  channel: number;
  cue: number;
  name: string;
  duration_s?: number;
  notes?: string;
  /** Ticked in the Wire up view: the firework is connected to this cue. */
  wired?: boolean;
  /** The stock item on this cue (its name is copied into `name`). */
  stock_id?: string;
  [extra: string]: unknown;
}

/**
 * A firework owned, before (or apart from) being put on a cue. `qty`
 * absent means 1. Used and left are derived from the inventory entries
 * whose `stock_id` is this id, never stored.
 */
export interface StockItem {
  id: string;
  name: string;
  qty?: number;
  category?: string;
  duration_s?: number;
  shots?: number;
  calibre_mm?: number;
  supplier?: string;
  sku?: string;
  notes?: string;
  [extra: string]: unknown;
}

export interface SceneEvent {
  t: number;
  channel: number;
  cue: number;
  note?: string;
  [extra: string]: unknown;
}

export interface Scene {
  id: string;
  name: string;
  trigger_channel?: number;
  trigger_button: TriggerButton;
  return_channel?: number;
  events: SceneEvent[];
  [extra: string]: unknown;
}

export interface Show {
  id: string;
  name: string;
  scene_ids: string[];
  [extra: string]: unknown;
}

/**
 * A module planned for the show (the remote may be off). One entry per
 * physical module: an 18M covers its channel; a 36M covers `channel`
 * (bank A) and `channel + 1` (bank B), 18 cues each, as the hardware does.
 */
export interface PlannedModule {
  channel: number;
  type: string;
  name?: string;
  [extra: string]: unknown;
}

export interface Library {
  v: number;
  inventory: InventoryItem[];
  scenes: Scene[];
  shows: Show[];
  modules?: PlannedModule[];
  stock?: StockItem[];
  [extra: string]: unknown;
}

export const CHANNEL_MAX = 199;
export const CUES_PER_CHANNEL = 18;
export const MAX_SCRIPTS = 100;
export const MODULE_TYPES = ["18M", "36M"] as const;
/** Suggested stock categories (free text is allowed). */
export const STOCK_CATEGORIES = [
  "cake",
  "single shot",
  "comet",
  "mine",
  "fountain",
  "rocket",
  "roman candle",
  "shell",
  "wheel",
  "novelty",
  "other",
] as const;
export const TRIGGER_BUTTONS: TriggerButton[] = [
  ...Array.from({ length: 18 }, (_, i) => i + 1),
  "STEP",
  "AUTO-FIRE",
];

export function emptyLibrary(): Library {
  return { v: 1, inventory: [], scenes: [], shows: [] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const objects = <T>(v: unknown): T[] => (Array.isArray(v) ? (v.filter(isObj) as T[]) : []);

/**
 * Reads a library document leniently: missing lists become empty, entries
 * that are not objects are dropped, everything else is kept as it is.
 * Screens guard against wrong field types themselves.
 */
export function parseLibrary(v: unknown): Library {
  if (!isObj(v)) return emptyLibrary();
  const lib: Library = {
    ...v,
    v: typeof v.v === "number" ? v.v : 1,
    inventory: objects<InventoryItem>(v.inventory),
    scenes: objects<Scene>(v.scenes).map((s) => ({ ...s, events: objects<SceneEvent>(s.events) })),
    shows: objects<Show>(v.shows).map((s) => ({
      ...s,
      scene_ids: Array.isArray(s.scene_ids) ? s.scene_ids.filter((x): x is string => typeof x === "string") : [],
    })),
  };
  if ("modules" in v) lib.modules = objects<PlannedModule>(v.modules);
  if ("stock" in v) lib.stock = objects<StockItem>(v.stock);
  return lib;
}

/** A new id: a short prefix and random base-36 digits ("sc-k3j9x2a"). */
export function newId(prefix: string): string {
  const rnd = Math.random().toString(36).slice(2, 9).padEnd(7, "0");
  return `${prefix}-${Date.now().toString(36).slice(-4)}${rnd}`;
}

// ---------------------------------------------------------------- lookups

export function inventoryAt(lib: Library, channel: number, cue: number): InventoryItem | null {
  return lib.inventory.find((i) => i.channel === channel && i.cue === cue) ?? null;
}

/** The channels a planned module covers: [N] for an 18M, [N, N+1] for a 36M. */
export function moduleChannels(m: { channel: number; type: string }): number[] {
  return m.type === "36M" ? [m.channel, m.channel + 1] : [m.channel];
}

/**
 * The planned modules, one per physical module, by channel. Read
 * tolerantly: an older document may hold a 36M as two 36M entries on N and
 * N+1 (named "... bank A" / "... bank B"); they count as one 36M on N.
 */
export function plannedModules(lib: Library): PlannedModule[] {
  const sorted = (lib.modules ?? [])
    .filter((m) => typeof m.channel === "number")
    .sort((a, b) => a.channel - b.channel);
  const out: PlannedModule[] = [];
  for (const m of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev.type === "36M" && m.type === "36M" && m.channel === prev.channel + 1) continue;
    if (m.type === "36M" && typeof m.name === "string" && /\s*bank [AB]$/i.test(m.name)) {
      const name = m.name.replace(/\s*bank [AB]$/i, "").trim();
      const clean: PlannedModule = { ...m };
      if (name) clean.name = name;
      else delete clean.name;
      out.push(clean);
    } else out.push(m);
  }
  return out;
}

/** The planned module covering a channel, and which bank of a 36M it is. */
export function moduleAt(lib: Library, channel: number): { module: PlannedModule; bank: "A" | "B" | null } | null {
  for (const m of plannedModules(lib)) {
    const chs = moduleChannels(m);
    const i = chs.indexOf(channel);
    if (i >= 0) return { module: m, bank: m.type === "36M" ? (i === 0 ? "A" : "B") : null };
  }
  return null;
}

/** Planned modules that share a channel with `m` (other than one on the same channel being replaced). */
export function moduleOverlaps(lib: Library, m: { channel: number; type: string }): PlannedModule[] {
  const want = new Set(moduleChannels(m));
  return plannedModules(lib).filter((x) => moduleChannels(x).some((c) => want.has(c)));
}

export function triggerLabel(b: TriggerButton | undefined | null): string {
  if (b === undefined || b === null) return "?";
  return typeof b === "number" ? `Button ${b}` : b;
}

/** Scene length in hundredths: the latest event time. */
export function sceneLengthCs(scene: Scene): number {
  let max = 0;
  for (const e of scene.events) if (typeof e.t === "number" && e.t > max) max = e.t;
  return max;
}

// ---------------------------------------------------------------- stock

/** `qty` as the contract reads it: absent means 1. */
export function stockQty(item: StockItem): number {
  return typeof item.qty === "number" ? item.qty : 1;
}

export interface StockUse {
  item: StockItem;
  qty: number;
  /** Inventory entries (cues) carrying this stock item. */
  cues: InventoryItem[];
  used: number;
  /** qty - used; below 0 means more cues than owned. */
  left: number;
}

/** Used and left for every stock item, in stock order. */
export function stockUsage(lib: Library): StockUse[] {
  const byId = new Map<string, InventoryItem[]>();
  for (const i of lib.inventory) {
    if (typeof i.stock_id !== "string") continue;
    byId.set(i.stock_id, [...(byId.get(i.stock_id) ?? []), i]);
  }
  return (lib.stock ?? []).map((item) => {
    const cues = byId.get(item.id) ?? [];
    const qty = stockQty(item);
    return { item, qty, cues, used: cues.length, left: qty - cues.length };
  });
}

export function stockById(lib: Library, id: string | undefined): StockItem | null {
  if (typeof id !== "string") return null;
  return (lib.stock ?? []).find((s) => s.id === id) ?? null;
}

export function setStockItem(lib: Library, item: StockItem): Library {
  return { ...lib, stock: upsertBy(lib.stock ?? [], item, (s) => s.id === item.id) };
}

/**
 * Removes a stock item. The cues that carried it keep their firework name
 * and lose the link (`stock_id`). Returns the ids of those cues too.
 */
export function removeStockItem(lib: Library, id: string): { lib: Library; cuesChanged: string[] } {
  const cuesChanged: string[] = [];
  const inventory = lib.inventory.map((i) => {
    if (i.stock_id !== id) return i;
    cuesChanged.push(i.id);
    const next = { ...i };
    delete next.stock_id;
    return next;
  });
  return { lib: { ...lib, stock: (lib.stock ?? []).filter((s) => s.id !== id), inventory }, cuesChanged };
}

/** A cue entry carrying a stock item: link, name and (when the stock has one) duration copied. */
export function assignStock(item: InventoryItem, stock: StockItem): InventoryItem {
  const next: InventoryItem = { ...item, stock_id: stock.id, name: stock.name };
  if (typeof stock.duration_s === "number") next.duration_s = stock.duration_s;
  return next;
}

// ---------------------------------------------------------------- edits (pure)

function upsertBy<T>(list: T[], item: T, same: (x: T) => boolean): T[] {
  const i = list.findIndex(same);
  if (i < 0) return [...list, item];
  const next = [...list];
  next[i] = item;
  return next;
}

export function setScene(lib: Library, scene: Scene): Library {
  return { ...lib, scenes: upsertBy(lib.scenes, scene, (s) => s.id === scene.id) };
}

export function setShow(lib: Library, show: Show): Library {
  return { ...lib, shows: upsertBy(lib.shows, show, (s) => s.id === show.id) };
}

export function setInventoryItem(lib: Library, item: InventoryItem): Library {
  return { ...lib, inventory: upsertBy(lib.inventory, item, (s) => s.id === item.id) };
}

export function removeInventoryItem(lib: Library, id: string): Library {
  return { ...lib, inventory: lib.inventory.filter((i) => i.id !== id) };
}

export function setModule(lib: Library, m: PlannedModule): Library {
  const modules = upsertBy(lib.modules ?? [], m, (x) => x.channel === m.channel);
  return { ...lib, modules };
}

/** Removes the module on `channel`, and an old-style bank B entry of a 36M with it. */
export function removeModule(lib: Library, channel: number): Library {
  const gone = new Set(removedChannels(lib, channel));
  return { ...lib, modules: (lib.modules ?? []).filter((m) => !gone.has(m.channel)) };
}

/** The raw entries removeModule takes away (for sync keys). */
export function removedChannels(lib: Library, channel: number): number[] {
  const raw = lib.modules ?? [];
  const m = raw.find((x) => x.channel === channel);
  if (!m) return [channel];
  const legacyB = m.type === "36M" && raw.some((x) => x.channel === channel + 1 && x.type === "36M");
  return legacyB ? [channel, channel + 1] : [channel];
}

/** Removes a scene and takes it out of every show. Returns the shows that changed too. */
export function removeScene(lib: Library, id: string): { lib: Library; showsChanged: string[] } {
  const showsChanged: string[] = [];
  const shows = lib.shows.map((s) => {
    if (!s.scene_ids.includes(id)) return s;
    showsChanged.push(s.id);
    return { ...s, scene_ids: s.scene_ids.filter((x) => x !== id) };
  });
  return { lib: { ...lib, scenes: lib.scenes.filter((s) => s.id !== id), shows }, showsChanged };
}

export function removeShow(lib: Library, id: string): Library {
  return { ...lib, shows: lib.shows.filter((s) => s.id !== id) };
}

/** The first button 1-18 not used as a trigger on this trigger channel (null when all are). */
export function freeTriggerButton(lib: Library, triggerChannel: number | undefined): number | null {
  const used = new Set(lib.scenes.filter((s) => (s.trigger_channel ?? 0) === (triggerChannel ?? 0)).map((s) => s.trigger_button));
  return Array.from({ length: 18 }, (_, i) => i + 1).find((b) => !used.has(b)) ?? null;
}

/** Copy of a scene with a new id, " copy" on the name and, if one is free, its own trigger button. */
export function duplicateScene(scene: Scene, lib?: Library): Scene {
  const free = lib && typeof scene.trigger_button === "number" ? freeTriggerButton(lib, scene.trigger_channel) : null;
  return {
    ...scene,
    id: newId("sc"),
    name: `${scene.name} copy`,
    trigger_button: free ?? scene.trigger_button,
    events: scene.events.map((e) => ({ ...e })),
  };
}

/** Events sorted by time (stable). */
export function sortedEvents(events: SceneEvent[]): SceneEvent[] {
  return events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.t - b.e.t || a.i - b.i)
    .map((x) => x.e);
}
