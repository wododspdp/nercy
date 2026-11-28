/**
 * CONFIG of industry priors. The gate threshold lives here, not in the data: the priors store cannot
 * override it (otherwise any file with "minCases: 1" would open the gate). The CLI can only RAISE the threshold (`--min-cases`).
 */
export const PRIORS_CONFIG = {
  /** gate: an industry prior exists only with this many REAL cases in the industry (synthetic ones do not count) */
  minCases: 3,
  /** and per number: this many cases where it is MEASURED (case assumptions do not go into the prior) */
  minMeasuredCases: 3,
} as const;

/** Default store location: outside the repository (real client cases are not put in git). */
export const PRIORS_STORE_ENV = 'OPS_PRIORS_STORE';
export const PRIORS_STORE_DEFAULT = '.ops-architect/industry-priors.json'; // relative to the home directory
