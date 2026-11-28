/**
 * Deterministic PRNG. One seed → a bit-for-bit identical stream.
 * mulberry32 — fast, and its quality is sufficient for DES.
 */

export type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return function (): number {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic hash for deriving sub-seeds: (root seed, parts) → seed.
 * Every stream (arrivals/service of a particular node) gets its own sub-seed from the
 * root — so the streams are independent, yet the whole run is reproducible from one seed.
 */
export function hashSeed(root: number, ...parts: Array<number | string>): number {
  let h = root >>> 0;
  h = Math.imul(h ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  for (const p of parts) {
    const s = typeof p === 'number' ? String(p) : p;
    for (let i = 0; i < s.length; i++) {
      h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
    }
    h = (h + 0x9e3779b9) >>> 0;
  }
  // final mixing
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  return h >>> 0;
}
