/**
 * Importing an export file (a show or the whole library): what is in it,
 * what happens to each item (added, already here, added as a copy, kept as
 * it is here), a Replace choice per item that differs, the warnings and the
 * size on the bridge, then one library edit. Rules: library/exportDoc.ts.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useLibrary } from "../hooks/useLibrary";
import {
  applyExportFile,
  EXPORT_SECTION_TITLE,
  EXPORT_SECTIONS,
  ExportFile,
  ExportImportResult,
  kbText,
  libraryBytes,
  PlanItem,
  planSummary,
  replaceWholeLibrary,
} from "../library/exportDoc";
import { dateText } from "../library/model";
import { COLORS, SPACE, TYPE } from "../theme";
import { Sheet } from "./LibraryBits";
import { Button, Chip, Section, SectionBlock, Tap } from "./ui";

const DEFAULT_MAX_BYTES = 126976;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One line for what happens to an item. */
function itemLine(i: PlanItem): string {
  if (i.status === "new") return "New: added";
  if (i.status === "same") return i.matchedBy === "name" ? `Already here (as "${i.existing}"): skipped` : "Already here: skipped";
  const here = i.section === "modules" ? `${i.existing} is here` : `Different from "${i.existing}" here`;
  if (i.action === "replace")
    return i.section === "stock" ? `${here}: replaced by the file's (your owned and fired counts kept)` : `${here}: replaced by the file's`;
  if (i.action === "copy") return `${here}: added as "${i.copyName}"`;
  return `${here}: yours kept`;
}

function ItemRow({ item, replaced, onToggle }: { item: PlanItem; replaced: boolean; onToggle: () => void }) {
  const tone = item.status === "new" ? "ok" : item.status === "same" ? "neutral" : "warning";
  return (
    <View style={styles.itemRow}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={styles.itemName} numberOfLines={2}>
          {item.name}
        </Text>
        <Text style={[styles.itemLine, item.status === "differs" && { color: COLORS.warningText }]}>{itemLine(item)}</Text>
      </View>
      {item.canReplace ? (
        <Button
          label={replaced ? (item.section === "scenes" || item.section === "shows" ? "Add as a copy" : "Keep yours") : "Replace"}
          size="sm"
          variant={replaced ? "tinted" : "plain"}
          onPress={onToggle}
          accessibilityLabel={`${replaced ? "Undo replace for" : "Replace"} ${item.name}`}
        />
      ) : (
        <Chip text={item.status === "new" ? "New" : "Same"} tone={tone} size="sm" />
      )}
    </View>
  );
}

