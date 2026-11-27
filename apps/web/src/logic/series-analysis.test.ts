/**
 * Locks for the series breakdown shown on screen.
 *
 * The main scene: a NON-STATIONARY flow where mean utilization is calm while
 * the system spends half the day overloaded. If means were enough, none of this
 * would be needed — so the lock must show exactly where the mean lies, AS A NUMBER.
 *
 * ⚠ Anti-circularity: the share of time in overload is compared with a DIRECT recount
 * over the series (another route, by hand over the points), autocorrelation — with behaviour on
 * known processes (covered in the core), slices — with the run aggregates.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from '@ops/core';
import { analyzeSeries, misleadingFirst, resolutionNote, OVERLOAD_THRESHOLD } from './series-analysis.js';

/**
 * The "tide" scene: λ(t) = 0.72 + 0.62·sin(2πt/1440) at τ=1, c=1.
 * Mean utilization ≈ 0.72 ("there is spare capacity"), at the crest λ = 1.34 — the queue does not
 * drain. Exactly the situation where the mean is the most harmful metric.
 */
function tideNet(): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'nspp', profile: { kind: 'sinusoid', period: 1_440, base: 0.72, amp: 0.62 } },
        route: 'A',
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

/** A stationary scene with the same mean utilization — the control for "isn't it always like this". */
function flatNet(): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.72 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const RUN = { seed: 20260805, warmup: 1_440, horizon: 1_440 * 21, telemetry: { bucket: 60 } };
const tide = simulate(tideNet(), RUN);
const flat = simulate(flatNet(), RUN);
const SERVERS = { A: 1 };

