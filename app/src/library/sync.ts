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
import type { InventoryItem, Library, PlannedModule, Scene, Show, StockItem } from "./model";

export type ItemKey = string; // "scene:<id>" | "show:<id>" | "inv:<id>" | "mod:<channel>" | "stock:<id>"

export const sceneKey = (id: string): ItemKey => `scene:${id}`;
export const showKey = (id: string): ItemKey => `show:${id}`;
export const invKey = (id: string): ItemKey => `inv:${id}`;
export const modKey = (channel: number): ItemKey => `mod:${channel}`;
export const stockKey = (id: string): ItemKey => `stock:${id}`;

type ListName = "scenes" | "shows" | "inventory" | "modules" | "stock";
type AnyItem = Scene | Show | InventoryItem | PlannedModule | StockItem;

function parseKey(key: ItemKey): { list: ListName; match: (x: AnyItem) => boolean } | null {
  const i = key.indexOf(":");
  const kind = key.slice(0, i);
  const id = key.slice(i + 1);
  if (kind === "scene") return { list: "scenes", match: (x) => (x as Scene).id === id };
  if (kind === "show") return { list: "shows", match: (x) => (x as Show).id === id };
  if (kind === "inv") return { list: "inventory", match: (x) => (x as InventoryItem).id === id };
  if (kind === "mod") return { list: "modules", match: (x) => (x as PlannedModule).channel === Number(id) };
  if (kind === "stock") return { list: "stock", match: (x) => (x as StockItem).id === id };
  return null;
}

const listOf = (lib: Library, name: ListName): AnyItem[] => ((lib[name] as AnyItem[] | undefined) ?? []);

export function findItem(lib: Library, key: ItemKey): AnyItem | null {
  const k = parseKey(key);
  return k ? (listOf(lib, k.list).find(k.match) ?? null) : null;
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
  const k = parseKey(key);
  if (!k) return target;
  const list = listOf(target, k.list);
  const i = list.findIndex(k.match);
  let next: AnyItem[];
  if (item === null) next = list.filter((x) => !k.match(x));
  else if (i >= 0) {
    next = [...list];
    next[i] = item;
  } else next = [...list, item];
  if ((k.list === "modules" || k.list === "stock") && next.length === 0 && target[k.list] === undefined) return target;
  return { ...target, [k.list]: next };
}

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
  for (const key of touched) {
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
  for (const key of conflicts) out = putItem(out, key, findItem(local, key));
  return out;
}

/** Plain words for an item key: `Scene "Finale"`. */
export function describeKey(key: ItemKey, local: Library, remote: Library | null): string {
  const item = findItem(local, key) ?? (remote ? findItem(remote, key) : null);
  const name = item && typeof (item as { name?: unknown }).name === "string" ? (item as { name: string }).name : null;
  const kind = key.slice(0, key.indexOf(":"));
  if (kind === "scene") return `Scene "${name ?? "?"}"`;
  if (kind === "show") return `Show "${name ?? "?"}"`;
  if (kind === "inv") {
    const i = item as InventoryItem | null;
    return i ? `Cue ${i.channel}/${i.cue} "${i.name}"` : "An inventory cue";
  }
  if (kind === "mod") return `Module on channel ${key.slice(4)}`;
  if (kind === "stock") return `Stock "${name ?? "?"}"`;
  return key;
}

/** Every item key in a library (scenes, shows, cues, modules, stock). */
export function itemKeys(lib: Library): ItemKey[] {
  return [
    ...lib.scenes.map((s) => sceneKey(s.id)),
    ...lib.shows.map((s) => showKey(s.id)),
    ...lib.inventory.map((i) => invKey(i.id)),
    ...(lib.modules ?? []).map((m) => modKey(m.channel)),
    ...(lib.stock ?? []).map((s) => stockKey(s.id)),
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
