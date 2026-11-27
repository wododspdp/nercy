/**
 * Ф54-cls — замки на ТИП ЗАЯВКИ СО СВОИМ МАРШРУТОМ и на классы при нескольких
 * входных потоках.
 *
 * Что здесь стережётся. До этой фазы ветвление было ТОЛЬКО вероятностным
 * (`Edge.prob`): сплит отвечал «какая доля пойдёт сюда», но не «кто пойдёт
 * сюда». Собрать «срочные обслуживаются отдельной бригадой, обычные — общей»
 * было нечем, а разрез метрик по типу заявки был запрещён целиком, потому что
 * классы читались у ПЕРВОГО источника и заявки остальных молча оседали в
 * последнем классе чужого набора.
 *
 * Урок, ради которого написан каждый замок ниже: **тихая порча состава потока
 * неотличима от честного результата**. Метрики выходят правдоподобные, сумма
 * сходится, и только явный замер «кто именно пришёл» показывает подмену.
 * Поэтому проверяется не «отказ случился» и не «числа разошлись», а СОСТАВ:
 * сколько заявок каждого типа дошло до каждого узла.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';

const LONG: RunCfg = { seed: 5150, warmup: 5000, horizon: 105000 };

/**
 * ДВА входных потока, у каждого СВОЙ тип заявки. Классы не пересекаются — это
 * и есть сцена, на которой прежняя физика ломалась: заявки «B» уходили на полку
 * последнего класса набора «A».
 *
 * λ обоих источников заданы РАЗНЫМИ (0.2 и 0.6), чтобы состав потока нельзя
 * было угадать: при равных долях подмена одного класса другим не сдвинула бы
 * счётчики и замок прошёл бы на сломанной физике.
 */
