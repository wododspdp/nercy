/**
 * End-to-end check of the private reference case: the motivation hypothesis without income stayed silent — the senior's wait per pass was
 * 0.003 h (a small share of jobs goes to them), while handoffs to them waited 4.48 h at the entry. The "longest wait" symptom
 * now also uses the wait at the department entry (one measure for all departments: an arrival or a handoff from another department);
 * a set role without a hypothesis gives "checked — no hypothesis", not silence.
 * The input is a visit log in the engine format (`eventLog`), as in departments-ci.test.ts.
 */
import { describe, it, expect } from 'vitest';
import type { RunResult } from '@ops/core';
import { departmentsFromReps, departmentsSeries } from './departments.js';
import { motivationFromDepartments, motivationLines } from './motivation.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const W = { warmup: 0, horizon: 1000 };
const SEP = new RegExp('[' + String.fromCharCode(0xa0, 0x202f) + ']', 'g');
const sp = (t: string): string => t.replace(SEP, ' ');

const net = (explicit: boolean): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, route: 'SELL' },
  departments: [
    { id: 'branch', title: 'Филиал' },
    { id: 'senior', title: 'Старший', ...(explicit ? { drawnFrom: 'branch', requires: { presence: 0.5 } } : {}) },
  ],
  stations: [
    { id: 'SELL', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'branch', out: [{ to: 'DEP', prob: 0.1 }, { to: SANDBOX_SINK, prob: 0.9 }] },
    { id: 'DEP', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'senior', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'a', skills: { SELL: 1 }, department: 'branch' }, { id: 's', skills: { DEP: 1 }, department: 'senior' }],
  costs: { unitsPerWeek: 168 },
});

/** a replication: 10 jobs at the branch (wait wb), one of them goes to the senior (entry wait ws); the senior's presence is av */
const rep = (wb: number, ws: number, av: number): RunResult => {
  const log: Array<{ id: number; node: string; arrival: number; start: number; end: number }> = [];
  for (let i = 0; i < 10; i++) {
    const t0 = i * 20;
    log.push({ id: i, node: 'SELL', arrival: t0, start: t0 + wb, end: t0 + wb + 1 });
    if (i === 0) log.push({ id: i, node: 'DEP', arrival: t0 + wb + 1, start: t0 + wb + 1 + ws, end: t0 + wb + 2 + ws });
  }
  return {
    departures: 10, leadMean: wb + 1 + (ws + 1) / 10, eventLog: log,
    resources: [
      { id: 'a', utilization: 0.5, served: 10, switches: 0, availableShare: 1, servedByStation: [{ station: 'SELL', served: 10 }] },
      { id: 's', utilization: 0.1, served: 1, switches: 0, availableShare: av, servedByStation: [{ station: 'DEP', served: 1 }] },
    ],
  } as unknown as RunResult;
};
const STEADY = (av: number): RunResult[] => [rep(1, 5, av), rep(1, 5.2, av), rep(1, 4.9, av)];

