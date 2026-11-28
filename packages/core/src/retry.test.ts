import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RetryPolicy, type Backoff } from './sim.js';
import { replicate } from './replicate.js';
import { expectedAttempts, dlqShare } from '@ops/analytic';

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const sdOf = (xs: number[]): number => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (xs.length - 1));
};

/**
 * DLQ and retry policy.
 *
 * The reference here is the closed forms of `@ops/analytic/retry` (geometry of the number of attempts);
 * the DES arrives at the same numbers by a completely different route. Semantics mapping:
 * in a failure loop `A → A` the initial service does NOT traverse the edge, so
 * the number of processing attempts = `maxAttempts + 1`.
 */

/** SRC → A(μ=1); with probability p the service fails → retry along the edge A→A. */
function retryLoopNet(lambda: number, pFail: number, policy: RetryPolicy, servers = 1): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'A' },
      {
        id: 'A',
        kind: 'station',
        servers,
        service: { kind: 'exponential', mean: 1 },
        out: [
          { to: 'SINK', prob: 1 - pFail },
          { to: 'A', prob: pFail, retry: policy },
        ],
      },
      { id: 'SINK', kind: 'sink' },
      { id: 'DLQ', kind: 'dlq' },
    ],
  };
}

describe('Ф29: сохранение потока — ничего не теряется тихо', () => {
  it('вход = выход + DLQ (закрытый прогон, ни одной пропавшей сущности)', () => {
    const net = retryLoopNet(0.6, 0.4, { maxAttempts: 2, dlq: 'DLQ' });
    // limit + a long horizon: by the end of the window the system is empty, the balance must hold EXACTLY
    (net.nodes[0] as { limit?: number }).limit = 500;
    const r = simulate(net, { seed: 7, warmup: 0, horizon: 200_000 });
    expect(r.arrivals).toBe(500);
    expect(r.dropped).toBe(0);
    expect(r.departures + r.dlqCount).toBe(500);
    expect(r.dlqCount).toBeGreaterThan(0); // "dead DLQ" trap — at p=0.4 and 3 attempts this is ~6.4%
    expect(r.dlq).toEqual([{ id: 'DLQ', count: r.dlqCount }]);
  });

  it('предохранитель maxVisits больше не теряет молча: сущность видна в DLQ', () => {
    const net = retryLoopNet(0.5, 0.9, { maxAttempts: 50, dlq: 'DLQ' });
    (net.nodes[0] as { limit?: number }).limit = 200;
    const withDlq = simulate(net, {
      seed: 11, warmup: 0, horizon: 200_000, maxVisits: 5, dlqOnMaxVisits: 'DLQ',
    });
    const silent = simulate(net, { seed: 11, warmup: 0, horizon: 200_000, maxVisits: 5 });
    expect(silent.dropped).toBeGreaterThan(0); // old behaviour: silent loss
    expect(withDlq.dropped).toBe(0);
    expect(withDlq.dlqCount).toBe(silent.dropped + silent.dlqCount);
  });
});

describe('Ф29 (ревью): счётчик считает неудачи ПОДРЯД, а не за всю жизнь', () => {
  /**
   * `SRC → A`, an edge `A → B` with a policy (B physically cannot refuse:
   * 4 servers, buffer ∞); from B half goes back to A for rework.
   * While the counter accumulated over the whole lifetime, an item went to the DLQ
   * after maxAttempts successful deliveries without meeting A SINGLE refusal.
   */
  const reworkNet: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 4 }, route: 'A', limit: 2000 },
      {
        id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 },
        out: [{ to: 'B', prob: 1, retry: { maxAttempts: 2, dlq: 'DLQ' } }],
      },
      {
        id: 'B', kind: 'station', servers: 4, service: { kind: 'exponential', mean: 0.2 },
        out: [{ to: 'A', prob: 0.5 }, { to: 'SINK', prob: 0.5 }],
      },
      { id: 'SINK', kind: 'sink' },
      { id: 'DLQ', kind: 'dlq' },
    ],
  };

  it('без единого отказа приёма в DLQ не попадает никто', () => {
    const r = simulate(reworkNet, { seed: 909, warmup: 0, horizon: 500_000 });
    expect(r.retry.rejected).toBe(0); // physically nobody can refuse
    expect(r.dlqCount).toBe(0); // ← before the fix 26.3% of items ended up here
    expect(r.departures).toBe(2000);
  });

  it('успех прерывает серию: доставка в другой узел обнуляет счётчик', () => {
    const r = simulate(reworkNet, { seed: 909, warmup: 0, horizon: 500_000 });
    // all attempts succeed and all are first ones: the streak never lived to a second attempt
    expect(r.retry.succeeded).toBe(r.retry.attempts);
    expect(r.retry.successByAttempt[1] ?? 0).toBe(0);
    expect(r.retry.exhausted).toBe(0);
  });
});

