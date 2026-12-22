/**
 * Keeping the device's copy of the library and the bridge's in step.
 *
 * The app remembers the document it last got from the bridge (`base`, with
 * its rev) and which items the user changed since (`touched` keys such as
 * "scene:<id>"). When a save is refused because the bridge's rev moved on
 * (409), the app fetches the bridge's document and rebases: it starts from
 * the bridge's document and puts back only the touched items. A touched
 * item that the bridge also changed (it differs from `base` there) is a
 * conflict, and the person chooses: theirs (keep mine) or the newer one.
 */
import type { EmatchStock, FiringPosition, InventoryItem, Library, ModulePosition, PlannedModule, Rack, RackAngle, RackModule, Scene, Show, StockItem } from "./model";

/**
 * "scene:<id>" | "show:<id>" | "mod:<channel>" | "stock:<id>" | "rack:<id>"
 * | "ematch:<length_m>" and, per show,
 * "inv:<show>/<cue id>" | "pos:<show>/<position id>" | "mpos:<show>/<channel>"
 * | "rmod:<show>/<channel>/<rack>" | "smods:<show>" (the show's own module list, as a whole) | "posorder:<show>" (the order of the show's positions). A show's own key
 * covers its name and scenes, not its cue map. "inv:<id>" and "pos:<id>"
 * without a show are the legacy global lists (empty once read).
 */
export type ItemKey = string;

export const sceneKey = (id: string): ItemKey => `scene:${id}`;
export const showKey = (id: string): ItemKey => `show:${id}`;
export const invKey = (showId: string, id: string): ItemKey => `inv:${showId}/${id}`;
export const modKey = (channel: number): ItemKey => `mod:${channel}`;
export const stockKey = (id: string): ItemKey => `stock:${id}`;
export const posKey = (showId: string, id: string): ItemKey => `pos:${showId}/${id}`;
export const mposKey = (showId: string, channel: number): ItemKey => `mpos:${showId}/${channel}`;
export const rackKey = (id: string): ItemKey => `rack:${id}`;
export const ematchKey = (length: number): ItemKey => `ematch:${length}`;
export const rmodKey = (showId: string, channel: number, rackId: string): ItemKey => `rmod:${showId}/${channel}/${rackId}`;
export const rackAngleKey = (showId: string, rackId: string): ItemKey => `rang:${showId}/${rackId}`;
export const showModsKey = (showId: string): ItemKey => `smods:${showId}`;
export const posOrderKey = (showId: string): ItemKey => `posorder:${showId}`;

type AnyItem = Scene | Show | InventoryItem | PlannedModule | StockItem | FiringPosition | ModulePosition | Rack | EmatchStock | RackModule | RackAngle | { order: string[] } | { modules: PlannedModule[] };
type TopList = "scenes" | "shows" | "inventory" | "modules" | "stock" | "positions" | "racks" | "ematches";
type ShowList = "inventory" | "positions" | "module_positions" | "rack_modules" | "rack_angles";

/** Where a key's item lives: a top-level list, or a list inside one show. */
interface Ref {
  get(lib: Library): AnyItem[] | undefined;
  set(lib: Library, list: AnyItem[]): Library;
  match(x: AnyItem): boolean;
  /** Leave the list absent rather than empty when it was absent. */
  optional: boolean;
  /** Items compared and put without these fields (a show without its cue map). */
  core?: (x: AnyItem) => AnyItem;
  merge?: (old: AnyItem, item: AnyItem) => AnyItem;
}

const SHOW_LISTS: ShowList[] = ["inventory", "positions", "module_positions", "rack_modules", "rack_angles"];

/** The fields of a show with keys of their own. */
const CUE_MAP: (keyof Show)[] = [...SHOW_LISTS, "modules"];

/** A show without its cue map: what the "show:<id>" key covers. */
function showCore(x: AnyItem): AnyItem {
  const s = { ...(x as Show) };
  for (const k of CUE_MAP) delete s[k];
  return s;
}

function top(list: TopList, match: (x: AnyItem) => boolean): Ref {
  return {
    get: (lib) => lib[list] as AnyItem[] | undefined,
    set: (lib, next) => ({ ...lib, [list]: next }),
    match,
    optional: list !== "scenes" && list !== "shows" && list !== "inventory",
  };
}

