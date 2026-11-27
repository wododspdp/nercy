import { z } from 'zod';
import { PRINCIPLE_TAGS, SYLLABUS_TAGS } from './constants.js';

/**
 * ProblemDSL (Ф8, theory gates). Теоретическая задача темы: дано → вычисли/выбери.
 *
 * ИНВАРИАНТ ПРОЕКТА замыкается здесь для теории: автор/LLM НЕ заполняет ответ.
 *  - value-задача: автор даёт ask.expr + given; ЭТАЛОН (answer.value) считает ДВИЖОК
 *    (oracle из @ops/analytic). Валидатор режет присланный answer.value.
 *  - choice-задача (в т.ч. ЛОВУШКА применимости): варианты + correct — КУРИРУЕМЫЕ,
 *    ручная приёмка владельцем (стоп-чекпоинт). LLM их не генерит без приёмки.
 */

/** Контролируемый набор формул-эталонов (анти-drift, как syllabus). oracle в solver. */
export const PROBLEM_EXPRS = [
  'mm1.L', 'mm1.Lq', 'mm1.Wq', 'mm1.W',
  'little.L',
  'erlangC',
  'mmc.Wq', 'mmc.Lq',
  'mm1k.pK', 'mm1k.throughput',
  'kingman.Wq',
  'newsvendor.criticalFractile', 'newsvendor.Q', 'eoq',
  'pooling.ratio',
  // Ф9 задачник — статистика (читают sample, не given):
  'stats.mean', 'stats.sampleSd', 'stats.seMean', 'stats.cv',
  // Ф14 — стохастика/sim (читают given):
  'markov.pi0', 'markov.pi1', 'birthdeath.pn', 'sim.replications',
  // ── Ф43: три ядра v5 становятся ПРЕДМЕТАМИ ──────────────────────────
  // SPC (ядро analytic/spc.ts). Первые три читают ВЫБОРКУ (ряд наблюдений).
  'spc.xmrUcl', 'spc.cpk', 'spc.ppk', 'spc.arl', 'spc.funnelVar',
  // Запасы (ядро analytic/inventory.ts).
  'inv.sigmaDDLT', 'inv.csl', 'inv.fillRate', 'inv.zForCsl', 'inv.eoqCostRatio',
  // ЛП (ядро analytic/lp.ts). Матрица задачи кодируется ПЛОСКИМИ ключами
  // given: n, m, c{j}, a{i}{j}, b{i} — `given` по схеме Record<string, number>,
  // вложенных массивов в DSL нет и заводить их ради одного блока незачем.
  'lp.z', 'lp.dual', 'lp.reducedCost', 'lp.deltaZ',
] as const;
export type ProblemExpr = (typeof PROBLEM_EXPRS)[number];

/** Exprs, читающие ВЫБОРКУ (sample), а не given. */
export const SAMPLE_EXPRS: readonly ProblemExpr[] = [
  'stats.mean', 'stats.sampleSd', 'stats.seMean', 'stats.cv',
  // SPC: контрольная карта и индексы способности считаются ПО РЯДУ наблюдений.
  // Cpk/Ppk читают ряд И given (границы допуска) — одно другого не исключает.
  'spc.xmrUcl', 'spc.cpk', 'spc.ppk',
] as const;

