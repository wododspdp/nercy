/**
 * Marks and trail — the provenance of every number:
 *   • road transit time (`T.meanTime|cv`) and a class flow with its own profile (`class.C.lambda`) are markable numbers;
 *             readiness: they are in the "confident" core (not in "not checked" R002); the weight of a class with a profile is not read;
 *   • numbers of a step agent (`S.agent.*`, `S.sub.<id>.fit`) are in `markablePaths`, their range goes into the sweep;
 *   • numbers of a pool agent (`person.P.agent.*`, speeds `person.P.skill.S`);
 *   • a chain step editing the arrival profile at an unmarked λ leaves a trail;
 *   • hiring a person without a rate is visible in the trail (the hire's speeds are a copy of the template);
 *   • converting 0.x → package 1.0 preserves the order of marks (`net.params`).
 * The inputs are networks of the same shapes the builder and the CLI produce (`exportSandbox` → the `ops` loader), without invented fields.
 */
import { describe, it, expect } from 'vitest';
import { toNetworkCfg, validateSandbox, exportSandbox, importSandbox, SANDBOX_SINK, type SandboxNet, type SandboxResource } from './sandbox.js';
import { markablePaths, assumptionsOf } from './assumptions.js';
import { paramValue, withParam, setMark, sweepPlan, pruneMarks, extraParamOf, markOwnerWord } from './param-marks.js';
import { unusedRanges } from './sensitivity.js';
import { applyLeversMarked } from './optimize.js';
import { carryMarks } from './mark-trail.js';
import { reportLabels } from './report-sections.js';
import { migrate, unmigrate } from '../contract/migrate.js';
import { loadNet, opsReadiness } from '../cli/ops-more.js';

const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);
const LOG = [{ kind: 'log' as const, note: 'журнал' }];
const fileOf = (n: SandboxNet): string => exportSandbox(n);

/** agent step A (escalation to people H) → exit */
const agentNet = (agent: NonNullable<SandboxNet['stations'][number]['agent']> = { speed: 3, reworkShare: 0.1, escalateShare: 0.05, escalateTo: 'H', costPerCall: 0.02 }): SandboxNet => ({
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.2, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }], agent },
    { id: 'H', serviceMean: 0.5, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});
