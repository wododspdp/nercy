/**
 * The default materiality threshold — 5 % of the baseline mean. Before it existed, a variant was "better" at −0.4 %
 * (−0.03 h on 7.06 h) — distinguishable statistically but irrelevant for a decision.
 * One threshold and ONE function are shared by `ops compare`, the verdict flip (`robustness.ts`) and the lever
 * card. `materialVerdict` is implemented in `logic/scenarios.ts`.
 */
export const COMPARE_MIN_EFFECT_PCT = 5;

export { materialVerdict } from './scenarios.js';
