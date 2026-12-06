/**
 * Modules: one row per module (channel, type and bank, key, igniter,
 * batteries, signal, 18-dot continuity strip). Phone: tap a row for its
 * detail. iPad: master-detail, the list beside the selected module.
 */
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import { firedOnChannel, lastFiredOnChannel, moduleTitle } from "../api/status";
import { bridgeProblem } from "../components/BridgeBits";
import { CueLegend, FiredSummary } from "../components/Cues";
import { ModuleIcon } from "../components/icons";
import { ModuleRow } from "../components/ModuleBits";
import { Screen, useOpenSettings } from "../components/Screen";
import { EmptyState, Section, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useLayout } from "../hooks/useLayout";
import { useNeededCues } from "../hooks/useNeededCues";
import { useNow } from "../hooks/useNow";
import { flashingCues } from "../lib/bridgeState";
import type { ModulesStackParamList } from "../navigation/ModulesStack";
import { COLORS, RADIUS, SPACE } from "../theme";
import { ModuleDetailPanel } from "./ModuleDetailScreen";

type Props = NativeStackScreenProps<ModulesStackParamList, "ModuleList">;

const NONE = new Set<number>();
const FOOTER =
  "Batteries are 0-9 levels relative to the voltage setting. Signal: closer to 0 dBm is stronger. Continuity needs a real igniter.";

export default function ModulesScreen({ navigation }: Props) {
  const { state, refreshNow } = useBridge();
  const { tablet, contentWidth } = useLayout();
  const now = useNow(250);
  const neededOn = useNeededCues();
  const openSettings = useOpenSettings();
  const [pulling, setPulling] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const status = state.status;
  const mods = status?.modules ?? [];
  const anyNeeded = mods.some((m) => m.channel !== null && [...neededOn(m.channel)].some((c) => !m.cont.includes(c)));
  const split = tablet && contentWidth >= 680;
  const selectedId = selected !== null && mods.some((m) => m.id === selected) ? selected : (mods[0]?.id ?? null);

  const refresh = (
    <RefreshControl
      refreshing={pulling}
      onRefresh={async () => {
        setPulling(true);
        await refreshNow();
        setPulling(false);
      }}
      tintColor={COLORS.text2}
    />
  );

  const problem =
    bridgeProblem({ status, state, onOpenSettings: openSettings }) ??
    (mods.length === 0 ? (
      <EmptyState
        icon={ModuleIcon}
        title="No modules"
        message="Turn the modules on and set them to the remote's channel, then Refresh modules on Status."
      />
    ) : null);
  if (problem) {
    return (
      <Screen title="Modules" refreshControl={refresh}>
        {problem}
      </Screen>
    );
  }

  const list = (
    <Section title={`${mods.length} module${mods.length === 1 ? "" : "s"}`} footer={FOOTER}>
      {mods.map((m) => {
        const active = split && m.id === selectedId;
        return (
          <Tap
            key={m.id}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${moduleTitle(m)} number ${m.id}, channel ${m.channel ?? "unknown"}, key ${m.key ?? "unknown"}`}
            accessibilityHint="Shows the module's cues and settings"
            onPress={() => (split ? setSelected(m.id) : navigation.navigate("ModuleDetail", { id: m.id }))}
            style={[styles.item, active && styles.itemActive]}
            pressedStyle={styles.itemPressed}
          >
            <ModuleRow
              m={m}
              fired={m.channel === null ? NONE : firedOnChannel(status, m.channel)}
              flashing={m.channel === null ? NONE : flashingCues(state, m.channel, now)}
              last={m.channel === null ? NONE : lastFiredOnChannel(status, m.channel)}
              needed={m.channel === null ? NONE : neededOn(m.channel)}
            />
          </Tap>
        );
      })}
    </Section>
  );

  if (!split) {
    return (
      <Screen title="Modules" refreshControl={refresh} dimWhenStale>
        {list}
        <CueLegend showNeeded={anyNeeded} />
        <FiredSummary status={status} channel={null} now={now} />
      </Screen>
    );
  }

  return (
    <Screen title="Modules" scroll={false} maxWidth={1400} dimWhenStale>
      <View style={styles.split}>
        <ScrollView style={styles.listCol} contentContainerStyle={styles.colContent} refreshControl={refresh}>
          {list}
          <CueLegend showNeeded={anyNeeded} />
          <FiredSummary status={status} channel={null} now={now} />
        </ScrollView>
        <ScrollView style={styles.detailCol} contentContainerStyle={styles.colContent}>
          {selectedId !== null ? <ModuleDetailPanel key={selectedId} id={selectedId} /> : null}
        </ScrollView>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  item: { marginHorizontal: -SPACE.sm, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.md },
  itemActive: { backgroundColor: COLORS.surface2, borderWidth: 1, borderColor: COLORS.accent },
  itemPressed: { backgroundColor: COLORS.surface2 },
  split: { flex: 1, flexDirection: "row", gap: SPACE.xl },
  listCol: { flex: 5, minWidth: 0 },
  detailCol: { flex: 6, minWidth: 0 },
  colContent: { gap: SPACE.lg, paddingBottom: SPACE.xl },
});
