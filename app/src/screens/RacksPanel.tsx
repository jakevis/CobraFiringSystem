/**
 * My racks: the mortar racks and the e-match lengths owned, shared by every
 * show. What has not been measured is left empty and counts as a default,
 * marked as one to check. Changing a rack never moves or drops the tubes
 * already loaded: they keep their numbers, and the loading map lists any
 * the rack no longer has.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { AngleSteppers, asOptInt, ChipGrid, Field, raw, Sheet, Stepper } from "../components/LibraryBits";
import { Button, EmptyState, IconButton, Section, SectionBlock, Tap } from "../components/ui";
import { useCueShow } from "../hooks/useCueShow";
import { useLibrary } from "../hooks/useLibrary";
import { useUnits } from "../hooks/useUnits";
import { parseShort, shortText, shortUnit, shortValue, Units } from "../lib/units";
import { textProblem } from "../library/checks";
import { EmatchStock, isArchived, Rack, RACK_CORNERS, RACK_MAX, RACK_NUMBERING, RackCorner, RackNumbering } from "../library/model";
import {
  countsText,
  DEFAULT_HEIGHT_M,
  DEFAULT_SPACING_M,
  ematchLengths,
  newRackId,
  nextRackName,
  rackGrid,
  rackSize,
  rackUses,
  removeRack,
  setRack,
  wirePlan,
} from "../library/racks";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";

const CORNER_TEXT: Record<RackCorner, string> = { "front-left": "Front left", "front-right": "Front right", "back-left": "Back left", "back-right": "Back right" };
const NUMBERING_TEXT: Record<RackNumbering, string> = { rows: "Along the rows", columns: "Front to back" };

/** "5 rows of 10 · 0.075 m apart · 0.3 m tall". */
function rackLine(r: Rack, u: Units): string {
  const apart = r.spacing_m ?? DEFAULT_SPACING_M;
  const deep = r.spacing_depth_m;
  return [
    `${r.rows} row${r.rows === 1 ? "" : "s"} of ${r.cols}`,
    `${shortText(apart, u)}${deep !== undefined && deep !== apart ? ` × ${shortText(deep, u)}` : ""} apart`,
    `${shortText(r.height_m ?? DEFAULT_HEIGHT_M, u)} tall`,
    ...(r.lean_deg ? [`leans ${Math.abs(r.lean_deg)}° ${r.lean_deg < 0 ? "left" : "right"}`] : []),
    ...(r.fan_deg ? [`fan ${r.fan_deg}°`] : []),
  ].join(" · ");
}

/** The numbering drawn small, front at the bottom. */
function NumberingDiagram({ rack }: { rack: Rack }) {
  if (rack.cols > 12 || rack.rows > 12) return null;
  return (
    <View style={styles.diagram} accessible accessibilityLabel={`Tube 1 is at the ${CORNER_TEXT[rack.first_tube ?? "front-left"].toLowerCase()}`}>
      {[...rackGrid(rack)].reverse().map((row, i) => (
        <View key={i} style={styles.diagramRow}>
          {row.map((n) => (
            <Text key={n} style={[styles.diagramCell, n === 1 && styles.diagramFirst]}>
              {n}
            </Text>
          ))}
        </View>
      ))}
      <Text style={styles.front}>FRONT</Text>
    </View>
  );
}

