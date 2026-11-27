/**
 * Ф50-Б6 — замки на классы заявок и приоритеты.
 *
 * Урок фазы: **приоритет не создаёт мощность**. Он перекладывает ожидание, и
 * сумма перекладываемого фиксирована. Проверяется тремя независимыми путями:
 *
 *  1. эквивалентность — один класс идёт как сеть вообще без классов;
 *  2. Cobham против ЗАМЕРА — формула и движок сходятся;
 *  3. ЗАКОН СОХРАНЕНИЯ на замере — Σ ρ_k·Wq_k не меняется от перестановки
 *     приоритетов, хотя ожидание каждого класса меняется сильно.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type NodeCfg, type RunCfg } from './sim.js';
import { cobhamWq, conservationCheck, type PriorityClass } from '@ops/analytic';

const LONG: RunCfg = { seed: 5150, warmup: 5000, horizon: 105000 };

/**
 * Одна станция, два класса. λ=0.8, τ=1 (ρ=0.8): VIP — четверть потока.
 * `swap` меняет приоритеты местами — это и есть «перестановка», которую
 * обязан пережить закон сохранения.
 */
function twoClasses(swap = false): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.8 },
        route: 'A',
        classes: [
          { id: 'vip', share: 0.25, priority: swap ? 2 : 1 },
          { id: 'обычный', share: 0.75, priority: swap ? 1 : 2 },
        ],
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

/** Те же классы для аналитики: λ класса = доля × λ источника. */
const ANALYTIC: PriorityClass[] = [
  { id: 'vip', lambda: 0.8 * 0.25, meanService: 1, priority: 1 },
  { id: 'обычный', lambda: 0.8 * 0.75, meanService: 1, priority: 2 },
];

describe('Ф50-Б6 эквивалентность: один класс ≡ сеть без классов', () => {
  it('единственный класс не меняет НИЧЕГО — метрики совпадают точно', () => {
    const plain: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const withOne: NetworkCfg = JSON.parse(JSON.stringify(plain)) as NetworkCfg;
    (withOne.nodes[0] as { classes?: unknown }).classes = [{ id: 'все', share: 1, priority: 1 }];
    const a = simulate(plain, LONG);
    const b = simulate(withOne, LONG);
    expect(b.stations[0]!.Wq).toBe(a.stations[0]!.Wq);
    expect(b.leadTimes).toEqual(a.leadTimes);
  });

  it('поля классов НЕ появляются у сети без классов (условность)', () => {
    const plain = twoClasses();
    delete (plain.nodes[0] as { classes?: unknown }).classes;
    expect(simulate(plain, LONG).stations[0]!.byClass).toBeUndefined();
  });
});

describe('Ф50-Б6 приоритет ПЕРЕКЛАДЫВАЕТ ожидание', () => {
  it('важный класс ждёт меньше, неважный — БОЛЬШЕ (обе части, а не выгодная)', () => {
    const r = simulate(twoClasses(), LONG).stations[0]!;
    const vip = r.byClass!.find((c) => c.id === 'vip')!;
    const ord = r.byClass!.find((c) => c.id === 'обычный')!;
    expect(vip.Wq).toBeLessThan(r.Wq);      // важному лучше среднего
    expect(ord.Wq).toBeGreaterThan(r.Wq);   // остальным ХУЖЕ — цена названа
    /*
     * Разница названа ЧИСЛОМ, а не «меньше среднего»: формула Кобхэма даёт
     * 1.0 против 5.0, то есть впятеро. Без этого замок проходил бы и при
     * общей FIFO-очереди, где ожидания классов почти равны.
     */
    expect(ord.Wq / vip.Wq).toBeGreaterThan(3);
    expect(vip.served).toBeGreaterThan(1000);
    expect(ord.served).toBeGreaterThan(3000);
  });

  it('перестановка приоритетов МЕНЯЕТ ожидание каждого класса', () => {
    const direct = simulate(twoClasses(false), LONG).stations[0]!.byClass!;
    const swapped = simulate(twoClasses(true), LONG).stations[0]!.byClass!;
    const vipD = direct.find((c) => c.id === 'vip')!.Wq;
    const vipS = swapped.find((c) => c.id === 'vip')!.Wq;
    expect(vipS).toBeGreaterThan(vipD * 1.5);   // VIP, ставший неважным, ждёт дольше
  });

  /**
   * ГЛАВНЫЙ ЗАМОК ФАЗЫ — закон сохранения Клейнрока НА ЗАМЕРЕ.
   *
   * Правая часть считается по остаточной работе и не знает о дисциплине вовсе;
   * левая — по ЗАМЕРЕННЫМ ожиданиям движка. Их совпадение доказывает
   * одновременно и корректность приоритетной очереди, и сам урок: приоритет
   * перекладывает ожидание, а не создаёт мощность.
   */
  it('Σ ρ_k·Wq_k НЕ меняется от перестановки приоритетов (невязка < 5%)', () => {
    for (const swap of [false, true]) {
      const st = simulate(twoClasses(swap), LONG).stations[0]!;
      const wq: Record<string, number> = {};
      for (const c of st.byClass!) wq[c.id] = c.Wq;
      const check = conservationCheck(ANALYTIC, wq);
      expect(check.applicable).toBe(true);
      expect(check.gap, `swap=${swap}: Σ=${check.weighted.toFixed(3)} против ${check.invariant.toFixed(3)}`)
        .toBeLessThan(0.05);
    }
  });

  it('и на ТРЁХ классах с разным временем обслуживания — тоже', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.75 },
          route: 'A',
          classes: [
            { id: 'A', share: 0.2, priority: 1, service: { kind: 'exponential', mean: 0.5 } },
            { id: 'B', share: 0.3, priority: 2 },
            { id: 'C', share: 0.5, priority: 3, service: { kind: 'exponential', mean: 1.2 } },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const st = simulate(net, LONG).stations[0]!;
    const cls: PriorityClass[] = [
      { id: 'A', lambda: 0.75 * 0.2, meanService: 0.5, priority: 1 },
      { id: 'B', lambda: 0.75 * 0.3, meanService: 1, priority: 2 },
      { id: 'C', lambda: 0.75 * 0.5, meanService: 1.2, priority: 3 },
    ];
    const wq: Record<string, number> = {};
    for (const c of st.byClass!) wq[c.id] = c.Wq;
    expect(conservationCheck(cls, wq).gap).toBeLessThan(0.08);
    // и порядок ожиданий соответствует приоритетам
    expect(wq['A']!).toBeLessThan(wq['B']!);
    expect(wq['B']!).toBeLessThan(wq['C']!);
  });

  /**
   * СВОЁ время обслуживания класса реально применяется.
   *
   * Проверяется ЗАГРУЗКОЙ, а не ожиданием: ожидание меняется и от приоритета,
   * поэтому мутация «игнорировать service класса» проходила мимо. Здесь τ
   * классов подобраны так, что средняя работа заведомо ОТЛИЧАЕТСЯ от τ станции:
   * 0.5·0.2 + 0.5·2 = 1.1 против 1.0 — и ρ обязана это показать.
   */
  it('своё время обслуживания класса меняет ЗАГРУЗКУ станции', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.5 },
          route: 'A',
          classes: [
            { id: 'быстрый', share: 0.5, priority: 1, service: { kind: 'exponential', mean: 0.2 } },
            { id: 'долгий', share: 0.5, priority: 2, service: { kind: 'exponential', mean: 2 } },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const rho = simulate(net, LONG).stations[0]!.rho;
    expect(rho).toBeGreaterThan(0.53);   // λ·(0.5·0.2 + 0.5·2) = 0.55
    expect(rho).toBeLessThan(0.57);
    // если бы своё τ игнорировалось, было бы ровно λ·τ_станции = 0.50
    expect(Math.abs(rho - 0.5)).toBeGreaterThan(0.02);
  });
});

