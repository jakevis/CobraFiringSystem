/**
 * Cues the scripts stored on the remote use, by channel: the remote's own
 * TEST view shows these red when they have no igniter. Loads the script list
 * once if nothing has loaded it yet (one GET /api/scripts, never repeated on
 * error).
 */
import { useCallback, useEffect } from "react";

import { useScripts } from "./useScripts";

export function useNeededCues(): (channel: number) => Set<number> {
  const { scripts, loading, error, loadedAt, load } = useScripts();
  useEffect(() => {
    if (!scripts && !loading && !error && loadedAt === null) void load();
  }, [scripts, loading, error, loadedAt, load]);
  return useCallback(
    (channel: number) => {
      const out = new Set<number>();
      for (const s of scripts ?? []) for (const e of s.timeline) if (e.channel === channel) for (const c of e.cues) out.add(c);
      return out;
    },
    [scripts],
  );
}
