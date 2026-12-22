/**
 * Full-screen preview of a scene or a show as a rough fireworks simulation
 * (docs/simulation.md), with its own clock: play / pause, back to the
 * start, scrub, speed, firework names on or off. Opened from the scene and show
 * editors. Nothing here talks to the bridge.
 *
 * The clock reports the time to the renderer ten times a second, like the
 * remote's progress would; the renderer moves on smoothly in between.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useRef, useState } from "react";
import { GestureResponderEvent, LayoutChangeEvent, Modal, Platform, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { formatScriptTime } from "../api/scripts";
import ShowSimulation from "../components/ShowSimulation";
import { Tap } from "../components/ui";
import { KEEP_AWAKE_PREVIEW, useKeepAwakeWhile } from "../hooks/useKeepAwake";
import { useLibrary } from "../hooks/useLibrary";
import { showsActiveFirst, showsWithScene, showView } from "../library/model";
import { sceneTimeline, showTimeline } from "../sim/effects";
import type { SimTimeline } from "../sim/types";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";

/**
 * What to preview. A scene is seen through one show's cue map (`showId`;
 * null: no show, the fireworks are guessed from their names). Left out, the
 * first show holding the scene is used, else the only show.
 */
export type PreviewTarget = { kind: "scene" | "show"; id: string; showId?: string | null };

const TICK_MS = 100;

const RATES = [0.25, 0.5, 1, 2, 4];
/** The speed picked last, kept while the app runs. */
let lastRate = 1;

function useClock(lengthCs: number) {
  const [rate, setRateState] = useState(lastRate);
  const [playing, setPlaying] = useState(true);
  const base = useRef({ cs: 0, ms: 0 });
  const [timeCs, setTimeCs] = useState(0);

  useEffect(() => {
    base.current = { cs: 0, ms: Date.now() };
  }, []);
  const now = () => (playing ? base.current.cs + ((Date.now() - base.current.ms) / 10) * rate : base.current.cs);

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      const t = base.current.cs + ((Date.now() - base.current.ms) / 10) * rate;
      if (t >= lengthCs) {
        base.current = { cs: lengthCs, ms: Date.now() };
        setTimeCs(lengthCs);
        setPlaying(false);
      } else setTimeCs(Math.round(t));
    }, TICK_MS);
    return () => clearInterval(id);
  }, [playing, lengthCs, rate]);

  return {
    timeCs,
    playing,
    rate,
    setRate: (r: number) => {
      const t = Math.min(lengthCs, now());
      base.current = { cs: t, ms: Date.now() };
      setTimeCs(Math.round(t));
      lastRate = r;
      setRateState(r);
    },
    toggle: () => {
      const t = now();
      const from = t >= lengthCs ? 0 : t;
      base.current = { cs: from, ms: Date.now() };
      setTimeCs(Math.round(from));
      setPlaying(!playing);
    },
    seek: (cs: number) => {
      const t = Math.max(0, Math.min(lengthCs, cs));
      base.current = { cs: t, ms: Date.now() };
      setTimeCs(Math.round(t));
    },
  };
}

