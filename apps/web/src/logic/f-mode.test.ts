import { describe, it, expect } from 'vitest';
import { demandSeries } from '@ops/solver';
import { F_TASKS, generateFData, baselineForecast, scoreF } from './f-mode.js';

const trend = F_TASKS.find((t) => t.id === 'f-trend')!;
const spike = F_TASKS.find((t) => t.id === 'f-spike')!;

/** the "smart" forecast = the true pattern of the horizon (the engine; in the test — to check the scoring). */
function smartPoint(taskId: string): number[] {
  const task = F_TASKS.find((t) => t.id === taskId)!;
  const s = demandSeries(task.spec, task.trainLen + task.horizon, task.seed);
  return s.truthLevel.slice(task.trainLen);
}

describe('F-режим: генерация данных + скоринг vs бейслайн', () => {
  it('generateFData: история trainLen, факт horizon, детерминизм', () => {
    const d = generateFData(trend);
    expect(d.history.length).toBe(trend.trainLen);
    expect(d.actual.length).toBe(trend.horizon);
    expect(generateFData(trend).actual).toEqual(d.actual);
  });

  it('тренд: умный прогноз (экстраполяция паттерна) БЬЁТ сезонный наивный (skill<1)', () => {
    const d = generateFData(trend);
    const s = scoreF(trend, smartPoint('f-trend'), 3, d);
    expect(s.beatsBaseline).toBe(true); // the naive one lags behind the trend
    expect(s.skill).toBeLessThan(1);
  });

  it('бейслайн сам с собой → skill≈1 (не бьёт себя)', () => {
    const d = generateFData(trend);
    const base = baselineForecast(trend, d.history);
    const s = scoreF(trend, base, 3, d);
    expect(s.skill).toBeCloseTo(1, 9);
  });

  it('всплеск: прогноз СО всплеском бьёт прогноз БЕЗ него (MASE ниже)', () => {
    const d = generateFData(spike);
    const withSpike = smartPoint('f-spike'); // contains the spike on day 3
    const withoutSpike = withSpike.map((v, i) => (i === 3 ? v - 30 : v)); // "forgot" the promotion
    const sWith = scoreF(spike, withSpike, 5, d);
    const sWithout = scoreF(spike, withoutSpike, 5, d);
    expect(sWith.maePlayer).toBeLessThan(sWithout.maePlayer); // accounting for the spike helps
  });

  it('покрытие: широкий интервал ловит факт (coverage высокое)', () => {
    const d = generateFData(trend);
    const s = scoreF(trend, smartPoint('f-trend'), 15, d);
    expect(s.coverage).toBeGreaterThan(0.7);
  });

  it('ЧЕСТНОСТЬ ПОРОГА (pass=pinball<бейслайн): f-seasonal — глухой bias НЕ проходит, паттерн проходит', () => {
    const seasonal = F_TASKS.find((t) => t.id === 'f-seasonal')!;
    const d = generateFData(seasonal);
    const base = baselineForecast(seasonal, d.history);
    const bias = scoreF(seasonal, base.map((v) => v + 3), 5, d); // a blunt shift ignores the season
    const truth = scoreF(seasonal, smartPoint('f-seasonal'), 8, d);
    expect(bias.pass).toBe(false); // the seasonal baseline already catches the season → the shift is worse
    expect(truth.pass).toBe(true);
  });

  it('pass по pinball ловит И интервал: мусорный сверх-широкий интервал → высокий pinball → не проходит', () => {
    const d = generateFData(trend);
    const s = scoreF(trend, smartPoint('f-trend'), 500, d); // absurdly wide
    expect(s.coverage).toBe(1); // coverage is trivially 100%…
    expect(s.pass).toBe(false); // …but the pinball loss is huge → does NOT pass (coverage is not the gate)
  });
});