describe('Ф50-Б6 Cobham против ЗАМЕРА', () => {
  it('формула и движок сходятся по каждому классу (расхождение < 12%)', () => {
    const st = simulate(twoClasses(), LONG).stations[0]!;
    const formula = cobhamWq(ANALYTIC);
    for (const c of formula.classes) {
      const measured = st.byClass!.find((x) => x.id === c.id)!.Wq;
      expect(Math.abs(measured - c.Wq) / c.Wq, `${c.id}: замер ${measured.toFixed(3)} против ${c.Wq.toFixed(3)}`)
        .toBeLessThan(0.12);
    }
  });

  it('положительный контроль: БЕЗ приоритета замер расходится с Cobham', () => {
    // «без приоритета» — FIFO-сеть (с В5 то же дал бы и равный приоритет у обоих классов)
    const plain = twoClasses();
    delete (plain.nodes[0] as { classes?: unknown }).classes;
    const fifoWq = simulate(plain, LONG).stations[0]!.Wq;
    const vipCobham = cobhamWq(ANALYTIC).classes[0]!.Wq;
    // FIFO ждёт заметно дольше, чем VIP при приоритете — иначе замок выше пуст
    expect(fifoWq).toBeGreaterThan(vipCobham * 2);
  });
});

/**
 * Места, о которых ЗАРАНЕЕ предупреждал дизайн блока (`phase28-classes.md`,
 * раздел «где это может соврать»). Проверяются отдельно, потому что каждое —
 * уже наступленные в проекте грабли.
 */
describe('Ф50-Б6 стыки, названные дизайном как опасные', () => {
  it('классы + ТЕРПЕНИЕ: ушедшие не копятся мёртвым грузом в очередях классов', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 1.2 },
          route: 'A',
          patience: { kind: 'exponential', mean: 3 },
          classes: [
            { id: 'важный', share: 0.3, priority: 1 },
            { id: 'обычный', share: 0.7, priority: 2 },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, { seed: 21, warmup: 2000, horizon: 42000 });
    const st = r.stations[0]!;
    /*
     * ЖИВАЯ длина очереди обязана остаться конечной и осмысленной. Если бы
     * ушедшие по нетерпению оставались в очередях классов неучтёнными, Lq
     * копился бы линейно и ушёл в сотни — «система забита» при пустой очереди.
     */
    expect(st.Lq).toBeGreaterThan(0);
    expect(st.Lq).toBeLessThan(20);
    expect(r.abandoned!).toBeGreaterThan(100);   // сцена содержательна: уходы есть
    // и поток сходится: вошло = обслужено + ушло (плюс те, кто в системе)
    expect(r.departures + r.abandoned!).toBeGreaterThan(r.arrivals * 0.95);
  });

  it('ГОЛОДАНИЕ видно и в ДВИЖКЕ: низший класс почти не обслуживается', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 1.1 },
          route: 'A',
          classes: [
            { id: 'важный', share: 0.85, priority: 1 },
            { id: 'низший', share: 0.15, priority: 2 },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const st = simulate(net, { seed: 22, warmup: 2000, horizon: 42000 }).stations[0]!;
    const high = st.byClass!.find((c) => c.id === 'важный')!;
    const low = st.byClass!.find((c) => c.id === 'низший')!;
    // важный класс живёт: его загрузка 0.935 < 1
    expect(high.Wq).toBeLessThan(30);
    // низший вытеснен: ждёт на ПОРЯДОК дольше — это и есть голодание в замере
    expect(low.Wq).toBeGreaterThan(high.Wq * 10);
  });

  it('p95 считается по СВОЕМУ классу, а не по общему потоку', () => {
    const r = simulate(twoClasses(), LONG).stations[0]!;
    const vip = r.byClass!.find((c) => c.id === 'vip')!;
    const ord = r.byClass!.find((c) => c.id === 'обычный')!;
    /*
     * ХВОСТ у важного класса КОРОЧЕ — вчетверо с лишним (замер: 3.7 против 20.0
     * в живом прогоне). Проверять «p95 ≥ Wq» бессмысленно: это верно и когда в
     * обе строки подставлен общий массив ожиданий — мутация проходила.
     */
    expect(vip.WqP95).toBeLessThan(ord.WqP95 / 3);
    // и рядом с хвостом стоит знаменатель: сколько заявок класса дошло
    expect(vip.served).toBeGreaterThan(1000);
    expect(ord.served).toBeGreaterThan(1000);
  });
});

