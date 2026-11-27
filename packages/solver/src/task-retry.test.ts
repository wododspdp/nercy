/**
 * RETRY AND THE DEAD-LETTER QUEUE IN A TRAINING TASK.
 *
 * The physics is in the engine, the reference is in `@ops/analytic/retry`, and
 * there used to be ZERO training tasks.
 *
 * What is guarded. A loss must be VISIBLE: a unit that exhausted its attempts
 * goes to a separate node and is counted separately. If the DLQ is not built,
 * such units go to the common sink and count as successfully served — a loss
 * indistinguishable from success. That is exactly the kind of lie a DLQ exists
 * to prevent, and it can only be seen by a counter, not by "the run did not crash".
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { dlqShare } from '@ops/analytic';
import { TaskDSL, validateTask, type Task } from '@ops/tasks';
import { buildNetwork, fullConfig } from './build-network.js';

const RUN = { seed: 5150, warmup: 2000, horizon: 42000 };

/**
 * Intake → delivery (retry loop) → sink; exhausted attempts → the DLQ node.
 *
 * The delivery self-loop is "the attempt failed, try again": the share
 * `pFail` returns to the same node, and the edge carries the retry policy.
 */
function retryRaw(maxAttempts = 3, pFail = 0.3): Record<string, unknown> {
  return {
    id: 't-retry',
    tier: 1,
    title: 'Недоставка и повторы',
    domain: 'classic',
    narrative: 'Часть попыток не удаётся, повторяем, потом возвращаем.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 1,
        serviceCv: 1,
        out: [{ to: 'ДОСТАВКА', prob: 1 }],
        servers: { min: 2, max: 4, costPerServer: 10 },
      },
      {
        id: 'ДОСТАВКА',
        serviceMean: 1,
        serviceCv: 1,
        out: [
          { to: 'SINK', prob: 1 - pFail },
          { to: 'ДОСТАВКА', prob: pFail, retry: { maxAttempts, backoffMean: 0.5, dlq: 'БРАК' } },
        ],
        servers: { min: 3, max: 6, costPerServer: 10 },
      },
    ],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 30 },
    budget: 200,
    principleTags: ['little'],
  };
}

const task = (maxAttempts?: number, pFail?: number): Task =>
  TaskDSL.parse(retryRaw(maxAttempts, pFail)) as Task;

