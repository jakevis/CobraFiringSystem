/**
 * Scripts stored on the remote. Phone: list, tap for the script. iPad:
 * master-detail. Re-read asks the bridge to read the list from the remote.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import { clearScriptsCommand, readScriptsCommand } from "../api/commands";
import { formatScriptTime, runningScript, scriptLengthCs, UNKNOWN_SCRIPT_LINE } from "../api/scripts";
import { ScrollHostContext, useScrollHost } from "../components/AutoScroll";
import { bridgeProblem } from "../components/BridgeBits";
import { RehearseIcon, ScriptIcon } from "../components/icons";
import { Screen, useOpenSettings } from "../components/Screen";
import { Chip, ConfirmButton, EmptyState, IconButton, Section, SectionBlock, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useCommand } from "../hooks/useCommand";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { useNow } from "../hooks/useNow";
import { useScriptPreview } from "../hooks/useScriptPreview";
import { useScripts } from "../hooks/useScripts";
import { showScenes } from "../library/csv";
import { matchingShow } from "../library/remoteCheck";
import { showPause } from "../lib/bridgeState";
import { STALE_MS } from "../lib/safety";
import type { ScriptsStackParamList } from "../navigation/ScriptsStack";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";
import { ScriptDetailPanel } from "./ScriptDetailScreen";

type Props = NativeStackScreenProps<ScriptsStackParamList, "ScriptList">;

export default function ScriptsScreen({ navigation }: Props) {
  const { scripts, loading, error, unsupported, load } = useScripts();
  const { state } = useBridge();
  const { run } = useCommand();
  const { tablet, contentWidth } = useLayout();
  const { lib } = useLibrary();
  const openSettings = useOpenSettings();
  const [rereading, setRereading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  // Wide screens with the preview on: the list folds away; "Scripts" on the script page brings it back.
  const [listOpen, setListOpen] = useState(false);
  const detailScroll = useScrollHost();
  const status = state.status;
  const now = useNow(1000);
  const stale = status !== null && now - status.receivedAt > STALE_MS;
  const show = status?.show ?? null;
  // A run started at the remote has no number from the bridge; runningScript names it when it can.
  const rs = runningScript(show, scripts);
  const runningId = rs.id;
  const mode = status?.remote?.mode ?? null;
  const list = scripts ?? [];
  const split = tablet && contentWidth >= 680;
  const selectedId = selected !== null && list.some((s) => s.id === selected) ? selected : (runningId ?? list[0]?.id ?? null);
  // With the live preview on, the script list folds away so the simulation and the queue get the width.
  const preview = useScriptPreview(selectedId);
  const folded = preview.shown && selectedId !== null && !listOpen;

  // Asks the bridge to read the list from the remote again, then reloads it.
  const reread = async () => {
    setRereading(true);
    try {
      const reply = await run("Re-read scripts", readScriptsCommand());
      if (reply.ok) setTimeout(() => void load(), 2000);
    } finally {
      setRereading(false);
    }
  };

  // Erases every script on the remote. The bridge reads the list again by
  // itself about 10 s later; reload then, and once sooner in case it is quick.
  const clearAll = async () => {
    setClearing(true);
    try {
      const reply = await run("Remove all scripts", clearScriptsCommand());
      if (reply.ok) {
        setTimeout(() => void load(), 3000);
        setTimeout(() => void load(), 12000);
      }
    } finally {
      setClearing(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = <RefreshControl refreshing={loading} onRefresh={load} tintColor={COLORS.text2} />;
  const right = unsupported ? null : (
    <IconButton icon="refresh" onPress={reread} disabled={rereading} accessibilityLabel="Re-read scripts from the remote" />
  );

  let problem = bridgeProblem({ status, state, onOpenSettings: openSettings });
  if (!problem && unsupported) {
    problem = (
      <EmptyState
        icon="cloud-download-outline"
        tone="warning"
        title="Firmware too old for scripts"
        message="Update the bridge firmware to one that lists scripts (version is in Settings)."
      />
    );
  } else if (!problem && error && !scripts) {
    problem = <EmptyState icon={ScriptIcon} tone="danger" title="Could not load scripts" message={`${error} Pull down to try again.`} />;
  } else if (!problem && scripts && scripts.length === 0) {
    problem = (
      <EmptyState
        icon={ScriptIcon}
        title="No scripts on the remote"
        message="Build a show in Library and send it to the remote, then re-read the list."
        action={{ label: "Re-read scripts", icon: "refresh", onPress: reread }}
      />
    );
  } else if (!problem && !scripts) {
    problem = <EmptyState icon={ScriptIcon} title="Loading scripts" message="Reading the list from the bridge." />;
  }
  if (problem) {
    return (
      <Screen title="Scripts" right={right} refreshControl={refresh}>
        {problem}
      </Screen>
    );
  }

  // Which library show the remote holds, if any (the same check as "Check the remote" after a send).
  const candidates = lib.shows.map((show) => ({ show, scenes: showScenes(lib, show) })).filter((c) => c.scenes.length > 0);
  const matched = candidates.length ? matchingShow(candidates, list) : null;
  const libraryLine = candidates.length ? (
    <View style={styles.match} accessible accessibilityLabel={matched ? `Matches the show ${matched.show.name}` : "Differs from every show in the library"}>
      <Ionicons name={matched ? "checkmark-circle" : "alert-circle-outline"} size={20} color={matched ? COLORS.continuityText : COLORS.text2} />
      <Text style={[styles.matchText, matched && { color: COLORS.continuityText }]} numberOfLines={2}>
        {matched ? `Matches ${matched.show.name}` : "Differs from every show in the library"}
      </Text>
    </View>
  ) : null;

  const paused = showPause(state, now).paused;
  const runChip = paused ? (
    <Chip text="PAUSED" icon="pause" tone="warning" />
  ) : mode === "ARMED" ? (
    <Chip text="LIVE" icon="warning" tone="live" solid />
  ) : (
    <Chip text="REHEARSING" icon={RehearseIcon} tone="test" />
  );

  const listSection = (
    <Section title={`${list.length} on the remote`} footer="What the remote holds now. Build new scenes and shows in Library, then send a show to load it here. Pull down to reload; the refresh button asks the bridge to read them from the remote again.">
      {rs.unknown ? (
        <View
          style={styles.item}
          accessible
          accessibilityLabel={`Script running, ${formatScriptTime(show?.elapsed_cs ?? null).slice(0, 5)}. ${UNKNOWN_SCRIPT_LINE}`}
        >
          <View style={styles.icon}>
            <ScriptIcon size={24} color={COLORS.accent} filled />
          </View>
          <View style={styles.texts}>
            <Text style={styles.title} numberOfLines={1}>
              Running
            </Text>
            <Text style={styles.line}>
              {formatScriptTime(show?.elapsed_cs ?? null).slice(0, 5)} · {UNKNOWN_SCRIPT_LINE}
            </Text>
          </View>
          {runChip}
        </View>
      ) : null}
      {list.map((s) => {
        const active = split && s.id === selectedId;
        const isRunning = runningId === s.id;
        return (
          <Tap
            key={s.id}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={`${s.name || `Script ${s.id}`}, ${s.events ?? s.timeline.length} events${isRunning ? (paused ? ", paused" : ", running") : ""}`}
            onPress={() => {
              if (split) {
                setSelected(s.id);
                setListOpen(false);
              } else {
                navigation.navigate("ScriptDetail", { id: s.id });
              }
            }}
            style={[styles.item, active && styles.itemActive]}
            pressedStyle={styles.itemPressed}
          >
            <View style={styles.icon}>
              <ScriptIcon size={24} color={isRunning ? COLORS.accent : COLORS.text2} filled={isRunning} />
            </View>
            <View style={styles.texts}>
              <Text style={styles.title} numberOfLines={1}>
                {s.name || `Script ${s.id}`}
                <Text style={styles.id}>  #{s.id}</Text>
              </Text>
              <Text style={styles.line}>
                {s.events ?? s.timeline.length} events · {formatScriptTime(scriptLengthCs(s))}
              </Text>
            </View>
            {isRunning ? runChip : null}
          </Tap>
        );
      })}
    </Section>
  );

  const removeSection = (
    <Section
      title="Remove from the remote"
      footer={
        rs.running
          ? "Stop the running script first."
          : "Erases every script stored on the remote. The library is not touched, so a show can be sent again. Tap, then tap again within 4 s."
      }
    >
      <SectionBlock>
        <ConfirmButton
          label="Remove all scripts"
          confirmLabel="Tap again to remove all"
          icon="trash-outline"
          onConfirm={clearAll}
          loading={clearing}
          disabled={rs.running}
          accessibilityHint="Erases every script stored on the remote. Tap twice."
        />
      </SectionBlock>
    </Section>
  );

  if (!split) {
    return (
      <Screen title="Scripts" right={right} refreshControl={refresh} dimWhenStale>
        {libraryLine}
        {listSection}
        {removeSection}
      </Screen>
    );
  }

  if (folded) {
    return (
      <Screen title="Scripts" right={right} scroll={false} maxWidth={1400} contentStyle={styles.bounded}>
        <ScriptDetailPanel id={selectedId} fill onShowList={() => setListOpen(true)} />
      </Screen>
    );
  }

  // The list shown in place of the preview: a way back to it at the top of the list.
  const backToPreview = preview.shown ? () => setListOpen(false) : undefined;
  // In this split the script page never shows the simulation: its Preview pill (re)opens it.
  const showPreview = () => {
    setListOpen(false);
    if (!preview.on) preview.setOn(true);
  };

  return (
    <Screen title="Scripts" right={right} scroll={false} maxWidth={1400} contentStyle={styles.bounded}>
      <View style={styles.split}>
        {/* Not dimmed as a whole: the script panel keeps STOP at full colour and dims the rest itself. */}
        <ScrollView style={[styles.listCol, stale && styles.dim]} contentContainerStyle={styles.colContent} refreshControl={refresh}>
          {backToPreview ? (
            <Tap
              style={styles.previewBack}
              onPress={backToPreview}
              accessibilityRole="button"
              accessibilityLabel="Show the preview"
              hitSlop={6}
            >
              <Ionicons name="eye" size={18} color={COLORS.accent} />
              <Text style={styles.previewBackText}>Show the preview</Text>
            </Tap>
          ) : null}
          {libraryLine}
          {listSection}
          {removeSection}
        </ScrollView>
        <ScrollView {...detailScroll.props} style={styles.detailCol} contentContainerStyle={styles.colContent}>
          <ScrollHostContext.Provider value={detailScroll.host}>
            {selectedId !== null ? <ScriptDetailPanel id={selectedId} onShowPreview={showPreview} /> : null}
          </ScrollHostContext.Provider>
        </ScrollView>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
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
  texts: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...TYPE.headline, color: COLORS.text, fontWeight: "700" },
  id: { ...TYPE.callout, color: COLORS.text3, fontWeight: "500" },
  line: { ...TYPE.caption, color: COLORS.text2, ...TYPE.num },
  // Bounded height, so each column scrolls on its own (and the timeline can keep its next event in view).
  bounded: { flex: 1, minHeight: 0 },
  split: { flex: 1, minHeight: 0, flexDirection: "row", gap: SPACE.xl },
  listCol: { flex: 4, minWidth: 0 },
  detailCol: { flex: 7, minWidth: 0 },
  colContent: { gap: SPACE.lg, paddingBottom: SPACE.xl },
  dim: { opacity: 0.45 },
  previewBack: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: SPACE.xs + 2,
    height: 36,
    paddingHorizontal: SPACE.md,
    borderRadius: 18,
    backgroundColor: COLORS.surface2,
  },
  previewBackText: { ...TYPE.callout, color: COLORS.accent, fontWeight: "700" },
  match: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, paddingHorizontal: SPACE.xs },
  matchText: { ...TYPE.headline, color: COLORS.text2, flex: 1 },
});
