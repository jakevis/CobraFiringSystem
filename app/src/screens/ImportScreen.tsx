/**
 * Import: a file (an export of a show or the whole library, picked with the
 * document picker, chosen or dropped on the web) or pasted text. An export
 * file, as a file or pasted, goes through the export merge
 * (components/ExportImport.tsx). Otherwise it is a paste import: the person asks an AI assistant to turn an order sheet (or
 * a wiring plan, or scene ideas) into a Cobra Bridge import, and pastes the
 * answer here. The import is found in the text, applied as "Add items" or
 * "Replace with" to a copy, previewed per section with warnings and
 * errors, and applied as one library edit (saved through the sync engine
 * like any other edit, so it works offline too).
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useEffect, useMemo, useState } from "react";
import { Platform, StyleSheet, Text, TextInput, View } from "react-native";

import { ExportImportPanel } from "../components/ExportImport";
import { ChipGrid, ConflictBanner, SaveState } from "../components/LibraryBits";
import { droppedFile, pickTextFile, PickedFile } from "../lib/files";
import { isArchived } from "../library/model";
import { kbText, readExport } from "../library/exportDoc";
import { Screen } from "../components/Screen";
import { Button, Chip, Section, Tap } from "../components/ui";
import { useLayout } from "../hooks/useLayout";
import { useLibrary } from "../hooks/useLibrary";
import { applyImport, changeTotals, findImport, ImportDoc, ImportMode, MODE_TEXT, needsShow, SECTION_TITLE, SectionChange } from "../library/importDoc";
import type { LibraryStackParamList } from "../navigation/LibraryStack";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";

type Props = NativeStackScreenProps<LibraryStackParamList, "Import">;

/** Web only: React Native has no clipboard without a native module; typing or long-press Paste works everywhere. */
const clipboard: { readText: () => Promise<string> } | null =
  Platform.OS === "web" && typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.readText === "function" ? navigator.clipboard : null;

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function Names({ label, names, tone }: { label: string; names: string[]; tone: "ok" | "neutral" | "warning" }) {
  const [open, setOpen] = useState(false);
  if (!names.length) return null;
  return (
    <View style={styles.names}>
      <Tap onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.namesHead} hitSlop={4}>
        <Chip text={`${names.length} ${label}`} tone={tone} size="md" />
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color={COLORS.text3} />
      </Tap>
      {open ? (
        <Text style={styles.nameList} selectable>
          {names.join("\n")}
        </Text>
      ) : null}
    </View>
  );
}

function SectionPreview({ c, mode }: { c: SectionChange; mode: ImportMode }) {
  const nothing = !c.added.length && !c.updated.length && !c.removed.length;
  return (
    <View style={styles.secRow}>
      <Text style={styles.secTitle}>{SECTION_TITLE[c.section]}</Text>
      <View style={styles.chips}>
        <Names label="added" names={c.added} tone="ok" />
        <Names label="updated" names={c.updated} tone="neutral" />
        <Names label={mode === "replace" ? "removed" : "replaced"} names={c.removed} tone="warning" />
        {nothing ? <Text style={styles.muted}>No change</Text> : null}
        {c.unchanged ? <Text style={styles.muted}>{c.unchanged} already the same</Text> : null}
      </View>
      {mode === "add" && c.removed.length ? (
        <Text style={styles.muted}>
          {c.section === "modules" ? "A pasted module covers their channels." : c.section === "inventory" ? "A pasted cue entry takes their channel and cue." : ""}
        </Text>
      ) : null}
    </View>
  );
}

function Done({ summary, hasStock, onStock, onAnother }: { summary: string; hasStock: boolean; onStock: () => void; onAnother: () => void }) {
  return (
    <Section title="Imported">
      <View style={styles.done}>
        <View style={styles.doneHead}>
          <Ionicons name="checkmark-circle" size={24} color={COLORS.continuityText} />
          <Text style={styles.doneText}>{summary}</Text>
        </View>
        <SaveState />
        <View style={styles.buttons}>
          {hasStock ? <Button label="Open Stock" icon="cube-outline" variant="filled" onPress={onStock} /> : <Button label="Back to the library" variant="filled" onPress={onStock} />}
          <Button label="Paste another" icon="clipboard-outline" onPress={onAnother} />
        </View>
      </View>
    </Section>
  );
}

