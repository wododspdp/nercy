/**
 * П2 шаг 2.8 — ПРИЁМКА ПАКЕТА: клиника, в которой включены ВСЕ механики П2 сразу.
 *
 * Каждая механика П2 проверена своим замком по известному ответу (2.2 — смесь темпа, 2.3 — праздник и
 * обед бит-в-бит, 2.4 — формула вытеснения, 2.5 — набор из одного ресурса, 2.6 — ρ/A). Здесь проверяется
 * другое: что они УЖИВАЮТСЯ в одной сети, и прогон держит законы, которые не зависят от механики:
 *   • usedMax ≤ capacity у каждого совместного ресурса;
 *   • баланс заявок: arrivals = departures + в системе на конце (+ dropped/dlq/abandoned) — счётчик
 *     прогона против суммы ряда по узлам (два независимых маршрута учёта);
 *   • детерминизм по сиду: тот же сид — тот же результат до бита, другой сид — другой;
 *   • каждая механика реально СРАБОТАЛА (иначе «прогон не падает» — пустое обещание).
 *
 * Сочетания, которые движок не поддерживает, обязаны падать ГРОМКО на старте — второй блок.
 */
import { describe, it, expect } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { simulate, type NetworkCfg, type RunCfg } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const LOGN = (mean: number, cv: number) => ({ kind: 'lognormal' as const, mean, cv });

/** рабочий день 8–18, обед 13–14, сутки — 24 часа */
const DAY_SHIFT = (servers: number) => ({
  period: 24,
  steps: [{ until: 8, servers: 0 }, { until: 18, servers }],
  breaks: [{ from: 13, to: 14 }],
});

/**
 * Клиника: регистратура (люди из пула) → сортировка (срочные вытесняют плановых, переналадка за возврат)
 * → приём врача (кабинет + аппарат УЗИ, темп к вечеру медленнее, обед, очередь дорабатывают после смены)
 * → процедура в ТОМ ЖЕ кабинете (кабинет на два шага). Аппарат ломается и уходит на плановое ТО.
 * Праздник — четвёртые сутки (день 3 от старта).
 */
function clinic(): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC', kind: 'source', interarrival: EXP(1.2), route: 'REG',
        classes: [
          { id: 'urgent', share: 0.25, priority: 1 },
          { id: 'routine', share: 0.75, priority: 2 },
        ],
      },
      { id: 'REG', kind: 'station', servers: 1, staffedBy: 'pool', service: EXP(0.1), out: [{ to: 'TRIAGE', prob: 1 }] },
      {
        id: 'TRIAGE', kind: 'station', servers: 1, service: EXP(0.15), staffing: DAY_SHIFT(1),
        preemption: 'resume', preemptionSetup: 0.02, out: [{ to: 'EXAM', prob: 1 }],
      },
      {
        id: 'EXAM', kind: 'station', servers: 2, service: LOGN(0.4, 0.8), staffing: DAY_SHIFT(2), finishQueue: true,
        servicePace: { period: 24, steps: [{ until: 16, factor: 1 }, { until: 24, factor: 1.3 }] },
        needs: ['cabinet', 'scanner'], out: [{ to: 'PROC', prob: 0.6 }, { to: 'SINK', prob: 0.4 }],
      },
      { id: 'PROC', kind: 'station', servers: 1, service: EXP(0.3), staffing: DAY_SHIFT(1), needs: ['cabinet'], out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [
      { id: 'anna', skills: { REG: 1 }, staffing: { period: 24, steps: [{ until: 7, servers: 0 }, { until: 19, servers: 1 }] } },
      { id: 'boris', skills: { REG: 1 }, staffing: { period: 24, steps: [{ until: 9, servers: 0 }, { until: 20, servers: 1 }] } },
    ],
    assets: [
      { id: 'cabinet', capacity: 2 },
      { id: 'scanner', capacity: 1, failure: { up: EXP(30), down: EXP(1.5) }, maintenance: { period: 24, windows: [[18, 20]] } },
    ],
    calendar: { closedDays: [3] },
  } as NetworkCfg;
}

const RUN: RunCfg = { seed: 7, warmup: 0, horizon: 24 * 14, telemetry: { bucket: 24 } };

