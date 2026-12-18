/**
 * Navigation chrome: a bottom tab bar on phones; on iPad a narrow rail
 * (portrait, Split View) or a full sidebar (landscape), each with the
 * remote's mode and the connection at the top and STOP always at the bottom.
 *
 * Phones: a slim run bar sits above the tabs, on every tab, while a script
 * runs or the remote is ARMED: the mode, the running script and its time,
 * what has just fired (red while it is fresh, up to 5 s), and STOP. Tap it (not STOP) to open the running script. Not shown on Fire
 * and on a script's page, which pin their own STOP and mode.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ConnectionPill, ModeChip, StopButton } from "../components/BridgeBits";
import { FireworkIcon, ModuleIcon, ScriptIcon } from "../components/icons";
import { setRunBarHeight, TAB_BAR_HEIGHT } from "../components/Toast";
import { formatScriptTime, runningScript, scriptLengthCs, showView, UNKNOWN_SCRIPT_LINE } from "../api/scripts";
import type { BridgeStatus } from "../api/status";
import { useScripts } from "../hooks/useScripts";
import { AnyIcon, Glyph, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { RAIL_WIDTH, SIDEBAR_WIDTH, useLayout } from "../hooks/useLayout";
import { useJustFiredFlash } from "../hooks/useJustFired";
import { useNow } from "../hooks/useNow";
import { showPause } from "../lib/bridgeState";
import { haptics } from "../lib/haptics";
import { STALE_MS } from "../lib/safety";
import { groupEvents, groupTitle, showProgress } from "../lib/showProgress";
import { COLORS, HAIRLINE, RADIUS, SPACE, TYPE } from "../theme";

/** Routes shown in the navigation, in order, with [selected, unselected] icons. */
export const TABS: Record<string, { label: string; icon: [AnyIcon, AnyIcon] | AnyIcon }> = {
  Status: { label: "Status", icon: ["pulse", "pulse-outline"] },
  Modules: { label: "Modules", icon: ModuleIcon },
  Fire: { label: "Fire", icon: FireworkIcon },
  Scripts: { label: "Scripts", icon: ScriptIcon },
  Library: { label: "Library", icon: ["library", "library-outline"] },
  Settings: { label: "Settings", icon: ["settings", "settings-outline"] },
};

function TabIcon({ name, focused, color, size }: { name: string; focused: boolean; color: string; size: number }) {
  const spec = TABS[name].icon;
  return (
    <View style={{ width: size + 2, height: size + 2, alignItems: "center", justifyContent: "center" }}>
      {Array.isArray(spec) ? (
        <Glyph icon={spec[focused ? 0 : 1]} size={size} color={color} />
      ) : (
        <Glyph icon={spec} size={size} color={color} filled={focused} />
      )}
    </View>
  );
}

/** "01:23" (whole seconds) for the run bar. */
const mmss = (cs: number | null) => formatScriptTime(cs === null ? null : Math.floor(cs / 100) * 100).slice(0, 5);