describe('Ф54-rt: мёртвая очередь строится и СЧИТАЕТСЯ отдельно', () => {
  it('узел БРАК появляется в сети как dlq, а не как обычный сток', () => {
    const net = buildNetwork(task(), fullConfig(task()));
    const node = net.nodes.find((n) => n.id === 'БРАК')!;
    expect(node.kind).toBe('dlq');
  });

  it('доля возвратов сходится с ЭТАЛОННОЙ формулой, а не «больше нуля»', () => {
    /*
     * The basis is EXTERNAL to the engine: `dlqShare(p, m) = p^m` from
     * `@ops/analytic/retry`, verified against the source. The lock compares the
     * measurement with it, not with a number fitted to the current run: "greater
     * than zero" would also pass with a retry that fires on EVERY pass, i.e. with
     * physics the person did not specify.
     *
     * The share is taken over the number of requests that ENTERED the node, so the
     * denominator is departures + dlqCount, not λ·window: some requests are still
     * in the system at the cut-off, and dividing by λ·window would understate the
     * share by the amount of unfinished work.
     */
    const r = simulate(buildNetwork(task(), fullConfig(task())), RUN);
    const прошли = r.departures + r.dlqCount;
    const доля = r.dlqCount / прошли;
    /*
     * THE NUMBER OF ATTEMPTS IS ONE MORE than `maxAttempts`: the initial processing
     * does NOT traverse the edge, so `maxAttempts: 3` gives 4 attempts. The
     * measurement confirms it numerically: share 0.008172 versus p⁴ = 0.0081
     * (0.9 % off), whereas p³ = 0.027 misses by a factor of three. Whoever reads
     * "3 attempts" literally will be wrong about the loss share by exactly that
     * factor.
     */
    const эталон = dlqShare(0.3, 3 + 1);
    expect(прошли).toBeGreaterThan(20_000); // the scene is not degenerate
    expect(доля).toBeGreaterThan(эталон * 0.85);
    expect(доля).toBeLessThan(эталон * 1.15);
    /*
     * A line "and does NOT match the naive reading" was REMOVED: it was shown
     * arithmetically to be identically true once the asserts above hold (share
     * corridor [0.006885, 0.009315], minimum distance to 0.027 is 0.017685 > the
     * 0.0081 threshold). An assert that cannot fail only creates the appearance of
     * a check — the two readings are told apart by the lines ABOVE.
     */
  });

  it('БОЛЬШЕ попыток — меньше возвратов (рычаг действует в нужную сторону)', () => {
    // the scene differs in exactly ONE parameter: the number of attempts
    const мало = simulate(buildNetwork(task(1), fullConfig(task(1))), RUN);
    const много = simulate(buildNetwork(task(5), fullConfig(task(5))), RUN);
    const d1 = мало.dlqCount;
    const d5 = много.dlqCount;
    expect(d1).toBeGreaterThan(d5 * 3);
  });

  it('пауза перед повтором УДЛИНЯЕТ время цикла — она не декоративна', () => {
    /*
     * Found by the MUTATION "the backoff pause is not carried over": it survived
     * the first suite — no scene looked at time. A pause of 0.5 before every retry
     * must show up in the pass time: a request caught in the loop waits it out
     * outside service.
     *
     * The scenes differ in EXACTLY one parameter — the size of the pause.
     */
    const raw0 = retryRaw();
    (raw0['stations'] as Array<any>)[1]!.out[1]!.retry.backoffMean = 0;
    const t0 = TaskDSL.parse(raw0) as Task;
    const raw5 = retryRaw();
    (raw5['stations'] as Array<any>)[1]!.out[1]!.retry.backoffMean = 5;
    const t5 = TaskDSL.parse(raw5) as Task;

    const без = simulate(buildNetwork(t0, fullConfig(t0)), RUN);
    const с = simulate(buildNetwork(t5, fullConfig(t5)), RUN);
    /*
     * The MAGNITUDE is checked, not the sign. The former "more than 1.2 times" at
     * an actual ratio of 1.77 tolerated any distortion of the pause (mutations ×3
     * and ×0.4, as well as "drop a pause < 1", all survived).
     *
     * External basis: with a failure share of 0.3 and three passes the mean number
     * of pauses per request = p + p² + p³ ≈ 0.39, so a pause of 5 adds ≈1.95 to
     * the mean cycle time. The ±40 % tolerance covers run-to-run spread, yet it is
     * THREE times narrower than the distance to neighbouring hypotheses (a ×3 pause
     * would give +5.9).
     */
    const ожидаемыйПрирост = 5 * (0.3 + 0.09 + 0.027);
    const прирост = с.leadMean - без.leadMean;
    expect(прирост).toBeGreaterThan(ожидаемыйПрирост * 0.6);
    expect(прирост).toBeLessThan(ожидаемыйПрирост * 1.4);
    // and this is not "it just got worse": the loss share does not depend on the pause
    expect(с.dlqCount).toBeGreaterThan(без.dlqCount * 0.7);
    expect(с.dlqCount).toBeLessThan(без.dlqCount * 1.4);
  });

  it('прирост времени ПРОПОРЦИОНАЛЕН паузе — в том числе для пауз меньше 1', () => {
    /*
     * The mutation "drop a pause < 1" (`backoffMean > 0` → `> 1`) survived the
     * whole suite — no scene used a small pause where its effect is checked.
     *
     * The lock compares THREE scenes that differ only in the pause and checks the
     * RATIO of the increases: 4 / 0.8 = 5. A dropped small pause gives an increase
     * of ≈ 0 and the ratio blows up — the lock turns red.
     */
    const с = (b: number): number => {
      const raw = retryRaw();
      (raw['stations'] as Array<any>)[1]!.out[1]!.retry.backoffMean = b;
      const t = TaskDSL.parse(raw) as Task;
      return simulate(buildNetwork(t, fullConfig(t)), RUN).leadMean;
    };
    const база = с(0);
    const малая = с(0.8) - база;
    const большая = с(4) - база;
    expect(малая).toBeGreaterThan(0.1); // a small pause WORKS rather than being dropped
    const отношение = большая / малая;
    expect(отношение).toBeGreaterThan(3.5);
    expect(отношение).toBeLessThan(7);
  });

  it('🔴 повторы на выходе ДОРОГИ ОТКЛОНЯЮТСЯ: движок их не исполняет', () => {
    /*
     * Found by a MUTATION ("validation: transit retries are not checked") and
     * confirmed by MEASUREMENT: the engine processes retries on station edges but
     * not on a transit exit — the request just moves on. The run gave dlqCount = 0
     * under a policy that should have sent ~9 % of the flow to returns.
     *
     * Accepting such a field silently would show the person "reliability is
     * configured" where it is not. Hence a rejection BEFORE the run.
     */
    const raw = retryRaw();
    (raw['stations'] as Array<any>)[1]!.out = [{ to: 'ПУТЬ', prob: 1 }];
    raw['transits'] = [{
      id: 'ПУТЬ',
      meanTime: 2,
      cv: 0.5,
      out: [
        { to: 'SINK', prob: 0.7 },
        { to: 'ПУТЬ', prob: 0.3, retry: { maxAttempts: 2, backoffMean: 0, dlq: 'БРАК' } },
      ],
    }];
    expect(validateTask(raw).issues.map((i) => i.message).join(' '))
      .toContain('повторы на выходе дороги не поддержаны движком');

    // and this is not "transits are forbidden altogether": without the policy the same network is legal
    const ok = JSON.parse(JSON.stringify(raw)) as Record<string, any>;
    delete ok['transits'][0].out[1].retry;
    ok['transits'][0].out = [{ to: 'SINK', prob: 1 }];
    expect(validateTask(ok).issues).toEqual([]);
  });

  it('повторы НЕ бесплатны: заявки, ушедшие в возврат, не считаются обслуженными', () => {
    /*
     * The main teaching point: the throughput of a system with losses is below λ
     * by exactly the loss share. If the DLQ were an ordinary sink, throughput would
     * match λ and "reliability" would look free.
     */
    const r = simulate(buildNetwork(task(), fullConfig(task())), RUN);
    const dlq = r.dlqCount;
    const окно = RUN.horizon - RUN.warmup;
    expect(r.throughput).toBeLessThan(0.8);
    // and what was lost matches the throughput shortfall
    expect((0.8 - r.throughput) * окно).toBeGreaterThan(dlq * 0.5);
  });
});

