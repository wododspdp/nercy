import type { ProblemExpr } from '../problem.js';
import type { PrincipleTag } from '../constants.js';
import { REF_FORMULAS } from './formulas.js';
import { REF_TERMS } from './terms.js';
import { REF_PRINCIPLES } from './principles.js';
import type { RefFormula, RefTerm, RefPrinciple } from './types.js';

/**
 * CONTEXTUAL HELP.
 *
 * The problem it solves: to recall a formula the player had to go to the
 * reference tab, lose the problem and search by hand among dozens of formulas
 * and terms. Here a problem is linked to ITS OWN materials — they are shown
 * next to it.
 *
 * BOUNDARY: the help gives the FORMULA, the MEANING OF THE VARIABLES and the
 * APPLICABILITY CONDITIONS, but NEVER substituted numbers or the answer.
 * Otherwise the problem is solved by copy-paste and the trainer turns into reading.
 */

/** Which reference cards relate to the problem's reference formula. */
export const EXPR_HINTS: Record<ProblemExpr, { formulas: string[]; terms: string[] }> = {
  'mm1.L': { formulas: ['f-mm1', 'f-little'], terms: ['t-utilization', 't-wip'] },
  'mm1.Lq': { formulas: ['f-mm1'], terms: ['t-utilization', 't-wip'] },
  'mm1.Wq': { formulas: ['f-mm1', 'f-kingman-vut'], terms: ['t-utilization'] },
  'mm1.W': { formulas: ['f-mm1', 'f-little'], terms: ['t-cycle-time', 't-lead-time'] },
  'little.L': { formulas: ['f-little'], terms: ['t-wip', 't-throughput', 't-cycle-time'] },
  erlangC: { formulas: ['f-mmc-erlang-c'], terms: ['t-utilization'] },
  'mmc.Wq': { formulas: ['f-mmc-erlang-c', 'f-kingman-vut'], terms: ['t-utilization'] },
  'mmc.Lq': { formulas: ['f-mmc-erlang-c'], terms: ['t-utilization'] },
  // M/M/1/K — finite capacity: the problem is SOLVABLE at rho>=1 too (the system loses requests).
  // The f-mm1 card must NOT be wired in here: it states "no steady state at rho>=1"
  // and pushes the player to conclude "unsolvable" on a solvable problem.
  // It has its own card (corpus.md §7.5.1) — the gap was removed together with
  // the corpus section, as the rule under HINT_GAPS requires.
  'mm1k.pK': { formulas: ['f-mm1k-blocking'], terms: ['t-buffer', 't-blocking', 't-loss-system'] },
  'mm1k.throughput': { formulas: ['f-mm1k-blocking'], terms: ['t-buffer', 't-throughput', 't-loss-vs-wait'] },
  'kingman.Wq': { formulas: ['f-kingman-vut', 'f-cv-scv'], terms: ['t-variability', 't-utilization'] },
  'newsvendor.criticalFractile': { formulas: ['f-newsvendor-fractile'], terms: [] },
  'newsvendor.Q': { formulas: ['f-newsvendor-fractile', 'f-safety-stock'], terms: [] },
  eoq: { formulas: ['f-eoq', 'f-batch-ucurve'], terms: [] },
  'pooling.ratio': { formulas: ['f-mmc-erlang-c'], terms: ['t-utilization'] },
  'stats.mean': { formulas: ['f-se-mean-ci'], terms: [] },
  'stats.sampleSd': { formulas: ['f-se-mean-ci', 'f-cv-scv'], terms: ['t-variability'] },
  'stats.seMean': { formulas: ['f-se-mean-ci', 'f-sample-size'], terms: [] },
  'stats.cv': { formulas: ['f-cv-scv', 'f-se-cv'], terms: ['t-variability'] },
  // corpus.md section 7 was added — the gap was removed together with it, not earlier.
  'markov.pi0': { formulas: ['f-markov-stationary'], terms: ['t-markov-chain', 't-transition-matrix', 't-stationary-distribution'] },
  'markov.pi1': { formulas: ['f-markov-stationary'], terms: ['t-markov-chain', 't-transition-matrix', 't-stationary-distribution'] },
  'birthdeath.pn': { formulas: ['f-mm1'], terms: ['t-utilization'] },
  'sim.replications': { formulas: ['f-sample-size', 'f-se-mean-ci'], terms: [] },
  // ── Where the corpus HAS a card, it is wired in; where it does not, the gap is
  //    explicit (HINT_GAPS below) rather than a silent void.
  'spc.xmrUcl': { formulas: ['f-xmr-limits'], terms: ['t-variability', 't-moving-range'] },
  // the gaps are closed — the cards appeared in corpus.md §6.1–6.5.
  'spc.cpk': { formulas: ['f-capability-indices', 'f-sigma-from-range'], terms: ['t-capability-vs-performance', 't-specification-limits', 't-within-subgroup-variation'] },
  'spc.ppk': { formulas: ['f-capability-indices'], terms: ['t-overall-variation', 't-capability-vs-performance', 't-process-stability'] },
  'spc.arl': { formulas: ['f-arl-shewhart'], terms: ['t-arl', 't-run-rule', 't-false-alarm'] },
  'spc.funnelVar': { formulas: ['f-funnel-variance'], terms: ['t-tampering', 't-signal-vs-noise'] },
  // f-safety-stock carries exactly this formula: SS = z·√(L·σd² + d²·σL²)
  'inv.sigmaDDLT': { formulas: ['f-sigma-ddlt', 'f-safety-stock', 'f-rop'], terms: ['t-lead-time-demand'] },
  'inv.csl': { formulas: ['f-service-levels', 'f-safety-stock'], terms: ['t-cycle-service-level-term'] },
  'inv.fillRate': { formulas: ['f-service-levels', 'f-loss-function'], terms: ['t-fill-rate-term', 't-expected-shortage', 't-loss-function'] },
  'inv.zForCsl': { formulas: ['f-service-levels', 'f-safety-stock'], terms: ['t-cycle-service-level-term', 't-safety-stock-term'] },
  'inv.eoqCostRatio': { formulas: ['f-eoq-sensitivity', 'f-eoq', 'f-batch-ucurve'], terms: ['t-eoq-term', 't-u-curve'] },
  'lp.z': { formulas: ['f-lp-canonical'], terms: ['t-objective-function', 't-decision-variable', 't-feasible-region', 't-vertex'] },
  'lp.dual': { formulas: ['f-lp-duality', 'f-complementary-slackness'], terms: ['t-shadow-price', 't-duality', 't-binding-constraint'] },
  'lp.reducedCost': { formulas: ['f-reduced-cost'], terms: ['t-reduced-cost', 't-basis'] },
  'lp.deltaZ': { formulas: ['f-rhs-range'], terms: ['t-allowable-range', 't-shadow-price', 't-degeneracy'] },
};

