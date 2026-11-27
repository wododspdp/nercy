/**
 * Контролируемые словари тегов. LLM выбирает ТОЛЬКО из этих списков,
 * валидатор режет неизвестные (анти-drift: «mit-18.05» vs «MIT_18.05»).
 */

export const PRINCIPLE_TAGS = [
  'little',
  'kingman',
  'variability',
  'pooling',
  'buffer',
  'toc',
  'cost_frontier',
  'statistics', // Ф9 задачник: оценки, SE, CI
  'newsvendor', // Ф9 задачник: newsvendor, EOQ
  'forecasting', // Ф11 F-режим: прогноз, MASE, pinball
  'markov', // Ф14: цепи, стационарное распределение
  'derivations', // Ф14: деривации-пазлы
  'sim-literacy', // Ф14: output analysis, репликации, warmup
  /**
   * Ф43. Имя тега ОБЯЗАНО совпадать с именем gate-блока: `today.ts` берёт тему
   * gate-эпизода как `principleTags[0]`, и тег «statistics» на задаче блока
   * «spc» означал бы, что сданный spc навсегда остаётся «новой темой».
   */
  'spc', // Ф30: контрольные карты, ARL, Cp/Cpk vs Pp/Ppk, воронка Деминга
  'inventory', // Ф31: страховой запас, CSL vs fill rate, σ_DDLT
  'lp', // Ф32: симплекс, двойственность, теневые цены, reduced costs
  /**
   * Ф46. Тег СТЫКОВ дисциплин. Заведён, потому что механика «Цена одной оптики»
   * писала свои исходы в журнал под фолбэком `['little']` — междисциплинарная
   * работа кормила планировщик законом Литтла. Плюс карточки стыков и финансов
   * были в корпусе, но не попадали в подсказки: тегов для них не существовало.
   */
  'crossdisc', // Ф44/Ф45: буфер=запас, карта×Кингман, расширять vs арендовать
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

/** Карта принцип → источник+глава (Приложение C) — для разбора и тегов. */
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
