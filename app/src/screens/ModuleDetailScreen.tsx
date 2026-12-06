/**
 * One module: header with channel and chips, its 18-cue grid, and igniter /
 * voltage settings. Full screen on phones, beside the list on iPad.
 */
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import { moduleModeCommand } from "../api/commands";
import { firedOnChannel, lastFiredOnChannel, moduleTitle, VOLTS, Volts, voltsOption } from "../api/status";
import { CueGrid, CueLegend, FiredSummary } from "../components/Cues";
import { ClipIgniterIcon, IgniterIcon } from "../components/icons";
import { BatteryGauge, ChannelBadge, IgniterChip, KeyChip, SignalBars } from "../components/ModuleBits";
import { Screen } from "../components/Screen";
import { Button, Chip, EmptyState, Section, SectionBlock, Segmented } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useCommand } from "../hooks/useCommand";
import { useNeededCues } from "../hooks/useNeededCues";
import { useNow } from "../hooks/useNow";
import { flashingCues } from "../lib/bridgeState";
import { formatAge, formatVolts } from "../lib/format";
import type { ModulesStackParamList } from "../navigation/ModulesStack";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";

type Props = NativeStackScreenProps<ModulesStackParamList, "ModuleDetail">;

type Igniter = "eMatch" | "clip-on";

interface Pending {
  igniter: Igniter;
  volts: Volts;
  ok: boolean | null;
}

/** Give it `key={id}` so the pending choices reset when the module changes. */
export function ModuleDetailPanel({ id }: { id: number }) {
  const { state } = useBridge();
  const { run } = useCommand();
  const now = useNow(250);
  const neededOn = useNeededCues();
  const m = state.status?.modules.find((x) => x.id === id) ?? null;

  const [igniter, setIgniter] = useState<Igniter | null>(null);
  const [volts, setVolts] = useState<Volts | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  if (!m) return <EmptyState icon="help-circle-outline" title={`Module #${id} is gone`} message="It is not in the bridge's list right now. Go back to the list." />;

  const reportedVolts = voltsOption(m.volts);
  const chosenIgniter = igniter ?? m.igniter;
  const chosenVolts = volts ?? reportedVolts;
  const changed = chosenIgniter !== m.igniter || chosenVolts !== reportedVolts;
  const sending = pending !== null && pending.ok === null;
  const applied = pending?.ok === true && m.igniter === pending.igniter && reportedVolts === pending.volts;

  const apply = async () => {
    if (!chosenIgniter || !chosenVolts) return;
    const cmd = moduleModeCommand(m.id, chosenIgniter === "eMatch", chosenVolts);
    setPending({ igniter: chosenIgniter, volts: chosenVolts, ok: null });
    const reply = await run(`Module ${m.id}: ${chosenIgniter} ${chosenVolts} V`, cmd);
    setPending({ igniter: chosenIgniter, volts: chosenVolts, ok: reply.ok });
    setIgniter(null);
    setVolts(null);
  };

  const channel = m.channel;
  let statusLine = `Module reports ${m.igniter ?? "?"} ${formatVolts(m.volts)}.`;
  let statusColor: string = COLORS.text3;
  if (pending?.ok === null) statusLine = "Sending...";
  else if (pending?.ok && !applied) {
    statusLine = `Waiting for the module to report ${pending.igniter} ${pending.volts} V.`;
    statusColor = COLORS.warningText;
  } else if (applied) {
    statusLine = `Module now reports ${m.igniter} ${formatVolts(m.volts)}.`;
    statusColor = COLORS.continuityText;
  }

  return (
    <>
      <View style={[styles.head, m.stale && { opacity: 0.6 }]}>
        <ChannelBadge channel={channel} size="lg" />
        <View style={styles.headText}>
          <Text style={styles.title} numberOfLines={1}>
            {moduleTitle(m)} <Text style={styles.id}>#{m.id}</Text>
          </Text>
          <View style={styles.chips}>
            <KeyChip keyState={m.key} />
            <IgniterChip m={m} />
            <Chip
              text={m.stale ? `Not heard ${formatAge(m.heard_ms)}` : `Heard ${formatAge(m.heard_ms)} ago`}
              icon="time-outline"
              tone={m.stale ? "warning" : "neutral"}
            />
          </View>
          <View style={styles.metrics}>
            <BatteryGauge batt={m.batt} />
            <SignalBars dbm={m.signal_dbm} />
          </View>
        </View>
      </View>

      <Section title={channel !== null ? `Cues · channel ${channel}` : "Cues"}>
        <SectionBlock>
          <CueGrid
            continuity={new Set(m.cont)}
            fired={channel === null ? new Set() : firedOnChannel(state.status, channel)}
            flashing={channel === null ? new Set() : flashingCues(state, channel, now)}
            last={channel === null ? new Set() : lastFiredOnChannel(state.status, channel)}
            needed={channel === null ? new Set() : neededOn(channel)}
            maxCell={84}
          />
          <CueLegend showNeeded={channel !== null && neededOn(channel).size > 0} />
          <FiredSummary status={state.status} channel={channel} now={now} />
        </SectionBlock>
      </Section>

      <Section title="Igniter and voltage" footer="Battery levels are relative to the voltage setting, so they change with it.">
        <SectionBlock>
          <Segmented<Igniter>
            options={["eMatch", "clip-on"]}
            value={chosenIgniter}
            onChange={setIgniter}
            disabled={sending}
            accessibilityLabel="Igniter type"
            label={(v) => (v === "eMatch" ? "eMatch" : "Clip-on")}
          />
          <View style={styles.igniterHint}>
            {chosenIgniter === "clip-on" ? <ClipIgniterIcon size={18} color={COLORS.text3} /> : <IgniterIcon size={18} color={COLORS.text3} />}
            <Text style={styles.hint}>{chosenIgniter === "clip-on" ? "Clip-on / hot-wire igniters" : "Electric matches"}</Text>
          </View>
          <Segmented<Volts> options={VOLTS} value={chosenVolts} onChange={setVolts} label={(v) => `${v} V`} disabled={sending} accessibilityLabel="Firing voltage" />
          <Button
            label={changed ? `Set ${chosenIgniter} ${chosenVolts} V` : "No change"}
            icon="checkmark"
            variant={changed ? "filled" : "tinted"}
            onPress={apply}
            disabled={!changed || !chosenIgniter || !chosenVolts}
            loading={sending}
          />
          <Text style={[styles.hint, { color: statusColor }]} accessibilityLiveRegion="polite">
            {statusLine}
          </Text>
        </SectionBlock>
      </Section>
    </>
  );
}

export default function ModuleDetailScreen({ route, navigation }: Props) {
  const { id } = route.params;
  const { state } = useBridge();
  const m = state.status?.modules.find((x) => x.id === id) ?? null;
  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate("ModuleList"));
  return (
    <Screen title={m ? `${moduleTitle(m)} #${m.id}` : `Module #${id}`} onBack={back} dimWhenStale>
      <ModuleDetailPanel key={id} id={id} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: "row",
    gap: SPACE.lg,
    alignItems: "flex-start",
    padding: SPACE.lg,
    borderRadius: RADIUS.xl,
    backgroundColor: COLORS.surface1,
  },
  headText: { flex: 1, minWidth: 0, gap: SPACE.sm },
  title: { ...TYPE.title, color: COLORS.text },
  id: { ...TYPE.headline, color: COLORS.text3 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
  metrics: { flexDirection: "row", gap: SPACE.xl, alignItems: "center", marginTop: SPACE.xs },
  igniterHint: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, marginTop: -SPACE.xs },
  hint: { ...TYPE.caption, color: COLORS.text3 },
});
