/**
 * Default layer thresholds. Layer functions read them ONLY from
 * `input.config` — the numbers live here, not in the zone code (the types.ts contract).
 */
import type { LayersConfig } from './types.js';

export const DEFAULT_LAYERS_CONFIG: LayersConfig = {
  keyNodeMinRed: 3,
  flow: { rhoRed: 0.85, rhoWarn: 0.7 },
  finance: { topShare: 0.2 },
  // Weinberg: 1 process — 0 %, 2 — 20 %, 3 — 40 %, 4 — 60 %, 5 or more — 75 % of time lost to context switching
  people: { switchPenalty: [0, 0.2, 0.4, 0.6, 0.75], loadRed: 0.85, maxProcesses: 2 },
  modelTimeUnit: 'ч',
};
