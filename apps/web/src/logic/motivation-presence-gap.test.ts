/**
 * The price of a role's presence shortfall — locks. The input is the real producer (a `departmentsRun` / `ops report` run),
 * the plan is by hand on the "Departments" section of the same producer (people's presence is substituted in a copy of the series).
 */
import { describe, it, expect } from 'vitest';
import { presenceGapPlans, presenceGapLines, roleEntryLoss, PRESENCE_GAP_METHOD, type PresenceGapResult } from './motivation.js';
import { presenceGapRun, departmentSections, POOL_PICK_NOTE } from './report-sections.js';
import { departmentsRun, type DepartmentsResult } from './departments.js';
import { presenceMean, withParam } from './param-marks.js';
import { exportSandbox, type SandboxNet } from './sandbox.js';
import { opsReport } from '../cli/ops-more.js';
import { parseOpsArgs, type OpsRunArgs } from '../cli/ops-run.js';
import { RENTAL_LIKE } from './motivation-rental.fixture.js';

const SEP = new RegExp('[' + String.fromCharCode(0xa0, 0x202f) + ']', 'g');
const sp = (t: string): string => t.replace(SEP, ' ');

/** "as in car rental": the senior is on a 7-of-24 h shift and present within the shift with probability 0.5; 25 % of the window is needed */
const PRES: SandboxNet = {
  ...RENTAL_LIKE,
  departments: RENTAL_LIKE.departments!.map((d) => (d.id === 'senior' ? { ...d, requires: { ...d.requires, presence: 0.25 } } : d)),
  resources: RENTAL_LIKE.resources!.map((r) => (r.id === 's1' ? { ...r, staffing: { steps: [{ until: 7, servers: 1, presence: 0.5 }, { until: 24, servers: 0 }], period: 24 } } : r)),
};
const RUNW = { seed: 5, replications: 4, warmup: 100, horizon: 3000 };
const sched = (net: SandboxNet) => (id: string): number | undefined => presenceMean((net.resources ?? []).find((r) => r.id === id)?.staffing);

/** the "Departments" section of the same run, people's presence substituted */
const withAvail = (dep: DepartmentsResult, av: Record<string, number | null>): DepartmentsResult =>
  ({ ...dep, people: dep.people.map((p) => (p.id in av ? { ...p, availableShare: av[p.id]! } : p)) });

describe('Б-394: план второго прогона', () => {
  const dep = departmentsRun(PRES, RUNW);

  it('цель = вероятность × нужное ÷ присутствие, не выше 1; упор в 1 — capped', () => {
    const ok = presenceGapPlans(PRES, withAvail(dep, { s1: 0.2 }), sched(PRES));
    expect(ok).toHaveLength(1);
    const g = ok[0]!;
    expect(g.gap).toBe(true);
    expect(g.reason).toBeNull();
    expect(g.presence).toBeCloseTo(0.2, 12);
    expect(g.people[0]!.target).toBeCloseTo(0.5 * 0.25 / 0.2, 12);
    expect(g.people[0]!.capped).toBe(false);
    expect(g.moves).toEqual([{ path: 'person.s1.presence', value: g.people[0]!.target }]);
    const cap = presenceGapPlans(PRES, withAvail(dep, { s1: 0.1 }), sched(PRES))[0]!;
    expect(cap.people[0]!.target).toBe(1);
    expect(cap.people[0]!.capped).toBe(true);
    // exactly at the needed level — no shortfall
    const eq = presenceGapPlans(PRES, withAvail(dep, { s1: 0.25 }), sched(PRES))[0]!;
    expect(eq.gap).toBe(false);
    expect(eq.moves).toEqual([]);
    // exactly 1 after multiplication — not a cap
    const one = presenceGapPlans(PRES, withAvail(dep, { s1: 0.125 }), sched(PRES))[0]!;
    expect(one.people[0]!.target).toBe(1);
    expect(one.people[0]!.capped).toBe(false);
  });

  it('нечем поднять: без вероятности в расписании, уже 100 %, присутствие не измерено, роли без требования', () => {
    const none = presenceGapPlans(RENTAL_LIKE, departmentsRun(RENTAL_LIKE, RUNW), sched(RENTAL_LIKE));
    expect(none).toHaveLength(1);
    expect(none[0]!.gap).toBe(true);
    expect(none[0]!.moves).toEqual([]);
    expect(none[0]!.reason).toMatch(/нет вероятности «на месте»/);
    const full = presenceGapPlans(PRES, withAvail(dep, { s1: 0.2 }), () => 1)[0]!;
    expect(full.gap).toBe(true);
    expect(full.moves).toEqual([]);
    expect(full.reason).toMatch(/и так на месте всегда/);
    const unm = presenceGapPlans(PRES, withAvail(dep, { s1: null }), sched(PRES))[0]!;
    expect(unm.gap).toBe(false);
    expect(unm.reason).toMatch(/нет смен/);
    const noReq = { ...PRES, departments: PRES.departments!.map((d) => ({ ...d, requires: undefined })) } as SandboxNet;
    expect(presenceGapPlans(noReq, dep, sched(PRES))).toEqual([]);
  });
});

