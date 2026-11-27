import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';

/**
 * Ф50-Б1 (поправка) — ТЕРПЕНИЕ ТРАТИТСЯ ВЕЗДЕ, ГДЕ ЖДУТ НЕ ПО СВОЕЙ ВОЛЕ.
 *
 * Дефект: таймер ухода заводился РОВНО при постановке в очередь, поэтому два
 * состояния были для клиента бесплатными:
 *   • БЛОКИРОВКА на выходе узла — следующий узел не принимает (`inputCap`);
 *   • ПАУЗА BACKOFF перед повтором (Ф29).
 * Отвал в обоих случаях занижался — и занижался ровно там, где система хуже
 * всего: у горла и на повторах.
 *
 * Числа ниже сняты СРАВНЕНИЕМ С ДВИЖКОМ ДО ПОПРАВКИ (модуль, восстановленный из
 * HEAD, прогонялся на тех же сетях и сидах):
 *
 *   БЛОКИРОВКА (5 сидов, окно 78 000): отвал 10 594.6 → 12 745.4, +20.3 %
 *       посидово: +20.2 / +21.3 / +21.6 / +19.5 / +19.0 % — знак один на всех
 *       пропускная способность 0.5145 → 0.4869 (спрятанные потери стали видимы)
 *   BACKOFF   (5 сидов, окно 78 000): отвал 24 530.2 → 34 917.8, +42.3 %
 *       посидово: +43.3 / +42.9 / +42.2 / +41.1 / +42.3 %
 *       пропускная способность 0.7921 → 0.7300
 *
 * ── МУТАЦИОННЫЙ ПРУФ (каждая правка — прогон с проверкой КОДА ВОЗВРАТА) ────
 *   КРАСНЫЕ (замок держит):
 *     • снят `beginHold` при блокировке — 3 теста (рост стал ровно 1.00×)
 *     • снят `endHold` при разблокировке — 3 теста
 *     • снят `beginHold` на паузу backoff — 3 теста
 *     • снят `endHold` после паузы backoff — 3 теста
 *     • `endHold` списывает НОЛЬ вместо прожданного — 6 тестов
 *     • таймер ухода снова заводится ДО `pumpPool` — краснеет ЧУЖОЙ замок
 *       `resources.test.ts` «пул ≡ servers на сети с блокировкой и терпением»
 *
 *   ЗЕЛЁНЫЕ, И ЭТО НАЗВАНО:
 *     • конъюнкты `ent.patience === undefined` и `ent.holdSince === undefined`
 *       в `endHold` — защитные: оба места вызова гарантируют, что парный
 *       `beginHold` уже отработал, а заявка без бюджета не заводит и таймера.
 *       Сценария, различающего поведение, я не построил.
 *     • сравнение записи очереди по идентичности (`qref.get(id) === entry`)
 *       вместо `qref.has(id)` — различается только при ПОВТОРНОМ входе в ту же
 *       очередь ВНУТРИ одного `pumpPool`, то есть при нулевом обслуживании;
 *       такой сцены нет. Оставлено как страховка, покрытие честно НЕ заявлено.
 *
 * ⚠ СЦЕНЫ НАРОЧНО НЕВЫРОЖДЕННЫЕ: у станций РАЗНЫЕ τ (0.25 против 1.4), РАЗНЫЕ
 * cv (0.5 против 1.1), разное число приборов (2 против 1), у терпения свой cv
 * (1.2). На сцене с одинаковыми параметрами эффект замера был бы неотличим от
 * шума — это уже случалось в фазе пять раз.
 *
 * ⚠ И ГРАНИЦА НАЗВАНА ЧИСЛОМ: при БОЛЬШОМ буфере (`inputCap: 3` вместо 1)
 * блокировки почти нет (blockedShare 0.007 против 0.142), и та же поправка даёт
 * +1.6 % вместо +20 %. Эффект принадлежит блокировке, а не «терпению вообще» —
 * замок это проверяет отдельно, иначе он ловил бы что угодно.
 */

const SEEDS = [11, 22, 33, 44, 55];
const CFG = (seed: number): RunCfg => ({ seed, warmup: 2_000, horizon: 80_000 });

