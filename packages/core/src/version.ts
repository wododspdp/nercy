/**
 * Version of the engine PHYSICS. Bump it on any change that can shift the numbers for the
 * same seed: routing rules, blocking, event order, distributions, RNG.
 *
 * Needed for reproducibility of exports: numbers from an export can be reproduced only when
 * you know which engine computed them. An export without a version and a seed is pretty garbage.
 */
export const ENGINE_VERSION = '1.1.0';

/**
 * Canonical JSON: object keys are sorted, array order is preserved.
 * Without canonicalization "different hash ⇒ different experiments" broke in BOTH directions:
 * physically identical networks written with a different field order gave different hashes.
 */
export function canonicalJson(x: unknown): string {
  if (x === null || typeof x !== 'object') return JSON.stringify(x) ?? 'null';
  if (Array.isArray(x)) return `[${x.map(canonicalJson).join(',')}]`;
  const obj = x as Record<string, unknown>;
  const parts = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${parts.join(',')}}`;
}

/**
 * Deterministic hash of a configuration (FNV-1a, TWO independent streams → 64 bits, hex).
 * It goes into the export header: two runs with the same seed but different hashes are
 * different experiments, and they must not be compared silently.
 *
 * 32 bits were not enough: sweeping `serviceMean` with a step of 1e-6 (exactly the parametric
 * sweep the hash exists for) finds a collision among 400k candidates, and by the birthday
 * paradox 50% is reached at just ~77k networks.
 */
export function hashNetwork(net: unknown): string {
  const s = canonicalJson(net);
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193b; // second stream: a different initial value
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
