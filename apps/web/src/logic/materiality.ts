/**
 * п.9 сквозной private reference case 24.11: порог существенности по умолчанию — 5 % от среднего базы. Было: «лучше» при −0,4 %
 * (вызов старшего на private reference case: −0,03 ч на 7,06 ч) — различимо статистикой, но не важно для решения.
 * Ревью слияния W4: один порог и ОДНА функция у `ops compare`, переворота вердикта (`robustness.ts`) и карточки
 * рычагов. Реализация `materialVerdict` — в `logic/scenarios.ts` (слияние w4a+w4b: две копии сведены в одну).
 */
export const COMPARE_MIN_EFFECT_PCT = 5;

export { materialVerdict } from './scenarios.js';
