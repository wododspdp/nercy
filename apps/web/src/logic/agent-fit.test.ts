/**
 * `ops agent-fit` (`agent-fit.ts`): every step gets a class with reasons. Known answers come from an INDEPENDENT
 * calculation:
 *   • M/M/1 (λ = 0.8, τ = 1): the only step is the constraint; the "3 times faster" probe removes W = 1/(μ − λ):
 *     5 → 1/(3 − 0.8) = 0.4545 (queueing theory), the class is an agent candidate;
 *   • a Jackson tandem A (ρ = 0.01) → B (ρ = 0.9): speeding up the NON-constraint A changes neither throughput
 *     (throughput = λ) nor lead time (shift = 1/(μA − λ) − 1/(3μA − λ) ≈ 0.013 out of 18) → "the agent will not pay
 *     off"; B is the constraint (shift ≈ 17.1);
 *   • M/G/1, cv = 2: "formalize first"; the "after the procedure" twin (cv → 0.6) removes waiting according to
 *     Pollaczek–Khinchine: Wq = ρτ(1 + cv²)/(2(1 − ρ)) — 5.83 → 1.59;
 *   • OVERPRODUCTION, the tandem "fast producer → slow approver": with an agent the output throughput equals the
 *     approver's capacity (1/τ = 1.25) and the approver's queue grows as (λ − μ)·t; a WIP limit keeps the queue ≤ the
 *     limit at the same throughput;
 *   • signal thresholds — at their boundaries (these are the lines the mutation checks target);
 *   • gate: without tags — a "hypothesis" and a "what to measure" list; with "measured" tags — not a hypothesis.
 * The input is a model in the constructor's network format (the same object the engine reads); the config is the real
 * contract/agent-fit.json.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SANDBOX_SINK, validateSandbox, type SandboxNet, type SandboxStation } from './sandbox.js';
import { setMark } from './param-marks.js';
import {
  agentFit, bandOf, deltaOf, exceptionFlow, exceptionPrice, flowTo, formalizeTwin, gainOf, gainOrder, inputTwin, isBackEdge, parseAgentFitConfig, reaches, signalVerdict, speedTwin, stepCapacity, stepSignals, stepTime,
  type AgentFitConfig, type AgentFitReport, type StepFit,
} from './agent-fit.js';

const RAW = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contract/agent-fit.json', import.meta.url)), 'utf8')) as Record<string, unknown>;
const CFG = parseAgentFitConfig(RAW) as AgentFitConfig;

// the test steps are information work (agentFit.physical: false): without it agent-fit names no candidate — tested separately below
const st = (id: string, mean: number, cv: number, out: SandboxStation['out'], extra: Partial<SandboxStation> = {}): SandboxStation => ({ id, serviceMean: mean, serviceCv: cv, shape: 'gamma', servers: 1, out, agentFit: { physical: false }, ...extra });
const netOf = (lambda: number, stations: SandboxStation[], extra: Partial<SandboxNet> = {}): SandboxNet => ({ source: { lambda, cv: 1, shape: 'gamma' }, stations, ...extra });
const ok = (n: SandboxNet): SandboxNet => { expect(validateSandbox(n, { horizon: 1000, replications: 2, eventBudget: Infinity }).filter((i) => i.severity === 'error')).toEqual([]); return n; };
const fit = (n: SandboxNet, o: { R?: number; warmup?: number; horizon: number; seed?: number; config?: AgentFitConfig }): AgentFitReport => {
  const r = agentFit(ok(n), { seed: o.seed ?? 7, R: o.R ?? 10, warmup: o.warmup ?? 500, horizon: o.horizon, metric: 'leadMean', config: o.config ?? CFG });
  if ('refused' in r) throw new Error(r.refused);
  return r;
};
const exceptionFlowOf = (n: SandboxNet) => exceptionFlow(n, CFG, []);
const step = (r: AgentFitReport, id: string): StepFit => r.steps.find((s) => s.id === id)!;
const near = (x: number, want: number, rel: number): void => { expect(Math.abs(x - want) / Math.abs(want), `${x} против ${want}`).toBeLessThan(rel); };

describe('U4-A: конфиг порогов', () => {
  it('настоящий contract/agent-fit.json читается; у каждого раздела — обоснование (note)', () => {
    expect('error' in parseAgentFitConfig(RAW)).toBe(false);
    for (const k of ['chaos', 'deterministic', 'constraint', 'volume', 'formalize', 'script', 'agent', 'overproduction', 'gate', 'run']) expect(String((RAW[k] as { note?: string }).note ?? '').length, k).toBeGreaterThan(40);
  });
  it('битый конфиг — отказ словами: не тот вид, нет порога, полосы пересекаются, вилка наизнанку', () => {
    expect(parseAgentFitConfig({ ...RAW, kind: 'x' })).toHaveProperty('error');
    expect((parseAgentFitConfig({ ...RAW, chaos: { ...(RAW['chaos'] as object), cvHigh: undefined } }) as { error: string }).error).toMatch(/chaos\.cvHigh/);
    expect((parseAgentFitConfig({ ...RAW, deterministic: { cvMax: 1.5, maxReworkShare: 0.03 } }) as { error: string }).error).toMatch(/пересекаются/);
    expect((parseAgentFitConfig({ ...RAW, agent: { ...(RAW['agent'] as object), speed: { value: 3, lo: 4, hi: 6 } } }) as { error: string }).error).toMatch(/agent\.speed/);
    expect((parseAgentFitConfig({ ...RAW, gate: { keyFields: [], minMeasuredShare: 1 } }) as { error: string }).error).toMatch(/keyFields/);
  });
});

describe('U4-A: признаки шага и пороги классификации (без прогона)', () => {
  const one = (cv: number, out: SandboxStation['out'], extra: Partial<SandboxNet> = {}, more: SandboxStation[] = []): SandboxNet => netOf(0.5, [st('X', 1, cv, out), ...more], extra);
  const verdict = (n: SandboxNet, id = 'X') => signalVerdict(stepSignals(n, n.stations.find((s) => s.id === id)!, CFG), CFG);
  const sink = [{ to: SANDBOX_SINK, prob: 1 }];

  it('разброс: cv выше порога — «не оформлено»; ровно на пороге — работа с суждением', () => {
    expect(verdict(one(1.26, sink))).toMatchObject({ chaos: ['cv'], unformalized: true, deterministic: false });
    expect(verdict(one(1.25, sink))).toMatchObject({ chaos: [], unformalized: false, deterministic: false });
    expect(verdict(one(1.26, sink)).reasons.join(' ')).toMatch(/cv 1,26.*выше порога 1,25/);
  });
  it('детерминированность: cv ≤ 0,3 и маршрут однозначен; cv 0,31 — уже суждение', () => {
    expect(verdict(one(0.3, sink))).toMatchObject({ chaos: [], unformalized: false, deterministic: true });
    expect(verdict(one(0.31, sink))).toMatchObject({ unformalized: false, deterministic: false });
  });
  it('возвраты: петля на себя и возврат выше по потоку — доля возвратов; порог 0,15', () => {
    const loop = (p: number): SandboxNet => one(0.8, [{ to: SANDBOX_SINK, prob: 1 - p }, { to: 'X', prob: p }]);
    expect(stepSignals(loop(0.2), loop(0.2).stations[0]!, CFG)).toMatchObject({ reworkShare: 0.2, selfShare: 0.2, returnShare: 0, returnTo: [] });
    expect(verdict(loop(0.15)).chaos).toEqual(['rework']);
    expect(verdict(loop(0.14)).chaos).toEqual([]);
    // a return to an upstream step: Y → X → Y
    const up = netOf(0.3, [st('Y', 1, 0.8, [{ to: 'X', prob: 1 }]), st('X', 1, 0.8, [{ to: SANDBOX_SINK, prob: 0.7 }, { to: 'Y', prob: 0.3 }])]);
    expect(stepSignals(up, up.stations[1]!, CFG).reworkShare).toBeCloseTo(0.3, 12);
    expect(stepSignals(up, up.stations[0]!, CFG).reworkShare).toBe(0); // forward — not a return
    // a return BACK is a sign of the input (boundaries), not of rework on the step
    expect(stepSignals(up, up.stations[1]!, CFG)).toMatchObject({ selfShare: 0, returnTo: [{ to: 'Y', share: 0.3 }] });
    expect(verdict(up, 'X').chaos).toEqual(['input-returns']);
    const up9 = netOf(0.3, [st('Y', 1, 0.8, [{ to: 'X', prob: 1 }]), st('X', 1, 0.8, [{ to: SANDBOX_SINK, prob: 0.91 }, { to: 'Y', prob: 0.09 }])]);
    expect(verdict(up9, 'X').chaos).toEqual([]); // 9 % < the 10 % threshold
    expect(reaches(up, 'Y', 'X')).toBe(true);
    // with returns above the allowed level a step is not "deterministic", even with constant time
    expect(verdict(one(0.1, [{ to: SANDBOX_SINK, prob: 0.9 }, { to: 'X', prob: 0.1 }])).deterministic).toBe(false);
  });
  it('ветвление: три ветки почти поровну БЕЗ правила — хаос; те же доли по типу заявки — маршрут задан данными', () => {
    const tails = [st('A', 1, 0.2, sink), st('B', 1, 0.2, sink), st('C', 1, 0.2, sink)];
    const free = one(0.2, [{ to: 'A', prob: 0.35 }, { to: 'B', prob: 0.33 }, { to: 'C', prob: 0.32 }], {}, tails);
    const v = verdict(free);
    expect(v).toMatchObject({ chaos: ['branching'], unformalized: true });
    expect(v.reasons.join(' ')).toMatch(/3 ветки почти поровну \(A 0,35 \/ B 0,33 \/ C 0,32\)/);
    const byClass: SandboxNet = { ...one(0.2, [{ to: 'A', prob: 0.35, classes: ['a'] }, { to: 'B', prob: 0.33, classes: ['b'] }, { to: 'C', prob: 0.32, classes: ['c'] }], {}, tails) };
    byClass.source = { ...byClass.source, classes: [{ id: 'a', share: 0.35, priority: 1 }, { id: 'b', share: 0.33, priority: 1 }, { id: 'c', share: 0.32, priority: 1 }] };
    expect(verdict(byClass)).toMatchObject({ chaos: [], deterministic: true });
    // uneven shares (0.8 / 0.1 / 0.1) — not "almost even"
    expect(verdict(one(0.8, [{ to: 'A', prob: 0.8 }, { to: 'B', prob: 0.1 }, { to: 'C', prob: 0.1 }], {}, tails)).chaos).toEqual([]);
    // two even branches — below branchMin
    expect(verdict(one(0.8, [{ to: 'A', prob: 0.5 }, { to: 'B', prob: 0.5 }], {}, tails.slice(0, 2))).chaos).toEqual([]);
    // branching without a rule — not a "deterministic" step even with constant time
    expect(verdict(one(0.1, [{ to: 'A', prob: 0.5 }, { to: 'B', prob: 0.5 }], {}, tails.slice(0, 2))).deterministic).toBe(false);
  });
  it('много исключений: три мелкие ветки (< 10 %) без правила', () => {
    const tails = ['A', 'B', 'C', 'D'].map((id) => st(id, 1, 0.2, sink));
    expect(verdict(one(0.8, [{ to: 'A', prob: 0.85 }, { to: 'B', prob: 0.05 }, { to: 'C', prob: 0.05 }, { to: 'D', prob: 0.05 }], {}, tails)).chaos).toEqual(['exceptions']);
    expect(verdict(one(0.8, [{ to: 'A', prob: 0.9 }, { to: 'B', prob: 0.05 }, { to: 'C', prob: 0.05 }], {}, tails.slice(0, 3))).chaos).toEqual([]);
  });
  it('обход регламента: метка ребра объявлена обходом (costs.bypass) — доля обхода; необъявленная метка — не обход', () => {
    const out = [{ to: SANDBOX_SINK, prob: 0.9 }, { to: SANDBOX_SINK, prob: 0.1, tag: 'skip' }];
    const decl = one(0.8, out, { costs: { bypass: { skip: { label: 'без акта' } } } as never });
    expect(stepSignals(decl, decl.stations[0]!, CFG).bypassShare).toBeCloseTo(0.1, 12);
    expect(verdict(decl).chaos).toEqual(['bypass']);
    expect(verdict(one(0.8, out)).chaos).toEqual([]);
    const low = one(0.8, [{ to: SANDBOX_SINK, prob: 0.96 }, { to: SANDBOX_SINK, prob: 0.04, tag: 'skip' }], { costs: { bypass: { skip: {} } } as never });
    expect(verdict(low).chaos).toEqual([]);
  });
  it('смесь классов: два ровных типа с разным временем — разброс шага от смеси (независимо: моменты смеси)', () => {
    const n = one(0.2, sink);
    n.source = { ...n.source, classes: [{ id: 'fast', share: 0.5, priority: 1, serviceMean: 0.2, serviceCv: 0.2 }, { id: 'slow', share: 0.5, priority: 1, serviceMean: 1.8, serviceCv: 0.2 }] };
    const t = stepTime(n, n.stations[0]!);
    // by hand: m = 1; E[S²] = 0.5·0.04·1.04 + 0.5·3.24·1.04 = 1.7056; var = 0.7056; between = 0.5·0.04 + 0.5·3.24 − 1 = 0.64
    expect(t.mean).toBeCloseTo(1, 12);
    expect(t.cv).toBeCloseTo(Math.sqrt(0.7056), 10);
    expect(t.mixShare).toBeCloseTo(0.64 / 0.7056, 10);
    expect(verdict(n)).toMatchObject({ chaos: ['class-mix'], unformalized: true });
    // the between-types share is below the threshold — not a mix
    n.source.classes = [{ id: 'fast', share: 0.5, priority: 1, serviceMean: 0.9, serviceCv: 0.8 }, { id: 'slow', share: 0.5, priority: 1, serviceMean: 1.1, serviceCv: 0.8 }];
    expect(verdict(n).chaos).toEqual([]);
  });
  it('подзадачи без «решить/набросать» — суждения нет: детерминированный и при cv 0,6', () => {
    const n = one(0.6, sink);
    n.stations[0]!.subtasks = [{ id: 'a', timeShare: 0.5, kind: 'search' }, { id: 'b', timeShare: 0.5, kind: 'other' }];
    expect(verdict(n).deterministic).toBe(true);
    n.stations[0]!.subtasks = [{ id: 'a', timeShare: 0.5, kind: 'decide' }, { id: 'b', timeShare: 0.5, kind: 'other' }];
    expect(verdict(n).deterministic).toBe(false);
  });
  it('мощность шага: люди ÷ время; смены — в среднем по периоду', () => {
    const n = netOf(1, [st('X', 0.5, 1, sink, { servers: 2 }), st('Y', 0.25, 1, sink, { servers: 4, staffing: { period: 24, steps: [{ until: 12, servers: 4 }, { until: 24, servers: 0 }] } })]);
    expect(stepCapacity(n, n.stations[0]!).perTime).toBeCloseTo(4, 12);
    expect(stepCapacity(n, n.stations[1]!).perTime).toBeCloseTo(8, 12);
  });
  it('парная разность: существенно — ДИ без нуля И сдвиг ≥ порога; знак — по смыслу метрики', () => {
    const b = [10, 11, 9, 10, 10.5];
    expect(deltaOf(b.map((x) => x - 2), b, true, 5).verdict).toBe('better');
    expect(deltaOf(b.map((x) => x - 2), b, false, 5).verdict).toBe('worse');
    expect(deltaOf(b.map((x) => x - 0.2), b, true, 5).verdict).toBe('same'); // 2 % < 5 %
    expect(deltaOf(b.map((x, i) => x + (i % 2 === 0 ? 3 : -3)), b, true, 5).verdict).toBe('same'); // the CI crosses zero
    expect(bandOf([1, 2, 3]).value).toBe(2);
  });
  it('двойники не трогают базу', () => {
    const n = one(2, [{ to: SANDBOX_SINK, prob: 0.8 }, { to: 'X', prob: 0.2 }]);
    const snap = JSON.stringify(n);
    const f = formalizeTwin(n, 'X', CFG);
    expect(typeof f).not.toBe('string');
    const fx = (f as { net: SandboxNet }).net.stations[0]!;
    expect(fx.serviceCv).toBeCloseTo(0.6, 12);
    expect(fx.out.find((e) => e.to === 'X')!.prob).toBeCloseTo(0.1, 12);
    expect(fx.out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 12);
    expect(speedTwin(n, 'X', 3).net.stations[0]!.serviceMean).toBeCloseTo(1 / 3, 12);
    expect(JSON.stringify(n)).toBe(snap);
  });
});

describe('U4-A: классы на маленьких моделях — независимый счёт (теория очередей)', () => {
  it('M/M/1: шаг — ограничение, проба ×3 снимает 1/(μ−λ) − 1/(3μ−λ) = 4,545; кандидат на агента; числа агента — допущения', () => {
    const r = fit(netOf(0.8, [st('X', 1, 1, [{ to: SANDBOX_SINK, prob: 1 }])]), { horizon: 20500 });
    const x = step(r, 'X');
    expect(x.class).toBe('agent-candidate');
    expect(x.constraint.now).toBe(true);
    near(r.base.lead.value, 5, 0.12);
    near(-x.constraint.probe!.lead.value, 5 - 1 / 2.2, 0.12);
    expect(x.constraint.probe!.throughput.verdict).toBe('same'); // throughput = λ both before and after (a stable queue)
    expect(r.topConstraint).toBe('X');
    expect(x.agent!.numbers.every((n) => n.status === 'assumed' && n.lo <= n.value && n.value <= n.hi)).toBe(true);
    expect(x.agent!.variants[0]!.gain!.verdict).toBe('better');
    expect(x.action.kind).toBe('agent');
    expect(r.text.join('\n')).toMatch(/КАНДИДАТ НА АГЕНТА/);
    expect(r.text.join('\n')).toMatch(/числа агента — ДОПУЩЕНИЯ/);
  }, 240_000);

  it('тандем A (не ограничение) → B (ограничение): ускорение A не меняет ни поток, ни время → «агент не окупится», показано прогоном', () => {
    const lam = 0.5;
    const r = fit(netOf(lam, [st('A', 0.02, 1, [{ to: 'B', prob: 1 }]), st('B', 1.8, 1, [{ to: SANDBOX_SINK, prob: 1 }])]), { horizon: 40500 });
    const a = step(r, 'A'); const b = step(r, 'B');
    // theory (Jackson network): W = 1/(μA − λ) + 1/(μB − λ)
    const wA = (tau: number): number => 1 / (1 / tau - lam);
    near(r.base.lead.value, wA(0.02) + wA(1.8), 0.2);
    expect(a.class).toBe('no-gain');
    expect(a.constraint).toMatchObject({ now: false, after: null });
    const pa = a.constraint.probe!;
    expect(pa.verdict).toBe('same');
    expect(pa.throughput.verdict).toBe('same');
    expect(Math.abs(pa.throughput.value)).toBeLessThan(0.01 * lam); // throughput = λ: a non-constraint does not move it
    expect(Math.abs(pa.lead.value - (wA(0.02 / 3) - wA(0.02)))).toBeLessThan(0.004); // the lead-time shift ≈ −0.0135 out of 18 (the tolerance is narrower than the shift itself)
    expect(pa.lead.value).toBeLessThan(0);
    expect(a.reasons.join(' ')).toMatch(/не ограничение и не станет им.*итог не меняется/);
    expect(a.agent).toBeUndefined();
    expect(b.class).toBe('agent-candidate');
    expect(b.constraint.now).toBe(true);
    near(-b.constraint.probe!.lead.value, wA(1.8) - wA(0.6), 0.2);
    expect(r.topConstraint).toBe('B');
    // report order — by the expected gain for the process: B first, "will not pay off" last
    expect(r.steps.map((s) => s.id)).toEqual(['B', 'A']);
    expect(r.steps.map((s) => s.rank)).toEqual([1, 2]);
  }, 300_000);

  it('детерминированный шаг перед ограничением — «хватит правила/скрипта»: выигрыш скрипта посчитан, агент не даёт больше', () => {
    const r = fit(netOf(0.5, [st('S', 0.1, 0.1, [{ to: 'B', prob: 1 }]), st('B', 1.6, 1, [{ to: SANDBOX_SINK, prob: 1 }])]), { horizon: 20500, R: 6 });
    const s = step(r, 'S');
    expect(s.class).toBe('rule-or-script');
    expect(s.action.kind).toBe('script');
    expect(s.action.gain).not.toBeNull();
    expect(s.action.gain!.throughput.verdict).toBe('same');
    expect(s.scriptVsAgent!.diff!.verdict).not.toBe('better');
    expect(s.scriptVsAgent!.text).toMatch(/не даёт процессу больше скрипта/);
    // the freed-up work — by the formula: λτ(1 − 1/20) = 0.05·0.95
    expect(s.action.notes.join(' ')).toMatch(/освобождается ≈ 0,0475 человеко-ед/);
    expect(s.agent).toBeUndefined();
  }, 240_000);

  it('M/G/1 с cv = 2 — «сначала оформить»: двойник после регламента снимает ожидание по Поллачеку—Хинчину', () => {
    const lam = 0.7;
    const n = netOf(lam, [{ id: 'X', serviceMean: 1, serviceCv: 2, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }]); // the time distribution is lognormal
    const r = fit(n, { horizon: 60500, R: 12 });
    const x = step(r, 'X');
    expect(x.class).toBe('formalize-first');
    expect(x.chaos).toEqual(['cv']);
    expect(x.action.kind).toBe('formalize');
    const wq = (cv: number): number => lam * (1 + cv * cv) / (2 * (1 - lam));
    near(-x.action.gain!.lead.value, wq(2) - wq(0.6), 0.25);
    expect(x.action.gain!.verdict).toBe('better');
    expect(x.action.notes.join(' ')).toMatch(/разброс шага 2 → 0,6 \(допущение об эффекте регламента\)/);
    expect(x.agent).toBeUndefined(); // an agent is not tried on an unformalized step
    expect(x.reasons.join(' ')).toMatch(/агент здесь выучит хаос/);
  }, 300_000);
});

describe('U4-A: перепроизводство — быстрый производитель → медленный согласующий', () => {
  const lam = 1.6; const tauC = 0.8; const W = 200; const H = 2200;
  const net = netOf(lam, [st('P', 1, 1, [{ to: 'C', prob: 1 }], { label: 'Черновик' }), st('C', tauC, 1, [{ to: SANDBOX_SINK, prob: 1 }], { label: 'Согласование' })]);
  let rep: AgentFitReport;
  it('агент на производителе: поток на выходе = мощность согласующего, очередь у согласующего растёт как (λ − μ)·t', () => {
    rep = fit(net, { horizon: H, warmup: W, R: 8 });
    const p = step(rep, 'P');
    expect(p.class).toBe('agent-candidate');
    // base: the producer is overloaded (capacity 1 < λ) — throughput = its capacity
    near(rep.base.throughput.value, 1, 0.04);
    const g = p.agent!.variants.find((v) => v.mode === 'replace')!;
    // with an agent the throughput is capped by the approver: μ = 1/τ = 1.25 (theory: tandem throughput = min of capacities and demand)
    near(rep.base.throughput.value + g.gain!.throughput.value, 1 / tauC, 0.04);
    expect(g.gain!.verdict).toBe('better');
    expect(g.queueMoved?.step).toBe('C');
    const o = p.agent!.overproduction[0]!;
    expect(o).toMatchObject({ status: 'active', step: 'C', kind: 'consumer' });
    expect(o.approverCapacity.value).toBeCloseTo(1 / tauC, 12);
    // the agent's capacity towards the approver — by the formula from the assumptions: parallel 3 × speed 3 ÷ τ 1 × (1 − 0.2 − 0.05)
    expect(o.agentCapacity.value).toBeCloseTo(3 * 3 * 0.75, 10);
    expect(o.agentCapacity.ci).toEqual({ lo: 3 * 1.5 * 0.75, hi: 3 * 6 * 0.75 });
    expect(o.capacityRatio).toBeCloseTo(3 * 3 * 0.75 * tauC, 10);
    expect(o.demand.value).toBeCloseTo(lam, 12);
    // the approver's queue grows linearly: the mean over the window [W, H] ≈ (λ − μ)·(W + H)/2
    near(o.queueAfter.value, (lam - 1 / tauC) * (W + H) / 2, 0.15);
    expect(o.growth.lo).toBeGreaterThan(0);
    expect(o.utilAfter.value).toBeGreaterThan(0.97);
    expect(o.staleAfter).toBeNull(); // the step has no patience — "stale" is not made up
    expect(o.remedies.join(' ')).toMatch(/лимит WIP.*выборочная проверка по риску.*правила качества на входе.*разгрузить согласующего/);
    expect(o.text).toMatch(/^ПЕРЕПРОИЗВОДСТВО/);
    expect(rep.text.join('\n')).toMatch(/очередь переехала на шаг «Согласование»/);
  }, 300_000);
  it('лимит WIP против «без лимита»: очередь у согласующего ≤ лимита, поток тот же, очередь остаётся перед агентом', () => {
    const o = step(rep, 'P').agent!.overproduction[0]!;
    const w = o.wipLimit!;
    expect(w.cap).toBe(3); // 3 per person × 1 approver
    expect(w.queueLimited.value).toBeLessThanOrEqual(3);
    expect(w.queueLimited.value).toBeGreaterThan(2); // the buffer is almost always full: the approver is the constraint
    expect(Math.abs(w.gain.throughput.value)).toBeLessThan(0.02 * (1 / tauC)); // throughput = the approver's capacity either way
    expect(w.gain.throughput.verdict).toBe('same');
    expect(w.agentQueueLimited.value).toBeGreaterThan(50 * Math.max(1, w.agentQueueUnlimited.value));
    // conservation: the queue did not vanish, it moved back (upstream) — the sum of queues is roughly the same
    near(w.agentQueueLimited.value + w.queueLimited.value, o.queueAfter.value + w.agentQueueUnlimited.value, 0.1);
  });
  it('согласующий в базе не ограничение, но СТАНЕТ им после расшивки производителя', () => {
    const c = step(rep, 'C');
    expect(c.constraint).toMatchObject({ now: false, after: 'P' });
    expect(c.reasons.join(' ')).toMatch(/станет ограничением после расшивки «Черновик»/);
  });
  it('скрытое перепроизводство: спроса пока меньше мощности согласующего — флаг latent, варианта с лимитом нет', () => {
    const calm = netOf(0.9, [st('P', 1, 1, [{ to: 'C', prob: 1 }]), st('C', 0.4, 1, [{ to: SANDBOX_SINK, prob: 1 }])]);
    const r = fit(calm, { horizon: 6200, warmup: 200, R: 6 });
    const o = step(r, 'P').agent!.overproduction[0]!;
    expect(o.status).toBe('latent'); // the agent can do 6.75 per unit, the approver 2.5, and demand is 0.9
    expect(o.wipLimit).toBeNull();
    expect(o.text).toMatch(/^скрытое перепроизводство/);
  }, 240_000);
});

describe('U4-A: гейт «гипотеза» и отказы', () => {
  const base = netOf(0.8, [st('X', 1, 1, [{ to: SANDBOX_SINK, prob: 1 }])]);
  it('ключевые числа без меток — «гипотеза» и что замерить; с метками «замер» — вывод', () => {
    const r = fit(base, { horizon: 3500, R: 4 });
    const x = step(r, 'X');
    expect(x.hypothesis).toBe(true);
    expect(x.measure.map((m) => m.path)).toEqual(['X.serviceMean', 'X.serviceCv', 'X.servers', 'source.lambda']);
    expect(x.hypothesisWhy.join(' ')).toMatch(/измерено 0 из 4 ключевых чисел/);
    expect(r.text.join('\n')).toMatch(/ГИПОТЕЗА/);
    expect(r.text.join('\n')).toMatch(/замерить: X\.serviceMean — время работы на шаге.*--voi/);
    let m = base;
    for (const p of ['X.serviceMean', 'X.serviceCv', 'X.servers', 'source.lambda']) m = setMark(m, p, { tag: 'measured', source: 'хронометраж' });
    const r2 = fit(m, { horizon: 3500, R: 4 });
    expect(step(r2, 'X').hypothesis).toBe(false);
    expect(step(r2, 'X').measure).toEqual([]);
    expect(r2.text.join('\n')).not.toMatch(/ГИПОТЕЗА/);
    // one of the three is not measured — a hypothesis again (the threshold is 100 %)
    const r3 = fit(setMark(m, 'X.serviceCv', { tag: 'assumed', lo: 0.8, hi: 1.1 }), { horizon: 3500, R: 4 });
    expect(step(r3, 'X').hypothesis).toBe(true);
    expect(step(r3, 'X').measure.map((q) => q.path)).toEqual(['X.serviceCv']);
    expect(step(r3, 'X').signals.cv).toMatchObject({ value: 1, ci: { lo: 0.8, hi: 1.1 }, source: { kind: 'assumption' } });
  }, 240_000);
  it('вилка разброса пересекает порог — «класс меняется в пределах вилки»', () => {
    let m = base;
    for (const p of ['X.serviceMean', 'X.servers', 'source.lambda']) m = setMark(m, p, { tag: 'measured' });
    m = setMark(m, 'X.serviceCv', { tag: 'measured', lo: 0.9, hi: 1.6 });
    const x = step(fit(m, { horizon: 3500, R: 4 }), 'X');
    expect(x.hypothesis).toBe(true);
    expect(x.hypothesisWhy.join(' ')).toMatch(/класс меняется в пределах вилки разброса \(cv 0,9…1,6\)/);
  }, 120_000);
  it('отказ механики agent-step (согласование внутри шага) — причиной в выводе, не молча', () => {
    const n = netOf(0.8, [st('X', 1, 1, [{ to: SANDBOX_SINK, prob: 1 }], { approval: { share: 0.5, by: 'boss', mean: 0.1 } })], { resources: [{ id: 'boss', skills: {} }] });
    const r = fit(n, { horizon: 3500, R: 4 });
    const x = step(r, 'X');
    expect(x.class).toBe('agent-candidate');
    expect(x.agent!.variants[0]!.refused).toMatch(/согласование или планёрка/);
    expect(x.reasons.join(' ')).toMatch(/вариант с агентом не собирается.*вынесите согласование отдельным шагом людей/);
    expect(x.action.gain).toBeNull();
  }, 120_000);
  it('отказы: пустое окно, бюджет событий', () => {
    expect(agentFit(base, { seed: 1, R: 2, warmup: 10, horizon: 10, metric: 'leadMean', config: CFG })).toHaveProperty('refused');
    const tiny = { ...CFG, run: { ...CFG.run, eventBudget: 10 } };
    expect((agentFit(base, { seed: 1, R: 2, warmup: 10, horizon: 1000, metric: 'leadMean', config: tiny }) as { refused: string }).refused).toMatch(/больше бюджета/);
  });
  it('детерминирован сидом: тот же сид — тот же отчёт; другой — другие числа', () => {
    const a = fit(base, { horizon: 1500, R: 3, seed: 5 });
    const b = fit(base, { horizon: 1500, R: 3, seed: 5 });
    const c = fit(base, { horizon: 1500, R: 3, seed: 6 });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(c.base.lead.value).not.toBe(a.base.lead.value);
  }, 120_000);
});

describe('U4-A: шаг 0 «границы» — стандарт входа раньше внутренностей, правил и агентов', () => {
  // a return loop: B sends a share p back to the previous step A; the number of passes is geometric — 1/(1 − p) on average
  const lam = 0.5; const p = 0.3; const tA = 0.3; const tB = 0.5;
  const loopNet = (q: number): SandboxNet => netOf(lam, [st('A', tA, 1, [{ to: 'B', prob: 1 }], { label: 'Приём' }), st('B', tB, 1, [{ to: SANDBOX_SINK, prob: 1 - q }, { to: 'A', prob: q }], { label: 'Разбор' })]);
  /** theory (a Jackson network with a loop): λ_i = λ/(1 − q), W = (W_A + W_B)/(1 − q), W_i = 1/(1/τ_i − λ_i) */
  const W = (q: number): number => { const l = lam / (1 - q); return (1 / (1 / tA - l) + 1 / (1 / tB - l)) / (1 - q); };
  let rep: AgentFitReport;
  it('петля возврата: загрузка шагов = λτ/(1 − p) (обработок на заявку 1/(1 − p)); время прохода — по теории', () => {
    rep = fit(loopNet(p), { horizon: 30500, R: 10 });
    near(step(rep, 'B').load.value, lam * tB / (1 - p), 0.03);
    near(step(rep, 'A').load.value, lam * tA / (1 - p), 0.03);
    near(step(rep, 'B').signals.workload, lam * tB / (1 - p), 1e-9);
    expect(flowTo(loopNet(p), 'B')).toBeCloseTo(lam / (1 - p), 10);
    near(rep.base.lead.value, W(p), 0.05);
  }, 300_000);
  it('вход «Разбора» нестандартен; стандарт входа (возвраты × 0,25) снимает W(p) − W(p/4) — независимый счёт', () => {
    const b = rep.boundaries.find((x) => x.id === 'B')!;
    expect(b).toMatchObject({ flagged: true, signs: ['input-returns'], returnTo: [{ to: 'A', label: 'Приём', share: p }] });
    expect(b.returnShare).toBeCloseTo(p, 12);
    near(-b.gain!.lead.value, W(p) - W(p * 0.25), 0.08);
    expect(b.gain!.verdict).toBe('better');
    expect(b.gain!.throughput.verdict).toBe('same'); // throughput = λ: the loop does not change it
    expect(b.notes[0]).toMatch(/возвраты назад 30 % → 7,5 % \(допущение об эффекте стандарта входа/);
    expect(rep.boundaries.find((x) => x.id === 'A')).toMatchObject({ flagged: false, gain: null });
    expect(rep.boundaries[0]!.id).toBe('B'); // flagged ones come first
    expect(b.agentOnRawInput).not.toBeNull(); // the agent on the raw input is computed for comparison
    expect(b.vsAgent).not.toBeNull();
    expect(b.notInModel.join(' ')).toMatch(/неполными.*на словах/);
  });
  it('класс — «сначала оформить», причина «вход»; агент не рекомендуется и не примеряется как действие', () => {
    const b = step(rep, 'B');
    expect(b).toMatchObject({ class: 'formalize-first', chaos: ['input-returns'], chaosSource: 'input' });
    expect(b.action.kind).toBe('input-standard');
    expect(b.action.gain).toEqual(rep.boundaries.find((x) => x.id === 'B')!.gain);
    expect(b.reasons[0]).toMatch(/^причина — ВХОД.*агент НЕ рекомендуется — на мусорном входе он ускоряет мусор и усиливает перепроизводство/);
    expect(b.agent).toBeUndefined();
    const t = rep.text.join('\n');
    expect(t.indexOf('Шаг 0. Границы')).toBeGreaterThan(0);
    expect(t.indexOf('Шаг 0. Границы')).toBeLessThan(t.indexOf('Классы шагов')); // boundaries come BEFORE the classes
    expect(t).toMatch(/«Разбор» \(B\): вход нестандартен — возвраты назад 30 % \(Приём 0,3\)/);
  });
  it('без возвратов — входы стандартны, шаг 0 так и говорит', () => {
    const r = fit(loopNet(0), { horizon: 2500, R: 3 });
    expect(r.boundaries.every((x) => !x.flagged)).toBe(true);
    expect(r.text.join('\n')).toMatch(/нестандартных входов не видно/);
  }, 120_000);
  it('хаос и на входе, и внутри: источник — тот, чей двойник даёт итогу больше', () => {
    // returns of 12 % (just above the threshold) and a spread of cv 2.5: the step's procedure gives more than the input standard → "internals"
    const n = netOf(0.5, [st('A', 0.1, 1, [{ to: 'B', prob: 1 }]), { id: 'B', serviceMean: 1, serviceCv: 2.5, servers: 1, out: [{ to: SANDBOX_SINK, prob: 0.88 }, { to: 'A', prob: 0.12 }] }]);
    const b = step(fit(n, { horizon: 40500, R: 8 }), 'B');
    expect(b.chaos).toEqual(['cv', 'input-returns']);
    expect(b.chaosSource).toBe('inside');
    expect(b.action.kind).toBe('formalize');
    expect(b.action.text).toMatch(/^стандарт входа \(шаг 0\) и правило/);
  }, 300_000);
});

