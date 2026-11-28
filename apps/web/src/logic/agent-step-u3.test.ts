/**
 * Edge cases of "an agent on step X" (`agent-step.ts`, `ops agent-step`):
 *   • a handoff at a step with a quantile shape is a SHIFT by a constant (human time = t + h exactly), not a stretch;
 *   • jobs handed over by the agent are harder than average (`--harder k`): human time = k·t + h — bit for bit as a hand-built network;
 *   • an agent during working hours (`--agent-hours 9..18 | step`) — shifts at the agent's station; people on escalations at a step
 *     with shifts — at most n in each shift;
 *   • no people rates — no money verdict (at the training server price), the verdict is by time.
 * Without the new flags the variant is bit for bit as before (the locks in `agent-step.test.ts`).
 */
import { describe, it, expect } from 'vitest';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simulate, quantilePointsMoments } from '@ops/core';
import { toNetworkCfg, exportSandbox, validateSandbox, SANDBOX_SINK, type SandboxNet, type SandboxStation } from './sandbox.js';
import { agentStepVariant, agentStepProblems, agentPerRequest, escalatedTime, type AgentStepVariant } from './agent-step.js';
import { opsMain } from '../cli/ops-run.js';
import { parseAgentStepArgs } from '../cli/ops-agent-step.js';

const RUN = { seed: 7, warmup: 50, horizon: 4_000 };
const run = (n: SandboxNet) => simulate(toNetworkCfg(n), RUN);
const ok = (r: AgentStepVariant | string): AgentStepVariant => { if (typeof r === 'string') throw new Error(r); return r; };
const line = (st: Partial<SandboxStation> = {}, lambda = 3): SandboxNet => ({
  source: { lambda, cv: 1 },
  stations: [{ id: 'S', label: 'Ответ клиенту', serviceMean: 0.5, serviceCv: 0.7, servers: 2, rate: 3, out: [{ to: SANDBOX_SINK, prob: 1 }], ...st }],
});
const PTS: Array<[number, number]> = [[0, 0.1], [0.25, 0.2], [0.5, 0.35], [0.75, 0.6], [0.9, 1.1], [0.99, 2.4], [1, 3]];

describe('Б-745: передача у шага с формой по квантилям — сдвиг, не растяжение', () => {
  const st = line({ shape: 'quantiles', serviceQuantiles: PTS, serviceCv: +quantilePointsMoments(PTS).cv.toPrecision(6) }).stations[0]!;
  it('каждая точка: новое время = прежнее + h (k = 1) и k·прежнее + h (k = 1,5) — точно', () => {
    const M = quantilePointsMoments(PTS).mean;
    for (const [k, h] of [[1, 0.2], [1.5, 0.2], [2, 0.05]] as const) {
      const e = escalatedTime(st, k, h);
      const M2 = quantilePointsMoments(e.serviceQuantiles!).mean;
      PTS.forEach(([, x], i) => {
        const before = x * st.serviceMean / M;
        const after = e.serviceQuantiles![i]![1] * e.serviceMean / M2;
        expect(after).toBeCloseTo(k * before + h, 12);
      });
      expect(e.serviceMean).toBeCloseTo(st.serviceMean * k + h, 12);
      // the step's cv comes from the new points (a shift reduces cv: the same spread, a larger mean)
      expect(e.serviceCv!).toBeCloseTo(quantilePointsMoments(e.serviceQuantiles!).cv, 5);
    }
    // the tail: with a shift p99 grew by exactly h, whereas a stretch would give × (m + h) / m
    const e = escalatedTime(st, 1, 0.2);
    const p99 = (pts: Array<[number, number]>, mean: number) => pts[5]![1] * mean / quantilePointsMoments(pts).mean;
    expect(p99(e.serviceQuantiles!, e.serviceMean) - p99(PTS, st.serviceMean)).toBeCloseTo(0.2, 12);
  });

  it('вариант: шаг людей с точками-сдвигом проходит проверку, cv шага равен cv точек (нет предупреждения о расхождении)', () => {
    const base = line({ shape: 'quantiles', serviceQuantiles: PTS, serviceCv: +quantilePointsMoments(PTS).cv.toPrecision(6) });
    const v = ok(agentStepVariant(base, { step: 'S', speed: 3, escalateShare: 0.3, handoff: 0.2 }));
    const ppl = v.variant.stations.find((s) => s.id === 'S_people')!;
    expect(ppl.serviceMean).toBeCloseTo(0.7, 12);
    expect(ppl.serviceQuantiles).not.toEqual(PTS);
    expect(validateSandbox(v.variant).filter((i) => i.where === 'S_people' && /serviceCv/.test(i.text))).toEqual([]);
    expect(v.assumptions.join('\n')).toMatch(/передача — сдвиг на константу \(хвост не растягивается\)/);
  });

  it('без передачи и сложности (k = 1, h = 0) и у параметрической формы — шаг как был (прежнее поведение)', () => {
    expect(escalatedTime(st, 1, 0)).toEqual({ serviceMean: st.serviceMean });
    expect(escalatedTime(line().stations[0]!, 1, 0.1)).toEqual({ serviceMean: 0.6 });
  });
});