describe('Ф29 (ревью): тождество метрик и честность счётчиков', () => {
  const stormish: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.9 }, route: 'GATE' },
      {
        id: 'GATE', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 0.2 },
        out: [{ to: 'API', prob: 1, retry: { maxAttempts: 4, dlq: 'DLQ' } }],
      },
      { id: 'API', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, inputCap: 2, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
      { id: 'DLQ', kind: 'dlq' },
    ],
  };

  it('attempts = succeeded + rejected ТОЧНО: исчерпание проходом не является', () => {
    const r = simulate(stormish, { seed: 31337, warmup: 2_000, horizon: 40_000 });
    // a pass that never happened used to be counted here too, and "attempts per item"
    // in the UI was overstated by exactly the DLQ share
    expect(r.retry.attempts).toBe(r.retry.succeeded + r.retry.rejected);
    expect(r.retry.exhausted).toBe(r.dlqCount);
    expect(r.retry.exhausted).toBeGreaterThan(0);
  });

  it('успехи по попыткам суммируются в succeeded (ни один исход не потерян)', () => {
    const r = simulate(stormish, { seed: 31337, warmup: 2_000, horizon: 40_000 });
    expect(r.retry.successByAttempt.reduce((a, b) => a + b, 0)).toBe(r.retry.succeeded);
  });

  it('ребро прямо в DLQ работает без политики, а с политикой отбивается как бессмыслица', () => {
    // such a pair broke the outcome identity. A deliberate drop to the DLQ is legitimate —
    // but there is nothing to retry on an edge that leads to the dead-letter queue ANYWAY
    const mk = (withRetry: boolean): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'A', limit: 500 },
        {
          id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 },
          out: [
            { to: 'SINK', prob: 0.5 },
            withRetry
              ? { to: 'DLQ', prob: 0.5, retry: { maxAttempts: 3, dlq: 'DLQ' } }
              : { to: 'DLQ', prob: 0.5 },
          ],
        },
        { id: 'SINK', kind: 'sink' },
        { id: 'DLQ', kind: 'dlq' },
      ],
    });
    expect(() => simulate(mk(true), { seed: 77, warmup: 0, horizon: 1_000 })).toThrow(/бессмысленна/);
    const r = simulate(mk(false), { seed: 77, warmup: 0, horizon: 200_000 });
    expect(r.departures + r.dlqCount).toBe(500);
    expect(r.dlqCount).toBeGreaterThan(0);
    expect(r.retry.attempts).toBe(0);
  });

  it('фиксированная пауза реально удерживает заявку ровно на своё время', () => {
    // the mutation "the const delay is ignored" used to go unnoticed:
    // backoffTime is now pinned as a NUMBER via the closed form
    const p = 0.4;
    const m = 3;
    const delay = 0.7;
    const net = retryLoopNet(0.3, p, { maxAttempts: m, dlq: 'DLQ', backoff: { kind: 'const', delay } });
    const r = simulate(net, { seed: 4040, warmup: 0, horizon: 300_000 });
    // in a loop every pass pays the delay: E[Σdelay] per item = delay·E[passes]
    const perEntity = r.retry.backoffTime / r.arrivals;
    const expected = delay * (expectedAttempts(p, m + 1) - (1 - dlqShare(p, m + 1)));
    expect(Math.abs(perEntity - expected) / expected).toBeLessThan(0.05);
  });

  it('джиттер реально случайный: паузы различаются, а не равны половине потолка', () => {
    // the mutation "jitter → capped·0.5" preserved the mean and went unnoticed
    const mk = (jitter: 'none' | 'full'): number[] => {
      const net = retryLoopNet(0.5, 0.5, {
        maxAttempts: 1, dlq: 'DLQ', backoff: { kind: 'expo', base: 2, factor: 1, jitter },
      });
      return replicate(net, { seed: 8181, R: 6, warmup: 0, horizon: 20_000 }).map((r) => r.retry.backoffTime / r.retry.attempts);
    };
    const noJitter = mk('none');
    const full = mk('full');
    // without jitter the delay is deterministic: exactly the base in every replication
    expect(Math.abs(mean(noJitter) - 2)).toBeLessThan(0.02);
    expect(sdOf(noJitter)).toBeLessThan(0.01);
    // with full jitter the mean ≈ half the base — but, unlike the "capped·0.5" substitution,
    // individual delays are SPREAD: the spread across replications is an order of magnitude higher
    expect(Math.abs(mean(full) - 1)).toBeLessThan(0.1);
    expect(sdOf(full)).toBeGreaterThan(10 * sdOf(noJitter));
  });

  it('первичная доставка в другой узел паузу не платит, само-петля — платит', () => {
    // a charge on the happy path. The target cannot refuse → there are no retries at all
    const direct: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'A', limit: 300 },
        {
          id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 },
          out: [{ to: 'B', prob: 1, retry: { maxAttempts: 5, dlq: 'DLQ', backoff: { kind: 'const', delay: 5 } } }],
        },
        { id: 'B', kind: 'station', servers: 8, service: { kind: 'exponential', mean: 0.1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
        { id: 'DLQ', kind: 'dlq' },
      ],
    };
    const r = simulate(direct, { seed: 5150, warmup: 0, horizon: 200_000 });
    expect(r.retry.rejected).toBe(0);
    expect(r.retry.backoffTime).toBe(0); // ← previously 100% of traffic paid +5 to lead time
    const loop = simulate(
      retryLoopNet(0.3, 0.4, { maxAttempts: 3, dlq: 'DLQ', backoff: { kind: 'const', delay: 5 } }),
      { seed: 5150, warmup: 0, horizon: 60_000 },
    );
    expect(loop.retry.backoffTime).toBeGreaterThan(0); // in a loop any pass is already a retry
  });
});

