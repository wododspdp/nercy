/**
 * Ф53 — УЗЕЛ-ЗАДЕРЖКА (транзит). Блокирующие замки фазы.
 *
 * Эталон ВНЕШНИЙ и точный: M/G/∞. Среднее число в пути = λ·E[S] (Литтл при
 * бесконечных приборах), а при пуассоновском входе число в пути распределено
 * ПУАССОНОВСКИ — дисперсия равна среднему (теорема Такача). Это два НЕЗАВИСИМЫХ
 * маршрута: первый проверяет первый момент, второй — второй, и подогнать оба
 * одной ошибкой нельзя.
 *
 * Урок фазы, который проверяется здесь же: ДОРОГА НЕ СОЗДАЁТ ОЧЕРЕДИ. Добавление
 * транзита сдвигает время прохода ровно на время в пути и НЕ трогает загрузку
 * станций — в отличие от станции, где то же самое время создало бы и очередь, и
 * узкое место.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './sim.js';
import { mgInfinity } from '@ops/analytic';

const RUN = { seed: 20260811, warmup: 2_000, horizon: 60_000 };

/** SRC → ТРАНЗИТ → SINK: чистый M/G/∞, никаких станций рядом. */
function transitOnly(lambda: number, time: NetworkCfg['nodes'][number] extends never ? never : {
  kind: 'exponential' | 'deterministic' | 'lognormal'; mean: number; cv?: number;
}): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'T' },
      { id: 'T', kind: 'transit', time: time as never, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

describe('Ф53: среднее число в пути сходится с λ·E[S]', () => {
  /* Три РАЗНЫЕ формы времени при одном среднем: у M/G/∞ ответ от формы не
     зависит вовсе, и это самое проверяемое его свойство. */
  const cases: Array<[string, number, { kind: 'exponential' | 'deterministic' | 'lognormal'; mean: number; cv?: number }]> = [
    ['экспоненциальное', 0.8, { kind: 'exponential', mean: 5 }],
    ['детерминированное', 0.8, { kind: 'deterministic', mean: 5 }],
    ['лог-нормальное cv=2', 0.8, { kind: 'lognormal', mean: 5, cv: 2 }],
    ['длинное плечо', 2.0, { kind: 'exponential', mean: 12 }],
  ];

  for (const [name, lambda, time] of cases) {
    it(`${name}: L = λ·E[S] в полосе ±10 % (Прил.E)`, () => {
      const r = simulate(transitOnly(lambda, time), RUN);
      const t = r.transits![0]!;
      const ref = mgInfinity(lambda, time.mean);
      expect(t.inTransitMean).toBeGreaterThan(ref.L * 0.9);
      expect(t.inTransitMean).toBeLessThan(ref.L * 1.1);
      // и фактическое время в пути — это заданное среднее, а не пересказ конфига
      expect(t.meanTime).toBeGreaterThan(time.mean * 0.9);
      expect(t.meanTime).toBeLessThan(time.mean * 1.1);
    });
  }

  it('🔴 ФОРМА времени на среднее число в пути НЕ влияет — свойство M/G/∞', () => {
    const det = simulate(transitOnly(0.8, { kind: 'deterministic', mean: 5 }), RUN).transits![0]!;
    const hi = simulate(transitOnly(0.8, { kind: 'lognormal', mean: 5, cv: 2 }), RUN).transits![0]!;
    // разброс ×2 против нулевого — а число в пути то же самое
    expect(Math.abs(det.inTransitMean - hi.inTransitMean) / det.inTransitMean).toBeLessThan(0.1);
  });
});

describe('🔴 Ф53: ВТОРОЙ независимый маршрут — дисперсия пуассоновская', () => {
  it('Var[N] ≈ E[N] (теорема Такача), а не что попало', () => {
    const r = simulate(transitOnly(0.8, { kind: 'exponential', mean: 5 }), RUN);
    const t = r.transits![0]!;
    const ratio = t.inTransitVar / t.inTransitMean;
    expect(ratio).toBeGreaterThan(0.85);
    expect(ratio).toBeLessThan(1.15);
  });

  it('и при ДЕТЕРМИНИРОВАННОМ времени тоже — форма не меняет и второй момент', () => {
    const r = simulate(transitOnly(0.8, { kind: 'deterministic', mean: 5 }), RUN);
    const t = r.transits![0]!;
    const ratio = t.inTransitVar / t.inTransitMean;
    expect(ratio).toBeGreaterThan(0.85);
    expect(ratio).toBeLessThan(1.15);
  });

  it('сцена не вырождена: дисперсия не ноль и не равна среднему тождественно', () => {
    const r = simulate(transitOnly(0.8, { kind: 'exponential', mean: 5 }), RUN);
    const t = r.transits![0]!;
    expect(t.inTransitVar).toBeGreaterThan(0);
    expect(t.inTransitVar).not.toBe(t.inTransitMean); // это ЗАМЕР, а не подстановка
  });
});

describe('🔴 Ф53: ДОРОГА НЕ СОЗДАЁТ ОЧЕРЕДИ — главный урок фазы', () => {
  const base: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  /** Та же сеть, но между станцией и стоком — дорога ровно 5 единиц времени. */
  const withTransit: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'T', prob: 1 }] },
      { id: 'T', kind: 'transit', time: { kind: 'deterministic', mean: 5 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('загрузка станции НЕ меняется от добавления дороги', () => {
    const a = simulate(base, RUN).stations.find((s) => s.id === 'A')!;
    const b = simulate(withTransit, RUN).stations.find((s) => s.id === 'A')!;
    expect(b.rho).toBeCloseTo(a.rho, 10);
    expect(b.Lq).toBeCloseTo(a.Lq, 10);
    expect(b.Wq).toBeCloseTo(a.Wq, 10);
  });

  it('🔴 а время прохода сдвигается на детерминированное плечо', () => {
    const a = simulate(base, RUN);
    const b = simulate(withTransit, RUN);
    /* ⚠ Сдвиг у КАЖДОЙ заявки ровно 5, но у СРЕДНЕГО — почти: множества
       дошедших различаются. Заявка, доехавшая до стока за 3 единицы до
       горизонта, во втором прогоне ещё в пути и в среднее не попадает. Замер
       расхождения: 0.0012 при плече 5 (0.02 %). Требовать здесь точного
       равенства значило бы требовать, чтобы окно не имело конца. */
    for (const d of [b.leadMean - a.leadMean, b.leadP50 - a.leadP50, b.leadP95 - a.leadP95]) {
      expect(Math.abs(d - 5)).toBeLessThan(0.05);
    }
  });

  it('🔴 ТА ЖЕ задержка СТАНЦИЕЙ — это уже очередь и узкое место', () => {
    /* Контраст, ради которого фаза и делалась: замени дорогу станцией с тем же
       временем — и появится ρ, очередь и сдвиг, которого в дороге нет. */
    const asStation: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'T', prob: 1 }] },
        { id: 'T', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 5 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const st = simulate(asStation, RUN);
    const tr = simulate(withTransit, RUN);
    const stT = st.stations.find((s) => s.id === 'T')!;
    /* Станция с τ=5 при λ=0.8 перегружена: номинально ρ=4, но ЗАМЕРЕННАЯ
       загрузка упирается в 1 — прибор не может быть занят больше, чем всё
       время. Признак перегруза здесь не ρ, а неограниченно растущая очередь. */
    expect(stT.rho).toBeCloseTo(1, 2);
    expect(stT.Lq).toBeGreaterThan(100);
    // а дорога с тем же временем не копит ничего: в пути ≈ λ·E[S] = 4
    expect(tr.transits![0]!.inTransitMean).toBeLessThan(6);
    // и время прохода различается на порядки — вот цена ошибки моделирования
    expect(st.leadMean).toBeGreaterThan(tr.leadMean * 10);
  });
});