function RackSheet({ existing, onClose }: { existing: Rack | null; onClose: () => void }) {
  const { lib, mutate } = useLibrary();
  const { show } = useCueShow();
  const units = useUnits();
  const val = (m: number | undefined) => (m === undefined ? "" : shortValue(m, units));
  const [name, setName] = useState(existing?.name ?? nextRackName(lib));
  const [rows, setRows] = useState(existing?.rows ?? 5);
  const [cols, setCols] = useState(existing?.cols ?? 10);
  const [apart, setApart] = useState(val(existing?.spacing_m));
  const [deep, setDeep] = useState(val(existing?.spacing_depth_m));
  const [tall, setTall] = useState(val(existing?.height_m));
  const [corner, setCorner] = useState<RackCorner>(existing?.first_tube ?? "front-left");
  const [numbering, setNumbering] = useState<RackNumbering>(existing?.numbering ?? "rows");
  const [lean, setLean] = useState(existing?.lean_deg ?? 0);
  const [fan, setFan] = useState(existing?.fan_deg ?? 0);
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [more, setMore] = useState(!!(existing?.spacing_depth_m || existing?.first_tube || existing?.numbering || existing?.notes));
  const [removing, setRemoving] = useState(false);
  const [a, d, t] = [parseShort(apart, units), parseShort(deep, units), parseShort(tall, units)];
  const taken = (lib.racks ?? []).some((r) => r.id !== existing?.id && r.name.trim().toLowerCase() === name.trim().toLowerCase());
  const nameError = taken ? "Another rack has this name." : name.trim() ? textProblem(name) : "Needs a name.";
  const ok = !nameError && a.ok && d.ok && t.ok && !textProblem(notes);
  // keep the stored metres when the shown (rounded) number was not changed
  const metres = (text: string, p: typeof a, old: number | undefined) => (old !== undefined && val(old) === text.trim() ? old : p.ok ? p.value : undefined);

  const draft: Rack = { ...(existing ?? { id: newRackId(lib, name) }), name: name.trim(), rows, cols } as Rack;
  const put = <K extends "spacing_m" | "spacing_depth_m" | "height_m" | "first_tube" | "numbering" | "lean_deg" | "fan_deg" | "notes">(k: K, v: Rack[K]) => {
    if (v === undefined || v === "") delete draft[k];
    else draft[k] = v;
  };
  put("spacing_m", metres(apart, a, existing?.spacing_m));
  put("spacing_depth_m", metres(deep, d, existing?.spacing_depth_m));
  put("height_m", metres(tall, t, existing?.height_m));
  put("first_tube", corner === "front-left" ? undefined : corner);
  put("numbering", numbering === "rows" ? undefined : numbering);
  put("lean_deg", lean || undefined);
  put("fan_deg", fan || undefined);
  put("notes", notes.trim());

  // What the change does to the picked show, before it is saved.
  const uses = existing ? rackUses(lib, existing.id) : [];
  const after = existing && ok && show && uses.some((u) => u.show.id === show.id) ? wirePlan(setRack(lib, draft), show.id) : null;
  const mine = after?.racks.find((r) => r.rack.id === existing?.id);
  const lost = existing
    ? uses
        .map((u) => ({
          show: u.show,
          n: (u.show.inventory ?? []).reduce((n, i) => n + (i.tubes ?? []).filter((x) => x.rack_id === existing.id && x.tube > rackSize(draft)).length, 0),
        }))
        .filter((x) => x.n)
    : [];

  const save = () => {
    mutate([], (l) => setRack(l, draft));
    onClose();
  };
  const remove = () => {
    if (!existing) return;
    mutate([], (l) => removeRack(l, existing.id));
    onClose();
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title={existing ? `Rack ${existing.name}` : "New rack"}
      footer={
        removing ? (
          <View style={styles.removeBox}>
            <Text style={styles.warn}>
              {uses.length
                ? `In use: ${uses.map((u) => `${u.show.name} (${u.tubes} shell${u.tubes === 1 ? "" : "s"})`).join(", ")}. Deleting it takes those shells out of their tubes. The cues stay.`
                : "No show uses this rack."}
            </Text>
            <View style={styles.footRow}>
              <View style={{ flex: 1 }} />
              <Button label="Keep it" variant="plain" onPress={() => setRemoving(false)} />
              <Button label="Delete the rack" icon="trash-outline" variant="danger" onPress={remove} />
            </View>
          </View>
        ) : (
          <View style={styles.footRow}>
            {existing ? <Button label="Delete" icon="trash-outline" onPress={() => setRemoving(true)} /> : null}
            <View style={{ flex: 1 }} />
            <Button label="Cancel" variant="plain" onPress={onClose} />
            <Button label="Save" icon="checkmark" variant="filled" onPress={save} disabled={!ok} />
          </View>
        )
      }
    >
      <Field label="Name" value={name} format={(v) => v} parse={raw} onCommit={setName} error={nameError} placeholder="e.g. A" hint="Short is best: tubes are called A1, A2 and so on." />
      <Stepper label="Rows (front to back)" text={String(rows)} canLess={rows > 1} canMore={rows < RACK_MAX} onStep={(x) => setRows((n) => n + x)} />
      <Stepper label="Tubes in a row" text={String(cols)} canLess={cols > 1} canMore={cols < RACK_MAX} onStep={(x) => setCols((n) => n + x)} />
      <Text style={styles.total}>{rows * cols} tubes</Text>
      <View style={styles.pair}>
        <Field
          label={`Between tubes, ${shortUnit(units)}`}
          value={apart}
          format={(v) => v}
          parse={raw}
          onCommit={setApart}
          error={a.ok ? null : a.error}
          placeholder={`${shortValue(DEFAULT_SPACING_M, units)} (default)`}
          hint={apart.trim() ? "Middle of one tube to the middle of the next." : "Not measured. Check it: middle of one tube to the middle of the next."}
          keyboardType="decimal-pad"
          style={styles.cell}
        />
        <Field
          label={`Height, ${shortUnit(units)}`}
          value={tall}
          format={(v) => v}
          parse={raw}
          onCommit={setTall}
          error={t.ok ? null : t.error}
          placeholder={`${shortValue(DEFAULT_HEIGHT_M, units)} (default)`}
          hint={tall.trim() ? "Ground to the top of the tubes." : "Not measured. Check it: ground to the top of the tubes."}
          keyboardType="decimal-pad"
          style={styles.cell}
        />
      </View>
      <AngleSteppers
        value={{ lean, fan }}
        onChange={(v) => {
          setLean(v.lean);
          setFan(v.fan);
        }}
      />
      <Text style={styles.hint}>This is the usual angle. A show can have its own: set it on that show&apos;s loading map.</Text>
      <Button label={more ? "Less" : "More"} icon={more ? "chevron-up" : "chevron-down"} size="sm" variant="plain" onPress={() => setMore(!more)} style={styles.start} accessibilityHint="Numbering, front to back spacing, notes" />
      {more ? (
        <>
          <View style={{ gap: SPACE.xs }}>
            <Text style={styles.label}>Tube 1 is at the</Text>
            <ChipGrid options={RACK_CORNERS} value={corner} onChange={setCorner} label={(c) => CORNER_TEXT[c]} accessibilityLabel="Corner of tube 1" />
          </View>
          <View style={{ gap: SPACE.xs }}>
            <Text style={styles.label}>Numbers run</Text>
            <ChipGrid options={RACK_NUMBERING} value={numbering} onChange={setNumbering} label={(n) => NUMBERING_TEXT[n]} accessibilityLabel="Which way the numbers run" />
          </View>
          <NumberingDiagram rack={draft} />
          <Field
            label={`Between rows, ${shortUnit(units)} (optional)`}
            value={deep}
            format={(v) => v}
            parse={raw}
            onCommit={setDeep}
            error={d.ok ? null : d.error}
            placeholder="same as between tubes"
            hint="Only if it differs front to back."
            keyboardType="decimal-pad"
          />
          <Field label="Notes (optional)" value={notes} format={(v) => v} parse={raw} onCommit={setNotes} error={textProblem(notes)} />
        </>
      ) : null}
      {mine && show ? (
        <Text style={styles.hint}>
          {show.name}, this rack: {countsText(mine.counts)}.
        </Text>
      ) : null}
      {lost.length ? (
        <Text style={styles.warn}>
          {lost.map((x) => `${x.show.name}: ${x.n} loaded tube${x.n === 1 ? "" : "s"}`).join(", ")} would be past the end of this rack. They are kept, and listed on the loading map to fix.
        </Text>
      ) : null}
    </Sheet>
  );
}