function SectionItems({ title, items, replace, toggle }: { title: string; items: PlanItem[]; replace: Set<string>; toggle: (k: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = items.filter((i) => i.status !== "same");
  const same = items.length - shown.length;
  const list = all ? shown : shown.slice(0, 12);
  return (
    <Section title={`${title} · ${items.length}`}>
      {list.map((i) => (
        <ItemRow key={i.key} item={i} replaced={replace.has(i.key)} onToggle={() => toggle(i.key)} />
      ))}
      {shown.length > list.length ? (
        <Button label={`Show all ${shown.length}`} size="sm" variant="plain" onPress={() => setAll(true)} style={{ alignSelf: "flex-start" }} />
      ) : null}
      {same ? (
        <Text style={[styles.muted, styles.sameLine]}>
          {same === items.length
            ? same === 1
              ? "Already here: nothing to do."
              : `All ${same} already here: nothing to do.`
            : `${same} more already here: skipped.`}
        </Text>
      ) : null}
    </Section>
  );
}

export function ExportImportPanel({
  file,
  fileName,
  onDone,
  onAnother,
}: {
  file: ExportFile;
  fileName: string | null;
  onDone: () => void;
  onAnother: () => void;
}) {
  const { lib, state, mutate } = useLibrary();
  const [replace, setReplace] = useState<Set<string>>(new Set());
  const [whole, setWhole] = useState(false);
  const [confirmWhole, setConfirmWhole] = useState(false);
  const [done, setDone] = useState<{ summary: string; warnings: string[] } | null>(null);
  const max = state.maxBytes ?? DEFAULT_MAX_BYTES;
  const libEmpty = !lib.shows.length && !lib.scenes.length && !(lib.stock ?? []).length && !(lib.modules ?? []).length;
  const result: ExportImportResult = useMemo(
    () => (whole ? replaceWholeLibrary(lib, file, max) : applyExportFile(lib, file, replace, max)),
    [lib, file, replace, whole, max],
  );
  const toggle = (k: string) => {
    const next = new Set(replace);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setReplace(next);
  };
  const what = file.kind === "show" ? `Show "${file.showName ?? file.lib.shows[0]?.name ?? "?"}"` : "A whole library";
  const contents = [
    plural(file.lib.shows.length, "show"),
    plural(file.lib.scenes.length, "scene"),
    plural(file.lib.stock?.length ?? 0, "stock item"),
    plural(file.lib.modules?.length ?? 0, "module"),
  ].join(", ");
  const nothing = !result.keys.length;

  const apply = () => {
    if (result.errors.length || nothing) return;
    const fresh = whole ? replaceWholeLibrary(lib, file, max) : applyExportFile(lib, file, replace, max);
    mutate(fresh.keys, (l) => (whole ? replaceWholeLibrary(l, file, max) : applyExportFile(l, file, replace, max)).lib);
    setDone({ summary: whole ? `The library was replaced by the file's: ${contents}.` : `Imported: ${planSummary(fresh.items)}.`, warnings: fresh.warnings });
    setConfirmWhole(false);
  };

  if (done) {
    return (
      <Section title="Imported">
        <SectionBlock>
          <View style={styles.doneHead}>
            <Ionicons name="checkmark-circle" size={24} color={COLORS.continuityText} />
            <Text style={styles.doneText}>{done.summary}</Text>
          </View>
          {done.warnings.length ? (
            <View style={{ gap: SPACE.xs }}>
              <Text style={styles.headline}>Worth checking</Text>
              {done.warnings.map((w, i) => (
                <Text key={i} style={styles.warn}>
                  {w}
                </Text>
              ))}
            </View>
          ) : null}
          <Text style={styles.muted}>
            On the bridge: {kbText(libraryBytes(lib))} of {kbText(max)} used.
          </Text>
          <View style={styles.buttons}>
            <Button label="Open Shows" icon="albums-outline" variant="filled" onPress={onDone} />
            <Button label="Import another" icon="document-outline" onPress={onAnother} />
          </View>
        </SectionBlock>
      </Section>
    );
  }

  return (
    <>
      <Section title="2 · In the file">
        <SectionBlock>
          <Text style={styles.found}>
            <Ionicons name="checkmark-circle" size={15} color={COLORS.continuityText} /> {what}
            {file.exported ? `, exported ${dateText(file.exported)}` : ""}
            {file.appVersion ? ` (app ${file.appVersion})` : ""}.
          </Text>
          <Text style={styles.p}>{contents}.</Text>
          {fileName ? <Text style={styles.muted}>{fileName}</Text> : null}
          {file.kind === "library" && !libEmpty ? (
            <View style={{ gap: SPACE.xs }}>
              {([false, true] as const).map((w) => (
                <Tap key={String(w)} onPress={() => setWhole(w)} accessibilityRole="radio" accessibilityState={{ selected: whole === w }} style={styles.mode}>
                  <Ionicons name={whole === w ? "radio-button-on" : "radio-button-off"} size={22} color={whole === w ? COLORS.accent : COLORS.text3} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.headline}>{w ? "Replace the whole library" : "Add what is missing"}</Text>
                    <Text style={styles.p}>
                      {w
                        ? "Everything here is replaced by the file. Shows, scenes and stock that are not in the file are gone."
                        : "New items are added; nothing here is overwritten unless you pick Replace for it."}
                    </Text>
                  </View>
                </Tap>
              ))}
            </View>
          ) : null}
        </SectionBlock>
      </Section>

      {whole ? (
        <Section title="3 · What will happen">
          <SectionBlock>
            <Text style={styles.warnStrong}>
              The library now has {plural(lib.shows.length, "show")}, {plural(lib.scenes.length, "scene")} and {plural(lib.stock?.length ?? 0, "stock item")}.
              All of it is replaced by the file&apos;s {contents}.
            </Text>
          </SectionBlock>
        </Section>
      ) : (
        <>
          <Text style={styles.stepTitle}>3 · What will happen: {planSummary(result.items)}</Text>
          {EXPORT_SECTIONS.map((sec) => {
            const items = result.items.filter((i) => i.section === sec);
            return items.length ? <SectionItems key={sec} title={EXPORT_SECTION_TITLE[sec]} items={items} replace={replace} toggle={toggle} /> : null;
          })}
          {result.items.some((i) => i.section === "stock" && i.status === "new") && file.kind === "show" ? (
            <Text style={styles.muted}>New stock items come with the counts in the file. Stock already here keeps your owned and fired counts.</Text>
          ) : null}
        </>
      )}

      {result.errors.length ? (
        <Section title={`Cannot import · ${plural(result.errors.length, "problem")}`}>
          <SectionBlock>
            {result.errors.map((e, i) => (
              <Text key={i} style={styles.error}>
                {e}
              </Text>
            ))}
            <Text style={styles.muted}>Nothing has been changed.</Text>
          </SectionBlock>
        </Section>
      ) : null}
      {result.warnings.length ? (
        <Section title={`Warnings · ${result.warnings.length}`} footer="Warnings do not stop the import.">
          <SectionBlock>
            {result.warnings.slice(0, 8).map((w, i) => (
              <Text key={i} style={styles.warn}>
                {w}
              </Text>
            ))}
            {result.warnings.length > 8 ? <Text style={styles.muted}>and {result.warnings.length - 8} more.</Text> : null}
          </SectionBlock>
        </Section>
      ) : null}

      <View style={styles.applyRow}>
        <Button
          label={whole ? "Replace the whole library" : "Import"}
          icon={whole ? "warning-outline" : "checkmark"}
          variant={whole ? "danger" : "filled"}
          size="lg"
          onPress={() => (whole ? setConfirmWhole(true) : apply())}
          disabled={result.errors.length > 0 || nothing}
          style={{ minWidth: 180 }}
        />
        <Text style={styles.muted}>
          {result.errors.length
            ? "Fix the problems above first."
            : nothing
              ? "Nothing to import: everything in the file is already here."
              : `One change to the library. On the bridge after: ${kbText(result.bytes)} of ${kbText(max)}.`}
        </Text>
      </View>
      {confirmWhole ? (
        <Sheet
          visible
          onClose={() => setConfirmWhole(false)}
          title="Replace the whole library?"
          footer={
            <View style={styles.footRow}>
              <Button label="Cancel" variant="plain" onPress={() => setConfirmWhole(false)} />
              <Button label="Replace everything" icon="warning-outline" variant="danger" onPress={apply} />
            </View>
          }
        >
          <Text style={styles.p}>
            The library on the bridge and this device ({plural(lib.shows.length, "show")}, {plural(lib.scenes.length, "scene")},{" "}
            {plural(lib.stock?.length ?? 0, "stock item")}) is replaced by the file&apos;s ({contents}).
          </Text>
          <Text style={styles.warnStrong}>Anything not in the file is gone. Export the library first if you may want it back.</Text>
        </Sheet>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  itemRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 52, paddingVertical: SPACE.xs },
  itemName: { ...TYPE.headline, color: COLORS.text },
  itemLine: { ...TYPE.caption, color: COLORS.text2, fontWeight: "400" },
  muted: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  p: { ...TYPE.callout, color: COLORS.text2 },
  headline: { ...TYPE.headline, color: COLORS.text },
  found: { ...TYPE.callout, color: COLORS.continuityText },
  warn: { ...TYPE.callout, color: COLORS.warningText },
  warnStrong: { ...TYPE.headline, color: COLORS.warningText },
  error: { ...TYPE.callout, color: COLORS.armedText },
  mode: { flexDirection: "row", gap: SPACE.md, alignItems: "flex-start", paddingVertical: SPACE.sm },
  stepTitle: { ...TYPE.caption, color: COLORS.text2, textTransform: "uppercase", letterSpacing: 0.5, paddingHorizontal: SPACE.xs },
  applyRow: { gap: SPACE.sm, alignItems: "flex-start" },
  buttons: { flexDirection: "row", gap: SPACE.sm, flexWrap: "wrap", alignItems: "center" },
  doneHead: { flexDirection: "row", gap: SPACE.sm, alignItems: "center" },
  doneText: { ...TYPE.headline, color: COLORS.text, flex: 1 },
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap", justifyContent: "flex-end" },
  sameLine: { paddingVertical: SPACE.md },
});
