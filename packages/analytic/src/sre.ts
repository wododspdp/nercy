/**
 * SRE metrics (corpus 2.15). Pure functions.
 *   Error budget = 1 − SLO.  Availability = MTBF/(MTBF + MTTR).
 */

/** Error budget: the share of time/requests that MAY be spent on failure. */
export function errorBudget(slo: number): number {
  if (!(slo >= 0 && slo <= 1)) throw new Error('errorBudget: slo в [0,1]');
  return 1 - slo;
}

/**
 * Availability from MTBF/MTTR: A = MTBF/(MTBF + MTTR).
 *
 * Here `mtbf` is the time TO failure (MTTF): the UPTIME between two repairs,
 * not the literal "time between failures". The difference is not cosmetic.
 * The identity MTBF = MTTF + MTTR is common in the industry; plug that MTBF
 * in and the repair time enters the denominator TWICE, overstating
 * availability. Example: MTTF = 100, MTTR = 10 → the correct answer is
 * 100/110 = 0.9091, while the "time between failures" 110 gives
 * 110/120 = 0.9167. The formula is self-consistent ONLY when mtbf = MTTF.
 *
 * MTTR is the mean time to repair (same units for both).
 * The model assumes failures and repairs alternate and the uptime share is
 * taken over a long horizon (steady-state availability), not a single window.
 */
export function availabilityFromMtbf(mtbf: number, mttr: number): number {
  if (mtbf <= 0) throw new Error('availabilityFromMtbf: mtbf > 0');
  if (mttr < 0) throw new Error('availabilityFromMtbf: mttr ≥ 0');
  return mtbf / (mtbf + mttr);
}
