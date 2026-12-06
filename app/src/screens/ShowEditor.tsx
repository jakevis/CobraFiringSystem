/**
 * One show: a name and an ordered set of scenes, the checks, and "Send to
 * remote": upload the file to the bridge, arm drive mode for the next
 * power-up, then the person moves the cable and switches the remote off and
 * on (numbered steps), and the app checks what the remote now holds.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { readScriptsCommand } from "../api/commands";
import type { DriveState } from "../api/library";
import { formatScriptTime } from "../api/scripts";
import { asText, ConflictBanner, Field, SaveState, Sheet } from "../components/LibraryBits";
import { Screen } from "../components/Screen";
import { Button, Chip, ConfirmButton, EmptyState, IconButton, Section, SectionBlock, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { useScripts } from "../hooks/useScripts";
import { showCheck, textProblem, triggerKey } from "../library/checks";
import { showCsv, showScenes } from "../library/csv";
import { compareWithRemote } from "../library/remoteCheck";
import { removeShow, sceneLengthCs, setShow, Show, triggerLabel } from "../library/model";
import { showKey } from "../library/sync";
import type { LibraryStackParamList } from "../navigation/LibraryStack";
import { SimPreviewModal } from "./SimPreview";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";

type Props = NativeStackScreenProps<LibraryStackParamList, "ShowEdit">;

type Stage =
  | { kind: "confirm" }
  | { kind: "working"; what: string }
  | { kind: "failed"; error: string }
  | { kind: "steps"; bytes: number | null; warnings: string[] }
  | { kind: "checked"; drive: DriveState | null; driveError: string | null; names: string[] | null; error: string | null }
  | { kind: "cancelled" };

const STEPS = [
  "Switch the remote off.",
  "Take the bridge's USB cable off the hub and plug it straight into the remote.",
  "Switch the remote on. The bridge starts as a USB drive and the cue lights circle while the remote loads the file.",
  "All 18 cue lights green: loaded. All red: it failed, and the displays show the line number.",
  "Switch the remote off, put the cable back on the hub, and switch the remote on again.",
];

function SendSheet({ show, onClose }: { show: Show; onClose: () => void }) {
  const { lib, client } = useLibrary();
  const { send } = useBridge();
  const scripts = useScripts();
  const [stage, setStage] = useState<Stage>({ kind: "confirm" });
  const scenes = showScenes(lib, show);
  const csv = showCsv(lib, show);

  const upload = async () => {
    try {
      setStage({ kind: "working", what: "Uploading the file to the bridge" });
      const up = await client.uploadCsv(csv);
      if (!up.ok) return setStage({ kind: "failed", error: `The bridge refused the file: ${up.error ?? "error"}` });
      setStage({ kind: "working", what: "Getting the bridge ready to be a USB drive" });
      const arm = await client.armDrive();
      if (!arm.ok) return setStage({ kind: "failed", error: `The file is on the bridge, but drive mode could not be armed: ${arm.error ?? "error"}` });
      setStage({ kind: "steps", bytes: up.bytes, warnings: up.warnings });
    } catch (e) {
      setStage({ kind: "failed", error: e instanceof Error ? e.message : String(e) });
    }
  };

  const cancel = async () => {
    try {
      await client.stopDrive();
      setStage({ kind: "cancelled" });
    } catch (e) {
      setStage({ kind: "failed", error: `Could not cancel: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const checkRemote = async () => {
    setStage({ kind: "working", what: "Asking the bridge what the remote read" });
    let drive: DriveState | null = null;
    let driveError: string | null = null;
    try {
      drive = await client.drive();
    } catch (e) {
      driveError = e instanceof Error ? e.message : String(e);
    }
    setStage({ kind: "working", what: "Reading the scripts on the remote" });
    // Same as "re-read" on the Scripts tab: the bridge reads the list from the remote, then the app loads it.
    const reply = await send(readScriptsCommand());
    await new Promise((r) => setTimeout(r, reply.ok ? 2000 : 0));
    await scripts.load();
    setStage({ kind: "checked", drive, driveError, names: null, error: reply.ok ? null : `Re-read failed: ${reply.error ?? "error"}` });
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
        {STEPS.map((s, i) => (
          <View key={i} style={styles.step}>
            <View style={styles.stepNum}>
              <Text style={styles.stepNumText}>{i + 1}</Text>
            </View>
            <Text style={styles.stepText}>{s}</Text>
          </View>
        ))}
        <Text style={styles.small}>The app cannot reach the bridge while it is cabled to the remote. Come back here once the cable is back on the hub.</Text>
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
    const onRemote = scripts.scripts;
    const check = onRemote ? compareWithRemote(scenes, onRemote) : null;
    const match = check?.match ?? false;
    const read = stage.drive?.session?.fileRead;
    body = (
      <>
        <View style={match ? styles.okBox : styles.warnBox}>
          <Ionicons name={match ? "checkmark-circle" : "alert-circle"} size={22} color={match ? COLORS.continuityText : COLORS.warningText} />
          <Text style={match ? styles.okText : styles.warnText}>
            {check === null
              ? "Could not read the scripts on the remote."
              : match
                ? `Loaded: the remote has the ${scenes.length} scene${scenes.length === 1 ? "" : "s"} of this show: names, event counts and lengths match.`
                : "What the remote holds does not match this show."}
          </Text>
        </View>
        <Text style={styles.p}>
          {stage.driveError
            ? `Drive record: ${stage.driveError}`
            : read === true
              ? "The bridge saw the remote read the whole file."
              : read === false
                ? "The bridge did not see the remote read the file."
                : "The bridge did not say whether the file was read."}
          {stage.drive?.armed ? " Drive mode is still armed for the next power-up." : ""}
        </Text>
        {stage.error ? <Text style={styles.err}>{stage.error}</Text> : null}
        {check && !match ? (
          <View style={styles.compare}>
            {check.diffs.map((d, i) => (
              <Text key={i} style={styles.small}>
                {"\u2022 "}
                {d}
              </Text>
            ))}
            <Text style={styles.small}>
              Changed the show since sending? Send it again. Otherwise the remote did not load the file (cue lights red, or not switched off and on with the cable on it): do the steps again.
            </Text>
          </View>
        ) : null}
      </>
    );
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

  return (
    <>
      <View style={styles.topRow}>
        {embedded ? <View style={{ flex: 1 }} /> : <SaveState style={{ flexGrow: 1, flexBasis: 200 }} />}
        <Button label="Preview" icon="sparkles-outline" size="sm" variant="plain" onPress={() => setPreview(true)} accessibilityHint="Plays the show as a rough fireworks picture" />
        <ConfirmButton
          label="Delete show"
          confirmLabel="Tap to delete"
          icon="trash-outline"
          onConfirm={() => {
            mutate([showKey(show.id)], (l) => removeShow(l, show.id));
            onGone();
          }}
        />
      </View>
      {embedded ? null : <ConflictBanner />}
      <Section>
        <SectionBlock>
          <Field label="Show name" value={show.name ?? ""} format={(v) => v} parse={asText(textProblem, true)} onCommit={(name) => update({ name })} />
        </SectionBlock>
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
});