describe('U4-A: исключения — разрозненные или единый видимый поток', () => {
  const sink = [{ to: SANDBOX_SINK, prob: 1 }];
  it('мелкие ветки без правила и объявленные обходы из разных шагов — «разрозненны»; причина — только у обхода с подписью', () => {
    const n = netOf(0.5, [
      st('A', 0.2, 0.8, [{ to: 'B', prob: 0.95 }, { to: SANDBOX_SINK, prob: 0.05 }]),
      st('B', 0.2, 0.8, [{ to: 'C', prob: 0.94 }, { to: SANDBOX_SINK, prob: 0.03, tag: 'phone' }, { to: SANDBOX_SINK, prob: 0.03, tag: 'chat' }]),
      st('C', 0.2, 0.8, sink),
    ], { costs: { bypass: { phone: { label: 'решили по телефону' }, chat: {} } } as never });
    const e = exceptionFlowOf(n);
    expect(e.routes.map((r) => [r.from, r.kind, r.tag, r.reason])).toEqual([['A', 'small-branch', null, null], ['B', 'bypass', 'phone', 'решили по телефону'], ['B', 'bypass', 'chat', null]]);
    expect(e).toMatchObject({ scattered: true, fromSteps: 2, noReason: 2 });
    expect(e.routes[0]!.share).toBeCloseTo(0.05, 12);
    expect(e.text).toMatch(/РАЗРОЗНЕННЫ: 3 маршрутов-исключений.*из 2 шагов, без названной причины — 2/);
    expect(e.text).toMatch(/единый поток исключений: один вход с кодом причины, владелец, возврат в основной поток/);
    expect(e.text).toMatch(/прогоном НЕ посчитан.*Б-1204/); // the mechanics are not made up
  });
  it('ветка по типу заявки и возврат — не исключения; ниже порога — не «разрозненны»', () => {
    const n = netOf(0.5, [st('A', 0.2, 0.8, [{ to: 'B', prob: 0.95, classes: ['x'] }, { to: SANDBOX_SINK, prob: 0.05, classes: ['y'] }]), st('B', 0.2, 0.8, [{ to: SANDBOX_SINK, prob: 0.95 }, { to: 'A', prob: 0.05 }])]);
    n.source = { ...n.source, classes: [{ id: 'x', share: 0.95, priority: 1 }, { id: 'y', share: 0.05, priority: 1 }] };
    expect(exceptionFlowOf(n)).toMatchObject({ scattered: false, routes: [] });
    const one = netOf(0.5, [st('A', 0.2, 0.8, [{ to: SANDBOX_SINK, prob: 0.95 }, { to: SANDBOX_SINK, prob: 0.05, tag: 't' }])], { costs: { bypass: { t: {} } } as never });
    expect(exceptionFlowOf(one)).toMatchObject({ scattered: false, noReason: 1 });
    expect(exceptionFlowOf(one).routes).toHaveLength(1);
  });
});

