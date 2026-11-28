/**
 * A report on top of the log — locks (the answer is computed by hand).
 *  • CIs over replications for the "Departments" numbers and a handoff's place in the top with noise taken into account;
 *  • money of waiting at a handoff by class and for a role; empty = empty;
 *  • visits not finished by the end of the window — separately;
 *  • the predecessor with parallel branches — by the diagram;
 *  • work in a foreign department — by the performer from the log;
 *  • the CI of income and the paired check "poorer".
 */
import { describe, it, expect } from 'vitest';
import type { RunResult } from '@ops/core';
import { departmentsFromReps, departmentsLines, departmentsSeries, ciOf } from './departments.js';
import { motivationFromDepartments, motivationLines, motivationWarnings } from './motivation.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const T1 = 12.7062; // t(0,975; 1)
const T2 = 4.3027; // t(0,975; 2)
const W100 = { warmup: 0, horizon: 100 };
const SEP = new RegExp('[' + String.fromCharCode(0xa0, 0x202f) + ']', 'g');
const sp = (t: string): string => t.replace(SEP, ' ');

type Ev = { id: number; cls?: string; node: string; arrival: number; start: number; end: number; by?: string };
const rep = (eventLog: Ev[], extra: Record<string, unknown> = {}): RunResult => ({ departures: 1, leadMean: 4, resources: [], eventLog, ...extra }) as unknown as RunResult;

/** a: S1 → b: S2 → c: S3 */
const CHAIN: SandboxNet = {
  source: { lambda: 0.1, cv: 1, route: 'S1' },
  departments: [{ id: 'a', title: 'Приём' }, { id: 'b', title: 'Склад' }, { id: 'c', title: 'Доставка' }],
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, department: 'a', out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, department: 'b', out: [{ to: 'S3', prob: 1 }] },
    { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, department: 'c', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  costs: { unitsPerWeek: 168, currency: '₾' },
};
/** job 1: S1 [0;0;1], S2 [1; 1+e2; 2+e2], S3 [2+e2; 2+e2+e3; 3+e2+e3] */
const chainRep = (e2: number, e3: number, cls?: string): RunResult => rep([
  { id: 1, ...(cls !== undefined ? { cls } : {}), node: 'S1', arrival: 0, start: 0, end: 1 },
  { id: 1, ...(cls !== undefined ? { cls } : {}), node: 'S2', arrival: 1, start: 1 + e2, end: 2 + e2 },
  { id: 1, ...(cls !== undefined ? { cls } : {}), node: 'S3', arrival: 2 + e2, start: 2 + e2 + e3, end: 3 + e2 + e3 },
]);

describe('Б-182: ДИ по повторам у чисел «Отделов»', () => {
  it('ciOf — t-интервал; один повтор — null (разброс неизвестен, а не нулевой)', () => {
    const c = ciOf([1, 2])!;
    expect(c.lo).toBeCloseTo(1.5 - T1 * 0.5, 4);
    expect(c.hi).toBeCloseTo(1.5 + T1 * 0.5, 4);
    expect(ciOf([1])).toBeNull();
    expect(ciOf([1, NaN])).toBeNull();
  });

  it('время в отделе, ожидание, передачи и потери — ДИ на рядах тех же средних', () => {
    const x = departmentsFromReps(CHAIN, [chainRep(2, 0), chainRep(0, 0)], W100);
    const b = x.departments.find((d) => d.id === 'b')!;
    // warehouse: 3 and 1 per pass → 2 ± t·1; time is non-negative — the lower bound 2 − 12.7 is clipped at zero
    expect(b.timePerPass).toBeCloseTo(2, 12);
    expect(b.timePerPassCi!.lo).toBe(0);
    expect(b.timePerPassCi!.hi).toBeCloseTo(2 + T1, 4);
    expect(b.waitPerPassCi!.lo).toBe(0);
    expect(b.waitPerPassCi!.hi).toBeCloseTo(1 + T1, 4);
    // intake: 1 and 1 — no spread, the CI is zero (the row does not print it)
    expect(x.departments.find((d) => d.id === 'a')!.timePerPassCi).toEqual({ lo: 1, hi: 1 });
    const ab = x.handoffs.find((h) => h.from === 'a' && h.to === 'b')!;
    // losses: (2 + 0)/100 and 0 → 0.01 ± t·0.01; this is lossPerUnit; the lower bound is clipped at zero
    expect(ab.lossPerUnit).toBeCloseTo(0.01, 12);
    expect(ab.lossPerUnitCi!.lo).toBe(0);
    expect(ab.lossPerUnitCi!.hi).toBeCloseTo(0.01 + T1 * 0.01, 6);
    expect(ab.perUnitCi).toEqual({ lo: 0.01, hi: 0.01 });
    const L = departmentsLines(CHAIN, x);
    expect(L[1]!.startsWith('Отдел «Склад»: 2 ч на проход [95% ДИ ')).toBe(true);
    expect(L[0]!.startsWith('Отдел «Приём»: 1 ч на проход (ожидание')).toBe(true);
    expect(L.some((l) => sp(l).includes('потери 1,7 заявко-ч ожидания в неделю [95% ДИ 0–23]'))).toBe(true);
    // not a single negative CI bound — the lower bound of non-negative quantities does not go below zero in either the JSON or the text
    expect(L.some((l) => /ДИ [-−]/.test(l))).toBe(false);
    expect(sp(L[1]!)).toContain('Отдел «Склад»: 2 ч на проход [95% ДИ 0–14,71]');
    expect(x.method.some((m) => m.startsWith('ДИ — 95 % t-интервал'))).toBe(true);
  });

  it('один повтор — ДИ нет, так и сказано', () => {
    const x = departmentsFromReps(CHAIN, [chainRep(2, 0)], W100);
    expect(x.departments.every((d) => d.timePerPassCi === null && d.waitPerPassCi === null)).toBe(true);
    expect(x.handoffs.every((h) => h.lossPerUnitCi === null && (h.aheadOfNext ?? null) === null)).toBe(true);
    expect(x.method).toContain('повтор один — ДИ нет (разброс неизвестен)');
    expect(departmentsLines(CHAIN, x).some((l) => l.includes('[95% ДИ'))).toBe(false);
  });

  it('топ с учётом шума: стык впереди следующего сверх шума — true; в пределах шума — false и сказано в строке', () => {
    const sure = departmentsFromReps(CHAIN, [chainRep(3, 1), chainRep(4, 2)], W100);
    expect(sure.handoffs.map((h) => [h.from, h.to, h.top, h.aheadOfNext])).toEqual([['a', 'b', true, true], ['b', 'c', true, null]]);
    const noisy = departmentsFromReps(CHAIN, [chainRep(3, 1), chainRep(1, 3)], W100);
    // the means are equal (2 and 2) — order by name; the paired difference 2 and −2 — within the noise
    expect(noisy.handoffs.map((h) => [h.from, h.to, h.top, h.aheadOfNext])).toEqual([['a', 'b', true, false], ['b', 'c', true, null]]);
    const L = departmentsLines(CHAIN, noisy);
    expect(L.some((l) => l.startsWith('⚠ стык №1 по потерям (от следующего не отличим — в пределах шума повторов) — Передача «Приём» → «Склад»'))).toBe(true);
    expect(departmentsLines(CHAIN, sure).some((l) => l.startsWith('⚠ стык №1 по потерям — Передача «Приём» → «Склад»'))).toBe(true);
    // a difference in one direction but noisy: 3−1 = 2 and 2.5−2 = 0.5 → the CI 1.25 ± t·0.75 covers 0
    const wide = departmentsFromReps(CHAIN, [chainRep(3, 1), chainRep(2.5, 2)], W100);
    expect(wide.handoffs[0]!.aheadOfNext).toBe(false);
  });

  it('у стыка вне топа и без потерь поля aheadOfNext нет', () => {
    const x = departmentsFromReps(CHAIN, [chainRep(3, 0), chainRep(4, 0)], W100);
    expect(x.handoffs.map((h) => [h.from, h.top, 'aheadOfNext' in h])).toEqual([['a', true, true], ['b', false, false]]);
  });
});

