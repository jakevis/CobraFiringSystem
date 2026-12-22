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
  /** Pieces of the stock item on this cue (four shells on one cue: 4). Absent means 1; omitted when 1. */
  qty?: number;
  /** Firing position for this cue only, overriding its module's (a cable or breakout to another place). */
  position_id?: string;
  /** For a stock item with variants (a shell assortment): the name of the variant loaded on this cue. */
  variant?: string;
  /** The rack tubes this cue's shells sit in, one per shell (library/racks.ts). */
  tubes?: TubeRef[];
  [extra: string]: unknown;
}

/** One tube of a rack; `tube` counts from 1 in the rack's own numbering. */
export interface TubeRef {
  rack_id: string;
  tube: number;
}

export const RACK_CORNERS = ["front-left", "front-right", "back-left", "back-right"] as const;
export type RackCorner = (typeof RACK_CORNERS)[number];
export const RACK_NUMBERING = ["rows", "columns"] as const;
export type RackNumbering = (typeof RACK_NUMBERING)[number];
export const RACK_SIDES = ["front", "left", "right", "back"] as const;
export type RackSide = (typeof RACK_SIDES)[number];
/** Most rows, and most tubes in a row. */
export const RACK_MAX = 50;
/** Most a rack leans or fans, degrees. */
export const RACK_ANGLE_MAX = 45;

/**
 * A mortar rack, shared by every show. `rows` go front to back, `cols` is
 * the tubes in a row. Lengths are metres; one that is absent has not been
 * measured and counts as the default (library/racks.ts).
 */
export interface Rack {
  id: string;
  name: string;
  rows: number;
  cols: number;
  /** Tube centre to tube centre, along a row (and front to back unless spacing_depth_m is set). */
  spacing_m?: number;
  /** Centre to centre front to back, when it differs. */
  spacing_depth_m?: number;
  /** Ground to the top of the tubes. */
  height_m?: number;
  /** The corner tube 1 is at; absent means front left. */
  first_tube?: RackCorner;
  /** Whether numbers run along the rows or down the columns; absent means rows. */
  numbering?: RackNumbering;
  /** All tubes lean sideways by this many degrees: right is plus, seen from the front. Absent: straight up. */
  lean_deg?: number;
  /** A fan: the tubes at the ends lean outwards by this many degrees, the ones between less. Absent: none. */
  fan_deg?: number;
  notes?: string;
  [extra: string]: unknown;
}

/** A rack's angles in one show, in place of the rack's own; an absent one is 0 (straight up). */
export interface RackAngle {
  rack_id: string;
  lean_deg?: number;
  fan_deg?: number;
  [extra: string]: unknown;
}

/** E-matches owned, by wire length. `count` absent means plenty. */
export interface EmatchStock {
  length_m: number;
  count?: number;
  [extra: string]: unknown;
}

/** Where a module (by its first channel) sits beside a rack in one show; absent means at the front, the default gap away. */
export interface RackModule {
  rack_id: string;
  channel: number;
  side?: RackSide;
  /** From the rack's edge to the module. */
  gap_m?: number;
  [extra: string]: unknown;
}

/**
 * A named place on the ground where fireworks stand. `x_m` is metres from
 * the left along the front (any zero point; only differences matter),
 * `depth_m` optional metres back from the front. Always metres: the app
 * converts for display when feet are chosen.
 */
export interface FiringPosition {
  id: string;
  name: string;
  x_m: number;
  depth_m?: number;
  [extra: string]: unknown;
}

/**
 * One break of a multi-break shell (or of each cake shot). Missing fields
 * fall back to those of the effect it belongs to. `burst` is one word, or a
 * list to alternate shot by shot (cakes).
 */
export interface EffectBreak {
  burst?: string | string[];
  colours?: string[];
  [extra: string]: unknown;
}

/** The effect fields shared by a stock item, a segment of a compound cake and a shell variant. All optional. */
export interface EffectFields {
  /** One burst word, or a list to alternate shot by shot (cakes). */
  burst?: string | string[];
  colours?: string[];
  rising?: string;
  /** Cakes: straight, fan, zipper or v. */
  pattern?: string;
  /** 2 or 3 entries for a double or triple break (cakes: per shot); absent or 1 entry = one break. */
  breaks?: EffectBreak[];
}

