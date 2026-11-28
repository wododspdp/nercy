/**
 * Heterogeneity of service time and of arrivals; points of the empirical shape in per-step fitting.
 * Statistics are checked against textbook references (R `kruskal.test`, the χ² table); logs come from the real producer
 * (engine run → `modelLogCsv` → `parseLog`), not from a made-up format.
 */
import { describe, it, expect } from 'vitest';
import { simulate, quantilePointsMoments, type RunResult } from '@ops/core';
import { kruskalWallis, chi2Sf, splitTest, arrivalTests, serviceSplits, splitLine, arrivalLine, HET_MIN_GROUP } from './heterogeneity.js';
import { empiricalPoints, EMP_MIN_N, fitShapes } from './fit-dist.js';
import { stepFits, fitLine, fitLines } from './step-fits.js';
import { modelLogCsv } from './backtest.js';
import { parseLog } from './import-log.js';
import type { LogRecord } from './import-log.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import type { WeekClock } from './log-profile.js';

const run = (net: SandboxNet, horizon: number, seed = 5): RunResult => simulate(toNetworkCfg(net), { seed, warmup: 0, horizon, telemetry: { bucket: 100, eventLog: true } });
const parsed = (net: SandboxNet, horizon: number, seed = 5) => parseLog(modelLogCsv(run(net, horizon, seed), { full: true }), { timeUnit: 'hour' });
const clockOf = (p: ReturnType<typeof parseLog>): WeekClock => ({ unitSec: 3600, iso: p.timeMode === 'iso', originSec: p.originSec, tzOffsetH: 0 });

describe('Б-52: статистика против эталонов', () => {
  it('Краскел–Уоллис = R kruskal.test (Hollander & Wolfe): H 0,7714, df 2, p 0,68', () => {
    const r = kruskalWallis([[2.9, 3.0, 2.5, 2.6, 3.2], [3.8, 2.7, 4.0, 2.4], [2.8, 3.4, 3.7, 2.2, 2.0]]);
    expect(r.H).toBeCloseTo(0.7714, 4);
    expect(r.df).toBe(2);
    expect(r.p).toBeCloseTo(0.68, 2);
  });

  it('поправка на связи: группы со связками — H по средним рангам, делённый на 1 − Σ(t³−t)/(N³−N)', () => {
    const r = kruskalWallis([[1, 1, 2, 2], [2, 3, 3, 3]]);
    // ranks: 1→1.5 ×2; 2→4 ×3; 3→7 ×3; R1 = 1.5+1.5+4+4 = 11; R2 = 4+7+7+7 = 25; N = 8
    const H0 = (12 / (8 * 9)) * (11 * 11 / 4 + 25 * 25 / 4) - 3 * 9;
    const corr = 1 - (6 + 24 + 24) / (512 - 8);
    expect(r.H).toBeCloseTo(H0 / corr, 12);
  });

  it('χ²: критические 3,841 (df 1) и 5,991 (df 2) дают p = 0,05; 0 → 1', () => {
    expect(chi2Sf(3.841459, 1)).toBeCloseTo(0.05, 5);
    expect(chi2Sf(5.991465, 2)).toBeCloseTo(0.05, 5);
    expect(chi2Sf(0, 3)).toBe(1);
  });

  it('разбиение: мелкие группы — в списке, не в проверке; одна крупная группа — пропуск с причиной; без меток — «нет колонки»', () => {
    const big = Array.from({ length: HET_MIN_GROUP }, (_, i) => ({ x: 1 + i / 100, g: 'a' }));
    const s = splitTest('тип заявки', [...big, { x: 5, g: 'b' }]);
    expect(s.skipped).toMatch(/одна группа/);
    expect(s.small).toEqual(['b']);
    expect(splitTest('исполнитель', [{ x: 1, g: undefined }]).skipped).toMatch(/нет колонки «исполнитель»/);
  });

  it('практическая разница обязательна: значимо, но медианы ×1,1 — НЕ неоднородно; ×2 — неоднородно', () => {
    const mk = (k: number) => Array.from({ length: 400 }, (_, i) => ({ x: k * (1 + (i % 50) / 50), g: `g${k}` }));
    const close = splitTest('тип заявки', [...mk(1), ...mk(1.1)]);
    expect(close.p!).toBeLessThan(0.01);
    expect(close.heterogeneous).toBe(false);
    const far = splitTest('тип заявки', [...mk(1), ...mk(2)]);
    expect(far.heterogeneous).toBe(true);
    expect(far.effect!).toBeCloseTo(2, 6);
  });
});