/** Materials by topic (principle tag) — when there is no expr (choice/order) or in addition to it. */
export const TAG_HINTS: Partial<Record<PrincipleTag, { formulas: string[]; principles: string[]; terms: string[] }>> = {
  /*
   * A coverage measurement revealed that CROSS-DISCIPLINE and FINANCE cards
   * existed in the corpus (14 and 14) but never reached the hints — this table
   * had no `crossdisc` and `finance` tags. So the "price of a single lens"
   * mechanic and the finance problems worked with no help at all.
   */
  crossdisc: {
    formulas: ['f-variability-wait-ratio', 'f-buffer-protection'],
    principles: ['p-bias-and-noise-need-different-cures'],
    terms: ['t-bias-vs-noise'],
  },
  finance: {
    formulas: ['f-npv', 'f-irr', 'f-payback', 'f-annuity-eac', 'f-ccc', 'f-tdabc-rate'],
    principles: ['p-eac-for-unequal-lives'],
    terms: ['t-capex-opex'],
  },
  little: { formulas: ['f-little'], principles: ['p-littles-law'], terms: ['t-wip', 't-throughput', 't-cycle-time'] },
  kingman: {
    formulas: ['f-kingman-vut', 'f-utilization-law'],
    principles: ['p-law-of-utilization', 'p-law-of-variability'],
    terms: ['t-utilization', 't-variability'],
  },
  variability: {
    formulas: ['f-cv-scv', 'f-propagation-cd2'],
    principles: ['p-law-of-variability', 'p-variability-buffering-law'],
    terms: ['t-variability'],
  },
  // used to lead to t-utilization although a pooling card exists
  pooling: { formulas: ['f-mmc-erlang-c'], principles: [], terms: ['t-pooling', 't-utilization'] },
  buffer: {
    formulas: ['f-mm1k-blocking'],
    principles: ['p-variability-buffering-law', 'p-buffer-converts-loss-into-wait'],
    terms: ['t-buffer', 't-blocking', 't-loss-system', 't-loss-vs-wait'],
  },
  toc: {
    formulas: ['f-utilization-law', 'f-toc-capacity', 'f-throughput-per-constraint-minute', 'f-migration-factor', 'f-rope-release', 'f-buffer-protection'],
    principles: [
      'p-law-of-bottlenecks', 'p-five-focusing-steps', 'p-drum-buffer-rope',
      'p-toc-product-mix-ranking', 'p-elevation-hits-migration',
      'p-subordination-buys-inventory-not-output', 'p-buffer-needs-protective-capacity',
    ],
    terms: ['t-bottleneck', 't-constraint', 't-starvation', 't-ccr', 't-poogi', 't-constraint-migration', 't-protective-capacity'],
  },
  cost_frontier: { formulas: ['f-batch-ucurve', 'f-cod-cd3-wsjf'], principles: [], terms: [] },
  statistics: { formulas: ['f-se-mean-ci', 'f-sample-size'], principles: [], terms: [] },
  newsvendor: { formulas: ['f-newsvendor-fractile', 'f-eoq', 'f-safety-stock', 'f-rop'], principles: [], terms: [] },
  forecasting: { formulas: ['f-mase', 'f-mape', 'f-ses'], principles: [], terms: [] },
  markov: {
    formulas: ['f-markov-stationary'],
    principles: [],
    terms: ['t-markov-chain', 't-transition-matrix', 't-stationary-distribution'],
  },
  'sim-literacy': { formulas: ['f-sample-size', 'f-se-mean-ci'], principles: [], terms: ['t-replication', 't-warm-up-period', 't-steady-state'] },
  derivations: { formulas: ['f-little', 'f-mm1'], principles: ['p-littles-law'], terms: [] },
  /**
   * f-dpmo-sigma must NOT be wired in here although the topic matches: its
   * `conditions` field carries a ready table "6σ = 3.4; 5σ = 233; 4σ ≈ 6 210;
   * 3σ ≈ 66 807", i.e. computed results. The guard "the reference does not solve
   * the problem for the player" catches that by measurement (hints.test.ts) —
   * the card is fine for the reference but not for a hint next to a problem.
   * Until corpus.md has a version of it without numbers, XmR is shown.
   */
  spc: {
    formulas: ['f-xmr-limits', 'f-capability-indices', 'f-sigma-from-range', 'f-arl-shewhart', 'f-funnel-variance'],
    principles: ['p-wheeler-detection-rules', 'p-capability-requires-stability', 'p-short-vs-long-sigma', 'p-arl-sensitivity-tradeoff', 'p-funnel-rules-variance'],
    terms: ['t-variability', 't-control-limits', 't-specification-limits', 't-capability-vs-performance', 't-arl', 't-false-alarm', 't-multiplicity'],
  },
  inventory: {
    formulas: ['f-safety-stock', 'f-rop', 'f-eoq', 'f-service-levels', 'f-loss-function', 'f-sigma-ddlt', 'f-eoq-sensitivity'],
    principles: ['p-service-level-is-ambiguous', 'p-lead-time-variability-dominates'],
    terms: ['t-lead-time-demand', 't-cycle-service-level-term', 't-fill-rate-term', 't-expected-shortage', 't-continuous-review', 't-periodic-review'],
  },
  lp: {
    formulas: ['f-lp-canonical', 'f-lp-duality', 'f-reduced-cost', 'f-complementary-slackness', 'f-rhs-range'],
    principles: ['p-lp-duality', 'p-shadow-price-is-local', 'p-complementary-slackness', 'p-cheap-lever-beats-big-constraint'],
    terms: ['t-simplex', 't-vertex', 't-basis', 't-slack-variable', 't-binding-constraint', 't-shadow-price', 't-reduced-cost', 't-allowable-range', 't-degeneracy'],
  },
};

