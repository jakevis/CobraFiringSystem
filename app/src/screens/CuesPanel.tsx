/**
 * The cue inventory: the planned modules (one per physical module; a 36M
 * covers two channels, bank A and bank B), and per channel the 18 cues with the
 * firework on each (name, optional duration and notes). Works with the
 * remote off; the modules the bridge sees now can be added in one tap.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { ModuleIcon } from "../components/icons";
import { asOptInt, ChipGrid, Field, raw, Sheet } from "../components/LibraryBits";
import { Button, ConfirmButton, EmptyState, IconButton, Section, SectionBlock, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useCueShow } from "../hooks/useCueShow";
import { ShowPicker } from "../components/ShowPicker";
import { useUnits } from "../hooks/useUnits";
import { channelInfos, plannedFromLive } from "../library/channels";
import { lengthText, lengthValue, parseLength, unitLabel } from "../lib/units";
import { textProblem } from "../library/checks";
import {
  cueName,
  cuePosition,
  cueQty,
  CUES_PER_CHANNEL,
  FiringPosition,
  InventoryItem,
  inventoryAt,
  MODULE_TYPES,
  moduleAt,
  moduleChannels,
  moduleOverlaps,
  movePosition,
  newId,
  pickVariant,
  positionById,
  positionUses,
  plannedModules,
  PlannedModule,
  removeInventoryItem,
  removeModule,
  removePosition,
  setInventoryItem,
  setModule,
  setCueQty,
  setPosition,
  stockById,
  isArchived,
  leftText,
  stockUsageByShow,
  stockVariants,
} from "../library/model";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";
import { stockDetails } from "./StockPanel";

/** Pick the firework for a cue from stock: search, each with how many are left (after every show's cues). */
function StockPick({
  stockId,
  ownId,
  ownQty,
  qty,
  onPick,
  onClear,
}: {
  stockId: string | null;
  /** The stock item and piece count this cue has saved now (counted in `left` already, with every other show's cues). */
  ownId: string | null;
  ownQty: number;
  /** Pieces this cue will carry once saved. */
  qty: number;
  onPick: (id: string) => void;
  onClear: () => void;
}) {
  const { view: lib, show } = useCueShow();
  // the view holds every show: left counts the pieces on cues in all of them
  const uses = stockUsageByShow(lib);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(stockId === null);
  if (!uses.length) return <Text style={styles.hint}>Fireworks listed under Stock can be picked here, with how many are left.</Text>;
  const chosen = uses.find((u) => u.item.id === stockId) ?? null;
  // Left once this cue is saved: the cue counts its pieces against what it carries.
  // An archived show claims no stock: its cues do not change what is left.
  const claims = !isArchived(show);
  const leftAfter = (id: string, left: number) => (claims ? left + (id === ownId ? ownQty : 0) - qty : left);
  const otherShows = (u: (typeof uses)[number]) => u.shows.filter((x) => x.show.id !== show?.id);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = uses.filter((u) => {
    const hay = [u.item.name, u.item.category, u.item.sku, u.item.supplier].filter((x) => typeof x === "string").join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  return (
    <View style={{ gap: SPACE.xs }}>
      {chosen || !open ? <Text style={styles.label}>From stock</Text> : null}
      {chosen ? (
        <View style={styles.chosen}>
          <Ionicons name="cube-outline" size={18} color={COLORS.text2} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.cueName} numberOfLines={1}>
              {chosen.item.name}
            </Text>
            <Text style={[styles.meta, leftAfter(chosen.item.id, chosen.left) < 0 && { color: COLORS.armedText }]}>
              {leftText({ left: leftAfter(chosen.item.id, chosen.left) })}
              {claims ? " after this cue" : " (archived show: not counted)"} · {chosen.units} owned
              {chosen.fired ? `, ${chosen.fired} fired` : ""}
              {otherShows(chosen).length ? ` · also in ${otherShows(chosen).map((x) => `${x.show.name}: ${x.used}`).join(", ")}` : ""}
            </Text>
          </View>
          <Button label="Not from stock" size="sm" variant="plain" onPress={onClear} />
        </View>
      ) : stockId ? (
        <Text style={styles.warn}>Linked to a stock item that is no longer in stock.</Text>
      ) : null}
      {!open ? (
        <Button label={chosen ? "Pick another" : "Pick from stock"} icon="search" size="sm" variant="plain" onPress={() => setOpen(true)} style={{ alignSelf: "flex-start" }} />
      ) : (
        <>
          <Field label="From stock: search" value={q} format={(v) => v} parse={raw} onCommit={setQ} placeholder="name, category, code" />
          <View style={styles.pickList}>
            {hits.slice(0, 30).map((u) => {
              const after = leftAfter(u.item.id, u.left);
              const active = u.item.id === stockId;
              return (
                <Tap
                  key={u.item.id}
                  onPress={() => {
                    onPick(u.item.id);
                    setOpen(false);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`${u.item.name}, ${leftText(u)}`}
                  style={[styles.pickRow, active && styles.chChipActive]}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.cueName} numberOfLines={1}>
                      {u.item.name}
                    </Text>
                    {stockDetails(u.item) || u.item.category ? (
                      <Text style={styles.meta} numberOfLines={1}>
                        {[u.item.category, stockDetails(u.item)].filter(Boolean).join(" · ")}
                      </Text>
                    ) : null}
                  </View>
                  <Text style={[styles.pickLeft, after < 0 ? { color: COLORS.armedText } : u.left <= 0 ? { color: COLORS.text3 } : null]}>{leftText(u)}</Text>
                </Tap>
              );
            })}
            {hits.length === 0 ? <Text style={styles.hint}>Nothing in stock matches.</Text> : null}
            {hits.length > 30 ? <Text style={styles.hint}>{hits.length - 30} more: search to narrow down.</Text> : null}
          </View>
        </>
      )}
    </View>
  );
}

function ItemSheet({ channel, cue, onClose }: { channel: number; cue: number; onClose: () => void }) {
  const { view: lib, mutateView: mutate } = useCueShow();
  const existing = inventoryAt(lib, channel, cue);
  const [name, setName] = useState(existing?.name ?? "");
  const [durText, setDurText] = useState(existing?.duration_s !== undefined ? String(existing.duration_s) : "");
  const durOk = durText.trim() === "" || /^\d+(\.\d+)?$/.test(durText.trim());
  const duration = durText.trim() && durOk ? Number(durText.trim()) : undefined;
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [stockId, setStockId] = useState<string | null>(typeof existing?.stock_id === "string" ? existing.stock_id : null);
  const [posId, setPosId] = useState<string | null>(typeof existing?.position_id === "string" ? existing.position_id : null);
  const [variant, setVariant] = useState<string | null>(typeof existing?.variant === "string" ? existing.variant : null);
  const [qty, setQty] = useState(existing ? cueQty(existing) : 1);
  const units = useUnits();
  const positions = lib.positions ?? [];
  const modPos = positionById(lib, moduleAt(lib, channel)?.module.position_id);
  const stockItem = stockById(lib, stockId ?? undefined);
  const variants = stockVariants(stockItem);
  const guessed = variants.length && !variant ? pickVariant(stockItem, { name, notes }) : null;
  const pick = (id: string) => {
    const s = (lib.stock ?? []).find((x) => x.id === id);
    if (!s) return;
    setStockId(id);
    setName(s.name);
    if (id !== stockId) setVariant(null);
    // The duration belongs to the firework: the stock's, or none (the old one was for another firework).
    setDurText(typeof s.duration_s === "number" ? String(s.duration_s) : "");
  };
  // The piece count belongs to a stock item (shown too for a cue imported with one and no stock link).
  const showQty = stockId !== null || qty > 1;
  const ok = name.trim() !== "" && !textProblem(name) && !textProblem(notes) && durOk;
  const save = () => {
    const item: InventoryItem = { ...(existing ?? { id: newId("cue") }), channel, cue, name: name.trim() } as InventoryItem;
    if (stockId) item.stock_id = stockId;
    else delete item.stock_id;
    if (duration !== undefined) item.duration_s = duration;
    else delete item.duration_s;
    if (notes.trim()) item.notes = notes.trim();
    else delete item.notes;
    if (posId) item.position_id = posId;
    else delete item.position_id;
    if (variant && variants.some((v) => v.name === variant)) item.variant = variant;
    else delete item.variant;
    mutate([], (l) => setInventoryItem(l, setCueQty(item, showQty ? qty : 1)));
    onClose();
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title={`Channel ${channel} · cue ${cue}`}
      footer={
        <View style={styles.footRow}>
          {existing ? (
            <ConfirmButton
              label="Clear cue"
              confirmLabel="Tap to clear"
              icon="trash-outline"
              onConfirm={() => {
                mutate([], (l) => removeInventoryItem(l, existing.id));
                onClose();
              }}
            />
          ) : null}
          <View style={{ flex: 1 }} />
          <Button label="Cancel" variant="plain" onPress={onClose} />
          <Button label="Save" icon="checkmark" variant="filled" onPress={save} disabled={!ok} />
        </View>
      }
    >
      <StockPick
        stockId={stockId}
        ownId={typeof existing?.stock_id === "string" ? existing.stock_id : null}
        ownQty={existing ? cueQty(existing) : 1}
        qty={showQty ? qty : 1}
        onPick={pick}
        onClear={() => {
          setStockId(null);
          setQty(1);
        }}
      />
      {showQty ? (
        <View style={styles.qtyRow}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.label}>How many on this cue</Text>
            <Text style={styles.hint}>Pieces fired together, e.g. 4 shells on one cue.</Text>
          </View>
          <IconButton icon="remove" accessibilityLabel="One fewer" disabled={qty <= 1} onPress={() => setQty((n) => Math.max(1, n - 1))} />
          <Text style={styles.qtyNum} accessibilityLabel={`${qty} on this cue`}>
            {qty}
          </Text>
          <IconButton icon="add" accessibilityLabel="One more" disabled={qty >= 99} onPress={() => setQty((n) => Math.min(99, n + 1))} />
        </View>
      ) : null}
      <Field label="Firework" value={name} format={(v) => v} parse={raw} onCommit={setName} error={name.trim() ? textProblem(name) : null} placeholder="e.g. Red peony 3 in" autoFocus={!existing && !(lib.stock ?? []).length} />
      <Field
        label="Duration in seconds (optional)"
        value={durText}
        format={(v) => v}
        parse={raw}
        onCommit={setDurText}
        error={durOk ? null : "A number of seconds, e.g. 3.5."}
        placeholder="3.5"
        keyboardType="decimal-pad"
      />
      {variants.length ? (
        <View style={{ gap: SPACE.xs }}>
          <Text style={styles.label}>Which shell of the assortment</Text>
          <ChipGrid options={variants.map((v) => v.name)} value={variant} onChange={(v) => setVariant(v === variant ? null : v)} accessibilityLabel="Shell variant" />
          <Text style={styles.hint}>
            {variant ? "Tap it again to unset." : guessed && !guessed.assumed ? `Not picked: "${guessed.variant.name}" (named in the cue's name or notes).` : "Not picked: the preview deals the variants out in turn, one per shell."}
          </Text>
        </View>
      ) : null}
      <Field label="Notes (optional)" value={notes} format={(v) => v} parse={raw} onCommit={setNotes} error={textProblem(notes)} placeholder="Where it sits, angle, supplier" />
      {positions.length ? (
        <View style={{ gap: SPACE.xs }}>
          <Text style={styles.label}>Firing position</Text>
          <ChipGrid
            options={["", ...positions.map((p) => p.id)]}
            value={posId ?? ""}
            onChange={(v) => setPosId(v || null)}
            label={(id) => (id ? (positions.find((p) => p.id === id)?.name ?? id) : modPos ? `Module's (${modPos.name})` : "Module's (none)")}
            accessibilityLabel="Firing position for this cue"
          />
          <Text style={styles.hint}>
            {posId
              ? `This cue only, e.g. on a cable or breakout: fires from ${positions.find((p) => p.id === posId)?.name ?? "?"} (${lengthText(positions.find((p) => p.id === posId)?.x_m ?? 0, units)}).`
              : "Fires from its module's position. Pick another for a cue on a cable or breakout."}
          </Text>
        </View>
      ) : null}
    </Sheet>
  );
}

