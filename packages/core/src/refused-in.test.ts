import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';

/**
 * Ф54 — ОТКАЗ «МЕСТ НЕТ» ПОЛУЧАЕТ ИМЯ УЗЛА.
 *
 * Зачем. Отказ приёма жил ОДНИМ глобальным счётчиком `dropped`, и потребитель не
 * мог сказать, на каком узле теряется спрос. Цена этого была замерена в шаге 4м
 * связки с GPI: `lossPct = 0.00056 %` при 25.5 % отказов «мест нет» — процент
 * считался по одному нетерпению. У GPI такое поле идёт с `dir: 'down'`, то есть
 * ноль там красится ЗЕЛЁНЫМ: «потерь нет».
 *
 * Что проверяем:
 *   1. поле есть и растёт у ТОГО узла, который отказал;
 *   2. сумма `refusedIn` по станциям == глобальный `dropped` — то есть отказ
 *      разложен ПОЛНОСТЬЮ, а не «частично, и мы не знаем насколько»;
 *   3. поля НЕТ там, где отказ невозможен (иначе падают отпечатки Ф21/Ф27);
 *   4. внутренняя вместимость поля НЕ включает: полный узел внутри сети не
 *      отказывает, а блокирует апстрим — это задержка, а не потеря.
 */
describe('Ф54 отказ «мест нет» разложен по узлам', () => {
  const RUN: RunCfg = { seed: 4242, warmup: 500, horizon: 20_000 };

  /** Источник бьёт в узел с маленьким входом: часть заявок узел не примет. */
  const TIGHT: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 3 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'lognormal', mean: 1.2, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('узел, отказавший в приёме, назван — и счётчик не пустой', () => {
    const r = simulate(TIGHT, RUN);
    const a = r.stations.find((s) => s.id === 'A');
    expect(a).toBeDefined();
    expect(a!.refusedIn).toBeGreaterThan(0);
  });

  it('отказ разложен ПОЛНОСТЬЮ: сумма по узлам == глобальный dropped', () => {
    const r = simulate(TIGHT, RUN);
    const sum = r.stations.reduce((acc, s) => acc + (s.refusedIn ?? 0), 0);
    expect(r.dropped).toBeGreaterThan(0);
    expect(sum).toBe(r.dropped);
  });

  it('счётчик — доля потока, а не единичный случай (иначе замок ничего не стережёт)', () => {
    const r = simulate(TIGHT, RUN);
    const a = r.stations.find((s) => s.id === 'A')!;
    const offered = a.served + (a.refusedIn ?? 0);
    // сцена подобрана перегруженной: отказ должен быть заметной долей предложенного
    expect((a.refusedIn ?? 0) / offered).toBeGreaterThan(0.1);
  });

  /*
   * Замок против «приписать соседу». На сцене с ОДНИМ узлом мутация «считать
   * отказ любой станции» выживает: узел один, и промах незаметен. Здесь два
   * источника бьют в два разных узла с РАЗНОЙ теснотой — счётчики обязаны
   * разойтись, и разойтись в правильную сторону.
   */
  it('отказ приписан ТОМУ узлу, который отказал, а не соседнему', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'S1', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 4 }, route: 'TIGHT' },
        { id: 'S2', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 4 }, route: 'WIDE' },
        // 🔴 ПОРЯДОК УЗЛОВ ЗДЕСЬ — ЧАСТЬ ЗАМКА. Пока отказывающий узел стоял ПЕРВЫМ,
        // мутация «приписывать отказ station[0]» выживала: «первый» и «отказавший»
        // были одним и тем же узлом. Отказывающий TIGHT объявлен ВТОРЫМ намеренно.
        { id: 'WIDE', kind: 'station', servers: 4, inputCap: 40, service: { kind: 'lognormal', mean: 0.2, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'TIGHT', kind: 'station', servers: 1, inputCap: 1, service: { kind: 'lognormal', mean: 1.5, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, RUN);
    const tight = r.stations.find((s) => s.id === 'TIGHT')!;
    const wide = r.stations.find((s) => s.id === 'WIDE')!;
    // тесный узел отказывает массово, широкий — не отказывает вовсе
    expect(tight.refusedIn ?? 0).toBeGreaterThan(1000);
    expect(wide.refusedIn ?? 0).toBe(0);
    expect((tight.refusedIn ?? 0) + (wide.refusedIn ?? 0)).toBe(r.dropped);
  });

  /*
   * Замок на ОКОННЫЙ ГЕЙТ. Равенство «сумма == dropped» его не стережёт: если
   * снять гейт, оба счётчика вырастут ВМЕСТЕ и равенство уцелеет — соврёт само
   * число (потери прогрева затекут в метрику окна, дефект Ф24 H-5). Сравниваем
   * тот же прогон с прогревом и без: с прогревом отказов обязано быть МЕНЬШЕ.
   */
  it('счётчик живёт по ОКНУ: потери прогрева в него не затекают', () => {
    const refusedOf = (run: RunCfg): number =>
      simulate(TIGHT, run).stations.find((s) => s.id === 'A')!.refusedIn ?? 0;
    const сОкном = refusedOf({ seed: 4242, warmup: 500, horizon: 20_000 });
    const безПрогрева = refusedOf({ seed: 4242, warmup: 0, horizon: 20_000 });
    expect(сОкном).toBeGreaterThan(0);
    expect(сОкном).toBeLessThan(безПрогрева);
  });

  it('ВНУТРЕННЯЯ вместимость поля не включает: там блокировка, а не потеря', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 3 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'lognormal', mean: 1.5, cv: 1.6 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, RUN);
    for (const s of r.stations) expect(s.refusedIn).toBeUndefined();
    expect(r.dropped).toBe(0);
  });

  it('сеть без конечного входа у цели источника: поля нет — отпечаток не сдвинут', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.7 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.9, cv: 0.7 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, RUN);
    for (const s of r.stations) expect(s.refusedIn).toBeUndefined();
    // и то же самое побитово: поле не протекло в сериализацию
    expect(JSON.stringify(r)).not.toContain('refusedIn');
  });

  /*
   * Ф54-Б2: гибель в мёртвой очереди названа по узлу-ИСТОЧНИКУ, а не по узлу,
   * который хоронит. Раньше «теряет тот, кто хоронит» — и per-node картина врала:
   * узел, гонящий брак, выглядел чистым, а DLQ — единственным виновником.
   */
  describe('Ф54-Б2 гибель в DLQ названа по узлу-источнику', () => {
    const WITH_DLQ: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
        // 🔴 порядок намеренный: узел, гонящий брак, стоит НЕ первым — иначе
        // мутация «приписать первой станции» была бы неотличима (урок Ф54)
        { id: 'CLEAN', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.3, cv: 0.6 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.5, cv: 0.7 }, out: [{ to: 'DEAD', prob: 0.3 }, { to: 'CLEAN', prob: 0.7 }] },
        { id: 'DEAD', kind: 'dlq' },
        { id: 'SINK', kind: 'sink' },
      ],
    };

    it('счётчик у узла, ГНАВШЕГО брак, а у чистого — ноль', () => {
      const r = simulate(WITH_DLQ, RUN);
      const a = r.stations.find((s) => s.id === 'A')!;
      const clean = r.stations.find((s) => s.id === 'CLEAN')!;
      expect(a.toDlq ?? 0).toBeGreaterThan(100);
      expect(clean.toDlq ?? 0).toBe(0);
    });

    it('разложено ПОЛНОСТЬЮ: сумма по узлам == общий счётчик мёртвой очереди', () => {
      const r = simulate(WITH_DLQ, RUN);
      const sum = r.stations.reduce((acc, s) => acc + (s.toDlq ?? 0), 0);
      expect(r.dlqCount).toBeGreaterThan(0);
      expect(sum).toBe(r.dlqCount);
    });

    it('поля НЕТ у сети без мёртвой очереди — отпечаток не сдвинут', () => {
      const r = simulate(TIGHT, RUN);
      for (const s of r.stations) expect(s.toDlq).toBeUndefined();
      expect(JSON.stringify(r)).not.toContain('toDlq');
    });

    it('счётчик живёт по ОКНУ: гибель в прогреве в него не затекает', () => {
      const at = (run: RunCfg): number =>
        simulate(WITH_DLQ, run).stations.find((s) => s.id === 'A')!.toDlq ?? 0;
      const сОкном = at({ seed: 4242, warmup: 500, horizon: 20_000 });
      const безПрогрева = at({ seed: 4242, warmup: 0, horizon: 20_000 });
      expect(сОкном).toBeGreaterThan(0);
      expect(сОкном).toBeLessThan(безПрогрева);
    });
  });

  it('отпечаток сети С отказом стабилен между прогонами (сид тот же)', () => {
    const fp = (r: unknown): string => createHash('sha256').update(JSON.stringify(r)).digest('hex');
    expect(fp(simulate(TIGHT, RUN))).toBe(fp(simulate(TIGHT, RUN)));
  });

  /*
   * 🔴 АУДИТ: потеря от исчерпания повторов отнесена ЦЕЛИ, а не отправителю.
   * Замер аудитора на прежнем коде: гибнет 43 % потока, отправитель получал
   * 42.94 % потерь, а само горлышко — 0.00 % и зелёный цвет на карте.
   */
  describe('Ф54-Б4 исчерпание повторов винит того, кто НЕ ПРИНЯЛ', () => {
    const RETRY: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 4, service: { kind: 'lognormal', mean: 0.3, cv: 0.6 },
          out: [{ to: 'B', prob: 1, retry: { maxAttempts: 2, backoff: { kind: 'const', delay: 0.2 }, dlq: 'DEAD' } }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 1, service: { kind: 'lognormal', mean: 1, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'DEAD', kind: 'dlq' },
        { id: 'SINK', kind: 'sink' },
      ],
    };

    it('потерю не приписывают НИКОМУ: ни горлышку, ни отправителю', () => {
      const r = simulate(RETRY, RUN);
      const a = r.stations.find((s) => s.id === 'A')!;
      const b = r.stations.find((s) => s.id === 'B')!;
      expect(r.dlqCount).toBeGreaterThan(1000);
      // отправитель невиновен: он исправно предлагал работу
      expect(a.toDlq ?? 0).toBe(0);
      // цель тоже не назвать: погибшие ею НЕ обслужены и в её знаменатель не входят
      expect(b.toDlq ?? 0).toBe(0);
    });

    it('сумма ОТСТАЁТ от общего счётчика — значит выгрузка обязана промолчать', () => {
      const r = simulate(RETRY, RUN);
      const sum = r.stations.reduce((acc, s) => acc + (s.toDlq ?? 0), 0);
      expect(sum).toBeLessThan(r.dlqCount);
    });
  });
});

