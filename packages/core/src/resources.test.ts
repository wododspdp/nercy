/**
 * Ф50-Б3 — замки на ресурсный пул.
 *
 * Три уровня:
 *  1. конфигурация (чистая проверка, читается на бумаге);
 *  2. ЭКВИВАЛЕНТНОСТЬ — выделенные люди обязаны воспроизводить сегодняшний
 *     `servers` побитово, иначе вся прошлая калибровка проекта обесценена;
 *  3. физика пула — эффект объединения и эффект квалификации, названные ЧИСЛОМ.
 *
 * ⚠ Главный принцип замков этого файла: величина сравнивается с числом,
 * полученным ДРУГИМ маршрутом (закон сохранения, вторая конфигурация, ручной
 * счёт), а не с самой собой.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';
import {
  validateResources, validatePooledStations, rankResourcesForStation,
  hasExclusiveCapacity, skilledCount, usesPool, ResourceError,
} from './resources.js';
import { singleStationNet } from './builders.js';
import { poolingBounds } from '@ops/analytic';

const RUN: RunCfg = { seed: 12345, warmup: 200, horizon: 4200 };

/** Одна станция с собственными приборами — эталон «как было». */
function classic(servers: number): NetworkCfg {
  return singleStationNet({ kind: 'exponential', mean: 1 / 1.2 }, { kind: 'exponential', mean: 1 }, servers);
}

/** Та же станция, но приборы вынесены в пул выделенных исполнителей. */
function pooled(people: number, speed = 1): NetworkCfg {
  const net = classic(people);
  const st = net.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' };
  st.staffedBy = 'pool';
  net.resources = Array.from({ length: people }, (_, i) => ({
    id: `R${i + 1}`,
    skills: { A: speed },
  }));
  return net;
}

describe('Ф50-Б3 конфигурация пула: отказ ГРОМКИЙ, а не тихий ноль', () => {
  it('станция из пула без единого человека — падает на старте', () => {
    const net = pooled(1);
    net.resources = [{ id: 'R1', skills: { A: 1 } }];
    // навык переехал на другую станцию — на A не осталось никого
    net.resources[0]!.skills = { B: 1 };
    net.nodes.push({ id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] });
    expect(() => simulate(net, RUN)).toThrow(/не обслужит ни одной заявки/);
  });

  it('пулевая станция без пула вообще — падает', () => {
    const net = pooled(1);
    delete net.resources;
    expect(() => simulate(net, RUN)).toThrow(/пул ресурсов не задан/);
  });

  it('навык на станцию, которая НЕ из пула, — падает (иначе молча игнорируется)', () => {
    const net = pooled(1);
    (net.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' }).staffedBy = undefined;
    expect(() => validateResources(net)).toThrow(/НЕ берёт людей из пула/);
  });

  it('расписание смен у станции + пул одновременно — падает: смены принадлежат человеку', () => {
    const net = pooled(1);
    (net.nodes.find((n) => n.id === 'A') as { staffing?: unknown }).staffing = {
      steps: [{ until: 8, servers: 1 }], period: 24,
    };
    expect(() => validatePooledStations(net)).toThrow(/смены принадлежат ЧЕЛОВЕКУ/);
  });

  it('скорость навыка обязана быть конечным числом > 0', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const net = pooled(1);
      net.resources![0]!.skills.A = bad;
      expect(() => validateResources(net)).toThrow(ResourceError);
    }
  });

  it('повтор id и совпадение id с узлом сети — падают', () => {
    const dup = pooled(2);
    dup.resources![1]!.id = 'R1';
    expect(() => validateResources(dup)).toThrow(/id повторяется/);

    const clash = pooled(1);
    clash.resources![0]!.id = 'A';
    expect(() => validateResources(clash)).toThrow(/человек это не станция/);
  });

  it('ресурс без единого навыка — падает', () => {
    const net = pooled(1);
    net.resources!.push({ id: 'R9', skills: {} });
    expect(() => validateResources(net)).toThrow(/ни одного навыка/);
  });

  it('сеть без пула проверку проходит молча (поле условное)', () => {
    expect(() => validateResources(classic(2))).not.toThrow();
    expect(() => validatePooledStations(classic(2))).not.toThrow();
    expect(usesPool(classic(2))).toBe(false);
    expect(usesPool(pooled(1))).toBe(true);
  });
});

