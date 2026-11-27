import { z } from 'zod';
import { PRINCIPLE_TAGS, SYLLABUS_TAGS } from './constants.js';

/**
 * ProblemDSL (theory gates). A theory problem for a topic: given → compute/choose.
 *
 * THE PROJECT INVARIANT is closed here for theory: the author/LLM does NOT fill in the answer.
 *  - value problem: the author gives ask.expr + given; the REFERENCE (answer.value) is computed
 *    by the ENGINE (the oracle from @ops/analytic). The validator rejects a supplied answer.value.
 *  - choice problem (incl. an applicability TRAP): options + correct are CURATED and
 *    accepted manually by the owner. An LLM does not generate them without that acceptance.
 */

/** Controlled set of reference formulas (anti-drift, like the syllabus). The oracle lives in solver. */
export const PROBLEM_EXPRS = [
  'mm1.L', 'mm1.Lq', 'mm1.Wq', 'mm1.W',
  'little.L',
  'erlangC',
  'mmc.Wq', 'mmc.Lq',
  'mm1k.pK', 'mm1k.throughput',
  'kingman.Wq',
  'newsvendor.criticalFractile', 'newsvendor.Q', 'eoq',
  'pooling.ratio',
  // problem set — statistics (read sample, not given):
  'stats.mean', 'stats.sampleSd', 'stats.seMean', 'stats.cv',
  // stochastics/sim (read given):
  'markov.pi0', 'markov.pi1', 'birthdeath.pn', 'sim.replications',
  // ── SPC, inventory and LP as subjects ───────────────────────────────
  // SPC (core: analytic/spc.ts). The first three read the SAMPLE (a series of observations).
  'spc.xmrUcl', 'spc.cpk', 'spc.ppk', 'spc.arl', 'spc.funnelVar',
  // Inventory (core: analytic/inventory.ts).
  'inv.sigmaDDLT', 'inv.csl', 'inv.fillRate', 'inv.zForCsl', 'inv.eoqCostRatio',
  // LP (core: analytic/lp.ts). The problem matrix is encoded with FLAT keys in
  // given: n, m, c{j}, a{i}{j}, b{i} — `given` is Record<string, number> by schema,
  // the DSL has no nested arrays and adding them for one block is not worth it.
  'lp.z', 'lp.dual', 'lp.reducedCost', 'lp.deltaZ',
] as const;
export type ProblemExpr = (typeof PROBLEM_EXPRS)[number];

/** Exprs that read the SAMPLE, not given. */
export const SAMPLE_EXPRS: readonly ProblemExpr[] = [
  'stats.mean', 'stats.sampleSd', 'stats.seMean', 'stats.cv',
  // SPC: the control chart and capability indices are computed FROM THE SERIES of observations.
  // Cpk/Ppk read the series AND given (spec limits) — one does not exclude the other.
  'spc.xmrUcl', 'spc.cpk', 'spc.ppk',
] as const;

/** Required `given` keys for each formula (checked before the oracle — data-only, no analytic). */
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
  // sample exprs: no given needed (the data is in sample)
  'stats.mean': [], 'stats.sampleSd': [], 'stats.seMean': [], 'stats.cv': [],
  // two-state chain by p00/p11 (P01=1−p00, P10=1−p11); birth-death; replications
  'markov.pi0': ['p00', 'p11'], 'markov.pi1': ['p00', 'p11'],
  'birthdeath.pn': ['rho', 'n'], 'sim.replications': ['z', 'sigma', 'E'],
  // ── SPC / inventory / LP ────────────────────────────────────────────
  // spc.xmrUcl reads only the series; Cpk/Ppk — the series PLUS the spec limits.
  'spc.xmrUcl': [], 'spc.cpk': ['lsl', 'usl'], 'spc.ppk': ['lsl', 'usl'],
  'spc.arl': ['delta'], 'spc.funnelVar': ['rule', 'sigma2', 'steps'],
  'inv.sigmaDDLT': ['leadMean', 'sigmaDemand', 'demandMean', 'sigmaLead'],
  'inv.csl': ['leadMean', 'sigmaDemand', 'demandMean', 'sigmaLead', 'orderQty', 'ss'],
  'inv.fillRate': ['leadMean', 'sigmaDemand', 'demandMean', 'sigmaLead', 'orderQty', 'ss'],
  'inv.zForCsl': ['csl'], 'inv.eoqCostRatio': ['q', 'qStar'],
  /**
   * LP: the dimension is declared explicitly (n variables, m constraints), and
   * the oracle reads the coefficients by name: c0…, a00…, b0…. Their presence
   * cannot be checked data-only here (the number of keys depends on n·m), so a
   * shortfall is caught by the oracle — when the bank is BUILT, not at the
   * player's side: buildProblem throws.
   */
  'lp.z': ['n', 'm'], 'lp.dual': ['n', 'm', 'i'],
  'lp.reducedCost': ['n', 'm', 'j'], 'lp.deltaZ': ['n', 'm', 'i', 'delta'],
};

