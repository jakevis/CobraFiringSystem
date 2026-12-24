/**
 * Loading map: every rack of the picked show from above, front at the
 * bottom as you stand to load it. Each tube shows its number, the channel
 * and cue it is wired to, the kind of shell (colour and shape) and the
 * e-match it needs; longer and spliced wires stand out. Tap a tube for its
 * cue: all its tubes light up, with the wired tick and "Change tubes".
 *
 * Wire lengths are an estimate (library/racks.ts) and always called one.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useState, useMemo } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { AngleSteppers, ChipGrid, Sheet, Stepper } from "../components/LibraryBits";
import { Button, ConfirmButton, EmptyState, IconName, Section, SectionBlock, Segmented, Tap } from "../components/ui";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { useUnits } from "../hooks/useUnits";
import { shortText, Units, wireText } from "../lib/units";
import { cueQty, editShow, InventoryItem, Rack, RackSide, setInventoryItem, setShow, Show, TubeRef } from "../library/model";
import {
  anglesText,
  applyFill,
  clearRackSpot,
  clearTubes,
  countsText,
  cueTubes,
  cueWireText,
  fillFromLabels,
  fillInOrder,
  LoadedTube,
  plainName,
  rackAngles,
  RackPlan,
  rackGrid,
  rackSize,
  setRackSpot,
  setShowRackAngles,
  sideOptions,
  sortTubes,
  tubeKey,
  tubesText,
  WirePlan,
  withTubes,
} from "../library/racks";
import { applyLayout, Layout, LayoutKind, showLayouts } from "../library/layout";
import { COLORS, HAIRLINE, RADIUS, SPACE, TOUCH_MIN, TYPE } from "../theme";

/** Shell kinds: a colour and a shape each, so colour is never the only sign. */
const LOOKS: { color: string; icon: IconName }[] = [
  { color: "#b18cff", icon: "ellipse" },
  { color: "#35c9c4", icon: "triangle" },
  { color: "#ff8fc7", icon: "square" },
  { color: "#9fb4cc", icon: "diamond" },
  { color: "#d8b48a", icon: "star" },
  { color: "#6fb1ff", icon: "heart" },
];

const SIDE_TEXT: Record<RackSide, string> = { front: "Front", left: "Left end", right: "Right end", back: "Back" };
const SIDE_AT: Record<RackSide, string> = { front: "at the front", left: "at the left end", right: "at the right end", back: "at the back" };

/** Space beside the grid for a module at an end. */
const END_WIDTH = 56;
const PAD = SPACE.sm;
/** Narrowest tube that still counts as a full touch target (they are 68 tall). */
const MIN_PITCH = 42;
const GAP = 3;

interface Editing {
  item: InventoryItem;
  tubes: TubeRef[];
  /** Why the last tap was refused. */
  note: string | null;
}

const isLonger = (t: LoadedTube, shortest: number) => t.wire.base === null || t.wire.splice > 0 || t.wire.base > shortest;

/** One length step: 5 cm, or 1 inch in feet mode. */
function step(m: number, dir: -1 | 1, u: Units): number {
  const s = u === "ft" ? 0.0254 : 0.05;
  return Math.max(0, Math.round((Math.round(m / s) + dir) * s * 10000) / 10000);
}

/** The wire on a tube: quiet for the shortest match, a white tag for a longer one, an amber tag for a splice. */
function WireTag({ t, shortest, units, small }: { t: LoadedTube; shortest: number; units: Units; small?: boolean }) {
  const { base, splice } = t.wire;
  const font = small ? styles.tagSmall : null;
  if (base === null)
    return (
      <View style={[styles.tag, styles.tagNone]}>
        <Text style={[styles.tagText, font, { color: COLORS.onColor }]}>none</Text>
      </View>
    );
  if (splice > 0) {
    const extra = wireText(splice, units).replace(" m", "").replace(" in", '"');
    return (
      <View style={[styles.tag, styles.tagSplice]}>
        <Text style={[styles.tagText, font]} numberOfLines={1}>
          {small ? `+${extra}` : `${base}m+${extra}`}
        </Text>
      </View>
    );
  }
  if (base > shortest)
    return (
      <View style={[styles.tag, styles.tagLong]}>
        <Text style={[styles.tagText, font]}>{base} m</Text>
      </View>
    );
  return (
    <View style={styles.tag}>
      <Text style={[styles.tagText, font, styles.tagQuiet]}>{base} m</Text>
    </View>
  );
}

