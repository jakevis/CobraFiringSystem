/**
 * Sending a show to the remote, the part that outlives the send sheet:
 *
 * - `useDrive`: the bridge's drive state (`GET /api/drive`), shared by every
 *   screen that shows it, read when such a screen is in front and every 15 s
 *   while it stays there (never more often than every 5 s in all). The last
 *   answer is kept while the bridge is out of reach (it is, while cabled to
 *   the remote), so a pending load stays on screen.
 * - `PendingLoadCard`: while the bridge is armed to be a USB drive at the
 *   next power-up, "Load waiting for the remote" with the steps, "Check the
 *   remote" and "Cancel the load". On the show page and on Status.
 * - `useLoadCheck` and `LoadCheckResult`: "Check the remote" (did the remote
 *   read the file; does what it holds match the show), used by the card and
 *   the send sheet, which also runs it by itself once a remote it restarted
 *   is back (screens/ShowEditor.tsx).
 * - `RemoteHoldsLine`: on the show page, whether the remote holds this show,
 *   from the scripts list the app already reads.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useIsFocused } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";

import { readScriptsCommand } from "../api/commands";
import type { DriveState } from "../api/library";
import { TransportError } from "../api/transport";
import { useBridge } from "../hooks/useBridge";
import { useLibrary } from "../hooks/useLibrary";
import { useNow } from "../hooks/useNow";
import { useScripts } from "../hooks/useScripts";
import { showScenes } from "../library/csv";
import type { Scene, Show } from "../library/model";
import { compareWithRemote, remoteHolds, remoteHoldsText } from "../library/remoteCheck";
import { formatAge } from "../lib/format";
import { STALE_MS } from "../lib/safety";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";
import { useToast } from "./Toast";
import { Button, ConfirmButton, EmptyState, IconButton } from "./ui";

// ---------------------------------------------------------------- drive state store

interface DriveStore {
  drive: DriveState | null;
  /** The address it was read from (switching bridges drops it). */
  source: string | null;
  at: number | null;
  /** Bumped when a pending load is seen to end without a cancel from here: the remote probably loaded it. */
  finished: number;
  unsupported: boolean;
}