function inShow(showId: string, list: ShowList, match: (x: AnyItem) => boolean): Ref {
  return {
    get: (lib) => lib.shows.find((s) => s.id === showId)?.[list] as AnyItem[] | undefined,
    set: (lib, next) => {
      if (!lib.shows.some((s) => s.id === showId)) return lib; // the show is gone: nothing to put into
      return { ...lib, shows: lib.shows.map((s) => (s.id === showId ? { ...s, [list]: next } : s)) };
    },
    match,
    optional: true,
  };
}

function parseKey(key: ItemKey): Ref | null {
  const i = key.indexOf(":");
  const kind = key.slice(0, i);
  const rest = key.slice(i + 1);
  const slash = rest.indexOf("/");
  const showId = slash >= 0 ? rest.slice(0, slash) : null;
  const id = slash >= 0 ? rest.slice(slash + 1) : rest;
  if (kind === "scene") return top("scenes", (x) => (x as Scene).id === rest);
  if (kind === "show") return { ...top("shows", (x) => (x as Show).id === rest), core: showCore, merge: (old, item) => ({ ...(showCore(item) as Show), ...pick(old as Show) }) };
  if (kind === "mod") return top("modules", (x) => (x as PlannedModule).channel === Number(rest));
  if (kind === "stock") return top("stock", (x) => (x as StockItem).id === rest);
  if (kind === "rack") return top("racks", (x) => (x as Rack).id === rest);
  if (kind === "ematch") return top("ematches", (x) => (x as EmatchStock).length_m === Number(rest));
  if (kind === "rmod" && showId !== null) {
    const j = id.indexOf("/");
    const [channel, rackId] = [Number(id.slice(0, j)), id.slice(j + 1)];
    return inShow(showId, "rack_modules", (x) => (x as RackModule).channel === channel && (x as RackModule).rack_id === rackId);
  }
  if (kind === "rang" && showId !== null) return inShow(showId, "rack_angles", (x) => (x as RackAngle).rack_id === id);
  if (kind === "inv") return showId === null ? top("inventory", (x) => (x as InventoryItem).id === id) : inShow(showId, "inventory", (x) => (x as InventoryItem).id === id);
  if (kind === "pos") return showId === null ? top("positions", (x) => (x as FiringPosition).id === id) : inShow(showId, "positions", (x) => (x as FiringPosition).id === id);
  if (kind === "mpos" && showId !== null) return inShow(showId, "module_positions", (x) => (x as ModulePosition).channel === Number(id));
  return null;
}

/** A show's cue-map fields (kept when its core is put back). */
function pick(s: Show): Partial<Show> {
  const o: Partial<Show> = {};
  for (const k of CUE_MAP) if (k in s) (o as Record<string, unknown>)[k] = s[k];
  return o;
}

const orderOf = (lib: Library, showId: string): { order: string[] } | null => {
  const show = lib.shows.find((s) => s.id === showId);
  return show ? { order: (show.positions ?? []).map((p) => p.id) } : null;
};

/** A show's own module list, or null when it uses the library's. */
const modsOf = (lib: Library, showId: string): { modules: PlannedModule[] } | null => {
  const modules = lib.shows.find((s) => s.id === showId)?.modules;
  return modules ? { modules } : null;
};

export function findItem(lib: Library, key: ItemKey): AnyItem | null {
  if (key.startsWith("smods:")) return modsOf(lib, key.slice(6));
  if (key.startsWith("posorder:")) return orderOf(lib, key.slice(9));
  const k = parseKey(key);
  if (!k) return null;
  const item = (k.get(lib) ?? []).find(k.match) ?? null;
  return item && k.core ? k.core(item) : item;
}

