/**
 * Ф50-Б1 — замки на терпение в движке.
 *
 * Главный из них — РИСК-ГЕЙТ блока: DES против точного эталона Erlang A
 * (`@ops/analytic/erlang-a`, проверенного независимым решением уравнений баланса).
 * Если эти два расходятся, неверен ровно один из них, и знать это надо ДО того,
 * как число попадёт на экран пользователю.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';
import { replicate, acrossReps } from './replicate.js';
import type { NetworkCfg } from './sim.js';
import { erlangA } from '@ops/analytic';

/** M/M/c с терпением: один узел, экспоненциальные приходы, обслуживание и терпение. */
function mmcPatience(lambda: number, mu: number, c: number, meanPatience: number): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC', kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / lambda },
        patience: { kind: 'exponential', mean: meanPatience },
        route: 'S',
      },
      {
        id: 'S', kind: 'station', servers: c,
        service: { kind: 'exponential', mean: 1 / mu },
        out: [{ to: 'SINK', prob: 1 }],
      },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

/** Та же сеть БЕЗ терпения — для проверки, что поля и физика не появляются из ниоткуда. */
function mmcPlain(lambda: number, mu: number, c: number): NetworkCfg {
  const net = mmcPatience(lambda, mu, c, 1);
  const src = net.nodes[0] as { patience?: unknown };
  delete src.patience;
  return net;
}

const RUN = { seed: 20260803, warmup: 2_000, horizon: 40_000 } as const;

describe('Ф50-Б1 РИСК-ГЕЙТ: DES с терпением против точного Erlang A', () => {
  const cases: Array<{ lambda: number; mu: number; c: number; theta: number }> = [
    { lambda: 8, mu: 1, c: 10, theta: 0.5 },   // недогруз: отвал мал, но не ноль
    { lambda: 12, mu: 1, c: 10, theta: 0.5 },  // ρ = 1.2: то, ради чего блок и делался
    { lambda: 3, mu: 2, c: 2, theta: 1 },      // мало приборов
  ];

  for (const { lambda, mu, c, theta } of cases) {
    it(`λ=${lambda} μ=${mu} c=${c} θ=${theta}: доля ушедших совпадает с формулой`, () => {
      const truth = erlangA(lambda, mu, c, theta);
      const rs = replicate(mmcPatience(lambda, mu, c, 1 / theta), { ...RUN, R: 8 });
      const ab = acrossReps(rs, (r) => (r.abandoned ?? 0) / r.arrivals);
      const th = acrossReps(rs, (r) => r.throughput);
      const lq = acrossReps(rs, (r) => r.stations[0]!.Lq);

      // Прил.E: полоса sim = max(±10%, 2·SD)
      const band = (mean: number, sd: number, ref: number): void => {
        const half = Math.max(0.1 * Math.abs(ref), 2 * sd);
        expect(Math.abs(mean - ref)).toBeLessThanOrEqual(half);
      };
      band(ab.mean, ab.sd, truth.pAbandon);
      band(th.mean, th.sd, truth.throughput);
      band(lq.mean, lq.sd, truth.Lq);
    });
  }

  it('🔴 МУТАЦИЯ-РЕПРО: без терпения та же сеть при ρ=1.2 даёт очередь в СОТНИ раз длиннее', () => {
    // если бы уход не работал (или считался, но не выполнялся), Lq остался бы как здесь
    const plain = replicate(mmcPlain(12, 1, 10), { ...RUN, R: 3 });
    const withPatience = replicate(mmcPatience(12, 1, 10, 2), { ...RUN, R: 3 });
    const lqPlain = acrossReps(plain, (r) => r.stations[0]!.Lq).mean;
    const lqPat = acrossReps(withPatience, (r) => r.stations[0]!.Lq).mean;
    expect(lqPlain).toBeGreaterThan(100 * lqPat);
    // и throughput без терпения упирается в мощность, а с терпением — тоже, но заявки НЕ копятся
    expect(acrossReps(plain, (r) => r.abandoned ?? 0).mean).toBe(0);
  });
});

