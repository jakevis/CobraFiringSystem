/**
 * Which channels to offer when picking a cue: the planned modules first
 * (they work with the remote off), merged with the modules the bridge sees
 * now, plus any channel the inventory or the scene already uses. Every
 * channel has 18 cues (an 18M, or one bank of a 36M).
 */
import type { BridgeStatus } from "../api/status";
import type { ModuleMsg } from "../api/types";
import { Library, moduleChannels, plannedModules, PlannedModule } from "./model";

export interface ChannelInfo {
  channel: number;
  /** The planned module covering this channel (a 36M covers two). */
  planned: PlannedModule | null;
  /** "A" or "B" when the planned module is a 36M. */
  bank: "A" | "B" | null;
  /** Modules the bridge reports on this channel now (empty with the remote off). */
  live: ModuleMsg[];
  /** Label such as "18M Rack 1" or "36M Rack 2 bank B". */
  label: string;
}

export function liveModules(status: BridgeStatus | null): ModuleMsg[] {
  return status?.remote ? status.modules.filter((m) => m.channel !== null) : [];
}

export function channelInfos(lib: Library, status: BridgeStatus | null, extra: number[] = []): ChannelInfo[] {
  const map = new Map<number, ChannelInfo>();
  const get = (ch: number) => {
    let c = map.get(ch);
    if (!c) {
      c = { channel: ch, planned: null, bank: null, live: [], label: "" };
      map.set(ch, c);
    }
    return c;
  };
  for (const p of plannedModules(lib)) {
    moduleChannels(p).forEach((ch, i) => {
      const c = get(ch);
      if (c.planned) return; // overlapping entries: the first one wins
      c.planned = p;
      c.bank = p.type === "36M" ? (i === 0 ? "A" : "B") : null;
    });
  }
  for (const m of liveModules(status)) get(m.channel!).live.push(m);
  for (const i of lib.inventory) if (typeof i.channel === "number") get(i.channel);
  for (const ch of extra) if (Number.isInteger(ch) && ch >= 0) get(ch);
  for (const c of map.values()) {
    if (c.planned) c.label = [c.planned.type, c.planned.name, c.bank ? `bank ${c.bank}` : null].filter(Boolean).join(" ");
    else if (c.live.length) c.label = c.live.map((m) => (m.bank ? `${m.type ?? "?"} bank ${m.bank}` : (m.type ?? "Module"))).join(", ");
    else c.label = "No module planned";
  }
  return [...map.values()].sort((a, b) => a.channel - b.channel);
}

/** Continuity on a channel from live, non-stale modules; null when no live module reports. */
export function liveContinuity(info: ChannelInfo): Set<number> | null {
  const fresh = info.live.filter((m) => !m.stale);
  if (!fresh.length) return null;
  const s = new Set<number>();
  for (const m of fresh) for (const c of m.cont) s.add(c);
  return s;
}

/**
 * Planned entries for the live modules not planned yet: one per physical
 * module. The two records of a 36M (ids P and P+1, banks A and B, sharing
 * parent id P) become one 36M on bank A's channel.
 */
export function plannedFromLive(lib: Library, status: BridgeStatus | null): PlannedModule[] {
  const covered = new Set(plannedModules(lib).flatMap(moduleChannels));
  const groups = new Map<string, ModuleMsg[]>();
  for (const m of liveModules(status)) {
    const bankIdx = m.bank && /^[A-E]$/.test(m.bank) ? m.bank.charCodeAt(0) - 65 : 0;
    const key = m.bank ? `${m.type}:${m.id - bankIdx}` : `id:${m.id}`;
    const g = groups.get(key) ?? [];
    g.push(m);
    groups.set(key, g);
  }
  const out: PlannedModule[] = [];
  for (const g of groups.values()) {
    const a = g.find((m) => m.bank === "A");
    const first = a ?? g[0];
    const type = first.type ?? "18M";
    const channel = a ? a.channel! : first.bank === "B" ? first.channel! - 1 : first.channel!;
    if (channel < 0) continue;
    const p: PlannedModule = { channel, type };
    if (moduleChannels(p).some((c) => covered.has(c))) continue;
    for (const c of moduleChannels(p)) covered.add(c);
    out.push(p);
  }
  return out.sort((x, y) => x.channel - y.channel);
}
