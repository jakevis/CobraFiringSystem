/**
 * Archive and export on the show page.
 * - An archived show stays in the library (scenes, cue map, packing list)
 *   but claims no stock. "Archive as fired" also counts its pieces as fired
 *   in Stock, so stock stays true after the fireworks are gone.
 * - Unarchiving a fired show asks whether to put its fireworks back
 *   (a mistake) or keep them fired (fire it again: Stock shows what is short).
 * - Export show: one file with everything needed to recreate it. After
 *   exporting an archived show, it can be deleted from the bridge to make room.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useLibrary } from "../hooks/useLibrary";
import { APP_VERSION } from "../lib/appVersion";
import { saveTextFile } from "../lib/files";
import { deleteShowAndScenes, exportFileName, exportShow, exportText, kbText, libraryBytes, scenesOnlyIn } from "../library/exportDoc";
import { archiveShow, dateText, isArchived, Show, showStockPieces, todayIso, unarchiveShow } from "../library/model";
import { sceneKey, showKey, stockKey } from "../library/sync";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";
import { Sheet } from "./LibraryBits";
import { useToast } from "./Toast";
import { Button, ConfirmButton, Section, SectionBlock } from "./ui";

const pieces = (n: number) => `${n} piece${n === 1 ? "" : "s"}`;

/** Top of an archived show's page: what archived means, and Unarchive. */
export function ArchivedBanner({ show }: { show: Show }) {
  const [asking, setAsking] = useState(false);
  const { mutate } = useLibrary();
  if (!isArchived(show)) return null;
  const fired = typeof show.fired === "string";
  const n =
    fired && show.fired_pieces && typeof show.fired_pieces === "object"
      ? Object.values(show.fired_pieces).reduce((t, x) => t + (Number.isInteger(x) ? x : 0), 0)
      : 0;
  const unarchive = () => {
    if (fired) return setAsking(true);
    mutate([showKey(show.id)], (l) => unarchiveShow(l, show.id).lib);
  };
  return (
    <View style={styles.banner} accessibilityRole="summary">
      <View style={styles.bannerHead}>
        <Ionicons name="archive-outline" size={20} color={COLORS.text} />
        <Text style={styles.bannerTitle}>{fired ? `Archived · fired ${dateText(show.fired)}` : "Archived"}</Text>
      </View>
      <Text style={styles.bannerText}>
        {fired && n ? `Its ${pieces(n)} count as fired in Stock. ` : ""}This show claims no stock, so its fireworks are free for other shows. You can still view
        it, change it and send it.
      </Text>
      <Button label="Unarchive" icon="arrow-undo-outline" size="sm" onPress={unarchive} style={{ alignSelf: "flex-start" }} />
      {asking ? <UnarchiveSheet show={show} pieces={n} onClose={() => setAsking(false)} /> : null}
    </View>
  );
}

function UnarchiveSheet({ show, pieces: n, onClose }: { show: Show; pieces: number; onClose: () => void }) {
  const { mutate } = useLibrary();
  const go = (putBack: boolean) => {
    mutate([showKey(show.id)], (l) => {
      const r = unarchiveShow(l, show.id, putBack);
      return r.lib;
    });
    onClose();
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title={`Unarchive "${show.name}"`}
      footer={
        <View style={styles.footRow}>
          <Button label="Cancel" variant="plain" onPress={onClose} />
          <Button label="No, they were fired" onPress={() => go(false)} />
          <Button label="Yes, put them back" icon="arrow-undo-outline" variant="filled" onPress={() => go(true)} />
        </View>
      }
    >
      <Text style={styles.headline}>Put its fireworks back in stock?</Text>
      <Text style={styles.p}>Yes, if it was archived as fired by mistake: its {n ? pieces(n) : "pieces"} stop counting as fired.</Text>
      <Text style={styles.p}>
        No, if it really was fired on {dateText(show.fired)}: they stay fired, and Stock shows what you would need to buy to fire it again.
      </Text>
      <Text style={styles.small}>Either way the show claims its fireworks from stock again.</Text>
    </Sheet>
  );
}

