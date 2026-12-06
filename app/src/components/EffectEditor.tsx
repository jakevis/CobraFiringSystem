/**
 * The Effect section of the stock form: colours, burst, rising effect,
 * pattern and breaks for one effect; or a cake's sections (effect sections,
 * or a compound's chained cakes); or a
 * shell assortment's variants. Everything is optional: what is left empty
 * is guessed from the name and notes, as before (docs/simulation.md).
 *
 * Edits a plain object of the stock item's effect fields (EffectFields plus
 * segments / variants); StockPanel writes them into the item on Save.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";

import { textProblem } from "../library/checks";
import { BURST_TYPES, EffectBreak, EffectFields, EFFECT_COLOURS, MAX_BREAKS, PATTERNS, RISING_EFFECTS, StockSegment, StockVariant } from "../library/model";
import { COLOUR_HEX } from "../sim/classify";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";
import { Field, raw } from "./LibraryBits";
import { Button, IconButton, Segmented, Tap } from "./ui";

export type EffectMode = "one" | "segments" | "variants";
export const EFFECT_MODES: readonly EffectMode[] = ["one", "segments", "variants"];
export const MODE_LABEL: Record<EffectMode, string> = { one: "One effect", segments: "Sections", variants: "Assortment" };

const BURST_LABEL: Record<string, string> = { willow: "willow / brocade", salute: "salute / report", "time rain": "time rain" };
const PATTERN_LABEL: Record<string, string> = { straight: "straight", fan: "fan", zipper: "zipper", v: "V" };

/** `burst` as a list (it may be one word or several). */
export function burstList(v: unknown): string[] {
  const words = Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
  return words.filter((w): w is string => typeof w === "string").map((w) => (w.trim().toLowerCase() === "brocade" ? "willow" : w.trim().toLowerCase() === "report" ? "salute" : w.trim().toLowerCase()));
}
/** Back to the stored shape: absent, one word, or a list. */
function burstValue(list: string[]): string | string[] | undefined {
  return list.length === 0 ? undefined : list.length === 1 ? list[0] : list;
}
const colourList = (v: unknown) => (Array.isArray(v) ? v.filter((c): c is string => typeof c === "string").map((c) => c.trim().toLowerCase()) : []);

/** An object with a key set to a value, or the key removed when the value is empty. */
function put<T extends object>(o: T, k: string, v: unknown): T {
  const next = { ...o } as Record<string, unknown>;
  if (v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) delete next[k];
  else next[k] = v;
  return next as T;
}

/** True when any effect field is set (the section opens by itself). */
export function hasEffect(o: Record<string, unknown>): boolean {
  return ["colours", "burst", "rising", "pattern", "breaks", "height_m", "segments", "variants"].some((k) => o[k] !== undefined);
}

export function effectMode(o: Record<string, unknown>): EffectMode {
  if (Array.isArray(o.variants) && o.variants.length) return "variants";
  if (Array.isArray(o.segments) && o.segments.length) return "segments";
  return "one";
}

const SPEC_KEYS = ["burst", "colours", "rising", "pattern", "breaks"] as const;
function specOf(o: Record<string, unknown>): EffectFields {
  const out: Record<string, unknown> = {};
  for (const k of SPEC_KEYS) if (o[k] !== undefined) out[k] = o[k];
  return out as EffectFields;
}
function withoutSpec<T extends object>(o: T): T {
  const next = { ...o } as Record<string, unknown>;
  for (const k of SPEC_KEYS) delete next[k];
  return next as T;
}

/**
 * Switching between one effect, segments and an assortment moves the
 * effect fields along (into the first segment / variant, or back), so
 * nothing typed is lost except extra segments or variants when going back
 * to one effect.
 */
