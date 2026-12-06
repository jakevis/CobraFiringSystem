/**
 * Fire: pick a channel, hold a cue to send one fire command.
 *
 * TEST (blue, flask, "TEST FIRE"): the remote accepts the command and marks
 * the cue on its display, but nothing fires. ARMED (red, warning, "LIVE"):
 * holding a cue fires it. Locked (grey, lock) with the reason otherwise.
 * Every fire is hold-to-confirm and sent exactly once, never resent.
 *
 * iPad landscape: banner over a large grid, side panel with the channel
 * list, the modules on the channel and the last command.
 *
 * Stacked (phone, iPad portrait): the six columns set the (square) cells'
 * size, so there is height to spare. The grid sits right under the channel
 * chips, the modules on the channel follow with their details, and the last
 * command is anchored at the bottom of the screen; any height left over is
 * one gap above it. Short screens scroll.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { fireCommand } from "../api/commands";
import type { BridgeStatus } from "../api/status";
import { channelContinuity, firedOnChannel, lastFiredOnChannel, moduleChannels, modulesOnChannel, moduleTitle } from "../api/status";
import type { ControlReply, ModuleMsg } from "../api/types";
import { bridgeProblem, FireBanner, StopButton } from "../components/BridgeBits";
import { CueGrid, CueLegend, FiredSummary } from "../components/Cues";
import { ModuleIcon } from "../components/icons";
import { BatteryGauge, IgniterChip, KeyChip, SignalBars } from "../components/ModuleBits";
import { Screen, useOpenSettings } from "../components/Screen";
import { Chip, EmptyState, Row, Section, SectionBlock, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useCommand } from "../hooks/useCommand";
import { useLayout } from "../hooks/useLayout";
import { useNeededCues } from "../hooks/useNeededCues";
import { useNow } from "../hooks/useNow";
import { flashingCues } from "../lib/bridgeState";
import { formatAge } from "../lib/format";
import type { FireMode } from "../lib/safety";
import { canFire } from "../lib/safety";
import { COLORS, modeColors, RADIUS, SPACE, TOUCH_MIN, TYPE } from "../theme";

/** Default channel: one with a module keyed to ARM, else the remote's, else the first. */
function defaultChannel(status: BridgeStatus | null, channels: number[]): number | null {
  if (!channels.length) return null;
  const armed = channels.find((c) => modulesOnChannel(status, c).some((m) => !m.stale && m.key === "ARM"));
  if (armed !== undefined) return armed;
  const rc = status?.remote?.channel;
  if (rc !== null && rc !== undefined && channels.includes(rc)) return rc;
  return channels[0];
}

const keyedOn = (status: BridgeStatus | null, c: number) => modulesOnChannel(status, c).some((m) => !m.stale && m.key === "ARM");

interface LastCommand {
  label: string;
  mode: FireMode | null;
  at: number;
  reply: ControlReply | null;
}

/** Horizontal channel chips (phone, iPad portrait). */
function ChannelChips({
  channels,
  value,
  onChange,
  status,
}: {
  channels: number[];
  value: number | null;
  onChange: (c: number) => void;
  status: BridgeStatus | null;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll} contentContainerStyle={styles.chips}>
      {channels.map((c) => {
        const active = c === value;
        const keyed = keyedOn(status, c);
        return (
          <Tap
            key={c}
            accessibilityRole="tab"
            accessibilityLabel={`Channel ${c}${keyed ? ", a module key is in ARM" : ""}`}
            accessibilityState={{ selected: active }}
            onPress={() => onChange(c)}
            style={[styles.chip, active && styles.chipActive]}
          >
            <Text style={[styles.chipOver, active && { color: COLORS.accent }]}>CH</Text>
            <Text style={[styles.chipNum, active && { color: COLORS.text }]}>{c}</Text>
            {keyed ? <Ionicons name="key" size={14} color={COLORS.armed} accessibilityElementsHidden /> : null}
          </Tap>
        );
      })}
    </ScrollView>
  );
}

/**
 * One module on the channel, with what the status already says about it:
 * name, key, igniter and voltage, both batteries, signal, how many cues have
 * continuity, and when it was last heard.
 */
function ModuleDetail({ m }: { m: ModuleMsg }) {
  const cont = new Set(m.cont.filter((c) => c >= 1 && c <= 18)).size;
  return (
    <View style={[styles.modDetail, m.stale && styles.modStale]}>
      <View style={styles.modHead}>
        <ModuleIcon size={20} color={COLORS.text2} />
        <Text style={styles.modTitle} numberOfLines={1}>
          {moduleTitle(m)} <Text style={styles.modId}>#{m.id}</Text>
        </Text>
        <KeyChip keyState={m.key} size="sm" />
        <IgniterChip m={m} size="sm" />
        {m.stale ? <Chip text="NOT HEARD" icon="time-outline" tone="warning" size="sm" /> : null}
      </View>
      <View style={styles.modFacts}>
        <BatteryGauge batt={m.batt} />
        <SignalBars dbm={m.signal_dbm} />
        <Text style={styles.modFact} accessibilityLabel={`${cont} of 18 cues with continuity`}>
          {cont}/18 continuity
        </Text>
        <Text style={styles.modFact}>Heard {m.heard_ms === null ? "never" : `${formatAge(m.heard_ms)} ago`}</Text>
      </View>
    </View>
  );
}

