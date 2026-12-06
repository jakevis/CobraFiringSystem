import type { Units } from "../lib/units";
import { useBridge } from "./useBridge";

/** The length unit chosen in Settings (metres by default). */
export function useUnits(): Units {
  return useBridge().settings.units ?? "m";
}