describe('Ф29 (ревью): битая конфигурация падает громко, а не глотает заявки', () => {
  it('retry-ребро в несуществующий узел — ошибка, а не вечный фантомный WIP', () => {
    const ghost: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'A', limit: 300 },
        {
          id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 },
          out: [{ to: 'GHOST', prob: 1, retry: { maxAttempts: 2, dlq: 'DLQ' } }],
        },
        { id: 'SINK', kind: 'sink' },
        { id: 'DLQ', kind: 'dlq' },
      ],
    };
    expect(() => simulate(ghost, { seed: 1, warmup: 0, horizon: 10_000 })).toThrow(/несуществующий узел/);
  });

  it('политика, ссылающаяся на не-DLQ, отбивается на старте', () => {
    const bad = (dlq: string): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'A' },
        {
          id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 },
          out: [{ to: 'SINK', prob: 0.7 }, { to: 'A', prob: 0.3, retry: { maxAttempts: 2, dlq } }],
        },
        { id: 'SINK', kind: 'sink' },
        { id: 'DLQ', kind: 'dlq' },
      ],
    });
    expect(() => simulate(bad('NO_SUCH_NODE'), { seed: 1, warmup: 0, horizon: 5_000 })).toThrow(/kind:'dlq'/);
    expect(() => simulate(bad('A'), { seed: 1, warmup: 0, horizon: 5_000 })).toThrow(/kind:'dlq'/); // a station is not a dead-letter queue
    expect(() => simulate(bad('DLQ'), { seed: 1, warmup: 0, horizon: 5_000 })).not.toThrow();
  });
});

