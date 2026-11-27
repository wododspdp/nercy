import { z } from 'zod';
import { PRINCIPLE_TAGS, SYLLABUS_TAGS, DOMAINS } from './constants.js';

/**
 * TaskDSL (design-режим v1) + точки расширения v2 (mode, runBudget).
 * Уточнение скелета промта: топология фиксирована, решаемые переменные —
 * число серверов и ёмкость буфера на станцию (лестница capacity), с ценами.
 * Это делает пространство решений дискретным и solver-пригодным.
 */

/**
 * Ф54-rt — ПОВТОР НА РЕБРЕ и мёртвая очередь.
 *
 * Проход по ребру = попытка обработки. Исчерпание попыток уводит единицу в
 * `dlq` — ВИДИМУЮ потерю, а не тихое исчезновение. Пауза перед следующей
 * попыткой задаётся `backoffMean` (0 — без паузы).
 *
 * Зачем в задачах. Физика есть в движке с Ф29, эталон — в `@ops/analytic/retry`,
 * а учебных задач на неё было НОЛЬ: «недоставка → повтор → возврат» поставить
 * было нечем. При этом ошибка тут ровно того рода, ради которого существует
 * тренажёр: повторы выглядят как «бесплатная надёжность», пока не посчитаешь,
 * что каждая попытка занимает мощность, а не создаёт её.
 */
export const RetrySchema = z
  .object({
    /** максимум проходов по ребру; на следующем единица уходит в dlq */
    maxAttempts: z.number().int().positive().max(20),
    /** средняя пауза перед попыткой (0 = без паузы) */
    backoffMean: z.number().nonnegative().default(0),
    /** куда уходят исчерпавшие попытки; узел появляется в сети как мёртвая очередь */
    dlq: z.string().min(1),
  })
  .strict();

export const EdgeSchema = z
  .object({
    to: z.string().min(1),
    prob: z.number().min(0).max(1),
    /** Ф54-rt: политика повторов на этом ребре. Без поля — как раньше. */
    retry: RetrySchema.optional(),
  })
  .strict();

/** Диапазон решения по серверам станции. min==max → не редактируется. */
export const ServerDecisionSchema = z
  .object({
    min: z.number().int().positive(),
    max: z.number().int().positive().max(16), // верхняя граница — против взрыва перебора
    costPerServer: z.number().nonnegative(),
  })
  .strict()
  .refine((s) => s.max >= s.min, { message: 'servers.max ≥ min' });

/** Диапазон решения по буферу. Отсутствует → буфер ∞ и не решается. */
export const BufferDecisionSchema = z
  .object({
    min: z.number().int().nonnegative(),
    max: z.number().int().nonnegative().max(100),
    costPerUnit: z.number().nonnegative(),
  })
  .strict()
  .refine((b) => b.max >= b.min, { message: 'buffer.max ≥ min' });

export const TaskStationSchema = z
  .object({
    id: z.string().min(1),
    serviceMean: z.number().positive(),
    serviceCv: z.number().nonnegative().default(1),
    out: z.array(EdgeSchema).min(1),
    servers: ServerDecisionSchema,
    buffer: BufferDecisionSchema.optional(),
  })
  .strict();

/**
 * Ф54-tr — УЗЕЛ-ЗАДЕРЖКА В ЗАДАЧЕ (дорога, M/G/∞).
 *
 * Зачем отдельный вид узла, а не станция с большим числом приборов. Дорога не
 * имеет очереди и не имеет мощности: сколько единиц въехало, столько и едет
 * одновременно. Смоделировать её станцией — значит либо выдумать число приборов
 * (и получить очередь там, где её не бывает), либо поставить их «побольше» и
 * сделать вид, что это то же самое. Ошибка эта уже стоила капстоуна: доставку
 * моделировали станцией с очередью, и время прохода росло от нагрузки, хотя
 * плечо доставки от неё не зависит.
 *
 * Физика в движке с Ф53 (`TransitCfg`), в конструкторе — с тех же пор. В банке
 * задач дороги не было: `buildNetwork` знал три вида узлов из семи, и учебный
 * контур не мог поставить задачу, где ОСНОВНАЯ часть времени цикла — путь.
 *
 * Решаемых переменных у дороги нет: это часть постановки, а не рычаг. Поэтому
 * ни `servers`, ни `buffer`, ни цены здесь не появляются.
 */
