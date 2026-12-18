/**
 * Keeps the screen on while a show is live or the preview plays.
 *
 * Each reason has its own tag, so one ending does not let the screen sleep
 * while the other still needs it. Native: expo-keep-awake (iOS idle timer).
 * Web: the browser's Screen Wake Lock where it has one (taken again when the
 * page comes back into view, since the browser drops it when hidden);
 * nothing where it has none. Failures are ignored: a screen that sleeps is
 * not worth an error.
 */
import { activateKeepAwakeAsync, deactivateKeepAwake, isAvailableAsync } from "expo-keep-awake";
import { useEffect } from "react";
import { Platform } from "react-native";

import { useBridge } from "./useBridge";
import { useNow } from "./useNow";

export const KEEP_AWAKE_RUN = "cobra-run";
export const KEEP_AWAKE_PREVIEW = "cobra-preview";

/** Keeps the screen on while `on` is true (and this component is mounted). */
export function useKeepAwakeWhile(tag: string, on: boolean): void {
  useEffect(() => {
    if (!on) return;
    let active = true;
    let held = false;
    const acquire = async () => {
      try {
        if (!(await isAvailableAsync())) return;
        // Taking it again (web, page back in view): let go of the old one first, never two at once.
        if (held) {
          held = false;
          await deactivateKeepAwake(tag).catch(() => {});
        }
        await activateKeepAwakeAsync(tag);
        if (!active) {
          await deactivateKeepAwake(tag);
          return;
        }
        held = true;
      } catch {
        // No wake lock here (an older browser, a hidden page): the screen may sleep.
      }
    };
    void acquire();

    // The browser releases a wake lock when the page is hidden: take it again on return.
    const web = Platform.OS === "web" && typeof document !== "undefined";
    const onVisible = () => {
      if (document.visibilityState === "visible" && active) void acquire();
    };
    if (web) document.addEventListener("visibilitychange", onVisible);

    return () => {
      active = false;
      if (web) document.removeEventListener("visibilitychange", onVisible);
      if (held) void deactivateKeepAwake(tag).catch(() => {});
    };
  }, [tag, on]);
}

/** Longest the screen is kept on after the last good status, with a run last reported live. */
export const RUN_AWAKE_MAX_STALE_MS = 120000;

/**
 * Mounted once (providers): the screen stays on while the remote runs a
 * script (running or paused, started by the app or at the remote). With the
 * bridge out of reach it stays on for 2 minutes after the last status that
 * said so, as the remote keeps running the script.
 */
export function KeepAwakeDuringRun(): null {
  const { state } = useBridge();
  const running = state.status?.show?.running === true;
  const now = useNow(running ? 5000 : 60000);
  const recent = state.status !== null && now - state.status.receivedAt < RUN_AWAKE_MAX_STALE_MS;
  useKeepAwakeWhile(KEEP_AWAKE_RUN, running && recent);
  return null;
}
