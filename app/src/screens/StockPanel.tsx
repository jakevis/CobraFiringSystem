/**
 * Stock: the fireworks owned, before they are on a cue. Grouped by
 * category, each with how many are owned, fired, on cues in each show (used)
 * and left. Every show uses up what is on its cues, so left is owned minus
 * fired minus the pieces on cues in all shows that are not archived; below 0
 * the shows are over by that. Usually loaded from an order sheet with Paste
 * import; add, edit and delete here. The fired count is set when a show is
 * archived as fired, and corrected here by hand.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  burstList,
  EFFECT_MODE_SEGMENTED,
  EffectFieldsEditor,
  effectMode,
  effectProblems,
  ExpandHeader,
  hasEffect,
  SegmentsEditor,
  switchMode,
  VariantsEditor,
} from "../components/EffectEditor";
import { ChipGrid, Field, raw, Sheet } from "../components/LibraryBits";
import { Button, Chip, ConfirmButton, EmptyState, Section, Segmented, Tap } from "../components/ui";
import { useLibrary } from "../hooks/useLibrary";
import { useUnits } from "../hooks/useUnits";
import { textProblem } from "../library/checks";
import { EffectFields, isCompound, leftText, newId, overText, removeStockItem, setStockItem, STOCK_CATEGORIES, StockItem, StockSegment, StockShowUse, stockUsageByShow, StockVariant } from "../library/model";
import { HEIGHT_M_PER_MM } from "../sim/effects";
import { calibreText, lengthText, lengthValue, parseLength, unitLabel, Units } from "../lib/units";
import { stockKey } from "../library/sync";
import { COLORS, SPACE, TYPE } from "../theme";

/** "25 shots · 30 mm · 18 s · 3 segments" (whatever is known). */
export function stockDetails(s: StockItem, units: Units = "m"): string {
  const segs = Array.isArray(s.segments) ? s.segments.length : 0;
  const vars = Array.isArray(s.variants) ? s.variants.length : 0;
  return [
    typeof s.per_pack === "number" && s.per_pack > 1 ? `${s.per_pack} per pack` : null,
    typeof s.shots === "number" ? `${s.shots} shot${s.shots === 1 ? "" : "s"}` : null,
    typeof s.calibre_mm === "number" ? calibreText(s.calibre_mm, units) : null,
    typeof s.duration_s === "number" ? `${s.duration_s} s` : null,
    segs > 1 ? (isCompound(s) ? `compound of ${segs}` : `${segs} sections`) : isCompound(s) ? "compound" : null,
    vars ? `${vars} different shell${vars === 1 ? "" : "s"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

const EFFECT_KEYS = ["colours", "burst", "rising", "pattern", "breaks", "segments", "variants", "compound"] as const;

/** One line for the closed Effect section: what is set, or that it is guessed. */
function effectSummary(fx: Record<string, unknown>, heightM: number | undefined, units: Units, name = ""): string {
  const mode = effectMode(fx);
  const parts: string[] = [];
  const n = mode === "segments" ? (fx.segments as unknown[]).length : 0;
  if (mode === "segments") parts.push(isCompound({ name, compound: fx.compound }) ? `compound of ${n} cakes` : `${n} section${n === 1 ? "" : "s"}`);
  else if (mode === "variants") parts.push(`${(fx.variants as unknown[]).length} different shells`);
  else {
    const breaks = Array.isArray(fx.breaks) && fx.breaks.length > 1 ? fx.breaks.length : 1;
    const cols = Array.isArray(fx.colours) ? (fx.colours as string[]).join(" ") : "";
    const bursts = burstList(fx.burst).join("/");
    if (cols || bursts) parts.push([cols, bursts].filter(Boolean).join(" "));
    if (breaks > 1) parts.push(`${breaks} breaks`);
    if (typeof fx.rising === "string" && fx.rising !== "none") parts.push(fx.rising);
    if (typeof fx.pattern === "string") parts.push(fx.pattern === "v" ? "V" : fx.pattern);
  }
  if (heightM !== undefined) parts.push(`${lengthText(heightM, units)} high`);
  return parts.length ? parts.join(" · ") : "Not set: guessed from the name and notes";
}

type Num = { text: string; value: number | undefined; error: string | null };
function num(text: string, rule: "whole0" | "num0" | "whole1" | "pos", what: string): Num {
  const t = text.trim();
  if (!t) return { text, value: undefined, error: null };
  const whole = rule === "whole0" || rule === "whole1";
  const ok = whole ? /^\d+$/.test(t) : /^\d+(\.\d+)?$/.test(t);
  const v = Number(t);
  const inRange = rule === "whole1" ? v >= 1 : rule === "pos" ? v > 0 : v >= 0;
  if (!ok || !inRange) {
    const want = { whole0: "A whole number, 0 or more", num0: "A number, 0 or more", whole1: "A whole number, 1 or more", pos: "A number above 0" }[rule];
    return { text, value: undefined, error: `${want} (${what}).` };
  }
  return { text, value: v, error: null };
}
const asText = (v: unknown) => (v === undefined || v === null ? "" : String(v));

function StockSheet({ existing, use, onClose }: { existing: StockItem | null; use: StockShowUse | null; onClose: () => void }) {
  const { mutate } = useLibrary();
  const [name, setName] = useState(existing?.name ?? "");
  const [category, setCategory] = useState(asText(existing?.category));
  const [qty, setQty] = useState(existing ? asText(existing.qty ?? 1) : "1");
  const [dur, setDur] = useState(asText(existing?.duration_s));
  const [shots, setShots] = useState(asText(existing?.shots));
  const [cal, setCal] = useState(asText(existing?.calibre_mm));
  const [supplier, setSupplier] = useState(asText(existing?.supplier));
  const [sku, setSku] = useState(asText(existing?.sku));
  const [notes, setNotes] = useState(asText(existing?.notes));
  const units = useUnits();
  const [perPack, setPerPack] = useState(asText(existing?.per_pack));
  const [firedText, setFiredText] = useState(asText(existing?.fired));
  const [fx, setFx] = useState<Record<string, unknown>>(() => {
    const o: Record<string, unknown> = {};
    for (const k of EFFECT_KEYS) if (existing && existing[k] !== undefined) o[k] = existing[k];
    return o;
  });
  const [heightText, setHeightText] = useState(typeof existing?.height_m === "number" ? lengthValue(existing.height_m, units) : "");
  const height = parseLength(heightText, units, true);
  const [fxOpen, setFxOpen] = useState(() => hasEffect(existing ?? {}));
  const mode = effectMode(fx);
  const nPack = num(perPack, "whole1", "per pack");
  const fxProblems = effectProblems(fx);
  const nQty = num(qty, "whole0", "how many you have");
  const nFired = num(firedText, "whole0", "pieces fired");
  const nDur = num(dur, "num0", "seconds");
  const nShots = num(shots, "whole1", "shots");
  const nCal = num(cal, "pos", "mm");
  const texts = [name, category, supplier, sku, notes];
  const ok = name.trim() !== "" && texts.every((t) => !textProblem(t)) && [nQty, nDur, nShots, nCal, nPack, nFired].every((n) => !n.error) && height.ok && fxProblems.length === 0;

  const save = () => {
    if (!ok) return;
    const item: StockItem = { ...(existing ?? { id: newId("st") }), name: name.trim() } as StockItem;
    const put = (k: string, v: string | number | undefined) => {
      if (v === undefined || v === "") delete item[k];
      else item[k] = v;
    };
    put("category", category.trim());
    put("qty", nQty.value ?? (qty.trim() ? undefined : 1));
    put("duration_s", nDur.value);
    put("shots", nShots.value);
    put("calibre_mm", nCal.value);
    put("supplier", supplier.trim());
    put("sku", sku.trim());
    put("notes", notes.trim());
    put("per_pack", nPack.value);
    put("fired", nFired.value ? nFired.value : undefined);
    // the effect fields: what the section holds, nothing else (cleared ones are removed)
    for (const k of EFFECT_KEYS) delete item[k];
    for (const [k, v] of Object.entries(fx)) if (v !== undefined && !(Array.isArray(v) && v.length === 0)) item[k] = v;
    if (height.ok && height.value !== undefined) {
      // keep the stored value when the shown (rounded) one was not changed
      const keep = typeof existing?.height_m === "number" && lengthValue(existing.height_m, units) === heightText.trim();
      item.height_m = keep ? existing!.height_m : height.value;
    } else delete item.height_m;
    mutate([stockKey(item.id)], (l) => setStockItem(l, item));
    onClose();
  };
  const remove = () => {
    if (!existing) return;
    // the unlinked cues are found by the engine (it adds every key that changed)
    mutate([stockKey(existing.id)], (l) => removeStockItem(l, existing.id).lib);
    onClose();
  };
  const byShow = use?.shows ?? [];
  const nCues = byShow.reduce((n, x) => n + x.cues.length, 0);

  return (
    <Sheet
      visible
      onClose={onClose}
      title={existing ? "Edit stock" : "Add to stock"}
      footer={
        <View style={styles.footRow}>
          {existing ? <ConfirmButton label="Delete" confirmLabel="Tap to delete" icon="trash-outline" onConfirm={remove} /> : null}
          <View style={{ flex: 1 }} />
          <Button label="Cancel" variant="plain" onPress={onClose} />
          <Button label="Save" icon="checkmark" variant="filled" onPress={save} disabled={!ok} />
        </View>
      }
    >
      <Field label="Firework" value={name} format={(v) => v} parse={raw} onCommit={setName} error={name.trim() ? textProblem(name) : null} placeholder="e.g. 25 shot gold willow cake" autoFocus={!existing} />
      <View style={{ gap: SPACE.xs }}>
        <Field label="Category (optional)" value={category} format={(v) => v} parse={raw} onCommit={setCategory} error={textProblem(category)} placeholder="cake, comet, mine..." />
        <ChipGrid options={STOCK_CATEGORIES} value={category.trim().toLowerCase()} onChange={(c) => setCategory(c)} accessibilityLabel="Suggested categories" />
      </View>
      <View style={styles.row}>
        <Field label={nPack.value && nPack.value > 1 ? "How many packs" : "How many"} value={qty} format={(v) => v} parse={raw} onCommit={setQty} error={nQty.error} placeholder="1" keyboardType="number-pad" style={styles.cell} />
        <Field
          label="Per pack (optional)"
          value={perPack}
          format={(v) => v}
          parse={raw}
          onCommit={setPerPack}
          error={nPack.error}
          placeholder="e.g. 24 shells"
          keyboardType="number-pad"
          style={styles.cell}
          hint={nPack.value && nPack.value > 1 && nQty.value !== undefined ? `${nQty.value * nPack.value} pieces; each cue uses one` : undefined}
        />
      </View>
      <Field
        label="Fired (pieces, optional)"
        value={firedText}
        format={(v) => v}
        parse={raw}
        onCommit={setFiredText}
        error={nFired.error}
        placeholder="0"
        keyboardType="number-pad"
        hint={`Pieces already fired and gone: archiving a show as fired adds its pieces here. Correct it by hand if it is wrong.${
          nFired.value && nQty.value !== undefined ? ` Leaves ${Math.max(0, nQty.value * (nPack.value ?? 1) - nFired.value)} of ${nQty.value * (nPack.value ?? 1)} unfired.` : ""
        }`}
      />
      <View style={styles.row}>
        <Field label="Seconds (optional)" value={dur} format={(v) => v} parse={raw} onCommit={setDur} error={nDur.error} placeholder="18" keyboardType="decimal-pad" style={styles.cell} />
        <Field label="Shots (optional)" value={shots} format={(v) => v} parse={raw} onCommit={setShots} error={nShots.error} placeholder="25" keyboardType="number-pad" style={styles.cell} />
      </View>
      <Field
        label="Calibre mm (optional)"
        value={cal}
        format={(v) => v}
        parse={raw}
        onCommit={setCal}
        error={nCal.error}
        placeholder="30"
        keyboardType="decimal-pad"
        hint={nCal.value ? `${calibreText(nCal.value, units)}; breaks at about ${lengthText(nCal.value * HEIGHT_M_PER_MM, units)}` : undefined}
      />
      <View style={styles.fxBox}>
        <ExpandHeader open={fxOpen} onToggle={() => setFxOpen(!fxOpen)} title="Effect" summary={effectSummary(fx, height.ok ? height.value : undefined, units, name)} />
        {fxOpen ? (
          <View style={styles.fxBody}>
            <Text style={styles.fxHint}>All optional, for the preview. What is left empty is guessed from the name and notes.</Text>
            <Segmented<string>
              options={EFFECT_MODE_SEGMENTED.options}
              value={mode}
              onChange={(m) => setFx(switchMode(fx, m as typeof mode))}
              label={(m) => EFFECT_MODE_SEGMENTED.label(m as typeof mode)}
              accessibilityLabel="Kind of effect"
              compact
            />
            {mode === "segments" && Array.isArray(fx.segments) && fx.segments.length > 0 ? (
              <SegmentsEditor
                segments={fx.segments as StockSegment[]}
                onChange={(v) => setFx({ ...fx, segments: v })}
                itemShots={nShots.value}
                compound={fx.compound === true}
                compoundByName={isCompound({ name })}
                onCompound={(c) => {
                  const next = { ...fx };
                  if (c) next.compound = true;
                  else delete next.compound;
                  setFx(next);
                }}
              />
            ) : mode === "variants" ? (
              <VariantsEditor variants={fx.variants as StockVariant[]} onChange={(v) => setFx({ ...fx, variants: v })} />
            ) : (
              <EffectFieldsEditor value={fx as EffectFields} onChange={(v) => setFx(v as Record<string, unknown>)} />
            )}
            <Field
              label={`Height override, ${unitLabel(units)} (optional)`}
              value={heightText}
              format={(v) => v}
              parse={raw}
              onCommit={setHeightText}
              error={height.ok ? null : height.error}
              placeholder={nCal.value ? lengthValue(nCal.value * HEIGHT_M_PER_MM, units) : ""}
              keyboardType="decimal-pad"
              hint="Break height, if the label gives one; otherwise worked out from the calibre."
            />
            {fxProblems.map((p) => (
              <Text key={p} style={styles.warn}>
                {p}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
      <View style={styles.row}>
        <Field label="Supplier (optional)" value={supplier} format={(v) => v} parse={raw} onCommit={setSupplier} error={textProblem(supplier)} style={styles.cell} />
        <Field label="Product code (optional)" value={sku} format={(v) => v} parse={raw} onCommit={setSku} error={textProblem(sku)} style={styles.cell} />
      </View>
      <Field label="Notes (optional)" value={notes} format={(v) => v} parse={raw} onCommit={setNotes} error={textProblem(notes)} placeholder="Where it is stored, angle, anything" />
      {existing && nCues ? (
        <Text style={styles.warn}>
          On {byShow.map((x) => `${x.cues.length} cue${x.cues.length === 1 ? "" : "s"} in ${x.show.name} (${x.cues.map((c) => `${c.channel}/${c.cue}`).join(", ")})`).join("; ")}. Deleting it
          from stock keeps the firework name on {nCues === 1 ? "that cue" : "those cues"} and only removes the link to stock.
        </Text>
      ) : null}
    </Sheet>
  );
}

const ORDER: string[] = [...STOCK_CATEGORIES];
const catRank = (c: string) => (c === "" ? 1000 : ORDER.includes(c) ? ORDER.indexOf(c) : 500);

/** "used by Bench: 3, Evening: 2", or "not on any cue"; archived shows are named but claim nothing. */
export function usedText(u: StockShowUse): string {
  const arch = u.archived.length ? `archived (not counted): ${u.archived.map((x) => `${x.show.name} ${x.used}`).join(", ")}` : "";
  if (u.shows.length === 0) return arch ? `not used by a current show · ${arch}` : "not on any cue";
  return `used by ${u.shows.map((x) => `${x.show.name}: ${x.used}`).join(", ")}${arch ? ` · ${arch}` : ""}`;
}

/** "you own 96", "you own 48 (2 × 24)". */
export function ownedText(u: StockShowUse): string {
  return `you own ${u.units}${u.perPack > 1 ? ` (${u.qty} × ${u.perPack})` : ""}`;
}

export default function StockPanel() {
  const { lib } = useLibrary();
  const uses = stockUsageByShow(lib);
  const [editing, setEditing] = useState<{ use: StockShowUse | null } | null>(null);

  const groups = new Map<string, StockShowUse[]>();
  for (const u of uses) {
    const c = typeof u.item.category === "string" ? u.item.category.trim().toLowerCase() : "";
    groups.set(c, [...(groups.get(c) ?? []), u]);
  }
  const cats = [...groups.keys()].sort((a, b) => catRank(a) - catRank(b) || a.localeCompare(b));
  const units = useUnits();
  const owned = uses.reduce((n, u) => n + u.units, 0);
  const fired = uses.reduce((n, u) => n + u.fired, 0);
  const over = uses.filter((u) => u.left < 0);

  return (
    <>
      <View style={styles.top}>
        <Button label="Add firework" icon="add" onPress={() => setEditing({ use: null })} variant="filled" />
        {uses.length ? (
          <Text style={styles.summary}>
            {uses.length} product{uses.length === 1 ? "" : "s"} · {owned} owned
            {fired ? ` · ${fired} fired` : ""}
          </Text>
        ) : null}
      </View>
      {uses.length ? (
        <Text style={styles.note}>
          Every show uses up what is on its cues. Left is what is not fired and no show has claimed; archived shows claim nothing.
        </Text>
      ) : null}
      {over.map((u) => (
        <Text key={u.item.id} style={styles.warn}>
          <Ionicons name="alert-circle" size={14} color={COLORS.armedText} /> {u.item.name} is {overText(u)}.
        </Text>
      ))}
      {uses.length === 0 ? (
        <EmptyState
          compact
          icon="cube-outline"
          title="No stock yet"
          message="List the fireworks you have bought. With an order sheet, ask an AI assistant for a Cobra Bridge import and use Paste import above."
        />
      ) : null}
      {cats.map((c) => (
        <Section key={c || "-"} title={`${c || "No category"} · ${groups.get(c)!.length}`}>
          {groups.get(c)!.map((u) => {
            const details = stockDetails(u.item, units);
            return (
              <Tap
                key={u.item.id}
                onPress={() => setEditing({ use: u })}
                accessibilityRole="button"
                accessibilityLabel={`${u.item.name}, ${usedText(u)}, ${ownedText(u)}${u.fired ? `, ${u.fired} fired` : ""}, ${leftText(u)}`}
                style={styles.item}
                pressedStyle={{ opacity: 0.6 }}
              >
                <View style={styles.texts}>
                  <Text style={styles.name} numberOfLines={2}>
                    {u.item.name}
                  </Text>
                  <Text style={styles.meta} numberOfLines={1}>
                    {[details, u.item.supplier, u.item.notes].filter(Boolean).join(" · ") || " "}
                  </Text>
                  <Text style={[styles.meta, u.left < 0 && styles.overText]} numberOfLines={3}>
                    {usedText(u)}
                  </Text>
                </View>
                <View style={styles.counts}>
                  {u.left < 0 ? (
                    <Chip text={leftText(u)} icon="alert-circle" tone="danger" size="sm" />
                  ) : (
                    <Text style={[styles.left, u.left === 0 && styles.none]}>{leftText(u)}</Text>
                  )}
                  <Text style={styles.of}>{ownedText(u)}</Text>
                  {u.fired ? <Text style={styles.of}>fired {u.fired}</Text> : null}
                </View>
              </Tap>
            );
          })}
        </Section>
      ))}
      {editing ? <StockSheet existing={editing.use?.item ?? null} use={editing.use} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", gap: SPACE.md, flexWrap: "wrap" },
  summary: { ...TYPE.callout, color: COLORS.text2, flexShrink: 1, ...TYPE.num },
  warn: { ...TYPE.callout, color: COLORS.armedText },
  note: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  row: { flexDirection: "row", gap: SPACE.md, flexWrap: "wrap" },
  cell: { flexGrow: 1, flexBasis: 150, minWidth: 0 },
  fxBox: { borderTopWidth: 1, borderBottomWidth: 1, borderColor: COLORS.hairline, paddingVertical: SPACE.xs },
  fxBody: { gap: SPACE.md, paddingBottom: SPACE.sm },
  fxHint: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  item: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 60, paddingVertical: SPACE.xs },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...TYPE.headline, color: COLORS.text },
  meta: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400", ...TYPE.num },
  counts: { alignItems: "flex-end", gap: 2 },
  overText: { color: COLORS.armedText },
  left: { ...TYPE.headline, color: COLORS.text, ...TYPE.num },
  none: { color: COLORS.text3 },
  of: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400", textAlign: "right", ...TYPE.num },
});
