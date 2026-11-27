import { describe, it, expect } from 'vitest';
import { replicate, type NetworkCfg, type StationCfg, type Edge } from '@ops/core';
import { expectedAttempts, dlqShare } from '@ops/analytic';
import {
  SANDBOX_DLQ,
  SANDBOX_SINK,
  SANDBOX_PRESETS,
  SANDBOX_EVENT_BUDGET,
  estimateEventCount,
  effectiveRetryProb,
  exportSandbox,
  importSandbox,
  toNetworkCfg,
  validateSandbox,
  visitRatios,
  type SandboxNet,
} from './sandbox.js';

/** A failure self-loop: S1 → SINK (1−p) / S1 → S1 (p, with a retry policy). */
function loopNet(p: number, maxAttempts: number): SandboxNet {
  return {
    source: { lambda: 0.4, cv: 1 },
    stations: [
      {
        id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1,
        out: [
          { to: SANDBOX_SINK, prob: 1 - p },
          { to: 'S1', prob: p, retry: { maxAttempts, backoff: { kind: 'const', delay: 0.5 } } },
        ],
      },
    ],
  };
}

describe('Ф29 конструктор: политика повторов в потоковой алгебре', () => {
  it('visit ratio с конечными попытками = E[N] замкнутой формы (а не 1/(1−p))', () => {
    const p = 0.3;
    const m = 3;
    const v = visitRatios(loopNet(p, m))['S1']!;
    expect(v).toBeCloseTo(expectedAttempts(p, m + 1), 10); // 1.417
    expect(v).toBeLessThan(1 / (1 - p)); // an infinite loop would give 1.4286 — an overstatement
  });

  it('чем больше попыток, тем ближе к бесконечной петле — и тем меньше уходит в DLQ', () => {
    const p = 0.4;
    const v2 = visitRatios(loopNet(p, 2))['S1']!;
    const v10 = visitRatios(loopNet(p, 10))['S1']!;
    expect(v2).toBeLessThan(v10);
    expect(v10).toBeCloseTo(1 / (1 - p), 3);
    expect(dlqShare(p, 3)).toBeGreaterThan(dlqShare(p, 11));
  });

  it('p_eff вырождается в p там, где повторов нет', () => {
    expect(effectiveRetryProb(0, 5)).toBe(0);
    expect(effectiveRetryProb(0.25, 1)).toBeCloseTo(0.2, 10); // 1 − 1/(1+0.25) = 0.2
  });
});

