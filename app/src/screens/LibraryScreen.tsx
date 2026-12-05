/**
 * The library: scenes, shows, stock, the cue inventory and the wiring list, kept
 * on the bridge (and on this device), not on the remote. A show reaches
 * the remote only when it is sent (Show screen). Phone: a list per tab, tap
 * to edit. iPad: scenes and shows show the list beside the editor.
 */
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { formatScriptTime } from "../api/scripts";
import { ScriptIcon } from "../components/icons";
import { ConflictBanner, SaveState } from "../components/LibraryBits";
import { Screen } from "../components/Screen";
import { Button, Chip, EmptyState, Section, Segmented, Tap } from "../components/ui";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { sceneIssues, showCheck } from "../library/checks";
import { freeTriggerButton, newId, Scene, sceneLengthCs, setScene, setShow, Show, triggerLabel } from "../library/model";
import { sceneKey, showKey } from "../library/sync";
import type { LibraryStackParamList } from "../navigation/LibraryStack";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";
import CuesPanel from "./CuesPanel";
import { SceneEditorPanel } from "./SceneEditor";
import { ShowEditorPanel } from "./ShowEditor";
import StockPanel from "./StockPanel";
import WireUpPanel from "./WireUpPanel";

export const LIBRARY_TABS = ["Scenes", "Shows", "Stock", "Cues", "Wire up"] as const;
export type LibraryTab = (typeof LIBRARY_TABS)[number];

type Props = NativeStackScreenProps<LibraryStackParamList, "LibraryHome">;

export function sceneIssueCount(scene: Scene, lib: Parameters<typeof sceneIssues>[1]): number {
  const i = sceneIssues(scene, lib);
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
            const active = s.id === selected;
            return (
              <Tap
                key={s.id}
                onPress={() => onOpen(s.id)}
                accessibilityRole="button"
                accessibilityLabel={`${s.name}, ${s.events.length} events${issues ? `, ${issues} to check` : ""}`}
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

function ShowList({ selected, onOpen }: { selected: string | null; onOpen: (id: string) => void }) {
  const { lib, mutate } = useLibrary();
  const create = () => {
    const show: Show = { id: newId("sh"), name: `Show ${lib.shows.length + 1}`, scene_ids: [] };
    mutate([showKey(show.id)], (l) => setShow(l, show));
    onOpen(show.id);
  };
  return (
    <>
      <Button label="New show" icon="add" onPress={create} variant="filled" style={styles.newButton} />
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
                    {s.scene_ids.length} scene{s.scene_ids.length === 1 ? "" : "s"}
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
  const tab: LibraryTab = route.params?.tab && LIBRARY_TABS.includes(route.params.tab) ? route.params.tab : "Scenes";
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
      <Screen title="Library" scroll={false} maxWidth={1400}>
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
    <Screen title="Library" maxWidth={tablet ? 960 : undefined}>
      {head}
      {tab === "Scenes" ? <SceneList selected={null} onOpen={openScene} /> : null}
      {tab === "Shows" ? <ShowList selected={null} onOpen={openShow} /> : null}
      {tab === "Stock" ? <StockPanel /> : null}
      {tab === "Cues" ? <CuesPanel /> : null}
      {tab === "Wire up" ? <WireUpPanel onOpenScene={(id) => navigation.navigate("SceneEdit", { id })} /> : null}
      {note}
    </Screen>
  );
}

const styles = StyleSheet.create({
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
  split: { flex: 1, flexDirection: "row", gap: SPACE.xl, marginTop: SPACE.md },
  listCol: { flex: 4, minWidth: 0 },
  detailCol: { flex: 7, minWidth: 0 },
  colContent: { gap: SPACE.lg, paddingBottom: SPACE.xl },
});
