/**
 * One script: the transport (state, big clock, progress with a tick per
 * event, hold to rehearse / play, pause, resume, STOP) and the timeline.
 *
 * In TEST, Play is "Hold to rehearse" (blue): the remote runs the timeline
 * but nothing fires. ARMED: "Hold to play" (red): it fires. Both are
 * hold-to-confirm and sent once. Pause / Resume whenever a script runs.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import { ControlCommand, pauseCommand, playCommand, resumeCommand, stopCommand } from "../api/commands";
import type { Script, ShowView } from "../api/scripts";
import { eventPhase, formatScriptTime, scriptLengthCs, showView } from "../api/scripts";
import { FireBanner } from "../components/BridgeBits";
import { HoldButton } from "../components/HoldButton";
import { FiredIcon, RehearseIcon, ScriptIcon, StopIcon } from "../components/icons";
import { Screen } from "../components/Screen";
import { Button, Chip, EmptyState, Section } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useCommand } from "../hooks/useCommand";
import { useLayout } from "../hooks/useLayout";
import { useNow } from "../hooks/useNow";
import { useScripts } from "../hooks/useScripts";
import type { FireMode } from "../lib/safety";
import { remoteGate, showControlsGate } from "../lib/safety";
import type { ScriptsStackParamList } from "../navigation/ScriptsStack";
import { COLORS, modeColors, RADIUS, SPACE, TYPE } from "../theme";

type Props = NativeStackScreenProps<ScriptsStackParamList, "ScriptDetail">;

function RunChip({ view, mode }: { view: ShowView | null; mode: FireMode | null }) {
  if (!view) return <Chip text="NOT RUNNING" icon="stop-circle-outline" />;
  if (view.paused) return <Chip text="PAUSED" icon="pause" tone="warning" solid />;
  if (mode === "test") return <Chip text="REHEARSING" icon={RehearseIcon} tone="test" solid />;
  if (mode === "live") return <Chip text="RUNNING LIVE" icon="warning" tone="live" solid />;
  return <Chip text="RUNNING" icon="play" tone="accent" />;
}

function Transport({
  script,
  view,
  mode,
  otherRunning,
  supported,
}: {
  script: Script;
  view: ShowView | null;
  mode: FireMode | null;
  otherRunning: number | null;
  supported: boolean;
}) {
  const lengthCs = scriptLengthCs(script);
  const c = modeColors(view ? mode : null);
  const fillColor = view?.paused ? COLORS.warning : view ? c.main : COLORS.text3;
  const next = view && view.nextIndex !== null ? script.timeline.find((e) => e.index === view.nextIndex) : null;
  const dueIn = next && view && next.time !== null ? Math.max(0, next.time - view.elapsedCs) : null;
  return (
    <View style={[styles.transport, view && { borderColor: `${fillColor}88` }]}>
      <View style={styles.transportHead}>
        <RunChip view={view} mode={mode} />
        <Text style={styles.events}>
          {script.timeline.length} events · {formatScriptTime(lengthCs)}
        </Text>
      </View>
      <View style={styles.clockRow} accessible accessibilityLabel={`Elapsed ${formatScriptTime(view ? view.elapsedCs : 0)} of ${formatScriptTime(lengthCs)}`}>
        <Text style={[styles.clock, !view && { color: COLORS.text3 }]} numberOfLines={1} adjustsFontSizeToFit>
          {formatScriptTime(view ? view.elapsedCs : 0)}
        </Text>
      </View>
      <View style={styles.track} accessible accessibilityLabel={`Progress ${Math.round((view?.progress ?? 0) * 100)} percent`}>
        <View style={[styles.trackFill, { width: `${(view?.progress ?? 0) * 100}%`, backgroundColor: fillColor }]} />
        {lengthCs > 0
          ? script.timeline.map((e) =>
              e.time === null ? null : (
                <View
                  key={e.index}
                  style={[
                    styles.tick,
                    { left: `${Math.min(99.5, (e.time / lengthCs) * 100)}%` },
                    eventPhase(e.index, view) === "past" && { backgroundColor: COLORS.white, opacity: 0.8 },
                    eventPhase(e.index, view) === "next" && styles.tickNext,
                  ]}
                />
              ),
            )
          : null}
      </View>
      <Text style={styles.nextLine} numberOfLines={1}>
        {next && dueIn !== null
          ? `Next: ${next.description ?? `ch ${next.channel} cue ${next.cues.join(",")}`} in ${(dueIn / 100).toFixed(1)} s`
          : view
            ? "All events done."
            : otherRunning !== null
              ? `Script #${otherRunning} is running on the remote.`
              : supported
                ? "Not running."
                : "This bridge firmware does not report show progress."}
      </Text>
    </View>
  );
}

/** Used full screen on phones and beside the script list on iPad. */
export function ScriptDetailPanel({ id }: { id: number }) {
  const { state } = useBridge();
  const { run } = useCommand();
  const { scripts, loading, error, load } = useScripts();
  const { tablet } = useLayout();
  const status = state.status;
  const running = status?.show?.running === true;
  const now = useNow(running ? 50 : 250);
  const script = scripts?.find((s) => s.id === id) ?? null;
  const [busy, setBusy] = useState(false);

  const gate = remoteGate(status, now);
  const showGate = showControlsGate(status, now);

  const needsLoad = scripts === null && !loading && error === null;
  useEffect(() => {
    if (needsLoad) void load();
  }, [needsLoad, load]);

  const send = async (label: string, cmd: ControlCommand, check?: () => boolean, failNote?: string) => {
    if (busy) return;
    if (check && !check()) return;
    setBusy(true);
    try {
      await run(label, cmd, { failNote });
    } finally {
      setBusy(false);
    }
  };

  if (!script) {
    return (
      <EmptyState
        icon={ScriptIcon}
        title={loading ? "Loading scripts" : `Script #${id} not found`}
        message={loading ? "Reading the list from the bridge." : (error ?? "Go back and reload the list.")}
      />
    );
  }

  const view = status ? showView(script, status.show, status.receivedAt, now) : null;
  const otherRunning =
    running && status?.show?.script !== null && status?.show?.script !== script.id ? (status?.show?.script ?? null) : null;
  const paused = status?.show?.paused === true;
  const test = gate.ok && gate.mode === "test";
  const c = modeColors(gate.ok ? gate.mode : null);
  // While a show runs, Play stays off: stop it first rather than restart over it.
  const playDisabled = !gate.ok || busy || running;
  const playLabel = !gate.ok
    ? "Locked"
    : otherRunning !== null
      ? `Script #${otherRunning} is running`
      : running
        ? test
          ? "Rehearsing now"
          : "Playing now"
        : test
          ? "Hold to rehearse"
          : "Hold to play";

  return (
    <>
      <FireBanner gate={gate} kind="script" compact />
      <Transport script={script} view={view} mode={gate.mode} otherRunning={otherRunning} supported={!status || status.show !== null} />

      <View style={styles.controls}>
        <HoldButton
          accessibilityLabel={`${test ? "Rehearse" : "Play"} script ${script.name ?? script.id}${!gate.ok ? `, locked: ${gate.reason}` : ""}`}
          onConfirm={() =>
            send(
              test ? `Rehearse #${script.id}` : `PLAY #${script.id}`,
              playCommand(script.id),
              () => remoteGate(status, Date.now()).ok && state.status?.show?.running !== true,
              "Not resent. Check the remote before trying again.",
            )
          }
          disabled={playDisabled}
          direction="right"
          fillColor="rgba(255,255,255,0.28)"
          style={[styles.play, { backgroundColor: gate.ok ? c.main : COLORS.surface2 }, playDisabled && styles.dim]}
          pressedStyle={styles.playPressed}
        >
          {test ? <RehearseIcon size={28} color={COLORS.onColor} /> : <Ionicons name={gate.ok ? "play" : "lock-closed"} size={26} color={gate.ok ? COLORS.onColor : COLORS.text2} />}
          <Text style={[styles.playText, !gate.ok && { color: COLORS.text2 }]}>{playLabel}</Text>
        </HoldButton>
        <View style={styles.row}>
          <Button
            label="Pause"
            icon="pause"
            onPress={() => send("Pause", pauseCommand(), () => showControlsGate(status, Date.now()).ok)}
            disabled={!showGate.ok || paused || busy}
            style={styles.flex}
          />
          <Button
            label="Resume"
            icon="play-forward"
            onPress={() => send("Resume", resumeCommand(), () => showControlsGate(status, Date.now()).ok)}
            disabled={!showGate.ok || !paused || busy}
            style={styles.flex}
          />
          <Button label="STOP" icon={StopIcon} variant="danger" onPress={() => send("Stop", stopCommand())} style={styles.flex} />
        </View>
      </View>

      <Section
        title={`Timeline · ${script.timeline.length}${script.events !== null && script.events !== script.timeline.length ? ` of ${script.events}` : ""} events`}
      >
        {script.timeline.length === 0 ? (
          <EmptyState compact icon={ScriptIcon} title="No events" message="The bridge sent no events for this script. Re-read the scripts." />
        ) : null}
        {script.timeline.map((e) => {
          const phase = eventPhase(e.index, view);
          const dueIn = phase === "next" && view && e.time !== null ? Math.max(0, e.time - view.elapsedCs) : null;
          return (
            <View
              key={e.index}
              style={[styles.event, phase === "next" && styles.eventNext, phase === "past" && styles.eventPast]}
              accessible
              accessibilityLabel={`${phase === "past" ? "Done: " : phase === "next" ? "Next: " : ""}${formatScriptTime(e.time)}, channel ${e.channel ?? "?"}, cue ${e.cues.join(", ")}${e.description ? `, ${e.description}` : ""}`}
            >
              <View style={styles.markCol}>
                {phase === "past" ? (
                  test || !view ? <Ionicons name="checkmark-circle" size={20} color={COLORS.text3} /> : <FiredIcon size={20} color={COLORS.fired} />
                ) : phase === "next" ? (
                  <Ionicons name="radio-button-on" size={20} color={COLORS.accent} />
                ) : (
                  <Ionicons name="ellipse-outline" size={18} color={COLORS.text3} />
                )}
              </View>
              <View style={[styles.eventBody, tablet && styles.eventBodyRow]}>
                <View style={styles.eventLine}>
                  <Text style={styles.time}>{e.step ? "STEP" : formatScriptTime(e.time)}</Text>
                  <Chip text={`CH ${e.channel ?? "?"}`} size="sm" />
                  <Text style={styles.cues} numberOfLines={1}>
                    Cue {e.cues.join(", ") || "?"}
                  </Text>
                </View>
                {e.description ? (
                  <Text style={[styles.desc, !tablet && styles.descBelow]} numberOfLines={tablet ? 1 : 2}>
                    {e.description}
                  </Text>
                ) : null}
              </View>
              {dueIn !== null ? <Text style={styles.due}>{(dueIn / 100).toFixed(1)} s</Text> : null}
            </View>
          );
        })}
      </Section>
    </>
  );
}