/** `away`: it stands at another rack and is drawn at the end nearest to it. */
function ModuleBox({ m, units, vertical, away, onPress }: { away?: boolean; m: RackPlan["modules"][number]; units: Units; vertical?: boolean; onPress: () => void }) {
  return (
    <Tap
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${m.label}, ${away ? `at rack ${m.home.name}, ` : ""}${SIDE_AT[m.spot.side]}, ${shortText(m.spot.gap, units)} away. Change where it stands`}
      style={[styles.module, vertical && styles.moduleEnd, away && { borderStyle: "dashed" }]}
    >
      <Text style={[styles.moduleText, vertical && { fontSize: 12, lineHeight: 15 }]} numberOfLines={vertical ? 5 : 1}>
        {vertical ? m.label.replace(" · ", "\n") : m.label}
        {away ? `\n(at ${m.home.name})` : ""}
      </Text>
    </Tap>
  );
}

/** A module that serves several racks: its place at each. Between two racks it has two, the front of one and the back of the other. */
function PlacesSheet({ show, plan, channel, served, onClose }: { show: Show; plan: WirePlan; channel: number; served: RackPlan[]; onClose: () => void }) {
  const { mutate } = useLibrary();
  const units = useUnits();
  const at = served.map((r) => ({ r, m: r.modules.find((x) => x.channel === channel)! }));
  const homes = at.filter((x) => x.m.home.id === x.r.rack.id);
  // a place that was only assumed is kept as shown once another is set
  const put = (rackId: string, side: RackSide, gap: number) =>
    mutate([], (l) => {
      const kept = homes.reduce((acc, h) => (h.m.spot.assumed && h.r.rack.id !== rackId ? setRackSpot(acc, show.id, h.r.rack.id, channel, h.m.spot.side, h.m.spot.gap) : acc), l);
      return setRackSpot(kept, show.id, rackId, channel, side, gap);
    });
  return (
    <Sheet visible onClose={onClose} title={at[0].m.label} footer={<Button label="Done" variant="filled" onPress={onClose} />}>
      <Text style={styles.p}>
        Where does it stand? Shells in racks {served.map((x) => x.rack.name).join(" and ")} go to it. If it stands between two racks, set its side at both. The numbers are how many shells need more than {plan.shortest} m.
      </Text>
      {at.map(({ r, m }) => {
        const here = m.home.id === r.rack.id;
        const gap = m.spot.gap;
        const n = new Map(sideOptions(plan, r.rack.id, channel, gap).map((o) => [o.side, o.longer]));
        const sides: (RackSide | "none")[] = ["front", "back", "left", "right"];
        return (
          <View key={r.rack.id} style={styles.place}>
            <Text style={styles.strong}>At rack {r.rack.name}</Text>
            <ChipGrid
              options={here && homes.length === 1 ? sides : [...sides, "none" as const]}
              label={(s) => (s === "none" ? "Not here" : `${SIDE_TEXT[s]} · ${n.get(s)}`)}
              accessibilityLabel={`Side of rack ${r.rack.name}`}
              value={here ? m.spot.side : "none"}
              onChange={(s) => (s === "none" ? mutate([], (l) => clearRackSpot(l, show.id, r.rack.id, channel)) : put(r.rack.id, s, gap))}
            />
            {here ? (
              <Stepper
                label="From the rack's edge"
                text={shortText(gap, units)}
                canLess={gap > 0}
                canMore={gap < 20}
                onStep={(d) => put(r.rack.id, m.spot.side, step(gap, d, units))}
                hint={m.spot.assumed ? "Default: set yours." : undefined}
              />
            ) : (
              <Text style={styles.small}>Its shells reach across to rack {m.home.name}.</Text>
            )}
          </View>
        );
      })}
      <Text style={styles.small}>Wire lengths are an estimate: straight across to the module, down the rack&apos;s height, plus slack.</Text>
    </Sheet>
  );
}

/** How a rack is angled in this show: its own usual angle, or one only for this show. */
function AngleSheet({ show, rack, onClose }: { show: Show; rack: Rack; onClose: () => void }) {
  const { mutate } = useLibrary();
  const now = rackAngles(rack, show);
  const usual = rackAngles(rack, null);
  const put = (a: { lean: number; fan: number } | null) => mutate([], (l) => setShowRackAngles(l, show.id, rack.id, a));
  return (
    <Sheet visible onClose={onClose} title={`Rack ${rack.name}: angle`} footer={<Button label="Done" variant="filled" onPress={onClose} />}>
      <AngleSteppers value={now} onChange={(v) => put(v)} />
      <Text style={styles.small}>
        {now.own ? `Only for ${show.name}.` : `The rack's usual angle. Changing it here changes ${show.name} only.`} The usual angle ({anglesText(usual).toLowerCase()}) is set in My racks. The preview shows it; wire lengths stay the same.
      </Text>
      {now.own ? <Button label="Use the usual angle" icon="refresh" onPress={() => put(null)} /> : null}
    </Sheet>
  );
}

const LAYOUT_TEXT: Record<LayoutKind, { title: string; text: string }> = {
  wires: { title: "Shortest wires", text: "As few longer wires as possible. A cue's shells stay together where they can." },
  types: { title: "Grouped by shell type", text: "Shells of one kind stand together in each rack. Quicker to load and check." },
  order: { title: "Firing order", text: "Tube 1 fires first, then on through the rack." },
};

