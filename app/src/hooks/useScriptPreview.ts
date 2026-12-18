/**
 * The live preview on the script page: is there one for this script (a
 * matching library show, lib/livePreview), is it switched on, and the
 * switch. The choice is remembered per layout class: phones off until
 * turned on, iPad and wide web windows on until turned off
 * (storage/settings previewPhone / previewWide).
 */
import { useCallback, useMemo } from "react";

import { previewMatch, PreviewMatch } from "../lib/livePreview";
import { useBridge } from "./useBridge";
import { useLayout } from "./useLayout";
import { useLibrary } from "./useLibrary";
import { useScripts } from "./useScripts";

export interface ScriptPreview {
  match: PreviewMatch | null;
  /** The switch (whatever the match). */
  on: boolean;
  /** Switched on and there is something to show. */
  shown: boolean;
  setOn: (on: boolean) => void;
}

export function useScriptPreview(scriptId: number | null): ScriptPreview {
  const { settings, updateSettings } = useBridge();
  const { scripts } = useScripts();
  const { lib } = useLibrary();
  const { tablet } = useLayout();
  const match = useMemo(
    () => (scriptId === null ? null : previewMatch(lib, scripts, scriptId, settings.cueShowId)),
    [lib, scripts, scriptId, settings.cueShowId],
  );
  const on = tablet ? settings.previewWide : settings.previewPhone;
  const setOn = useCallback((v: boolean) => updateSettings(tablet ? { previewWide: v } : { previewPhone: v }), [tablet, updateSettings]);
  return { match, on, shown: on && match !== null, setOn };
}