describe('Б-183 / Б-204: деньги ожидания по классам; пусто = пусто', () => {
  const priced = (waitPerHour: Record<string, number> | undefined): SandboxNet => ({ ...CHAIN, costs: { ...CHAIN.costs!, ...(waitPerHour !== undefined ? { waitPerHour } : {}) } });
  /** a replication: the VIP job waits 2 at the warehouse entry, the job without a class — 3 */
  const two = (): RunResult => rep([
    { id: 1, cls: 'VIP', node: 'S1', arrival: 0, start: 0, end: 1 }, { id: 1, cls: 'VIP', node: 'S2', arrival: 1, start: 3, end: 4 },
    { id: 2, node: 'S1', arrival: 10, start: 10, end: 11 }, { id: 2, node: 'S2', arrival: 11, start: 14, end: 15 },
  ]);

  it('цена класса, иначе «*»: (2 × 10 + 3 × 1) / 100 за ч; в неделю × 168', () => {
    const x = departmentsFromReps(priced({ VIP: 10, '*': 1 }), [two(), two()], W100);
    const m = x.handoffs[0]!.money!;
    expect(m.perUnit).toBeCloseTo(0.23, 12);
    expect(m.perWeek).toBeCloseTo(0.23 * 168, 9);
    expect(m.unpriced).toEqual([]);
    expect(m.perWeekCi).toEqual({ lo: m.perWeek, hi: m.perWeek });
    expect(sp(departmentsLines(priced({ VIP: 10, '*': 1 }), x).find((l) => l.includes('«Приём» → «Склад»'))!)).toContain('; ожидание на входе в деньгах ≈ 39 ₾ в неделю');
    expect(x.method.some((t) => t.startsWith('деньги стыка — ожидание на входе × цена часа ожидания класса заявки'))).toBe(true);
  });

  it('класс без цены (и нет «*») — не посчитан и назван; цены нет вовсе — поля денег нет', () => {
    const x = departmentsFromReps(priced({ VIP: 10 }), [two()], W100);
    expect(x.handoffs[0]!.money!.perUnit).toBeCloseTo(0.2, 12);
    expect(x.handoffs[0]!.money!.unpriced).toEqual(['без класса']);
    expect(x.method.some((t) => t.endsWith('без цены: без класса — их ожидание не посчитано'))).toBe(true);
    const none = departmentsFromReps(priced(undefined), [two()], W100);
    expect('money' in none.handoffs[0]!).toBe(false);
    expect(none.method.some((t) => t.startsWith('деньги стыка'))).toBe(false);
    expect(departmentsLines(priced(undefined), none).some((l) => l.includes('в деньгах'))).toBe(false);
  });

  it('без недели (нет costs.unitsPerWeek) — деньги за единицу, недели нет', () => {
    const net: SandboxNet = { ...CHAIN, costs: { waitPerHour: { '*': 2 } } };
    const m = departmentsFromReps(net, [two()], W100).handoffs[0]!.money!;
    expect([m.perUnit, m.perWeek, m.perWeekCi]).toEqual([0.1, null, null]);
  });

  it('Б-204: цена ожидания у роли по классам; только «*» — прежняя формула; класс без цены назван', () => {
    const role = (waitPerHour: Record<string, number>): SandboxNet => ({
      ...priced(waitPerHour),
      departments: [{ id: 'a', title: 'Приём', income: { base: 100 } }, { id: 'b', title: 'Склад', requires: { presence: 1 }, income: { base: 100 } }, { id: 'c', title: 'Доставка' }],
    });
    const at = (wp: Record<string, number>) => motivationFromDepartments(role(wp), departmentsFromReps(role(wp), [two()], W100))!.roles.find((r) => r.role === 'b')!;
    const cls = at({ VIP: 10, '*': 1 });
    expect(cls.waitMoneyPerWeek).toBeCloseTo(0.23 * 168, 9);
    expect(cls.waitMoneyUnpriced).toEqual([]);
    const star = at({ '*': 1 });
    expect(star.waitMoneyPerWeek).toBeCloseTo(star.entryLossPerWeek! * 1, 12);
    expect('waitMoneyUnpriced' in star).toBe(false);
    const part = at({ VIP: 10 });
    expect(part.waitMoneyPerWeek).toBeCloseTo(0.2 * 168, 9);
    expect(part.waitMoneyUnpriced).toEqual(['без класса']);
    const dep = departmentsFromReps(role({ VIP: 10 }), [two()], W100);
    const m = motivationFromDepartments(role({ VIP: 10 }), dep)!;
    expect(sp(motivationLines(m, dep, (id) => id).join('\n'))).toContain('≈ 34 ₾ в неделю (без цены у классов без класса — их ожидание не посчитано)');
    expect(m.method.some((t) => t.includes('ожидание каждой заявки × цена часа её класса'))).toBe(true);
  });
});