function ArchiveSheet({ show, onClose }: { show: Show; onClose: () => void }) {
  const { lib, mutate } = useLibrary();
  const used = showStockPieces(lib, show.id);
  const n = Object.values(used).reduce((t, x) => t + x, 0);
  const go = (fired: boolean) => {
    const keys = [showKey(show.id), ...(fired ? Object.keys(used).map(stockKey) : [])];
    mutate(keys, (l) => archiveShow(l, show.id, fired ? todayIso() : null).lib);
    onClose();
  };
  return (
    <Sheet
      visible
      onClose={onClose}
      title={`Archive "${show.name}"`}
      footer={
        <View style={styles.footRow}>
          <Button label="Cancel" variant="plain" onPress={onClose} />
          <Button label="Archive" icon="archive-outline" onPress={() => go(false)} />
          <Button label="Archive as fired" icon="flame-outline" variant="filled" onPress={() => go(true)} />
        </View>
      }
    >
      <Text style={styles.p}>
        An archived show keeps its scenes, cue map and packing list, but claims no stock: its fireworks count as free for other shows.
      </Text>
      <Text style={styles.headline}>Did you fire it?</Text>
      <Text style={styles.p}>
        {n
          ? `Archive as fired counts its ${pieces(n)} as gone from stock (Stock shows them as fired, dated today). You can correct that in Stock, or put them back when you unarchive.`
          : "Its cues use nothing from Stock, so fired or not makes no difference to stock."}
      </Text>
    </Sheet>
  );
}

/** "Archive and export" section on the show page. */
export function ArchiveSection({ show, onGone }: { show: Show; onGone: () => void }) {
  const { lib, state, mutate } = useLibrary();
  const toast = useToast();
  const [archiving, setArchiving] = useState(false);
  const [exported, setExported] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const archived = isArchived(show);

  const doExport = async () => {
    const doc = exportShow(lib, show.id, { appVersion: APP_VERSION, rev: state.baseRev });
    if (!doc) return;
    const name = exportFileName("show", show.name);
    setBusy(true);
    try {
      const saved = await saveTextFile(name, exportText(doc));
      if (saved) {
        setExported(name);
        toast.show({ kind: "success", title: `Exported "${show.name}"`, detail: name });
      }
    } catch (e) {
      toast.show({ kind: "error", title: "Could not export", detail: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const onlyHere = scenesOnlyIn(lib, show.id);
  const frees = libraryBytes(lib) - libraryBytes(deleteShowAndScenes(lib, show.id));
  const remove = () => {
    mutate([showKey(show.id), ...onlyHere.map((s) => sceneKey(s.id))], (l) => deleteShowAndScenes(l, show.id));
    onGone();
  };

  return (
    <Section
      title="Archive and export"
      footer="Export saves the show, its scenes, the stock it uses and its modules as one file. Import file (Library) brings it back, here or on another device."
    >
      <SectionBlock>
        {!archived && typeof show.last_fired === "string" ? <Text style={styles.small}>Last fired {dateText(show.last_fired)}.</Text> : null}
        <View style={styles.row}>
          {archived ? null : <Button label="Archive show" icon="archive-outline" onPress={() => setArchiving(true)} />}
          <Button label="Export show" icon="share-outline" onPress={() => void doExport()} loading={busy} />
        </View>
        {exported && archived ? (
          <View style={styles.exported}>
            <Text style={styles.p}>
              Exported to {exported}. To make room on the bridge, delete the show
              {onlyHere.length ? ` and its ${onlyHere.length} scene${onlyHere.length === 1 ? "" : "s"}` : ""} from it (about {kbText(frees)}). Keep that file:
              importing it is the only way to bring the show back.
            </Text>
            <ConfirmButton
              label="Delete from the bridge"
              confirmLabel="Tap to delete"
              icon="trash-outline"
              onConfirm={remove}
              style={{ alignSelf: "flex-start" }}
            />
          </View>
        ) : null}
      </SectionBlock>
      {archiving ? <ArchiveSheet show={show} onClose={() => setArchiving(false)} /> : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  banner: { gap: SPACE.sm, padding: SPACE.md, borderRadius: RADIUS.md, backgroundColor: COLORS.surface2, borderWidth: 1, borderColor: COLORS.hairlineStrong },
  bannerHead: { flexDirection: "row", gap: SPACE.sm, alignItems: "center" },
  bannerTitle: { ...TYPE.headline, color: COLORS.text, flex: 1 },
  bannerText: { ...TYPE.callout, color: COLORS.text2 },
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap", justifyContent: "flex-end" },
  headline: { ...TYPE.headline, color: COLORS.text },
  p: { ...TYPE.callout, color: COLORS.text2 },
  small: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  row: { flexDirection: "row", gap: SPACE.sm, flexWrap: "wrap" },
  exported: { gap: SPACE.sm, padding: SPACE.md, borderRadius: RADIUS.md, backgroundColor: COLORS.warningTint },
});
