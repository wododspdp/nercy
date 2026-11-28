/**
 * An agent as a performer of a shared pool next to people: builder layers, money, contract, directions.
 *
 * Known answers:
 *   • a people-only pool with the new code — the same NetworkCfg as without the fields (run bit-for-bit);
 *   • an agent without shares (passport / price only) — physics of a person of the same speed, bit-for-bit;
 *   • a sole agent with escalation p ≡ a step with an edge p to people (bit-for-bit, through the builder layer);
 *   • agentCost = c × jobs served by the agent; payroll of an agent without a rate is 0;
 *   • the round trip through file and package keeps the fields; errors are L025.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { toNetworkCfg, validateSandbox, exportSandbox, importSandbox, addStation, SANDBOX_SINK, type SandboxNet, type SandboxResource } from './sandbox.js';
import { poolAgentCore, poolAgentProblems } from './agent.js';
import { directionVariants, directionVerdict } from './directions.js';
import { evaluateRunEconomics, DEFAULT_ECONOMICS } from './economics.js';
import { payroll } from './payroll.js';
import { checkPackageShape } from '../contract/validate.js';
import { migrate } from '../contract/migrate.js';
import { lintPackage } from '../contract/lint.js';
import { opsDirections } from '../cli/ops-more.js';
import { opsMain } from '../cli/ops-run.js';
import { scenarioMetric } from './scenarios.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** first line L1 (pool) → exit; L2 — a people step (pool) for escalations */
const line = (resources: SandboxResource[], lambda = 2, l1Out: SandboxNet['stations'][number]['out'] = [{ to: SANDBOX_SINK, prob: 1 }]): SandboxNet => ({
  source: { lambda, cv: 1 },
  stations: [
    { id: 'L1', serviceMean: 0.4, serviceCv: 1, servers: 1, staffedBy: 'pool', out: l1Out },
    { id: 'L2', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources,
});
const ops2 = (): SandboxResource[] => [{ id: 'op1', skills: { L1: 1 } }, { id: 'op2', skills: { L1: 1, L2: 1 } }, { id: 'sr', skills: { L2: 1 } }];
const bot = (agent: SandboxResource['agent'] = {}, speed = 4): SandboxResource => ({ id: 'bot', skills: { L1: speed }, executorType: 'agent', agent });
const RUN = { seed: 9, warmup: 100, horizon: 8_000 };
const run = (n: SandboxNet, cfg = RUN) => simulate(toNetworkCfg(n), cfg);
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);
const pkgOf = (n: SandboxNet) => migrate(JSON.parse(exportSandbox(n)), { packageId: 'pool-agent', createdAt: '2026-11-22T00:00:00Z' });

describe('П3б.2 слои: бит-в-бит без исхода', () => {
  it('пул только из людей: NetworkCfg без поля agent, прогон тот же', () => {
    const n = line(ops2());
    const cfg = toNetworkCfg(n);
    expect(cfg.resources!.every((r) => !('agent' in r))).toBe(true);
    // explicit executorType "human" — the same engine object and run
    const h = line(ops2().map((r) => ({ ...r, executorType: 'human' as const })));
    expect(toNetworkCfg(h)).toEqual(cfg);
    expect(run(h)).toEqual(run(n));
  });

  it('агент без долей (паспорт, цена) — физика как у человека той же скорости', () => {
    const asAgent = line([...ops2(), bot({ costPerCall: 0.1, vendor: 'v', version: '1' })]);
    const asHuman = line([...ops2(), { id: 'bot', skills: { L1: 4 } }]);
    expect(toNetworkCfg(asAgent)).toEqual(toNetworkCfg(asHuman));
    expect(run(asAgent)).toEqual(run(asHuman));
    expect(poolAgentCore(bot({ escalateShare: 0, reworkShare: 0 }))).toBeUndefined();
  });

  it('агент-единственный на L1 с эскалацией p ≡ ребро p на L2 (через слой конструктора, бит-в-бит)', () => {
    const p = 0.3;
    const people = [{ id: 'sr', skills: { L2: 1 } }];
    const agent = line([...people, bot({ escalateShare: p, escalateTo: 'L2' })]);
    const known = line([...people, { id: 'bot', skills: { L1: 4 } }], 2, [{ to: 'L2', prob: p }, { to: SANDBOX_SINK, prob: 1 - p }]);
    const ra = run(agent);
    const rk = run(known);
    expect(ra.stations).toEqual(rk.stations);
    expect(ra.leadTimes).toEqual(rk.leadTimes);
    expect(ra.resources!.find((x) => x.id === 'bot')!.escalated).toBeGreaterThan(0);
  });

  it('исход только у агента: executorType нет — поле agent не едет и это ошибка проверки', () => {
    const n = line([...ops2(), { id: 'x', skills: { L1: 1 }, agent: { escalateShare: 0.2, escalateTo: 'L2' } }]);
    expect(poolAgentCore(n.resources![3]!)).toBeUndefined();
    expect(errors(n).some((t) => /^исполнитель-агент «x»: параметры агента у человека/.test(t))).toBe(true);
  });
});

describe('П3б.2 смешанный пул: эскалация только от агента', () => {
  it('поток на L2 = escalated ≈ p · served агента, а не p · все проходы L1', () => {
    const p = 0.4;
    const n = line([...ops2(), bot({ escalateShare: p, escalateTo: 'L2' })], 3);
    n.stations[0]!.dispatch = { mode: 'priority', order: ['bot', 'op1', 'op2'] };
    const r = run(n, { seed: 4, warmup: 0, horizon: 20_000 });
    const b = r.resources!.find((x) => x.id === 'bot')!;
    const l1 = r.stations.find((s) => s.id === 'L1')!.served;
    const l2 = r.stations.find((s) => s.id === 'L2')!.served;
    expect(b.escalated! / b.served).toBeGreaterThan(p * 0.97);
    expect(b.escalated! / b.served).toBeLessThan(p * 1.03);
    expect(Math.abs(l2 - b.escalated!)).toBeLessThanOrEqual(3);
    expect(l1 - b.served).toBeGreaterThan(500); // people took L1 as well — and their passes did not escalate
  });
});

describe('П3б.2 деньги', () => {
  it('agentCost = costPerCall × served агента; без цены — ключа нет; ФОТ агента без ставки — 0 (Б-142)', () => {
    const n = line([...ops2(), bot({ costPerCall: 0.05, reworkShare: 0.1 })]);
    const r = run(n);
    const e = evaluateRunEconomics(n, r, DEFAULT_ECONOMICS);
    expect(e.agentCost).toBe(0.05 * r.resources!.find((x) => x.id === 'bot')!.served);
    const plain = line([...ops2(), bot({ reworkShare: 0.1 })]);
    const e0 = evaluateRunEconomics(plain, run(plain), DEFAULT_ECONOMICS);
    expect('agentCost' in e0).toBe(false);
    expect(e.totalCost).toBeCloseTo(e0.totalCost + e.agentCost!, 9);
    // a pool agent without a rate — payroll 0 (a subscription is set through the rate)
    expect(payroll(n, 100, 1).lines.find((l) => l.id === 'bot')).toMatchObject({ rate: 0, rateKnown: true, cost: 0 });
    // a pool person without a rate still gets the teaching price; so does an agent with explicit executorType 'human'
    expect(payroll({ ...n, resources: [...ops2(), { ...bot(), executorType: 'human' }] }, 100, 1).lines.find((l) => l.id === 'bot')).toMatchObject({ rate: 1, rateKnown: false });
    expect(payroll({ ...n, resources: [...ops2(), { ...bot(), rate: 0.2 }] }, 100, 1).lines.find((l) => l.id === 'bot')!.cost).toBeCloseTo(20, 9);
    expect(payroll(n, 100, 1).lines.find((l) => l.id === 'op1')).toMatchObject({ rate: 1, rateKnown: false });
  });
});

describe('П3б.2 проверка, файл, контракт', () => {
  it('проверки словами: доли, сумма, шаг эскалации, эскалация на свой шаг, тип исполнителя', () => {
    const net = (a: SandboxResource['agent']) => line([...ops2(), bot(a)]);
    expect(poolAgentProblems(net({ escalateShare: 1, escalateTo: 'L2' })).join('|')).toMatch(/доля эскалации/);
    expect(poolAgentProblems(net({ reworkShare: -0.1 })).join('|')).toMatch(/доля переделки/);
    expect(poolAgentProblems(net({ reworkShare: 0.5, escalateShare: 0.5, escalateTo: 'L2' })).join('|')).toMatch(/≥ 100%/);
    expect(poolAgentProblems(net({ reworkShare: 0.5, escalateShare: 0.49, escalateTo: 'L2' }))).toEqual([]);
    expect(poolAgentProblems(net({ escalateShare: 0.2 })).join('|')).toMatch(/без шага людей/);
    expect(poolAgentProblems(net({ escalateShare: 0.2, escalateTo: 'NOPE' })).join('|')).toMatch(/не найден/);
    expect(poolAgentProblems(net({ escalateShare: 0.2, escalateTo: 'L1' })).join('|')).toMatch(/где работает сам агент/);
    expect(poolAgentProblems(net({ costPerCall: -1 })).join('|')).toMatch(/цена вызова/);
    expect(poolAgentProblems(line([{ id: 'op1', skills: { L1: 1, L2: 1 }, executorType: 'robot' as never }])).join('|')).toMatch(/тип исполнителя/);
    // the same texts are validateSandbox errors
    expect(errors(net({ escalateShare: 0.2 })).some((t) => /^исполнитель-агент «bot»/.test(t))).toBe(true);
    expect(errors(net({ escalateShare: 0.2, escalateTo: 'L2' }))).toEqual([]);
  });

  it('круг через файл и пакет сохраняет поля; схема пакета принимает; лишнее поле агента — ошибка формы', () => {
    const n = line([...ops2(), bot({ escalateShare: 0.2, escalateTo: 'L2', reworkShare: 0.1, costPerCall: 0.02, vendor: 'v', product: 'p', version: '2026.11' })]);
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.resources![3]).toEqual(n.resources![3]);
    const pkg = pkgOf(n);
    expect(checkPackageShape(pkg).ok).toBe(true);
    const broken = structuredClone(pkg) as unknown as { model: { resources: Array<{ agent: Record<string, unknown> }> } };
    broken.model.resources[3]!.agent['speedup'] = 2;
    expect(checkPackageShape(broken).ok).toBe(false);
    expect(() => importSandbox(exportSandbox({ ...n, resources: [{ ...bot(), executorType: 'robot' as never }] }))).toThrow(/executorType/);
    expect(() => importSandbox(exportSandbox({ ...n, resources: [bot({ reworkShare: 'x' as never })] }))).toThrow(/agent\.reworkShare/);
    // the clone is deep: editing the copy does not touch the source
    const c = addStation(n, 'L2');
    expect(c.resources![3]!.agent).toEqual(n.resources![3]!.agent);
    expect(c.resources![3]!.agent).not.toBe(n.resources![3]!.agent);
  });

  it('линтер: битый агент пула — L025 (error)', () => {
    const r = lintPackage(pkgOf(line([...ops2(), bot({ escalateShare: 0.2, version: '1' })])));
    expect(r.issues.filter((i) => i.code === 'L025_POOL_AGENT_BROKEN').map((i) => i.level)).toEqual(['error']);
    const ok = lintPackage(pkgOf(line([...ops2(), bot({ escalateShare: 0.2, escalateTo: 'L2', version: '1' })])));
    expect(ok.issues.some((i) => i.code === 'L025_POOL_AGENT_BROKEN')).toBe(false);
    // the per-performer outcome is not computed analytically — the load is honestly "not checked" (L014)
    expect(ok.issues.find((i) => i.code === 'L014_LOAD_NOT_CHECKED')?.text).toMatch(/агент пула с эскалацией или переделкой/);
    const plain = lintPackage(pkgOf(line([...ops2(), bot({ costPerCall: 1, version: '1' })], 2, [{ to: 'L2', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }])));
    expect(plain.issues.find((i) => i.code === 'L014_LOAD_NOT_CHECKED')?.text ?? '').not.toMatch(/агент пула/);
  });
});