/**
 * Находки НЕЗАВИСИМОГО РЕВЬЮ Б6 (проведено внешним агентом Codex; тесты у него
 * не запустились из-за песочницы, поэтому находки — из чтения кода, и каждая
 * проверена здесь замером).
 */
describe('Ф50-Б6 ревью: находки внешнего ревьюера', () => {
  it('BLOCKER: классы + НЕСКОЛЬКО источников — громкий отказ, а не чужой класс', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC1',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.4 },
          route: 'A',
          classes: [{ id: 'vip', share: 0.5, priority: 1 }, { id: 'common', share: 0.5, priority: 2 }],
        },
        { id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.4 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    /*
     * Поток SRC2 молча падал в ПОСЛЕДНИЙ класс набора SRC1: таблица по классам
     * выглядела валидной, а состав потока был неверным.
     *
     * Ф54-cls: общий запрет «классы + >1 источника» СНЯТ (несколько наборов
     * движок теперь ведёт), но ИМЕННО ЭТА конфигурация обязана отказывать и
     * дальше — у SRC2 классов нет, значит его заявки зачлись бы чужому классу.
     * Отказ проверяется по СМЫСЛУ (назван источник-безбилетник), а не по
     * прежней формулировке про число источников: старый текст стерёгся бы сам
     * собой и после подмены физики.
     */
    expect(() => simulate(net, LONG)).toThrow(/SRC2/);
    expect(() => simulate(net, LONG)).toThrow(/ЧУЖОЙ класс/);
    // один источник с классами — по-прежнему законен
    expect(() => simulate(twoClasses(), LONG)).not.toThrow();
  });

  /**
   * 🔴 Ревью Б6 (BLOCKER): очередь классов живёт в `qcls`, а пул читал старую
   * `queue` — заявки копились, `pumpPool` их не видел, и система вставала
   * МОЛЧА. Замер ревьюера: пришло 15 986, ушло 0, ρ = 0, Lq = 8723.
   */
  it('BLOCKER: классы + ПУЛ исполнителей работают (система не встаёт)', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.8 },
          route: 'A',
          classes: [
            { id: 'важный', share: 0.3, priority: 1 },
            { id: 'обычный', share: 0.7, priority: 2 },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R1', skills: { A: 1 } }],
    };
    const r = simulate(net, LONG);
    expect(r.departures).toBeGreaterThan(1000);      // поток идёт, а не встаёт
    expect(r.throughput).toBeGreaterThan(0.7);
    expect(r.stations[0]!.Lq).toBeLessThan(30);      // очередь не копится линейно
    // и приоритет ПРИ ЭТОМ работает: важный ждёт заметно меньше
    const byClass = r.stations[0]!.byClass!;
    const vip = byClass.find((c) => c.id === 'важный')!;
    const ord = byClass.find((c) => c.id === 'обычный')!;
    expect(vip.served).toBeGreaterThan(500);
    expect(ord.Wq).toBeGreaterThan(vip.Wq * 2);
  });

  it('BLOCKER: классы + МНОГОЗАДАЧНОСТЬ (Б4) тоже живут', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.8 },
          route: 'A',
          classes: [
            { id: 'важный', share: 0.3, priority: 1 },
            { id: 'обычный', share: 0.7, priority: 2 },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R1', skills: { A: 1 }, concurrency: 4 }],
    };
    const r = simulate(net, LONG);
    expect(r.departures).toBeGreaterThan(1000);
    expect(r.resources![0]!.concurrentMean!).toBeGreaterThan(1);
  });

  it('HIGH: своё распределение класса ПРОВЕРЯЕТСЯ до прогона', () => {
    const bad = twoClasses();
    (bad.nodes[0] as unknown as { classes: Array<Record<string, unknown>> }).classes[0]!['service'] = {
      kind: 'deterministic', mean: -1,
    };
    // отрицательная длительность планировала бы завершение В ПРОШЛОМ
    expect(() => simulate(bad, LONG)).toThrow(/длительность обязана быть конечной/);

    const weird = twoClasses();
    (weird.nodes[0] as unknown as { classes: Array<Record<string, unknown>> }).classes[0]!['service'] = {
      kind: 'нетакого', mean: 1,
    };
    expect(() => simulate(weird, LONG)).toThrow(/своё обслуживание/);
  });

  /**
   * Прежний замок голодания проверял только «низший ждёт в 10 раз дольше» —
   * ревьюер справедливо назвал это недостаточным: большое число всё ещё
   * проходит. Теперь требуется РАЗНИЦА В ПРИРОДЕ: низший класс почти не
   * обслуживается, и это видно по доле обслуженных, а не по величине ожидания.
   */
  it('MEDIUM: голодание — это НЕ обслуживание, а не большое ожидание', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 1.15 },
          route: 'A',
          classes: [
            { id: 'важный', share: 0.9, priority: 1 },
            { id: 'низший', share: 0.1, priority: 2 },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const st = simulate(net, { seed: 33, warmup: 2000, horizon: 42000 }).stations[0]!;
    const high = st.byClass!.find((c) => c.id === 'важный')!;
    const low = st.byClass!.find((c) => c.id === 'низший')!;
    // доля обслуженных низшего класса ДАЛЕКА от его доли в потоке (0.1):
    // мощности до него не доходит, и это факт о СОСТАВЕ, а не о величине
    const shareServed = low.served / (low.served + high.served);
    expect(shareServed).toBeLessThan(0.08);
    // и формула объявляет его голодающим — вердиктом, а не числом
    const cob = cobhamWq([
      { id: 'важный', lambda: 1.15 * 0.9, meanService: 1, priority: 1 },
      { id: 'низший', lambda: 1.15 * 0.1, meanService: 1, priority: 2 },
    ]);
    expect(cob.classes.find((c) => c.id === 'низший')!.starved).toBe(true);
  });
});