/**
 * One section of a cake, fired in list order: an effect section of one cake
 * (a cake that changes effect partway), or one of the chained cakes of a
 * compound (see isCompound). `name` is read for words like the item's name.
 */
export interface StockSegment extends EffectFields {
  name?: string;
  shots?: number;
  [extra: string]: unknown;
}

/** One shell of an assortment (a pack of different shells); a cue's `variant` names the one loaded. */
export interface StockVariant extends EffectFields {
  name: string;
  height_m?: number;
  calibre_mm?: number;
  [extra: string]: unknown;
}

/**
 * A firework owned, before (or apart from) being put on a cue. `qty`
 * absent means 1. Used and left are derived from the inventory entries
 * whose `stock_id` is this id, in every show's cue map (the sum of their
 * `qty`), never stored.
 */
export interface StockItem extends EffectFields {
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
  /** Pieces per pack (shells in an assortment): `qty` counts packs, used and left count pieces. */
  per_pack?: number;
  /**
   * Pieces already fired (gone), counted when a show is archived as fired
   * and corrected by hand in the stock editor. Left = owned - fired - the
   * pieces on cues in shows that are not archived. Absent means 0.
   */
  fired?: number;
  /** Effect details (EffectFields, all optional; anything missing is guessed from the name and notes). */
  /** Break height in metres, overriding the height worked out from the calibre. */
  height_m?: number;
  /** Sections in firing order: a cake's effect sections, or a compound's chained cakes (a simple cake needs none). */
  segments?: StockSegment[];
  /** True: two or three cakes chained and fired from one cue as one unit (also read from "compound" in the name). */
  compound?: boolean;
  /** A shell assortment: the different shells in a pack. */
  variants?: StockVariant[];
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

/** A planned module's firing position in one show (the layout can change by venue). */
export interface ModulePosition {
  channel: number;
  position_id: string;
}

/**
 * A show: its scenes in order, and its own cue map. Each show has its own
 * `inventory` (what is on which channel and cue), firing `positions` and
 * `module_positions` (which planned module stands where). A show uses the
 * library's planned modules until they are changed in it, then its own
 * `modules`. Stock is shared by every show; scenes are shared and resolve
 * against the cue map of the show they are played, sent or wired in.
 */
export interface Show {
  id: string;
  name: string;
  scene_ids: string[];
  inventory?: InventoryItem[];
  positions?: FiringPosition[];
  module_positions?: ModulePosition[];
  /** This show's own planned modules, once they were changed in it; absent: the library's list. */
  modules?: PlannedModule[];
  /** Where each module sits beside each rack (library/racks.ts). */
  rack_modules?: RackModule[];
  /** Racks angled differently in this show than the rack's own setting. */
  rack_angles?: RackAngle[];
  /** Spare wire allowed per e-match in this show, metres; absent means the default. */
  wire_slack_m?: number;
  /** Space between racks standing side by side, metres; absent means the default. Used when one module serves several. */
  rack_gap_m?: number;
  /** Archived: kept and viewable, but claims no stock (left out of used, left and the over warnings). */
  archived?: boolean;
  /** Archived as fired on this date (YYYY-MM-DD): its pieces were added to the stock items' `fired`. */
  fired?: string;
  /** With `fired`: the pieces added to each stock item's `fired` then (stock id -> pieces), so they can be put back exactly. */
  fired_pieces?: Record<string, number>;
  /** The date it was last fired, kept when it is unarchived to fire again. */
  last_fired?: string;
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
  /**
   * Only in a show view (showView): the position the module stands at in
   * that show. Stored per show in `Show.module_positions`, not here; an
   * old library's value is moved into the shows when it is read.
   */
  position_id?: string;
  [extra: string]: unknown;
}

export interface Library {
  v: number;
  /**
   * Legacy global cue map: always empty once read (parseLibrary moves it into
   * the shows). In a show view (showView) it is that show's inventory.
   */
  inventory: InventoryItem[];
  scenes: Scene[];
  shows: Show[];
  modules?: PlannedModule[];
  stock?: StockItem[];
  /** Legacy (moved into the shows when read); in a show view, that show's positions. */
  positions?: FiringPosition[];
  /** Mortar racks and e-match lengths owned, shared by every show. */
  racks?: Rack[];
  /** Only in a show view (showView): that show's own rack angles. Stored in `Show.rack_angles`. */
  rack_angles?: RackAngle[];
  ematches?: EmatchStock[];
  [extra: string]: unknown;
}

/** Id and name of the show an old library's cue map moves into when it has no shows. */
export const DEFAULT_SHOW_ID = "main";
export const DEFAULT_SHOW_NAME = "Main show";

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
/** Colours the simulation knows (stock `colours`, a break's `colours`). */
export const EFFECT_COLOURS = ["red", "green", "blue", "gold", "silver", "white", "purple", "orange", "pink", "yellow", "aqua"] as const;
/** Burst words for `burst` (stock item, segment, variant, break). "brocade", "kamuro" and "report" are also read (as willow, willow and salute). */
export const BURST_TYPES = [
  "peony",
  "chrysanthemum",
  "willow",
  "palm",
  "crossette",
  "strobe",
  "crackle",
  "ring",
  "salute",
  "crown",
  "nishiki",
  "lace",
  "time rain",
  "coconut",
] as const;
export const BURST_ALIASES: Record<string, string> = { brocade: "willow", kamuro: "willow", report: "salute" };
/** Rising effects for `rising`. */
export const RISING_EFFECTS = ["none", "tail", "crackling tail", "whistle", "coconut tail"] as const;
/** Cake shot patterns for `pattern`. */
export const PATTERNS = ["straight", "fan", "zipper", "v"] as const;
export const MAX_BREAKS = 3;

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
    shows: objects<Show>(v.shows).map((s) => {
      const show: Show = { ...s, scene_ids: Array.isArray(s.scene_ids) ? s.scene_ids.filter((x): x is string => typeof x === "string") : [] };
      if ("inventory" in s) show.inventory = objects<InventoryItem>(s.inventory);
      if ("positions" in s) show.positions = objects<FiringPosition>(s.positions);
      if ("module_positions" in s) show.module_positions = objects<ModulePosition>(s.module_positions);
      if ("modules" in s) show.modules = objects<PlannedModule>(s.modules);
      if ("rack_modules" in s) show.rack_modules = objects<RackModule>(s.rack_modules);
      if ("rack_angles" in s) show.rack_angles = objects<RackAngle>(s.rack_angles);
      return show;
    }),
  };
  if ("modules" in v) lib.modules = objects<PlannedModule>(v.modules);
  if ("stock" in v) lib.stock = objects<StockItem>(v.stock);
  if ("positions" in v) lib.positions = objects<FiringPosition>(v.positions);
  if ("racks" in v) lib.racks = objects<Rack>(v.racks);
  if ("ematches" in v) lib.ematches = objects<EmatchStock>(v.ematches);
  return migrateCueMaps(lib);
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/**
 * One cue map per show. An older library kept `inventory`, `positions` and
 * the modules' `position_id` for the whole library: they are copied into
 * every show that has no cue map of its own (into a new "Main show" when
 * there are no shows), and the global ones are emptied. A library already
 * in the new shape comes back unchanged.
 */