/** "12 m" or "12 m · 3 m back". */
function placeText(p: FiringPosition, units: ReturnType<typeof useUnits>): string {
  return [lengthText(p.x_m, units), typeof p.depth_m === "number" ? `${lengthText(p.depth_m, units)} back` : null].filter(Boolean).join(" · ");
}

function PositionSheet({ existing, onClose }: { existing: FiringPosition | null; onClose: () => void }) {
  const { view: lib, mutateView: mutate } = useCueShow();
  const units = useUnits();
  const [name, setName] = useState(existing?.name ?? "");
  const [xText, setXText] = useState(existing ? lengthValue(existing.x_m, units) : "");
  const [dText, setDText] = useState(existing && typeof existing.depth_m === "number" ? lengthValue(existing.depth_m, units) : "");
  const x = parseLength(xText, units);
  const d = parseLength(dText, units);
  const taken = (lib.positions ?? []).some((p) => p.id !== existing?.id && p.name.trim().toLowerCase() === name.trim().toLowerCase());
  const ok = name.trim() !== "" && !textProblem(name) && !taken && x.ok && x.value !== undefined && d.ok;
  const uses = existing ? positionUses(lib, existing.id) : { modules: [], cues: [] };
  const useCount = uses.modules.length + uses.cues.length;
  // keep the stored metres when the shown (rounded) number was not changed
  const metres = (text: string, parsed: number | undefined, old: number | undefined) => (old !== undefined && lengthValue(old, units) === text.trim() ? old : parsed);
  const save = () => {
    if (!ok) return;
    const p: FiringPosition = { ...(existing ?? { id: newId("pos") }), name: name.trim(), x_m: metres(xText, x.ok ? x.value : undefined, existing?.x_m) ?? 0 } as FiringPosition;
    const depth = metres(dText, d.ok ? d.value : undefined, existing?.depth_m);
    if (depth !== undefined) p.depth_m = depth;
    else delete p.depth_m;
    mutate([], (l) => setPosition(l, p));
    onClose();
  };
  const remove = () => {
    if (!existing) return;
    mutate([], (l) => removePosition(l, existing.id).lib);
    onClose();
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title={existing ? "Edit position" : "New firing position"}
      footer={
        <View style={styles.footRow}>
          {existing ? <ConfirmButton label="Delete" confirmLabel={useCount ? `Tap: clear ${useCount} use${useCount === 1 ? "" : "s"}` : "Tap to delete"} icon="trash-outline" onConfirm={remove} /> : null}
          <View style={{ flex: 1 }} />
          <Button label="Cancel" variant="plain" onPress={onClose} />
          <Button label="Save" icon="checkmark" variant="filled" onPress={save} disabled={!ok} />
        </View>
      }
    >
      <Field label="Name" value={name} format={(v) => v} parse={raw} onCommit={setName} error={taken ? "Another position has this name." : name.trim() ? textProblem(name) : null} placeholder="e.g. Left rack" autoFocus={!existing} />
      <View style={styles.posRow}>
        <Field
          label={`Along the front, ${unitLabel(units)}`}
          value={xText}
          format={(v) => v}
          parse={raw}
          onCommit={setXText}
          error={x.ok ? (xText.trim() ? null : null) : x.error}
          placeholder={units === "ft" ? "e.g. 40" : "e.g. 12"}
          keyboardType="numbers-and-punctuation"
          hint="From the left; any zero point, only the gaps matter."
          style={styles.posCell}
        />
        <Field
          label={`Depth, ${unitLabel(units)}`}
          value={dText}
          format={(v) => v}
          parse={raw}
          onCommit={setDText}
          error={d.ok ? null : d.error}
          placeholder="optional"
          hint="How far back from the front. Optional."
          keyboardType="numbers-and-punctuation"
          style={styles.posCell}
        />
      </View>
      {existing && useCount ? (
        <Text style={styles.warn}>
          Used by{" "}
          {[
            uses.modules.length ? `${uses.modules.length === 1 ? "the module" : `${uses.modules.length} modules`} on ${uses.modules.map((m) => `Ch ${channelSpan(m)}`).join(", ")}` : null,
            uses.cues.length ? `${uses.cues.length === 1 ? "cue" : `${uses.cues.length} cues`} ${uses.cues.map((c) => `${c.channel}/${c.cue}`).join(", ")}` : null,
          ]
            .filter(Boolean)
            .join(" and ")}
          . Deleting it leaves {useCount === 1 ? "that" : "those"} without this position (cues then fire from their module&apos;s position, if it has one).
        </Text>
      ) : null}
    </Sheet>
  );
}