/** Требуемые ключи `given` для каждой формулы (чек до oracle — data-only, без analytic). */
export const REQUIRED_GIVEN: Record<ProblemExpr, readonly string[]> = {
  'mm1.L': ['lambda', 'mu'],
  'mm1.Lq': ['lambda', 'mu'],
  'mm1.Wq': ['lambda', 'mu'],
  'mm1.W': ['lambda', 'mu'],
  'little.L': ['lambda', 'W'],
  'erlangC': ['a', 'c'],
  'mmc.Wq': ['lambda', 'mu', 'c'],
  'mmc.Lq': ['lambda', 'mu', 'c'],
  'mm1k.pK': ['lambda', 'mu', 'K'],
  'mm1k.throughput': ['lambda', 'mu', 'K'],
  'kingman.Wq': ['rho', 'ca2', 'cs2', 'tau'],
  'newsvendor.criticalFractile': ['cu', 'co'],
  'newsvendor.Q': ['mu', 'sigma', 'cu', 'co'],
  'eoq': ['D', 'K', 'h'],
  'pooling.ratio': ['lambda', 'mu', 'm'],
  // sample-exprs: given не нужен (данные в sample)
  'stats.mean': [], 'stats.sampleSd': [], 'stats.seMean': [], 'stats.cv': [],
  // Ф14: 2-состояния цепь по p00/p11 (P01=1−p00, P10=1−p11); birth-death; репликации
  'markov.pi0': ['p00', 'p11'], 'markov.pi1': ['p00', 'p11'],
  'birthdeath.pn': ['rho', 'n'], 'sim.replications': ['z', 'sigma', 'E'],
  // ── Ф43 ─────────────────────────────────────────────────────────────
  // spc.xmrUcl читает только ряд; Cpk/Ppk — ряд ПЛЮС границы допуска.
  'spc.xmrUcl': [], 'spc.cpk': ['lsl', 'usl'], 'spc.ppk': ['lsl', 'usl'],
  'spc.arl': ['delta'], 'spc.funnelVar': ['rule', 'sigma2', 'steps'],
  'inv.sigmaDDLT': ['leadMean', 'sigmaDemand', 'demandMean', 'sigmaLead'],
  'inv.csl': ['leadMean', 'sigmaDemand', 'demandMean', 'sigmaLead', 'orderQty', 'ss'],
  'inv.fillRate': ['leadMean', 'sigmaDemand', 'demandMean', 'sigmaLead', 'orderQty', 'ss'],
  'inv.zForCsl': ['csl'], 'inv.eoqCostRatio': ['q', 'qStar'],
  /**
   * ЛП: размерность объявляется явно (n переменных, m ограничений), а сами
   * коэффициенты oracle читает по именам c0…, a00…, b0…. Проверить их наличие
   * data-only здесь нельзя (число ключей зависит от n·m), поэтому недостачу
   * ловит oracle — и ловит на СБОРКЕ банка, а не у игрока: buildProblem бросает.
   */
  'lp.z': ['n', 'm'], 'lp.dual': ['n', 'm', 'i'],
  'lp.reducedCost': ['n', 'm', 'j'], 'lp.deltaZ': ['n', 'm', 'i', 'delta'],
};

/**
 * Gate-блоки (темы). 5 теорминимум + задачник Ф9/Ф14 + Ф43 (spc, inventory, lp).
 *
 * Ф43: три ядра v5 (spc.ts, inventory.ts, lp.ts) были написаны и покрыты тестами,
 * но в этот список не попали — а планировщик «Сегодня» (`today.ts`) ходит РОВНО
 * по нему. Пока блока здесь нет, темы не существует: ни задач, ни теорминимума,
 * ни маршрута. Название блока обязано совпадать с принцип-тегом (см. constants.ts):
 * `today.ts` берёт тему gate-эпизода как `principleTags[0]`.
 */
export const GATE_BLOCKS = ['little', 'kingman', 'pooling', 'buffer', 'toc', 'statistics', 'newsvendor', 'forecasting', 'markov', 'derivations', 'sim-literacy', 'spc', 'inventory', 'lp'] as const;
export type GateBlock = (typeof GATE_BLOCKS)[number];

export const AnswerSchema = z
  .object({
    /** value-задача: эталон — ставит ДВИЖОК (oracle). Автор/LLM НЕ задаёт. */
    value: z.number().optional(),
    /** choice-задача: индекс верного варианта — КУРИРУЕТСЯ (ручная приёмка). */
    choice: z.number().int().nonnegative().optional(),
    /** order-задача (Ф14): верная ПЕРЕСТАНОВКА шагов — КУРИРУЕТСЯ (вывод известен). */
    order: z.array(z.number().int().nonnegative()).optional(),
    toleranceRule: z.enum(['exact', 'analytic', 'se_based']).default('analytic'),
  })
  .strict();
export type Answer = z.infer<typeof AnswerSchema>;

export const AskSchema = z
  .object({
    kind: z.enum(['value', 'choice', 'order']),
    /** value: какая формула-эталон (oracle). */
    expr: z.enum(PROBLEM_EXPRS).optional(),
    /** choice: варианты ответа (последний обычно «неприменимо» для ловушек). */
    options: z.array(z.string().min(1)).min(2).optional(),
    /** order (Ф14): шаги вывода в ПЕРЕМЕШАННОМ порядке (игрок восстанавливает). */
    steps: z.array(z.string().min(1)).min(2).optional(),
  })
  .strict();

