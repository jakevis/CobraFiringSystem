import { useCallback, useState } from "react";

import { editShow, Library, Show, showsWithScene, showView } from "../library/model";
import type { ItemKey } from "../library/sync";
import { useBridge } from "./useBridge";
import { useLibrary } from "./useLibrary";

export interface CueShow {
  /** The show whose cue map is shown: the last picked, else the first (null when there are no shows). */
  show: Show | null;
  shows: Show[];
  pick: (id: string) => void;
  /** The library as seen from that show (its inventory, positions, module positions). */
  view: Library;
  /** An edit to that show's view, written back into the show (with no show, only its shared parts). */
  mutateView: (keys: ItemKey[], fn: (view: Library) => Library) => void;
}

/**
 * The show Library Cues and Stock and Modules Wire up work on. Each show has its own
 * cue map; the pick is remembered on this device. With one show it is that
 * show.
 */
export function useCueShow(): CueShow {
  const { settings, updateSettings } = useBridge();
  const { lib, mutate } = useLibrary();
  const show = lib.shows.find((s) => s.id === settings.cueShowId) ?? lib.shows[0] ?? null;
  const pick = useCallback((id: string) => updateSettings({ cueShowId: id }), [updateSettings]);
  const id = show?.id ?? null;
  const mutateView = useCallback(
    (keys: ItemKey[], fn: (view: Library) => Library) => {
      mutate(keys, (l) => editShow(l, id, fn));
    },
    [id, mutate],
  );
  return { show, shows: lib.shows, pick, view: showView(lib, id), mutateView };
}

export interface SceneShow {
  /** The show whose cue map the scene is seen through; null: nothing known about the fireworks. */
  show: Show | null;
  /** Shows the person may pick from: the ones holding the scene, else every show. */
  shows: Show[];
  /** True when the scene is in at least one of `shows`. */
  inShow: boolean;
  pick: (id: string | null) => void;
  view: Library;
}

/**
 * The show context for a scene opened on its own (scene editor, its
 * preview, its checks): the show it belongs to; when it is in several, the
 * remembered cue show if it is one of them, else the first, and the person
 * can pick; when it is in none, the only show if there is one, else no show
 * (the preview guesses from the names).
 */
export function useSceneShow(sceneId: string | null): SceneShow {
  const { settings } = useBridge();
  const { lib } = useLibrary();
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const holding = sceneId ? showsWithScene(lib, sceneId) : [];
  const shows = holding.length ? holding : lib.shows;
  const fallback = holding.length
    ? (holding.find((s) => s.id === settings.cueShowId) ?? holding[0])
    : lib.shows.length === 1
      ? lib.shows[0]
      : null;
  const show = picked === undefined ? fallback : picked === null ? null : (shows.find((s) => s.id === picked) ?? fallback);
  return { show, shows, inShow: holding.length > 0, pick: setPicked, view: showView(lib, show?.id ?? null) };
}
