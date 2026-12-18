import { useState } from "react";

import { justFiredFlashing } from "../lib/showProgress";

/**
 * True while the just-fired group (by `key`) should flash: from when the app
 * first shows it as just fired, for up to 5 s (lib/showProgress
 * justFiredFlashing). `now` comes from the caller's useNow, which drives the re-renders.
 */
export function useJustFiredFlash(key: number | null, agoCs: number | null, now: number): boolean {
  const [seen, setSeen] = useState<{ key: number | null; at: number }>({ key, at: now });
  if (seen.key !== key) setSeen({ key, at: now });
  if (key === null) return false;
  return justFiredFlashing(agoCs, seen.key === key ? now - seen.at : 0);
}