/**
 * Gate blocks (topics): the theory minimum, the problem-set blocks, and spc /
 * inventory / lp.
 *
 * The "Today" scheduler (`today.ts`) walks EXACTLY this list. Until a block is
 * here the topic does not exist: no problems, no theory minimum, no route. The
 * block name must equal the principle tag (see constants.ts): `today.ts` takes
 * the topic of a gate episode as `principleTags[0]`.
 */
export const GATE_BLOCKS = ['little', 'kingman', 'pooling', 'buffer', 'toc', 'statistics', 'newsvendor', 'forecasting', 'markov', 'derivations', 'sim-literacy', 'spc', 'inventory', 'lp'] as const;
export type GateBlock = (typeof GATE_BLOCKS)[number];

export const AnswerSchema = z
  .object({
    /** value problem: the reference is set by the ENGINE (oracle). The author/LLM does NOT set it. */
    value: z.number().optional(),
    /** choice problem: index of the correct option — CURATED (manual acceptance). */
    choice: z.number().int().nonnegative().optional(),
    /** order problem: the correct PERMUTATION of steps — CURATED (the derivation is known). */
    order: z.array(z.number().int().nonnegative()).optional(),
    toleranceRule: z.enum(['exact', 'analytic', 'se_based']).default('analytic'),
  })
  .strict();
export type Answer = z.infer<typeof AnswerSchema>;

export const AskSchema = z
  .object({
    kind: z.enum(['value', 'choice', 'order']),
    /** value: which reference formula (oracle). */
    expr: z.enum(PROBLEM_EXPRS).optional(),
    /** choice: answer options (the last is usually "not applicable" for traps). */
    options: z.array(z.string().min(1)).min(2).optional(),
    /** order: derivation steps in SHUFFLED order (the player restores it). */
    steps: z.array(z.string().min(1)).min(2).optional(),
  })
  .strict();

