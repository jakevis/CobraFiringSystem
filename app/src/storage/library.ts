/**
 * The device's copy of the library, per bridge address, with the document
 * and rev it last got from the bridge and the items changed since. Lets
 * scenes be built with the bridge off or out of reach.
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

const key = (address: string) => `cobra-bridge.library.v1:${address}`;

export async function loadStoredLibrary(address: string): Promise<StoredLibrary> {
  try {
    const raw = await AsyncStorage.getItem(key(address));
    if (!raw) return emptyStored();
    const v = JSON.parse(raw) as Partial<StoredLibrary>;
    return {
      local: parseLibrary(v.local),
      base: parseLibrary(v.base),
      baseRev: typeof v.baseRev === "number" ? v.baseRev : null,
      touched: Array.isArray(v.touched) ? v.touched.filter((k): k is string => typeof k === "string") : [],
      syncedAt: typeof v.syncedAt === "number" ? v.syncedAt : null,
    };
  } catch {
    return emptyStored();
  }
}

export async function saveStoredLibrary(address: string, s: StoredLibrary): Promise<void> {
  try {
    await AsyncStorage.setItem(key(address), JSON.stringify(s));
  } catch {
    // A failed local save must not break editing; the bridge copy is the main one.
  }
}