describe('U4-A: цена исключения — что класс приносит и чего стоит остальному потоку', () => {
  // M/M/1, two types with identical work: X is a quarter of the flow. With it W = 1/(1 − 0.8) = 5; without it λ = 0.6 → W = 2.5
  const two = (): SandboxNet => {
    const n = netOf(0.8, [st('S', 1, 1, [{ to: SANDBOX_SINK, prob: 1 }])], { costs: { revenuePerUnit: 100, costOfDelayPerUnitTime: 10 } as never });
    n.source = { ...n.source, classes: [{ id: 'STD', share: 0.75, priority: 1 }, { id: 'X', share: 0.25, priority: 1 }] };
    return n;
  };
  const cfgRun = { seed: 3, R: 10, warmup: 500, horizon: 40500, metric: 'leadMean' as const, config: CFG };
  it('независимый счёт: остальным +2,5 ко времени прохода, поток остальных тот же (0,6); приносит 0,2 заявки × 100', () => {
    const p = exceptionPrice(ok(two()), 'X', cfgRun);
    if (typeof p === 'string') throw new Error(p);
    expect(p.share).toBeCloseTo(0.25, 12);
    near(p.leadOthers.value, 5 - 2.5, 0.15);
    expect(p.leadOthers.verdict).toBe('worse'); // the others are worse off — the CI is above zero
    expect(p.leadOthers.lo).toBeGreaterThan(0);
    expect(Math.abs(p.throughputOthers.value)).toBeLessThan(0.02);
    expect(p.throughputOthers.verdict).toBe('same');
    near(p.served.value, 0.2, 0.05);
    near(p.revenue!.value, 20, 0.05);
    near(p.delayCost!.value, 2.5 * 0.6 * 10, 0.2); // extra waiting × the others' throughput × the cost of waiting
    expect(p.text).toMatch(/^Цена исключения «X» \(25 % потока\): приносит .* но стоит ОСТАЛЬНОМУ потоку: время прохода остальных \+/);
    expect(p.text).toMatch(/Вердикта нет — варианты: наценка за исключение.*перевести в стандартный класс.*отказаться/);
    expect(p.text).not.toMatch(/запретить/i);
  }, 300_000);
  it('без цены в модели — «в деньгах не выразить»; неизвестный класс и один тип — отказ словами', () => {
    const n = two(); delete (n as { costs?: unknown }).costs;
    const p = exceptionPrice(n, 'X', { ...cfgRun, R: 3, horizon: 2500 });
    if (typeof p === 'string') throw new Error(p);
    expect(p).toMatchObject({ revenue: null, delayCost: null });
    expect(p.text).toMatch(/в деньгах не выразить/);
    expect(exceptionPrice(n, 'NOPE', cfgRun)).toMatch(/класса «NOPE» в модели нет \(есть: STD, X\)/);
    const one = two(); one.source.classes = [one.source.classes![0]!];
    expect(exceptionPrice(one, 'STD', cfgRun)).toMatch(/один тип заявок/);
  }, 120_000);
  it('в отчёте: с флагом — строка цены в шаге 0; без флага — подсказка, какой тип назвать', () => {
    const r = agentFit(two(), { ...cfgRun, R: 3, horizon: 2500, exceptionClass: 'X' }) as AgentFitReport;
    expect(r.exceptionPrice?.classId).toBe('X');
    expect(r.text.join('\n')).toMatch(/Цена исключения «X»/);
    const r0 = agentFit(two(), { ...cfgRun, R: 3, horizon: 2500 }) as AgentFitReport;
    expect(r0.exceptionPrice).toBeNull();
    expect(r0.text.join('\n')).toMatch(/назовите тип — --exception <STD\|X>/);
  }, 120_000);
});

