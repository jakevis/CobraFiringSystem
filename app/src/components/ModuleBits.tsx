/**
 * Module display pieces: channel badge, 2-bar battery gauge, signal bars,
 * key / igniter / heard chips and the module row used by the list.
 */
import { StyleSheet, Text, View } from "react-native";

import { moduleTitle } from "../api/status";
import type { ModuleMsg } from "../api/types";
import { formatAge, formatVolts } from "../lib/format";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";
import { CueDots } from "./Cues";
import { BatteryPairIcon, ClipIgniterIcon, IgniterIcon, KeyArmIcon, KeyTestIcon } from "./icons";
import { Chip } from "./ui";

/** The channel, big: "CH" over the number. */
export function ChannelBadge({ channel, size = "md" }: { channel: number | null; size?: "md" | "lg" }) {
  return (
    <View
      style={[styles.channel, size === "lg" && styles.channelLg]}
      accessible
      accessibilityLabel={`Channel ${channel ?? "unknown"}`}
    >
      <Text style={styles.channelOver}>CH</Text>
      <Text style={[styles.channelNum, size === "lg" && styles.channelNumLg]} numberOfLines={1}>
        {channel ?? "?"}
      </Text>
    </View>
  );
}

const levelColor = (v: number | null) =>
  v === null ? COLORS.text3 : v >= 5 ? COLORS.continuity : v >= 3 ? COLORS.warning : COLORS.danger;

/** Two battery levels (0-9) as two thin bars, with the numbers. */
export function BatteryGauge({ batt }: { batt: [number | null, number | null] }) {
  const label = `Batteries ${batt.map((b) => (b === null ? "unknown" : `${b} of 9`)).join(" and ")}`;
  return (
    <View style={styles.gauge} accessible accessibilityLabel={label}>
      <BatteryPairIcon size={18} color={COLORS.text2} />
      <View style={styles.gaugeBars}>
        {batt.map((b, i) => (
          <View key={i} style={styles.gaugeTrack}>
            <View style={[styles.gaugeFill, { width: `${((b ?? 0) / 9) * 100}%`, backgroundColor: levelColor(b) }]} />
          </View>
        ))}
      </View>
      <Text style={styles.gaugeText}>
        {batt.map((b) => (b === null ? "?" : b)).join("·")}
      </Text>
    </View>
  );
}

/** Signal strength bars from dBm (closer to 0 is stronger), with the number. */
export function SignalBars({ dbm }: { dbm: number | null }) {
  const bars = dbm === null ? 0 : dbm >= -20 ? 4 : dbm >= -40 ? 3 : dbm >= -60 ? 2 : dbm >= -80 ? 1 : 0;
  return (
    <View style={styles.signal} accessible accessibilityLabel={`Signal ${dbm === null ? "unknown" : `${dbm} dBm, ${bars} of 4 bars`}`}>
      <View style={styles.signalBars}>
        {[0, 1, 2, 3].map((i) => (
          <View
            key={i}
            style={[styles.signalBar, { height: 5 + i * 3.5 }, i < bars && { backgroundColor: bars <= 1 ? COLORS.warning : COLORS.text }]}
          />
        ))}
      </View>
      <Text style={styles.gaugeText}>{dbm === null ? "?" : dbm} dBm</Text>
    </View>
  );
}

export function KeyChip({ keyState, size = "md" }: { keyState: ModuleMsg["key"]; size?: "sm" | "md" | "lg" }) {
  if (keyState === "ARM") return <Chip text="KEY ARM" icon={KeyArmIcon} tone="live" solid size={size} />;
  if (keyState === "TEST") return <Chip text="KEY TEST" icon={KeyTestIcon} tone="test" size={size} />;
  return <Chip text="KEY ?" icon="help-circle-outline" size={size} />;
}

export function IgniterChip({ m, size = "md" }: { m: ModuleMsg; size?: "sm" | "md" | "lg" }) {
  return <Chip text={`${m.igniter ?? "?"} ${formatVolts(m.volts)}`} icon={m.igniter === "clip-on" ? ClipIgniterIcon : IgniterIcon} size={size} />;
}

/** One module in the list: title, channel, chips, gauges, 18-dot strip. */
export function ModuleRow({
  m,
  fired,
  flashing,
  last,
  needed,
  selected,
}: {
  m: ModuleMsg;
  fired: Set<number>;
  flashing: Set<number>;
  last?: Set<number>;
  needed?: Set<number>;
  selected?: boolean;
}) {
  return (
    <View style={[styles.row, m.stale && styles.rowStale, selected && styles.rowSelected]}>
      <View style={styles.rowHead}>
        <ChannelBadge channel={m.channel} />
        <View style={styles.rowTitleWrap}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {moduleTitle(m)}
            <Text style={styles.rowId}>  #{m.id}</Text>
          </Text>
          <View style={styles.chips}>
            <KeyChip keyState={m.key} size="sm" />
            <IgniterChip m={m} size="sm" />
            {m.stale ? <Chip text={`Not heard ${formatAge(m.heard_ms)}`} icon="time-outline" tone="warning" size="sm" /> : null}
          </View>
        </View>
      </View>
      <View style={styles.metrics}>
        <BatteryGauge batt={m.batt} />
        <SignalBars dbm={m.signal_dbm} />
      </View>
      <CueDots continuity={new Set(m.cont)} fired={fired} flashing={flashing} last={last} needed={needed} />
    </View>
  );
}

const styles = StyleSheet.create({
  channel: {
    width: 52,
    height: 52,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.surface3,
    alignItems: "center",
    justifyContent: "center",
  },
  channelLg: { width: 68, height: 68, borderRadius: RADIUS.lg },
  channelOver: { ...TYPE.overline, fontSize: 10, lineHeight: 12, color: COLORS.text3 },
  channelNum: { ...TYPE.numTitle, fontSize: 22, lineHeight: 26, color: COLORS.text },
  channelNumLg: { fontSize: 30, lineHeight: 34 },
  gauge: { flexDirection: "row", alignItems: "center", gap: 6 },
  gaugeBars: { gap: 3 },
  gaugeTrack: { width: 34, height: 5, borderRadius: 3, backgroundColor: COLORS.surface3, overflow: "hidden" },
  gaugeFill: { height: 5, borderRadius: 3 },
  gaugeText: { ...TYPE.caption, color: COLORS.text2, ...TYPE.num },
  signal: { flexDirection: "row", alignItems: "center", gap: 6 },
  signalBars: { flexDirection: "row", alignItems: "flex-end", gap: 2, height: 16 },
  signalBar: { width: 4, borderRadius: 1, backgroundColor: COLORS.surface3 },
  row: { paddingVertical: SPACE.md, gap: SPACE.md },
  rowStale: { opacity: 0.5 },
  rowSelected: {},
  rowHead: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  rowTitleWrap: { flex: 1, minWidth: 0, gap: 6 },
  rowTitle: { ...TYPE.headline, color: COLORS.text, fontWeight: "700" },
  rowId: { ...TYPE.callout, color: COLORS.text3, fontWeight: "500" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  metrics: { flexDirection: "row", alignItems: "center", gap: SPACE.xl },
});
