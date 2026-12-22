/**
 * One show: a name and an ordered set of scenes, the checks, and "Send to
 * remote". Send uploads the file to the bridge and checks the size it
 * stored. Then, the way `sendRoute` (lib/remoteRestart.ts) picks:
 * - remote answering and cabled straight to the bridge: one press. The
 *   bridge restarts the remote into drive mode (`?reboot_remote=1`, after
 *   asking whether its firmware can), the remote reads the file and comes
 *   back, and the app checks what it holds, with the steps on screen and a
 *   note after 90 s;
 * - remote on the hub, not answering, or older firmware: arm drive mode for
 *   the next power-up and list the steps at the remote (move the cable,
 *   switch it off and on), with one line saying why;
 * - remote ARMED or a script running: not sent, say what to do first.
 * The page is the show's hub: whether the remote holds it, a load still
 * waiting for the remote, its cue map, its wiring and a new scene in it.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { NavigationProp, useNavigation } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { formatScriptTime } from "../api/scripts";
import { DriveSteps, LoadCheck, LoadCheckResult, PendingLoadCard, RemoteHoldsLine, useDrive, useLoadCheck } from "../components/DriveLoad";
import { asText, ConflictBanner, Field, SaveState, Sheet } from "../components/LibraryBits";
import { ArchivedBanner, ArchiveSection } from "../components/ShowArchive";
import { Screen } from "../components/Screen";
import { AnyIcon, Button, Chip, ConfirmButton, EmptyState, Glyph, IconButton, Section, SectionBlock, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { useNow } from "../hooks/useNow";
import { showCheck, textProblem, triggerKey } from "../library/checks";
import { showCsv, showScenes } from "../library/csv";
import { openShowForCues } from "../hooks/useCueShow";
import { freeTriggerButton, isArchived, newId, removeShow, Scene, sceneLengthCs, scenesActiveFirst, setScene, setShow, Show, showView, triggerLabel } from "../library/model";
import { sceneKey, showKey } from "../library/sync";
import { deleteShowAndScenes, scenesOnlyIn } from "../library/exportDoc";
import type { LibraryStackParamList } from "../navigation/LibraryStack";
import type { RootTabParamList } from "../navigation/RootTabs";
import { advanceRestart, MANUAL_OLD_FIRMWARE, RemoteRestart, sendRoute, utf8Bytes } from "../lib/remoteRestart";
import { STALE_MS } from "../lib/safety";
import { SimPreviewModal } from "./SimPreview";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";

type Props = NativeStackScreenProps<LibraryStackParamList, "ShowEdit">;

type Stage =
  | { kind: "confirm" }
  | { kind: "working"; what: string }
  | { kind: "failed"; error: string }
  /** Manual: armed for the next power-up; a person does the steps. `why`: why it is not automatic. */
  | { kind: "steps"; bytes: number | null; warnings: string[]; why: string | null }
  /** Automatic: the bridge is restarting the remote into drive mode; `checking` once it is back. */
  | {
      kind: "restarting";
      bytes: number | null;
      warnings: string[];
      /** The furthest step reached (AUTO_STEPS index): progress never steps back. */
      step: number;
      /** The remote's return (backAt) the automatic check is set for, once it is back. */
      checkFor: number | null;
      checking: string | null;
    }
  | { kind: "checked"; result: LoadCheck; auto: boolean }
  | { kind: "cancelled" };

/** After the remote is back, give the bridge a moment to read its scripts before checking. */
const CHECK_AFTER_BACK_MS = 3000;

const AUTO_STEPS = ["File stored on the bridge", "Remote restarting and reading the file", "Waiting for the remote to come back", "Checking what the remote holds"];

/** The automatic load's progress as numbered steps: done ones ticked, the current one with its seconds. */
function AutoSteps({ current, detail }: { current: number; detail: string | null }) {
  return (
    <>
      {AUTO_STEPS.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <View key={i} style={styles.step} accessibilityState={{ selected: active }}>
            <View style={[styles.stepNum, !done && !active && styles.stepNumTodo]}>
              {done ? <Ionicons name="checkmark" size={18} color={COLORS.black} /> : <Text style={styles.stepNumText}>{i + 1}</Text>}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.stepText, !done && !active && { color: COLORS.text3 }, active && { fontWeight: "700" }]}>{label}</Text>
              {active && detail ? <Text style={styles.small}>{detail}</Text> : null}
            </View>
          </View>
        );
      })}
    </>
  );
}