describe('Ф50-Б3 порядок разбора: быстрый раньше, ничья — по объявлению', () => {
  const net: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 3, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [
      { id: 'медленный', skills: { A: 0.5 } },
      { id: 'быстрый', skills: { A: 2 } },
      { id: 'средний-1', skills: { A: 1 } },
      { id: 'средний-2', skills: { A: 1 } },
    ],
  };

  it('ранг: 2 → 1 → 1 → 0.5, а внутри равной скорости — порядок объявления', () => {
    expect(rankResourcesForStation(net, 'A')).toEqual([1, 2, 3, 0]);
  });

  it('навыка нет — станции в ранге нет вовсе', () => {
    expect(rankResourcesForStation(net, 'B')).toEqual([]);
    expect(skilledCount(net, 'A')).toBe(4);
    expect(skilledCount(net, 'B')).toBe(0);
  });

  it('эксклюзивность: все четверо работают только на A — мощность принадлежит A', () => {
    expect(hasExclusiveCapacity(net, 'A')).toBe(true);
    const shared: NetworkCfg = { ...net, resources: [{ id: 'общий', skills: { A: 1, B: 1 } }] };
    expect(hasExclusiveCapacity(shared, 'A')).toBe(false);
  });
});

/**
 * ЯДРО ФАЗЫ. Если этот блок покраснеет, вся калибровка проекта (отпечатки Ф21,
 * Ф27, замеры Б1/Б2) перестаёт значить что-либо: пул обязан быть НАДСТРОЙКОЙ,
 * а не другой физикой.
 */
describe('Ф50-Б3 эквивалентность: выделенные люди ≡ сегодняшний servers БИТ-В-БИТ', () => {
  for (const c of [1, 3]) {
    it(`c=${c}: все метрики совпадают ТОЧНО (не «близко»)`, () => {
      const a = simulate(classic(c), RUN);
      const b = simulate(pooled(c), RUN);
      expect(b.throughput).toBe(a.throughput);
      expect(b.leadMean).toBe(a.leadMean);
      expect(b.leadP95).toBe(a.leadP95);
      expect(b.Lsystem).toBe(a.Lsystem);
      expect(b.departures).toBe(a.departures);
      expect(b.stations[0]!.rho).toBe(a.stations[0]!.rho);
      expect(b.stations[0]!.Wq).toBe(a.stations[0]!.Wq);
      expect(b.stations[0]!.Lq).toBe(a.stations[0]!.Lq);
      expect(b.stations[0]!.served).toBe(a.stations[0]!.served);
      // и весь ряд времён — побитово
      expect(b.leadTimes).toEqual(a.leadTimes);
    });
  }

  it('на сети с блокировкой и терпением — тоже бит-в-бит (пути ухода и разблокировки)', () => {
    const build = (asPool: boolean): NetworkCfg => {
      const net: NetworkCfg = {
        nodes: [
          { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.5 }, route: 'S0', patience: { kind: 'exponential', mean: 4 } },
          { id: 'S0', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'S1', prob: 1 }] },
          { id: 'S1', kind: 'station', servers: 1, inputCap: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
          { id: 'SINK', kind: 'sink' },
        ],
      };
      if (asPool) {
        for (const id of ['S0', 'S1']) {
          (net.nodes.find((n) => n.id === id) as { staffedBy?: 'pool' }).staffedBy = 'pool';
        }
        net.resources = [
          { id: 'A1', skills: { S0: 1 } },
          { id: 'A2', skills: { S0: 1 } },
          { id: 'B1', skills: { S1: 1 } },
        ];
      }
      return net;
    };
    const a = simulate(build(false), RUN);
    const b = simulate(build(true), RUN);
    expect(b.throughput).toBe(a.throughput);
    expect(b.abandoned).toBe(a.abandoned);
    expect(b.leadTimes).toEqual(a.leadTimes);
    for (const [i, s] of a.stations.entries()) {
      expect(b.stations[i]!.rho).toBe(s.rho);
      expect(b.stations[i]!.Wq).toBe(s.Wq);
      expect(b.stations[i]!.blockedShare).toBe(s.blockedShare);
      expect(b.stations[i]!.abandoned).toBe(s.abandoned);
    }
    // сцена обязана быть содержательной: без блокировки и без уходов этот
    // замок проверял бы пустоту (грабля «положительный контроль» из Б1)
    expect(a.stations[0]!.blockedShare).toBeGreaterThan(0.01);
    expect(a.abandoned!).toBeGreaterThan(50);
  });

  it('поля пула НЕ появляются у сети без пула (условность — залог отпечатков)', () => {
    const r = simulate(classic(2), RUN);
    expect(r.resources).toBeUndefined();
    expect(r.stations[0]!.poolLoad).toBeUndefined();
    expect(r.stations[0]!.rhoUndefined).toBeUndefined();
    expect(Object.keys(r.stations[0]!)).toEqual(Object.keys(simulate(classic(2), RUN).stations[0]!));
  });
});

