/**
 * Role motivation — locks for both modes (answer computed by hand), for "the run is unchanged" and for the anonymized rental-like model.
 */
import { describe, it, expect } from 'vitest';
import { motivationFromDepartments, motivationWarnings, motivationLines, incomeProblems, hasIncome } from './motivation.js';
import type { DepartmentsResult } from './departments.js';
import { exportSandbox, importSandbox, hashableNet, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { lintPackage } from '../contract/lint.js';
import { migrate } from '../contract/migrate.js';
import { opsReport, opsExplain } from '../cli/ops-more.js';
import { opsRunScene, type OpsRunArgs } from '../cli/ops-run.js';
import { RENTAL_LIKE, RENTAL_LIKE_NO_INCOME } from './motivation-rental.fixture.js';

/** ru-RU digit group separators (NBSP / narrow NBSP) → space */
const SEP = new RegExp('[' + String.fromCharCode(0xa0, 0x202f) + ']', 'g');
const sp = (t: string): string => t.replace(SEP, ' ');

/** window = exactly a month in hours: earned per window = earned per month */
const MONTH_H = 168 * 52 / 12;

const NET: SandboxNet = {
  source: { lambda: 0.5, cv: 1, route: 'SELL' },
  departments: [
    { id: 'branch', title: 'Филиал', income: { base: 1000, piece: [{ step: 'SELL', pctOfValue: 10, value: 100, share: 0.5 }] } },
    { id: 'senior', title: 'Старший', drawnFrom: 'branch', requires: { presence: 1, offSteps: ['SELL'] }, income: { base: 1000, roleBonusPct: 5 } },
  ],
  stations: [
    { id: 'SELL', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'branch', out: [{ to: 'DEP', prob: 1 }] },
    { id: 'DEP', label: 'Залог', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'senior', out: [{ to: 'RET', prob: 1 }] },
    { id: 'RET', label: 'Приёмка', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'branch', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [
    { id: 'a', label: 'Аня', skills: { SELL: 1, RET: 1 }, department: 'branch' },
    { id: 'b', label: 'Боря', skills: { SELL: 1, RET: 1 }, department: 'branch' },
    { id: 's', label: 'Сева', skills: { DEP: 1 }, department: 'senior' },
  ],
  costs: { unitsPerWeek: 168, currency: '₾', waitPerHour: { '*': 2 } },
};

const person = (id: string, home: string | null, availableShare: number, bySteps: Array<[string, number]>): DepartmentsResult['people'][number] => ({
  id, label: id, home, utilization: 0.5, availableShare, foreignShare: 0,
  bySteps: bySteps.map(([step, served]) => ({ step, department: null, served, timeShare: 0 })),
});

/** the "Departments" section by hand: the senior waits 3 h out of a 5 h pass, 0.1 jobs per hour enter with an entry wait of 3 h */
const DEP: DepartmentsResult = {
  departments: [
    { id: 'branch', title: 'Филиал', steps: ['SELL', 'RET'], people: ['a', 'b'], timePerPass: 1, waitPerPass: 0.2, workPerPass: 0.8, leadShare: 0.2, peopleLoad: 0.5 },
    { id: 'senior', title: 'Старший', steps: ['DEP'], people: ['s'], timePerPass: 4, waitPerPass: 3, workPerPass: 1, leadShare: 0.8, peopleLoad: 0.4 },
  ],
  handoffs: [
    { from: 'branch', to: 'senior', perUnit: 0.1, perWeek: 16.8, entryWait: 3, gap: 0, lossPerUnit: 0.3, top: true },
    { from: 'senior', to: 'branch', perUnit: 0.1, perWeek: 16.8, entryWait: 0.2, gap: 0, lossPerUnit: 0.02, top: true },
  ],
  people: [person('a', 'branch', 1, [['SELL', 30], ['RET', 20]]), person('b', 'branch', 1, [['SELL', 10], ['RET', 20]]), person('s', 'senior', 0.3, [['DEP', 40]])],
  unaccountedShare: 0, unitsPerWeek: 168, unitShort: 'ч', replications: 1, window: MONTH_H, method: [],
};

const withSenior = (patch: Partial<NonNullable<SandboxNet['departments']>[number]>, net: SandboxNet = NET): SandboxNet => ({
  ...net, departments: net.departments!.map((d) => (d.id === 'senior' ? { ...d, ...patch } : d)),
});

describe('Б-175: режим 1 — доход задан (ответ руками)', () => {
  const m = motivationFromDepartments(NET, DEP)!;
  const r = m.roles[0]!;

  it('доход людей за месяц: оклад × (1 + надбавка) + взято × value × pct × share', () => {
    expect(m.mode).toBe('income');
    const r9 = (x: number | null): number | null => (x === null ? null : Math.round(x * 1e9) / 1e9);
    expect(m.people.map((p) => [p.id, r9(p.fixed), r9(p.piece), r9(p.total), p.from])).toEqual([
      ['a', 1000, 150, 1150, 'role'], // 30 × 100 × 10 % × 0,5
      ['b', 1000, 50, 1050, 'role'],
      ['s', 1050, 0, 1050, 'role'],
    ]);
  });

  it('старший беднее филиала: разрыв, потерянные продажи, нужная надбавка', () => {
    expect(r.role).toBe('senior');
    expect(r.source).toBe('branch');
    expect(r.sourceInferred).toBe(false);
    expect(r.roleIncome).toBeCloseTo(1050, 9);
    expect(r.sourceIncome).toBeCloseTo(1100, 9);
    expect(r.gapShare).toBeCloseTo(-50 / 1100, 12);
    expect(r.lostSales).toBeCloseTo(100, 9); // mean of (150, 50)
    expect(r.bonusNeededPct).toBeCloseTo(10, 9); // 1000 × 1,10 = 1100
    expect(r.bonusNowPct).toBe(5);
    expect(r.verdict).toBe('poorer');
  });

  it('цена ожидания у роли: заявко-часы на входе, деньги, доля времени прохода; присутствие против требования', () => {
    expect(r.waitPerPass).toBe(3);
    expect(r.waitShare).toBeCloseTo(0.6, 12); // 3 / (4 / 0,8)
    expect(r.entryLossPerUnit).toBeCloseTo(0.3, 12); // only handoffs INTO the role
    expect(r.entryLossPerWeek).toBeCloseTo(50.4, 9);
    expect(r.waitMoneyPerWeek).toBeCloseTo(100.8, 9);
    expect(r.presence).toBeCloseTo(0.3, 12);
    expect(r.presenceRequired).toBe(1);
    expect(r.symptoms).toEqual(['lowPresence', 'longestWait']);
  });

  it('рычаги словами (с числами) и предупреждение L041', () => {
    expect(r.levers).toEqual([
      'доля «Старший» от продаж «Филиал»: процент со всех продаж на «Выдача» — роль выигрывает, когда продаёт отдел',
      'надбавка за роль не меньше потерянных продаж: ≥ 10 % оклада (сейчас 5 %); продажи, которых роль лишается, ≈ 100 ₾ в месяц',
      'часть «Выдача» за «Старший»: продажа остаётся у роли, присутствие — между ними',
    ]);
    const w = motivationWarnings(m);
    expect(w.map((x) => x.code)).toEqual(['L041_ROLE_POORER']);
    expect(sp(w[0]!.text)).toBe('роль «Старший» беднее роли-источника «Филиал»: 1 050 ₾ против 1 100 ₾ в месяц — роль не будут хотеть; ожидание у роли 3 ч на проход');
    const L = motivationLines(m, DEP, (id) => `Сотрудник ${id}`).map(sp);
    expect(L.some((l) => l.startsWith('⚠ «Старший» беднее «Филиал»: 1 050 ₾ против 1 100 ₾ в месяц (−5 %); теряет продажи ≈ 100 ₾ в месяц. Ожидание у роли 3 ч на проход (60 % времени прохода), на входе передачи в роль 3 ч; 50,4 заявко-ч ожидания на входе в неделю ≈ 101 ₾ в неделю; присутствие 30 % при нужном 100 %'))).toBe(true);
    expect(L.some((l) => l.includes('Аня'))).toBe(false);
  });

  it('надбавка ровно до уровня источника — не беднее; выше — тоже; рычагов и L041 нет', () => {
    for (const bonus of [10, 20]) {
      const x = motivationFromDepartments(withSenior({ income: { base: 1000, roleBonusPct: bonus } }), DEP)!;
      expect(x.roles[0]!.verdict, String(bonus)).toBe('ok');
      expect(x.roles[0]!.levers).toEqual([]);
      expect(motivationWarnings(x)).toEqual([]);
    }
    // a hair below — poorer
    expect(motivationFromDepartments(withSenior({ income: { base: 1000, roleBonusPct: 9.99 } }), DEP)!.roles[0]!.verdict).toBe('poorer');
  });

  it('perItem и share по умолчанию 1; свой доход человека перекрывает доход роли', () => {
    const net: SandboxNet = {
      ...NET,
      departments: NET.departments!.map((d) => (d.id === 'branch' ? { ...d, income: { base: 900, piece: [{ step: 'SELL', perItem: 2 }] } } : d)),
      resources: NET.resources!.map((p) => (p.id === 'b' ? { ...p, income: { base: 2000 } } : p)),
    };
    const x = motivationFromDepartments(net, DEP)!;
    expect(x.people.map((p) => [p.id, p.total, p.from])).toEqual([['a', 960, 'role'], ['b', 2000, 'person'], ['s', 1050, 'role']]);
    expect(x.roles[0]!.sourceIncome).toBeCloseTo(1480, 9);
    // lost sales — the piece-rate on removed steps, only for those who have one: a 60, b 0
    expect(x.roles[0]!.lostSales).toBeCloseTo(30, 9);
  });

  it('людей роли нет — доход роли по формуле; источник выводится, когда drawnFrom не задан', () => {
    const dep: DepartmentsResult = {
      ...DEP,
      departments: DEP.departments.map((d) => (d.id === 'senior' ? { ...d, people: [] } : d)),
      people: [person('a', 'branch', 1, [['SELL', 30], ['DEP', 40]]), person('b', 'branch', 1, [['SELL', 10]])],
    };
    const x = motivationFromDepartments(withSenior({ drawnFrom: undefined }), dep)!;
    const r2 = x.roles[0]!;
    expect(r2.roleFromFormula).toBe(true);
    expect(r2.roleIncome).toBe(1050);
    expect(r2.source).toBe('branch');
    expect(r2.sourceInferred).toBe(true);
    expect(r2.symptoms).toContain('noAssignment');
    expect(r2.presence).toBeNull(); // the role has no people — presence is not invented
  });

  it('пусто = пусто: без costs.unitsPerWeek сдельную не перевести — доход и вердикт «не сравнить»', () => {
    const dep: DepartmentsResult = { ...DEP, unitsPerWeek: null, unitShort: 'ед. времени' };
    const x = motivationFromDepartments(NET, dep)!;
    expect(x.people.find((p) => p.id === 'a')!.piece).toBeNull();
    expect(x.people.find((p) => p.id === 'a')!.total).toBeNull();
    expect(x.roles[0]!.verdict).toBe('unknown');
    expect(x.roles[0]!.reason).toMatch(/unitsPerWeek/);
    expect(x.roles[0]!.entryLossPerWeek).toBeNull();
    expect(x.roles[0]!.waitMoneyPerWeek).toBeNull();
    expect(motivationWarnings(x)).toEqual([]);
  });

  it('цены ожидания нет — денег нет (не выдумано), заявко-часы есть', () => {
    const x = motivationFromDepartments({ ...NET, costs: { unitsPerWeek: 168 } }, DEP)!;
    expect(x.roles[0]!.waitMoneyPerWeek).toBeNull();
    expect(x.roles[0]!.entryLossPerWeek).toBeCloseTo(50.4, 9);
  });

  it('снятая с шага роль, которая всё же брала его заявки, — названа', () => {
    const dep: DepartmentsResult = { ...DEP, people: [...DEP.people.slice(0, 2), person('s', 'senior', 0.3, [['DEP', 40], ['SELL', 7]])] };
    const x = motivationFromDepartments(NET, dep)!;
    expect(x.roles[0]!.offStepsServed).toBe(7);
    expect(motivationLines(x, dep, (id) => id).some((l) => l.startsWith('  «Старший» снята с продающих шагов, но в прогоне брала их заявки (7 за окно)'))).toBe(true);
    expect(motivationLines(motivationFromDepartments(NET, DEP)!, DEP, (id) => id).some((l) => l.includes('снята с продающих шагов'))).toBe(false);
  });

  it('сдельная часть самой роли уменьшает нужную надбавку', () => {
    const x = motivationFromDepartments(withSenior({ income: { base: 1000, roleBonusPct: 5, piece: [{ step: 'DEP', perItem: 1 }] } }), DEP)!;
    expect(x.roles[0]!.roleIncome).toBeCloseTo(1090, 9); // 1050 + 40 × 1
    expect(x.roles[0]!.bonusNeededPct).toBeCloseTo(6, 9); // 1000 × 1,06 + 40 = 1100
  });

  it('W4b М3: ожидание на входе передачи в роль — среднее по передачам с весом «передач за единицу»', () => {
    const two: DepartmentsResult = { ...DEP, handoffs: [...DEP.handoffs, { from: null, to: 'senior', perUnit: 0.3, perWeek: 50.4, entryWait: 1, gap: 0, lossPerUnit: 0.3, top: false }] };
    // (3 × 0.1 + 1 × 0.3) / 0.4 = 1.5 (unweighted it would be 2); a handoff from the role itself does not count
    expect(motivationFromDepartments(NET, two)!.roles[0]!.entryWait).toBeCloseTo(1.5, 12);
    const self: DepartmentsResult = { ...DEP, handoffs: [...DEP.handoffs, { from: 'senior', to: 'senior', perUnit: 1, perWeek: 168, entryWait: 100, gap: 0, lossPerUnit: 100, top: false }] };
    expect(motivationFromDepartments(NET, self)!.roles[0]!.entryWait).toBeCloseTo(3, 12);
  });

  it('заданная роль проверяется и без симптомов; требование присутствия роли — её порог, не 50 %', () => {
    const calm: DepartmentsResult = {
      ...DEP,
      departments: DEP.departments.map((d) => (d.id === 'senior' ? { ...d, waitPerPass: 0.1 } : d)),
      people: [...DEP.people.slice(0, 2), person('s', 'senior', 1, [['DEP', 40]])],
    };
    const x = motivationFromDepartments(NET, calm)!;
    expect(x.roles.map((r) => [r.role, r.verdict, r.symptoms.length])).toEqual([['senior', 'poorer', 0]]);
    // presence 70 %: above the default 50 % but below the role requirement of 100 % — low
    const p70: DepartmentsResult = { ...calm, people: [...DEP.people.slice(0, 2), person('s', 'senior', 0.7, [['DEP', 40]])] };
    expect(motivationFromDepartments(NET, p70)!.roles[0]!.symptoms).toEqual(['lowPresence']);
  });
});

describe('Б-175: режим 2 — дохода нет, гипотеза по симптомам', () => {
  const bare: SandboxNet = { ...NET, departments: [{ id: 'branch', title: 'Филиал' }, { id: 'senior', title: 'Старший' }] };

  it('≥ 2 симптомов — ГИПОТЕЗА с ценой ожидания и рычагами словами, L042', () => {
    expect(hasIncome(bare)).toBe(false);
    const m = motivationFromDepartments(bare, DEP)!; // presence 30 % < 50 % and the longest wait
    expect(m.mode).toBe('hypothesis');
    expect(m.people).toEqual([]);
    const r = m.roles[0]!;
    expect([r.role, r.verdict, r.roleIncome, r.sourceIncome, r.bonusNeededPct]).toEqual(['senior', 'hypothesis', null, null, null]);
    expect(r.symptoms).toEqual(['lowPresence', 'longestWait']);
    expect(r.entryLossPerWeek).toBeCloseTo(50.4, 9);
    expect(r.levers).toHaveLength(3);
    const w = motivationWarnings(m);
    expect(w.map((x) => x.code)).toEqual(['L042_ROLE_INCOME_HYPOTHESIS']);
    expect(w[0]!.text.startsWith('ГИПОТЕЗА: проверьте доход роли «Старший»')).toBe(true);
    expect(motivationLines(m, DEP, (id) => id)[0]!.startsWith('ГИПОТЕЗА: «Старший» — проверьте доход роли против роли-источника')).toBe(true);
  });

  it('роль без официального назначения: её шаги делают люди другого отдела — источник выведен', () => {
    const dep: DepartmentsResult = {
      ...DEP,
      departments: DEP.departments.map((d) => (d.id === 'senior' ? { ...d, people: [] } : d)),
      people: [person('a', 'branch', 1, [['SELL', 30], ['DEP', 40]]), person('b', 'branch', 1, [['SELL', 10]])],
    };
    const r = motivationFromDepartments(bare, dep)!.roles[0]!;
    expect(r.symptoms).toEqual(['noAssignment', 'longestWait']);
    expect([r.source, r.sourceInferred]).toEqual(['branch', true]);
  });

  it('один симптом — гипотезы нет (сказать нечего: null)', () => {
    const dep: DepartmentsResult = { ...DEP, people: [...DEP.people.slice(0, 2), person('s', 'senior', 0.9, [['DEP', 40]])] };
    expect(motivationFromDepartments(bare, dep)).toBeNull();
    // and presence at the 50 % threshold is not low yet
    const dep2: DepartmentsResult = { ...DEP, people: [...DEP.people.slice(0, 2), person('s', 'senior', 0.5, [['DEP', 40]])] };
    expect(motivationFromDepartments(bare, dep2)).toBeNull();
    // the role's wait is not the longest — also a single symptom
    const dep3: DepartmentsResult = { ...DEP, departments: DEP.departments.map((d) => (d.id === 'branch' ? { ...d, waitPerPass: 5 } : d)) };
    expect(motivationFromDepartments(bare, dep3)).toBeNull();
  });

  it('у роли есть свой человек, а её шаги ещё и подхватывают чужие — «без назначения» не срабатывает', () => {
    const dep: DepartmentsResult = { ...DEP, people: [person('a', 'branch', 1, [['SELL', 30], ['DEP', 5]]), DEP.people[1]!, DEP.people[2]!] };
    expect(motivationFromDepartments(bare, dep)!.roles[0]!.symptoms).toEqual(['lowPresence', 'longestWait']);
  });

  it('шаги роли делают её же люди — «без назначения» не срабатывает', () => {
    const dep: DepartmentsResult = { ...DEP, departments: DEP.departments.map((d) => (d.id === 'senior' ? { ...d, people: [] } : d)), people: DEP.people.slice(0, 2) };
    expect(motivationFromDepartments(bare, dep)).toBeNull(); // only "the longest wait"
  });
});

describe('Б-175: линтер L040_INCOME и круг через файл', () => {
  it('без дохода и требований — ни одного предупреждения', () => {
    expect(incomeProblems({ ...NET, departments: [{ id: 'branch' }, { id: 'senior' }] })).toEqual([]);
  });

  it('битый доход, шаг-призрак, проценты как доля, источник-призрак, присутствие > 1, навык на снятом шаге', () => {
    const net: SandboxNet = {
      ...NET,
      departments: [
        { id: 'branch', income: { base: -1, roleBonusPct: 0.15, piece: [{ step: 'NOPE', perItem: 1 }, { step: 'SELL', pctOfValue: 5 }, { step: 'SELL' }] } },
        { id: 'senior', drawnFrom: 'hr', requires: { presence: 2, offSteps: ['SELL', 'X'] } },
      ],
      resources: NET.resources!.map((p) => (p.id === 's' ? { ...p, skills: { DEP: 1, SELL: 1 } } : p)),
    };
    expect(incomeProblems(net).map((x) => `${x.path} ${x.text}`)).toEqual([
      '/model/departments/0/income/base роль «branch»: оклад — число ≥ 0',
      '/model/departments/0/income/roleBonusPct роль «branch»: надбавка 0.15 — похоже на долю; это проценты (15 — «+15 %»)',
      '/model/departments/0/income/piece/0/step роль «branch»: сдельная часть №1 — шага «NOPE» нет в модели',
      '/model/departments/0/income/piece/1/value роль «branch»: процент от продажи без стоимости продажи (value) — сдельную часть не посчитать',
      '/model/departments/0/income/piece/2 роль «branch»: сдельная часть №3 — ровно одно из perItem (деньги за заявку) или pctOfValue (процент от продажи)',
      '/model/departments/1/drawnFrom роль «senior»: роль-источник «hr» — нет такого отдела',
      '/model/departments/1/requires/presence роль «senior»: присутствие — доля окна прогона (0; 1]',
      '/model/departments/1/requires/offSteps/1 роль «senior»: шага «X» нет в модели',
      '/model/departments/1/requires/offSteps роль «senior» снята с шагов «Выдача», но у «Сева» навык на них есть — в прогоне он их берёт',
    ]);
  });

  it('оклад не задан, сдельная без unitsPerWeek, доход без отделов', () => {
    const t = incomeProblems({ ...NET, costs: undefined, departments: [{ id: 'branch', income: { piece: [{ step: 'SELL', perItem: 1 }] } }, { id: 'senior' }] }).map((x) => x.text);
    expect(t).toEqual(['роль «branch»: оклад не задан — считается 0', 'роль «branch»: сдельную часть не перевести в месяц — не задано costs.unitsPerWeek']);
    const { departments: _d, ...bare } = NET;
    const noDep: SandboxNet = { ...bare, resources: [{ id: 'a', skills: { SELL: 1 }, income: { base: 1 } }] };
    expect(incomeProblems(noDep).map((x) => x.text)[0]).toMatch(/отделов \(ролей\) нет/);
  });

  it('линтер пакета: L040_INCOME — предупреждение, пакет проходит схему', () => {
    const net = withSenior({ drawnFrom: 'hr' });
    const pkg = migrate({ kind: 'ops-architect/sandbox-net', version: 1, net, positions: {} }, { packageId: 'p', createdAt: '1970-01-01T00:00:00Z' });
    const rep = lintPackage(pkg);
    expect(rep.issues.filter((i) => i.code === 'L000_SHAPE')).toEqual([]);
    expect(rep.issues.filter((i) => i.code === 'L040_INCOME').map((i) => [i.level, i.path])).toEqual([['warn', '/model/departments/1/drawnFrom']]);
  });

  it('доход человека и роли переживают экспорт → импорт; хэш физики от дохода не меняется; битый доход — отброшен и назван', () => {
    const net: SandboxNet = { ...NET, resources: NET.resources!.map((p) => (p.id === 'b' ? { ...p, income: { base: 2000 } } : p)) };
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.resources!.find((p) => p.id === 'b')!.income).toEqual({ base: 2000 });
    expect(back.departments).toEqual(NET.departments);
    const { income: _i, ...b0 } = net.resources![1]!;
    const plain: SandboxNet = { ...net, departments: [{ id: 'branch' }], resources: [net.resources![0]!, b0, net.resources![2]!] };
    expect(JSON.stringify(hashableNet(net))).toBe(JSON.stringify(hashableNet(plain)));
    const bad = JSON.parse(exportSandbox(net));
    bad.net.resources[1].income = 'много';
    const imp = importSandbox(JSON.stringify(bad));
    expect(imp.net.resources!.find((p) => p.id === 'b')!.income).toBeUndefined();
    expect(imp.warnings.some((w) => w.startsWith('resources[1] (b).income'))).toBe(true);
  });
});

const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'n.json', out: '-', full: false, seed: 5, replications: 2, warmup: 100, horizon: 2000 };
const codes = (ws: Array<{ code: string }>): string[] => ws.map((w) => w.code).filter((c) => /^L04/.test(c));

describe('Б-175: модель «как в прокате» (обезличена) — ops report / explain / run', () => {
  it('режим 1: старший беднее менеджера, присутствие ≈ 29 %, ожидание у старшего — главное', async () => {
    const doc = await opsReport(exportSandbox(RENTAL_LIKE), 'geo.json', RUN);
    expect(doc.status).toBe('ok');
    expect(codes(doc.warnings)).toEqual(['L041_ROLE_POORER']);
    const m = doc.result!.motivation!;
    const r = m.roles[0]!;
    expect([r.role, r.source, r.verdict]).toEqual(['senior', 'branch', 'poorer']);
    expect(r.roleIncome).toBe(1150); // 1000 × 1.15 — the senior has no piece-rate
    // manager: salary + insurance sales at handover ≈ +40 % (flow 0.3/h × 168 × 52/12 × 55 × 20 % × 0.5 ÷ 3 ≈ 400)
    expect(r.sourceIncome!).toBeGreaterThan(1300);
    expect(r.sourceIncome!).toBeLessThan(1500);
    // lost sales — exactly the manager's piece-rate part (it exists only at handover)
    expect(r.lostSales!).toBeCloseTo(r.sourceIncome! - 1000, 9);
    expect(r.presence!).toBeCloseTo(7 / 24, 1);
    expect(r.presenceRequired).toBe(1);
    expect(r.symptoms).toEqual(['lowPresence', 'longestWait']);
    expect(r.waitShare).toBeGreaterThan(0.5); // the senior's wait is more than half of the lead time
    expect(r.bonusNeededPct!).toBeGreaterThan(30);
    expect(r.waitMoneyPerWeek!).toBeCloseTo(r.entryLossPerWeek! * 2, 9);
    // the section goes after "Departments" and before "Where the numbers come from"; people appear under pseudonyms
    const titles = doc.result!.sections.map((s) => s.title);
    expect(titles.indexOf('Мотивация ролей')).toBe(titles.indexOf('Отделы и передачи между ними') + 1);
    const md = doc.result!.markdown;
    expect(md.indexOf('## Мотивация ролей')).toBeGreaterThan(md.indexOf('## Отделы и передачи'));
    expect(md.indexOf('## Мотивация ролей')).toBeLessThan(md.indexOf('## Откуда числа'));
    expect(JSON.stringify(doc.result!.motivation).includes('Менеджер')).toBe(false);
    expect(doc.result!.sections.find((s) => s.title === 'Мотивация ролей')!.lines.join('\n').includes('Старший Г')).toBe(false);
  }, 120_000);

  it('режим 2: та же модель без дохода — ГИПОТЕЗА (L042), без чисел дохода', async () => {
    const doc = await opsExplain(exportSandbox(RENTAL_LIKE_NO_INCOME), 'geo.json', RUN, { levers: false });
    expect(codes(doc.warnings)).toEqual(['L042_ROLE_INCOME_HYPOTHESIS']);
    const r = doc.result!.motivation!.roles[0]!;
    expect([r.role, r.verdict, r.roleIncome, r.sourceIncome]).toEqual(['senior', 'hypothesis', null, null]);
    expect(r.entryLossPerWeek!).toBeGreaterThan(0);
  }, 120_000);

  it('мотивация не физика: прогон, отделы и прочие части explain — бит-в-бит те же с доходом и без', async () => {
    const ra = await opsRunScene(exportSandbox(RENTAL_LIKE), 'geo.json', RUN, { lintGate: true });
    const rb = await opsRunScene(exportSandbox(RENTAL_LIKE_NO_INCOME), 'geo.json', RUN, { lintGate: true });
    expect(JSON.stringify(ra.doc.result)).toBe(JSON.stringify(rb.doc.result));
    expect(ra.doc.meta).toEqual(rb.doc.meta);
    const a = await opsExplain(exportSandbox(RENTAL_LIKE), 'geo.json', RUN, { levers: false });
    const b = await opsExplain(exportSandbox(RENTAL_LIKE_NO_INCOME), 'geo.json', RUN, { levers: false });
    const { motivation: _ma, ...ea } = a.result!;
    const { motivation: _mb, ...eb } = b.result!;
    expect(JSON.stringify(ea)).toBe(JSON.stringify(eb));
  }, 120_000);

  it('модель без дохода и без симптомов — ни поля, ни раздела, ни предупреждения (выход прежний)', async () => {
    const net: SandboxNet = { ...RENTAL_LIKE_NO_INCOME, resources: RENTAL_LIKE.resources!.map(({ staffing: _s, ...p }) => p) };
    const rep = await opsReport(exportSandbox(net), 'geo.json', RUN);
    const exp = await opsExplain(exportSandbox(net), 'geo.json', RUN, { levers: false });
    expect('motivation' in rep.result!).toBe(false);
    expect('motivation' in exp.result!).toBe(false);
    expect(rep.result!.sections.some((s) => s.title === 'Мотивация ролей')).toBe(false);
    expect(codes([...rep.warnings, ...exp.warnings])).toEqual([]);
  }, 120_000);

  it('доход без отделов: прогон тот же, раздела мотивации нет', async () => {
    const { departments: _d, ...bare } = RENTAL_LIKE;
    const plain: SandboxNet = { ...bare, stations: bare.stations.map(({ department: _x, ...s }) => s), resources: bare.resources!.map(({ department: _x, ...p }) => p) };
    const rich: SandboxNet = { ...plain, resources: plain.resources!.map((p) => ({ ...p, income: { base: 1000 } })) };
    const ra = await opsRunScene(exportSandbox(plain), 'n.json', RUN, { lintGate: true });
    const rb = await opsRunScene(exportSandbox(rich), 'n.json', RUN, { lintGate: true });
    expect(JSON.stringify(rb.doc.result)).toBe(JSON.stringify(ra.doc.result));
    const rep = await opsReport(exportSandbox(rich), 'n.json', RUN);
    expect('motivation' in rep.result!).toBe(false);
  }, 120_000);
});

describe('ревью П10/Б-175: обезличенный ops report — ни одного имени нигде в конверте', () => {
  it('имена людей (подписи и id-имена) не встречаются ни в одной строке JSON: warnings, разделы, отделы, мотивация', async () => {
    const NAMES = ['Иван Петров', 'Мария Сидорова', 'Ольга'];
    const net: SandboxNet = {
      ...RENTAL_LIKE,
      resources: [
        { id: 'm1', label: 'Иван Петров', skills: { ISSUE: 1, RETURN: 1 } }, // no department → L026 with the label
        { id: 'Ольга', skills: { ISSUE: 1, RETURN: 1 } }, // no label, the id is a name, no department → L026 with the id
        { id: 'm3', label: 'Менеджер В', skills: { ISSUE: 1, RETURN: 1 }, department: 'branch' },
        // a skill on a removed step → L040 with the label
        { id: 's1', label: 'Мария Сидорова', skills: { DEPOSIT: 1, ACT: 1, ISSUE: 0.1 }, department: 'senior', staffing: RENTAL_LIKE.resources![3]!.staffing! },
      ],
    };
    const doc = await opsReport(exportSandbox(net), 'geo.json', RUN);
    expect(doc.status).toBe('ok');
    expect(doc.result!.anonymized).toBe(true);
    // the names really were in the texts before anonymization (otherwise the lock is empty)
    const named = await opsReport(exportSandbox(net), 'geo.json', { ...RUN, names: true });
    const rawAll = JSON.stringify(named);
    for (const n of NAMES) expect(rawAll.includes(n), n).toBe(true);
    expect(named.warnings.some((w) => w.code === 'L026_DEPARTMENT' && w.text.includes('Иван Петров'))).toBe(true);
    expect(named.warnings.some((w) => w.code === 'L040_INCOME' && w.text.includes('Мария Сидорова'))).toBe(true);
    expect(named.warnings.some((w) => w.code === 'L026_DEPARTMENT' && w.text.includes('«Ольга»'))).toBe(true);
    // every string of the envelope is free of names
    const strings: string[] = [];
    const walk = (x: unknown): void => {
      if (typeof x === 'string') strings.push(x);
      else if (Array.isArray(x)) x.forEach(walk);
      else if (x !== null && typeof x === 'object') for (const [k, v] of Object.entries(x)) { strings.push(k); walk(v); }
    };
    walk(doc);
    for (const n of NAMES) expect(strings.filter((s) => s.includes(n)), n).toEqual([]);
    // pseudonyms in place of names, warning texts intact
    expect(doc.warnings.some((w) => w.code === 'L026_DEPARTMENT' && w.text.includes('у человека «Сотрудник 1» не указан домашний отдел'))).toBe(true);
    expect(doc.warnings.some((w) => w.code === 'L040_INCOME' && w.text.includes('у «Сотрудник 4» навык'))).toBe(true);
    expect(doc.warnings.some((w) => w.code === 'L026_DEPARTMENT' && w.text.includes('у человека «Сотрудник 2» не указан домашний отдел'))).toBe(true);
    // technical ids and department/step names are untouched
    expect(JSON.stringify(doc.result!.motivation).includes('Старший')).toBe(true);
    expect(doc.result!.motivation!.roles[0]!.role).toBe('senior');
  }, 120_000);
});