describe('Ф54-rt: ошибки повторов называются ДО прогона', () => {
  const issues = (patch: (t: Record<string, any>) => void): string[] => {
    const raw = retryRaw();
    patch(raw);
    return validateTask(raw).issues.map((i) => `${i.path}: ${i.message}`);
  };

  it('исправная задача с повторами ошибок НЕ даёт', () => {
    expect(validateTask(retryRaw()).issues).toEqual([]);
  });

  it('dlq, совпавшая со станцией, — ошибка (два узла с одним именем)', () => {
    const msgs = issues((t) => {
      (t['stations'] as Array<any>)[1]!.out[1]!.retry.dlq = 'ПРИЁМ';
    });
    expect(msgs.join(' ')).toContain('уже узел сети');
  });

  it('dlq, совпавшая с целью ребра, — ошибка (потеря = успех)', () => {
    const msgs = issues((t) => {
      (t['stations'] as Array<any>)[1]!.out[1]!.retry.dlq = 'ДОСТАВКА';
    });
    expect(msgs.join(' ')).toContain('уже узел сети');
  });

  it('dlq, используемая ещё и как обычный выход, — ошибка (потери смешались бы с успехом)', () => {
    const msgs = issues((t) => {
      (t['stations'] as Array<any>)[0]!.out = [{ to: 'ДОСТАВКА', prob: 0.9 }, { to: 'БРАК', prob: 0.1 }];
    });
    expect(msgs.join(' ')).toContain('потери смешались бы с успехом');
  });

  it('нулевое число попыток не проходит схему', () => {
    const raw = retryRaw();
    (raw['stations'] as Array<any>)[1]!.out[1]!.retry.maxAttempts = 0;
    expect(TaskDSL.safeParse(raw).success).toBe(false);
  });
});