/** JSON with object keys sorted, so equal content compares equal. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export const sameItem = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);

/** `target` with the item `key` set to `item` (in place if present, else appended), or removed when null. */
export function putItem(target: Library, key: ItemKey, item: AnyItem | null): Library {
  if (key.startsWith("posorder:")) {
    const showId = key.slice(9);
    const order = (item as { order?: string[] } | null)?.order;
    if (!order) return target;
    return {
      ...target,
      shows: target.shows.map((s) => {
        if (s.id !== showId || !s.positions) return s;
        const rank = (p: FiringPosition) => (order.includes(p.id) ? order.indexOf(p.id) : order.length);
        return { ...s, positions: [...s.positions].sort((a, b) => rank(a) - rank(b)) };
      }),
    };
  }
  if (key.startsWith("smods:")) {
    const showId = key.slice(6);
    return {
      ...target,
      shows: target.shows.map((s) => {
        if (s.id !== showId) return s;
        const next = { ...s };
        if (item) next.modules = (item as { modules: PlannedModule[] }).modules;
        else delete next.modules;
        return next;
      }),
    };
  }
  const k = parseKey(key);
  if (!k) return target;
  const list = k.get(target) ?? [];
  const i = list.findIndex(k.match);
  let next: AnyItem[];
  if (item === null) next = list.filter((x) => !k.match(x));
  else if (i >= 0) {
    next = [...list];
    next[i] = k.merge ? k.merge(list[i], item) : item;
  } else next = [...list, k.core ? k.core(item) : item];
  if (k.optional && next.length === 0 && k.get(target) === undefined) return target;
  return k.set(target, next);
}

/** Keys that create a container (a show) go first, so the items put into it find it. */
const keyRank = (k: ItemKey) => (k.startsWith("show:") ? 0 : k.startsWith("posorder:") ? 2 : 1);
const ordered = (keys: ItemKey[]) => [...keys].sort((a, b) => keyRank(a) - keyRank(b));

export interface Rebase {
  merged: Library;
  /** Touched items that the bridge changed too. */
  conflicts: ItemKey[];
}

/**
 * The bridge's document with the local changes put back. For a conflict
 * the bridge's version is kept in `merged` until the person chooses.
 */
export function rebase(base: Library, local: Library, remote: Library, touched: ItemKey[]): Rebase {
  let merged = remote;
  const conflicts: ItemKey[] = [];
  for (const key of ordered(touched)) {
    const b = findItem(base, key);
    const l = findItem(local, key);
    const r = findItem(remote, key);
    if (sameItem(l, r)) continue;
    if (!sameItem(b, r)) {
      conflicts.push(key);
      continue;
    }
    merged = putItem(merged, key, l);
  }
  return { merged, conflicts };
}

/** After the person chose: "mine" puts the local versions of the conflicts back too. */
export function resolve(merged: Library, local: Library, conflicts: ItemKey[], choice: "mine" | "theirs"): Library {
  if (choice === "theirs") return merged;
  let out = merged;
  for (const key of ordered(conflicts)) out = putItem(out, key, findItem(local, key));
  return out;
}

/** Plain words for an item key: `Scene "Finale"`. */
export function describeKey(key: ItemKey, local: Library, remote: Library | null): string {
  const item = findItem(local, key) ?? (remote ? findItem(remote, key) : null);
  const name = item && typeof (item as { name?: unknown }).name === "string" ? (item as { name: string }).name : null;
  const kind = key.slice(0, key.indexOf(":"));
  if (kind === "scene") return `Scene "${name ?? "?"}"`;
  if (kind === "show") return `Show "${name ?? "?"}"`;
  const rest = key.slice(key.indexOf(":") + 1);
  const showId = rest.includes("/") ? rest.slice(0, rest.indexOf("/")) : kind === "posorder" || kind === "smods" ? rest : null;
  const show = showId ? (local.shows.find((s) => s.id === showId) ?? remote?.shows.find((s) => s.id === showId)) : null;
  const inShow = show ? ` in "${show.name}"` : "";
  if (kind === "inv") {
    const i = item as InventoryItem | null;
    return i ? `Cue ${i.channel}/${i.cue} "${i.name}"${inShow}` : `An inventory cue${inShow}`;
  }
  if (kind === "mod") return `Module on channel ${key.slice(4)}`;
  if (kind === "stock") return `Stock "${name ?? "?"}"`;
  if (kind === "pos") return `Position "${name ?? "?"}"${inShow}`;
  if (kind === "mpos") return `Module position on channel ${rest.slice(rest.indexOf("/") + 1)}${inShow}`;
  if (kind === "rack") return `Rack "${name ?? "?"}"`;
  if (kind === "ematch") return `E-matches of ${rest} m`;
  if (kind === "rmod") {
    const rackId = rest.split("/").slice(2).join("/");
    const rack = local.racks?.find((r) => r.id === rackId) ?? remote?.racks?.find((r) => r.id === rackId);
    return `Module on channel ${rest.split("/")[1]} at rack "${rack?.name ?? "?"}"${inShow}`;
  }
  if (kind === "rang") {
    const rackId = rest.split("/").slice(1).join("/");
    const rack = local.racks?.find((r) => r.id === rackId) ?? remote?.racks?.find((r) => r.id === rackId);
    return `Angle of rack "${rack?.name ?? "?"}"${inShow}`;
  }
  if (kind === "smods") return `Modules${inShow}`;
  if (kind === "posorder") return `Order of the positions${inShow}`;
  return key;
}

