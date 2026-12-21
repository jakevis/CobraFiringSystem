/**
 * Saving and opening a text file (export and import of the library).
 * - Web: a download, and a file chooser (or a file dropped on the page).
 * - iPhone / iPad: the file is written to the app's cache folder and handed
 *   to the share sheet (React Native's Share, as the packing list uses),
 *   where "Save to Files", AirDrop or Mail keep it; opening uses the system
 *   document picker (expo-document-picker) and reads it with expo-file-system.
 */
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { Platform, Share } from "react-native";

export interface PickedFile {
  name: string;
  text: string;
}

/** Saves (web: downloads) or shares (native) a text file. False when the person cancelled the share sheet. */
export async function saveTextFile(name: string, text: string, mime = "application/json"): Promise<boolean> {
  if (Platform.OS === "web") {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return true;
  }
  const file = new File(Paths.cache, name);
  if (file.exists) file.delete();
  file.create();
  file.write(text);
  const res = await Share.share(Platform.OS === "ios" ? { url: file.uri, title: name } : { message: text, title: name });
  return res.action !== Share.dismissedAction;
}

/** Web: a file chooser for JSON (and text) files. */
function pickWeb(): Promise<PickedFile | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json,.txt,text/plain";
    input.style.display = "none";
    input.onchange = () => {
      const f = input.files?.[0];
      input.remove();
      if (!f) return resolve(null);
      void f.text().then(
        (text) => resolve({ name: f.name, text }),
        () => resolve(null),
      );
    };
    // a cancelled chooser fires no change: the window gets focus back
    window.addEventListener("focus", () => setTimeout(() => (input.files?.length ? null : resolve(null)), 1000), { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

/** Lets the person pick a file and reads it as text. Null when cancelled. */
export async function pickTextFile(): Promise<PickedFile | null> {
  if (Platform.OS === "web") return pickWeb();
  const res = await DocumentPicker.getDocumentAsync({ type: ["application/json", "text/plain", "*/*"], copyToCacheDirectory: true, multiple: false });
  if (res.canceled || !res.assets?.length) return null;
  const asset = res.assets[0];
  const text = await new File(asset.uri).text();
  return { name: asset.name, text };
}

/** Web: reads a file dropped on the page. */
export async function droppedFile(e: { dataTransfer?: DataTransfer | null }): Promise<PickedFile | null> {
  const f = e.dataTransfer?.files?.[0];
  if (!f) return null;
  return { name: f.name, text: await f.text() };
}