describe('Ф29 конструктор (ревью): коррекция только для само-петли', () => {
  /** A → B with a policy; B has eight servers and cannot fail — there is no leak into the DLQ at all. */
  const directNet = (prob: number, maxAttempts: number): SandboxNet => ({
    source: { lambda: 0.5, cv: 1 },
    stations: [
      {
        id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 2,
        out: [
          { to: SANDBOX_SINK, prob: 1 - prob },
          { to: 'B', prob, retry: { maxAttempts } },
        ],
      },
      { id: 'B', serviceMean: 0.2, serviceCv: 1, servers: 8, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  });

  it('на прямом ребре visit ratio = prob, а не заниженный p_eff', () => {
    // substituting p_eff there understated downstream λ and ρ by up to 47%
    for (const [p, m] of [[0.6, 1], [0.9, 1], [0.5, 2]] as const) {
      expect(visitRatios(directNet(p, m))['B']!).toBeCloseTo(p, 10);
    }
  });

  it('DES подтверждает: заниженной аналитики больше нет и потерь тоже нет', () => {
    const net = directNet(0.6, 1);
    const rs = replicate(toNetworkCfg(net), { seed: 2024, R: 6, warmup: 2_000, horizon: 60_000 });
    const vDes = rs.reduce((a, r) => a + (r.stations.find((s) => s.id === 'B')?.served ?? 0), 0) /
      rs.reduce((a, r) => a + r.arrivals, 0);
    expect(rs.every((r) => r.dlqCount === 0 && r.retry.rejected === 0)).toBe(true);
    expect(Math.abs(vDes - visitRatios(net)['B']!) / vDes).toBeLessThan(0.05); // the divergence was 37.6%
  });

  it('само-петля коррекцию сохраняет (там prob — вероятность ОТКАЗА)', () => {
    expect(visitRatios(loopNet(0.3, 3))['S1']!).toBeCloseTo(expectedAttempts(0.3, 4), 10);
  });

  it('повторы в узел с конечным буфером получают предупреждение об оверлее', () => {
    const net = directNet(0.6, 3);
    net.stations[1]!.inputCap = 2;
    const issues = validateSandbox(net);
    expect(issues.some((i) => i.severity === 'warn' && i.text.includes('оверлей их не видит'))).toBe(true);
  });
});

describe('Ф29 конструктор (ревью): бюджет событий видит повторы', () => {
  it('сеть с лавиной повторов больше не проскакивает гейт', () => {
    // the estimate understated the load by a factor of 13 — the network passed validation and gave
    // ~8 M events at a budget of 2 M (a risk of a tab freeze)
    const net: SandboxNet = {
      source: { lambda: 5, cv: 1 },
      stations: [
        {
          id: 'GATE', serviceMean: 0.1, serviceCv: 1, servers: 16,
          out: [{ to: 'API', prob: 1, retry: { maxAttempts: 50, backoff: { kind: 'const', delay: 0.001 } } }],
        },
        { id: 'API', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const run = { horizon: 8_000, replications: 5 };
    expect(estimateEventCount(net, run.horizon, run.replications)).toBeGreaterThan(SANDBOX_EVENT_BUDGET);
    expect(validateSandbox(net, run).some((i) => i.severity === 'error' && i.text.includes('слишком тяжёлая'))).toBe(true);
  });

  it('обычная сеть с редкими повторами гейт проходит', () => {
    const net = loopNet(0.2, 3);
    expect(validateSandbox(net, { horizon: 8_000, replications: 5 }).filter((i) => i.severity === 'error')).toHaveLength(0);
  });
});

describe('Ф29 конструктор: мост в движок', () => {
  it('узел DLQ появляется вместе с политикой и прокидывается в ребро', () => {
    const cfg: NetworkCfg = toNetworkCfg(loopNet(0.3, 3));
    expect(cfg.nodes.some((n) => n.kind === 'dlq' && n.id === SANDBOX_DLQ)).toBe(true);
    const st = cfg.nodes.find((n) => n.id === 'S1') as StationCfg;
    const back = st.out.find((e: Edge) => e.to === 'S1')!;
    expect(back.retry).toEqual({ maxAttempts: 3, dlq: SANDBOX_DLQ, backoff: { kind: 'const', delay: 0.5 } });
  });

  it('сеть без повторов не обзаводится DLQ (обратная совместимость)', () => {
    const plain: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    expect(toNetworkCfg(plain).nodes.some((n) => n.kind === 'dlq')).toBe(false);
  });

  it('DES на построенной сети подтверждает долю DLQ из формулы', () => {
    const p = 0.35;
    const m = 2;
    const rs = replicate(toNetworkCfg(loopNet(p, m)), { seed: 515, R: 6, warmup: 2_000, horizon: 40_000 });
    const share = rs.reduce((a, r) => a + r.dlqCount, 0) / rs.reduce((a, r) => a + r.arrivals, 0);
    const expected = dlqShare(p, m + 1); // 0.35³ ≈ 0.0429
    const n = rs.reduce((a, r) => a + r.arrivals, 0);
    const se = Math.sqrt((expected * (1 - expected)) / n);
    expect(Math.abs(share - expected)).toBeLessThan(3 * se);
  });
});

describe('Ф29 конструктор: валидация и пресет', () => {
  it('повторы без паузы получают предупреждение, а не молчание', () => {
    const net = loopNet(0.3, 3);
    net.stations[0]!.out[1]!.retry = { maxAttempts: 3 }; // without backoff
    const issues = validateSandbox(net);
    expect(issues.some((i) => i.severity === 'warn' && i.text.includes('сгорают в один момент'))).toBe(true);
    expect(issues.filter((i) => i.severity === 'error')).toHaveLength(0);
  });

  it('мусор в политике блокирует прогон', () => {
    const bad = loopNet(0.3, 3);
    bad.stations[0]!.out[1]!.retry = { maxAttempts: 0 };
    expect(validateSandbox(bad).some((i) => i.severity === 'error')).toBe(true);
    const bad2 = loopNet(0.3, 3);
    bad2.stations[0]!.out[1]!.retry = { maxAttempts: 3, backoff: { kind: 'expo', base: 0 } };
    expect(validateSandbox(bad2).some((i) => i.severity === 'error')).toBe(true);
  });

  it('пресет «Retry storm» валиден и показывает лавину отказов', () => {
    const preset = SANDBOX_PRESETS.find((p) => p.id === 'preset-retry-storm')!;
    const net = preset.make();
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toHaveLength(0);

    const cfg = { seed: 4711, R: 6, warmup: 2_000, horizon: 30_000 };
    const storm = replicate(toNetworkCfg(net), cfg);
    // the cure: the same setup with exponential backoff and full jitter
    const cured = structuredClone(net) as SandboxNet;
    cured.stations[0]!.out[0]!.retry = {
      maxAttempts: 4,
      backoff: { kind: 'expo', base: 1, factor: 2, cap: 16, jitter: 'full' },
    };
    const fixed = replicate(toNetworkCfg(cured), cfg);

    const dlqOf = (rs: typeof storm): number =>
      rs.reduce((a, r) => a + r.dlqCount, 0) / rs.reduce((a, r) => a + r.arrivals, 0);
    expect(dlqOf(storm)).toBeGreaterThan(0.1);
    expect(dlqOf(fixed)).toBeLessThan(dlqOf(storm) / 1.5);
  });
});

describe('Ф29 конструктор: сохранность при экспорте', () => {
  it('политика повторов переживает экспорт→импорт', () => {
    const net = loopNet(0.3, 4);
    net.stations[0]!.out[1]!.retry = {
      maxAttempts: 4,
      backoff: { kind: 'expo', base: 0.5, factor: 3, cap: 10, jitter: 'full' },
    };
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.stations[0]!.out[1]!.retry).toEqual(net.stations[0]!.out[1]!.retry);
    // and the physics is the same: the network after a round trip builds the same engine config
    expect(toNetworkCfg(back)).toEqual(toNetworkCfg(net));
  });

  it('битая политика в импорте — понятная ошибка, а не тихая потеря', () => {
    const raw = JSON.stringify({
      source: { lambda: 0.5, cv: 1 },
      stations: [
        {
          id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1,
          out: [
            { to: SANDBOX_SINK, prob: 0.7 },
            { to: 'S1', prob: 0.3, retry: { maxAttempts: 3, backoff: { kind: 'linear', delay: 1 } } },
          ],
        },
      ],
    });
    expect(() => importSandbox(raw)).toThrow(/backoff.kind/);
  });
});