describe('U4-A: границы правил (добавлено под мутации)', () => {
  const sink = [{ to: SANDBOX_SINK, prob: 1 }];
  it('возврат назад ровно на пороге 10 % — вход уже нестандартен', () => {
    const n = netOf(0.3, [st('Y', 1, 0.8, [{ to: 'X', prob: 1 }]), st('X', 1, 0.8, [{ to: SANDBOX_SINK, prob: 0.9 }, { to: 'Y', prob: 0.1 }])]);
    const s = stepSignals(n, n.stations[1]!, CFG);
    expect(s.returnShare).toBe(0.1);
    expect(signalVerdict(s, CFG).chaos).toEqual(['input-returns']);
  });
  it('возврат в цикле — только ребро НАЗАД: «ответ → согласование» — вперёд, даже когда у ответа есть свой выход', () => {
    const n = netOf(0.3, [
      st('A', 1, 0.8, [{ to: 'B', prob: 0.9 }, { to: SANDBOX_SINK, prob: 0.1 }]),
      st('B', 1, 0.8, [{ to: SANDBOX_SINK, prob: 0.8 }, { to: 'A', prob: 0.2 }]),
    ]);
    expect(isBackEdge(n, 'B', 'A')).toBe(true); // A is closer to the entry
    expect(isBackEdge(n, 'A', 'B')).toBe(false);
    expect(isBackEdge(n, 'A', SANDBOX_SINK)).toBe(false);
    expect(stepSignals(n, n.stations[0]!, CFG).returnShare).toBe(0);
    expect(stepSignals(n, n.stations[1]!, CFG).returnShare).toBeCloseTo(0.2, 12);
    // the "clarification" node is further from the entry, but its only way out is back — a return as well
    const c = netOf(0.3, [st('X', 1, 0.8, [{ to: SANDBOX_SINK, prob: 0.7 }, { to: 'Q', prob: 0.3 }]), st('Q', 1, 0.8, [{ to: 'X', prob: 1 }])]);
    expect(isBackEdge(c, 'X', 'Q')).toBe(true);
    expect(isBackEdge(c, 'Q', 'X')).toBe(true);
  });
  it('шаг держит итог, но объём мал (работа 0,45 чел.-ед. < 0,5) — агент не окупится, причина названа', () => {
    const r = fit(netOf(0.45, [st('X', 1, 1, sink)]), { horizon: 6500, R: 6 });
    const x = step(r, 'X');
    expect(x.constraint.now).toBe(true);
    expect(x.signals.workload).toBeCloseTo(0.45, 12);
    expect(x.class).toBe('no-gain');
    expect(x.reasons.join(' ')).toMatch(/шаг держит итог, но объём мал/);
    expect(x.agent).toBeUndefined();
  }, 120_000);
  it('согласующий мощнее агента (10 против 6,75 в ед. времени) — флага перепроизводства нет', () => {
    const n = netOf(0.9, [st('P', 1, 1, [{ to: 'C', prob: 1 }]), st('C', 0.1, 1, sink)]);
    const p = step(fit(n, { horizon: 3200, warmup: 200, R: 4 }), 'P');
    expect(p.class).toBe('agent-candidate');
    expect(p.agent!.overproduction).toEqual([]);
  }, 120_000);
});