export default function ScriptDetailScreen({ route, navigation }: Props) {
  const { id } = route.params;
  const { scripts } = useScripts();
  const { tablet } = useLayout();
  const script = scripts?.find((s) => s.id === id) ?? null;
  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate("ScriptList"));
  return (
    <Screen title={script ? script.name || `Script ${script.id}` : `Script #${id}`} subtitle={`Script #${id}`} onBack={back} dimWhenStale maxWidth={tablet ? 900 : undefined}>
      <ScriptDetailPanel id={id} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  transport: {
    backgroundColor: COLORS.surface1,
    borderRadius: RADIUS.xl,
    borderWidth: 1.5,
    borderColor: COLORS.hairline,
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  transportHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: SPACE.sm },
  events: { ...TYPE.caption, color: COLORS.text3, ...TYPE.num },
  clockRow: { flexDirection: "row", alignItems: "baseline", gap: SPACE.sm, flexWrap: "wrap" },
  clock: { ...TYPE.numDisplay, color: COLORS.text },
  track: { height: 14, borderRadius: 7, backgroundColor: COLORS.surface3, overflow: "hidden", justifyContent: "center" },
  trackFill: { position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: 7 },
  tick: { position: "absolute", top: 3, bottom: 3, width: 2, marginLeft: -1, backgroundColor: COLORS.text3, borderRadius: 1 },
  tickNext: { backgroundColor: COLORS.accent, width: 4, marginLeft: -2, top: 0, bottom: 0 },
  nextLine: { ...TYPE.callout, color: COLORS.text2, ...TYPE.num },
  controls: { gap: SPACE.sm },
  play: {
    flexDirection: "row",
    gap: SPACE.md,
    minHeight: 68,
    borderRadius: RADIUS.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  playPressed: { transform: [{ scale: 0.985 }] },
  playText: { color: COLORS.onColor, fontSize: 21, fontWeight: "800", letterSpacing: 0.5 },
  dim: { opacity: 0.55 },
  row: { flexDirection: "row", gap: SPACE.sm },
  flex: { flex: 1, paddingHorizontal: SPACE.sm },
  event: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 48, paddingVertical: SPACE.xs },
  eventPast: { opacity: 0.55 },
  eventNext: { backgroundColor: COLORS.accentTint, marginHorizontal: -SPACE.lg, paddingHorizontal: SPACE.lg },
  markCol: { width: 22, alignItems: "center" },
  time: { ...TYPE.headline, color: COLORS.text, ...TYPE.num, width: 84 },
  cues: { ...TYPE.callout, color: COLORS.text, minWidth: 64, ...TYPE.num },
  eventBody: { flex: 1, minWidth: 0 },
  eventBodyRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  eventLine: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  desc: { ...TYPE.callout, color: COLORS.text2, flex: 1, minWidth: 0 },
  descBelow: { flex: 0, marginTop: 2 },
  due: { ...TYPE.callout, color: COLORS.accent, fontWeight: "700", ...TYPE.num },
});
