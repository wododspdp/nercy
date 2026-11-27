/**
 * Ф51-Б5 — замки на РАЗРЕЗЫ РЯДА (классы, исполнители) и на бюджет.
 *
 * Три уровня, как принято в этом файле-семействе:
 *  1. НЕПРИКОСНОВЕННОСТЬ: без опции результат обязан быть тем же ДО БАЙТА —
 *     ни нового ключа, ни другого sha256 (отпечатки Ф21/Ф27);
 *  2. СХОДИМОСТЬ: сумма разрезов = общий ряд, и она же = агрегаты;
 *  3. НЕЗАВИСИМЫЙ МАРШРУТ: величина разреза сверяется с ВНЕШНЕЙ теоремой
 *     (закон загрузки ρ_k = λ_k·τ_k, закон Литтла по классу, занятость
 *     исполнителя из `resources`), а не сама с собой.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunResult, type SeriesPoint } from './sim.js';
import { tandemNet, mm1Net, singleStationNet } from './builders.js';

const sha = (o: unknown): string => createHash('sha256').update(JSON.stringify(o)).digest('hex');

const tandem = (): NetworkCfg =>
  tandemNet(
    { kind: 'exponential', mean: 1 },
    Array.from({ length: 4 }, () => ({ kind: 'lognormal' as const, mean: 0.8, cv: 0.5 })),
  );

/** τ_VIP = 0.6, τ_MASS = 1.2 — РАЗНЫЕ, иначе разрез нечем отличить от общего. */
const TAU = { VIP: 0.6, MASS: 1.2 };
const SHARE = { VIP: 0.3, MASS: 0.7 };

function classesNet(): NetworkCfg {
  const net = singleStationNet({ kind: 'exponential', mean: 1 / 1.2 }, { kind: 'exponential', mean: 1 }, 2);
  const src = net.nodes.find((n) => n.kind === 'source') as { classes?: unknown };
  src.classes = [
    { id: 'VIP', share: SHARE.VIP, priority: 0, service: { kind: 'exponential', mean: TAU.VIP } },
    { id: 'MASS', share: SHARE.MASS, priority: 1, service: { kind: 'exponential', mean: TAU.MASS } },
  ];
  return net;
}

function poolNet(): NetworkCfg {
  const net = singleStationNet({ kind: 'exponential', mean: 1 / 1.2 }, { kind: 'exponential', mean: 1 }, 2);
  const st = net.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' };
  st.staffedBy = 'pool';
  net.resources = [
    { id: 'R1', skills: { A: 1 } },
    { id: 'R2', skills: { A: 1.4 } },
  ];
  return net;
}

/* ─────────────────── 1. Отпечатки: без опции ничего не изменилось ─────────────────── */

