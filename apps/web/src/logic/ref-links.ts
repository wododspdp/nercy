/**
 * С4 (06.11): из окна «Схема» — в карточку Справочника. Каждое место окна, которое показывает механизм
 * или итог прогона, ведёт в СВОЮ карточку (а не на общий раздел). Таблица — единственный источник:
 * `ref-links.test.ts` проверяет, что каждая карточка существует в справочнике.
 */
import { GLOSSARY, REF_FORMULAS, REF_METRICS, REF_PRINCIPLES, REF_TERMS } from '@ops/tasks';

export const REF_LINK = {
  /** причина ожидания шага: нет в смене / все заняты / заблокировано / прочее */
  waitCause: 't-wait-cause',
  /** раздача работы: любой свободный / по списку / ждать своего */
  dispatch: 't-dedicated-assignment',
  /** строки смен человека */
  shifts: 't-staffing-schedule',
  /** «на месте 0.8» */
  presence: 't-presence-probability',
  /** «по звонку 30» */
  onCall: 't-on-call',
  /** связность присутствия (раз в сутки / 12 ч) */
  presenceBlock: 't-presence-block',
  /** своя доля связи у типа заявки */
  classShare: 't-job-class',
  /** цели калибровки */
  calibration: 't-calibration',
  /** деньги на находках — своя карточка (ревью С4: t-cost-of-delay — одна фраза, не про потери и метки) */
  money: 't-findings-money',
  /** «час ожидания» в ценах находок */
  waitPrice: 't-cost-of-delay',
  /** «потеря заявки» в ценах находок */
  lostPrice: 't-loss-vs-wait',
  /** время прохода по типам, p50 / p95 */
  leadP95: 't-percentile',
} as const satisfies Record<string, string>;

export type RefLinkKey = keyof typeof REF_LINK;

/** Подпись ссылки — русское имя карточки (или id, если карточки нет: тест это ловит). */
export function refTitle(id: string): string {
  // «Выжимка» 07.11: ссылки ведут и в метрики, формулы, принципы, ядро — не только в термины
  return REF_TERMS.find((t) => t.id === id)?.ru
    ?? REF_METRICS.find((t) => t.id === id)?.ru
    ?? REF_FORMULAS.find((t) => t.id === id)?.ru
    ?? REF_PRINCIPLES.find((t) => t.id === id)?.ru
    ?? GLOSSARY.find((t) => t.id === id)?.term
    ?? id;
}
