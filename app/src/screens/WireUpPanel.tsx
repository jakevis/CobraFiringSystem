/**
 * Wire up, three views of the picked show: the list (this file), the
 * loading map (LoadingMap.tsx) and the racks and e-matches owned
 * (RacksPanel.tsx).
 *
 * The list: per channel (module), the cues in order with the firework that
 * belongs on each, to work down at the rack. Tap a cue's row to tick it once
 * it is wired. With the module live, its continuity is shown per cue:
 * a ticked cue with no continuity is called out (and counted at the top), a
 * cue with continuity but nothing planned is flagged, and an unticked cue
 * with no continuity is just "not wired". Below: inventory no scene uses,
 * and scene events on an empty cue (tap one to open its scene).
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import { Chip, EmptyState, Section, Segmented, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { ShowPicker } from "../components/ShowPicker";
import { useCueShow, usePutArchivedAway } from "../hooks/useCueShow";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { useUnits } from "../hooks/useUnits";
import { channelInfos, liveContinuity } from "../library/channels";
import { cueNote, eventsOnEmptyCues, unusedInventory } from "../library/checks";
import { cueName, CUES_PER_CHANNEL, InventoryItem, inventoryAt, setInventoryItem } from "../library/model";
import { showScenes } from "../library/csv";
import { cueTubes, cueWireText, tubesText, wirePlan } from "../library/racks";
import { COLORS, SPACE, TOUCH, TYPE } from "../theme";
import LoadingMap from "./LoadingMap";
import RacksPanel from "./RacksPanel";

export const WIRE_VIEWS = ["List", "Loading map", "My racks"] as const;
export type WireView = (typeof WIRE_VIEWS)[number];

export default function WireUpPanel({ view, onView, onOpenScene }: { view: WireView; onView: (v: WireView) => void; onOpenScene: (id: string) => void }) {
  const cs = useCueShow();
  usePutArchivedAway();
  const { view: lib, mutateView: mutate } = cs;
  const { lib: full } = useLibrary();
  const { state } = useBridge();
  const { tablet } = useLayout();
  const units = useUnits();
  const showId = cs.show?.id ?? null;
  const plan = useMemo(() => wirePlan(full, showId), [full, showId]);
  const scenes = cs.show ? showScenes(full, cs.show) : [];
  const infos = channelInfos(lib, state.status).filter((i) => i.planned || lib.inventory.some((x) => x.channel === i.channel) || i.live.length);
  const total = lib.inventory.length;
  const wired = lib.inventory.filter((i) => i.wired === true).length;
  const unused = unusedInventory(lib, scenes);
  // Ticked as wired, but the live module reads no continuity on that cue.
  const wiredNoCont = infos.reduce((n, info) => {
    const cont = liveContinuity(info);
    if (!cont) return n;
    return n + lib.inventory.filter((i) => i.channel === info.channel && i.wired === true && !cont.has(i.cue)).length;
  }, 0);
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
      <Segmented options={WIRE_VIEWS} value={view} onChange={onView} accessibilityLabel="Wire up view" compact={!tablet} />
    </View>
  );
  if (view === "My racks")
    return (
      <>
        {picker}
        <RacksPanel />
      </>
    );
  if (!cs.show) return picker;
  if (view === "Loading map")
    return (
      <>
        {picker}
        <LoadingMap key={cs.show.id} show={cs.show} plan={plan} onRacks={() => onView("My racks")} />
      </>
    );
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
        {wiredNoCont ? (
          <Text style={styles.bigBad}>
            {wiredNoCont} wired with no continuity
          </Text>
        ) : null}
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
        const cueRuns = (ch: number) => {
          const runs: { empty: boolean; cues: number[] }[] = [];
          for (let n = 1; n <= CUES_PER_CHANNEL; n++) {
            const empty = !inventoryAt(lib, ch, n) && !cueNote(false, false, cont ? cont.has(n) : null);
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
              const isWired = item?.wired === true;
              const tubes = item && cueTubes(item).length ? tubesText(full, cueTubes(item)) : null;
              const wire = item && tubes ? cueWireText(plan, item, units) : "";
              const note = cueNote(item !== null, isWired, has);
              const dotColor = has ? COLORS.continuity : note?.tone === "danger" ? COLORS.armed : COLORS.surface3;
              const body = (
                <>
                  <Text style={styles.num}>{n}</Text>
                  <View style={styles.check}>
                    {item ? (
                      <Ionicons name={isWired ? "checkbox" : "square-outline"} size={28} color={isWired ? COLORS.continuityText : COLORS.text2} />
                    ) : null}
                  </View>
                  <View style={styles.texts}>
                    <Text style={[styles.name, isWired && styles.nameDone]} numberOfLines={2}>
                      {item ? cueName(item) : "Nothing in the inventory"}
                      {item?.duration_s !== undefined ? <Text style={styles.meta}>  {item.duration_s} s</Text> : null}
                    </Text>
                    {tubes ? (
                      <Text style={styles.tubes} numberOfLines={2}>
                        {tubes.includes(",") || tubes.includes("-") ? "Tubes" : "Tube"} {tubes}
                        {wire ? <Text style={styles.wire}>  Wire {wire}</Text> : null}
                      </Text>
                    ) : null}
                    {item?.notes ? (
                      <Text style={styles.meta} numberOfLines={1}>
                        {item.notes}
                      </Text>
                    ) : null}
                    {note ? <Text style={[styles.note2, NOTE_STYLE[note.tone]]}>{note.text}</Text> : null}
                  </View>
                  {has !== null ? (
                    <View style={[styles.cont, !tablet && styles.contPhone]}>
                      <View style={[styles.dot, { backgroundColor: dotColor }]} />
                      {tablet ? <Text style={[styles.contText, has && { color: COLORS.continuityText }]}>{has ? "cont." : "open"}</Text> : null}
                    </View>
                  ) : null}
                </>
              );
              const a11y = `Cue ${n}${item ? `, ${cueName(item)}` : ", nothing planned"}${has === null ? "" : has ? ", continuity" : ", no continuity"}${note ? `, ${note.text}` : ""}${tubes ? `, tubes ${tubes}` : ""}${wire ? `, wire ${wire}` : ""}`;
              // The whole row is the tick box.
              return item ? (
                <Tap
                  key={n}
                  onPress={() => toggle(item)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: isWired }}
                  accessibilityLabel={`${a11y}, ${isWired ? "wired" : "not wired"}`}
                  style={styles.row}
                  pressedStyle={styles.rowPressed}
                >
                  {body}
                </Tap>
              ) : (
                <View key={n} style={styles.row} accessible accessibilityLabel={a11y}>
                  {body}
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
              Ch {i.channel} · cue {i.cue}
            </Text>
            <Text style={styles.name} numberOfLines={2}>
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
            accessibilityLabel={`Channel ${e.channel}, cue ${e.cue}: ${e.scene.name}, event ${e.index + 1}. Opens the scene.`}
            style={styles.listRow}
            pressedStyle={{ opacity: 0.6 }}
          >
            <Text style={styles.chcue}>
              Ch {e.channel} · cue {e.cue}
            </Text>
            <Text style={styles.name} numberOfLines={2}>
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
  summary: { gap: SPACE.sm },
  big: { ...TYPE.title, color: COLORS.text },
  bigBad: { ...TYPE.headline, color: COLORS.armedText },
  note: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: TOUCH, paddingVertical: SPACE.sm },
  rowPressed: { opacity: 0.6 },
  rowEmpty: { minHeight: 32, opacity: 0.5 },
  num: { ...TYPE.headline, color: COLORS.text3, width: 26, ...TYPE.num },
  check: { width: 30, alignItems: "center" },
  texts: { flex: 1, minWidth: 0 },
  name: { ...TYPE.body, color: COLORS.text, flexShrink: 1 },
  nameDone: { color: COLORS.text2 },
  meta: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  tubes: { ...TYPE.callout, color: COLORS.text2, ...TYPE.num },
  wire: { color: COLORS.text, fontWeight: "700" },
  note2: { ...TYPE.caption },
  emptyText: { ...TYPE.callout, color: COLORS.text3 },
  cont: { flexDirection: "row", alignItems: "center", gap: 6, width: 64 },
  contPhone: { width: 14 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  contText: { ...TYPE.caption, color: COLORS.text3 },
  okLine: { ...TYPE.callout, color: COLORS.text2, paddingVertical: SPACE.md },
  listRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 44, paddingVertical: SPACE.xs },
  chcue: { ...TYPE.callout, color: COLORS.text2, width: 104, ...TYPE.num },
});

const NOTE_STYLE = StyleSheet.create({
  danger: { color: COLORS.armedText, fontWeight: "700" },
  warning: { color: COLORS.warningText },
  quiet: { color: COLORS.text3 },
});
