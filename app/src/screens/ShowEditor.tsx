/**
 * One show: a name and an ordered set of scenes, the checks, and "Send to
 * remote": upload the file to the bridge, arm drive mode for the next
 * power-up, then the person moves the cable and switches the remote off and
 * on (numbered steps), and the app checks what the remote now holds. The
 * page is the show's hub: whether the remote holds it, a load still waiting
 * for the remote, its cue map, its wiring and a new scene in it.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { NavigationProp, useNavigation } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { formatScriptTime } from "../api/scripts";
import { DriveSteps, LoadCheck, LoadCheckResult, PendingLoadCard, RemoteHoldsLine, useDrive, useLoadCheck } from "../components/DriveLoad";
import { asText, ConflictBanner, Field, SaveState, Sheet } from "../components/LibraryBits";
import { Screen } from "../components/Screen";
import { AnyIcon, Button, Chip, ConfirmButton, EmptyState, Glyph, IconButton, Section, SectionBlock, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { showCheck, textProblem, triggerKey } from "../library/checks";
import { showCsv, showScenes } from "../library/csv";
import { freeTriggerButton, newId, removeShow, Scene, sceneLengthCs, setScene, setShow, Show, showView, triggerLabel } from "../library/model";
import { sceneKey, showKey } from "../library/sync";
import type { LibraryStackParamList } from "../navigation/LibraryStack";
import type { RootTabParamList } from "../navigation/RootTabs";
import { SimPreviewModal } from "./SimPreview";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";

type Props = NativeStackScreenProps<LibraryStackParamList, "ShowEdit">;

type Stage =
  | { kind: "confirm" }
  | { kind: "working"; what: string }
  | { kind: "failed"; error: string }
  | { kind: "steps"; bytes: number | null; warnings: string[] }
  | { kind: "checked"; result: LoadCheck }
  | { kind: "cancelled" };

function SendSheet({ show, onClose }: { show: Show; onClose: () => void }) {
  const { lib, client } = useLibrary();
  const { updateSettings } = useBridge();
  const drive = useDrive(false);
  const checkLoad = useLoadCheck();
  const [stage, setStage] = useState<Stage>({ kind: "confirm" });
  const scenes = showScenes(lib, show);
  const csv = showCsv(lib, show);

  const upload = async () => {
    try {
      setStage({ kind: "working", what: "Uploading the file to the bridge" });
      const up = await client.uploadCsv(csv);
      if (!up.ok) return setStage({ kind: "failed", error: `The bridge refused the file: ${up.error ?? "error"}` });
      // The file on the bridge is this show's now, armed or not.
      updateSettings({ driveShowId: show.id });
      setStage({ kind: "working", what: "Getting the bridge ready to be a USB drive" });
      const arm = await client.armDrive();
      if (!arm.ok) return setStage({ kind: "failed", error: `The file is on the bridge, but drive mode could not be armed: ${arm.error ?? "error"}` });
      drive.markArmed();
      void drive.refresh(true);
      setStage({ kind: "steps", bytes: up.bytes, warnings: up.warnings });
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

  const checkRemote = async () => {
    const result = await checkLoad((what) => setStage({ kind: "working", what }));
    setStage({ kind: "checked", result });
  };

  let body: React.ReactNode;
  let footer: React.ReactNode;
  if (stage.kind === "confirm") {
    body = (
      <>
        <View style={styles.warnBox}>
          <Ionicons name="warning" size={22} color={COLORS.warningText} />
          <Text style={styles.warnText}>
            This replaces every script on the remote with the {scenes.length} scene{scenes.length === 1 ? "" : "s"} of “{show.name}”.
          </Text>
        </View>
        <Text style={styles.p}>
          The app uploads the file to the bridge and sets it to be a USB drive the next time it powers up. Then you move one cable and switch the remote
          off and on; the steps follow.
        </Text>
        <Text style={styles.small}>{csv.length} bytes, {scenes.reduce((n, s) => n + s.events.length, 0)} events.</Text>
      </>
    );
    footer = (
      <View style={styles.footRow}>
        <Button label="Cancel" variant="plain" onPress={onClose} />
        <Button label="Upload to the bridge" icon="cloud-upload-outline" variant="filled" onPress={upload} />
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
        <Button label="Try again" icon="refresh" onPress={upload} />
      </View>
    );
  } else if (stage.kind === "cancelled") {
    body = <EmptyState compact icon="close-circle-outline" title="Cancelled" message="The bridge will start normally. The scripts on the remote are unchanged." />;
    footer = <Button label="Close" onPress={onClose} />;
  } else if (stage.kind === "steps") {
    body = (
      <>
        <View style={styles.okBox}>
          <Ionicons name="checkmark-circle" size={22} color={COLORS.continuityText} />
          <Text style={styles.okText}>The file is on the bridge{stage.bytes !== null ? ` (${stage.bytes} bytes)` : ""}. Now, at the remote:</Text>
        </View>
        {stage.warnings.length ? <Text style={styles.small}>Bridge notes: {stage.warnings.join("; ")}</Text> : null}
        <DriveSteps />
        <Text style={styles.small}>Closing this keeps the load waiting: the show page and Status show it until the remote has loaded it or it is cancelled.</Text>
      </>
    );
    footer = (
      <View style={styles.footRow}>
        <ConfirmButton label="Cancel the load" confirmLabel="Tap to cancel" icon="close" onConfirm={cancel} />
        <View style={{ flex: 1 }} />
        <Button label="Check the remote" icon="checkmark-done" variant="filled" onPress={checkRemote} />
      </View>
    );
  } else {
    body = <LoadCheckResult scenes={scenes} result={stage.result} />;
    footer = (
      <View style={styles.footRow}>
        <Button label="Steps again" variant="plain" onPress={() => setStage({ kind: "steps", bytes: null, warnings: [] })} />
        <View style={{ flex: 1 }} />
        <Button label="Check again" icon="refresh" onPress={checkRemote} />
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
  const triggerCount = new Map<string, number>();
  for (const s of showScenes(lib, show)) triggerCount.set(triggerKey(s), (triggerCount.get(triggerKey(s)) ?? 0) + 1);
  const notIn = lib.scenes.filter((s) => !show.scene_ids.includes(s.id));
  const cueMap = showView(lib, show.id).inventory;
  const wiredCount = cueMap.filter((i) => i.wired === true).length;
  // The cue map and Wire up work on the picked show: pick this one, then go there.
  const openCues = () => {
    updateSettings({ cueShowId: show.id });
    navigation.navigate("Library", { screen: "LibraryHome", params: { tab: "Cues" } });
  };
  const openWireUp = () => {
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
          <Text style={styles.small}>Sending replaces every script on the remote. It needs a person at the remote to move a cable and switch it off and on.</Text>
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
      <Section title="Delete" footer="Deletes the show and its cue map. Its scenes stay in the library. Tap, then tap again within 4 s.">
        <SectionBlock>
          <ConfirmButton
            label="Delete show"
            confirmLabel="Tap to delete"
            icon="trash-outline"
            style={{ alignSelf: "flex-start" }}
            onConfirm={() => {
              mutate([showKey(show.id)], (l) => removeShow(l, show.id));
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
  stepNumText: { ...TYPE.headline, color: COLORS.black, fontWeight: "800" },
  stepText: { ...TYPE.body, color: COLORS.text, flex: 1, paddingTop: 3 },
  compare: { gap: SPACE.xs },
  hubRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 56, paddingVertical: SPACE.xs },
  hubIcon: { width: 36, height: 36, borderRadius: RADIUS.sm, backgroundColor: COLORS.accentTint, alignItems: "center", justifyContent: "center" },
});
