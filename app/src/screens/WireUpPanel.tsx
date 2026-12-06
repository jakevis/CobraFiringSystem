/**
 * Wire up: per channel (module), the cues in order with the firework that
 * belongs on each, to work down at the rack. Tick a cue once it is wired.
 * With the module live, its continuity is shown per cue and mismatches are
 * called out. Below: inventory no scene uses, and scene events on an empty
 * cue.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";

import { Chip, EmptyState, Section, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { ShowPicker } from "../components/ShowPicker";
import { useCueShow } from "../hooks/useCueShow";
import { useLibrary } from "../hooks/useLibrary";
import { channelInfos, liveContinuity } from "../library/channels";
import { eventsOnEmptyCues, unusedInventory } from "../library/checks";
import { CUES_PER_CHANNEL, InventoryItem, inventoryAt, setInventoryItem } from "../library/model";
import { showScenes } from "../library/csv";
import { COLORS, SPACE, TOUCH, TYPE } from "../theme";

export default function WireUpPanel({ onOpenScene }: { onOpenScene: (id: string) => void }) {
  const cs = useCueShow();
  const { view: lib, mutateView: mutate } = cs;
  const { lib: full } = useLibrary();
  const { state } = useBridge();
  const scenes = cs.show ? showScenes(full, cs.show) : [];
  const infos = channelInfos(lib, state.status).filter((i) => i.planned || lib.inventory.some((x) => x.channel === i.channel) || i.live.length);
  const total = lib.inventory.length;
  const wired = lib.inventory.filter((i) => i.wired === true).length;
  const unused = unusedInventory(lib, scenes);
  const empties = eventsOnEmptyCues(lib, scenes);

  const toggle = (item: InventoryItem) => {
    const next: InventoryItem = { ...item };
    if (item.wired) delete next.wired;
    else next.wired = true;
    mutate([], (l) => setInventoryItem(l, next));
  };

  const picker = (
    <View style={styles.summary}>
      <ShowPicker cs={cs} what="wiring list" />
    </View>
  );
  if (!cs.show) return picker;
  if (!infos.length) {
    return (
      <>
        {picker}
        <EmptyState icon="git-network-outline" title="Nothing to wire yet" message={`Add fireworks to cues under Cues for ${cs.show.name}; they are listed here per module.`} />
      </>
    );
  }

  return (
    <>
      {picker}
      <View style={styles.summary}>
        <Text style={styles.big}>
          {wired} of {total} wired
        </Text>
        <Text style={styles.note}>
          <Ionicons name="information-circle-outline" size={13} color={COLORS.text3} /> Continuity shows only with the module live and a real igniter on the
          cue; a wire short reads open.
        </Text>
      </View>

      {infos.map((info) => {
        const cont = liveContinuity(info);
        const items = lib.inventory.filter((i) => i.channel === info.channel);
        const done = items.filter((i) => i.wired).length;
        // Runs of cues with nothing to do (no firework, no continuity surprise) collapse to one line.
        const mismatchOf = (planned: boolean, has: boolean | null) =>
          has === null ? null : planned && !has ? "No continuity" : !planned && has ? "Continuity, but nothing planned here" : null;
        const cueRuns = (ch: number) => {
          const runs: { empty: boolean; cues: number[] }[] = [];
          for (let n = 1; n <= CUES_PER_CHANNEL; n++) {
            const empty = !inventoryAt(lib, ch, n) && !mismatchOf(false, cont ? cont.has(n) : null);
            const last = runs[runs.length - 1];
            if (empty && last?.empty) last.cues.push(n);
            else runs.push({ empty, cues: [n] });
          }
          return runs;
        };
        return (
          <Section
            key={info.channel}
            title={`Channel ${info.channel} · ${info.label}`}
            right={
              cont ? (
                <Chip text="live" icon="radio-outline" tone="ok" size="sm" />
              ) : (
                <Chip text={info.live.length ? "not heard lately" : "not seen now"} size="sm" />
              )
            }
            footer={`${done} of ${items.length} wired${cont ? ` · ${cont.size} cue${cont.size === 1 ? "" : "s"} with continuity` : ""}`}
          >
            {cueRuns(info.channel).map((run) => {
              if (run.empty) {
                const [a, b] = [run.cues[0], run.cues[run.cues.length - 1]];
                return (
                  <View key={a} style={[styles.row, styles.rowEmpty]}>
                    <Text style={styles.emptyText}>{a === b ? `Cue ${a}` : `Cues ${a}-${b}`}: empty</Text>
                  </View>
                );
              }
              const n = run.cues[0];
              const item = inventoryAt(lib, info.channel, n);
              const has = cont ? cont.has(n) : null;
              const mismatch = mismatchOf(item !== null, has);
              return (
                <View key={n} style={styles.row}>
                  <Text style={styles.num}>{n}</Text>
                  {item ? (
                    <Tap
                      onPress={() => toggle(item)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: item.wired === true }}
                      accessibilityLabel={`Cue ${n}, ${item.name}, ${item.wired ? "wired" : "not wired"}`}
                      style={styles.check}
                      hitSlop={4}
                    >
                      <Ionicons
                        name={item.wired ? "checkbox" : "square-outline"}
                        size={26}
                        color={item.wired ? COLORS.continuityText : COLORS.text2}
                      />
                    </Tap>
                  ) : (
                    <View style={styles.check} />
                  )}
                  <View style={styles.texts}>
                    <Text style={[styles.name, item?.wired && styles.nameDone]} numberOfLines={1}>
                      {item ? item.name : "Nothing in the inventory"}
                      {item?.duration_s !== undefined ? <Text style={styles.meta}>  {item.duration_s} s</Text> : null}
                    </Text>
                    {item?.notes ? (
                      <Text style={styles.meta} numberOfLines={1}>
                        {item.notes}
                      </Text>
                    ) : null}
                    {mismatch ? <Text style={styles.mismatch}>{mismatch}</Text> : null}
                  </View>
                  {has !== null ? (
                    <View style={styles.cont} accessibilityLabel={has ? "Continuity" : "No continuity"} accessible>
                      <View style={[styles.dot, { backgroundColor: has ? COLORS.continuity : COLORS.surface3 }]} />
                      <Text style={[styles.contText, has && { color: COLORS.continuityText }]}>{has ? "cont." : "open"}</Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </Section>
        );
      })}

      <Section title={`Not used by this show's scenes · ${unused.length}`}>
        {unused.length === 0 ? <Text style={styles.okLine}>Every firework in this show&apos;s cue map is in one of its scenes.</Text> : null}
        {unused.map((i) => (
          <View key={i.id} style={styles.listRow}>
            <Text style={styles.chcue}>
              {i.channel}/{i.cue}
            </Text>
            <Text style={styles.name} numberOfLines={1}>
              {i.name}
            </Text>
          </View>
        ))}
      </Section>

      <Section title={`Scene events on an empty cue · ${empties.length}`}>
        {empties.length === 0 ? <Text style={styles.okLine}>Every event of this show&apos;s scenes has a firework in its cue map.</Text> : null}
        {empties.map((e) => (
          <Tap
            key={`${e.scene.id}-${e.index}`}
            onPress={() => onOpenScene(e.scene.id)}
            accessibilityRole="button"
            style={styles.listRow}
            pressedStyle={{ opacity: 0.6 }}
          >
            <Text style={styles.chcue}>
              {e.channel}/{e.cue}
            </Text>
            <Text style={styles.name} numberOfLines={1}>
              {e.scene.name}, event {e.index + 1}
            </Text>
            <Ionicons name="chevron-forward" size={18} color={COLORS.text3} />
          </Tap>
        ))}
      </Section>
    </>
  );
}

const styles = StyleSheet.create({
  summary: { gap: SPACE.xs },
  big: { ...TYPE.title, color: COLORS.text },
  note: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: TOUCH, paddingVertical: SPACE.xs },
  rowEmpty: { minHeight: 32, opacity: 0.5 },
  num: { ...TYPE.headline, color: COLORS.text3, width: 26, ...TYPE.num },
  check: { width: 30, alignItems: "center" },
  texts: { flex: 1, minWidth: 0 },
  name: { ...TYPE.body, color: COLORS.text, flexShrink: 1 },
  nameDone: { color: COLORS.text2 },
  meta: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  mismatch: { ...TYPE.caption, color: COLORS.warningText },
  emptyText: { ...TYPE.callout, color: COLORS.text3 },
  cont: { flexDirection: "row", alignItems: "center", gap: 6, width: 64 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  contText: { ...TYPE.caption, color: COLORS.text3 },
  okLine: { ...TYPE.callout, color: COLORS.text2, paddingVertical: SPACE.md },
  listRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 44 },
  chcue: { ...TYPE.callout, color: COLORS.text2, width: 56, ...TYPE.num },
});
