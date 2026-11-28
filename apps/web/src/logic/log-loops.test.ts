/** Loops — search in a log: series by period, lagged links, candidate loops, the control. */
import { describe, it, expect } from 'vitest';
import { mulberry32 } from '@ops/core';
import type { Ocel } from './ocel.js';
import { logMetrics, laggedLinks, loopCandidates, CANDIDATE_LABEL, COMMON_CAUSE_NOTE, type LogSeries } from './log-loops.js';

const start = Date.UTC(2026, 0, 5); // Monday
const days = (n: number): string[] => Array.from({ length: n }, (_, i) => new Date(start + i * 86400000).toISOString());
const lv = (d: number[]) => d.reduce<number[]>((acc, v) => [...acc, (acc.at(-1) ?? 100) + v], []);

/** Series with a loop built into the INCREMENTS: dx(t) = 0.8·dy(t−1) + noise, dy(t) = −0.8·dx(t−2) + noise. */
function looped(n: number, seed: number, c = 0.8): LogSeries {
  const rng = mulberry32(seed);
  const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
  const dx = [0, 0, 0]; const dy = [0, 0, 0]; const dz = [0, 0, 0]; const dw = [0, 0, 0];
  for (let t = 3; t < n; t++) {
    dx.push(c * dy[t - 1]! + g());
    dy.push(-c * dx[t - 2]! + g());
    dz.push(g());
    dw.push(0.5 * dx[t - 1]! + 0.9 * dx[t - 2]! + 0.3 * g());
  }
  const lvl = (d: number[]) => d.reduce<number[]>((acc, v) => [...acc, (acc.at(-1) ?? 100) + v], []);
  return { periods: days(n), series: { x: lvl(dx), y: lvl(dy), z: lvl(dz), w: lvl(dw) }, service: [], censored: 0 };
}

function shuffled(s: LogSeries, seed: number): LogSeries {
  const rng = mulberry32(seed);
  const shuf = (xs: number[]) => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
    return a;
  };
  return { ...s, series: Object.fromEntries(Object.entries(s.series).map(([k, v]) => [k, shuf(v)])) };
}