describe('Б-52 на журнале модели: время работы по типам и исполнителям', () => {
  const twoTypes = (meanB: number): SandboxNet => ({
    source: { lambda: 0.8, cv: 1, classes: [{ id: 'a', share: 0.5, priority: 1, serviceMean: 0.5 }, { id: 'b', share: 0.5, priority: 1, serviceMean: meanB }] },
    stations: [{ id: 'S', serviceMean: 0.5, serviceCv: 0.6, shape: 'gamma', servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  });

  it('тип b вдвое дольше — неоднородно по типам, строка-предупреждение с медианами и подсказкой; одинаковые — тихо', () => {
    const p = parsed(twoTypes(1), 2000);
    const rows = stepFits(p.records, 3600, clockOf(p)).rows;
    const s = rows[0]!.splits!.find((x) => x.by === 'тип заявки')!;
    expect(s.heterogeneous).toBe(true);
    expect(s.effect!).toBeGreaterThan(1.6);
    expect(s.groups!.map((g) => g.group)).toEqual(['a', 'b']);
    const line = splitLine('S', s)!;
    expect(line).toMatch(/^⚠ шаг «S»: время работы различается по типам заявок/);
    expect(line).toMatch(/classes\[\]\.serviceMean/);
    expect(fitLine(rows[0]!)).toMatch(/⚠ НЕОДНОРОДНО: тип заявки/);
    expect(fitLines(rows[0]!).length).toBe(2);
    const same = parsed(twoTypes(0.5), 2000);
    const s2 = stepFits(same.records, 3600, clockOf(same)).rows[0]!.splits!.find((x) => x.by === 'тип заявки')!;
    expect(s2.heterogeneous).toBe(false);
    expect(fitLines(stepFits(same.records, 3600, clockOf(same)).rows[0]!)).toHaveLength(1);
  });

  it('исполнителей в журнале без пула нет — пропуск с причиной; часов без clock — пропуск с причиной', () => {
    const p = parsed(twoTypes(0.5), 300);
    const sp = serviceSplits(p.records.filter((r) => r.node === 'S'), 3600);
    expect(sp.find((x) => x.by === 'исполнитель')!.skipped).toMatch(/нет колонки/);
    expect(sp.find((x) => x.by === 'часы суток')!.skipped).toMatch(/часы суток не известны/);
  });
});

describe('Б-52 на журнале модели: приход по часам и доли типов', () => {
  const day = (rates: Array<[number, number]>) => ({ kind: 'piecewise' as const, steps: rates.map(([until, rate]) => ({ until, rate })), after: 'repeat' as const });
  const flat: SandboxNet = { source: { lambda: 2, cv: 1 }, stations: [{ id: 'S', serviceMean: 0.1, serviceCv: 1, servers: 5, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };

  it('пик днём (λ 4 против 0,5) — неоднородно по часам суток, пик и минимум названы; ровный поток — однородно', () => {
    const peak: SandboxNet = { ...flat, source: { lambda: 2, cv: 1, profile: day([[8, 0.5], [18, 4], [24, 0.5]]) } };
    const p = parsed(peak, 24 * 21);
    const t = arrivalTests(p.records, clockOf(p));
    const h = t.find((x) => x.by === 'часы суток')!;
    expect(h.heterogeneous).toBe(true);
    expect(arrivalLine(h, false)!).toMatch(/приход неоднороден по часам суток .*нужен профиль по часам/);
    const f = parsed(flat, 24 * 21);
    const hf = arrivalTests(f.records, clockOf(f)).find((x) => x.by === 'часы суток')!;
    expect(hf.heterogeneous).toBe(false);
    expect(hf.p!).toBeGreaterThan(HET_ALPHA_SAFE);
    // days of the week: 3 weeks of even flow — tested and homogeneous
    expect(arrivalTests(f.records, clockOf(f)).find((x) => x.by === 'дни недели')!.heterogeneous).toBe(false);
  });

  it('практическая разница обязательна и у прихода: λ 100 против 110 по полусуткам — значимо, но ×1,1 — НЕ неоднородно', () => {
    const mild: SandboxNet = { source: { lambda: 105, cv: 1, profile: day([[12, 100], [24, 110]]) }, stations: [{ id: 'S', serviceMean: 0.001, serviceCv: 1, servers: 5, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const p = parsed(mild, 24 * 28);
    const h = arrivalTests(p.records, clockOf(p)).find((x) => x.by === 'часы суток')!;
    expect(h.p!).toBeLessThan(0.01);
    expect(h.effect!).toBeLessThan(1.25);
    expect(h.heterogeneous).toBe(false);
  }, 120_000);

  it('ожидание — по экспозиции окна: 1,5 суток ровного потока (часы 0–12 в окне дважды, 12–24 — раз) — однородно', () => {
    // without exposure hours 0–12 would look twice as "dense" (χ² and a ×2 difference) — false heterogeneity
    const f = parsed({ ...flat, source: { lambda: 20, cv: 1 } }, 36);
    const h = arrivalTests(f.records, clockOf(f)).find((x) => x.by === 'часы суток')!;
    expect(h.heterogeneous, JSON.stringify(h.rates)).toBe(false);
  });

  it('окно < 2 недель — дни недели пропущены с причиной; типа нет — «типы по часам» пропущены', () => {
    const p = parsed(flat, 24 * 5);
    const t = arrivalTests(p.records, clockOf(p));
    expect(t.find((x) => x.by === 'дни недели')!.skipped).toMatch(/нужно ≥ 2/);
    expect(t.find((x) => x.by === 'типы по часам')!.skipped).toMatch(/нет типа заявки/);
  });

  it('ревью слияния U1 (L2): редкий тип (4 заявки ночью) — ожидание в ячейках < 5: «мало данных», вердикта нет', () => {
    // an even engine flow for 14 days; everyone has type "a", four night jobs (1–5 h) are "rare"
    const p = parsed(flat, 24 * 14);
    const ck = clockOf(p);
    let k = 0;
    const night = (t: number): boolean => { const h = ((t - p.records[0]!.arrival) / 3600 + 0) % 24; return h >= 1 && h < 5; };
    const recs = p.records.map((r) => ({ ...r, cls: night(r.arrival) && k++ < 4 ? 'rare' : 'a' }));
    expect(recs.filter((r) => r.cls === 'rare')).toHaveLength(4);
    const ty = arrivalTests(recs, ck).find((x) => x.by === 'типы по часам')!;
    expect(ty.heterogeneous).toBeUndefined();
    expect(ty.skipped).toMatch(/^мало данных: ожидание в ячейках «тип × блок суток» < 5/);
    expect(arrivalLine(ty, false)).toBeUndefined();
  });

  it('ревью слияния U1 (L2): два редких типа — вместе в «прочие» (3 строки × 5 блоков, df 8), вердикт по ровному потоку — однородно', () => {
    const p = parsed(flat, 24 * 14);
    const recs = p.records.map((r, i) => ({ ...r, cls: i % 40 === 0 ? 'r1' : i % 40 === 20 ? 'r2' : i % 2 === 0 ? 'a' : 'b' }));
    const ty = arrivalTests(recs, clockOf(p)).find((x) => x.by === 'типы по часам')!;
    expect(ty.skipped, JSON.stringify(ty)).toBeUndefined();
    expect(ty.df).toBe(8);
    expect(ty.heterogeneous).toBe(false);
    // one rare type (~17 jobs): day blocks are merged in pairs, the last one (18–24) goes as a tail to its neighbour; an even flow — p is not small
    const one = p.records.map((r, i) => ({ ...r, cls: i % 40 === 0 ? 'r1' : i % 2 === 0 ? 'a' : 'b' }));
    const t1 = arrivalTests(one, clockOf(p)).find((x) => x.by === 'типы по часам')!;
    expect(t1.df).toBe(2);
    expect(t1.p!).toBeGreaterThan(HET_ALPHA_SAFE);
  });

  it('ревью слияния U1 (L2): тип только ночью — неоднородно по типам, разница конечна (пустые ячейки не дают ∞)', () => {
    const p = parsed(flat, 24 * 14);
    const recs = p.records.map((r, i) => ({ ...r, cls: (r.arrival / 3600) % 24 < 6 && i % 2 === 0 ? 'night' : 'a' }));
    const ty = arrivalTests(recs, clockOf(p)).find((x) => x.by === 'типы по часам')!;
    expect(ty.heterogeneous).toBe(true);
    expect(Number.isFinite(ty.effect!)).toBe(true);
    expect(ty.effect!).toBeGreaterThan(5);
  });

  it('ревью слияния U1 (L2): после объединения — одна ячейка или одна строка типов: «мало данных», не χ² с df 0', () => {
    const p = parsed(flat, 24);
    const seven = p.records.slice(0, 7);
    const h = arrivalTests(seven, clockOf(p)).find((x) => x.by === 'часы суток')!;
    expect(h.skipped).toMatch(/^мало данных: заявок 7 /);
    const twenty = p.records.slice(0, 20).map((r, i) => ({ ...r, cls: i % 2 === 0 ? 'a' : 'b' }));
    const ty = arrivalTests(twenty, clockOf(p)).find((x) => x.by === 'типы по часам')!;
    expect(ty.skipped, JSON.stringify(ty)).toMatch(/^мало данных/);
  });

  it('ревью слияния U1 (L2): ночью приходов нет вовсе — неоднородно, а разница конечна (пустая ячейка не даёт ∞)', () => {
    const dayOnly: SandboxNet = { ...flat, source: { lambda: 2, cv: 1, profile: day([[8, 0], [18, 4], [24, 0]]) } };
    const p = parsed(dayOnly, 24 * 14);
    const h = arrivalTests(p.records, clockOf(p)).find((x) => x.by === 'часы суток')!;
    expect(h.heterogeneous).toBe(true);
    expect(Number.isFinite(h.effect!)).toBe(true);
    expect(h.effect!).toBeGreaterThan(10);
  });

  it('ревью слияния U1 (L2): редкий поток (ожидание ~1,5 в час) — соседние часы объединены до ожидания ≥ 5, df меньше 23', () => {
    const f = parsed({ ...flat, source: { lambda: 0.5, cv: 1 } }, 72);
    const h = arrivalTests(f.records, clockOf(f)).find((x) => x.by === 'часы суток')!;
    expect(h.skipped, JSON.stringify(h)).toBeUndefined();
    expect(h.df!).toBeGreaterThan(0);
    expect(h.df!).toBeLessThan(23);
    expect(h.heterogeneous).toBe(false);
    // and with very few jobs — "too little data", not a verdict
    const g = parsed({ ...flat, source: { lambda: 0.2, cv: 1 } }, 24);
    const hg = arrivalTests(g.records, clockOf(g)).find((x) => x.by === 'часы суток')!;
    expect(hg.skipped).toMatch(/^мало данных: заявок \d+/);
  });

  it('ревью слияния U1 (H1): окно экспозиции кончается последним ПРИХОДОМ — долгий хвост последней заявки не делает ровный поток «неоднородным по дням»', () => {
    // an even Poisson flow for 15 days; the last job's work lasts another 24 h (a long job is ordinary).
    // A window up to its END would add a day of exposure without a single arrival — χ² by day of week "found" a dip.
    let bad = 0;
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const p = parsed(flat, 24 * 15, seed);
      const last = p.records.reduce((a, r) => (r.arrival > a.arrival ? r : a));
      const recs = p.records.map((r) => (r === last ? { ...r, end: (r.end ?? r.arrival) + 24 * 3600 } : r));
      const d = arrivalTests(recs, clockOf(p)).find((x) => x.by === 'дни недели')!;
      expect(d.skipped).toBeUndefined();
      if (d.heterogeneous === true) bad++;
    }
    expect(bad).toBe(0);
  });
  it('ревью интеграции U1 (H1, многошаговый журнал): поздний ВТОРОЙ шаг последней заявки не растягивает окно', () => {
    // A→B, an even flow for 15 days; step B of the last job starts 30 h later. A window by arrival at ANY step
    // gave het=true (p≈2e-3); a window by job arrival does not.
    const H = 3600;
    let bad = 0;
    for (const seed0 of [7, 11, 13, 17, 19, 23]) {
      let seed = seed0;
      const rnd = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const recs: LogRecord[] = [];
      let t = 0; let k = 0;
      while (t < 15 * 24 * H) {
        t += (-Math.log(rnd()) * H) / 2;
        const id = `c${k++}`;
        recs.push({ id, node: 'A', arrival: t, start: t, end: t + 0.2 * H } as LogRecord);
        recs.push({ id, node: 'B', arrival: t + 0.2 * H, start: t + 0.2 * H, end: t + 0.3 * H } as LogRecord);
      }
      const lastId = recs[recs.length - 1]!.id;
      const tail = recs.map((r) => (r.id === lastId && r.node === 'B' ? { ...r, arrival: r.arrival + 30 * H, start: r.arrival + 30 * H, end: r.arrival + 30.1 * H } : r));
      const d = arrivalTests(tail, { unitSec: 3600, iso: false, originSec: 0, tzOffsetH: 0 } as unknown as WeekClock).find((x) => x.by === 'дни недели')!;
      expect(d.skipped).toBeUndefined();
      if (d.heterogeneous === true) bad++;
    }
    expect(bad).toBe(0);
  });
});

/** an even flow: p below 0.001 on a single run would be a false alarm (probability 0.1%) */
const HET_ALPHA_SAFE = 0.001;

describe('Б-507: точки эмпирической формы в подборе', () => {
  it('сетка квантилей журнала: 0 → минимум, 1 → максимум, 0,5 → медиана; при n ≥ 1000 — 0,995 и 0,999', () => {
    const xs = Array.from({ length: 200 }, (_, i) => (i + 1) / 10);
    const r = empiricalPoints(xs);
    if ('refused' in r) throw new Error(r.refused);
    expect(r.points[0]).toEqual([0, 0.1]);
    expect(r.points[r.points.length - 1]).toEqual([1, 20]);
    expect(r.points.find(([q]) => q === 0.5)![1]).toBeCloseTo(10.05, 6);
    expect(r.points.some(([q]) => q === 0.999)).toBe(false);
    const big = empiricalPoints(Array.from({ length: 1000 }, (_, i) => i));
    expect('points' in big && big.points.some(([q]) => q === 0.995) && big.points.some(([q]) => q === 0.999)).toBe(true);
  });

  it('отказы с причиной: мало наблюдений, константа, отрицательное', () => {
    expect(empiricalPoints(Array.from({ length: EMP_MIN_N - 1 }, (_, i) => i + 1))).toMatchObject({ refused: expect.stringMatching(/нужно ≥ 50/) });
    expect(empiricalPoints(Array.from({ length: 60 }, () => 2))).toMatchObject({ refused: expect.stringMatching(/константа/) });
    expect(empiricalPoints([-1, ...Array.from({ length: 60 }, () => 2)])).toMatchObject({ refused: expect.stringMatching(/отрицательное/) });
  });

  it('подбор по шагам кладёт точки и их среднее/cv; среднее точек ≈ среднему журнала (±3%)', () => {
    const net: SandboxNet = { source: { lambda: 1, cv: 1 }, stations: [{ id: 'S', serviceMean: 0.6, serviceCv: 1.5, servers: 4, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const p = parsed(net, 1500);
    const row = stepFits(p.records, 3600, clockOf(p)).rows[0]!;
    const q = row.quantiles!;
    if ('refused' in q) throw new Error(q.refused);
    expect(q.mean).toBeCloseTo(quantilePointsMoments(q.points).mean, 12);
    const xs = p.records.filter((r) => r.start !== undefined && r.end !== undefined).map((r) => (r.end! - r.start!) / 3600);
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(Math.abs(q.mean / m - 1)).toBeLessThan(0.03);
    // lognormal cv 1.5 — a heavy tail: the quantile hint appears only if the shape does not hold the tail
    const rep = fitShapes(xs);
    expect(rep.notes.some((n) => /--shape quantiles/.test(n))).toBe(rep.tail.underestimates || !rep.best.fits);
  });
});