describe('W4b М3: мотивация без дохода — ожидание на входе передачи и «проверено — гипотезы нет»', () => {
  it('ряды «Отделов»: ожидание на входе — приход у филиала, передача у старшего; на проход у старшего мало', () => {
    const dep = departmentsFromReps(net(true), STEADY(0.3), W);
    const s = departmentsSeries(dep)!;
    expect(s.entryMean.get('branch')).toBeCloseTo(1, 12);
    expect(s.entryMean.get('senior')).toBeCloseTo((5 + 5.2 + 4.9) / 3, 12);
    expect(s.entry.get('senior')).toEqual([5, 5.2, 4.9].map((x) => expect.closeTo(x, 12)));
    const senior = dep.departments.find((d) => d.id === 'senior')!;
    const branch = dep.departments.find((d) => d.id === 'branch')!;
    expect(senior.waitPerPass).toBeLessThan(branch.waitPerPass); // the symptom is not visible per pass
  });

  it('по входу передачи — второй симптом: гипотеза есть; в строке — ожидание на входе передачи в роль', () => {
    const n = net(true);
    const dep = departmentsFromReps(n, STEADY(0.3), W);
    const m = motivationFromDepartments(n, dep)!;
    const r = m.roles.find((x) => x.role === 'senior')!;
    expect([r.verdict, r.symptoms]).toEqual(['hypothesis', ['lowPresence', 'longestWait']]);
    expect(r.entryWait).toBeCloseTo((5 + 5.2 + 4.9) / 3, 12);
    const L = sp(motivationLines(m, dep, (id) => id).join('\n'));
    expect(L).toContain('ГИПОТЕЗА: «Старший»');
    expect(L).toContain(', на входе передачи в роль 5,03 ч;');
    expect(m.cleared).toBeUndefined();
  });

  it('один симптом у заданной роли — «проверено — гипотезы нет», с названным симптомом', () => {
    const n = net(true);
    const dep = departmentsFromReps(n, STEADY(1), W);
    const m = motivationFromDepartments(n, dep)!;
    expect(m.roles).toEqual([]);
    expect(m.cleared).toEqual([{ role: 'senior', title: 'Старший', symptoms: ['longestWait'], noisySymptoms: [] }]);
    const L = sp(motivationLines(m, dep, (id) => id).join('\n'));
    expect(L).toContain('«Старший»: проверено — гипотезы нет: симптомов 1 из 3 (у роли самое долгое ожидание среди отделов (на проход или на входе передачи в роль)); для гипотезы нужно ≥ 2');
  });

  it('ожидание на входе в пределах шума — не засчитано, названо; ничья с филиалом — не самое долгое сверх шума', () => {
    const n = net(true);
    const noisy = motivationFromDepartments(n, departmentsFromReps(n, [rep(1, 5, 1), rep(1, 0, 1), rep(1, 6, 1)], W))!;
    expect(noisy.cleared).toEqual([{ role: 'senior', title: 'Старший', symptoms: [], noisySymptoms: ['longestWait'] }]);
    expect(sp(motivationLines(noisy, departmentsFromReps(n, [rep(1, 5, 1), rep(1, 0, 1), rep(1, 6, 1)], W), (id) => id).join('\n')))
      .toContain('симптомов 0 из 3; в пределах шума повторов (не засчитано): у роли самое долгое ожидание');
    // a tie (2 and 2 at the entry in every replication): difference 0 — not beyond the noise
    const tie = motivationFromDepartments(n, departmentsFromReps(n, [rep(2, 2, 0.3), rep(2, 2, 0.3), rep(2, 2, 0.3)], W))!;
    expect(tie.cleared![0]!.noisySymptoms).toEqual(['longestWait']);
    // the senior waits less than the branch — not the longest at all
    const less = motivationFromDepartments(n, departmentsFromReps(n, [rep(3, 2, 1), rep(3, 2.1, 1), rep(3, 1.9, 1)], W))!;
    expect(less.cleared).toEqual([{ role: 'senior', title: 'Старший', symptoms: [], noisySymptoms: [] }]);
  });

  it('роли не заданы (нет requires/drawnFrom) и симптомов < 2 — как было: null', () => {
    const n = net(false);
    expect(motivationFromDepartments(n, departmentsFromReps(n, STEADY(1), W))).toBeNull();
  });

  it('с доходом — «проверено» не пишется (роль и так в разделе с вердиктом)', () => {
    const n: SandboxNet = { ...net(true), departments: net(true).departments!.map((d) => ({ ...d, income: { base: 1000 } })) };
    const m = motivationFromDepartments(n, departmentsFromReps(n, STEADY(1), W))!;
    expect(m.mode).toBe('income');
    expect(m.cleared).toBeUndefined();
    expect(m.roles.map((r) => r.symptoms)).toEqual([['longestWait']]);
  });
});

