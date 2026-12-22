/**
 * One scene: name, trigger, channels, and its events (time, channel, cue,
 * note). Changes are kept as you go (device first, then the bridge). The
 * editor flags a cue used twice, a cue with nothing in the inventory and
 * events out of time order.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { formatScriptTime } from "../api/scripts";
import { ScriptIcon } from "../components/icons";
import { asOptInt, asText, ChipGrid, raw, ConflictBanner, CuePicker, Field, SaveState, Sheet } from "../components/LibraryBits";
import { Screen } from "../components/Screen";
import { Button, Chip, ConfirmButton, EmptyState, Section, SectionBlock, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { useSceneShow } from "../hooks/useCueShow";
import { SceneShowPicker } from "../components/ShowPicker";
import { parseTimeInput, sceneIssues, textProblem, validChannel, validCue } from "../library/checks";
import {
  duplicateScene,
  inventoryAt,
  removeScene,
  Library,
  Scene,
  SceneEvent,
  sceneLengthCs,
  setScene,
  setShow,
  sortedEvents,
  TRIGGER_BUTTONS,
  showLabel,
} from "../library/model";
import { sceneKey, showKey } from "../library/sync";
import type { LibraryStackParamList } from "../navigation/LibraryStack";
import { SimPreviewModal } from "./SimPreview";
import { COLORS, SPACE, TYPE } from "../theme";

type Props = NativeStackScreenProps<LibraryStackParamList, "SceneEdit">;

interface Draft {
  index: number | null; // null: new event
  /** The time as typed; parsed with parseTimeInput. */
  tText: string;
  channel: number | null;
  cue: number | null;
  note: string;
}

function EventSheet({ scene, cueLib: lib, draft, setDraft, onClose }: { scene: Scene; cueLib: Library; draft: Draft | null; setDraft: (d: Draft) => void; onClose: () => void }) {
  const { mutate } = useLibrary();
  const { state } = useBridge();
  if (!draft) return null;
  const noteProblem = textProblem(draft.note);
  const t = parseTimeInput(draft.tText);
  const timeProblem = t === null ? (draft.tText.trim() ? "Seconds (12.5) or min:sec (1:02.50)." : "Enter a time.") : null;
  const ok = t !== null && validChannel(draft.channel) && validCue(draft.cue) && !noteProblem;
  const usedHere = new Set(scene.events.filter((_, i) => i !== draft.index).map((e) => `${e.channel}/${e.cue}`));
  const item = draft.channel !== null && draft.cue !== null ? inventoryAt(lib, draft.channel, draft.cue) : null;

  const save = () => {
    if (!ok) return;
    const base = draft.index !== null ? scene.events[draft.index] : {};
    const e: SceneEvent = { ...base, t: t!, channel: draft.channel!, cue: draft.cue! };
    if (draft.note.trim()) e.note = draft.note.trim();
    else delete e.note;
    const events = [...scene.events];
    if (draft.index !== null) events[draft.index] = e;
    else events.push(e);
    mutate([sceneKey(scene.id)], (l) => setScene(l, { ...scene, events }));
    onClose();
  };
  const del = () => {
    if (draft.index === null) return;
    const events = scene.events.filter((_, i) => i !== draft.index);
    mutate([sceneKey(scene.id)], (l) => setScene(l, { ...scene, events }));
    onClose();
  };

  return (
    <Sheet
      visible
      onClose={onClose}
      title={draft.index === null ? "Add event" : "Event"}
      width={680}
      footer={
        <View style={styles.footRow}>
          {draft.index !== null ? <ConfirmButton label="Delete" confirmLabel="Tap to delete" icon="trash-outline" onConfirm={del} /> : null}
          <View style={{ flex: 1 }} />
          <Button label="Cancel" variant="plain" onPress={onClose} />
          <Button label="Save" icon="checkmark" variant="filled" onPress={save} disabled={!ok} />
        </View>
      }
    >
      <View style={styles.sheetRow}>
        <Field
          label="Time from the trigger"
          value={draft.tText}
          format={(v) => v}
          parse={raw}
          error={timeProblem}
          onCommit={(tText) => setDraft({ ...draft, tText })}
          placeholder="12.5"
          keyboardType="numbers-and-punctuation"
          hint="Seconds, or min:sec.hundredths"
          style={styles.flex1}
        />
        <Field
          label="Note (optional)"
          value={draft.note}
          format={(v) => v}
          parse={raw}
          error={noteProblem}
          onCommit={(note) => setDraft({ ...draft, note })}
          placeholder={item?.name ?? "Description on the remote"}
          hint={item ? `Empty: uses "${item.name}" from the cue map` : undefined}
          style={styles.flex1}
        />
      </View>
      <CuePicker
        lib={lib}
        status={state.status}
        channel={draft.channel}
        cue={draft.cue}
        usedHere={usedHere}
        onPick={(channel, cue) => setDraft({ ...draft, channel, cue })}
      />
    </Sheet>
  );
}