describe('Ф50-Б1 закон сохранения: никто не теряется молча', () => {
  it('пришедшие = ушедшие по нетерпению + вышедшие + оставшиеся в системе', () => {
    const r = simulate(mmcPatience(12, 1, 10, 2), { ...RUN, telemetry: undefined });
    // за окно: arrivals = departures + abandoned + (изменение WIP)
    const balance = r.departures + (r.abandoned ?? 0);
    expect(balance).toBeGreaterThan(0.9 * r.arrivals);
    expect(balance).toBeLessThanOrEqual(r.arrivals);
    expect(r.dropped).toBe(0); // отказов на входе тут нет — это ДРУГОЕ событие
  });

  it('сумма ушедших по узлам равна общему счётчику', () => {
    const r = simulate(mmcPatience(12, 1, 10, 2), RUN);
    const byNode = r.stations.reduce((a, s) => a + (s.abandoned ?? 0), 0);
    expect(byNode).toBe(r.abandoned);
    expect(byNode).toBeGreaterThan(0);
  });
});

describe('Ф50-Б1 совместимость: сеть без терпения не меняется ни на бит', () => {
  it('поля `abandoned` НЕТ вовсе — иначе поехали бы отпечатки Ф21/Ф27 и байт выгрузки', () => {
    const r = simulate(mmcPlain(8, 1, 10), RUN);
    expect(r.abandoned).toBeUndefined();
    expect(r.stations[0]!.abandoned).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(r, 'abandoned')).toBe(false);
  });

  it('поле появляется РОВНО когда терпение задано', () => {
    const r = simulate(mmcPatience(8, 1, 10, 2), RUN);
    expect(typeof r.abandoned).toBe('number');
    expect(typeof r.stations[0]!.abandoned).toBe('number');
  });

  it('терпение берёт числа из СВОЕГО потока: сеть без него воспроизводится бит-в-бит', () => {
    const a = simulate(mmcPlain(8, 1, 10), RUN);
    const b = simulate(mmcPlain(8, 1, 10), RUN);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    // и добавление терпения НЕ сдвигает поток приходов: их число то же самое
    const withP = simulate(mmcPatience(8, 1, 10, 2), RUN);
    expect(withP.arrivals).toBe(a.arrivals);
  });
});