describe('Ф51-Б5: доля времени в перегрузе — то, чего в средней нет', () => {
  const [a] = analyzeSeries(tide, SERVERS);

  it('средняя спокойная, а перегруза — заметная доля окна (ЧИСЛА)', () => {
    expect(a!.meanUtilization).toBeLessThan(OVERLOAD_THRESHOLD);
    expect(a!.meanUtilization).toBeGreaterThan(0.6);
    // MEASURED (seed 20260805, window 28 800, bucket 60): mean 0.71, above 0.9 — 39.4% of the window
    expect(a!.overload.share).toBeGreaterThan(0.25);
    expect(a!.meanMisleads).toBe(true);
    expect(a!.summary).toMatch(/средняя обманывает/);
  });

  it('на стационарной сцене той же средней вердикт ДРУГОЙ (замок не всегда красный)', () => {
    const [f] = analyzeSeries(flat, SERVERS);
    expect(f!.meanUtilization).toBeCloseTo(a!.meanUtilization, 1);
    // at the same mean the stationary scene is overloaded several times less
    expect(f!.overload.share).toBeLessThan(a!.overload.share / 3);
  });

  it('доля сходится с ПРЯМЫМ пересчётом по точкам ряда (другой маршрут)', () => {
    let above = 0;
    let total = 0;
    for (const p of tide.series!) {
      if (p.node !== 'A') continue;
      total += p.dt;
      if ((p.busy + p.blocked) / 1 > OVERLOAD_THRESHOLD) above += p.dt;
    }
    expect(a!.overload.share).toBeCloseTo(above / total, 12);
  });

  it('пики названы длительностью И глубиной, а эпизоды не склеены в один', () => {
    const o = a!.overload;
    expect(o.episodes.length).toBeGreaterThan(5); // 20 tides per window
    expect(o.longest!.duration).toBeGreaterThan(o.bucket);
    expect(o.deepest!.depth).toBeGreaterThan(0.95);
    expect(o.heaviest!.excessArea).toBeGreaterThan(0);
    // the longest episode is shorter than the window: overload COMES AND GOES
    expect(o.longest!.duration).toBeLessThan(o.total);
  });

  it('ГЛУБИНА живёт в очереди, а не в занятости: у ρ она всегда упирается в 1.00', () => {
    /**
     * THE MEASUREMENT that made the metric split in two. `(busy+blocked)/c ≤ 1` by
     * construction, so "the depth of the occupancy peak" equals 1.000 both on a scene with
     * a queue of 12.9 and on a scene with a queue of 222.8 — as a measure of "how bad"
     * it is empty. Only the queue tells them apart.
     */
    const f = analyzeSeries(flat, SERVERS)[0]!;
    expect(a!.overload.deepest!.depth).toBeCloseTo(1, 3);
    expect(f.overload.deepest!.depth).toBeCloseTo(1, 3);
    expect(a!.peakQueue / f.peakQueue).toBeGreaterThan(10); // 222.8 against 12.9
  });

  it('пики ОЧЕРЕДИ различают сцены, которые по средней занятости неразличимы', () => {
    const f = analyzeSeries(flat, SERVERS)[0]!;
    // mean occupancy is the same to the second digit
    expect(Math.abs(a!.meanUtilization - f.meanUtilization)).toBeLessThan(0.01);
    // MEASURED: queue 41.00 against 1.89 — 21.7 times
    expect(a!.meanQueue / f.meanQueue).toBeGreaterThan(15);
    // the accumulated above-norm debt of the worst surge: 98 985 against 1 271
    expect(a!.queueSpikes.heaviest!.excessArea / f.queueSpikes.heaviest!.excessArea).toBeGreaterThan(20);
    expect(a!.queueSpikes.heaviest!.duration).toBeGreaterThan(f.queueSpikes.heaviest!.duration);
    expect(a!.summary).toMatch(/заявко-единиц сверх нормы/);
  });

  it('порог пиков очереди — её СОБСТВЕННОЕ среднее (иначе «пик» не определён)', () => {
    expect(a!.queueSpikes.threshold).toBeCloseTo(a!.meanQueue, 12);
    expect(a!.queueSpikes.deepest!.depth).toBeCloseTo(a!.peakQueue, 12);
    expect(a!.peakToMean).toBeCloseTo(a!.peakQueue / a!.meanQueue, 12);
  });

  it('доля ЗАВИСИТ ОТ РАЗРЕШЕНИЯ, и это сказано вслух', () => {
    const coarse = analyzeSeries(simulate(tideNet(), { ...RUN, telemetry: { bucket: 720 } }), SERVERS)[0]!;
    // a coarse bucket averages the peak and shows less overload — not a bug but resolution
    expect(coarse.overload.share).toBeLessThan(a!.overload.share);
    expect(coarse.bucket).toBe(720);
    expect(resolutionNote(60)).toMatch(/усредняется/);
  });
});

describe('Ф51-Б5: автокорреляция объясняет, ПОЧЕМУ средних мало', () => {
  const [a] = analyzeSeries(tide, SERVERS);

  it('очередь помнит себя: r₁ далеко за полосой шума', () => {
    const acf = a!.queueAcf;
    expect(acf.n).toBeGreaterThan(400);
    expect(acf.r1).toBeGreaterThan(acf.noise * 5);
    expect(acf.r1).toBeGreaterThan(0.5);
  });

  it('эффективное n В РАЗЫ меньше числа бакетов, интервал шире наивного', () => {
    const acf = a!.queueAcf;
    expect(acf.effectiveN).toBeLessThan(acf.n / 3);
    expect(acf.ciWidening).toBeGreaterThan(1.7);
    expect(a!.summary).toMatch(/независимых/);
  });

  it('память конечна и измерена в бакетах', () => {
    const acf = a!.queueAcf;
    expect(acf.memoryLag === null || acf.memoryLag > 1).toBe(true);
  });
});