export function switchMode<T extends Record<string, unknown>>(o: T, to: EffectMode): T {
  const from = effectMode(o);
  if (from === to) return o;
  let base = { ...o } as Record<string, unknown>;
  let spec: EffectFields = specOf(base);
  if (from === "segments") {
    const first = (base.segments as StockSegment[])[0] ?? {};
    spec = { ...specOf(first as Record<string, unknown>) };
    delete base.segments;
  } else if (from === "variants") {
    const first = (base.variants as StockVariant[])[0] ?? {};
    spec = { ...specOf(first as Record<string, unknown>) };
    delete base.variants;
  }
  base = withoutSpec(base);
  if (to === "one") return { ...base, ...spec } as T;
  if (to === "segments") return { ...base, segments: [{ ...spec }] } as unknown as T;
  return { ...base, variants: [{ name: "Shell 1", ...spec }] } as unknown as T;
}

// ---------------------------------------------------------------- chips

function MultiChips({ options, values, onChange, label, swatch, accessibilityLabel }: {
  options: readonly string[];
  values: string[];
  onChange: (v: string[]) => void;
  label?: (v: string) => string;
  swatch?: boolean;
  accessibilityLabel: string;
}) {
  const toggle = (o: string) => onChange(values.includes(o) ? values.filter((v) => v !== o) : [...values, o]);
  return (
    <View style={styles.chips} accessibilityLabel={accessibilityLabel}>
      {options.map((o) => {
        const on = values.includes(o);
        return (
          <Tap
            key={o}
            onPress={() => toggle(o)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
            accessibilityLabel={label ? label(o) : o}
            style={[styles.chip, on && styles.chipOn]}
          >
            {swatch ? <View style={[styles.swatch, { backgroundColor: (COLOUR_HEX as Record<string, string>)[o] ?? "#fff" }]} /> : null}
            <Text style={[styles.chipText, on && styles.chipTextOn]} numberOfLines={1}>
              {label ? label(o) : o}
            </Text>
          </Tap>
        );
      })}
    </View>
  );
}

/** Pick one or none: tapping the chosen chip again clears it. */
function OneChip({ options, value, onChange, label, accessibilityLabel }: {
  options: readonly string[];
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  label?: (v: string) => string;
  accessibilityLabel: string;
}) {
  return (
    <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel}>
      {options.map((o) => {
        const on = value === o;
        return (
          <Tap key={o} onPress={() => onChange(on ? undefined : o)} accessibilityRole="radio" accessibilityState={{ selected: on }} style={[styles.chip, on && styles.chipOn]}>
            <Text style={[styles.chipText, on && styles.chipTextOn]} numberOfLines={1}>
              {label ? label(o) : o}
            </Text>
          </Tap>
        );
      })}
    </View>
  );
}

const Label = ({ text, hint }: { text: string; hint?: string }) => (
  <Text style={styles.label}>
    {text}
    {hint ? <Text style={styles.hint}>  {hint}</Text> : null}
  </Text>
);

// ---------------------------------------------------------------- one effect

/**
 * Colours, burst(s), rising effect, pattern (cakes) and breaks of one
 * effect. With 2 or 3 breaks, each break has its own burst and colours
 * (stored in `breaks`; the effect's own burst and colours then move into
 * break 1).
 */