describe('П2.8 приёмка: клиника со всеми механиками П2 сразу', () => {
  const r = simulate(clinic(), RUN);
  const st = (id: string) => r.stations.find((s) => s.id === id)!;

  it('прогон идёт: заявки приходят и уходят', () => {
    // замер 22.11 (сид 7): 267 пришло, 260 ушло, 7 в системе на конце; 4 вытеснения; аппарат — 13 поломок, A ≈ 0.93
    expect(r.arrivals).toBeGreaterThan(150);
    expect(r.departures).toBeGreaterThan(r.arrivals * 0.8);
  });

  it('инвариант: занято не больше ёмкости у каждого совместного ресурса', () => {
    expect(r.assets).toHaveLength(2);
    for (const a of r.assets!) {
      expect(a.usedMax, a.id).toBeLessThanOrEqual(a.capacity);
      expect(a.usedMax, `${a.id}: ресурс ни разу не занят — набор не работает`).toBeGreaterThan(0);
    }
  });

  it('инвариант: баланс заявок — счётчик прогона = ушло + в системе на конце (по ряду узлов)', () => {
    // warmup 0: всё, что принято узлом и не ушло с него, — на узле на конце прогона
    let inSystem = 0;
    for (const p of r.series!) inSystem += p.arrivals - p.departures;
    expect(inSystem).toBeGreaterThanOrEqual(0);
    expect(r.departures + inSystem + r.dropped + r.dlqCount + (r.abandoned ?? 0)).toBe(r.arrivals);
  });

  it('инвариант: детерминизм — тот же сид бит-в-бит, другой сид — другой прогон', () => {
    expect(isDeepStrictEqual(simulate(clinic(), RUN), r)).toBe(true);
    expect(isDeepStrictEqual(simulate(clinic(), { ...RUN, seed: 8 }), r)).toBe(false);
  });

  it('каждая механика сработала, а не «прогон не упал»', () => {
    // 2.3: праздник — в сутки 3 приходов нет (ряд по суткам: бакет 3 = [72, 96))
    const reg = r.series!.filter((p) => p.node === 'REG');
    expect(reg.find((p) => p.t === 72)!.arrivals).toBe(0);
    expect(reg.find((p) => p.t === 48)!.arrivals).toBeGreaterThan(0);
    // 2.4: вытеснение срочными было
    expect(st('TRIAGE').preemptions ?? 0).toBeGreaterThan(0);
    // 2.6: аппарат ломался, доступность меньше единицы, ТО заняло свою долю
    const scanner = r.assets!.find((a) => a.id === 'scanner')!;
    expect(scanner.failures ?? 0).toBeGreaterThan(0);
    expect(scanner.availability!).toBeLessThan(1);
    expect(scanner.maintenanceShare!).toBeGreaterThan(0);
    // 2.5: кабинет делят два шага — пока УЗИ ждут, ждут и аппарат
    expect(r.assets!.find((a) => a.id === 'cabinet')!.utilization).toBeGreaterThan(0);
  });

  it('2.2: темп к вечеру — выключенный темп даёт ДРУГОЙ (быстрее) приём врача', () => {
    const net = clinic();
    const exam = net.nodes.find((n) => n.id === 'EXAM') as { servicePace?: unknown };
    delete exam.servicePace;
    const flat = simulate(net, RUN);
    expect(isDeepStrictEqual(flat, r)).toBe(false);
  });
});

describe('П2.8 приёмка: несовместимые сочетания движок запрещает громко', () => {
  const RUN0: RunCfg = { seed: 1, warmup: 0, horizon: 100 };
  const base = clinic;
  const patch = (f: (n: NetworkCfg) => void): NetworkCfg => { const n = base(); f(n); return n; };
  const node = (n: NetworkCfg, id: string) => n.nodes.find((x) => x.id === id) as unknown as Record<string, unknown>;

  it('вытеснение + совместный ресурс (needs) — не поддержано', () => {
    const n = patch((x) => { node(x, 'EXAM')['preemption'] = 'resume'; });
    expect(() => simulate(n, RUN0)).toThrow(/совместные ресурсы вместе с вытеснением/);
  });

  it('вытеснение + шаг из пула — не поддержано', () => {
    const n = patch((x) => { node(x, 'REG')['preemption'] = 'repeat'; });
    expect(() => simulate(n, RUN0)).toThrow(/вытеснение вместе с пулом/);
  });

  it('переналадка без вытеснения — платить некому', () => {
    const n = patch((x) => { node(x, 'PROC')['preemptionSetup'] = 0.1; });
    expect(() => simulate(n, RUN0)).toThrow(/preemptionSetup без preemption/);
  });

  it('вытеснение без классов заявок — прерывать некому', () => {
    const n = patch((x) => { delete node(x, 'SRC')['classes']; });
    expect(() => simulate(n, RUN0)).toThrow(/без классов заявок/);
  });

  it('«доработать очередь» на шаге из пула — смены там у людей', () => {
    const n = patch((x) => { node(x, 'REG')['finishQueue'] = true; });
    expect(() => simulate(n, RUN0)).toThrow(/пула не поддержан/);
  });

  it('«доработать очередь» без смен и без календаря — смена не кончается; с календарём — законно', () => {
    const n = patch((x) => { const p = node(x, 'PROC'); p['finishQueue'] = true; delete p['staffing']; });
    // календарь сам ставит шагу закрытые часы (праздник = конец смены), поэтому сочетание разрешено
    expect(() => simulate(n, RUN0)).not.toThrow();
    delete n.calendar;
    expect(() => simulate(n, RUN0)).toThrow(/без смен/);
  });

  it('поломки ресурса + многозадачность людей пула — не поддержано', () => {
    const n = patch((x) => {
      node(x, 'REG')['needs'] = ['scanner'];
      (x.resources![0] as unknown as Record<string, unknown>)['concurrency'] = 2;
    });
    expect(() => simulate(n, RUN0)).toThrow(/поломки ресурса вместе с многозадачностью/);
  });

  it('ресурс, который не требует ни один шаг, — громко, а не молча', () => {
    const n = patch((x) => { x.assets!.push({ id: 'lift', capacity: 1 }); });
    expect(() => simulate(n, RUN0)).toThrow(/ни одна станция его не требует/);
  });
});