describe('Б-176: визиты, не законченные к концу окна, — отдельно', () => {
  const base = (): Ev[] => [
    { id: 1, node: 'S1', arrival: 0, start: 0, end: 1 }, { id: 1, node: 'S2', arrival: 1, start: 2, end: 3 },
    { id: 3, node: 'S1', arrival: 88, start: 88, end: 90 }, { id: 4, node: 'S1', arrival: 93, start: 93, end: 95 },
  ];
  const open = [
    { id: 3, node: 'S2', arrival: 90 }, // waiting since 90
    { id: 4, node: 'S2', arrival: 95, start: 97 }, // waited 2, in service
    { id: 5, node: 'S1', arrival: 99 }, // вход: предшественника нет — у отдела, не у передачи
  ];

  it('сколько не закончено у отдела и у передачи, сколько уже прождали; числа законченных те же', () => {
    const x = departmentsFromReps(CHAIN, [rep(base(), { eventLogOpen: open }), rep(base(), { eventLogOpen: [] })], W100);
    const y = departmentsFromReps(CHAIN, [rep(base()), rep(base())], W100);
    expect(x.departments.map((d) => [d.id, d.openAtEnd])).toEqual([['a', 0.5], ['b', 1], ['c', 0]]);
    const ab = x.handoffs[0]!;
    expect([ab.openAtEnd, ab.openWaitSoFar]).toEqual([1, 6]); // (10 + 2) / 2 per replication with open ones; 2/2 on average
    // the numbers over the finished ones are the same as without the log of open ones
    const strip = (r: typeof x) => r.handoffs.map(({ openAtEnd: _a, openWaitSoFar: _b, ...h }) => h);
    expect(strip(x)).toEqual(strip(y));
    expect(x.departments.map(({ openAtEnd: _o, ...d }) => d)).toEqual(y.departments);
    // without the log of open ones — no fields, the method speaks of an understatement
    expect(y.departments.some((d) => 'openAtEnd' in d) || y.handoffs.some((h) => 'openAtEnd' in h)).toBe(false);
    expect(y.method.some((m) => m.includes('не видны — при растущей очереди ожидание занижено'))).toBe(true);
    expect(x.method.some((m) => m.includes('не законченные к концу окна показаны отдельно'))).toBe(true);
    const L = departmentsLines(CHAIN, x);
    expect(L.some((l) => l.includes('Передача «Приём» → «Склад»') && l.endsWith('; к концу окна ещё не закончено 1 таких передач (уже прождали на входе в среднем 6 ч и ждут дальше — в числа выше не вошли)'))).toBe(true);
    expect(L.some((l) => l.startsWith('Отдел «Склад»') && l.endsWith('; к концу окна не закончено визитов 1 (в среднем по повторам; в числа выше не вошли)'))).toBe(true);
  });

  it('передача только из незаконченных — строки передачи нет (ожидание не выдумано), у отдела — есть', () => {
    const x = departmentsFromReps(CHAIN, [rep([{ id: 1, node: 'S1', arrival: 0, start: 0, end: 1 }, { id: 1, node: 'S2', arrival: 1, start: 1, end: 2 }], { eventLogOpen: [{ id: 1, node: 'S3', arrival: 2 }] })], W100);
    expect(x.handoffs.map((h) => `${h.from}>${h.to}`)).toEqual(['a>b']);
    expect(x.departments.find((d) => d.id === 'c')!.openAtEnd).toBe(1);
  });

  it('открытый визит, пришедший после конца окна, не считается', () => {
    const x = departmentsFromReps(CHAIN, [rep(base(), { eventLogOpen: [{ id: 3, node: 'S2', arrival: 100.5 }] })], W100);
    expect(x.departments.find((d) => d.id === 'b')!.openAtEnd).toBe(0);
  });
});