describe('🔴 Ф53: хвост окна не теряется — сцена, где он решает', () => {
  /* Мутация «не догонять интегралы до горизонта» ПЕРЕЖИЛА первую версию набора:
     на окне 58 000 потерянный хвост ничтожен. Здесь сцена ДЕТЕРМИНИРОВАННАЯ и
     короткая, а ответ считается руками — тогда потеря хвоста видна сразу.

     Приходы ровно каждые 50, время в пути огромно (никто не выезжает):
     N(t) = 0 на [0,50), 1 на [50,100), 2 на [100,120).
     ∫N dt = 50·1 + 20·2 = 90, окно 120 → среднее РОВНО 0.75.
     Последнее событие — приход в t=100; без догона хвоста [100,120] потеряется
     и среднее упадёт до 50/120 = 0.4167. */
  it('среднее в пути = 0.75 на сцене, посчитанной руками', () => {
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 50 }, route: 'T' },
        { id: 'T', kind: 'transit', time: { kind: 'deterministic', mean: 1e9 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 120 });
    const t = r.transits![0]!;
    expect(t.entered).toBe(2);        // сцена ровно та, что описана
    expect(t.exited).toBe(0);         // никто не доехал — весь вклад даёт хвост
    expect(t.inTransitMean).toBeCloseTo(0.75, 9);
  });
});

describe('Ф53: границы, названные вслух', () => {
  it('сеть БЕЗ транзита не получает поля вовсе — отпечатки прежних сетей целы', () => {
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, RUN);
    expect(r.transits).toBeUndefined();
  });

  it('поток заявок сохраняется: вошло в дорогу ≈ вышло (± то, что в пути на горизонте)', () => {
    const r = simulate(transitOnly(0.8, { kind: 'exponential', mean: 5 }), RUN);
    const t = r.transits![0]!;
    expect(t.entered).toBeGreaterThan(1_000); // сцена не вырождена
    expect(t.entered - t.exited).toBeLessThan(t.entered * 0.02);
  });

  it('🔴 ожидание НА РАЗГРУЗКЕ считается отдельно от «в пути»', () => {
    /* Конечный буфер за дорогой: доехавшие ждут приёма. Это ожидание реально, но
       к дороге отношения не имеет — иначе буфер молча приписал бы ей очередь. */
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.9 }, route: 'T' },
        { id: 'T', kind: 'transit', time: { kind: 'exponential', mean: 2 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 2 }, inputCap: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const t = simulate(net, RUN).transits![0]!;
    expect(t.blockedMean).toBeGreaterThan(0);              // сцена не вырождена
    // в пути — по-прежнему около λ_прошедших·E[S], а не «в пути + застрявшие»
    expect(t.inTransitMean).toBeGreaterThan(0);
    expect(t.inTransitMean).toBeLessThan(3);
  });
});