export const ProblemDSL = z
  .object({
    id: z.string().min(1),
    block: z.enum(GATE_BLOCKS),
    statement: z.string(), // ≤5 lines — a short statement (checked in validateProblem)
    /** CONTEXT/legend of the situation (prose). */
    context: z.string().optional(),
    /** GOAL in words (what to find / what to achieve). */
    goal: z.string().optional(),
    /** TAKEAWAY — editable by the owner (for traps: "unsolvable → revisit the goal").
     *  Shown after the answer. The author provides a draft, the owner writes their own. */
    takeaway: z.string().optional(),
    given: z.record(z.string(), z.number()),
    /**
     * PARAMETERIZATION (replayability): ranges for `given` keys.
     * The problem becomes a TEMPLATE: the engine picks concrete numbers by seed,
     * the oracle RECOMPUTES the answer. The author sets only bounds and step — not the answer.
     * `given` without vary stays the default instance (backward compatibility).
     * Placeholders like `{lambda}` in statement/goal are substituted at instantiation.
     */
    vary: z
      .record(
        z.string(),
        z
          .object({
            min: z.number(),
            max: z.number(),
            /** grid step — numbers must be "round", otherwise the statement shows λ=0.8347 */
            step: z.number().positive(),
          })
          .strict()
          .refine((v) => v.max > v.min, { message: 'vary: max должен быть > min' })
          .refine((v) => (v.max - v.min) / v.step >= 1, { message: 'vary: диапазон уже одного шага' }),
      )
      .optional(),
    /** Data SAMPLE (statistics problem set): for sample exprs. */
    sample: z.array(z.number()).optional(),
    ask: AskSchema,
    answer: AnswerSchema.optional(), // value: filled by the oracle; choice: curated
    /** applicability trap (curated, manual acceptance). */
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
 * Validates ProblemDSL. THE INVARIANT BARRIER:
 *  - a value problem with a SUPPLIED answer.value → reject (the reference is computed by the engine, not the author/LLM);
 *  - value requires ask.expr + every REQUIRED_GIVEN[expr];
 *  - choice requires ask.options (≥2) and answer.choice in range;
 *  - statement ≤5 lines; unknown tags/blocks/exprs are rejected by zod.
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

  // ── parameterization: vary must be consistent with given and the statement text ──
  if (p.vary) {
    if (p.ask.kind !== 'value') {
      // choice/order are curated by hand: their correct index/permutation is tied
      // to specific numbers — parameterization would silently make the answer wrong.
      issues.push({ path: 'vary', message: 'vary допустим только для value-задач (choice/order курируются)' });
    }
    const usedByExpr = p.ask.expr ? REQUIRED_GIVEN[p.ask.expr] : [];
    for (const key of Object.keys(p.vary)) {
      if (p.given[key] === undefined) {
        issues.push({ path: `vary.${key}`, message: `vary.${key} нет в given — нечего варьировать` });
      }
      // A key that does not affect the reference but changes in the statement makes
      // the problem SELF-CONTRADICTORY: the player sees "W=3 h", computes from it —
      // and fails, because the oracle computed from λ and μ and the true W is quite different.
      if (p.ask.expr && !usedByExpr.includes(key)) {
        issues.push({
          path: `vary.${key}`,
          message: `vary.${key} не входит в REQUIRED_GIVEN[${p.ask.expr}] — число в условии менялось бы, не влияя на ответ`,
        });
      }
      // the default given must lie inside the range, otherwise the "default" does not
      // behave like one of the variants and the problem changes meaning at seed=0
      const spec = p.vary[key];
      const def = p.given[key];
      if (spec && def !== undefined && (def < spec.min || def > spec.max)) {
        issues.push({ path: `vary.${key}`, message: `given.${key}=${def} вне диапазона [${spec.min}, ${spec.max}]` });
      }
    }
    // every varied key MUST be visible in the text — otherwise the player sees the
    // old number in the statement while the oracle computes from the new one (a silent mismatch)
    const text = `${p.statement}\n${p.goal ?? ''}`;
    for (const key of Object.keys(p.vary)) {
      if (!text.includes(`{${key}}`)) {
        issues.push({ path: `vary.${key}`, message: `нет плейсхолдера {${key}} в statement/goal — условие разойдётся с эталоном` });
      }
    }
  }

  // Placeholders are substituted ONLY in statement/goal. A leftover "{lambda}"
  // in context/takeaway is shown to the player literally; "{x}" without vary is
  // never substituted. Both are defects of the statement, not cosmetics.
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
    // BARRIER: the author/LLM may not supply the value reference — the oracle sets it.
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
       * REQUIRED_GIVEN is checked for sample exprs too. This used to be an `else`
       * branch: the presence of `sample` CANCELLED the given check. For stats.* it
       * made no difference (their REQUIRED_GIVEN is empty), but Cpk/Ppk read BOTH the
       * series AND the spec limits — with the old logic a problem without `usl` was
       * built silently and only failed in the oracle. An empty requirement list makes
       * the check a no-op, so for the old exprs the behaviour is bit-for-bit the same.
       */
      for (const key of REQUIRED_GIVEN[p.ask.expr]) {
        if (p.given[key] === undefined) issues.push({ path: `given.${key}`, message: `expr ${p.ask.expr} требует given.${key}` });
      }
    }
  } else if (p.ask.kind === 'choice') {
    // choice: options + the correct index. Curated (manual acceptance of traps).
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
    // order: steps + the correct permutation. Curated (the derivation is known to the author).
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