export function migrateCueMaps(lib: Library): Library {
  const inv = lib.inventory;
  const pos = lib.positions ?? [];
  const placed = (lib.modules ?? []).filter((m) => typeof m.position_id === "string" && typeof m.channel === "number");
  const hasLegacy = inv.length > 0 || pos.length > 0 || placed.length > 0;
  if (!hasLegacy && !("positions" in lib)) return lib;
  const next: Library = { ...lib, inventory: [] };
  delete next.positions;
  if (!hasLegacy) return next;
  const mp: ModulePosition[] = placed.map((m) => ({ channel: m.channel, position_id: m.position_id as string }));
  const shows = lib.shows.length ? lib.shows : [{ id: DEFAULT_SHOW_ID, name: DEFAULT_SHOW_NAME, scene_ids: [] } as Show];
  next.shows = shows.map((s) => {
    const n: Show = { ...s };
    if (!Array.isArray(s.inventory) && inv.length) n.inventory = clone(inv);
    if (!Array.isArray(s.positions) && pos.length) n.positions = clone(pos);
    if (!Array.isArray(s.module_positions) && mp.length) n.module_positions = clone(mp);
    return n;
  });
  if (lib.modules) next.modules = lib.modules.map((m) => {
    if (!("position_id" in m)) return m;
    const c = { ...m };
    delete c.position_id;
    return c;
  });
  return next;
}