describe('Ф51-Б5 (БЛОКИРУЮЩИЙ): без разрезов — тот же байт и тот же sha256', () => {
  /**
   * Эталоны сняты на коде ДО Ф51-Б5 (коммит b06289a) тем же скриптом. Это не
   * «сверка функции с собой»: слева — хеш, посчитанный ДРУГОЙ версией движка.
   */
  const BASELINE: Record<string, string> = {
    'tandem-plain': 'd8faef51c8127aaf02504b7f4f8a9151a354f772a5f1a1d180dd4ac40e6789b6',
    'tandem-tele': '2d1b3c1644b0a67f7f772afd903a168e49a689601af35cc81ca1b254d7aed754',
    'mm1-tele': '31bcc7f593aef3756a1e47e15bcf40c16f4550a4d201e762dc44e2939e652694',
    'classes-tele': '1ee4786a0f750eb48e4c6f859a4c728c5a0f4f2d94b7fb895d5b137cdace21b3',
    'pool-tele': '5172e77526dfce436e972e67fc31cb25fad9462b58edda9ce49bfb5da2243adb',
    'classes-plain': 'e451d515fdd29a8979db800df2626be4dc5ef3d6ec97f834ebb7746ffae92ef1',
    'pool-plain': '36a23852f1d3c6d6300e9b3a002ee0be91bfeb7d987d3676bbdf53ca9f81a7ff',
  };
  const cfg = { seed: 20260728, warmup: 500, horizon: 20_000 };
  const clsCfg = { seed: 777, warmup: 500, horizon: 20_000 };

  it('семь сцен: sha256 совпал с эталоном ДО-Ф51 (в т.ч. классы и пул)', () => {
    const got: Record<string, string> = {
      'tandem-plain': sha(simulate(tandem(), cfg)),
      'tandem-tele': sha(simulate(tandem(), { ...cfg, telemetry: { bucket: 100 } })),
      'mm1-tele': sha(simulate(
        mm1Net({ kind: 'exponential', mean: 1.25 }, { kind: 'exponential', mean: 1 }),
        { seed: 4242, warmup: 500, horizon: 10_000, telemetry: { bucket: 7 } },
      )),
      'classes-tele': sha(simulate(classesNet(), { ...clsCfg, telemetry: { bucket: 50 } })),
      'pool-tele': sha(simulate(poolNet(), { ...clsCfg, telemetry: { bucket: 50 } })),
      'classes-plain': sha(simulate(classesNet(), clsCfg)),
      'pool-plain': sha(simulate(poolNet(), clsCfg)),
    };
    expect(got).toEqual(BASELINE);
  });

  it('без опции в точке ряда НЕТ ни одного нового ключа', () => {
    const old = ['t', 'dt', 'node', 'qLen', 'busy', 'blocked', 'arrivals', 'departures'];
    for (const net of [classesNet(), poolNet()]) {
      const r = simulate(net, { ...clsCfg, telemetry: { bucket: 50 } });
      for (const p of r.series!) expect(Object.keys(p).sort()).toEqual([...old].sort());
    }
  });

  it('явное `byClass:false` — тоже ни одного нового ключа (флаг не «истина по наличию»)', () => {
    const r = simulate(classesNet(), { ...clsCfg, telemetry: { bucket: 50, byClass: false } });
    expect(r.series![0]!.qLenByClass).toBeUndefined();
    expect(sha(r)).toBe(BASELINE['classes-tele']);
  });

  it('РАЗРЕЗ НЕ МЕНЯЕТ ФИЗИКУ: агрегаты с разрезом и без — побитово равны', () => {
    const strip = (r: RunResult): Omit<RunResult, 'series'> => {
      const { series: _s, ...rest } = r;
      return rest;
    };
    const plain = simulate(classesNet(), { ...clsCfg, telemetry: { bucket: 50 } });
    const cut = simulate(classesNet(), { ...clsCfg, telemetry: { bucket: 50, byClass: true } });
    expect(JSON.stringify(strip(cut))).toBe(JSON.stringify(strip(plain)));
    // и сам ряд в общих полях тоже
    for (let i = 0; i < plain.series!.length; i++) {
      const a = plain.series![i]!;
      const b = cut.series![i]!;
      expect([b.t, b.dt, b.node, b.qLen, b.busy, b.blocked, b.arrivals, b.departures])
        .toEqual([a.t, a.dt, a.node, a.qLen, a.busy, a.blocked, a.arrivals, a.departures]);
    }
  });

  it('разрез по людям тоже не трогает физику', () => {
    const strip = (r: RunResult): string => {
      const { series: _s, ...rest } = r;
      return JSON.stringify(rest);
    };
    const plain = simulate(poolNet(), { ...clsCfg, telemetry: { bucket: 50 } });
    const cut = simulate(poolNet(), { ...clsCfg, telemetry: { bucket: 50, byResource: true } });
    expect(strip(cut)).toBe(strip(plain));
  });
});

/* ─────────────────── 2. Сходимость разрезов ─────────────────── */