/** Choose how the shells are spread over the tubes. Cues and timing stay as they are. */
function LayoutSheet({ show, onClose }: { show: Show; onClose: () => void }) {
  const { lib, mutate } = useLibrary();
  const all = useMemo(() => showLayouts(lib, show.id), [lib, show.id]);
  const [kind, setKind] = useState<LayoutKind>(() => (["types", "order"] as const).find((k) => all.layouts.some((l) => l.kind === k && !l.moved)) ?? "wires");
  const pick = all.layouts.find((l) => l.kind === kind)!;
  const use = () => {
    mutate([], (l) => applyLayout(l, show.id, kind));
    onClose();
  };
  const facts = (l: Layout) =>
    `${l.longer} longer wire${l.longer === 1 ? "" : "s"} · ${l.changes} change${l.changes === 1 ? "" : "s"} of shell type along the racks`;
  return (
    <Sheet
      visible
      onClose={onClose}
      title="Layout"
      footer={
        !pick.moved ? (
          <Button label="Done" variant="filled" onPress={onClose} />
        ) : all.loaded ? (
          <ConfirmButton label={`Use: ${LAYOUT_TEXT[kind].title.toLowerCase()}`} confirmLabel={`Tap to move ${pick.moved} cue${pick.moved === 1 ? "" : "s"}`} onConfirm={use} />
        ) : (
          <Button label={`Use: ${LAYOUT_TEXT[kind].title.toLowerCase()}`} variant="filled" onPress={use} />
        )
      }
    >
      <Text style={styles.p}>Which shell goes in which tube. Cues and timing stay the same, so a show already on the remote still fires the same.</Text>
      {all.layouts.map((l) => {
        const on = l.kind === kind;
        return (
          <Tap key={l.kind} onPress={() => setKind(l.kind)} accessibilityRole="radio" accessibilityState={{ checked: on }} style={[styles.choice, on && styles.choiceOn]} pressedStyle={{ opacity: 0.7 }}>
            <Ionicons name={on ? "radio-button-on" : "radio-button-off"} size={22} color={on ? COLORS.accent : COLORS.text3} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={styles.strong}>
                {LAYOUT_TEXT[l.kind].title}
                {l.moved ? "" : " (as it is now)"}
              </Text>
              <Text style={styles.small}>{LAYOUT_TEXT[l.kind].text}</Text>
              <Text style={styles.p}>{facts(l)}</Text>
            </View>
          </Tap>
        );
      })}
      {all.loaded && all.layouts.every((l) => l.moved) ? (
        <Text style={styles.small}>
          Now: {all.now.longer} longer wire{all.now.longer === 1 ? "" : "s"}, {all.now.changes} changes of shell type. Tubes you picked by hand are replaced.
        </Text>
      ) : null}
      {pick.wired ? (
        <Text style={styles.warn}>
          {pick.wired} cue{pick.wired === 1 ? " that moves is" : "s that move are"} already ticked as wired. If those shells are in the racks, they have to be moved too.
        </Text>
      ) : null}
      {pick.skipped.length ? (
        <Text style={styles.warn}>
          No room in the racks for {pick.skipped.length} cue{pick.skipped.length === 1 ? "" : "s"}: {pick.skipped.slice(0, 6).map((i) => `${i.channel}/${i.cue}`).join(", ")}
          {pick.skipped.length > 6 ? " and more" : ""}.
        </Text>
      ) : null}
    </Sheet>
  );
}

