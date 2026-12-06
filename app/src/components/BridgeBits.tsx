/**
 * Bridge-specific display pieces: connection pill (+ details sheet), mode
 * chip and hero, the TEST / LIVE / LOCKED banner, STOP, and the empty
 * states for "no bridge" and "no remote".
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { LinearGradient } from "expo-linear-gradient";
import { useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleProp, StyleSheet, Text, View, ViewStyle } from "react-native";

import { stopCommand } from "../api/commands";
import type { BridgeStatus } from "../api/status";
import { useBridge } from "../hooks/useBridge";
import { useCommand } from "../hooks/useCommand";
import { useLayout } from "../hooks/useLayout";
import { useReducedMotion } from "../hooks/useReducedMotion";
import type { BridgeState } from "../lib/bridgeState";
import { formatAge } from "../lib/format";
import type { FireGate, FireMode } from "../lib/safety";
import { STALE_MS } from "../lib/safety";
import { COLORS, ELEVATION, modeColors, RADIUS, SPACE, TOUCH_MIN, TYPE } from "../theme";
import { BridgeIcon, RehearseIcon, RemoteIcon, StopIcon } from "./icons";
import { AnyIcon, Button, Chip, EmptyState, Glyph, Row, Section, Tap, Tone } from "./ui";

// ---------------------------------------------------------------- health

export type HealthKind = "online" | "connecting" | "stale" | "reconnecting" | "offline";

export interface Health {
  kind: HealthKind;
  /** Age of the last good status (ms), null when there is none. */
  age: number | null;
  /** Last good status is older than STALE_MS (or there is none). */
  stale: boolean;
}

export function bridgeHealth(state: BridgeState, now: number): Health {
  const age = state.status ? now - state.status.receivedAt : null;
  const stale = age === null || age > STALE_MS;
  let kind: HealthKind;
  if (!stale && state.connection === "connected") kind = "online";
  else if (!state.status && state.connection === "searching") kind = "connecting";
  else if (state.connection === "connected") kind = "stale";
  else if (!state.status || state.failures >= 3) kind = "offline";
  else kind = "reconnecting";
  return { kind, age, stale };
}

const HEALTH_TONE: Record<HealthKind, { color: string; tone: Tone }> = {
  online: { color: COLORS.ok, tone: "ok" },
  connecting: { color: COLORS.warning, tone: "warning" },
  stale: { color: COLORS.warning, tone: "warning" },
  reconnecting: { color: COLORS.warning, tone: "warning" },
  offline: { color: COLORS.danger, tone: "danger" },
};

/** "cobra-bridge.local" -> "cobra-bridge". */
const shortHost = (label: string) => label.replace(/\.local$/i, "");

function healthLabel(h: Health, host: string): string {
  switch (h.kind) {
    case "online":
      return host;
    case "connecting":
      return "Connecting";
    case "stale":
      return `Stale ${formatAge(h.age)}`;
    case "reconnecting":
      return "Reconnecting";
    default:
      return "Offline";
  }
}

// ---------------------------------------------------------------- connection pill + sheet

/**
 * Compact connection state: green dot + bridge name, amber "Reconnecting",
 * red "Offline". Tap for details. `vertical` stacks it for the narrow rail.
 */
