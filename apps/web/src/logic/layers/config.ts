/**
 * Пороги слоёв по умолчанию. Функции слоёв читают их ТОЛЬКО из
 * `input.config` — числа здесь, а не в коде зон (контракт types.ts).
 */
import type { LayersConfig } from './types.js';

export const DEFAULT_LAYERS_CONFIG: LayersConfig = {
  keyNodeMinRed: 3,
  flow: { rhoRed: 0.85, rhoWarn: 0.7 },
  finance: { topShare: 0.2 },
  // Вайнберг: 1 процесс — 0 %, 2 — 20 %, 3 — 40 %, 4 — 60 %, 5 и больше — 75 % времени на переключение
  people: { switchPenalty: [0, 0.2, 0.4, 0.6, 0.75], loadRed: 0.85, maxProcesses: 2 },
  modelTimeUnit: 'ч',
};
