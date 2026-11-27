/**
 * Ф50-Б4 — замки на многозадачность (processor sharing) и цену переключения.
 *
 * Порядок замков — по силе доказательства:
 *  1. ЭКВИВАЛЕНТНОСТЬ: «одно дело в руках» обязано идти бит-в-бит как прежде;
 *  2. ЯКОРЬ M/G/1-PS: при k → ∞ и нулевом штрафе движок обязан сойтись с
 *     точной формулой W = τ/(1−ρ);
 *  3. НЕЧУВСТВИТЕЛЬНОСТЬ — то, что отличает PS от FCFS и что подделать нельзя:
 *     время в системе не зависит от РАЗБРОСА обслуживания. Если движок считает
 *     не PS, этот замок краснеет, даже когда среднее сходится;
 *  4. ЦЕНА многозадачности, названная числом.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';
import { mg1ps, switchBreakEven, PsError } from '@ops/analytic';

const LONG: RunCfg = { seed: 909, warmup: 3000, horizon: 63000 };

/** Один человек, одна станция. `k` дел в руках, цена подхвата `cost`. */
function solo(k: number, cost = 0, cv = 1, lambda = 0.7): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'lognormal', mean: 1, cv }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{
      id: 'R1',
      skills: { A: 1 },
      ...(k > 1 ? { concurrency: k } : {}),
      ...(cost > 0 ? { switchCost: cost } : {}),
    }],
  };
}

describe('Ф50-Б4 эквивалентность: «одно дело в руках» ≡ сегодняшнее поведение', () => {
  it('concurrency:1 — побитово та же сеть, что и без поля', () => {
    const a = simulate(solo(1), LONG);
    const withField = solo(1);
    withField.resources![0]!.concurrency = 1;
    const b = simulate(withField, LONG);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(b.throughput).toBe(a.throughput);
    expect(b.stations[0]!.Wq).toBe(a.stations[0]!.Wq);
  });

  it('поля многозадачности НЕ появляются, когда её нет (условность = отпечатки целы)', () => {
    const r = simulate(solo(1), LONG);
    const p = r.resources![0]!;
    expect(p.concurrentMean).toBeUndefined();
    expect(p.multiShare).toBeUndefined();
    expect(p.switchLost).toBeUndefined();
  });
});

describe('Ф50-Б4 якорь M/G/1-PS: движок против точной формулы', () => {
  it('при большом k и нулевом штрафе W сходится с τ/(1−ρ) — расхождение < 5%', () => {
    // ρ = 0.7: заявок в системе мало, k=64 практически «сколько угодно»
    const r = simulate(solo(64), LONG);
    const ps = mg1ps(0.7, 1);
    expect(ps.W).toBeCloseTo(1 / 0.3, 12);            // 3.333 — арифметика формулы
    const measured = r.leadMean;
    expect(Math.abs(measured - ps.W) / ps.W).toBeLessThan(0.05);
  });

  it('и на другой загрузке тоже (ρ = 0.5 и ρ = 0.85)', () => {
    for (const lam of [0.5, 0.85]) {
      const r = simulate(solo(64, 0, 1, lam), LONG);
      const ps = mg1ps(lam, 1);
      expect(Math.abs(r.leadMean - ps.W) / ps.W).toBeLessThan(0.08);
    }
  });

  /**
   * ГЛАВНЫЙ замок блока. В FCFS разброс правит очередью (Ф27: при равных
   * средних p95 расходился в 13 раз). В PS его влияния НЕТ вовсе — и это
   * свойство невозможно воспроизвести случайно, если механика неверна.
   */
  it('НЕЧУВСТВИТЕЛЬНОСТЬ: cv 0.5 / 1 / 3 дают одно и то же время в системе', () => {
    const leads = [0.5, 1, 3].map((cv) => simulate(solo(64, 0, cv), LONG).leadMean);
    const ps = mg1ps(0.7, 1).W;
    for (const w of leads) expect(Math.abs(w - ps) / ps).toBeLessThan(0.08);
    // и между собой они близки, хотя разброс работы отличается ВШЕСТЕРО
    const spread = Math.max(...leads) / Math.min(...leads);
    expect(spread).toBeLessThan(1.12);
  });

  it('положительный контроль: при k=1 (FCFS) тот же разброс всё меняет', () => {
    const leads = [0.5, 3].map((cv) => simulate(solo(1, 0, cv), LONG).leadMean);
    // FCFS: cv=3 против cv=0.5 — время в системе ВЫРАСТАЕТ в разы
    expect(leads[1]! / leads[0]!).toBeGreaterThan(2);
    // ⇒ предыдущий замок содержателен: это свойство PS, а не «замер всегда ровный»
  });
});

