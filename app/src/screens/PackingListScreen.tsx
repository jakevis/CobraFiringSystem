/**
 * One show's packing list: what to pull from stock for it, worked out from
 * the show's cue map (library/packing.ts). Each row has a tick ("pulled"),
 * kept on this device only. Share (iOS share sheet) or Copy (web) gives
 * the list as plain text.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useState } from "react";
import { Platform, Share, StyleSheet, Text, View } from "react-native";

import { Screen } from "../components/Screen";
import { Button, Chip, ConfirmButton, EmptyState, Section, SectionBlock, Tap } from "../components/ui";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { PackRow, packingList, packingText, rowAmount, rowShort } from "../library/packing";
import type { LibraryStackParamList } from "../navigation/LibraryStack";
import { usePackingTicks } from "../storage/packing";
import { COLORS, SPACE, TYPE } from "../theme";

type Props = NativeStackScreenProps<LibraryStackParamList, "PackingList">;

/** Web: the clipboard API, else the old select-and-copy way (some browsers refuse the API without focus). */
async function copyWeb(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

function Row({ r, done, onToggle }: { r: PackRow; done: boolean; onToggle: () => void }) {
  const small = [r.sku, r.supplier].filter(Boolean).join(" · ");
  const short = rowShort(r);
  return (
    <Tap
      onPress={onToggle}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: done }}
      accessibilityLabel={`${r.name}, ${rowAmount(r)}${short ? `, ${short}` : ""}`}
      style={styles.row}
      pressedStyle={{ opacity: 0.6 }}
    >
      <Ionicons name={done ? "checkbox" : "square-outline"} size={28} color={done ? COLORS.continuityText : COLORS.text2} />
      <View style={styles.texts}>
        <Text style={[styles.name, done && styles.done]} numberOfLines={2}>
          {r.name}
        </Text>
        <Text style={styles.amount}>{rowAmount(r)}</Text>
        {small ? (
          <Text style={styles.small} numberOfLines={1}>
            {small}
          </Text>
        ) : null}
      </View>
      {short ? <Chip text={short} icon="alert-circle" tone="danger" size="sm" /> : null}
    </Tap>
  );
}

export default function PackingListScreen({ route, navigation }: Props) {
  const { id } = route.params;
  const { lib } = useLibrary();
  const { tablet } = useLayout();
  const { ticked, toggle, clear } = usePackingTicks(id);
  const [copied, setCopied] = useState<string | null>(null);
  const list = packingList(lib, id);
  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate("ShowEdit", { id }));

  const rows = list ? [...list.groups.flatMap((g) => g.rows), ...list.notInStock] : [];
  const nDone = rows.filter((r) => ticked.has(r.key)).length;

  const share = async () => {
    if (!list) return;
    const text = packingText(list, ticked);
    if (Platform.OS === "web") {
      const ok = await copyWeb(text);
      setCopied(ok ? "Copied" : "Could not copy");
      setTimeout(() => setCopied(null), 2000);
      return;
    }
    await Share.share({ message: text, title: `Packing list: ${list.showName}` });
  };

  return (
    <Screen title="Packing list" subtitle={list?.showName ?? "Show"} onBack={back} maxWidth={tablet ? 700 : undefined}>
      {!list ? (
        <EmptyState icon="alert-circle-outline" title="Show not found" message="It may have been deleted." />
      ) : (
        <>
          <View style={styles.top}>
            <Button label={Platform.OS === "web" ? (copied ?? "Copy") : "Share"} icon={Platform.OS === "web" ? "copy-outline" : "share-outline"} variant="filled" onPress={share} disabled={!rows.length} />
            {nDone ? <ConfirmButton label="Clear ticks" confirmLabel="Tap to clear" icon="refresh" onConfirm={clear} /> : null}
          </View>
          <Text style={styles.summary}>
            {rows.length ? `${nDone} of ${rows.length} pulled · ` : ""}
            {list.igniters} piece{list.igniters === 1 ? "" : "s"} on {list.cues} cue{list.cues === 1 ? "" : "s"}
          </Text>
          {rows.length === 0 ? <EmptyState compact icon="cube-outline" title="Nothing to pull" message="This show's cue map is empty. Put fireworks on cues under Library, Cues." /> : null}
          {list.groups.map((g) => (
            <Section key={g.title} title={`${g.title} · ${g.rows.length}`}>
              {g.rows.map((r) => (
                <Row key={r.key} r={r} done={ticked.has(r.key)} onToggle={() => toggle(r.key)} />
              ))}
            </Section>
          ))}
          {list.notInStock.length ? (
            <Section title={`Not in stock list · ${list.notInStock.length}`} footer="Cues whose firework is not linked to a stock item.">
              {list.notInStock.map((r) => (
                <Row key={r.key} r={r} done={ticked.has(r.key)} onToggle={() => toggle(r.key)} />
              ))}
            </Section>
          ) : null}
          {rows.length ? (
            <Section title="Also">
              <SectionBlock>
                {list.modules.map((m) => (
                  <Text key={m.label} style={styles.also}>
                    {m.label}: {m.cues} cue{m.cues === 1 ? "" : "s"}
                  </Text>
                ))}
                <Text style={styles.also}>igniters: {list.igniters} (one per piece)</Text>
              </SectionBlock>
            </Section>
          ) : null}
          <Text style={styles.note}>Ticks stay on this device only.</Text>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  summary: { ...TYPE.callout, color: COLORS.text2, ...TYPE.num },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 56, paddingVertical: SPACE.xs },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...TYPE.headline, color: COLORS.text },
  done: { color: COLORS.text3, textDecorationLine: "line-through" },
  amount: { ...TYPE.callout, color: COLORS.text2, ...TYPE.num },
  small: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  also: { ...TYPE.body, color: COLORS.text, ...TYPE.num },
  note: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
});