function twoSources(): NetworkCfg {
  return {
    nodes: [
      {
        id: 'ВЕБ',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.2 },
        route: 'A',
        classes: [{ id: 'веб', share: 1, priority: 1 }],
      },
      {
        id: 'ЗВОНОК',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.6 },
        route: 'A',
        classes: [{ id: 'звонок', share: 1, priority: 2 }],
      },
      { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

describe('Ф54-cls: класс берётся из СВОЕГО источника, а не у первого', () => {
  it('состав потока по классам отвечает λ каждого источника, а не сваливается в один', () => {
    const r = simulate(twoSources(), LONG);
    const byClass = r.stations[0]!.byClass!;
    const web = byClass.find((c) => c.id === 'веб')!;
    const call = byClass.find((c) => c.id === 'звонок')!;

    /*
     * ВНЕШНЕЕ основание, а не «числа разошлись»: за окно длиной
     * horizon−warmup = 100 000 источник с λ=0.2 обязан дать ≈20 000 заявок, с
     * λ=0.6 — ≈60 000. Допуск 5% — на разброс пуассоновского потока, он много
     * уже, чем расстояние между 20 000 и 60 000, ради которого замок и стоит.
     *
     * На СЛОМАННОЙ физике (класс присваивается только заявкам первого
     * источника) заявки «ЗВОНОК» ушли бы на полку последнего класса: у «веб»
     * было бы ≈20 000, а у «звонок» — ≈60 000 ЧУЖИХ, и отличить это можно
     * только сверкой с λ, а не сравнением классов между собой.
     */
    expect(web.served).toBeGreaterThan(19_000);
    expect(web.served).toBeLessThan(21_000);
    expect(call.served).toBeGreaterThan(57_000);
    expect(call.served).toBeLessThan(63_000);

    // и оба класса реально существуют как отдельные полки, а не как одна
    expect(byClass).toHaveLength(2);
  });

  it('доли внутри источника нормируются СВОИМ потоком, а не общим', () => {
    /*
     * У «ВЕБ» два своих класса с долями 3:1, у «ЗВОНОК» — один. Если бы доли
     * нормировались по объединению, «веб-платный» получил бы четверть ВСЕГО
     * потока (≈20 000) вместо четверти своего (≈5 000).
     */
    const net = twoSources();
    (net.nodes[0] as { classes: unknown }).classes = [
      { id: 'веб', share: 0.75, priority: 1 },
      { id: 'веб-платный', share: 0.25, priority: 3 },
    ];
    const byClass = simulate(net, LONG).stations[0]!.byClass!;
    const paid = byClass.find((c) => c.id === 'веб-платный')!;
    expect(paid.served).toBeGreaterThan(4_500);
    expect(paid.served).toBeLessThan(5_500);
  });

  it('ОДИН класс у двух источников: доли СВОИ у каждого, полка общая', () => {
    /*
     * Замок найден МУТАЦИЕЙ, а не чтением: «последний источник перезаписывает
     * первого в объединении» пережила весь набор, и это вскрыло настоящий баг —
     * доли брались из объекта, попавшего в объединение первым.
     *
     * Сцена: у «ВЕБ» (λ=0.2) срочных 75%, у «ЗВОНОК» (λ=0.6) — 25%. Доли
     * НАМЕРЕННО зеркальные: при подмене одного набора другим сумма по классам
     * поменялась бы местами, а не «слегка сдвинулась».
     *
     * Внешнее основание, посчитанное вне движка:
     *   срочные = 0.2·0.75·100000 + 0.6·0.25·100000 = 15 000 + 15 000 = 30 000;
     *   обычные = 0.2·0.25·100000 + 0.6·0.75·100000 =  5 000 + 45 000 = 50 000.
     * На сломанной физике (доли первого источника у обоих) вышло бы
     * 0.8·0.75·100000 = 60 000 срочных — мимо на порядок больше допуска.
     */
    const net = twoSources();
    (net.nodes[0] as { classes: unknown }).classes = [
      { id: 'срочный', share: 0.75, priority: 1 },
      { id: 'обычный', share: 0.25, priority: 2 },
    ];
    (net.nodes[1] as { classes: unknown }).classes = [
      { id: 'срочный', share: 0.25, priority: 1 },
      { id: 'обычный', share: 0.75, priority: 2 },
    ];
    const byClass = simulate(net, LONG).stations[0]!.byClass!;
    const fast = byClass.find((c) => c.id === 'срочный')!;
    const slow = byClass.find((c) => c.id === 'обычный')!;
    expect(fast.served).toBeGreaterThan(28_500);
    expect(fast.served).toBeLessThan(31_500);
    expect(slow.served).toBeGreaterThan(47_500);
    expect(slow.served).toBeLessThan(52_500);
  });

  it('источник без классов рядом с источником с классами — ГРОМКИЙ отказ', () => {
    const net = twoSources();
    delete (net.nodes[1] as { classes?: unknown }).classes;
    expect(() => simulate(net, LONG)).toThrow(/ЗВОНОК/);
    expect(() => simulate(net, LONG)).toThrow(/ЧУЖОЙ класс/);
  });

  it('один id класса с РАЗНЫМ приоритетом у двух источников — отказ', () => {
    const net = twoSources();
    (net.nodes[1] as { classes: unknown }).classes = [{ id: 'веб', share: 1, priority: 5 }];
    expect(() => simulate(net, LONG)).toThrow(/РАЗНЫМ приоритетом/);
  });

  it('один id класса с РАЗНЫМ своим обслуживанием у двух источников — отказ', () => {
    const net = twoSources();
    (net.nodes[0] as { classes: unknown }).classes = [
      { id: 'веб', share: 1, priority: 1, service: { kind: 'exponential', mean: 2 } },
    ];
    (net.nodes[1] as { classes: unknown }).classes = [
      { id: 'веб', share: 1, priority: 1, service: { kind: 'exponential', mean: 3 } },
    ];
    expect(() => simulate(net, LONG)).toThrow(/РАЗНЫМ своим обслуживанием/);
  });

  it('В5: РАЗНЫЕ классы с ОДНИМ приоритетом из разных источников — общая очередь, порядок источников не решает', () => {
    // было: отказ «приоритеты обязаны различаться по всей сети». Теперь один уровень = FIFO
    // по приходу; выбор внутри уровня — по номеру постановки, а не по номеру полки
    const net = twoSources();
    (net.nodes[1] as { classes: unknown }).classes = [{ id: 'звонок', share: 1, priority: 1 }];
    const swapped: NetworkCfg = { ...net, nodes: [net.nodes[1]!, net.nodes[0]!, ...net.nodes.slice(2)] };
    const a = simulate(net, LONG);
    const b = simulate(swapped, LONG);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(a.stations[0]!.byClass!.map((c) => c.id)).toEqual(['веб', 'звонок']);
    expect(b.stations[0]!.byClass!.map((c) => c.id)).toEqual(['звонок', 'веб']);
  });
});

/**
 * Сеть с развилкой: срочные идут своей веткой, обычные — своей.
 * `FAST` и `SLOW` — две станции, и вопрос замка ровно один: КТО куда попал.
 */
function split(fastClasses?: string[], slowClasses?: string[]): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.8 },
        route: 'ПРИЁМ',
        classes: [
          { id: 'срочный', share: 0.25, priority: 1 },
          { id: 'обычный', share: 0.75, priority: 2 },
        ],
      },
      {
        id: 'ПРИЁМ',
        kind: 'station',
        servers: 4,
        service: { kind: 'exponential', mean: 1 },
        out: [
          { to: 'FAST', prob: 0.5, ...(fastClasses ? { classes: fastClasses } : {}) },
          { to: 'SLOW', prob: 0.5, ...(slowClasses ? { classes: slowClasses } : {}) },
        ],
      },
      { id: 'FAST', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SLOW', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const servedOf = (net: NetworkCfg, station: string, cls: string): number => {
  const st = simulate(net, LONG).stations.find((s) => s.id === station)!;
  return st.byClass!.find((c) => c.id === cls)!.served;
};