function SideSheet({ show, plan, channel, onClose }: { show: Show; plan: WirePlan; channel: number; onClose: () => void }) {
  const { mutate } = useLibrary();
  const units = useUnits();
  const served = plan.racks.filter((x) => x.modules.some((y) => y.channel === channel));
  const m = served[0]?.modules.find((x) => x.channel === channel);
  if (!m) return null;
  if (served.length > 1) return <PlacesSheet show={show} plan={plan} channel={channel} served={served} onClose={onClose} />;
  const rackId = m.home.id;
  const tubes = served.reduce((n, x) => n + x.modules.find((y) => y.channel === channel)!.tubes, 0);
  const options = sideOptions(plan, rackId, channel, m.spot.gap);
  const put = (side: RackSide, gap: number) => mutate([], (l) => setRackSpot(l, show.id, rackId, channel, side, gap));
  return (
    <Sheet visible onClose={onClose} title={`${m.label} at rack ${m.home.name}`} footer={<Button label="Done" variant="filled" onPress={onClose} />}>
      <Text style={styles.p}>
        Where does the module stand? {tubes} shell{tubes === 1 ? "" : "s"} in rack {served[0].rack.name} go to it.
      </Text>
      {options.map((o) => {
        const on = o.side === m.spot.side;
        return (
          <Tap
            key={o.side}
            onPress={() => put(o.side, m.spot.gap)}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${SIDE_TEXT[o.side]}: ${o.longer} need longer wires`}
            style={[styles.side, on && styles.sideOn]}
          >
            <Ionicons name={on ? "radio-button-on" : "radio-button-off"} size={22} color={on ? COLORS.accent : COLORS.text3} />
            <Text style={styles.sideName}>{SIDE_TEXT[o.side]}</Text>
            <Text style={styles.sideMeta}>
              {o.longer} need longer than {plan.shortest} m{"\n"}up to {wireText(o.longest, units)}
            </Text>
          </Tap>
        );
      })}
      <Stepper
        label="From the rack's edge"
        text={shortText(m.spot.gap, units)}
        canLess={m.spot.gap > 0}
        canMore={m.spot.gap < 20}
        onStep={(d) => put(m.spot.side, step(m.spot.gap, d, units))}
        hint={m.spot.assumed ? "Default: set yours." : undefined}
      />
      <Text style={styles.small}>Wire lengths are an estimate: straight across to the module, down the rack&apos;s height, plus slack.</Text>
    </Sheet>
  );
}

export default function LoadingMap({ show, plan, onRacks }: { show: Show; plan: WirePlan; onRacks: () => void }) {
  const { lib, mutate } = useLibrary();
  const units = useUnits();
  const { contentWidth, tablet } = useLayout();
  const [longOnly, setLongOnly] = useState(false);
  const [zoom, setZoom] = useState<"Large" | "Fit">("Large");
  const [picked, setPicked] = useState<{ rackId: string; tube: number } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [side, setSide] = useState<number | null>(null);
  const [angled, setAngled] = useState<string | null>(null);
  const [laying, setLaying] = useState(false);
  const racks = lib.racks ?? [];
  const inventory = show.inventory ?? [];

  if (!racks.length)
    return (
      <EmptyState
        icon="grid-outline"
        title="Add your racks first"
        message="Say what racks you have; the map then shows which shell goes in which tube, and which need longer wires."
        action={{ label: "My racks", icon: "add", onPress: onRacks }}
      />
    );

  const look = new Map(plan.types.map((t, i) => [t.key, LOOKS[i % LOOKS.length]]));
  const loaded = plan.byTube.size;
  const toPlace = plan.unplaced.length > 0;
  const labels = toPlace ? fillFromLabels(lib, show.id) : null;
  const order = toPlace ? fillInOrder(lib, show.id) : null;
  const misfits = plan.problems.filter((p) => p.tubes.length);

  // While changing one cue's tubes, every rack is shown: the shells may go into one that is still empty.
  const shown = racks.map((rack) => plan.racks.find((p) => p.rack.id === rack.id) ?? { rack, loaded: [], types: [], counts: { plain: [], splice: 0, none: 0 }, modules: [] }).filter((r) => editing || r.loaded.length);

  // Cards side by side where every tube stays a full touch target; else one per row, scrolling sideways when needed.
  const width = Math.min(contentWidth - 2 * (tablet ? SPACE.xxl : SPACE.lg), 1200);
  const cardWidth = (n: number) => (width - (n - 1) * SPACE.lg) / n;
  const pitchIn = (r: RackPlan, n: number) => {
    const ends = new Set(r.modules.map((m) => m.draw).filter((s) => s === "left" || s === "right")).size;
    return Math.floor((cardWidth(n) - 2 * PAD - ends * (END_WIDTH + GAP)) / r.rack.cols);
  };
  const allFit = (n: number) => shown.every((r) => pitchIn(r, n) >= MIN_PITCH);
  let across = 1;
  while (across < Math.min(3, shown.length) && allFit(across + 1)) across++;
  const fits = allFit(across);
  const pitchOf = (r: RackPlan) => {
    const p = pitchIn(r, across);
    return p >= MIN_PITCH ? Math.min(68, p) : zoom === "Fit" ? Math.max(34, p) : 54;
  };
  /** Too narrow for "1m+0.4": the tag then says "+0.4". */
  const narrow = (r: RackPlan) => pitchOf(r) < 50;
  const small = shown.some(narrow);

  const at = picked ? (plan.byTube.get(`${picked.rackId}/${picked.tube}`) ?? null) : null;
  const current = editing?.item ?? at?.item ?? null;
  const startEdit = (item: InventoryItem) => {
    const usable = cueTubes(item).filter((t) => plan.byTube.get(tubeKey(t))?.item.id === item.id);
    setPicked(null);
    setEditing({ item, tubes: usable, note: null });
  };
  const tap = (rackId: string, tube: number) => {
    if (!editing) return setPicked(picked?.rackId === rackId && picked.tube === tube ? null : { rackId, tube });
    const t: TubeRef = { rack_id: rackId, tube };
    const other = plan.byTube.get(tubeKey(t));
    if (other && other.item.id !== editing.item.id)
      return setEditing({ ...editing, note: `${tubesText(lib, [t])} is taken by ${other.item.channel}/${other.item.cue}. Change that cue first.` });
    const has = editing.tubes.some((x) => tubeKey(x) === tubeKey(t));
    setEditing({ ...editing, note: null, tubes: has ? editing.tubes.filter((x) => tubeKey(x) !== tubeKey(t)) : [...editing.tubes, t] });
  };
  const saveEdit = () => {
    if (!editing) return;
    const { item, tubes } = editing;
    mutate([], (l) =>
      editShow(l, show.id, (v) => {
        const now = v.inventory.find((i) => i.id === item.id);
        return now ? setInventoryItem(v, withTubes(now, sortTubes(l, tubes))) : v;
      }),
    );
    setEditing(null);
  };
  const toggleWired = (item: InventoryItem) =>
    mutate([], (l) =>
      editShow(l, show.id, (v) => {
        const now = v.inventory.find((i) => i.id === item.id);
        if (!now) return v;
        const next = { ...now };
        if (next.wired) delete next.wired;
        else next.wired = true;
        return setInventoryItem(v, next);
      }),
    );

  const cell = (r: RackPlan, n: number) => {
    const pitch = pitchOf(r);
    const small = narrow(r);
    const t = plan.byTube.get(`${r.rack.id}/${n}`) ?? null;
    const mine = editing ? editing.tubes.some((x) => x.rack_id === r.rack.id && x.tube === n) : t !== null && t.item.id === at?.item.id;
    const chosen = picked?.rackId === r.rack.id && picked.tube === n;
    // editing: a tube taken off this cue looks empty again at once
    const shell = t && editing && t.item.id === editing.item.id && !mine ? null : t;
    const l = shell ? look.get(shell.type) : null;
    const wired = shell?.item.wired === true;
    const dim = shell !== null && !mine && ((longOnly && !isLonger(shell, plan.shortest)) || (editing !== null && shell.item.id !== editing.item.id));
    const label = shell
      ? `Tube ${n}, channel ${shell.item.channel} cue ${shell.item.cue}, ${plainName(shell.item.name)}, wire ${cueWire(shell, units)}${wired ? ", wired" : ""}`
      : `Tube ${n}, ${mine ? "picked" : "empty"}`;
    return (
      <View key={n} style={{ width: pitch, height: 68, padding: GAP / 2 }}>
        <Tap
          onPress={() => tap(r.rack.id, n)}
          hitSlop={GAP / 2}
          accessibilityRole="button"
          accessibilityState={{ selected: mine || chosen }}
          accessibilityLabel={label}
          style={[
            styles.tube,
            l && !wired ? { backgroundColor: `${l.color}33`, borderColor: `${l.color}99` } : null,
            wired && styles.tubeWired,
            !shell && styles.tubeEmpty,
            dim && styles.tubeDim,
          ]}
        >
          <View style={[styles.tubeTop, small && { paddingHorizontal: 2 }]}>
            <Text style={styles.tubeNum}>{n}</Text>
            {wired ? <Ionicons name="checkmark-circle" size={small ? 12 : 14} color={COLORS.continuityText} /> : l ? <Ionicons name={l.icon} size={small ? 9 : 10} color={l.color} /> : null}
          </View>
          {shell ? (
            <>
              <Text style={[styles.tubeCue, small && styles.tubeCueSmall, wired && { color: COLORS.continuityText }]} numberOfLines={1}>
                {shell.item.channel}/{shell.item.cue}
              </Text>
              <WireTag t={shell} shortest={plan.shortest} units={units} small={small} />
            </>
          ) : null}
          {mine || chosen ? <View style={[styles.ring, small && { borderWidth: 2 }]} pointerEvents="none" /> : null}
        </Tap>
      </View>
    );
  };

  // At the top (the rest of the page steps aside) and again under each rack, near the taps.
  const editor = editing ? (
    <View style={styles.detail}>
      <Text style={styles.detailTitle}>
        {editing.item.channel}/{editing.item.cue} · {plainName(editing.item.name)}
      </Text>
      <Text style={styles.p}>
        Tap its tubes: {editing.tubes.length} of {cueQty(editing.item)} picked{editing.tubes.length ? ` (${tubesText(lib, editing.tubes)})` : ""}.
      </Text>
      {editing.note ? <Text style={styles.warn}>{editing.note}</Text> : null}
      <View style={styles.buttons}>
        <Button label="Cancel" variant="plain" onPress={() => setEditing(null)} />
        <Button label="Save tubes" icon="checkmark" variant="filled" onPress={saveEdit} />
      </View>
    </View>
  ) : null;

  const detail = (r: RackPlan) => {
    if (editing) return editor;
    if (!picked || picked.rackId !== r.rack.id) return null;
    if (!at)
      return (
        <View style={styles.detail}>
          <Text style={styles.p}>{tubesText(lib, [{ rack_id: picked.rackId, tube: picked.tube }])} is empty.</Text>
        </View>
      );
    const wired = at.item.wired === true;
    return (
      <View style={styles.detail}>
        <Text style={styles.detailTitle}>
          {plainName(at.item.name)}
        </Text>
        <Text style={styles.p}>
          Channel {at.item.channel}, cue {at.item.cue} · {tubesText(lib, cueTubes(at.item))}
        </Text>
        <Text style={styles.p}>
          Tube {at.tube}: <Text style={styles.strong}>{cueWire(at, units)}</Text> (needs about {wireText(at.need, units)})
        </Text>
        {cueTubes(at.item).length > 1 ? <Text style={styles.small}>Whole cue: {cueWireText(plan, at.item, units)}</Text> : null}
        <View style={styles.buttons}>
          <Tap onPress={() => toggleWired(at.item)} accessibilityRole="checkbox" accessibilityState={{ checked: wired }} accessibilityLabel="Wired" style={styles.wiredBox}>
            <Ionicons name={wired ? "checkbox" : "square-outline"} size={28} color={wired ? COLORS.continuityText : COLORS.text2} />
            <Text style={styles.strong}>Wired</Text>
          </Tap>
          <Button label="Change tubes" icon="create-outline" onPress={() => startEdit(at.item)} />
        </View>
      </View>
    );
  };

  const angledRack = plan.racks.find((r) => r.rack.id === angled)?.rack;

  const card = (r: RackPlan) => {
    const angle = rackAngles(r.rack, show);
    const on = (s: RackSide) => r.modules.filter((m) => m.draw === s);
    const box = (m: RackPlan["modules"][number], vertical?: boolean) => (
      <ModuleBox key={m.channel} m={m} units={units} vertical={vertical} away={m.home.id !== r.rack.id} onPress={() => setSide(m.channel)} />
    );
    const end = (s: "left" | "right") => (on(s).length ? <View style={styles.end}>{on(s).map((m) => box(m, true))}</View> : null);
    const gridWidth = pitchOf(r) * r.rack.cols;
    return (
      <View key={r.rack.id} style={[styles.card, { width: cardWidth(across) }]}>
        <View style={styles.cardHead}>
          <Text style={styles.cardTitle} accessibilityRole="header">
            Rack {r.rack.name}
          </Text>
          <Text style={styles.small}>
            {r.loaded.length} of {rackSize(r.rack)} loaded
          </Text>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator style={styles.scroller} contentContainerStyle={styles.scroll}>
          <View style={styles.body}>
            {end("left")}
            <View style={{ width: gridWidth }}>
              {on("back").map((m) => box(m))}
              <Text style={styles.edge}>BACK</Text>
              {[...rackGrid(r.rack)].reverse().map((row, i) => (
                <View key={i} style={{ flexDirection: "row" }}>
                  {row.map((n) => cell(r, n))}
                </View>
              ))}
              <View style={styles.frontLine} />
              <Text style={[styles.edge, styles.edgeFront]}>FRONT</Text>
              {on("front").map((m) => box(m))}
            </View>
            {end("right")}
          </View>
        </ScrollView>
        {detail(r)}
        <Tap onPress={() => setAngled(r.rack.id)} accessibilityRole="button" accessibilityHint="Change the angle in this show" style={[styles.modRow, { marginHorizontal: SPACE.xs }]} pressedStyle={{ opacity: 0.6 }}>
          <Text style={[styles.p, { flex: 1, minWidth: 0 }]}>
            <Text style={styles.strong}>Angle</Text> {anglesText(angle)}
            {angle.own ? " (this show only)" : ""}
          </Text>
          <Ionicons name="chevron-forward" size={18} color={COLORS.text3} />
        </Tap>
        {r.loaded.length ? (
          <View style={styles.sum}>
            <Text style={styles.strong}>{countsText(r.counts)}</Text>
            {r.types.map((t) => (
              <TypeLine key={t.key} look={look.get(t.key)!} text={`${t.n} × ${t.name}`} />
            ))}
            {r.modules.map((m) => {
              const away = m.home.id !== r.rack.id;
              const options = sideOptions(plan, m.home.id, m.channel, m.spot.gap);
              const now = options.find((o) => o.side === m.spot.side)!;
              const best = options.reduce((a, b) => (b.longer < a.longer ? b : a), now);
              return (
                <Tap
                  key={m.channel}
                  onPress={() => setSide(m.channel)}
                  accessibilityRole="button"
                  accessibilityHint="Change where the module stands"
                  style={styles.modRow}
                  pressedStyle={{ opacity: 0.6 }}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.p}>
                      <Text style={styles.strong}>{m.label}</Text> {away ? `at rack ${m.home.name}, ` : ""}{SIDE_AT[m.spot.side]}, {shortText(m.spot.gap, units)} away
                      {m.spot.assumed ? " (default)" : ""}: {m.longer} need longer wires
                    </Text>
                    {!away && best.longer < now.longer ? (
                      <Text style={styles.small}>
                        {SIDE_AT[best.side].replace("at", "At")}: {best.longer} instead of {now.longer}{plan.shared ? " in all" : ""}
                      </Text>
                    ) : null}
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={COLORS.text3} />
                </Tap>
              );
            })}
          </View>
        ) : null}
      </View>
    );
  };

  const unmeasured = plan.racks.filter((r) => r.rack.spacing_m === undefined || r.rack.height_m === undefined).map((r) => r.rack.name);
  return (
    <>
      {editor}
      {loaded && !editing ? (
        <View style={styles.summary}>
          <Text style={styles.big}>
            {loaded} shell{loaded === 1 ? "" : "s"} in {plan.racks.length} rack{plan.racks.length === 1 ? "" : "s"}
          </Text>
          <Text style={styles.p}>{countsText(plan.counts)}</Text>
          {plan.matches.map((m) => (
            <Text key={m.length_m} style={[styles.p, m.owned !== null && m.used >= m.owned && plan.counts.splice > 0 ? { color: COLORS.warningText } : null]}>
              {m.length_m} m e-matches: {m.used} used, {m.owned === null ? "you have plenty" : `you have ${m.owned}`}
            </Text>
          ))}
          {plan.others ? (
            <Text style={styles.small}>
              Plus {plan.others} e-match{plan.others === 1 ? "" : "es"} for what is not in a rack (cakes), not counted here.
            </Text>
          ) : null}
          <Text style={styles.small}>
            <Ionicons name="information-circle-outline" size={13} color={COLORS.text3} /> Wire lengths are an estimate: straight across to the module, down the rack&apos;s height, plus slack. Try one before you cut.
          </Text>
          {unmeasured.length ? (
            <Tap onPress={onRacks} accessibilityRole="button" style={styles.measure} pressedStyle={{ opacity: 0.6 }}>
              <Ionicons name="alert-circle-outline" size={18} color={COLORS.warningText} />
              <Text style={[styles.warn, { flex: 1 }]}>
                Rack {unmeasured.join(", ")}: spacing or height is a default. Measure {unmeasured.length === 1 ? "it" : "them"} and set it in My racks.
              </Text>
            </Tap>
          ) : null}
          <Stepper
            label="Slack on every wire"
            text={shortText(plan.slack, units)}
            canLess={plan.slack > 0}
            canMore={plan.slack < 20}
            onStep={(d) => mutate([], (l) => setShow(l, { ...show, wire_slack_m: step(plan.slack, d, units) }))}
          />
          {plan.shared ? (
            <Stepper
              label="Space between racks"
              text={shortText(plan.rackGap, units)}
              canLess={plan.rackGap > 0}
              canMore={plan.rackGap < 20}
              onStep={(d) => mutate([], (l) => setShow(l, { ...show, rack_gap_m: step(plan.rackGap, d, units) }))}
              hint={`Racks in a row, ${plan.racks.map((r) => r.rack.name).join(", ")} from the left. A module here feeds more than one.`}
            />
          ) : null}
        </View>
      ) : null}

      {plan.problems.length && !editing ? (
        <Section title={`To fix · ${plan.problems.length}`}>
          {plan.problems.map((p) => (
            <View key={`${p.item.id}-${p.kind}`} style={styles.fixRow}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.strong} numberOfLines={1}>
                  {p.item.channel}/{p.item.cue} · {plainName(p.item.name)}
                </Text>
                <Text style={styles.warn}>{p.text}</Text>
              </View>
              <Button label="Pick tubes" size="sm" onPress={() => startEdit(p.item)} />
            </View>
          ))}
          {misfits.length ? (
            <SectionBlock>
              <ConfirmButton label="Take them all out of those tubes" confirmLabel="Tap to take them out" onConfirm={() => mutate([], (l) => clearTubes(l, show.id, misfits))} />
            </SectionBlock>
          ) : null}
        </Section>
      ) : null}

      {toPlace && labels && order && !editing ? (
        <Section title={`Shells with no tube · ${plan.unplaced.length} cue${plan.unplaced.length === 1 ? "" : "s"}`} footer="Only cues with no tubes are filled. Nothing already in a tube moves.">
          <SectionBlock>
            {labels.fill.length ? (
              <>
                <Text style={styles.p}>The cue names say where they go, for example {tubesText(lib, labels.fill[0].tubes)}.</Text>
                <Button label={`Read the names: fill ${labels.fill.length} cue${labels.fill.length === 1 ? "" : "s"}`} icon="text-outline" variant="filled" onPress={() => mutate([], (l) => applyFill(l, show.id, labels.fill))} />
                {labels.skipped.length ? (
                  <Text style={styles.warn}>
                    {labels.skipped.length} cannot be read: {labels.skipped.slice(0, 4).map((s) => `${s.item.channel}/${s.item.cue} (${s.why})`).join(", ")}
                    {labels.skipped.length > 4 ? " and more" : ""}
                  </Text>
                ) : null}
              </>
            ) : labels.skipped.some((s) => s.why !== "no tubes in its name") ? (
              <Text style={styles.warn}>
                The tubes in the cue names do not match your racks: {labels.skipped.find((s) => s.why !== "no tubes in its name")!.why}.
              </Text>
            ) : null}
            {!loaded ? (
              <Button label="Choose a layout" icon="grid-outline" variant={labels.fill.length ? "tinted" : "filled"} onPress={() => setLaying(true)} />
            ) : order.fill.length ? (
              <Button
                label={`Fill in firing order: ${order.fill.length} cue${order.fill.length === 1 ? "" : "s"}`}
                icon="time-outline"
                variant={labels.fill.length ? "tinted" : "filled"}
                onPress={() => mutate([], (l) => applyFill(l, show.id, order.fill))}
              />
            ) : null}
            {order.skipped.length ? <Text style={styles.warn}>In firing order, {order.skipped.length} would not fit: each firing position fills its own racks.</Text> : null}
          </SectionBlock>
          {(loaded ? plan.unplaced : []).slice(0, 30).map((i) => (
            <View key={i.id} style={styles.fixRow}>
              <Text style={[styles.p, { flex: 1 }]} numberOfLines={2}>
                {i.channel}/{i.cue} · {i.name}
              </Text>
              <Button label="Pick tubes" size="sm" onPress={() => startEdit(i)} />
            </View>
          ))}
        </Section>
      ) : null}
      {toPlace && !loaded && !editing ? <Button label="Pick tubes by hand" variant="plain" onPress={() => startEdit(plan.unplaced[0])} style={{ alignSelf: "flex-start" }} /> : null}
      {!loaded && !toPlace && !editing ? <EmptyState icon="grid-outline" title="No shells to load" message={`${show.name} has no shells on its cues${inventory.length ? "" : " yet"}.`} /> : null}

      {shown.length ? (
        <>
          <View style={styles.tools}>
            <Tap onPress={() => setLongOnly(!longOnly)} accessibilityRole="checkbox" accessibilityState={{ checked: longOnly }} style={[styles.toggle, longOnly && styles.toggleOn]}>
              <Ionicons name={longOnly ? "checkbox" : "square-outline"} size={22} color={longOnly ? COLORS.accent : COLORS.text2} />
              <Text style={styles.strong}>Longer wires only</Text>
            </Tap>
            {loaded && !editing ? <Button label="Layout" icon="grid-outline" onPress={() => setLaying(true)} accessibilityHint="Shortest wires, grouped by shell type, or firing order" /> : null}
            {fits ? null : (
              <View style={{ flexGrow: 1 }}>
                <Segmented options={["Large", "Fit"] as const} value={zoom} onChange={setZoom} accessibilityLabel="Map size" compact />
              </View>
            )}
          </View>
          <View style={styles.legend}>
            {plan.types.map((t) => (
              <TypeLine key={t.key} look={look.get(t.key)!} text={t.name} />
            ))}
            <View style={styles.marks}>
              <Text style={styles.small}>0/12 is channel 0, cue 12.</Text>
              {plan.matches
                .filter((m) => m.length_m > plan.shortest)
                .map((m) => (
                  <View key={m.length_m} style={styles.mark}>
                    <View style={[styles.tag, styles.tagLong, styles.tagKey]}>
                      <Text style={styles.tagText}>{m.length_m} m</Text>
                    </View>
                    <Text style={styles.small}>longer match</Text>
                  </View>
                ))}
              {plan.counts.splice ? (
                <View style={styles.mark}>
                  <View style={[styles.tag, styles.tagSplice, styles.tagKey]}>
                    <Text style={styles.tagText}>{small ? "+" : "1m+"}{units === "ft" ? '16"' : "0.4"}</Text>
                  </View>
                  <Text style={styles.small}>splice: {small ? "" : "1 m match and "}{units === "ft" ? "16 in" : "0.4 m"} more wire</Text>
                </View>
              ) : null}
              <View style={styles.mark}>
                <Ionicons name="checkmark-circle" size={14} color={COLORS.continuityText} />
                <Text style={styles.small}>wired</Text>
              </View>
            </View>
          </View>
          <View style={styles.cards}>{shown.map(card)}</View>
        </>
      ) : null}
      {loaded && !editing && current === null ? (
        <ConfirmButton
          label="Take every shell out of its tube"
          confirmLabel={`Tap to clear ${loaded} tubes`}
          icon="refresh"
          onConfirm={() => mutate([], (l) => clearTubes(l, show.id))}
          style={{ alignSelf: "flex-start" }}
        />
      ) : null}
      {angledRack ? <AngleSheet show={show} rack={angledRack} onClose={() => setAngled(null)} /> : null}
      {laying ? <LayoutSheet show={show} onClose={() => setLaying(false)} /> : null}
      {side !== null ? <SideSheet show={show} plan={plan} channel={side} onClose={() => setSide(null)} /> : null}
    </>
  );
}

/** One tube's wire in words: "2 m match", "1 m match, splice on 0.4 m". */
function cueWire(t: LoadedTube, u: Units): string {
  if (t.wire.base === null) return "no match left";
  return t.wire.splice > 0 ? `${t.wire.base} m match, splice on ${wireText(t.wire.splice, u)}` : `${t.wire.base} m match`;
}

function TypeLine({ look, text }: { look: { color: string; icon: IconName }; text: string }) {
  return (
    <View style={styles.typeLine}>
      <Ionicons name={look.icon} size={13} color={look.color} />
      <Text style={styles.typeText} numberOfLines={2}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  place: { gap: SPACE.sm, paddingTop: SPACE.sm, borderTopWidth: HAIRLINE, borderTopColor: COLORS.hairlineStrong },
  summary: { gap: SPACE.xs },
  big: { ...TYPE.title, color: COLORS.text },
  p: { ...TYPE.callout, color: COLORS.text2 },
  strong: { ...TYPE.callout, color: COLORS.text, fontWeight: "700" },
  small: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  warn: { ...TYPE.callout, color: COLORS.warningText },
  measure: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: TOUCH_MIN },
  fixRow: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 52, paddingVertical: SPACE.xs },
  tools: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm },
  toggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    minHeight: 52,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: "transparent",
  },
  toggleOn: { borderColor: COLORS.accent, backgroundColor: COLORS.surface3 },
  legend: { gap: SPACE.xs },
  marks: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.lg, rowGap: SPACE.xs, marginTop: SPACE.xs },
  mark: { flexDirection: "row", alignItems: "center", gap: 6 },
  typeLine: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  typeText: { ...TYPE.caption, color: COLORS.text2, flexShrink: 1 },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.lg, alignItems: "flex-start" },
  card: { backgroundColor: COLORS.surface1, borderRadius: RADIUS.lg, padding: PAD, gap: SPACE.sm },
  cardHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", paddingHorizontal: SPACE.xs },
  cardTitle: { ...TYPE.title, color: COLORS.text },
  // native ScrollViews grow by default: in the wrapping row that stretched the cards over what follows
  scroller: { flexGrow: 0, flexShrink: 0 },
  scroll: { flexGrow: 1, justifyContent: "center" },
  body: { flexDirection: "row", alignItems: "center", gap: GAP },
  end: { width: END_WIDTH, gap: GAP },
  edge: { ...TYPE.overline, fontSize: 11, color: COLORS.text3, textAlign: "center" },
  edgeFront: { color: COLORS.text, marginBottom: SPACE.xs },
  frontLine: { height: 3, borderRadius: 2, backgroundColor: COLORS.text2, marginVertical: 3 },
  module: {
    minHeight: TOUCH_MIN,
    alignSelf: "center",
    minWidth: 180,
    marginBottom: SPACE.xs,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.xs,
    borderWidth: 2,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentTint,
    alignItems: "center",
    justifyContent: "center",
  },
  moduleEnd: { minWidth: 0, width: END_WIDTH, minHeight: 96, paddingHorizontal: 2 },
  moduleText: { ...TYPE.callout, color: COLORS.text, fontWeight: "700", textAlign: "center" },
  tube: { flex: 1, borderRadius: RADIUS.xs, borderWidth: 1, borderColor: "transparent", backgroundColor: COLORS.surface2, justifyContent: "space-between", paddingTop: 2, overflow: "hidden" },
  tubeWired: { backgroundColor: COLORS.continuityTint, borderColor: COLORS.continuity },
  tubeEmpty: { backgroundColor: "transparent", borderStyle: "dashed", borderColor: COLORS.hairlineStrong },
  ring: { ...StyleSheet.absoluteFill, borderColor: COLORS.white, borderWidth: 3, borderRadius: RADIUS.xs - 1 },
  tubeDim: { opacity: 0.22 },
  tubeTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 4, height: 15 },
  tubeNum: { ...TYPE.caption, fontSize: 11, lineHeight: 14, color: COLORS.text2, textAlign: "center", ...TYPE.num },
  tubeCue: { ...TYPE.headline, fontSize: 16, lineHeight: 20, fontWeight: "800", color: COLORS.text, textAlign: "center", ...TYPE.num },
  tubeCueSmall: { fontSize: 12, lineHeight: 20 },
  tag: { minHeight: 17, alignItems: "center", justifyContent: "center" },
  tagKey: { paddingHorizontal: 6, borderRadius: 4 },
  tagLong: { backgroundColor: COLORS.text },
  tagSplice: { backgroundColor: COLORS.warning },
  tagNone: { backgroundColor: COLORS.armed },
  tagText: { fontSize: 12, lineHeight: 16, fontWeight: "800", color: COLORS.black, ...TYPE.num },
  tagSmall: { fontSize: 11 },
  tagQuiet: { color: COLORS.text3, fontWeight: "500" },
  detail: { gap: SPACE.xs, padding: SPACE.md, borderRadius: RADIUS.md, backgroundColor: COLORS.surface2 },
  detailTitle: { ...TYPE.headline, color: COLORS.text },
  buttons: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: SPACE.sm, marginTop: SPACE.xs },
  wiredBox: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: TOUCH_MIN, paddingRight: SPACE.md },
  sum: { gap: SPACE.xs, paddingHorizontal: SPACE.xs },
  choice: { flexDirection: "row", gap: SPACE.md, alignItems: "flex-start", padding: SPACE.md, borderRadius: RADIUS.md, borderWidth: 1, borderColor: COLORS.hairlineStrong },
  choiceOn: { borderColor: COLORS.accent },
  modRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: TOUCH_MIN, borderTopWidth: HAIRLINE, borderTopColor: COLORS.hairlineStrong, paddingTop: SPACE.xs, marginTop: SPACE.xs },
  side: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: 56, paddingHorizontal: SPACE.md, borderRadius: RADIUS.md, backgroundColor: COLORS.surface2, borderWidth: 1, borderColor: "transparent" },
  sideOn: { borderColor: COLORS.accent, backgroundColor: COLORS.surface3 },
  sideName: { ...TYPE.headline, color: COLORS.text, flex: 1 },
  sideMeta: { ...TYPE.caption, color: COLORS.text2, textAlign: "right" },
});
