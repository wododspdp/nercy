/**
 * Ф53 — ДОРОГА В КОНСТРУКТОРЕ: схема, валидация и стык с движком.
 *
 * Проверяется не «поле добавили», а что сеть с дорогой ДОХОДИТ до движка и даёт
 * там ту же физику, что прямой конфиг: M/G/∞, среднее в пути = λ·E[S]. Между
 * схемой конструктора и ядром лежит `toNetworkCfg` — ровно то место, где фича
 * может остаться формально живой и фактически недостижимой.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { mgInfinity } from '@ops/analytic';
import { toNetworkCfg, validateSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const RUN = { seed: 20260811, warmup: 2_000, horizon: 60_000 };

/** Станция, а за ней дорога до стока. */
function netWithRoad(meanTime: number, cv: number): SandboxNet {
  return {
    source: { lambda: 0.8, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'ROAD', prob: 1 }] },
    ],
    transits: [
      { id: 'ROAD', label: 'плечо доставки', meanTime, cv, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
}

const errorsOf = (net: SandboxNet): string[] =>
  validateSandbox(net).filter((i) => i.severity === 'error').map((i) => i.text);

describe('Ф53: сеть с дорогой валидна и доезжает до движка', () => {
  it('честная сеть — ошибок нет', () => {
    expect(errorsOf(netWithRoad(5, 0.5))).toEqual([]);
  });

  it('🔴 ребро В дорогу не считается «ребром в несуществующий узел»', () => {
    // без транзитов в списке известных id станция S1 не смогла бы указать на ROAD
    const errs = errorsOf(netWithRoad(5, 0.5));
    expect(errs.join(' ')).not.toContain('несуществующий узел');
  });

  it('🔴 физика через конструктор — та же M/G/∞, что у прямого конфига', () => {
    const r = simulate(toNetworkCfg(netWithRoad(5, 0.5)), RUN);
    const t = r.transits![0]!;
    expect(t.id).toBe('ROAD');
    const ref = mgInfinity(0.8, 5);
    expect(t.inTransitMean).toBeGreaterThan(ref.L * 0.9);
    expect(t.inTransitMean).toBeLessThan(ref.L * 1.1);
  });

  it('дорога НЕ появляется среди станций — у неё нет ни ρ, ни очереди', () => {
    const r = simulate(toNetworkCfg(netWithRoad(5, 0.5)), RUN);
    expect(r.stations.map((s) => s.id)).toEqual(['S1']);
  });

  it('сеть без транзитов остаётся прежней — поля в результате нет', () => {
    const plain: SandboxNet = {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    expect(simulate(toNetworkCfg(plain), RUN).transits).toBeUndefined();
  });
});

describe('🔴 Ф53: кривая дорога падает ГРОМКО, а не молча глотает поток', () => {
  it('нет исходящих рёбер — заявки уехали бы навсегда', () => {
    const net = netWithRoad(5, 0.5);
    net.transits![0]!.out = [];
    expect(errorsOf(net).join(' ')).toContain('не вернутся');
  });

  it('нулевое время в пути — это не дорога, а ребро', () => {
    expect(errorsOf(netWithRoad(0, 0.5)).join(' ')).toContain('время в пути');
  });

  it('отрицательный разброс', () => {
    expect(errorsOf(netWithRoad(5, -1)).join(' ')).toContain('cv');
  });

  it('ребро дороги в пустоту', () => {
    const net = netWithRoad(5, 0.5);
    net.transits![0]!.out = [{ to: 'НЕТ-ТАКОГО', prob: 1 }];
    expect(errorsOf(net).join(' ')).toContain('несуществующий узел');
  });

  it('вероятности выхода не складываются в единицу', () => {
    const net = netWithRoad(5, 0.5);
    net.transits![0]!.out = [{ to: SANDBOX_SINK, prob: 0.5 }];
    expect(errorsOf(net).join(' ')).toContain('≠ 1');
  });

  it('id дороги занят станцией', () => {
    const net = netWithRoad(5, 0.5);
    net.transits![0]!.id = 'S1';
    expect(errorsOf(net).join(' ')).toContain('занят станцией');
  });

  it('две дороги с одним id', () => {
    const net = netWithRoad(5, 0.5);
    net.transits!.push({ ...net.transits![0]! });
    expect(errorsOf(net).join(' ')).toContain('дублирующийся');
  });
});

describe('🔴 Ф53: урок фазы виден на сети конструктора', () => {
  it('дорога добавляет время прохода, но НЕ трогает загрузку станции', () => {
    const withRoad = simulate(toNetworkCfg(netWithRoad(5, 0.5)), RUN);
    const plain: SandboxNet = {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const noRoad = simulate(toNetworkCfg(plain), RUN);
    const a = noRoad.stations[0]!;
    const b = withRoad.stations[0]!;
    expect(b.rho).toBeCloseTo(a.rho, 10);
    expect(b.Lq).toBeCloseTo(a.Lq, 10);
    // а время прохода выросло примерно на плечо
    expect(withRoad.leadMean - noRoad.leadMean).toBeGreaterThan(4.5);
    expect(withRoad.leadMean - noRoad.leadMean).toBeLessThan(5.5);
  });
});