describe('Ф50-Б6 конфигурация: отказ ГРОМКИЙ', () => {
  const bad = (patch: (c: Record<string, unknown>[]) => void): NetworkCfg => {
    const net = twoClasses();
    patch((net.nodes[0] as unknown as { classes: Record<string, unknown>[] }).classes);
    return net;
  };

  it('В5: одинаковый приоритет больше НЕ ошибка — это общая очередь (замки в shared-priority.test.ts)', () => {
    // было: отказ «приоритеты обязаны различаться». Теперь равные классы — один уровень,
    // FIFO между ними; при одном времени обслуживания это ровно сеть без классов
    const eq = bad((c) => { c[1]!['priority'] = 1; });
    const plain = twoClasses();
    delete (plain.nodes[0] as { classes?: unknown }).classes;
    const SHORT: RunCfg = { seed: 5150, warmup: 500, horizon: 20000 };
    expect(simulate(eq, SHORT).leadTimes).toEqual(simulate(plain, SHORT).leadTimes);
  });

  it('пустой id, дубликат, доля ≤ 0, нечисловой приоритет', () => {
    expect(() => simulate(bad((c) => { c[0]!['id'] = '  '; }), LONG)).toThrow(/пустой id/);
    expect(() => simulate(bad((c) => { c[1]!['id'] = 'vip'; }), LONG)).toThrow(/id повторяется/);
    expect(() => simulate(bad((c) => { c[0]!['share'] = 0; }), LONG)).toThrow(/доля 0/);
    expect(() => simulate(bad((c) => { c[0]!['priority'] = Number.NaN; }), LONG)).toThrow(/приоритет NaN/);
  });

  it('пустой список классов — тоже отказ', () => {
    const net = twoClasses();
    (net.nodes[0] as { classes: unknown[] }).classes = [];
    expect(() => simulate(net, LONG)).toThrow(/пустым списком/);
  });
});

/**
 * 🔴 Ф50-Б6, BLOCKER второго ревью: КЛАСС НАСЛЕДУЕТСЯ В ВЕТВЬ.
 *
 * `enterFork` создавал ветвь без `cls` — тот же дефект, что был с терпением в
 * Б1, но громче. Следствия все три сразу: за расщепителем приоритет не
 * действовал вовсе; `enqueue` клал ветвь в очередь ПОСЛЕДНЕГО класса
 * (`st.qcls[entry.cls ?? st.qcls.length - 1]`); `recordWait` с `cls===undefined`
 * не писал в разрез — замер давал `served=15986` при нулях по классам.
 *
 * Сцена НЕ вырождена намеренно (урок фазы «вырожденная сцена = мёртвый замок»):
 * у классов РАЗНЫЕ доли, РАЗНЫЕ приоритеты и РАЗНОЕ время обслуживания, а
 * загрузка ветви 0.8 — то есть очередь есть, и приоритету на ней есть что
 * переложить. При одинаковых долях и τ нули по классам всё ещё ловились бы, а
 * вот «приоритет действует» — уже нет.
 */
