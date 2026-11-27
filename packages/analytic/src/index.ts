// packages/analytic — закрытые формы + единый модуль допусков.
// Инвариант проекта: числовые эталоны берутся ОТСЮДА. LLM не считает нигде.

export * from './tolerance.js';
export * from './queues.js';
export * from './stats.js';
export * from './newsvendor.js';
export * from './forecast.js';
export * from './markov.js';
export * from './spc.js';
export * from './sre.js';
export * from './accuracy.js';
export * from './retry.js';
export * from './economics.js';
export * from './inference.js';
export * from './inventory.js';
export * from './inventory-exact.js';
export * from './lp.js';
export * from './finance.js';
export * from './tdabc.js';
export * from './toc.js';
export * from './crossdisc-buffer.js';
export * from './crossdisc-elevate.js';
export * from './crossdisc-variability.js';
export * from './crossdisc-forecast.js';
export * from './abtest.js';
export * from './nonstationary.js';
export * from './forkjoin.js';
export * from './erlang-a.js';
export * from './staffing-psa.js';
export * from './pooling.js';
export * from './ps.js';
export * from './priority.js';
export * from './runlength.js';
export * from './cusum.js'; // U3-П8: CUSUM под долю ложных тревог за горизонт (двойник, дрейф)