describe('Ф51-Б5: сумма разрезов = общий ряд (до 9 знаков)', () => {
  const r = simulate(classesNet(), { seed: 777, warmup: 500, horizon: 40_000, telemetry: { bucket: 50, byClass: true } });
  const pts = r.series!;
  const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);

  it('поля появились и имеют длину числа классов', () => {
    expect(pts.length).toBeGreaterThan(500);
    for (const p of pts) {
      expect(p.qLenByClass).toHaveLength(2);
      expect(p.busyByClass).toHaveLength(2);
      expect(p.arrivalsByClass).toHaveLength(2);
      expect(p.departuresByClass).toHaveLength(2);
    }
  });

  it('Σ qLenByClass = qLen и Σ busyByClass = busy в КАЖДОЙ точке', () => {
    let worstQ = 0;
    let worstB = 0;
    for (const p of pts) {
      worstQ = Math.max(worstQ, Math.abs(sum(p.qLenByClass!) - p.qLen));
      worstB = Math.max(worstB, Math.abs(sum(p.busyByClass!) - p.busy));
    }
    // ЧИСЛА: худшее расхождение по всему ряду
    expect(worstQ).toBeLessThan(1e-9);
    expect(worstB).toBeLessThan(1e-9);
  });

  it('Σ приходов/уходов по классам = общим ТОЧНО (целые числа)', () => {
    for (const p of pts) {
      expect(sum(p.arrivalsByClass!)).toBe(p.arrivals);
      expect(sum(p.departuresByClass!)).toBe(p.departures);
    }
  });

  it('НИ ОДНОЙ отрицательной очереди в разрезе (мёртвые сняты со своей полки)', () => {
    for (const p of pts) for (const v of p.qLenByClass!) expect(v).toBeGreaterThanOrEqual(0);
  });

  it('разрез сходится с АГРЕГАТАМИ: Σ_k приходов класса = общему числу приходов', () => {
    const arr = [0, 0];
    for (const p of pts) for (let k = 0; k < 2; k++) arr[k]! += p.arrivalsByClass![k]!;
    // на единственной станции всё, что пришло в сеть в окне, прошло через неё
    expect(arr[0]! + arr[1]!).toBe(r.arrivals);
    // доли классов сошлись с объявленными 0.3/0.7 (внешний параметр, не наш счёт)
    const total = arr[0]! + arr[1]!;
    expect(arr[0]! / total).toBeCloseTo(SHARE.VIP, 2);
  });
});

/* ── 2b. Сцены, без которых разрез только ВЫГЛЯДЕЛ проверенным (мутационный прогон) ── */

describe('Ф51-Б5: УХОДЫ по классу — поток каждого класса сходится сам с собой', () => {
  /**
   * 🔴 Мутация «все уходы записывать в класс 0» ПРОШЛА первую версию замка:
   * сумма `Σ departuresByClass === departures` к перекладыванию между классами
   * слепа. Нужен поклассовый баланс, а не общий.
   */
  const r = simulate(classesNet(), { seed: 31337, warmup: 2_000, horizon: 80_000, telemetry: { bucket: 100, byClass: true } });
  const pts = r.series!;
  const per = (field: 'arrivalsByClass' | 'departuresByClass', k: number): number =>
    pts.reduce((a, p) => a + p[field]![k]!, 0);

  it('уходы класса = приходам класса (расходятся только на границы окна)', () => {
    /**
     * Строгого `dep ≤ arr` тут НЕТ, и это не небрежность: заявка, пришедшая ДО
     * warmup, уходит внутри окна и попадает в уходы, не попав в приходы. Замер:
     * VIP 28 123 ухода против 28 122 приходов — ровно одна такая. Требовать
     * неравенство значило бы записать в замок неверную теорему.
     */
    for (let k = 0; k < 2; k++) {
      const arr = per('arrivalsByClass', k);
      const dep = per('departuresByClass', k);
      expect(arr).toBeGreaterThan(1_000);
      expect(Math.abs(dep - arr) / arr).toBeLessThan(0.01);
    }
  });

  it('доли уходов повторяют доли классов 0.3/0.7, а не сваливаются в один', () => {
    const d0 = per('departuresByClass', 0);
    const d1 = per('departuresByClass', 1);
    expect(d0 / (d0 + d1)).toBeCloseTo(SHARE.VIP, 2);
    expect(d1).toBeGreaterThan(0);
  });
});