export const TaskTransitSchema = z
  .object({
    id: z.string().min(1),
    /** среднее время в пути */
    meanTime: z.number().positive(),
    /** разброс времени в пути; для среднего числа «в пути» форма не важна (M/G/∞), для p95 — важна */
    cv: z.number().nonnegative().default(1),
    out: z.array(EdgeSchema).min(1),
  })
  .strict();

/**
 * Ф54-fj — РАСЩЕПЛЕНИЕ И СБОРКА в задаче (fork/join, физика с Ф27).
 *
 * Заявка расщепляется на ветви, ветви идут параллельно, а дальше единица ждёт
 * САМУЮ МЕДЛЕННУЮ из них. Это не «две станции подряд» и не вероятностный сплит:
 * время сборки — максимум по ветвям, а не сумма и не среднее, и именно поэтому
 * «ускорили одну ветвь» часто не даёт ничего.
 *
 * `require` — сколько ветвей достаточно (m из k). Без него ждём все.
 */
export const TaskForkSchema = z
  .object({
    id: z.string().min(1),
    /** узлы-ветви: каждая получает свою копию заявки */
    branches: z.array(z.string().min(1)).min(2),
  })
  .strict();

export const TaskJoinSchema = z
  .object({
    id: z.string().min(1),
    /** сколько ветвей достаточно для сборки; без поля — все */
    require: z.number().int().positive().optional(),
    out: z.array(EdgeSchema).min(1),
  })
  .strict();

export const TaskSourceSchema = z
  .object({ id: z.string().min(1), route: z.string().min(1) })
  .strict();

export const FrontierPointSchema = z
  .object({ cost: z.number().nonnegative(), p95: z.number().nonnegative() })
  .strict();

/** Стационарный спрос (v1/v2): постоянный λ, известный CV. */
export const StationaryDemandSchema = z
  .object({ lambda: z.number().positive(), cv: z.number().nonnegative() })
  .strict();

/**
 * ХУК v3 (§1, зарезервировано — поведение появится в Ф11 «DemandDSL + F-режим»).
 * Нестационарный спрос: кусочно-постоянная λ, тренд, недельная сезонность+синусоида,
 * всплески (маркетинг-события). Истину всегда знает движок (LLM не считает).
 * ⚠ ПОКА НЕ ИСПОЛЬЗУЕТСЯ: TaskDSL.demand остаётся StationaryDemand до Ф11, когда
 * demand станет z.union([Stationary, DemandSpec]) + резолвер (иначе ripple по 9 узлам
 * чтения demand.lambda ради ветки без поведения — премьеждевременно).
 */
export const DemandSpecSchema = z
  .object({
    kind: z.literal('spec'),
    /** кусочно-постоянная λ: [{ from, lambda }] */
    segments: z.array(z.object({ from: z.number().nonnegative(), lambda: z.number().positive() }).strict()).optional(),
    /** линейный тренд λ(t) = base + slope·t */
    trend: z.object({ base: z.number().positive(), slope: z.number() }).strict().optional(),
    /** сезонность: недельный профиль (мультипликаторы) + синусоида */
    seasonal: z.object({
      weekly: z.array(z.number().nonnegative()).optional(),
      sinAmp: z.number().nonnegative().optional(),
      sinPeriod: z.number().positive().optional(),
    }).strict().optional(),
    /** всплески-события: [{ at, magnitude, label }] */
    spikes: z.array(z.object({ at: z.number().nonnegative(), magnitude: z.number(), label: z.string() }).strict()).optional(),
    cv: z.number().nonnegative().default(1),
  })
  .strict();

export type DemandSpec = z.infer<typeof DemandSpecSchema>;

