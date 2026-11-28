/**
 * Departments — locks on the numbers of the section (the answer is computed by hand), on "without departments — bit for bit" and on warnings.
 */
import { describe, it, expect } from 'vitest';
import type { RunResult } from '@ops/core';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { departmentsFromReps, departmentProblems, departmentsLines, hasDepartments, setStationDepartment } from './departments.js';
import { useSandboxStore } from '../sandbox-store.js';
import { DepartmentFieldView } from '../components/SandboxPanel.js';
import { exportSandbox, importSandbox, hashableNet, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { lintPackage } from '../contract/lint.js';
import { migrate } from '../contract/migrate.js';
import { opsReport, opsExplain } from '../cli/ops-more.js';
import { opsRunScene, type OpsRunArgs } from '../cli/ops-run.js';

/** sales: S1, S3 (return); warehouse: S2. Anna (sales) can do S1, S2 (twice as fast), S3; Bob (warehouse) — S2. */
const NET: SandboxNet = {
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  departments: [{ id: 'sales', title: 'Продажи' }, { id: 'ops', title: 'Склад' }],
  stations: [
    { id: 'S1', label: 'Приём', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'sales', out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', label: 'Сборка', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'ops', out: [{ to: 'S3', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }] },
    { id: 'S3', label: 'Звонок клиенту', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'sales', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [
    { id: 'ann', label: 'Анна', skills: { S1: 1, S2: 2, S3: 1 }, department: 'sales' },
    { id: 'bob', label: 'Боб', skills: { S2: 1 }, department: 'ops' },
  ],
  costs: { unitsPerWeek: 168 },
};

/** a log by hand: job 1 — S1 [0;1;3], S2 [3;5;6]; job 2 — S1 [10;10;12], S2 [13;14;15], S3 [15;15;16] */
const REP = {
  departures: 2,
  leadMean: 6,
  eventLog: [
    { id: 1, node: 'S1', arrival: 0, start: 1, end: 3 },
    { id: 1, node: 'S2', arrival: 3, start: 5, end: 6 },
    { id: 2, node: 'S1', arrival: 10, start: 10, end: 12 },
    { id: 2, node: 'S2', arrival: 13, start: 14, end: 15 },
    { id: 2, node: 'S3', arrival: 15, start: 15, end: 16 },
  ],
  resources: [
    { id: 'ann', utilization: 0.5, served: 4, switches: 0, servedByStation: [{ station: 'S1', served: 2 }, { station: 'S2', served: 1 }, { station: 'S3', served: 1 }] },
    { id: 'bob', utilization: 0.2, served: 1, switches: 0, servedByStation: [{ station: 'S2', served: 1 }] },
  ],
} as unknown as RunResult;

describe('П10: отделы — числа раздела (ответ руками)', () => {
  const r = departmentsFromReps(NET, [REP, REP], { warmup: 0, horizon: 100 });

  it('время в отделе на проход, ожидание/работа и доля времени прохода', () => {
    const sales = r.departments.find((d) => d.id === 'sales')!;
    const ops = r.departments.find((d) => d.id === 'ops')!;
    // sales: (3 + 2 + 1) / 2 departed = 3; waiting (1 + 0 + 0) / 2 = 0.5; work 2.5; share 3 / 6
    expect(sales.timePerPass).toBeCloseTo(3, 12);
    expect(sales.waitPerPass).toBeCloseTo(0.5, 12);
    expect(sales.workPerPass).toBeCloseTo(2.5, 12);
    expect(sales.leadShare).toBeCloseTo(0.5, 12);
    // warehouse: (3 + 2) / 2 = 2.5; waiting 1.5; share 2.5 / 6
    expect(ops.timePerPass).toBeCloseTo(2.5, 12);
    expect(ops.waitPerPass).toBeCloseTo(1.5, 12);
    expect(ops.leadShare).toBeCloseTo(2.5 / 6, 12);
    // the handoff gap 13 − 12 = 1 over 12 hours of pass time — outside the steps
    expect(r.unaccountedShare).toBeCloseTo(1 / 12, 12);
    expect(sales.steps).toEqual(['S1', 'S3']);
    expect(sales.people).toEqual(['ann']);
    expect(sales.peopleLoad).toBeCloseTo(0.5, 12);
    expect(ops.peopleLoad).toBeCloseTo(0.2, 12);
    // all steps are in departments — there is no "without a department" row
    expect(r.departments.map((d) => d.id)).toEqual(['sales', 'ops']);
  });

  it('передачи: число в неделю, ожидание на входе, стык, потери и топ', () => {
    expect(r.handoffs.map((h) => `${h.from}>${h.to}`)).toEqual(['sales>ops', 'ops>sales']);
    const so = r.handoffs[0]!;
    expect(so.perUnit).toBeCloseTo(2 / 100, 12);
    expect(so.perWeek).toBeCloseTo(2 / 100 * 168, 12);
    expect(so.entryWait).toBeCloseTo(1.5, 12); // (2 + 1) / 2
    expect(so.gap).toBeCloseTo(0.5, 12); // (0 + 1) / 2
    expect(so.lossPerUnit).toBeCloseTo((1.5 + 0.5) * 0.02, 12);
    expect(so.top).toBe(true);
    const os = r.handoffs[1]!;
    expect(os.perUnit).toBeCloseTo(1 / 100, 12);
    expect(os.entryWait).toBe(0);
    expect(os.top).toBe(false); // no losses — not the top
  });

  it('работа человека в чужом отделе — доля его рабочего времени с поправкой на скорость', () => {
    const ann = r.people.find((p) => p.id === 'ann')!;
    // S1: 2 × 2 = 4; S3: 1 × 1 = 1; S2: 1 × 1 / 2 / 0.75 = 2/3 → foreign work 2/3 of 17/3
    expect(ann.foreignShare).toBeCloseTo(2 / 17, 12);
    expect(ann.bySteps.find((x) => x.step === 'S2')!.timeShare).toBeCloseTo(2 / 17, 12);
    const bob = r.people.find((p) => p.id === 'bob')!;
    expect(bob.foreignShare).toBe(0);
    expect(bob.utilization).toBeCloseTo(0.2, 12);
  });

  it('окно: визит, законченный до прогрева, не считается', () => {
    const w = departmentsFromReps(NET, [REP], { warmup: 4, horizon: 100 });
    // job 1 at S1 ended at 3 < 4 — not in the window; its S2 (end 6) is in the window, but the handoff is not counted (arrival 3 < 4)
    expect(w.departments.find((d) => d.id === 'sales')!.timePerPass).toBeCloseTo((2 + 1) / 2, 12);
    expect(w.handoffs.find((h) => h.from === 'sales')!.perUnit).toBeCloseTo(1 / 96, 12);
  });

  it('окно: визит, законченный после горизонта, не считается', () => {
    const w = departmentsFromReps(NET, [REP], { warmup: 0, horizon: 15.5 });
    // S3 of job 2 ended at 16 > 15.5 — neither sales time nor the warehouse → sales handoff
    expect(w.departments.find((d) => d.id === 'sales')!.timePerPass).toBeCloseTo((3 + 2) / 2, 12);
    expect(w.handoffs.map((h) => `${h.from}>${h.to}`)).toEqual(['sales>ops']);
  });

  it('переход внутри одного отдела — не передача', () => {
    const net: SandboxNet = { ...NET, stations: NET.stations.map((s) => (s.id === 'S3' ? { ...s, department: 'ops' } : s)) };
    const x = departmentsFromReps(net, [REP], { warmup: 0, horizon: 100 });
    expect(x.handoffs.map((h) => `${h.from}>${h.to}`)).toEqual(['sales>ops']);
  });

  it('параллельные визиты: предшественник — последний ЗАКОНЧЕННЫЙ до поступления', () => {
    const net: SandboxNet = { ...NET, stations: NET.stations.map((s) => (s.id === 'S3' ? { ...s, department: 'ops' } : s)) };
    // S1 (sales) runs 0…5, in parallel S2 (warehouse) 0…2; S3 (warehouse) arrives at 2 — after S2, not after S1
    const rep = { ...REP, eventLog: [
      { id: 7, node: 'S1', arrival: 0, start: 0, end: 5 },
      { id: 7, node: 'S2', arrival: 0, start: 0, end: 2 },
      { id: 7, node: 'S3', arrival: 2, start: 3, end: 4 },
    ] } as unknown as RunResult;
    const x = departmentsFromReps(net, [rep], { warmup: 0, horizon: 100 });
    expect(x.handoffs).toEqual([]);
  });

  it('согласование — работа отдела согласующего; планёрка — отдела шага', () => {
    const net: SandboxNet = {
      ...NET,
      departments: [...NET.departments!, { id: 'mgmt', title: 'Руководство' }],
      stations: NET.stations.map((s) => (s.id === 'S1' ? { ...s, approval: { share: 0.5, by: 'boss', mean: 1 } } : s)),
      resources: [...NET.resources!, { id: 'boss', label: 'Шеф', skills: {}, department: 'mgmt' }],
    };
    const rep = { ...REP, departures: 1, leadMean: 10, eventLog: [
      { id: 3, node: 'S1', arrival: 0, start: 0, end: 1 },
      { id: 3, node: 'S1~согласование~0', arrival: 1, start: 4, end: 5 },
      { id: 3, node: 'S2~планёрка~0', arrival: 5, start: 6, end: 7 },
    ] } as unknown as RunResult;
    const x = departmentsFromReps(net, [rep], { warmup: 0, horizon: 100 });
    expect(x.departments.find((d) => d.id === 'mgmt')!.timePerPass).toBeCloseTo(4, 12);
    expect(x.departments.find((d) => d.id === 'ops')!.timePerPass).toBeCloseTo(2, 12);
    expect(x.handoffs.map((h) => `${h.from}>${h.to}:${h.entryWait}`)).toEqual(['sales>mgmt:3', 'mgmt>ops:1']);
  });

  it('строки раздела: топ-стык помечен, неделя посчитана, имена — через who', () => {
    const L = departmentsLines(NET, r, (id) => (id === 'ann' ? 'Сотрудник 1' : 'Сотрудник 2'));
    expect(L[0]).toBe('Отдел «Продажи»: 3 ч на проход (ожидание 0,5 + работа 2,5) — 50% времени прохода; шагов 2, людей 1, загрузка людей 50%');
    expect(L.some((l) => l.startsWith('⚠ стык №1 по потерям — Передача «Продажи» → «Склад»: 3,4 в неделю; ожидание на входе 1,5 ч, на стыке ещё 0,5 ч'))).toBe(true);
    expect(L.some((l) => l.startsWith('Передача «Склад» → «Продажи»'))).toBe(true);
    expect(L.some((l) => l === 'Сотрудник 1 (отдел «Продажи»): загрузка 50%; 12% рабочего времени в чужих отделах: Сборка 12%')).toBe(true);
    expect(L.some((l) => l.includes('Анна'))).toBe(false);
  });
});

describe('П10: отделы — проверка модели (предупреждения по-русски)', () => {
  it('без отделов — ни одного предупреждения', () => {
    const { departments: _d, ...bare } = NET;
    const plain: SandboxNet = { ...bare, stations: bare.stations.map(({ department: _x, ...s }) => s), resources: bare.resources!.map(({ department: _x, ...p }) => p) };
    expect(departmentProblems(plain)).toEqual([]);
    expect(hasDepartments(plain)).toBe(false);
  });

  it('чужой отдел у шага, человек без отдела, пустой отдел, повтор id', () => {
    const net: SandboxNet = {
      ...NET,
      departments: [...NET.departments!, { id: 'hr', title: 'Кадры' }, { id: 'ops' }],
      stations: NET.stations.map((s) => (s.id === 'S3' ? { ...s, department: 'call' } : s)),
      resources: [NET.resources![0]!, { ...NET.resources![1]!, department: undefined }],
    };
    const t = departmentProblems(net).map((x) => `${x.path} ${x.text}`);
    expect(t).toEqual([
      '/model/departments/3/id отдел «ops» указан дважды',
      '/model/stations/2/department у шага «Звонок клиенту» отдел «call», которого нет в списке отделов',
      '/model/resources/1 у человека «Боб» не указан домашний отдел — его работу в чужих отделах не посчитать',
      '/model/departments/2 отдел «Кадры» пустой — в нём нет ни шагов, ни людей',
    ]);
  });

  it('шаг без отдела при заданном списке — предупреждение', () => {
    const net: SandboxNet = { ...NET, stations: NET.stations.map((s) => (s.id === 'S3' ? { ...s, department: undefined } : s)) };
    expect(departmentProblems(net).map((x) => x.text)).toEqual(['шаги без отдела: «Звонок клиенту» — их время попадёт в «без отдела»']);
  });

  it('линтер пакета: L026_DEPARTMENT — предупреждение (не ошибка), пакет проходит схему', () => {
    const net: SandboxNet = { ...NET, stations: NET.stations.map((s) => (s.id === 'S3' ? { ...s, department: 'call' } : s)) };
    const pkg = migrate({ kind: 'ops-architect/sandbox-net', version: 1, net, positions: {} }, { packageId: 'p', createdAt: '1970-01-01T00:00:00Z' });
    const rep = lintPackage(pkg);
    expect(rep.issues.filter((i) => i.code === 'L000_SHAPE')).toEqual([]);
    const dep = rep.issues.filter((i) => i.code === 'L026_DEPARTMENT');
    expect(dep.map((i) => [i.level, i.path])).toEqual([['warn', '/model/stations/2/department']]);
  });
});

describe('П10: отделы — не физика, круг через файл', () => {
  it('импорт своего экспорта сохраняет отделы; хэш физики от разметки не меняется', () => {
    const back = importSandbox(exportSandbox(NET)).net;
    expect(back.departments).toEqual(NET.departments);
    expect(back.stations.map((s) => s.department)).toEqual(['sales', 'ops', 'sales']);
    expect(back.resources!.map((r) => r.department)).toEqual(['sales', 'ops']);
    const { departments: _d, ...bare } = NET;
    const plain: SandboxNet = { ...bare, stations: bare.stations.map(({ department: _x, ...s }) => s), resources: bare.resources!.map(({ department: _x, ...p }) => p) };
    expect(JSON.stringify(hashableNet(NET))).toBe(JSON.stringify(hashableNet(plain)));
  });

  it('битый отдел у шага — громкий отказ импорта, битый список — отброшен и назван', () => {
    const bad = JSON.parse(exportSandbox(NET));
    bad.net.stations[0].department = 5;
    expect(() => importSandbox(JSON.stringify(bad))).toThrow(/отдел — непустая строка/);
    const bad2 = JSON.parse(exportSandbox(NET));
    bad2.net.departments = 'продажи';
    const imp = importSandbox(JSON.stringify(bad2));
    expect(imp.net.departments).toBeUndefined();
    expect(imp.warnings.some((w) => w.startsWith('net.departments'))).toBe(true);
  });
});

const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'n.json', out: '-', full: false, seed: 5, replications: 2, warmup: 50, horizon: 600 };
const plainOf = (n: SandboxNet): SandboxNet => {
  const { departments: _d, ...bare } = n;
  return { ...bare, stations: bare.stations.map(({ department: _x, ...s }) => s), resources: bare.resources!.map(({ department: _x, ...p }) => p) };
};

describe('П10: отделы в ops report / explain / run', () => {
  it('без отделов: ни поля, ни раздела; с отделами — прочие части отчёта бит-в-бит те же', async () => {
    const a = await opsReport(exportSandbox(plainOf(NET)), 'n.json', RUN);
    const b = await opsReport(exportSandbox(NET), 'n.json', RUN);
    expect(a.status).toBe('ok');
    expect('departments' in a.result!).toBe(false);
    expect(a.result!.sections.some((s) => s.title === 'Отделы и передачи между ними')).toBe(false);
    expect(a.result!.markdown.includes('Отделы и передачи')).toBe(false);
    // with departments: the same report + a section before the provenance section
    const sec = b.result!.sections.find((s) => s.title === 'Отделы и передачи между ними')!;
    expect(sec).toBeDefined();
    expect(b.result!.sections.filter((s) => s !== sec)).toEqual(a.result!.sections);
    const md = [`## ${sec.title}`, '', ...sec.lines.map((l) => `- ${l.replace(/[\\`*_[\]]/g, (c) => `\\${c}`)}`), ''].join('\n') + '\n';
    expect(b.result!.markdown.replace(md, '')).toBe(a.result!.markdown);
    expect(b.result!.labels).toEqual(a.result!.labels);
    expect(b.meta).toEqual(a.meta);
    // an anonymized report: no people's names in either the section or the JSON
    expect(JSON.stringify(b.result!.departments).includes('Анна')).toBe(false);
    expect(sec.lines.join('\n').includes('Анна')).toBe(false);
    // flow: everything that entered is handed sales → warehouse; ≈ λ × 168 per week (run noise — within 15%)
    const so = b.result!.departments!.handoffs.find((h) => h.from === 'sales' && h.to === 'ops')!;
    expect(Math.abs(so.perWeek! / (0.5 * 168) - 1)).toBeLessThan(0.15);
    const os = b.result!.departments!.handoffs.find((h) => h.from === 'ops' && h.to === 'sales')!;
    expect(Math.abs(os.perWeek! / (0.25 * 168) - 1)).toBeLessThan(0.2);
  }, 120_000);

  it('обезличенный отчёт: человек без подписи, чей id — имя, тоже под псевдонимом', async () => {
    const net: SandboxNet = { ...NET, resources: NET.resources!.map((r) => (r.id === 'ann' ? { id: 'Иван', skills: r.skills, department: 'sales' } : r)) };
    const doc = await opsReport(exportSandbox(net), 'n.json', RUN);
    const sec = doc.result!.sections.find((s) => s.title === 'Отделы и передачи между ними')!;
    expect(sec.lines.join('\n').includes('Иван')).toBe(false);
    expect(JSON.stringify(doc.result!.departments).includes('Иван')).toBe(false);
    expect(sec.lines.some((l) => l.startsWith('Сотрудник 1 (отдел «Продажи»)'))).toBe(true);
  }, 120_000);

  it('explain: поле departments только у модели с отделами; run — бит-в-бит', async () => {
    const a = await opsExplain(exportSandbox(plainOf(NET)), 'n.json', RUN, { levers: false });
    const b = await opsExplain(exportSandbox(NET), 'n.json', RUN, { levers: false });
    expect('departments' in a.result!).toBe(false);
    const { departments, ...rest } = b.result!;
    expect(rest).toEqual(a.result);
    expect(departments!.departments.map((d) => d.id)).toEqual(['sales', 'ops']);
    const ra = await opsRunScene(exportSandbox(plainOf(NET)), 'n.json', RUN, { lintGate: true });
    const rb = await opsRunScene(exportSandbox(NET), 'n.json', RUN, { lintGate: true });
    expect(JSON.stringify(rb.doc)).toBe(JSON.stringify(ra.doc));
  }, 120_000);
});

describe('П10: отдел шага с экрана', () => {
  it('назначить по названию, завести новый, снять; призрак — отказ', () => {
    const a = setStationDepartment(NET, 'S3', 'склад');
    expect(a.stations.find((s) => s.id === 'S3')!.department).toBe('ops');
    expect(a.departments).toEqual(NET.departments);
    const b = setStationDepartment(NET, 'S3', '  Колл-центр ');
    expect(b.departments!.at(-1)).toEqual({ id: 'dep-3', title: 'Колл-центр' });
    expect(b.stations.find((s) => s.id === 'S3')!.department).toBe('dep-3');
    const c = setStationDepartment(NET, 'S3', '');
    expect('department' in c.stations.find((s) => s.id === 'S3')!).toBe(false);
    expect(c.departments).toEqual(NET.departments);
    expect(() => setStationDepartment(NET, 'S9', 'x')).toThrow(/шага «S9» нет/);
  });

  it('стор: правка отдела не сбрасывает прогон', () => {
    const fake = { marker: 1 } as unknown as NonNullable<ReturnType<typeof useSandboxStore.getState>['result']>;
    useSandboxStore.setState({ net: NET, result: fake });
    useSandboxStore.getState().setDepartment('S1', 'Склад');
    expect(useSandboxStore.getState().net.stations[0]!.department).toBe('ops');
    expect(useSandboxStore.getState().result).toBe(fake);
  });

  it('поле «Отдел»: показывает название отдела и подсказки заведённых', () => {
    const html = renderToStaticMarkup(React.createElement(DepartmentFieldView, { stationId: 'S1', departments: NET.departments!, current: 'sales', onCommit: () => {} }));
    expect(html).toContain('Отдел');
    expect(html).toContain('value="Продажи"');
    expect(html).toContain('<option value="Склад">');
  });

  it('Б-300: в СТОП-фазе поле «Отдел» — выпадающий список заведённых (без свободного ввода), выбран текущий', () => {
    const html = renderToStaticMarkup(React.createElement(DepartmentFieldView, { stationId: 'S1', departments: NET.departments!, current: 'ops', onCommit: () => {}, locked: true }));
    expect(html).toContain('<select');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('<datalist');
    expect(html).toContain('<option value="">без отдела</option>');
    expect(html).toContain('<option value="sales">Продажи</option>');
    expect(html).toContain('<option value="ops" selected="">Склад</option>');
  });

  it('Б-300: инспектор шага передаёт полю «Отдел» фазу диагноза (СТОП → список)', async () => {
    // an SSR render of the inspector sees only the initial state of the stores (zustand: the server snapshot) — we check the source
    const { readFileSync } = await import('node:fs');
    const strip = (x: string): string => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const src = strip(readFileSync(new URL('../components/SandboxPanel.tsx', import.meta.url), 'utf8'));
    const insp = src.slice(src.indexOf('export function Inspector('), src.indexOf('export function Inspector(') + 4000);
    expect(insp).toMatch(/const diagnosing = useStore\(\(s\) => s\.phase === 'diagnosing'\);/);
    expect(insp).toMatch(/<DepartmentFieldView(?:(?!\/>)[\s\S])*locked=\{diagnosing\}/);
  });
});

/**
 * Roads and hidden nodes without a department — default rules:
 *  • a road without a department — its time is "at the handoff" for the handoff and "outside the steps" in the total (as before);
 *  • `transits[].department` — travel time goes to the road's department if the path step → road → step is unambiguous; the handoff is the same;
 *  • approval — the approver's department (no home department — the step's department); a stand-up meeting and an agent — the step's department.
 */
describe('Б-178: дороги и скрытые узлы — чей отдел (замок правил)', () => {
  const ROAD: SandboxNet = {
    source: { lambda: 0.5, cv: 1, route: 'S1' },
    departments: [{ id: 'sales', title: 'Продажи' }, { id: 'ops', title: 'Склад' }, { id: 'logi', title: 'Доставка' }],
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, department: 'sales', out: [{ to: 'T', prob: 1 }] },
      { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, department: 'ops', out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    transits: [{ id: 'T', label: 'Курьер', meanTime: 3, cv: 0, out: [{ to: 'S2', prob: 1 }] }],
  };
  /** job 1: S1 [0;0;1], road 3, S2 [4;5;6] — pass time 6 */
  const rep = { departures: 1, leadMean: 6, resources: [], eventLog: [
    { id: 1, node: 'S1', arrival: 0, start: 0, end: 1 },
    { id: 1, node: 'S2', arrival: 4, start: 5, end: 6 },
  ] } as unknown as RunResult;
  const W = { warmup: 0, horizon: 100 };
  const withDept = (d: string): SandboxNet => ({ ...ROAD, transits: ROAD.transits!.map((t) => ({ ...t, department: d })) });
  const row = (x: ReturnType<typeof departmentsFromReps>, id: string) => x.departments.find((d) => d.id === id)!;

  it('дорога без отдела: время на стыке передачи и «вне шагов»; полей дороги в выходе нет', () => {
    const x = departmentsFromReps(ROAD, [rep], W);
    expect([row(x, 'sales').timePerPass, row(x, 'ops').timePerPass, row(x, 'logi').timePerPass]).toEqual([1, 2, 0]);
    expect(x.handoffs.map((h) => [h.from, h.to, h.entryWait, h.gap])).toEqual([['sales', 'ops', 1, 3]]);
    expect(x.unaccountedShare).toBeCloseTo(0.5, 12);
    expect(x.departments.some((d) => 'transits' in d || 'transitPerPass' in d)).toBe(false);
    expect(x.method.some((m) => m.startsWith('дорога с отделом'))).toBe(false);
    expect(departmentsLines(ROAD, x).some((l) => l.includes('в пути'))).toBe(false);
  });

  it('transits[].department: время в пути — в отдел дороги (свой или третий), передача и прочие отделы те же', () => {
    const base = departmentsFromReps(ROAD, [rep], W);
    for (const [d, other] of [['ops', 'logi'], ['logi', 'ops']] as const) {
      const x = departmentsFromReps(withDept(d), [rep], W);
      const own = row(x, d);
      expect([own.transitPerPass, own.transits], d).toEqual([3, ['T']]);
      expect(own.timePerPass, d).toBeCloseTo(row(base, d).timePerPass + 3, 12);
      expect(own.leadShare, d).toBeCloseTo(own.timePerPass / 6, 12);
      expect(row(x, other), d).toEqual(row(base, other));
      expect(row(x, 'sales'), d).toEqual(row(base, 'sales'));
      expect(x.handoffs, d).toEqual(base.handoffs);
      expect(x.unaccountedShare, d).toBeCloseTo(0, 12);
      expect(x.method.some((m) => m.startsWith('дорога с отделом')), d).toBe(true);
    }
    expect(departmentsLines(withDept('logi'), departmentsFromReps(withDept('logi'), [rep], W))[2]).toBe('Отдел «Доставка»: 3 ед. времени на проход (ожидание 0 + работа 0 + в пути 3) — 50% времени прохода; шагов 0, людей 0');
  });

  it('путь неоднозначен — время остаётся на стыке: прямое ребро шаг → шаг, две дороги, дорога не на этом пути', () => {
    const direct: SandboxNet = { ...withDept('logi'), stations: ROAD.stations.map((s) => (s.id === 'S1' ? { ...s, out: [{ to: 'T', prob: 0.5 }, { to: 'S2', prob: 0.5 }] } : s)) };
    const two: SandboxNet = { ...withDept('logi'), stations: ROAD.stations.map((s) => (s.id === 'S1' ? { ...s, out: [{ to: 'T', prob: 0.5 }, { to: 'T2', prob: 0.5 }] } : s)), transits: [...withDept('logi').transits!, { id: 'T2', meanTime: 3, cv: 0, out: [{ to: 'S2', prob: 1 }], department: 'logi' }] };
    const elsewhere: SandboxNet = { ...withDept('logi'), transits: [{ ...withDept('logi').transits![0]!, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    for (const [name, net] of [['прямое ребро', direct], ['две дороги', two], ['не на пути', elsewhere]] as const) {
      const x = departmentsFromReps(net, [rep], W);
      expect([row(x, 'logi').timePerPass, x.unaccountedShare], name).toEqual([0, 0.5]);
      expect(x.handoffs.map((h) => h.gap), name).toEqual([3]);
    }
  });

  it('согласование — отдел согласующего, без домашнего отдела — отдел шага; планёрка и агент — отдел шага', () => {
    const net = (home: string | undefined): SandboxNet => {
      const { transits: _t, ...bare } = ROAD;
      return {
        ...bare,
        stations: [
          { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, department: 'sales', approval: { share: 1, by: 'boss', mean: 1 }, out: [{ to: 'S2', prob: 1 }] },
          { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, department: 'ops', agent: { mode: 'replace' }, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        ],
        resources: [{ id: 'boss', skills: {}, ...(home !== undefined ? { department: home } : {}) }],
      };
    };
    const r2 = { departures: 1, leadMean: 10, resources: [], eventLog: [
      { id: 1, node: 'S1', arrival: 0, start: 0, end: 1 },
      { id: 1, node: 'S1~согласование~0', arrival: 1, start: 2, end: 4 },
      { id: 1, node: 'S2~планёрка~0', arrival: 4, start: 5, end: 6 },
      { id: 1, node: 'S2', arrival: 6, start: 6, end: 8 },
    ] } as unknown as RunResult;
    const a = departmentsFromReps(net('logi'), [r2], W);
    expect([row(a, 'sales').timePerPass, row(a, 'logi').timePerPass, row(a, 'ops').timePerPass]).toEqual([1, 3, 4]);
    const b = departmentsFromReps(net(undefined), [r2], W);
    expect([row(b, 'sales').timePerPass, row(b, 'logi').timePerPass, row(b, 'ops').timePerPass]).toEqual([4, 0, 4]);
  });

  it('отдел дороги — не физика: хэш и прогон те же; круг через файл; чужой отдел — L026, битый — отказ импорта', async () => {
    const back = importSandbox(exportSandbox(withDept('logi'))).net;
    expect(back.transits![0]!.department).toBe('logi');
    expect(JSON.stringify(hashableNet(withDept('logi')))).toBe(JSON.stringify(hashableNet(ROAD)));
    const A: OpsRunArgs = { net: 'n.json', out: '-', full: false, replications: 2, seed: 3, warmup: 50, horizon: 500 };
    const r0 = await opsRunScene(exportSandbox(ROAD), 'n.json', A);
    const r1 = await opsRunScene(exportSandbox(withDept('logi')), 'n.json', A);
    expect(r0.code).toBe(0);
    expect(JSON.stringify(r1.doc.result)).toBe(JSON.stringify(r0.doc.result));
    expect(departmentProblems(withDept('nope')).map((p) => p.path)).toContain('/model/transits/0/department');
    expect(departmentProblems(withDept('logi')).some((p) => p.path.startsWith('/model/transits'))).toBe(false);
    const bad = JSON.parse(exportSandbox(withDept('logi')));
    bad.net.transits[0].department = 7;
    expect(() => importSandbox(JSON.stringify(bad))).toThrow(/transits\[0\] \(T\): отдел — непустая строка/);
  });
});
