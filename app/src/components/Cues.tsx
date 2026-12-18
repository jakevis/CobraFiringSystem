/**
 * Cue displays: the 18-dot strip (module rows), the 18-cue grid (module
 * detail and Fire) and the legend. Same meaning everywhere, by colour AND
 * shape / icon / word:
 *
 * - no continuity: empty (hollow dot, dark cell);
 * - continuity: green (filled dot, green cell with a link icon, "CONT");
 * - fired: red (square dot, red cell with a burst, "FIRED");
 * - last fired: red and pulsing, with a white ring ("LAST"); with reduced
 *   motion the ring alone marks it. This is the cue the remote's own lights
 *   flash (its "last fired"); in ARM the remote shows green / red / flashing
 *   exactly like this;
 * - firing now: pulsing red (flame icon, "FIRING"), a few seconds after the
 *   app first sees a cue fired;
 * - needed by a script, no igniter: dark cell with a red outline ring
 *   ("NO IGN"), as the remote's own TEST view shows such cues red.
 *
 * Fired overrides continuity (cueState).
 * The grid mirrors the module's layout: 3 rows of 6 (1-6, 7-12, 13-18).
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { ReactNode, useEffect, useState } from "react";
import { Animated, LayoutChangeEvent, Platform, StyleSheet, Text, View } from "react-native";

import type { BridgeStatus, CueState, FiredCueInfo } from "../api/status";
import { cueState, firedDetails } from "../api/status";
import { formatAge } from "../lib/format";
import { useReducedMotion } from "../hooks/useReducedMotion";
import type { FireMode } from "../lib/safety";
import { COLORS, HAIRLINE, SPACE, TYPE } from "../theme";
import { HoldButton } from "./HoldButton";
import { ContinuityIcon, FiredIcon } from "./icons";
import { AnyIcon, Glyph } from "./ui";

export const CUES = Array.from({ length: 18 }, (_, i) => i + 1);
const COLUMNS = 6;
const ROWS = 3;
const NONE = new Set<number>();

const WORD: Record<CueState, string> = {
  none: "no continuity",
  continuity: "continuity",
  firing: "firing now",
  last: "fired, the last one fired",
  fired: "fired",
  needed: "needed by a script, no igniter",
};
const SHORT: Record<CueState, string> = {
  none: "",
  continuity: "CONT",
  firing: "FIRING",
  last: "LAST",
  fired: "FIRED",
  needed: "NO IGN",
};
const ICON: Record<CueState, AnyIcon | null> = {
  none: null,
  continuity: ContinuityIcon,
  firing: "flame",
  last: FiredIcon,
  fired: FiredIcon,
  needed: null,
};
const CELL_BG: Record<CueState, string> = {
  none: COLORS.cueEmpty,
  continuity: COLORS.continuityCell,
  firing: COLORS.firing,
  last: COLORS.firedCell,
  fired: COLORS.firedCell,
  needed: COLORS.cueEmpty,
};

/** Opacity pulse while `on` (static with reduced motion). */
export function Pulse({ on, children, style }: { on: boolean; children?: ReactNode; style?: object }) {
  const reduced = useReducedMotion();
  const [v] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (!on || reduced) {
      v.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 0.3, duration: 380, useNativeDriver: Platform.OS !== "web" }),
        Animated.timing(v, { toValue: 1, duration: 380, useNativeDriver: Platform.OS !== "web" }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [on, reduced, v]);
  return <Animated.View style={[style, { opacity: v }]}>{children}</Animated.View>;
}

function describe(continuity: Set<number>, fired: Set<number>, last: Set<number>, needed: Set<number>) {
  const sorted = (s: Set<number>) => [...s].sort((a, b) => a - b).join(", ") || "none";
  let text = `Continuity on cues ${sorted(continuity)}; fired ${sorted(fired)}`;
  if (last.size) text += `; last fired ${sorted(last)}`;
  const need = [...needed].filter((c) => !continuity.has(c) && !fired.has(c));
  if (need.length) text += `; needed by a script with no igniter ${sorted(new Set(need))}`;
  return text;
}

