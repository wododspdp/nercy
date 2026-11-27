/**
 * МАППИНГ СИМПТОМ → УЗЕЛ ДЕРЕВА + КАНАЛ ПОТЕРЬ. Правится владельцем.
 *
 * Разделение сознательное: текст симптома живёт в `symptoms.ts`, модель — здесь.
 * Переписать формулировку можно, не трогая расчёт, и наоборот.
 *
 * `channel` — КАК считаются деньги (формулы в `estimates.ts`):
 *   leak — теряем заявки:  заявок/мес × доля потерь × конверсия × чек
 *   time — ручной труд:    часов/нед × 4,33 × стоимость часа
 *   risk — сбои и зависимости: вероятность за месяц × цена события
 *
 * `severity` 1..3 — насколько сильно симптом бьёт по своему каналу. Это ВЕС, а
 * не деньги: коэффициенты каждой ступени заданы вилками в `estimates.ts`.
 *
 * ⚠ Каскад берётся НЕ отсюда, а из `pulls` дерева: симптом обязан знать только
 * свой узел. Иначе один и тот же узел тянул бы разные цепочки в зависимости от
 * того, каким симптомом его зажгли, и карта перестала бы быть картой.
 */
import type { LossChannel } from './estimates.js';

export interface SymptomMapping {
  symptomId: string;
  /** id узла из template-tree.ts */
  nodeId: string;
  channel: LossChannel;
  severity: 1 | 2 | 3;
  /**
   * Группа перекрытия: симптомы, которые описывают ОДНУ И ТУ ЖЕ потерю разными
   * словами. Внутри группы вклады не складываются наивно (см. `OVERLAP` в
   * estimates.ts): для потока — каскадом по остатку, для труда — с понижающим
   * коэффициентом. Без группы симптом считается независимым.
   */
  overlapGroup?: string;
  /**
   * Работа делается НА КАЖДЫЙ ЗАКАЗ — значит её объём растёт вместе с потоком.
   *
   * 🔴 ЗАМЕР РЕВЬЮ: «Счета и договоры набиваем руками» показывал одинаковые
   * 33–56 часов при 12 заявках в месяц и при 600. Для недельной сводки это
   * верно (её собирают одинаково при любом потоке), для документов по заказу —
   * нет. Именно этот рост фаундер чувствует первым, когда удваивает оборот:
   * выручка выросла вдвое, а ручной работы стало вдвое больше вместе с ней.
   */
  volumeSensitive?: boolean;
}

export const SYMPTOM_TO_NODE: readonly SymptomMapping[] = [
  // ── один и тот же входящий поток заявок: считаем каскадом, не суммой ────
  { symptomId: 'chat-leads', nodeId: 'traffic', channel: 'leak', severity: 3, overlapGroup: 'inbound' },
  { symptomId: 'slow-first-reply', nodeId: 'firstreply', channel: 'leak', severity: 3, overlapGroup: 'inbound' },
  { symptomId: 'lost-followup', nodeId: 'qualify', channel: 'leak', severity: 2, overlapGroup: 'inbound' },

  // ── одно и то же хождение за разбросанными данными ──────────────────────
  { symptomId: 'no-single-base', nodeId: 'base', channel: 'time', severity: 2, overlapGroup: 'scattered-data' },
  { symptomId: 'no-status', nodeId: 'progress', channel: 'time', severity: 2, overlapGroup: 'scattered-data', volumeSensitive: true },
  { symptomId: 'manual-report', nodeId: 'report', channel: 'time', severity: 2, overlapGroup: 'scattered-data' },

  /**
   * ── одни и те же согласования у владельца ───────────────────────────────
   * 🔴 ЗАВЕДЕНО ПО РЕВЬЮ: «согласование цены проходит внутри» и «без меня
   * ничего не двигается» описывают ДОСЛОВНО одни и те же часы одного и того же
   * человека. Считать их независимыми — двойной счёт по определению.
   */
  { symptomId: 'owner-decides-all', nodeId: 'control', channel: 'time', severity: 3, overlapGroup: 'approvals' },
  { symptomId: 'ad-hoc-pricing', nodeId: 'offer', channel: 'time', severity: 2, overlapGroup: 'approvals', volumeSensitive: true },

  // ── независимые ─────────────────────────────────────────────────────────
  { symptomId: 'bus-factor', nodeId: 'rules', channel: 'risk', severity: 3 },
  { symptomId: 'manual-docs', nodeId: 'docs', channel: 'time', severity: 2, volumeSensitive: true },
  { symptomId: 'rework', nodeId: 'accept', channel: 'risk', severity: 2 },
  { symptomId: 'no-onboarding', nodeId: 'roles', channel: 'time', severity: 2 },

  /**
   * 🔴 СТУПЕНЬ ПОНИЖЕНА ДО 1. Ревью справедливо указало: зависшая оплата —
   * это ЗАМОРОЖЕННЫЕ деньги, а не утраченные, и «прибыль по заказу не видна» —
   * это качество решений, а не месячное событие с ценой в процентах выручки.
   * Считать их наравне с настоящими потерями значит завышать итог категориальной
   * ошибкой. Полностью убирать нельзя: цена у обоих реальна.
   */
  { symptomId: 'late-payments', nodeId: 'debts', channel: 'risk', severity: 1 },
  { symptomId: 'unknown-margin', nodeId: 'margin', channel: 'risk', severity: 1 },
];

const BY_SYMPTOM = new Map(SYMPTOM_TO_NODE.map((m) => [m.symptomId, m]));

export function mappingFor(symptomId: string): SymptomMapping | undefined {
  return BY_SYMPTOM.get(symptomId);
}
