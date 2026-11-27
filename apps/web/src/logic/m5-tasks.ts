import type { M5Task } from './m5.js';

/**
 * Curated M5 tasks. 6 stages. Demand/dynamics are held by the engine. One task is
 * an irreversible trap (the cheap technology: inexpensive, but with a ceiling of 3 → it cannot carry late growth).
 */
export const M5_TASKS: M5Task[] = [
  {
    id: 'm5-growth',
    title: 'M5: растущий спрос (найм с лагом)',
    narrative:
      'Спрос растёт 6 месяцев подряд. Найм приходит через 1 месяц (лаг).\n' +
      'Нанимай ЗАРАНЕЕ — иначе не успеешь под рост, и SLO провалится.\n' +
      'Но лишние люди — постоянная затрата. Держи ровно нужное.',
    stages: [
      { lambda: 1, slo: 10 }, { lambda: 1.5, slo: 10 }, { lambda: 2, slo: 10 },
      { lambda: 2.5, slo: 10 }, { lambda: 3, slo: 10 }, { lambda: 3.5, slo: 10 },
    ],
    serviceMean: 1, hireLag: 1, hireCost: 8, initialCapacity: 2, maxHirePerStage: 3,
    flex: { costPerStage: 5, maxCapacity: 8 },
  },
  {
    id: 'm5-peak',
    title: 'M5: пик и спад',
    narrative:
      'Спрос растёт к пику на 4-м месяце, затем спадает.\n' +
      'Нарасти мощность к пику, но НЕ держи её на спаде (постоянная затрата).\n' +
      'Увольнение мгновенно, найм — с лагом 1.',
    stages: [
      { lambda: 1.5, slo: 10 }, { lambda: 3, slo: 10 }, { lambda: 4.5, slo: 10 },
      { lambda: 5, slo: 10 }, { lambda: 2.5, slo: 10 }, { lambda: 1.5, slo: 10 },
    ],
    serviceMean: 1, hireLag: 1, hireCost: 6, initialCapacity: 2, maxHirePerStage: 3,
    flex: { costPerStage: 5, maxCapacity: 10 },
  },
  {
    id: 'm5-trap',
    title: 'M5: дешёвая технология (ловушка)',
    narrative:
      'Два варианта на СТАРТ (необратимо): дешёвая линия (потолок 3) или гибкая (дороже, потолок 10).\n' +
      'Первые месяцы спрос низкий — дешёвая выглядит выгоднее.\n' +
      'НО на 5-6-м месяце спрос удваивается — дешёвая упрётся в потолок и провалит SLO.\n' +
      'Смотри ВПЕРЁД: дёшево сейчас может запереть потолок потом.',
    stages: [
      { lambda: 1, slo: 12 }, { lambda: 1, slo: 12 }, { lambda: 1.5, slo: 12 },
      { lambda: 2, slo: 12 }, { lambda: 4, slo: 12 }, { lambda: 4, slo: 12 },
    ],
    serviceMean: 1, hireLag: 1, hireCost: 6, initialCapacity: 2, maxHirePerStage: 3,
    flex: { costPerStage: 6, maxCapacity: 10 },
    cheap: { costPerStage: 3, maxCapacity: 3 }, // потолок 3 → λ=4 (ρ≥1) не тянет
  },
];