/** A(2 прибора, быстро) → B(1 прибор, узкое горло, буфер `cap`) */
function blockScene(cap: number): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC', kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.65 },
        patience: { kind: 'lognormal', mean: 4, cv: 1.2 },
        route: 'A',
      },
      { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.25, cv: 0.5 }, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, inputCap: cap, service: { kind: 'lognormal', mean: 1.4, cv: 1.1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

/** A --повтор с экспоненциальным backoff--> B(буфер 1); исчерпание → DLQ */
const retryScene: NetworkCfg = {
  nodes: [
    {
      id: 'SRC', kind: 'source',
      interarrival: { kind: 'exponential', mean: 1 / 1.2 },
      patience: { kind: 'lognormal', mean: 2.5, cv: 1.1 },
      route: 'A',
    },
    {
      id: 'A', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.5, cv: 0.6 },
      out: [{ to: 'B', prob: 1, retry: { maxAttempts: 5, backoff: { kind: 'expo', base: 0.8, factor: 1.7, cap: 6 }, dlq: 'DEAD' } }],
    },
    { id: 'B', kind: 'station', servers: 1, inputCap: 1, service: { kind: 'lognormal', mean: 1.1, cv: 1.3 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'DEAD', kind: 'dlq' },
    { id: 'SINK', kind: 'sink' },
  ],
};

function runAll(net: NetworkCfg): { abandoned: number; th: number; blockedA: number; backoff: number } {
  let abandoned = 0; let th = 0; let blockedA = 0; let backoff = 0;
  for (const seed of SEEDS) {
    const r = simulate(net, CFG(seed));
    abandoned += r.abandoned!;
    th += r.throughput;
    blockedA += r.stations.find((s) => s.id === 'A')!.blockedShare;
    backoff += r.retry.backoffTime;
  }
  const n = SEEDS.length;
  return { abandoned: abandoned / n, th: th / n, blockedA: blockedA / n, backoff: backoff / n };
}

/** Значения ДО поправки — замер движка из HEAD на тех же сетях и сидах. */
const BEFORE = {
  blockCap1: { abandoned: 10_594.6, th: 0.51449, blockedA: 0.2060 },
  blockCap3: { abandoned: 12_566.6, th: 0.48922, blockedA: 0.0246 },
  retry: { abandoned: 24_530.2, th: 0.79206, blockedA: 0 },
};

const blk1 = runAll(blockScene(1));
const blk3 = runAll(blockScene(3));
const rtr = runAll(retryScene);

describe('Ф50-Б1 сцена с БЛОКИРОВКОЙ: бюджет ожидания тратится и там', () => {
  it(`сцена содержательная: доля заблокированного серверо-времени на A = ${blk1.blockedA.toFixed(3)}`, () => {
    // без блокировки этот блок проверял бы пустоту — грабля «положительный
    // контроль» из Б1, из-за которой замки тут держались на вырожденных сценах
    expect(blk1.blockedA).toBeGreaterThan(0.05);
  });

  it(`отвал ${BEFORE.blockCap1.abandoned} → ${blk1.abandoned.toFixed(1)} (+${((blk1.abandoned / BEFORE.blockCap1.abandoned - 1) * 100).toFixed(1)} %)`, () => {
    // рост не «какой-нибудь»: замер дал +20.3 %, и коридор поставлен вокруг него
    expect(blk1.abandoned / BEFORE.blockCap1.abandoned).toBeGreaterThan(1.15);
    expect(blk1.abandoned / BEFORE.blockCap1.abandoned).toBeLessThan(1.30);
  });

  it(`и пропускная способность ЧЕСТНО падает: ${BEFORE.blockCap1.th} → ${blk1.th.toFixed(4)}`, () => {
    /**
     * Обратная сторона того же числа: клиенты, которые «доезжали» только потому,
     * что их таймер стоял в блокировке, теперь уходят. Молчание об этом делало
     * узкое место дешевле, чем оно есть.
     */
    expect(blk1.th).toBeLessThan(BEFORE.blockCap1.th * 0.98);
  });

  it(`ЭФФЕКТ ПРИНАДЛЕЖИТ БЛОКИРОВКЕ: при буфере 3 (blocked ${blk3.blockedA.toFixed(3)}) рост всего +${((blk3.abandoned / BEFORE.blockCap3.abandoned - 1) * 100).toFixed(1)} %`, () => {
    /**
     * Различающий замок. Если бы поправка меняла отвал «вообще» (например,
     * задевала обычные очереди), она дала бы тот же рост и на сцене, где
     * блокировки почти нет. Здесь блокировка на порядок меньше — и рост на
     * порядок меньше.
     */
    expect(blk3.blockedA).toBeLessThan(blk1.blockedA / 5);
    // сравниваются ПРИРОСТЫ, а не отношения: отношения обе близки к 1, и их
    // деление друг на друга не различает +20 % и +1 % (первая версия замка
    // требовала «1.20 > 4.06» и падала на верной физике)
    const grow1 = blk1.abandoned / BEFORE.blockCap1.abandoned - 1;
    const grow3 = blk3.abandoned / BEFORE.blockCap3.abandoned - 1;
    expect(grow3).toBeLessThan(0.05);
    expect(grow1).toBeGreaterThan(grow3 * 5);
  });
});

describe('Ф50-Б1 сцена с ПАУЗОЙ ПОВТОРА: бюджет тратится и в backoff', () => {
  it(`сцена содержательная: суммарное время в backoff = ${rtr.backoff.toFixed(0)} на окно 78 000`, () => {
    expect(rtr.backoff).toBeGreaterThan(1_000);
  });

  it(`отвал ${BEFORE.retry.abandoned} → ${rtr.abandoned.toFixed(1)} (+${((rtr.abandoned / BEFORE.retry.abandoned - 1) * 100).toFixed(1)} %)`, () => {
    expect(rtr.abandoned / BEFORE.retry.abandoned).toBeGreaterThan(1.35);
    expect(rtr.abandoned / BEFORE.retry.abandoned).toBeLessThan(1.50);
  });

  it(`пропускная способность ${BEFORE.retry.th} → ${rtr.th.toFixed(4)}: «повторим позже» оплачено клиентами`, () => {
    expect(rtr.th).toBeLessThan(BEFORE.retry.th * 0.95);
  });
});

describe('Ф50-Б1 закон сохранения держится и с новым расходом бюджета', () => {
  it('никто не теряется молча: ушедшие + вышедшие + в DLQ ≤ пришедших', () => {
    for (const net of [blockScene(1), retryScene]) {
      const r = simulate(net, CFG(11));
      expect(r.departures + r.abandoned! + r.dropped + r.dlqCount).toBeLessThanOrEqual(r.arrivals);
      // и сумма по узлам сходится с общим счётчиком ухода
      const byNode = r.stations.reduce((a, s) => a + (s.abandoned ?? 0), 0);
      expect(byNode).toBe(r.abandoned);
    }
  });
});

describe('Ф50-Б1 сети БЕЗ терпения / без блокировки не сдвинулись ни на бит', () => {
  /**
   * Отпечатки сняты С ДВИЖКА ДО ПОПРАВКИ прямым сравнением и ЗАПИНАНЫ здесь.
   *
   * ⚠ ЧЕСТНО О ГРАНИЦЕ: есть ОДИН класс сетей, чей байт изменился намеренно, —
   * пулевая станция С ТЕРПЕНИЕМ. До поправки она заводила таймер ухода КАЖДОЙ
   * заявке, включая ту, которую человек забирал в тот же миг; мёртвое событие
   * оставалось в куче и резало интегралы не там, где у той же сети на
   * выделенных приборах. Инвариант «пул ≡ servers бит-в-бит» держался на УДАЧЕ
   * округления: на окне 20 000 (seed 20260731) он не держится и у ДОпоправочного
   * движка — ρ 0.5361029055611723 против …26. Теперь таймер заводит только тот,
   * кто РЕАЛЬНО остался ждать, и равенство стало структурным, а не везучим
   * (замок `resources.test.ts` «пул ≡ servers на сети с блокировкой и
   * терпением» проверяет это на своей сцене).
   */
  const RUN: RunCfg = { seed: 4242, warmup: 500, horizon: 20_000 };
  const fp = (r: unknown): string => createHash('sha256').update(JSON.stringify(r)).digest('hex');

  it('терпение БЕЗ блокировки и БЕЗ повторов — тот же sha256', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.7 }, patience: { kind: 'lognormal', mean: 3, cv: 1.4 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.9, cv: 0.7 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.55, cv: 1.9 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(fp(simulate(net, RUN)))
      .toBe('5ddc2103be7e99b378cab736c6c51497d9ed2973e0dc4854e118c67eb1fbdfd5');
  });

  it('БЛОКИРОВКА без терпения — тот же sha256 (бюджета нет, тратить нечего)', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 3 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'lognormal', mean: 1.5, cv: 1.6 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(fp(simulate(net, RUN)))
      .toBe('2c7d967d62944a0f8481156d38683bca0b5433c418fac562a00432204ce8d5d0');
  });
});