/** a pool: people op1/op2, agent bot on L1 with escalation to L2 */
const poolNet = (extra: SandboxResource[] = []): SandboxNet => ({
  source: { lambda: 2, cv: 1 },
  stations: [
    { id: 'L1', serviceMean: 0.4, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'L2', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [
    { id: 'op1', skills: { L1: 1 } },
    { id: 'op2', skills: { L1: 1, L2: 1 } },
    { id: 'bot', skills: { L1: 4 }, executorType: 'agent', agent: { reworkShare: 0.1, escalateShare: 0.1, escalateTo: 'L2', costPerCall: 0.02 } },
    ...extra,
  ],
});
/** entry → road T → acceptance; class R with its own arrival profile, class P in the common flow */
const roadNet = (): SandboxNet => ({
  source: {
    lambda: 1, cv: 1,
    classes: [
      { id: 'R', share: 0.3, priority: 0, profile: { kind: 'piecewise', steps: [{ until: 12, rate: 1 }, { until: 24, rate: 3 }] } },
      { id: 'P', share: 0.7, priority: 0 },
    ],
  },
  stations: [
    { id: 'S1', serviceMean: 0.3, serviceCv: 1, servers: 2, out: [{ to: 'T', prob: 1 }] },
    { id: 'S2', serviceMean: 0.4, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  transits: [{ id: 'T', label: 'Перегон', meanTime: 2, cv: 0.5, out: [{ to: 'S2', prob: 1 }] }],
});

describe('Б-95: числа агента шага — числа меток', () => {
  it('сеть годна; пути агента — в markablePaths, значения — те, что читает движок (по умолчанию 1 / 0)', () => {
    const n = agentNet();
    expect(errors(n)).toEqual([]);
    const ps = markablePaths(n);
    for (const p of ['A.agent.speed', 'A.agent.reworkShare', 'A.agent.escalateShare', 'A.agent.costPerCall']) expect(ps).toContain(p);
    expect(paramValue(n, 'A.agent.speed')).toBe(3);
    expect(paramValue(n, 'A.agent.costPerCall')).toBe(0.02);
    // without fields: speed 1, rework 0 — also an assumption ("the agent makes no mistakes"), present in the list; no price — no number
    const bare = agentNet({});
    expect(markablePaths(bare).filter((p) => p.includes('.agent.'))).toEqual(['A.agent.speed', 'A.agent.reworkShare']);
    expect(paramValue(bare, 'A.agent.speed')).toBe(1);
    expect(paramValue(bare, 'A.agent.reworkShare')).toBe(0);
    expect(paramValue(bare, 'A.agent.costPerCall')).toBeUndefined();
    // a step without an agent — no paths
    expect(markablePaths(n).some((p) => p.startsWith('H.agent.'))).toBe(false);
    expect(paramValue(n, 'H.agent.speed')).toBeUndefined();
  });

  it('withParam ставит число агента — движок получает ту же сеть, что задана руками', () => {
    const n = agentNet();
    expect(toNetworkCfg(withParam(n, 'A.agent.speed', 5))).toEqual(toNetworkCfg(agentNet({ speed: 5, reworkShare: 0.1, escalateShare: 0.05, escalateTo: 'H', costPerCall: 0.02 })));
    expect(toNetworkCfg(withParam(n, 'A.agent.reworkShare', 0.2))).toEqual(toNetworkCfg(agentNet({ speed: 3, reworkShare: 0.2, escalateShare: 0.05, escalateTo: 'H', costPerCall: 0.02 })));
    // bounds as in the validator: an outcome share < 1, together with the other < 1; speed > 0
    expect(() => withParam(n, 'A.agent.reworkShare', 1)).toThrow(/не включая 1/);
    expect(() => withParam(n, 'A.agent.reworkShare', 0.96)).toThrow(/≥ 100%/);
    expect(() => withParam(n, 'A.agent.speed', 0)).toThrow(/> 0/);
    expect(() => withParam(n, 'H.agent.speed', 2)).toThrow(/нет агента/);
  });

  it('метка «условно до пилотного замера» ставится; вилка идёт в перебор и названа у торнадо; агента сняли — метка мусор', () => {
    const n = setMark(agentNet(), 'A.agent.speed', { tag: 'assumed', source: 'до пилотного замера', lo: 2, hi: 4 });
    expect(n.params?.['A.agent.speed']?.tag).toBe('assumed');
    const plan = sweepPlan(n);
    expect(plan.map((p) => p.path)).toEqual(['A.agent.speed']);
    expect(paramValue(plan[0]!.lo.net, 'A.agent.speed')).toBe(2);
    expect(unusedRanges(n, true)).toEqual([{ path: 'A.agent.speed', paramId: null, why: 'рычага в торнадо нет — вилка идёт в перебор и в проверку «держится ли вывод»', acts: true }]);
    const gone = { ...n, stations: n.stations.map((s) => (s.id === 'A' ? { ...s, agent: undefined } : s)) } as SandboxNet;
    expect(pruneMarks(gone).params).toBeUndefined();
    // a round trip through the builder file — the mark is intact
    const back = importSandbox(fileOf(n));
    expect(back.net.params?.['A.agent.speed']).toMatchObject({ tag: 'assumed', lo: 2, hi: 4 });
  });

  it('подзадача агента в режиме assist: `S.sub.<id>.fit` (по умолчанию 1), граница [0; 1]', () => {
    const n: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [{
        id: 'S', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }],
        agent: { mode: 'assist', speed: 4 },
        subtasks: [{ id: 'draft', timeShare: 0.6, executor: 'agent', fit: 0.8 }, { id: 'decide', timeShare: 0.4 }],
      }],
    };
    expect(errors(n)).toEqual([]);
    expect(markablePaths(n)).toContain('S.sub.draft.fit');
    expect(markablePaths(n)).not.toContain('S.sub.decide.fit');
    expect(paramValue(n, 'S.sub.draft.fit')).toBe(0.8);
    expect(toNetworkCfg(withParam(n, 'S.sub.draft.fit', 0.5))).toEqual(toNetworkCfg({ ...n, stations: [{ ...n.stations[0]!, subtasks: [{ id: 'draft', timeShare: 0.6, executor: 'agent', fit: 0.5 }, { id: 'decide', timeShare: 0.4 }] }] }));
    expect(() => withParam(n, 'S.sub.draft.fit', 1.2)).toThrow(/от 0 до 1/);
    expect(markOwnerWord(n, 'S.sub.draft.fit').word).toBe('агент справляется с подзадачей «draft»');
    // replace mode: the engine does not read subtasks — their fits are not in the list of numbers
    const replace: SandboxNet = { ...n, stations: [{ ...n.stations[0]!, agent: { mode: 'replace', speed: 4 } }] };
    expect(markablePaths(replace).some((p) => p.includes('.sub.'))).toBe(false);
  });
});

describe('Б-141: числа агента пула', () => {
  it('исход прохода и скорости агента — в markablePaths; скорости людей — пометить можно, но в список не идут', () => {
    const n = poolNet();
    expect(errors(n)).toEqual([]);
    const ps = markablePaths(n);
    for (const p of ['person.bot.agent.reworkShare', 'person.bot.agent.escalateShare', 'person.bot.agent.costPerCall', 'person.bot.skill.L1']) expect(ps).toContain(p);
    expect(ps.some((p) => p.startsWith('person.op1.'))).toBe(false);
    expect(paramValue(n, 'person.bot.skill.L1')).toBe(4);
    expect(paramValue(n, 'person.op1.skill.L1')).toBe(1);
    // a person has no agent numbers
    expect(paramValue(n, 'person.op1.agent.reworkShare')).toBeUndefined();
    // a person's speed can be marked (this is how hiring leaves a trail)
    expect(setMark(n, 'person.op1.skill.L1', { tag: 'interview' }).params?.['person.op1.skill.L1']?.tag).toBe('interview');
    // no skill — no number (and something inherited from Object is not a number)
    expect(paramValue(n, 'person.op1.skill.toString')).toBeUndefined();
    expect(paramValue(n, 'person.op1.skill.L2')).toBeUndefined();
  });

  it('withParam: скорость агента и доля эскалации — та же сеть движка, что задана руками; агент без цены — пути цены нет', () => {
    const n = poolNet();
    const byHand = (bot: Partial<SandboxResource>): SandboxNet => ({ ...n, resources: n.resources!.map((r) => (r.id === 'bot' ? { ...r, ...bot } : r)) });
    expect(toNetworkCfg(withParam(n, 'person.bot.skill.L1', 6))).toEqual(toNetworkCfg(byHand({ skills: { L1: 6 } })));
    expect(toNetworkCfg(withParam(n, 'person.bot.agent.escalateShare', 0.3))).toEqual(toNetworkCfg(byHand({ agent: { reworkShare: 0.1, escalateShare: 0.3, escalateTo: 'L2', costPerCall: 0.02 } })));
    expect(() => withParam(n, 'person.op1.agent.reworkShare', 0.1)).toThrow(/не агент пула/);
    const noPrice = byHand({ agent: { reworkShare: 0.1 } });
    expect(markablePaths(noPrice).filter((p) => p.startsWith('person.bot.'))).toEqual(['person.bot.agent.reworkShare', 'person.bot.skill.L1']);
  });

  it('список допущений называет числа агента без метки', () => {
    const t = assumptionsOf(poolNet()).filter((a) => a.kind === 'unmarked').map((a) => a.text);
    // one line per owner of the numbers (as for a step: "time, spread")
    expect(t).toContain('агент «bot» — доля переделки агента, доля эскалации агента, цена вызова агента, скорость на «L1»');
    expect(t.some((x) => x.includes('op1'))).toBe(false);
  });
});

describe('Б-17: дорога и профиль класса — числа меток, readiness их проверяет', () => {
  it('пути дороги и потока класса; вес класса с профилем не читается', () => {
    const n = roadNet();
    expect(errors(n)).toEqual([]);
    const ps = markablePaths(n);
    expect(ps).toEqual(expect.arrayContaining(['T.meanTime', 'T.cv', 'class.R.lambda', 'class.P.share']));
    expect(ps).not.toContain('class.R.share');
    expect(paramValue(n, 'T.meanTime')).toBe(2);
    expect(paramValue(n, 'class.R.lambda')).toBe(2); // (1·12 + 3·12) / 24
    // profile scale: the mean is exactly the new one, the hourly shape is the same
    const m = withParam(n, 'class.R.lambda', 4);
    expect(m.source.classes![0]!.profile).toEqual({ kind: 'piecewise', steps: [{ until: 12, rate: 2 }, { until: 24, rate: 6 }] });
    expect(paramValue(m, 'class.R.lambda')).toBe(4);
    expect(toNetworkCfg(withParam(n, 'T.meanTime', 3))).toEqual(toNetworkCfg({ ...n, transits: [{ ...n.transits![0]!, meanTime: 3 }] }));
    expect(() => withParam(n, 'class.P.lambda', 1)).toThrow(/нет своего профиля/);
    expect(() => withParam(n, 'S1.meanTime', 1)).toThrow(/дороги «S1» нет/);
  });

  it('readiness: время в пути и поток класса — в ядре «уверенно», в «не проверено» (R002) их больше нет', () => {
    const base = roadNet();
    let n = base;
    for (const p of ['source.lambda', 'S1.serviceMean', 'S2.serviceMean']) n = setMark(n, p, { tag: 'measured', sources: LOG });
    const r1 = opsReadiness(fileOf(n), 'road.json');
    expect(r1.result!.confident).toBe(false);
    expect(r1.result!.missing.map((x) => x.path).sort()).toEqual(['T.meanTime', 'class.R.lambda']);
    expect(r1.result!.missing.find((x) => x.path === 'T.meanTime')!.why).toBe('время в пути «Перегон»: без метки — нужен замер или журнал');
    expect(r1.result!.unchecked).toEqual([]);
    expect(r1.warnings.some((w) => w.code === 'R002_NOT_CHECKED')).toBe(false);
    n = setMark(setMark(n, 'T.meanTime', { tag: 'measured', sources: LOG }), 'class.R.lambda', { tag: 'measured', sources: LOG });
    expect(opsReadiness(fileOf(n), 'road.json').result!.confident).toBe(true);
  });
});

describe('Б-25 / Б-26: след шага цепочки', () => {
  it('Б-25: профиль прихода, λ без метки — правка рычагом оставляет след (было → стало)', () => {
    const n: SandboxNet = {
      source: { lambda: 1, cv: 1, profile: { kind: 'piecewise', steps: [{ until: 12, rate: 0.5 }, { until: 24, rate: 1.5 }] } },
      stations: [{ id: 'S1', serviceMean: 0.3, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      levers: [{ id: 'more', cost: 0, ops: [{ scale: 'source.lambda', by: 1.5 }] }],
    } as SandboxNet;
    expect(n.params?.['source.lambda']).toBeUndefined();
    const out = applyLeversMarked(n, ['more'], 'variant');
    const m = out.params?.['source.lambda'];
    expect(m?.tag).toBe('assumed');
    expect(m?.trail).toEqual([{ step: 'variant', note: 'рычаг «more», цена 0/нед', from: 1, to: 1.5, was: { tag: null } }]);
    // the report has a trail line
    expect(reportLabels(out)['source.lambda']!.trail).toHaveLength(1);
  });

  it('Б-25: число, которое шаг не тронул, следа не получает (λ при профиле без правки)', () => {
    const n: SandboxNet = {
      source: { lambda: 1, cv: 1, profile: { kind: 'piecewise', steps: [{ until: 24, rate: 1 }] } },
      stations: [{ id: 'S1', serviceMean: 0.3, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    expect(carryMarks(n, withParam(n, 'S1.serviceMean', 0.4), 'variant', 'x').params?.['source.lambda']).toBeUndefined();
  });

  it('Б-26: найм человека без ставки — след на скоростях нанятого (копия образца), отчёт его показывает', () => {
    const n = { ...poolNet(), levers: [{ id: 'hire', cost: 100, ops: [{ hire: { id: 'op3', like: 'op2' } }] }] } as SandboxNet;
    expect(n.resources!.some((r) => r.rate !== undefined)).toBe(false);
    const marked = setMark(n, 'person.op2.skill.L2', { tag: 'interview', sources: [{ kind: 'interview', role: 'старший смены' }] });
    const out = applyLeversMarked(marked, ['hire'], 'lever');
    expect(out.resources!.map((r) => r.id)).toContain('op3');
    const l1 = out.params?.['person.op3.skill.L1'];
    expect(l1?.trail).toEqual([{ step: 'lever', note: 'рычаг «hire», цена 100/нед; число скопировано с «person.op2.skill.L1»', from: null, to: 1, was: { tag: null } }]);
    // the template's mark goes into "was" (not "unmarked")
    expect(out.params?.['person.op3.skill.L2']?.trail?.[0]?.was).toEqual({ tag: 'interview', sources: [{ kind: 'interview', role: 'старший смены' }] });
    const labels = reportLabels(out);
    expect(Object.keys(labels)).toEqual(expect.arrayContaining(['person.op3.skill.L1', 'person.op3.skill.L2']));
    expect(labels['person.op3.skill.L1']!.trail).toHaveLength(1);
    // the step did not touch the template's numbers — they have no trail
    expect(out.params?.['person.op2.skill.L1']).toBeUndefined();
  });
});

describe('Б-387: перевод 0.x → пакет 1.0 сохраняет порядок меток', () => {
  it('порядок ключей params — как в файле 0.x, и после круга через пакет, и через загрузчик CLI', () => {
    let n: SandboxNet = {
      source: { lambda: 1, cv: 1, classes: [{ id: 'R', share: 1, priority: 0, appointment: { lateness: { kind: 'empirical', points: [[0, -0.5], [1, 0.5]] } } }] },
      stations: [{ id: 'S1', serviceMean: 0.3, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    } as unknown as SandboxNet;
    // not alphabetical: lateShift before lateScale, the step before the entry
    for (const [p, lo, hi] of [['class.R.lateShift', -1, 1], ['class.R.lateScale', 0.5, 2], ['S1.serviceMean', 0.2, 0.4], ['source.lambda', 0.8, 1.2]] as const) n = setMark(n, p, { tag: 'assumed', lo, hi });
    const order = Object.keys(n.params!);
    expect(order).toEqual(['class.R.lateShift', 'class.R.lateScale', 'S1.serviceMean', 'source.lambda']);
    const pkg = migrate(JSON.parse(fileOf(n)), { packageId: 'b387', createdAt: '2026-11-25T00:00:00Z' });
    expect(Object.keys(pkg.parameters)).toEqual(order);
    expect(Object.keys(unmigrate(pkg).net.params!)).toEqual(order);
    const viaCli = loadNet(JSON.stringify(pkg));
    if (Array.isArray(viaCli)) throw new Error(viaCli.map((i) => i.text).join('; '));
    expect(viaCli.input).toBe('package');
    expect(Object.keys(viaCli.net.params!)).toEqual(order);
    // the sweep (and after it "Not checked" in the report) goes in the same order as in the 0.x file
    const zx = loadNet(fileOf(n));
    if (Array.isArray(zx)) throw new Error('0.x не загрузился');
    expect(sweepPlan(viaCli.net).map((p) => p.path)).toEqual(sweepPlan(zx.net).map((p) => p.path));
  });
});

describe('пути новых чисел не спутать с прежними', () => {
  it('разбор путей', () => {
    expect(extraParamOf('A.agent.speed')).toEqual({ kind: 'stAgent', id: 'A', field: 'speed' });
    expect(extraParamOf('person.bot.agent.costPerCall')).toEqual({ kind: 'poolAgent', id: 'bot', field: 'costPerCall' });
    expect(extraParamOf('person.op1.skill.L1')).toEqual({ kind: 'skill', id: 'op1', st: 'L1' });
    expect(extraParamOf('T.meanTime')).toEqual({ kind: 'transit', id: 'T', field: 'meanTime' });
    expect(extraParamOf('class.R.lambda')).toEqual({ kind: 'classFlow', id: 'R' });
    // the previous paths are not new
    for (const p of ['source.cv', 'source.lambda', 'S1.serviceCv', 'S1.to.S2', 'person.op1.rate', 'person.op1.presence', 'class.R.share']) expect(extraParamOf(p)).toBeNull();
    // a class with id "to": `class.to.lambda` is the class flow, not a share from a step named "class"
    expect(extraParamOf('class.to.lambda')).toEqual({ kind: 'classFlow', id: 'to' });
  });
});
