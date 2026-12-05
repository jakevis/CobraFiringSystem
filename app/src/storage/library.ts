/**
 * This device's copy of the library, with the document and rev it last got
 * from the bridge and the items changed since. Lets scenes be built with
 * the bridge off or out of reach.
 *
 * Kept per bridge: under the bridge's fixed device id once the app has seen
 * it (the bridge moves between networks, so its address changes), else
 * under the address (older firmware, or not seen yet). The address -> device
 * map is remembered so an offline start at a known address finds its copy.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { emptyLibrary, Library, parseLibrary } from "../library/model";
import type { ItemKey } from "../library/sync";

export interface StoredLibrary {
  local: Library;
  /** The bridge's document as last fetched or saved (empty if never). */
  base: Library;
  /** Its rev; null when this device has never talked to the bridge's store. */
  baseRev: number | null;
  /** Items changed on this device and not yet saved to the bridge. */
  touched: ItemKey[];
  /** When the bridge last confirmed it has our copy (local ms). */
  syncedAt: number | null;
}

export const emptyStored = (): StoredLibrary => ({
  local: emptyLibrary(),
  base: emptyLibrary(),
  baseRev: null,
  touched: [],
  syncedAt: null,
});

/** Where a copy is kept: a bridge's device id, or (older firmware) an address. */
export type StoreRef = { device: string } | { address: string };

const key = (ref: StoreRef) => ("device" in ref ? `cobra-bridge.library.v1:device:${ref.device}` : `cobra-bridge.library.v1:${ref.address}`);
const MAP_KEY = "cobra-bridge.library.devices.v1";

export async function loadDeviceMap(): Promise<Record<string, string>> {
  try {
    const raw = await AsyncStorage.getItem(MAP_KEY);
    const v: unknown = raw ? JSON.parse(raw) : {};
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

export async function rememberDevice(address: string, device: string): Promise<void> {
  const map = await loadDeviceMap();
  if (map[address] === device) return;
  map[address] = device;
  try {
    await AsyncStorage.setItem(MAP_KEY, JSON.stringify(map));
  } catch {
    // Not fatal: the address copy is used until the device id is seen again.
  }
}

/** Where the copy for this address is: the device it was last seen as, else the address. */
export async function storeFor(address: string): Promise<StoreRef> {
  const device = (await loadDeviceMap())[address];
  return device ? { device } : { address };
}

/** The stored copy, or null when there is none. */
export async function findStoredLibrary(ref: StoreRef): Promise<StoredLibrary | null> {
  try {
    const raw = await AsyncStorage.getItem(key(ref));
    return raw ? fromJson(raw) : null;
  } catch {
    return null;
  }
}

export async function loadStoredLibrary(ref: StoreRef): Promise<StoredLibrary> {
  return (await findStoredLibrary(ref)) ?? emptyStored();
}

export async function removeStoredLibrary(ref: StoreRef): Promise<void> {
  try {
    await AsyncStorage.removeItem(key(ref));
  } catch {
    // Left behind: harmless, the address now maps to the device copy.
  }
}

function fromJson(raw: string): StoredLibrary {
  const v = JSON.parse(raw) as Partial<StoredLibrary>;
  return {
    local: parseLibrary(v.local),
    base: parseLibrary(v.base),
    baseRev: typeof v.baseRev === "number" ? v.baseRev : null,
    touched: Array.isArray(v.touched) ? v.touched.filter((k): k is string => typeof k === "string") : [],
    syncedAt: typeof v.syncedAt === "number" ? v.syncedAt : null,
  };
}

export async function saveStoredLibrary(ref: StoreRef, s: StoredLibrary): Promise<void> {
  try {
    await AsyncStorage.setItem(key(ref), JSON.stringify(s));
  } catch {
    // A failed local save must not break editing; the bridge copy is the main one.
  }
}