describe('Ф50-Б3 квалификация: скорость ДЕЛИТ длительность', () => {
  it('вдвое быстрый человек даёт вдвое меньшую занятость — ρ 0.60 против 0.30', () => {
    // детерминированное обслуживание: занятость считается на бумаге
    const build = (speed: number): NetworkCfg => {
      const net = pooled(1, speed);
      (net.nodes.find((n) => n.id === 'A') as { service: unknown }).service = { kind: 'deterministic', mean: 0.5 };
      return net;
    };
    const slow = simulate(build(1), RUN).stations[0]!;
    const fast = simulate(build(2), RUN).stations[0]!;
    // λ≈1.2, τ=0.5 → ρ≈0.6; при скорости 2 обслуживание 0.25 → ρ≈0.3
    expect(slow.rho).toBeGreaterThan(0.55);
    expect(slow.rho).toBeLessThan(0.65);
    expect(fast.rho / slow.rho).toBeCloseTo(0.5, 2);
    // и это не «меньше очередь потому что меньше заявок»: поток тот же
    expect(fast.served).toBe(slow.served);
  });

  it('скорость 1 — тождество: та же сеть, что и без множителя, до бита', () => {
    expect(simulate(pooled(2, 1), RUN).leadTimes).toEqual(simulate(classic(2), RUN).leadTimes);
  });

  /**
   * Замок на ПОРЯДОК разбора внутри физики (не в чистой функции ранга): при
   * свободных мастере и новичке работу берёт мастер. Без этого замка мутация
   * «брать последнего по рангу» проходила бы побитово — дыра, найденная при
   * подготовке мутационного пруфа, а не после.
   */
  it('работу берёт мастер, а не новичок: 2.4 заявки из трёх — быстрому', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [
        { id: 'новичок', skills: { A: 0.5 } },
        { id: 'мастер', skills: { A: 2 } },
      ],
    };
    const r = simulate(net, RUN);
    const novice = r.resources!.find((p) => p.id === 'новичок')!;
    const master = r.resources!.find((p) => p.id === 'мастер')!;
    expect(master.served).toBeGreaterThan(novice.served * 1.8);
    // но новичок НЕ простаивает вовсе — иначе замок проверял бы вырожденный случай
    expect(novice.served).toBeGreaterThan(20);
    // мастер при этом занят МЕНЬШЕ по времени: он и работу делает вчетверо быстрее
    expect(master.utilization).toBeLessThan(novice.utilization);
  });
});