describe('U4-A: выжившие мутанты — добито тестами', () => {
  const sink = [{ to: SANDBOX_SINK, prob: 1 }];
  it('мелкие ветки, заданные типом заявки, — не «много исключений»', () => {
    const tails = ['A', 'B', 'C', 'D'].map((id) => st(id, 1, 0.2, sink));
    const n = netOf(0.5, [st('X', 1, 0.8, [{ to: 'A', prob: 0.85, classes: ['a'] }, { to: 'B', prob: 0.05, classes: ['b'] }, { to: 'C', prob: 0.05, classes: ['c'] }, { to: 'D', prob: 0.05, classes: ['d'] }]), ...tails]);
    n.source = { ...n.source, classes: [{ id: 'a', share: 0.85, priority: 1 }, { id: 'b', share: 0.05, priority: 1 }, { id: 'c', share: 0.05, priority: 1 }, { id: 'd', share: 0.05, priority: 1 }] };
    const s = stepSignals(n, n.stations[0]!, CFG);
    expect(s.exceptions).toBe(3);
    expect(signalVerdict(s, CFG).chaos).toEqual([]);
  });
  it('разность со средним ниже нуля, но ДИ через ноль — «не меняется» (судит интервал, не среднее)', () => {
    const b = [10, 11, 9, 10, 10.5];
    const d = deltaOf(b.map((x, i) => x + (i % 2 === 0 ? -3 : 3)), b, true, 5);
    expect(d.value).toBeLessThan(0);
    expect(Math.abs(d.rel!) * 100).toBeGreaterThan(5);
    expect(d.verdict).toBe('same');
  });
  it('объём есть (0,6 чел.-ед.), но шаг не ограничение — агент не окупится (объём без ограничения класса не даёт)', () => {
    // A: 3 people, utilization 0.2 — no queue, step time 0.1 out of ≈6.6 (both before and after B is relieved); B is the constraint (ρ = 0.9);
    // C is long work without a queue (60 people, 5 time units): it is C, not A, that holds the lead time
    const r = fit(netOf(6, [st('A', 0.1, 1, [{ to: 'B', prob: 1 }], { servers: 3 }), st('B', 0.15, 1, [{ to: 'C', prob: 1 }]), st('C', 5, 0.5, sink, { servers: 60 })]), { horizon: 2500, R: 5 });
    const a = step(r, 'A');
    expect(a.signals.workload).toBeCloseTo(0.6, 12);
    expect(a.constraint).toMatchObject({ now: false, after: null });
    expect(a.class).toBe('no-gain');
    expect(step(r, 'B').class).toBe('agent-candidate');
  }, 240_000);
});