/** 18 dots in three groups of six, for list rows. */
export function CueDots({
  continuity,
  fired,
  flashing = NONE,
  last = NONE,
  needed = NONE,
}: {
  continuity: Set<number>;
  fired: Set<number>;
  flashing?: Set<number>;
  last?: Set<number>;
  needed?: Set<number>;
}) {
  return (
    <View style={styles.dots} accessible accessibilityLabel={describe(continuity, fired, last, needed)}>
      {[0, 1, 2].map((g) => (
        <View key={g} style={styles.dotGroup}>
          {CUES.slice(g * 6, g * 6 + 6).map((c) => (
            <Dot key={c} st={cueState(c, continuity, fired, flashing, last, needed)} />
          ))}
        </View>
      ))}
    </View>
  );
}

function Dot({ st }: { st: CueState }) {
  if (st === "none") return <View style={[styles.dot, styles.dotNone]} />;
  if (st === "continuity") return <View style={[styles.dot, { backgroundColor: COLORS.continuity }]} />;
  if (st === "needed") return <View style={[styles.dot, styles.dotNeeded]} />;
  return (
    <Pulse on={st === "firing" || st === "last"}>
      <View
        style={[
          styles.dot,
          styles.dotFired,
          { backgroundColor: st === "firing" ? COLORS.firing : COLORS.fired },
          st === "last" && styles.dotLast,
        ]}
      />
    </Pulse>
  );
}

/** One line: shapes and words, so it reads without colour. `showNeeded` adds the script / no igniter key. */
export function CueLegend({ style, showNeeded }: { style?: object; showNeeded?: boolean }) {
  return (
    <View
      style={[styles.legend, style]}
      accessible
      accessibilityLabel={
        "Legend: green with a link icon is continuity, red with a burst is fired, red with a white ring is the last cue fired, " +
        "pulsing red with a flame is firing now" +
        (showNeeded ? ", a red outline is a cue a script needs that has no igniter" : "")
      }
    >
      <LegendItem swatch={<View style={[styles.swatch, { backgroundColor: COLORS.continuityCell }]}><ContinuityIcon size={13} color={COLORS.white} /></View>} text="Continuity" />
      <LegendItem swatch={<View style={[styles.swatch, { backgroundColor: COLORS.firedCell }]}><FiredIcon size={13} color={COLORS.white} /></View>} text="Fired" />
      <LegendItem
        swatch={
          <Pulse on style={[styles.swatch, styles.swatchLast, { backgroundColor: COLORS.firedCell }]}>
            <FiredIcon size={11} color={COLORS.white} />
          </Pulse>
        }
        text="Last fired"
      />
      <LegendItem
        swatch={
          <Pulse on style={[styles.swatch, { backgroundColor: COLORS.firing }]}>
            <Ionicons name="flame" size={10} color={COLORS.white} />
          </Pulse>
        }
        text="Firing now"
      />
      {showNeeded ? <LegendItem swatch={<View style={[styles.swatch, styles.swatchNeeded]} />} text="Needed by a script, no igniter" /> : null}
      <LegendItem swatch={<View style={[styles.swatch, styles.swatchNone]} />} text="No continuity" />
    </View>
  );
}

const SOURCE_WORD: Record<string, string> = { app: "from the app", remote: "at the remote", script: "by a script" };

function firedLine(f: FiredCueInfo, extraMs: number): string {
  const parts = [`${f.cue}`];
  if (f.source) parts.push(SOURCE_WORD[f.source]);
  if (f.agoMs !== null) parts.push(`${formatAge(f.agoMs + extraMs)} ago`);
  if (f.pending) parts.push("not yet confirmed by the remote");
  return parts.join(", ");
}

/**
 * Under a cue grid: which cues are fired, where from and when, and what the
 * record means. It reflects what the remote reports as fired: cues fired by
 * a command (in any mode), and cues pressed on the remote while it is armed.
 */
