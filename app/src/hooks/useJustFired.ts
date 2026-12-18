import { useState } from "react";

import { justFiredFlashing } from "../lib/showProgress";

/**
 * True while the just-fired group (by `key`) should flash: from when the app
 * first shows it as just fired, for up to 5 s (lib/showProgress
 * justFiredFlashing). `now` comes from the caller's useNow, which drives the re-renders.
 * While the script is paused it shows steady (nothing is firing).
 */
export function useJustFiredFlash(key: number | null, agoCs: number | null, now: number, paused = false): boolean {
  const [seen, setSeen] = useState<{ key: number | null; at: number }>({ key, at: now });
  if (seen.key !== key) setSeen({ key, at: now });
  if (key === null || paused) return false;
  return justFiredFlashing(agoCs, seen.key === key ? now - seen.at : 0);
}