describe('U4-A: правки по ревью', () => {
  const sink = [{ to: SANDBOX_SINK, prob: 1 }];
  it('H1: петля через ДОРОГУ (шаг → ожидание → шаг): поток на шаг = λ/(1 − p), работа = λτ/(1 − p); шаг за дорогой не «нулевой»', () => {
    const n = netOf(0.5, [st('X', 0.6, 1, [{ to: SANDBOX_SINK, prob: 0.75 }, { to: 'W', prob: 0.25 }]), st('Z', 0.2, 1, sink)], { transits: [{ id: 'W', meanTime: 2, cv: 1, out: [{ to: 'X', prob: 1 }] }] } as never);
    n.stations[0]!.out = [{ to: 'T', prob: 0.75 }, { to: 'W', prob: 0.25 }];
    (n as { transits: unknown[] }).transits.push({ id: 'T', meanTime: 1, cv: 1, out: [{ to: 'Z', prob: 1 }] });
    ok(n);
    expect(flowTo(n, 'X')).toBeCloseTo(0.5 / 0.75, 10);
    expect(stepSignals(n, n.stations[0]!, CFG).workload).toBeCloseTo(0.5 / 0.75 * 0.6, 10);
    expect(flowTo(n, 'Z')).toBeCloseTo(0.5, 10); // a step BEHIND a road: the whole flow reaches it
    expect(stepSignals(n, n.stations[0]!, CFG).returnShare).toBeCloseTo(0.25, 12); // a "clarification" road — a return
  });
  it('H2: короткая дорога «вход → согласующий» не переворачивает направление: A → B — вперёд, возврат — только B → A', () => {
    const n = netOf(0.3, [
      st('E', 0.1, 0.5, [{ to: 'B', prob: 0.1 }, { to: 'S', prob: 0.9 }]),
      st('S', 0.1, 0.5, [{ to: 'A', prob: 1 }]),
      st('A', 1, 0.8, [{ to: 'B', prob: 1 }]),
      st('B', 0.5, 0.8, [{ to: SANDBOX_SINK, prob: 0.95 }, { to: 'A', prob: 0.05 }]),
    ]);
    expect(isBackEdge(n, 'A', 'B')).toBe(false);
    expect(isBackEdge(n, 'B', 'A')).toBe(true);
    expect(isBackEdge(n, 'E', 'B')).toBe(false);
    expect(stepSignals(n, n.stations[2]!, CFG).returnShare).toBe(0);
    expect(signalVerdict(stepSignals(n, n.stations[2]!, CFG), CFG).chaos).toEqual([]);
    expect(stepSignals(n, n.stations[3]!, CFG).returnShare).toBeCloseTo(0.05, 12);
  });
  it('H3: время прохода лучше, но поток по интервалу хуже (ниже порога эффекта) — «смешанно», не «лучше»; порядок — по виду выигрыша', () => {
    const rep = (lead: number, thr: number) => ({ lead, thr, wip: 1, loss: 0.1, profit: null, window: 100, st: new Map(), deadlock: false });
    const b = [10, 10.4, 9.8, 10.1].map((x) => rep(x, 5));
    const mixed = gainOf(b.map((r, i) => rep(r.lead - 2, 4.9 - 0.01 * i)) as never, b as never, 5); // throughput −2 % (the CI is below zero), lead time −20 %
    expect(mixed.lead.verdict).toBe('better');
    expect(mixed.throughput.hi).toBeLessThan(0);
    expect(mixed).toMatchObject({ verdict: 'mixed', via: null, score: 0 });
    const clean = gainOf(b.map((r) => rep(r.lead - 2, 5)) as never, b as never, 5);
    expect(clean).toMatchObject({ verdict: 'better', via: 'lead' });
    // throughput +8 % outweighs lead time −20 %, even though the lead-time "share" is larger
    const byFlow = gainOf(b.map((r, i) => rep(r.lead, 5.4 + 0.001 * i)) as never, b as never, 5);
    expect(byFlow.via).toBe('throughput');
    expect(byFlow.score).toBeLessThan(clean.score);
    expect([clean, byFlow].sort(gainOrder)[0]).toBe(byFlow);
  });
  it('M4: возврат на ребре, заданном типом заявки, двойник «стандарт входа» не режет — отказ словами', () => {
    const n = netOf(0.3, [st('Y', 1, 0.8, [{ to: 'X', prob: 1 }]), st('X', 1, 0.8, [{ to: SANDBOX_SINK, prob: 0.7, classes: ['a'] }, { to: 'Y', prob: 0.3, classes: ['a'] }])]);
    expect(inputTwin(n, 'X', CFG)).toMatch(/не выражается.*по типам/);
  });
  it('M5: согласующий насыщен и ДО агента, очередь к базе не выросла — «active» не ставится', () => {
    // the producer P is not a throughput constraint (capacity 2 > λ 1.2); the approver C is at 0.96 utilization already in the base
    const n = netOf(1.2, [st('P', 0.5, 1, [{ to: 'C', prob: 1 }]), st('C', 0.8, 1, sink)]);
    const r = fit(n, { horizon: 4200, warmup: 200, R: 5 });
    const p = step(r, 'P');
    for (const o of p.agent?.overproduction ?? []) { if (o.status === 'active') expect(o.growth.lo).toBeGreaterThan(0); }
    expect(step(r, 'C').constraint.now).toBe(true);
  }, 240_000);
});