describe('Ф50-Б6 × Ф27: классы за расщепителем', () => {
  const forkWithClasses = (): NetworkCfg => ({
    nodes: [
      {
        id: 'src',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.8 },
        route: 'F',
        classes: [
          { id: 'срочный', share: 0.25, priority: 1, service: { kind: 'exponential', mean: 0.6 } },
          { id: 'обычный', share: 0.75, priority: 2, service: { kind: 'exponential', mean: 1.0 } },
        ],
      },
      { id: 'F', kind: 'fork', branches: ['B0', 'B1'] },
      { id: 'B0', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J', prob: 1 }] },
      { id: 'B1', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J', prob: 1 }] },
      { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
      { id: 'sink', kind: 'sink' },
    ],
  });

  it('разрез по классам НЕ пустой на обеих ветвях, и состав потока сохранён', () => {
    const r = simulate(forkWithClasses(), LONG);
    for (const id of ['B0', 'B1']) {
      const st = r.stations.find((s) => s.id === id)!;
      expect(st.byClass, `${id}: разрез по классам обязан существовать`).toBeDefined();
      const срочный = st.byClass!.find((c) => c.id === 'срочный')!;
      const обычный = st.byClass!.find((c) => c.id === 'обычный')!;
      // ГЛАВНОЕ: без наследования оба счётчика — нули (recordWait не пишет разрез)
      expect(срочный.served, `${id}: срочных обслужено`).toBeGreaterThan(0);
      expect(обычный.served, `${id}: обычных обслужено`).toBeGreaterThan(0);
      // состав ПОТОКА сохраняется: доля срочных = 0.25, а не «все в последний класс»
      const share = срочный.served / (срочный.served + обычный.served);
      expect(share, `${id}: доля срочных`).toBeGreaterThan(0.22);
      expect(share, `${id}: доля срочных`).toBeLessThan(0.28);
    }
  });

  it('ветви видят ОДИН И ТОТ ЖЕ состав: заявка расщепляется, а не пересэмплируется', () => {
    const r = simulate(forkWithClasses(), LONG);
    const b0 = r.stations.find((s) => s.id === 'B0')!.byClass!;
    const b1 = r.stations.find((s) => s.id === 'B1')!.byClass!;
    for (const c of b0) {
      const other = b1.find((x) => x.id === c.id)!;
      // обе ветви обслуживают ОДНИ И ТЕ ЖЕ заявки — расхождение только на краю окна
      expect(Math.abs(c.served - other.served) / c.served, `класс ${c.id}`).toBeLessThan(0.02);
    }
  });

  it('за расщепителем приоритет ДЕЙСТВУЕТ: срочный ждёт кратно меньше обычного', () => {
    const r = simulate(forkWithClasses(), LONG);
    const st = r.stations.find((s) => s.id === 'B0')!;
    const срочный = st.byClass!.find((c) => c.id === 'срочный')!;
    const обычный = st.byClass!.find((c) => c.id === 'обычный')!;
    expect(Number.isFinite(срочный.Wq)).toBe(true);
    expect(Number.isFinite(обычный.Wq)).toBe(true);
    // ρ≈0.8 и невытесняющий приоритет: разрыв кратный, а не «на проценты»
    expect(срочный.Wq).toBeLessThan(обычный.Wq / 2);
  });
});

/**
 * 🔴 Ф50-Б6: ЛОЖНАЯ ТЕОРЕМА В КОММЕНТАРИИ `StationMetrics.byClass` (3-й случай за фазу).
 *
 * Стояло: «перестановка приоритетов средний Wq станции не меняет вовсе (закон
 * сохранения)». Закон сохранения фиксирует Σ ρ_k·Wq_k, а средний Wq станции —
 * это Σ λ_k·Wq_k / λ. Веса РАЗНЫЕ и совпадают ровно при одинаковом τ у всех
 * классов — то есть в единственной сцене, на которой утверждение и проверялось.
 *
 * Замок ПАРНЫЙ намеренно: одна сцена показывает, что утверждение ложно, вторая —
 * что оно выглядит истинным при равных τ. Без второй половины замок не отличает
 * «теорема неверна» от «сцена не различает».
 *
 * 🔴 ПОПРАВЛЕНО ТРЕТЬИМ РЕВЬЮ. Первая версия второй половины утверждала равенство
 * БИТ-В-БИТ (`toBe`) и держалась на удаче сида: на 5150/7/1 равенство есть, а на
 * **31337** (0.6641165427930918 против 0.6640967263229263) и **424242** — нет.
 * Причина: при равных τ порядок обслуживания всё-таки меняется, когда в очереди
 * одновременно оказываются заявки РАЗНЫХ классов; при низкой загрузке это редко,
 * потому на большинстве сидов траектория и совпадала. Инвариант тут
 * АСИМПТОТИЧЕСКИЙ, а не побитовый — замок переписан на допуск и на НЕСКОЛЬКО
 * сидов, иначе это был ложно-зелёный замок, поставленный своими руками.
 */
describe('Ф50-Б6 средний Wq станции: перестановка приоритетов ЕГО МЕНЯЕТ', () => {
  const scene = (
    swap: boolean, tauFast: number, tauSlow: number, cvFast = 1, cvSlow = 1,
  ): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.4 },
        route: 'A',
        classes: [
          { id: 'быстрый', share: 0.25, priority: swap ? 2 : 1, service: { kind: 'lognormal', mean: tauFast, cv: cvFast } },
          { id: 'долгий', share: 0.75, priority: swap ? 1 : 2, service: { kind: 'lognormal', mean: tauSlow, cv: cvSlow } },
        ],
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });
  const SEEDS = [5150, 31337, 424242, 7, 1];
  /** во сколько раз меняется средний Wq станции от перестановки приоритетов */
  const ratio = (seed: number, f: number, s: number, cvF = 1, cvS = 1): number => {
    const w = (swap: boolean): number =>
      simulate(scene(swap, f, s, cvF, cvS), { seed, warmup: 5000, horizon: 205000 }).stations[0]!.Wq;
    return w(true) / w(false);
  };
  const wqOf = (swap: boolean, f: number, s: number): number =>
    simulate(scene(swap, f, s), { seed: 5150, warmup: 5000, horizon: 205000 }).stations[0]!.Wq;

  it('РАЗНЫЕ τ: пропустить короткие вперёд — это SPT, и эффект держится на ВСЕХ сидах', () => {
    // замер (τ 0.2 против 2): 1.5573 / 1.5357 / 1.5804 / 1.5334 / 1.5100
    for (const seed of SEEDS) {
      expect(ratio(seed, 0.2, 2), `сид ${seed}`).toBeGreaterThan(1.4);
    }
    expect(wqOf(false, 0.2, 2)).toBeGreaterThan(0);
  });

  it('РАВНЫЕ τ: инвариант АСИМПТОТИЧЕСКИЙ — допуск, а не «бит-в-бит»', () => {
    // замер (τ=1, cv=1 у обоих): отклонение ≤ 3.0e-5 на пяти сидах
    for (const seed of SEEDS) {
      expect(Math.abs(ratio(seed, 1, 1) - 1), `сид ${seed}`).toBeLessThan(1e-3);
    }
    /*
     * И ГЛАВНОЕ — инвариант держится по τ, а НЕ по cv: разводим разброс классов
     * (0.25 против 3) при том же τ. Замер: 0.9998 / 1.0054 / 1.0146 / 0.9800 /
     * 0.9786 — то есть ±2%, шум прогона, а не эффект дисциплины. Без этой части
     * замок не отличал бы «равные τ» от «одинаковые распределения».
     */
    for (const seed of SEEDS) {
      expect(Math.abs(ratio(seed, 1, 1, 0.25, 3) - 1), `сид ${seed}`).toBeLessThan(0.05);
    }
  });

  it('а закон сохранения на ТОЙ ЖЕ сцене держится: Σ ρ_k·Wq_k не шелохнулся', () => {
    const cls = (swap: boolean): PriorityClass[] => [
      { id: 'быстрый', lambda: 0.4 * 0.25, meanService: 0.2, cv: 1, priority: swap ? 2 : 1 },
      { id: 'долгий', lambda: 0.4 * 0.75, meanService: 2, cv: 1, priority: swap ? 1 : 2 },
    ];
    const weighted = (swap: boolean): number => {
      const r = simulate(scene(swap, 0.2, 2), { seed: 5150, warmup: 5000, horizon: 205000 });
      const by = r.stations[0]!.byClass!;
      const wq: Record<string, number> = {};
      for (const c of by) wq[c.id] = c.Wq;
      return conservationCheck(cls(swap), wq).weighted;
    };
    const a = weighted(false);
    const b = weighted(true);
    // ВОТ ЭТА сумма и есть инвариант — в отличие от среднего Wq станции выше
    expect(Math.abs(a - b) / a).toBeLessThan(0.05);
  });
});