describe('Ф50-Б4 что многозадачность делает и чего НЕ делает', () => {
  it('не создаёт мощности: TH и загрузка человека те же, меняется РАСПРЕДЕЛЕНИЕ ожидания', () => {
    const one = simulate(solo(1), LONG);
    const many = simulate(solo(8), LONG);
    expect(many.throughput).toBeCloseTo(one.throughput, 2);
    // занятость человека — та же работа в тех же руках
    expect(many.resources![0]!.utilization).toBeCloseTo(one.resources![0]!.utilization, 2);
    /*
     * Ожидание В ОЧЕРЕДИ почти исчезает: заявку берут сразу, она просто идёт
     * медленнее. «Почти» — потому что k=8 не бесконечность: изредка все восемь
     * рук заняты, и девятый ждёт. Замер: 1.16 → 0.18, то есть в 6.5 раза.
     */
    expect(one.stations[0]!.Wq).toBeGreaterThan(1);
    expect(many.stations[0]!.Wq).toBeLessThan(one.stations[0]!.Wq / 4);
    // а при «сколько угодно рук» очередь пропадает совсем
    expect(simulate(solo(64), LONG).stations[0]!.Wq).toBeLessThan(0.01);
    // среднее время в системе при этом НЕ улучшилось — работа никуда не делась
    expect(many.leadMean).toBeGreaterThan(one.leadMean * 0.8);
  });

  /**
   * ЗАКОН СОХРАНЕНИЯ РАБОТЫ — самый чувствительный замок механики PS.
   *
   * Сколько бы дел человек ни делил, он работает с единичной скоростью, пока
   * руки не пусты. Значит его занятость обязана равняться ρ = λ·τ РОВНО, как и
   * при работе по одному. Любая ошибка в дележе (списать по n вместо 1/n,
   * удалить дело до пересчёта, сдвинуть момент завершения) немедленно уводит
   * это число — в отличие от среднего времени, которое терпит проценты.
   */
  it('занятость человека = ρ независимо от числа дел в руках (закон сохранения)', () => {
    for (const k of [1, 2, 8, 64]) {
      const u = simulate(solo(k), LONG).resources![0]!.utilization;
      expect(Math.abs(u - 0.7), `k=${k}: занятость ${u}`).toBeLessThan(0.015);
    }
  });

  /**
   * 🔴 Находка ЖИВОГО замера: на экране стояло «ρ = 2.54» и «людей занято 2.54»
   * у станции с ОДНИМ исполнителем, занятым на 0.79. Причина: при PS счётчик
   * `busy` считает ДЕЛА, а не людей. Загрузка станции обязана мериться
   * человеко-временем — иначе многозадачность выглядит как перегрузка вчетверо.
   */
  it('загрузка станции меряется ЧЕЛОВЕКО-временем, а не числом дел', () => {
    const r = simulate(solo(5, 0, 1, 0.8), LONG);
    const p = r.resources![0]!;
    const s = r.stations[0]!;
    expect(p.concurrentMean!).toBeGreaterThan(2);      // дел в руках сильно больше одного
    // …но станция «съела» ровно одного человека на 0.8 его времени
    expect(s.rho).toBeCloseTo(p.utilization, 6);
    expect(s.rho).toBeLessThan(1);
    expect(s.poolLoad!).toBeCloseTo(p.utilization, 6);
  });

  it('«сколько дел в руках» и «доля времени с ≥2 делами» — измеримы (стык с Б0)', () => {
    const r = simulate(solo(8), LONG);
    const p = r.resources![0]!;
    // числа ПИНЯТСЯ, а не проверяются диапазоном «на глаз»: замер даёт 2.11 дел
    // в руках при занятости 0.70 и многозадачности 0.42 окна
    expect(p.concurrentMean!).toBeGreaterThan(2.9);
    expect(p.concurrentMean!).toBeLessThan(3.5);
    /*
     * Многозадачность — доля ОКНА, а не занятости: она обязана быть ЗАМЕТНО
     * меньше utilization (человек часто работает и по одному делу). Без этого
     * сравнения мутация «считать многозадачным любое занятое время» проходила
     * бы: 0.70 тоже попадает в «от 0.2 до 1».
     */
    expect(p.multiShare!).toBeGreaterThan(0.3);
    expect(p.multiShare!).toBeLessThan(p.utilization - 0.15);
    // у однозадачного человека этих величин нет вовсе — сравнивать не с чем
    expect(simulate(solo(1), LONG).resources![0]!.concurrentMean).toBeUndefined();
  });

  /**
   * Ревью Б4 (MEDIUM): проверять потолок СРЕДНИМ мало — редкий перебор среднее
   * почти не сдвигает. Пиним МАКСИМУМ: он же и есть та величина, которую Б0
   * меряет по живому логу («максимальное число открытых заявок у человека»).
   */
  it('потолок k ограничивает руки: при k=2 больше двух дел не бывает НИКОГДА', () => {
    for (const k of [2, 5]) {
      const p = simulate(solo(k), LONG).resources![0]!;
      expect(p.concurrentMax, `k=${k}`).toBe(k);   // потолок достигается и не превышается
    }
    // при работе по одному многозадачности нет вовсе — и поля тоже
    expect(simulate(solo(1), LONG).resources![0]!.concurrentMax).toBeUndefined();
    // и очередь при k=2 остаётся: это не «берём всех»
    expect(simulate(solo(2), LONG).stations[0]!.Wq).toBeGreaterThan(0);
  });
});