function Scrubber({ timeline, timeCs, onSeek }: { timeline: SimTimeline; timeCs: number; onSeek: (cs: number) => void }) {
  const [w, setW] = useState(0);
  const len = Math.max(1, timeline.lengthCs);
  const seekAt = (e: GestureResponderEvent) => w > 0 && onSeek((e.nativeEvent.locationX / w) * len);
  const ticks = useMemo(() => [...new Set(timeline.effects.map((e) => Math.round((e.tCs / len) * 400)))], [timeline, len]);
  return (
    <View
      style={styles.scrub}
      onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={seekAt}
      onResponderMove={seekAt}
      accessibilityRole="adjustable"
      accessibilityLabel="Show time"
      accessibilityValue={{ text: formatScriptTime(timeCs) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => onSeek(timeCs + (e.nativeEvent.actionName === "increment" ? 500 : -500))}
    >
      <View style={styles.track} pointerEvents="none">
        {timeline.scenes.length > 1
          ? timeline.scenes.map((s, i) => (
              <View key={i} style={[styles.sceneBand, { left: `${(s.startCs / len) * 100}%`, width: `${((s.endCs - s.startCs) / len) * 100}%` }]} />
            ))
          : null}
        <View style={[styles.fill, { width: `${Math.min(100, (timeCs / len) * 100)}%` }]} />
        {ticks.map((t) => (
          <View key={t} style={[styles.tick, { left: `${t / 4}%` }]} />
        ))}
      </View>
      <View pointerEvents="none" style={[styles.knob, { left: `${Math.min(100, (timeCs / len) * 100)}%` }]} />
    </View>
  );
}

function PreviewBody({ target, onClose }: { target: PreviewTarget; onClose: () => void }) {
  const { lib } = useLibrary();
  const insets = useSafeAreaInsets();
  const scene = target.kind === "scene" ? lib.scenes.find((s) => s.id === target.id) : undefined;
  const show = target.kind === "show" ? lib.shows.find((s) => s.id === target.id) : undefined;
  const ctxId = scene
    ? target.showId !== undefined
      ? target.showId
      : (showsWithScene(lib, scene.id)[0]?.id ?? (showsActiveFirst(lib).active.length === 1 ? showsActiveFirst(lib).active[0].id : null))
    : null;
  const ctx = ctxId ? lib.shows.find((s) => s.id === ctxId) : undefined;
  const timeline = useMemo<SimTimeline>(
    () => (scene ? sceneTimeline(showView(lib, ctxId), scene) : show ? showTimeline(lib, show) : { effects: [], scenes: [], lengthCs: 0 }),
    [lib, scene, show, ctxId],
  );
  const clock = useClock(timeline.lengthCs);
  // The screen stays on while the preview plays (released when paused, ended or closed).
  useKeepAwakeWhile(KEEP_AWAKE_PREVIEW, clock.playing);
  const [labels, setLabels] = useState(true);
  const [barH, setBarH] = useState(0);
  const name = scene?.name ?? show?.name ?? "";
  const current = timeline.scenes.find((s) => clock.timeCs >= s.startCs && clock.timeCs < s.endCs + 200);
  const toggle = clock.toggle;

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === " ") {
        e.preventDefault();
        toggle();
      } else if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, onClose]);

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      <ShowSimulation effects={timeline.effects} timeCs={clock.timeCs} playing={clock.playing} rate={clock.rate} labels={labels} style={[styles.sim, { bottom: barH }]} />

      <View style={[styles.top, { paddingTop: insets.top + SPACE.sm, paddingLeft: insets.left + SPACE.md, paddingRight: insets.right + SPACE.md }]}>
        <Tap style={styles.round} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close the preview" hitSlop={8}>
          <Ionicons name="close" size={24} color={COLORS.text} />
        </Tap>
        <View style={styles.titleBox}>
          <Text style={styles.title} numberOfLines={1}>
            {name || "Preview"}
          </Text>
          <Text style={styles.sub} numberOfLines={1}>
            {timeline.scenes.length > 1 && current ? `${current.name} · ` : ""}
            {scene ? (ctx ? `Cue map of ${ctx.name} · ` : "No show: fireworks guessed · ") : ""}Rough picture from the library, not exact
          </Text>
        </View>
        <Tap
          style={[styles.pill, labels && styles.pillOn]}
          onPress={() => setLabels(!labels)}
          accessibilityRole="switch"
          accessibilityState={{ checked: labels }}
          accessibilityLabel="Show firework names"
        >
          <Ionicons name="text" size={16} color={labels ? COLORS.black : COLORS.text2} />
          <Text style={[styles.pillText, labels && styles.pillTextOn]}>Names</Text>
        </Tap>
      </View>

      {timeline.effects.length === 0 ? (
        <View style={styles.empty} pointerEvents="none">
          <Text style={styles.emptyText}>No events to preview yet.</Text>
        </View>
      ) : null}

      <View onLayout={(e) => setBarH(Math.round(e.nativeEvent.layout.height))} style={[styles.bottom, { paddingBottom: insets.bottom + SPACE.md, paddingLeft: insets.left + SPACE.lg, paddingRight: insets.right + SPACE.lg }]}>
        <Tap style={styles.play} onPress={clock.toggle} accessibilityRole="button" accessibilityLabel={clock.playing ? "Pause" : "Play"}>
          <Ionicons name={clock.playing ? "pause" : "play"} size={26} color={COLORS.black} />
        </Tap>
        <Tap style={styles.round} onPress={() => clock.seek(0)} accessibilityRole="button" accessibilityLabel="Back to the start">
          <Ionicons name="play-skip-back" size={20} color={COLORS.text} />
        </Tap>
        <Tap
          style={[styles.round, clock.rate !== 1 && styles.pillOn]}
          onPress={() => clock.setRate(RATES[(RATES.indexOf(clock.rate) + 1) % RATES.length])}
          accessibilityRole="button"
          accessibilityLabel={`Speed ${clock.rate} times. Change`}
        >
          <Text style={[styles.rate, clock.rate !== 1 && styles.pillTextOn]}>{clock.rate === 0.25 ? "¼" : clock.rate === 0.5 ? "½" : clock.rate}×</Text>
        </Tap>
        <View style={styles.scrubBox}>
          <Scrubber timeline={timeline} timeCs={clock.timeCs} onSeek={clock.seek} />
          <Text style={styles.time}>
            {formatScriptTime(clock.timeCs)} / {formatScriptTime(timeline.lengthCs)}
          </Text>
        </View>
      </View>
    </View>
  );
}