describe('Ф29: DES сходится с замкнутой формой повторов', () => {
  const lambda = 0.4;
  const pFail = 0.3;
  const maxAttempts = 3; // → 4 processing attempts

  const results = replicate(retryLoopNet(lambda, pFail, { maxAttempts, dlq: 'DLQ' }), {
    seed: 20260728, R: 8, warmup: 2_000, horizon: 60_000,
  });

  it('добавочная нагрузка от повторов λ_эфф/λ_ном = E[N]', () => {
    // visits to the station (served) per entered entity — that is the visit ratio
    const per = results.map((r) => r.stations[0]!.served / r.arrivals);
    const m = mean(per);
    const expected = expectedAttempts(pFail, maxAttempts + 1);
    expect(expected).toBeCloseTo(1.417, 3);
    expect(Math.abs(m - expected) / expected).toBeLessThan(0.03);
  });

  it('доля ушедших в DLQ = p^(m+1)', () => {
    const share =
      results.reduce((a, r) => a + r.dlqCount, 0) / results.reduce((a, r) => a + r.arrivals, 0);
    const expected = dlqShare(pFail, maxAttempts + 1); // 0.3^4 = 0.0081
    expect(expected).toBeCloseTo(0.0081, 6);
    // a rare event: the band is the SE of a binomial share on the pooled sample
    const n = results.reduce((a, r) => a + r.arrivals, 0);
    const se = Math.sqrt((expected * (1 - expected)) / n);
    expect(Math.abs(share - expected)).toBeLessThan(3 * se);
  });

  it('счётчик попыток движка = ожидаемое число проходов по ребру', () => {
    // passes per entity = E[services] − 1 on success … in total E[N] − P(succeeded)
    const attemptsPer =
      results.reduce((a, r) => a + r.retry.attempts, 0) / results.reduce((a, r) => a + r.arrivals, 0);
    const expected = expectedAttempts(pFail, maxAttempts + 1) - (1 - dlqShare(pFail, maxAttempts + 1));
    expect(Math.abs(attemptsPer - expected) / expected).toBeLessThan(0.05);
  });
});

describe('Ф29: наивный расчёт по номинальной λ врёт', () => {
  it('система уходит в перегрузку там, где наивная λ обещает 25% запаса', () => {
    // naively: ρ = λ/μ = 0.75 — "there is slack". In fact, at 25% failures ρ_eff → 1.0
    const naiveRho = 0.75;
    const pFail = 0.25;
    const net = retryLoopNet(naiveRho, pFail, { maxAttempts: 40, dlq: 'DLQ' });
    const r = simulate(net, { seed: 4242, warmup: 5_000, horizon: 120_000 });
    const rho = r.stations[0]!.rho;
    expect(rho).toBeGreaterThan(0.95); // the engine shows saturation, not 0.75
    expect(rho / naiveRho).toBeGreaterThan(1.25); // understated by more than a quarter
    // and the queue behaves as overloaded: Lq is an order of magnitude above the naive M/M/1 at ρ=0.75 (=2.25)
    expect(r.stations[0]!.Lq).toBeGreaterThan(20);
  });
});