describe('Ф51-Б5: разрезы на экране сходятся с агрегатами прогона', () => {
  function classesNet(): NetworkCfg {
    return {
      nodes: [
        {
          id: 'SRC', kind: 'source', route: 'A',
          interarrival: { kind: 'exponential', mean: 1 / 1.2 },
          classes: [
            { id: 'VIP', share: 0.3, priority: 0, service: { kind: 'exponential', mean: 0.6 } },
            { id: 'MASS', share: 0.7, priority: 1, service: { kind: 'exponential', mean: 1.2 } },
          ],
        },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
  }
  const r: RunResult = simulate(classesNet(), { seed: 777, warmup: 2_000, horizon: 100_000, telemetry: { bucket: 100, byClass: true } });
  const [a] = analyzeSeries(r, { A: 2 });

  it('классы подписаны своими именами и приоритетами', () => {
    expect(a!.byClass!.map((c) => c.id)).toEqual(['VIP', 'MASS']);
    expect(a!.byClass!.map((c) => c.priority)).toEqual([0, 1]);
  });

  it('Σ средних очередей по классам = общей средней очереди узла', () => {
    const s = a!.byClass!.reduce((x, c) => x + c.meanQueue, 0);
    expect(s).toBeCloseTo(a!.meanQueue, 9);
    expect(a!.byClass!.reduce((x, c) => x + c.queueShare, 0)).toBeCloseTo(1, 9);
  });

  it('приходы разреза = приходам прогона, доли = объявленным 0.3/0.7', () => {
    const arr = a!.byClass!.reduce((x, c) => x + c.arrivals, 0);
    expect(arr).toBe(r.arrivals);
    expect(a!.byClass![0]!.arrivalShare).toBeCloseTo(0.3, 2);
  });

  it('ПРИОРИТЕТ ВИДЕН: VIP — треть потока, но малая доля очереди', () => {
    const vip = a!.byClass![0]!;
    const mass = a!.byClass![1]!;
    expect(vip.arrivalShare).toBeGreaterThan(0.25);
    expect(vip.queueShare).toBeLessThan(0.15); // MEASURED: ~0.06
    expect(mass.peakQueue).toBeGreaterThan(vip.peakQueue * 2);
  });

  it('без разреза поля просто нет (а не пустой массив, читаемый как «классов нет»)', () => {
    const plain = simulate(classesNet(), { seed: 777, warmup: 2_000, horizon: 20_000, telemetry: { bucket: 100 } });
    expect(analyzeSeries(plain, { A: 2 })[0]!.byClass).toBeUndefined();
  });
});

describe('Ф51-Б5: разрез по людям на экране', () => {
  function poolNet(): NetworkCfg {
    return {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'Аня', skills: { A: 1 } }, { id: 'Борис', skills: { A: 1.4 } }],
    };
  }
  const r = simulate(poolNet(), { seed: 4242, warmup: 1_000, horizon: 60_000, telemetry: { bucket: 100, byResource: true } });
  const [a] = analyzeSeries(r, { A: 2 });

  it('люди подписаны именами, а не индексами', () => {
    expect(a!.byResource!.map((x) => x.id)).toEqual(['Аня', 'Борис']);
  });

  it('средняя занятость человека из ряда = utilization из агрегатов (9 знаков)', () => {
    for (let i = 0; i < 2; i++) {
      expect(a!.byResource![i]!.meanBusy).toBeCloseTo(r.resources![i]!.utilization, 9);
    }
  });

  it('доли работы складываются в единицу и перекос виден', () => {
    const w = a!.byResource!.map((x) => x.workShare);
    expect(w[0]! + w[1]!).toBeCloseTo(1, 9);
    expect(Math.abs(w[0]! - w[1]!)).toBeGreaterThan(0.05);
  });
});

describe('Ф51-Б5: порядок вывода и вырожденные входы', () => {
  it('вперёд идут узлы, где среднее обманывает', () => {
    const rows = misleadingFirst([
      ...analyzeSeries(flat, SERVERS),
      ...analyzeSeries(tide, SERVERS),
    ]);
    expect(rows[0]!.meanMisleads).toBe(true);
  });

  it('прогон без телеметрии — пустой разбор, а не исключение', () => {
    expect(analyzeSeries(simulate(flatNet(), { seed: 1, warmup: 0, horizon: 500 }), SERVERS)).toEqual([]);
  });

  it('неизвестное число приборов — ГРОМКАЯ ошибка (тихая единица врала бы про ρ)', () => {
    expect(() => analyzeSeries(tide, {})).toThrow(/не задано число приборов/);
  });
});