describe('Б-742: переданные агентом сложнее средней (--harder k)', () => {
  it('k = 1,5, передача 0,1 ≡ ручная сеть с шагом людей 0,5·1,5 + 0,1 = 0,85 (бит-в-бит)', () => {
    const v = ok(agentStepVariant(line(), { step: 'S', speed: 4, parallel: 3, escalateShare: 0.3, handoff: 0.1, people: 1, escalatedHarder: 1.5 }));
    const known: SandboxNet = {
      source: { lambda: 3, cv: 1 },
      stations: [
        { id: 'S', serviceMean: 0.125, serviceCv: 0.7, servers: 3, out: [{ to: SANDBOX_SINK, prob: 0.7 }, { to: 'S_people', prob: 0.3 }] },
        { id: 'S_people', serviceMean: 0.85, serviceCv: 0.7, servers: 1, rate: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    expect(run(v.variant).leadTimes).toEqual(run(known).leadTimes);
    expect(v.numbers.find((n) => n.key === 'escalatedHarder')).toMatchObject({ value: 1.5, status: 'assumed', given: true });
    expect(v.assumptions.join('\n')).toMatch(/1,5 × среднее время шага.*сложнее средней/);
    expect(agentPerRequest(0.5, { step: 'S', speed: 4, escalateShare: 0.3, handoff: 0.1, escalatedHarder: 1.5 }).humanTimeAfter).toBeCloseTo(0.3 * 0.85, 12);
  });

  it('без --harder числа нет в списке (список прежний); отказы: k ≤ 0, без эскалации', () => {
    expect(ok(agentStepVariant(line(), { step: 'S', speed: 2, escalateShare: 0.2 })).numbers.map((n) => n.key)).not.toContain('escalatedHarder');
    expect(agentStepProblems(line(), { step: 'S', speed: 2, escalateShare: 0.2, escalatedHarder: 0 }).join()).toMatch(/сложность переданных агентом/);
    expect(agentStepProblems(line(), { step: 'S', speed: 2, escalatedHarder: 2 }).join()).toMatch(/без эскалации/);
  });

  it('CLI: --harder и вилка --range harder=…', () => {
    const p = parseAgentStepArgs(['agent-step', 'm.json', '--step', 'S', '--speed', '2', '--escalate', '0.2', '--harder', '1.5', '--range', 'harder=1..2', '--measured', 'harder']);
    expect(p.ok && p.args.spec).toEqual({ step: 'S', speed: 2, escalateShare: 0.2, escalatedHarder: 1.5, measured: ['escalatedHarder'], ranges: { escalatedHarder: [1, 2] } });
  });
});

describe('Б-743: агент в рабочие часы; люди на эскалациях у шага со сменами', () => {
  it('--agent-hours 9..18 ≡ шаг агента со сменой 9–18 (бит-в-бит как ручная сеть)', () => {
    const v = ok(agentStepVariant(line(), { step: 'S', speed: 2, parallel: 2, agentHours: [9, 18] }));
    const agent = v.variant.stations.find((s) => s.id === 'S')!;
    expect(agent.staffing).toEqual({ period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 2 }, { until: 24, servers: 0 }] });
    const known: SandboxNet = { source: { lambda: 3, cv: 1 }, stations: [{ id: 'S', serviceMean: 0.25, serviceCv: 0.7, servers: 2, staffing: { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 2 }, { until: 24, servers: 0 }] }, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    expect(run(v.variant).leadTimes).toEqual(run(known).leadTimes);
    expect(v.assumptions.join('\n')).toMatch(/агент работает с 9 до 18 по суткам/);
    expect(v.assumptions.join('\n')).not.toMatch(/без смен \(круглосуточно\)/);
  });

  it('--agent-hours step — по сменам людей шага (где людей > 0 — параллельность агента); у пула и без смен — отказ', () => {
    const shifts = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 3 }, { until: 24, servers: 1 }] };
    const v = ok(agentStepVariant(line({ staffing: shifts }), { step: 'S', speed: 2, parallel: 2, agentHours: 'step' }));
    expect(v.variant.stations.find((s) => s.id === 'S')!.staffing).toEqual({ period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 2 }, { until: 24, servers: 2 }] });
    expect(agentStepProblems(line(), { step: 'S', speed: 2, agentHours: 'step' }).join()).toMatch(/нет смен/);
    expect(agentStepProblems(line(), { step: 'S', speed: 2, agentHours: [18, 9] }).join()).toMatch(/0 ≤ с < до ≤ 24/);
  });

  it('--people n у шага людей со сменами: не больше n в каждой смене, часы прежние (раньше — отказ)', () => {
    const shifts = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 3 }, { until: 24, servers: 1 }] };
    const v = ok(agentStepVariant(line({ staffing: shifts }), { step: 'S', speed: 2, escalateShare: 0.3, people: 2 }));
    expect(v.variant.stations.find((s) => s.id === 'S_people')!.staffing!.steps).toEqual([{ until: 8, servers: 0 }, { until: 20, servers: 2 }, { until: 24, servers: 1 }]);
    expect(v.assumptions.join('\n')).toMatch(/не больше 2 человек одновременно в каждой смене/);
  });

  it('CLI: --agent-hours 9..18 | step; мусор — ошибка', () => {
    expect(parseAgentStepArgs(['agent-step', 'm.json', '--step', 'S', '--speed', '2', '--agent-hours', '9..18'])).toMatchObject({ ok: true, args: { spec: { agentHours: [9, 18] } } });
    expect(parseAgentStepArgs(['agent-step', 'm.json', '--step', 'S', '--speed', '2', '--agent-hours', 'step'])).toMatchObject({ ok: true, args: { spec: { agentHours: 'step' } } });
    expect(parseAgentStepArgs(['agent-step', 'm.json', '--step', 'S', '--speed', '2', '--agent-hours', 'утро'])).toMatchObject({ ok: false, error: expect.stringMatching(/с\.\.до/) });
  });
});