function SendSheet({ show, onClose }: { show: Show; onClose: () => void }) {
  const { lib, client } = useLibrary();
  const { updateSettings, state } = useBridge();
  const drive = useDrive(false);
  const checkLoad = useLoadCheck();
  const now = useNow(500);
  const [stage, setStage] = useState<Stage>({ kind: "confirm" });
  const [restart, setRestart] = useState<RemoteRestart | null>(null);
  const scenes = showScenes(lib, show);
  const csv = showCsv(lib, show);
  const s = state.status;
  const fresh = s !== null && now - s.receivedAt <= STALE_MS;
  const route = sendRoute(
    s && {
      fresh,
      usb: s.bridge?.usb ?? null,
      mode: s.remote?.mode ?? null,
      running: s.show?.running === true,
      usbDevices: s.usbDevices,
    },
  );

  const upload = async () => {
    // Decided at the press, from the latest status (the confirm text shows the same).
    const way = route;
    if (way.kind === "refused") return;
    setRestart(null);
    try {
      setStage({ kind: "working", what: "Uploading the file to the bridge" });
      const up = await client.uploadCsv(csv);
      if (!up.ok) return setStage({ kind: "failed", error: `The bridge refused the file: ${up.error ?? "error"}` });
      const want = utf8Bytes(csv);
      if (up.bytes !== null && up.bytes !== want)
        return setStage({ kind: "failed", error: `The bridge stored ${up.bytes} bytes of the ${want}-byte file. Nothing was loaded. Try again.` });
      // The file on the bridge is this show's now, armed or not.
      updateSettings({ driveShowId: show.id });
      if (way.kind === "restart") {
        setStage({ kind: "working", what: "Asking the bridge whether it can restart the remote" });
        const probe = await client.probeRebootRemote();
        if (probe.kind === "armed") {
          // Older firmware: the question itself armed drive mode for the next power-up, as the manual way does.
          drive.markArmed();
          void drive.refresh(true);
          return setStage({ kind: "steps", bytes: up.bytes, warnings: up.warnings, why: MANUAL_OLD_FIRMWARE });
        }
        if (probe.kind === "error") return setStage({ kind: "failed", error: `The file is on the bridge, but it could not restart the remote: ${probe.error}` });
        setStage({ kind: "working", what: "Restarting the remote" });
        const reply = await client.restartRemoteViaDrive();
        if (!reply.ok) return setStage({ kind: "failed", error: `The file is on the bridge, but it could not restart the remote: ${reply.error ?? "error"}` });
        setRestart({ phase: "waiting", at: Date.now() });
        return setStage({ kind: "restarting", bytes: up.bytes, warnings: up.warnings, step: 1, checkFor: null, checking: null });
      }
      setStage({ kind: "working", what: "Getting the bridge ready to be a USB drive" });
      const arm = await client.armDrive();
      if (!arm.ok) return setStage({ kind: "failed", error: `The file is on the bridge, but drive mode could not be armed: ${arm.error ?? "error"}` });
      drive.markArmed();
      void drive.refresh(true);
      setStage({ kind: "steps", bytes: up.bytes, warnings: up.warnings, why: way.why });
    } catch (e) {
      setStage({ kind: "failed", error: e instanceof Error ? e.message : String(e) });
    }
  };

  const cancel = async () => {
    try {
      const r = await client.stopDrive();
      if (!r.ok) return setStage({ kind: "failed", error: `Could not cancel: ${r.error ?? "error"}` });
      drive.markCancelled();
      void drive.refresh(true);
      setStage({ kind: "cancelled" });
    } catch (e) {
      setStage({ kind: "failed", error: `Could not cancel: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const checkRemote = async (auto = false) => {
    const result = await checkLoad((what) =>
      setStage((st) => (st.kind === "restarting" ? { ...st, checking: what } : { kind: "working", what })),
    );
    setStage({ kind: "checked", result, auto });
  };

  // Follow the restart from the status the app polls (as Restart remote does), worked out while rendering.
  const advanced = advanceRestart(
    restart,
    { fresh, usb: s?.bridge?.usb ?? null, upMs: s?.bridge?.up_ms ?? null, receivedAt: s?.receivedAt ?? null },
    now,
  );
  if (advanced !== restart) setRestart(advanced);
  // Once the remote is back (and the steps are still on screen), check what it holds, a moment later.
  if (restart?.phase === "back" && stage.kind === "restarting" && stage.checkFor === null && stage.checking === null)
    setStage({ ...stage, step: 3, checkFor: restart.backAt, checking: "Waiting for the bridge to read the remote's scripts" });
  const checkFor = stage.kind === "restarting" ? stage.checkFor : null;
  useEffect(() => {
    if (checkFor === null) return;
    const t = setTimeout(() => {
      void drive.refresh(true);
      void checkRemote(true);
    }, CHECK_AFTER_BACK_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per return of the remote
  }, [checkFor]);

  let body: React.ReactNode;
  let footer: React.ReactNode;
  const sceneCount = `${scenes.length} scene${scenes.length === 1 ? "" : "s"}`;
  if (stage.kind === "confirm") {
    body = (
      <>
        <View style={styles.warnBox}>
          <Ionicons name="warning" size={22} color={COLORS.warningText} />
          <Text style={styles.warnText}>
            {route.kind === "restart"
              ? `This replaces every script on the remote with the ${sceneCount} of “${show.name}” and restarts the remote.`
              : `This replaces every script on the remote with the ${sceneCount} of “${show.name}”.`}
          </Text>
        </View>
        {route.kind === "restart" ? (
          <Text style={styles.p}>
            The remote is cabled straight to the bridge, so the app does it all: the bridge stores the file and restarts the remote, the remote reads the file and is back in about 30 s, then the app checks what it holds.
          </Text>
        ) : route.kind === "manual" ? (
          <>
            <Text style={styles.warnLine}>{route.why}</Text>
            <Text style={styles.p}>
              The app uploads the file to the bridge and sets it to be a USB drive the next time it powers up. Then you move one cable and switch the remote
              off and on; the steps follow.
            </Text>
          </>
        ) : (
          <View style={styles.msg}>
            <Ionicons name="close-circle" size={18} color={COLORS.armedText} />
            <Text style={styles.err}>{route.why}</Text>
          </View>
        )}
        {isArchived(show) ? (
          <Text style={styles.warnLine}>This show is archived: its fireworks are not reserved in Stock, so other shows may be using them.</Text>
        ) : null}
        <Text style={styles.small}>{csv.length} bytes, {scenes.reduce((n, sc) => n + sc.events.length, 0)} events.</Text>
      </>
    );
    footer = (
      <View style={styles.footRow}>
        <Button label="Cancel" variant="plain" onPress={onClose} />
        {route.kind === "restart" ? (
          <Button label="Send and restart the remote" icon="paper-plane-outline" variant="filled" onPress={upload} />
        ) : (
          <Button label="Upload to the bridge" icon="cloud-upload-outline" variant="filled" onPress={upload} disabled={route.kind === "refused"} />
        )}
      </View>
    );
  } else if (stage.kind === "working") {
    body = <EmptyState compact icon="sync-outline" title={stage.what} message="One moment." />;
    footer = null;
  } else if (stage.kind === "failed") {
    body = <EmptyState compact icon="alert-circle" tone="danger" title="Not sent" message={stage.error} />;
    footer = (
      <View style={styles.footRow}>
        <Button label="Close" variant="plain" onPress={onClose} />
        <Button label="Try again" icon="refresh" onPress={() => setStage({ kind: "confirm" })} />
      </View>
    );
  } else if (stage.kind === "cancelled") {
    body = <EmptyState compact icon="close-circle-outline" title="Cancelled" message="The bridge will start normally. The scripts on the remote are unchanged." />;
    footer = <Button label="Close" onPress={onClose} />;
  } else if (stage.kind === "restarting") {
    const r = restart;
    const secs = r && "at" in r ? Math.round((now - r.at) / 1000) : 0;
    // Back from the restart but the remote not open yet: the bridge has answered since it restarted.
    const bridgeBack = fresh && s?.bridge?.up_ms != null && r !== null && "at" in r && s.bridge.up_ms + 500 < s.receivedAt - r.at;
    // Never steps back (the bridge answers once in drive mode, then restarts again into bridge mode).
    const current = Math.max(stage.checking !== null ? 3 : bridgeBack ? 2 : 1, stage.step);
    if (current !== stage.step) setStage({ ...stage, step: current });
    body = (
      <>
        <AutoSteps current={current} detail={stage.checking ?? `${secs} s`} />
        {stage.warnings.length ? <Text style={styles.small}>Bridge notes: {stage.warnings.join("; ")}</Text> : null}
        {r?.phase === "late" ? (
          <View style={styles.warnBox}>
            <Ionicons name="alert-circle" size={22} color={COLORS.warningText} />
            <Text style={styles.warnText}>
              The remote is not back after 90 s. If the bridge is back but the remote is not, switch the remote off and on at its power button, then press Check the remote.
            </Text>
          </View>
        ) : (
          <Text style={styles.small}>Leave the remote alone while this runs. The app cannot reach the bridge for part of it.</Text>
        )}
      </>
    );
    footer =
      r?.phase === "late" ? (
        <View style={styles.footRow}>
          <Button label="Close" variant="plain" onPress={onClose} />
          <View style={{ flex: 1 }} />
          <Button label="Check the remote" icon="checkmark-done" variant="filled" onPress={() => void checkRemote(true)} />
        </View>
      ) : null;
  } else if (stage.kind === "steps") {
    body = (
      <>
        <View style={styles.okBox}>
          <Ionicons name="checkmark-circle" size={22} color={COLORS.continuityText} />
          <Text style={styles.okText}>The file is on the bridge{stage.bytes !== null ? ` (${stage.bytes} bytes)` : ""}. Now, at the remote:</Text>
        </View>
        {stage.why ? <Text style={styles.warnLine}>{stage.why}</Text> : null}
        {stage.warnings.length ? <Text style={styles.small}>Bridge notes: {stage.warnings.join("; ")}</Text> : null}
        <DriveSteps />
        <Text style={styles.small}>Closing this keeps the load waiting: the show page and Status show it until the remote has loaded it or it is cancelled.</Text>
      </>
    );
    footer = (
      <View style={styles.footRow}>
        <ConfirmButton label="Cancel the load" confirmLabel="Tap to cancel" icon="close" onConfirm={cancel} />
        <View style={{ flex: 1 }} />
        <Button label="Check the remote" icon="checkmark-done" variant="filled" onPress={() => void checkRemote()} />
      </View>
    );
  } else {
    body = <LoadCheckResult scenes={scenes} result={stage.result} auto={stage.auto} />;
    footer = (
      <View style={styles.footRow}>
        {stage.auto ? null : <Button label="Steps again" variant="plain" onPress={() => setStage({ kind: "steps", bytes: null, warnings: [], why: null })} />}
        <View style={{ flex: 1 }} />
        <Button label="Check again" icon="refresh" onPress={() => void checkRemote(stage.auto)} />
        <Button label="Done" variant="filled" onPress={onClose} />
      </View>
    );
  }

  return (
    <Sheet visible onClose={onClose} title={`Send "${show.name}" to the remote`} footer={footer}>
      {body}
    </Sheet>
  );
}

/** A row on the show page that opens another place (cue map, wire up) or does one thing (new scene). */
function HubRow({ icon, title, line, onPress, hint }: { icon: AnyIcon; title: string; line?: string; onPress: () => void; hint?: string }) {
  return (
    <Tap onPress={onPress} accessibilityRole="button" accessibilityLabel={line ? `${title}, ${line}` : title} accessibilityHint={hint} style={styles.hubRow} pressedStyle={{ opacity: 0.6 }}>
      <View style={styles.hubIcon}>
        <Glyph icon={icon} size={22} color={COLORS.accent} />
      </View>
      <View style={styles.sceneText}>
        <Text style={styles.sceneName} numberOfLines={1}>
          {title}
        </Text>
        {line ? (
          <Text style={styles.sceneLine} numberOfLines={1}>
            {line}
          </Text>
        ) : null}
      </View>
      <Ionicons name="chevron-forward" size={18} color={COLORS.text3} />
    </Tap>
  );
}

export function ShowEditorPanel({
  id,
  onGone,
  onOpenScene,
  embedded,
}: {
  id: string;
  onGone: () => void;
  onOpenScene: (id: string) => void;
  /** Beside the list (iPad): the saved line and conflict banner are shown above the list instead. */
  embedded?: boolean;
}) {
  const { lib, mutate } = useLibrary();
  const { updateSettings } = useBridge();
  const navigation = useNavigation<NavigationProp<RootTabParamList>>();
  const [sending, setSending] = useState(false);
  const [showFile, setShowFile] = useState(false);
  const [preview, setPreview] = useState(false);
  const show = lib.shows.find((s) => s.id === id);
  if (!show) {
    return (
      <EmptyState
        icon="albums-outline"
        title="Show not found"
        message="It was deleted, here or somewhere else."
        action={{ label: "Back", icon: "chevron-back", onPress: onGone }}
      />
    );
  }
  const update = (patch: Partial<Show>) => mutate([showKey(show.id)], (l) => setShow(l, { ...show, ...patch }));
  const move = (i: number, d: -1 | 1) => {
    const ids = [...show.scene_ids];
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    update({ scene_ids: ids });
  };
  const check = showCheck(lib, show);
  const onlyHere = scenesOnlyIn(lib, show.id);
  const triggerCount = new Map<string, number>();
  for (const s of showScenes(lib, show)) triggerCount.set(triggerKey(s), (triggerCount.get(triggerKey(s)) ?? 0) + 1);
  const notIn = scenesActiveFirst(lib).active.filter((s) => !show.scene_ids.includes(s.id));
  const cueMap = showView(lib, show.id).inventory;
  const wiredCount = cueMap.filter((i) => i.wired === true).length;
  // The cue map and Wire up work on the picked show: pick this one, then go there.
  const openCues = () => {
    openShowForCues(show);
    updateSettings({ cueShowId: show.id });
    navigation.navigate("Library", { screen: "LibraryHome", params: { tab: "Cues" } });
  };
  const openWireUp = () => {
    openShowForCues(show);
    updateSettings({ cueShowId: show.id });
    navigation.navigate("Modules", { screen: "ModuleList", params: { view: "Wire up" } });
  };
  const openPacking = () => navigation.navigate("Library", { screen: "PackingList", params: { id: show.id } });
  const newSceneHere = () => {
    const scene: Scene = {
      id: newId("sc"),
      name: `Scene ${lib.scenes.length + 1}`,
      trigger_channel: 0,
      trigger_button: freeTriggerButton(lib, 0) ?? 1,
      return_channel: 0,
      events: [],
    };
    mutate([sceneKey(scene.id), showKey(show.id)], (l) => setShow(setScene(l, scene), { ...show, scene_ids: [...show.scene_ids, scene.id] }));
    onOpenScene(scene.id);
  };

  return (
    <>
      <View style={styles.topRow}>
        {embedded ? <View style={{ flex: 1 }} /> : <SaveState style={{ flexGrow: 1, flexBasis: 200 }} />}
        <Button label="Preview" icon="sparkles-outline" size="sm" variant="plain" onPress={() => setPreview(true)} accessibilityHint="Plays the show as a rough fireworks picture" />
      </View>
      {embedded ? null : <ConflictBanner />}
      <ArchivedBanner show={show} />
      <Section>
        <SectionBlock>
          <Field label="Show name" value={show.name ?? ""} format={(v) => v} parse={asText(textProblem, true)} onCommit={(name) => update({ name })} />
          <RemoteHoldsLine show={show} />
        </SectionBlock>
      </Section>

      <Section title="This show">
        <HubRow
          icon="grid-outline"
          title={`Cue map: ${cueMap.length} cue${cueMap.length === 1 ? "" : "s"}`}
          line="Which firework is on which cue"
          onPress={openCues}
          hint="Opens Library, Cues, with this show picked"
        />
        <HubRow
          icon="git-network-outline"
          title={`Wire up: ${wiredCount} of ${cueMap.length} wired`}
          line="The wiring checklist, under Modules"
          onPress={openWireUp}
          hint="Opens Modules, Wire up, with this show picked"
        />
        <HubRow icon="bag-handle-outline" title="Packing list" line="What to pull from stock for this show" onPress={openPacking} />
        <HubRow icon="add-circle-outline" title="New scene in this show" line="Empty, added at the end" onPress={newSceneHere} />
      </Section>

      <Section title={`Scenes in order · ${show.scene_ids.length}`} footer="This order is the script order on the remote.">
        {show.scene_ids.length === 0 ? <EmptyState compact icon="albums-outline" title="No scenes" message="Add scenes from the list below." /> : null}
        {show.scene_ids.map((sid, i) => {
          const s = lib.scenes.find((x) => x.id === sid);
          const clash = s ? (triggerCount.get(triggerKey(s)) ?? 0) > 1 : false;
          return (
            <View key={`${sid}-${i}`} style={styles.sceneRow}>
              <Text style={styles.order}>{i + 1}</Text>
              <Tap style={styles.sceneText} onPress={() => s && onOpenScene(s.id)} accessibilityRole="button" accessibilityLabel={s ? `Open ${s.name}` : "Missing scene"}>
                <Text style={[styles.sceneName, !s && styles.missing]} numberOfLines={1}>
                  {s ? s.name : "Deleted scene (left out)"}
                </Text>
                {s ? (
                  <>
                    <Text style={styles.sceneLine} numberOfLines={1}>
                      {s.trigger_channel !== undefined ? `Ch ${s.trigger_channel} · ` : ""}
                      {triggerLabel(s.trigger_button)}
                    </Text>
                    <Text style={styles.sceneLine} numberOfLines={1}>
                      {s.events.length} event{s.events.length === 1 ? "" : "s"} · {formatScriptTime(sceneLengthCs(s))}
                    </Text>
                  </>
                ) : null}
              </Tap>
              {clash ? <Chip text="Same trigger" tone="danger" size="sm" /> : null}
              <IconButton icon="chevron-up" onPress={() => move(i, -1)} disabled={i === 0} accessibilityLabel="Move up" />
              <IconButton icon="chevron-down" onPress={() => move(i, 1)} disabled={i === show.scene_ids.length - 1} accessibilityLabel="Move down" />
              <IconButton
                icon="remove-circle-outline"
                color={COLORS.armedText}
                onPress={() => update({ scene_ids: show.scene_ids.filter((_, k) => k !== i) })}
                accessibilityLabel="Remove from the show"
              />
            </View>
          );
        })}
      </Section>

      {notIn.length ? (
        <Section title="Add a scene">
          {notIn.map((s) => (
            <Tap
              key={s.id}
              style={styles.sceneRow}
              onPress={() => update({ scene_ids: [...show.scene_ids, s.id] })}
              accessibilityRole="button"
              accessibilityLabel={`Add ${s.name}`}
              pressedStyle={{ opacity: 0.6 }}
            >
              <Ionicons name="add-circle" size={24} color={COLORS.accent} />
              <View style={styles.sceneText}>
                <Text style={styles.sceneName} numberOfLines={1}>
                  {s.name}
                </Text>
                <Text style={styles.sceneLine} numberOfLines={1}>
                  {s.trigger_channel !== undefined ? `Ch ${s.trigger_channel} · ` : ""}
                  {triggerLabel(s.trigger_button)} · {s.events.length} event{s.events.length === 1 ? "" : "s"}
                </Text>
              </View>
            </Tap>
          ))}
        </Section>
      ) : null}

      {/* Right above Send: where the person is when the send sheet closes. */}
      <PendingLoadCard />
      <Section title="Send to the remote">
        <SectionBlock>
          {check.blockers.map((b) => (
            <View key={b} style={styles.msg}>
              <Ionicons name="close-circle" size={18} color={COLORS.armedText} />
              <Text style={styles.err}>{b}</Text>
            </View>
          ))}
          {check.warnings.map((w) => (
            <View key={w} style={styles.msg}>
              <Ionicons name="alert-circle" size={18} color={COLORS.warningText} />
              <Text style={styles.warnLine}>{w}</Text>
            </View>
          ))}
          {isArchived(show) ? (
            <View style={styles.msg}>
              <Ionicons name="archive-outline" size={18} color={COLORS.warningText} />
              <Text style={styles.warnLine}>Archived: its fireworks are not reserved in Stock.</Text>
            </View>
          ) : null}
          <Text style={styles.small}>Sending replaces every script on the remote. With the remote cabled straight to the bridge the app restarts it to load the file; on the hub a person moves a cable and switches it off and on.</Text>
          <Button
            label={check.blockers.length ? "Fix the above to send" : "Send to remote"}
            icon="paper-plane-outline"
            variant="filled"
            size="lg"
            disabled={check.blockers.length > 0}
            onPress={() => setSending(true)}
          />
          <Button label={showFile ? "Hide the file" : "Show the file"} variant="plain" size="sm" onPress={() => setShowFile(!showFile)} style={{ alignSelf: "flex-start" }} />
          {showFile ? (
            <Text style={styles.file} selectable>
              {showCsv(lib, show).replace(/\r\n/g, "\n")}
            </Text>
          ) : null}
        </SectionBlock>
      </Section>
      <ArchiveSection show={show} onGone={onGone} />
      <Section title="Delete" footer={`Deletes the show and its cue map. ${
          !isArchived(show) || !onlyHere.length
            ? "Its scenes stay in the library."
            : `Its ${onlyHere.length === 1 ? "scene goes" : `${onlyHere.length} scenes go`} with it. To keep a copy, export it first.`
        } Tap, then tap again within 4 s.`}>
        <SectionBlock>
          <ConfirmButton
            label="Delete show"
            confirmLabel="Tap to delete"
            icon="trash-outline"
            style={{ alignSelf: "flex-start" }}
            onConfirm={() => {
              // an archived show takes its own scenes along, else they would come back into the current lists
              if (isArchived(show)) mutate([showKey(show.id), ...onlyHere.map((s) => sceneKey(s.id))], (l) => deleteShowAndScenes(l, show.id));
              else mutate([showKey(show.id)], (l) => removeShow(l, show.id));
              onGone();
            }}
          />
        </SectionBlock>
      </Section>
      {sending ? <SendSheet show={show} onClose={() => setSending(false)} /> : null}
      <SimPreviewModal target={preview ? { kind: "show", id: show.id } : null} onClose={() => setPreview(false)} />
    </>
  );
}

export default function ShowEditScreen({ route, navigation }: Props) {
  const { id } = route.params;
  const { lib } = useLibrary();
  const { tablet } = useLayout();
  const show = lib.shows.find((s) => s.id === id);
  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate("LibraryHome", { tab: "Shows" }));
  return (
    <Screen title={show?.name || "Show"} subtitle="Show in the library" onBack={back} maxWidth={tablet ? 900 : undefined}>
      <ShowEditorPanel id={id} onGone={back} onOpenScene={(sid) => navigation.navigate("SceneEdit", { id: sid })} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  topRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap", justifyContent: "flex-end" },
  sceneRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 56, paddingVertical: SPACE.xs },
  order: { ...TYPE.headline, color: COLORS.text3, width: 24, ...TYPE.num },
  sceneText: { flex: 1, minWidth: 0, gap: 2 },
  sceneName: { ...TYPE.headline, color: COLORS.text },
  sceneLine: { ...TYPE.caption, color: COLORS.text2, ...TYPE.num },
  missing: { color: COLORS.text3, fontStyle: "italic" },
  msg: { flexDirection: "row", gap: SPACE.sm, alignItems: "flex-start" },
  err: { ...TYPE.callout, color: COLORS.armedText, flex: 1 },
  warnLine: { ...TYPE.callout, color: COLORS.warningText, flex: 1 },
  small: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  p: { ...TYPE.callout, color: COLORS.text2 },
  file: { ...TYPE.mono, color: COLORS.text2, backgroundColor: COLORS.surface2, padding: SPACE.md, borderRadius: RADIUS.sm },
  warnBox: { flexDirection: "row", gap: SPACE.sm, padding: SPACE.md, borderRadius: RADIUS.md, backgroundColor: COLORS.warningTint, alignItems: "flex-start" },
  warnText: { ...TYPE.headline, color: COLORS.warningText, flex: 1 },
  okBox: { flexDirection: "row", gap: SPACE.sm, padding: SPACE.md, borderRadius: RADIUS.md, backgroundColor: COLORS.continuityTint, alignItems: "flex-start" },
  okText: { ...TYPE.headline, color: COLORS.continuityText, flex: 1 },
  step: { flexDirection: "row", gap: SPACE.md, alignItems: "flex-start" },
  stepNum: { width: 28, height: 28, borderRadius: 14, backgroundColor: COLORS.accent, alignItems: "center", justifyContent: "center" },
  stepNumTodo: { backgroundColor: COLORS.surface2 },
  stepNumText: { ...TYPE.headline, color: COLORS.black, fontWeight: "800" },
  stepText: { ...TYPE.body, color: COLORS.text, flex: 1, paddingTop: 3 },
  compare: { gap: SPACE.xs },
  hubRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 56, paddingVertical: SPACE.xs },
  hubIcon: { width: 36, height: 36, borderRadius: RADIUS.sm, backgroundColor: COLORS.accentTint, alignItems: "center", justifyContent: "center" },
});
