/**
 * Types of the extended reference. The data is filled in STRICTLY from
 * docs/reference/corpus.md — NOT from LLM memory. Unverified → verify: true.
 * Benchmark: either {year + sourceId} or contextDependent — checked by a test.
 */

/** Metric categories (corpus section 1). */
export const METRIC_CATEGORIES = [
  'flow', 'queue', 'quality', 'reliability', 'supply-chain',
  'forecasting', 'economics', 'customer', 'process-mining', 'dora',
  // Subjects of corpus section 6.
  'toc', 'optimization',
] as const;
export type MetricCategory = (typeof METRIC_CATEGORIES)[number];

export const METRIC_CATEGORY_LABEL: Record<MetricCategory, string> = {
  flow: 'Поток',
  queue: 'Очереди',
  quality: 'Качество',
  reliability: 'Надёжность / SRE',
  'supply-chain': 'Логистика / запасы',
  forecasting: 'Прогнозирование',
  economics: 'Экономика / юнит-экономика',
  customer: 'Клиентские / сервисные',
  'process-mining': 'Process mining',
  dora: 'DORA (software delivery)',
  toc: 'ToC / учёт прохода',
  optimization: 'Оптимизация / ЛП',
};

/** EN↔RU term groups (corpus section 3). */
export const TERM_GROUPS = [
  'flow', 'cybernetics', 'decision-economics', 'people', 'org',
  'process-language', 'measurement', 'process-mining', 'simulation', 'lean', 'reliability',
  // Corpus section 6. The new groups are kept SEPARATE rather than mixed into the old ones:
  // the §3 terminology is pinned by verbatim tests and by its distribution over groups, and
  // appending to existing groups would break that lock with no benefit for the player.
  'spc', 'inventory', 'optimization', 'toc', 'finance', 'crossdisc',
  // Corpus section 7: mechanics whose physics IS in the engine but that had no cards
  // at all (measured: priorities 0, DLQ/retries 0, fork-join 0, Markov 0). The groups
  // are SEPARATE for the same reason as in section 6: the distribution of §3 and §6
  // over groups is pinned by tests, and appending to them would break the "old is untouched" lock.
  'discipline', 'distsys', 'stochastic',
  // Corpus section 8: delay node. A grep over this folder found 0 terms, 0 metrics,
  // 0 formulas, 0 principles, 0 symptoms, although the physics
  // (`TransitCfg`/`TransitMetrics` in core, `mgInfinity` in analytic) was already in the engine.
  // The group is SEPARATE for the same reason as in sections 6 and 7: the distribution of
  // §3/§6/§7 over groups is pinned by tests, and appending to them would break the
  // "old is untouched" lock with no benefit for the player.
  'delay',
  // Corpus section 9: tool mechanisms — cause of waiting, shifts, presence, dispatching,
  // multitasking, patience, p95, calibration. A SEPARATE group for the same reason as above.
  'mechanisms',
  // Corpus section 11: process mechanics — pace, calendar, restart and changeover,
  // shared resources, breakdowns. A SEPARATE group for the same reason as above.
  'process',
] as const;
export type TermGroup = (typeof TERM_GROUPS)[number];

export const TERM_GROUP_LABEL: Record<TermGroup, string> = {
  flow: 'Физика потока',
  cybernetics: 'Кибернетика / управление',
  'decision-economics': 'Экономика решений',
  people: 'Люди и стимулы',
  org: 'Структура организации',
  'process-language': 'Языки описания процессов',
  measurement: 'Измерение',
  'process-mining': 'Process mining',
  simulation: 'Симуляция / статистика',
  lean: 'Lean / TPS',
  reliability: 'Надёжность / прочее',
  spc: 'SPC / способность процесса',
  inventory: 'Запасы и пополнение',
  optimization: 'Оптимизация / ЛП',
  toc: 'Теория ограничений (процедура)',
  finance: 'Финансы операций',
  crossdisc: 'Стыки дисциплин',
  discipline: 'Дисциплина очереди и синхронизация',
  distsys: 'Распределённые системы: повторы и сообщения',
  stochastic: 'Случайные процессы',
  delay: 'Узлы-задержки и транзит',
  mechanisms: 'Механизмы инструмента',
  process: 'Механики процесса (П2)',
};

/** The authors' principle groups (corpus section 4). */
export const PRINCIPLE_GROUPS = [
  'factory-physics', 'goldratt', 'reinertsen', 'deming', 'wheeler',
  'ashby', 'goodhart-campbell', 'conway', 'team-topologies', 'meadows', 'misc',
  // Corpus section 6.
  'lp-duality', 'kaplan', 'corporate-finance', 'crossdisc',
  // Corpus section 10: TRIZ and problem-solving methods.
  'problem-solving',
  // Corpus section 9: conclusions from tool mechanisms, verified by an engine scene.
  'tool-mechanisms',
  // Corpus section 11: conclusions from process mechanics, verified by core tests.
  'process-mechanisms',
] as const;
export type PrincipleGroup = (typeof PRINCIPLE_GROUPS)[number];

export const PRINCIPLE_GROUP_LABEL: Record<PrincipleGroup, string> = {
  'factory-physics': 'Factory Physics (Hopp & Spearman)',
  goldratt: 'Goldratt / ToC',
  reinertsen: 'Reinertsen (Flow)',
  deming: 'Deming',
  wheeler: 'Wheeler (SPC/XmR)',
  ashby: 'Ashby (кибернетика)',
  'goodhart-campbell': 'Goodhart / Campbell',
  conway: 'Conway',
  'team-topologies': 'Team Topologies',
  meadows: 'Meadows (leverage points)',
  misc: 'Прочие законы',
  'lp-duality': 'ЛП и двойственность',
  kaplan: 'Учёт затрат (ABC / TDABC)',
  'corporate-finance': 'Оценка инвестиций',
  crossdisc: 'Стыки дисциплин (замеры проекта)',
  'problem-solving': 'Решение задач: ТРИЗ и методы',
  'tool-mechanisms': 'Механизмы инструмента (замеры проекта)',
  'process-mechanisms': 'Механики процесса П2 (замеры проекта)',
};

