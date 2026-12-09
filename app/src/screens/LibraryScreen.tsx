/**
 * The library: stock, shows, each show's cue map and scenes, kept on the
 * bridge (and on this device), not on the remote. Tabs in workflow order:
 * buy stock, make a show, put the stock on its cues, write the scenes. A
 * show reaches the remote only when it is sent (Show screen). Phone: a list
 * per tab, tap to edit. iPad: scenes and shows show the list beside the
 * editor. The wiring list (Wire up) is field work and lives under Modules.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { formatScriptTime } from "../api/scripts";
import { ScriptIcon } from "../components/icons";
import { ChipGrid, ConflictBanner, SaveState, Sheet } from "../components/LibraryBits";
import { Screen } from "../components/Screen";
import { Button, Chip, EmptyState, Section, Segmented, Tap } from "../components/ui";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { sceneIssues, showCheck } from "../library/checks";
import { freeTriggerButton, Library, newId, newShow, Scene, sceneLengthCs, setScene, setShow, showsWithScene, showView, triggerLabel } from "../library/model";
import { sceneKey, showKey } from "../library/sync";
import type { LibraryStackParamList } from "../navigation/LibraryStack";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";
import CuesPanel from "./CuesPanel";
import { SceneEditorPanel } from "./SceneEditor";
import { ShowEditorPanel } from "./ShowEditor";
import StockPanel from "./StockPanel";

export const LIBRARY_TABS = ["Stock", "Shows", "Cues", "Scenes"] as const;
export type LibraryTab = (typeof LIBRARY_TABS)[number];

type Props = NativeStackScreenProps<LibraryStackParamList, "LibraryHome">;

/**
 * Problems in a scene, its cues checked against the cue map of the first
 * show holding it (else the only show). In no show, with several shows,
 * nothing is known about its fireworks, so no cue counts as missing.
 */
export function sceneIssueCount(scene: Scene, lib: Library): number {
  const ctx = showsWithScene(lib, scene.id)[0] ?? (lib.shows.length === 1 ? lib.shows[0] : null);
  const i = sceneIssues(scene, showView(lib, ctx?.id ?? null));
  if (!ctx) i.notInInventory.clear();
  return i.fields.length + new Set([...i.duplicate, ...i.notInInventory, ...i.outOfOrder, ...i.invalid]).size;
}

function SceneList({ selected, onOpen }: { selected: string | null; onOpen: (id: string) => void }) {
  const { lib, mutate } = useLibrary();
  const create = () => {
    const button = freeTriggerButton(lib, 0) ?? 1;
    const scene: Scene = { id: newId("sc"), name: `Scene ${lib.scenes.length + 1}`, trigger_channel: 0, trigger_button: button, return_channel: 0, events: [] };
    mutate([sceneKey(scene.id)], (l) => setScene(l, scene));
    onOpen(scene.id);
  };
  return (
    <>
      <Button label="New scene" icon="add" onPress={create} variant="filled" style={styles.newButton} />
      {lib.scenes.length === 0 ? (
        <EmptyState compact icon={ScriptIcon} title="No scenes yet" message="A scene is one script for the remote: a trigger button and timed cues." />
      ) : (
        <Section title={`${lib.scenes.length} scene${lib.scenes.length > 1 ? "s" : ""} in the library`}>
          {lib.scenes.map((s) => {
            const issues = sceneIssueCount(s, lib);
            const shows = showsWithScene(lib, s.id);
            const active = s.id === selected;
            return (
              <Tap
                key={s.id}
                onPress={() => onOpen(s.id)}
                accessibilityRole="button"
                accessibilityLabel={`${s.name}, ${s.events.length} events, ${shows.length ? `in ${shows.map((x) => x.name).join(", ")}` : "not in any show"}${issues ? `, ${issues} to check` : ""}`}
                style={[styles.item, active && styles.itemActive]}
                pressedStyle={styles.itemPressed}
              >
                <View style={styles.icon}>
                  <ScriptIcon size={22} color={COLORS.text2} />
                </View>
                <View style={styles.texts}>
                  <Text style={styles.title} numberOfLines={1}>
                    {s.name || "Unnamed"}
                  </Text>
                  <Text style={styles.line} numberOfLines={1}>
                    {s.trigger_channel !== undefined ? `Ch ${s.trigger_channel} · ` : ""}
                    {triggerLabel(s.trigger_button)}
                  </Text>
                  <Text style={styles.line} numberOfLines={1}>
                    {s.events.length} event{s.events.length === 1 ? "" : "s"} · {formatScriptTime(sceneLengthCs(s))}
                  </Text>
                  <Text style={[styles.line, !shows.length && styles.lineQuiet]} numberOfLines={1}>
                    {shows.length ? `In ${shows.map((x) => x.name).join(", ")}` : "Not in any show"}
                  </Text>
                </View>
                {issues ? <Chip text={`${issues} to check`} icon="alert-circle" tone="warning" size="sm" /> : null}
              </Tap>
            );
          })}
        </Section>
      )}
    </>
  );
}

