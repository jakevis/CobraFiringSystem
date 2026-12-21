/**
 * Scripts stored on the remote (GET /api/scripts), loaded on demand and
 * shared between the list and detail screens.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";

import type { Script } from "../api/scripts";
import { TransportError } from "../api/transport";
import { useBridge } from "./useBridge";

export interface ScriptsState {
  loading: boolean;
  scripts: Script[] | null;
  /** Error text; `unsupported` when the firmware has no /api/scripts. */
  error: string | null;
  unsupported: boolean;
  loadedAt: number | null;
  source: string | null;
}

let current: ScriptsState = {
  loading: false,
  scripts: null,
  error: null,
  unsupported: false,
  loadedAt: null,
  source: null,
};
const listeners = new Set<() => void>();

// The bridge reads a script's events from the remote a few at a time (after a
// send it starts over), so a list fetched meanwhile can hold only some of them.
// Such a list is fetched again, quietly, until every event is there.
const PARTIAL_RETRY_MS = 2000;
const PARTIAL_RETRY_MAX = 45;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;
let retryFn: (() => void) | null = null;
const partial = (scripts: Script[]) => scripts.some((s) => s.timeline.length < (s.events ?? 0));

function set(next: Partial<ScriptsState>) {
  current = { ...current, ...next };
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useScripts() {
  // Keyed by the configured address, so switching to the fallback IP keeps the list.
  const { transport, settings, settingsLoaded } = useBridge();
  const key = settings.address;
  const state = useSyncExternalStore(subscribe, () => current);

  const loadWith = useCallback(async (quiet: boolean) => {
    // Not before the saved address is known (it would ask the default address).
    if (!settingsLoaded) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    if (!quiet) retries = 0;
    if (current.source !== key) set({ scripts: null, loadedAt: null });
    if (!quiet) set({ loading: true, error: null, unsupported: false, source: key });
    try {
      const scripts = await transport.getScripts();
      set({ loading: false, scripts, loadedAt: Date.now() });
      if (partial(scripts) && retries < PARTIAL_RETRY_MAX) {
        retries++;
        retryTimer = setTimeout(() => retryFn?.(), PARTIAL_RETRY_MS);
      }
    } catch (e) {
      if (quiet) return; // keep what is shown; the next open or refresh asks again
      const unsupported = e instanceof TransportError && e.kind === "not_supported";
      set({
        loading: false,
        unsupported,
        error: unsupported
          ? "This bridge firmware does not list scripts yet (no /api/scripts)."
          : e instanceof Error
            ? e.message
            : String(e),
      });
    }
  }, [transport, key, settingsLoaded]);

  const load = useCallback(() => loadWith(false), [loadWith]);
  useEffect(() => {
    retryFn = () => void loadWith(true);
  }, [loadWith]);

  const scripts = state.source === key ? state.scripts : null;
  return { ...state, scripts, load };
}