describe('П3б.3 направления: только люди / только агенты / смешанно', () => {
  it('варианты: люди — без агента и с порядком раздачи без него; агенты — люди сняты с шагов агента, но остаются на L2', () => {
    const n = line([...ops2(), bot({ escalateShare: 0.2, escalateTo: 'L2' })]);
    n.stations[0]!.dispatch = { mode: 'priority', order: ['bot', 'op1', 'op2'] };
    const v = directionVariants(n);
    if (typeof v === 'string') throw new Error(v);
    expect(v.mixed).toBe(n);
    // without the agent there are no escalations — L2 is unreachable and goes away; sr (L2 only) goes away, op2 stays on L1
    expect(v.people.stations.map((s) => s.id)).toEqual(['L1']);
    expect(v.people.resources!.map((r) => [r.id, Object.keys(r.skills)])).toEqual([['op1', ['L1']], ['op2', ['L1']]]);
    expect(v.people.stations[0]!.dispatch).toEqual({ mode: 'priority', order: ['op1', 'op2'] });
    // op1 only had the L1 skill — gone; op2 stays on L2; sr — on L2
    expect(v.agents.resources!.map((r) => [r.id, Object.keys(r.skills)])).toEqual([['op2', ['L2']], ['sr', ['L2']], ['bot', ['L1']]]);
    expect(v.agents.stations[0]!.dispatch).toEqual({ mode: 'priority', order: ['bot'] });
    expect(errors(v.people)).toEqual([]);
    expect(errors(v.agents)).toEqual([]);
  });

  it('отказ словами: без агента; без людей рядом; шаг без исполнителя', () => {
    expect(directionVariants(line(ops2()))).toMatch(/нет исполнителя-агента/);
    expect(directionVariants(line([{ id: 'sr', skills: { L2: 1 } }, bot()]))).toMatch(/рядом с агентом нет людей/);
    // L2 is reachable by an ordinary edge; only the agent works on it — in "people only" the step is empty
    const n = line([{ id: 'op1', skills: { L1: 1 } }, { id: 'bot', skills: { L1: 2, L2: 2 }, executorType: 'agent' }], 2, [{ to: 'L2', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }]);
    expect(directionVariants(n)).toMatch(/«только люди»: на шаге «L2» не остаётся/);
  });

  it('вердикт: ни одно не лучше — «агент здесь не нужен»; иначе — лучшее', () => {
    expect(directionVerdict([{ direction: 'people', verdict: 'baseline', mean: 1 }, { direction: 'agents', verdict: 'worse', mean: 2 }, { direction: 'mixed', verdict: 'indistinguishable', mean: 1 }], 'leadMean', true)).toMatch(/^агент здесь не нужен/);
    // better, but below the threshold — this is stated; "not material" derived from "worse" keeps the previous text
    expect(directionVerdict([{ direction: 'people', verdict: 'indistinguishable', mean: 3 }, { direction: 'agents', verdict: 'immaterial', statVerdict: 'better', mean: 2.9 }, { direction: 'mixed', verdict: 'immaterial', statVerdict: 'better', mean: 2.95 }], 'leadMean', true)).toBe('агент здесь не нужен: «только агенты» и «смешанно» лучше «только люди» по leadMean, но не существенно (сдвиг меньше порога --min-effect)');
    expect(directionVerdict([{ direction: 'people', verdict: 'indistinguishable', mean: 3 }, { direction: 'agents', verdict: 'immaterial', statVerdict: 'worse', mean: 3.1 }, { direction: 'mixed', verdict: 'indistinguishable', mean: 3 }], 'leadMean', true)).toMatch(/^агент здесь не нужен: ни «только агенты»/);
    expect(directionVerdict([{ direction: 'people', verdict: 'indistinguishable', mean: 3 }, { direction: 'agents', verdict: 'better', mean: 2 }, { direction: 'mixed', verdict: 'immaterial', statVerdict: 'better', mean: 2.95 }], 'leadMean', true)).toMatch(/^лучше всего «только агенты»/);
    expect(directionVerdict([{ direction: 'people', verdict: 'baseline', mean: 3 }, { direction: 'agents', verdict: 'better', mean: 2 }, { direction: 'mixed', verdict: 'better', mean: 1 }], 'leadMean', true)).toMatch(/^лучше всего «смешанно».*также «только агенты»/);
    expect(directionVerdict([{ direction: 'people', verdict: 'baseline', mean: 3 }, { direction: 'agents', verdict: 'better', mean: 5 }, { direction: 'mixed', verdict: 'better', mean: 4 }], 'profit', false)).toMatch(/^лучше всего «только агенты»/);
  });

  it('ops directions: три строки в конверте, база — люди; быстрый агент лучше; без агента — refused', async () => {
    const n = line([...ops2(), bot({ escalateShare: 0.1, escalateTo: 'L2', costPerCall: 0.02, version: '1' }, 6)], 3);
    const doc = await opsDirections(exportSandbox(n), 'line.json', { net: 'line.json', out: '-', full: false, seed: 3, replications: 4, warmup: 100, horizon: 3000, metric: 'leadMean' });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    expect(doc.meta.tool).toBe('ops directions');
    const rows = doc.result!.rows;
    expect(rows.map((x) => x.direction)).toEqual(['people', 'agents', 'mixed']);
    expect(rows[0]!.label).toBe('только люди');
    expect(rows[2]!.mean).toBeLessThan(rows[0]!.mean);
    expect(doc.result!.verdict).toMatch(/^лучше всего/);
    // the materiality threshold reaches directions — 0 from the arguments, shown in the output; at 99 % "better" is withdrawn, the agent is "not needed"
    const zero = await opsDirections(exportSandbox(n), 'line.json', { net: 'line.json', out: '-', full: false, seed: 3, replications: 4, warmup: 100, horizon: 3000, metric: 'leadMean', minEffect: 0 });
    expect(zero.result!.materiality.minEffectPct).toBe(0);
    const hi = await opsDirections(exportSandbox(n), 'line.json', { net: 'line.json', out: '-', full: false, seed: 3, replications: 4, warmup: 100, horizon: 3000, metric: 'leadMean', minEffect: 99 });
    expect(hi.result!.materiality.minEffectPct).toBe(99);
    expect(hi.result!.rows[2]).toMatchObject({ verdict: 'immaterial', statVerdict: 'better' });
    expect(hi.result!.verdict).toBe('агент здесь не нужен: «только агенты» и «смешанно» лучше «только люди» по leadMean, но не существенно (сдвиг меньше порога --min-effect)');
    const no = await opsDirections(exportSandbox(line(ops2(), 2, [{ to: 'L2', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }])), 'p.json', { net: 'p.json', out: '-', full: false, seed: 3, replications: 2, warmup: 100, horizon: 1000 });
    expect(no.status).toBe('refused');
    expect(no.errors[0]!.code).toBe('E_DIRECTIONS');
  }, 120_000);
});