describe('Б-179: предшественник при параллельных ветках — по схеме', () => {
  /** S0 (a) → F → [B0 (b) → T → B0b (b) → J; B1 (c) → J] → C (a) */
  const FORK: SandboxNet = {
    source: { lambda: 0.1, cv: 1, route: 'S0' },
    departments: [{ id: 'a', title: 'Приём' }, { id: 'b', title: 'Склад' }, { id: 'c', title: 'Бухгалтерия' }],
    stations: [
      { id: 'S0', serviceMean: 1, serviceCv: 1, servers: 1, department: 'a', out: [{ to: 'F', prob: 1 }] },
      { id: 'B0', serviceMean: 1, serviceCv: 1, servers: 1, department: 'b', out: [{ to: 'T', prob: 1 }] },
      { id: 'B0b', serviceMean: 1, serviceCv: 1, servers: 1, department: 'b', out: [{ to: 'J', prob: 1 }] },
      { id: 'B1', serviceMean: 1, serviceCv: 1, servers: 1, department: 'c', out: [{ to: 'J', prob: 1 }] },
      { id: 'C', serviceMean: 1, serviceCv: 1, servers: 1, department: 'a', out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    transits: [{ id: 'T', meanTime: 2, cv: 0, out: [{ to: 'B0b', prob: 1 }] }],
    forks: [{ id: 'F', branches: ['B0', 'B1'] }],
    joins: [{ id: 'J', out: [{ to: 'C', prob: 1 }] }],
  };
  /** B1 ended at 3 — between the end of B0 (2) and the arrival at B0b (4): the previous rule would name it the predecessor of B0b */
  const log: Ev[] = [
    { id: 1, node: 'S0', arrival: 0, start: 0, end: 1 },
    { id: 1, node: 'B0', arrival: 1, start: 1, end: 2 },
    { id: 1, node: 'B1', arrival: 1, start: 1, end: 3 },
    { id: 1, node: 'B0b', arrival: 4, start: 4.5, end: 5 },
    { id: 1, node: 'C', arrival: 5, start: 5, end: 6 },
  ];

  it('внутри ветки предшественник — свой шаг через дорогу, а не чужая ветвь; после сборки — ветвь, закончившая последней', () => {
    const x = departmentsFromReps(FORK, [rep(log, { leadMean: 6 })], W100);
    expect(x.handoffs.map((h) => `${h.from}>${h.to}:${h.entryWait}:${h.gap}`).sort()).toEqual(['a>b:0:0', 'a>c:0:0', 'b>a:0:0']);
    expect(x.method.some((m) => m.includes('предшественник визита — последний законченный из шагов, откуда схема ведёт прямо'))).toBe(true);
  });

  it('сборку закончила другая ветвь — передача из её отдела', () => {
    const l2 = log.map((e) => (e.node === 'B1' ? { ...e, end: 5.5 } : e.node === 'C' ? { ...e, arrival: 5.5, start: 5.5, end: 6.5 } : e));
    const x = departmentsFromReps(FORK, [rep(l2, { leadMean: 6.5 })], W100);
    expect(x.handoffs.map((h) => `${h.from}>${h.to}`).sort()).toEqual(['a>b', 'a>c', 'c>a']);
  });

  it('без веток правило прежнее: тот же журнал в сети без fork даёт «чужую ветвь» (контроль, что тест различает)', () => {
    const { forks: _f, joins: _j, ...rest } = FORK;
    const flat: SandboxNet = { ...rest, stations: FORK.stations.map((s) => ({ ...s, out: s.out.map((e) => (e.to === 'F' ? { to: 'B0', prob: 1 } : e.to === 'J' ? { to: 'C', prob: 1 } : e)) })) };
    const x = departmentsFromReps(flat, [rep(log, { leadMean: 6 })], W100);
    expect(x.handoffs.map((h) => `${h.from}>${h.to}`).sort()).toContain('c>b');
  });
});

describe('Б-177: работа в чужом отделе — по исполнителю из журнала', () => {
  const NET: SandboxNet = {
    source: { lambda: 0.5, cv: 1, route: 'S1' },
    departments: [{ id: 'sales', title: 'Продажи' }, { id: 'ops', title: 'Склад' }],
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'sales', out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'ops', out: [{ to: 'S3', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }] },
      { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'sales', out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [
      { id: 'ann', skills: { S1: 1, S2: 2, S3: 1 }, department: 'sales' },
      { id: 'bob', skills: { S2: 1 }, department: 'ops' },
    ],
  };
  const resources = [
    { id: 'ann', utilization: 0.5, served: 4, switches: 0, servedByStation: [{ station: 'S1', served: 2 }, { station: 'S2', served: 1 }, { station: 'S3', served: 1 }] },
    { id: 'bob', utilization: 0.2, served: 1, switches: 0, servedByStation: [{ station: 'S2', served: 1 }] },
  ];
  const log = (by: boolean): Ev[] => [
    { id: 1, node: 'S1', arrival: 0, start: 1, end: 3, ...(by ? { by: 'ann' } : {}) },
    { id: 1, node: 'S2', arrival: 3, start: 5, end: 8, ...(by ? { by: 'ann' } : {}) },
    { id: 2, node: 'S1', arrival: 10, start: 10, end: 12, ...(by ? { by: 'ann' } : {}) },
    { id: 2, node: 'S2', arrival: 13, start: 14, end: 15, ...(by ? { by: 'bob' } : {}) },
    { id: 2, node: 'S3', arrival: 15, start: 15, end: 16, ...(by ? { by: 'ann' } : {}) },
  ];

  it('исполнитель в журнале: время человека — Σ его визитов (S2 у Анны 3 из 8 — она медленнее в чужом)', () => {
    const x = departmentsFromReps(NET, [rep(log(true), { departures: 2, leadMean: 6, resources })], W100);
    const ann = x.people.find((p) => p.id === 'ann')!;
    // S1 2 + 2, S2 3, S3 1 → foreign work 3 of 8
    expect(ann.foreignShare).toBeCloseTo(3 / 8, 12);
    expect(ann.timeBasis).toBe('log');
    expect(ann.bySteps.find((s) => s.step === 'S2')!.served).toBe(1); // taken — by the engine counter, as before
    expect(x.method.some((m) => m.startsWith('работа в чужом отделе — по журналу'))).toBe(true);
  });

  it('журнал без исполнителя — прежняя оценка (взято × среднее время × поправка на скорость)', () => {
    const x = departmentsFromReps(NET, [rep(log(false), { departures: 2, leadMean: 6, resources })], W100);
    const ann = x.people.find((p) => p.id === 'ann')!;
    // S1: 2 × 2 = 4; S3: 1 × 1 = 1; S2: 1 × 2 (mean (3+1)/2) / 2 / 0.75 = 4/3 → 4/3 of 19/3
    expect(ann.foreignShare).toBeCloseTo(4 / 19, 12);
    expect(ann.timeBasis).toBe('estimate');
  });
});

describe('Б-203: ДИ дохода по повторам и парная проверка «беднее»', () => {
  const MONTH_H = 168 * 52 / 12; // the window = a month: taken per window = taken per month
  const NET: SandboxNet = {
    source: { lambda: 0.5, cv: 1, route: 'SELL' },
    departments: [
      { id: 'branch', title: 'Филиал', income: { base: 1000, piece: [{ step: 'SELL', perItem: 1 }] } },
      { id: 'senior', title: 'Старший', drawnFrom: 'branch', requires: { presence: 1 }, income: { base: 1000, roleBonusPct: 0 } },
    ],
    stations: [
      { id: 'SELL', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'branch', out: [{ to: 'DEP', prob: 1 }] },
      { id: 'DEP', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'senior', out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [{ id: 'a', skills: { SELL: 1 }, department: 'branch' }, { id: 's', skills: { DEP: 1 }, department: 'senior' }],
    costs: { unitsPerWeek: 168, currency: '₾' },
  };
  const r = (sold: number): RunResult => rep([], {
    departures: 1, leadMean: 1,
    resources: [
      { id: 'a', utilization: 0.5, served: sold, switches: 0, availableShare: 1, servedByStation: [{ station: 'SELL', served: sold }] },
      { id: 's', utilization: 0.5, served: 5, switches: 0, availableShare: 0.3, servedByStation: [{ station: 'DEP', served: 5 }] },
    ],
  });
  const W = { warmup: 0, horizon: MONTH_H };
  const withBonus = (b: number): SandboxNet => ({ ...NET, departments: NET.departments!.map((d) => (d.id === 'senior' ? { ...d, income: { base: 1000, roleBonusPct: b } } : d)) });

  it('доход человека по повторам: 1010, 1011, 1012 → 1011 ± t·0,577; ряды — рядом с результатом, не в JSON', () => {
    const dep = departmentsFromReps(NET, [r(10), r(11), r(12)], W);
    expect(departmentsSeries(dep)!.served.get('a')!.map((x) => x[0]!.served)).toEqual([10, 11, 12]);
    expect(JSON.stringify(dep).includes('served":[')).toBe(false);
    const m = motivationFromDepartments(NET, dep)!;
    const a = m.people.find((p) => p.id === 'a')!;
    expect(a.total).toBeCloseTo(1011, 9);
    expect(a.totalCi!.lo).toBeCloseTo(1011 - T2 / Math.sqrt(3), 3);
    expect(a.totalCi!.hi).toBeCloseTo(1011 + T2 / Math.sqrt(3), 3);
    expect(m.people.find((p) => p.id === 's')!.totalCi).toEqual({ lo: 1000, hi: 1000 });
    const role = m.roles[0]!;
    expect(role.sourceIncomeCi).toEqual(a.totalCi);
    // the role 1000 against 1010…1012: difference −10, −11, −12 → CI −11 ± 2.48 — below zero, "poorer" reliably
    expect(role.verdict).toBe('poorer');
    expect(role.gapCi!.hi).toBeLessThan(0);
    expect(role.gapSure).toBe(true);
    const L = sp(motivationLines(m, dep, (id) => id).join('\n'));
    expect(L).toContain('a («Филиал»): доход 1 011 ₾ [95% ДИ 1 009–1 013 ₾] в месяц');
    expect(L).toContain('⚠ «Старший» беднее «Филиал»: 1 000 ₾ против 1 011 ₾ [95% ДИ 1 009–1 013 ₾] в месяц (−1 %). ');
    expect(L.split('Метод:')[0]!.includes('в пределах шума')).toBe(false);
    expect(m.method.some((t) => t.startsWith('ДИ дохода — 95 % t-интервал по повторам'))).toBe(true);
  });

  it('Б-271: разница в пределах шума — вердикт «не различимо»: без L041 и рычагов, сказано, что нужно больше повторов', () => {
    const net = withBonus(1.05); // 1010.5 against 1010…1012
    const dep = departmentsFromReps(net, [r(10), r(11), r(12)], W);
    const m = motivationFromDepartments(net, dep)!;
    const role = m.roles[0]!;
    expect(role.roleIncome!).toBeLessThan(role.sourceIncome!); // poorer by the mean
    expect(role.gapSure).toBe(false);
    expect(role.verdict).toBe('indistinct');
    expect(role.levers).toEqual([]);
    expect(motivationWarnings(m)).toEqual([]);
    const L = sp(motivationLines(m, dep, (id) => id).join('\n'));
    expect(L).toContain('«Старший» и «Филиал»: по доходу не различимы — 1 011 ₾ против 1 011 ₾ [95% ДИ 1 009–1 013 ₾] в месяц (0 % по среднему); разница в пределах шума повторов — «беднее» не доказано, нужно больше повторов. Ожидание у роли');
    expect(L.includes('беднее «Филиал»')).toBe(false);
    expect(m.method.some((t) => t.endsWith('в пределах шума — «не различимо»'))).toBe(true);
    // a difference beyond the noise (the same model, bonus 0) — the previous "poorer" with L041
    const sure = motivationFromDepartments(NET, departmentsFromReps(NET, [r(10), r(11), r(12)], W))!;
    expect(sure.roles[0]!.verdict).toBe('poorer');
    expect(motivationWarnings(sure).map((w) => w.code)).toEqual(['L041_ROLE_POORER']);
    // one replication — the difference cannot be checked (gapSure null): the verdict is by the mean, as before
    const one = motivationFromDepartments(net, departmentsFromReps(net, [r(11)], W))!;
    expect([one.roles[0]!.gapSure, one.roles[0]!.verdict]).toEqual([null, 'poorer']);
  });

  it('Б-292: «не беднее» по среднему, но в пределах шума — тоже «не различимо» («не беднее» не доказано); без L041 и рычагов', () => {
    const net = withBonus(1.15); // 1011.5 against 1010…1012: difference +1.5 / +0.5 / −0.5 — the CI covers 0
    const dep = departmentsFromReps(net, [r(10), r(11), r(12)], W);
    const m = motivationFromDepartments(net, dep)!;
    const role = m.roles[0]!;
    expect(role.roleIncome!).toBeGreaterThan(role.sourceIncome!); // not poorer by the mean
    expect(role.gapSure).toBe(false);
    expect(role.verdict).toBe('indistinct');
    expect(role.levers).toEqual([]);
    expect(motivationWarnings(m)).toEqual([]);
    const L = sp(motivationLines(m, dep, (id) => id).join('\n'));
    expect(L).toContain('«Старший» и «Филиал»: по доходу не различимы — 1 012 ₾ против 1 011 ₾ [95% ДИ 1 009–1 013 ₾] в месяц (0 % по среднему); разница в пределах шума повторов — «не беднее» не доказано, нужно больше повторов. Ожидание у роли');
    expect(L.includes('не беднее «Филиал»')).toBe(false);
    expect(L.includes('вывод ненадёжен')).toBe(false);
    // a positive difference beyond the noise (bonus 2 %: 1020 against 1010…1012) — "not poorer", as before
    const up = motivationFromDepartments(withBonus(2), departmentsFromReps(withBonus(2), [r(10), r(11), r(12)], W))!;
    expect([up.roles[0]!.gapSure, up.roles[0]!.verdict]).toEqual([true, 'ok']);
    // incomes are equal in EVERY replication (the CI of the difference has zero width at zero) — not noise: "not poorer"
    const eq = withBonus(0); // no sales in any replication: 1000 against 1000, 1000, 1000
    const flat = motivationFromDepartments(eq, departmentsFromReps(eq, [r(0), r(0), r(0)], W))!;
    expect(flat.roles[0]!.gapCi).toEqual({ lo: 0, hi: 0 });
    expect(flat.roles[0]!.verdict).toBe('ok');
    // one replication — the difference cannot be checked (gapSure null): the verdict is by the mean, as before
    const one = motivationFromDepartments(net, departmentsFromReps(net, [r(11)], W))!;
    expect([one.roles[0]!.gapSure, one.roles[0]!.verdict]).toEqual([null, 'ok']);
  });

  it('людей роли нет — доход роли по формуле, одинаковый в каждом повторе; разница проверена против ряда источника', () => {
    const net: SandboxNet = { ...NET, resources: NET.resources!.filter((p) => p.id !== 's') };
    const dep = departmentsFromReps(net, [r(10), r(11), r(12)], W);
    const role = motivationFromDepartments(net, dep)!.roles[0]!;
    expect(role.roleFromFormula).toBe(true);
    expect(role.roleIncomeCi).toEqual({ lo: 1000, hi: 1000 });
    expect(role.gapSure).toBe(true);
  });

  it('один повтор или раздел, собранный руками, — ДИ нет (null), строки без ДИ', () => {
    const dep = departmentsFromReps(NET, [r(10)], W);
    const m = motivationFromDepartments(NET, dep)!;
    expect(m.people.every((p) => p.totalCi === null)).toBe(true);
    expect([m.roles[0]!.roleIncomeCi, m.roles[0]!.sourceIncomeCi, m.roles[0]!.gapCi, m.roles[0]!.gapSure]).toEqual([null, null, null, null]);
    const hand = { ...dep };
    expect(departmentsSeries(hand)).toBeUndefined();
    expect(motivationFromDepartments(NET, { ...departmentsFromReps(NET, [r(10), r(12)], W) })!.people.every((p) => p.totalCi === null)).toBe(true);
  });

  it('Б-283: доход неотрицателен — низ ДИ дохода человека, роли и источника обрезан нулём; ДИ разницы — нет', () => {
    // the branch: no salary, only piece rate — 0 and 10 sales → 5 ± t·5, the lower bound would go to −58.5
    const net: SandboxNet = {
      ...NET,
      departments: [
        { id: 'branch', title: 'Филиал', drawnFrom: 'senior', income: { base: 0, piece: [{ step: 'SELL', perItem: 1 }] } },
        { id: 'senior', title: 'Старший', drawnFrom: 'branch', income: { base: 1000, roleBonusPct: 0 } },
      ],
    };
    const dep = departmentsFromReps(net, [r(0), r(10)], W);
    const m = motivationFromDepartments(net, dep)!;
    const a = m.people.find((p) => p.id === 'a')!;
    expect(a.total).toBeCloseTo(5, 9);
    expect(a.totalCi!.lo).toBe(0);
    expect(a.totalCi!.hi).toBeCloseTo(5 + T1 * 5, 3);
    const branch = m.roles.find((x) => x.role === 'branch')!;
    const senior = m.roles.find((x) => x.role === 'senior')!;
    expect(branch.roleIncomeCi!.lo).toBe(0);
    expect(senior.sourceIncomeCi!.lo).toBe(0);
    // the difference "role − source" can be negative — its CI is not clipped
    expect(branch.gapCi!.lo).toBeLessThan(-1000);
    const L = sp(motivationLines(m, dep, (id) => id).join('\n'));
    expect(L).toContain('a («Филиал»): доход 5 ₾ [95% ДИ 0–69 ₾] в месяц');
    expect(/ДИ [-−]/.test(L)).toBe(false);
    // the motivation number format is by absolute value, as in "Departments" (assembled by hand: a negative ≥ 100 — without a fraction)
    const hand = { ...m, roles: m.roles.map((x) => ({ ...x, entryLossPerWeek: -123.45 })) };
    expect(sp(motivationLines(hand, dep, (id) => id).join('\n'))).toContain('-123 заявко-ч ожидания на входе в неделю');
  });
});

describe('Б-283: низ ДИ неотрицательных величин «Отделов» обрезан нулём (JSON и текст); num — по модулю', () => {
  const NETP: SandboxNet = {
    ...CHAIN,
    resources: [{ id: 'ann', skills: { S1: 1 }, department: 'a' }],
    costs: { ...CHAIN.costs!, waitPerHour: { '*': 10 } },
  };
  const res = (u: number) => [{ id: 'ann', utilization: u, served: 0, switches: 0, availableShare: 1, servedByStation: [] }];
  /** a replication with two handoffs a → b (waits 2 and 3) and an empty replication */
  const busy = (): RunResult => rep([
    { id: 1, node: 'S1', arrival: 0, start: 0, end: 1 }, { id: 1, node: 'S2', arrival: 1, start: 3, end: 4 },
    { id: 2, node: 'S1', arrival: 10, start: 10, end: 11 }, { id: 2, node: 'S2', arrival: 11, start: 14, end: 15 },
  ], { resources: res(0.2) });
  const idle = (): RunResult => rep([], { resources: res(0) });

  it('передач, потерь, денег в неделю и загрузки — низ 0; верх прежний (t-интервал)', () => {
    const x = departmentsFromReps(NETP, [busy(), idle()], W100);
    const h = x.handoffs.find((y) => y.from === 'a' && y.to === 'b')!;
    expect(h.perUnit).toBeCloseTo(0.01, 12);
    expect(h.perUnitCi).toEqual({ lo: 0, hi: expect.closeTo(0.01 + T1 * 0.01, 6) });
    expect(h.lossPerUnitCi!.lo).toBe(0);
    expect(h.lossPerUnitCi!.hi).toBeCloseTo(0.025 + T1 * 0.025, 6);
    expect(h.money!.perWeekCi!.lo).toBe(0);
    expect(h.money!.perWeekCi!.hi).toBeCloseTo((0.25 + T1 * 0.25) * 168, 6);
    const ann = x.people.find((p) => p.id === 'ann')!;
    expect(ann.utilizationCi).toEqual({ lo: 0, hi: expect.closeTo(0.1 + T1 * 0.1, 6) });
    const L = departmentsLines(NETP, x).map(sp);
    const line = L.find((l) => l.includes('«Приём» → «Склад»'))!;
    expect(line).toContain('потери 4,2 заявко-ч ожидания в неделю [95% ДИ 0–57,6]');
    expect(line).toContain('в деньгах ≈ 42 ₾ в неделю [95% ДИ 0–576]');
    expect(L.some((l) => /ДИ [-−]/.test(l))).toBe(false);
  });

  it('num по модулю: отрицательное ≥ 100 — без дроби, как положительное (ДИ, собранный руками)', () => {
    const x = departmentsFromReps(NETP, [busy(), busy()], W100);
    const hand = { ...x, handoffs: x.handoffs.map((h) => ({ ...h, lossPerUnitCi: { lo: -123.45 / 168, hi: 0.5 } })) };
    const line = sp(departmentsLines(NETP, hand).find((l) => l.includes('«Приём» → «Склад»'))!);
    expect(line).toContain('[95% ДИ -123–84]');
  });
});

describe('модель «как в прокате» (обезличена): всё вместе на живом прогоне', () => {
  it('ДИ, деньги стыка, незаконченные к концу окна, исполнитель из журнала, ДИ дохода; имён нет', async () => {
    const { opsReport } = await import('../cli/ops-more.js');
    const { exportSandbox } = await import('./sandbox.js');
    const { RENTAL_LIKE } = await import('./motivation-rental.fixture.js');
    const doc = await opsReport(exportSandbox(RENTAL_LIKE), 'geo.json', { net: 'n.json', out: '-', full: false, seed: 5, replications: 5, warmup: 100, horizon: 2000 });
    const d = doc.result!.departments!;
    const senior = d.departments.find((x) => x.id === 'senior')!;
    expect(senior.timePerPassCi!.lo).toBeLessThan(senior.timePerPass);
    expect(senior.timePerPassCi!.hi).toBeGreaterThan(senior.timePerPass);
    expect(senior.openAtEnd!).toBeGreaterThan(0);
    const into = d.handoffs.find((h) => h.from === 'branch' && h.to === 'senior')!;
    expect(into.top).toBe(true);
    expect(into.aheadOfNext).toBe(true); // the wait at the senior is the main handoff beyond the noise
    expect(into.money!.perWeek!).toBeCloseTo(into.entryWait * into.perWeek! * 2, 6); // one price "*" = 2
    expect(d.people.every((p) => p.timeBasis === 'log')).toBe(true);
    const r = doc.result!.motivation!.roles[0]!;
    expect(r.gapSure).toBe(true);
    expect(r.sourceIncomeCi!.lo).toBeLessThan(r.sourceIncome!);
    const lines = doc.result!.sections.filter((s) => s.title === 'Отделы и передачи между ними' || s.title === 'Мотивация ролей').flatMap((s) => s.lines).join('\n');
    expect(lines).toContain('[95% ДИ');
    expect(lines).toContain('к концу окна ещё не закончено');
    for (const n of ['Менеджер', 'Старший Г']) expect(JSON.stringify(doc).includes(n), n).toBe(false);
  }, 120_000);
});

describe('Б-270: симптом мотивации засчитывается только сверх шума повторов', () => {
  const net = (presence: number, income = true): SandboxNet => ({
    source: { lambda: 0.5, cv: 1, route: 'SELL' },
    departments: [
      { id: 'branch', title: 'Филиал', ...(income ? { income: { base: 1000 } } : {}) },
      { id: 'senior', title: 'Старший', ...(income ? { drawnFrom: 'branch', requires: { presence }, income: { base: 900 } } : {}) },
    ],
    stations: [
      { id: 'SELL', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'branch', out: [{ to: 'DEP', prob: 1 }] },
      { id: 'DEP', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'senior', out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [{ id: 'a', skills: { SELL: 1 }, department: 'branch' }, { id: 's', skills: { DEP: 1 }, department: 'senior' }],
    costs: { unitsPerWeek: 168, currency: '₾' },
  });
  /** a replication: the wait at the branch wb, at the senior ws (one job, one departure); the senior's presence av */
  const r = (wb: number, ws: number, av: number): RunResult => rep([
    { id: 1, node: 'SELL', arrival: 0, start: wb, end: wb + 1 },
    { id: 1, node: 'DEP', arrival: wb + 1, start: wb + 1 + ws, end: wb + 2 + ws },
  ], {
    resources: [
      { id: 'a', utilization: 0.5, served: 1, switches: 0, availableShare: 1, servedByStation: [{ station: 'SELL', served: 1 }] },
      { id: 's', utilization: 0.5, served: 1, switches: 0, availableShare: av, servedByStation: [{ station: 'DEP', served: 1 }] },
    ],
  });
  const roleOf = (n: SandboxNet, reps: RunResult[]) => motivationFromDepartments(n, departmentsFromReps(n, reps, W100))!.roles.find((x) => x.role === 'senior')!;

  it('ожидание и присутствие сверх шума — оба симптома, поля «в пределах шума» нет', () => {
    const x = roleOf(net(1), [r(0.1, 3, 0.3), r(0.1, 3.2, 0.31), r(0.1, 3.1, 0.29)]);
    expect(x.symptoms).toEqual(['lowPresence', 'longestWait']);
    expect('noisySymptoms' in x).toBe(false);
  });

  it('самое долгое ожидание по среднему, но парная разница со следующим накрывает 0 — не засчитано, названо', () => {
    // the senior 3, 0, 3.3 against the branch 1, 1, 1: mean 2.1 > 1, difference 2, −1, 2.3 — within the noise
    const n = net(1);
    const reps = [r(1, 3, 0.3), r(1, 0, 0.3), r(1, 3.3, 0.3)];
    const x = roleOf(n, reps);
    expect(x.waitPerPass).toBeGreaterThan(1);
    expect(x.symptoms).toEqual(['lowPresence']);
    expect(x.noisySymptoms).toEqual(['longestWait']);
    const m = motivationFromDepartments(n, departmentsFromReps(n, reps, W100))!;
    const L = sp(motivationLines(m, departmentsFromReps(n, reps, W100), (id) => id).join('\n'));
    expect(L).toContain('; симптомы: присутствие роли ниже нужного; в пределах шума повторов (не засчитано): у роли самое долгое ожидание среди отделов');
    expect(m.method.some((t) => t.includes('симптом засчитан только сверх шума повторов'))).toBe(true);
    // a difference in one direction and stable (3 − 1 every time) — counted
    expect(roleOf(n, [r(1, 3, 0.3), r(1, 3, 0.3), r(1, 3, 0.3)]).symptoms).toEqual(['lowPresence', 'longestWait']);
    // the only department with waiting (the branch has 0) — a comparison with zero
    expect(roleOf(n, [r(0, 3, 0.3), r(0, 0, 0.3), r(0, 3.3, 0.3)]).noisySymptoms).toEqual(['longestWait']);
    // a tie in every replication (2 and 2) — difference 0, not "beyond the noise"
    expect(roleOf(n, [r(2, 2, 0.3), r(2, 2, 0.3), r(2, 2, 0.3)]).noisySymptoms).toEqual(['longestWait']);
  });

  it('сравнение — со СЛЕДУЮЩИМ по длине ожидания отделом, а не с любым; другого отдела нет — с нулём', () => {
    // a third department without steps (wait 0): against it the senior 3, 2.6, 3 — beyond the noise, while against the branch 1, 2.7, 1 — not
    const three: SandboxNet = { ...net(1), departments: [...net(1).departments!, { id: 'hq', title: 'Офис' }] };
    const x = roleOf(three, [r(1, 3, 0.3), r(2.7, 2.6, 0.3), r(1, 3, 0.3)]);
    expect(x.noisySymptoms).toEqual(['longestWait']);
    // one department (the sale step has no department): 3, 0, 3.3 against zero — within the noise
    const solo: SandboxNet = {
      ...net(1),
      departments: [{ id: 'senior', title: 'Старший', requires: { presence: 1 }, income: { base: 900 } }],
      stations: net(1).stations.map((s) => (s.id === 'SELL' ? { ...s, department: undefined } : s)),
      resources: [{ id: 'a', skills: { SELL: 1 } }, { id: 's', skills: { DEP: 1 }, department: 'senior' }],
    };
    const y = roleOf(solo, [r(1, 3, 0.3), r(1, 0, 0.3), r(1, 3.3, 0.3)]);
    expect([y.symptoms, y.noisySymptoms]).toEqual([['lowPresence'], ['longestWait']]);
    expect(roleOf(solo, [r(1, 3, 0.3), r(1, 3.1, 0.3), r(1, 3.2, 0.3)]).symptoms).toEqual(['lowPresence', 'longestWait']);
  });

  it('присутствие ниже порога по среднему, но верх ДИ выше — не засчитано', () => {
    // requirement 0.5: presence 0.1, 0.9, 0.35 → mean 0.45, the CI covers 0.5
    const x = roleOf(net(0.5), [r(0.1, 3, 0.1), r(0.1, 3.2, 0.9), r(0.1, 3.1, 0.35)]);
    expect(x.presence).toBeCloseTo(0.45, 12);
    expect(x.symptoms).toEqual(['longestWait']);
    expect(x.noisySymptoms).toEqual(['lowPresence']);
    // constant presence (shifts are the same in all replications) — the CI is zero, counted as by the mean
    expect(roleOf(net(0.5), [r(0.1, 3, 0.45), r(0.1, 3.2, 0.45), r(0.1, 3.1, 0.45)]).symptoms).toEqual(['lowPresence', 'longestWait']);
  });

  it('гипотеза без дохода: симптом в пределах шума не в счёт — двух симптомов нет, гипотезы нет', () => {
    const n = net(1, false);
    // presence 0.3 (below 50 %) beyond the noise, waiting — within the noise: one symptom of the two required
    expect(motivationFromDepartments(n, departmentsFromReps(n, [r(1, 3, 0.3), r(1, 0, 0.31), r(1, 3.3, 0.29)], W100))).toBeNull();
    // waiting is stably longer — two symptoms, the hypothesis exists
    const ok = motivationFromDepartments(n, departmentsFromReps(n, [r(1, 3, 0.3), r(1, 3.1, 0.31), r(1, 3.2, 0.29)], W100))!;
    expect(ok.roles.map((x) => [x.role, x.verdict, x.symptoms])).toEqual([['senior', 'hypothesis', ['lowPresence', 'longestWait']]]);
  });

  it('один повтор — шум не проверить: симптом по среднему, как было', () => {
    const x = roleOf(net(0.5), [r(1, 0.5, 0.45)]);
    expect(x.symptoms).toEqual(['lowPresence']);
    expect('noisySymptoms' in x).toBe(false);
    const y = roleOf(net(0.5), [r(1, 3, 0.45)]);
    expect(y.symptoms).toEqual(['lowPresence', 'longestWait']);
  });
});
