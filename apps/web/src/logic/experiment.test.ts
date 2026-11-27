/**
 * Ф51-Б6 — замки на журнал экспериментов и план прогонов.
 *
 * ── Чему здесь нельзя верить и почему ────────────────────────────────────────
 *
 * 🔴 АНТИ-ЦИРКУЛЯРНОСТЬ. Журнал стоит на хэше; проверять хэш хэшем — тавтология,
 * которая пропустит ровно тот дефект, ради которого замок пишется. Поэтому
 * покрытие хэша проверяется ЧЕРЕЗ ЗАМЕР: сначала движком доказывается, что
 * мутация МЕНЯЕТ ЧИСЛА, и только потом требуется, чтобы менялся ключ. Мутация,
 * не меняющая чисел (`source`, `exportedAt`), обязана ключ НЕ менять.
 *
 * 🔴 Поверхность отклика проверяется не сама против себя, а против ПРЯМОГО
 * ПРОГОНА движка (узлы — побитово) и против ВНЕШНЕЙ ТЕОРЕМЫ: отклик очереди
 * ВЫПУКЛ по загрузке (W ~ 1/(1−ρ)), значит хорда над интервалом идёт ВЫШЕ
 * кривой (интерполяция завышает), а продолженная за интервал секущая — НИЖЕ
 * (экстраполяция занижает). Обе стороны меряются числом на НЕСКОЛЬКИХ СИДАХ:
 * в этом проекте DoD уже оказывался артефактом одного сида.
 *
 * 🔴 Стратификация латинского гиперкуба проверяется ИЗ ЗНАЧЕНИЙ ТОЧЕК, а не из
 * того, какой слой записал генератор: сверка генератора с самим собой пропустит
 * генератор, который пишет один слой, а кладёт точку в другой.
 */
import { describe, it, expect } from 'vitest';
import { replicate, simulate, hashNetwork, ENGINE_VERSION } from '@ops/core';
import { mm1 } from '@ops/analytic';
import {
  toNetworkCfg, validateSandbox, SANDBOX_EVENT_BUDGET, SANDBOX_SINK, SANDBOX_SRC,
  type SandboxNet,
} from './sandbox.js';
import { hashRun, type RunExportMeta } from './export-run.js';
import {
  experimentKey, experimentKeyString, makeRecord, metricsOf, ExperimentJournal, staleRecords,
  setParam, netAtPoint, factorLevels,
  planGrid, planLhs, planCostText, planId, runPlan,
  lhsStratification, stratumOf,
  probeSurface, surfaceCaption, surfaceDenominatorNote, smallMultiples, journalRows,
  pctStrictlyBelow100, convexScene,
  completionShareOf, flowRatioOf, lostOf, unaccountedOf, isBackloggedOf, smallMultipleBins, binOf,
  FLOW_BALANCE_TOLERANCE,
  EXPERIMENT_EVENT_BUDGET, EXPERIMENT_MAX_POINTS, EXPERIMENT_MAX_FACTORS,
  type ExpFactor, type ExpPlanCfg, type ExperimentRecord,
} from './experiment.js';

/* ═══════════ сцены и помощники ═══════════ */

const scene = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 20, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.6, serviceCv: 0.8, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});

const META: RunExportMeta = { seed: 42, replications: 3, warmup: 500, horizon: 4000 };

const runReps = (net: SandboxNet, m: RunExportMeta): ReturnType<typeof replicate> =>
  replicate(toNetworkCfg(net), {
    seed: m.seed, R: m.replications, warmup: m.warmup, horizon: m.horizon,
    ...(m.maxVisits !== undefined ? { maxVisits: m.maxVisits } : {}),
  });

const keyOf = (net: SandboxNet, m: RunExportMeta): string => experimentKeyString(experimentKey(net, m));

/* ═══════════ 1. ключ журнала: покрытие доказано ЗАМЕРОМ ═══════════ */

describe('Ф51-Б6 ключ журнала покрывает всё, что меняет числа', () => {
  /**
   * Не «ключ поменялся, потому что поле поменялось» (это про JSON.stringify, а
   * не про физику), а «поле МЕНЯЕТ ЧИСЛА — значит обязано менять ключ».
   */
  const numberChangingMutations: Array<{
    name: string;
    net?: (n: SandboxNet) => SandboxNet;
    meta?: (m: RunExportMeta) => RunExportMeta;
    /** чем ЗАМЕРЕНО, что числа другие */
    measure: (net: SandboxNet, m: RunExportMeta) => number;
  }> = [
    {
      name: 'seed',
      meta: (m) => ({ ...m, seed: m.seed + 1 }),
      measure: (net, m) => runReps(net, m)[0]!.leadMean,
    },
    {
      name: 'horizon',
      meta: (m) => ({ ...m, horizon: m.horizon * 2 }),
      measure: (net, m) => runReps(net, m)[0]!.departures,
    },
    {
      name: 'warmup',
      meta: (m) => ({ ...m, warmup: m.warmup + 300 }),
      measure: (net, m) => runReps(net, m)[0]!.departures,
    },
    {
      name: 'replications',
      meta: (m) => ({ ...m, replications: m.replications + 1 }),
      measure: (net, m) => runReps(net, m).length,
    },
    {
      name: 'maxVisits',
      meta: (m) => ({ ...m, maxVisits: 1 }),
      measure: (net, m) => runReps(net, m)[0]!.departures,
    },
    {
      name: 'τ станции на 1e-6',
      net: (n) => ({
        ...n,
        stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, serviceMean: s.serviceMean + 1e-6 } : s)),
      }),
      measure: (net, m) => runReps(net, m)[0]!.leadMean,
    },
    {
      name: 'приборы станции',
      net: (n) => ({ ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, servers: 2 } : s)) }),
      measure: (net, m) => runReps(net, m)[0]!.leadMean,
    },
    {
      name: 'буфер станции',
      net: (n) => ({ ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, inputCap: 2 } : s)) }),
      measure: (net, m) => runReps(net, m)[0]!.leadMean,
    },
  ];

  for (const mut of numberChangingMutations) {
    it(`«${mut.name}» меняет ЧИСЛА (замер) ⇒ обязан менять ключ`, () => {
      const net0 = scene();
      const net1 = mut.net ? mut.net(net0) : net0;
      const meta1 = mut.meta ? mut.meta(META) : META;
      const y0 = mut.measure(net0, META);
      const y1 = mut.measure(net1, meta1);
      // ШАГ 1 — ЗАМЕР: числа действительно разные (иначе замок ничего не стережёт)
      expect(y1, `${mut.name}: мутация не сдвинула числа — сцена вырождена`).not.toBe(y0);
      // ШАГ 2 — ключ обязан это различать
      expect(keyOf(net1, meta1)).not.toBe(keyOf(net0, META));
    });
  }

  it('telemetryBucket меняет ВЫГРУЗКУ (замер по длине ряда) ⇒ меняет ключ', () => {
    const net = scene();
    const cfg = toNetworkCfg(net);
    const a = simulate(cfg, { seed: 42, warmup: 500, horizon: 4000, telemetry: { bucket: 100 } });
    const b = simulate(cfg, { seed: 42, warmup: 500, horizon: 4000, telemetry: { bucket: 50 } });
    expect((a.series ?? []).length).not.toBe((b.series ?? []).length);
    expect(keyOf(net, { ...META, telemetryBucket: 50 }))
      .not.toBe(keyOf(net, { ...META, telemetryBucket: 100 }));
  });

  it('distribution меняет ВЫГРУЗКУ (замер по числу корзин) ⇒ меняет ключ', () => {
    const net = scene();
    const cfg = toNetworkCfg(net);
    const a = simulate(cfg, { seed: 42, warmup: 500, horizon: 4000, distribution: { bins: 8 } });
    const b = simulate(cfg, { seed: 42, warmup: 500, horizon: 4000, distribution: { bins: 40 } });
    expect(a.leadDist!.hist.counts.length).not.toBe(b.leadDist!.hist.counts.length);
    expect(keyOf(net, { ...META, distribution: { bins: 40 } }))
      .not.toBe(keyOf(net, { ...META, distribution: { bins: 8 } }));
  });

  it('«вывеска» (source, exportedAt) чисел НЕ меняет ⇒ ключ тот же', () => {
    const net = scene();
    const base = keyOf(net, META);
    expect(keyOf(net, { ...META, source: 'план X' })).toBe(base);
    expect(keyOf(net, { ...META, exportedAt: '2026-08-05T00:00:00Z' })).toBe(base);
  });

  /**
   * 🔴 ГЛАВНАЯ НАХОДКА БЛОКА. `runHash` не покрывает версию движка — она лежит в
   * выгрузке ОТДЕЛЬНЫМ полем. Для шапки этого хватает (человек видит обе
   * строки), а для ключа журнала нет: журнал ищет по ключу и МОЛЧА отдаёт
   * найденное, то есть выдал бы числа прошлой физики за сегодняшние.
   */
  it('версия движка входит в КЛЮЧ, хотя в runHash её нет', () => {
    const net = scene();
    const rh = hashRun(toNetworkCfg(net), META);
    const nh = hashNetwork(toNetworkCfg(net));
    // ключ, который строит модуль, действительно стоит на ЭТОМ runHash
    expect(experimentKey(net, META).runHash).toBe(rh);
    const k1 = experimentKeyString({ engineVersion: ENGINE_VERSION, netHash: nh, runHash: rh });
    const k2 = experimentKeyString({ engineVersion: '9.9.9', netHash: nh, runHash: rh });
    // runHash ОДИН И ТОТ ЖЕ — то есть без версии ключи слились бы
    expect(k1).toContain(rh);
    expect(k2).toContain(rh);
    expect(k1).not.toBe(k2);
  });

  it('строки чужого движка помечены как несравнимые, а не смешаны в таблицу', () => {
    const net = scene();
    const reps = runReps(net, META);
    const cur = makeRecord({ net, meta: META, reps, ts: 1 });
    const old: ExperimentRecord = { ...cur, key: `0.9.0|${cur.runHash}`, engineVersion: '0.9.0' };
    expect(staleRecords([cur, old]).map((r) => r.engineVersion)).toEqual(['0.9.0']);
    const rows = journalRows([cur, old], 'leadMean');
    expect(rows.map((r) => r.stale)).toEqual([false, true]);
  });
});

