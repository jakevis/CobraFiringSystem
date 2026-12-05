/** Bridge address helpers. */

export const DEFAULT_ADDRESS = "cobra-bridge.local";
export const SOFT_AP_ADDRESS = "192.168.4.1";

/**
 * "cobra-bridge.local" -> "http://cobra-bridge.local";
 * "http://localhost:8787/" -> "http://localhost:8787".
 * Only http is used: the bridge serves plain HTTP on the local network.
 */
export function baseUrlFor(address: string): string {
  let a = address.trim();
  if (!a) a = DEFAULT_ADDRESS;
  if (!/^https?:\/\//i.test(a)) a = `http://${a}`;
  return a.replace(/\/+$/, "");
}

/** Fallback after this many failed status polls in a row by name. */
export const FALLBACK_AFTER_FAILURES = 2;

/** "http://host:8787/x" -> { scheme: "http://", host: "host", port: ":8787" }. */
export function splitBase(base: string): { scheme: string; host: string; port: string } | null {
  const m = /^(https?:\/\/)(\[[^\]]+\]|[^/:]+)(:\d+)?/i.exec(base);
  return m ? { scheme: m[1], host: m[2], port: m[3] ?? "" } : null;
}

export function isIPv4(s: string): boolean {
  const parts = s.split(".");
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

/** True when the address is a name (cobra-bridge.local, localhost), not an IP literal. */
export function isNameAddress(address: string): boolean {
  const b = splitBase(baseUrlFor(address));
  if (!b) return false;
  return !isIPv4(b.host) && !b.host.startsWith("[");
}

/** An IP from the bridge's `net` line that is worth remembering. */
export function usableIp(ip: string | null | undefined): string | null {
  if (!ip || !isIPv4(ip) || ip === "0.0.0.0") return null;
  return ip;
}

/**
 * The address to try when `address` (a name) stops answering: the saved IP,
 * with the same scheme and port. Null when there is none, the address is
 * already an IP, or the IP was saved for a different address.
 */
export function fallbackAddress(address: string, ip: string | null, savedFor: string | null): string | null {
  const good = usableIp(ip);
  if (!good || savedFor !== address || !isNameAddress(address)) return null;
  const b = splitBase(baseUrlFor(address));
  if (!b) return null;
  return `${b.scheme}${good}${b.port}`;
}
