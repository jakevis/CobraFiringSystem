/**
 * Navigation chrome: a bottom tab bar on phones; on iPad a narrow rail
 * (portrait, Split View) or a full sidebar (landscape), each with the
 * remote's mode and the connection at the top and STOP always at the bottom.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ConnectionPill, ModeChip, StopButton } from "../components/BridgeBits";
import { FireworkIcon, ModuleIcon, ScriptIcon } from "../components/icons";
import { TAB_BAR_HEIGHT } from "../components/Toast";
import { AnyIcon, Glyph, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { RAIL_WIDTH, SIDEBAR_WIDTH, useLayout } from "../hooks/useLayout";
import { useNow } from "../hooks/useNow";
import { haptics } from "../lib/haptics";
import { STALE_MS } from "../lib/safety";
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
    return (
      <View style={[styles.bottom, { paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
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
  bottom: {
    flexDirection: "row",
    backgroundColor: COLORS.surface1,
    borderTopWidth: HAIRLINE,
    borderTopColor: COLORS.hairlineStrong,
  },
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
