import { validateTask } from './validate.js';
import type { Task } from './dsl.js';

/**
 * Curated pack. Every task is solvable (checked by the solver in tests), the
 * frontier is computed by the solver at runtime, principle/syllabus tags are filled in.
 * Domains alternate: reconciliation / ticketing / agency / classic.
 *
 * Decision model: number of servers and buffer capacity per station (with prices).
 * Router stations are modelled with instant service (serviceMean≈0, deterministic).
 */

const OUT = 'OUT';

const RAW: unknown[] = [
  // ── T1 ─────────────────────────────────────────────────────────────
  {
    id: 't1-little-cafe',
    tier: 1,
    domain: 'classic',
    title: 'Кофейня: сколько бариста',
    narrative:
      'Утренний поток гостей стабилен.\nОдна стойка выдачи, обслуживание ~1 мин.\nЦель: p95 времени ожидания ≤ 8 мин.\nБюджет ограничен — не переукомплектуй.',
    source: { id: 'SRC', route: 'BAR' },
    stations: [
      { id: 'BAR', serviceMean: 1.0, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 4, costPerServer: 100 } },
    ],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 8 },
    budget: 250,
    principleTags: ['little'],
    syllabusTags: ['hs-ch7'],
  },
  {
    id: 't1-kingman-gateway',
    tier: 1,
    domain: 'ticketing',
    title: 'Платёжный шлюз у кромки',
    narrative:
      'Пики продаж билетов гонят шлюз к перегрузу.\nОдин обработчик, сервис ~1 с.\nУтилизация близка к 1 — очередь взрывается.\nЦель: p95 ≤ 10 с в бюджете.',
    source: { id: 'SRC', route: 'GATE' },
    stations: [
      { id: 'GATE', serviceMean: 1.0, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 3, costPerServer: 120 } },
    ],
    demand: { lambda: 0.9, cv: 1 },
    slo: { p95LeadTime: 10 },
    budget: 260,
    principleTags: ['kingman'],
    syllabusTags: ['hs-ch8', 'reinertsen-ch3'],
  },
  {
    id: 't1-variability-manual',
    tier: 1,
    domain: 'reconciliation',
    title: 'Ручные исключения: разброс времени',
    narrative:
      'Ручной разбор банковских исключений.\nЗагрузка умеренная, НО время сильно скачет.\nВысокая вариабельность раздувает ожидание.\nЦель: p95 ≤ 9 ч.',
    source: { id: 'SRC', route: 'MANUAL' },
    stations: [
      { id: 'MANUAL', serviceMean: 1.0, serviceCv: 2.0, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 3, costPerServer: 100 } },
    ],
    demand: { lambda: 0.6, cv: 1 },
    slo: { p95LeadTime: 9 },
    budget: 250,
    principleTags: ['variability'],
    syllabusTags: ['hs-ch8'],
  },
  {
    id: 't1-pooling-retainer',
    tier: 1,
    domain: 'agency',
    title: 'Ретейнер-очередь: общий пул',
    narrative:
      'Заявки клиентов идут в общую очередь.\nОдна команда обслуживает всех (пул).\nНагрузка высокая — одному не вывезти.\nЦель: p95 ≤ 8 дней в бюджете.',
    source: { id: 'SRC', route: 'POOL' },
    stations: [
      { id: 'POOL', serviceMean: 1.0, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 4, costPerServer: 100 } },
    ],
    demand: { lambda: 1.6, cv: 1 },
    slo: { p95LeadTime: 8 },
    budget: 350,
    principleTags: ['pooling'],
    syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 't1-buffer-ward',
    tier: 1,
    domain: 'classic',
    title: 'Приёмный покой → палата: буфер',
    narrative:
      'Приёмный передаёт пациентов в палату.\nМало мест ожидания — приёмный блокируется.\nБлокировка раздувает время в системе.\nЦель: p95 ≤ 12 ч; добери буфер.',
    source: { id: 'SRC', route: 'TRIAGE' },
    stations: [
      { id: 'TRIAGE', serviceMean: 0.7, serviceCv: 1, out: [{ to: 'WARD', prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
      { id: 'WARD', serviceMean: 0.7, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 }, buffer: { min: 0, max: 5, costPerUnit: 40 } },
    ],
    demand: { lambda: 0.8, cv: 1 },
    /*
     * THE SLO WAS RECALIBRATED FROM 11 TO 12 — not a relaxation but a corrected
     * measurement. The former calibration was taken on a short window (warm-up
     * 1 000, horizon 8 000), where p95 is systematically UNDERSTATED. On the exact
     * verdict window it turned out that the cheap correct answer (buffer 1, cost
     * 40) meets SLO 11 in only 87–88 % of replications at a 0.9 threshold — the
     * old window lied IN FAVOUR of the task, and on an honest measurement it could
     * not be passed with the cheap answer at all.
     * Measured on the verdict profile (R=20, 2 000/32 000, jitter 0.1), production seed:
     *   SLO 11 → buffer 0: 0.35 (fail), buffer 1: 0.90 (exactly on the edge);
     *   SLO 12 → buffer 0: 0.45 (fail), buffer 1: 0.95 (pass), buffer 2: 1.00.
     *
     * POPULATION CONTROL (a diagnosis from ONE seed is not a diagnosis). Same
     * conditions, 10 different seeds, buffer 1:
     *   SLO 11: shares [0.90 0.90 0.85 0.65 1.00 0.95 0.80 0.75 0.85 0.75],
     *           mean 0.840 — the threshold holds on only 4 seeds out of 10;
     *   SLO 12: shares [0.95 0.95 1.00 0.80 1.00 1.00 0.90 0.95 0.90 0.90],
     *           mean 0.935 — holds on 9 out of 10.
     * So at SLO 11 the cheap correct answer would fail for MOST players, and that
     * is a property of the task, not the luck of one run.
     * Lesson control: buffer 0 fails on EVERY one of the 10 seeds at both
     * thresholds (mean 0.24 and 0.35) — "too few waiting places" still fails the task.
     * The option "lower λ to 0.7" was rejected by measurement: even buffer 0 passes
     * there (0.95), and the lesson disappears.
     */
    slo: { p95LeadTime: 12 },
    budget: 150,
    principleTags: ['buffer'],
    syllabusTags: ['hs-ch9'],
  },
  {
    id: 't1-split-operators',
    tier: 1,
    domain: 'ticketing',
    title: 'Два оператора: балансировка',
    narrative:
      'Поток делится на две линии (60/40).\nЁмкость линий надо подогнать под сплит.\nПерекос → одна линия в перегрузе.\nЦель: p95 ≤ 9 в бюджете.',
    source: { id: 'SRC', route: 'DISP' },
    stations: [
      { id: 'DISP', serviceMean: 0.001, serviceCv: 0, out: [{ to: 'A', prob: 0.6 }, { to: 'B', prob: 0.4 }], servers: { min: 1, max: 1, costPerServer: 0 } },
      { id: 'A', serviceMean: 1.0, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 3, costPerServer: 100 } },
      { id: 'B', serviceMean: 1.0, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 2, costPerServer: 100 } },
    ],
    demand: { lambda: 1.2, cv: 1 },
    slo: { p95LeadTime: 9 },
    budget: 350,
    principleTags: ['pooling', 'kingman'],
    syllabusTags: ['hs-ch8'],
  },

  // ── T2 ─────────────────────────────────────────────────────────────
  {
    id: 't2-toc-bottleneck',
    tier: 2,
    domain: 'reconciliation',
    title: 'Сверка: найди и расшей горлышко',
    narrative:
      'Конвейер сверки из 4 шагов.\nОдин шаг заметно медленнее прочих.\nБюджет хватает на один апгрейд.\nЦель: p95 ≤ 15; вложись в горлышко.',
    source: { id: 'SRC', route: 'S1' },
    stations: [
      { id: 'S1', serviceMean: 0.5, serviceCv: 1, out: [{ to: 'S2', prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
      { id: 'S2', serviceMean: 1.0, serviceCv: 1, out: [{ to: 'S3', prob: 1 }], servers: { min: 1, max: 3, costPerServer: 70 } },
      { id: 'S3', serviceMean: 0.667, serviceCv: 1, out: [{ to: 'S4', prob: 1 }], servers: { min: 1, max: 2, costPerServer: 70 } },
      { id: 'S4', serviceMean: 0.5, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
    ],
    demand: { lambda: 0.85, cv: 1 },
    slo: { p95LeadTime: 15 },
    budget: 220,
    principleTags: ['toc'],
    syllabusTags: ['goldratt-goal'],
  },
  {
    id: 't2-subordination',
    tier: 2,
    domain: 'agency',
    title: 'Подчинение: не корми не-горлышко',
    narrative:
      'Две стадии: медленная и быстрая.\nДеньги хватает только на одно усиление.\nВложишь в быструю — горлышко останется.\nЦель: p95 ≤ 14; подчини решение горлышку.',
    source: { id: 'SRC', route: 'SLOW' },
    stations: [
      { id: 'SLOW', serviceMean: 1.0, serviceCv: 1, out: [{ to: 'FAST', prob: 1 }], servers: { min: 1, max: 3, costPerServer: 60 } },
      { id: 'FAST', serviceMean: 0.5, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 3, costPerServer: 60 } },
    ],
    demand: { lambda: 0.85, cv: 1 },
    slo: { p95LeadTime: 14 },
    budget: 200,
    principleTags: ['toc'],
    syllabusTags: ['goldratt-goal'],
  },
  {
    id: 't2-buffer-sizing',
    tier: 2,
    domain: 'classic',
    title: 'Склад → отгрузка: размер буфера',
    narrative:
      'Три участка фулфилмента подряд.\nСередина блокируется без места ожидания.\nРазмер буфера решает p95.\nЦель: p95 ≤ 11.5 в бюджете.',
    source: { id: 'SRC', route: 'S1' },
    stations: [
      { id: 'S1', serviceMean: 0.7, serviceCv: 1, out: [{ to: 'S2', prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
      { id: 'S2', serviceMean: 0.7, serviceCv: 1, out: [{ to: 'S3', prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 }, buffer: { min: 0, max: 6, costPerUnit: 35 } },
      { id: 'S3', serviceMean: 0.595, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
    ],
    demand: { lambda: 0.8, cv: 1 },
    /*
     * At SLO 12 the CHEAP WRONG answer (buffer S2=1) used to pass — but only on the
     * production verdict seed, exactly on the 0.90 edge. The seed is the same for
     * all players, so "got lucky" turned into "always passes".
     * Measured on the verdict profile (R=20, 2 000/32 000, jitter 0.1), production seed + 10 others:
     *   SLO 12   → buffer 1: production 0.90, mean 0.795, 2/10 hold;  buffer 2: 1.00, 0.990, 10/10
     *   SLO 11.5 → buffer 1: production 0.85, mean 0.670, 0/10 hold;  buffer 2: 0.95, 0.970, 10/10
     *   SLO 11   → buffer 2 is already on the edge (mean 0.890, 6/10) — too strict.
     * 11.5 separates the answers with a margin both ways; the lesson of the task
     * ("the buffer decides p95") is intact.
     * The lock for this class is `curated-verdict-calibration.test.ts` (nothing
     * cheaper than the reference passes).
     */
    slo: { p95LeadTime: 11.5 },
    budget: 200,
    principleTags: ['buffer'],
    syllabusTags: ['hs-ch9'],
  },
  {
    id: 't2-two-streams',
    tier: 2,
    domain: 'reconciliation',
    title: 'Два потока на общем ресурсе',
    narrative:
      'Два входных потока сходятся на общем узле.\nПредобработка быстрая, общий узел — нет.\nСуммарная нагрузка давит на ресурс.\nЦель: p95 ≤ 10 в бюджете.',
    source: { id: 'SRC', route: 'DISP' },
    stations: [
      { id: 'DISP', serviceMean: 0.001, serviceCv: 0, out: [{ to: 'F1', prob: 0.5 }, { to: 'F2', prob: 0.5 }], servers: { min: 1, max: 1, costPerServer: 0 } },
      { id: 'F1', serviceMean: 0.5, serviceCv: 1, out: [{ to: 'SHARED', prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
      { id: 'F2', serviceMean: 0.5, serviceCv: 1, out: [{ to: 'SHARED', prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
      { id: 'SHARED', serviceMean: 1.0, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 4, costPerServer: 100 } },
    ],
    demand: { lambda: 1.5, cv: 1 },
    slo: { p95LeadTime: 10 },
    budget: 350,
    principleTags: ['pooling'],
    syllabusTags: ['cachon-terwiesch'],
  },
  {
    id: 't2-frontier-tradeoff',
    tier: 2,
    domain: 'ticketing',
    title: 'Компромисс cost × p95',
    narrative:
      'Продажи требуют быстрого шлюза.\nБольше серверов — ниже p95, но дороже.\nОтдача убывает (U-кривая).\nЦель: p95 ≤ 8; смотри фронтир.',
    source: { id: 'SRC', route: 'GATE' },
    stations: [
      { id: 'GATE', serviceMean: 1.0, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 5, costPerServer: 100 } },
    ],
    demand: { lambda: 1.4, cv: 1 },
    slo: { p95LeadTime: 8 },
    budget: 500,
    principleTags: ['cost_frontier'],
    syllabusTags: ['reinertsen-ch2'],
  },
  {
    id: 't2-rework-loop',
    tier: 2,
    domain: 'agency',
    title: 'Петля доработок',
    narrative:
      'Часть работ возвращается на доработку (20%).\nВозврат раздувает эффективную нагрузку.\nСайзинг по входному λ обманывает.\nЦель: p95 ≤ 10; учитывай петлю.',
    source: { id: 'SRC', route: 'WORK' },
    stations: [
      { id: 'WORK', serviceMean: 1.0, serviceCv: 1, out: [{ to: OUT, prob: 0.8 }, { to: 'WORK', prob: 0.2 }], servers: { min: 1, max: 3, costPerServer: 120 } },
    ],
    demand: { lambda: 0.7, cv: 1 },
    slo: { p95LeadTime: 10 },
    budget: 300,
    principleTags: ['kingman', 'toc'],
    syllabusTags: ['hs-ch9'],
  },
  /* ── Tasks on physics the bank used to lack ────────────────────────────
     `buildNetwork` originally knew three node kinds out of seven, so three
     mechanics — retry with visible loss, a delay node and parallel assembly —
     existed in the engine but there was no way to pose a task on them. */
  {
    id: 't1-retry-capacity',
    tier: 1,
    domain: 'agency',
    title: 'Повторы съедают мощность',
    narrative:
      'Часть попыток обработки не удаётся и делается заново.\n'
      + 'Наивный расчёт загрузки считает КАЖДУЮ заявку один раз — и врёт.\n'
      + 'Исчерпавшие попытки уходят в возврат: это видимая потеря, а не «ничего».\n'
      + 'Цель: p95 ≤ 12 при потерях не выше 1 %.',
    source: { id: 'SRC', route: 'ОБРАБОТКА' },
    stations: [
      {
        id: 'ОБРАБОТКА',
        serviceMean: 1.0,
        serviceCv: 1,
        out: [
          { to: OUT, prob: 0.7 },
          { to: 'ОБРАБОТКА', prob: 0.3, retry: { maxAttempts: 3, backoffMean: 0.5, dlq: 'ВОЗВРАТ' } },
        ],
        servers: { min: 1, max: 4, costPerServer: 100 },
      },
    ],
    demand: { lambda: 0.8, cv: 1 },
    /* Losses with three retries are unavoidable (0.3⁴ ≈ 0.8 %), and the tolerance
       is stated EXPLICITLY: "how much we are willing to lose" is a decision, not a
       side effect. */
    slo: { p95LeadTime: 12, maxLossRate: 0.01 },
    budget: 400,
    principleTags: ['little', 'variability'],
    syllabusTags: ['hs-ch7'],
  },
  {
    id: 't1-transit-leadtime',
    tier: 1,
    domain: 'classic',
    title: 'Плечо доставки: людей добавлять бесполезно',
    narrative:
      'Между приёмом и выдачей — путь длиной ~6 единиц времени.\n'
      + 'У пути нет очереди и нет мощности: сколько выехало, столько и едет.\n'
      + 'Расшивать станции приборами можно сколько угодно — плечо не сократится.\n'
      + 'Замер: от 2 приборов к 4 хвост падает с 14.9 до 14.3 — на 4 % за двойную цену.\n'
      + 'Цель: p95 ≤ 16 в бюджете.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 1.0,
        serviceCv: 1,
        out: [{ to: 'ПУТЬ', prob: 1 }],
        servers: { min: 1, max: 4, costPerServer: 90 },
      },
      {
        id: 'ВЫДАЧА',
        serviceMean: 1.0,
        serviceCv: 1,
        out: [{ to: OUT, prob: 1 }],
        servers: { min: 1, max: 4, costPerServer: 90 },
      },
    ],
    transits: [{ id: 'ПУТЬ', meanTime: 6, cv: 0.5, out: [{ to: 'ВЫДАЧА', prob: 1 }] }],
    demand: { lambda: 0.9, cv: 1 },
    /* The threshold is MEASURED, not assigned: with one server per station p95 =
       53.6, with two — 14.9; beyond that the transit dominates and the gain nearly
       vanishes. */
    slo: { p95LeadTime: 16 },
    budget: 400,
    principleTags: ['little', 'toc'],
    syllabusTags: ['hs-ch7'],
  },
  {
    id: 't2-forkjoin-slowest',
    tier: 2,
    domain: 'reconciliation',
    title: 'Две проверки параллельно: ждут медленную',
    narrative:
      'Заявку проверяют две службы одновременно, готово — когда готовы обе.\n'
      + 'Время сборки — МАКСИМУМ по ветвям, а не сумма и не среднее.\n'
      + 'Поэтому ускорять быструю ветвь бессмысленно: ждут другую.\n'
      + 'Цель: p95 ≤ 16 в бюджете.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 0.5,
        serviceCv: 1,
        out: [{ to: 'РАЗВИЛКА', prob: 1 }],
        servers: { min: 2, max: 2, costPerServer: 0 },
      },
      {
        id: 'БЫСТРАЯ',
        serviceMean: 1.0,
        serviceCv: 1,
        out: [{ to: 'СБОРКА', prob: 1 }],
        servers: { min: 1, max: 4, costPerServer: 80 },
      },
      {
        id: 'МЕДЛЕННАЯ',
        serviceMean: 3.0,
        serviceCv: 1,
        out: [{ to: 'СБОРКА', prob: 1 }],
        servers: { min: 1, max: 6, costPerServer: 80 },
      },
    ],
    forks: [{ id: 'РАЗВИЛКА', branches: ['БЫСТРАЯ', 'МЕДЛЕННАЯ'] }],
    joins: [{ id: 'СБОРКА', out: [{ to: OUT, prob: 1 }] }],
    demand: { lambda: 0.5, cv: 1 },
    slo: { p95LeadTime: 16 },
    budget: 800,
    principleTags: ['toc', 'variability'],
    syllabusTags: ['hs-ch9'],
  },
];

/**
 * PREDICT tasks: the configuration is FIXED (servers.min==max, buffer ∞) — the
 * player does not build the system but PREDICTS its behaviour (worksheet
 * ρ→Wq→CT→L→p95). Kept apart from CURATED: solver tests and design mastery do
 * not touch them.
 */
const RAW_PREDICT: unknown[] = [
  {
    id: 'p1-mm1-gateway',
    tier: 1,
    domain: 'ticketing',
    title: 'Предскажи: шлюз M/M/1 (ρ=0.8)',
    narrative:
      'Готовая система: один шлюз, сервис ~1 с (CV=1).\nВход пуассоновский, λ=0.8 → ρ=0.8.\nПредскажи ρ, Wq, CT, L и p95 ДО прогона.\nПодсказка: M/M/1, Wq=ρ/(μ−λ).',
    source: { id: 'SRC', route: 'GATE' },
    stations: [
      { id: 'GATE', serviceMean: 1.0, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
    ],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 20 },
    budget: 100,
    mode: 'predict',
    runBudget: 3,
    predictStationId: 'GATE',
    principleTags: ['kingman', 'little'],
    syllabusTags: ['hs-ch8'],
  },
  {
    id: 'p1-mm2-pool',
    tier: 1,
    domain: 'agency',
    title: 'Предскажи: пул из 2 (ρ=0.7)',
    narrative:
      'Готовый пул: 2 сервера, сервис ~1 (CV=1).\nОбщая очередь, λ=1.4 → ρ=0.7.\nПредскажи ρ, Wq, CT, L и p95.\nПул режет ожидание против двух раздельных.',
    source: { id: 'SRC', route: 'POOL' },
    stations: [
      { id: 'POOL', serviceMean: 1.0, serviceCv: 1, out: [{ to: OUT, prob: 1 }], servers: { min: 2, max: 2, costPerServer: 0 } },
    ],
    demand: { lambda: 1.4, cv: 1 },
    slo: { p95LeadTime: 15 },
    budget: 100,
    mode: 'predict',
    runBudget: 3,
    predictStationId: 'POOL',
    principleTags: ['pooling', 'kingman'],
    syllabusTags: ['hs-ch8'],
  },
  {
    id: 'p1-variability',
    tier: 1,
    domain: 'reconciliation',
    title: 'Предскажи: разброс времени (CV=2)',
    narrative:
      'Готовая станция: 1 сервер, ρ=0.6, НО сервис скачет (CV=2).\nВысокая вариабельность раздувает Wq.\nПредскажи ρ, Wq, CT, L и p95.\nПодсказка: Kingman — (Ca²+Cs²)/2 масштабирует ожидание.',
    source: { id: 'SRC', route: 'MANUAL' },
    stations: [
      { id: 'MANUAL', serviceMean: 1.0, serviceCv: 2.0, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
    ],
    demand: { lambda: 0.6, cv: 1 },
    slo: { p95LeadTime: 30 },
    budget: 100,
    mode: 'predict',
    runBudget: 3,
    predictStationId: 'MANUAL',
    principleTags: ['variability', 'kingman'],
    syllabusTags: ['hs-ch8'],
  },
];

/**
 * ESTIMATE tasks: the true λ/μ/CV are HIDDEN from the player. The engine
 * generates a sample of observations, the player estimates λ̂/μ̂/ĈV/ρ̂ from the
 * data (tolerance z·SE). The config is fixed (single station, min==max).
 * serviceCv>0 (otherwise there is nothing to estimate).
 */
const RAW_ESTIMATE: unknown[] = [
  {
    id: 'e1-gateway', tier: 1, domain: 'ticketing',
    title: 'Оцени: шлюз по логу',
    narrative:
      'Дан лог наблюдений шлюза: межприходы и времена сервиса.\nИстинные параметры скрыты.\nОцени λ, μ, CV сервиса и загрузку ρ по выборке.\nПодсказка: ставка = 1/среднее; ĈV = s/x̄.',
    source: { id: 'SRC', route: 'GATE' },
    stations: [
      { id: 'GATE', serviceMean: 1.0, serviceCv: 1.5, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
    ],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 20 }, budget: 100,
    mode: 'estimate', principleTags: ['variability'], syllabusTags: ['mit-18.05'],
  },
  {
    id: 'e2-pool', tier: 1, domain: 'agency',
    title: 'Оцени: пул из 2 по логу',
    narrative:
      'Лог пула из 2 серверов: наблюдённые межприходы и сервис.\nПараметры скрыты.\nОцени λ, μ, CV, ρ.\nc=2 известно.',
    source: { id: 'SRC', route: 'POOL' },
    stations: [
      { id: 'POOL', serviceMean: 1.0, serviceCv: 1.0, out: [{ to: OUT, prob: 1 }], servers: { min: 2, max: 2, costPerServer: 0 } },
    ],
    demand: { lambda: 1.2, cv: 1 },
    slo: { p95LeadTime: 15 }, budget: 100,
    mode: 'estimate', principleTags: ['pooling'], syllabusTags: ['mit-18.05'],
  },
  {
    id: 'e3-variability', tier: 1, domain: 'reconciliation',
    title: 'Оцени: разброс сервиса по логу',
    narrative:
      'Ручной разбор: лог наблюдений, сервис сильно скачет.\nПараметры скрыты.\nОцени λ, μ, CV (высокий!), ρ.\nCV требует больше данных, чем среднее.',
    source: { id: 'SRC', route: 'MANUAL' },
    stations: [
      { id: 'MANUAL', serviceMean: 1.0, serviceCv: 2.0, out: [{ to: OUT, prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
    ],
    demand: { lambda: 0.6, cv: 1 },
    slo: { p95LeadTime: 30 }, budget: 100,
    mode: 'estimate', principleTags: ['variability'], syllabusTags: ['mit-18.05'],
  },
  {
    id: 'e4-callcenter', tier: 1, domain: 'ticketing',
    title: 'Оцени: кол-центр по логу',
    narrative:
      'Лог кол-центра: наблюдённые межзвонки и длительности.\nПараметры скрыты, 3 оператора.\nОцени λ, μ, CV, ρ.\nВысокая загрузка — проверь ρ.',
    source: { id: 'SRC', route: 'DESK' },
    stations: [
      { id: 'DESK', serviceMean: 1.0, serviceCv: 1.2, out: [{ to: OUT, prob: 1 }], servers: { min: 3, max: 3, costPerServer: 0 } },
    ],
    demand: { lambda: 2.4, cv: 1 },
    slo: { p95LeadTime: 12 }, budget: 100,
    mode: 'estimate', principleTags: ['pooling'], syllabusTags: ['mit-18.05'],
  },
];

function loadPack(raws: unknown[], label: string): Task[] {
  const tasks: Task[] = [];
  for (const raw of raws) {
    const res = validateTask(raw);
    if (!res.ok || !res.task) {
      const id = (raw as { id?: string }).id ?? '?';
      throw new Error(`${label} «${id}» невалидна: ${res.issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`);
    }
    tasks.push(res.task);
  }
  return tasks;
}

export const CURATED: Task[] = loadPack(RAW, 'curated');
export const PREDICT_TASKS: Task[] = loadPack(RAW_PREDICT, 'predict');
export const ESTIMATE_TASKS: Task[] = loadPack(RAW_ESTIMATE, 'estimate');
