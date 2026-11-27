import type { NetworkCfg } from '@ops/core';
import type { M3Task } from './m3.js';
import { BUSINESS_M3_TASKS } from './business-tasks.js';

/**
 * Curated M3 tasks. The true model (trueNet) is held by the engine — the player does NOT see it,
 * only a messy legend + a log. Every legend contains ≥1 red herring (marked).
 */
const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });

const REWORK_NET: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.5), route: 'PROC' },
    { id: 'PROC', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'QC', prob: 1 }] },
    { id: 'QC', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'SINK', prob: 0.8 }, { to: 'QC', prob: 0.2 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

const TANDEM_NET: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.6), route: 'INTAKE' },
    { id: 'INTAKE', kind: 'station', servers: 1, service: EXP(0.8), out: [{ to: 'REVIEW', prob: 1 }] },
    { id: 'REVIEW', kind: 'station', servers: 1, service: EXP(1.2), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

const SPLIT_NET: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.7), route: 'TRIAGE' },
    { id: 'TRIAGE', kind: 'station', servers: 1, service: EXP(0.5), out: [{ to: 'FAST', prob: 0.6 }, { to: 'SLOW', prob: 0.4 }] },
    { id: 'FAST', kind: 'station', servers: 1, service: EXP(0.8), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SLOW', kind: 'station', servers: 1, service: EXP(2.0), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

const TANDEM3_NET: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.5), route: 'A' },
    { id: 'A', kind: 'station', servers: 1, service: EXP(0.7), out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, service: EXP(1.4), out: [{ to: 'C', prob: 1 }] },
    { id: 'C', kind: 'station', servers: 1, service: EXP(0.9), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

/** The original four: abstract legends on which the M3 level was calibrated. */
const M3_CURATED: M3Task[] = [
  {
    id: 'm3-rework',
    title: 'M3: разбор с доработкой',
    narrative:
      'Заявки идут в обработку, затем на контроль качества (QC).\n' +
      'Часть заявок с QC возвращается — их «прогоняют заново».\n' +
      'Говорят, «есть ещё архивная папка, куда всё копируется» — но она не тормозит поток.\n' +
      'Построй модель по логу: узлы, сервис, маршруты (включая петлю).',
    lambda: 0.5, demandCv: 1, slo: 12,
    trueNet: REWORK_NET,
    redHerring: '«архивная папка» — отвлекающий узел: копирование не влияет на поток, добавлять его НЕ надо (парсимония).',
  },
  {
    id: 'm3-tandem',
    title: 'M3: приём → ревью',
    narrative:
      'Поток проходит приём (INTAKE), затем ревью (REVIEW), затем выходит.\n' +
      'Приём быстрее ревью. Возвратов нет.\n' +
      'Менеджер «иногда сам смотрит параллельно» — но это не отдельный узел потока.\n' +
      'Построй модель по логу.',
    lambda: 0.6, demandCv: 1, slo: 15,
    trueNet: TANDEM_NET,
    redHerring: '«менеджер смотрит параллельно» — не узел потока; добавлять параллельную ветку НЕ надо.',
  },
  {
    id: 'm3-split',
    title: 'M3: сортировка → быстрый/медленный',
    narrative:
      'Заявки проходят сортировку (TRIAGE), затем идут в быструю (FAST) или медленную (SLOW) обработку.\n' +
      'По логу: ~60% в быструю, ~40% в медленную. SLOW заметно дольше.\n' +
      '«Есть дежурный, который иногда помогает обеим» — но это не отдельный узел маршрута.\n' +
      'Построй модель: сортировка + развилка 60/40 + два обработчика.',
    lambda: 0.7, demandCv: 1, slo: 12,
    trueNet: SPLIT_NET,
    redHerring: '«дежурный помогает обеим» — не узел маршрута; развилка ровно TRIAGE→{FAST,SLOW}.',
  },
  {
    id: 'm3-tandem3',
    title: 'M3: три этапа подряд',
    narrative:
      'Поток проходит три этапа A→B→C подряд, возвратов нет.\n' +
      'По логу: B заметно медленнее A и C (узкое место в середине).\n' +
      '«Отдел контроля раз в день сверяет пачкой» — фоновая сверка, не в потоке заявки.\n' +
      'Построй модель: три станции подряд с наблюдённым сервисом.',
    lambda: 0.5, demandCv: 1, slo: 14,
    trueNet: TANDEM3_NET,
    redHerring: '«отдел контроля пачкой» — не онлайн-узел потока; цепочка ровно A→B→C.',
  },
];

/**
 * Tasks on MEASURED material of a real business (`business-tasks.ts`) are added to the four.
 * The abstract legends stay — they are cheaper for a first
 * pass; the recognizable scene follows, on the same mechanics.
 */
export const M3_TASKS: M3Task[] = [...M3_CURATED, ...BUSINESS_M3_TASKS];