describe('Б-425: ops directions — единица чисел, как у ops compare (Б-413)', () => {
  const A = { net: 'line.json', out: '-', full: false, seed: 3, replications: 3, warmup: 100, horizon: 2000 };
  const withBot = (): SandboxNet => line([...ops2(), bot({ escalateShare: 0.1, escalateTo: 'L2', costPerCall: 0.02, version: '1' }, 6)], 3);
  it('прибыль — в валюте модели («₾ за окно»), числа те же, что без валюты («$ за окно»); время — «ед. времени»', async () => {
    const plain = withBot();
    const gel: SandboxNet = { ...withBot(), costs: { ...(plain.costs ?? {}), currency: '₾' } };
    const a = await opsDirections(exportSandbox(plain), 'line.json', { ...A, metric: 'profit' });
    const b = await opsDirections(exportSandbox(gel), 'line.json', { ...A, metric: 'profit' });
    expect([a.status, b.status]).toEqual(['ok', 'ok']);
    expect(a.result!.unit).toBe('$ за окно');
    expect(b.result!.unit).toBe('₾ за окно');
    expect(b.result!.rows.map((x) => [x.mean, x.diff, x.ciLo, x.ciHi])).toEqual(a.result!.rows.map((x) => [x.mean, x.diff, x.ciLo, x.ciHi]));
    const t = await opsDirections(exportSandbox(gel), 'line.json', { ...A, metric: 'leadMean' });
    expect(t.result!.unit).toBe('ед. времени');
  }, 120_000);
  it('CLI: строка журнала «… — в ₾ за окно», как у compare', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'b425-'));
    try {
      const f = join(dir, 'line.json');
      writeFileSync(f, exportSandbox({ ...withBot(), costs: { currency: '₾' } }));
      const lines: string[] = [];
      let out = '';
      expect(await opsMain(['directions', f, '--metric', 'profit', '--R', '3', '--warmup', '100', '--horizon', '2000'], (s) => lines.push(s), (s) => { out += s; })).toBe(0);
      expect(lines).toContain(`ops: ${scenarioMetric('profit').label} — в ₾ за окно`);
      expect(JSON.parse(out).result.unit).toBe('₾ за окно');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);
});