// ---------------------------------------------------------------- shows and their cue maps

export function showById(lib: Library, id: string | null | undefined): Show | null {
  return typeof id === "string" ? (lib.shows.find((s) => s.id === id) ?? null) : null;
}

/** The shows a scene is in, in show order. */
export function showsWithScene(lib: Library, sceneId: string): Show[] {
  const { active, archived } = showsActiveFirst(lib);
  return [...active, ...archived].filter((s) => s.scene_ids.includes(sceneId));
}

/** Scenes in use, and the ones that belong to archived shows only (put away with them). */
export function scenesActiveFirst(lib: Library): { active: Scene[]; archived: Scene[] } {
  const away = (s: Scene) => {
    const shows = showsWithScene(lib, s.id);
    return shows.length > 0 && shows.every(isArchived);
  };
  return { active: lib.scenes.filter((s) => !away(s)), archived: lib.scenes.filter(away) };
}

/**
 * The library as seen from one show: `inventory` and `positions` are that
 * show's, `modules` its own planned modules (else the library's list), and
 * each carries its `position_id` in that show.
 * Every lookup that takes a Library (inventoryAt, cuePosition, stockUsage,
 * the preview, the CSV, the checks) works on a view. With no show (null or
 * unknown id) the cue map is empty: nothing is known about the fireworks.
 */
export function showView(lib: Library, showId: string | null | undefined): Library {
  const show = showById(lib, showId);
  const mp = new Map<number, string>();
  for (const x of show?.module_positions ?? []) if (typeof x.channel === "number" && typeof x.position_id === "string") mp.set(x.channel, x.position_id);
  const view: Library = { ...lib, inventory: show?.inventory ?? [], positions: show?.positions ?? [] };
  const mods = show?.modules ?? lib.modules;
  if (mods) view.modules = mods.map((m) => {
    const c = { ...m };
    if (mp.has(m.channel)) c.position_id = mp.get(m.channel);
    else delete c.position_id;
    return c;
  });
  if (show?.rack_angles) view.rack_angles = show.rack_angles;
  return view;
}

/**
 * Writes an edited show view back: the view's inventory, positions and
 * module positions go into the show; stock, scenes and the other shows'
 * fields are taken from the view as they are. Changed modules go into the
 * show's own list, so no other show changes.
 */
export function applyView(lib: Library, showId: string | null, view: Library): Library {
  const show = showById(view, showId) ?? showById(lib, showId);
  if (!show) {
    // No show: only the shared parts of the edit (modules, stock, scenes) are kept.
    const next: Library = { ...view, inventory: lib.inventory, shows: view.shows };
    if ("positions" in lib) next.positions = lib.positions;
    else delete next.positions;
    if (view.modules) next.modules = view.modules.map((m) => {
      const c = { ...m };
      delete c.position_id;
      return c;
    });
    delete next.rack_angles;
    return next;
  }
  const s: Show = { ...show };
  const put = <K extends "inventory" | "positions" | "module_positions">(k: K, v: Show[K] & unknown[]) => {
    if (v.length || Array.isArray(show[k])) s[k] = v;
    else delete s[k];
  };
  put("inventory", view.inventory);
  put("positions", view.positions ?? []);
  put("module_positions", (view.modules ?? []).filter((m) => typeof m.position_id === "string").map((m) => ({ channel: m.channel, position_id: m.position_id as string })));
  const mods = view.modules?.map((m) => {
    const c = { ...m };
    delete c.position_id;
    return c;
  });
  if (mods && (show.modules || JSON.stringify(mods) !== JSON.stringify(lib.modules ?? []))) s.modules = mods;
  if (mods && s.rack_modules) {
    // a module taken out of the show leaves the rack it stood at
    const left = new Set(mods.map((m) => m.channel));
    const gone = new Set((show.modules ?? lib.modules ?? []).map((m) => m.channel).filter((c) => !left.has(c)));
    if (gone.size) s.rack_modules = s.rack_modules.filter((m) => !gone.has(m.channel));
  }
  const next: Library = { ...view, inventory: lib.inventory, shows: view.shows.map((x) => (x.id === show.id ? s : x)) };
  if ("positions" in lib) next.positions = lib.positions;
  else delete next.positions;
  if (lib.modules) next.modules = lib.modules;
  else delete next.modules;
  delete next.rack_angles;
  return next;
}