/** an arbitrary log (engine format): ev — [job, node, arrival, start, end] */
type Ev = [number, string, number, number, number];
const logRep = (ev: Ev[], av = 1): RunResult => ({
  departures: 10, leadMean: 3,
  eventLog: ev.map(([id, node, arrival, start, end]) => ({ id, node, arrival, start, end })),
  resources: [
    { id: 'a', utilization: 0.5, served: 10, switches: 0, availableShare: 1, servedByStation: [{ station: 'SELL', served: 10 }] },
    { id: 's', utilization: 0.1, served: 1, switches: 0, availableShare: av, servedByStation: [{ station: 'DEP', served: 1 }] },
  ],
}) as unknown as RunResult;
/** 10 arrivals at the branch with wait 1 (jobs 0–9, step 20) */
const sells = (wb = 1): Ev[] => Array.from({ length: 10 }, (_, i): Ev => [i, 'SELL', i * 20, i * 20 + wb, i * 20 + wb + 1]);
const THREE: SandboxNet = {
  ...net(true),
  departments: [...net(true).departments!, { id: 'svc', title: 'Сервис' }],
  stations: [...net(true).stations, { id: 'SVC', serviceMean: 1, serviceCv: 1, servers: 1, department: 'svc', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};

describe('W4b М3: мера «ожидание на входе» — края', () => {
  it('вход без законченного предшественника (заявка пришла к старшему раньше конца продажи) — тоже вход', () => {
    const ev: Ev[] = [...sells().slice(1), [0, 'SELL', 0, 1, 10], [0, 'DEP', 5, 8, 9]];
    const s = departmentsSeries(departmentsFromReps(net(true), [logRep(ev)], W))!;
    expect(s.entryMean.get('senior')).toBeCloseTo(3, 12);
  });

  it('повторный визит в тот же отдел — не вход', () => {
    const ev: Ev[] = [...sells(), [0, 'SELL', 2.5, 12.5, 13.5]];
    const s = departmentsSeries(departmentsFromReps(net(true), [logRep(ev)], W))!;
    expect(s.entryMean.get('branch')).toBeCloseTo(1, 12);
  });

  it('в каком-то повторе входов в роль нет — шум не проверить, симптом по среднему (как Б-270 при нехватке рядов)', () => {
    const n = net(true);
    const withDep = (ws: number): Ev[] => [...sells(), [0, 'DEP', 2, 2 + ws, 3 + ws]];
    const dep = departmentsFromReps(n, [logRep(withDep(5)), logRep(sells()), logRep(withDep(5.1))], W);
    expect(departmentsSeries(dep)!.entry.get('senior')![1]).toBeNaN();
    expect(motivationFromDepartments(n, dep)!.cleared).toEqual([{ role: 'senior', title: 'Старший', symptoms: ['longestWait'], noisySymptoms: [] }]);
    // a replication without entries is not silently discarded: on the two remaining ones (4 and −1) it would be "within the noise"
    const dep2 = departmentsFromReps(n, [logRep(withDep(5)), logRep(sells()), logRep(withDep(0))], W);
    expect(motivationFromDepartments(n, dep2)!.cleared![0]!.symptoms).toEqual(['longestWait']);
  });

  it('сравнение — со СЛЕДУЮЩИМ по длине ожидания на входе отделом; входов у отдела нет — он не в сравнении', () => {
    // service is almost like the senior (within the noise), the branch is far below: against the next one (service) — not beyond the noise
    const ev = (ws: number, wv: number): Ev[] => [...sells(), [0, 'DEP', 2, 2 + ws, 3 + ws], [1, 'SVC', 22, 22 + wv, 23 + wv]];
    const m = motivationFromDepartments(THREE, departmentsFromReps(THREE, [logRep(ev(5, 4.9)), logRep(ev(5.2, 5.3)), logRep(ev(4.9, 4.8))], W))!;
    expect(m.cleared!.find((c) => c.role === 'senior')!.noisySymptoms).toEqual(['longestWait']);
    // service has no entries (a step without visits): the measure is null, not 0
    expect(departmentsSeries(departmentsFromReps(THREE, [logRep(sells())], W))!.entryMean.get('svc')).toBeNull();
    // a sale without a department: the branch has no entries — nobody to compare the senior with, a comparison with zero
    const SOLO: SandboxNet = { ...net(true), stations: net(true).stations.map((x) => (x.id === 'SELL' ? { ...x, department: undefined } : x)) };
    const dep = (ws: number[]): ReturnType<typeof departmentsFromReps> => departmentsFromReps(SOLO, ws.map((w) => logRep([...sells(), [0, 'DEP', 2, 2 + w, 3 + w]])), W);
    expect(motivationFromDepartments(SOLO, dep([5, 5.2, 4.9]))!.cleared![0]!.symptoms).toEqual(['longestWait']);
    expect(motivationFromDepartments(SOLO, dep([5, 0, 6]))!.cleared![0]!.noisySymptoms).toEqual(['longestWait']);
  });

  it('ожидания на входе нет ни у кого (0) — симптома нет вовсе (и в пределах шума — тоже)', () => {
    const n = net(true);
    const ev: Ev[] = [...sells(0), [0, 'DEP', 1, 1, 2]];
    const m = motivationFromDepartments(n, departmentsFromReps(n, [logRep(ev), logRep(ev), logRep(ev)], W))!;
    expect(m.cleared).toEqual([{ role: 'senior', title: 'Старший', symptoms: [], noisySymptoms: [] }]);
  });
});
