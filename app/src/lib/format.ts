/** Small display formatters. */

/** 450 -> "0.5 s", 4200 -> "4 s", 130000 -> "2 min 10 s". */
export function formatAge(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "never";
  if (ms < 0) ms = 0;
  if (ms < 1000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  if (s < 120) return `${s} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${s % 60} s`;
}

/** 0-9 level as "7/9". */
export function formatLevel(v: number | null): string {
  return v === null ? "?" : `${v}/9`;
}

/** Signal in dBm (closer to 0 is stronger). */
export function formatSignal(dbm: number | null): string {
  return dbm === null ? "? dBm" : `${dbm} dBm`;
}

export function formatVolts(v: number | null): string {
  if (v === null) return "? V";
  return `${Number.isInteger(v) ? v : v.toFixed(1)} V`;
}

export function formatUptime(ms: number | null): string {
  if (ms === null) return "?";
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min ${s % 60} s`;
}