function EmatchSheet({ existing, onClose }: { existing: EmatchStock | null; onClose: () => void }) {
  const { lib, mutate } = useLibrary();
  const [length, setLength] = useState(existing ? String(existing.length_m) : "");
  const [count, setCount] = useState<number | undefined>(existing?.count);
  const m = parseShort(length, "m");
  const value = m.ok ? m.value : undefined;
  const list = recorded(lib);
  const taken = list.some((e) => e.length_m === value && e.length_m !== existing?.length_m);
  const write = (next: EmatchStock[]) => {
    mutate([], (l) => ({ ...l, ematches: next }));
    onClose();
  };
  const save = () => {
    if (value === undefined) return;
    const e: EmatchStock = { ...(existing ?? {}), length_m: value };
    if (count === undefined) delete e.count;
    else e.count = count;
    write(existing ? list.map((x) => (x.length_m === existing.length_m ? e : x)) : [...list, e]);
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title={existing ? `${existing.length_m} m e-matches` : "Add e-matches"}
      footer={
        <View style={styles.footRow}>
          {existing && list.length > 1 ? <Button label="Delete" icon="trash-outline" onPress={() => write(list.filter((x) => x.length_m !== existing.length_m))} /> : null}
          <View style={{ flex: 1 }} />
          <Button label="Cancel" variant="plain" onPress={onClose} />
          <Button label="Save" icon="checkmark" variant="filled" onPress={save} disabled={value === undefined || taken} />
        </View>
      }
    >
      <Field
        label="Wire length, m"
        value={length}
        format={(v) => v}
        parse={raw}
        onCommit={setLength}
        error={m.ok ? (taken ? "This length is already listed." : null) : m.error}
        placeholder="e.g. 2"
        hint="In metres, as on the packet."
        keyboardType="decimal-pad"
        autoFocus={!existing}
      />
      <Field
        label="How many (optional)"
        value={count}
        format={(v) => (v === undefined ? "" : String(v))}
        parse={asOptInt(0, 99999)}
        onCommit={setCount}
        placeholder="plenty"
        hint="Leave empty for plenty. 3 packs of 40 is 120."
        keyboardType="number-pad"
      />
    </Sheet>
  );
}