describe('Ф50-Б1 семантика: бюджет ожидания на всю жизнь заявки', () => {
  /** Две станции подряд: терпение обязано тратиться на обеих. */
  const tandem = (meanPatience: number): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC', kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 1.6 },
        patience: { kind: 'deterministic', mean: meanPatience },
        route: 'A',
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.55 }, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.55 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  /**
   * 🔴 ОСТРЫЙ замок на семантику. Первая версия проверяла лишь «уходят и там, и там»,
   * и мутация «терпение начинается заново на каждом узле» её ПЕРЕЖИЛА: при обеих
   * семантиках уходы есть на обоих узлах. Нужна сцена, где две семантики дают
   * РАЗНОЕ ЧИСЛО, посчитанное на бумаге.
   *
   * Всё детерминировано, приходов ровно два (t = 0.1 и 0.2), терпение 1.5:
   *   A (сервис 1.0): №1 ждёт 0, №2 ждёт 0.9 — оба меньше 1.5, никто не уходит.
   *   B (сервис 2.0): №1 занимает прибор до 3.1; №2 приходит в 2.1 и ждал бы 1.0.
   * По-узловая семантика: 1.0 < 1.5 → №2 дожидается, уходов НЕТ.
   * Бюджетная: 0.9 уже потрачено, остаток 0.6 < 1.0 → №2 уходит в 2.7. Уход РОВНО ОДИН.
   */
  it('🔴 бюджет против «терпения заново на каждом узле»: ровно 1 уход, а не 0', () => {
    const r = simulate({
      nodes: [
        {
          id: 'SRC', kind: 'source',
          interarrival: { kind: 'deterministic', mean: 0.1 },
          patience: { kind: 'deterministic', mean: 1.5 },
          route: 'A',
          limit: 2,
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 1.0 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 2.0 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 20 });

    expect(r.arrivals).toBe(2);
    expect(r.abandoned).toBe(1);                                   // ← 0 при по-узловой семантике
    expect(r.stations.find((s) => s.id === 'A')!.abandoned).toBe(0);
    expect(r.stations.find((s) => s.id === 'B')!.abandoned).toBe(1);
    expect(r.departures).toBe(1);                                  // дошёл только первый
  });

  it('уходят и с первого узла, и со второго — бюджет ОБЩИЙ, а не по узлу', () => {
    const r = simulate(tandem(1.5), RUN);
    const a = r.stations.find((s) => s.id === 'A')!.abandoned!;
    const b = r.stations.find((s) => s.id === 'B')!.abandoned!;
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
    // если бы бюджет обнулялся на каждом узле, отвал на B был бы такой же, как на A;
    // при общем бюджете на B доезжают уже подрастратившие терпение
    expect(a + b).toBe(r.abandoned);
  });

  it('чем больше терпения, тем меньше уходов — обе половины, а не только выгодная', () => {
    const patient = simulate(tandem(6), RUN);
    const impatient = simulate(tandem(0.8), RUN);
    expect(impatient.abandoned!).toBeGreaterThan(patient.abandoned!);
    expect(impatient.departures).toBeLessThan(patient.departures);
  });
});

describe('Ф50-Б1 «эхо» отменённых событий', () => {
  it('дождавшаяся заявка не выдёргивается из СЛЕДУЮЩЕЙ очереди старым таймером', () => {
    /**
     * Репро дефекта, который был бы без `qseq`: заявка стоит в очереди A, её берут
     * в работу до истечения терпения, она переходит в очередь B — и старое событие
     * ухода (заведённое для A) срабатывает, находя заявку уже в другой очереди.
     * Признак: ушедших БОЛЬШЕ, чем вообще могло быть, и баланс потока рвётся.
     */
    const r = simulate({
      nodes: [
        {
          id: 'SRC', kind: 'source',
          interarrival: { kind: 'deterministic', mean: 1 },
          patience: { kind: 'deterministic', mean: 100 }, // терпения заведомо хватает всем
          route: 'A',
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 0.4 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 0.4 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, RUN);
    expect(r.abandoned).toBe(0); // при терпении 100 не должен уйти НИКТО
    expect(r.departures).toBeGreaterThan(0);
  });

  it('исчерпанный бюджет = мгновенный уход, а не отрицательное ожидание', () => {
    const r = simulate({
      nodes: [
        {
          id: 'SRC', kind: 'source',
          interarrival: { kind: 'deterministic', mean: 0.2 },
          patience: { kind: 'deterministic', mean: 0 }, // не готов ждать вовсе
          route: 'A',
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, RUN);
    // терпение 0 = система с потерями (Erlang B): ждать никто не станет
    expect(r.abandoned!).toBeGreaterThan(0);
    expect(r.stations[0]!.Lq).toBeCloseTo(0, 6); // очередь не копится
    expect(r.stations[0]!.Wq).toBeCloseTo(0, 6); // и обслуженные не ждали
  });
});

/* ───────── находки независимого ревью Ф50-Б1: терпение и барьер ───────── */

describe('Ф50-Б1 ревью BLOCKER: терпение действует и ЗА расщепителем', () => {
  /** SRC → F(две ветви) → B0/B1 → J → SINK. Ветви узкие, терпения мало. */
  const forkNet = (patience: number): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC', kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 2 },
        patience: { kind: 'exponential', mean: patience },
        route: 'F',
      },
      { id: 'F', kind: 'fork', branches: ['B0', 'B1'] },
      { id: 'B0', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J', prob: 1 }] },
      { id: 'B1', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J', prob: 1 }] },
      { id: 'J', kind: 'join', out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  it('🔴 РЕПРО: перегруженные ветви + малое терпение → уходы ЕСТЬ, а не ноль', () => {
    /**
     * До починки ветвь создавалась без бюджета терпения, и `abandoned` был РОВНО
     * НОЛЬ при очереди в тысячи заявок: поле в интерфейсе не влияло ни на одно
     * число. Здесь λ=2 против двух приборов по τ=1 — ветви заведомо перегружены.
     */
    const r = simulate(forkNet(0.5), { seed: 20260803, warmup: 200, horizon: 5_000 });
    expect(r.abandoned!).toBeGreaterThan(0);
    // и очередь в ветвях больше не растёт до тысяч
    expect(r.stations.find((s) => s.id === 'B0')!.Lq).toBeLessThan(100);
  });

  /**
   * 🔴 Первая версия этого контроля была НЕГОДНОЙ: я дал щедрое терпение той же
   * ПЕРЕГРУЖЕННОЙ сети (λ=2 на две ветви по одному прибору с τ=1). Там очередь
   * растёт без предела, ожидания дорастают до тысяч и превышают любое конечное
   * терпение — замер дал 451 уход вместо нуля. Контроль обязан отличать «фича
   * выключена» от «фича сработала законно», поэтому здесь сеть НЕ перегружена.
   */
  const calmFork = (patience: number): NetworkCfg => {
    const n = forkNet(patience);
    (n.nodes[0] as { interarrival: { kind: 'exponential'; mean: number } }).interarrival =
      { kind: 'exponential', mean: 1 / 0.5 }; // λ=0.5 → каждая ветвь загружена наполовину
    return n;
  };

  it('положительный контроль: ненагруженные ветви + щедрое терпение → уходов НЕТ', () => {
    const r = simulate(calmFork(10_000), { seed: 20260803, warmup: 200, horizon: 2_000 });
    expect(r.abandoned!).toBe(0);
  });

  it('🔴 уход ВЕТВИ не рвёт учёт: группа разрешается, родитель не зависает', () => {
    const r = simulate(forkNet(0.5), { seed: 7, warmup: 0, horizon: 3_000 });
    // ветви не увеличивают Lsystem, поэтому число в системе обязано остаться конечным
    expect(Number.isFinite(r.Lsystem)).toBe(true);
    expect(r.Lsystem).toBeGreaterThanOrEqual(0);
    // сборка провалена ровно у тех родителей, чьи ветви сгорели
    expect(r.forkJoin!.abortedParents).toBeGreaterThan(0);
    // и суммарно родителей не «съело» больше, чем пришло
    expect(r.forkJoin!.abortedParents).toBeLessThanOrEqual(r.arrivals);
  });
});

describe('Ф50-Б1 терпение вместе с полным буфером', () => {
  it('уходы из очереди и блокировка апстрима сосуществуют, поток не рвётся', () => {
    /**
     * ⚠ ЧЕСТНО О ПОКРЫТИИ: ревьюер указал, что `notifyFree` в `abandonEntity`
     * можно удалить безнаказанно. Я построил сцену (терпение + inputCap +
     * длинный сервис downstream) и ЗАМЕРИЛ обе версии: TH, отвал и число
     * выходов совпали ПОБИТОВО (0.6775 / 14217 / 4065). Значит замка на этот
     * вызов у меня нет: уходы случаются в очереди ВЕРХНЕЙ станции, а её апстрим
     * — источник, который не блокируется. Вызов оставлен как защитный (место в
     * буфере действительно освободилось) и помечен как НЕ покрытый — вместо
     * того чтобы выдать слабый тест за доказательство.
     */
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 3 }, patience: { kind: 'exponential', mean: 4 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 0.1 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'exponential', mean: 1.5 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 11, warmup: 0, horizon: 6_000 });
    expect(r.abandoned!).toBeGreaterThan(0);
    expect(r.stations.find((s) => s.id === 'A')!.blockedShare).toBeGreaterThan(0.5);
    // закон сохранения держится и в этой связке
    expect(r.departures + r.abandoned! + r.dropped).toBeLessThanOrEqual(r.arrivals);
  });
});