export const TaskDSL = z
  .object({
    id: z.string().min(1),
    tier: z.union([z.literal(1), z.literal(2)]),
    title: z.string().min(1),
    domain: z.enum(DOMAINS),
    narrative: z.string(), // ≤6 строк — проверяется отдельно (validate)
    source: TaskSourceSchema,
    stations: z.array(TaskStationSchema).min(1),
    /**
     * Ф54-tr: узлы-задержки (дорога). Отсутствие поля = задача как раньше,
     * побитово: ни один существующий прогон не сдвигается.
     */
    transits: z.array(TaskTransitSchema).optional(),
    /** Ф54-fj: расщепление и сборка. Отсутствие полей = задача как раньше. */
    forks: z.array(TaskForkSchema).optional(),
    joins: z.array(TaskJoinSchema).optional(),
    // Ф11: demand → z.union([StationaryDemandSchema, DemandSpecSchema]) + резолвер.
    // Пока стационарный (нестационарный спрос не имеет поведения до Ф11).
    demand: StationaryDemandSchema,
    slo: z
      .object({
        p95LeadTime: z.number().positive(),
        passRate: z.number().min(0).max(1).default(0.9),
        /**
         * 🔴 Ф54-rt (найдено независимым ревью, BLOCKER): ДОПУСТИМАЯ ДОЛЯ ПОТЕРЬ.
         *
         * p95 считается по ВЫЖИВШИМ. Пока потерь не было, это ничего не значило;
         * с появлением мёртвой очереди это стало рычагом: чем меньше мощности,
         * тем больше заявок отваливается и тем КОРОЧЕ p95 у оставшихся. Замер
         * ревьюера: солвер называл лучшим решением конфигурацию, выбрасывающую
         * 34.5 % спроса — она была вдвое дешевле, а p95 отличался на 7 %.
         *
         * Потерянная заявка SLO не выполнила. Поэтому по умолчанию НОЛЬ: если
         * терять допустимо, автор обязан назвать сколько — это решение, а не
         * побочный эффект. Для задач без DLQ поле не меняет ничего.
         */
        maxLossRate: z.number().min(0).max(1).default(0),
      })
      .strict(),
    budget: z.number().positive(),
    hidden: z
      .object({
        seeds: z.number().int().positive().default(100),
        lambdaJitter: z.number().min(0).default(0.1),
      })
      .strict()
      .default({ seeds: 100, lambdaJitter: 0.1 }),
    principleTags: z.array(z.enum(PRINCIPLE_TAGS)).min(1),
    syllabusTags: z.array(z.enum(SYLLABUS_TAGS)).optional(),
    frontier: z.array(FrontierPointSchema).default([]),
    solutionExists: z.boolean().default(true),
    // v2 extension points (default → v1-совместимо):
    mode: z.enum(['design', 'predict', 'estimate']).default('design'),
    runBudget: z.number().int().positive().optional(),
    /** predict-режим: фокусная станция worksheet для ρ/Wq (CT/L/p95 — системные).
     *  Отсутствует → берётся bottleneck по оценке. */
    predictStationId: z.string().optional(),
    // ── ХУКИ v3 (§1, зарезервировано — поведение в фазах 10–16) ──────────────
    /** M-уровень неопределённости постановки: M1 дано всё … M5 multi-stage. */
    mLevel: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]).optional(),
    /** капстоун-кейс (многодневный M5, Ф16). */
    capstone: z.boolean().optional(),
  })
  .strict();

export type Task = z.infer<typeof TaskDSL>;
export type TaskStation = z.infer<typeof TaskStationSchema>;
export type TaskTransit = z.infer<typeof TaskTransitSchema>;
export type TaskFork = z.infer<typeof TaskForkSchema>;
export type TaskJoin = z.infer<typeof TaskJoinSchema>;
export type Edge = z.infer<typeof EdgeSchema>;

/** Решение игрока/солвера: число серверов и ёмкость буфера на станцию. */
export interface Config {
  servers: Record<string, number>;
  buffer: Record<string, number>;
}