function PositionsSection({ onEdit }: { onEdit: (p: FiringPosition | null) => void }) {
  const { view: lib, mutateView: mutate } = useCueShow();
  const units = useUnits();
  const positions = lib.positions ?? [];
  return (
    <Section
      title={`Firing positions · ${positions.length}`}
      right={<Button label="Add" icon="add" size="sm" variant="plain" onPress={() => onEdit(null)} accessibilityLabel="Add a firing position" />}
      footer="Where things stand along the front. Each module sits at one; a cue can fire from another (a cable or breakout). The preview launches from these places."
    >
      {positions.length === 0 ? (
        <EmptyState compact icon="location-outline" title="No positions" message="Without positions the preview spreads the cues evenly across." />
      ) : null}
      {positions.map((p, i) => {
        const u = positionUses(lib, p.id);
        return (
          <View key={p.id} style={styles.modRow}>
            <Tap onPress={() => onEdit(p)} accessibilityRole="button" accessibilityLabel={`${p.name}, ${placeText(p, units)}, edit`} style={styles.posMain} pressedStyle={{ opacity: 0.6 }}>
              <Text style={styles.modName} numberOfLines={1}>
                {p.name}
              </Text>
              <Text style={styles.meta} numberOfLines={1}>
                {placeText(p, units)}
                {u.modules.length ? ` · ${u.modules.length} module${u.modules.length === 1 ? "" : "s"}` : ""}
                {u.cues.length ? ` · ${u.cues.length} cue${u.cues.length === 1 ? "" : "s"} moved here` : ""}
              </Text>
            </Tap>
            <IconButton icon="arrow-up" onPress={() => mutate([], (l) => movePosition(l, p.id, -1))} disabled={i === 0} accessibilityLabel={`Move ${p.name} up`} />
            <IconButton icon="arrow-down" onPress={() => mutate([], (l) => movePosition(l, p.id, 1))} disabled={i === positions.length - 1} accessibilityLabel={`Move ${p.name} down`} />
          </View>
        );
      })}
    </Section>
  );
}

