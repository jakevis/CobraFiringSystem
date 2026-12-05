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
import { Button, ConfirmButton, EmptyState, Section, SectionBlock, Tap } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useLibrary } from "../hooks/useLibrary";
import { channelInfos, plannedFromLive } from "../library/channels";
import { textProblem } from "../library/checks";
import {
  CUES_PER_CHANNEL,
  InventoryItem,
  inventoryAt,
  MODULE_TYPES,
  moduleChannels,
  moduleOverlaps,
  newId,
  plannedModules,
  PlannedModule,
  removeInventoryItem,
  removedChannels,
  removeModule,
  setInventoryItem,
  setModule,
  stockUsage,
} from "../library/model";
import { invKey, modKey } from "../library/sync";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";
import { leftText, stockDetails } from "./StockPanel";

/** Pick the firework for a cue from stock: search, each with how many are left. */
function StockPick({ stockId, ownId, onPick, onClear }: { stockId: string | null; ownId: string | null; onPick: (id: string) => void; onClear: () => void }) {
  const { lib } = useLibrary();
  const uses = stockUsage(lib);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(stockId === null);
  if (!uses.length) return <Text style={styles.hint}>Fireworks listed under Stock can be picked here, with how many are left.</Text>;
  const chosen = uses.find((u) => u.item.id === stockId) ?? null;
  // Left once this cue is saved: the cue counts against what it carries.
  const leftAfter = (id: string, left: number) => left - (id === ownId ? 0 : 1);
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
              {leftText({ left: leftAfter(chosen.item.id, chosen.left) })} after this cue · {chosen.qty} owned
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
  const { lib, mutate } = useLibrary();
  const existing = inventoryAt(lib, channel, cue);
  const [name, setName] = useState(existing?.name ?? "");
  const [durText, setDurText] = useState(existing?.duration_s !== undefined ? String(existing.duration_s) : "");
  const durOk = durText.trim() === "" || /^\d+(\.\d+)?$/.test(durText.trim());
  const duration = durText.trim() && durOk ? Number(durText.trim()) : undefined;
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [stockId, setStockId] = useState<string | null>(typeof existing?.stock_id === "string" ? existing.stock_id : null);
  const pick = (id: string) => {
    const s = (lib.stock ?? []).find((x) => x.id === id);
    if (!s) return;
    setStockId(id);
    setName(s.name);
    // The duration belongs to the firework: the stock's, or none (the old one was for another firework).
    setDurText(typeof s.duration_s === "number" ? String(s.duration_s) : "");
  };
  const ok = name.trim() !== "" && !textProblem(name) && !textProblem(notes) && durOk;
  const save = () => {
    const item: InventoryItem = { ...(existing ?? { id: newId("cue") }), channel, cue, name: name.trim() } as InventoryItem;
    if (stockId) item.stock_id = stockId;
    else delete item.stock_id;
    if (duration !== undefined) item.duration_s = duration;
    else delete item.duration_s;
    if (notes.trim()) item.notes = notes.trim();
    else delete item.notes;
    mutate([invKey(item.id)], (l) => setInventoryItem(l, item));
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
                mutate([invKey(existing.id)], (l) => removeInventoryItem(l, existing.id));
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
      <StockPick stockId={stockId} ownId={typeof existing?.stock_id === "string" ? existing.stock_id : null} onPick={pick} onClear={() => setStockId(null)} />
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
      <Field label="Notes (optional)" value={notes} format={(v) => v} parse={raw} onCommit={setNotes} error={textProblem(notes)} placeholder="Where it sits, angle, supplier" />
    </Sheet>
  );
}

/** "0" for an 18M, "0-1" for a 36M. */
function channelSpan(m: PlannedModule): string {
  return moduleChannels(m).join("-");
}

function moduleTitle(m: PlannedModule): string {
  return [m.type, m.name].filter(Boolean).join(" ");
}

