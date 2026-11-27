/**
 * U2-П8 (Б-840): оценка цены `ops compare` ДО основной работы — честное «сколько ждать» на большой модели.
 *
 * Замер 26.11 (private reference case, 14 шагов, R 200): база 33 с, сравнение 53 с, переворот по вилкам 225 с (из них сочетания
 * под бюджетом ≈ 70 с) — 311 с. Профиль: 97 % времени — само DES (`simulate`), обвязка (отчёты, проверки, хэши) — доли
 * процента; дублей прогонов почти нет (края двигают и базу, и вариант). Ускорить без смены чисел можно только
 * параллельными повторами — это отдельная работа (Б-845). Поэтому — оценка до запуска и рычаги сократить.
 *
 * Оценка — в событиях DES (`estimateEventCount`), во время переводится по СКОРОСТИ ЭТОЙ ЖЕ МОДЕЛИ, замеренной на
 * прогоне базы (событие кафе вдвое дороже события банка — общая константа врала бы). Без добора точности сравнения и
 * без бисекции порога (её нет, пока вилка не переворачивает). Грубо: на private reference case оценка 370 с против 278 с факта
 * (событие края дешевле события базы) — подписано «±50 %».
 */
import { estimateEventCount, type SandboxNet } from './sandbox.js';
import { FLIP_EDGE_R, FLIP_MAX_PARAMS, FLIP_PAIR_MAX_PARAMS, JOINT_EVENT_BUDGET, VERDICT_SAMPLES } from './robustness.js';

export interface CompareCost {
  /** чисел с вилкой (lo < hi) в базе, которые пойдут в переворот (≤ FLIP_MAX_PARAMS) */
  ranged: number;
  /** событий DES: сравнение всех вариантов на R; края по одному (+ «как есть» на R краёв); сочетания (≤ бюджета) */
  events: { compare: number; edges: number; joint: number };
  /** сочетания упрутся в бюджет (часть будет «не проверено») */
  jointCut: boolean;
}

export function compareCost(nets: readonly SandboxNet[], cfg: { horizon: number; R: number; jointBudget?: number }): CompareCost {
  const base = nets[0]!;
  const ranged = Math.min(FLIP_MAX_PARAMS, Object.values(base.params ?? {})
    .filter((m) => typeof m.lo === 'number' && typeof m.hi === 'number' && m.lo < m.hi).length);
  const at = (R: number): number => nets.reduce((t, n) => t + estimateEventCount(n, cfg.horizon, R), 0);
  const edgeR = Math.min(cfg.R, FLIP_EDGE_R);
  const perEdge = at(edgeR);
  const edges = ranged === 0 ? 0 : (1 + 2 * ranged) * perEdge;
  const p = Math.min(ranged, FLIP_PAIR_MAX_PARAMS);
  // худшее: каждая пара — два угла (вердикт «неразличимо»), у каждого варианта; плюс наборы входа
  const variants = Math.max(1, nets.length - 1);
  const jointFull = ranged === 0 ? 0 : ((p * (p - 1)) / 2 * 2 * variants + VERDICT_SAMPLES) * perEdge;
  const budget = cfg.jointBudget ?? JOINT_EVENT_BUDGET;
  return { ranged, events: { compare: at(cfg.R), edges, joint: Math.min(jointFull, budget) }, jointCut: jointFull > budget };
}

const sec = (events: number, rate: number): number => Math.round(events / rate);
const human = (s: number): string => (s < 90 ? `${s} с` : `${(s / 60).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} мин`);

/** Строка в лог CLI: по скорости базы (событий/с) — сколько ещё ждать и чем сократить. */
export function compareCostLine(c: CompareCost, rate: number): string {
  if (!(rate > 0) || !Number.isFinite(rate)) return 'ops compare: оценка времени — нет (скорость базы не замерена)';
  const a = sec(c.events.compare, rate); const b = sec(c.events.edges, rate); const j = sec(c.events.joint, rate);
  const total = a + b + j;
  const parts = [`сравнение ≈ ${human(a)}`, ...(c.ranged > 0 ? [`края ${c.ranged} вилок ≈ ${human(b)}`, `сочетания ${c.jointCut ? '≤' : '≈'} ${human(j)}${c.jointCut ? ' (упрутся в бюджет — часть «не проверено»)' : ''}`] : [])];
  const cut = total > 120 ? '; сократить: --joint-budget 0 (без сочетаний), --R n (без добора точности)' : '';
  return `ops compare: оценка по скорости базы (${Math.round(rate).toLocaleString('ru-RU')} событий/с): ${parts.join(', ')} — итого ≈ ${human(total)} (грубо, ±50 %: скорость события у краёв и вариантов своя; без добора точности сравнения и бисекции порога)${cut}`;
}