/** New show: with other shows there, it can start empty or with a copy of one's cue map. */
function NewShowSheet({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { lib, mutate } = useLibrary();
  const [from, setFrom] = useState<string>(EMPTY);
  const [withScenes, setWithScenes] = useState(false);
  const names = new Map(lib.shows.map((s) => [s.id, s.name]));
  const src = lib.shows.find((s) => s.id === from) ?? null;
  const create = () => {
    const show = newShow(lib, src ? `${src.name} copy` : `Show ${lib.shows.length + 1}`, src?.id ?? null, withScenes);
    mutate([showKey(show.id)], (l) => setShow(l, show));
    onCreated(show.id);
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title="New show"
      footer={
        <View style={styles.footRow}>
          <View style={{ flex: 1 }} />
          <Button label="Cancel" variant="plain" onPress={onClose} />
          <Button label="Create" icon="checkmark" variant="filled" onPress={create} />
        </View>
      }
    >
      <Text style={styles.sheetText}>Each show has its own cue map: which firework is on which cue, the firing positions and where each module stands. Modules and stock are shared.</Text>
      <View style={{ gap: SPACE.xs }}>
        <Text style={styles.sheetLabel}>Cue map</Text>
        <ChipGrid
          options={[EMPTY, ...lib.shows.map((s) => s.id)]}
          value={from}
          onChange={setFrom}
          label={(id) => (id === EMPTY ? "Start empty" : `Copy ${names.get(id) ?? id}`)}
          accessibilityLabel="Cue map of the new show"
        />
        <Text style={styles.sheetHint}>
          {src
            ? `Starts with a copy of ${src.name}'s cue map: ${src.inventory?.length ?? 0} cue${src.inventory?.length === 1 ? "" : "s"}, ${src.positions?.length ?? 0} position${src.positions?.length === 1 ? "" : "s"}. Changes to one show's copy do not touch the other.`
            : "Starts with no fireworks on any cue."}
        </Text>
      </View>
      {src ? (
        <Tap onPress={() => setWithScenes(!withScenes)} accessibilityRole="checkbox" accessibilityState={{ checked: withScenes }} style={styles.checkRow}>
          <Ionicons name={withScenes ? "checkbox" : "square-outline"} size={22} color={withScenes ? COLORS.accent : COLORS.text3} />
          <Text style={styles.sheetText}>Also use the same {src.scene_ids.length} scene{src.scene_ids.length === 1 ? "" : "s"}</Text>
        </Tap>
      ) : null}
    </Sheet>
  );
}
const EMPTY = "\u0000empty";

function ShowList({ selected, onOpen }: { selected: string | null; onOpen: (id: string) => void }) {
  const { lib, mutate } = useLibrary();
  const [asking, setAsking] = useState(false);
  const create = () => {
    if (lib.shows.length) {
      setAsking(true);
      return;
    }
    const show = newShow(lib, "Show 1");
    mutate([showKey(show.id)], (l) => setShow(l, show));
    onOpen(show.id);
  };
  return (
    <>
      <Button label="New show" icon="add" onPress={create} variant="filled" style={styles.newButton} />
      {asking ? (
        <NewShowSheet
          onClose={() => setAsking(false)}
          onCreated={(id) => {
            setAsking(false);
            onOpen(id);
          }}
        />
      ) : null}
      {lib.shows.length === 0 ? (
        <EmptyState compact icon="albums-outline" title="No shows yet" message="A show is a set of scenes, sent to the remote together." />
      ) : (
        <Section title={`${lib.shows.length} show${lib.shows.length > 1 ? "s" : ""}`}>
          {lib.shows.map((s) => {
            const check = showCheck(lib, s);
            const active = s.id === selected;
            return (
              <Tap
                key={s.id}
                onPress={() => onOpen(s.id)}
                accessibilityRole="button"
                accessibilityLabel={`${s.name}, ${s.scene_ids.length} scenes`}
                style={[styles.item, active && styles.itemActive]}
                pressedStyle={styles.itemPressed}
              >
                <View style={styles.icon}>
                  <Text style={styles.count}>{s.scene_ids.length}</Text>
                </View>
                <View style={styles.texts}>
                  <Text style={styles.title} numberOfLines={1}>
                    {s.name || "Unnamed"}
                  </Text>
                  <Text style={styles.line} numberOfLines={1}>
                    {s.scene_ids.length} scene{s.scene_ids.length === 1 ? "" : "s"} · {s.inventory?.length ?? 0} cue{s.inventory?.length === 1 ? "" : "s"} in its cue map
                  </Text>
                </View>
                {check.blockers.length ? (
                  <Chip text="Cannot send" icon="close-circle" tone="danger" size="sm" />
                ) : check.warnings.length ? (
                  <Chip text={`${check.warnings.length} to check`} icon="alert-circle" tone="warning" size="sm" />
                ) : (
                  <Chip text="Ready" icon="checkmark" tone="ok" size="sm" />
                )}
              </Tap>
            );
          })}
        </Section>
      )}
    </>
  );
}

export default function LibraryScreen({ navigation, route }: Props) {
  const tab: LibraryTab = route.params?.tab && LIBRARY_TABS.includes(route.params.tab) ? route.params.tab : "Stock";
  const { tablet, contentWidth } = useLayout();
  const { lib } = useLibrary();
  const split = tablet && contentWidth >= 900 && (tab === "Scenes" || tab === "Shows");
  const [selScene, setSelScene] = useState<string | null>(null);
  const [selShow, setSelShow] = useState<string | null>(null);
  const sceneId = selScene && lib.scenes.some((s) => s.id === selScene) ? selScene : (lib.scenes[0]?.id ?? null);
  const showId = selShow && lib.shows.some((s) => s.id === selShow) ? selShow : (lib.shows[0]?.id ?? null);

  const openScene = (id: string) => (split ? setSelScene(id) : navigation.navigate("SceneEdit", { id }));
  const openShow = (id: string) => (split ? setSelShow(id) : navigation.navigate("ShowEdit", { id }));

  const head = (
    <View style={styles.head}>
      <Segmented options={LIBRARY_TABS} value={tab} onChange={(t) => navigation.setParams({ tab: t })} accessibilityLabel="Library section" compact={!tablet} />
      <View style={styles.headRow}>
        <SaveState style={styles.saveState} />
        <Button label="Paste import" icon="clipboard-outline" size="sm" variant="plain" onPress={() => navigation.navigate("Import")} />
      </View>
      <ConflictBanner />
    </View>
  );
  const note = <Text style={styles.note}>Kept on the bridge and this device, not on the remote. Send a show to load its scenes onto the remote.</Text>;

  if (split) {
    return (
      <Screen title="Library" scroll={false} maxWidth={LIBRARY_WIDTH}>
        {head}
        <View style={styles.split}>
          <ScrollView style={styles.listCol} contentContainerStyle={styles.colContent}>
            {tab === "Scenes" ? <SceneList selected={sceneId} onOpen={openScene} /> : <ShowList selected={showId} onOpen={openShow} />}
            {note}
          </ScrollView>
          <ScrollView style={styles.detailCol} contentContainerStyle={styles.colContent} keyboardShouldPersistTaps="handled">
            {tab === "Scenes" ? (
              sceneId ? (
                <SceneEditorPanel key={sceneId} id={sceneId} embedded onGone={() => setSelScene(null)} onOpenScene={setSelScene} />
              ) : null
            ) : showId ? (
              <ShowEditorPanel key={showId} id={showId} embedded onGone={() => setSelShow(null)} onOpenScene={(id) => navigation.navigate("SceneEdit", { id })} />
            ) : null}
          </ScrollView>
        </View>
      </Screen>
    );
  }

  return (
    <Screen title="Library" maxWidth={tablet ? LIBRARY_WIDTH : undefined}>
      {head}
      {tab === "Stock" ? <StockPanel /> : null}
      {tab === "Shows" ? <ShowList selected={null} onOpen={openShow} /> : null}
      {tab === "Cues" ? <CuesPanel /> : null}
      {tab === "Scenes" ? <SceneList selected={null} onOpen={openScene} /> : null}
      {note}
    </Screen>
  );
}

/** One width for every Library tab, split or single column, so switching tabs doesn't jump. */
const LIBRARY_WIDTH = 1200;

const styles = StyleSheet.create({
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  sheetText: { ...TYPE.callout, color: COLORS.text, flexShrink: 1 },
  sheetLabel: { ...TYPE.caption, color: COLORS.text2 },
  sheetHint: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  checkRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 44 },
  head: { gap: SPACE.sm },
  headRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap", justifyContent: "space-between" },
  saveState: { flexShrink: 1 },
  note: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400", paddingHorizontal: SPACE.xs },
  newButton: { alignSelf: "flex-start" },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    minHeight: 64,
    marginHorizontal: -SPACE.sm,
    paddingHorizontal: SPACE.sm,
    borderRadius: RADIUS.md,
  },
  itemActive: { backgroundColor: COLORS.surface2, borderWidth: 1, borderColor: COLORS.accent },
  itemPressed: { backgroundColor: COLORS.surface2 },
  icon: { width: 40, height: 40, borderRadius: RADIUS.sm, backgroundColor: COLORS.surface2, alignItems: "center", justifyContent: "center" },
  count: { ...TYPE.headline, color: COLORS.text2, ...TYPE.num },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...TYPE.headline, color: COLORS.text, fontWeight: "700" },
  line: { ...TYPE.caption, color: COLORS.text2, ...TYPE.num },
  lineQuiet: { color: COLORS.text3 },
  split: { flex: 1, flexDirection: "row", gap: SPACE.xl, marginTop: SPACE.md },
  listCol: { flex: 4, minWidth: 0 },
  detailCol: { flex: 7, minWidth: 0 },
  colContent: { gap: SPACE.lg, paddingBottom: SPACE.xl },
});
