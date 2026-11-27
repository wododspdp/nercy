/**
 * Ф51-Б5 — замки на разбор ряда для экрана.
 *
 * Главная сцена: НЕСТАЦИОНАРНЫЙ поток, где средняя загрузка спокойная, а
 * система половину суток стоит в перегрузе. Если бы средних хватало, весь блок
 * был бы не нужен, — значит замок обязан показать, где именно она врёт, ЧИСЛОМ.
 *
 * ⚠ Антициркулярность: доля времени в перегрузе сверяется с ПРЯМЫМ пересчётом
 * по ряду (другой маршрут, руками по точкам), автокорреляция — с поведением на
 * известных процессах (это закрыто в ядре), разрезы — с агрегатами прогона.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from '@ops/core';
import { analyzeSeries, misleadingFirst, resolutionNote, OVERLOAD_THRESHOLD } from './series-analysis.js';

/**
 * Сцена «прилив»: λ(t) = 0.72 + 0.62·sin(2πt/1440) при τ=1, c=1.
 * Средняя загрузка ≈ 0.72 («запас есть»), на гребне λ = 1.34 — очередь не
 * рассасывается. Ровно та ситуация, где среднее — самая вредная метрика.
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

/** Стационарная сцена той же средней загрузки — контроль «а не всегда ли так». */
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
    // ЗАМЕР (seed 20260805, окно 28 800, бакет 60): средняя 0.71, выше 0.9 — 39.4% окна
    expect(a!.overload.share).toBeGreaterThan(0.25);
    expect(a!.meanMisleads).toBe(true);
    expect(a!.summary).toMatch(/средняя обманывает/);
  });

  it('на стационарной сцене той же средней вердикт ДРУГОЙ (замок не всегда красный)', () => {
    const [f] = analyzeSeries(flat, SERVERS);
    expect(f!.meanUtilization).toBeCloseTo(a!.meanUtilization, 1);
    // при том же среднем стационарная сцена сидит в перегрузе в разы меньше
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
    expect(o.episodes.length).toBeGreaterThan(5); // 20 приливов за окно
    expect(o.longest!.duration).toBeGreaterThan(o.bucket);
    expect(o.deepest!.depth).toBeGreaterThan(0.95);
    expect(o.heaviest!.excessArea).toBeGreaterThan(0);
    // самый длинный эпизод короче окна: перегруз ПРИХОДИТ И УХОДИТ
    expect(o.longest!.duration).toBeLessThan(o.total);
  });

  it('ГЛУБИНА живёт в очереди, а не в занятости: у ρ она всегда упирается в 1.00', () => {
    /**
     * ЗАМЕР, из-за которого метрика раздвоена. `(busy+blocked)/c ≤ 1` по
     * построению, поэтому «глубина пика занятости» равна 1.000 и на сцене с
     * очередью 12.9, и на сцене с очередью 222.8 — как мера «насколько плохо»
     * она пустая. Различает их только очередь.
     */
    const f = analyzeSeries(flat, SERVERS)[0]!;
    expect(a!.overload.deepest!.depth).toBeCloseTo(1, 3);
    expect(f.overload.deepest!.depth).toBeCloseTo(1, 3);
    expect(a!.peakQueue / f.peakQueue).toBeGreaterThan(10); // 222.8 против 12.9
  });

  it('пики ОЧЕРЕДИ различают сцены, которые по средней занятости неразличимы', () => {
    const f = analyzeSeries(flat, SERVERS)[0]!;
    // средняя занятость одинаковая до второго знака
    expect(Math.abs(a!.meanUtilization - f.meanUtilization)).toBeLessThan(0.01);
    // ЗАМЕР: очередь 41.00 против 1.89 — в 21.7 раза
    expect(a!.meanQueue / f.meanQueue).toBeGreaterThan(15);
    // накопленный сверх нормы долг худшего наплыва: 98 985 против 1 271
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
    // крупный бакет усредняет пик и показывает меньше перегруза — не баг, а разрешение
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
    expect(vip.queueShare).toBeLessThan(0.15); // ЗАМЕР: ~0.06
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