export function ConnectionPill({
  now,
  onOpenSettings,
  vertical,
  style,
}: {
  now: number;
  onOpenSettings?: () => void;
  vertical?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { state, route } = useBridge();
  const [open, setOpen] = useState(false);
  const h = bridgeHealth(state, now);
  const host = shortHost(route.usingFallback && route.fallbackLabel ? route.fallbackLabel : route.primaryLabel);
  const t = HEALTH_TONE[h.kind];
  const label = vertical ? (h.kind === "online" ? "Online" : h.kind === "offline" ? "Offline" : h.kind === "stale" ? "Stale" : "Wait") : healthLabel(h, host);
  return (
    <>
      <Tap
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Bridge connection: ${healthLabel(h, host)}${route.usingFallback ? ", using the saved IP" : ""}`}
        accessibilityHint="Shows connection details"
        hitSlop={6}
        style={[styles.pill, vertical && styles.pillVertical, style]}
      >
        <View style={[styles.dot, { backgroundColor: t.color }]} />
        <Text style={[styles.pillText, vertical && styles.pillTextVertical, h.kind !== "online" && { color: t.color }]} numberOfLines={1}>
          {label}
        </Text>
        {route.usingFallback && !vertical ? <Ionicons name="git-branch-outline" size={13} color={COLORS.warning} /> : null}
      </Tap>
      {open ? <ConnectionSheet now={now} onClose={() => setOpen(false)} onOpenSettings={onOpenSettings} /> : null}
    </>
  );
}

function ConnectionSheet({ now, onClose, onOpenSettings }: { now: number; onClose: () => void; onOpenSettings?: () => void }) {
  const { state, route, refreshNow, settings } = useBridge();
  const { tablet } = useLayout();
  const reduced = useReducedMotion();
  const h = bridgeHealth(state, now);
  const host = shortHost(route.usingFallback && route.fallbackLabel ? route.fallbackLabel : route.primaryLabel);
  const t = HEALTH_TONE[h.kind];
  const words: Record<HealthKind, string> = {
    online: "Connected",
    connecting: "Looking for the bridge",
    stale: "Connected, but the last status is old",
    reconnecting: "Lost the bridge; retrying",
    offline: "The bridge is not answering",
  };
  return (
    <Modal transparent visible animationType={reduced ? "none" : "fade"} onRequestClose={onClose} supportedOrientations={["portrait", "landscape"]}>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close connection details" accessibilityRole="button">
        <Pressable style={[styles.sheet, tablet ? styles.sheetCentered : styles.sheetBottom]} onPress={() => undefined}>
          <ScrollView contentContainerStyle={{ gap: SPACE.lg }}>
            <View style={styles.sheetHead}>
              <View style={[styles.sheetIcon, { backgroundColor: `${t.color}26` }]}>
                <Ionicons name={h.kind === "online" ? "wifi" : "cloud-offline"} size={24} color={t.color} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sheetTitle}>{words[h.kind]}</Text>
                <Text style={styles.sheetSub}>{host}</Text>
              </View>
              <Tap onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" style={styles.close}>
                <Ionicons name="close" size={22} color={COLORS.text2} />
              </Tap>
            </View>
            <Section>
              <Row label="Address" value={route.primaryLabel} />
              <Row label="Last status" value={state.status ? `${formatAge(h.age)} ago` : "none yet"} numeric />
              <Row label="Polling" value={`every ${settings.pollMs < 1000 ? `${settings.pollMs} ms` : `${settings.pollMs / 1000} s`}`} />
              {route.fallbackLabel ? <Row label="Saved IP" value={`${route.fallbackLabel}${route.usingFallback ? " (in use)" : ""}`} /> : null}
              {state.error && h.kind !== "online" ? <Row label="Last error" value={state.error} valueStyle={{ color: COLORS.warningText, fontWeight: "500" }} /> : null}
            </Section>
            {route.usingFallback ? (
              <Text style={styles.sheetNote}>
                {route.primaryLabel} did not answer twice, so status is read from the saved IP. The name is tried again every 15 s.
              </Text>
            ) : null}
            {h.kind !== "online" ? (
              <Text style={styles.sheetNote}>
                Join the same WiFi as the bridge (or its own cobra-bridge network), or set its address in Settings.
              </Text>
            ) : null}
            <View style={styles.sheetButtons}>
              <Button label="Retry now" icon="refresh" onPress={() => void refreshNow()} style={{ flex: 1 }} />
              {onOpenSettings ? (
                <Button
                  label="Settings"
                  icon="settings-outline"
                  onPress={() => {
                    onClose();
                    onOpenSettings();
                  }}
                  style={{ flex: 1 }}
                />
              ) : null}
            </View>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ---------------------------------------------------------------- mode

export interface ModeInfo {
  mode: FireMode | null;
  word: string;
  icon: AnyIcon;
  tone: Tone;
}

/** The remote's mode as words, icon and tone (never colour alone). */
export function modeInfo(status: BridgeStatus | null): ModeInfo {
  const m = status?.remote?.mode ?? null;
  if (!status) return { mode: null, word: "NO BRIDGE", icon: BridgeIcon, tone: "neutral" };
  if (!status.remote || (status.bridge && status.bridge.usb !== "open")) {
    return { mode: null, word: "NO REMOTE", icon: RemoteIcon, tone: "neutral" };
  }
  if (m === "ARMED") return { mode: "live", word: "ARMED", icon: "warning", tone: "live" };
  if (m === "TEST") return { mode: "test", word: "TEST", icon: "flask", tone: "test" };
  return { mode: null, word: "UNKNOWN", icon: "help-circle-outline", tone: "neutral" };
}

/** Compact mode chip (sidebar, headers). Grey with "stale" when the status is old. */
export function ModeChip({ status, stale, size = "md" }: { status: BridgeStatus | null; stale: boolean; size?: "sm" | "md" | "lg" }) {
  const info = modeInfo(status);
  const old = stale && status !== null;
  return (
    <Chip
      text={old ? `${info.word} · OLD` : info.word}
      icon={old ? "time-outline" : info.icon}
      tone={old ? "neutral" : info.tone}
      solid={!old && info.mode === "live"}
      size={size}
      accessibilityLabel={`Remote mode ${info.word}${old ? ", status is out of date" : ""}`}
    />
  );
}

/** The mode, big, on a tinted gradient (Status). */
export function ModeHero({ status, stale, style }: { status: BridgeStatus | null; stale: boolean; style?: StyleProp<ViewStyle> }) {
  const info = modeInfo(status);
  const c = modeColors(stale ? null : info.mode);
  const remote = status?.remote ?? null;
  const sub =
    info.mode === "test"
      ? "Commands are sent, nothing fires. Arm at the remote to fire."
      : info.mode === "live"
        ? "Armed at the remote. Fire and Play fire for real."
        : info.word === "NO REMOTE"
          ? "Plug the COBRA remote into the bridge's USB and turn it on."
          : info.word === "NO BRIDGE"
            ? "Waiting for the bridge."
            : "Check the remote.";
  return (
    <LinearGradient
      colors={[c.deep, COLORS.surface1]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.hero, { borderColor: stale ? COLORS.hairline : `${c.main}66` }, style]}
      accessible
      accessibilityLabel={`Remote mode ${info.word}${stale ? ", status is out of date" : ""}. ${sub}`}
    >
      <View style={styles.heroTop}>
        <Text style={styles.heroOver}>REMOTE</Text>
        {stale && status ? <Chip text="OUT OF DATE" icon="time-outline" tone="warning" size="sm" /> : null}
      </View>
      <View style={styles.heroMain}>
        <Glyph icon={info.icon} size={40} color={stale ? COLORS.text3 : c.text} />
        <Text style={[styles.heroWord, { color: stale ? COLORS.text2 : COLORS.text }]} numberOfLines={1} adjustsFontSizeToFit>
          {info.word}
        </Text>
      </View>
      <Text style={styles.heroSub}>{sub}</Text>
      {remote ? (
        <View style={styles.heroStats}>
          <HeroStat label="Channel" value={remote.channel ?? "?"} />
          <HeroStat label="Battery" value={remote.battery === null ? "?" : `${remote.battery}/9`} />
          <HeroStat label="Remote" value={remote.type_name ?? "?"} />
        </View>
      ) : null}
    </LinearGradient>
  );
}

function HeroStat({ label, value }: { label: string; value: string | number }) {
  return (
    <View style={styles.heroStat}>
      <Text style={styles.heroStatLabel}>{label}</Text>
      <Text style={styles.heroStatValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------- fire banner

/**
 * The state of the fire / play controls, impossible to confuse at a glance:
 * TEST FIRE (blue, flask), LIVE (red, warning), LOCKED (grey, lock).
 */
/** `slim`: one line (word and a short line), for screens that pin it above a scrolling list on phones. */
export function FireBanner({
  gate,
  kind,
  compact,
  slim,
}: {
  gate: FireGate;
  kind: "fire" | "script";
  compact?: boolean;
  slim?: boolean;
}) {
  const c = modeColors(gate.ok ? gate.mode : null);
  let word: string;
  let line: string;
  let icon: AnyIcon;
  if (!gate.ok) {
    word = "LOCKED";
    line = gate.reason;
    icon = "lock-closed";
  } else if (gate.mode === "test") {
    word = kind === "fire" ? "TEST FIRE" : "REHEARSAL";
    line =
      kind === "fire"
        ? "Remote is in TEST: cues are sent but nothing fires."
        : "Remote is in TEST: the script runs on the remote but nothing fires.";
    icon = kind === "fire" ? "flask" : RehearseIcon;
  } else {
    word = "LIVE";
    line = kind === "fire" ? "ARMED: holding a cue fires it." : "ARMED: playing the script fires it.";
    icon = "warning";
  }
  if (slim) {
    const short = !gate.ok ? gate.reason : gate.mode === "test" ? "nothing fires" : kind === "fire" ? "holding a cue fires it" : "playing fires it";
    return (
      <View
        style={[styles.bannerSlim, { backgroundColor: gate.ok ? c.deep : COLORS.surface2, borderColor: gate.ok ? c.main : COLORS.hairline }]}
        accessible
        accessibilityRole="summary"
        accessibilityLiveRegion="polite"
        accessibilityLabel={`${word}. ${line}`}
      >
        <Glyph icon={icon} size={18} color={gate.ok ? c.text : COLORS.text2} />
        <Text style={[styles.bannerWordSlim, { color: gate.ok ? c.text : COLORS.text2 }]}>{word}</Text>
        <Text style={styles.bannerLineSlim} numberOfLines={1}>
          {short}
        </Text>
      </View>
    );
  }
  return (
    <LinearGradient
      colors={gate.ok ? [c.deep, `${c.deep}aa`] : [COLORS.surface2, COLORS.surface1]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 0 }}
      style={[styles.banner, compact && styles.bannerCompact, { borderColor: gate.ok ? c.main : COLORS.hairline }]}
      accessible
      accessibilityRole="summary"
      accessibilityLiveRegion="polite"
      accessibilityLabel={`${word}. ${line}`}
    >
      <View style={[styles.bannerIcon, { backgroundColor: gate.ok ? c.main : COLORS.surface3 }]}>
        <Glyph icon={icon} size={compact ? 20 : 24} color={gate.ok ? COLORS.onColor : COLORS.text2} />
      </View>
      <View style={styles.bannerTexts}>
        <Text style={[styles.bannerWord, compact && styles.bannerWordCompact, { color: gate.ok ? c.text : COLORS.text2 }]}>
          {word}
        </Text>
        <Text style={styles.bannerLine} numberOfLines={2}>
          {line}
        </Text>
      </View>
    </LinearGradient>
  );
}

// ---------------------------------------------------------------- STOP

/** STOP: always enabled, a plain tap, sent once. */
export function StopButton({ size = "md", style }: { size?: "md" | "lg" | "rail"; style?: StyleProp<ViewStyle> }) {
  const { run } = useCommand();
  const [busy, setBusy] = useState(false);
  const onStop = async () => {
    setBusy(true);
    try {
      await run("Stop", stopCommand());
    } finally {
      setBusy(false);
    }
  };
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel="Stop"
      accessibilityHint="Sends stop to the remote immediately"
      accessibilityState={{ busy }}
      onPress={onStop}
      style={[styles.stop, size === "lg" && styles.stopLg, size === "rail" && styles.stopRail, style]}
      pressedStyle={styles.stopPressed}
    >
      <StopIcon size={size === "md" ? 20 : 26} color={COLORS.onColor} />
      <Text style={[styles.stopText, size !== "md" && styles.stopTextLg]}>STOP</Text>
    </Tap>
  );
}

// ---------------------------------------------------------------- empty states

/**
 * The empty state for "can't reach the bridge" or "no remote on USB", or
 * null when the bridge and remote are there.
 */
export function bridgeProblem({
  status,
  state,
  onOpenSettings,
  needRemote = true,
}: {
  status: BridgeStatus | null;
  state: BridgeState;
  onOpenSettings?: () => void;
  needRemote?: boolean;
}) {
  if (!status) {
    if (state.connection === "searching") {
      return <EmptyState icon="radio-outline" title="Looking for the bridge" message="This takes a few seconds on the bridge's WiFi." />;
    }
    return (
      <EmptyState
        icon={BridgeIcon}
        tone="danger"
        title="Can't reach the bridge"
        message="Join the bridge's WiFi (or the same network), or set its address in Settings."
        action={onOpenSettings ? { label: "Open Settings", icon: "settings-outline", onPress: onOpenSettings } : undefined}
      />
    );
  }
  if (needRemote && (!status.remote || (status.bridge && status.bridge.usb !== "open"))) {
    return (
      <EmptyState
        icon={RemoteIcon}
        tone="warning"
        title="No remote on USB"
        message="Plug the COBRA remote into the bridge's USB port and turn it on."
      />
    );
  }
  return null;
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: RADIUS.pill,
    backgroundColor: COLORS.surface2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.hairlineStrong,
    maxWidth: 220,
  },
  pillVertical: { flexDirection: "column", gap: 4, paddingHorizontal: 4, paddingVertical: 8, borderRadius: RADIUS.md, maxWidth: undefined, minHeight: TOUCH_MIN },
  dot: { width: 9, height: 9, borderRadius: 5 },
  pillText: { ...TYPE.caption, color: COLORS.text, fontWeight: "600", flexShrink: 1, ...TYPE.num },
  pillTextVertical: { fontSize: 11, lineHeight: 13 },
  scrim: { flex: 1, backgroundColor: COLORS.scrim, justifyContent: "flex-end" },
  sheet: { backgroundColor: COLORS.surface1, padding: SPACE.xl, ...ELEVATION.floating, maxHeight: "85%" },
  sheetBottom: { borderTopLeftRadius: RADIUS.xl, borderTopRightRadius: RADIUS.xl, paddingBottom: SPACE.xxxl },
  sheetCentered: { alignSelf: "center", width: 460, borderRadius: RADIUS.xl, marginBottom: "auto", marginTop: "auto" },
  sheetHead: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  sheetIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  sheetTitle: { ...TYPE.headline, color: COLORS.text },
  sheetSub: { ...TYPE.caption, color: COLORS.text2 },
  sheetNote: { ...TYPE.callout, color: COLORS.text2 },
  sheetButtons: { flexDirection: "row", gap: SPACE.sm },
  close: { width: TOUCH_MIN, height: TOUCH_MIN, alignItems: "center", justifyContent: "center", borderRadius: 22, backgroundColor: COLORS.surface2 },
  hero: { borderRadius: RADIUS.xl, borderWidth: 1, padding: SPACE.xl, gap: SPACE.sm },
  heroTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 22 },
  heroOver: { ...TYPE.overline, color: COLORS.text2 },
  heroMain: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  heroWord: { ...TYPE.numDisplay, flexShrink: 1, letterSpacing: 2 },
  heroSub: { ...TYPE.callout, color: COLORS.text2 },
  heroStats: { flexDirection: "row", gap: SPACE.sm, marginTop: SPACE.sm },
  heroStat: { flex: 1, backgroundColor: "rgba(255,255,255,0.05)", borderRadius: RADIUS.md, paddingVertical: SPACE.sm, paddingHorizontal: SPACE.md },
  heroStatLabel: { ...TYPE.caption, color: COLORS.text3 },
  heroStatValue: { ...TYPE.numTitle, color: COLORS.text, fontSize: 22 },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    borderRadius: RADIUS.lg,
    borderWidth: 1.5,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
    minHeight: 72,
  },
  bannerCompact: { minHeight: 60, paddingVertical: SPACE.sm, paddingHorizontal: SPACE.md },
  bannerSlim: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    minHeight: 36,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
  },
  bannerWordSlim: { fontSize: 14, lineHeight: 18, fontWeight: "900", letterSpacing: 1.2 },
  bannerLineSlim: { ...TYPE.caption, color: COLORS.text, opacity: 0.9, flex: 1, minWidth: 0 },
  bannerIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  bannerTexts: { flex: 1, minWidth: 0 },
  bannerWord: { fontSize: 22, lineHeight: 26, fontWeight: "900", letterSpacing: 1.5 },
  bannerWordCompact: { fontSize: 19, lineHeight: 23 },
  bannerLine: { ...TYPE.callout, color: COLORS.text, opacity: 0.9 },
  stop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: TOUCH_MIN,
    minWidth: 96,
    paddingHorizontal: SPACE.lg,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.armed,
    ...Platform.select({ web: {}, default: {} }),
  },
  stopLg: { minHeight: 60, borderRadius: RADIUS.lg },
  stopRail: { flexDirection: "column", minWidth: 0, width: 72, height: 72, gap: 2, paddingHorizontal: 0, borderRadius: RADIUS.lg },
  stopPressed: { opacity: 0.8, transform: [{ scale: 0.96 }] },
  stopText: { color: COLORS.onColor, fontSize: 17, fontWeight: "900", letterSpacing: 1.5 },
  stopTextLg: { fontSize: 18 },
});
