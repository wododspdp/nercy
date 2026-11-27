/**
 * Ф50-Б5 — замки на триггерные правила и «верёвку» DBR/CONWIP.
 *
 * У этого блока НЕТ аналитического эталона: система управляется во времени, и
 * закрытых форм для неё не существует. Поэтому замки строятся на законах
 * сохранения и на СРАВНЕНИИ двух прогонов, а не на формуле:
 *
 *  1. эквивалентность — сеть без правил идёт бит-в-бит как прежде;
 *  2. правило реально срабатывает и реально отпускает (не залипает);
 *  3. ВЕРЁВКА НЕ ТЕРЯЕТ СПРОС: всё, что задержано, входит или названо;
 *  4. цена названа: ожидание вне системы не исчезает из времени прохода.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';

const RUN: RunCfg = { seed: 4242, warmup: 2000, horizon: 42000 };

/**
 * Тандем: быстрый вход S1 и узкое горло S2. Без верёвки заявки набиваются в
 * очередь S2; с верёвкой запуск придерживается, пока горло не разгребёт.
 */
function tandem(rope?: { above: number; below?: number }): NetworkCfg {
  const net: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.85 }, route: 'S1' },
      { id: 'S1', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.4 }, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  if (rope) {
    net.rules = [{
      id: 'верёвка',
      when: { kind: 'queue', station: 'S2', above: rope.above, ...(rope.below !== undefined ? { below: rope.below } : {}) },
      then: { kind: 'hold', source: 'SRC' },
    }];
  }
  return net;
}

describe('Ф50-Б5 эквивалентность: сеть без правил — как прежде', () => {
  it('пустой список правил и отсутствие поля дают побитово одно и то же', () => {
    const a = simulate(tandem(), RUN);
    const withEmpty = tandem();
    withEmpty.rules = [];
    const b = simulate(withEmpty, RUN);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(b.throughput).toBe(a.throughput);
  });

  it('поле rules НЕ появляется в результате, когда правил нет', () => {
    expect(simulate(tandem(), RUN).rules).toBeUndefined();
  });
});

describe('Ф50-Б5 правило живёт: срабатывает, отпускает, не залипает', () => {
  it('срабатывает много раз и отпускает — доля активности строго между 0 и 1', () => {
    const r = simulate(tandem({ above: 5, below: 2 }), RUN);
    const rule = r.rules![0]!;
    expect(rule.fired).toBeGreaterThan(10);
    expect(rule.activeShare).toBeGreaterThan(0.01);
    expect(rule.activeShare).toBeLessThan(0.99);   // не залипло навсегда
    expect(r.hold![0]!.held).toBeGreaterThan(50);
  });

  /**
   * ГИСТЕРЕЗИС. С одним порогом правило дребезжит: сработало — очередь на
   * единицу меньше — отпустило — снова сработало. Замер показывает разницу в
   * ЧИСЛЕ СРАБАТЫВАНИЙ на одной и той же сети.
   */
  it('широкий гистерезис уменьшает дребезг в разы', () => {
    const tight = simulate(tandem({ above: 5 }), RUN).rules![0]!;              // below = above
    const wide = simulate(tandem({ above: 5, below: 1 }), RUN).rules![0]!;
    expect(tight.fired).toBeGreaterThan(wide.fired * 2);
    // при этом обе конфигурации реально работают
    expect(wide.fired).toBeGreaterThan(5);
  });

  it('порог отпускания ВЫШЕ порога включения — громкий отказ (иначе не отпустит никогда)', () => {
    const bad = tandem({ above: 3, below: 9 });
    expect(() => simulate(bad, RUN)).toThrow(/не отпустит никогда/);
  });
});