/** Phones: mode, the running script and its time, and STOP, above the tabs. */
function RunBar({ status, stale, now, onOpenScript }: { status: BridgeStatus; stale: boolean; now: number; onOpenScript: (id: number) => void }) {
  const scripts = useScripts();
  const { state } = useBridge();
  const pause = showPause(state, now);
  const show = status.show;
  const running = show?.running === true;
  // A run started at the remote has no number from the bridge; runningScript names it when it can.
  const rs = runningScript(show, scripts.scripts);
  const id = rs.id;
  const script = id !== null ? (scripts.scripts?.find((x) => x.id === id) ?? null) : null;
  const { load } = scripts;
  const needNames = running && scripts.scripts === null && !scripts.loading && scripts.error === null && !scripts.unsupported;
  useEffect(() => {
    if (needNames) void load();
  }, [needNames, load]);
  useEffect(() => () => setRunBarHeight(0), []);

  const view = script ? showView(script, show, status.receivedAt, now, id, pause) : null;
  const elapsed = view ? view.elapsedCs : (show?.elapsed_cs ?? null);
  const groups = script ? groupEvents(script.timeline) : [];
  const prog = view && groups.length ? showProgress(groups, show?.elapsed_cs != null ? view.elapsedCs : null, view.nextIndex) : null;
  const last = prog?.justFired ?? null;
  const flashing = useJustFiredFlash(last?.key ?? null, prog?.justFiredAgoCs ?? null, now, pause.paused);
  const test = status.remote?.mode !== "ARMED";
  const firedText = last
    ? `${flashing ? "Just" : "Last"} ${test ? "passed" : "fired"}: ${groupTitle(last, [])}`
    : null;
  const name = script ? script.name || `Script ${script.id}` : id !== null ? `Script #${id}` : "Script running";
  const title = running ? name : "Nothing running";
  const line = running
    ? `${pause.paused ? "Paused · " : ""}${mmss(elapsed)}${script ? ` of ${mmss(scriptLengthCs(script))}` : rs.unknown ? " · from the remote" : ""}`
    : "Armed at the remote";
  return (
    <View style={styles.runBar} onLayout={(e) => setRunBarHeight(e.nativeEvent.layout.height)}>
      <Tap
        style={styles.runMain}
        disabled={id === null}
        onPress={() => id !== null && onOpenScript(id)}
        accessibilityRole={id !== null ? "button" : undefined}
        accessibilityLabel={`${title}, ${line}${firedText ? `, ${firedText}` : ""}${rs.unknown ? `. ${UNKNOWN_SCRIPT_LINE}` : ""}`}
        accessibilityHint={id !== null ? "Opens the running script" : undefined}
        pressedStyle={{ opacity: 0.6 }}
      >
        <ModeChip status={status} stale={stale} size="sm" />
        <View style={styles.runTexts}>
          <Text style={styles.runTitle} numberOfLines={1}>
            {title}
          </Text>
          <Text style={[styles.runLine, pause.paused && running && { color: COLORS.warningText }]} numberOfLines={1}>
            {line}
          </Text>
          {firedText ? (
            <Text style={[styles.runLine, flashing && styles.runFiredNow]} numberOfLines={1}>
              {firedText}
            </Text>
          ) : null}
        </View>
        {id !== null ? <Ionicons name="chevron-forward" size={18} color={COLORS.text3} /> : null}
      </Tap>
      <StopButton />
    </View>
  );
}

