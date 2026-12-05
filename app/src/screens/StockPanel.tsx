/**
 * Stock: the fireworks owned, before they are on a cue. Grouped by
 * category, each with how many are owned, on cues (used) and left; left
 * below 0 means more cues than fireworks. Usually loaded from an order
 * sheet with Paste import; add, edit and delete here.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { ChipGrid, Field, raw, Sheet } from "../components/LibraryBits";
import { Button, Chip, ConfirmButton, EmptyState, Section, Tap } from "../components/ui";
import { useLibrary } from "../hooks/useLibrary";
import { textProblem } from "../library/checks";
import { newId, removeStockItem, setStockItem, STOCK_CATEGORIES, StockItem, stockUsage, StockUse } from "../library/model";
import { invKey, stockKey } from "../library/sync";
import { COLORS, SPACE, TYPE } from "../theme";

/** "25 shots · 30 mm · 18 s" (whatever is known). */
export function stockDetails(s: StockItem): string {
  return [
    typeof s.shots === "number" ? `${s.shots} shot${s.shots === 1 ? "" : "s"}` : null,
    typeof s.calibre_mm === "number" ? `${s.calibre_mm} mm` : null,
    typeof s.duration_s === "number" ? `${s.duration_s} s` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "4 left", "none left", "2 short". */
export function leftText(u: Pick<StockUse, "left">): string {
  return u.left > 0 ? `${u.left} left` : u.left === 0 ? "none left" : `${-u.left} short`;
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

function StockSheet({ existing, use, onClose }: { existing: StockItem | null; use: StockUse | null; onClose: () => void }) {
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
  const nQty = num(qty, "whole0", "how many you have");
  const nDur = num(dur, "num0", "seconds");
  const nShots = num(shots, "whole1", "shots");
  const nCal = num(cal, "pos", "mm");
  const texts = [name, category, supplier, sku, notes];
  const ok = name.trim() !== "" && texts.every((t) => !textProblem(t)) && [nQty, nDur, nShots, nCal].every((n) => !n.error);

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
    mutate([stockKey(item.id)], (l) => setStockItem(l, item));
    onClose();
  };
  const remove = () => {
    if (!existing) return;
    mutate([stockKey(existing.id), ...(use?.cues ?? []).map((c) => invKey(c.id))], (l) => removeStockItem(l, existing.id).lib);
    onClose();
  };
  const cues = use?.cues ?? [];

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
        <Field label="How many" value={qty} format={(v) => v} parse={raw} onCommit={setQty} error={nQty.error} placeholder="1" keyboardType="number-pad" style={styles.cell} />
        <Field label="Seconds (optional)" value={dur} format={(v) => v} parse={raw} onCommit={setDur} error={nDur.error} placeholder="18" keyboardType="decimal-pad" style={styles.cell} />
      </View>
      <View style={styles.row}>
        <Field label="Shots (optional)" value={shots} format={(v) => v} parse={raw} onCommit={setShots} error={nShots.error} placeholder="25" keyboardType="number-pad" style={styles.cell} />
        <Field label="Calibre mm (optional)" value={cal} format={(v) => v} parse={raw} onCommit={setCal} error={nCal.error} placeholder="30" keyboardType="decimal-pad" style={styles.cell} />
      </View>
      <View style={styles.row}>
        <Field label="Supplier (optional)" value={supplier} format={(v) => v} parse={raw} onCommit={setSupplier} error={textProblem(supplier)} style={styles.cell} />
        <Field label="Product code (optional)" value={sku} format={(v) => v} parse={raw} onCommit={setSku} error={textProblem(sku)} style={styles.cell} />
      </View>
      <Field label="Notes (optional)" value={notes} format={(v) => v} parse={raw} onCommit={setNotes} error={textProblem(notes)} placeholder="Where it is stored, angle, anything" />
      {existing && cues.length ? (
        <Text style={styles.warn}>
          On {cues.length} cue{cues.length === 1 ? "" : "s"} ({cues.map((c) => `${c.channel}/${c.cue}`).join(", ")}). Deleting it from stock keeps the firework name on
          {cues.length === 1 ? " that cue" : " those cues"} and only removes the link to stock.
        </Text>
      ) : null}
    </Sheet>
  );
}

const ORDER: string[] = [...STOCK_CATEGORIES];
const catRank = (c: string) => (c === "" ? 1000 : ORDER.includes(c) ? ORDER.indexOf(c) : 500);

export default function StockPanel() {
  const { lib } = useLibrary();
  const uses = stockUsage(lib);
  const [editing, setEditing] = useState<{ use: StockUse | null } | null>(null);

  const groups = new Map<string, StockUse[]>();
  for (const u of uses) {
    const c = typeof u.item.category === "string" ? u.item.category.trim().toLowerCase() : "";
    groups.set(c, [...(groups.get(c) ?? []), u]);
  }
  const cats = [...groups.keys()].sort((a, b) => catRank(a) - catRank(b) || a.localeCompare(b));
  const owned = uses.reduce((n, u) => n + u.qty, 0);
  const used = uses.reduce((n, u) => n + u.used, 0);
  const short = uses.filter((u) => u.left < 0);

  return (
    <>
      <View style={styles.top}>
        <Button label="Add firework" icon="add" onPress={() => setEditing({ use: null })} variant="filled" />
        {uses.length ? (
          <Text style={styles.summary}>
            {uses.length} product{uses.length === 1 ? "" : "s"} · {owned} owned · {used} on cues · {owned - used} left
          </Text>
        ) : null}
      </View>
      {short.length ? (
        <Text style={styles.warn}>
          <Ionicons name="alert-circle" size={14} color={COLORS.armedText} /> More cues than fireworks for {short.map((u) => u.item.name).join(", ")}.
        </Text>
      ) : null}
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
            const details = stockDetails(u.item);
            return (
              <Tap
                key={u.item.id}
                onPress={() => setEditing({ use: u })}
                accessibilityRole="button"
                accessibilityLabel={`${u.item.name}, ${u.qty} owned, ${u.used} on cues, ${leftText(u)}`}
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
                </View>
                <View style={styles.counts}>
                  {u.left < 0 ? (
                    <Chip text={leftText(u)} icon="alert-circle" tone="danger" size="sm" />
                  ) : (
                    <Text style={[styles.left, u.left === 0 && styles.none]}>{leftText(u)}</Text>
                  )}
                  <Text style={styles.of}>
                    {u.used} of {u.qty} on cues
                  </Text>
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
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  row: { flexDirection: "row", gap: SPACE.md, flexWrap: "wrap" },
  cell: { flexGrow: 1, flexBasis: 150, minWidth: 0 },
  item: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 60, paddingVertical: SPACE.xs },
  texts: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...TYPE.headline, color: COLORS.text },
  meta: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400", ...TYPE.num },
  counts: { alignItems: "flex-end", gap: 2 },
  left: { ...TYPE.headline, color: COLORS.text, ...TYPE.num },
  none: { color: COLORS.text3 },
  of: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400", ...TYPE.num },
});
