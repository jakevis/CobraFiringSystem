/**
 * The bridge connection: settings, transport, status polling and commands,
 * shared through React context.
 *
 * Polling: GET /api/status every `pollMs` while the app is in the foreground
 * (every 250 ms while a script is running on the remote); the next poll is
 * scheduled only after the previous one finished, so polls never overlap.
 * Going to the background aborts the poll in flight and stops.
 *
 * Fallback IP: when the address is a name (cobra-bridge.local) and a status
 * poll succeeds, the bridge's IP from its `net` line is saved. If the name
 * then fails FALLBACK_AFTER_FAILURES polls in a row, polling (and any command
 * the user sends from then on) goes to that IP; the name is probed again
 * every 15 s and used again once it answers. Only status reads are retried
 * or redirected: a command is never resent, on any path.
 *
 * Commands: `send()` posts exactly one command and returns the bridge's reply.
 * It never retries, including after a network error or a reconnect.
 */
import {
  createContext,
  PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";

import type { ControlCommand } from "../api/commands";
import { describeCommand } from "../api/commands";
import { HttpTransport } from "../api/httpTransport";
import type { BridgeStatus } from "../api/status";
import type { BridgeTransport } from "../api/transport";
import { TransportError } from "../api/transport";
import type { ControlReply } from "../api/types";
import { FALLBACK_AFTER_FAILURES, fallbackAddress, isNameAddress, usableIp } from "../lib/address";
import { BridgeState, bridgeReducer, initialBridgeState } from "../lib/bridgeState";
import { AppSettings, DEFAULT_SETTINGS, loadSettings, saveSettings } from "../storage/settings";

export interface SentCommand {
  id: number;
  label: string;
  at: number;
  /** null while waiting for the reply. */
  reply: ControlReply | null;
}

/** Poll interval while a script is running on the remote. */
export const SHOW_POLL_MS = 250;
/** While on the fallback IP, how often the name is tried again. */
const PRIMARY_PROBE_MS = 15000;

export interface BridgeRoute {
  /** "cobra-bridge.local" (no scheme). */
  primaryLabel: string;
  /** "192.168.1.50" when a fallback IP is known for this address, else null. */
  fallbackLabel: string | null;
  /** Polling and commands currently go to the fallback IP. */
  usingFallback: boolean;
}

export interface BridgeContextValue {
  settings: AppSettings;
  settingsLoaded: boolean;
  updateSettings: (patch: Partial<AppSettings>) => void;
  /** The transport in use now (the name, or the fallback IP). */
  transport: BridgeTransport;
  route: BridgeRoute;
  state: BridgeState;
  /** Polls once now (pull to refresh). */
  refreshNow: () => Promise<void>;
  /** Sends one command, once. Never retried. */
  send: (cmd: ControlCommand) => Promise<ControlReply>;
  /** Asks the bridge to restart. One request, never retried. */
  restartBridge: () => Promise<ControlReply>;
  /** Most recent commands, newest first. */
  sent: SentCommand[];
}

const BridgeContext = createContext<BridgeContextValue | null>(null);

/** Foreground unless iOS/Android says otherwise ("unknown" at startup counts as foreground). */
const foreground = () => AppState.currentState !== "background" && AppState.currentState !== "inactive";

const shortLabel = (label: string) => label.replace(/^https?:\/\//, "");

const errorText = (e: unknown) => (e instanceof TransportError || e instanceof Error ? e.message : String(e));

export function BridgeProvider({ children }: PropsWithChildren) {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [state, dispatch] = useReducer(bridgeReducer, initialBridgeState);
  const [sent, setSent] = useState<SentCommand[]>([]);
  // The address whose fallback IP is in use (null: using the address itself).
  const [fallbackActiveFor, setFallbackActiveFor] = useState<string | null>(null);
  const nextId = useRef(1);
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    let active = true;
    void loadSettings().then((s) => {
      if (!active) return;
      setSettings(s);
      setSettingsLoaded(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void saveSettings(next);
      return next;
    });
  }, []);

  const primary = useMemo(() => new HttpTransport(settings.address), [settings.address]);
  const fallbackAddr = fallbackAddress(settings.address, settings.fallbackIp, settings.fallbackFor);
  const fallback = useMemo(() => (fallbackAddr ? new HttpTransport(fallbackAddr) : null), [fallbackAddr]);
  const usingFallback = fallback !== null && fallbackActiveFor === settings.address;
  const transport = usingFallback && fallback ? fallback : primary;

  // Which target polling uses, kept across effect restarts (e.g. a new fallback IP).
  const routeRef = useRef({ address: "", usingFallback: false, primaryFails: 0, fallbackFails: 0, lastProbe: 0 });
  const setRoute = useCallback((address: string, fb: boolean) => {
    const r = routeRef.current;
    r.address = address;
    r.usingFallback = fb;
    r.primaryFails = 0;
    r.fallbackFails = 0;
    r.lastProbe = Date.now();
    setFallbackActiveFor(fb ? address : null);
  }, []);

  // New address: forget the old bridge's status.
  useEffect(() => {
    dispatch({ type: "reset" });
  }, [primary]);

  const lastStatus = useRef<BridgeStatus | null>(null);
  const pollOnceRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (!settingsLoaded) return;
    let stopped = false;
    let inFlight: AbortController | null = null;
    let probing = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const r = routeRef.current;
    const address = settings.address;
    // A new address starts on the name.
    if (r.address !== address || (r.usingFallback && !fallback)) {
      r.address = address;
      r.usingFallback = false;
      r.primaryFails = 0;
      r.fallbackFails = 0;
      // Keep the banner in step (after this effect, not during it).
      void Promise.resolve().then(() => setFallbackActiveFor(null));
    }

    // Saves the bridge's IP when it answered by name.
    const learn = (status: BridgeStatus) => {
      const s = settingsRef.current;
      const ip = usableIp(status.net?.ip);
      if (!ip || !isNameAddress(s.address)) return;
      if (s.fallbackIp === ip && s.fallbackFor === s.address) return;
      updateSettings({ fallbackIp: ip, fallbackFor: s.address });
    };

    const ok = (status: BridgeStatus) => {
      lastStatus.current = status;
      dispatch({ type: "poll_ok", status });
    };

    // While on the fallback IP: a status read of the name, at most every PRIMARY_PROBE_MS.
    const probePrimary = async () => {
      if (probing || Date.now() - r.lastProbe < PRIMARY_PROBE_MS) return;
      probing = true;
      r.lastProbe = Date.now();
      try {
        const status = await primary.getStatus({ timeoutMs: 2000 });
        if (stopped || !r.usingFallback) return;
        setRoute(address, false);
        ok(status);
        learn(status);
      } catch {
        // still down: stay on the IP
      } finally {
        probing = false;
      }
    };

    const pollOnce = async () => {
      if (stopped || inFlight) return;
      const onFallback = r.usingFallback && fallback !== null;
      const target = onFallback ? fallback : primary;
      const ctl = new AbortController();
      inFlight = ctl;
      try {
        const status = await target.getStatus({ signal: ctl.signal });
        if (stopped || ctl.signal.aborted) return;
        ok(status);
        if (onFallback) {
          r.fallbackFails = 0;
          void probePrimary();
        } else {
          r.primaryFails = 0;
          learn(status);
        }
      } catch (e) {
        if (stopped || ctl.signal.aborted) return;
        dispatch({ type: "poll_error", reason: errorText(e), at: Date.now() });
        if (!onFallback) {
          r.primaryFails++;
          if (fallback && r.primaryFails >= FALLBACK_AFTER_FAILURES) setRoute(address, true);
        } else {
          r.fallbackFails++;
          if (r.fallbackFails >= FALLBACK_AFTER_FAILURES) setRoute(address, false);
        }
      } finally {
        if (inFlight === ctl) inFlight = null;
      }
    };

    const loop = async () => {
      timer = null;
      if (stopped || !foreground()) return;
      await pollOnce();
      const running = lastStatus.current?.show?.running === true;
      const delay = running ? Math.min(SHOW_POLL_MS, settingsRef.current.pollMs) : settingsRef.current.pollMs;
      if (!stopped && foreground() && !timer) timer = setTimeout(loop, delay);
    };

    const pause = () => {
      inFlight?.abort();
      inFlight = null;
      if (timer) clearTimeout(timer);
      timer = null;
    };

    pollOnceRef.current = pollOnce;
    void loop();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") {
        if (!timer && !inFlight) void loop();
      } else {
        pause();
      }
    });
    return () => {
      stopped = true;
      pause();
      sub.remove();
      pollOnceRef.current = null;
    };
  }, [primary, fallback, settings.address, settings.pollMs, settingsLoaded, setRoute, updateSettings]);

  const refreshNow = useCallback(async () => {
    await pollOnceRef.current?.();
  }, []);

  const logSend = useCallback(async (label: string, run: () => Promise<ControlReply>, onReply?: (reply: ControlReply) => void) => {
    const id = nextId.current++;
    setSent((prev) => [{ id, label, at: Date.now(), reply: null }, ...prev].slice(0, 20));
    // Exactly one request. No retry on any outcome.
    const reply = await run();
    setSent((prev) => prev.map((s) => (s.id === id ? { ...s, reply } : s)));
    onReply?.(reply);
    // Show the effect sooner (a read, never a resend).
    void pollOnceRef.current?.();
    return reply;
  }, []);

  const send = useCallback(
    (cmd: ControlCommand) =>
      logSend(
        describeCommand(cmd),
        () => transport.sendControl(cmd),
        (reply) => {
          // Show the state asked for until a status read agrees (max 3 s; lib/showPause).
          if (reply.ok && (cmd.cmd === "pause" || cmd.cmd === "resume"))
            dispatch({ type: "expect_show", paused: cmd.cmd === "pause", at: Date.now() });
        },
      ),
    [transport, logSend],
  );

  const restartBridge = useCallback(() => logSend("restart bridge", () => transport.restart()), [transport, logSend]);

  const route = useMemo<BridgeRoute>(
    () => ({
      primaryLabel: shortLabel(primary.label),
      fallbackLabel: fallback ? shortLabel(fallback.label) : null,
      usingFallback: usingFallback && fallback !== null,
    }),
    [primary, fallback, usingFallback],
  );

  const value = useMemo<BridgeContextValue>(
    () => ({
      settings,
      settingsLoaded,
      updateSettings,
      transport,
      route,
      state,
      refreshNow,
      send,
      restartBridge,
      sent,
    }),
    [settings, settingsLoaded, updateSettings, transport, route, state, refreshNow, send, restartBridge, sent],
  );

  return <BridgeContext.Provider value={value}>{children}</BridgeContext.Provider>;
}

export function useBridge(): BridgeContextValue {
  const v = useContext(BridgeContext);
  if (!v) throw new Error("useBridge must be used inside BridgeProvider");
  return v;
}
