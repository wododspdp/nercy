/**
 * An AI agent as the performer of a step (`agent.ts`).
 *
 * Known answers:
 *   • a network without an agent is the same object after expansion (the run is bit for bit);
 *   • an agent with speed k without rework and escalation = a step with serviceMean / k bit for bit (the same IEEE operation);
 *   • escalation of share p → a flow of p·λ to the people step (exact by visitRatios; DES ±3%);
 *   • rework q → a flow of λ / (1 − q) to the step (exact; DES ±3%); together with escalation — p·λ / (1 − q) to people;
 *   • assist: time × (1 − Σ share·fit·(1 − 1/speed)), bypass b: b + (1 − b)·m; a neutral one — bit for bit;
 *   • call price c → agentCost = c × step visits (bit for bit); without a price there is no key.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { toNetworkCfg, validateSandbox, exportSandbox, importSandbox, effectiveLambda, addStation, SANDBOX_SINK, type SandboxNet, type SandboxStation } from './sandbox.js';
import { expandAgents, assistFactor } from './agent.js';
import { evaluateRunEconomics, evaluateEconomics, DEFAULT_ECONOMICS } from './economics.js';
import { payroll } from './payroll.js';
import { checkPackageShape } from '../contract/validate.js';
import { migrate } from '../contract/migrate.js';
import { lintPackage } from '../contract/lint.js';
import { opsCompare } from '../cli/ops-more.js';

type St = Partial<SandboxStation>;
const one = (over: St = {}, lambda = 0.5): SandboxNet => ({
  source: { lambda, cv: 1 },
  stations: [{ id: 'S', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }], ...over }],
});
/** agent step A → exit; escalation — to the people step H */
const withHuman = (agent: SandboxStation['agent'], lambda = 1): SandboxNet => ({
  source: { lambda, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.2, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }], ...(agent ? { agent } : {}) },
    { id: 'H', serviceMean: 0.5, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});
const run = (n: SandboxNet, seed = 7, horizon = 20_000) => simulate(toNetworkCfg(n), { seed, warmup: 100, horizon });
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);
const pkgOf = (n: SandboxNet) => migrate(JSON.parse(exportSandbox(n)), { packageId: 'agent', createdAt: '2026-11-22T00:00:00Z' });