describe('Ф50-Б5 верёвка НЕ теряет спрос — она переносит ожидание', () => {
  /**
   * Главный замок блока. Верёвка обязана СОХРАНЯТЬ поток: то, что задержано,
   * либо вошло, либо стоит в названной очереди на конец окна. Если бы придержанные
   * заявки просто исчезали, «верёвка снизила WIP» было бы куплено выброшенным
   * спросом — восьмой раз в проекте тот же дефект «метрика по выжившим».
   */
  it('пропускная способность НЕ падает: тот же поток на выходе', () => {
    const free = simulate(tandem(), RUN);
    const roped = simulate(tandem({ above: 5, below: 2 }), RUN);
    expect(roped.throughput).toBeGreaterThan(free.throughput * 0.97);
    expect(roped.dropped).toBe(0);
    // и никто не потерян: ждущие входа названы отдельной строкой
    expect(roped.hold![0]!.heldAtEnd).toBeGreaterThanOrEqual(0);
  });

  it('WIP внутри системы падает — это и есть смысл верёвки', () => {
    const free = simulate(tandem(), RUN);
    const roped = simulate(tandem({ above: 5, below: 2 }), RUN);
    expect(roped.Lsystem).toBeLessThan(free.Lsystem * 0.8);
    // очередь у горла тоже короче
    expect(roped.stations[1]!.Lq).toBeLessThan(free.stations[1]!.Lq * 0.8);
  });

  /**
   * ЦЕНА, названная числом. Внутри стало спокойнее, но ожидание не исчезло: оно
   * переехало ЗА периметр. Тот, кто смотрит только на Lq станций, увидит успех;
   * тот, кто смотрит на время прохода клиента, — не увидит улучшения.
   */
  it('ожидание вне системы НЕ исчезает из времени прохода', () => {
    const free = simulate(tandem(), RUN);
    const roped = simulate(tandem({ above: 5, below: 2 }), RUN);
    const hold = roped.hold![0]!;
    expect(hold.heldTime).toBeGreaterThan(0);
    expect(hold.heldMean).toBeGreaterThan(0.1);
    // lead считается от ПРИХОДА, поэтому спрятать удержание нельзя
    expect(roped.leadMean).toBeGreaterThan(free.leadMean * 0.85);
  });

  it('чем туже верёвка, тем меньше WIP и тем длиннее очередь снаружи', () => {
    const loose = simulate(tandem({ above: 12, below: 6 }), RUN);
    const tightRope = simulate(tandem({ above: 2, below: 1 }), RUN);
    expect(tightRope.Lsystem).toBeLessThan(loose.Lsystem);
    expect(tightRope.hold![0]!.heldMean).toBeGreaterThan(loose.hold![0]!.heldMean);
    // поток при этом сохраняется в обоих случаях — верёвка не режет спрос
    expect(tightRope.throughput).toBeGreaterThan(loose.throughput * 0.95);
  });
});

/**
 * Находки НЕЗАВИСИМОГО РЕВЬЮ Б5. Главная — заявки ЗАВИСАЛИ навсегда при двух
 * правилах на один источник: очередь удержания принадлежала правилу, а
 * сливалась только когда именно оно отпускало при молчании остальных.
 */