/**
 * The VERIFICATION status of a source. "A source is given" and "the source is
 * verified" are DIFFERENT things. A web check of attributions covered 43 claims
 * and DISPROVED 5, and the TDABC example turned out wrong by a factor of five;
 * a check against the primary source showed that "83% utilization" is a
 * rounding of 82.657%. So the status is an explicit field, not something
 * implied by the presence of a label.
 *
 * - `primary`   — the primary source (or its open publication) was OPENED and
 *                 read: there is a locator (page/section/equation) AND a
 *                 specific claim was checked. The evidence is recorded in
 *                 `verifiedClaim`.
 * - `secondary` — the claim comes from a secondary channel (textbook, handbook,
 *                 industry site, web summary) or is confirmed by an independent
 *                 recomputation, but the primary source itself was not read.
 * - `unverified`— there is a label, there was no check. This is a DEBT, not
 *                 "probably true".
 */
export type SourceVerification = 'primary' | 'secondary' | 'unverified';

/** A source (corpus section 5). */
export interface RefSource {
  id: string;
  /** "Author, Title (ed., year)" */
  label: string;
  url?: string;
  note?: string;
  /** open — open access; paid — paywalled */
  access?: 'open' | 'paid' | 'partial';
  /** Verification status (see SourceVerification). Required — it cannot be "forgotten". */
  verified: SourceVerification;
  /**
   * WHAT exactly was checked: the claim/number + locator + verification route.
   * For `unverified` — what exactly was NOT checked (so the debt is named, not hidden).
   * A test requires a non-empty string for EVERY source.
   */
  verifiedClaim: string;
}

/**
 * Confirmation route of a NUMBER in a reference card.
 *
 * - `engine`     — checked by calling an `@ops/analytic` function in a test
 *                  (`packages/solver/src/reference-formulas.test.ts`);
 * - `arithmetic` — an independent recomputation right in the test (Math.*, no engine);
 * - `definition` — the number is part of the definition of a unit (100 in percent,
 *                  365 days in a year, 1 000 000 in DPMO, 100% utilization = ρ→1);
 * - `primary`    — the number was checked against a primary source with `verified: 'primary'`;
 * - `secondary`  — the number is attributed to the card's source, but the primary source was not read;
 * - `unverified` — could NOT be confirmed: the number is not in the stated source or
 *                  has no source at all. Kept under a ratchet counter.
 */
export const CLAIM_ROUTES = [
  'engine', 'arithmetic', 'definition', 'primary', 'secondary', 'unverified',
] as const;
export type ClaimRoute = (typeof CLAIM_ROUTES)[number];

/** One numeric claim of a reference card (the registry of unverified numbers). */
export interface RefNumericClaim {
  /** card id (m-/f-/p-/t-/s-) */
  cardId: string;
  /** field path inside the card — exactly as scanNumericTokens() prints it */
  field: string;
  /** the VERBATIM numeric token from the card (must be present in it) */
  token: string;
  route: ClaimRoute;
  /** what confirms it (engine function/recomputation/locator) — or what prevents confirmation */
  evidence: string;
  /** for route primary/secondary — an id from REF_SOURCES, must be in the card's sources */
  sourceId?: string;
}

/** A metric benchmark: with year+source OR explicitly context-dependent. */
export interface RefBenchmark {
  value: string;
  year?: number;
  sourceId?: string;
  contextDependent?: boolean;
}

export interface RefMetric {
  id: string;
  en: string;
  ru: string;
  category: MetricCategory;
  /** definition (in Russian, 1–2 lines) */
  definition: string;
  unit?: string;
  /** displayed formula (if the corpus has one) */
  formula?: string;
  benchmark?: RefBenchmark;
  /** trap / Goodhart risk */
  trap?: string;
  /** ids of related entries (metrics/formulas/principles/terms) */
  related?: string[];
  /** ids from REF_SOURCES */
  sources: string[];
  /** an unverified corpus field */
  verify?: boolean;
}

export interface RefFormula {
  id: string;
  en: string;
  ru: string;
  /** displayed formula string (checked by a toContain test + the engine) */
  formula: string;
  /** variables: symbol → meaning */
  variables: Array<{ sym: string; meaning: string }>;
  /** applicability conditions */
  conditions?: string;
  /** what happens when the assumptions are violated */
  onViolation?: string;
  related?: string[];
  sources: string[];
  verify?: boolean;
}

export interface RefTerm {
  id: string;
  en: string;
  ru: string;
  /** definition (1–2 lines) */
  definition: string;
  group: TermGroup;
  related?: string[];
}

export interface RefPrinciple {
  id: string;
  en: string;
  ru: string;
  group: PrincipleGroup;
  author: string;
  year?: number;
  /** wording from the corpus (an exact quote where the corpus gives one) */
  statement: string;
  /** meaning, in Russian */
  meaning: string;
  /** how to apply */
  application?: string;
  related?: string[];
  sources: string[];
  verify?: boolean;
}

/** An entry of the "symptom → theory" index (the main lever of pull mode). */
export interface RefSymptom {
  id: string;
  /** wording of the symptom (e.g. "the queue keeps growing") */
  symptom: string;
  /** ids of reference entries (any collection, including the old GLOSSARY) */
  refs: string[];
  /** a short directional hint */
  hint?: string;
}