/**
 * 🔴 Ф50-Б6, ПУНКТ «DoD ≤1% не выполнен» — КОРЕНЬ НАЙДЕН ЗАМЕРОМ.
 *
 * Оставшаяся невязка закона сохранения — это НЕ шум окна и НЕ ошибка
 * реализации, а НАРУШЕННАЯ ПРЕДПОСЫЛКА: закон Клейнрока выведен для
 * ПУАССОНОВСКОГО входа (через PASTA), а конструктор строит межприход
 * ЛОГНОРМАЛЬНЫМ — конвенция проекта «все распределения lognormal по mean+cv».
 *
 * Замок ставит опыт при ПРОЧИХ РАВНЫХ: меняется ТОЛЬКО закон межприхода.
 * Замер (λ=0.6, τ=1, cv=1, warmup 5000, окно 205000, сиды 5150/7/424242):
 *   exponential — 1.73% / 1.10% / 3.62%
 *   lognormal   — 9.35% / 15.20% / 13.16%
 * Полосы НЕ ПЕРЕСЕКАЮТСЯ, и это главное утверждение замка. Удлинение окна
 * вчетверо расхождение не убирает (замер на тандеме: S1 9.3 → 13.7%,
 * S2 держит ~20%), то есть это смещение, а не разброс.
 */
describe('Ф50-Б6 предпосылка закона: вход обязан быть ПУАССОНОВСКИМ', () => {
  const oneStation = (arr: 'exponential' | 'lognormal'): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: arr === 'exponential'
          ? { kind: 'exponential', mean: 1 / 0.6 }
          : { kind: 'lognormal', mean: 1 / 0.6, cv: 1 },
        route: 'S1',
        classes: [
          { id: 'важный', share: 0.3, priority: 1 },
          { id: 'обычный', share: 0.7, priority: 2 },
        ],
      },
      { id: 'S1', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 1, cv: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });
  const CLS_06: PriorityClass[] = [
    { id: 'важный', lambda: 0.18, meanService: 1, cv: 1, priority: 1 },
    { id: 'обычный', lambda: 0.42, meanService: 1, cv: 1, priority: 2 },
  ];
  const gapsOf = (arr: 'exponential' | 'lognormal'): number[] =>
    [5150, 7, 424242].map((seed) => {
      const st = simulate(oneStation(arr), { seed, warmup: 5000, horizon: 205000 }).stations[0]!;
      const wq: Record<string, number> = {};
      for (const c of st.byClass!) wq[c.id] = c.Wq;
      return conservationCheck(CLS_06, wq).gap;
    });

  it('пуассоновский вход — закон держится; логнормальный — систематически хуже', () => {
    const exp = gapsOf('exponential');
    const logn = gapsOf('lognormal');
    for (const g of exp) expect(g).toBeLessThan(0.05);
    for (const g of logn) expect(g).toBeGreaterThan(0.08);
    // ГЛАВНОЕ: полосы не пересекаются — различие не спишешь на сид
    expect(Math.max(...exp)).toBeLessThan(Math.min(...logn));
  });
});

/**
 * 🔴 Ф50-Б6 (MEDIUM второго ревью): РАЗРЕЗ `abandoned` ПО КЛАССАМ.
 *
 * `Wq` класса считается по ДОЖДАВШИМСЯ. Пока уходов не видно в разрезе, система,
 * которая роняет низший класс, показывает ему короткое ожидание и выглядит
 * здоровее честной — четвёртый случай дефекта «метрика по выжившим» за проект
 * (Ф20 челленджи, Ф29 p95, Ф23 запись, теперь классы).
 *
 * Сцена перегружена НАМЕРЕННО (ρ=1.3): только там низший класс реально роняют,
 * и урок блока «низший класс не ждёт — его теряют» становится видимым числом.
 */
describe('Ф50-Б6 уходы по классам: знаменатель к Wq', () => {
  const overloaded = (patience: boolean): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 1.3 },
        route: 'A',
        ...(patience ? { patience: { kind: 'exponential' as const, mean: 10 } } : {}),
        classes: [
          { id: 'важный', share: 0.3, priority: 1 },
          { id: 'обычный', share: 0.7, priority: 2 },
        ],
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  it('низший класс РОНЯЮТ, и это видно числом, а не по короткому ожиданию', () => {
    const st = simulate(overloaded(true), LONG).stations[0]!;
    const важный = st.byClass!.find((c) => c.id === 'важный')!;
    const обычный = st.byClass!.find((c) => c.id === 'обычный')!;
    expect(важный.abandonedCls).toBeDefined();
    expect(обычный.abandonedCls).toBeDefined();
    /*
     * Сравниваются ДОЛИ, а не счётчики: классы разного размера (0.3 против 0.7),
     * и абсолютные числа мешают состав потока с ущербом.
     *
     * Замер (λ=1.3, терпение 10, сид 5150): важный — ушли 4620 / обслужено 34428
     * = 11.8%, Wq 1.16; обычный — 33035 / 58285 = 36.2%, Wq 3.75. Вот почему одной
     * колонки Wq мало: по ожиданию низший «всего лишь втрое хуже», а по факту
     * КАЖДАЯ ТРЕТЬЯ его заявка уходит не дождавшись.
     */
    const доля = (c: { abandonedCls?: number; served: number }): number =>
      (c.abandonedCls ?? 0) / ((c.abandonedCls ?? 0) + c.served);
    expect(доля(обычный)).toBeGreaterThan(0.30);
    expect(доля(важный)).toBeLessThan(0.20);
    expect(доля(обычный)).toBeGreaterThan(доля(важный) * 2.5);
    /*
     * ЗАКОН СОХРАНЕНИЯ СЧЁТЧИКОВ — неигрируемая часть замка: сумма по классам
     * обязана сойтись с общим счётчиком станции. Замок на «одно число больше
     * другого» подделывается любой заглушкой, этот — нет.
     */
    const сумма = st.byClass!.reduce((a, c) => a + (c.abandonedCls ?? 0), 0);
    expect(сумма).toBe(st.abandoned);
  });

  it('поле УСЛОВНОЕ: без терпения его нет вовсе (иначе отпечатки поедут)', () => {
    const st = simulate(overloaded(false), LONG).stations[0]!;
    for (const c of st.byClass!) expect(c.abandonedCls).toBeUndefined();
    expect(st.abandoned).toBeUndefined();
  });
});