describe('Б-744: ставок людей нет — денежного вердикта нет', () => {
  async function cli(argv: string[]): Promise<{ code: number; doc: any }> {
    const out: string[] = [];
    const code = await opsMain(argv, () => {}, (s) => out.push(s));
    return { code, doc: JSON.parse(out.join('')) };
  }
  it('линия с выручкой, но без ставки людей: вердикт по времени, «по деньгам вывода нет», прибыль — справочно; со ставкой — деньги в вердикте', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-step-u3-'));
    try {
      const { rate: _r, ...st } = line({ serviceMean: 0.6, serviceCv: 0.8 }).stations[0]!;
      const f = join(dir, 'norate.json');
      writeFileSync(f, exportSandbox({ ...line(), stations: [st], costs: { revenuePerUnit: 50 } }));
      const argv = ['--step', 'S', '--speed', '3', '--escalate', '0.2', '--handoff', '0.05', '--people', '1', '--R', '5', '--seed', '5', '--warmup', '20', '--horizon', '1500'];
      const r = await cli(['agent-step', f, ...argv]);
      expect(r.code, JSON.stringify(r.doc.errors)).toBe(0);
      const res = r.doc.result;
      expect(res.money).not.toBeNull();
      expect(res.verdict).toMatch(/по деньгам вывода нет: ставки людей шага не заданы \(rate\)/);
      expect(res.verdict).not.toMatch(/по прибыли/);
      expect(res.verdict).toMatch(/^агент на шаге лучше по «p95 времени прохода»/);
      const f2 = join(dir, 'rate.json');
      writeFileSync(f2, exportSandbox({ ...line({ serviceMean: 0.6, serviceCv: 0.8, rate: 30 }), costs: { revenuePerUnit: 50 } }));
      const r2 = await cli(['agent-step', f2, ...argv]);
      expect(r2.doc.result.verdict).toMatch(/по прибыли/);
      expect(r2.doc.result.verdict).not.toMatch(/вывода нет/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);
});

describe('Б-740: смешанная раздача — агент рядом с людьми шага пула (--mixed)', () => {
  const pool = (): SandboxNet => ({
    source: { lambda: 2.4, cv: 1 },
    stations: [{ id: 'S', label: 'Ответ', serviceMean: 1, serviceCv: 0.8, servers: 1, staffedBy: 'pool', shape: 'gamma', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    resources: [{ id: 'P1', skills: { S: 1 } }, { id: 'P2', skills: { S: 1 } }],
  });
  it('агент скорости 1 без долей и своего cv ≡ третий человек пула (бит-в-бит)', () => {
    const v = ok(agentStepVariant(pool(), { step: 'S', speed: 1, mixed: true }));
    expect(v.removedPeople).toEqual([]);
    const known = pool();
    known.resources!.push({ id: 'AG_S_1', skills: { S: 1 } });
    expect(run(v.variant).leadTimes).toEqual(run(known).leadTimes);
  });

  it('свой разброс и скорость агента — в ядре по исполнителю; эскалация на шаг людей ≈ p × проходов агента; люди остаются', () => {
    const v = ok(agentStepVariant(pool(), { step: 'S', speed: 3, cv: 0.2, escalateShare: 0.25, handoff: 0.1, mixed: true }));
    const ag = v.variant.resources!.find((r) => r.id === 'AG_S_1')!;
    expect(ag).toMatchObject({ executorType: 'agent', skills: { S: 3 }, skillCv: { S: 0.2 }, agent: { escalateShare: 0.25, escalateTo: 'S_people' } });
    expect(v.variant.resources!.filter((r) => r.skills['S_people'] !== undefined).map((r) => r.id)).toEqual(['P1', 'P2']);
    expect(v.variant.stations.find((s) => s.id === 'S_people')!.serviceMean).toBeCloseTo(1.1, 12);
    const r = simulate(toNetworkCfg(v.variant), { seed: 7, warmup: 50, horizon: 6_000, telemetry: { bucket: 5_950, eventLog: true } });
    const log = r.eventLog ?? [];
    const byAgent = log.filter((e) => e.node === 'S' && e.by === 'AG_S_1').length;
    const byPeople = log.filter((e) => e.node === 'S' && (e.by === 'P1' || e.by === 'P2')).length;
    const esc = log.filter((e) => e.node === 'S_people').length;
    expect(byAgent).toBeGreaterThan(1000);
    expect(byPeople).toBeGreaterThan(100);
    expect(Math.abs(esc / byAgent - 0.25)).toBeLessThan(0.03);
    expect(v.assumptions.join('\n')).toMatch(/агент и люди на одном шаге: 1 слот\(а\) агента рядом с 2 чел\./);
    expect(v.variant.params!['person.AG_S_1.skill.S']).toMatchObject({ tag: 'assumed' });
  }, 60_000);

  it('отказы: шаг со своими людьми, --shape, --cv при квантилях; CLI --mixed без значения', () => {
    expect(agentStepVariant(line(), { step: 'S', speed: 2, mixed: true })).toMatch(/только у шага из пула людей/);
    expect(agentStepVariant(pool(), { step: 'S', speed: 2, shape: 'gamma', mixed: true })).toMatch(/--shape уберите/);
    expect(parseAgentStepArgs(['agent-step', 'm.json', '--step', 'S', '--speed', '2', '--mixed', '--escalate', '0.2'])).toMatchObject({ ok: true, args: { spec: { mixed: true, escalateShare: 0.2 } } });
  });
});