describe('Ф50-Б3 эффект пула: общий человек против выделенных', () => {
  /** Две станции, два независимых потока. Люди либо закреплены, либо общие. */
  const twoLines = (shared: boolean): NetworkCfg => ({
    nodes: [
      { id: 'SRC1', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L1' },
      { id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L2' },
      { id: 'L1', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'L2', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: shared
      ? [{ id: 'U1', skills: { L1: 1, L2: 1 } }, { id: 'U2', skills: { L1: 1, L2: 1 } }]
      : [{ id: 'U1', skills: { L1: 1 } }, { id: 'U2', skills: { L2: 1 } }],
  });

  it('объединение режет ожидание — эффект назван ЧИСЛОМ', () => {
    const sep = simulate(twoLines(false), RUN);
    const pool = simulate(twoLines(true), RUN);
    const wqSep = (sep.stations[0]!.Wq + sep.stations[1]!.Wq) / 2;
    const wqPool = (pool.stations[0]!.Wq + pool.stations[1]!.Wq) / 2;
    expect(wqPool).toBeLessThan(wqSep);
    // теоретический ориентир: M/M/1 (ρ=0.8) Wq=4.00 против M/M/2 (λ=1.6) Wq=1.78, ×0.444
    expect(wqPool / wqSep).toBeLessThan(0.6);
    expect(wqPool / wqSep).toBeGreaterThan(0.2);
    // мощность НЕ выросла: те же два человека и тот же поток
    expect(pool.throughput).toBeCloseTo(sep.throughput, 1);
  });

  it('общий человек не может работать в двух местах: занятость ≤ 1 и Σ poolLoad ≤ 2', () => {
    const r = simulate(twoLines(true), RUN);
    for (const p of r.resources!) {
      expect(p.utilization).toBeGreaterThan(0.5);
      expect(p.utilization).toBeLessThanOrEqual(1);
    }
    const sum = r.stations.reduce((a, s) => a + (s.poolLoad ?? 0), 0);
    expect(sum).toBeLessThanOrEqual(2 + 1e-9);
    // и это не «оба простаивали»: суммарная занятость близка к занятости людей
    const busy = r.resources!.reduce((a, p) => a + p.utilization, 0);
    expect(sum).toBeGreaterThan(busy * 0.9);
  });

  /**
   * ПЕРВАЯ заявка человека — не переключение: переключаться было не с чего.
   *
   * Замок нужен с `warmup: 0`, иначе он бессодержателен: при прогреве станция
   * предыдущей заявки проставлена задолго до окна, и условие «прошлой станции
   * не было» не исполняется ни разу. Ровно это показал мутационный пруф —
   * снятие конъюнкта не роняло ничего, пока сцена не начиналась с нуля.
   */
  it('первая заявка — не переключение (сцена с warmup 0, иначе конъюнкт мёртв)', () => {
    const r = simulate(twoLines(false), { seed: 7, warmup: 0, horizon: 60 });
    for (const p of r.resources!) {
      expect(p.served).toBeGreaterThan(5);
      expect(p.switches).toBe(0); // закреплённый человек не меняет направления НИКОГДА
    }
    // а общий — меняет, и это тот же прогон по времени (разница только в навыках)
    const shared = simulate(twoLines(true), { seed: 7, warmup: 0, horizon: 60 });
    expect(shared.resources!.reduce((a, p) => a + p.switches, 0)).toBeGreaterThan(3);
  });

  it('разделяемый пул: ρ станции — NaN С ПОДПИСЬЮ, а не правдоподобное число', () => {
    const r = simulate(twoLines(true), RUN);
    for (const s of r.stations) {
      expect(Number.isNaN(s.rho)).toBe(true);
      expect(s.rhoUndefined).toBe('shared-pool');
      expect(s.poolLoad).toBeGreaterThan(0); // величина, которая существует
    }
    // выделенные люди — знаменатель существует, ρ обычное число
    const excl = simulate(twoLines(false), RUN);
    for (const s of excl.stations) {
      expect(Number.isFinite(s.rho)).toBe(true);
      expect(s.rhoUndefined).toBeUndefined();
    }
  });

  it('бухгалтерия людей сходится со станциями: Σ served по людям = Σ served станций', () => {
    const r = simulate(twoLines(true), RUN);
    const byPeople = r.resources!.reduce((a, p) => a + p.served, 0);
    const byStations = r.stations.reduce((a, s) => a + s.served, 0);
    expect(byPeople).toBe(byStations);
    // разбивка по станциям складывается в личный итог
    for (const p of r.resources!) {
      expect(p.servedByStation.reduce((a, x) => a + x.served, 0)).toBe(p.served);
      expect(p.servedByStation.length).toBe(2); // работал на обоих направлениях
    }
    // переключения между направлениями реально происходят
    expect(r.resources!.reduce((a, p) => a + p.switches, 0)).toBeGreaterThan(100);
    // …и у закреплённого человека их НЕТ (положительный контроль)
    const excl = simulate(twoLines(false), RUN);
    for (const p of excl.resources!) {
      expect(p.switches).toBe(0);
      expect(p.servedByStation.length).toBe(1);
    }
  });
});

/**
 * СТЫК ДВИЖКА И АНАЛИТИКИ. Рамка не имеет цены, пока не проверено, что замер в
 * неё попадает — и что сама рамка не «от нуля до бесконечности».
 */
describe('Ф50-Б3 замер против рамки: DES обязан лечь ВНУТРЬ', () => {
  const twoLines = (skills: Array<Record<string, number>>): NetworkCfg => ({
    nodes: [
      { id: 'SRC1', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L1' },
      { id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L2' },
      { id: 'L1', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'L2', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: skills.map((s, i) => ({ id: `U${i + 1}`, skills: s })),
  });
  const LONG: RunCfg = { seed: 2026, warmup: 2000, horizon: 42000 };
  const lines = [{ id: 'L1', lambda: 0.8, meanService: 1 }, { id: 'L2', lambda: 0.8, meanService: 1 }];

  it('однородный полный пул: замер сходится с ТОЧНЫМ M/M/2 (расхождение < 5%)', () => {
    const r = simulate(twoLines([{ L1: 1, L2: 1 }, { L1: 1, L2: 1 }]), LONG);
    const v = poolingBounds(lines, [{ id: 'U1', skills: { L1: 1, L2: 1 } }, { id: 'U2', skills: { L1: 1, L2: 1 } }]);
    expect(v.exactWq).not.toBeNull();
    const wq = (r.stations[0]!.Wq * r.stations[0]!.served + r.stations[1]!.Wq * r.stations[1]!.served)
      / (r.stations[0]!.served + r.stations[1]!.served);
    expect(Math.abs(wq - v.exactWq!) / v.exactWq!).toBeLessThan(0.05);
  });

  it('разные скорости: точки нет, и замер лежит СТРОГО между границами', () => {
    const skills = [{ L1: 2, L2: 2 }, { L1: 1, L2: 1 }];
    const r = simulate(twoLines(skills), LONG);
    const v = poolingBounds(lines, skills.map((s, i) => ({ id: `U${i + 1}`, skills: s })));
    expect(v.exactWq).toBeNull();
    const wq = (r.stations[0]!.Wq * r.stations[0]!.served + r.stations[1]!.Wq * r.stations[1]!.served)
      / (r.stations[0]!.served + r.stations[1]!.served);
    expect(wq).toBeGreaterThan(v.lowerWq);
    expect(wq).toBeLessThan(v.upperWq);
    /**
     * Ширина рамки НАЗВАНА числом, а не спрятана за порогом: при двукратной
     * разнице в скорости края расходятся примерно в 24 раза (0.095 против 2.33).
     * Это цена отсутствия закрытой формы — вывод фазы, а не дефект. Рамка годна
     * на проверку правдоподобия, решение принимается по замеру.
     */
    expect(v.lowerWq).toBeCloseTo(0.095, 2);
    expect(v.upperWq).toBeCloseTo(2.167, 2);
    expect(v.upperWq / v.lowerWq).toBeGreaterThan(20);
  });

  it('частичное перекрытие: аналитика молчит вслух, а замер всё равно есть', () => {
    const skills: Array<Record<string, number>> = [{ L1: 1 }, { L1: 1, L2: 1 }];
    const r = simulate(twoLines(skills), LONG);
    const v = poolingBounds(lines, skills.map((s, i) => ({ id: `U${i + 1}`, skills: s })));
    expect(v.applicable).toBe(false);          // числа не будет
    expect(v.reason).toMatch(/перекрываются частично/);
    expect(r.stations[0]!.Wq).toBeGreaterThan(0); // а замер — есть, и решать по нему
    expect(r.stations[1]!.Wq).toBeGreaterThan(0);
  });
});

describe('Ф50-Б3 смены ЧЕЛОВЕКА: расписание принадлежит человеку, а не станции', () => {
  /** Сутки 24: в смене с 8 до 18, остальное — дома. */
  const DAY = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] };

  const net = (withShift: boolean): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.3 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'человек', skills: { A: 1 }, ...(withShift ? { staffing: DAY } : {}) }],
  });

  const RUN_DAYS: RunCfg = { seed: 4242, warmup: 240, horizon: 240 + 24 * 120 };

  it('«в смене 10 часов из 24» — не то же, что круглосуточно: p95 вырос в разы', () => {
    const always = simulate(net(false), RUN_DAYS);
    const shift = simulate(net(true), RUN_DAYS);
    expect(shift.leadP95).toBeGreaterThan(always.leadP95 * 3);
    // пропускная способность та же: работа не исчезла, она сдвинулась во времени
    expect(shift.throughput).toBeCloseTo(always.throughput, 1);
  });

  it('знаменатель личной загрузки — СМЕННОЕ время, а не календарь', () => {
    const r = simulate(net(true), RUN_DAYS).resources![0]!;
    // в смене 10 из 24 часов
    expect(r.availableShare).toBeCloseTo(10 / 24, 2);
    // при λ=0.3 и τ=1 работы приходит 0.3 в час, а смена — 41.7% времени:
    // занятость внутри смены обязана быть примерно 0.3/0.4167 = 0.72
    expect(r.utilization).toBeGreaterThan(0.6);
    expect(r.utilization).toBeLessThan(0.85);
    // и это ВЫШЕ, чем если делить на календарь: подмена знаменателя занизила бы
    // загрузку до ~0.3 и показала бы «человек свободен» там, где он в мыле
    expect(r.utilization).toBeGreaterThan(0.45);
  });

  it('ρ станции считается от сменного времени: без этого «запас есть» там, где его нет', () => {
    const s = simulate(net(true), RUN_DAYS).stations[0]!;
    expect(s.rho).toBeGreaterThan(0.6);   // фактическая загрузка сменного времени
    expect(s.serversMean).toBeCloseTo(10 / 24, 2);
    expect(s.serversMax).toBe(1);
    // наивный знаменатель «1 человек × окно» дал бы ~0.3 — вдвое оптимистичнее
    expect(s.poolLoad!).toBeLessThan(0.45);
  });

  it('начатая работа ДОРАБАТЫВАЕТСЯ после конца смены (труд не телепортируется)', () => {
    // длинное обслуживание гарантирует пересечение границы смены
    const slow = net(true);
    (slow.nodes.find((n) => n.id === 'A') as { service: unknown }).service = { kind: 'deterministic', mean: 3 };
    const r = simulate(slow, RUN_DAYS);
    // ни одна заявка не «исчезла»: ушедших нет, поток сходится
    expect(r.dropped).toBe(0);
    // занятость человека превышает его сменное время — это и есть переработка
    const p = r.resources![0]!;
    expect(p.utilization).toBeGreaterThan(0.95);
  });

  it('человек вне смены НЕ берёт новую работу (иначе смены — фикция)', () => {
    // сцена: смена всего 2 часа в сутки, поток мал — очередь обязана ждать смену
    const rare = net(true);
    rare.resources![0]!.staffing = { period: 24, steps: [{ until: 22, servers: 0 }, { until: 24, servers: 1 }] };
    const r = simulate(rare, { seed: 11, warmup: 240, horizon: 240 + 24 * 60 });
    const p = r.resources![0]!;
    expect(p.availableShare).toBeCloseTo(2 / 24, 2);
    // при 2 часах смены в сутки поток 0.3/час физически не вывозится:
    // ожидание обязано быть ЧАСАМИ, а не минутами
    expect(r.stations[0]!.Wq).toBeGreaterThan(5);
  });

  it('расписание человека: только 0 или 1 в смене', () => {
    const bad = net(true);
    bad.resources![0]!.staffing = { period: 24, steps: [{ until: 24, servers: 3 }] };
    expect(() => simulate(bad, RUN_DAYS)).toThrow(/только 0 \(не в смене\) или 1 \(в смене\)/);
  });

  it('без расписаний людей поля смен НЕ появляются (условность)', () => {
    const r = simulate(net(false), RUN_DAYS);
    expect(r.resources![0]!.availableShare).toBeUndefined();
    expect(r.stations[0]!.serversMean).toBeUndefined();
  });
});

/**
 * Находки НЕЗАВИСИМОГО РЕВЬЮ ядра Б3. Обе — про то, что объявлено в коде одно,
 * а происходит другое; обе воспроизведены ревьюером числом.
 */
describe('Ф50-Б3 ревью ядра: BLOCKER и HIGH', () => {
  /** A → B, у B нет буфера. Люди общие: оба умеют и там, и там. */
  const chain = (asPool: boolean): NetworkCfg => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.7 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 2, inputCap: 0, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    if (asPool) {
      for (const id of ['A', 'B']) (net.nodes.find((n) => n.id === id) as { staffedBy?: 'pool' }).staffedBy = 'pool';
      net.resources = [{ id: 'U1', skills: { A: 1, B: 1 } }, { id: 'U2', skills: { A: 1, B: 1 } }];
    }
    return net;
  };

  it('B1: пул + НУЛЕВОЙ буфер не встаёт намертво (было TH = 0.0000)', () => {
    const own = simulate(chain(false), { seed: 3, warmup: 200, horizon: 10200 });
    const pool = simulate(chain(true), { seed: 3, warmup: 200, horizon: 10200 });
    expect(own.throughput).toBeGreaterThan(0.5);
    // главное: пул ВООБЩЕ работает — раньше здесь был ровно ноль на 6970 приходов
    expect(pool.throughput).toBeGreaterThan(0.5);
    expect(pool.departures).toBeGreaterThan(1000);
    // и заявки не копятся бесконечно: очередь конечна
    expect(pool.stations[0]!.Lq).toBeLessThan(50);
    // положительный контроль сцены: блокировка здесь реальна для выделенных приборов
    expect(own.stations[0]!.blockedShare).toBeGreaterThan(0);
  });

  it('B1: настоящая блокировка ОСТАЁТСЯ, когда навыка на цель нет', () => {
    const net = chain(true);
    // U1 умеет только A, U2 только B — передать самому себе некому
    net.resources = [{ id: 'U1', skills: { A: 1 } }, { id: 'U2', skills: { B: 1 } }];
    const r = simulate(net, { seed: 3, warmup: 200, horizon: 10200 });
    expect(r.stations[0]!.blockedShare).toBeGreaterThan(0);
  });

  /**
   * H1: дисциплина была объявлена глобальным FIFO, а заявка с апстрима
   * стартовала мимо очереди — замер ревьюера давал Wq = 0.0000 на втором этапе
   * при 8020 обслуженных и очереди 2.63 на первом.
   */
  /**
   * M3: `pumpPool` будит заблокированные апстримы у станций, откуда забрал
   * заявку. Строка была живой, но замком не покрытой — ревьюер показал, что её
   * удаление меняет blockedShare (0.0468 → 0.0659) и lead (2.939 → 3.027).
   */
  it('M3: разбор очереди пулом ОТПУСКАЕТ заблокированный апстрим', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.9 }, route: 'X' },
        { id: 'X', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'Y', prob: 1 }] },
        { id: 'Y', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 1, service: { kind: 'exponential', mean: 0.6 }, out: [{ to: 'Z', prob: 1 }] },
        { id: 'Z', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.6 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'U1', skills: { Y: 1, Z: 1 } }, { id: 'U2', skills: { Y: 1, Z: 1 } }],
    };
    const r = simulate(net, { seed: 11, warmup: 500, horizon: 20500 });
    // сцена содержательна: апстрим действительно блокируется
    expect(r.stations[0]!.blockedShare).toBeGreaterThan(0.02);
    // но не «залипает»: система держит поток близко к входному
    expect(r.throughput).toBeGreaterThan(0.85);
    // и точное значение блокировки пинится числом — иначе замок не отличит
    // «отпустили вовремя» от «отпустили когда-нибудь»
    expect(r.stations[0]!.blockedShare).toBeLessThan(0.06);
  });

  it('H1: заявка с апстрима встаёт В ОЧЕРЕДЬ, а не обгоняет ждущих', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.4 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'U1', skills: { A: 1, B: 1 } }],
    };
    const r = simulate(net, { seed: 5, warmup: 200, horizon: 20200 });
    expect(r.stations[0]!.Lq).toBeGreaterThan(0.5);   // на первом этапе очередь есть
    // второй этап больше НЕ обслуживается вне очереди: ожидание там не ноль
    expect(r.stations[1]!.Wq).toBeGreaterThan(0);
    expect(r.stations[1]!.served).toBeGreaterThan(1000);
  });
});