/** `fn` applied to one show's view, written back into the library. */
export function editShow(lib: Library, showId: string | null, fn: (view: Library) => Library): Library {
  return applyView(lib, showId, fn(showView(lib, showId)));
}

/**
 * A new show: empty, or with a copy of another show's cue map (inventory,
 * positions, module positions and where modules sit at the racks, with the
 * same ids) and none of its scenes
 * unless asked.
 */
export function newShow(lib: Library, name: string, copyFrom?: string | null, withScenes = false): Show {
  const src = showById(lib, copyFrom);
  const show: Show = { id: newId("sh"), name, scene_ids: src && withScenes ? [...src.scene_ids] : [] };
  if (src?.inventory?.length) show.inventory = clone(src.inventory);
  if (src?.positions?.length) show.positions = clone(src.positions);
  if (src?.module_positions?.length) show.module_positions = clone(src.module_positions);
  if (src?.modules) show.modules = clone(src.modules);
  if (src?.rack_modules?.length) show.rack_modules = clone(src.rack_modules);
  if (src?.rack_angles?.length) show.rack_angles = clone(src.rack_angles);
  if (typeof src?.wire_slack_m === "number") show.wire_slack_m = src.wire_slack_m;
  if (typeof src?.rack_gap_m === "number") show.rack_gap_m = src.rack_gap_m;
  return show;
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

/** Pieces per pack: `per_pack` when a whole number 1 or more, else 1. */
export function stockPerPack(item: StockItem): number {
  return typeof item.per_pack === "number" && Number.isInteger(item.per_pack) && item.per_pack >= 1 ? item.per_pack : 1;
}

/**
 * Pieces of each stock item on one cue map: call it on a show view
 * (showView) for one show. What is left takes every show: stockUsageByShow.
 */
export interface StockUse {
  item: StockItem;
  /** Packs (or pieces when there is no per_pack). */
  qty: number;
  perPack: number;
  /** Pieces owned: qty x perPack. */
  units: number;
  /** Inventory entries (cues) carrying this stock item. */
  cues: InventoryItem[];
  /** Pieces on those cues: the sum of each cue's qty (cueQty). */
  used: number;
}

/** Pieces of its stock item on one cue: the entry's `qty` when a whole number 1 or more, else 1. */
export function cueQty(item: { qty?: unknown }): number {
  return typeof item.qty === "number" && Number.isInteger(item.qty) && item.qty >= 1 ? item.qty : 1;
}

/** Sets a cue's piece count: 1 (or less) removes the field, so a single piece is stored as before. */
export function setCueQty(item: InventoryItem, n: number): InventoryItem {
  const next = { ...item };
  if (Number.isInteger(n) && n > 1) next.qty = n;
  else delete next.qty;
  return next;
}

/**
 * A cue's firework as shown in a cue row: "4 × Red peony" when the cue
 * carries more than one piece, unless the name already starts with that
 * count ("4x Red peony", "4 × Red peony"). One piece: the name as is.
 */
export function cueName(item: { name?: unknown; qty?: unknown }): string {
  const name = typeof item.name === "string" ? item.name : "";
  const n = cueQty(item);
  if (n <= 1 || new RegExp(`^\\s*${n}\\s*[x×*](?![a-z])`, "i").test(name)) return name;
  return `${n} × ${name}`;
}

/** Pieces on one cue map's cues for every stock item, in stock order. */
export function stockUsage(lib: Library): StockUse[] {
  const byId = new Map<string, InventoryItem[]>();
  for (const i of lib.inventory) {
    if (typeof i.stock_id !== "string") continue;
    byId.set(i.stock_id, [...(byId.get(i.stock_id) ?? []), i]);
  }
  return (lib.stock ?? []).map((item) => {
    const cues = byId.get(item.id) ?? [];
    const qty = stockQty(item);
    const perPack = stockPerPack(item);
    const used = cues.reduce((n, c) => n + cueQty(c), 0);
    return { item, qty, perPack, units: qty * perPack, cues, used };
  });
}

/**
 * One stock item across every show. Every show fires for real and uses up
 * what is on its cues, so a piece on a cue in one show is not there for
 * another: left = owned - fired - the pieces on cues in all shows that are
 * not archived (an archived show claims nothing). */
export interface StockShowUse {
  item: StockItem;
  qty: number;
  perPack: number;
  units: number;
  /** Shows (not archived) with at least one cue carrying the item, in show order. */
  shows: { show: Show; used: number; cues: InventoryItem[] }[];
  /** Pieces already fired (stock `fired`). */
  fired: number;
  /** Archived shows with cues carrying the item: shown, but they claim nothing. */
  archived: { show: Show; used: number; cues: InventoryItem[] }[];
  /** Pieces on cues across all shows that are not archived. */
  used: number;
  /** units - fired - used: what no show has claimed. Below 0: the shows together need more than is left unfired. */
  left: number;
}

export function stockUsageByShow(lib: Library): StockShowUse[] {
  const per = lib.shows.map((show) => ({ show, uses: stockUsage(showView(lib, show.id)) }));
  return (lib.stock ?? []).map((item, i) => {
    const qty = stockQty(item);
    const perPack = stockPerPack(item);
    const units = qty * perPack;
    const fired = stockFired(item);
    const all = per.map((p) => ({ show: p.show, used: p.uses[i].used, cues: p.uses[i].cues })).filter((x) => x.used > 0);
    const shows = all.filter((x) => !isArchived(x.show));
    const used = shows.reduce((n, x) => n + x.used, 0);
    return { item, qty, perPack, units, fired, shows, archived: all.filter((x) => isArchived(x.show)), used, left: units - fired - used };
  });
}

/** "4 left", "none left", "over by 2". */
export function leftText(u: { left: number }): string {
  return u.left > 0 ? `${u.left} left` : u.left === 0 ? "none left" : `over by ${-u.left}`;
}

/** "over by 2: Christmas 3 + New Years 1, you own 2" (for an item whose shows together need more than owned), ", 4 fired" when some are fired. */
export function overText(u: StockShowUse): string {
  const claims = u.shows.map((x) => `${x.show.name} ${x.used}`).join(" + ");
  return `over by ${-u.left}: ${claims ? `${claims}, ` : ""}you own ${u.units}${u.fired ? `, ${u.fired} fired` : ""}`;
}

// ---------------------------------------------------------------- archived and fired shows

/** An archived show: kept and viewable, but it claims no stock. */
export function isArchived(show: { archived?: unknown } | null | undefined): boolean {
  return show?.archived === true;
}

/** Pieces of a stock item already fired: `fired` when a whole number 0 or more, else 0. */
export function stockFired(item: StockItem): number {
  return typeof item.fired === "number" && Number.isInteger(item.fired) && item.fired >= 0 ? item.fired : 0;
}

/** Today as YYYY-MM-DD, local time. */
export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** "25 Dec 2026" for a YYYY-MM-DD date (the text as is when it is not one). */
export function dateText(iso: unknown): string {
  if (typeof iso !== "string") return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(m[3])} ${months[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

/** Pieces of each stock item on one show's cues (stock id -> pieces; only items in the stock, only above 0). */
export function showStockPieces(lib: Library, showId: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const u of stockUsage(showView(lib, showId))) if (u.used > 0) out[u.item.id] = u.used;
  return out;
}

const setFired = (item: StockItem, n: number): StockItem => {
  const next = { ...item };
  if (n > 0) next.fired = n;
  else delete next.fired;
  return next;
};

/**
 * Archives a show: it keeps everything but claims no stock. With `firedOn`
 * (a date), it was fired: the pieces on its cues are added to each stock
 * item's `fired`, so stock stays true once the fireworks are gone, and the
 * show remembers the date and the pieces. Returns the stock ids changed too.
 */
export function archiveShow(lib: Library, showId: string, firedOn?: string | null): { lib: Library; stockChanged: string[] } {
  const show = showById(lib, showId);
  if (!show) return { lib, stockChanged: [] };
  const next: Show = { ...show, archived: true };
  let stock = lib.stock;
  const stockChanged: string[] = [];
  if (firedOn) {
    const pieces = showStockPieces(lib, showId);
    next.fired = firedOn;
    if (Object.keys(pieces).length) next.fired_pieces = pieces;
    else delete next.fired_pieces;
    stock = (lib.stock ?? []).map((s) => {
      if (!pieces[s.id]) return s;
      stockChanged.push(s.id);
      return setFired(s, stockFired(s) + pieces[s.id]);
    });
  }
  const out: Library = { ...lib, shows: lib.shows.map((s) => (s.id === showId ? next : s)) };
  if (stock) out.stock = stock;
  return { lib: out, stockChanged };
}

/**
 * Unarchives a show: it claims stock again. For a show archived as fired,
 * `putBack` true takes its pieces off the stock items' `fired` again (never
 * below 0; a mistaken "archive as fired"); false keeps them fired and keeps
 * the date as `last_fired` (it was fired, and firing it again needs new
 * fireworks: the stock page shows what is short).
 */
export function unarchiveShow(lib: Library, showId: string, putBack = false): { lib: Library; stockChanged: string[] } {
  const show = showById(lib, showId);
  if (!show) return { lib, stockChanged: [] };
  const next: Show = { ...show };
  delete next.archived;
  let stock = lib.stock;
  const stockChanged: string[] = [];
  if (typeof show.fired === "string") {
    if (putBack) {
      const raw = show.fired_pieces;
      const pieces: Record<string, number> =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? Object.fromEntries(Object.entries(raw).filter(([, n]) => Number.isInteger(n) && n > 0))
          : showStockPieces(lib, showId);
      stock = (lib.stock ?? []).map((s) => {
        if (!pieces[s.id] || !stockFired(s)) return s;
        stockChanged.push(s.id);
        return setFired(s, Math.max(0, stockFired(s) - pieces[s.id]));
      });
    } else next.last_fired = show.fired;
    delete next.fired;
    delete next.fired_pieces;
  }
  const out: Library = { ...lib, shows: lib.shows.map((s) => (s.id === showId ? next : s)) };
  if (stock) out.stock = stock;
  return { lib: out, stockChanged };
}

/** The show's name, marked when it is archived. */
export function showLabel(show: Show): string {
  return isArchived(show) ? `${show.name} (archived)` : show.name;
}

/** Active shows first, then the archived ones, each in library order. */
export function showsActiveFirst(lib: Library): { active: Show[]; archived: Show[] } {
  return { active: lib.shows.filter((s) => !isArchived(s)), archived: lib.shows.filter(isArchived) };
}

/** A compound cake: `compound: true`, or the word "compound" in its name. Its `segments` are its chained cakes. */
export function isCompound(item: { name?: unknown; compound?: unknown }): boolean {
  return item.compound === true || (typeof item.name === "string" && /\bcompound\b/i.test(item.name));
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
  const unlink = (list: InventoryItem[]) =>
    list.map((i) => {
      if (i.stock_id !== id) return i;
      cuesChanged.push(i.id);
      const next = { ...i };
      delete next.stock_id;
      return next;
    });
  const inventory = unlink(lib.inventory);
  const shows = lib.shows.map((s) => (Array.isArray(s.inventory) && s.inventory.some((i) => i.stock_id === id) ? { ...s, inventory: unlink(s.inventory) } : s));
  return { lib: { ...lib, stock: (lib.stock ?? []).filter((s) => s.id !== id), inventory, shows }, cuesChanged };
}

/** A stock item's variants that have a name (shell assortment). */
export function stockVariants(stock: StockItem | null | undefined): StockVariant[] {
  return Array.isArray(stock?.variants) ? stock.variants.filter((v): v is StockVariant => typeof v === "object" && v !== null && typeof v.name === "string" && v.name.trim() !== "") : [];
}

/**
 * Which variant of an assortment is on a cue: the cue's `variant` (by name,
 * any case), else the first variant whose name appears in the cue's name or
 * notes (longest name first), else the first variant, marked assumed.
 * Null when the stock item has no variants.
 */
export function pickVariant(stock: StockItem | null | undefined, cue: Pick<InventoryItem, "variant" | "name" | "notes"> | null | undefined): { variant: StockVariant; assumed: boolean } | null {
  const list = stockVariants(stock);
  if (!list.length) return null;
  const norm = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
  const want = norm(cue?.variant);
  const named = want ? list.find((v) => norm(v.name) === want) : undefined;
  if (named) return { variant: named, assumed: false };
  const hay = `${norm(cue?.name)} ${norm(cue?.notes)}`;
  const inText = [...list].sort((a, b) => b.name.length - a.name.length).find((v) => hay.includes(norm(v.name)));
  if (inText) return { variant: inText, assumed: false };
  return { variant: list[0], assumed: true };
}

/** A cue entry carrying a stock item: link, name and (when the stock has one) duration copied. */
export function assignStock(item: InventoryItem, stock: StockItem): InventoryItem {
  const next: InventoryItem = { ...item, stock_id: stock.id, name: stock.name };
  if (typeof stock.duration_s === "number") next.duration_s = stock.duration_s;
  return next;
}

// ---------------------------------------------------------------- firing positions

export function positionById(lib: Library, id: unknown): FiringPosition | null {
  if (typeof id !== "string") return null;
  return (lib.positions ?? []).find((p) => p.id === id && typeof p.x_m === "number" && Number.isFinite(p.x_m)) ?? null;
}

/**
 * Where a cue fires from: its own `position_id` (an override) first, else
 * the position of the planned module on its channel. Null when neither
 * names a known position.
 */
export function cuePosition(lib: Library, channel: number, cue: number): { position: FiringPosition; from: "cue" | "module" } | null {
  const own = positionById(lib, inventoryAt(lib, channel, cue)?.position_id);
  if (own) return { position: own, from: "cue" };
  const mod = positionById(lib, moduleAt(lib, channel)?.module.position_id);
  return mod ? { position: mod, from: "module" } : null;
}

/** What refers to a position: planned modules and cue entries (overrides). */
export function positionUses(lib: Library, id: string): { modules: PlannedModule[]; cues: InventoryItem[] } {
  return {
    modules: plannedModules(lib).filter((m) => m.position_id === id),
    cues: lib.inventory.filter((i) => i.position_id === id),
  };
}

export function setPosition(lib: Library, p: FiringPosition): Library {
  return { ...lib, positions: upsertBy(lib.positions ?? [], p, (x) => x.id === p.id) };
}

/**
 * Removes a position and every reference to it (modules and cues then
 * fire from their module's position, or the plain layout). Returns what
 * changed, for the sync keys.
 */
export function removePosition(lib: Library, id: string): { lib: Library; modulesChanged: number[]; cuesChanged: string[] } {
  const modulesChanged: number[] = [];
  const cuesChanged: string[] = [];
  const modules = lib.modules?.map((m) => {
    if (m.position_id !== id) return m;
    modulesChanged.push(m.channel);
    const next = { ...m };
    delete next.position_id;
    return next;
  });
  const inventory = lib.inventory.map((i) => {
    if (i.position_id !== id) return i;
    cuesChanged.push(i.id);
    const next = { ...i };
    delete next.position_id;
    return next;
  });
  const next: Library = { ...lib, inventory, positions: (lib.positions ?? []).filter((p) => p.id !== id) };
  if (modules) next.modules = modules;
  return { lib: next, modulesChanged, cuesChanged };
}

/** Moves a position one place up (-1) or down (+1) in the list. */
export function movePosition(lib: Library, id: string, dir: -1 | 1): Library {
  const list = [...(lib.positions ?? [])];
  const i = list.findIndex((p) => p.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return lib;
  [list[i], list[j]] = [list[j], list[i]];
  return { ...lib, positions: list };
}

/** A module (by its channel) at a position, or back to none. */
export function setModulePosition(lib: Library, channel: number, positionId: string | null): Library {
  const modules = (lib.modules ?? []).map((m) => {
    if (m.channel !== channel) return m;
    const next = { ...m };
    if (positionId) next.position_id = positionId;
    else delete next.position_id;
    return next;
  });
  return { ...lib, modules };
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
  const used = new Set(scenesActiveFirst(lib).active.filter((s) => (s.trigger_channel ?? 0) === (triggerChannel ?? 0)).map((s) => s.trigger_button));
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
