/**
 * Packing-list ticks ("pulled"), per show, kept on this device only (never
 * written to the bridge). Keyed by show id, then by the row key of
 * library/packing.ts (the stock id, or "name:<name>").
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useState } from "react";

const KEY = "cobra-bridge.packing.v1";

type Ticks = Record<string, string[]>;

async function loadAll(): Promise<Ticks> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Ticks = {};
    for (const [k, list] of Object.entries(v as Record<string, unknown>)) if (Array.isArray(list)) out[k] = list.filter((x): x is string => typeof x === "string");
    return out;
  } catch {
    return {};
  }
}

async function saveShow(showId: string, keys: string[]): Promise<void> {
  try {
    const all = await loadAll();
    if (keys.length) all[showId] = keys;
    else delete all[showId];
    await AsyncStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // A convenience: failing to save must not break the app.
  }
}

/** The ticked row keys of one show, with toggle and clear. */
export function usePackingTicks(showId: string): { ticked: ReadonlySet<string>; toggle: (key: string) => void; clear: () => void } {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    loadAll().then((all) => live && setTicked(new Set(all[showId] ?? [])));
    return () => {
      live = false;
    };
  }, [showId]);
  const toggle = useCallback(
    (key: string) =>
      setTicked((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        void saveShow(showId, [...next]);
        return next;
      }),
    [showId],
  );
  const clear = useCallback(() => {
    setTicked(new Set());
    void saveShow(showId, []);
  }, [showId]);
  return { ticked, toggle, clear };
}