describe('U4-A: гейт — класс стоит на пробе «ограничение», значит и на числах главного ограничения', () => {
  it('свои числа шага измерены, числа главного ограничения — нет → всё равно «гипотеза», и названо, что замерить у него', () => {
    let n = netOf(0.5, [st('A', 0.02, 1, [{ to: 'B', prob: 1 }]), st('B', 1.8, 1, [{ to: SANDBOX_SINK, prob: 1 }])]);
    for (const p of ['A.serviceMean', 'A.serviceCv', 'A.servers', 'source.lambda']) n = setMark(n, p, { tag: 'measured' });
    const r = fit(n, { horizon: 3500, R: 4 });
    expect(r.topConstraint).toBe('B');
    const a = step(r, 'A');
    expect(a.hypothesis).toBe(true);
    expect(a.measure.map((m) => m.path)).toEqual(['B.serviceMean', 'B.serviceCv', 'B.servers']);
    for (const p of ['B.serviceMean', 'B.serviceCv', 'B.servers']) n = setMark(n, p, { tag: 'measured' });
    expect(step(fit(n, { horizon: 3500, R: 4 }), 'A').hypothesis).toBe(false);
  }, 120_000);
});

describe('U4-A: гейт — доли выходов на развилке входят в ключевые числа шага', () => {
  it('время, разброс, люди и поток измерены, доли развилки — нет → «гипотеза», названы обе ветки', () => {
    let n = netOf(0.5, [
      st('A', 1.8, 1, [{ to: 'B', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }]),
      st('B', 0.02, 1, [{ to: SANDBOX_SINK, prob: 1 }]),
    ]);
    for (const p of ['A.serviceMean', 'A.serviceCv', 'A.servers', 'source.lambda']) n = setMark(n, p, { tag: 'measured' });
    const r = fit(n, { horizon: 3500, R: 4 });
    expect(r.topConstraint).toBe('A');
    const a = step(r, 'A');
    expect(a.hypothesis).toBe(true);
    expect(a.measure.map((m) => m.path)).toEqual(['A.to.B', `A.to.${SANDBOX_SINK}`]);
    for (const p of ['A.to.B', `A.to.${SANDBOX_SINK}`]) n = setMark(n, p, { tag: 'measured' });
    expect(step(fit(n, { horizon: 3500, R: 4 }), 'A').hypothesis).toBe(false);
  }, 120_000);
});

