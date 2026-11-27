/**
 * Оптимизация рычагов. Судьи — свойства задачи, известные заранее:
 *  - рычаг, не меняющий физику, на ОБЩИХ случайных числах даёт ровно 0% — сравнимость по построению;
 *  - он же дороже базы при том же эффекте → не на границе Парето;
 *  - бюджет ограничивает «лучший»; полный перебор — все 2^n сочетаний; при > 8 рычагах — жадный, сказано;
 *  - правки часов и найм меняют именно то, что заявлено; опечатка — отказ до прогонов.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { applyLever, leverOpProblem, optimize, parseLevers, staffingChanges, weekHoursHint, type Lever, type RunReps } from './optimize.js';
import { exportSandbox, importSandbox, hashableNet, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const W = 20000;
const run: RunReps = async (n) => {
  const cfg = toNetworkCfg(n);
  const reps: RunResult[] = [];
  for (let r = 0; r < 5; r++) reps.push(simulate(cfg, { seed: 3, replication: r, warmup: 500, horizon: 500 + W }));
  return reps;
};
const L = (id: string, cost: number, ops: Lever['ops']): Lever => ({ id, cost, ops });
const net = (levers: Lever[], budget?: number): SandboxNet => ({
  source: { lambda: 0.9, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  levers,
  optimize: { objective: 'S.wq', ...(budget !== undefined ? { budget } : {}) },
});
const LEVERS = [
  L('второй', 100, [{ set: 'S.servers', value: 2 }]),
  L('быстрее', 30, [{ scale: 'S.serviceMean', by: 0.8 }]),
  L('пустой', 10, [{ set: 'S.serviceCv', value: 1 }]),
];

describe('оптимизация рычагов', () => {
  it('полный перебор: все 2^3 варианта; пустой рычаг — ровно 0% (общие случайные числа) и не на границе Парето', async () => {
    const rep = await optimize(net(LEVERS), run, W);
    expect(rep.search).toBe('полный перебор');
    expect(rep.rows).toHaveLength(8);
    expect(rep.evals).toBe(8);
    const empty = rep.rows.find((r) => r.levers.join() === 'пустой')!;
    expect(empty.deltaPct).toBe(0);
    expect(empty.pareto).toBe(false);
    expect(rep.rows.find((r) => r.levers.length === 0)!.pareto).toBe(true); // база — самая дешёвая
  });

  it('бюджет: лучший в 50 — «быстрее»; без бюджета — оба сильных рычага', async () => {
    const in50 = await optimize(net(LEVERS, 50), run, W);
    expect(in50.best!.levers).toEqual(['быстрее']);
    expect(in50.rows.filter((r) => !r.inBudget).every((r) => r.cost > 50)).toBe(true);
    const free = await optimize(net(LEVERS), run, W);
    expect(free.best!.levers).toContain('второй');
    expect(free.best!.levers).toContain('быстрее');
    expect(free.best!.deltaPct).toBeLessThan(-80);
  });

  it('ничья: два варианта с той же ценой и тем же эффектом оба на границе Парето (ни один не лучше)', async () => {
    const twins = [L('быстрее', 30, [{ scale: 'S.serviceMean', by: 0.8 }]), L('быстрее-2', 30, [{ scale: 'S.serviceMean', by: 0.8 }])];
    const rep = await optimize(net(twins, 30), run, W);
    const a = rep.rows.find((r) => r.levers.join() === 'быстрее')!;
    const b = rep.rows.find((r) => r.levers.join() === 'быстрее-2')!;
    expect(a.mean).toBe(b.mean);
    expect(a.pareto && b.pareto).toBe(true);
  });

  it('больше 8 рычагов — жадный поиск и пометка, что лучший не гарантирован', async () => {
    const many = [...LEVERS, ...Array.from({ length: 6 }, (_, i) => L(`шум${i}`, 1 + i, [{ set: 'S.serviceCv', value: 1 }]))];
    const rep = await optimize(net(many), run, W);
    expect(rep.search).toBe('жадный');
    expect(rep.notes.join(' ')).toMatch(/жадным/);
    expect(rep.evals).toBeLessThan(2 ** many.length);
  });

  it('жадный находит пару, работающую только вместе (поодиночке каждый — ровно 0)', async () => {
    // детерминированная «модель»: p95 = 10, а 5 — только если оба рычага применены вместе
    // (cv станции стал 0.5 И приборов 2). Поодиночке выигрыш ровно 0 — одиночный жадный шаг их не взял бы
    const fake: RunReps = async (n) => {
      const st = n.stations[0]!;
      const both = st.serviceCv === 0.5 && st.servers === 2;
      return Array.from({ length: 4 }, () => ({ leadP95: both ? 5 : 10, leadP50: 1, throughput: 0, stations: [] }) as unknown as RunResult);
    };
    const n: SandboxNet = {
      ...net([
        L('половина-А', 10, [{ set: 'S.serviceCv', value: 0.5 }]),
        L('половина-Б', 10, [{ set: 'S.servers', value: 2 }]),
        ...Array.from({ length: 7 }, (_, i) => L(`шум${i}`, 1, [{ set: 'S.serviceCv', value: 1 }])),
      ]),
      optimize: { objective: 'leadP95' },
    };
    const rep = await optimize(n, fake, W);
    expect(rep.search).toBe('жадный');
    expect([...rep.best!.levers].sort()).toEqual(['половина-А', 'половина-Б']);
  });

  it('правка часов: на месте / по звонку в часы недели; найм — копия с навыками и своими часами', () => {
    const n: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'A', skills: { S: 1 }, staffing: { period: 168, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 168, servers: 0 }] } }],
    };
    const call = applyLever(n, L('звонок', 5, [{ resource: 'A', hours: [[18, 24]], mode: 'onCall', response: 0.25 }]));
    const steps = call.resources![0]!.staffing!.steps;
    expect(steps.find((s) => 20 < s.until)!.onCall).toEqual({ kind: 'deterministic', mean: 0.25 });
    expect(steps.find((s) => 10 < s.until)!.servers).toBe(1); // дневные часы не тронуты
    const hired = applyLever(n, L('найм', 50, [{ hire: { like: 'A', id: 'B', hours: [[0, 9]] } }]));
    const b = hired.resources!.find((r) => r.id === 'B')!;
    expect(b.skills).toEqual({ S: 1 });
    expect(b.staffing!.steps.find((s) => 3 < s.until)!.servers).toBe(1);
    expect(b.staffing!.steps.find((s) => 12 < s.until)!.servers).toBe(0); // днём нанятого нет — только его часы
    expect(() => applyLever(n, L('x', 1, [{ resource: 'Z', hours: [[0, 1]], mode: 'present' }]))).toThrow(/человека «Z» нет/);
  });

  it('Б2: daily — часы суток на все 7 дней; без daily — прежняя неделя бит-в-бит; проверка границ; подсказка и словесный итог', () => {
    const n: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'A', skills: { S: 1 }, staffing: { period: 168, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 168, servers: 0 }] } }],
    };
    const cellAt = (st: { steps: Array<{ until: number; servers: number; onCall?: unknown }> }, h: number) => st.steps.find((s) => h < s.until)!;
    // рычаг «ночная линия» из сквозной проверки private reference case: [[21, 24], [0, 9]]
    const night = (daily?: boolean) => applyLever(n, L('ночь', 300, [{ hire: { id: 'B', like: 'A', hours: [[21, 24], [0, 9]], ...(daily !== undefined ? { daily } : {}) } }]));
    const bDaily = night(true).resources!.find((r) => r.id === 'B')!.staffing!;
    const bWeek = night().resources!.find((r) => r.id === 'B')!.staffing!;
    expect(cellAt(bDaily, 24 + 3).servers).toBe(1); // вторник 03:00 — ночь каждого дня
    expect(cellAt(bDaily, 6 * 24 + 22).servers).toBe(1); // воскресенье 22:00
    expect(cellAt(bDaily, 24 + 12).servers).toBe(0); // вторник 12:00 — день
    expect(cellAt(bWeek, 24 + 3).servers).toBe(0); // без daily — только понедельник (прежний смысл)
    expect(cellAt(bWeek, 3).servers).toBe(1);
    expect(night(false)).toEqual(night()); // false = нет флага
    const call = applyLever(n, L('звонок', 5, [{ resource: 'A', hours: [[21, 24]], daily: true, mode: 'onCall', response: 0.5 }])).resources![0]!.staffing!;
    expect(cellAt(call, 3 * 24 + 22).onCall).toEqual({ kind: 'deterministic', mean: 0.5 });
    expect(cellAt(call, 10).servers).toBe(1); // дневные часы не тронуты
    // границы: при daily — сутки 0–24; daily не булево — отказ
    expect(leverOpProblem(n, { resource: 'A', hours: [[33, 42]], daily: true, mode: 'present' })).toMatch(/0–24/);
    expect(leverOpProblem(n, { hire: { id: 'C', like: 'A', hours: [[9, 25]], daily: true } })).toMatch(/найм: .*0–24/);
    expect(leverOpProblem(n, { resource: 'A', hours: [[9, 18]], daily: 'да', mode: 'present' })).toMatch(/daily — true \| false/);
    expect(leverOpProblem(n, { resource: 'A', hours: [[-1, 5]], daily: true, mode: 'present' })).toMatch(/0–24/);
    expect(leverOpProblem(n, { resource: 'A', hours: [[0, 24]], daily: true, mode: 'present' })).toBeNull();
    expect(leverOpProblem(n, { resource: 'A', hours: [[33, 42]], mode: 'present' })).toBeNull();
    // подсказка: окна недели в 0–24 без daily — «только понедельник»; с daily или вне первых суток — нет
    expect(weekHoursHint([[9, 18]], undefined)).toMatch(/только понедельник.*"daily": true/);
    expect(weekHoursHint([[21, 24], [0, 9]], false)).not.toBeNull();
    expect(weekHoursHint([[9, 18]], true)).toBeNull();
    expect(weekHoursHint([[9, 18], [33, 42]], undefined)).toBeNull();
    expect(weekHoursHint([], undefined)).toBeNull();
    expect(weekHoursHint([[-1, 5]], undefined)).toBeNull(); // не часы суток — не про «понедельник» (форму отклонит схема)
    // словами: что стало с часами людей
    expect(staffingChanges(n, night(true))).toEqual(['B: новый, на месте 84 ч/нед']);
    expect(staffingChanges(n, night())).toEqual(['B: новый, на месте 12 ч/нед']);
    const day = applyLever(n, L('день', 1, [{ resource: 'A', hours: [[9, 18]], daily: true, mode: 'present' }]));
    expect(staffingChanges(n, day)).toEqual(['A: на месте 9 ч/нед → на месте 63 ч/нед']);
    expect(staffingChanges(n, applyLever(n, L('вызов', 1, [{ resource: 'A', hours: [[21, 24]], daily: true, mode: 'onCall' }]))))
      .toEqual(['A: на месте 9 ч/нед → на месте 9 ч/нед, по вызову 21 ч/нед']);
    expect(staffingChanges(n, n)).toEqual([]);
  });

  it('Б-384: «по вызову» поверх часов на месте — заменяет присутствие, это сказано словами', () => {
    const n: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'A', skills: { S: 1 }, staffing: { period: 168, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 168, servers: 0 }] } }],
    };
    // понедельник 16–20: 16–18 были на месте (2 ч заменены), 18–20 — не было
    expect(staffingChanges(n, applyLever(n, L('вызов', 1, [{ resource: 'A', hours: [[16, 20]], mode: 'onCall' }]))))
      .toEqual(['A: на месте 9 ч/нед → на месте 7 ч/нед, по вызову 4 ч/нед — «по вызову» ЗАМЕНЯЕТ присутствие на месте в эти часы (не сверх смены): 2 ч/нед на месте стали дежурством']);
    // вызов только вне смены — заменять нечего, фразы нет
    expect(staffingChanges(n, applyLever(n, L('вечер', 1, [{ resource: 'A', hours: [[18, 20]], mode: 'onCall' }]))))
      .toEqual(['A: на месте 9 ч/нед → на месте 9 ч/нед, по вызову 2 ч/нед']);
    // смену просто сократили (без вызова) — это не «замена вызовом», фразы нет
    const short: SandboxNet = { ...n, resources: [{ ...n.resources![0]!, staffing: { period: 168, steps: [{ until: 9, servers: 0 }, { until: 16, servers: 1 }, { until: 168, servers: 0 }] } }] };
    expect(staffingChanges(n, short)).toEqual(['A: на месте 9 ч/нед → на месте 7 ч/нед']);
  });

  it('Б-383: рычаг часов на суточной смене (цикл 24, заготовка склада): работает, daily остаётся суточным, неделя — недельной', () => {
    const day = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 1 }, { until: 24, servers: 0 }] };
    const n: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'p1', skills: { S: 1 }, staffing: day }],
    };
    // daily — суточное расписание остаётся суточным
    const eve = applyLever(n, L('вечер', 1, [{ resource: 'p1', hours: [[20, 22]], daily: true, mode: 'present' }]));
    expect(eve.resources![0]!.staffing).toEqual({ period: 24, steps: [{ until: 8, servers: 0 }, { until: 22, servers: 1 }, { until: 24, servers: 0 }] });
    expect(staffingChanges(n, eve)).toEqual(['p1: на месте 84 ч/нед → на месте 98 ч/нед']);
    // часы недели (только понедельник) — расписание становится недельным, остальные дни — прежние сутки
    const mon = applyLever(n, L('пн', 1, [{ resource: 'p1', hours: [[20, 22]], mode: 'present' }]));
    const st = mon.resources![0]!.staffing!;
    expect(st.period).toBe(168);
    const at = (h: number) => st.steps.find((s) => h < s.until)!.servers;
    expect([at(21), at(24 + 21), at(24 + 10), at(6 * 24 + 7)]).toEqual([1, 0, 1, 0]);
    expect(staffingChanges(n, mon)).toEqual(['p1: на месте 84 ч/нед → на месте 86 ч/нед']);
    // по вызову на суточной смене — тоже суточное, замена присутствия названа
    const call = applyLever(n, L('вызов', 1, [{ resource: 'p1', hours: [[18, 22]], daily: true, mode: 'onCall', response: 0.5 }]));
    expect(call.resources![0]!.staffing!.period).toBe(24);
    // вызов только в понедельник вне смены: ячейки различаются ЛИШЬ вызовом — расписание недельное, не суточное
    const monCall = applyLever(n, L('вызов-пн', 1, [{ resource: 'p1', hours: [[20, 22]], mode: 'onCall', response: 0.5 }])).resources![0]!.staffing!;
    expect(monCall.period).toBe(168);
    expect((monCall.steps.find((s) => 24 + 21 < s.until) as { onCall?: unknown }).onCall).toBeUndefined();
    expect(staffingChanges(n, call)[0]).toMatch(/на месте 84 ч\/нед → на месте 70 ч\/нед, по вызову 28 ч\/нед — .*: 14 ч\/нед/);
    // цикл, не кратный неделе, — отказ словами (как раньше: не молча)
    const odd = { ...n, resources: [{ ...n.resources![0]!, staffing: { period: 10, steps: [{ until: 10, servers: 1 }] } }] };
    expect(() => applyLever(odd, L('x', 1, [{ resource: 'p1', hours: [[1, 2]], daily: true, mode: 'present' }]))).toThrow(/цикл.* 10 .*не ложится/);
  });

  it('Б-383: суточная смена, развёрнутая в неделю, — те же числа движка бит-в-бит (та же функция времени)', () => {
    const day = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 1 }, { until: 22, servers: 0 }, { until: 24, servers: 1 }] };
    const n: SandboxNet = {
      source: { lambda: 0.4, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'p1', skills: { S: 1 }, staffing: day }],
    };
    const week = { ...n, resources: [{ ...n.resources![0]!, staffing: { period: 168, steps: Array.from({ length: 7 }, (_, d) => day.steps.map((s) => ({ ...s, until: s.until + 24 * d }))).flat() } }] };
    const go = (x: SandboxNet) => JSON.stringify([1, 2].map((r) => { const o = simulate(toNetworkCfg(x), { seed: 3, replication: r, warmup: 100, horizon: 2100 }); return [o.leadP95, o.throughput, o.stations.map((s) => [s.Wq, s.served])]; }));
    expect(go(week)).toBe(go(n));
    // и правка «ничего» (пустые часы) на суточной смене не меняет расписание вовсе
    expect(applyLever(n, L('0', 1, [{ resource: 'p1', hours: [], daily: true, mode: 'present' }])).resources![0]!.staffing).toEqual(day);
  });

  it('опечатка в рычаге — отказ ДО прогонов; рычаги и цель — вне хэша, импорт/экспорт без потерь', async () => {
    let calls = 0;
    const counting: RunReps = async (n) => { calls++; return run(n); };
    await expect(optimize(net([L('плохой', 1, [{ set: 'X.servers', value: 2 }])]), counting, W)).rejects.toThrow(/X\.servers/);
    expect(calls).toBe(0);
    const n = net(LEVERS, 50);
    expect(JSON.stringify(hashableNet(n))).toBe(JSON.stringify(hashableNet({ ...n, levers: undefined, optimize: undefined } as SandboxNet)));
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.levers).toEqual(n.levers);
    expect(back.optimize).toEqual(n.optimize);
    const w: string[] = [];
    expect(parseLevers([{ id: 'a', cost: -1, ops: [{ set: 'S.servers', value: 2 }] }, { id: 'b', cost: 1, ops: [] }], w)).toBeUndefined();
    expect(w).toHaveLength(2);
  });

  it('цель «money» — деньги находок; без цен — понятный отказ', async () => {
    const withCosts: SandboxNet = { ...net(LEVERS.slice(0, 2)), optimize: { objective: 'money' }, costs: { waitPerHour: { '*': 10 } } };
    const rep = await optimize(withCosts, run, W);
    expect(rep.base.mean).toBeGreaterThan(0);
    expect(rep.best!.deltaPct).toBeLessThan(0);
    await expect(optimize({ ...net(LEVERS.slice(0, 1)), optimize: { objective: 'money' } }, run, W)).rejects.toThrow(/net\.costs/);
  });
});