/**
 * 🔴 Ф50-Б6, ПУНКТ 8: СТЫКИ, НЕ ПОКРЫТЫЕ НИ ОДНИМ ЗАМКОМ.
 *
 * Ровно на таком стыке жил BLOCKER прошлого ревью: классы + пул исполнителей
 * вставали НАМЕРТВО и МОЛЧА — пришло 15 986, ушло 0, ρ=0, ни одного исключения.
 * Поэтому здесь проверяется не «не падает», а ДВА факта:
 *   1. поток сходится (вошло = обслужено + осталось + потеряно) — против
 *      бесшумного залипания;
 *   2. приоритет ДЕЙСТВУЕТ (высший ждёт меньше низшего) — против «фича есть,
 *      эффекта нет», как было с терпением за расщепителем.
 */
describe('Ф50-Б6 стыки: классы × остальные механики фазы', () => {
  const src = (extra: Record<string, unknown> = {}): NodeCfg => ({
    id: 'SRC',
    kind: 'source',
    interarrival: { kind: 'exponential', mean: 1 / 0.8 },
    route: 'A',
    classes: [
      { id: 'важный', share: 0.3, priority: 1 },
      { id: 'обычный', share: 0.7, priority: 2 },
    ],
    ...extra,
  } as NodeCfg);

  /** высший класс обязан ждать меньше низшего, и оба обязаны обслуживаться */
  const priorityWorks = (st: { byClass?: Array<{ id: string; Wq: number; served: number }> }): void => {
    const hi = st.byClass!.find((c) => c.id === 'важный')!;
    const lo = st.byClass!.find((c) => c.id === 'обычный')!;
    expect(hi.served).toBeGreaterThan(0);
    expect(lo.served).toBeGreaterThan(0);
    expect(hi.Wq).toBeLessThan(lo.Wq);
  };

  it('классы × servers > 1: приоритет действует и на нескольких приборах', () => {
    const net: NetworkCfg = {
      nodes: [
        src(),
        { id: 'A', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 3 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, LONG);
    priorityWorks(r.stations[0]!);
    // поток сходится: залипания нет
    expect(r.departures).toBeGreaterThan(0);
    expect(r.arrivals - r.departures).toBeLessThan(r.arrivals * 0.05);
  });

  it('классы × inputCap (блокировка апстрима): ничего не залипает молча', () => {
    const net: NetworkCfg = {
      nodes: [
        src(),
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, LONG);
    priorityWorks(r.stations.find((s) => s.id === 'A')!);
    priorityWorks(r.stations.find((s) => s.id === 'B')!);
    expect(r.departures).toBeGreaterThan(0);
    // блокировка реально возникает — иначе сцена вырождена и стык не проверен
    expect(r.stations.find((s) => s.id === 'A')!.blockedShare!).toBeGreaterThan(0);
  });

  it('классы × повторы и DLQ: заявки доходят до мёртвой очереди, разрез цел', () => {
    const net: NetworkCfg = {
      nodes: [
        src(),
        {
          id: 'A',
          kind: 'station',
          servers: 1,
          service: { kind: 'exponential', mean: 0.8 },
          out: [
            { to: 'A', prob: 0.35, retry: { maxAttempts: 3, dlq: 'DEAD' } },
            { to: 'SINK', prob: 0.65 },
          ],
        },
        { id: 'DEAD', kind: 'dlq' },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, LONG);
    priorityWorks(r.stations[0]!);
    expect(r.dlqCount!).toBeGreaterThan(0);         // стык реально задействован
  });

  it('классы × верёвка (правило hold): спрос не зависает навсегда', () => {
    const net: NetworkCfg = {
      nodes: [
        src(),
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      rules: [{ id: 'верёвка', when: { kind: 'queue', station: 'A', above: 4 }, then: { kind: 'hold', source: 'SRC' } }],
    };
    const r = simulate(net, LONG);
    priorityWorks(r.stations[0]!);
    // правило СРАБАТЫВАЛО (иначе сцена вырождена), и при этом поток идёт
    expect(r.rules![0]!.fired).toBeGreaterThan(0);
    expect(r.departures).toBeGreaterThan(0);
  });
});

/**
 * 🔴 ТРЕТЬЕ РЕВЬЮ (MEDIUM): политика «нет данных = NaN, а не ноль» НЕ БЫЛА ЗАПЕРТА.
 *
 * Ревьюер показал мутацией: вернуть `meanOf(st.waitsByClass[k] ?? [])` (то есть
 * прежний баг) — и ПОЛНЫЙ набор из 2478 тестов остаётся зелёным. На экране это
 * читается как «изгоя обслуживают мгновенно»: «Wq 0.00 · обслужено 0».
 *
 * Сцена: класс с долей 1% при перегрузке ρ=1.4 не обслуживается ВООБЩЕ.
 */
describe('Ф50-Б6 «нет данных» — это NaN, а не ноль', () => {
  const almostStarved: NetworkCfg = {
    nodes: [
      {
        id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.4 }, route: 'A',
        classes: [
          { id: 'важный', share: 0.99, priority: 1 },
          { id: 'изгой', share: 0.01, priority: 2 },
        ],
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('класс, который не обслужился НИ РАЗУ, даёт NaN — не 0.00', () => {
    const st = simulate(almostStarved, { seed: 5150, warmup: 40000, horizon: 90000 }).stations[0]!;
    const изгой = st.byClass!.find((c) => c.id === 'изгой')!;
    expect(изгой.served, 'сцена: класс обязан остаться необслуженным').toBe(0);
    expect(Number.isNaN(изгой.Wq), 'ноль читался бы как «обслуживают мгновенно»').toBe(true);
    expect(Number.isNaN(изгой.WqP95)).toBe(true);

    // а у класса С данными число настоящее — иначе замок ловил бы «всегда NaN»
    const важный = st.byClass!.find((c) => c.id === 'важный')!;
    expect(важный.served).toBeGreaterThan(1000);
    expect(Number.isFinite(важный.Wq)).toBe(true);
    expect(важный.Wq).toBeGreaterThan(0);
  });
});

/**
 * 🔴 ТРЕТЬЕ РЕВЬЮ: стыки классы × пул / многозадачность / смены БЕЗ ЗАМКОВ.
 *
 * Физику ревьюер проверил сам (Σ по классам сходится точно, залипания нет), но
 * замков не было — а именно на стыке «классы + пул» жил BLOCKER второго ревью:
 * система вставала НАМЕРТВО и МОЛЧА, пришло 15 986, ушло 0, ни одного исключения.
 *
 * Замок проверяет ДВА факта на каждом стыке:
 *   1. ЗАКОН СОХРАНЕНИЯ СЧЁТЧИКОВ — Σ по классам == счётчик станции. Величину
 *      «больше нуля» подделает любая заглушка, эту — нет;
 *   2. поток идёт (departures > 0) и приоритет ДЕЙСТВУЕТ.
 */
describe('Ф50-Б6 стыки с механиками ресурса: классы × пул / PS / смены', () => {
  const srcNode = (): NodeCfg => ({
    id: 'SRC',
    kind: 'source',
    interarrival: { kind: 'exponential', mean: 1 / 0.8 },
    route: 'A',
    classes: [
      { id: 'важный', share: 0.3, priority: 1 },
      { id: 'обычный', share: 0.7, priority: 2 },
    ],
  } as NodeCfg);

  const checkSeam = (r: ReturnType<typeof simulate>, nodeId: string): void => {
    const st = r.stations.find((s) => s.id === nodeId)!;
    expect(st.byClass, `${nodeId}: разрез по классам`).toBeDefined();
    // 1. закон сохранения счётчиков — Σ по классам сходится со станцией
    const sum = st.byClass!.reduce((a, c) => a + c.served, 0);
    expect(sum, `${nodeId}: Σ served по классам`).toBe(st.served);
    // 2. поток идёт и приоритет действует
    expect(r.departures).toBeGreaterThan(0);
    const hi = st.byClass!.find((c) => c.id === 'важный')!;
    const lo = st.byClass!.find((c) => c.id === 'обычный')!;
    expect(hi.served).toBeGreaterThan(0);
    expect(lo.served).toBeGreaterThan(0);
    expect(hi.Wq, `${nodeId}: важный обязан ждать меньше`).toBeLessThan(lo.Wq);
  };

  it('классы × ОБЩИЙ пул людей (тут жил BLOCKER: вставало намертво и молча)', () => {
    const net: NetworkCfg = {
      nodes: [
        srcNode(),
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.6 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [
        { id: 'Аня', skills: { A: 1, B: 1 } },
        { id: 'Боря', skills: { A: 1, B: 1 } },
      ],
    };
    const r = simulate(net, LONG);
    checkSeam(r, 'A');
    checkSeam(r, 'B');
  });

  it('классы × МНОГОЗАДАЧНОСТЬ (processor sharing)', () => {
    const net: NetworkCfg = {
      nodes: [
        srcNode(),
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'Аня', skills: { A: 1 }, concurrency: 3 }],
    };
    const r = simulate(net, LONG);
    const st = r.stations[0]!;
    expect(st.byClass!.reduce((a, c) => a + c.served, 0)).toBe(st.served);
    expect(r.departures).toBeGreaterThan(0);
    /*
     * ⚠ При PS «важный ждёт меньше» НЕ обязано выполняться: в очереди почти
     * никто не стоит, все дела идут одновременно и просто медленнее. Поэтому
     * здесь проверяется СОСТАВ (счётчики сходятся, оба класса обслужены), а не
     * порядок — иначе замок требовал бы от системы того, чего она не делает.
     */
    for (const c of st.byClass!) expect(c.served).toBeGreaterThan(0);
  });

  it('классы × СМЕНЫ (расписание c(t))', () => {
    const net: NetworkCfg = {
      nodes: [
        srcNode(),
        {
          id: 'A',
          kind: 'station',
          servers: 1,
          service: { kind: 'exponential', mean: 0.8 },
          staffing: { period: 24, steps: [{ until: 16, servers: 2 }, { until: 24, servers: 0 }] },
          out: [{ to: 'SINK', prob: 1 }],
        },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, LONG);
    checkSeam(r, 'A');
    // сцена не вырождена: расписание реально действует (мощность непостоянна)
    expect(r.stations[0]!.serversMean).toBeLessThan(2);
  });
});

/**
 * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ: квантиль по классу не была заперта — мутация p95 → p90
 * выживала, и на экране под подписью «p95 ожидания» стояло бы другое число.
 *
 * Замок неигрируемый и НЕ циркулярный: при ЕДИНСТВЕННОМ классе разрез по
 * классам обязан совпасть со станцией ЦЕЛИКОМ — там те же самые ожидания, и
 * любая подмена квантиля разведёт две величины, посчитанные разными путями.
 */
describe('Ф50-Б6 квантиль по классу — та же, что у станции', () => {
  it('один класс: Wq, p95 и число обслуженных совпадают со станцией ТОЧНО', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A',
          classes: [{ id: 'все', share: 1, priority: 1 }],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 1, cv: 2 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const st = simulate(net, LONG).stations[0]!;
    const c = st.byClass![0]!;
    expect(c.served).toBe(st.served);
    expect(c.Wq).toBe(st.Wq);
    expect(c.WqP95, 'подмена квантиля развела бы эти два числа').toBe(st.WqP95);
    // сцена не вырождена: хвост тяжёлый, p95 заметно выше среднего
    expect(st.WqP95).toBeGreaterThan(st.Wq * 2);
  });
});