describe('петли в логе: связи со сдвигом и петли-кандидаты', () => {
  it('заложенная петля находится: знаки и сдвиги верны, тип — балансирующая, метка «кандидат»', () => {
    const r = loopCandidates(looped(200, 7));
    expect(r.refused).toBeUndefined();
    const xy = r.links.find((l) => l.from === 'y' && l.to === 'x')!;
    const yx = r.links.find((l) => l.from === 'x' && l.to === 'y')!;
    expect([xy.lag, xy.sign]).toEqual([1, 1]);
    expect([yx.lag, yx.sign]).toEqual([2, -1]);
    expect(r.links.some((l) => l.from === 'z' || l.to === 'z')).toBe(false);
    // both lags x → w (1 and 2) are significant, the strongest is chosen — 2
    expect(r.links.find((l) => l.from === 'x' && l.to === 'w')!.lag).toBe(2);
    expect(r.candidates.map((c) => [c.id, c.type])).toEqual([['кандидат:x→y', 'balancing']]);
    expect(r.candidates[0]!.label).toBe(CANDIDATE_LABEL);
    expect(r.candidates[0]!.confirmed).toBe(false);
    expect(r.links.every((l) => l.label === CANDIDATE_LABEL && l.confirmed === false)).toBe(true);
  });

  it('контроль ложных срабатываний: на перемешанных рядах петель нет (20 перестановок)', () => {
    const base = looped(200, 7);
    for (let seed = 1; seed <= 20; seed++) {
      expect(loopCandidates(shuffled(base, seed)).candidates).toEqual([]);
    }
  });

  it('контроль: независимые ряды со случайным блужданием (тренды) петель не дают (20 seed)', () => {
    for (let seed = 100; seed < 120; seed++) {
      const rng = mulberry32(seed);
      const walk = () => Array.from({ length: 150 }, () => rng() - 0.5).reduce<number[]>((a, v) => [...a, (a.at(-1) ?? 0) + v], []);
      const s: LogSeries = { periods: days(150), series: { a: walk(), b: walk(), c: walk(), d: walk() }, service: [], censored: 0 };
      expect(loopCandidates(s).candidates).toEqual([]);
    }
  });

  it('ревью: общая сезонность у независимых рядов петель не даёт (50 seed)', () => {
    let bad = 0;
    for (let seed = 300; seed < 350; seed++) {
      const rng = mulberry32(seed);
      const series: Record<string, number[]> = {};
      for (const k of ['a', 'b', 'c', 'd', 'e', 'f']) {
        // the worst case: all series have THE SAME seasonality phase (a common monthly cycle)
        series[k] = Array.from({ length: 180 }, (_, t) => 10 * Math.sin((2 * Math.PI * t) / 30) + (rng() - 0.5) * 6);
      }
      if (loopCandidates({ periods: days(180), series, service: [], censored: 0 }).candidates.length > 0) bad++;
    }
    expect(bad).toBe(0);
  });

  it('ревью: выбросы и тяжёлые хвосты петель не дают (50 seed)', () => {
    let bad = 0;
    for (let seed = 400; seed < 450; seed++) {
      const rng = mulberry32(seed);
      const cauchy = () => Math.tan(Math.PI * (rng() - 0.5));
      const series = Object.fromEntries(['a', 'b', 'c', 'd'].map((k) => [k, Array.from({ length: 150 }, () => cauchy())]));
      if (loopCandidates({ periods: days(150), series, service: [], censored: 0 }).candidates.length > 0) bad++;
    }
    expect(bad).toBe(0);
  });

  it('настоящая петля с редкими огромными выбросами — находится (ранги, а не Пирсон)', () => {
    let found = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const s = looped(200, seed);
      const rng = mulberry32(seed + 900);
      for (const k of ['x', 'y']) {
        const xs = s.series[k]!;
        for (let i = 5; i < xs.length; i += 25) { const jump = (rng() < 0.5 ? -1 : 1) * 2000; for (let j = i; j < xs.length; j++) xs[j]! += jump; }
      }
      if (loopCandidates(s).candidates.some((c) => c.id === 'кандидат:x→y')) found++;
    }
    expect(found).toBeGreaterThanOrEqual(8);
  });

  it('повторное ревью: сильная петля при n = 100 находится не реже слабой (отбеливание источника)', () => {
    const rate = (c: number) => { let f = 0; for (let s = 1; s <= 30; s++) if (loopCandidates(looped(100, s, c)).candidates.some((x) => x.id === 'кандидат:x→y')) f++; return f; };
    const strong = rate(0.8);
    expect(strong).toBeGreaterThanOrEqual(20); // ≥ 2/3 at n = 100 (the day-of-week correction and 30 degrees of freedom cost power)
    expect(strong).toBeGreaterThanOrEqual(rate(0.5));
  });

  it('посторонний ряд не меняет находку пары: тот же сдвиг и знак (частная оценка законно чуть сдвигается)', () => {
    const s = looped(200, 7);
    const more: LogSeries = { ...s, series: { ...s.series, q: s.series['z']!.map((v, i) => v + Math.sin(i)) } };
    const pick = (x: LogSeries) => laggedLinks(x).links.find((l) => l.from === 'y' && l.to === 'x')!;
    expect([pick(more).lag, pick(more).sign]).toEqual([pick(s).lag, pick(s).sign]);
    expect(Math.abs(pick(more).r - pick(s).r)).toBeLessThan(0.05);
  });

  it('третье ревью: автокоррелированные ряды — тип петли и знак связи не переворачиваются', () => {
    const lv = (d: number[]) => d.reduce<number[]>((acc, v) => [...acc, (acc.at(-1) ?? 100) + v], []);
    let found = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const rng = mulberry32(seed); const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
      const dx = [0]; const dy = [0];
      for (let t = 1; t < 300; t++) { dx.push(-0.8 * dx[t - 1]! + 0.3 * dy[t - 1]! + g()); dy.push(-0.8 * dy[t - 1]! - 0.3 * dx[t - 1]! + g()); }
      const c = loopCandidates({ periods: days(300), series: { x: lv(dx), y: lv(dy) }, service: [], censored: 0 }).candidates;
      if (c.length > 0) { found++; expect(c.every((x) => x.type === 'balancing')).toBe(true); }
    }
    expect(found).toBeGreaterThanOrEqual(12);
    // a single link with strongly negative autocorrelation of the source (φ = −0.9): the sign and the lag are right
    for (let seed = 1; seed <= 20; seed++) {
      const rng = mulberry32(seed); const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
      const dx = [0, 0]; const dy = [0, 0];
      for (let t = 2; t < 400; t++) { dx.push(-0.9 * dx[t - 1]! + g()); dy.push(0.3 * dx[t - 1]! + g()); }
      const l = laggedLinks({ periods: days(400), series: { x: lv(dx), y: lv(dy) }, service: [], censored: 0 }).links.find((x) => x.from === 'x' && x.to === 'y')!;
      expect([l.sign, l.lag]).toEqual([1, 1]);
    }
  });

  it('четвёртое ревью: недельная сезонность с разными фазами — не связь (было 60/60)', () => {
    let bad = 0;
    for (let seed = 1; seed <= 15; seed++) {
      const rng = mulberry32(seed);
      const series: Record<string, number[]> = {};
      for (const k of ['a', 'b', 'c', 'd']) { const ph = rng() * 7; series[k] = Array.from({ length: 180 }, (_, t) => 5 * Math.sin((2 * Math.PI * (t + ph)) / 7) + (rng() - 0.5) * 4); }
      if (loopCandidates({ periods: days(180), series, service: [], censored: 0 }).links.length > 0) bad++;
    }
    expect(bad).toBeLessThanOrEqual(1);
  });

  it('четвёртое ревью: постоянный ряд и копия исключаются с причиной, анализ идёт по остальным', () => {
    const s = looped(200, 7);
    const r = loopCandidates({ ...s, series: { ...s.series, 'доля переделок': new Array(200).fill(0), copy: s.series['x']!.map((v) => 2 * v + 5) } });
    expect(r.refused).toBeUndefined();
    expect(r.excluded).toEqual([
      { series: 'copy', why: 'повторяет ряд «x»' },
      { series: 'доля переделок', why: 'не меняется (постоянный ряд)' },
    ].sort((a, b) => (a.series < b.series ? -1 : 1)));
    expect(r.candidates.map((c) => c.id)).toContain('кандидат:x→y');
  });

  it('четвёртое ревью: пропуски в постороннем ряду не режут строки остальным — петля находится', () => {
    let found = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const s = looped(200, seed, 0.7);
      const rng = mulberry32(seed + 77);
      const z = s.series['z']!.map((v) => (rng() < 0.3 ? NaN : v));
      if (loopCandidates({ ...s, series: { x: s.series['x']!, y: s.series['y']!, z } }).candidates.some((c) => c.id === 'кандидат:x→y')) found++;
    }
    expect(found).toBeGreaterThanOrEqual(9);
  });

  it('четвёртое ревью: одновременная связь не протекает в «сдвиг 1» со знаком ×φ', () => {
    const lv = (d: number[]) => d.reduce<number[]>((acc, v) => [...acc, (acc.at(-1) ?? 100) + v], []);
    for (let seed = 1; seed <= 15; seed++) {
      const rng = mulberry32(seed); const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
      const dx = [0]; const dy = [0];
      for (let t = 1; t < 200; t++) { dx.push(-0.6 * dx[t - 1]! + g()); dy.push(0.8 * dx[t]! + g()); }
      const l = laggedLinks({ periods: days(200), series: { x: lv(dx), y: lv(dy) }, service: [], censored: 0 }).links.find((x) => x.from === 'x' && x.to === 'y');
      expect(l === undefined || !(l.lag === 1 && l.sign === -1)).toBe(true);
    }
  });

  it('пятое ревью: общий шок без связи со сдвигом — ложных в пределах номинала (было 21 %)', () => {
    let bad = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const rng = mulberry32(seed + 3000); const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
      const dx = [0]; const dy = [0];
      // AR(0.6), a common simultaneous part of the noise: ρ = 0.5
      for (let t = 1; t < 200; t++) { const c = g(); dx.push(0.6 * dx[t - 1]! + 0.7 * g() + 0.7 * c); dy.push(0.6 * dy[t - 1]! + 0.7 * g() + 0.7 * c); }
      if (laggedLinks({ periods: days(200), series: { x: lv(dx), y: lv(dy) }, service: [], censored: 0 }).links.length > 0) bad++;
    }
    expect(bad).toBeLessThanOrEqual(7); // nominal 5 %; measured 1/100
  });

  it('шестое ревью: слабая одновременная причина при автокоррелированном источнике — ложные «сдвиг 1» — известный остаток, не хуже замера', () => {
    let bad = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const rng = mulberry32(seed + 5000); const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
      const dx = [0]; const dy = [0];
      // no lag: y depends only on x in the same period; the t of the simultaneous term in the rank model can be < 2
      for (let t = 1; t < 200; t++) { dx.push(0.9 * dx[t - 1]! + g()); dy.push(0.2 * dx[t]! + g()); }
      if (laggedLinks({ periods: days(200), series: { x: lv(dx), y: lv(dy) }, service: [], censored: 0 }).links.some((l) => l.from === 'x')) bad++;
    }
    // A KNOWN RESIDUAL ABOVE THE NOMINAL 5 %: measured 9/100 (up to 16 at φ = 0.9, c = 0.2).
    // It could not be closed: with the control always in the model the loop is found in 6/20 instead of ≥ 12; at |t| ≥ 1
    // a single link with φ = −0.9 comes out as lag 2 with a "−" sign. The lock is a "no worse" ratchet.
    expect(bad).toBeLessThanOrEqual(12);
  });

  it('решение владельца 30.09: каждая ложная связь известного остатка несёт пометку «возможна общая одновременная причина»', () => {
    let found = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const rng = mulberry32(seed + 5000); const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
      const dx = [0]; const dy = [0];
      for (let t = 1; t < 200; t++) { dx.push(0.9 * dx[t - 1]! + g()); dy.push(0.2 * dx[t]! + g()); }
      for (const l of laggedLinks({ periods: days(200), series: { x: lv(dx), y: lv(dy) }, service: [], censored: 0 }).links.filter((x) => x.from === 'x')) {
        found++;
        expect(l.note).toBe(COMMON_CAUSE_NOTE);
      }
    }
    expect(found).toBeGreaterThan(0); // the scenario must produce the residual, otherwise the lock guards nothing
  });

  it('пометка — только у класса остатка: сдвиг 1 без одновременной части помечен, устойчивый к контролю и сдвиг 2 — нет', () => {
    const run = (seed: number, f: (dx: number[], t: number) => number) => {
      const rng = mulberry32(seed); const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
      const dx = [0, 0]; const dy = [0, 0];
      for (let t = 2; t < 300; t++) { dx.push(0.3 * dx[t - 1]! + g()); dy.push(f(dx, t) + 0.5 * g()); }
      return laggedLinks({ periods: days(300), series: { x: lv(dx), y: lv(dy) }, service: [], censored: 0 }).links.filter((l) => l.from === 'x');
    };
    let lag1 = 0; let both = 0; let lag2 = 0;
    for (let seed = 1; seed <= 10; seed++) {
      // lag 1, no simultaneous link → the control is not engaged → a note
      for (const l of run(seed + 9100, (dx, t) => 0.7 * dx[t - 1]!)) { if (l.lag === 1) { lag1++; expect(l.note).toBe(COMMON_CAUSE_NOTE); } }
      // a strong simultaneous link AND lag 1 → both models, the lag held → no note
      for (const l of run(seed + 9200, (dx, t) => 0.8 * dx[t]! + 0.7 * dx[t - 1]!)) { if (l.lag === 1) { both++; expect(l.note).toBeUndefined(); } }
      // lag 2 → not the residual class → no note
      for (const l of run(seed + 9300, (dx, t) => 0.7 * dx[t - 2]!)) { if (l.lag === 2) { lag2++; expect(l.note).toBeUndefined(); } }
    }
    expect(lag1).toBeGreaterThanOrEqual(8);
    expect(both).toBeGreaterThanOrEqual(8);
    expect(lag2).toBeGreaterThanOrEqual(8);
  });

  it('пятое ревью: знаки модели без контроля и с ним расходятся — связь не выдаётся (было 12/15 с неверным знаком)', () => {
    for (let seed = 1; seed <= 15; seed++) {
      const rng = mulberry32(seed + 700); const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
      const dx = [0]; const dy = [0];
      // without the control lag 1 shows as "+" (0.8·φ − 0.3), with the control — as "−" (−0.3): the direction cannot be determined
      for (let t = 1; t < 400; t++) { dx.push(0.8 * dx[t - 1]! + g()); dy.push(0.8 * dx[t]! - 0.3 * dx[t - 1]! + 0.5 * g()); }
      const links = laggedLinks({ periods: days(400), series: { x: lv(dx), y: lv(dy) }, service: [], censored: 0 }).links;
      expect(links.some((l) => l.from === 'x' && l.to === 'y' && l.lag === 1)).toBe(false); // neither "+" nor "−"
    }
  });

  it('пятое ревью: сила связи r — из модели с контролем: одновременная часть не размывает её', () => {
    const rs: number[] = [];
    for (let seed = 1; seed <= 10; seed++) {
      const rng = mulberry32(seed + 800); const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
      const dx = [0]; const dy = [0];
      for (let t = 1; t < 200; t++) { dx.push(g()); dy.push(0.6 * dx[t]! + 0.5 * dx[t - 1]! + 0.5 * g()); }
      rs.push(laggedLinks({ periods: days(200), series: { x: lv(dx), y: lv(dy) }, service: [], censored: 0 }).links.find((l) => l.from === 'x' && l.to === 'y')!.r);
    }
    // measured: 0.45…0.60 from the model with the control (mean 0.54), 0.30…0.43 (0.38) from the model without it
    expect(rs.reduce((a, v) => a + v, 0) / rs.length).toBeGreaterThan(0.47);
  });

  it('пятое ревью: время цикла без выходных — пары считаются, связь находится', () => {
    let found = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const rng = mulberry32(seed + 50); const g = () => (rng() + rng() + rng() + rng() - 2) * 0.9;
      const dx = [0]; const dy = [0];
      for (let t = 1; t < 200; t++) { dx.push(g()); dy.push(0.8 * dx[t - 1]! + g()); }
      const y = lv(dy).map((v, i) => { const wd = new Date(start + i * 86400000).getUTCDay(); return wd === 0 || wd === 6 ? NaN : v; });
      const r = laggedLinks({ periods: days(200), series: { 'объём': lv(dx), 'время цикла, ч': y }, service: [], censored: 0 });
      expect(r.insufficient).toEqual([]);
      if (r.links.some((l) => l.from === 'объём' && l.to === 'время цикла, ч' && l.lag === 1 && l.sign === 1)) found++;
    }
    expect(found).toBeGreaterThanOrEqual(9);
  });

  it('пятое ревью: пропущенный второй день не отключает поправку на день недели (медиана шагов)', () => {
    let bad = 0;
    for (let seed = 1; seed <= 15; seed++) {
      const rng = mulberry32(seed);
      const series: Record<string, number[]> = {};
      for (const k of ['a', 'b', 'c', 'd']) { const ph = rng() * 7; series[k] = Array.from({ length: 181 }, (_, t) => 5 * Math.sin((2 * Math.PI * (t + ph)) / 7) + (rng() - 0.5) * 4).filter((_, t) => t !== 1); }
      if (laggedLinks({ periods: days(181).filter((_, t) => t !== 1), series, service: [], censored: 0 }).links.length > 0) bad++;
    }
    expect(bad).toBeLessThanOrEqual(1);
  });

  it('четвёртое ревью: много рядов у порога точек — ложные связи в пределах номинала (Стьюдент, не нормаль)', () => {
    let bad = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const rng = mulberry32(seed + 508);
      const series = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`s${i}`, Array.from({ length: 70 }, () => rng())]));
      const r = laggedLinks({ periods: days(70), series, service: [], censored: 0 });
      expect(r.refused).toBeUndefined();
      if (r.links.length > 0) bad++;
    }
    expect(bad).toBeLessThanOrEqual(3); // ≈ 5 % nominal per call; it used to be 27 %
    // exactly at the threshold (df = 30): 8 daily series, 32 parameters, 62 points needed → 66 periods
    let edge = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const rng = mulberry32(seed + 900);
      const series = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`s${i}`, Array.from({ length: 66 }, () => rng())]));
      const r = laggedLinks({ periods: days(66), series, service: [], censored: 0 });
      expect(r.refused).toBeUndefined();
      if (r.links.length > 0) edge++;
    }
    expect(edge).toBeLessThanOrEqual(3);
  });

  it('пропусков меньше половины, но строк без пропусков у каждого приёмника мало — громкий отказ', () => {
    const rng = mulberry32(12);
    // a gap in the level hits two adjacent increments: every fifth — ≈ 40 %, the series are usable
    const holey = () => Array.from({ length: 70 }, (_, i) => (i % 5 === 0 ? NaN : rng())); // ≈ 40 % in the increments
    const r = loopCandidates({ periods: days(70), series: { a: holey(), b: holey(), c: holey() }, service: [], censored: 0 });
    expect(r.excluded).toEqual([]);
    expect(r.refused).toMatch(/^данных недостаточно: ни для одного ряда-приёмника не хватило точек без пропусков/);
    expect(r.insufficient.length).toBe(6);
  });

  it('ревью: ряды почти из одних пропусков — громкий отказ, а не тихое «петель нет»', () => {
    const rng = mulberry32(5);
    const holey = () => Array.from({ length: 100 }, () => (rng() < 0.7 ? NaN : rng()));
    const r = loopCandidates({ periods: days(100), series: { a: holey(), b: holey(), c: holey() }, service: [], censored: 0 });
    // all three series have more than half gaps: no usable series, the refusal names the reason
    expect(r.refused).toMatch(/^данных недостаточно: пригодных рядов 0/);
    expect(r.excluded.map((e) => e.why)).toEqual(['пропусков больше половины периодов', 'пропусков больше половины периодов', 'пропусков больше половины периодов']);
  });

  it('петля только из метрик тождества Литтла — помечена как вероятно механическая', () => {
    const s = looped(200, 7);
    const renamed: LogSeries = { ...s, series: { 'объём': s.series['x']!, 'WIP': s.series['y']!, z: s.series['z']!, w: s.series['w']! } };
    const c = loopCandidates(renamed).candidates;
    expect(c.length).toBe(1);
    expect(c[0]!.note).toMatch(/тождества Литтла/);
    // only ONE link is a Little metric: we do not call the loop mechanical
    const one: LogSeries = { ...s, series: { 'объём': s.series['x']!, y: s.series['y']!, z: s.series['z']!, w: s.series['w']! } };
    const c1 = loopCandidates(one).candidates;
    expect(c1.length).toBe(1);
    expect(c1[0]!.note ?? '').not.toMatch(/тождества Литтла/);
    // link notes are not lost at loop level — a loop has one exactly when a link has one
    const plain = loopCandidates(s).candidates[0]!;
    expect(plain.note).toBe(plain.links.some((l) => l.note === COMMON_CAUSE_NOTE) ? COMMON_CAUSE_NOTE : undefined);
    expect(plain.links.some((l) => l.note === COMMON_CAUSE_NOTE)).toBe(true); // the scenario must check the carry-over
    expect(c[0]!.note).toBe(c[0]!.links.some((l) => l.note === COMMON_CAUSE_NOTE) ? `${c[0]!.note!.split('; ')[0]}; ${COMMON_CAUSE_NOTE}` : c[0]!.note);
  });

  it('мало периодов — громкий отказ «данных недостаточно», а не «петель нет»', () => {
    const r = loopCandidates(looped(21, 7));
    expect(r.refused).toMatch(/^данных недостаточно: 21 периодов/);
    expect(r.candidates).toEqual([]);
    // 4 daily series × 3 lags: parameters 1 + 6 (day of week) + 12 + 1 = 20, 20 + 30 = 50 points needed
    // after increments and the lag → 54 periods are enough, 53 are not
    expect(laggedLinks(looped(54, 7)).refused).toBeUndefined();
    expect(laggedLinks(looped(53, 7)).refused).toMatch(/данных недостаточно/);
  });
});