describe('П3а.1: агент на шаге (замена)', () => {
  it('сеть без агента — тот же объект после развёртки', () => {
    const n = withHuman(undefined);
    expect(expandAgents(n)).toBe(n);
  });

  it('агент со скоростью k без переделки и эскалации = шаг с serviceMean / k бит-в-бит', () => {
    for (const k of [2, 3, 0.5]) {
      const a = run(one({ agent: { speed: k } }));
      const b = run(one({ serviceMean: 0.1 / k }));
      expect(a).toEqual(b);
    }
    // control: speed really changes the run (the lock sees the difference)
    expect(run(one({ agent: { speed: 2 } }))).not.toEqual(run(one()));
    // speed 1 / no speed — as without an agent
    expect(run(one({ agent: {} }))).toEqual(run(one()));
  });

  it('эскалация доли p: поток на людей = p·λ (точно по маршруту; DES ±3%)', () => {
    const p = 0.3;
    const n = withHuman({ speed: 2, escalateShare: p, escalateTo: 'H' });
    expect(errors(n)).toEqual([]);
    const lam = effectiveLambda(expandAgents(n));
    expect(lam['H']).toBeCloseTo(p * 1, 12);
    expect(lam['A']).toBeCloseTo(1, 12);
    for (const seed of [3, 9]) {
      const r = run(n, seed, 60_000);
      const h = r.stations.find((s) => s.id === 'H')!.served / r.windowLen;
      expect(Math.abs(h - p) / p, `поток на людей ${h.toFixed(4)}`).toBeLessThan(0.03);
    }
  }, 120_000);

  it('переделка q: поток на шаг = λ / (1 − q); вместе с эскалацией — на людей p·λ / (1 − q)', () => {
    const q = 0.2; const p = 0.25;
    const n = withHuman({ speed: 2, reworkShare: q, escalateShare: p, escalateTo: 'H' });
    const lam = effectiveLambda(expandAgents(n));
    expect(lam['A']).toBeCloseTo(1 / (1 - q), 12);
    expect(lam['H']).toBeCloseTo(p / (1 - q), 12);
    // one rework, no escalation — the same formula
    expect(effectiveLambda(expandAgents(one({ agent: { reworkShare: q } })))['S']).toBeCloseTo(0.5 / (1 - q), 12);
    const r = run(n, 5, 60_000);
    const a = r.stations.find((s) => s.id === 'A')!.served / r.windowLen;
    const h = r.stations.find((s) => s.id === 'H')!.served / r.windowLen;
    expect(Math.abs(a - 1 / (1 - q)) * (1 - q)).toBeLessThan(0.03);
    expect(Math.abs(h - p / (1 - q)) / (p / (1 - q))).toBeLessThan(0.03);
  }, 120_000);

  it('доли по типам заявок у выходов: сумма у каждого типа сохраняется', () => {
    const n: SandboxNet = {
      source: { lambda: 1, cv: 1, classes: [{ id: 'X', share: 0.5, priority: 1 }, { id: 'Y', share: 0.5, priority: 1 }] },
      stations: [
        { id: 'A', serviceMean: 0.2, serviceCv: 1, servers: 1, agent: { reworkShare: 0.1, escalateShare: 0.2, escalateTo: 'H' },
          out: [{ to: 'H', prob: 0.5, probByClass: { X: 1, Y: 0 } }, { to: SANDBOX_SINK, prob: 0.5, probByClass: { X: 0, Y: 1 } }] },
        { id: 'H', serviceMean: 0.2, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    expect(errors(n)).toEqual([]);
    const out = expandAgents(n).stations[0]!.out;
    for (const c of ['X', 'Y']) expect(out.reduce((acc, e) => acc + (e.probByClass?.[c] ?? 0), 0)).toBeCloseTo(1, 12);
    expect(out.reduce((acc, e) => acc + e.prob, 0)).toBeCloseTo(1, 12);
    expect(errors(expandAgents(n))).toEqual([]);
  });

  it('проверки словами: доли, шаг эскалации, пул, повторы', () => {
    const bad = (a: SandboxStation['agent'], over: St = {}) => errors({ ...withHuman(a), stations: [{ ...withHuman(a).stations[0]!, ...over }, withHuman(a).stations[1]!] }).join(' | ');
    expect(bad({ speed: 0 })).toMatch(/скорость — число > 0/);
    expect(bad({ escalateShare: 0.2 })).toMatch(/эскалировать некуда/);
    expect(bad({ escalateShare: 0.2, escalateTo: 'NOPE' })).toMatch(/«NOPE» не найден/);
    expect(bad({ escalateShare: 0.2, escalateTo: 'A' })).toMatch(/на тот же шаг/);
    expect(bad({ reworkShare: 0.6, escalateShare: 0.5, escalateTo: 'H' })).toMatch(/≥ 100%/);
    expect(bad({ reworkShare: 0.5, escalateShare: 0.5, escalateTo: 'H' })).toMatch(/≥ 100%/);
    expect(bad({ reworkShare: 1 })).toMatch(/доля переделки/);
    expect(bad({ escalateShare: -0.1, escalateTo: 'H' })).toMatch(/доля эскалации/);
    expect(bad({ costPerCall: -1 })).toMatch(/цена вызова/);
    expect(bad({ reworkShare: 0.1 }, { out: [{ to: SANDBOX_SINK, prob: 1, retry: { maxAttempts: 2 } }] })).toMatch(/повторами на ребре/);
    expect(bad({ mode: 'assist' })).toMatch(/assist без подзадач/);
    expect(bad({ speed: 2, escalateShare: 0.1, escalateTo: 'H' })).toBe('');
    // together with approval / a stand-up meeting, on a pool step, at the entry with per-class times — a refusal in words
    const people = [{ id: 'P', skills: { A: 1 } }];
    expect(errors({ ...withHuman({ speed: 2, escalateShare: 0.1, escalateTo: 'H' }), resources: people, stations: [{ ...withHuman({ speed: 2, escalateShare: 0.1, escalateTo: 'H' }).stations[0]!, approval: { share: 0.5, by: 'P', mean: 0.1 } }, withHuman(undefined).stations[1]!] }).join()).toMatch(/согласованием или планёркой/);
    expect(errors({ ...withHuman({ speed: 2, escalateShare: 0.1, escalateTo: 'H' }), resources: people, stations: [{ ...withHuman({ speed: 2, escalateShare: 0.1, escalateTo: 'H' }).stations[0]!, staffedBy: 'pool' }, withHuman(undefined).stations[1]!] }).join()).toMatch(/пула людей не поддержан/);
    const cls = withHuman({ speed: 2, escalateShare: 0.1, escalateTo: 'H' });
    cls.source.classes = [{ id: 'X', share: 1, priority: 1, serviceMean: 0.3 }];
    expect(errors(cls).join()).toMatch(/своём времени у классов/);
    cls.source.classes = [{ id: 'X', share: 1, priority: 1 }];
    expect(errors(cls).join()).not.toMatch(/своём времени у классов/);
  });

  it('проверка до прогона: загрузка шага агента — по скорости агента (нет ложного «на грани»)', () => {
    const one9 = (agent?: SandboxStation['agent']): SandboxNet => ({ ...withHuman(agent, 9.6), stations: [withHuman(agent, 9.6).stations[0]!] });
    const warns = (n: SandboxNet) => validateSandbox(n).filter((i) => i.severity === 'warn').map((i) => i.text).join();
    expect(warns(one9())).toMatch(/ρ=0\.96/);
    expect(warns(one9({ speed: 3 }))).not.toMatch(/ρ=/);
  });

  it('копия сети (правка конструктора) не делит агента, подзадачи и пригодность с оригиналом', () => {
    const n = withHuman({ speed: 2, escalateShare: 0.1, escalateTo: 'H' });
    n.stations[0]!.subtasks = [{ id: 'a', timeShare: 1 }];
    n.stations[0]!.agentFit = { bypassShare: 0.1 };
    const next = addStation(n, 'H');
    next.stations[0]!.agent!.speed = 9;
    next.stations[0]!.subtasks![0]!.timeShare = 0.5;
    next.stations[0]!.agentFit!.bypassShare = 0.9;
    expect(n.stations[0]!.agent!.speed).toBe(2);
    expect(n.stations[0]!.subtasks![0]!.timeShare).toBe(1);
    expect(n.stations[0]!.agentFit!.bypassShare).toBe(0.1);
  });
});

describe('П3а.2: усиление — подзадачи и пригодность', () => {
  const subtasks = [
    { id: 'draft', timeShare: 0.6, kind: 'draft' as const, executor: 'agent' as const, fit: 0.5 },
    { id: 'decide', timeShare: 0.4, kind: 'decide' as const, executor: 'human' as const },
  ];

  it('время × m, m = 1 − Σ share·fit·(1 − 1/speed) — бит-в-бит с шагом serviceMean·m', () => {
    const a = run(one({ agent: { mode: 'assist', speed: 4 }, subtasks }));
    const b = run(one({ serviceMean: 0.1 * (1 - 0.6 * 0.5 * (1 - 1 / 4)) }));
    expect(a).toEqual(b);
    expect(assistFactor(one({ agent: { mode: 'assist', speed: 4 }, subtasks }).stations[0]!)).toBeCloseTo(0.775, 12);
    // the agent takes either as well; human — no
    expect(assistFactor(one({ agent: { mode: 'assist', speed: 2 }, subtasks: [{ id: 'x', timeShare: 1, executor: 'either' }] }).stations[0]!)).toBe(0.5);
    expect(assistFactor(one({ agent: { mode: 'assist', speed: 2 }, subtasks: [{ id: 'x', timeShare: 1 }] }).stations[0]!)).toBe(1);
  });

  it('обход b: m_eff = b + (1 − b)·m; обход 1 и подзадачи без агента — бит-в-бит как без агента', () => {
    const st = one({ agent: { mode: 'assist', speed: 4 }, subtasks, agentFit: { bypassShare: 0.5 } }).stations[0]!;
    expect(assistFactor(st)).toBeCloseTo(0.5 + 0.5 * 0.775, 12);
    expect(run(one({ agent: { mode: 'assist', speed: 4 }, subtasks, agentFit: { bypassShare: 1 } }))).toEqual(run(one({ subtasks })));
    expect(run(one({ agent: { mode: 'assist', speed: 4 }, subtasks: [{ id: 'h', timeShare: 1, executor: 'human' }] }))).toEqual(run(one()));
  });

  it('подзадачи без агента физику не меняют; проверки долей', () => {
    expect(run(one({ subtasks }))).toEqual(run(one()));
    expect(errors(one({ subtasks }))).toEqual([]);
    expect(errors(one({ subtasks: [{ id: 'a', timeShare: 0.5 }, { id: 'b', timeShare: 0.4 }] })).join()).toMatch(/Σ timeShare = 0\.9000 ≠ 1/);
    expect(errors(one({ subtasks: [{ id: 'a', timeShare: 0.5 }, { id: 'a', timeShare: 0.5 }] })).join()).toMatch(/«a» повторяется/);
    expect(errors(one({ subtasks: [{ id: 'a', timeShare: 1, fit: 1.5 }] })).join()).toMatch(/пригодность агента — от 0 до 1/);
    expect(errors(one({ subtasks: [{ id: 'a', timeShare: 1.5 }] })).join()).toMatch(/доля времени — от 0 до 1/);
    expect(errors(one({ agentFit: { bypassShare: 2 } })).join()).toMatch(/доля обхода/);
  });
});

describe('П3а: линтер, файл, схема', () => {
  it('L023: Σ timeShare ≠ 1 — ошибка; = 1 — молчит', () => {
    const codes = (n: SandboxNet) => lintPackage(pkgOf(n)).issues.map((i) => i.code);
    expect(codes(one({ subtasks: [{ id: 'a', timeShare: 0.5 }, { id: 'b', timeShare: 0.4 }] }))).toContain('L023_SUBTASKS_NOT_ONE');
    expect(codes(one({ subtasks: [{ id: 'a', timeShare: 0.5 }, { id: 'b', timeShare: 0.5 }] }))).not.toContain('L023_SUBTASKS_NOT_ONE');
    const l = lintPackage(pkgOf(one({ subtasks: [{ id: 'a', timeShare: 0.3 }] }))).issues.find((i) => i.code === 'L023_SUBTASKS_NOT_ONE')!;
    expect(l).toMatchObject({ level: 'error', path: '/model/stations/0' });
  });

  it('L024: битый агент — ошибка; загрузка шага агента — по развёрнутой сети', () => {
    const r = lintPackage(pkgOf(withHuman({ escalateShare: 0.2 })));
    expect(r.issues.filter((i) => i.code === 'L024_AGENT_BROKEN').map((i) => i.level)).toEqual(['error']);
    // λ 9.6 on a 0.2 step with 2 seats: with people ρ = 0.96 (on the edge), with an agent ×3 — ρ = 0.32: no warning
    const slow = lintPackage(pkgOf({ ...withHuman(undefined, 9.6), stations: [withHuman(undefined, 9.6).stations[0]!] }));
    expect(slow.issues.some((i) => i.code === 'L006_OVERLOAD')).toBe(true);
    const fast = lintPackage(pkgOf({ ...withHuman({ speed: 3 }, 9.6), stations: [withHuman({ speed: 3 }, 9.6).stations[0]!] }));
    expect(fast.issues.some((i) => i.code === 'L006_OVERLOAD')).toBe(false);
  });

  it('поля переживают круг через файл и проходят схему; лишнее поле агента — ошибка формы', () => {
    const n = withHuman({ mode: 'replace', speed: 2, costPerCall: 0.05, reworkShare: 0.1, escalateShare: 0.2, escalateTo: 'H', vendor: 'v', product: 'p', version: '1' });
    n.stations[0]!.subtasks = [{ id: 'a', timeShare: 0.7, executor: 'agent', fit: 0.9, kind: 'draft', label: 'черновик' }, { id: 'b', timeShare: 0.3 }];
    n.stations[0]!.agentFit = { inputKind: 'digital', errorCost: 5, hasRulesKb: true, bypassShare: 0.1, bypassReason: 'привычка' };
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.stations[0]!.agent).toEqual(n.stations[0]!.agent);
    expect(back.stations[0]!.subtasks).toEqual(n.stations[0]!.subtasks);
    expect(back.stations[0]!.agentFit).toEqual(n.stations[0]!.agentFit);
    const pkg = pkgOf(n);
    expect(checkPackageShape(pkg).ok).toBe(true);
    const broken = structuredClone(pkg) as unknown as { model: { stations: Array<{ agent: Record<string, unknown> }> } };
    broken.model.stations[0]!.agent['speedup'] = 2;
    expect(checkPackageShape(broken).ok).toBe(false);
    expect(() => importSandbox(exportSandbox({ ...n, stations: [{ ...n.stations[0]!, agent: { mode: 'auto' as never } }, n.stations[1]!] }))).toThrow(/agent\.mode/);
  });
});

describe('П3а.3: деньги и сравнение', () => {
  it('цена вызова c → agentCost = c × проходов шага; без цены — ключа нет', () => {
    const n = withHuman({ speed: 2, reworkShare: 0.2, costPerCall: 0.05 });
    const r = run(n, 3, 5_000);
    const e = evaluateRunEconomics(n, r, DEFAULT_ECONOMICS);
    expect(e.agentCost).toBe(0.05 * r.stations.find((s) => s.id === 'A')!.served);
    const plain = withHuman({ speed: 2, reworkShare: 0.2 });
    const e0 = evaluateRunEconomics(plain, run(plain, 3, 5_000), DEFAULT_ECONOMICS);
    expect('agentCost' in e0).toBe(false);
    // the same physics: costs with the price = without the price + agentCost
    expect(e.totalCost).toBeCloseTo(e0.totalCost + e.agentCost!, 9);
    // the mean over replications also includes the call price; without a price — no key
    const reps = [run(n, 3, 5_000), run(n, 4, 5_000)];
    const avg = evaluateEconomics(n, reps, DEFAULT_ECONOMICS);
    expect(avg.agentCost).toBeCloseTo((0.05 * reps[0]!.stations[0]!.served + 0.05 * reps[1]!.stations[0]!.served) / 2, 9);
    expect('agentCost' in evaluateEconomics(plain, reps, DEFAULT_ECONOMICS)).toBe(false);
  });

  it('ФОТ: слот агента без ставки — 0 (не учебная цена прибора); со ставкой — по ставке', () => {
    const n = withHuman({ speed: 2 });
    const a = payroll(n, 100, 1).lines.find((l) => l.id === 'A')!;
    expect(a).toMatchObject({ rate: 0, rateKnown: true, cost: 0 });
    const paid = payroll({ ...n, stations: [{ ...n.stations[0]!, rate: 0.3 }, n.stations[1]!] }, 100, 1).lines.find((l) => l.id === 'A')!;
    expect(paid.cost).toBeCloseTo(2 * 100 * 0.3, 9);
    expect(payroll(withHuman(undefined), 100, 1).lines.find((l) => l.id === 'A')).toMatchObject({ rate: 1, rateKnown: false });
  });

  it('ops compare: люди / агент / гибрид — три строки, агент быстрее людей', async () => {
    // people: one step, 2 people at 0.2 h, λ 3 → ρ = 0.3; the people step H is unreachable without escalation — it is absent
    const people: SandboxNet = { ...withHuman(undefined, 3), stations: [withHuman(undefined, 3).stations[0]!] };
    const agent = structuredClone(people);
    agent.stations[0]!.agent = { speed: 4, costPerCall: 0.02 };
    const hybrid = withHuman({ speed: 4, costPerCall: 0.02, escalateShare: 0.2, escalateTo: 'H' }, 3);
    const files = [['people.json', people], ['agent.json', agent], ['hybrid.json', hybrid]] as const;
    const doc = await opsCompare(files.map(([file, n]) => ({ file, text: exportSandbox(n) })), { net: 'people.json', out: '-', full: false, seed: 3, replications: 4, warmup: 100, horizon: 3000, metric: 'leadMean' });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const rows = doc.result!.rows;
    expect(rows.map((x) => x.file)).toEqual(['people.json', 'agent.json', 'hybrid.json']);
    expect(rows[1]!.verdict).toBe('better');
    expect(rows[1]!.mean).toBeLessThan(rows[0]!.mean);
    // hybrid: 20% goes to people (0.5 h) — longer than the pure agent
    expect(rows[2]!.mean).toBeGreaterThan(rows[1]!.mean);
    // money: the same physics, a call costs 1 more → profit is lower by exactly 1 × step visits (≈ λ·window), the verdict is "worse"
    const pricey = structuredClone(agent);
    pricey.stations[0]!.agent!.costPerCall = 1.02;
    const money = await opsCompare([{ file: 'agent.json', text: exportSandbox(agent) }, { file: 'pricey.json', text: exportSandbox(pricey) }], { net: 'agent.json', out: '-', full: false, seed: 3, replications: 4, warmup: 100, horizon: 3000, metric: 'profit' });
    expect(money.status, JSON.stringify(money.errors)).toBe('ok');
    const [m0, m1] = money.result!.rows;
    expect(m1!.verdict).toBe('worse');
    expect(Math.abs((m0!.mean - m1!.mean) - 3 * 2900) / (3 * 2900)).toBeLessThan(0.03);
  }, 120_000);
});
