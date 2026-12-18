/**
 * The simulation on the script page, driven by the remote's clock
 * (docs/simulation.md, "Live preview"). No controls of its own: the remote
 * is the clock. Running: it moves on smoothly from each status read (one
 * clock report per read, the renderer animates in between); paused: it
 * stands at the reported time; no run of this script: the sky at the
 * scene's start, "Starts with the show".
 *
 * Memoised and fed only on a new status read (not on the page's 50 ms
 * redraws), so the native WebView gets one small message per poll.
 */
import { memo, useMemo } from "react";
import { StyleProp, StyleSheet, Text, View, ViewStyle } from "react-native";

import { runningScript } from "../api/scripts";
import { useBridge } from "../hooks/useBridge";
import { useLibrary } from "../hooks/useLibrary";
import { useScripts } from "../hooks/useScripts";
import { showPause } from "../lib/bridgeState";
import { liveSimClock, PreviewMatch, sceneOffsetCs } from "../lib/livePreview";
import { showTimeline } from "../sim/effects";
import { COLORS, SPACE, TYPE } from "../theme";
import ShowSimulation from "./ShowSimulation";

export const PREVIEW_CAPTION = "Simulation. The queue shows what the remote has fired.";
export const NO_PREVIEW_LINE = "No preview: this script does not match a show in the Library.";

function LivePreviewInner({
  match,
  scriptId,
  style,
  height,
}: {
  match: PreviewMatch;
  scriptId: number;
  /** Pass a StyleSheet entry (kept stable, so the page's fast redraws skip this). */
  style?: StyleProp<ViewStyle>;
  height?: number;
}) {
  const { state } = useBridge();
  const { lib } = useLibrary();
  const { scripts } = useScripts();
  const timeline = useMemo(() => showTimeline(lib, match.show), [lib, match.show]);
  const offset = useMemo(() => sceneOffsetCs(timeline, match.show, lib, match.scene), [timeline, match, lib]);

  const status = state.status;
  const show = status?.show ?? null;
  const isThisRun = runningScript(show, scripts).id === scriptId;
  const receivedAt = status?.receivedAt ?? 0;
  // Read as of the status read itself (the renderer runs on from there), so
  // this changes once per read, not on the page's 50 ms redraws.
  const hold = showPause(state, receivedAt).hold;
  const clock = useMemo(() => liveSimClock(show, receivedAt, receivedAt, isThisRun, hold, offset), [show, receivedAt, isThisRun, hold, offset]);

  return (
    <View style={[styles.root, style, height !== undefined && { height }]} accessible accessibilityLabel={`${PREVIEW_CAPTION}${clock.live ? "" : " Starts with the show."}`}>
      <ShowSimulation effects={timeline.effects} timeCs={clock.timeCs} playing={clock.playing} style={StyleSheet.absoluteFill} />
      {!clock.live ? (
        <View style={styles.idle} pointerEvents="none">
          <Text style={styles.idleText}>Starts with the show</Text>
        </View>
      ) : null}
      <View style={styles.captionBox} pointerEvents="none">
        <Text style={styles.caption} numberOfLines={2}>
          {PREVIEW_CAPTION}
        </Text>
      </View>
    </View>
  );
}

export const LivePreview = memo(LivePreviewInner);

const styles = StyleSheet.create({
  root: { overflow: "hidden", borderRadius: 14, backgroundColor: "#02030a", borderWidth: 1, borderColor: COLORS.hairline },
  idle: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  idleText: { ...TYPE.headline, color: COLORS.text2 },
  captionBox: { position: "absolute", left: SPACE.sm, top: SPACE.sm, right: SPACE.sm, alignItems: "flex-start" },
  caption: { ...TYPE.caption, color: COLORS.text2, backgroundColor: "rgba(2,3,10,0.6)", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: "hidden" },
});