describe('Ф29: retry storm — backoff рвёт петлю самоусиления', () => {
  /**
   * Test bench "integration → external API": a bottleneck with a FINITE buffer (the external API limit).
   * A refusal = "busy" (429). Without a delay all attempts burn out at the same instant,
   * and the system finishes itself off; with exponential backoff + full jitter the attempts
   * are spread out, and by the next one a place has freed up.
   */
  function stormNet(backoff: Backoff | undefined): NetworkCfg {
    const policy: RetryPolicy = { maxAttempts: 4, dlq: 'DLQ' };
    if (backoff) policy.backoff = backoff;
    return {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.9 }, route: 'GATE' },
        {
          id: 'GATE',
          kind: 'station',
          servers: 2,
          service: { kind: 'exponential', mean: 0.2 },
          out: [{ to: 'API', prob: 1, retry: policy }],
        },
        {
          id: 'API',
          kind: 'station',
          servers: 1,
          service: { kind: 'exponential', mean: 1 },
          inputCap: 2, // hard queue limit on the external side
          out: [{ to: 'SINK', prob: 1 }],
        },
        { id: 'SINK', kind: 'sink' },
        { id: 'DLQ', kind: 'dlq' },
      ],
    };
  }

  const R = 12;
  const cfg = { seed: 31337, R, warmup: 2_000, horizon: 40_000 };
  const noBackoff = replicate(stormNet(undefined), cfg);
  const withBackoff = replicate(
    stormNet({ kind: 'expo', base: 1, factor: 2, cap: 16, jitter: 'full' }),
    cfg,
  );

  const dlqShareOf = (rs: typeof noBackoff): number[] => rs.map((r) => r.dlqCount / r.arrivals);

  it('без паузы повторы сгорают мгновенно и заявка гибнет в DLQ', () => {
    expect(mean(dlqShareOf(noBackoff))).toBeGreaterThan(0.15); // an avalanche, not isolated losses
  });

  it('backoff с джиттером снижает потери — различие значимо по репликациям, не на одном сиде', () => {
    const a = dlqShareOf(noBackoff);
    const b = dlqShareOf(withBackoff);
    const diff = a.map((x, i) => x - b[i]!); // paired replications: shared seed = CRN
    const se = sdOf(diff) / Math.sqrt(diff.length);
    expect(mean(diff)).toBeGreaterThan(0); // more losses without backoff
    expect(mean(diff) - 2 * se).toBeGreaterThan(0); // and the CI of the difference does not cover zero
  });

  it('пропускная способность с backoff не ниже: заявки доходят, а не теряются', () => {
    const th = (rs: typeof noBackoff): number => rs.reduce((a, r) => a + r.throughput, 0) / rs.length;
    expect(th(withBackoff)).toBeGreaterThan(th(noBackoff));
  });

  it('ЛОВУШКА: p95 по выжившим хвалит худшую конфигурацию', () => {
    // without backoff p95 is LOWER — but only because 21% of items never reached the sink and are not in p95.
    // The same defect as elsewhere (a survivor metric is gamed by discarding): judging only
    // by p95, without looking at the DLQ and throughput, means choosing the configuration that loses items.
    const p95 = (rs: typeof noBackoff): number => mean(rs.map((r) => r.leadP95));
    expect(p95(noBackoff)).toBeLessThan(p95(withBackoff));
    expect(mean(dlqShareOf(noBackoff))).toBeGreaterThan(2 * mean(dlqShareOf(withBackoff)));
  });

  it('гистограмма попыток жива: успех приходит не только с первой', () => {
    const hist = withBackoff.reduce<number[]>((acc, r) => {
      r.retry.successByAttempt.forEach((v, i) => (acc[i] = (acc[i] ?? 0) + v));
      return acc;
    }, []);
    expect(hist[0]!).toBeGreaterThan(0);
    expect(hist.slice(1).reduce((a, b) => a + b, 0)).toBeGreaterThan(0); // retries really do save items
    expect(withBackoff.every((r) => r.retry.backoffTime > 0)).toBe(true);
  });
});

describe('Ф29: детерминизм не сломан', () => {
  it('один seed → бит-в-бит тот же результат, включая джиттер backoff', () => {
    const net = retryLoopNet(0.5, 0.3, {
      maxAttempts: 3,
      dlq: 'DLQ',
      backoff: { kind: 'expo', base: 0.5, jitter: 'full' },
    });
    const a = simulate(net, { seed: 99, warmup: 100, horizon: 20_000 });
    const b = simulate(net, { seed: 99, warmup: 100, horizon: 20_000 });
    expect(b.leadP95).toBe(a.leadP95);
    expect(b.dlqCount).toBe(a.dlqCount);
    expect(b.retry.backoffTime).toBe(a.retry.backoffTime);
  });

  it('джиттер повторов не сдвигает поток обслуживания: сеть без retry не изменилась', () => {
    const plain: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.7 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(plain, { seed: 1234, warmup: 1_000, horizon: 30_000 });
    expect(r.dlqCount).toBe(0);
    expect(r.retry.attempts).toBe(0);
    expect(r.arrivals).toBeGreaterThan(0);
    // anchor M/M/1 at ρ=0.7: Wq = ρ/(μ−λ) = 2.333 (a reference outside the DES)
    expect(Math.abs(r.stations[0]!.Wq - 2.3333) / 2.3333).toBeLessThan(0.12);
  });
});
