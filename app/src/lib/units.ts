/**
 * Lengths in metres or feet. The library always stores metres (x_m,
 * depth_m, height_m); the Units setting (Settings screen, kept on this
 * device) only changes how lengths are shown and typed. Metres are shown
 * to 0.1 m, feet to the whole foot; typed feet are stored to the
 * centimetre, so they show back as typed. Calibre stays in mm (products
 * are labelled that way), with inches alongside when feet are chosen.
 */
export type Units = "m" | "ft";
export const UNIT_OPTIONS: readonly Units[] = ["m", "ft"];
export const M_PER_FT = 0.3048;

export const unitLabel = (u: Units) => (u === "ft" ? "ft" : "m");
export const unitName = (u: Units) => (u === "ft" ? "Feet" : "Metres");

/** Metres -> the number shown in a field: "12.5" (m) or "41" (ft). */
export function lengthValue(m: number, u: Units): string {
  if (!Number.isFinite(m)) return "";
  if (u === "ft") return String(Math.round(m / M_PER_FT));
  const r = Math.round(m * 10) / 10;
  return String(Object.is(r, -0) ? 0 : r);
}

/** Metres -> "12.5 m" or "41 ft". */
export function lengthText(m: number, u: Units): string {
  return `${lengthValue(m, u)} ${unitLabel(u)}`;
}

export type LengthParse = { ok: true; value: number | undefined } | { ok: false; error: string };

/**
 * Typed text in the chosen unit -> metres (to 0.01 m). Empty = undefined.
 * `positive`: must be above 0 (heights); otherwise any number, negative too
 * (a place along the front may be left of the zero point).
 */
export function parseLength(text: string, u: Units, positive = false): LengthParse {
  const t = text.trim().replace(",", ".");
  if (!t) return { ok: true, value: undefined };
  if (!/^-?\d+(\.\d+)?$/.test(t)) return { ok: false, error: `A number of ${u === "ft" ? "feet" : "metres"}.` };
  const v = Number(t);
  if (positive && !(v > 0)) return { ok: false, error: `A number of ${u === "ft" ? "feet" : "metres"} above 0.` };
  const m = u === "ft" ? v * M_PER_FT : v;
  return { ok: true, value: Math.round(m * 100) / 100 };
}

/** "75 mm", or "75 mm (3 in)" in feet mode. */
export function calibreText(mm: number, u: Units): string {
  if (u !== "ft") return `${mm} mm`;
  const inch = Math.round((mm / 25.4) * 4) / 4;
  return `${mm} mm (${inch} in)`;
}

// ---------------------------------------------------------------- short lengths

/**
 * Short lengths (tube spacing, rack height, wire): metres, or inches when
 * feet are chosen. E-match lengths themselves always read in metres, as on
 * the packet.
 */
export const M_PER_IN = 0.0254;
export const shortUnit = (u: Units) => (u === "ft" ? "in" : "m");

/** Metres -> "0.075" (to the millimetre) or "3" (inches, to a tenth). */
export function shortValue(m: number, u: Units): string {
  return u === "ft" ? String(Math.round((m / M_PER_IN) * 10) / 10) : String(Math.round(m * 1000) / 1000);
}

export function shortText(m: number, u: Units): string {
  return `${shortValue(m, u)} ${shortUnit(u)}`;
}

/** A wire length to cut, never shown shorter than it is: "0.4 m" or "16 in". */
export function wireText(m: number, u: Units): string {
  return u === "ft" ? `${Math.ceil(m / M_PER_IN - 1e-6)} in` : `${Math.ceil(m * 10 - 1e-6) / 10} m`;
}

/** Typed text -> metres (to 0.1 mm). Empty = undefined. Above 0, or 0 and up with `zero`. */
export function parseShort(text: string, u: Units, zero = false): LengthParse {
  const t = text.trim().replace(",", ".");
  if (!t) return { ok: true, value: undefined };
  const v = /^\d*\.?\d+$/.test(t) ? Number(t) : NaN;
  const what = u === "ft" ? "inches" : "metres";
  if (!(zero ? v >= 0 : v > 0)) return { ok: false, error: `A number of ${what}${zero ? "" : " above 0"}.` };
  return { ok: true, value: Math.round((u === "ft" ? v * M_PER_IN : v) * 10000) / 10000 };
}