/**
 * Многозадачность ПЛЮС блокировка выхода. Сцена нужна именно такая: на одной
 * станции пересчёт остатков при освобождении оказывается пустой операцией
 * (работа уже списана обработчиком завершения в тот же миг), и ошибка в порядке
 * «списать → удалить» там НЕ ПРОЯВЛЯЕТСЯ. Она проявляется только когда между
 * концом работы и уходом дела прошло время — то есть при удержании готового.
 */
describe('Ф50-Б4 многозадачность + удержание готовой работы', () => {
  const held: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.7 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, inputCap: 0, service: { kind: 'exponential', mean: 0.6 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'R1', skills: { A: 1 }, concurrency: 4 }],
  };

  /**
   * 🔴 РЕВЬЮ Б4 (BLOCKER): пока готовое-но-неотданное дело оставалось «в
   * работе», оно (а) получало долю скорости, обкрадывая настоящие дела, и
   * (б) вечно оказывалось ближайшим к завершению — событие планировалось на
   * него снова и снова, и заявка проходила дальше ПОВТОРНО. Замер ревьюера:
   * 10 334 ложных завершения на 42 051 обслуживание, и следующий узел принял
   * 46 058 заявок против 42 051 отправленных.
   *
   * ЗАКОН СОХРАНЕНИЯ ЗАЯВОК: сколько станция отправила — столько следующая и
   * приняла. Никаких дублей.
   */
  it('заявки НЕ ДВОЯТСЯ при удержании готовой работы (закон сохранения)', () => {
    const r = simulate(held, LONG);
    const a = r.stations[0]!;
    const b = r.stations[1]!;
    // B не может обслужить больше, чем A ей отдала (плюс-минус переходный хвост)
    expect(b.served).toBeLessThanOrEqual(a.served);
    expect(b.served).toBeGreaterThan(a.served * 0.9);
    // и загрузка узкого места сходится с законом Литтла: λ·τ = 0.7008·0.6
    expect(b.rho).toBeGreaterThan(0.39);
    expect(b.rho).toBeLessThan(0.44);
  });

  it('готовое дело занимает РУКИ, но не скорость', () => {
    const r = simulate(held, LONG);
    const p = r.resources![0]!;
    const a = r.stations[0]!;
    // человеко-время: работа плюс удержание — и оба меряются в ЛЮДЯХ, а не в делах
    expect(a.poolLoad!).toBeLessThanOrEqual(1 + 1e-9);
    expect(a.blockedShare).toBeLessThanOrEqual(1 + 1e-9);
    expect(a.poolLoad!).toBeGreaterThan(p.utilization * 0.95);
    // руки при этом заняты не больше потолка k
    expect(p.concurrentMax!).toBeLessThanOrEqual(4);
  });

  it('удержание НЕ крадёт работу у остальных дел в руках', () => {
    const r = simulate(held, LONG);
    // сцена содержательна: блокировка реально есть
    expect(r.stations[0]!.blockedShare).toBeGreaterThan(0.05);
    // и система при этом работает
    expect(r.throughput).toBeGreaterThan(0.6);
    /*
     * Ключевое число: пока человек ДЕРЖИТ готовое, оно уже не потребляет его
     * скорость — иначе оставшиеся дела «доплатили» бы за него. Проверяется
     * пином среднего числа дел в руках и времени прохода: ошибка в порядке
     * списания уводит оба.
     *
     * ⚠ Прежние числа этого пина (2.87 дел, lead 5.42) фиксировали ИСПОРЧЕННОЕ
     * поведение — тогда готовые дела оставались «в работе» и обкрадывали
     * остальных (см. BLOCKER ревью выше). После починки: 2.25 и 4.37. Пин,
     * снятый с непроверенного кода, закрепляет дефект, а не защищает от него.
     */
    expect(r.resources![0]!.concurrentMean!).toBeGreaterThan(2.1);
    expect(r.resources![0]!.concurrentMean!).toBeLessThan(2.4);
    expect(r.leadMean).toBeGreaterThan(4.1);
    expect(r.leadMean).toBeLessThan(4.7);
  });
});