export function SceneEditorPanel({
  id,
  onGone,
  onOpenScene,
  embedded,
}: {
  id: string;
  onGone: () => void;
  onOpenScene?: (id: string) => void;
  /** Beside the list (iPad): the saved line and conflict banner are shown above the list instead. */
  embedded?: boolean;
}) {
  const { lib, mutate } = useLibrary();
  const ss = useSceneShow(id);
  const cueLib = ss.view;
  const { tablet } = useLayout();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState(false);
  const scene = lib.scenes.find((s) => s.id === id);
  if (!scene) {
    return (
      <EmptyState
        icon={ScriptIcon}
        title="Scene not found"
        message="It was deleted, here or somewhere else (another device or the assistant on the Mac)."
        action={{ label: "Back", icon: "chevron-back", onPress: onGone }}
      />
    );
  }
  const update = (patch: Partial<Scene>) => {
    const next: Scene = { ...scene, ...patch };
    for (const k of Object.keys(patch) as (keyof Scene)[]) if (patch[k] === undefined) delete next[k];
    mutate([sceneKey(scene.id)], (l) => setScene(l, next));
  };
  const issues = sceneIssues(scene, cueLib);
  // with no show nothing is known about the fireworks, so nothing is "missing"
  if (!ss.show) issues.notInInventory.clear();
  const inShows = lib.shows.filter((s) => s.scene_ids.includes(scene.id));
  // In no show: "Add to" the show picked above (with one show, that show; with several, the person picks it first).
  const addTo = ss.inShow ? null : (lib.shows.find((s) => s.id === ss.show?.id) ?? null);

  const addEvent = () => {
    const last = scene.events[scene.events.length - 1];
    let channel = last?.channel ?? null;
    let cue: number | null = null;
    if (last) {
      const used = new Set(scene.events.map((e) => `${e.channel}/${e.cue}`));
      for (let n = last.cue + 1; n <= 18; n++) if (!used.has(`${channel}/${n}`)) {
        cue = n;
        break;
      }
      if (cue === null) channel = last.channel;
    }
    setDraft({ index: null, tText: formatScriptTime(last ? last.t + 100 : 0), channel, cue, note: "" });
  };
  const duplicate = () => {
    const copy = duplicateScene(scene, lib);
    mutate([sceneKey(copy.id)], (l) => setScene(l, copy));
    onOpenScene?.(copy.id);
  };
  const del = () => {
    mutate([sceneKey(scene.id), ...inShows.map((s) => showKey(s.id))], (l) => removeScene(l, scene.id).lib);
    onGone();
  };

  return (
    <>
      <View style={styles.topRow}>
        {embedded ? <View style={{ flex: 1 }} /> : <SaveState style={{ flexGrow: 1, flexBasis: 200 }} />}
        <Button label="Preview" icon="sparkles-outline" size="sm" variant="plain" onPress={() => setPreview(true)} accessibilityHint="Plays this scene as a rough fireworks picture" />
        <Button label="Duplicate" icon="copy-outline" size="sm" onPress={duplicate} />
      </View>
      {embedded ? null : <ConflictBanner />}

      <Section title="Scene">
        <SectionBlock>
          <Field label="Name (shown on the remote)" value={scene.name ?? ""} format={(v) => v} parse={asText(textProblem, true)} onCommit={(name) => update({ name })} />
          <View>
            <Text style={styles.label}>Trigger button</Text>
            <ChipGrid
              options={TRIGGER_BUTTONS}
              value={scene.trigger_button}
              onChange={(b) => update({ trigger_button: b })}
              accessibilityLabel="Trigger button"
            />
          </View>
          <View style={styles.sheetRow}>
            <Field
              label="Trigger channel"
              value={scene.trigger_channel}
              format={(v) => (v === undefined ? "" : String(v))}
              parse={asOptInt(0, 199)}
              onCommit={(v) => update({ trigger_channel: v })}
              placeholder="any"
              keyboardType="number-pad"
              hint="The remote must be on this channel to start it."
              style={styles.flex1}
            />
            <Field
              label="Return channel"
              value={scene.return_channel}
              format={(v) => (v === undefined ? "" : String(v))}
              parse={asOptInt(0, 199)}
              onCommit={(v) => update({ return_channel: v })}
              placeholder="none"
              keyboardType="number-pad"
              hint="The remote goes back to it at the end."
              style={styles.flex1}
            />
          </View>
          {issues.fields.map((f) => (
            <Text key={f} style={styles.error}>
              {f}
            </Text>
          ))}
        </SectionBlock>
      </Section>

      <Section
        title={`Events · ${scene.events.length}`}
        right={<Button label="Add event" icon="add" size="sm" variant="plain" onPress={addEvent} />}
        footer={`Length ${formatScriptTime(sceneLengthCs(scene))}. ${inShows.length ? `In ${inShows.map((s) => `"${showLabel(s)}"`).join(", ")}.` : "Not in any show yet."}`}
      >
        <SectionBlock>
          <SceneShowPicker ss={ss} />
          {!ss.inShow && addTo ? (
            <Button
              label={`Add to ${addTo.name}`}
              icon="add-circle-outline"
              size="sm"
              onPress={() => mutate([showKey(addTo.id)], (l) => setShow(l, { ...addTo, scene_ids: [...addTo.scene_ids, scene.id] }))}
              style={styles.addTo}
              accessibilityHint="Adds this scene at the end of the show"
            />
          ) : null}
          {!ss.inShow && !addTo && ss.shows.length > 1 ? <Text style={styles.hint}>Pick a show above to add this scene to it.</Text> : null}
          {!ss.inShow && !ss.shows.length ? <Text style={styles.hint}>Make a show in Library, Shows to send this scene to the remote.</Text> : null}
        </SectionBlock>
        {issues.outOfOrder.size ? (
          <SectionBlock style={styles.flagBlock}>
            <Text style={styles.warn}>Events are out of time order. The remote gets them sorted by time.</Text>
            <Button label="Sort by time" icon="swap-vertical" size="sm" onPress={() => update({ events: sortedEvents(scene.events) })} />
          </SectionBlock>
        ) : null}
        {scene.events.length === 0 ? (
          <EmptyState compact icon="time-outline" title="No events" message="Add an event: a time and the cue to fire." action={{ label: "Add event", icon: "add", onPress: addEvent }} />
        ) : null}
        {scene.events.map((e, i) => {
          const item = inventoryAt(cueLib, e.channel, e.cue);
          const desc = e.note || item?.name;
          const hasFlag = issues.invalid.has(i) || issues.duplicate.has(i) || issues.notInInventory.has(i) || issues.outOfOrder.has(i);
          const flags = hasFlag ? (
            <View style={tablet ? styles.flags : styles.flagsBelow}>
              {issues.invalid.has(i) ? <Chip text="Not valid" tone="danger" size="sm" /> : null}
              {issues.duplicate.has(i) ? <Chip text="Used twice" tone="warning" size="sm" /> : null}
              {issues.notInInventory.has(i) ? <Chip text="Not in cue map" tone="warning" size="sm" /> : null}
              {issues.outOfOrder.has(i) ? <Chip text="Out of order" tone="warning" size="sm" /> : null}
            </View>
          ) : null;
          return (
            <Tap
              key={i}
              onPress={() => setDraft({ index: i, tText: formatScriptTime(e.t), channel: e.channel, cue: e.cue, note: e.note ?? "" })}
              accessibilityRole="button"
              accessibilityLabel={`${formatScriptTime(e.t)}, channel ${e.channel}, cue ${e.cue}${desc ? `, ${desc}` : ""}`}
              style={styles.event}
              pressedStyle={{ opacity: 0.6 }}
            >
              <View style={[styles.eventBody, tablet && styles.eventBodyRow]}>
                <View style={styles.eventLine}>
                  <Text style={styles.time}>{formatScriptTime(e.t)}</Text>
                  <Chip text={`CH ${e.channel}`} size="sm" />
                  <Text style={styles.cue}>Cue {e.cue}</Text>
                </View>
                {desc || !issues.notInInventory.has(i) ? (
                  <Text style={[styles.desc, !e.note && styles.descInv]} numberOfLines={1}>
                    {desc ?? "Nothing on this cue in the cue map"}
                  </Text>
                ) : null}
                {!tablet ? flags : null}
              </View>
              {tablet ? flags : null}
              <Ionicons name="chevron-forward" size={18} color={COLORS.text3} />
            </Tap>
          );
        })}
      </Section>
      <Section
        title="Delete"
        footer={`Deletes the scene from the library${inShows.length ? ` and takes it out of ${inShows.map((s) => `"${showLabel(s)}"`).join(", ")}` : ""}. Tap, then tap again within 4 s.`}
      >
        <SectionBlock>
          <ConfirmButton
            label="Delete scene"
            confirmLabel={inShows.length ? `Delete, and remove from ${inShows.length} show${inShows.length > 1 ? "s" : ""}` : "Tap to delete"}
            icon="trash-outline"
            onConfirm={del}
            style={{ alignSelf: "flex-start" }}
          />
        </SectionBlock>
      </Section>
      <EventSheet scene={scene} cueLib={cueLib} draft={draft} setDraft={setDraft} onClose={() => setDraft(null)} />
      <SimPreviewModal target={preview ? { kind: "scene", id: scene.id, showId: ss.show?.id ?? null } : null} onClose={() => setPreview(false)} />
    </>
  );
}