describe('метрики лога по периодам', () => {
  // three cases: C1 — days 0..2 with a repeated step; C2 — days 1..1; C3 — days 2..4; performers + a robot
  const ev = (id: string, type: string, day: number, c: string, who: string) =>
    ({ id, type, time: new Date(start + day * 86400000 + 3600000).toISOString(), attributes: [{ name: 'исп', value: who }], relationships: [{ objectId: c, qualifier: '' }] });
  const m = {
    objectTypes: [], eventTypes: [],
    objects: ['C1', 'C2', 'C3', 'C4'].map((id) => ({ id, type: 'случай', attributes: id === 'C1' ? [{ name: 'цена', value: 10, time: new Date(start + 3600000).toISOString() }, { name: 'цена', value: 20, time: new Date(start + 2 * 86400000).toISOString() }, { name: 'цена', value: 30, time: new Date(start + 2 * 86400000 + 60000).toISOString() }] : [], relationships: [] })),
    events: [
      ev('1', 'а', 0, 'C1', 'Анна'), ev('2', 'б', 1, 'C1', 'Анна'), ev('3', 'а', 2, 'C1', 'Робот'),
      ev('4', 'а', 1, 'C2', 'Борис'),
      ev('5', 'а', 2, 'C3', 'Борис'), ev('6', 'б', 4, 'C3', 'Анна'),
      ev('7', 'в', 0, 'C4', 'Борис'), ev('8', 'в', 1, 'C4', 'Борис'),
    ],
  } as unknown as Ocel;
  const s = logMetrics(m, 'случай', { period: 'day', route: { kind: 'all' }, actorAttr: 'исп', isService: (a) => a === 'Робот', attrs: ['цена'] });

  it('объём, WIP, время цикла, доля переделок — как руками', () => {
    expect(s.periods.length).toBe(5);
    expect(s.series['объём']).toEqual([2, 1, 1, 0, 0]);
    // C3 finished in the LAST period — not closed (censoring): in WIP to the end, not counted in cycle time and rework
    expect(s.censored).toBe(1);
    expect(s.series['WIP']).toEqual([2, 1, 1, 1, 1]);
    expect(s.series['время цикла, ч']).toEqual([NaN, 12, 48, NaN, NaN]); // day 1: C2 0 h and C4 24 h — the mean
    expect(s.series['доля переделок']).toEqual([NaN, 0.5, 1, NaN, NaN]); // C4: the third step type occurs twice — rework
    // rework is counted by ROUTE STEPS: a route without the first and third step types has no repeats
    const onlyB = logMetrics(m, 'случай', { period: 'day', route: { kind: 'types', types: ['б'] } });
    expect(onlyB.series['доля переделок']).toEqual([NaN, 0, 0, NaN, NaN]);
  });

  it('ревью ФИНАЛА-3: исполнители — числа (табельные номера): та же загрузка людей и служебные', () => {
    const num = structuredClone(m);
    const code: Record<string, number> = { 'Анна': 101, 'Борис': 102, 'Робот': 900 };
    for (const e of num.events) e.attributes = [{ name: 'исп', value: code[e.attributes[0]!.value as string]! as unknown as string }];
    const n = logMetrics(num, 'случай', { period: 'day', route: { kind: 'all' }, actorAttr: 'исп', isService: (a) => a === '900', attrs: ['цена'] });
    expect(n.service).toEqual(['900']);
    expect(n.series['загрузка людей, событий на чел.']).toEqual(s.series['загрузка людей, событий на чел.']);
  });

  it('загрузка людей — без служебных; атрибуты объектов по периодам', () => {
    expect(s.service).toEqual(['Робот']);
    expect(s.series['загрузка людей, событий на чел.']).toEqual([1, 1.5, 0.5, 0, 0.5]);
    expect(s.series['атрибут: цена']).toEqual([10, NaN, 25, NaN, NaN]); // day 2: 20 and 30 — the mean
    const wk = logMetrics(m, 'случай', { period: 'week', route: { kind: 'all' } });
    expect(wk.periods).toEqual([new Date(start).toISOString()]);
    expect(wk.series['объём']).toEqual([4]);
  });
});