export function FiredSummary({ status, channel, now, style }: { status: BridgeStatus | null; channel: number | null; now: number; style?: object }) {
  if (!status) return null;
  if (!status.reportsFired) return <Text style={[styles.summary, style]}>This bridge firmware does not report fired cues.</Text>;
  // One channel, or (null) every channel with fired cues, each prefixed with its channel.
  const channels =
    channel !== null
      ? [channel]
      : [...new Set([...Object.keys(status.firedCues), ...Object.keys(status.fired)].map(Number))].sort((a, b) => a - b);
  const extra = Math.max(0, now - status.receivedAt);
  const lines = channels.flatMap((ch) =>
    firedDetails(status, ch).map((f) => (channel === null ? `ch ${ch} cue ${firedLine(f, extra)}` : firedLine(f, extra))),
  );
  const test = status.remote?.mode === "TEST";
  return (
    <View style={[styles.summaryWrap, style]}>
      {lines.length ? (
        <Text style={styles.summaryFired}>
          <Text style={styles.summaryLabel}>Fired: </Text>
          {lines.join(" · ")}
        </Text>
      ) : null}
      <Text style={styles.summary}>
        Fired shows what the remote reports as fired. It clears when the remote restarts.
        {test ? " Cues pressed on the remote are recorded only while the remote is armed (module keys can stay on TEST)." : ""}
      </Text>
    </View>
  );
}

function LegendItem({ swatch, text }: { swatch: ReactNode; text: string }) {
  return (
    <View style={styles.legendItem}>
      {swatch}
      <Text style={styles.legendText}>{text}</Text>
    </View>
  );
}

/**
 * 3 rows x 6 square cue cells filling the width it is given (up to `maxCell`
 * points per cell). With `onFire`, each cell is a hold-to-confirm button
 * (dimmed and disabled when `locked`), ringed in the mode colour; without
 * it, a read-only display.
 */