describe('Ф51-Б5: ТЕРПЕНИЕ — ушедший класс перестаёт стоять в ряду', () => {
  /**
   * 🔴 Мутация «не снимать qDeadCls» ПРОШЛА все прежние замки: в сценах без
   * терпения мёртвых записей не бывает вовсе, и весь поклассовый учёт ушедших
   * не исполнялся ни разу. Здесь очередь реально тает от нетерпения.
   */
  function patienceNet(pooled: boolean): NetworkCfg {
    const net = singleStationNet({ kind: 'exponential', mean: 1 / 1.7 }, { kind: 'exponential', mean: 1 }, 2);
    const src = net.nodes.find((n) => n.kind === 'source') as { classes?: unknown; patience?: unknown };
    src.classes = [
      { id: 'VIP', share: SHARE.VIP, priority: 0, service: { kind: 'exponential', mean: TAU.VIP } },
      { id: 'MASS', share: SHARE.MASS, priority: 1, service: { kind: 'exponential', mean: TAU.MASS } },
    ];
    src.patience = { kind: 'exponential', mean: 2 };
    if (pooled) {
      (net.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' }).staffedBy = 'pool';
      net.resources = [{ id: 'R1', skills: { A: 1 } }, { id: 'R2', skills: { A: 1 } }];
    }
    return net;
  }

  for (const pooled of [false, true]) {
    const label = pooled ? 'пулевая станция (путь headLive)' : 'свои приборы (путь shiftByPriority)';
    const r = simulate(patienceNet(pooled), { seed: 20260805, warmup: 1_000, horizon: 40_000, telemetry: { bucket: 100, byClass: true } });

    it(`${label}: уходы по нетерпению реально есть`, () => {
      expect(r.abandoned!).toBeGreaterThan(500);
      const cls = r.stations[0]!.byClass!;
      expect(cls[1]!.abandonedCls!).toBeGreaterThan(cls[0]!.abandonedCls!); // страдает низший
    });

    it(`${label}: Σ qLenByClass = qLen (мёртвые сняты со СВОЕЙ полки)`, () => {
      let worst = 0;
      for (const p of r.series!) {
        const s = p.qLenByClass!.reduce((a, b) => a + b, 0);
        worst = Math.max(worst, Math.abs(s - p.qLen));
        for (const v of p.qLenByClass!) expect(v).toBeGreaterThanOrEqual(0);
      }
      expect(worst).toBeLessThan(1e-9);
    });

    it(`${label}: очередь в ряду НЕ распухает — она сходится с Lq агрегата`, () => {
      const lq = r.series!.reduce((a, p) => a + p.qLen * p.dt, 0) / r.windowLen;
      expect(lq).toBeCloseTo(r.stations[0]!.Lq, 9);
      // и поклассовая сумма — та же величина
      const lqCls = r.series!.reduce(
        (a, p) => a + p.qLenByClass!.reduce((x, v) => x + v, 0) * p.dt, 0,
      ) / r.windowLen;
      expect(lqCls).toBeCloseTo(r.stations[0]!.Lq, 9);
    });
  }
});

describe('Ф51-Б5: ВЫТЕСНЕНИЕ — прибор возвращается своему классу', () => {
  /**
   * 🔴 Мутация «не уменьшать svcNCls при вытеснении» ПРОШЛА прежние замки:
   * сцен с вытеснением среди них не было, и половина учёта приборов по классам
   * не исполнялась.
   */
  function preemptNet(): NetworkCfg {
    const net = singleStationNet({ kind: 'exponential', mean: 1 / 0.8 }, { kind: 'exponential', mean: 1 }, 1);
    const src = net.nodes.find((n) => n.kind === 'source') as { classes?: unknown };
    src.classes = [
      { id: 'СРОЧНО', share: 0.3, priority: 0, service: { kind: 'exponential', mean: 0.5 } },
      { id: 'ФОН', share: 0.7, priority: 1, service: { kind: 'exponential', mean: 1.4 } },
    ];
    (net.nodes.find((n) => n.id === 'A') as { preemption?: 'resume' }).preemption = 'resume';
    return net;
  }
  const r = simulate(preemptNet(), { seed: 777, warmup: 1_000, horizon: 60_000, telemetry: { bucket: 100, byClass: true } });

  it('вытеснения реально происходят (иначе замок купил бы невытесняющий прогон)', () => {
    expect(r.stations[0]!.preemptions!).toBeGreaterThan(1_000);
  });

  it('Σ busyByClass = busy в КАЖДОЙ точке и приборы не уходят в минус', () => {
    let worst = 0;
    for (const p of r.series!) {
      const s = p.busyByClass!.reduce((a, b) => a + b, 0);
      worst = Math.max(worst, Math.abs(s - p.busy));
      for (const v of p.busyByClass!) expect(v).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1 + 1e-9); // c = 1: больше одного прибора взяться неоткуда
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it('срочный класс держит прибор ровно столько, сколько его работы (λ_k·τ_k)', () => {
    const win = r.windowLen;
    const lam = r.series!.reduce((a, p) => a + p.arrivalsByClass![0]!, 0) / win;
    const busy = r.series!.reduce((a, p) => a + p.busyByClass![0]! * p.dt, 0) / win;
    expect(Math.abs(busy / (lam * 0.5) - 1)).toBeLessThan(0.05);
  });
});

/* ─────────────────── 3. Независимый маршрут: внешние теоремы ─────────────────── */

describe('Ф51-Б5: разрез по классам проверен ВНЕШНЕЙ теоремой', () => {
  const cfg = { seed: 20260805, warmup: 2_000, horizon: 200_000, telemetry: { bucket: 100, byClass: true } };
  const r = simulate(classesNet(), cfg);
  const pts = r.series!;
  const win = r.windowLen;
  const tot = (pick: (p: SeriesPoint) => number): number => pts.reduce((a, p) => a + pick(p), 0);

  /** ∫(величина класса k)dt / окно */
  const avgCls = (field: 'qLenByClass' | 'busyByClass', k: number): number =>
    pts.reduce((a, p) => a + p[field]![k]! * p.dt, 0) / win;

  it('ЗАКОН ЗАГРУЗКИ: среднее число приборов под классом = λ_k·τ_k', () => {
    const lamVip = tot((p) => p.arrivalsByClass![0]!) / win;
    const lamMass = tot((p) => p.arrivalsByClass![1]!) / win;
    const busyVip = avgCls('busyByClass', 0);
    const busyMass = avgCls('busyByClass', 1);
    // теория: занятые приборы класса = λ_k · E[S_k] (E[S] задан конфигом, не измерен)
    expect(busyVip).toBeCloseTo(lamVip * TAU.VIP, 1);
    expect(busyMass).toBeCloseTo(lamMass * TAU.MASS, 1);
    expect(Math.abs(busyVip / (lamVip * TAU.VIP) - 1)).toBeLessThan(0.03);
    expect(Math.abs(busyMass / (lamMass * TAU.MASS) - 1)).toBeLessThan(0.03);
    // и разрез РАЗЛИЧАЕТ классы: массовый занимает приборы в разы дольше
    expect(busyMass / busyVip).toBeGreaterThan(3);
  });

  it('ЗАКОН ЛИТТЛА ПО КЛАССУ: Lq_k из ряда = λ_k·Wq_k из агрегатов', () => {
    const byCls = r.stations[0]!.byClass!;
    for (let k = 0; k < 2; k++) {
      const lam = tot((p) => p.arrivalsByClass![k]!) / win;
      const lqSeries = avgCls('qLenByClass', k);
      const lqLittle = lam * byCls[k]!.Wq;
      // Wq агрегата — по ДОЖДАВШИМСЯ, ряд считает всех стоящих; на устойчивой
      // сцене (ρ≈0.72) расхождение обязано быть процентами, а не разами
      expect(Math.abs(lqSeries / lqLittle - 1)).toBeLessThan(0.05);
    }
  });

  it('приоритет ВИДЕН во времени: очередь VIP кратно короче очереди MASS', () => {
    const qVip = avgCls('qLenByClass', 0);
    const qMass = avgCls('qLenByClass', 1);
    expect(qMass).toBeGreaterThan(qVip * 3);
    // и общий ряд этого не показывает: он один на обоих
    const qAll = pts.reduce((a, p) => a + p.qLen * p.dt, 0) / win;
    expect(qAll).toBeCloseTo(qVip + qMass, 9);
  });
});

describe('Ф51-Б5: разрез по людям проверен занятостью из `resources`', () => {
  const cfg = { seed: 4242, warmup: 1_000, horizon: 120_000, telemetry: { bucket: 100, byResource: true } };
  const r = simulate(poolNet(), cfg);
  const pts = r.series!;

  it('Σ busyByResource = busy + blocked в каждой точке', () => {
    let worst = 0;
    for (const p of pts) {
      const s = p.busyByResource!.reduce((a, b) => a + b, 0);
      worst = Math.max(worst, Math.abs(s - (p.busy + p.blocked)));
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it('∫ по ряду = utilization человека из агрегатов (ДРУГОЙ маршрут учёта)', () => {
    for (let i = 0; i < r.resources!.length; i++) {
      const fromSeries = pts.reduce((a, p) => a + p.busyByResource![i]! * p.dt, 0) / r.windowLen;
      expect(fromSeries).toBeCloseTo(r.resources![i]!.utilization, 9);
    }
  });

  it('СМЕШАННАЯ сеть: разрез есть у пулевой станции и отсутствует у станции со своими приборами', () => {
    /**
     * 🔴 Найдено при разборе, а не тестом: сначала поле выдавалось ВСЕМ
     * станциям, и у узла со своими приборами это был массив нулей рядом с
     * ненулевым `busy` — то есть «работу не сделал никто». Инвариант
     * `Σ busyByResource = busy + blocked` там не выполнялся вовсе.
     */
    const mixed: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'OWN' },
        { id: 'OWN', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'POOL', prob: 1 }] },
        { id: 'POOL', kind: 'station', servers: 2, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R1', skills: { POOL: 1 } }, { id: 'R2', skills: { POOL: 1.2 } }],
    };
    const mr = simulate(mixed, { seed: 5, warmup: 500, horizon: 20_000, telemetry: { bucket: 100, byResource: true } });
    const own = mr.series!.filter((p) => p.node === 'OWN');
    const pooled = mr.series!.filter((p) => p.node === 'POOL');
    expect(own.length).toBeGreaterThan(50);
    for (const p of own) expect(p.busyByResource).toBeUndefined();
    // и у своей станции работа ЕСТЬ — то есть поле убрано не потому, что узел пуст
    expect(own.reduce((a, p) => a + p.busy * p.dt, 0)).toBeGreaterThan(0);
    for (const p of pooled) {
      expect(p.busyByResource).toHaveLength(2);
      expect(Math.abs(p.busyByResource!.reduce((a, b) => a + b, 0) - (p.busy + p.blocked))).toBeLessThan(1e-9);
    }
  });

  it('разрез РАЗЛИЧАЕТ людей: диспетчер грузит быстрого, и это видно', () => {
    /**
     * ЗАМЕР, а не ожидание «по здравому смыслу». Первая версия замка требовала
     * «быстрый занят МЕНЬШЕ» — оказалось наоборот: `rankResourcesForStation`
     * ставит быстрого первым, и он получает и больше заявок, и больше времени.
     * Измерено (seed 4242, окно 119 000): R1 (скорость 1.0) — 0.4334,
     * R2 (скорость 1.4) — 0.5512, при том что каждую заявку R2 делает быстрее.
     * Средняя загрузка станции 0.492 не показывает ни одного из этих чисел.
     */
    const u = r.resources!.map((x) => x.utilization);
    expect(r.resources![1]!.served).toBeGreaterThan(r.resources![0]!.served);
    expect(u[1]!).toBeGreaterThan(u[0]!);
    expect(u[1]! - u[0]!).toBeGreaterThan(0.1);
    // и ряд сходится с этим же перекосом (разрез, а не агрегат)
    const share = (i: number): number =>
      pts.reduce((a, p) => a + p.busyByResource![i]! * p.dt, 0) / r.windowLen;
    expect(share(1)).toBeGreaterThan(share(0));
  });
});

/* ─────────────────── 4. Jidoka и бюджет ─────────────────── */

describe('Ф51-Б5: отказ ГРОМКИЙ, а не тихий ряд без разреза', () => {
  const cfg = { seed: 1, warmup: 0, horizon: 2_000 };

  it('byClass без классов — ошибка (иначе просили разбивку и не узнали)', () => {
    expect(() => simulate(tandem(), { ...cfg, telemetry: { bucket: 50, byClass: true } }))
      .toThrow(/byClass.*нет классов заявок/s);
  });

  it('byResource без пула — ошибка', () => {
    expect(() => simulate(tandem(), { ...cfg, telemetry: { bucket: 50, byResource: true } }))
      .toThrow(/byResource.*нет пула/s);
  });
});

describe('Ф51-Б5: бюджет считает ВЕС точки, а не штуки', () => {
  /** 16 классов на одной станции: точка весит 1 + 4·16 = 65 чисел. */
  function manyClasses(): NetworkCfg {
    const net = singleStationNet({ kind: 'exponential', mean: 1 / 1.2 }, { kind: 'exponential', mean: 1 }, 2);
    const src = net.nodes.find((n) => n.kind === 'source') as { classes?: unknown };
    src.classes = Array.from({ length: 16 }, (_, i) => ({ id: `C${i}`, share: 1 / 16, priority: i }));
    return net;
  }

  it('бакет, который БЕЗ разреза проходит, С разрезом отбивается по потолку', () => {
    // 300 000 точек: под потолком 500 000 без разреза, 19.5 млн значений с ним
    const run = { seed: 1, warmup: 0, horizon: 300_000 };
    expect(() => simulate(manyClasses(), { ...run, telemetry: { bucket: 1 } })).not.toThrow();
    expect(() => simulate(manyClasses(), { ...run, telemetry: { bucket: 1, byClass: true } }))
      .toThrow(/потолок 500000/);
  });

  it('в сообщении названы и вес точки, и способ починки', () => {
    try {
      simulate(manyClasses(), { seed: 1, warmup: 0, horizon: 300_000, telemetry: { bucket: 1, byClass: true } });
      expect.unreachable('ожидался отказ по потолку');
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toMatch(/65 на точку/);
      expect(msg).toMatch(/выключи разрезы/);
    }
  });
});