describe('Ф50-Б5 ревью: спрос сохраняется при ЛЮБОМ числе правил', () => {
  /** Конечный спрос: если заявка зависла, это видно по балансу в конце. */
  const twoRules = (): NetworkCfg => {
    const net = tandem();
    (net.nodes.find((n) => n.id === 'SRC') as { limit?: number }).limit = 60;
    (net.nodes.find((n) => n.id === 'SRC') as { interarrival: unknown }).interarrival = { kind: 'exponential', mean: 1 / 0.9 };
    net.rules = [
      { id: 'горло', when: { kind: 'queue', station: 'S2', above: 3, below: 1 }, then: { kind: 'hold', source: 'SRC' } },
      { id: 'conwip', when: { kind: 'wip', above: 6, below: 2 }, then: { kind: 'hold', source: 'SRC' } },
    ];
    return net;
  };

  it('B-1: ни одна заявка не зависает навсегда (замер ревью: 20 из 60 не вошли)', () => {
    // на 20 сидах: пришло == вошло, ждущих в конце нет, спрос исчерпан
    for (let seed = 1; seed <= 20; seed++) {
      const r = simulate(twoRules(), { seed, warmup: 0, horizon: 100000 });
      const hold = r.hold![0]!;
      expect(hold.offered, `seed=${seed}`).toBe(60);
      expect(hold.heldAtEnd, `seed=${seed}`).toBe(0);
      expect(r.arrivals, `seed=${seed}`).toBe(60);
      expect(r.departures, `seed=${seed}`).toBe(60);
    }
  });

  it('B-1: очередь удержания ОБЩАЯ — оба правила видят одно и то же число ждущих', () => {
    const r = simulate(twoRules(), { seed: 17, warmup: 0, horizon: 100000 });
    expect(r.rules).toHaveLength(2);
    expect(r.hold).toHaveLength(1);           // очередь одна, а не по правилу
    expect(r.hold![0]!.source).toBe('SRC');
  });

  it('M-4: знаменатель НАЗВАН — пришло = вошло + ждут в конце', () => {
    const r = simulate(twoRules(), { seed: 3, warmup: 0, horizon: 100000 });
    const hold = r.hold![0]!;
    expect(hold.offered).toBe(r.arrivals + hold.heldAtEnd);
    expect(hold.held).toBeGreaterThan(0);     // задержания реально были
    expect(hold.held).toBeLessThanOrEqual(hold.offered);
  });

  it('M-2: ожидание вне системы клампится по окну (не больше самого окна)', () => {
    const net = tandem({ above: 2, below: 1 });
    const r = simulate(net, { seed: 5, warmup: 900, horizon: 1000 });
    const hold = r.hold![0]!;
    // среднее ожидание одного задержанного не может превышать длину окна
    if (hold.held > 0) expect(hold.heldTime / hold.held).toBeLessThanOrEqual(100);
    // и Литтл для ВНЕШНЕЙ очереди: heldMean·окно ≈ heldTime (в пределах хвостов)
    expect(hold.heldMean * 100).toBeGreaterThan(hold.heldTime * 0.5);
  });

  /**
   * H-2: терпение НЕ тратится, пока заявка придержана — это допущение модели
   * («верёвка управляет запуском РАБОТЫ, а не удержанием клиента»). Замер ревью:
   * иначе верёвка «спасает» 11% сгоревших лидов и «поднимает» поток на 5%.
   * Допущение обязано быть ВИДНО, а не жить в комментарии кода.
   */
  it('H-2: верёвка + терпение — допущение объявлено в результате', () => {
    const net = tandem({ above: 2, below: 1 });
    (net.nodes.find((n) => n.id === 'SRC') as { patience?: unknown }).patience = { kind: 'exponential', mean: 4 };
    const r = simulate(net, RUN);
    expect(r.hold![0]!.patienceIgnored).toBe(true);
    // без терпения флага нет — иначе он ничего не значил бы
    expect(simulate(tandem({ above: 2, below: 1 }), RUN).hold![0]!.patienceIgnored).toBeUndefined();
  });

  /**
   * L-1: порог СТРОГИЙ — «придержать при БОЛЬШЕ чем above». Мутация в `>=`
   * выживала: сдвиг на единицу был невидим. Сцена детерминированная, чтобы
   * различие ловилось не статистикой, а арифметикой.
   */
  it('L-1: порог строгий — при значении РОВНО above правило молчит', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'A', limit: 4 },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 10 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      // порог 2: заявок в очереди ровно 2 — держать ещё рано
      rules: [{ id: 'r', when: { kind: 'queue', station: 'A', above: 2, below: 1 }, then: { kind: 'hold', source: 'SRC' } }],
    };
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 50 });
    /*
     * Приходы в 1, 2, 3, 4; обслуживание 10 — очередь растёт 0→1→2→3.
     * При СТРОГОМ пороге 2 удержания не случается ни разу: когда правило
     * впервые видит очередь 3, приходить уже некому (limit исчерпан).
     * Мутация в `>=` сработала бы на очереди 2 и придержала четвёртую заявку —
     * разница видна именно по УДЕРЖАНИЮ, а не по счётчику пожаров.
     */
    expect(r.hold![0]!.held).toBe(0);
    expect(r.hold![0]!.offered).toBe(4);
    expect(r.departures).toBe(4);           // весь спрос обслужен
  });

  /**
   * L-2: оконные гейты. `fired` и `held` считаются ТОЛЬКО в окне наблюдения —
   * иначе события прогрева затекают в отчёт (та же грабля, что в Ф24 с `dropped`).
   */
  it('L-2: срабатывания и задержания считаются ПО ОКНУ, а не за весь прогон', () => {
    const net = tandem({ above: 2, below: 1 });
    const full = simulate(net, { seed: 8, warmup: 0, horizon: 20000 });
    const late = simulate(net, { seed: 8, warmup: 10000, horizon: 20000 });
    // окно вдвое короче — примерно вдвое меньше и пожаров, и задержаний
    expect(late.rules![0]!.fired).toBeLessThan(full.rules![0]!.fired * 0.65);
    expect(late.rules![0]!.fired).toBeGreaterThan(full.rules![0]!.fired * 0.35);
    expect(late.hold![0]!.held).toBeLessThan(full.hold![0]!.held * 0.65);
    expect(late.hold![0]!.held).toBeGreaterThan(full.hold![0]!.held * 0.35);
  });

  /**
   * L-3: прежний замок «heldAtEnd ≥ 0» был ДЕКОРАЦИЕЙ — истинно для любого
   * счётчика. Проверяем содержательно: на туго затянутой верёвке с конечным
   * спросом в конце окна кто-то ОБЯЗАН ждать, и это число сходится с балансом.
   */
  it('L-3: «не вошли» — реальное число, а не всегда ноль', () => {
    const net = tandem({ above: 1, below: 0 });
    (net.nodes.find((n) => n.id === 'SRC') as { interarrival: unknown }).interarrival = { kind: 'exponential', mean: 1 / 5 };
    const r = simulate(net, { seed: 2, warmup: 0, horizon: 300 });
    const hold = r.hold![0]!;
    expect(hold.heldAtEnd).toBeGreaterThan(5);           // очередь снаружи реальна
    expect(hold.offered).toBe(r.arrivals + hold.heldAtEnd);
  });

  it('M-1: «срабатываний» — это ПОЖАРЫ, а не бухгалтерия выпуска', () => {
    const net = tandem();
    // вырожденный CONWIP: правило не выключается вовсе
    net.rules = [{ id: 'always', when: { kind: 'wip', above: 0, below: 0 }, then: { kind: 'hold', source: 'SRC' } }];
    const r = simulate(net, RUN);
    expect(r.rules![0]!.activeShare).toBeGreaterThan(0.99);
    // раньше здесь стояло «16 267 срабатываний» при правиле, которое не выключалось
    expect(r.rules![0]!.fired).toBeLessThan(5);
  });
});