/** The e-matches as recorded; with none, the 1 m ones the app counts on (so adding a length keeps them). */
const recorded = (lib: { ematches?: EmatchStock[] }): EmatchStock[] => (lib.ematches?.length ? lib.ematches : [{ length_m: 1 }]);

export default function RacksPanel() {
  const { lib, mutate } = useLibrary();
  const units = useUnits();
  const [rack, setRackSheet] = useState<{ r: Rack | null } | null>(null);
  const [match, setMatch] = useState<{ e: EmatchStock | null } | null>(null);
  const racks = lib.racks ?? [];
  const matches = recorded(lib);
  const duplicate = (r: Rack) =>
    mutate([], (l) => {
      const name = nextRackName(l);
      return setRack(l, { ...r, id: newRackId(l, name), name });
    });
  return (
    <>
      <Section
        title={`My racks · ${racks.length}`}
        right={racks.length ? <Button label="Add" icon="add" size="sm" variant="plain" onPress={() => setRackSheet({ r: null })} accessibilityLabel="Add a rack" /> : undefined}
        footer="Shared by every show. The front is the side you stand at to load."
      >
        {racks.length ? null : (
          <EmptyState
            compact
            icon="grid-outline"
            title="No racks yet"
            message="Add each rack with its rows and tubes. The loading map then shows which shell goes where, and which need longer wires."
            action={{ label: "Add a rack: 5 rows of 10", icon: "add", onPress: () => setRackSheet({ r: null }) }}
          />
        )}
        {racks.map((r) => {
          const uses = rackUses(lib, r.id).filter((u) => !isArchived(u.show));
          const unmeasured = [r.spacing_m === undefined && "spacing", r.height_m === undefined && "height"].filter(Boolean).join(" and ");
          return (
            <View key={r.id} style={styles.row}>
              <Tap onPress={() => setRackSheet({ r })} accessibilityRole="button" accessibilityLabel={`Rack ${r.name}, ${rackLine(r, units)}, edit`} style={styles.main} pressedStyle={{ opacity: 0.6 }}>
                <Text style={styles.name} numberOfLines={1}>
                  {r.name} <Text style={styles.meta}> {rackSize(r)} tubes</Text>
                </Text>
                <Text style={styles.meta}>{rackLine(r, units)}</Text>
                {unmeasured ? (
                  <Text style={styles.check}>
                    <Ionicons name="alert-circle-outline" size={13} color={COLORS.warningText} /> Default {unmeasured}: measure and set
                  </Text>
                ) : null}
                <Text style={styles.meta}>{uses.length ? `In ${uses.map((u) => `${u.show.name} (${u.tubes})`).join(", ")}` : "Not loaded in a current show"}</Text>
              </Tap>
              <IconButton icon="copy-outline" onPress={() => duplicate(r)} accessibilityLabel={`Duplicate rack ${r.name}`} />
              <Ionicons name="chevron-forward" size={18} color={COLORS.text3} />
            </View>
          );
        })}
      </Section>

      <Section
        title="My e-matches"
        right={<Button label="Add" icon="add" size="sm" variant="plain" onPress={() => setMatch({ e: null })} accessibilityLabel="Add an e-match length" />}
        footer={lib.ematches?.length ? "The loading map gives each tube the shortest one that reaches." : "Nothing recorded yet, so the app counts on plenty of 1 m ones."}
      >
        {ematchLengths({ ...lib, ematches: matches }).map((e) => (
          <Tap
            key={e.length_m}
            onPress={() => setMatch({ e: matches.find((x) => x.length_m === e.length_m) ?? null })}
            accessibilityRole="button"
            accessibilityLabel={`${e.length_m} metres, ${e.count ?? "plenty"}, edit`}
            style={styles.row}
            pressedStyle={{ opacity: 0.6 }}
          >
            <Text style={[styles.name, { flex: 1 }]}>{e.length_m} m</Text>
            <Text style={styles.count}>{e.count ?? "plenty"}</Text>
            <Ionicons name="chevron-forward" size={18} color={COLORS.text3} />
          </Tap>
        ))}
      </Section>
      {units === "ft" ? (
        <SectionBlock>
          <Text style={styles.hint}>E-match lengths stay in metres, as on the packet.</Text>
        </SectionBlock>
      ) : null}
      {rack ? <RackSheet existing={rack.r} onClose={() => setRackSheet(null)} /> : null}
      {match ? <EmatchSheet existing={match.e} onClose={() => setMatch(null)} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  removeBox: { gap: SPACE.sm },
  start: { alignSelf: "flex-start" },
  label: { ...TYPE.caption, color: COLORS.text2 },
  hint: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  warn: { ...TYPE.callout, color: COLORS.warningText },
  total: { ...TYPE.headline, color: COLORS.text },
  pair: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.md },
  cell: { flexGrow: 1, flexBasis: 200, minWidth: 0 },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 52, paddingVertical: SPACE.xs },
  main: { flex: 1, minWidth: 0, paddingVertical: SPACE.xs, gap: 2 },
  name: { ...TYPE.headline, color: COLORS.text },
  count: { ...TYPE.body, color: COLORS.text2, ...TYPE.num },
  meta: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  check: { ...TYPE.caption, color: COLORS.warningText },
  diagram: { alignSelf: "flex-start", padding: SPACE.sm, borderRadius: RADIUS.sm, backgroundColor: COLORS.surface2, gap: 2 },
  diagramRow: { flexDirection: "row", gap: 2 },
  diagramCell: { ...TYPE.caption, fontSize: 11, lineHeight: 18, width: 24, textAlign: "center", color: COLORS.text2, backgroundColor: COLORS.surface3, borderRadius: 4, overflow: "hidden", ...TYPE.num },
  diagramFirst: { backgroundColor: COLORS.accent, color: COLORS.black, fontWeight: "700" },
  front: { ...TYPE.overline, color: COLORS.text3, textAlign: "center", marginTop: 2 },
});