describe('Ф50-Б3 ревью ядра: MEDIUM', () => {
  const twoShared = (extra: Partial<NetworkCfg> = {}): NetworkCfg => ({
    nodes: [
      { id: 'SRC1', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L1' },
      { id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L2' },
      { id: 'L1', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'L2', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'U1', skills: { L1: 1, L2: 1 } }, { id: 'U2', skills: { L1: 1, L2: 1 } }],
    ...extra,
  });

  it('H2: служебное имя прототипа в id станции НЕ проходит за навык', () => {
    const net = twoShared();
    // станция с именем метода Object: `skills['toString']` — унаследованная функция
    (net.nodes.find((n) => n.id === 'L2') as { id: string }).id = 'toString';
    (net.nodes.find((n) => n.id === 'SRC2') as { route: string }).route = 'toString';
    net.resources = [{ id: 'U1', skills: { L1: 1 } }];   // навыка на «toString» НЕТ
    expect(() => simulate(net, RUN)).toThrow(/не обслужит ни одной заявки/);
  });

  it('H3: «сменного времени не было» — это ПОДПИСЬ, а не молчаливые нули', () => {
    const net = twoShared();
    net.resources = [
      // одноразовое расписание: после 100 человек не в смене НИКОГДА
      { id: 'U1', skills: { L1: 1 }, staffing: { steps: [{ until: 100, servers: 1 }] } },
      { id: 'U2', skills: { L2: 1 } },
    ];
    const r = simulate(net, { seed: 4, warmup: 200, horizon: 1200 });
    const dead = r.stations.find((s) => s.id === 'L1')!;
    expect(Number.isNaN(dead.rho)).toBe(true);
    expect(dead.rhoUndefined).toBe('no-shift-time');          // причина названа
    const who = r.resources!.find((p) => p.id === 'U1')!;
    expect(Number.isNaN(who.utilization)).toBe(true);
    expect(who.utilizationUndefined).toBe('no-shift-time');
    // а у работающего соседа подписи нет — иначе она ничего не значила бы
    expect(r.resources!.find((p) => p.id === 'U2')!.utilizationUndefined).toBeUndefined();
  });

  it('M1: «в смене» НЕ приписывается станции, которая людей с кем-то делит', () => {
    const shifted = twoShared();
    const day = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] };
    shifted.resources = [
      { id: 'U1', skills: { L1: 1, L2: 1 }, staffing: day },
      { id: 'U2', skills: { L1: 1, L2: 1 }, staffing: day },
    ];
    const r = simulate(shifted, { seed: 9, warmup: 240, horizon: 240 + 24 * 60 });
    // раньше каждая станция публиковала 0.833 (Σ=1.667) при реальной мощности 0.833
    for (const s of r.stations) expect(s.serversMean).toBeUndefined();
    // а у ВЫДЕЛЕННЫХ людей поле остаётся: там мощность действительно её
    const excl = twoShared();
    excl.resources = [
      { id: 'U1', skills: { L1: 1 }, staffing: day },
      { id: 'U2', skills: { L2: 1 }, staffing: day },
    ];
    const r2 = simulate(excl, { seed: 9, warmup: 240, horizon: 240 + 24 * 60 });
    expect(r2.stations[0]!.serversMean).toBeCloseTo(10 / 24, 2);
  });

  it('M2: «людей занято» включает удержание готовой работы (иначе Σ не сходится)', () => {
    // сцена с блокировкой: L1 → L2 с нулевым буфером, люди общие
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.7 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 2, staffedBy: 'pool', inputCap: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'U1', skills: { A: 1, B: 1 } }, { id: 'U2', skills: { A: 1 } }],
    };
    const r = simulate(net, { seed: 6, warmup: 200, horizon: 10200 });
    const byPeople = r.resources!.reduce((a, p) => a + p.utilization, 0);
    const byStations = r.stations.reduce((a, s) => a + (s.poolLoad ?? 0), 0);
    // закон сохранения: занятость людей = сумма того, что они делали по станциям
    expect(byStations).toBeCloseTo(byPeople, 6);
    /*
     * Сцена содержательна: на ней удержание РЕАЛЬНО происходит — U2 умеет только
     * A, поэтому доработанная им заявка ждёт места в B, пока он занят. Проверить
     * это снаружи нечем (blockedShare разделяемого пула сам NaN), поэтому
     * содержательность доказана мутацией: «poolLoad без blockedInt» роняет
     * именно этот замок, а на сцене без блокировки не роняет ничего.
     */
    expect(byPeople).toBeGreaterThan(0.5);
  });
});