/**
 * EXPLICIT GAP REGISTRY: topics for which `docs/reference/corpus.md` has no
 * formulas. The reference is filled STRICTLY from corpus.md (not from LLM
 * memory), so a card cannot be added "from knowledge" — the gap is recorded
 * here and shown to the player explicitly ("no materials yet"), not as a
 * silent void.
 *
 * An entry may be removed from here only together with adding the section to corpus.md.
 */
export const HINT_GAPS: Record<string, string> = {
  /**
   * Ф43 объявил здесь 10 пробелов по темам, чьи ядра уже написаны
   * (spc.ts / inventory.ts / lp.ts). Ф46 закрыла их: раздел 6 corpus.md
   * добавлен, карточки заведены, записи сняты — снимать пробел разрешено
   * ТОЛЬКО вместе с появлением раздела в корпусе, что и сделано.
   *
   * Ф52 закрыла последние два (M/M/1/K и цепи Маркова) тем же порядком:
   * сначала раздел 7 в corpus.md, затем карточки `f-mm1k-blocking` и
   * `f-markov-stationary`, и только затем снятие записей отсюда.
   *
   * Реестр СОЗНАТЕЛЬНО оставлен пустым, а не удалён: следующая механика без
   * корпуса (rate limit в Ф54, партии в Ф55) обязана прописаться здесь, пока
   * своего раздела в corpus.md у неё нет. Пустая пустота игроку не показывается —
   * замок `reference-coverage.test.ts` требует, чтобы у каждой темы с физикой в
   * движке была либо карточка, либо явная запись в этом реестре.
   */
};