describe('Ф54-cls: маршрут по типу заявки', () => {
  it('БЕЗ маршрутов по классу оба типа идут в обе ветки (это и есть прежняя физика)', () => {
    const net = split();
    expect(servedOf(net, 'FAST', 'срочный')).toBeGreaterThan(1_000);
    expect(servedOf(net, 'SLOW', 'срочный')).toBeGreaterThan(1_000);
  });

  it('ребро, закрытое по классу, НЕ пропускает чужой тип — замер, а не намерение', () => {
    const net = split(['срочный'], ['обычный']);
    /*
     * Главный замок фазы. Проверяется НОЛЬ у чужого класса — не «меньше», не
     * «доля упала»: пропускать «немного чужих» ребро не имеет права, и любая
     * мутация фильтра (снять фильтр, инвертировать условие, пропустить ветку
     * транзита) даёт здесь ненулевое число.
     */
    expect(servedOf(net, 'FAST', 'обычный')).toBe(0);
    expect(servedOf(net, 'SLOW', 'срочный')).toBe(0);
    // а свои — дошли, и в количестве, отвечающем доле класса в потоке
    expect(servedOf(net, 'FAST', 'срочный')).toBeGreaterThan(15_000);
    expect(servedOf(net, 'SLOW', 'обычный')).toBeGreaterThan(50_000);
  });

  it('общее ребро рядом с закрытым доступно ОБОИМ, доли нормируются на доступные', () => {
    // FAST только для срочных, SLOW — общее
    const net = split(['срочный'], undefined);
    /*
     * Обычным доступно ровно одно ребро из двух — значит ВЕСЬ их поток идёт в
     * SLOW, а не половина (нормировка на доступные, а не «доля 0.5 пропала»).
     * Внешнее основание: 0.75 × 0.8 × 100 000 ≈ 60 000.
     */
    expect(servedOf(net, 'SLOW', 'обычный')).toBeGreaterThan(57_000);
    expect(servedOf(net, 'FAST', 'обычный')).toBe(0);
    // срочным доступны оба — и оба реально используются
    expect(servedOf(net, 'FAST', 'срочный')).toBeGreaterThan(5_000);
    expect(servedOf(net, 'SLOW', 'срочный')).toBeGreaterThan(5_000);
  });

  it('доли ДОСТУПНЫХ рёбер нормируются на их сумму, а не на единицу', () => {
    /*
     * Замок найден МУТАЦИЕЙ: «снять нормировку» пережила первый набор, потому
     * что во всех тогдашних сценах доступные рёбра давали в сумме ровно 1 или
     * оставались в единственном числе — то есть семейство сцен было узким, а не
     * физика надёжной.
     *
     * Здесь у срочных ДВА доступных ребра по 0.25 (сумма 0.5), у обычных — одно
     * на 0.5. Ожидание: между A и B срочные делятся ПОПОЛАМ.
     * Без нормировки `u = rng()` попадал бы за 0.5 в половине случаев и все эти
     * заявки уезжали бы в последнее доступное ребро — вышло бы 25/75, то есть
     * втрое. Проверяется РАВЕНСТВО плеч с допуском 5%, а не «оба больше нуля».
     */
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.8 },
          route: 'ПРИЁМ',
          classes: [
            { id: 'срочный', share: 0.5, priority: 1 },
            { id: 'обычный', share: 0.5, priority: 2 },
          ],
        },
        {
          id: 'ПРИЁМ',
          kind: 'station',
          servers: 4,
          service: { kind: 'exponential', mean: 1 },
          out: [
            { to: 'A', prob: 0.25, classes: ['срочный'] },
            { to: 'B', prob: 0.25, classes: ['срочный'] },
            { to: 'C', prob: 0.5, classes: ['обычный'] },
          ],
        },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'C', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const a = servedOf(net, 'A', 'срочный');
    const b = servedOf(net, 'B', 'срочный');
    expect(a).toBeGreaterThan(15_000);
    expect(b).toBeGreaterThan(15_000);
    expect(Math.abs(a - b) / (a + b)).toBeLessThan(0.05);
  });

  it('маршрут по классу действует и ПОСЛЕ БАРЬЕРА СБОРКИ (fork/join, Ф27)', () => {
    /*
     * 🔴 Замок добавлен после независимого ревью: оно СЛОМАЛО копию розыгрыша у
     * барьера (мутация «routeFromJoin ведёт в мёртвый код») и весь набор остался
     * зелёным — сцены барьера в файле не было вовсе, хотя шапка обещает
     * стеречь расхождение всех трёх копий (станция / барьер / дорога).
     */
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.5 },
          route: 'F1',
          classes: [
            { id: 'срочный', share: 0.5, priority: 1 },
            { id: 'обычный', share: 0.5, priority: 2 },
          ],
        },
        { id: 'F1', kind: 'fork', branches: ['A', 'B'] },
        { id: 'A', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J1', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J1', prob: 1 }] },
        {
          id: 'J1',
          kind: 'join',
          out: [
            { to: 'FAST', prob: 0.5, classes: ['срочный'] },
            { to: 'SLOW', prob: 0.5, classes: ['обычный'] },
          ],
        },
        { id: 'FAST', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SLOW', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(servedOf(net, 'FAST', 'обычный')).toBe(0);
    expect(servedOf(net, 'SLOW', 'срочный')).toBe(0);
    expect(servedOf(net, 'FAST', 'срочный')).toBeGreaterThan(20_000);
    expect(servedOf(net, 'SLOW', 'обычный')).toBeGreaterThan(20_000);
  });

  it('маршрут по классу действует и ПОСЛЕ УЗЛА-ЗАДЕРЖКИ (дорога, Ф53)', () => {
    /*
     * Три копии розыгрыша ребра (станция, барьер, транзит) — приглашение к
     * расхождению: правку забывают в одной из них, и «срочные не заходят на
     * общий склад» оказывается верно после станции и неверно после дороги.
     */
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.5 },
          route: 'ПУТЬ',
          classes: [
            { id: 'срочный', share: 0.5, priority: 1 },
            { id: 'обычный', share: 0.5, priority: 2 },
          ],
        },
        {
          id: 'ПУТЬ',
          kind: 'transit',
          time: { kind: 'exponential', mean: 2 },
          out: [
            { to: 'FAST', prob: 0.5, classes: ['срочный'] },
            { to: 'SLOW', prob: 0.5, classes: ['обычный'] },
          ],
        },
        { id: 'FAST', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SLOW', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(servedOf(net, 'FAST', 'обычный')).toBe(0);
    expect(servedOf(net, 'SLOW', 'срочный')).toBe(0);
    expect(servedOf(net, 'FAST', 'срочный')).toBeGreaterThan(20_000);
    expect(servedOf(net, 'SLOW', 'обычный')).toBeGreaterThan(20_000);
  });
});

