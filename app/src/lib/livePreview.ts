/**
 * The live preview on the script page (docs/simulation.md, "Live preview"):
 * which library show and scene a remote script is, and the simulation's
 * clock from the remote's progress. Pure.
 *
 * Which scene: the show the remote holds exactly (the Scripts list's
 * "Matches <show>", remoteCheck.matchingShow), the scene at the script's
 * place in it. Failing that, a scene in a show that matches this one script
 * on its own (name, events, length, trigger: remoteCheck.scriptMatchesScene),
 * the show picked on the Cues tab first. Otherwise none: no preview.
 *
 * The simulation plays the whole show's timeline (so every cue stands where
 * it does in the show's own preview) with the clock offset to the scene's
 * start: scene time 0 = script time 0.
 */
import type { Script } from "../api/scripts";
import type { ShowMsg } from "../api/types";
import { showScenes } from "../library/csv";
import { showsActiveFirst } from "../library/model";
import type { Library, Scene, Show } from "../library/model";
import { matchingShow, scriptMatchesScene } from "../library/remoteCheck";
import type { SimTimeline } from "../sim/types";

export interface PreviewMatch {
  show: Show;
  scene: Scene;
  /** The whole show matches what the remote holds (else only this scene). */
  wholeShow: boolean;
}

export function previewMatch(lib: Library, scripts: readonly Script[] | null, scriptId: number, preferShowId: string | null = null): PreviewMatch | null {
  if (!scripts) return null;
  const at = scripts.findIndex((s) => s.id === scriptId);
  if (at < 0) return null;
  const { active, archived } = showsActiveFirst(lib);
  const candidates = [...active, ...archived].map((show) => ({ show, scenes: showScenes(lib, show) })).filter((c) => c.scenes.length > 0);
  const whole = candidates.length ? matchingShow(candidates, [...scripts]) : null;
  if (whole && whole.scenes[at]) return { show: whole.show, scene: whole.scenes[at], wholeShow: true };
  const script = scripts[at];
  const ordered = [...candidates.filter((c) => c.show.id === preferShowId), ...candidates.filter((c) => c.show.id !== preferShowId)];
  for (const c of ordered) {
    const scene = c.scenes.find((s) => scriptMatchesScene(script, s));
    if (scene) return { show: c.show, scene, wholeShow: false };
  }
  return null;
}

/** Where the scene starts in the show's timeline (cs), by its place in the show; 0 if not found. */
export function sceneOffsetCs(timeline: SimTimeline, show: Show, lib: Library, scene: Scene): number {
  const i = showScenes(lib, show).findIndex((s) => s.id === scene.id);
  return i >= 0 && timeline.scenes[i] ? timeline.scenes[i].startCs : 0;
}

/** The simulation's clock: show time (cs) and whether it runs on between reports. */
export interface LiveSimClock {
  timeCs: number;
  playing: boolean;
  /** This script is running (or paused) on the remote; false: idle sky. */
  live: boolean;
}

/**
 * From the bridge's `show` line received at local time `receivedAt`, read
 * at `now`. `isThisRun`: the running script is this one (runningScript).
 * `hold`: lib/bridgeState showPause().hold (paused, or elapsed standing
 * still): the clock stands at the reported time. Running: the reported
 * elapsed plus the line's age and the time since it arrived (at most
 * `maxAheadMs`, as showView), and `playing`, so the renderer runs on
 * between reports. Not this run: idle just before the scene's start.
 */
export function liveSimClock(
  show: ShowMsg | null | undefined,
  receivedAt: number,
  now: number,
  isThisRun: boolean,
  hold: boolean,
  offsetCs = 0,
  maxAheadMs = 1000,
): LiveSimClock {
  // Just before the scene's first event: an empty sky (no burst, no name).
  if (!show || show.running !== true || !isThisRun) return { timeCs: offsetCs - 1, playing: false, live: false };
  let elapsed = show.elapsed_cs ?? 0;
  if (!hold) elapsed += Math.min(Math.max(0, (show.age_ms ?? 0) + (now - receivedAt)), maxAheadMs) / 10;
  return { timeCs: offsetCs + elapsed, playing: !hold, live: true };
}