describe('agent-fit: a physical step, a verdict on a placeholder, money without prices (e2e friction F3/F4/F11)', () => {
  const sink = [{ to: SANDBOX_SINK, prob: 1 }];
  const all = (r: AgentFitReport): string => r.text.join('\n');

  it('agentFit.physical: true — the constraint step is "physical", never a candidate; no agent variants are run', () => {
    // the same M/M/1 as the candidate test above (λ 0.8, τ 1): the step holds the outcome, the volume is enough
    const r = fit(netOf(0.8, [st('X', 1, 1, sink, { agentFit: { physical: true } })]), { horizon: 6000, R: 4 });
    const x = step(r, 'X');
    expect(x.class).toBe('physical');
    expect(x.constraint.now).toBe(true);
    expect(x.agent).toBeUndefined();
    expect(x.action.kind).toBe('none');
    expect(all(r)).toMatch(/ФИЗИЧЕСКИЙ ШАГ — НЕ ДЛЯ ПРОГРАММНОГО АГЕНТА/);
    expect(all(r)).not.toMatch(/КАНДИДАТ НА АГЕНТА/);
  }, 240_000);

  it('nothing said about the kind of work (no physical, no inputKind) — not a candidate: "cannot say yet", needs nature:X', () => {
    const bare: SandboxStation = { id: 'X', serviceMean: 1, serviceCv: 1, shape: 'gamma', servers: 1, out: sink };
    const r = fit(netOf(0.8, [bare]), { horizon: 6000, R: 4 });
    const x = step(r, 'X');
    expect(x.class).toBe('undetermined');
    expect(x.needs!.map((n) => n.key)).toEqual(['nature:X']);
    expect(x.agent).toBeUndefined();
    expect(all(r)).toMatch(/ПОКА НЕЛЬЗЯ СКАЗАТЬ \(нужно: nature:X\)/);
    expect(all(r)).not.toMatch(/КАНДИДАТ НА АГЕНТА/);
    // the input kind alone says it is work on an input: the candidate is back
    expect(step(fit(netOf(0.8, [{ ...bare, agentFit: { inputKind: 'digital' } }]), { horizon: 6000, R: 4 }), 'X').class).toBe('agent-candidate');
  }, 240_000);

  it('a gap mark on the step time: "the agent will not pay off" (workload λ·τ = 0,4 < 0,5) is not stated — needs X.serviceMean', () => {
    const n = netOf(0.4, [st('X', 1, 1, sink)]);
    const set = fit(n, { horizon: 6000, R: 4 });
    expect(step(set, 'X').class).toBe('no-gain');
    expect(step(set, 'X').signals.workload).toBeCloseTo(0.4, 12);
    const gapped = fit(setMark(n, 'X.serviceMean', { tag: 'gap' }), { horizon: 6000, R: 4 });
    const x = step(gapped, 'X');
    expect(x.class).toBe('undetermined');
    expect(x.needs).toEqual([{ key: 'X.serviceMean', what: expect.stringMatching(/время работы на шаге/) }]);
    expect(x.action.gain).toBeNull();
    expect(all(gapped)).toMatch(/ПОКА НЕЛЬЗЯ СКАЗАТЬ \(нужно: X\.serviceMean\)/);
    expect(all(gapped)).not.toMatch(/НЕ ОКУПИТСЯ|не окупит/);
    // a gap on a number the verdict does not rest on (the entry cv) keeps the class
    expect(step(fit(setMark(n, 'source.cv', { tag: 'gap' }), { horizon: 6000, R: 4 }), 'X').class).toBe('no-gain');
  }, 240_000);

  it('a would-be candidate with a gap spread: needs X.serviceCv (the judgment band rests on it)', () => {
    const r = fit(setMark(netOf(0.8, [st('X', 1, 1, sink)]), 'X.serviceCv', { tag: 'gap' }), { horizon: 6000, R: 4 });
    expect(step(r, 'X')).toMatchObject({ class: 'undetermined', needs: [{ key: 'X.serviceCv' }] });
  }, 240_000);

  it('money: costs with only the week length — no profit at training prices; an own price — profit labelled with the training rest', () => {
    const base = netOf(0.4, [st('X', 1, 1, sink)]);
    const none = fit({ ...base, costs: { unitsPerWeek: 168 } }, { horizon: 3000, R: 3 });
    expect(none.base.profit).toBeNull();
    expect(all(none)).not.toMatch(/прибыль|убыточна/);
    const own = fit({ ...base, costs: { unitsPerWeek: 168, revenuePerUnit: 50 } }, { horizon: 3000, R: 3 });
    expect(own.base.profit).not.toBeNull();
    expect(own.notes.join(' ')).toMatch(/прибыль — с учебными ценами \(в модели не заданы: цена прибора, .*цена потери; ставок людей тоже нет\)/);
    expect(own.notes.join(' ')).not.toMatch(/выручка с заявки/);
  }, 240_000);
});