describe('Ф50-Б3 справедливость: работу берёт САМАЯ СТАРАЯ заявка, а не «своя» станция', () => {
  /**
   * Сцена, различающая дисциплины. L2 нагружена вдвое сильнее L1 и стоит в
   * конфигурации ВТОРОЙ. При разборе «сначала своя станция» очередь L2 копилась
   * бы за счёт L1; при глобальном FIFO ожидание выравнивается.
   */
  const net: NetworkCfg = {
    nodes: [
      { id: 'SRC1', kind: 'source', interarrival: { kind: 'exponential', mean: 2.5 }, route: 'L1' },
      { id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'L2' },
      { id: 'L1', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'L2', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [
      { id: 'U1', skills: { L1: 1, L2: 1 } },
      { id: 'U2', skills: { L1: 1, L2: 1 } },
    ],
  };

  it('ожидание на обоих направлениях сопоставимо — голодания нет', () => {
    const r = simulate(net, RUN);
    const w1 = r.stations[0]!.Wq;
    const w2 = r.stations[1]!.Wq;
    expect(w1).toBeGreaterThan(0);
    expect(w2).toBeGreaterThan(0);
    // при общей очереди FCFS ожидание не зависит от направления: разница в разы
    // означала бы, что дисциплина смотрит на узел, а не на время постановки
    expect(Math.max(w1, w2) / Math.min(w1, w2)).toBeLessThan(1.35);
  });

  it('нагрузка распределилась по потоку, а не поровну: L2 получила втрое больше работы', () => {
    const r = simulate(net, RUN);
    const ratio = r.stations[1]!.served / r.stations[0]!.served;
    expect(ratio).toBeGreaterThan(2.5);
    expect(ratio).toBeLessThan(3.5);
  });
});