export const ProblemDSL = z
  .object({
    id: z.string().min(1),
    block: z.enum(GATE_BLOCKS),
    statement: z.string(), // ≤5 строк — краткая формулировка (проверяется в validateProblem)
    /** КОНТЕКСТ/легенда ситуации (проза). */
    context: z.string().optional(),
    /** ЦЕЛЬ словами (что найти / чего добиться). */
    goal: z.string().optional(),
    /** ВЫВОД — редактируемый владельцем (для ловушек: «нерешаемо → пересмотри цель»).
     *  Показывается после ответа. Автор задаёт черновик, владелец вписывает своё. */
    takeaway: z.string().optional(),
    given: z.record(z.string(), z.number()),
    /**
     * ПАРАМЕТРИЗАЦИЯ (реиграбельность): диапазоны для ключей `given`.
     * Задача становится ШАБЛОНОМ: конкретные числа выбирает движок по сиду,
     * ответ ПЕРЕСЧИТЫВАЕТ oracle. Автор задаёт только границы и шаг — не ответ.
     * `given` без vary остаётся дефолтным инстансом (обратная совместимость).
     * Плейсхолдеры `{lambda}` в statement/goal подставляются при инстанцировании.
     */
    vary: z
      .record(
        z.string(),
        z
          .object({
            min: z.number(),
            max: z.number(),
            /** шаг сетки — числа обязаны быть «круглыми», иначе λ=0.8347 в условии */
            step: z.number().positive(),
          })
          .strict()
          .refine((v) => v.max > v.min, { message: 'vary: max должен быть > min' })
          .refine((v) => (v.max - v.min) / v.step >= 1, { message: 'vary: диапазон уже одного шага' }),
      )
      .optional(),
    /** ВЫБОРКА данных (Ф9 задачник по статистике): для sample-exprs. */
    sample: z.array(z.number()).optional(),
    ask: AskSchema,
    answer: AnswerSchema.optional(), // value: заполнит oracle; choice: курируется
    /** ловушка применимости (курируемая, ручная приёмка = стоп-чекпоинт). */
    trap: z.boolean().default(false),
    principleTags: z.array(z.enum(PRINCIPLE_TAGS)).min(1),
    syllabusTags: z.array(z.enum(SYLLABUS_TAGS)).optional(),
  })
  .strict();

export type Problem = z.infer<typeof ProblemDSL>;

export interface ProblemValidation {
  ok: boolean;
  problem?: Problem;
  issues: Array<{ path: string; message: string }>;
}

/**
 * Валидирует ProblemDSL. БАРЬЕР ИНВАРИАНТА:
 *  - value-задача с ПРИСЛАННЫМ answer.value → reject (эталон считает движок, не автор/LLM);
 *  - value требует ask.expr + все REQUIRED_GIVEN[expr];
 *  - choice требует ask.options (≥2) и answer.choice в диапазоне;
 *  - statement ≤5 строк; неизвестные теги/блоки/expr режет zod.
 */