describe('Б-394: второй прогон и цена', () => {
  const dep = departmentsRun(PRES, RUNW);
  const r = presenceGapRun(PRES, dep, RUNW);

  it('цена = деньги ожидания на входе до − после (та же формула, что строка роли), прогон — с поднятым присутствием', () => {
    expect(r.roles).toHaveLength(1);
    const g = r.roles[0]!;
    expect(g.reason).toBeNull();
    const plan = presenceGapPlans(PRES, dep, sched(PRES))[0]!;
    const after = departmentsRun(plan.moves.reduce((n, m) => withParam(n, m.path, m.value), PRES), RUNW);
    const b = roleEntryLoss(PRES, dep, 'senior');
    const a = roleEntryLoss(PRES, after, 'senior');
    expect(g.moneyPerWeek).toBe(b.waitMoneyPerWeek! - a.waitMoneyPerWeek!);
    expect(g.lossPerWeekBefore).toBe(b.entryLossPerWeek);
    expect(g.lossPerWeekAfter).toBe(a.entryLossPerWeek);
    expect(g.moneyPerWeek!).toBeCloseTo((b.entryLossPerWeek! - a.entryLossPerWeek!) * 2, 9);
    // presence is raised to the needed level (within the noise of 4 replications), the entry wait dropped
    expect(g.presence).toBeLessThan(0.2);
    expect(Math.abs(g.presenceAfter! - 0.25)).toBeLessThan(0.03);
    expect(g.moneyPerWeek!).toBeGreaterThan(0);
    expect(g.moneyReason).toBeNull();
    expect(r.currency).toBe('₾');
    expect(r.method).toEqual([...PRESENCE_GAP_METHOD]);
  });

  it('строки: число, до → после, метод; упор и «не двигали» названы', () => {
    const L = presenceGapLines(r, (id) => `<${id}>`).map(sp);
    expect(L[0]).toMatch(/^«Старший»: на месте \d+ % при нужном 25 % — недобор стоит ≈ [\d ]+ ₾ в неделю\. Ожидание на входе передач в роль: [\d ,]+ заявко-ч в неделю → [\d ,]+ заявко-ч в неделю при присутствии роли \d+ % во втором прогоне$/);
    expect(L.at(-1)).toBe(`Метод: ${PRESENCE_GAP_METHOD.join('; ')}.`);
    const g = r.roles[0]!;
    const capped: PresenceGapResult = { ...r, roles: [{ ...g, people: [{ ...g.people[0]!, capped: true }, { id: 'x', presence: 0.1, scheduled: null, target: null, capped: false }] }] };
    const C = presenceGapLines(capped, (id) => `<${id}>`);
    expect(C[1]).toMatch(/^ {2}нужного не достичь в часах смены: <s1> — /);
    expect(C[2]).toBe('  не двигали (в расписании нет вероятности «на месте»): <x>');
  });

  it('без цены часа ожидания — часы есть, деньги «не оценено» (цена не выдумывается)', () => {
    const net = { ...PRES, costs: { unitsPerWeek: 168, currency: '₾' } } as SandboxNet;
    const d = departmentsRun(net, RUNW);
    const x = presenceGapRun(net, d, RUNW).roles[0]!;
    expect(x.moneyPerWeek).toBeNull();
    expect(x.moneyReason).toMatch(/costs\.waitPerHour/);
    expect(x.lossPerWeekAfter!).toBeLessThan(x.lossPerWeekBefore!);
    expect(presenceGapLines(presenceGapRun(net, d, RUNW), (i) => i)[0]).toMatch(/— в деньгах не оценено: в модели нет цены часа ожидания/);
  });

  it('роль без недобора — в noGap, без второго прогона; с недобором — в roles', () => {
    const net = { ...PRES, departments: PRES.departments!.map((d) => (d.id === 'branch' ? { ...d, requires: { presence: 0.5 } } : d)) } as SandboxNet;
    const x = presenceGapRun(net, departmentsRun(net, RUNW), RUNW);
    expect(x.roles.map((g) => g.role)).toEqual(['senior']);
    expect(x.noGap.map((g) => g.role)).toEqual(['branch']);
    expect(x.noGap[0]!.presence).not.toBeNull();
  });

  it('недобора нет / нет требований — сказано словами', () => {
    const lines = presenceGapLines({ roles: [], noGap: [{ role: 'a', title: 'А', presence: 0.9, required: 0.5, reason: null }, { role: 'b', title: 'Б', presence: null, required: 1, reason: 'у роли нет людей — присутствие не измерено' }], currency: null, unitShort: 'ч', method: ['м'] }, (i) => i);
    expect(lines).toEqual(['«А»: на месте 90 % при нужном 50 % — недобора нет', '«Б»: присутствие не измерено (у роли нет людей — присутствие не измерено)', 'Метод: м.']);
    expect(presenceGapLines({ roles: [], noGap: [], currency: null, unitShort: 'ч', method: ['м'] }, (i) => i)[0]).toMatch(/^Нет данных: требований присутствия ролей в модели нет/);
  });
});