export default function TabBar({ state, navigation }: BottomTabBarProps) {
  const { nav } = useLayout();
  const insets = useSafeAreaInsets();
  const bridge = useBridge();
  const now = useNow(1000);
  const status = bridge.state.status;
  const stale = !status || now - status.receivedAt > STALE_MS;
  const routes = state.routes.filter((r) => TABS[r.name]);

  const go = (name: string, key: string, focused: boolean) => {
    const event = navigation.emit({ type: "tabPress", target: key, canPreventDefault: true });
    if (!focused && !event.defaultPrevented) {
      haptics.select();
      navigation.navigate(name);
    }
  };
  const focusedName = state.routes[state.index]?.name;
  const openSettings = () => navigation.navigate("Settings");

  if (nav === "tabs") {
    // Fire and a script's page pin their own STOP and mode; elsewhere the run bar carries them.
    const focusedRoute = state.routes[state.index];
    const inner = focusedRoute?.state as { index?: number; routes: { name: string }[] } | undefined;
    const innerName = inner ? inner.routes[inner.index ?? inner.routes.length - 1]?.name : undefined;
    const ownStop = focusedRoute?.name === "Fire" || (focusedRoute?.name === "Scripts" && innerName === "ScriptDetail");
    const barShown = status !== null && (status.show?.running === true || status.remote?.mode === "ARMED") && !ownStop;
    const openScript = (id: number) => navigation.navigate("Scripts", { screen: "ScriptDetail", params: { id }, initial: false });
    return (
      <View style={[styles.bottomWrap, { paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
        {barShown && status ? <RunBar status={status} stale={stale} now={now} onOpenScript={openScript} /> : null}
        <View style={styles.bottom}>
        {routes.map((r) => {
          const focused = r.name === focusedName;
          const color = focused ? COLORS.accent : COLORS.text3;
          return (
            <Tap
              key={r.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={TABS[r.name].label}
              onPress={() => go(r.name, r.key, focused)}
              style={styles.bottomItem}
            >
              <TabIcon name={r.name} focused={focused} color={color} size={26} />
              <Text style={[styles.bottomLabel, { color }]}>{TABS[r.name].label}</Text>
            </Tap>
          );
        })}
        </View>
      </View>
    );
  }

  const rail = nav === "rail";
  return (
    <View
      style={[
        styles.side,
        { width: (rail ? RAIL_WIDTH : SIDEBAR_WIDTH) + insets.left, paddingLeft: insets.left + SPACE.md, paddingTop: insets.top + SPACE.md, paddingBottom: insets.bottom + SPACE.lg },
      ]}
    >
      {rail ? null : (
        <View style={styles.brand}>
          <Text style={styles.brandText}>Cobra Bridge</Text>
        </View>
      )}
      <View style={[styles.statusBox, rail && styles.statusBoxRail]}>
        <ModeChip status={status} stale={stale} size={rail ? "sm" : "md"} />
        <ConnectionPill now={now} onOpenSettings={openSettings} vertical={rail} style={rail ? undefined : styles.pillFull} />
      </View>
      <View style={styles.items}>
        {routes.map((r) => {
          const focused = r.name === focusedName;
          const color = focused ? COLORS.text : COLORS.text2;
          return (
            <Tap
              key={r.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={TABS[r.name].label}
              onPress={() => go(r.name, r.key, focused)}
              style={[styles.item, rail && styles.itemRail, focused && styles.itemFocused]}
            >
              <TabIcon name={r.name} focused={focused} color={focused ? COLORS.accent : color} size={rail ? 26 : 24} />
              <Text style={[styles.itemLabel, rail && styles.itemLabelRail, { color }]} numberOfLines={1}>
                {TABS[r.name].label}
              </Text>
            </Tap>
          );
        })}
      </View>
      <View style={{ flex: 1 }} />
      <View style={[styles.stopWrap, rail && { alignItems: "center" }]}>
        <StopButton size={rail ? "rail" : "lg"} />
        {rail ? null : (
          <Text style={styles.stopNote}>
            <Ionicons name="information-circle-outline" size={12} color={COLORS.text3} /> Sends stop to the remote at once
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bottomWrap: {
    backgroundColor: COLORS.surface1,
    borderTopWidth: HAIRLINE,
    borderTopColor: COLORS.hairlineStrong,
  },
  bottom: { flexDirection: "row" },
  runBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xs + 2,
    backgroundColor: COLORS.surface2,
    borderBottomWidth: HAIRLINE,
    borderBottomColor: COLORS.hairlineStrong,
  },
  runMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 44 },
  runTexts: { flex: 1, minWidth: 0 },
  runTitle: { ...TYPE.callout, color: COLORS.text, fontWeight: "700" },
  runLine: { ...TYPE.caption, color: COLORS.text2, ...TYPE.num },
  runFiredNow: { color: COLORS.firedText, fontWeight: "800" },
  bottomItem: { flex: 1, height: TAB_BAR_HEIGHT, alignItems: "center", justifyContent: "center", gap: 3 },
  bottomLabel: { fontSize: 11, lineHeight: 13, fontWeight: "600" },
  side: {
    backgroundColor: COLORS.surface1,
    borderRightWidth: HAIRLINE,
    borderRightColor: COLORS.hairlineStrong,
    paddingHorizontal: SPACE.md,
  },
  brand: { paddingHorizontal: SPACE.sm, paddingBottom: SPACE.md },
  brandText: { ...TYPE.title, color: COLORS.text, fontSize: 20 },
  statusBox: {
    gap: SPACE.sm,
    padding: SPACE.md,
    borderRadius: RADIUS.lg,
    backgroundColor: COLORS.surface2,
    marginBottom: SPACE.lg,
  },
  statusBoxRail: { padding: SPACE.xs, paddingVertical: SPACE.sm, alignItems: "center", marginHorizontal: -SPACE.xs },
  pillFull: { alignSelf: "stretch", maxWidth: undefined, backgroundColor: COLORS.surface3 },
  items: { gap: SPACE.xs },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    minHeight: 50,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.md,
  },
  itemRail: { flexDirection: "column", gap: 4, minHeight: 64, paddingHorizontal: 0, justifyContent: "center" },
  itemFocused: { backgroundColor: COLORS.surface3 },
  itemLabel: { ...TYPE.headline },
  itemLabelRail: { fontSize: 12, lineHeight: 14, fontWeight: "600" },
  stopWrap: { gap: SPACE.sm },
  stopNote: { ...TYPE.caption, fontSize: 11, color: COLORS.text3, textAlign: "center" },
});
