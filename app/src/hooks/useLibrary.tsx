/**
 * The library (scenes, shows, cue inventory, planned modules) for the
 * bridge address in Settings: the device's copy, kept in step with the
 * bridge's by LibraryEngine (library/engine.ts).
 */
import { createContext, PropsWithChildren, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { LibraryClient } from "../api/library";
import { EngineState, LibraryEngine } from "../library/engine";
import type { Library } from "../library/model";
import type { ItemKey } from "../library/sync";
import { loadStoredLibrary, saveStoredLibrary } from "../storage/library";
import { useBridge } from "./useBridge";

export interface LibraryContextValue {
  state: EngineState;
  lib: Library;
  /** Not yet saved to the bridge. */
  pending: boolean;
  mutate: (keys: ItemKey[], fn: (lib: Library) => Library) => void;
  syncNow: () => void;
  resolveConflict: (choice: "mine" | "theirs") => void;
  /** For drive mode (send a show). */
  client: LibraryClient;
}

const Ctx = createContext<LibraryContextValue | null>(null);

const TICK_MS = 1000;

export function LibraryProvider({ children }: PropsWithChildren) {
  const { transport, settings, settingsLoaded } = useBridge();
  const address = settings.address;
  // Follows the fallback IP when polling moved to it.
  const client = useMemo(() => new LibraryClient(transport.label), [transport]);
  const [engine] = useState(() => new LibraryEngine(client, () => undefined));
  const state = useSyncExternalStore(engine.subscribe, engine.getState);

  useEffect(() => {
    engine.setClient(client);
  }, [engine, client]);

  // Load the device's copy for this address.
  useEffect(() => {
    if (!settingsLoaded) return;
    let active = true;
    engine.setPersist((s) => void saveStoredLibrary(address, s));
    void loadStoredLibrary(address).then((stored) => {
      if (!active) return;
      engine.load(stored, client);
      void engine.sync();
    });
    return () => {
      active = false;
    };
    // client is picked up by the effect above; reloading on a route change would drop edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, settingsLoaded, engine]);

  useEffect(() => {
    const id = setInterval(() => {
      if (AppState.currentState === "background") return;
      engine.tick();
    }, TICK_MS);
    return () => clearInterval(id);
  }, [engine]);

  const value = useMemo<LibraryContextValue>(
    () => ({
      state,
      lib: state.local,
      pending: state.touched.length > 0,
      mutate: (keys, fn) => engine.mutate(keys, fn),
      syncNow: () => void engine.sync(),
      resolveConflict: (c) => engine.resolveConflict(c),
      client,
    }),
    [state, engine, client],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLibrary(): LibraryContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useLibrary must be used inside LibraryProvider");
  return v;
}
