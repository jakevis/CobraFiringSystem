/**
 * One script: the transport (state, big clock, progress with a tick per
 * event group, "Just fired" / "Next" while it runs, hold to rehearse / play,
 * pause, resume, STOP) and the timeline, which keeps the next event in view.
 *
 * In TEST, Play is "Hold to rehearse" (blue): the remote runs the timeline
 * but nothing fires. ARMED: "Hold to play" (red): it fires. Both are
 * hold-to-confirm and sent once. Pause / Resume whenever a script runs.
 *
 * While it runs, orange marks the next event; red marks the one that has
 * just fired, flashing for up to 5 s (until the next fires), then steady as
 * "Last fired", like the remote's own light for its last fired cue. With
 * reduced motion it gets a steady white outline instead of flashing.
 *
 * What has fired and what is next comes from lib/showProgress (pure). The
 * events are the bridge's; when it sends none (older firmware) the library
 * scene with the script's name is used and the screen says so.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import { ControlCommand, pauseCommand, playCommand, resumeCommand, stopCommand } from "../api/commands";
import type { Script, ShowView } from "../api/scripts";
import { formatScriptTime, runningScript, scriptLengthCs, showView, UNKNOWN_SCRIPT_LINE } from "../api/scripts";
import type { EventMsg } from "../api/types";
import { ScrollHostContext, useScrollHost, useScrollHostContext } from "../components/AutoScroll";
import { FireBanner } from "../components/BridgeBits";
import { Pulse } from "../components/Cues";
import { HoldButton } from "../components/HoldButton";
import { FiredIcon, RehearseIcon, ScriptIcon, StopIcon } from "../components/icons";
import { RemoveScriptsSection } from "../components/RemoveScripts";
import { RestartRemoteButton, RestartRemoteLine, useRemoteRestart } from "../components/RemoteRestart";
import { Screen } from "../components/Screen";
import { LivePreview, NO_PREVIEW_LINE } from "../components/LivePreview";
import { Button, Chip, EmptyState, Section, SectionBlock, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useCommand } from "../hooks/useCommand";
import { useLayout } from "../hooks/useLayout";
import { useJustFiredFlash } from "../hooks/useJustFired";
import { useLibrary } from "../hooks/useLibrary";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { isArchived, showsActiveFirst, showsWithScene, showView as libShowView } from "../library/model";
import { useNow } from "../hooks/useNow";
import { useScriptPreview } from "../hooks/useScriptPreview";
import { useScripts } from "../hooks/useScripts";
import type { InventoryItem } from "../library/model";
import type { FireMode } from "../lib/safety";
import { showPause } from "../lib/bridgeState";
import { remoteGate, showControlsGate, STALE_MS } from "../lib/safety";
import type { CueGroup, GroupPhase, ShowProgress } from "../lib/showProgress";
import {
  eventName,
  formatSpan,
  groupEvents,
  groupTitle,
  groupWhere,
  sceneForScript,
  showProgress,
  timelineFromScene,
} from "../lib/showProgress";
import type { ScriptsStackParamList } from "../navigation/ScriptsStack";
import { COLORS, modeColors, RADIUS, SPACE, TYPE } from "../theme";

type Props = NativeStackScreenProps<ScriptsStackParamList, "ScriptDetail">;

/** Where the timeline came from. */
type TimelineSource = "bridge" | "library" | "none";

function RunChip({ view, mode, unknown = false }: { view: ShowView | null; mode: FireMode | null; unknown?: boolean }) {
  // A script runs that the app cannot name: it may be this one.
  if (!view && unknown) return <Chip text="NOT KNOWN" icon="help-circle-outline" />;
  if (!view) return <Chip text="NOT RUNNING" icon="stop-circle-outline" />;
  if (view.paused) return <Chip text="PAUSED" icon="pause" tone="warning" solid />;
  if (mode === "test") return <Chip text="REHEARSING" icon={RehearseIcon} tone="test" solid />;
  if (mode === "live") return <Chip text="RUNNING LIVE" icon="warning" tone="live" solid />;
  return <Chip text="RUNNING" icon="play" tone="accent" />;
}