let store: DriveStore = { drive: null, source: null, at: null, finished: 0, unsupported: false };
let inFlight = false;
const listeners = new Set<() => void>();
function setStore(next: Partial<DriveStore>) {
  store = { ...store, ...next };
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const POLL_MS = 15000;
const MIN_GAP_MS = 5000;

export function useDrive(auto = true) {
  const { settings, settingsLoaded, state } = useBridge();
  const { client } = useLibrary();
  const focused = useIsFocused();
  const key = settings.address;
  const snap = useSyncExternalStore(subscribe, () => store);
  const status = state.status;
  const now = useNow(5000);
  const connected = status !== null && now - status.receivedAt <= STALE_MS;

  const refresh = useCallback(
    async (force = false) => {
      if (!settingsLoaded || inFlight) return;
      if (!force && store.source === key && store.at !== null && Date.now() - store.at < MIN_GAP_MS) return;
      inFlight = true;
      try {
        const d = await client.drive();
        const wasArmed = store.source === key && store.drive?.armed === true;
        setStore({ drive: d, source: key, at: Date.now(), unsupported: false, finished: wasArmed && d.armed === false ? store.finished + 1 : store.finished });
      } catch (e) {
        // Out of reach: keep the last answer. Old firmware: no drive mode.
        if (e instanceof TransportError && e.kind === "not_supported") setStore({ drive: null, source: key, at: Date.now(), unsupported: true });
      } finally {
        inFlight = false;
      }
    },
    [client, key, settingsLoaded],
  );

  useEffect(() => {
    if (!auto || !focused || !connected) return;
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [auto, focused, connected, refresh]);

  /** After "Cancel the load" here: no arm, and not taken for a finished load. */
  const markCancelled = useCallback(() => {
    if (store.drive) setStore({ drive: { ...store.drive, armed: false } });
  }, []);
  /** After the upload and arm here: armed, without waiting for the next read. */
  const markArmed = useCallback(() => {
    setStore({ drive: { ...(store.drive ?? { mode: null, csvBytes: null, session: null }), armed: true }, source: key, at: Date.now() });
  }, [key]);

  const mine = snap.source === key;
  return {
    drive: mine ? snap.drive : null,
    finished: snap.finished,
    unsupported: mine && snap.unsupported,
    refresh,
    markCancelled,
    markArmed,
  };
}

// ---------------------------------------------------------------- steps

export const DRIVE_STEPS = [
  "Switch the remote off.",
  "Take the bridge's USB cable off the hub and plug it straight into the remote.",
  "Switch the remote on. The bridge starts as a USB drive and the cue lights circle while the remote loads the file.",
  "All 18 cue lights green: loaded. All red: it failed, and the displays show the line number.",
  "Switch the remote off, put the cable back on the hub, and switch the remote on again.",
];

export function DriveSteps() {
  return (
    <>
      {DRIVE_STEPS.map((s, i) => (
        <View key={i} style={styles.step}>
          <View style={styles.stepNum}>
            <Text style={styles.stepNumText}>{i + 1}</Text>
          </View>
          <Text style={styles.stepText}>{s}</Text>
        </View>
      ))}
      <Text style={styles.small}>The app cannot reach the bridge while it is cabled to the remote. Come back here once the cable is back on the hub.</Text>
    </>
  );
}

// ---------------------------------------------------------------- check the remote

export interface LoadCheck {
  drive: DriveState | null;
  driveError: string | null;
  error: string | null;
}

/** "Check the remote": ask the bridge what the remote read, then re-read the remote's scripts. */
export function useLoadCheck() {
  const { client } = useLibrary();
  const { send } = useBridge();
  const scripts = useScripts();
  return useCallback(
    async (onStep: (what: string) => void): Promise<LoadCheck> => {
      onStep("Asking the bridge what the remote read");
      let drive: DriveState | null = null;
      let driveError: string | null = null;
      try {
        drive = await client.drive();
        setStore({ drive, at: Date.now() });
      } catch (e) {
        driveError = e instanceof Error ? e.message : String(e);
      }
      onStep("Reading the scripts on the remote");
      // Same as "re-read" on the Scripts tab: the bridge reads the list from the remote, then the app loads it.
      const reply = await send(readScriptsCommand());
      await new Promise((r) => setTimeout(r, reply.ok ? 2000 : 0));
      await scripts.load();
      return { drive, driveError, error: reply.ok ? null : `Re-read failed: ${reply.error ?? "error"}` };
    },
    [client, send, scripts],
  );
}

/**
 * The answer to "Check the remote". `scenes` null: the show is not known here, only the drive record is
 * shown. `auto`: the bridge restarted the remote to load it (no steps were done by hand).
 */
export function LoadCheckResult({ scenes, result, showName, auto }: { scenes: Scene[] | null; result: LoadCheck; showName?: string; auto?: boolean }) {
  const it = showName ? `"${showName}"` : "this show";
  const scripts = useScripts();
  const onRemote = scripts.scripts;
  const check = onRemote && scenes ? compareWithRemote(scenes, onRemote) : null;
  const match = check?.match ?? false;
  const read = result.drive?.session?.fileRead;
  return (
    <>
      {scenes ? (
        <View style={match ? styles.okBox : styles.warnBox}>
          <Ionicons name={match ? "checkmark-circle" : "alert-circle"} size={22} color={match ? COLORS.continuityText : COLORS.warningText} />
          <Text style={match ? styles.okText : styles.warnText}>
            {check === null
              ? "Could not read the scripts on the remote."
              : match
                ? `Loaded: the remote has the ${scenes.length} scene${scenes.length === 1 ? "" : "s"} of ${it}: names, event counts and lengths match.`
                : `What the remote holds does not match ${it}.`}
          </Text>
        </View>
      ) : null}
      <Text style={styles.p}>
        {result.driveError
          ? `Drive record: ${result.driveError}`
          : read === true
            ? "The bridge saw the remote read the whole file."
            : read === false
              ? "The bridge did not see the remote read the file."
              : "The bridge did not say whether the file was read."}
        {result.drive?.armed ? " Drive mode is still armed for the next power-up." : ""}
      </Text>
      {result.error ? <Text style={styles.err}>{result.error}</Text> : null}
      {check && !match ? (
        <View style={styles.compare}>
          {check.diffs.map((d, i) => (
            <Text key={i} style={styles.small}>
              {"• "}
              {d}
            </Text>
          ))}
          <Text style={styles.small}>
            {auto
              ? "Changed the show since sending? Send it again. Otherwise the remote did not load the file (its cue lights show red if the file failed): send it again."
              : "Changed the show since sending? Send it again. Otherwise the remote did not load the file (cue lights red, or not switched off and on with the cable on it): do the steps again."}
          </Text>
        </View>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- pending load card

/** While the bridge is armed to be a USB drive at the next power-up. Nothing otherwise. */
export function PendingLoadCard() {
  const { drive, refresh, markCancelled } = useDrive();
  const { settings } = useBridge();
  const { lib, client } = useLibrary();
  const toast = useToast();
  const checkLoad = useLoadCheck();
  const [working, setWorking] = useState<string | null>(null);
  const [result, setResult] = useState<LoadCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (drive?.armed !== true) return null;
  const show = lib.shows.find((s) => s.id === settings.driveShowId) ?? null;
  const scenes = show ? showScenes(lib, show) : null;

  const check = async () => {
    setError(null);
    try {
      setResult(await checkLoad(setWorking));
    } finally {
      setWorking(null);
    }
  };
  const cancel = async () => {
    setError(null);
    try {
      const r = await client.stopDrive();
      if (!r.ok) {
        setError(`Could not cancel: ${r.error ?? "error"}`);
        return;
      }
      markCancelled();
      toast.show({ kind: "success", title: "Load cancelled", detail: "The bridge will start normally. The scripts on the remote are unchanged." });
      void refresh(true);
    } catch (e) {
      setError(`Could not cancel: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <View style={styles.card} accessibilityRole="summary">
      <View style={styles.cardHead}>
        <Ionicons name="hourglass-outline" size={22} color={COLORS.warningText} />
        <Text style={styles.cardTitle}>Load waiting for the remote</Text>
      </View>
      <Text style={styles.p}>
        {show
          ? `"${show.name}" is on the bridge${drive.csvBytes !== null ? ` (${drive.csvBytes} bytes)` : ""}. The remote loads it at its next power-up with the bridge cabled straight to it, replacing every script on it.`
          : `A file is on the bridge${drive.csvBytes !== null ? ` (${drive.csvBytes} bytes)` : ""}. The remote loads it at its next power-up with the bridge cabled straight to it, replacing every script on it.`}
      </Text>
      <DriveSteps />
      {working ? <EmptyState compact icon="sync-outline" title={working} message="One moment." /> : null}
      {result && !working ? <LoadCheckResult scenes={scenes} result={result} showName={show?.name} /> : null}
      {error ? <Text style={styles.err}>{error}</Text> : null}
      <View style={styles.footRow}>
        <ConfirmButton label="Cancel the load" confirmLabel="Tap to cancel" icon="close" onConfirm={cancel} disabled={working !== null} />
        <View style={{ flex: 1 }} />
        <Button label={result ? "Check again" : "Check the remote"} icon="checkmark-done" variant="filled" onPress={check} disabled={working !== null} />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- does the remote hold this show

/**
 * "On the remote" / "Remote has a different version (N scenes differ)" /
 * "Not on the remote", from the remote's script list (read once when the
 * page opens with a bridge there, and again when a pending load ends).
 * Nothing with no bridge or no scenes.
 */
export function RemoteHoldsLine({ show }: { show: Show }) {
  const { state } = useBridge();
  const { lib } = useLibrary();
  const scripts = useScripts();
  const { finished } = useDrive(false);
  const now = useNow(5000);
  const status = state.status;
  const remoteThere = status !== null && now - status.receivedAt <= STALE_MS && status.bridge?.usb === "open" && status.remote !== null;
  const { load } = scripts;
  const needLoad = remoteThere && scripts.scripts === null && !scripts.loading && scripts.error === null && !scripts.unsupported;
  useEffect(() => {
    if (needLoad) void load();
  }, [needLoad, load]);
  const seen = useRef(finished);
  useEffect(() => {
    if (finished !== seen.current) {
      seen.current = finished;
      void load();
    }
  }, [finished, load]);

  const scenes = showScenes(lib, show);
  if (!remoteThere || !scenes.length) return null;
  if (scripts.scripts === null) {
    return (
      <View style={styles.holds}>
        <Ionicons name="sync-outline" size={20} color={COLORS.text3} />
        <Text style={[styles.holdsText, { color: COLORS.text3 }]}>{scripts.loading ? "Reading the remote's scripts" : "The remote's scripts are not read yet"}</Text>
      </View>
    );
  }
  const h = remoteHolds(scenes, scripts.scripts);
  const age = scripts.loadedAt === null ? null : now - scripts.loadedAt;
  const read = age !== null && age < 5000 ? "just now" : `${formatAge(age)} ago`;
  const color = h.kind === "match" ? COLORS.continuityText : h.kind === "differs" ? COLORS.warningText : COLORS.text2;
  const icon = h.kind === "match" ? "checkmark-circle" : h.kind === "differs" ? "alert-circle" : "remove-circle-outline";
  return (
    <View style={styles.holds} accessible accessibilityLabel={`${remoteHoldsText(h)}. Read ${read}.`}>
      <Ionicons name={icon} size={20} color={color} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[styles.holdsText, { color }]}>{remoteHoldsText(h)}</Text>
        <Text style={styles.small}>Compared with the remote&apos;s scripts, read {read}</Text>
      </View>
      <IconButton icon="refresh" onPress={() => void load()} disabled={scripts.loading} accessibilityLabel="Read the remote's scripts again" color={COLORS.text2} />
    </View>
  );
}

const styles = StyleSheet.create({
  footRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap", justifyContent: "flex-end" },
  small: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  p: { ...TYPE.callout, color: COLORS.text2 },
  err: { ...TYPE.callout, color: COLORS.armedText },
  warnBox: { flexDirection: "row", gap: SPACE.sm, padding: SPACE.md, borderRadius: RADIUS.md, backgroundColor: COLORS.warningTint, alignItems: "flex-start" },
  warnText: { ...TYPE.headline, color: COLORS.warningText, flex: 1 },
  okBox: { flexDirection: "row", gap: SPACE.sm, padding: SPACE.md, borderRadius: RADIUS.md, backgroundColor: COLORS.continuityTint, alignItems: "flex-start" },
  okText: { ...TYPE.headline, color: COLORS.continuityText, flex: 1 },
  step: { flexDirection: "row", gap: SPACE.md, alignItems: "flex-start" },
  stepNum: { width: 28, height: 28, borderRadius: 14, backgroundColor: COLORS.accent, alignItems: "center", justifyContent: "center" },
  stepNumText: { ...TYPE.headline, color: COLORS.black, fontWeight: "800" },
  stepText: { ...TYPE.body, color: COLORS.text, flex: 1, paddingTop: 3 },
  compare: { gap: SPACE.xs },
  card: {
    gap: SPACE.md,
    padding: SPACE.lg,
    borderRadius: RADIUS.lg,
    backgroundColor: COLORS.surface1,
    borderWidth: 1.5,
    borderColor: COLORS.warning,
  },
  cardHead: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  cardTitle: { ...TYPE.headline, color: COLORS.warningText, flex: 1 },
  holds: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 44 },
  holdsText: { ...TYPE.headline },
});