export function CueGrid({
  continuity,
  fired,
  flashing,
  last = NONE,
  needed = NONE,
  onFire,
  locked,
  mode = null,
  maxCell = 140,
  gap = 8,
}: {
  continuity: Set<number>;
  fired: Set<number>;
  flashing: Set<number>;
  /** The remote's last fired cue(s): pulsing, ringed. */
  last?: Set<number>;
  /** Cues a script on the remote uses on this channel (shown only when they have no continuity and are not fired). */
  needed?: Set<number>;
  onFire?: (cue: number) => void;
  locked?: boolean;
  /** test: blue ring and fill; live: red ring and fill. */
  mode?: FireMode | null;
  maxCell?: number;
  gap?: number;
}) {
  const [width, setWidth] = useState(0);
  const onLayout = (e: LayoutChangeEvent) => {
    const w = Math.floor(e.nativeEvent.layout.width);
    if (w !== width) setWidth(w);
  };
  const cell = width > 0 ? Math.max(28, Math.min(maxCell, Math.floor((width - gap * (COLUMNS - 1)) / COLUMNS))) : 0;
  const radius = Math.max(8, Math.round(cell * 0.18));
  const showWord = cell >= 64;
  const numberSize = Math.max(15, Math.min(44, Math.round(cell * 0.38)));
  const iconSize = Math.max(11, Math.min(20, Math.round(cell * 0.17)));
  const interactive = !!onFire;
  const ring = mode === "test" ? COLORS.test : mode === "live" ? COLORS.armed : COLORS.hairlineStrong;
  const fill = mode === "live" ? "rgba(255,69,58,0.75)" : "rgba(61,139,255,0.7)";

  const renderCell = (c: number) => {
    const st = cueState(c, continuity, fired, flashing, last, needed);
    const icon = ICON[st];
    const size = { width: cell, height: cell, borderRadius: radius };
    const content = (
      <>
        <Pulse on={st === "firing" || st === "last"} style={[StyleSheet.absoluteFill, { backgroundColor: CELL_BG[st], borderRadius: radius }]} />
        {st === "last" || st === "needed" ? (
          <View
            pointerEvents="none"
            style={[
              styles.cellRing,
              { borderRadius: Math.max(4, radius - 3), borderColor: st === "last" ? COLORS.white : COLORS.fired, borderWidth: cell >= 64 ? 3 : 2 },
            ]}
          />
        ) : null}
        {icon ? (
          <View style={[styles.cellIcon, { top: cell * 0.08, right: cell * 0.08 }]}>
            <Glyph icon={icon} size={iconSize} color={COLORS.white} />
          </View>
        ) : null}
        <Text
          style={[styles.cueNumber, { fontSize: numberSize, lineHeight: Math.round(numberSize * 1.15) }, (st === "none" || st === "needed") && { color: COLORS.text2 }, st === "fired" && { opacity: 0.85 }]}
        >
          {c}
        </Text>
        {showWord ? <Text style={[styles.cueWord, { fontSize: cell >= 96 ? 11 : 10 }]}>{SHORT[st]}</Text> : null}
      </>
    );
    if (interactive) {
      return (
        <HoldButton
          key={c}
          accessibilityLabel={`${mode === "live" ? "Fire" : mode === "test" ? "Test fire" : "Cue"} ${c}, ${WORD[st]}${locked ? ", locked" : ""}`}
          disabled={locked}
          fillColor={fill}
          onConfirm={() => onFire?.(c)}
          style={[styles.cell, size, { borderColor: locked ? COLORS.hairline : ring, borderWidth: locked ? 1 : 2 }, locked && styles.cellLocked]}
          pressedStyle={styles.cellPressed}
        >
          {content}
        </HoldButton>
      );
    }
    return (
      <View key={c} style={[styles.cell, size, { borderColor: COLORS.hairline }]} accessible accessibilityLabel={`Cue ${c}, ${WORD[st]}`}>
        {content}
      </View>
    );
  };

  return (
    <View onLayout={onLayout} style={[styles.gridWrap, { minHeight: cell ? cell * ROWS + gap * (ROWS - 1) : 0 }]}>
      {cell > 0
        ? Array.from({ length: ROWS }, (_, r) => (
            <View key={r} style={[styles.gridRow, { gap, marginTop: r ? gap : 0 }]}>
              {CUES.slice(r * COLUMNS, r * COLUMNS + COLUMNS).map(renderCell)}
            </View>
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  dots: { flexDirection: "row", gap: SPACE.md, alignItems: "center", minHeight: 16 },
  dotGroup: { flex: 1, flexDirection: "row", justifyContent: "space-between", alignItems: "center", maxWidth: 110 },
  dot: { width: 11, height: 11, borderRadius: 6 },
  dotNone: { borderWidth: 1.5, borderColor: COLORS.text3, backgroundColor: "transparent" },
  dotFired: { borderRadius: 2 },
  dotLast: { borderWidth: 2, borderColor: COLORS.white },
  dotNeeded: { borderWidth: 2, borderColor: COLORS.fired, backgroundColor: "transparent" },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: SPACE.lg, rowGap: SPACE.xs, alignItems: "center" },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: { width: 18, height: 18, borderRadius: 5, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  swatchLast: { borderWidth: 2, borderColor: COLORS.white },
  swatchNeeded: { backgroundColor: COLORS.cueEmpty, borderWidth: 2, borderColor: COLORS.fired },
  swatchNone: { backgroundColor: COLORS.cueEmpty, borderWidth: 1, borderColor: COLORS.hairlineStrong },
  legendText: { ...TYPE.caption, color: COLORS.text2 },
  summaryWrap: { gap: SPACE.xs },
  summaryFired: { ...TYPE.caption, color: COLORS.text },
  summaryLabel: { fontWeight: "700", color: COLORS.firedText },
  summary: { ...TYPE.caption, color: COLORS.text3 },
  gridWrap: { width: "100%", alignItems: "center" },
  gridRow: { flexDirection: "row" },
  cell: {
    borderWidth: HAIRLINE,
    backgroundColor: COLORS.cueEmpty,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  cellLocked: { opacity: 0.35 },
  cellPressed: { transform: [{ scale: 0.95 }] },
  cellIcon: { position: "absolute", opacity: 0.95 },
  cellRing: { position: "absolute", top: 3, left: 3, right: 3, bottom: 3 },
  cueNumber: { color: COLORS.white, fontWeight: "800", ...TYPE.num },
  cueWord: { color: COLORS.white, fontWeight: "800", letterSpacing: 1, opacity: 0.9, minHeight: 13 },
});