/** "0" for an 18M, "0-1" for a 36M. */
function channelSpan(m: PlannedModule): string {
  return moduleChannels(m).join("-");
}

function moduleTitle(m: PlannedModule): string {
  return [m.type, m.name].filter(Boolean).join(" ");
}

function ModuleSheet({ existing, onClose }: { existing: PlannedModule | null; onClose: () => void }) {
  const { view: lib, mutateView: mutate } = useCueShow();
  const [type, setType] = useState<string>(existing?.type ?? "18M");
  const [chText, setChText] = useState(existing ? String(existing.channel) : "");
  const chOk = /^\d+$/.test(chText.trim()) && Number(chText) <= 199;
  const channel = chOk ? Number(chText.trim()) : undefined;
  const [name, setName] = useState(typeof existing?.name === "string" ? existing.name : "");
  const [posId, setPosId] = useState<string | null>(typeof existing?.position_id === "string" ? existing.position_id : null);
  const positions = lib.positions ?? [];
  const units = useUnits();
  const entry: PlannedModule | null = channel === undefined ? null : { channel, type };
  const pastEnd = entry !== null && moduleChannels(entry).some((c) => c > 199);
  // editing: the module itself is not an overlap
  const overlaps = entry ? moduleOverlaps(lib, entry).filter((o) => !existing || o.channel !== existing.channel) : [];
  const ok = entry !== null && !pastEnd && overlaps.length === 0 && !textProblem(name);
  const chError = chText.trim() && !chOk ? "A channel 0-199." : pastEnd ? "Bank B would be past channel 199." : null;
  const save = () => {
    if (!ok || !entry) return;
    const m: PlannedModule = { ...(existing ?? {}), ...entry };
    if (name.trim()) m.name = name.trim();
    else delete m.name;
    if (posId) m.position_id = posId;
    else delete m.position_id;
    mutate([], (l) => setModule(existing && existing.channel !== m.channel ? removeModule(l, existing.channel) : l, m));
    onClose();
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title={existing ? `Module on channel ${channelSpan(existing)}` : "Plan a module"}
      footer={
        <View style={styles.footRow}>
          <View style={{ flex: 1 }} />
          <Button label="Cancel" variant="plain" onPress={onClose} />
          <Button label={existing ? "Save" : "Add"} icon={existing ? "checkmark" : "add"} variant="filled" onPress={save} disabled={!ok} />
        </View>
      }
    >
      <View style={{ gap: SPACE.xs }}>
        <Text style={styles.label}>Type</Text>
        <ChipGrid options={MODULE_TYPES} value={type} onChange={setType} accessibilityLabel="Module type" />
      </View>
      <Field
        label={type === "36M" ? "Channel of bank A" : "Channel"}
        value={chText}
        format={(v) => v}
        parse={raw}
        onCommit={setChText}
        error={chError}
        placeholder="0-199"
        keyboardType="number-pad"
        hint={type === "36M" ? "A 36M has two banks of 18 cues: bank A on this channel, bank B on the next." : "18 cues on this channel."}
      />
      <Field label="Name (optional)" value={name} format={(v) => v} parse={raw} onCommit={setName} error={textProblem(name)} placeholder="e.g. Rack 1" />
      {positions.length ? (
        <View style={{ gap: SPACE.xs }}>
          <Text style={styles.label}>Firing position</Text>
          <ChipGrid
            options={["", ...positions.map((p) => p.id)]}
            value={posId ?? ""}
            onChange={(v) => setPosId(v || null)}
            label={(id) => (id ? `${positions.find((p) => p.id === id)?.name ?? id} (${lengthText(positions.find((p) => p.id === id)?.x_m ?? 0, units)})` : "None")}
            accessibilityLabel="Firing position of the module"
          />
          <Text style={styles.hint}>Its cues fire from here, unless a cue is moved to another position.</Text>
        </View>
      ) : (
        <Text style={styles.hint}>Add firing positions (above) to say where this module stands.</Text>
      )}
      {overlaps.length ? (
        <Text style={styles.warn}>
          {overlaps.map((o) => `The ${moduleTitle(o)} already uses channel${moduleChannels(o).length > 1 ? "s" : ""} ${channelSpan(o)}`).join(". ")}. Remove {overlaps.length > 1 ? "them" : "it"} first, or pick another channel.
        </Text>
      ) : null}
    </Sheet>
  );
}