export interface ProblemHints {
  formulas: RefFormula[];
  terms: RefTerm[];
  principles: RefPrinciple[];
  /** the topic is known but the corpus has no materials — show that honestly, not a void */
  gap?: string;
}

const uniqById = <T extends { id: string }>(xs: T[]): T[] => {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
};

/**
 * Collects the materials for a specific problem: first by the reference
 * formula (most precise), then by principle tags (broader). Returns CARDS, not
 * ids — the panel just renders them.
 */
export function hintsFor(input: { expr?: ProblemExpr; principleTags?: readonly string[] }): ProblemHints {
  const fIds: string[] = [];
  const tIds: string[] = [];
  const pIds: string[] = [];

  if (input.expr && EXPR_HINTS[input.expr]) {
    fIds.push(...EXPR_HINTS[input.expr].formulas);
    tIds.push(...EXPR_HINTS[input.expr].terms);
  }
  for (const tag of input.principleTags ?? []) {
    const h = TAG_HINTS[tag as PrincipleTag];
    if (!h) continue;
    fIds.push(...h.formulas);
    tIds.push(...h.terms);
    pIds.push(...h.principles);
  }

  const formulas = uniqById(fIds.map((id) => REF_FORMULAS.find((f) => f.id === id)).filter((x): x is RefFormula => !!x));
  const gapKey = [input.expr, ...(input.principleTags ?? [])].find((k) => k && HINT_GAPS[k]);
  return {
    formulas,
    terms: uniqById(tIds.map((id) => REF_TERMS.find((t) => t.id === id)).filter((x): x is RefTerm => !!x)),
    principles: uniqById(pIds.map((id) => REF_PRINCIPLES.find((p) => p.id === id)).filter((x): x is RefPrinciple => !!x)),
    // the gap is reported only if there really are no formulas
    ...(formulas.length === 0 && gapKey ? { gap: HINT_GAPS[gapKey] } : {}),
  };
}