export default function SceneEditScreen({ route, navigation }: Props) {
  const { id } = route.params;
  const { lib } = useLibrary();
  const { tablet } = useLayout();
  const scene = lib.scenes.find((s) => s.id === id);
  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate("LibraryHome", { tab: "Scenes" }));
  return (
    <Screen title={scene?.name || "Scene"} subtitle="Scene in the library" onBack={back} maxWidth={tablet ? 900 : undefined}>
      <SceneEditorPanel id={id} onGone={back} onOpenScene={(nid) => navigation.replace("SceneEdit", { id: nid })} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  topRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  sheetRow: { flexDirection: "row", gap: SPACE.md, flexWrap: "wrap" },
  flex1: { flexGrow: 1, flexBasis: 220, minWidth: 0 },
  label: { ...TYPE.caption, color: COLORS.text2, marginBottom: SPACE.xs },
  error: { ...TYPE.callout, color: COLORS.armedText },
  warn: { ...TYPE.callout, color: COLORS.warningText, flex: 1 },
  flagBlock: { flexDirection: "row", alignItems: "center", gap: SPACE.md, flexWrap: "wrap" },
  event: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 52, paddingVertical: SPACE.xs },
  eventBody: { flex: 1, minWidth: 0, gap: 2 },
  eventBodyRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  eventLine: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  time: { ...TYPE.headline, color: COLORS.text, ...TYPE.num, width: 84 },
  cue: { ...TYPE.callout, color: COLORS.text, minWidth: 52, ...TYPE.num },
  desc: { ...TYPE.callout, color: COLORS.text, flex: 1, minWidth: 0 },
  descInv: { color: COLORS.text2 },
  flags: { flexDirection: "row", flexWrap: "wrap", gap: 4, justifyContent: "flex-end", maxWidth: "45%" },
  flagsBelow: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 2 },
  addTo: { alignSelf: "flex-start" },
  hint: { ...TYPE.caption, color: COLORS.text3 },
});
