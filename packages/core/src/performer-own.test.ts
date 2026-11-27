/**
 * U2-П2 (Б-505) — СКОРОСТЬ И ФОРМА ВРЕМЕНИ ПО ИСПОЛНИТЕЛЮ, правило выбора свободного «дольше всех без работы».
 * Судьи — внешние формулы:
 *  - один человек со СВОЕЙ формой «ровно 0,5» на станции exp(1) при λ = 1: M/D/1, Поллачек–Хинчин
 *    Wq = λ·E[S²]/(2(1−ρ)) = 1·0,25/(2·0,5) = 0,25; без своей формы при навыке 2 — M/M/1: Wq = ρ/(μ−λ) = 0,5;
 *  - «дольше всех без работы» при равных скоростях — та же M/M/2 (Эрланг C): Wq = 0,675 (выбор среди одинаковых
 *    людей очередь не меняет);
 *  - при лёгкой нагрузке «быстрые первыми» отдаёт почти всё быстрому, «дольше всех без работы» — поровну.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult, type ResourceCfg } from './sim.js';

const LONG = { seed: 20261126, warmup: 2000, horizon: 202000 };

function one(res: ResourceCfg, gap = 1, extra: Record<string, unknown> = {}): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: gap }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }], ...extra } as NetworkCfg['nodes'][number],
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [res],
  };
}
function two(dispatch?: Record<string, unknown>, speedB = 1, gap = 1, mean = 1.2): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: gap }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean }, out: [{ to: 'SINK', prob: 1 }], ...(dispatch ? { dispatch } : {}) } as NetworkCfg['nodes'][number],
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'A', skills: { S: 1 } }, { id: 'B', skills: { S: speedB } }],
  };
}
const served = (r: RunResult, id: string) => r.resources!.find((x) => x.id === id)!.served;

describe('U2-П2: своя форма времени человека (serviceAt)', () => {
  it('своя форма «ровно 0,5» — M/D/1: Wq ≈ 0,25; без неё при навыке 2 — M/M/1: Wq ≈ 0,5', () => {
    const own = simulate(one({ id: 'P', skills: { S: 2 }, serviceAt: { S: { kind: 'deterministic', mean: 0.5 } } }), LONG);
    const plain = simulate(one({ id: 'P', skills: { S: 2 } }), LONG);
    expect(Math.abs(own.stations[0]!.Wq - 0.25)).toBeLessThan(0.02);
    expect(Math.abs(plain.stations[0]!.Wq - 0.5)).toBeLessThan(0.04);
  });

  it('пустая своя форма — те же числа до бита, что без поля', () => {
    const none = simulate(two(undefined, 2), LONG);
    const empty = simulate({ ...two(undefined, 2), resources: [{ id: 'A', skills: { S: 1 }, serviceAt: {} }, { id: 'B', skills: { S: 2 } }] }, LONG);
    expect(empty.leadTimes).toEqual(none.leadTimes);
  });

  it('темп по времени суток умножает и своё время: темп ×2 круглосуточно = форма 1,0 (M/D/1 ρ=0,5 при λ=0,5)', () => {
    const pace = { steps: [{ until: 24, factor: 2 }], period: 24 };
    const paced = simulate(one({ id: 'P', skills: { S: 2 }, serviceAt: { S: { kind: 'deterministic', mean: 0.5 } } }, 2, { servicePace: pace }), LONG);
    const ref = simulate(one({ id: 'P', skills: { S: 2 }, serviceAt: { S: { kind: 'deterministic', mean: 1 } } }, 2), LONG);
    // одинаковая физика: длительность 1 у обеих (0,5 × темп 2 и 1 без темпа) — Wq = 0,5·1/(2·0,5) = 0,5
    expect(Math.abs(paced.stations[0]!.Wq - ref.stations[0]!.Wq)).toBeLessThan(1e-9);
    expect(Math.abs(ref.stations[0]!.Wq - 0.5)).toBeLessThan(0.04);
  });

  it('своя форма, совпадающая с «время станции ÷ навык» (детерминированная станция), — те же числа до бита', () => {
    const det = (serviceAt?: ResourceCfg['serviceAt']): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'deterministic', mean: 1.2 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'A', skills: { S: 1 } }, { id: 'B', skills: { S: 2 }, ...(serviceAt ? { serviceAt } : {}) }],
    });
    const plain = simulate(det(), LONG);
    const own = simulate(det({ S: { kind: 'deterministic', mean: 0.6 } }), LONG);
    expect(own.leadTimes).toEqual(plain.leadTimes);
  });

  it('проверки — отказ до прогона', () => {
    const run = (r: ResourceCfg, extra?: (n: NetworkCfg) => void) => () => {
      const n = one(r);
      extra?.(n);
      simulate(n, { seed: 1, warmup: 0, horizon: 100 });
    };
    expect(run({ id: 'P', skills: { S: 1 }, serviceAt: { X: { kind: 'exponential', mean: 1 } } })).toThrow(/навыка на эту станцию нет/);
    expect(run({ id: 'P', skills: { S: 1 }, serviceAt: { S: { kind: 'exponential', mean: -1 } } })).toThrow(/своя форма времени на «S»/);
    expect(run({ id: 'P', skills: { S: 1 }, serviceAt: { S: { kind: 'gamma', mean: 1, cv: -1 } } })).toThrow(/своя форма времени на «S»/);
    expect(run({ id: 'P', skills: { S: 1 }, serviceAt: [] as unknown as ResourceCfg['serviceAt'] })).toThrow(/объект «станция → распределение»/);
    expect(run({ id: 'P', skills: { S: 1 }, serviceAt: { S: { kind: 'exponential', mean: 1 } } }, (n) => {
      (n.nodes[0] as { classes?: unknown }).classes = [{ id: 'x', share: 1, priority: 1, service: { kind: 'exponential', mean: 2 } }];
    })).toThrow(/своим временем типа заявок «x»/);
  });
});

describe('U2-П2: раздача «дольше всех без работы» (dispatch idle)', () => {
  it('равные скорости — та же M/M/2 (Эрланг C): Wq ≈ 0,675', () => {
    const r = simulate(two({ mode: 'idle' }), LONG);
    expect(Math.abs(r.stations[0]!.Wq - 0.675)).toBeLessThan(0.05);
  });

  it('лёгкая нагрузка, B втрое быстрее: по умолчанию почти всё у B, «дольше всех без работы» — поровну', () => {
    const def = simulate(two(undefined, 3, 5), LONG);
    const idle = simulate(two({ mode: 'idle' }, 3, 5), LONG);
    const shareB = (r: RunResult) => served(r, 'B') / (served(r, 'A') + served(r, 'B'));
    expect(shareB(def)).toBeGreaterThan(0.85);
    // не ровно 0,5: когда заняты оба, работу берёт освободившийся первым, а быстрый освобождается раньше (замер 0,536)
    expect(Math.abs(shareB(idle) - 0.5)).toBeLessThan(0.06);
  });

  it('по очереди: при лёгкой нагрузке следующую работу берёт ДРУГОЙ (дольше без работы), а не только что освободившийся', () => {
    // равные люди, λ = 0,2 (оба почти всегда свободны): «дольше всех без работы» чередует A, B, A…; доля «тот же, что
    // в прошлый раз» — только когда второй занят (≈ ρ ≈ 0,24). Без правила («быстрые первыми» при равенстве — ранг) — почти всегда тот же
    const by = (d?: Record<string, unknown>) => simulate(two(d, 1, 5), { ...LONG, horizon: 52000, telemetry: { bucket: 50000, eventLog: true } })
      .eventLog!.filter((e) => e.node === 'S').sort((a, b) => a.start - b.start).map((e) => e.by);
    const same = (xs: Array<string | undefined>) => xs.slice(1).filter((x, i) => x === xs[i]).length / (xs.length - 1);
    expect(same(by({ mode: 'idle' }))).toBeLessThan(0.35);
    expect(same(by())).toBeGreaterThan(0.6); // замер 0,69
  });

  it('несколько дел в руках — отказ до прогона', () => {
    const n = two({ mode: 'idle' });
    n.resources![0] = { id: 'A', skills: { S: 1 }, concurrency: 2 };
    expect(() => simulate(n, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/нескольких делах в руках/);
  });
});