export function SimPreviewModal({ target, onClose }: { target: PreviewTarget | null; onClose: () => void }) {
  return (
    <Modal
      visible={target !== null}
      animationType="fade"
      presentationStyle="fullScreen"
      supportedOrientations={["portrait", "portrait-upside-down", "landscape", "landscape-left", "landscape-right"]}
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {target ? <PreviewBody target={target} onClose={onClose} /> : null}
    </Modal>
  );
}

const glass = "rgba(10,14,22,0.72)";

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#02030a" },
  /** Above the control bar, so the names at the ground stay visible. */
  sim: { position: "absolute", left: 0, right: 0, top: 0 },
  top: { position: "absolute", left: 0, right: 0, top: 0, flexDirection: "row", alignItems: "center", gap: SPACE.md },
  titleBox: { flex: 1, minWidth: 0 },
  title: { ...TYPE.headline, color: COLORS.text },
  sub: { ...TYPE.caption, color: COLORS.text3 },
  round: { width: 44, height: 44, borderRadius: 22, backgroundColor: glass, alignItems: "center", justifyContent: "center" },
  pill: { flexDirection: "row", alignItems: "center", gap: 6, height: 36, paddingHorizontal: SPACE.md, borderRadius: 18, backgroundColor: glass },
  pillOn: { backgroundColor: COLORS.accent },
  pillText: { ...TYPE.caption, color: COLORS.text2 },
  pillTextOn: { color: COLORS.black },
  empty: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  emptyText: { ...TYPE.headline, color: COLORS.text2 },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", alignItems: "center", gap: SPACE.md, paddingTop: SPACE.md, backgroundColor: "#040507" },
  play: { width: 52, height: 52, borderRadius: 26, backgroundColor: COLORS.accent, alignItems: "center", justifyContent: "center" },
  rate: { ...TYPE.headline, color: COLORS.text },
  scrubBox: { flex: 1, minWidth: 0, gap: 2 },
  scrub: { height: 32, justifyContent: "center" },
  track: { height: 6, borderRadius: RADIUS.xs, backgroundColor: "rgba(255,255,255,0.16)", overflow: "hidden" },
  sceneBand: { position: "absolute", top: 0, bottom: 0, backgroundColor: "rgba(255,255,255,0.08)", borderLeftWidth: 1, borderLeftColor: "rgba(255,255,255,0.35)" },
  fill: { position: "absolute", left: 0, top: 0, bottom: 0, backgroundColor: COLORS.accent },
  tick: { position: "absolute", top: 0, bottom: 0, width: 1, backgroundColor: "rgba(255,255,255,0.45)" },
  knob: { position: "absolute", width: 18, height: 18, marginLeft: -9, borderRadius: 9, backgroundColor: COLORS.text },
  time: { ...TYPE.caption, ...TYPE.num, color: COLORS.text2, textAlign: "right" },
});