/** Every item key in a library (scenes, shows and their cue maps, modules, stock, racks, e-matches). */
export function itemKeys(lib: Library): ItemKey[] {
  return [
    ...lib.scenes.map((s) => sceneKey(s.id)),
    ...lib.shows.flatMap((s) => [
      showKey(s.id),
      ...(s.inventory ?? []).map((i) => invKey(s.id, i.id)),
      ...(s.positions ?? []).map((p) => posKey(s.id, p.id)),
      ...(s.module_positions ?? []).map((m) => mposKey(s.id, m.channel)),
      ...(s.rack_modules ?? []).map((m) => rmodKey(s.id, m.channel, m.rack_id)),
      ...(s.rack_angles ?? []).map((a) => rackAngleKey(s.id, a.rack_id)),
      ...(s.modules ? [showModsKey(s.id)] : []),
      ...(s.positions?.length ? [posOrderKey(s.id)] : []),
    ]),
    ...lib.inventory.map((i) => `inv:${i.id}`),
    ...(lib.modules ?? []).map((m) => modKey(m.channel)),
    ...(lib.stock ?? []).map((s) => stockKey(s.id)),
    ...(lib.racks ?? []).map((r) => rackKey(r.id)),
    ...(lib.ematches ?? []).map((e) => ematchKey(e.length_m)),
    ...(lib.positions ?? []).map((p) => `pos:${p.id}`),
  ];
}

/** Keys of the items that differ between two libraries (present in one only, or changed). */
export function differingKeys(a: Library, b: Library): ItemKey[] {
  return [...new Set([...itemKeys(a), ...itemKeys(b)])].filter((k) => !sameItem(findItem(a, k), findItem(b, k)));
}

/** The parts of a stored copy that the migration looks at (storage/library.ts StoredLibrary). */
export interface StoredCopy {
  local: Library;
  base: Library;
  baseRev: number | null;
  touched: ItemKey[];
  syncedAt: number | null;
}

const isBlank = (s: StoredCopy) => s.baseRev === null && s.touched.length === 0 && itemKeys(s.local).length === 0;

/**
 * Moving the copy kept under a bridge address (`fromAddress`) to the
 * bridge's device key, where a copy may already be (`atDevice`: the same
 * bridge seen at another address). Nothing unsaved is lost: the edited
 * items of the address copy are put back onto the device copy and stay
 * pending; the sync engine then saves (or rebases) them as usual.
 */
export function mergeStored<T extends StoredCopy>(fromAddress: T, atDevice: T | null): T {
  if (!atDevice || isBlank(atDevice)) return fromAddress;
  if (isBlank(fromAddress)) return atDevice;
  if (fromAddress.touched.length === 0) {
    // No edits here: keep the device copy unless this one saw a newer rev.
    if (atDevice.touched.length === 0 && (fromAddress.baseRev ?? -1) > (atDevice.baseRev ?? -1)) return fromAddress;
    return atDevice;
  }
  let local = atDevice.local;
  for (const k of fromAddress.touched) local = putItem(local, k, findItem(fromAddress.local, k));
  return {
    ...atDevice,
    local,
    touched: [...new Set([...atDevice.touched, ...fromAddress.touched])],
    base: atDevice.baseRev === null ? fromAddress.base : atDevice.base,
    baseRev: atDevice.baseRev ?? fromAddress.baseRev,
  };
}