describe('Ф54-cls: отказы по маршрутам — ДО прогона, а не молча', () => {
  it('неизвестный id класса на ребре — отказ (опечатка = ребро для никого)', () => {
    expect(() => simulate(split(['сроный'], ['обычный']), LONG)).toThrow(/класса «сроный» в сети нет/);
  });

  it('пустой список классов на ребре — отказ', () => {
    expect(() => simulate(split([], ['обычный']), LONG)).toThrow(/список классов пуст/);
  });

  it('маршрут по классам в сети БЕЗ классов — отказ', () => {
    const net = split(['срочный'], ['обычный']);
    delete (net.nodes[0] as { classes?: unknown }).classes;
    expect(() => simulate(net, LONG)).toThrow(/классов в сети нет/);
  });

  it('класс без единого доступного выхода — отказ, а не застрявшая заявка', () => {
    // оба ребра только для срочных: обычным идти некуда
    expect(() => simulate(split(['срочный'], ['срочный']), LONG)).toThrow(/для класса «обычный» не открыто/);
  });

  it('тупик по классу ЗА РАСЩЕПИТЕЛЕМ тоже ловится до прогона', () => {
    /*
     * Найдено МУТАЦИЕЙ «достижимость не раскрывает расщепитель»: она пережила
     * набор, потому что ни одна сцена не проверяла узел, до которого класс
     * доходит ЧЕРЕЗ fork. Ветви наследуют класс родителя, значит тупик на ветви
     * — такой же тупик, и молчать о нём нельзя.
     */
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.5 },
          route: 'F1',
          classes: [
            { id: 'срочный', share: 0.5, priority: 1 },
            { id: 'обычный', share: 0.5, priority: 2 },
          ],
        },
        { id: 'F1', kind: 'fork', branches: ['A', 'B'] },
        // на ветви A обычным идти некуда — а доходят они сюда именно через fork
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J1', prob: 1, classes: ['срочный'] }] },
        { id: 'B', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J1', prob: 1 }] },
        { id: 'J1', kind: 'join', out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(() => simulate(net, LONG)).toThrow(/узел «A»[\s\S]*для класса «обычный» не открыто/);
  });

  it('🔴 ВТОРАЯ СТУПЕНЬ маршрута законна: узел, куда класс не доходит, не требует выхода', () => {
    /*
     * Найдено независимым ревью (HIGH, ЛОЖНЫЙ отказ): требование «выход для
     * каждого класса» проверялось на КАЖДОМ размеченном узле без учёта того,
     * попадает ли класс туда вообще. Собрать «срочные → FAST, обычные → SLOW, а
     * SLOW делит СВОЙ поток между двумя складами» было нельзя: движок отказывал
     * словами «класс „срочный" на SLOW застрял бы» — при том что срочные в SLOW
     * не приходят никогда. Фича работала ровно на одну развилку.
     */
    const net = split(['срочный'], ['обычный']);
    const slow = net.nodes.find((n) => n.id === 'SLOW') as { out: unknown };
    net.nodes.push({
      id: 'СКЛАД1', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 },
      out: [{ to: 'SINK', prob: 1 }],
    });
    net.nodes.push({
      id: 'СКЛАД2', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 },
      out: [{ to: 'SINK', prob: 1 }],
    });
    slow.out = [
      { to: 'СКЛАД1', prob: 0.5, classes: ['обычный'] },
      { to: 'СКЛАД2', prob: 0.5, classes: ['обычный'] },
    ];
    expect(() => simulate(net, LONG)).not.toThrow();
    // и это не «отказ выключили»: настоящий тупик по-прежнему ловится
    slow.out = [{ to: 'СКЛАД1', prob: 1, classes: ['срочный'] }];
    expect(() => simulate(net, LONG)).toThrow(/для класса «обычный» не открыто/);
  });
});