function ModuleSheet({ onClose }: { onClose: () => void }) {
  const { lib, mutate } = useLibrary();
  const [type, setType] = useState<string>("18M");
  const [chText, setChText] = useState("");
  const chOk = /^\d+$/.test(chText.trim()) && Number(chText) <= 199;
  const channel = chOk ? Number(chText.trim()) : undefined;
  const [name, setName] = useState("");
  const entry: PlannedModule | null = channel === undefined ? null : { channel, type };
  const pastEnd = entry !== null && moduleChannels(entry).some((c) => c > 199);
  const overlaps = entry ? moduleOverlaps(lib, entry) : [];
  const ok = entry !== null && !pastEnd && overlaps.length === 0 && !textProblem(name);
  const chError = chText.trim() && !chOk ? "A channel 0-199." : pastEnd ? "Bank B would be past channel 199." : null;
  const save = () => {
    if (!ok || !entry) return;
    const m: PlannedModule = { ...entry };
    if (name.trim()) m.name = name.trim();
    mutate([modKey(m.channel)], (l) => setModule(l, m));
    onClose();
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title="Plan a module"
      footer={
        <View style={styles.footRow}>
          <View style={{ flex: 1 }} />
          <Button label="Cancel" variant="plain" onPress={onClose} />
          <Button label="Add" icon="add" variant="filled" onPress={save} disabled={!ok} />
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
      {overlaps.length ? (
        <Text style={styles.warn}>
          {overlaps.map((o) => `The ${moduleTitle(o)} already uses channel${moduleChannels(o).length > 1 ? "s" : ""} ${channelSpan(o)}`).join(". ")}. Remove {overlaps.length > 1 ? "them" : "it"} first, or pick another channel.
        </Text>
      ) : null}
    </Sheet>
  );
}

export default function CuesPanel() {
  const { lib, mutate } = useLibrary();
  const { state } = useBridge();
  const infos = channelInfos(lib, state.status);
  const [sel, setSel] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ channel: number; cue: number } | null>(null);
  const [addingModule, setAddingModule] = useState(false);
  const [otherCh, setOtherCh] = useState<number | undefined>(undefined);
  const channel = sel !== null && (infos.some((i) => i.channel === sel) || sel === otherCh) ? sel : (infos[0]?.channel ?? null);
  const fromLive = plannedFromLive(lib, state.status);
  const planned = plannedModules(lib);

  const addLive = () =>
    mutate(
      fromLive.map((m) => modKey(m.channel)),
      (l) => fromLive.reduce((acc, m) => setModule(acc, m), l),
    );

  return (
    <>
      <Section
        title={`Planned modules · ${planned.length}`}
        right={<Button label="Add" icon="add" size="sm" variant="plain" onPress={() => setAddingModule(true)} accessibilityLabel="Plan a module" />}
        footer="Planned modules list their channels when you pick cues, even with the remote off."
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
          return (
            <View key={m.channel} style={styles.modRow}>
              <Text style={styles.ch}>Ch {channelSpan(m)}</Text>
              <Text style={styles.modName} numberOfLines={1}>
                {m.type}
                {m.name ? ` · ${m.name}` : ""}
              </Text>
              {live ? <Text style={styles.live}>● live</Text> : null}
              <ConfirmButton
                label="Remove"
                confirmLabel="Tap to remove"
                onConfirm={() => mutate(removedChannels(lib, m.channel).map(modKey), (l) => removeModule(l, m.channel))}
              />
            </View>
          );
        })}
      </Section>

      <Section title="Cues by channel">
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
                accessibilityLabel={`Cue ${n}: ${item ? item.name : "empty"}`}
                style={styles.cueRow}
                pressedStyle={{ opacity: 0.6 }}
              >
                <Text style={styles.cueNum}>{n}</Text>
                <View style={styles.cueText}>
                  <Text style={[styles.cueName, !item && styles.empty]} numberOfLines={1}>
                    {item ? item.name : "empty"}
                    {item?.duration_s !== undefined ? <Text style={styles.meta}>  {item.duration_s} s</Text> : null}
                  </Text>
                  {item?.notes ? (
                    <Text style={styles.meta} numberOfLines={1}>
                      {item.notes}
                    </Text>
                  ) : null}
                </View>
                {item?.stock_id ? <Ionicons name="cube-outline" size={16} color={COLORS.text3} accessibilityLabel="From stock" /> : null}
                {item?.wired ? <Ionicons name="checkmark-circle" size={18} color={COLORS.continuityText} accessibilityLabel="Wired" /> : null}
                <Ionicons name={item ? "create-outline" : "add"} size={18} color={COLORS.text3} />
              </Tap>
            );
          })
        )}
      </Section>
      {editing ? <ItemSheet channel={editing.channel} cue={editing.cue} onClose={() => setEditing(null)} /> : null}
      {addingModule ? <ModuleSheet onClose={() => setAddingModule(false)} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
  label: { ...TYPE.caption, color: COLORS.text2 },
  warn: { ...TYPE.callout, color: COLORS.warningText },
  modRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 52 },
  ch: { ...TYPE.headline, color: COLORS.text, minWidth: 56, ...TYPE.num },
  modName: { ...TYPE.body, color: COLORS.text, flex: 1, minWidth: 0 },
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
