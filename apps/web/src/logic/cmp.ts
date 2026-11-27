/**
 * Deterministic string comparison — by UTF-16 code units, locale-free. `localeCompare` without a locale uses the
 * environment's ICU rules (OS language, Node version), so the order of ties drifted between machines: discover,
 * log profiles, error analysis. Here the order is the same everywhere.
 */
export function cmpCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