/** "Just fired" and "Next" while this script runs. */
function NowNext({
  prog,
  test,
  inventory,
  compact,
  flashing,
  paused,
}: {
  prog: ShowProgress;
  test: boolean;
  inventory: readonly InventoryItem[];
  compact?: boolean;
  /** The just-fired group is still flashing (else it is steady, "Last fired"). */
  flashing: boolean;
  /** The script is paused: no countdown. */
  paused: boolean;
}) {
  const reduced = useReducedMotion();
  const { justFired: last, next } = prog;
  const lastWhere = last ? groupWhere(last, inventory) : null;
  const nextWhere = next ? groupWhere(next, inventory) : null;
  const lastMeta = [prog.justFiredAgoCs !== null ? `${formatSpan(prog.justFiredAgoCs)} ago` : null, lastWhere]
    .filter(Boolean)
    .join(" · ");
  const nextLabel = paused && next
    ? "Paused"
    : prog.waitingForStep
    ? "Waiting for STEP"
    : next?.step
      ? "On STEP"
      : prog.nextInCs !== null
        ? `in ${formatSpan(prog.nextInCs)}`
        : null;
  // In TEST the remote runs the timeline but nothing fires.
  const lastHead = !last || flashing ? (test ? "Just passed" : "Just fired") : test ? "Last passed" : "Last fired";
  return (
    <View style={[styles.nowNext, compact && styles.nowNextCompact]}>
      <View
        style={[styles.nnCard, compact && styles.nnCardCompact, last && styles.nnCardLast, last && flashing && reduced && styles.outlineStrong]}
        accessible
        accessibilityLabel={last ? `${lastHead}: ${groupTitle(last, inventory)}${lastMeta ? `, ${lastMeta}` : ""}` : `${lastHead}: nothing yet`}
      >
        {last ? <Pulse on={flashing} style={[StyleSheet.absoluteFill, styles.lastFill]} /> : null}
        <Text style={[styles.nnHead, last && { color: COLORS.firedText }]}>{lastHead}</Text>
        <Text style={[styles.nnTitle, compact && styles.nnTitleCompact, !last && styles.nnNone]} numberOfLines={compact ? 1 : 2}>
          {last ? groupTitle(last, inventory) : "Nothing yet"}
        </Text>
        {lastMeta ? (
          <Text style={styles.nnMeta} numberOfLines={1}>
            {lastMeta}
          </Text>
        ) : null}
      </View>
      <View
        style={[styles.nnCard, compact && styles.nnCardCompact, next && styles.nnCardNext]}
        accessible
        accessibilityLabel={
          next ? `Next${nextLabel ? `, ${nextLabel}` : ""}: ${groupTitle(next, inventory)}` : prog.allDone ? "All events done" : "Next: not known"
        }
      >
        <View style={styles.nnHeadRow}>
          <Text style={[styles.nnHead, next && { color: COLORS.accent }]}>Next</Text>
          {nextLabel ? (
            <Text style={[styles.nnCount, compact && styles.nnCountCompact, (prog.waitingForStep || paused) && { color: COLORS.warningText }]} numberOfLines={1}>
              {nextLabel}
            </Text>
          ) : null}
        </View>
        <Text style={[styles.nnTitle, compact && styles.nnTitleCompact, !next && styles.nnNone]} numberOfLines={compact ? 1 : 2}>
          {next ? groupTitle(next, inventory) : prog.allDone ? "All events done" : "Not known"}
        </Text>
        {nextWhere ? (
          <Text style={styles.nnMeta} numberOfLines={1}>
            {nextWhere}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function Transport({
  script,
  view,
  mode,
  otherRunning,
  unknownElapsedCs,
  supported,
  groups,
  prog,
  source,
  inventory,
  compact,
  flashing,
  paused,
}: {
  script: Script;
  view: ShowView | null;
  mode: FireMode | null;
  otherRunning: number | null;
  /** A script runs that the app cannot name (started at the remote): its elapsed time, else null. */
  unknownElapsedCs: number | null;
  supported: boolean;
  groups: CueGroup[];
  prog: ShowProgress | null;
  source: TimelineSource;
  inventory: readonly InventoryItem[];
  /** Pinned on a phone: the clock beside the state chip, smaller cards. */
  compact?: boolean;
  /** The just-fired group is still flashing. */
  flashing: boolean;
  /** The running script is paused (lib/showPause). */
  paused: boolean;
}) {
  const lengthCs = scriptLengthCs(script);
  const c = modeColors(view ? mode : null);
  const fillColor = view?.paused ? COLORS.warning : view ? c.main : COLORS.text3;
  const eventCount = script.events ?? script.timeline.length;
  const status = view
    ? source === "none"
      ? "No event list for this script: only the clock is shown."
      : null
    : otherRunning !== null
      ? `Script #${otherRunning} is running on the remote.`
      : unknownElapsedCs !== null
        ? `A script is ${paused ? "paused" : "running"} · ${formatScriptTime(Math.floor(unknownElapsedCs / 100) * 100).slice(0, 5)}. ${UNKNOWN_SCRIPT_LINE}`
        : supported
          ? "Not running."
          : "This bridge firmware does not report show progress.";
  return (
    <View style={[styles.transport, compact && styles.transportCompact, view && { borderColor: `${fillColor}88` }]}>
      {compact ? (
        <View style={styles.compactHead}>
          <View style={styles.compactChip}>
            <RunChip view={view} mode={mode} unknown={unknownElapsedCs !== null} />
            <Text style={styles.events} numberOfLines={1}>
              {eventCount} events · {formatScriptTime(lengthCs)}
            </Text>
          </View>
          <Text
            style={[styles.clockCompact, !view && { color: COLORS.text3 }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            accessibilityLabel={`Elapsed ${formatScriptTime(view ? view.elapsedCs : 0)} of ${formatScriptTime(lengthCs)}`}
          >
            {formatScriptTime(view ? view.elapsedCs : 0)}
          </Text>
        </View>
      ) : (
        <>
          <View style={styles.transportHead}>
            <RunChip view={view} mode={mode} unknown={unknownElapsedCs !== null} />
            <Text style={styles.events}>
              {eventCount} events · {formatScriptTime(lengthCs)}
            </Text>
          </View>
          <View style={styles.clockRow} accessible accessibilityLabel={`Elapsed ${formatScriptTime(view ? view.elapsedCs : 0)} of ${formatScriptTime(lengthCs)}`}>
            <Text style={[styles.clock, !view && { color: COLORS.text3 }]} numberOfLines={1} adjustsFontSizeToFit>
              {formatScriptTime(view ? view.elapsedCs : 0)}
            </Text>
          </View>
        </>
      )}
      <View style={[styles.track, compact && styles.trackCompact]} accessible accessibilityLabel={`Progress ${Math.round((view?.progress ?? 0) * 100)} percent`}>
        <View style={[styles.trackFill, { width: `${(view?.progress ?? 0) * 100}%`, backgroundColor: fillColor }]} />
        {lengthCs > 0
          ? groups.map((g, i) =>
              // Ticks on the script's own clock: only before the first STEP.
              g.time === null || g.segment > 0 ? null : (
                <Pulse
                  key={g.key}
                  on={flashing && prog?.justFired?.key === g.key}
                  style={[
                    styles.tick,
                    { left: `${Math.min(99.5, (g.time / lengthCs) * 100)}%` },
                    prog?.phases[i] === "past" && { backgroundColor: COLORS.white, opacity: 0.8 },
                    prog?.justFired?.key === g.key && styles.tickLast,
                    prog?.phases[i] === "next" && styles.tickNext,
                  ]}
                />
              ),
            )
          : null}
      </View>
      {view && prog && groups.length ? <NowNext prog={prog} test={mode !== "live"} inventory={inventory} compact={compact} flashing={flashing} paused={view?.paused === true} /> : null}
      {status ? (
        <Text style={styles.nextLine} numberOfLines={3}>
          {status}
        </Text>
      ) : null}
    </View>
  );
}

/** One fire-together group in the timeline: one line per event, the time on the first. */
function GroupRow({
  group,
  phase,
  last,
  test,
  dueLabel,
  firedIcon,
  tablet,
  inventory,
  rowRef,
}: {
  group: CueGroup;
  phase: GroupPhase;
  /** The group that has just fired: flashing (up to 5 s) or steady, else null. */
  last: "flash" | "steady" | null;
  /** TEST: nothing fires ("passed" rather than "fired"). */
  test: boolean;
  dueLabel: string | null;
  firedIcon: boolean;
  tablet: boolean;
  inventory: readonly InventoryItem[];
  rowRef: (v: View | null) => void;
}) {
  const label = (e: EventMsg, i: number) =>
    `${i === 0 ? (group.step ? "STEP" : `${formatScriptTime(group.time)}${group.segment > 0 ? " after the STEP" : ""}`) : "same time"}, channel ${e.channel ?? "?"}, cue ${e.cues.join(", ")}${
      eventName(e, inventory) ? `, ${eventName(e, inventory)}` : ""
    }`;
  const reduced = useReducedMotion();
  const lastWord = last === "flash" ? (test ? "Just passed" : "Just fired") : last ? (test ? "Last passed" : "Last fired") : null;
  return (
    <View
      ref={rowRef}
      style={[
        styles.event,
        phase === "next" && styles.eventNext,
        phase === "past" && !last && styles.eventPast,
        last && styles.eventLast,
        last === "flash" && reduced && styles.outlineStrong,
      ]}
      accessible
      accessibilityLabel={`${lastWord ? `${lastWord}: ` : phase === "past" ? "Done: " : phase === "next" ? "Next: " : ""}${group.events.map(label).join("; ")}${dueLabel ? `, ${dueLabel}` : ""}`}
    >
      {last ? <Pulse on={last === "flash"} style={[StyleSheet.absoluteFill, styles.lastFill]} /> : null}
      <View style={styles.markCol}>
        {last ? (
          test ? <Ionicons name="checkmark-circle" size={20} color={COLORS.firedText} /> : <FiredIcon size={20} color={COLORS.firedText} />
        ) : phase === "past" ? (
          firedIcon ? <FiredIcon size={20} color={COLORS.fired} /> : <Ionicons name="checkmark-circle" size={20} color={COLORS.text3} />
        ) : phase === "next" ? (
          <Ionicons name="radio-button-on" size={20} color={COLORS.accent} />
        ) : (
          <Ionicons name="ellipse-outline" size={18} color={COLORS.text3} />
        )}
      </View>
      <View style={styles.groupBody}>
        {group.events.map((e, i) => {
          const name = eventName(e, inventory);
          return (
            <View key={e.index} style={[styles.eventBody, tablet && styles.eventBodyRow]}>
              <View style={styles.eventLine}>
                <Text style={[styles.time, i > 0 && styles.timeSame]}>
                  {i > 0 ? "" : group.step ? "STEP" : group.segment > 0 && group.time !== null ? `+${(group.time / 100).toFixed(2)} s` : formatScriptTime(group.time)}
                </Text>
                <Chip text={`CH ${e.channel ?? "?"}`} size="sm" />
                <Text style={styles.cues} numberOfLines={1}>
                  Cue {e.cues.join(", ") || "?"}
                </Text>
              </View>
              {name ? (
                <Text style={[styles.desc, !tablet && styles.descBelow]} numberOfLines={tablet ? 1 : 2}>
                  {name}
                </Text>
              ) : null}
            </View>
          );
        })}
      </View>
      {dueLabel ? <Text style={styles.due}>{dueLabel}</Text> : null}
      {lastWord ? <Text style={styles.lastTag}>{lastWord}</Text> : null}
    </View>
  );
}

/**
 * The Preview switch, or why there is none. On the Scripts tab with the list
 * folded away (`onShowList`), it starts with a "Scripts" button that brings
 * the list back, and names the script. With the list shown over the preview
 * (`onShowPreview`), the switch reads off and brings the preview back.
 */
function PreviewBar({
  preview,
  sceneName,
  scriptTitle,
  onShowList,
  onShowPreview,
}: {
  preview: ReturnType<typeof useScriptPreview>;
  sceneName: string | null;
  scriptTitle: string;
  onShowList?: () => void;
  onShowPreview?: () => void;
}) {
  const back = onShowList ? (
    <Tap
      style={styles.listButton}
      onPress={onShowList}
      accessibilityRole="button"
      accessibilityLabel="Scripts"
      accessibilityHint="Shows the list of scripts on the remote"
      hitSlop={6}
    >
      <Ionicons name="chevron-back" size={20} color={COLORS.accent} />
      <Text style={styles.listButtonText}>Scripts</Text>
    </Tap>
  ) : null;
  const name = onShowList ? (
    <Text style={styles.previewScript} numberOfLines={1}>
      {scriptTitle}
    </Text>
  ) : null;
  if (!preview.match) {
    return (
      <View style={styles.previewBar}>
        {back}
        {name}
        <Ionicons name="eye-off-outline" size={18} color={COLORS.text3} />
        <Text style={styles.previewNone} numberOfLines={2}>
          {NO_PREVIEW_LINE}
        </Text>
      </View>
    );
  }
  // Switched on but hidden behind the script list: the pill brings it back.
  const on = preview.on && !onShowPreview;
  return (
    <View style={styles.previewBar}>
      {back}
      {name}
      <Text style={styles.previewWhat} numberOfLines={1}>
        {on
          ? sceneName && sceneName !== preview.match.show.name
            ? `${preview.match.show.name} · ${sceneName}`
            : preview.match.show.name
          : "Simulation of this script"}
      </Text>
      <Tap
        style={[styles.previewPill, on && styles.previewPillOn]}
        onPress={onShowPreview ?? (() => preview.setOn(!preview.on))}
        accessibilityRole="switch"
        accessibilityState={{ checked: on }}
        accessibilityLabel="Preview"
        hitSlop={6}
      >
        <Ionicons name={on ? "eye" : "eye-outline"} size={16} color={on ? COLORS.black : COLORS.text2} />
        <Text style={[styles.previewPillText, on && { color: COLORS.black }]}>Preview</Text>
      </Tap>
    </View>
  );
}

/**
 * Used full screen on phones and beside the script list on iPad. `pinned`
 * (phones): the banner, clock, cards and controls stay at the top and only
 * the timeline scrolls below them. With the live preview shown on a tablet
 * the parent gives the panel a bounded height (`fill`): the simulation sits
 * beside (landscape) or above (portrait) the pinned controls and the
 * scrolling timeline.
 */
export function ScriptDetailPanel({
  id,
  pinned = false,
  fill = false,
  onShowList,
  onShowPreview,
}: {
  id: number;
  pinned?: boolean;
  fill?: boolean;
  /** Scripts tab, list folded away: a "Scripts" button at the top brings it back. */
  onShowList?: () => void;
  /** Scripts tab, list shown with the preview switched on: the Preview pill brings the preview back. */
  onShowPreview?: () => void;
}) {
  const { state, settings } = useBridge();
  // Paused at the remote or by the app (lib/showPause): the real bridge sends no `paused`.
  const { run } = useCommand();
  const { scripts, loading, error, load } = useScripts();
  const { lib } = useLibrary();
  const layout = useLayout();
  const { tablet } = layout;
  const preview = useScriptPreview(id);
  // Tablet: shown only when the parent bounds the panel (else it scrolls with the page).
  const previewShown = preview.shown && (pinned || fill);
  const side = previewShown && !pinned && layout.landscape && layout.contentWidth >= 900;
  const bounded = pinned || previewShown;
  const compact = bounded;
  const outerScroll = useScrollHostContext();
  const listScroll = useScrollHost();
  const scrollHost = bounded ? listScroll.host : outerScroll;
  const status = state.status;
  const running = status?.show?.running === true;
  const now = useNow(running ? 50 : 250);
  const found = scripts?.find((s) => s.id === id) ?? null;
  const [busy, setBusy] = useState(false);
  const rowRefs = useRef(new Map<number, View>());
  const remoteRestart = useRemoteRestart(running ? "a script is playing. Stop it first." : null);

  const gate = remoteGate(status, now);
  const showGate = showControlsGate(status, now);
  // With the connection lost the gate locks and has no mode, but the remote keeps running the
  // script in the mode it had: the wording keeps the last known mode (a rehearsal stays a rehearsal).
  const stale = status !== null && now - status.receivedAt > STALE_MS;
  const lastMode: FireMode | null = status?.remote?.mode === "TEST" ? "test" : status?.remote?.mode === "ARMED" ? "live" : null;
  const wordMode: FireMode | null = gate.ok ? gate.mode : lastMode;
  const lost = stale && running;

  const needsLoad = scripts === null && !loading && error === null;
  useEffect(() => {
    if (needsLoad) void load();
  }, [needsLoad, load]);

  // The bridge's events; on older firmware (none sent) the library scene of the same name.
  const { script, source } = useMemo((): { script: Script | null; source: TimelineSource } => {
    if (!found) return { script: null, source: "none" };
    if (found.timeline.length) return { script: found, source: "bridge" };
    const scene = sceneForScript(lib.scenes, found.name);
    const timeline = scene ? timelineFromScene(scene, found.id) : [];
    return timeline.length ? { script: { ...found, timeline }, source: "library" } : { script: found, source: "none" };
  }, [found, lib.scenes]);
  const groups = useMemo(() => (script ? groupEvents(script.timeline) : []), [script]);
  // Firework names come from the cue map of the show this script belongs to:
  // a show holding the library scene of the same name (the remembered cue
  // show first), else the remembered cue show.
  const inventory = useMemo(() => {
    const scene = found ? sceneForScript(lib.scenes, found.name) : null;
    const holding = scene ? showsWithScene(lib, scene.id) : [];
    const { active } = showsActiveFirst(lib);
    const show =
      holding.find((s) => s.id === settings.cueShowId && !isArchived(s)) ?? holding[0] ?? active.find((s) => s.id === settings.cueShowId) ?? active[0] ?? null;
    return libShowView(lib, show?.id ?? null).inventory;
  }, [found, lib, settings.cueShowId]);

  // A run started at the remote has no number from the bridge; runningScript names it when it can.
  const rs = runningScript(status?.show, scripts);
  const pause = showPause(state, now);
  const view = script && status ? showView(script, status.show, status.receivedAt, now, rs.id, pause) : null;
  const elapsedKnown = status?.show?.elapsed_cs !== null && status?.show?.elapsed_cs !== undefined;
  const prog = view ? showProgress(groups, elapsedKnown ? view.elapsedCs : null, view.nextIndex) : null;
  const nextKey = prog?.next?.key ?? null;
  const lastKey = prog?.justFired?.key ?? null;
  const flashing = useJustFiredFlash(lastKey, prog?.justFiredAgoCs ?? null, now, pause.paused);

  // Keep the next event in view while the script runs.
  useEffect(() => {
    if (nextKey === null || !scrollHost) return;
    scrollHost.ensureVisible(rowRefs.current.get(nextKey) ?? null, 24);
  }, [nextKey, scrollHost]);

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

  const otherRunning = rs.id !== null && rs.id !== script.id ? rs.id : null;
  const unknownElapsedCs = rs.unknown ? (status?.show?.elapsed_cs ?? 0) : null;
  const paused = pause.paused;
  const test = gate.ok && gate.mode === "test";
  const c = modeColors(gate.ok ? gate.mode : null);
  // While a show runs, Play stays off: stop it first rather than restart over it.
  const playDisabled = !gate.ok || busy || running;
  const playLabel = !gate.ok
    ? "Locked"
    : otherRunning !== null
      ? `Script #${otherRunning} is running`
      : rs.unknown
        ? "A script is running"
        : running
          ? test
            ? "Rehearsing now"
            : "Playing now"
          : test
            ? "Hold to rehearse"
            : "Hold to play";
  const total = script.events;
  const shown = script.timeline.length;

  const timeline = (
    <Section
      style={stale ? styles.dim : undefined}
      title={
        source === "none"
          ? "Timeline"
          : `Timeline · ${source === "bridge" && total !== null && total !== shown ? `${shown} of ${total}` : shown} events`
      }
      footer={source === "library" ? "Events from the library scene of the same name." : undefined}
    >
      {source === "none" ? (
        <EmptyState
          compact
          icon={ScriptIcon}
          title="No event list"
          message="The bridge sent no events for this script, and no library scene has its name. Re-read the scripts."
        />
      ) : null}
      {groups.map((g, i) => {
        const phase: GroupPhase = prog ? prog.phases[i] : "future";
        const dueLabel =
          phase !== "next" || !prog
            ? null
            : prog.waitingForStep
              ? "STEP"
              : pause.paused
                ? "Paused"
                : prog.nextInCs !== null
                ? formatSpan(prog.nextInCs)
                : null;
        return (
          <GroupRow
            key={g.key}
            group={g}
            phase={phase}
            last={g.key === lastKey ? (flashing ? "flash" : "steady") : null}
            test={wordMode !== "live"}
            dueLabel={dueLabel}
            firedIcon={wordMode === "live" && view !== null}
            tablet={tablet}
            inventory={inventory}
            rowRef={(v) => {
              if (v) rowRefs.current.set(g.key, v);
              else rowRefs.current.delete(g.key);
            }}
          />
        );
      })}
    </Section>
  );

  // Below the timeline, not in the pinned header: it is rarely needed and must not crowd the controls.
  const restartSection = (
    <Section title="Remote" footer="Resets the remote's lights and fired cues: the remote restarts and reloads its show from the bridge's copy (offered only when that copy matches the scripts on the remote). Tap, then tap again within 4 s.">
      <SectionBlock>
        <RestartRemoteButton r={remoteRestart} />
        <RestartRemoteLine r={remoteRestart} />
      </SectionBlock>
    </Section>
  );
  // Also on the Scripts list; here too when that list is not beside this page (folded away for
  // the preview, or a separate screen on a phone). `onShowPreview` is only passed beside the list.
  const remoteSections = (
    <>
      {restartSection}
      {onShowPreview ? null : <RemoveScriptsSection running={running} />}
    </>
  );

  const header = (
    <>
      <FireBanner gate={gate} kind="script" compact slim={compact} />
      <PreviewBar
        preview={preview}
        sceneName={preview.match?.scene.name ?? null}
        scriptTitle={`${script.name || `Script ${script.id}`}  #${script.id}`}
        onShowList={onShowList}
        onShowPreview={onShowPreview}
      />
      {lost ? (
        <View style={styles.lost} accessible accessibilityRole="alert" accessibilityLabel="Connection lost: the remote keeps running the script.">
          <Ionicons name="cloud-offline-outline" size={20} color={COLORS.warningText} />
          <Text style={styles.lostText}>Connection lost: the remote keeps running the script.{wordMode === "test" ? " Nothing fires in TEST." : ""}</Text>
        </View>
      ) : null}
      <View style={stale && styles.dim}>
      <Transport
        script={script}
        view={view}
        mode={wordMode}
        otherRunning={otherRunning}
        unknownElapsedCs={unknownElapsedCs}
        supported={!status || status.show !== null}
        groups={groups}
        prog={prog}
        source={source}
        inventory={inventory}
        compact={compact}
        flashing={flashing}
        paused={pause.paused}
      />
      </View>

      <View style={[styles.controls, compact && styles.controlsCompact]}>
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
          style={[styles.play, compact && styles.playCompact, { backgroundColor: gate.ok ? c.main : COLORS.surface2 }, playDisabled && styles.dim]}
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
            disabled={!showGate.ok || !running || paused || busy}
            style={styles.flex}
          />
          <Button
            label="Resume"
            icon="play-forward"
            onPress={() => send("Resume", resumeCommand(), () => showControlsGate(status, Date.now()).ok)}
            disabled={!showGate.ok || !running || !paused || busy}
            style={styles.flex}
          />
          {/* Never dimmed or disabled: STOP is sent even with the status out of date. */}
          <Button label="STOP" icon={StopIcon} variant="danger" onPress={() => send("Stop", stopCommand())} style={styles.flex} />
        </View>
      </View>
    </>
  );

  // Phones: about 16:9, at most 35% of the screen. Tablet portrait: about a third of the screen.
  const previewH = Math.round(
    pinned ? Math.min((layout.width - 2 * SPACE.lg) * (9 / 16), layout.height * 0.35) : Math.min(layout.contentWidth * (9 / 16), layout.height / 3),
  );
  const sim = previewShown && preview.match ? (
    <LivePreview match={preview.match} scriptId={id} style={side ? styles.previewSide : styles.previewFixed} height={side ? undefined : previewH} />
  ) : null;

  if (side) {
    return (
      <View style={styles.sideRoot}>
        <View style={styles.sideCol}>
          <View style={styles.pinTop}>{header}</View>
          <ScrollView {...listScroll.props} style={styles.pinList} contentContainerStyle={styles.pinListContent}>
            <ScrollHostContext.Provider value={listScroll.host}>
              {timeline}
              {remoteSections}
            </ScrollHostContext.Provider>
          </ScrollView>
        </View>
        {/* The simulation on the right: controls and queue sit next to the navigation, where the hands are. */}
        {sim}
      </View>
    );
  }

  if (bounded) {
    return (
      <View style={styles.pinRoot}>
        {/* Tablet portrait: the simulation on top; phones: between the controls and the queue. */}
        {pinned ? null : sim}
        <View style={styles.pinTop}>{header}</View>
        {pinned ? sim : null}
        <ScrollView {...listScroll.props} style={styles.pinList} contentContainerStyle={styles.pinListContent}>
          <ScrollHostContext.Provider value={listScroll.host}>
            {timeline}
            {remoteSections}
          </ScrollHostContext.Provider>
        </ScrollView>
      </View>
    );
  }

  return (
    <>
      {header}
      {timeline}
      {remoteSections}
    </>
  );
}

export default function ScriptDetailScreen({ route, navigation }: Props) {
  const { id } = route.params;
  const { scripts } = useScripts();
  const { tablet } = useLayout();
  const preview = useScriptPreview(id);
  const script = scripts?.find((s) => s.id === id) ?? null;
  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate("ScriptList"));
  const title = script ? script.name || `Script ${script.id}` : `Script #${id}`;
  if (!tablet) {
    // Phones: the transport stays put, only the timeline scrolls.
    return (
      <Screen title={title} subtitle={`Script #${id}`} onBack={back} scroll={false} contentStyle={styles.pinScreen}>
        <ScriptDetailPanel id={id} pinned />
      </Screen>
    );
  }
  if (preview.shown) {
    // Tablet with the live preview: bounded, the timeline scrolls on its own.
    return (
      <Screen title={title} subtitle={`Script #${id}`} onBack={back} scroll={false} maxWidth={1400} contentStyle={styles.pinScreen}>
        <ScriptDetailPanel id={id} fill />
      </Screen>
    );
  }
  return (
    <Screen title={title} subtitle={`Script #${id}`} onBack={back} maxWidth={900}>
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
  tickLast: { backgroundColor: COLORS.firedText, opacity: 1, width: 4, marginLeft: -2, top: 0, bottom: 0 },
  nextLine: { ...TYPE.callout, color: COLORS.text2, ...TYPE.num },
  nowNext: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
  nowNextCompact: { flexWrap: "nowrap" },
  nnCardCompact: { flexBasis: 0, paddingVertical: SPACE.xs + 2, paddingHorizontal: SPACE.sm + 2, gap: 0 },
  nnTitleCompact: { ...TYPE.callout, fontWeight: "600" },
  nnCountCompact: { ...TYPE.caption, fontWeight: "800" },
  transportCompact: { padding: SPACE.md, gap: SPACE.sm },
  compactHead: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  compactChip: { gap: SPACE.xs, flex: 1, minWidth: 0, alignItems: "flex-start" },
  // Fits "00:00.00" beside the chip on a 375 pt phone (adjustsFontSizeToFit does nothing on web).
  clockCompact: { ...TYPE.numLarge, fontSize: 34, lineHeight: 40, color: COLORS.text, flexShrink: 0, textAlign: "right" },
  trackCompact: { height: 10, borderRadius: 5 },
  controlsCompact: { gap: SPACE.xs + 2 },
  playCompact: { minHeight: 52 },
  pinScreen: { flex: 1, minHeight: 0, gap: SPACE.sm },
  pinRoot: { flex: 1, minHeight: 0, gap: SPACE.sm },
  pinTop: { gap: SPACE.sm },
  pinList: { flex: 1, minHeight: 0 },
  sideRoot: { flex: 1, minHeight: 0, flexDirection: "row", gap: SPACE.lg },
  sideCol: { flex: 1, minWidth: 0, minHeight: 0, gap: SPACE.sm },
  previewSide: { flex: 1, minWidth: 0 },
  previewFixed: { width: "100%" },
  previewBar: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 36 },
  previewWhat: { ...TYPE.caption, color: COLORS.text3, flex: 1, minWidth: 0 },
  previewNone: { ...TYPE.caption, color: COLORS.text3, flex: 1, minWidth: 0 },
  listButton: { flexDirection: "row", alignItems: "center", gap: 2, height: 36, paddingLeft: 4, paddingRight: SPACE.md, borderRadius: 18, backgroundColor: COLORS.surface2 },
  listButtonText: { ...TYPE.callout, color: COLORS.accent, fontWeight: "700" },
  previewScript: { ...TYPE.headline, color: COLORS.text, fontWeight: "700", flexShrink: 1, minWidth: 0 },
  previewPill: { flexDirection: "row", alignItems: "center", gap: 6, height: 34, paddingHorizontal: SPACE.md, borderRadius: 17, backgroundColor: COLORS.surface2 },
  previewPillOn: { backgroundColor: COLORS.accent },
  previewPillText: { ...TYPE.caption, color: COLORS.text2, fontWeight: "700" },
  pinListContent: { paddingBottom: SPACE.lg, gap: SPACE.lg },
  nnCard: {
    flexGrow: 1,
    flexBasis: 220,
    minWidth: 0,
    gap: 2,
    backgroundColor: COLORS.surface2,
    borderRadius: RADIUS.md,
    paddingVertical: SPACE.sm,
    paddingHorizontal: SPACE.md,
    borderWidth: 1,
    borderColor: "transparent",
  },
  nnCardNext: { backgroundColor: COLORS.accentTint, borderColor: `${COLORS.accent}55` },
  nnCardLast: { borderColor: `${COLORS.fired}aa`, overflow: "hidden" },
  /** Behind the just-fired card / row: pulses while it flashes, steady after. */
  lastFill: { backgroundColor: COLORS.firedTint },
  /** Reduced motion: a steady strong outline instead of flashing. */
  outlineStrong: { borderWidth: 2, borderColor: COLORS.white },
  nnHeadRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: SPACE.sm },
  nnHead: { ...TYPE.overline, color: COLORS.text3 },
  nnCount: { ...TYPE.headline, color: COLORS.accent, fontWeight: "800", ...TYPE.num, flexShrink: 1 },
  nnTitle: { ...TYPE.headline, color: COLORS.text },
  nnNone: { color: COLORS.text3, fontWeight: "500" },
  nnMeta: { ...TYPE.caption, color: COLORS.text2, ...TYPE.num },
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
  lost: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingVertical: SPACE.sm,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.warningTint,
    borderWidth: 1,
    borderColor: COLORS.warning,
  },
  lostText: { ...TYPE.callout, color: COLORS.warningText, fontWeight: "600", flex: 1 },
  row: { flexDirection: "row", gap: SPACE.sm },
  flex: { flex: 1, paddingHorizontal: SPACE.sm },
  event: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 48, paddingVertical: SPACE.xs },
  eventPast: { opacity: 0.55 },
  eventNext: { backgroundColor: COLORS.accentTint, marginHorizontal: -SPACE.lg, paddingHorizontal: SPACE.lg },
  eventLast: {
    marginHorizontal: -SPACE.lg,
    paddingLeft: SPACE.lg - 4, // the bar takes its place: the row's text stays in line
    paddingRight: SPACE.lg,
    borderLeftWidth: 4,
    borderLeftColor: COLORS.fired,
    overflow: "hidden",
  },
  lastTag: { ...TYPE.caption, color: COLORS.firedText, fontWeight: "800" },
  markCol: { width: 22, alignItems: "center" },
  time: { ...TYPE.headline, color: COLORS.text, ...TYPE.num, width: 84 },
  timeSame: { color: COLORS.text3 },
  groupBody: { flex: 1, minWidth: 0, gap: SPACE.xs },
  cues: { ...TYPE.callout, color: COLORS.text, minWidth: 64, ...TYPE.num },
  eventBody: { flex: 1, minWidth: 0 },
  eventBodyRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  eventLine: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  desc: { ...TYPE.callout, color: COLORS.text2, flex: 1, minWidth: 0 },
  descBelow: { flex: 0, marginTop: 2 },
  due: { ...TYPE.callout, color: COLORS.accent, fontWeight: "700", ...TYPE.num },
});