export function EffectFieldsEditor<T extends EffectFields>({ value, onChange, pattern = true }: { value: T; onChange: (v: T) => void; pattern?: boolean }) {
  const breaks = Array.isArray(value.breaks) && value.breaks.length > 1 ? value.breaks : null;
  const n = breaks ? breaks.length : 1;
  const setBreaks = (k: number) => {
    if (k === n) return;
    if (k === 1) {
      const first = breaks?.[0] ?? {};
      let next = put(value, "breaks", undefined);
      next = put(next, "burst", first.burst);
      next = put(next, "colours", first.colours);
      return onChange(next);
    }
    const list: EffectBreak[] = breaks ? [...breaks] : [put(put({}, "burst", value.burst), "colours", value.colours)];
    while (list.length < k) list.push({});
    let next = put(value, "breaks", list.slice(0, k));
    next = put(next, "burst", undefined);
    next = put(next, "colours", undefined);
    onChange(next);
  };
  const setBreak = (i: number, b: EffectBreak) => onChange(put(value, "breaks", breaks!.map((x, j) => (j === i ? b : x))));
  return (
    <View style={styles.group}>
      <View style={styles.block}>
        <Label text="Breaks" hint="double and triple break shells; cakes: per shot" />
        <Segmented<number> options={[1, 2, 3].slice(0, MAX_BREAKS)} value={n} onChange={setBreaks} label={(k) => (k === 1 ? "1" : k === 2 ? "2 (double)" : "3 (triple)")} accessibilityLabel="Breaks" compact />
      </View>
      {breaks ? (
        breaks.map((b, i) => (
          <View key={i} style={styles.breakBox}>
            <Text style={styles.breakTitle}>Break {i + 1}{i > 0 ? " (a little higher, a beat later)" : ""}</Text>
            <Label text="Burst" hint="several: alternate shot by shot" />
            <MultiChips options={BURST_TYPES} values={burstList(b.burst)} onChange={(v) => setBreak(i, put(b, "burst", burstValue(v)))} label={(o) => BURST_LABEL[o] ?? o} accessibilityLabel={`Break ${i + 1} burst`} />
            <Label text="Colours" />
            <MultiChips options={EFFECT_COLOURS} values={colourList(b.colours)} onChange={(v) => setBreak(i, put(b, "colours", v))} swatch accessibilityLabel={`Break ${i + 1} colours`} />
          </View>
        ))
      ) : (
        <>
          <View style={styles.block}>
            <Label text="Colours" />
            <MultiChips options={EFFECT_COLOURS} values={colourList(value.colours)} onChange={(v) => onChange(put(value, "colours", v))} swatch accessibilityLabel="Colours" />
          </View>
          <View style={styles.block}>
            <Label text="Burst" hint="several: alternate shot by shot" />
            <MultiChips options={BURST_TYPES} values={burstList(value.burst)} onChange={(v) => onChange(put(value, "burst", burstValue(v)))} label={(o) => BURST_LABEL[o] ?? o} accessibilityLabel="Burst" />
          </View>
        </>
      )}
      <View style={styles.block}>
        <Label text="Rising effect" />
        <OneChip options={RISING_EFFECTS} value={typeof value.rising === "string" ? value.rising : undefined} onChange={(v) => onChange(put(value, "rising", v))} accessibilityLabel="Rising effect" />
      </View>
      {pattern ? (
        <View style={styles.block}>
          <Label text="Pattern" hint="cakes" />
          <OneChip options={PATTERNS} value={typeof value.pattern === "string" ? value.pattern.toLowerCase() : undefined} onChange={(v) => onChange(put(value, "pattern", v))} label={(o) => PATTERN_LABEL[o] ?? o} accessibilityLabel="Pattern" />
        </View>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- lists

function ListCard({ title, index, count, onMove, onRemove, children }: { title: string; index: number; count: number; onMove: (dir: -1 | 1) => void; onRemove: () => void; children: React.ReactNode }) {
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Text style={styles.cardTitle} numberOfLines={1}>
          {title}
        </Text>
        <IconButton icon="arrow-up" onPress={() => onMove(-1)} disabled={index === 0} accessibilityLabel={`Move ${title} up`} />
        <IconButton icon="arrow-down" onPress={() => onMove(1)} disabled={index === count - 1} accessibilityLabel={`Move ${title} down`} />
        <IconButton icon="trash-outline" onPress={onRemove} disabled={count === 1} accessibilityLabel={`Remove ${title}`} />
      </View>
      {children}
    </View>
  );
}

function moved<T>(list: T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

const wholeError = (t: string) => (t.trim() && !/^\d+$/.test(t.trim()) ? "A whole number, 1 or more." : t.trim() && Number(t) < 1 ? "A whole number, 1 or more." : null);

export function SegmentsEditor({
  segments,
  onChange,
  itemShots,
  compound = false,
  compoundByName = false,
  onCompound,
}: {
  segments: StockSegment[];
  onChange: (s: StockSegment[]) => void;
  itemShots: number | undefined;
  /** The item's `compound` flag. */
  compound?: boolean;
  /** "Compound" is in the item's name (that alone makes it one). */
  compoundByName?: boolean;
  onCompound?: (c: boolean) => void;
}) {
  const sum = segments.reduce((a, g) => a + (typeof g.shots === "number" ? g.shots : 0), 0);
  const all = segments.every((g) => typeof g.shots === "number");
  const isComp = compound || compoundByName;
  const word = isComp ? "Cake" : "Section";
  return (
    <View style={styles.group}>
      <Text style={styles.hint}>
        Sections fire in this order from one cue: the effect sections of one cake, or the cakes of a compound. Shots is the total across them. Each section may alternate several
        bursts. The preview splits the duration by shot count.
      </Text>
      {onCompound ? (
        <Tap
          onPress={() => !compoundByName && onCompound(!compound)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: isComp, disabled: compoundByName }}
          accessibilityLabel="Compound: separate cakes chained together"
          style={styles.checkRow}
        >
          <Ionicons name={isComp ? "checkbox" : "square-outline"} size={22} color={isComp ? COLORS.accent : COLORS.text3} />
          <Text style={[styles.hint, { flex: 1 }]}>
            {compoundByName
              ? "A compound (the name says so): 2 or 3 cakes chained together. How many counts whole compounds; \"Case of 3\" in a name means its 3 cakes."
              : "Compound: 2 or 3 separate cakes chained together. How many counts whole compounds."}
          </Text>
        </Tap>
      ) : null}
      {segments.map((g, i) => (
        <ListCard key={i} title={`${word} ${i + 1}${g.name ? `: ${g.name}` : ""}`} index={i} count={segments.length} onMove={(d) => onChange(moved(segments, i, d))} onRemove={() => onChange(segments.filter((_, j) => j !== i))}>
          <View style={styles.row}>
            <Field label="Name (optional)" value={typeof g.name === "string" ? g.name : ""} format={(v) => v} parse={raw} onCommit={(v) => onChange(segments.map((x, j) => (j === i ? put(x, "name", v.trim() || undefined) : x)))} error={textProblem(typeof g.name === "string" ? g.name : "")} placeholder="e.g. gold willow" style={styles.cellWide} />
            <Field
              label="Shots"
              value={typeof g.shots === "number" ? String(g.shots) : ""}
              format={(v) => v}
              parse={(t) => (wholeError(t) ? { ok: false, error: wholeError(t)! } : { ok: true, value: t.trim() })}
              onCommit={(v) => onChange(segments.map((x, j) => (j === i ? put(x, "shots", v ? Number(v) : undefined) : x)))}
              placeholder="20"
              keyboardType="number-pad"
              style={styles.cellNarrow}
            />
          </View>
          <EffectFieldsEditor value={g} onChange={(v) => onChange(segments.map((x, j) => (j === i ? v : x)))} />
        </ListCard>
      ))}
      <Button label={isComp ? "Add cake" : "Add section"} icon="add" size="sm" variant="plain" onPress={() => onChange([...segments, {}])} style={styles.add} />
      {all && itemShots !== undefined && sum !== itemShots ? <Text style={styles.warn}>The {isComp ? "cakes" : "sections"} add up to {sum} shots; the item says {itemShots}.</Text> : null}
    </View>
  );
}

export function VariantsEditor({ variants, onChange }: { variants: StockVariant[]; onChange: (v: StockVariant[]) => void }) {
  const names = variants.map((v) => (v.name ?? "").trim().toLowerCase());
  return (
    <View style={styles.group}>
      <Text style={styles.hint}>Different shells in one pack. Each cue picks the one loaded on it (Cues tab); with none picked, the preview uses the first.</Text>
      {variants.map((v, i) => {
        const name = typeof v.name === "string" ? v.name : "";
        const dup = name.trim() && names.indexOf(name.trim().toLowerCase()) !== i;
        return (
          <ListCard key={i} title={name || `Shell ${i + 1}`} index={i} count={variants.length} onMove={(d) => onChange(moved(variants, i, d))} onRemove={() => onChange(variants.filter((_, j) => j !== i))}>
            <Field
              label="Name"
              value={name}
              format={(x) => x}
              parse={raw}
              onCommit={(x) => onChange(variants.map((y, j) => (j === i ? { ...y, name: x } : y)))}
              error={!name.trim() ? "Needs a name." : dup ? "Another shell has this name." : textProblem(name)}
              placeholder="e.g. Red peony to gold"
            />
            <EffectFieldsEditor value={v} onChange={(x) => onChange(variants.map((y, j) => (j === i ? x : y)))} pattern={false} />
          </ListCard>
        );
      })}
      <Button label="Add shell" icon="add" size="sm" variant="plain" onPress={() => onChange([...variants, { name: `Shell ${variants.length + 1}` }])} style={styles.add} />
    </View>
  );
}

/** Problems that block saving (a variant without a name or with a name used twice, a bad name or shot count). */
export function effectProblems(o: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (Array.isArray(o.variants)) {
    const seen = new Set<string>();
    for (const v of o.variants as StockVariant[]) {
      const n = typeof v.name === "string" ? v.name.trim() : "";
      if (!n) out.push("A shell in the assortment has no name.");
      else if (seen.has(n.toLowerCase())) out.push(`Two shells are called "${n}".`);
      else if (textProblem(n)) out.push(textProblem(n)!);
      seen.add(n.toLowerCase());
    }
  }
  if (Array.isArray(o.segments)) for (const g of o.segments as StockSegment[]) if (typeof g.name === "string" && textProblem(g.name)) out.push(textProblem(g.name)!);
  return out;
}

export function ExpandHeader({ open, onToggle, title, summary }: { open: boolean; onToggle: () => void; title: string; summary: string }) {
  return (
    <Tap onPress={onToggle} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${title}, ${open ? "open" : "closed"}`} style={styles.expand}>
      <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={18} color={COLORS.text2} />
      <Text style={styles.expandTitle}>{title}</Text>
      <Text style={styles.expandSummary} numberOfLines={1}>
        {summary}
      </Text>
    </Tap>
  );
}

export const EFFECT_MODE_SEGMENTED = { options: EFFECT_MODES, label: (m: EffectMode) => MODE_LABEL[m] };

const styles = StyleSheet.create({
  checkRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 44 },
  group: { gap: SPACE.md },
  block: { gap: SPACE.xs },
  row: { flexDirection: "row", gap: SPACE.md, flexWrap: "wrap" },
  cellWide: { flexGrow: 3, flexBasis: 160, minWidth: 0 },
  cellNarrow: { flexGrow: 1, flexBasis: 80, minWidth: 0 },
  label: { ...TYPE.caption, color: COLORS.text2 },
  hint: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  warn: { ...TYPE.callout, color: COLORS.warningText },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs },
  chip: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: "transparent",
  },
  chipOn: { backgroundColor: COLORS.surface3, borderColor: COLORS.accent },
  chipText: { ...TYPE.callout, color: COLORS.text2 },
  chipTextOn: { color: COLORS.text, fontWeight: "700" },
  swatch: { width: 12, height: 12, borderRadius: 6, borderWidth: 1, borderColor: "rgba(0,0,0,0.4)" },
  breakBox: { gap: SPACE.xs, padding: SPACE.sm, borderRadius: RADIUS.sm, borderWidth: 1, borderColor: COLORS.hairline },
  breakTitle: { ...TYPE.headline, color: COLORS.text },
  card: { gap: SPACE.sm, padding: SPACE.sm, borderRadius: RADIUS.md, backgroundColor: COLORS.surface1, borderWidth: 1, borderColor: COLORS.hairline },
  cardHead: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
  cardTitle: { ...TYPE.headline, color: COLORS.text, flex: 1, minWidth: 0 },
  add: { alignSelf: "flex-start" },
  expand: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 44 },
  expandTitle: { ...TYPE.headline, color: COLORS.text },
  expandSummary: { ...TYPE.caption, color: COLORS.text3, flex: 1, minWidth: 0, fontWeight: "400" },
});