export function validateProblem(input: unknown): ProblemValidation {
  const parsed = ProblemDSL.safeParse(input);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) };
  }
  const p = parsed.data;
  const issues: ProblemValidation['issues'] = [];
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const rawAnswer = (raw['answer'] ?? {}) as Record<string, unknown>;

  if (p.statement.replace(/\r/g, '').replace(/\n+$/, '').split('\n').length > 5) {
    issues.push({ path: 'statement', message: 'statement > 5 строк' });
  }

  // ── параметризация: vary обязан быть согласован с given и текстом условия ──
  if (p.vary) {
    if (p.ask.kind !== 'value') {
      // choice/order курируются вручную: их верный индекс/перестановка привязаны
      // к конкретным числам — параметризация молча сделала бы ответ неверным.
      issues.push({ path: 'vary', message: 'vary допустим только для value-задач (choice/order курируются)' });
    }
    const usedByExpr = p.ask.expr ? REQUIRED_GIVEN[p.ask.expr] : [];
    for (const key of Object.keys(p.vary)) {
      if (p.given[key] === undefined) {
        issues.push({ path: `vary.${key}`, message: `vary.${key} нет в given — нечего варьировать` });
      }
      // Ключ, не влияющий на эталон, но меняющийся в условии, делает задачу
      // САМОПРОТИВОРЕЧИВОЙ: игрок видит «W=3 ч», считает по нему — и проваливает,
      // потому что oracle считал по λ и μ, а истинное W совсем другое.
      if (p.ask.expr && !usedByExpr.includes(key)) {
        issues.push({
          path: `vary.${key}`,
          message: `vary.${key} не входит в REQUIRED_GIVEN[${p.ask.expr}] — число в условии менялось бы, не влияя на ответ`,
        });
      }
      // дефолтный given обязан лежать внутри диапазона, иначе «дефолт» ведёт себя
      // не как один из вариантов, и задача при seed=0 меняет смысл
      const spec = p.vary[key];
      const def = p.given[key];
      if (spec && def !== undefined && (def < spec.min || def > spec.max)) {
        issues.push({ path: `vary.${key}`, message: `given.${key}=${def} вне диапазона [${spec.min}, ${spec.max}]` });
      }
    }
    // каждый варьируемый ключ ДОЛЖЕН быть виден в тексте — иначе игрок увидит
    // старое число в условии, а oracle посчитает по новому (молчаливое расхождение)
    const text = `${p.statement}\n${p.goal ?? ''}`;
    for (const key of Object.keys(p.vary)) {
      if (!text.includes(`{${key}}`)) {
        issues.push({ path: `vary.${key}`, message: `нет плейсхолдера {${key}} в statement/goal — условие разойдётся с эталоном` });
      }
    }
  }

  // Плейсхолдеры подставляются ТОЛЬКО в statement/goal. Оставшийся «{lambda}»
  // в context/takeaway игрок увидит литералом; «{x}» без vary не подставится
  // никогда. И то и другое — брак условия, а не косметика.
  for (const field of ['context', 'takeaway'] as const) {
    const v = p[field];
    if (v && /\{\w+\}/.test(v)) {
      issues.push({ path: field, message: `${field} содержит плейсхолдер — подстановка идёт только в statement/goal` });
    }
  }
  for (const field of ['statement', 'goal'] as const) {
    const v = p[field];
    if (!v) continue;
    for (const m of v.matchAll(/\{(\w+)\}/g)) {
      const key = m[1]!;
      if (!p.vary?.[key]) {
        issues.push({ path: field, message: `плейсхолдер {${key}} без vary.${key} — останется в тексте как есть` });
      }
    }
  }

  if (p.ask.kind === 'value') {
    // БАРЬЕР: автор/LLM не вправе присылать эталон value — его ставит oracle.
    if ('value' in rawAnswer) {
      issues.push({ path: 'answer.value', message: 'value-эталон считает движок (oracle) — автор/LLM не задаёт' });
    }
    if (!p.ask.expr) {
      issues.push({ path: 'ask.expr', message: 'value-задача требует ask.expr' });
    } else {
      if (SAMPLE_EXPRS.includes(p.ask.expr) && (!p.sample || p.sample.length < 2)) {
        issues.push({ path: 'sample', message: `expr ${p.ask.expr} требует sample (≥2 наблюдения)` });
      }
      /**
       * REQUIRED_GIVEN проверяется и у sample-exprs тоже. Раньше это была ветка
       * `else`: наличие `sample` ОТМЕНЯЛО проверку given. Для stats.* разницы не
       * было (у них REQUIRED_GIVEN пуст), но Cpk/Ppk читают И ряд, И границы
       * допуска — с прежней логикой задача без `usl` собиралась молча и падала
       * уже в oracle. Пустой список требований делает проверку no-op, поэтому
       * для старых exprs поведение бит-в-бит прежнее.
       */
      for (const key of REQUIRED_GIVEN[p.ask.expr]) {
        if (p.given[key] === undefined) issues.push({ path: `given.${key}`, message: `expr ${p.ask.expr} требует given.${key}` });
      }
    }
  } else if (p.ask.kind === 'choice') {
    // choice: варианты + верный индекс. Курируется (ручная приёмка ловушек).
    if ('value' in rawAnswer) {
      issues.push({ path: 'answer.value', message: 'choice-задача не имеет числа-эталона (только choice-индекс)' });
    }
    if (!p.ask.options) {
      issues.push({ path: 'ask.options', message: 'choice-задача требует ask.options' });
    }
    if (p.answer?.choice === undefined) {
      issues.push({ path: 'answer.choice', message: 'choice-задача требует answer.choice (верный индекс)' });
    } else if (p.ask.options && p.answer.choice >= p.ask.options.length) {
      issues.push({ path: 'answer.choice', message: 'answer.choice вне диапазона options' });
    }
  } else {
    // order (Ф14): шаги + верная перестановка. Курируется (вывод известен автору).
    if ('value' in rawAnswer) {
      issues.push({ path: 'answer.value', message: 'order-задача не имеет числа-эталона (только перестановка)' });
    }
    const steps = p.ask.steps;
    if (!steps || steps.length < 2) {
      issues.push({ path: 'ask.steps', message: 'order-задача требует ask.steps (≥2)' });
    } else if (!p.answer?.order) {
      issues.push({ path: 'answer.order', message: 'order-задача требует answer.order (перестановка)' });
    } else {
      const ord = p.answer.order;
      const sorted = [...ord].sort((a, b) => a - b);
      const isPerm = ord.length === steps.length && sorted.every((v, i) => v === i);
      if (!isPerm) issues.push({ path: 'answer.order', message: 'answer.order — не перестановка 0..n−1 шагов' });
    }
  }

  return { ok: issues.length === 0, problem: issues.length === 0 ? p : undefined, issues };
}