describe('Б-273: пометка «первый свободный — не сверено» у загрузки людей пула', () => {
  it('людей ≥ 2 — строка перед «Метод:» раздела «Отделы»; один — строки нет', () => {
    const dep = departmentsRun(PRES, RUNW);
    const L = departmentSections(PRES, dep, null, (i) => i).dep.lines;
    expect(L.at(-2)).toBe(POOL_PICK_NOTE);
    expect(L.at(-1)).toMatch(/^Метод: /);
    expect(POOL_PICK_NOTE).toBe('Загрузка людей общего пула: распределение заявок между людьми — как в модели (первый свободный); с реальностью не сверено');
    const one = departmentSections(PRES, { ...dep, people: dep.people.slice(0, 1) }, null, (i) => i).dep.lines;
    expect(one).not.toContain(POOL_PICK_NOTE);
    expect(one.at(-1)).toMatch(/^Метод: /);
  });
});

describe('Б-394: ops report --presence-gap', () => {
  const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'n.json', out: '-', full: false, seed: 5, replications: 3, warmup: 100, horizon: 2000 };

  it('без флага раздела и поля нет; с флагом — отчёт тот же + раздел после «Мотивации», прочие числа бит-в-бит', async () => {
    const plain = await opsReport(exportSandbox(PRES), 'geo.json', RUN);
    const flag = await opsReport(exportSandbox(PRES), 'geo.json', { ...RUN, presenceGap: true });
    expect(plain.result!.markdown).not.toContain('Цена недобора присутствия');
    expect('presenceGap' in plain.result!).toBe(false);
    const md = flag.result!.markdown;
    const head = '## Цена недобора присутствия ролей (второй прогон)';
    expect(md).toContain(head);
    // the section goes after the role motivation section and before the provenance section
    expect(md.indexOf('## Мотивация ролей')).toBeLessThan(md.indexOf(head));
    expect(md.indexOf(head)).toBeLessThan(md.indexOf('## Откуда числа'));
    // cut the section out — exactly the previous report
    const start = md.indexOf(head);
    const end = md.indexOf('## ', start + 3);
    expect(md.slice(0, start) + md.slice(end)).toBe(plain.result!.markdown);
    const { presenceGap, sections, markdown: _m, ...rest } = flag.result!;
    const { sections: s0, markdown: _m0, ...rest0 } = plain.result!;
    expect(rest).toEqual(rest0);
    expect(sections.filter((s) => !s.title.startsWith('Цена недобора'))).toEqual(s0);
    expect(flag.warnings).toEqual(plain.warnings);
    expect(presenceGap!.roles[0]!.moneyPerWeek!).toBeGreaterThan(0);
  });

  it('обезличенный отчёт: человек в разделе — псевдонимом; с именами — подписью', async () => {
    const capNet = { ...PRES, departments: PRES.departments!.map((d) => (d.id === 'senior' ? { ...d, requires: { ...d.requires, presence: 0.9 } } : d)) } as SandboxNet;
    const anon = await opsReport(exportSandbox(capNet), 'geo.json', { ...RUN, presenceGap: true });
    const named = await opsReport(exportSandbox(capNet), 'geo.json', { ...RUN, presenceGap: true, names: true });
    const sec = (d: typeof anon) => d.result!.sections.find((s) => s.title.startsWith('Цена недобора'))!.lines.join('\n');
    expect(sec(named)).toMatch(/нужного не достичь в часах смены: Старший Г/);
    expect(sec(anon)).toMatch(/нужного не достичь в часах смены: Сотрудник \d/);
    expect(JSON.stringify(anon)).not.toContain('Старший Г');
  });

  it('без отделов: с флагом — «Нет данных» словами', async () => {
    const { departments: _d, ...bare } = PRES;
    const doc = await opsReport(exportSandbox({ ...bare, resources: bare.resources!.map(({ department: _x, ...r }) => r) } as SandboxNet), 'g.json', { ...RUN, presenceGap: true });
    expect(doc.result!.sections.at(-2)!.lines).toEqual(['Нет данных: отделов (ролей) в модели нет — net.departments; требования присутствия задаются в departments[].requires.presence']);
    expect('presenceGap' in doc.result!).toBe(false);
  });

  it('флаг: только у report, без значения', () => {
    const ok = parseOpsArgs(['report', 'n.json', '--presence-gap']);
    expect(ok.ok && ok.args.presenceGap).toBe(true);
    const no = parseOpsArgs(['report', 'n.json']);
    expect(no.ok && 'presenceGap' in no.args).toBe(false);
    expect(parseOpsArgs(['report', 'n.json', '--presence-gap=1']).ok).toBe(false);
    expect(parseOpsArgs(['explain', 'n.json', '--presence-gap']).ok).toBe(false);
  });
});