export default function CuesPanel() {
  const cs = useCueShow();
  const { view: lib, mutateView: mutate } = cs;
  const { state } = useBridge();
  const infos = channelInfos(lib, state.status);
  const [sel, setSel] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ channel: number; cue: number } | null>(null);
  const [addingModule, setAddingModule] = useState<{ m: PlannedModule | null } | null>(null);
  const [editingPos, setEditingPos] = useState<{ p: FiringPosition | null } | null>(null);
  const units = useUnits();
  const [otherCh, setOtherCh] = useState<number | undefined>(undefined);
  const channel = sel !== null && (infos.some((i) => i.channel === sel) || sel === otherCh) ? sel : (infos[0]?.channel ?? null);
  const fromLive = plannedFromLive(lib, state.status);
  const planned = plannedModules(lib);

  const addLive = () =>
    mutate(
      [],
      (l) => fromLive.reduce((acc, m) => setModule(acc, m), l),
    );

  return (
    <>
      <SectionBlock>
        <ShowPicker cs={cs} what="cue map and firing positions" />
      </SectionBlock>
      {cs.show ? <PositionsSection onEdit={(p) => setEditingPos({ p })} /> : null}
      <Section
        title={`Planned modules · ${planned.length}`}
        right={<Button label="Add" icon="add" size="sm" variant="plain" onPress={() => setAddingModule({ m: null })} accessibilityLabel="Plan a module" />}
        footer={`Planned modules list their channels when you pick cues, even with the remote off. They are shared by every show; where each stands${cs.show && cs.shows.length > 1 ? ` (shown here for ${cs.show.name})` : ""} belongs to the show.`}
      >
        {fromLive.length ? (
          <SectionBlock>
            <Button
              label={`Add the ${fromLive.length} live module${fromLive.length > 1 ? "s" : ""}`}
              icon="download-outline"
              onPress={addLive}
            />
          </SectionBlock>
        ) : null}
        {planned.length === 0 && !fromLive.length ? (
          <EmptyState compact icon={ModuleIcon} title="No modules planned" message="Plan the modules you will use: type and channel." />
        ) : null}
        {planned.map((m) => {
          const chs = moduleChannels(m);
          const live = state.status?.modules.some((x) => x.channel !== null && chs.includes(x.channel) && !x.stale);
          const pos = positionById(lib, m.position_id);
          return (
            <View key={m.channel} style={styles.modRow}>
              <Tap onPress={() => setAddingModule({ m })} accessibilityRole="button" accessibilityLabel={`Module on channel ${channelSpan(m)}, ${m.type}${pos ? `, at ${pos.name}` : ""}, edit`} style={styles.posMain} pressedStyle={{ opacity: 0.6 }}>
                <View style={styles.modLine}>
                  <Text style={styles.ch}>Ch {channelSpan(m)}</Text>
                  <Text style={styles.modName} numberOfLines={1}>
                    {m.type}
                    {m.name ? ` · ${m.name}` : ""}
                  </Text>
                </View>
                {pos ? (
                  <Text style={styles.meta} numberOfLines={1}>
                    <Ionicons name="location-outline" size={12} color={COLORS.text3} /> {pos.name} · {lengthText(pos.x_m, units)}
                  </Text>
                ) : (lib.positions ?? []).length ? (
                  <Text style={styles.meta}>No position</Text>
                ) : null}
              </Tap>
              {live ? <Text style={styles.live}>● live</Text> : null}
              <ConfirmButton
                label="Remove"
                confirmLabel="Tap to remove"
                onConfirm={() => mutate([], (l) => removeModule(l, m.channel))}
              />
            </View>
          );
        })}
      </Section>

      {cs.show ? <Section title={`Cues by channel · ${cs.show.name}`}>
        <SectionBlock>
          <View style={styles.chips}>
            {infos.map((i) => (
              <Tap
                key={i.channel}
                onPress={() => setSel(i.channel)}
                accessibilityRole="radio"
                accessibilityState={{ selected: i.channel === channel }}
                style={[styles.chChip, i.channel === channel && styles.chChipActive]}
              >
                <Text style={[styles.chChipText, i.channel === channel && { color: COLORS.text }]}>Ch {i.channel}</Text>
                <Text style={styles.chChipSub} numberOfLines={1}>
                  {lib.inventory.filter((x) => x.channel === i.channel).length}/18 · {i.label}
                </Text>
              </Tap>
            ))}
          </View>
          <View style={styles.otherRow}>
            <Field
              label="Another channel"
              value={otherCh}
              format={(v) => (v === undefined ? "" : String(v))}
              parse={asOptInt(0, 199)}
              onCommit={setOtherCh}
              placeholder="0-199"
              keyboardType="number-pad"
              style={{ flex: 1 }}
            />
            <Button label="Open" onPress={() => otherCh !== undefined && setSel(otherCh)} disabled={otherCh === undefined} style={{ marginTop: 20 }} />
          </View>
        </SectionBlock>
        {channel === null ? (
          <EmptyState compact icon="list-outline" title="No channels yet" message="Plan a module, or open a channel by number." />
        ) : (
          Array.from({ length: CUES_PER_CHANNEL }, (_, k) => k + 1).map((n) => {
            const item = inventoryAt(lib, channel, n);
            return (
              <Tap
                key={`${channel}-${n}`}
                onPress={() => setEditing({ channel, cue: n })}
                accessibilityRole="button"
                accessibilityLabel={`Cue ${n}: ${item ? cueName(item) : "empty"}`}
                style={styles.cueRow}
                pressedStyle={{ opacity: 0.6 }}
              >
                <Text style={styles.cueNum}>{n}</Text>
                <View style={styles.cueText}>
                  <Text style={[styles.cueName, !item && styles.empty]} numberOfLines={1}>
                    {item ? cueName(item) : "empty"}
                    {item?.duration_s !== undefined ? <Text style={styles.meta}>  {item.duration_s} s</Text> : null}
                  </Text>
                  {item?.notes ? (
                    <Text style={styles.meta} numberOfLines={1}>
                      {item.notes}
                    </Text>
                  ) : null}
                </View>
                {item?.position_id && cuePosition(lib, channel, n)?.from === "cue" ? (
                  <Text style={styles.moved} numberOfLines={1}>
                    <Ionicons name="location-outline" size={12} color={COLORS.accent} /> {cuePosition(lib, channel, n)?.position.name}
                  </Text>
                ) : null}
                {item?.stock_id ? <Ionicons name="cube-outline" size={16} color={COLORS.text3} accessibilityLabel="From stock" /> : null}
                {item?.wired ? <Ionicons name="checkmark-circle" size={18} color={COLORS.continuityText} accessibilityLabel="Wired" /> : null}
                <Ionicons name={item ? "create-outline" : "add"} size={18} color={COLORS.text3} />
              </Tap>
            );
          })
        )}
      </Section> : null}
      {editing ? <ItemSheet channel={editing.channel} cue={editing.cue} onClose={() => setEditing(null)} /> : null}
      {addingModule ? <ModuleSheet existing={addingModule.m} onClose={() => setAddingModule(null)} /> : null}
      {editingPos ? <PositionSheet existing={editingPos.p} onClose={() => setEditingPos(null)} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  label: { ...TYPE.caption, color: COLORS.text2 },
  qtyRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  qtyNum: { ...TYPE.headline, color: COLORS.text, minWidth: 32, textAlign: "center", ...TYPE.num },
  warn: { ...TYPE.callout, color: COLORS.warningText },
  modRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 52 },
  ch: { ...TYPE.headline, color: COLORS.text, minWidth: 56, ...TYPE.num },
  modName: { ...TYPE.body, color: COLORS.text, flex: 1, minWidth: 0 },
  modLine: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  posMain: { flex: 1, minWidth: 0, paddingVertical: SPACE.xs, gap: 2 },
  posRow: { flexDirection: "row", gap: SPACE.md, flexWrap: "wrap" },
  posCell: { flexGrow: 1, flexBasis: 160, minWidth: 0 },
  moved: { ...TYPE.caption, color: COLORS.accent, maxWidth: 110 },
  live: { ...TYPE.caption, color: COLORS.continuityText },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs },
  chChip: {
    minHeight: 44,
    maxWidth: 180,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xs,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: "transparent",
    justifyContent: "center",
  },
  chChipActive: { backgroundColor: COLORS.surface3, borderColor: COLORS.accent },
  chChipText: { ...TYPE.headline, color: COLORS.text2 },
  chChipSub: { ...TYPE.caption, fontSize: 11, color: COLORS.text3 },
  otherRow: { flexDirection: "row", gap: SPACE.sm, alignItems: "flex-start" },
  cueRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 48, paddingVertical: SPACE.xs },
  cueNum: { ...TYPE.headline, color: COLORS.text3, width: 26, ...TYPE.num },
  cueText: { flex: 1, minWidth: 0 },
  cueName: { ...TYPE.body, color: COLORS.text },
  empty: { color: COLORS.text3 },
  meta: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  hint: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  chosen: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, padding: SPACE.sm, borderRadius: RADIUS.sm, backgroundColor: COLORS.surface2 },
  pickList: { gap: SPACE.xxs },
  pickRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    minHeight: 48,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: "transparent",
  },
  pickLeft: { ...TYPE.callout, color: COLORS.text2, ...TYPE.num },
});