/* ═══════════ 2. журнал НЕ путает близкие прогоны ═══════════ */

describe('Ф51-Б6 журнал не подменяет результат соседним', () => {
  /**
   * Тот самый свип, на котором ловилась коллизия FNV-32: шаг 1e-6. Если бы ключ
   * не различал соседей, журнал молча выдавал бы чужой результат за свой — и
   * это была бы САМАЯ дорогая ошибка блока, потому что она бесшумна.
   */
  it('свип τ с шагом 1e-6 на 500 сетях: 500 разных ключей и 500 своих результатов', () => {
    const N = 500;
    const j = new ExperimentJournal();
    const nets: SandboxNet[] = [];
    const keys = new Set<string>();
    for (let i = 0; i < N; i++) {
      const net: SandboxNet = {
        source: { lambda: 0.5, cv: 1 },
        stations: [{ id: 'S1', serviceMean: 1 + i * 1e-6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      };
      nets.push(net);
      const ek = experimentKey(net, META);
      const k = experimentKeyString(ek);
      keys.add(k);
      // метрику подставляем МЕТКОЙ (i), чтобы «свой/чужой» читался однозначно:
      // прогонять 500 сетей движком незачем — стережём именно КЛЮЧ
      j.put({
        key: k,
        engineVersion: ek.engineVersion,
        netHash: ek.netHash,
        runHash: ek.runHash,
        ts: i,
        meta: META,
        metrics: {
          leadMean: i, leadP95: i, throughput: i, Lsystem: i,
          completed: i, arrived: i, dropped: 0, abandoned: 0, dlq: 0, replications: 3,
        },
      });
    }
    expect(keys.size, 'коллизия ключа: журнал отдаст чужой результат за свой').toBe(N);
    expect(j.size).toBe(N);
    // и каждый lookup возвращает СВОЮ метку, а не соседскую
    for (let i = 0; i < N; i++) {
      expect(j.lookup(nets[i]!, META)!.metrics.leadMean).toBe(i);
    }
  });

  it('свип λ с шагом 1e-6 — то же самое по другой оси', () => {
    const keys = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const net: SandboxNet = {
        source: { lambda: 0.5 + i * 1e-6, cv: 1 },
        stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      };
      keys.add(keyOf(net, META));
    }
    expect(keys.size).toBe(500);
  });

  it('запись идемпотентна по ключу: повтор того же эксперимента не плодит строк', () => {
    const net = scene();
    const reps = runReps(net, META);
    const j = new ExperimentJournal();
    j.put(makeRecord({ net, meta: META, reps, ts: 1 }));
    j.put(makeRecord({ net, meta: META, reps, ts: 2 }));
    expect(j.size).toBe(1);
    expect(j.list()[0]!.ts).toBe(2);
  });

  it('lookup по НЕсчитанной сети возвращает undefined, а не ближайшую строку', () => {
    const net = scene();
    const j = new ExperimentJournal([makeRecord({ net, meta: META, reps: runReps(net, META), ts: 1 })]);
    const other: SandboxNet = {
      ...net,
      stations: net.stations.map((s) => (s.id === 'S1' ? { ...s, serviceMean: 1 + 1e-6 } : s)),
    };
    expect(j.lookup(other, META)).toBeUndefined();
    expect(j.lookup(net, { ...META, seed: 43 })).toBeUndefined();
  });

  it('byNet собирает прогоны ОДНОЙ сети с разными параметрами', () => {
    const net = scene();
    const j = new ExperimentJournal();
    for (const seed of [1, 2, 3]) {
      const m = { ...META, seed };
      j.put(makeRecord({ net, meta: m, reps: runReps(net, m), ts: seed }));
    }
    const nh = experimentKey(net, META).netHash;
    expect(j.byNet(nh)).toHaveLength(3);
    expect(new Set(j.byNet(nh).map((r) => r.runHash)).size).toBe(3);
  });
});

/* ═══════════ 3. знаменатель метрики назван ═══════════ */

describe('Ф51-Б6 метрика по выжившим: знаменатель в каждой строке', () => {
  it('без потерь доля дошедших ≈ 1, с потерями — заметно меньше, и это ЧИСЛО', () => {
    const clean = scene();
    const mClean = metricsOf(runReps(clean, META));
    expect(completionShareOf(mClean)).toBeGreaterThan(0.9);

    // терпение: часть заявок уходит из очереди, и leadMean считается по ОСТАВШИМСЯ
    const lossy: SandboxNet = {
      source: { lambda: 1.4, cv: 1, patienceMean: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const mLossy = metricsOf(runReps(lossy, META));
    expect(mLossy.abandoned).toBeGreaterThan(0);
    expect(completionShareOf(mLossy)).toBeLessThan(0.9);
    expect(mLossy.completed).toBeLessThan(mLossy.arrived);
  });
});

/* ═══════════ 3-бис. 🔴 «ДОШЛО 100.1 %» — ДОЛЯ БОЛЬШЕ ЕДИНИЦЫ ═══════════ */

/**
 * 🔴 НАЙДЕНО ЖИВЫМ ПРОГОНОМ В БРАУЗЕРЕ: колонка «дошло» печатала 100.1 % в
 * сетке и в ЛГК, прямо опровергая плашку над таблицей («в 4 из 9 точек доля
 * дошедших < 100 %»).
 *
 * КОРЕНЬ (воспроизведён здесь замером): `completed / arrived` делит УХОДЫ за
 * окно на ПРИХОДЫ за окно. Это разные когорты — заявка, вошедшая в прогреве и
 * вышедшая в окне, есть в числителе и её нет в знаменателе.
 *
 * ЗАМЕР M/M/1 (warmup 1000, horizon 8000), потерь НЕТ НИ ОДНОЙ:
 *
 * | λ   | R | seed | вошло | вышло | ушло/вошло |
 * |-----|---|------|-------|-------|------------|
 * | 0.9 | 1 | 7    |  6242 |  6256 | 100.2243 % |
 * | 0.8 | 1 | 1    |  5601 |  5610 | 100.1607 % |
 * | 0.5 | 5 | 42   | 17455 | 17448 |  99.9599 % |
 *
 * Величина врала В ОБЕ СТОРОНЫ: и «дошло больше, чем пришло», и «дошли не все»
 * там, где не потерялось ничего. Поэтому доля считается ОТ ПОТЕРЬ.
 */
describe('Ф51-Б6 🔴 доля дошедших больше 100 % — невозможна', () => {
  const mm1net = (lambda: number): SandboxNet => ({
    source: { lambda, cv: 1 },
    stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  });
  const meta = (R: number, seed: number): RunExportMeta => ({ seed, replications: R, warmup: 1000, horizon: 8000 });

  it('РЕПРО корня: сальдо потока действительно превышает 1 на сети БЕЗ потерь', () => {
    const m = metricsOf(runReps(mm1net(0.9), meta(1, 7)));
    expect(lostOf(m), 'сцена обязана быть без потерь — иначе замок ничего не доказывает').toBe(0);
    expect(m.completed).toBeGreaterThan(m.arrived);
    expect(flowRatioOf(m)).toBeGreaterThan(1);
    // ровно то число, что стояло на экране
    expect(flowRatioOf(m) * 100).toBeCloseTo(100.2243, 3);
  });

  it('🔴 на ТЕХ ЖЕ прогонах доля дошедших НЕ превышает 100 % — ни в одной конфигурации', () => {
    let seen = 0;
    for (const lam of [0.5, 0.6, 0.7, 0.74, 0.8, 0.9, 0.95]) {
      for (const R of [1, 5]) {
        for (const seed of [42, 1, 7]) {
          const m = metricsOf(runReps(mm1net(lam), meta(R, seed)));
          seen++;
          expect(completionShareOf(m), `λ=${lam} R=${R} seed=${seed}`).toBeLessThanOrEqual(1);
          expect(pctStrictlyBelow100(completionShareOf(m))).not.toContain('🔴');
        }
      }
    }
    // набор обязан быть тем самым, где дефект и жил
    expect(seen).toBe(42);
  });

  it('🔴 и печатается она без превышения — форматтер тоже кричит, а не сглаживает', () => {
    // прежняя редакция форматтера молча печатала «100.1 %»
    expect(pctStrictlyBelow100(1.001)).toContain('🔴');
    expect(pctStrictlyBelow100(1.001)).toContain('доля > 100 %');
    expect(pctStrictlyBelow100(1)).toBe('100.0 %');
  });

  it('доля ЛОВИТ потери: каждый из каналов опускает её ровно на свою долю', () => {
    const base = { leadMean: 1, leadP95: 1, throughput: 1, Lsystem: 1, completed: 900, arrived: 1000, replications: 1 };
    expect(completionShareOf({ ...base, dropped: 0, abandoned: 0, dlq: 0 })).toBe(1);
    expect(completionShareOf({ ...base, dropped: 100, abandoned: 0, dlq: 0 })).toBeCloseTo(0.9, 12);
    expect(completionShareOf({ ...base, dropped: 0, abandoned: 250, dlq: 0 })).toBeCloseTo(0.75, 12);
    expect(completionShareOf({ ...base, dropped: 0, abandoned: 0, dlq: 40 })).toBeCloseTo(0.96, 12);
    // три канала складываются, а не забивают друг друга
    expect(completionShareOf({ ...base, dropped: 10, abandoned: 20, dlq: 30 })).toBeCloseTo(0.94, 12);
  });

  it('мёртвая очередь — тоже потеря, и она входит в долю (замер движком)', () => {
    /* «Retry storm»: попытки сгорают на узком API, заявки сыплются в DLQ и в сток не попадут */
    const retryNet: SandboxNet = {
      source: { lambda: 0.9, cv: 1 },
      stations: [
        { id: 'GATE', serviceMean: 0.2, serviceCv: 1, servers: 2, out: [{ to: 'API', prob: 1, retry: { maxAttempts: 4 } }] },
        { id: 'API', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const m = metricsOf(runReps(retryNet, META));
    expect(m.dlq ?? 0, 'сцена обязана реально ронять заявки в DLQ').toBeGreaterThan(0);
    expect(completionShareOf(m)).toBeLessThan(1);
    // без канала DLQ доля соврала бы «дошли все»
    expect(completionShareOf({ ...m, dlq: 0 })).toBeGreaterThan(completionShareOf(m));
  });

  /**
   * Пол в нуле — не украшение: `dropped`/`abandoned`/`dlqCount` движок считает
   * ПО ОКНУ, и заявка, вошедшая в прогреве и потерянная в окне, попадает в
   * числитель потерь, минуя знаменатель. Тот же перекос когорт, что дал 100.1 %,
   * только с другой стороны. «Дошло −50 %» — такая же бессмыслица.
   *
   * (Мутация `Math.max(0, …)` → голое выражение ВЫЖИЛА на первом прогоне
   * харнесса: пола не касался ни один замок. Этот — касается.)
   */
  it('🔴 пол в нуле: остаток на границе окна не даёт «дошло −50 %»', () => {
    const m = {
      leadMean: 1, leadP95: 1, throughput: 1, Lsystem: 1,
      completed: 0, arrived: 100, dropped: 150, abandoned: 0, dlq: 0, replications: 1,
    };
    // сырое выражение здесь отрицательно — значит замок бьёт именно в пол
    expect(1 - lostOf(m) / m.arrived).toBeLessThan(0);
    expect(completionShareOf(m)).toBe(0);
    expect(pctStrictlyBelow100(completionShareOf(m))).toBe('0.0 %');
    // и обе границы держатся вместе: сверху — по построению, снизу — полом
    expect(completionShareOf({ ...m, dropped: 0 })).toBe(1);
  });

  it('старая запись без поля `dlq` читается, а не ломается (журнал поднимается с диска)', () => {
    const old = { leadMean: 1, leadP95: 1, throughput: 1, Lsystem: 1, completed: 990, arrived: 1000, dropped: 10, abandoned: 0, replications: 1 };
    expect(lostOf(old)).toBe(10);
    expect(completionShareOf(old)).toBeCloseTo(0.99, 12);
  });

  it('🔴 накопление очереди отдельным именем: потерь нет, а отклик всё равно «по выжившим»', () => {
    // ρ>1: заявки не теряются — они СТОЯТ. Доля дошедших этого не видит, и не должна
    const m = metricsOf(runReps(mm1net(1.3), meta(3, 42)));
    expect(lostOf(m)).toBe(0);
    expect(completionShareOf(m)).toBe(1);
    // а сальдо потока — видит
    expect(isBackloggedOf(m)).toBe(true);
    expect(unaccountedOf(m)).toBeGreaterThan(FLOW_BALANCE_TOLERANCE * m.arrived);
    expect(flowRatioOf(m)).toBeLessThan(0.9);
  });

  it('🔴 и НЕ видит его там, где его нет: устойчивые сети не поднимают ложную тревогу', () => {
    for (const lam of [0.3, 0.5, 0.7, 0.85, 0.95]) {
      for (const R of [1, 3, 5]) {
        const m = metricsOf(runReps(mm1net(lam), meta(R, 42)));
        expect(isBackloggedOf(m), `λ=${lam} R=${R}`).toBe(false);
      }
    }
  });
});

/* ═══════════ 4. абсолютная установка параметра ═══════════ */

describe('Ф51-Б6 setParam: абсолютное значение вместо относительного сдвига', () => {
  it('непрерывный рычаг встаёт ровно в запрошенное значение', () => {
    const r = setParam(scene(), `${SANDBOX_SRC}.lambda`, 0.75);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.net.source.lambda).toBeCloseTo(0.75, 12);
    expect(r.actual).toBeCloseTo(0.75, 12);
  });

  it('целочисленный рычаг ОКРУГЛЯЕТСЯ, и actual говорит правду, а не запрошенное', () => {
    const r = setParam(scene(), 'S1.servers', 2.6);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.net.stations.find((s) => s.id === 'S1')!.servers).toBe(3);
    expect(r.actual).toBe(3);
    expect(r.actual).not.toBe(2.6);
  });

  it('заблокированный рычаг отказывает С ПРИЧИНОЙ, а не молча берёт базу', () => {
    const det: SandboxNet = {
      source: { lambda: 1, cv: 0 },
      stations: [{ id: 'A', serviceMean: 0.5, serviceCv: 0, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const r = setParam(det, `${SANDBOX_SRC}.cv`, 0.3);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toContain('cv = 0');
  });

  it('netAtPoint применяет ДВА фактора и не зависит от порядка ключей в объекте', () => {
    const net = scene();
    const a = netAtPoint(net, { [`${SANDBOX_SRC}.lambda`]: 0.7, 'S2.tau': 0.9 });
    const b = netAtPoint(net, { 'S2.tau': 0.9, [`${SANDBOX_SRC}.lambda`]: 0.7 });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(hashNetwork(a.net)).toBe(hashNetwork(b.net));
    expect(a.net.source.lambda).toBeCloseTo(0.7, 12);
    expect(a.net.stations.find((s) => s.id === 'S2')!.serviceMean).toBeCloseTo(0.9, 12);
  });

  it('уровни сетки: края ТОЧНЫЕ, промежуточные равномерные', () => {
    const ls = factorLevels({ paramId: 'x', lo: 0.2, hi: 0.8, levels: 4 });
    expect(ls).toHaveLength(4);
    expect(ls[0]).toBe(0.2);
    expect(ls[3]).toBe(0.8);
    expect(ls[1]).toBeCloseTo(0.4, 12);
    expect(ls[2]).toBeCloseTo(0.6, 12);
  });
});

/* ═══════════ 5. бюджет НАЗВАН ЧИСЛОМ ═══════════ */

const CFG: ExpPlanCfg = { seed: 7, R: 3, warmup: 500, horizon: 4000, metric: 'leadMean' };

describe('Ф51-Б6 бюджет плана назван числом ДО старта', () => {
  it('сетка 3×3: точек 9, прогонов 27, событий — число', () => {
    const factors: ExpFactor[] = [
      { paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.6, levels: 3 },
      { paramId: 'S2.tau', lo: 0.4, hi: 0.8, levels: 3 },
    ];
    const plan = planGrid(scene(), factors, CFG);
    expect(plan.refusal).toBeUndefined();
    expect(plan.points).toHaveLength(9);
    expect(plan.runs).toBe(27);
    expect(plan.events).toBeGreaterThan(0);
    const text = planCostText(plan);
    expect(text).toContain('9 точек');
    expect(text).toContain('27 прогонов');
    expect(text).toMatch(/событий/);
  });

  /**
   * 🔴 Бюджет по БАЗОВОЙ сети занижал бы гейт ровно во столько раз, во сколько
   * верхний уровень оси превышает базу. Замок: оценка плана по λ до 5.0 обязана
   * быть СУЩЕСТВЕННО больше, чем «база × число точек».
   */
  it('бюджет считается по ХУДШЕЙ точке, а не по базовой сети', () => {
    const net = scene(); // λ база = 0.5
    const plan = planGrid(net, [{ paramId: `${SANDBOX_SRC}.lambda`, lo: 0.5, hi: 5, levels: 4 }], CFG);
    const naive = plan.points.length * plan.points.length; // заглушка, не используется
    expect(naive).toBeGreaterThan(0);
    // худшая точка (λ=5) дороже базовой (λ=0.5) примерно в 10 раз
    const baseOnly = planGrid(net, [{ paramId: `${SANDBOX_SRC}.lambda`, lo: 0.5, hi: 0.5, levels: 2 }], CFG);
    expect(plan.eventsPerPoint).toBeGreaterThan(baseOnly.eventsPerPoint * 5);
  });

  /**
   * 🔴 Мутация «снять гейт по суммарному бюджету» СНАЧАЛА ВЫЖИЛА: сцена была
   * такой, что план отказывался по ДРУГОЙ причине (`validateSandbox` не пускал
   * даже одну конфигурацию), а тест довольствовался словом «событий» в тексте.
   * Замок обязан бить в СВОЙ замок, а не в соседний, поэтому сцена подобрана
   * так, что ОДНА точка в бюджет прогона УКЛАДЫВАЕТСЯ, а весь план — нет.
   */
  it('дорогой ПЛАН отказывается по СВОЕМУ бюджету (одна точка при этом законна)', () => {
    const heavy: SandboxNet = {
      source: { lambda: 4.75, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 0.15, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cfg = { ...CFG, R: 8, horizon: 20_000 };
    const plan = planGrid(heavy, [{ paramId: `${SANDBOX_SRC}.lambda`, lo: 4.5, hi: 5, levels: 16 }], cfg);
    expect(plan.points).toHaveLength(16);
    // предусловие: ОДНА точка законна — значит отказать могло только суммарным бюджетом
    expect(plan.eventsPerPoint).toBeLessThan(SANDBOX_EVENT_BUDGET);
    expect(validateSandbox(heavy, { horizon: cfg.horizon, replications: cfg.R })
      .filter((i) => i.severity === 'error')).toEqual([]);
    // и сам отказ
    expect(plan.events).toBeGreaterThan(EXPERIMENT_EVENT_BUDGET);
    expect(plan.refusal).toBeDefined();
    expect(plan.refusal!).toContain('план стоит');
    expect(plan.refusal!).toContain(EXPERIMENT_EVENT_BUDGET.toLocaleString('ru-RU'));
  });

  /**
   * Второй гейт — НА ОДНУ ТОЧКУ. Суммарный его не заменяет: план из одной точки
   * на 12 млн событий укладывается в 20 млн и был бы допущен, а это секунды
   * синхронного счёта одним куском.
   */
  it('одна ТЯЖЁЛАЯ точка отказывается отдельно, даже когда сумма в бюджет влезает', () => {
    const heavy: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    // ось поднимает λ до 60 → худшая точка ~7.2 млн событий, а всего точек 2
    const cfg = { ...CFG, R: 3, horizon: 20_000 };
    const plan = planGrid(heavy, [{ paramId: `${SANDBOX_SRC}.lambda`, lo: 0.5, hi: 60, levels: 2 }], cfg);
    expect(plan.eventsPerPoint).toBeGreaterThan(SANDBOX_EVENT_BUDGET);
    expect(plan.events).toBeLessThan(EXPERIMENT_EVENT_BUDGET); // суммарный гейт МОЛЧАЛ БЫ
    expect(plan.refusal).toContain('самая тяжёлая точка');
    expect(plan.refusal!).toContain(SANDBOX_EVENT_BUDGET.toLocaleString('ru-RU'));
  });

  it('четвёртая ось отклоняется: её нечем показать', () => {
    const f = (id: string): ExpFactor => ({ paramId: id, lo: 0.4, hi: 0.6, levels: 2 });
    const plan = planGrid(scene(), [f(`${SANDBOX_SRC}.lambda`), f('S1.tau'), f('S2.tau'), f('S1.cv')], CFG);
    expect(plan.refusal).toContain(String(EXPERIMENT_MAX_FACTORS));
  });

  it('сетка сверх потолка точек отклоняется числом', () => {
    const plan = planGrid(scene(), [
      { paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.6, levels: 10 },
      { paramId: 'S1.tau', lo: 0.8, hi: 1.2, levels: 10 },
    ], CFG);
    expect(plan.refusal).toBeDefined();
    expect(plan.refusal!).toContain(String(EXPERIMENT_MAX_POINTS));
  });

  it('заблокированный рычаг в оси — отказ С ПРИЧИНОЙ', () => {
    const plan = planGrid(scene(), [{ paramId: 'S2.buffer', lo: 5, hi: 20, levels: 3 }], CFG);
    expect(plan.blocked).toHaveLength(1);
    expect(plan.refusal).toContain('буфер ∞');
  });

  it('runPlan не запускается на плане с отказом (гейт не обходится кнопкой)', async () => {
    const plan = planGrid(scene(), [{ paramId: 'S2.buffer', lo: 5, hi: 20, levels: 3 }], CFG);
    await expect(runPlan(scene(), plan)).rejects.toThrow(/не запускается/);
  });
});

/* ═══════════ 6. латинский гиперкуб: стратификация ═══════════ */

describe('Ф51-Б6 латинский гиперкуб', () => {
  /**
   * Свойство проверяется НА НЕСКОЛЬКИХ СИДАХ: в этом проекте вердикт уже
   * оказывался артефактом сида (на seed=7 переворачивался).
   */
  for (const designSeed of [1, 7, 13, 42, 999]) {
    it(`стратификация по КАЖДОЙ оси на designSeed=${designSeed}: по одной точке в слое`, () => {
      const factors: ExpFactor[] = [
        { paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.7, levels: 2 },
        { paramId: 'S1.tau', lo: 0.8, hi: 1.4, levels: 2 },
        { paramId: 'S2.tau', lo: 0.4, hi: 0.9, levels: 2 },
      ];
      const plan = planLhs(scene(), factors, 12, { ...CFG, designSeed });
      expect(plan.refusal).toBeUndefined();
      expect(plan.points).toHaveLength(12);
      const strat = lhsStratification(plan);
      expect(strat).toHaveLength(3);
      for (const s of strat) {
        expect(s.missing, `${s.paramId}: пустые слои`).toEqual([]);
        expect(s.duplicated, `${s.paramId}: слои с двумя точками`).toEqual([]);
        expect(s.ok).toBe(true);
        expect([...s.strata].sort((a, b) => a - b)).toEqual([...Array(12).keys()]);
      }
    });
  }

  it('точки лежат ВНУТРИ диапазона (границы не выпадают из слоёв)', () => {
    const f: ExpFactor = { paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.7, levels: 2 };
    for (const designSeed of [2, 5, 11]) {
      const plan = planLhs(scene(), [f], 20, { ...CFG, designSeed });
      for (const p of plan.points) {
        const v = p.values[f.paramId]!;
        expect(v).toBeGreaterThanOrEqual(f.lo);
        expect(v).toBeLessThan(f.hi);
        expect(stratumOf(v, f.lo, f.hi, 20)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  /**
   * Замок НЕ тавтологичен: подделываем значения точек, оставив `strata` от
   * генератора нетронутым. Проверка, сверявшая бы генератор с самим собой, это
   * бы пропустила.
   */
  it('подделанные значения при верных strata ЛОВЯТСЯ (стратификация считается из значений)', () => {
    const f: ExpFactor = { paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.7, levels: 2 };
    const plan = planLhs(scene(), [f], 8, { ...CFG, designSeed: 3 });
    expect(lhsStratification(plan)[0]!.ok).toBe(true);
    const broken = { ...plan, points: plan.points.map((p) => ({ ...p, values: { [f.paramId]: 0.31 } })) };
    const s = lhsStratification(broken)[0]!;
    expect(s.ok).toBe(false);
    expect(s.duplicated).toContain(0);
    expect(s.missing.length).toBeGreaterThan(0);
  });

  it('ЛГК покрывает ось плотнее сетки той же цены: 16 значений против 4', () => {
    const factors: ExpFactor[] = [
      { paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.7, levels: 4 },
      { paramId: 'S1.tau', lo: 0.8, hi: 1.4, levels: 4 },
    ];
    const grid = planGrid(scene(), factors, CFG);
    const lhs = planLhs(scene(), factors, 16, { ...CFG, designSeed: 4 });
    expect(grid.points).toHaveLength(16);
    expect(lhs.points).toHaveLength(16);
    const uniq = (pts: typeof grid.points, id: string): number => new Set(pts.map((p) => p.values[id])).size;
    expect(uniq(grid.points, `${SANDBOX_SRC}.lambda`)).toBe(4);
    expect(uniq(lhs.points, `${SANDBOX_SRC}.lambda`)).toBe(16);
  });
});

/* ═══════════ 7. прогон плана ═══════════ */

describe('Ф51-Б6 прогон плана: чанками, с журналом', () => {
  it('считает все точки, пишет журнал, отчитывается числами', async () => {
    const factors: ExpFactor[] = [
      { paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.6, levels: 3 },
      { paramId: 'S2.tau', lo: 0.4, hi: 0.8, levels: 2 },
    ];
    const net = scene();
    const plan = planGrid(net, factors, CFG);
    const j = new ExperimentJournal();
    let ticks = 0;
    let progress = 0;
    const t0 = Date.now();
    const surface = await runPlan(net, plan, {
      journal: j,
      now: () => 1,
      tick: async () => { ticks++; await Promise.resolve(); },
      onProgress: () => { progress++; },
    });
    const ms = Date.now() - t0;
    expect(surface.points).toHaveLength(6);
    expect(surface.failed).toEqual([]);
    expect(surface.simulated).toBe(6 * CFG.R);
    expect(surface.reused).toBe(0);
    expect(j.size).toBe(6);
    /**
     * Чанк — РЕПЛИКАЦИЯ, а не точка: 6 тиков перед точками + по (R−1) внутри
     * каждой. Проверять «тик хотя бы раз» бессмысленно — вкладка встанет ровно
     * на длину чанка, а не на число чанков.
     */
    expect(ticks).toBe(6 + 6 * (CFG.R - 1));
    expect(progress).toBeGreaterThanOrEqual(6);
    // ЧИСЛО, ради которого блок: план стоит 18 прогонов движка
    expect(plan.runs).toBe(18);
    expect(ms).toBeLessThan(60_000);
  });

  it('повторный прогон того же плана берёт точки ИЗ ЖУРНАЛА и не считает заново', async () => {
    const factors: ExpFactor[] = [{ paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.6, levels: 3 }];
    const net = scene();
    const plan = planGrid(net, factors, CFG);
    const j = new ExperimentJournal();
    const a = await runPlan(net, plan, { journal: j, now: () => 1 });
    const b = await runPlan(net, plan, { journal: j, now: () => 2 });
    expect(a.simulated).toBe(3 * CFG.R);
    expect(b.simulated).toBe(0);
    expect(b.reused).toBe(3);
    // и числа те же, а не «похожие»
    expect(b.points.map((p) => p.y)).toEqual(a.points.map((p) => p.y));
  });

  it('журнал НЕ подсовывает точку, посчитанную с другим horizon', async () => {
    const factors: ExpFactor[] = [{ paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.6, levels: 3 }];
    const net = scene();
    const j = new ExperimentJournal();
    await runPlan(net, planGrid(net, factors, CFG), { journal: j, now: () => 1 });
    const other = await runPlan(net, planGrid(net, factors, { ...CFG, horizon: 6000 }), { journal: j, now: () => 2 });
    expect(other.reused).toBe(0);
    expect(other.simulated).toBe(3 * CFG.R);
  });

  it('aborted обрывает план (сеть сменилась под руками)', async () => {
    const factors: ExpFactor[] = [{ paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.6, levels: 4 }];
    const net = scene();
    const plan = planGrid(net, factors, CFG);
    let n = 0;
    const surface = await runPlan(net, plan, { now: () => 1, aborted: () => ++n > 2 });
    expect(surface.points.length).toBeLessThan(4);
  });

  it('planId детерминирован и различает планы', () => {
    const net = scene();
    const f: ExpFactor[] = [{ paramId: `${SANDBOX_SRC}.lambda`, lo: 0.3, hi: 0.6, levels: 3 }];
    const p1 = planGrid(net, f, CFG);
    const p2 = planGrid(net, f, CFG);
    const p3 = planGrid(net, [{ ...f[0]!, levels: 4 }], CFG);
    expect(planId(net, p1)).toBe(planId(net, p2));
    expect(planId(net, p1)).not.toBe(planId(net, p3));
  });
});

/* ═══════════ 8. поверхность: узел / интерполяция / экстраполяция ═══════════ */

/**
 * Сцена ВЫПУКЛОГО отклика: одна станция, τ=1, ось — λ. Теория (Кингман/Полячек —
 * Хинчин) даёт W ≈ τ/(1−ρ), то есть функция ВЫПУКЛА и растёт. На линейном
 * отклике этот блок был бы вырожден: интерполяция совпала бы с прогоном, и
 * замок «экстраполяция помечена» ничего бы не доказывал.
 */
const CONVEX_CFG: ExpPlanCfg = { seed: 11, R: 4, warmup: 4000, horizon: 40_000, metric: 'leadMean' };
const LAMBDA = `${SANDBOX_SRC}.lambda`;
const CONVEX_AXIS: ExpFactor = { paramId: LAMBDA, lo: 0.2, hi: 0.8, levels: 3 };

const directRun = (lambda: number, cfg: ExpPlanCfg): number => {
  const r = setParam(convexScene(), LAMBDA, lambda);
  if (!r.ok) throw new Error(r.reason);
  const reps = replicate(toNetworkCfg(r.net), { seed: cfg.seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon });
  return metricsOf(reps).leadMean;
};

describe('Ф51-Б6 поверхность отклика: честная подпись', () => {
  it('сцена ВЫПУКЛА — иначе весь блок вырожден (сверка с закрытой формой M/M/1)', () => {
    // внешняя теорема: W = 1/(μ−λ) при μ=1 → 1/(1−λ); вторая разность > 0
    const w = [0.2, 0.5, 0.8].map((l) => mm1(l, 1).W);
    expect(w[0]! + w[2]! - 2 * w[1]!).toBeGreaterThan(0);
    // и движок это воспроизводит по порядку величины (lognormal cv=1 ≈ экспонента)
    for (const [i, l] of [0.2, 0.5, 0.8].entries()) {
      const y = directRun(l, CONVEX_CFG);
      expect(y, `λ=${l}: движок ${y.toFixed(3)} против теории ${w[i]!.toFixed(3)}`)
        .toBeGreaterThan(w[i]! * 0.6);
      expect(y).toBeLessThan(w[i]! * 1.7);
    }
  }, 120_000);

  it('🔴 В УЗЛАХ сетки поверхность = ПРЯМОЙ ПРОГОН движка, побитово', async () => {
    const plan = planGrid(convexScene(), [CONVEX_AXIS], CONVEX_CFG);
    expect(plan.refusal).toBeUndefined();
    const surface = await runPlan(convexScene(), plan, { now: () => 1 });
    for (const lambda of factorLevels(CONVEX_AXIS)) {
      const probe = probeSurface(surface, { [LAMBDA]: lambda });
      expect(probe.kind, `λ=${lambda}`).toBe('node');
      expect(probe.label).toContain('УЗЕЛ');
      expect(probe.outside).toEqual([]);
      // независимый маршрут: свой replicate, а не то, что вернул runPlan
      expect(probe.y).toBe(directRun(lambda, CONVEX_CFG));
    }
  }, 180_000);

  /**
   * 🔴 Интерполяция — АРИФМЕТИКА, а не знание. На выпуклом отклике хорда идёт
   * ВЫШЕ кривой (неравенство Йенсена), значит интерполяция обязана ЗАВЫШАТЬ
   * прямой прогон. Проверяется на НЕСКОЛЬКИХ СИДАХ.
   */
  for (const seed of [11, 23, 37]) {
    it(`между узлами — «интерполяция», и она ЗАВЫШАЕТ прогон (seed=${seed})`, async () => {
      const cfg = { ...CONVEX_CFG, seed };
      const surface = await runPlan(convexScene(), planGrid(convexScene(), [CONVEX_AXIS], cfg), { now: () => 1 });
      const at = 0.65; // внутри верхней ячейки [0.5; 0.8], там кривизна максимальна
      const probe = probeSurface(surface, { [LAMBDA]: at });
      expect(probe.kind).toBe('interpolated');
      expect(probe.label).toContain('интерполяция');
      expect(probe.outside).toEqual([]);
      const direct = directRun(at, cfg);
      const err = (probe.y - direct) / direct;
      expect(direct).toBeGreaterThan(0);
      expect(err, `seed=${seed}: интерполяция ${probe.y.toFixed(3)} против прогона ${direct.toFixed(3)} (${(err * 100).toFixed(1)} %)`)
        .toBeGreaterThan(0.05);
    }, 180_000);
  }

  /**
   * 🔴 Экстраполяция ПОМЕЧЕНА — и метка не декоративна: за краем сетки
   * продолженная секущая идёт ПОД выпуклой кривой, то есть систематически
   * ОБЕЩАЕТ ЛУЧШЕЕ, чем даст движок. Меряем, насколько.
   */
  for (const seed of [11, 23, 37]) {
    it(`за сеткой — «ЭКСТРАПОЛЯЦИЯ», и она ЗАНИЖАЕТ прогон (seed=${seed})`, async () => {
      const cfg = { ...CONVEX_CFG, seed };
      const surface = await runPlan(convexScene(), planGrid(convexScene(), [CONVEX_AXIS], cfg), { now: () => 1 });
      const at = 0.9; // сетка кончается на 0.8
      const probe = probeSurface(surface, { [LAMBDA]: at });
      expect(probe.kind).toBe('extrapolated');
      expect(probe.label).toContain('ЭКСТРАПОЛЯЦИЯ');
      expect(probe.outside).toHaveLength(1);
      expect(probe.outside[0]!.direction).toBe('above');
      expect(probe.outside[0]!.paramId).toBe(LAMBDA);
      // «на сколько вышли» — в долях размаха оси: (0.9−0.8)/(0.8−0.2) = 1/6
      expect(probe.outside[0]!.by).toBeCloseTo(1 / 6, 6);
      const direct = directRun(at, cfg);
      const err = (probe.y - direct) / direct;
      expect(err, `seed=${seed}: экстраполяция ${probe.y.toFixed(3)} против прогона ${direct.toFixed(3)} (${(err * 100).toFixed(1)} %)`)
        .toBeLessThan(-0.10);
    }, 180_000);
  }

  it('за НИЖНИМ краем сетки — тоже экстраполяция, и это видно в direction', async () => {
    const surface = await runPlan(convexScene(), planGrid(convexScene(), [CONVEX_AXIS], CONVEX_CFG), { now: () => 1 });
    const probe = probeSurface(surface, { [LAMBDA]: 0.05 });
    expect(probe.kind).toBe('extrapolated');
    expect(probe.outside[0]!.direction).toBe('below');
  }, 120_000);

  /**
   * 🔴 НАЙДЕНО ЖИВЫМ ЗАМЕРОМ: кнопка «за сетку» выносит за предел ОБА входа
   * (0.74 > 0.65 и 1.48 > 1.3), массив `outside` честно содержал обе оси — а на
   * экране стояло ««SRC.lambda» вышла за сетку на 30 %», и про cv ни слова.
   * Подпись читалась как «вторая ось внутри», то есть промах выглядел вдвое
   * меньше, чем был. Причина: подпись строилась по `worst`, а не по всему списку.
   */
  it('🔴 подпись экстраполяции называет ВСЕ вышедшие оси, а не худшую', async () => {
    const net = convexScene();
    const factors: ExpFactor[] = [
      { paramId: LAMBDA, lo: 0.2, hi: 0.65, levels: 3 },
      { paramId: `${SANDBOX_SRC}.cv`, lo: 0.7, hi: 1.3, levels: 3 },
    ];
    const surface = await runPlan(net, planGrid(net, factors, CFG), { now: () => 1 });
    // ровно то, что делает кнопка «за сетку»: hi + 30 % размаха по КАЖДОЙ оси
    const at: Record<string, number> = {};
    for (const f of surface.factors) at[f.paramId] = f.hi + (f.hi - f.lo) * 0.3;
    const probe = probeSurface(surface, at);
    expect(probe.kind).toBe('extrapolated');
    expect(probe.outside).toHaveLength(2);
    // обе оси названы В ПОДПИСИ, а не только в массиве
    for (const o of probe.outside) {
      expect(probe.label, `ось «${o.paramId}» пропала из подписи`).toContain(o.paramId);
    }
    expect(probe.label).toContain('2 оси из 2');
    // и сколько именно вышли — тоже по каждой
    expect(probe.label).toContain('30 %');

    // одна ось за краем → подпись говорит «1 ось из 2», а не молчит про вторую
    const one: Record<string, number> = {};
    for (const f of surface.factors) one[f.paramId] = f.paramId === LAMBDA ? f.hi + (f.hi - f.lo) * 0.3 : (f.lo + f.hi) / 2;
    const p1 = probeSurface(surface, one);
    expect(p1.outside).toHaveLength(1);
    expect(p1.label).toContain('1 ось из 2');
    expect(p1.label).toContain(LAMBDA);
    expect(p1.label).not.toContain(`${SANDBOX_SRC}.cv`);
  }, 180_000);

  it('поверхность по ЛГК честно ОТКАЗЫВАЕТСЯ интерполировать, а не выдаёт соседа', async () => {
    const plan = planLhs(convexScene(), [CONVEX_AXIS], 6, { ...CONVEX_CFG, designSeed: 5 });
    const surface = await runPlan(convexScene(), plan, { now: () => 1 });
    const probe = probeSurface(surface, { [LAMBDA]: 0.5 });
    expect(Number.isNaN(probe.y)).toBe(true);
    expect(probe.label).toContain('регулярной сетки нет');
  }, 120_000);

  it('подпись поверхности называет узлы, реплики, сид и что между узлами', async () => {
    const surface = await runPlan(convexScene(), planGrid(convexScene(), [CONVEX_AXIS], CONVEX_CFG), { now: () => 1 });
    const cap = surfaceCaption(surface);
    expect(cap).toContain('3 узлов');
    expect(cap).toContain(`R=${CONVEX_CFG.R}`);
    expect(cap).toContain(`seed=${CONVEX_CFG.seed}`);
    expect(cap).toContain('ЭКСТРАПОЛЯЦИЯ'.toLowerCase()); // «экстраполяция, и она помечена»
    expect(cap).toContain('интерполяция');
  }, 120_000);
});

/* ═══════════ 9. знаменатель поверхности ═══════════ */

describe('Ф51-Б6 поверхность называет знаменатель', () => {
  /**
   * 🔴 РАНЬШЕ ЭТОТ ЗАМОК БЫЛ УСЛОВНЫМ («if (note !== null) …») и потому не
   * запрещал НИЧЕГО: плашка «дошли не все» поднималась на сети БЕЗ единой
   * потери — из-за границ окна (замер: 17448 ушло против 17455 вошедших при
   * `dropped=0, abandoned=0`). Теперь придирка обязана МОЛЧАТЬ.
   */
  it('без потерь придирки НЕТ — и это безусловное требование, а не «если вдруг»', async () => {
    const surface = await runPlan(convexScene(), planGrid(convexScene(), [CONVEX_AXIS], CONVEX_CFG), { now: () => 1 });
    expect(surface.points.every((p) => lostOf(p.metrics) === 0), 'сцена обязана быть без потерь').toBe(true);
    expect(surfaceDenominatorNote(surface)).toBeNull();
  }, 120_000);

  /**
   * 🔴 НАЙДЕНО ЖИВЫМ ПРОГОНОМ В БРАУЗЕРЕ (юнит-тесты этого не ловили): панель
   * печатала «Дошли не все … худшая — 100.0 %», потому что 27857 из 27861 —
   * это 99.9856 %, а `toFixed(1)` округляет вверх. Строка опровергала сама
   * себя, и предупреждение переставало читаться как предупреждение.
   */
  it('доля < 100 % НИКОГДА не печатается как «100.0 %»', () => {
    expect(pctStrictlyBelow100(27857 / 27861)).toBe('99.9856 %');
    expect(pctStrictlyBelow100(0.999999)).not.toBe('100.0 %');
    expect(pctStrictlyBelow100(0.999999)).toContain('99.9999');
    // ровно 100 % — это и есть 100 %, придумывать «99.9999» нельзя
    expect(pctStrictlyBelow100(1)).toBe('100.0 %');
    expect(pctStrictlyBelow100(0.873)).toBe('87.3 %');
    expect(pctStrictlyBelow100(NaN)).toBe('—');
  });

  it('и в примечании поверхности тоже: слова «дошли не все» и «100.0 %» несовместимы', async () => {
    // сеть с ОЧЕНЬ малыми потерями: доля ~99.99 %, но она есть
    const tiny: SandboxNet = {
      source: { lambda: 0.6, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 200, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cfg: ExpPlanCfg = { seed: 42, R: 3, warmup: 500, horizon: 8000, metric: 'leadP95' };
    const surface = await runPlan(tiny, planGrid(tiny, [{ paramId: LAMBDA, lo: 0.6, hi: 0.9, levels: 3 }], cfg), { now: () => 1 });
    const note = surfaceDenominatorNote(surface);
    if (note !== null) {
      expect(note).toContain('Дошли не все');
      expect(note).not.toContain('худшая — 100.0 %');
    }
  }, 120_000);

  it('🔴 при потерях примечание НАЗЫВАЕТ знаменатель и предупреждает про «по выжившим»', async () => {
    const lossy: SandboxNet = {
      source: { lambda: 1, cv: 1, patienceMean: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cfg: ExpPlanCfg = { seed: 5, R: 3, warmup: 500, horizon: 6000, metric: 'leadMean' };
    const surface = await runPlan(lossy, planGrid(lossy, [{ paramId: LAMBDA, lo: 1, hi: 1.8, levels: 3 }], cfg), { now: () => 1 });
    const note = surfaceDenominatorNote(surface);
    expect(note).not.toBeNull();
    expect(note!).toContain('Дошли не все');
    expect(note!).toContain('ПО ДОШЕДШИМ');
    expect(surface.points.every((p) => completionShareOf(p.metrics) < 1)).toBe(true);
    // и НИ ОДНА точка не имеет права быть выше 100 % — ни на экране, ни в примечании
    expect(surface.points.every((p) => completionShareOf(p.metrics) <= 1)).toBe(true);
    expect(note!).not.toContain('🔴 100');
  }, 120_000);

  it('🔴 на всей сцене, где дефект и виден, доля не превышает 100 % ни в одной точке', async () => {
    /* Сцена из живого замера: M/M/1, warmup 1000/horizon 8000 — там и было «100.1 %». */
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cfg: ExpPlanCfg = { seed: 42, R: 1, warmup: 1000, horizon: 8000, metric: 'leadP95' };
    const axis: ExpFactor = { paramId: LAMBDA, lo: 0.5, hi: 0.9, levels: 9 };
    const surface = await runPlan(net, planGrid(net, [axis], cfg), { now: () => 1 });
    expect(surface.points).toHaveLength(9);
    // сцена НЕ вырождена: сальдо потока действительно вылезает за 1 — то есть
    // старая формула здесь напечатала бы «дошло > 100 %»
    expect(surface.points.some((p) => flowRatioOf(p.metrics) > 1)).toBe(true);
    for (const p of surface.points) {
      expect(completionShareOf(p.metrics)).toBeLessThanOrEqual(1);
      expect(pctStrictlyBelow100(completionShareOf(p.metrics))).not.toContain('🔴');
    }
    // и строки журнала печатают то же самое
    for (const row of journalRows(surface.points.map((p) => p.record), 'leadP95')) {
      expect(row.completionShare).toBeLessThanOrEqual(1);
    }
    // потерь нет → плашки нет
    expect(surfaceDenominatorNote(surface)).toBeNull();
  }, 120_000);
});

/* ═══════════ 10. малые кратные ═══════════ */

describe('Ф51-Б6 малые кратные вместо спагетти', () => {
  it('панель на каждое сочетание уровней 2-го фактора, ось X — первый', async () => {
    const net = scene();
    const factors: ExpFactor[] = [
      { paramId: LAMBDA, lo: 0.3, hi: 0.6, levels: 3 },
      { paramId: 'S2.tau', lo: 0.4, hi: 0.8, levels: 2 },
    ];
    const surface = await runPlan(net, planGrid(net, factors, CFG), { now: () => 1 });
    const view = smallMultiples(surface);
    expect(view.xParam).toBe(LAMBDA);
    expect(view.panels).toHaveLength(2);
    for (const p of view.panels) {
      expect(p.series).toHaveLength(3);
      // точки идут по возрастанию X — иначе ломаная рисуется зигзагом
      expect(p.series.map((s) => s.x)).toEqual([...p.series.map((s) => s.x)].sort((a, b) => a - b));
    }
  }, 120_000);

  /**
   * 🔴 ЕДИНСТВЕННОЕ, ради чего малые кратные вообще, — ОБЩАЯ шкала. Панели со
   * своими шкалами показывают одинаково выглядящие кривые с разницей в порядок:
   * это спагетти, разложенное по клеткам. Замок: yDomain накрывает ВСЕ точки
   * ВСЕХ панелей, а не только своей.
   */
  it('шкала Y ОБЩАЯ на все панели и накрывает каждую точку', async () => {
    const net = scene();
    const factors: ExpFactor[] = [
      { paramId: LAMBDA, lo: 0.3, hi: 0.65, levels: 3 },
      { paramId: 'S2.tau', lo: 0.3, hi: 0.9, levels: 3 },
    ];
    const surface = await runPlan(net, planGrid(net, factors, CFG), { now: () => 1 });
    const view = smallMultiples(surface);
    const all = view.panels.flatMap((p) => p.series.map((s) => s.y));
    expect(all).toHaveLength(9);
    expect(view.yDomain[0]).toBe(Math.min(...all));
    expect(view.yDomain[1]).toBe(Math.max(...all));
    // сцена НЕ вырождена: панели действительно разъезжаются, иначе общая шкала
    // ничего не доказывает
    const panelMax = view.panels.map((p) => Math.max(...p.series.map((s) => s.y)));
    expect(Math.max(...panelMax) / Math.min(...panelMax)).toBeGreaterThan(1.05);
    expect(view.note).toContain('шкалы ОБЩИЕ');
  }, 120_000);

  it('три фактора → панель на каждое сочетание 2-го и 3-го', async () => {
    const net = scene();
    const factors: ExpFactor[] = [
      { paramId: LAMBDA, lo: 0.3, hi: 0.5, levels: 2 },
      { paramId: 'S1.tau', lo: 0.9, hi: 1.1, levels: 2 },
      { paramId: 'S2.tau', lo: 0.5, hi: 0.7, levels: 2 },
    ];
    const surface = await runPlan(net, planGrid(net, factors, CFG), { now: () => 1 });
    const view = smallMultiples(surface);
    expect(surface.points).toHaveLength(8);
    expect(view.panels).toHaveLength(4);
    for (const p of view.panels) expect(p.series).toHaveLength(2);
  }, 120_000);

  it('один фактор → одна панель (и это не ошибка)', async () => {
    const net = scene();
    const surface = await runPlan(net, planGrid(net, [{ paramId: LAMBDA, lo: 0.3, hi: 0.6, levels: 3 }], CFG), { now: () => 1 });
    const view = smallMultiples(surface);
    expect(view.panels).toHaveLength(1);
    expect(view.panels[0]!.series).toHaveLength(3);
    expect(view.connect).toBe(true);
  }, 120_000);

  /**
   * 🔴 НАЙДЕНО ЖИВЫМ ПРОГОНОМ: план ЛГК на 12 точек давал 12 панелей ПО ОДНОЙ
   * точке — двенадцать `<svg>`, в каждом ровно один `<circle>` и `path` из
   * одного `M118.9,69.9` без единого `L`, а подпись под ними утверждала
   * «отрезки между ними — интерполяция». Причина в природе гиперкуба:
   * группировка шла по ЗНАЧЕНИЮ второго фактора, а там каждое значение
   * встречается ровно один раз ПО ПОСТРОЕНИЮ. Сосед (`probeSurface`) в такой
   * ситуации честно отказывался, а `smallMultiples` — нет.
   */
  describe('🔴 ЛГК: панели не вырождаются в россыпь одиночек', () => {
    const lhsFactors: ExpFactor[] = [
      { paramId: LAMBDA, lo: 0.3, hi: 0.6, levels: 2 },
      { paramId: 'S2.tau', lo: 0.4, hi: 0.8, levels: 2 },
    ];

    it('РЕПРО причины: у ЛГК значения 2-го фактора все РАЗНЫЕ (группировка по ним обречена)', () => {
      const plan = planLhs(scene(), lhsFactors, 12, CFG);
      const vals = plan.points.map((p) => p.values['S2.tau']!);
      expect(new Set(vals).size).toBe(12);
    });

    it('12 точек, 2 фактора → панелей МЕНЬШЕ, и в каждой больше одной точки', async () => {
      const net = scene();
      const surface = await runPlan(net, planLhs(net, lhsFactors, 12, CFG), { now: () => 1 });
      expect(surface.points).toHaveLength(12);
      const view = smallMultiples(surface);
      expect(view.panels.length).toBeGreaterThan(1);
      expect(view.panels.length).toBeLessThan(12);
      for (const p of view.panels) expect(p.series.length).toBeGreaterThanOrEqual(2);
      // все точки на месте — биннинг ничего не теряет и не задваивает
      expect(view.panels.reduce((a, p) => a + p.series.length, 0)).toBe(12);
      expect(new Set(view.panels.flatMap((p) => p.series.map((s) => s.index))).size).toBe(12);
    }, 120_000);

    it('🔴 отрезков НЕТ и подпись про них НЕ врёт (точки различаются не только по X)', async () => {
      const net = scene();
      const surface = await runPlan(net, planLhs(net, lhsFactors, 12, CFG), { now: () => 1 });
      const view = smallMultiples(surface);
      expect(view.connect).toBe(false);
      expect(view.note).not.toContain('отрезки между ними — интерполяция');
      expect(view.note).toContain('Отрезков НЕТ');
      expect(view.bins).toBeGreaterThan(1);
      // сетка при этом соединять ПРОДОЛЖАЕТ — отказ адресный, а не «выключили всем»
      const grid = await runPlan(net, planGrid(net, lhsFactors, CFG), { now: () => 1 });
      expect(smallMultiples(grid).connect).toBe(true);
      expect(smallMultiples(grid).note).toContain('отрезки между ними — интерполяция');
    }, 120_000);

    it('ЛГК по ОДНОЙ оси соединяется как и раньше: там нечему разъезжаться', async () => {
      const net = scene();
      const one: ExpFactor[] = [{ paramId: LAMBDA, lo: 0.3, hi: 0.6, levels: 2 }];
      const surface = await runPlan(net, planLhs(net, one, 8, CFG), { now: () => 1 });
      const view = smallMultiples(surface);
      expect(view.panels).toHaveLength(1);
      expect(view.panels[0]!.series).toHaveLength(8);
      expect(view.connect).toBe(true);
    }, 120_000);

    it('корзины считаются от ДИАПАЗОНА ФАКТОРА, а не от попавшихся значений', () => {
      const f: ExpFactor = { paramId: 'x', lo: 0, hi: 1, levels: 2 };
      expect(binOf(0, f, 4)).toBe(0);
      expect(binOf(0.24, f, 4)).toBe(0);
      expect(binOf(0.25, f, 4)).toBe(1);
      expect(binOf(0.99, f, 4)).toBe(3);
      // край справа включён в последнюю корзину, а не создаёт пятую
      expect(binOf(1, f, 4)).toBe(3);
      // 12 точек по одной оставшейся оси → 3 корзины по ~4 точки
      expect(smallMultipleBins(12, 1)).toBe(3);
      expect(smallMultipleBins(12, 2)).toBe(2);
      expect(smallMultipleBins(64, 2)).toBe(4);
      // у сетки корзин нет вовсе
      expect(smallMultipleBins(12, 0)).toBe(0);
    });
  });
});

/* ═══════════ 11. строки журнала для экрана ═══════════ */

describe('Ф51-Б6 журнал на экране', () => {
  it('строка несёт короткий хэш, сид, R, горизонт, отклик и долю дошедших', () => {
    const net = scene();
    const rec = makeRecord({ net, meta: META, reps: runReps(net, META), ts: 100, label: 'база' });
    const [row] = journalRows([rec], 'leadP95');
    expect(row!.short).toHaveLength(8);
    expect(rec.runHash).toContain(row!.short);
    expect(row!.seed).toBe(META.seed);
    expect(row!.R).toBe(META.replications);
    expect(row!.horizon).toBe(META.horizon);
    expect(row!.y).toBe(rec.metrics.leadP95);
    expect(row!.label).toBe('база');
    expect(row!.stale).toBe(false);
  });

  it('строки сортируются новыми вверх, при равном ts — стабильно по ключу', () => {
    const net = scene();
    const j = new ExperimentJournal();
    for (const seed of [3, 1, 2]) {
      const m = { ...META, seed };
      j.put(makeRecord({ net, meta: m, reps: runReps(net, m), ts: seed }));
    }
    expect(j.list().map((r) => r.ts)).toEqual([3, 2, 1]);
  });
});
