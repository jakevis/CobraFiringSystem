/**
 * Small pieces shared by the effect builder and the renderer (kept apart so
 * the renderer bundle for the native WebView does not pull in the library).
 */

/** Life of a fountain or wheel spark, s (also how long it lingers after the burn). */
export const SPARK_LIFE_S = 1.1;

/** 32-bit FNV-1a hash of a string: the seed of an effect or shot. */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic 0-1 numbers from a seed (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
