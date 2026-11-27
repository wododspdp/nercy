/**
 * Controlled tag vocabularies. An LLM picks ONLY from these lists, and the
 * validator rejects unknown ones (anti-drift: "mit-18.05" vs "MIT_18.05").
 */

export const PRINCIPLE_TAGS = [
  'little',
  'kingman',
  'variability',
  'pooling',
  'buffer',
  'toc',
  'cost_frontier',
  'statistics', // problem set: estimates, SE, CI
  'newsvendor', // problem set: newsvendor, EOQ
  'forecasting', // forecasting mode: forecast, MASE, pinball
  'markov', // chains, stationary distribution
  'derivations', // derivation puzzles
  'sim-literacy', // output analysis, replications, warm-up
  /**
   * The tag name MUST equal the gate block name: `today.ts` takes the topic of a
   * gate episode as `principleTags[0]`, and a "statistics" tag on a problem of
   * the "spc" block would mean a passed spc stays a "new topic" forever.
   */
  'spc', // control charts, ARL, Cp/Cpk vs Pp/Ppk, Deming's funnel
  'inventory', // safety stock, CSL vs fill rate, σ_DDLT
  'lp', // simplex, duality, shadow prices, reduced costs
  /**
   * Tag for CROSS-DISCIPLINE links. Introduced because the "price of a single
   * lens" mechanic logged its outcomes under the fallback `['little']` —
   * cross-discipline work was feeding the scheduler Little's law. Also, the
   * cross-discipline and finance cards were in the corpus but never reached the
   * hints: no tags existed for them.
   */
  'crossdisc', // buffer = inventory, control chart × Kingman, elevate vs rent
  'finance', // Ф36/Ф38: TDABC, NPV/IRR/EAC/payback, цикл конверсии денег
] as const;
export type PrincipleTag = (typeof PRINCIPLE_TAGS)[number];

export const SYLLABUS_TAGS = [
  'hs-ch7', // Hopp & Spearman ch.7 (Little)
  'hs-ch8', // ch.8 (variability)
  'hs-ch9', // ch.9 (buffers, blocking)
  'reinertsen-ch2', // cost of delay, U-curve
  'reinertsen-ch3', // queueing
  'cachon-terwiesch', // pooling, newsvendor
  'goldratt-goal', // ToC
  'mit-15.761', // ops management
  'wharton-ops',
  'mit-18.05', // stats
  'mit-15.053', // optimization
  'fpp3', // Hyndman & Athanasopoulos, Forecasting Principles & Practice
  'mit-6.041', // probability / stochastic processes
  'law-kelton', // Simulation Modeling and Analysis (output analysis)
] as const;
export type SyllabusTag = (typeof SYLLABUS_TAGS)[number];

export const DOMAINS = ['reconciliation', 'ticketing', 'agency', 'classic'] as const;
export type Domain = (typeof DOMAINS)[number];

/** Map principle → source + chapter — for the debrief and tags. */
export const PRINCIPLE_SOURCES: Record<PrincipleTag, string> = {
  little: 'Hopp & Spearman, Factory Physics, ch. 7',
  kingman: 'H&S ch. 8–9; Reinertsen, PDF, ch. 3',
  variability: 'H&S ch. 8',
  pooling: 'Cachon & Terwiesch, Matching Supply with Demand',
  buffer: 'H&S ch. 9; Reinertsen ch. 6',
  toc: 'Goldratt, The Goal',
  cost_frontier: 'Reinertsen, PDF, ch. 2',
  statistics: 'MIT 18.05; оценки, стандартная ошибка, CI',
  newsvendor: 'Cachon & Terwiesch; newsvendor, EOQ',
  forecasting: 'Hyndman & Athanasopoulos, FPP3; MASE, pinball, сезонный наивный',
  markov: 'MIT 6.041; цепи Маркова, стационарное распределение, birth-death',
  derivations: 'вывод тождеств (Литтл, M/M/1, Кингман) по шагам',
  'sim-literacy': 'Law & Kelton; output analysis, репликации, warmup, независимость',
  spc: 'Wheeler, Understanding Variation; Montgomery, SQC; Deming (воронка) — карты, ARL, способность',
  inventory: 'Silver, Pyke & Thomas; Cachon & Terwiesch — страховой запас, CSL vs fill rate, EOQ',
  lp: 'Hillier & Lieberman, гл. 3–6 (Wyndor); Winston — симплекс, двойственность, теневые цены',
  crossdisc: 'стыки дисциплин: H&S ch. 8–9 × Silver/Pyke × Reinertsen ch. 2 — буфер как запас, вариабельность как деньги',
  finance: 'Kaplan & Anderson (TDABC, HBS WP 04-045); Brealey/Myers — NPV, IRR, EAC, цикл конверсии денег',
};