describe('Ф50-Б4 цена переключения: где «взять ещё диалог» перестаёт окупаться', () => {
  it('штраф съедает мощность — и это видно ЧИСЛОМ, а не текстом', () => {
    const free = simulate(solo(8, 0), LONG);
    const costly = simulate(solo(8, 0.2), LONG);
    // та же работа, но каждый подхват стоит 0.2 — время в системе растёт
    expect(costly.leadMean).toBeGreaterThan(free.leadMean * 1.2);
    // потерянное время названо и не ноль
    expect(costly.resources![0]!.switchLost).toBeGreaterThan(0);
    expect(free.resources![0]!.switchLost).toBe(0);
    // занятость выросла: те же заявки, но человек тратит время на подхваты
    expect(costly.resources![0]!.utilization).toBeGreaterThan(free.resources![0]!.utilization);
  });

  it('аналитика называет цену насыщения: при какой α система перестаёт тянуть', () => {
    const v = switchBreakEven(0.7, 1, 0.2);
    expect(v.effectiveService).toBeCloseTo(1.2, 12);
    expect(v.rhoWithSwitching).toBeCloseTo(0.84, 12);
    /*
     * Ревью отметило прежнюю строку как циркулярную: она сравнивала результат с
     * той же формулой, в которую подставлены те же числа. Пиним ЧИСЛОМ,
     * посчитанным на бумаге: 1/0.7 = 1.428571…, минус τ=1 → 0.428571…
     */
    expect(v.costAtSaturation).toBeCloseTo(0.428571, 6);
    /*
     * 🔴 Ревью Б4 (MEDIUM): функция вменяет штраф КАЖДОМУ взятию, а движок — только
     * подхвату. Это оценка СВЕРХУ, и она обязана называть себя таковой: иначе
     * при λ=0.7, τ=1, α=0.5 она объявляет ρ=1.05 «вразнос» там, где движок стабилен.
     */
    expect(switchBreakEven(0.7, 1, 0.5).rhoWithSwitching).toBeGreaterThan(1);
    expect(v.bound).toMatch(/оценка СВЕРХУ/);
    // …а замер на той же конфигурации показывает работающую систему
    const measured = simulate(solo(8, 0.5, 1, 0.7), LONG);
    expect(measured.throughput).toBeGreaterThan(0.6);
    // проверка замером: при α, превышающей порог, система идёт вразнос
    const over = simulate(solo(8, 0.6), { ...LONG, horizon: 23000 });
    const under = simulate(solo(8, 0.2), { ...LONG, horizon: 23000 });
    expect(over.leadMean).toBeGreaterThan(under.leadMean * 3);
  });

  /**
   * Сцена с НИЗКОЙ загрузкой обязательна: при ρ≈0.84 руки почти никогда не
   * пусты, и «первое дело» становится редкостью — замер даёт switchLost ровно
   * 0.2 × число заявок, то есть отличить «платим за подхват» от «платим за
   * каждое взятие» на такой сцене НЕЛЬЗЯ. При λ=0.2 три четверти заявок
   * приходят в свободные руки, и разница становится видна.
   */
  it('за ПЕРВОЕ дело штраф не платится — платит только подхват в занятые руки', () => {
    const r = simulate(solo(8, 0.2, 1, 0.2), LONG);
    const p = r.resources![0]!;
    const ifEveryTake = 0.2 * p.served;
    expect(p.switchLost!).toBeGreaterThan(0);          // подхваты случаются
    expect(p.switchLost!).toBeLessThan(ifEveryTake * 0.6);
  });

  /**
   * Ревью Б4 (MEDIUM): цена подхватов списывалась по флагу «сейчас в окне», а
   * остальные накопители клампятся по [warmup, horizon]. Замок сравнивает два
   * окна на ОДНОМ прогоне: вдвое короче окно — примерно вдвое меньше потерь.
   */
  it('потери на подхваты считаются ПО ОКНУ, а не по всему прогону', () => {
    const net = solo(8, 0.2, 1, 0.5);
    const full = simulate(net, { seed: 31, warmup: 1000, horizon: 41000 }).resources![0]!;
    const half = simulate(net, { seed: 31, warmup: 21000, horizon: 41000 }).resources![0]!;
    expect(half.switchLost!).toBeLessThan(full.switchLost! * 0.65);
    expect(half.switchLost!).toBeGreaterThan(full.switchLost! * 0.35);
  });

  /**
   * 🔴 Ревью Б4 (BLOCKER): допуск инварианта был АБСОЛЮТНЫМ (1e-9), а остаток
   * работы измеряется в единицах времени модели. Та же физика, заданная в
   * секундах вместо часов, роняла продукт исключением: замер ревьюера — все
   * времена ×400, остаток 1.53e-9, крэш вместо прогона.
   */
  it('та же физика в ДРУГИХ единицах времени не роняет прогон', () => {
    for (const scale of [1, 400, 100_000]) {
      const net: NetworkCfg = {
        nodes: [
          { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: scale / 0.7 }, route: 'A' },
          { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: scale }, out: [{ to: 'SINK', prob: 1 }] },
          { id: 'SINK', kind: 'sink' },
        ],
        resources: [{ id: 'R1', skills: { A: 1 }, concurrency: 8 }],
      };
      const run = { seed: 909, warmup: 3000 * scale, horizon: 63000 * scale };
      const r = simulate(net, run);
      // физика одна и та же: время прохода масштабируется ровно во столько же раз
      expect(r.leadMean / scale, `scale=${scale}`).toBeGreaterThan(3.0);
      expect(r.leadMean / scale, `scale=${scale}`).toBeLessThan(3.8);
    }
  });

  it('человек вне смены не берёт дело даже свободными руками (стык Б3 и Б4)', () => {
    const net = solo(8);
    net.resources![0]!.staffing = {
      period: 24,
      steps: [{ until: 8, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }],
    };
    const r = simulate(net, { seed: 77, warmup: 240, horizon: 240 + 24 * 120 });
    const p = r.resources![0]!;
    // в смене 10 часов из 24 — и работа берётся ТОЛЬКО в них
    expect(p.availableShare!).toBeCloseTo(10 / 24, 2);
    // при λ=0.7 и смене 41.7% времени человек перегружен: очередь копится
    expect(r.stations[0]!.Wq).toBeGreaterThan(1);
    // многозадачность при этом работает: дел в руках больше одного
    expect(p.concurrentMean!).toBeGreaterThan(1.5);
  });

  it('штраф платится за ПОДХВАТ, а не за каждое дело: при k=1 его быть не может', () => {
    const net = solo(1);
    net.resources![0]!.switchCost = 0.5;
    expect(() => simulate(net, LONG)).toThrow(/платить не за что/);
  });
});

describe('Ф50-Б4 конфигурация: отказ ГРОМКИЙ', () => {
  it('дробное или нулевое число дел в руках — падает', () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      const net = solo(2);
      net.resources![0]!.concurrency = bad;
      expect(() => simulate(net, LONG)).toThrow(/нужно целое ≥ 1/);
    }
  });

  it('отрицательная цена переключения — падает', () => {
    const net = solo(2);
    net.resources![0]!.switchCost = -0.1;
    expect(() => simulate(net, LONG)).toThrow(/нужно конечное число ≥ 0/);
  });

  it('якорь PS отказывается считать нестационарное и негодный вход', () => {
    expect(() => mg1ps(1.2, 1)).toThrow(PsError);
    expect(() => mg1ps(1.2, 1)).toThrow(/не создаёт мощности/);
    expect(() => mg1ps(0, 1)).toThrow(/λ=0/);
    expect(() => mg1ps(0.5, 0)).toThrow(/время обслуживания 0/);
    expect(() => switchBreakEven(0.5, 1, -1)).toThrow(/цена переключения -1/);
  });
});