/**
 * АУДИТ 0813 — УСЛОВНОЕ ПОЛЕ ПРИНАДЛЕЖИТ СТАНЦИИ, А НЕ СЕТИ.
 *
 * Прежние флаги были общесетевыми: стоило где-то в сети появиться конечному входу
 * или мёртвой очереди — и поле возникало у ВСЕХ станций. Ноль там читается не как
 * «такого рода потерь тут не бывает», а как ИЗМЕРЕННЫЙ ноль: выгрузка отдаёт GPI
 * 0 %, а у него `dir: 'down'` красит ноль ЗЕЛЁНЫМ. Ветка выгрузки «полей нет ни у
 * кого → процент не выгружаем» при общесетевом флаге не срабатывала НИКОГДА.
 *
 * Замер дефекта (λ=1.2, ENTRY с `inputCap: 2` → DOWN без буфера): ENTRY честно
 * терял 31.05 %, а DOWN уезжал на карту руководителя как «0 % потерь» — при том,
 * что источник в него не целится и отказать он не может физически.
 *
 * Замки ниже стоят ПАРАМИ «нет там, где невозможно» + «есть там, где возможно»:
 * поодиночке первый переживал бы мутацию «убрать поле у всех».
 */
describe('условное поле — по станции, а не по сети', () => {
  const RUN2: RunCfg = { seed: 4242, warmup: 500, horizon: 20_000 };

  /** Отказ ВОЗМОЖЕН только у ENTRY: источник целится в него, и буфер конечен. */
  const ENTRY_ONLY: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'ENTRY' },
      { id: 'ENTRY', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'lognormal', mean: 1, cv: 0.8 }, out: [{ to: 'DOWN', prob: 1 }] },
      { id: 'DOWN', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.5, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('🔴 станция, в которую источник НЕ целится, поля refusedIn не получает', () => {
    const r = simulate(ENTRY_ONLY, RUN2);
    const down = r.stations.find((s) => s.id === 'DOWN')!;
    // именно ОТСУТСТВИЕ, а не ноль: ноль у GPI означает «потерь нет» и красится зелёным
    expect(down.refusedIn).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(down, 'refusedIn')).toBe(false);
  });

  it('а цель источника с конечным буфером поле получает, и оно не пустое', () => {
    const r = simulate(ENTRY_ONLY, RUN2);
    const entry = r.stations.find((s) => s.id === 'ENTRY')!;
    expect(entry.refusedIn).toBeGreaterThan(0);
  });

  /** Гибель в DLQ возможна только у KILLER: у него ребро в мёртвую очередь. */
  const ONE_KILLER: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'KILLER' },
      { id: 'KILLER', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.5, cv: 0.8 },
        out: [{ to: 'DEAD', prob: 0.3 }, { to: 'CLEAN', prob: 0.7 }] },
      { id: 'CLEAN', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'DEAD', kind: 'dlq' },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('🔴 станция без ребра в мёртвую очередь поля toDlq не получает', () => {
    const r = simulate(ONE_KILLER, RUN2);
    const clean = r.stations.find((s) => s.id === 'CLEAN')!;
    expect(clean.toDlq).toBeUndefined();
  });

  it('а станция с ребром в мёртвую очередь поле получает, и оно не пустое', () => {
    const r = simulate(ONE_KILLER, RUN2);
    const killer = r.stations.find((s) => s.id === 'KILLER')!;
    expect(killer.toDlq).toBeGreaterThan(0);
  });

  /**
   * Предохранитель циркуляции срезает заявку на ЛЮБОЙ станции, поэтому здесь флаг
   * честно широкий: ноль у соседа означает «этот вид потерь возможен, и его не было».
   */
  it('предохранитель циркуляции включён — поле у ВСЕХ станций, и это правда', () => {
    const LOOP: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 },
          out: [{ to: 'A', prob: 0.5 }, { to: 'SINK', prob: 0.5 }] },
        { id: 'DEAD', kind: 'dlq' },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(LOOP, { ...RUN2, maxVisits: 4, dlqOnMaxVisits: 'DEAD' });
    for (const st of r.stations) expect(st.toDlq, st.id).toBeDefined();
    expect(r.dlqCount).toBeGreaterThan(0);
  });

  it('без предохранителя и без DLQ в сети поля нет ни у кого', () => {
    const PLAIN: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(PLAIN, RUN2);
    for (const st of r.stations) {
      expect(st.toDlq, st.id).toBeUndefined();
      expect(st.refusedIn, st.id).toBeUndefined();
    }
  });
});