function LastLine({ last, now }: { last: LastCommand | null; now: number }) {
  let icon: keyof typeof Ionicons.glyphMap = "ellipse-outline";
  let color: string = COLORS.text3;
  let text = "No command sent from this screen yet.";
  if (last) {
    if (!last.reply) {
      icon = "time-outline";
      color = COLORS.text2;
      text = `${last.label}: sending`;
    } else if (last.reply.ok) {
      icon = "checkmark-circle";
      color = COLORS.ok;
      text = `${last.label}: ${last.reply.result ?? "ok"} · ${formatAge(now - last.at)} ago`;
    } else {
      icon = "alert-circle";
      color = COLORS.danger;
      text = `${last.label}: ${last.reply.error ?? "failed"}. Not resent.`;
    }
  }
  return (
    <View style={styles.last} accessible accessibilityLabel={`Last command: ${text}`}>
      <Ionicons name={icon} size={18} color={color} />
      <Text style={[styles.lastText, last?.reply && !last.reply.ok && { color: COLORS.armedText }]} numberOfLines={2}>
        {text}
      </Text>
    </View>
  );
}

export default function FireScreen() {
  const { state } = useBridge();
  const { run } = useCommand();
  const { tablet, wide, height } = useLayout();
  const now = useNow(250);
  const neededOn = useNeededCues();
  const openSettings = useOpenSettings();
  const status = state.status;
  const channels = moduleChannels(status);
  const [picked, setPicked] = useState<number | null>(null);
  const channel = picked !== null && channels.includes(picked) ? picked : defaultChannel(status, channels);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<LastCommand | null>(null);

  const gate = canFire(status, channel, now);
  const locked = !gate.ok || busy;
  const mods = channel === null ? [] : modulesOnChannel(status, channel);

  const onFire = async (cue: number) => {
    if (channel === null || busy) return;
    // Re-check at the moment of release, not only at render.
    const g = canFire(status, channel, Date.now());
    if (!g.ok) return;
    const cmd = fireCommand(channel, [cue]);
    const label = `${g.mode === "test" ? "Test fire" : "FIRE"} ch ${channel} cue ${cue}`;
    const at = Date.now();
    setBusy(true);
    setLast({ label, mode: g.mode, at, reply: null });
    try {
      // One send. Whatever happens (error, timeout, reconnect) it is never resent.
      const reply = await run(label, cmd, {
        okTitle: g.mode === "test" ? `Test fire sent: ch ${channel} cue ${cue}` : `FIRE sent: ch ${channel} cue ${cue}`,
        failNote: "Not resent. Check the remote, then fire again only if you mean to.",
      });
      setLast({ label, mode: g.mode, at, reply });
    } finally {
      setBusy(false);
    }
  };

  const right = tablet ? null : <StopButton />;

  // --- problem states
  const problem = bridgeProblem({ status, state, onOpenSettings: openSettings });
  let empty = problem;
  if (!empty && status?.control && (status.control.enabled === false || status.control.firing === false)) {
    empty = (
      <EmptyState
        icon="cloud-download-outline"
        tone="warning"
        title="Firmware cannot fire"
        message="Update the bridge firmware to one with the firing control class (version is in Settings)."
      />
    );
  }
  if (!empty && channels.length === 0) {
    empty = (
      <EmptyState
        icon={ModuleIcon}
        title="No modules"
        message="Turn the modules on and set them to the remote's channel, then Refresh modules on Status."
      />
    );
  }
  if (empty) {
    return (
      <Screen title="Fire" right={right}>
        {empty}
        {/* With no module listed the grids are gone, but the remote's fired record still matters. */}
        {!problem && status && Object.keys(status.firedCues).length > 0 ? (
          <FiredSummary status={status} channel={null} now={now} style={styles.summary} />
        ) : null}
      </Screen>
    );
  }

  const c = modeColors(gate.ok ? gate.mode : null);
  // Square cells: as wide as the column allows, and short enough for the screen height.
  const maxCell = wide ? Math.max(60, Math.min(150, Math.floor((height - 360) / 3))) : tablet ? 130 : 110;
  const gap = tablet ? 12 : 7;

  const grid = (
    <View style={[styles.gridPanel, { borderColor: gate.ok ? `${c.main}55` : COLORS.hairline }]}>
      {channel !== null ? (
        <CueGrid
          continuity={channelContinuity(status, channel)}
          fired={firedOnChannel(status, channel)}
          flashing={flashingCues(state, channel, now)}
          last={lastFiredOnChannel(status, channel)}
          needed={neededOn(channel)}
          onFire={onFire}
          locked={locked}
          mode={gate.ok ? gate.mode : null}
          maxCell={maxCell}
          gap={gap}
        />
      ) : null}
      <CueLegend style={styles.legend} showNeeded={channel !== null && neededOn(channel).size > 0} />
      <FiredSummary status={status} channel={channel} now={now} style={styles.summary} />
    </View>
  );

  const modulesSection = (
    <Section title={channel !== null ? `Modules on channel ${channel}` : "Modules"}>
      {mods.map((m) => (
        <Row
          key={m.id}
          icon={ModuleIcon}
          label={`${moduleTitle(m)} #${m.id}`}
          value={
            <View style={styles.rowChips}>
              {m.stale ? <Chip text="NOT HEARD" icon="time-outline" tone="warning" size="sm" /> : null}
              <KeyChip keyState={m.key} size="sm" />
            </View>
          }
        />
      ))}
    </Section>
  );

  const lastSection = (
    <Section title="Last command">
      <SectionBlock style={{ paddingVertical: SPACE.xs }}>
        <LastLine last={last} now={now} />
      </SectionBlock>
    </Section>
  );

  if (wide) {
    return (
      <Screen title="Fire" scroll={false} maxWidth={1400} dimWhenStale>
        <View style={styles.wideRow}>
          <View style={styles.wideGrid}>
            <FireBanner gate={gate} kind="fire" />
            {grid}
          </View>
          <ScrollView style={styles.panel} contentContainerStyle={styles.panelContent}>
            <Section title="Channels">
              {channels.map((ch) => {
                const active = ch === channel;
                const n = modulesOnChannel(status, ch).length;
                return (
                  <Row
                    key={ch}
                    icon={active ? "radio-button-on" : "radio-button-off"}
                    iconColor={active ? COLORS.accent : COLORS.text3}
                    label={`Channel ${ch}`}
                    value={
                      <View style={styles.rowChips}>
                        <Text style={styles.count}>
                          {n} module{n === 1 ? "" : "s"}
                        </Text>
                        {keyedOn(status, ch) ? <Chip text="ARM" icon="key" tone="live" size="sm" /> : null}
                      </View>
                    }
                    onPress={() => setPicked(ch)}
                  />
                );
              })}
            </Section>
            {modulesSection}
            {lastSection}
          </ScrollView>
        </View>
      </Screen>
    );
  }

  return (
    <Screen title="Fire" right={right} dimWhenStale fill contentStyle={{ gap: tablet ? SPACE.xl : SPACE.md }}>
      <FireBanner gate={gate} kind="fire" compact={!tablet} />
      <ChannelChips channels={channels} value={channel} onChange={setPicked} status={status} />
      {grid}
      <Section title={channel !== null ? `Modules on channel ${channel}` : "Modules"}>
        {mods.map((m) => (
          <SectionBlock key={m.id} style={styles.modBlock}>
            <ModuleDetail m={m} />
          </SectionBlock>
        ))}
      </Section>
      {/* Anchored at the bottom: the height left over is one gap above it. */}
      <View style={styles.bottom}>
        {tablet ? lastSection : <LastLine last={last} now={now} />}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  // ScrollView grows by default; the spare height belongs to the grid.
  chipsScroll: { flexGrow: 0 },
  chips: { gap: SPACE.sm, paddingVertical: 2 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: TOUCH_MIN,
    minWidth: 72,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.surface2,
    borderWidth: 1.5,
    borderColor: "transparent",
    justifyContent: "center",
  },
  chipActive: { borderColor: COLORS.accent, backgroundColor: COLORS.accentTint },
  chipOver: { ...TYPE.overline, fontSize: 11, color: COLORS.text3 },
  chipNum: { ...TYPE.numTitle, fontSize: 22, lineHeight: 26, color: COLORS.text2 },
  modBlock: { paddingVertical: SPACE.md },
  modDetail: { gap: SPACE.sm },
  modStale: { opacity: 0.6 },
  modHead: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  modTitle: { ...TYPE.headline, color: COLORS.text, flexShrink: 1 },
  modId: { ...TYPE.callout, color: COLORS.text3 },
  modFacts: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: SPACE.lg, rowGap: SPACE.xs },
  modFact: { ...TYPE.caption, color: COLORS.text2, ...TYPE.num },
  bottom: { marginTop: "auto" },
  gridPanel: {
    backgroundColor: COLORS.surface1,
    borderRadius: RADIUS.xl,
    borderWidth: 1.5,
    padding: SPACE.md,
    gap: SPACE.md,
  },
  legend: { justifyContent: "center" },
  summary: { alignSelf: "stretch" },
  last: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 40 },
  lastText: { ...TYPE.callout, color: COLORS.text2, flex: 1, ...TYPE.num },
  rowChips: { flexDirection: "row", alignItems: "center", gap: 6 },
  count: { ...TYPE.callout, color: COLORS.text2 },
  wideRow: { flex: 1, flexDirection: "row", gap: SPACE.xl, minHeight: 0 },
  wideGrid: { flex: 1, minWidth: 0, gap: SPACE.xl },
  panel: { width: 320, flexGrow: 0 },
  panelContent: { gap: SPACE.xl, paddingBottom: SPACE.lg },
});