export function ImportPanel({ onDone, onShows, pickAtOnce }: { onDone: (openStock: boolean) => void; onShows: () => void; pickAtOnce?: boolean }) {
  const { lib, mutate } = useLibrary();
  const [typed, setTyped] = useState("");
  const [file, setFile] = useState<PickedFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const text = file ? file.text : typed;
  const setText = (t: string) => {
    setFile(null);
    setTyped(t);
  };
  const openPicker = () =>
    pickTextFile().then(
      (f) => {
        if (f) setFile(f);
      },
      (e: unknown) => setFileError(`Could not open the file: ${e instanceof Error ? e.message : String(e)}`),
    );
  const pickFile = () => {
    setFileError(null);
    void openPicker();
  };
  useEffect(() => {
    if (pickAtOnce) void openPicker();
    // once, when opened with Import file
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Web: a file dropped anywhere on the page.
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      void droppedFile(e).then((f) => f && setFile(f));
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
  const exported = useMemo(() => (text.trim() ? readExport(text) : null), [text]);
  const isExport = exported !== null && exported.ok !== "not-export";
  const [mode, setMode] = useState<ImportMode>("add");
  const [clipError, setClipError] = useState<string | null>(null);
  const [done, setDone] = useState<{ summary: string; hasStock: boolean } | null>(null);
  const found = useMemo(() => (text.trim() && !isExport ? findImport(text) : null), [text, isExport]);
  const doc: ImportDoc | null = found?.ok ? found.doc : null;
  // Cue maps (inventory, positions, module positions) go into one show: the import's, or picked here.
  const [showChoice, setShowChoice] = useState<string | null>(null);
  const pick = showChoice && lib.shows.some((s) => s.id === showChoice) ? showChoice : null;
  const result = useMemo(() => (doc ? applyImport(lib, doc, mode, pick) : null), [lib, doc, mode, pick]);
  const perShow = doc ? needsShow(doc, lib) : false;

  const paste = async () => {
    setClipError(null);
    try {
      const t = await clipboard!.readText();
      if (!t.trim()) setClipError("The clipboard is empty.");
      else setText(t);
    } catch {
      setClipError("The browser did not allow reading the clipboard. Long-press (or right-click) in the box and choose Paste.");
    }
  };

  const apply = () => {
    if (!doc || !result || result.errors.length || !result.keys.length) return;
    const t = changeTotals(result.changes);
    mutate(result.keys, (l) => applyImport(l, doc, mode, pick).lib);
    setDone({
      summary: `${MODE_TEXT[mode].title}: ${t.added} added, ${t.updated} updated, ${t.removed} ${mode === "replace" ? "removed" : "replaced"}${result.show ? `; cue map in ${result.show.name}` : ""}.`,
      hasStock: !!doc.sections.stock,
    });
  };

  if (done) {
    return (
      <Done
        summary={done.summary}
        hasStock={done.hasStock}
        onStock={() => onDone(done.hasStock)}
        onAnother={() => {
          setDone(null);
          setText("");
          setMode("add");
          setShowChoice(null);
        }}
      />
    );
  }

  const sections = doc ? Object.keys(doc.sections) : [];
  const blocked = !result || result.errors.length > 0 || result.keys.length === 0;

  return (
    <>
      <Section title="1 · A file, or paste">
        <View style={styles.block}>
          <View style={styles.buttons}>
            <Button label="Choose a file" icon="document-outline" variant={file ? "tinted" : "filled"} onPress={pickFile} />
            {Platform.OS === "web" ? <Text style={styles.hint}>or drop one on this page</Text> : null}
          </View>
          {fileError ? <Text style={styles.error}>{fileError}</Text> : null}
          {file ? (
            <View style={styles.fileRow}>
              <Ionicons name="document-text-outline" size={20} color={COLORS.text2} />
              <Text style={styles.fileName} numberOfLines={2}>
                {file.name} · {kbText(file.text.length)}
              </Text>
              <Button label="Clear" variant="plain" size="sm" onPress={() => setFile(null)} />
            </View>
          ) : null}
          {file ? null : (
            <>
              <Text style={styles.hint}>A file exported from this app (a show or the whole library), or paste an AI assistant&apos;s answer or an export below.</Text>
              <TextInput
                value={typed}
                onChangeText={setText}
                multiline
                placeholder="Paste the assistant's whole answer here"
                placeholderTextColor={COLORS.text3}
                autoCorrect={false}
                autoCapitalize="none"
                spellCheck={false}
                accessibilityLabel="Import text"
                style={styles.box}
                textAlignVertical="top"
              />
              <View style={styles.buttons}>
                {clipboard ? <Button label="Paste from clipboard" icon="clipboard-outline" onPress={() => void paste()} /> : null}
                {typed && !file ? <Button label="Clear" variant="plain" onPress={() => setText("")} /> : null}
              </View>
              {clipError ? <Text style={styles.error}>{clipError}</Text> : null}
              <Text style={styles.hint}>
                Ask any AI assistant to turn your order sheet into a Cobra Bridge import (it can use the cobra-library skill in the project on GitHub), then paste its
                answer here.
              </Text>
            </>
          )}
          {exported && exported.ok === false ? (
            <View style={styles.errorBox} accessibilityRole="alert">
              <Ionicons name="close-circle" size={18} color={COLORS.armedText} />
              <Text style={styles.error}>{exported.error}</Text>
            </View>
          ) : null}
          {found && !found.ok ? (
            <View style={styles.errorBox} accessibilityRole="alert">
              <Ionicons name="close-circle" size={18} color={COLORS.armedText} />
              <Text style={styles.error}>{found.error}</Text>
            </View>
          ) : null}
          {doc ? (
            <Text style={styles.found}>
              <Ionicons name="checkmark-circle" size={15} color={COLORS.continuityText} /> Found an import
              {doc.source ? ` (${doc.source})` : ""}: {sections.map((k) => `${SECTION_TITLE[k as keyof typeof SECTION_TITLE]} ${doc.sections[k as keyof typeof doc.sections]!.length}`).join(", ")}.
            </Text>
          ) : null}
        </View>
      </Section>

      {exported && exported.ok === true ? (
        <ExportImportPanel
          key={text.length + (file?.name ?? "")}
          file={exported.file}
          fileName={file?.name ?? null}
          onDone={onShows}
          onAnother={() => {
            setFile(null);
            setTyped("");
          }}
        />
      ) : null}
      {doc && result ? (
        <>
          <Section title="2 · How">
            {(["add", "replace"] as const).map((m) => (
              <Tap
                key={m}
                onPress={() => setMode(m)}
                accessibilityRole="radio"
                accessibilityState={{ selected: mode === m }}
                accessibilityLabel={`${MODE_TEXT[m].title}. ${MODE_TEXT[m].line}`}
                style={styles.mode}
              >
                <Ionicons name={mode === m ? "radio-button-on" : "radio-button-off"} size={22} color={mode === m ? COLORS.accent : COLORS.text3} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.modeTitle}>{MODE_TEXT[m].title}</Text>
                  <Text style={styles.modeLine}>{MODE_TEXT[m].line}</Text>
                </View>
              </Tap>
            ))}
            {perShow ? (
              <View style={styles.block}>
                {lib.shows.length > 1 ? (
                  <>
                    <Text style={styles.modeTitle}>Into the cue map of</Text>
                    <ChipGrid
                      options={lib.shows.filter((s) => !isArchived(s) || s.id === (pick ?? result.show?.id)).map((s) => s.id)}
                      value={pick ?? result.show?.id ?? null}
                      onChange={setShowChoice}
                      label={(id) => lib.shows.find((s) => s.id === id)?.name ?? id}
                      accessibilityLabel="Show the cue map goes into"
                    />
                    <Text style={styles.hint}>
                      {doc.show && !pick ? `The import names "${doc.show}". ` : ""}Each show has its own cue map; stock, scenes and modules are shared.
                    </Text>
                  </>
                ) : result.show ? (
                  <Text style={styles.hint}>
                    Cue map goes into {result.show.name}
                    {lib.shows.length === 0 ? " (a new show)" : ""}.
                  </Text>
                ) : null}
              </View>
            ) : null}
          </Section>

          <Section title="3 · What will change">
            {result.changes.map((c) => (
              <SectionPreview key={c.section} c={c} mode={mode} />
            ))}
          </Section>

          {result.errors.length ? (
            <Section title={`Cannot apply · ${plural(result.errors.length, "problem")}`}>
              <View style={styles.block}>
                {result.errors.map((e, i) => (
                  <Text key={i} style={styles.error}>
                    {e}
                  </Text>
                ))}
                <Text style={styles.hint}>Nothing has been changed. Ask the assistant to fix these and paste its new answer.</Text>
              </View>
            </Section>
          ) : null}

          {result.warnings.length ? (
            <Section title={`Warnings · ${result.warnings.length}`} footer="Warnings do not stop the import.">
              <View style={styles.block}>
                <WarningList warnings={result.warnings} />
              </View>
            </Section>
          ) : null}

          <View style={styles.applyRow}>
            <Button label="Apply" icon="checkmark" variant="filled" size="lg" onPress={apply} disabled={blocked} style={{ minWidth: 180 }} />
            <Text style={styles.muted}>
              {result.errors.length
                ? "Fix the problems above first."
                : result.keys.length === 0
                  ? "Nothing would change."
                  : "One change to the library, saved to the bridge like any edit."}
            </Text>
          </View>
        </>
      ) : null}
    </>
  );
}

function WarningList({ warnings }: { warnings: string[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? warnings : warnings.slice(0, 5);
  return (
    <>
      {shown.map((w, i) => (
        <Text key={i} style={styles.warn}>
          {w}
        </Text>
      ))}
      {warnings.length > 5 ? <Button label={all ? "Show fewer" : `Show all ${warnings.length}`} size="sm" variant="plain" onPress={() => setAll(!all)} style={{ alignSelf: "flex-start" }} /> : null}
    </>
  );
}

export default function ImportScreen({ navigation, route }: Props) {
  const { tablet } = useLayout();
  const [pickAtOnce] = useState(() => route.params?.pick === true);
  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate("LibraryHome", undefined));
  return (
    <Screen title="Import" subtitle="A file, or an AI assistant's answer" onBack={back} maxWidth={tablet ? 900 : undefined}>
      <ConflictBanner />
      <ImportPanel
        pickAtOnce={pickAtOnce}
        onDone={(stock) => navigation.navigate("LibraryHome", { tab: stock ? "Stock" : "Scenes" })}
        onShows={() => navigation.navigate("LibraryHome", { tab: "Shows" })} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  block: { paddingVertical: SPACE.md, gap: SPACE.sm },
  box: {
    minHeight: 180,
    maxHeight: 360,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.hairlineStrong,
    backgroundColor: COLORS.surface2,
    color: COLORS.text,
    padding: SPACE.md,
    ...TYPE.mono,
    fontSize: 13,
  },
  buttons: { flexDirection: "row", gap: SPACE.sm, flexWrap: "wrap", alignItems: "center" },
  fileRow: { flexDirection: "row", gap: SPACE.sm, alignItems: "center", padding: SPACE.sm, borderRadius: RADIUS.md, backgroundColor: COLORS.surface2 },
  fileName: { ...TYPE.callout, color: COLORS.text, flex: 1 },
  hint: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  found: { ...TYPE.callout, color: COLORS.continuityText },
  errorBox: { flexDirection: "row", gap: SPACE.sm, alignItems: "flex-start" },
  error: { ...TYPE.callout, color: COLORS.armedText, flexShrink: 1 },
  warn: { ...TYPE.callout, color: COLORS.warningText },
  muted: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  mode: { flexDirection: "row", gap: SPACE.md, alignItems: "flex-start", paddingVertical: SPACE.md },
  modeTitle: { ...TYPE.headline, color: COLORS.text },
  modeLine: { ...TYPE.callout, color: COLORS.text2 },
  secRow: { paddingVertical: SPACE.md, gap: SPACE.xs },
  secTitle: { ...TYPE.headline, color: COLORS.text },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, alignItems: "flex-start" },
  names: { gap: SPACE.xs, maxWidth: "100%" },
  namesHead: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 36 },
  nameList: { ...TYPE.callout, color: COLORS.text2, paddingLeft: SPACE.sm },
  applyRow: { gap: SPACE.sm, alignItems: "flex-start" },
  done: { paddingVertical: SPACE.md, gap: SPACE.md },
  doneHead: { flexDirection: "row", gap: SPACE.sm, alignItems: "center" },
  doneText: { ...TYPE.headline, color: COLORS.text, flex: 1 },
});