/**
 * РЕВЬЮ АУДИТА: «предохранитель настроен» ≠ «срез возможен».
 *
 * Первая редакция поштучных флагов включала `toDlq` у ВСЕХ станций, стоило задать
 * `dlqOnMaxVisits`, — и возвращала зелёный ноль, который правка чинила. Замер
 * ревьюера: цепь `A→B→SINK` с предохранителем и умолчанием `maxVisits`
 * (1 000 000) давала `toDlq: 0` обеим при `dlqCount = 0`.
 *
 * Срез достижим только при ПОВТОРНЫХ проходах, то есть при цикле в маршруте.
 */
describe('предохранитель циркуляции: поле только там, где срез ДОСТИЖИМ', () => {
  const RUN3: RunCfg = { seed: 4242, warmup: 500, horizon: 20_000 };
  const chain = (): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'DEAD', kind: 'dlq' },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  it('🔴 предохранитель задан, но цикла нет и лимит недостижим — поля НЕТ', () => {
    const r = simulate(chain(), { ...RUN3, dlqOnMaxVisits: 'DEAD' }); // maxVisits по умолчанию
    expect(r.dlqCount).toBe(0);
    for (const st of r.stations) expect(st.toDlq, st.id).toBeUndefined();
  });

  it('🔴 лимит выше потолка визитов (цепь из двух станций, maxVisits 9) — поля НЕТ', () => {
    const r = simulate(chain(), { ...RUN3, dlqOnMaxVisits: 'DEAD', maxVisits: 9 });
    for (const st of r.stations) expect(st.toDlq, st.id).toBeUndefined();
  });

  it('а с петлёй возврата срез достижим — поле есть у всех, и счётчик не пуст', () => {
    const loop: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 },
          out: [{ to: 'A', prob: 0.5 }, { to: 'SINK', prob: 0.5 }] },
        { id: 'DEAD', kind: 'dlq' },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(loop, { ...RUN3, dlqOnMaxVisits: 'DEAD', maxVisits: 4 });
    for (const st of r.stations) expect(st.toDlq, st.id).toBeDefined();
    expect(r.dlqCount).toBeGreaterThan(0);
  });

  it('🔴 адрес предохранителя не указывает на узел DLQ — поля НЕТ (конъюнкт живой)', () => {
    const r = simulate(chain(), { ...RUN3, dlqOnMaxVisits: 'НЕТ-ТАКОГО', maxVisits: 1 });
    for (const st of r.stations) expect(st.toDlq, st.id).toBeUndefined();
  });
});