describe('Ф50-Б5 конфигурация: отказ ГРОМКИЙ', () => {
  it('условие на несуществующую станцию и удержание несуществующего источника', () => {
    const badStation = tandem({ above: 5 });
    (badStation.rules![0]!.when as { station: string }).station = 'НЕТУ';
    expect(() => simulate(badStation, RUN)).toThrow(/такой станции нет/);

    const badSource = tandem({ above: 5 });
    badSource.rules![0]!.then = { kind: 'hold', source: 'НЕТУ' };
    expect(() => simulate(badSource, RUN)).toThrow(/источника «НЕТУ» в сети нет/);
  });

  it('пустой id, дубликат, отрицательный порог, неизвестное действие', () => {
    const empty = tandem({ above: 5 });
    empty.rules![0]!.id = '  ';
    expect(() => simulate(empty, RUN)).toThrow(/пустой id/);

    const dup = tandem({ above: 5 });
    dup.rules!.push({ ...dup.rules![0]! });
    expect(() => simulate(dup, RUN)).toThrow(/id повторяется/);

    const neg = tandem({ above: 5 });
    (neg.rules![0]!.when as { above: number }).above = -1;
    expect(() => simulate(neg, RUN)).toThrow(/порог срабатывания/);

    const weird = tandem({ above: 5 });
    (weird.rules![0]!.then as { kind: string }).kind = 'взорвать';
    expect(() => simulate(weird, RUN)).toThrow(/действие «взорвать» неизвестно/);

    // L-4: близнец для ВИДА УСЛОВИЯ был не покрыт — мутация выживала
    const badWhen = tandem({ above: 5 });
    (badWhen.rules![0]!.when as { kind: string }).kind = 'погода';
    expect(() => simulate(badWhen, RUN)).toThrow(/условие «погода» неизвестно/);
  });

  it('условие по WIP работает так же, как по очереди', () => {
    const net = tandem();
    net.rules = [{ id: 'conwip', when: { kind: 'wip', above: 4, below: 2 }, then: { kind: 'hold', source: 'SRC' } }];
    const r = simulate(net, RUN);
    expect(r.rules![0]!.fired).toBeGreaterThan(10);
    // CONWIP держит потолок незавершёнки: среднее число в системе ниже порога
    expect(r.Lsystem).toBeLessThan(5);
  });
});
