/**
 * "Put an agent on step X" (`agent-step.ts`, `ops agent-step`). Known answers:
 *   • an agent with speed 1, no shares, the same parallelism and shape — the run is BIT FOR BIT that of the base;
 *   • speed k (+ its own cv) ≡ a step with serviceMean / k (and that cv), bit for bit;
 *   • escalation p + handoff t + n people ≡ the manual network "agent step → p to the people step (time + t, n people)", bit for bit;
 *   • flows: agent passes λ/(1 − q), to people p·λ/(1 − q) (±3 %); the per-job formula — exactly;
 *   • payroll: the step's people removed → 0; the agent slot at its rate; n people on escalations → n × rate; agentCost = c × passes;
 *   • the cases clinic (pool reception), B2B (SDR qualification), car service (intake): the variant is assembled, refusals are
 *     in words (a physical resource, an approval, the wrong step), the agent's numbers are marked "assumed" / "measured" with a range;
 *   • the base does not change (the same object and the same content).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { simulate } from '@ops/core';
import { toNetworkCfg, importSandbox, exportSandbox, SANDBOX_SINK, type SandboxNet, type SandboxStation } from './sandbox.js';
import { agentStepVariant, agentStepProblems, agentPerRequest, agentStepVerdict, humansOnStep, type AgentStepSpec, type AgentStepVariant } from './agent-step.js';
import { payroll } from './payroll.js';
import { evaluateRunEconomics, DEFAULT_ECONOMICS } from './economics.js';
import { loadNet } from '../cli/ops-more.js';
import { opsMain } from '../cli/ops-run.js';
import { parseAgentStepArgs } from '../cli/ops-agent-step.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const caseNet = (rel: string): SandboxNet => {
  const l = loadNet(readFileSync(join(CASES, rel), 'utf8'));
  if (Array.isArray(l)) throw new Error(JSON.stringify(l));
  return l.net;
};
const RUN = { seed: 7, warmup: 50, horizon: 4_000 };
const run = (n: SandboxNet) => simulate(toNetworkCfg(n), RUN);
const ok = (r: AgentStepVariant | string): AgentStepVariant => { if (typeof r === 'string') throw new Error(r); return r; };

/** one line: step S with its own people (2 people, rate 3) → exit */
const line = (st: Partial<SandboxStation> = {}, lambda = 3): SandboxNet => ({
  source: { lambda, cv: 1 },
  stations: [{ id: 'S', label: 'Ответ клиенту', serviceMean: 0.5, serviceCv: 0.7, servers: 2, rate: 3, out: [{ to: SANDBOX_SINK, prob: 1 }], ...st }],
});

describe('агент на шаг: бит-в-бит известные ответы', () => {
  it('скорость 1, без долей, та же параллельность и форма — прогон как у базы', () => {
    const base = line();
    const v = ok(agentStepVariant(base, { step: 'S', speed: 1 }));
    expect(v.peopleStep).toBeNull();
    const a = run(base);
    const b = run(v.variant);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(b.stations).toEqual(a.stations);
  });

  it('скорость k и свой cv ≡ шаг с serviceMean / k и этим cv', () => {
    const v = ok(agentStepVariant(line(), { step: 'S', speed: 2.5, cv: 0.2, parallel: 1 }));
    const known = line({ serviceMean: 0.5 / 2.5, serviceCv: 0.2, servers: 1 });
    expect(run(v.variant).leadTimes).toEqual(run(known).leadTimes);
  });

  it('эскалация p + передача t + людей n ≡ ручная сеть с шагом людей', () => {
    const v = ok(agentStepVariant(line(), { step: 'S', speed: 4, parallel: 3, escalateShare: 0.3, handoff: 0.1, people: 1 }));
    expect(v.peopleStep).toBe('S_people');
    const known: SandboxNet = {
      source: { lambda: 3, cv: 1 },
      stations: [
        { id: 'S', serviceMean: 0.125, serviceCv: 0.7, servers: 3, out: [{ to: SANDBOX_SINK, prob: 0.7 }, { to: 'S_people', prob: 0.3 }] },
        { id: 'S_people', serviceMean: 0.6, serviceCv: 0.7, servers: 1, rate: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const r = run(v.variant);
    const k = run(known);
    expect(r.leadTimes).toEqual(k.leadTimes);
    expect(r.stations.map((s) => s.served)).toEqual(k.stations.map((s) => s.served));
  });

  it('потоки: проходов λ/(1 − q), людям p·λ/(1 − q) — ±3 %; формула на заявку точна', () => {
    const q = 0.2; const p = 0.2;
    const v = ok(agentStepVariant(line({}, 2), { step: 'S', speed: 3, reworkShare: q, escalateShare: p }));
    const r = simulate(toNetworkCfg(v.variant), { seed: 3, warmup: 100, horizon: 40_000 });
    const arrivals = r.departures;
    const sA = r.stations.find((s) => s.id === 'S')!.served;
    const sP = r.stations.find((s) => s.id === 'S_people')!.served;
    expect(Math.abs(sA / arrivals / (1 / (1 - q)) - 1)).toBeLessThan(0.03);
    expect(Math.abs(sP / arrivals / (p / (1 - q)) - 1)).toBeLessThan(0.03);
    const f = agentPerRequest(0.5, { step: 'S', speed: 3, reworkShare: q, escalateShare: p, handoff: 0.1, costPerCall: 2 });
    expect(f.passes).toBe(1 / 0.8);
    expect(f.selfShare).toBe((1 - q - p) / (1 - q));
    expect(f.escalatedShare).toBe(p / (1 - q));
    expect(f.agentTime).toBe(1.25 * 0.5 / 3);
    expect(f.humanTimeAfter).toBe(0.25 * 0.6);
    expect(f.callCost).toBe(2 * 1.25);
    expect(agentPerRequest(0.5, { step: 'S', speed: 3 }).callCost).toBeNull();
  });

  it('база не меняется', () => {
    const base = line({ staffing: { steps: [{ until: 8, servers: 0 }, { until: 20, servers: 2 }, { until: 24, servers: 0 }], period: 24 } });
    const snap = structuredClone(base);
    ok(agentStepVariant(base, { step: 'S', speed: 2, escalateShare: 0.2, handoff: 0.05 }));
    expect(base).toEqual(snap);
  });

  it('смены: у агента сняты (круглосуточно), у шага людей — прежние; параллельность по умолчанию — максимум смены', () => {
    const shifts = { steps: [{ until: 8, servers: 0 }, { until: 20, servers: 2 }, { until: 24, servers: 0 }], period: 24 };
    const v = ok(agentStepVariant(line({ staffing: shifts, servers: 1 }), { step: 'S', speed: 2, escalateShare: 0.2 }));
    const a = v.variant.stations.find((s) => s.id === 'S')!;
    const h = v.variant.stations.find((s) => s.id === 'S_people')!;
    expect(a.staffing).toBeUndefined();
    expect(a.servers).toBe(2);
    expect(h.staffing).toEqual(shifts);
    expect(v.assumptions.some((t) => /без смен/.test(t))).toBe(true);
  });
});

describe('агент на шаг: деньги через существующую модель', () => {
  const W = 100;
  it('люди шага сняты → их ФОТ 0; слот агента по ставке; на эскалациях n человек → n × ставка', () => {
    expect(payroll(line(), W, 1).total).toBe(2 * 3 * W);
    expect(payroll(ok(agentStepVariant(line(), { step: 'S', speed: 2 })).variant, W, 1).total).toBe(0);
    expect(payroll(ok(agentStepVariant(line(), { step: 'S', speed: 2, slotRate: 0.5, parallel: 4 })).variant, W, 1).total).toBe(4 * 0.5 * W);
    expect(payroll(ok(agentStepVariant(line(), { step: 'S', speed: 2, escalateShare: 0.2, people: 1 })).variant, W, 1).total).toBe(1 * 3 * W);
  });

  it('agentCost = цена вызова × проходов агента (с переделками)', () => {
    const v = ok(agentStepVariant(line(), { step: 'S', speed: 2, reworkShare: 0.1, costPerCall: 0.7 })).variant;
    const r = run(v);
    const e = evaluateRunEconomics(v, r, DEFAULT_ECONOMICS, RUN.warmup);
    expect(e.agentCost).toBe(0.7 * r.stations.find((s) => s.id === 'S')!.served);
    expect('agentCost' in evaluateRunEconomics(line(), run(line()), DEFAULT_ECONOMICS, RUN.warmup)).toBe(false);
  });
});

describe('агент на шаг: кейсы', () => {
  it('клиника: регистратура (пул) — эскалации к тем же администраторам, люди не уходят', () => {
    const base = caseNet('clinic/model.json');
    expect(humansOnStep(base, base.stations.find((s) => s.id === 'REG')!)).toBe(2);
    const v = ok(agentStepVariant(base, { step: 'REG', speed: 3, cv: 0.3, escalateShare: 0.25, handoff: 0.03, costPerCall: 15 }));
    const adm1 = v.variant.resources!.find((r) => r.id === 'adm1')!;
    expect(adm1.skills).toEqual({ PAY: 1, REG_people: 1 });
    expect(v.removedPeople).toEqual([]);
    const reg = v.variant.stations.find((s) => s.id === 'REG')!;
    expect([reg.staffedBy, reg.servers, reg.serviceCv, reg.agent?.escalateTo]).toEqual([undefined, 2, 0.3, 'REG_people']);
    expect(v.variant.stations.find((s) => s.id === 'REG_people')!.serviceMean).toBeCloseTo(0.11, 12);
    // marks: everything about the agent is "assumed", a range — where given
    expect(v.variant.params!['REG.agent.speed']!.tag).toBe('assumed');
    expect(v.variant.params!['REG.agent.escalateShare']!.tag).toBe('assumed');
    expect(v.numbers.every((x) => x.status === 'assumed')).toBe(true);
    expect(() => run(v.variant)).not.toThrow();
  });

  it('B2B: квалификация SDR — без эскалации SDR уходят из модели (названо), с эскалацией — остаются', () => {
    const base = caseNet('b2b-sales/net.json');
    const gone = ok(agentStepVariant(base, { step: 'QUAL', speed: 5 }));
    expect(gone.removedPeople).toEqual(['sdr1', 'sdr2']);
    expect(gone.assumptions.some((t) => /уходят люди.*sdr1, sdr2.*ФОТ снят/.test(t))).toBe(true);
    const kept = ok(agentStepVariant(base, { step: 'QUAL', speed: 5, escalateShare: 0.4, measured: ['speed'], ranges: { escalateShare: [0.2, 0.6] } }));
    expect(kept.removedPeople).toEqual([]);
    expect(kept.variant.params!['QUAL.agent.speed']!.tag).toBe('measured');
    expect(kept.variant.params!['QUAL.agent.escalateShare']).toMatchObject({ tag: 'assumed', lo: 0.2, hi: 0.6 });
    // escalations to people: the SDR has the skill on the people step
    expect(kept.variant.resources!.find((r) => r.id === 'sdr1')!.skills).toEqual({ QUAL_people: 1 });
  });

  it('отказы словами: физический ресурс, согласование/планёрка, не найден, доли, лишние числа', () => {
    const clinic = caseNet('clinic/model.json');
    const b2b = caseNet('b2b-sales/net.json');
    const auto = caseNet('autoservice/model.json');
    const why = (n: SandboxNet, s: AgentStepSpec): string => agentStepProblems(n, s).join(' | ');
    expect(why(clinic, { step: 'THER', speed: 2 })).toMatch(/физический ресурс \(cab_ther\)/);
    expect(why(auto, { step: 'DIAG', speed: 2 })).toMatch(/физический ресурс \(lift\)/);
    expect(why(b2b, { step: 'PROP', speed: 2 })).toMatch(/согласование или планёрка/);
    expect(why(b2b, { step: 'NEG', speed: 2 })).toMatch(/согласование или планёрка/);
    expect(why(clinic, { step: 'NOPE', speed: 2 })).toBe('шаг «NOPE» не найден');
    expect(why(clinic, { step: 'REG', speed: 0 })).toMatch(/скорость агента — число > 0/);
    expect(why(clinic, { step: 'REG', speed: 2, escalateShare: 0.6, reworkShare: 0.4 })).toMatch(/≥ 100%/);
    expect(why(clinic, { step: 'REG', speed: 2, handoff: 0.1 })).toMatch(/передачи без эскалации/);
    expect(why(clinic, { step: 'REG', speed: 2, escalateShare: 0.1, people: 1 })).toMatch(/только у шага со своими людьми/);
    expect(why(line(), { step: 'S', speed: 2, people: 1 })).toMatch(/без эскалации — им нечего делать/);
    expect(why(line(), { step: 'S', speed: 2, parallel: 1.5 })).toMatch(/целое ≥ 1/);
    expect(why(line(), { step: 'S', speed: 2, shape: 'quantiles' })).toMatch(/по квантилям/);
    expect(why(line(), { step: 'S', speed: 2, ranges: { speed: [3, 1] } })).toMatch(/мин ≤ макс/);
    expect(why(line(), { step: 'S', speed: 2, escalateShare: 0.2, handoff: 0.1, people: 2 })).toBe('');
    // a given number outside its own range, a range for a number that is absent — the input is refused
    expect(agentStepVariant(line(), { step: 'S', speed: 2, ranges: { speed: [1, 3] } })).not.toBeTypeOf('string');
    expect(agentStepVariant(line(), { step: 'S', speed: 2, ranges: { speed: [3, 4] } })).toMatch(/вилка «speed» 3..4 не содержит заданного значения 2/);
    expect(agentStepVariant(line(), { step: 'S', speed: 2, ranges: { speed: [1, 1.5] } })).toMatch(/не содержит заданного значения 2/);
    expect(agentStepVariant(line(), { step: 'S', speed: 2, ranges: { reworkShare: [0.1, 0.3] } })).toMatch(/вилка «reworkShare» 0.1..0.3 не содержит заданного значения 0/);
    expect(agentStepVariant(line(), { step: 'S', speed: 2, ranges: { costPerCall: [1, 2] } })).toMatch(/вилка «costPerCall» у числа, которого в варианте нет/);
    expect(agentStepVariant(line(), { step: 'S', speed: 2, ranges: { handoff: [0, 1] } })).toMatch(/вилка «handoff» у числа, которого в варианте нет \(передача без эскалации\)/);
    // the agent is already there — a second time is not allowed
    const twice = ok(agentStepVariant(line(), { step: 'S', speed: 2 })).variant;
    expect(why(twice, { step: 'S', speed: 2 })).toMatch(/агент уже стоит/);
    expect(agentStepVariant(clinic, { step: 'THER', speed: 2 })).toMatch(/физический ресурс/);
  });

  it('автосервис: приёмка (пул) — вариант собирается и считается', () => {
    const base = caseNet('autoservice/model.json');
    const v = ok(agentStepVariant(base, { step: 'RECV', speed: 2, escalateShare: 0.3, handoff: 0.05 }));
    expect(v.variant.resources!.find((r) => r.id === 'adv')!.skills).toEqual({ QC: 1, RECV_people: 1 });
    expect(() => run(v.variant)).not.toThrow();
  });
});

describe('агент на шаг: вердикт словами', () => {
  const T = 'P95';
  const Q = '«P95»';
  it('таблица исходов', () => {
    expect(agentStepVerdict({ verdict: 'better', metric: T }, { verdict: 'better' }, [])).toBe(`ставить: агент лучше и по ${Q}, и по прибыли (числа агента — замер)`);
    expect(agentStepVerdict({ verdict: 'worse', metric: T }, { verdict: 'worse' }, [])).toMatch(/^не ставить: агент хуже и по/);
    expect(agentStepVerdict({ verdict: 'better', metric: T }, { verdict: 'worse' }, [])).toMatch(/^размен: агент лучше по «P95», но прибыль ниже/);
    expect(agentStepVerdict({ verdict: 'worse', metric: T }, { verdict: 'better' }, [])).toMatch(/^размен: прибыль выше, но по «P95» хуже/);
    // "not visible" ≠ "not needed"; "not needed" — only a provably small effect on all metrics
    expect(agentStepVerdict({ verdict: 'indistinguishable', metric: T }, { verdict: 'immaterial' }, [])).toMatch(/^не доказано ни «лучше», ни «хуже»: по «P95» разница не видна при этой точности \(не доказана\), по прибыли разница несущественна .* увеличьте --horizon или --R/);
    expect(agentStepVerdict({ verdict: 'indistinguishable', metric: T }, { verdict: 'indistinguishable' }, [])).toMatch(/^не доказано ни «лучше», ни «хуже»/);
    expect(agentStepVerdict({ verdict: 'immaterial', metric: T }, { verdict: 'immaterial' }, [])).toMatch(/^агент здесь не нужен: и по «P95», и по прибыли разница различима, но несущественна/);
    expect(agentStepVerdict({ verdict: 'immaterial', metric: T }, null, [])).toMatch(/^агент здесь не нужен: по «P95» разница различима, но несущественна/);
    expect(agentStepVerdict({ verdict: 'indistinguishable', metric: T }, null, [])).toMatch(/^не доказано ни «лучше», ни «хуже»: по «P95» разница не видна .* увеличьте --horizon или --R; по деньгам не сравнивалось/);
    expect(agentStepVerdict({ verdict: 'not-run', metric: T }, { verdict: 'better' }, [])).toMatch(/^вывода нет: сравнение по «P95» не посчитано/);
    expect(agentStepVerdict({ verdict: 'better', metric: T }, { verdict: 'not-run' }, ['--speed'])).toMatch(/^вывода нет: сравнение по прибыли не посчитано.*УСЛОВНО/);
    expect(agentStepVerdict({ verdict: 'not-run', metric: T }, null, [])).toMatch(/^вывода нет: сравнение по «P95» не посчитано/);
    expect(agentStepVerdict({ verdict: 'better', metric: T }, { verdict: 'indistinguishable' }, [])).toMatch(/^агент лучше по «P95»; по прибыли разница не видна при этой точности \(не доказана\)/);
    expect(agentStepVerdict({ verdict: 'better', metric: T }, { verdict: 'immaterial' }, [])).toMatch(/^агент лучше по «P95»; по прибыли разница несущественна/);
    expect(agentStepVerdict({ verdict: 'immaterial', metric: T }, { verdict: 'better' }, [])).toMatch(/^агент выгоднее по прибыли/);
    expect(agentStepVerdict({ verdict: 'worse', metric: T }, { verdict: 'indistinguishable' }, [])).toMatch(/^не ставить: агент хуже по «P95»/);
    expect(agentStepVerdict({ verdict: 'indistinguishable', metric: T }, { verdict: 'worse' }, [])).toMatch(/^не ставить: прибыль ниже/);
    expect(agentStepVerdict({ verdict: 'better', metric: T }, null, [])).toMatch(/по деньгам не сравнивалось/);
    expect(agentStepVerdict({ verdict: 'better', metric: T }, { verdict: 'better' }, ['--speed', '--escalate'])).toMatch(/УСЛОВНО: числа агента не измерены \(--speed, --escalate\)/);
  });
});

describe('ops agent-step (CLI)', () => {
  const clinic = join(CASES, 'clinic/model.json');
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  const check = ajv.compile(JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contract/output.schema.json', import.meta.url)), 'utf8')) as object);
  async function cli(argv: string[]): Promise<{ code: number; doc: any; log: string[] }> {
    const out: string[] = []; const log: string[] = [];
    const code = await opsMain(argv, (s) => log.push(s), (s) => out.push(s));
    return { code, doc: JSON.parse(out.join('')), log };
  }

  it('клиника: регистратура → агент; вердикт, допущения, деньги, края вилки; конверт по схеме', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-step-'));
    try {
      const vOut = join(dir, 'variant.json');
      const r = await cli(['agent-step', clinic, '--step', 'REG', '--speed', '3', '--escalate', '0.25', '--handoff', '0.03', '--cost', '15',
        '--range', 'escalate=0.1..0.5', '--variant-out', vOut, '--R', '3', '--seed', '5', '--warmup', '24', '--horizon', '400']);
      expect(r.code, JSON.stringify(r.doc.errors)).toBe(0);
      const res = r.doc.result;
      expect(check(r.doc) ? true : ajv.errorsText(check.errors)).toBe(true);
      expect(res.peopleStep).toBe('REG_people');
      expect(res.verdict).toMatch(/УСЛОВНО: числа агента не измерены \(--speed, --cv, --parallel, --escalate, --handoff, --rework, --cost\)/);
      expect(res.verdict).toMatch(/по учебной ставке людей/);
      expect(res.assumptions.some((x: string) => /ставки людей шага не заданы/.test(x))).toBe(true);
      expect(res.money).not.toBeNull();
      expect(res.time.rows).toHaveLength(2);
      // a specific outcome (seed 5, R 3, horizon 400): the difference is visible neither at the centre nor at the edges —
      // reception is not the clinic's bottleneck; the verdict is "not proven", not "not needed"
      expect([res.time.rows[1].verdict, res.money.rows[1].verdict]).toEqual(['indistinguishable', 'indistinguishable']);
      expect(res.verdict).toMatch(/^не доказано ни «лучше», ни «хуже»:.*увеличьте --horizon или --R/);
      expect(res.edges.map((e: any) => [e.key, e.side, e.value, e.time, e.money])).toEqual([
        ['escalateShare', 'lo', 0.1, 'indistinguishable', 'indistinguishable'], ['escalateShare', 'hi', 0.5, 'indistinguishable', 'indistinguishable']]);
      expect(res.edgesNote).toBe('вердикт держится на краях всех вилок: доля проходов, переданных людям (эскалация) 0.1..0.5');
      expect(res.perRequest.selfShare).toBe(0.75);
      expect(r.log.some((s) => /вердикт — /.test(s))).toBe(true);
      // the saved variant is read and again gives the refusal "the agent is already there"
      const saved = importSandbox(readFileSync(vOut, "utf8")).net;
      expect(saved.stations.find((s) => s.id === 'REG')!.agent?.speed).toBe(3);
      const again = await cli(['agent-step', vOut, '--step', 'REG', '--speed', '3']);
      expect([again.code, again.doc.status]).toEqual([1, 'refused']);
      expect(again.doc.errors[0].text).toMatch(/агент уже стоит/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);

  it('линия поддержки (узкое место): «ставить»; край эскалации 0.6 переворачивает вердикт; несобираемый край — «не проверен»', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-step-'));
    try {
      const f = join(dir, 'support.json');
      writeFileSync(f, exportSandbox({ ...line({ serviceMean: 0.6, serviceCv: 0.8, rate: 30 }), costs: { revenuePerUnit: 50 } }));
      const r = await cli(['agent-step', f, '--step', 'S', '--speed', '3', '--escalate', '0.2', '--handoff', '0.05', '--cost', '0.5', '--people', '1',
        '--range', 'escalate=0.05..0.6', '--range', 'rework=0..0.9', '--R', '5', '--seed', '5', '--warmup', '20', '--horizon', '1500']);
      expect(r.code, JSON.stringify(r.doc.errors)).toBe(0);
      const res = r.doc.result;
      expect(check(r.doc) ? true : ajv.errorsText(check.errors)).toBe(true);
      expect([res.time.rows[1].verdict, res.money.rows[1].verdict]).toEqual(['better', 'better']);
      expect(res.time.rows[1].mean).toBeLessThan(res.time.rows[0].mean);
      expect(res.money.rows[1].mean).toBeGreaterThan(res.money.rows[0].mean);
      expect(res.verdict).toMatch(/^ставить: агент лучше и по «p95 времени прохода», и по прибыли — УСЛОВНО/);
      expect(res.edges.map((e: any) => [e.key, e.side, e.value, e.time, e.money])).toEqual([
        ['escalateShare', 'lo', 0.05, 'better', 'better'], ['escalateShare', 'hi', 0.6, 'worse', 'worse'],
        ['reworkShare', 'lo', 0, 'better', 'better'], ['reworkShare', 'hi', 0.9, 'refused', 'refused']]);
      // an edge that cannot be assembled is neither a verdict change nor "measure first"
      expect(res.edgesNote).toBe('вердикт меняется: доля проходов, переданных людям (эскалация) = 0.6 → время «хуже», деньги «хуже» — измерить первым: --escalate'
        + '; края не проверены: доля проходов с ошибкой агента → переделка = 0.9 (эскалация + переделка ≥ 100% — агент не решает ни одной заявки)');
      // only the edge that cannot be assembled in the range — "holds on the checked edges", not "changes"
      const r2 = await cli(['agent-step', f, '--step', 'S', '--speed', '3', '--escalate', '0.2', '--cost', '0.5', '--range', 'rework=0..0.9', '--R', '5', '--seed', '5', '--warmup', '20', '--horizon', '1500']);
      expect(r2.doc.result.edgesNote).toMatch(/^вердикт держится на проверенных краях: доля проходов с ошибкой агента → переделка 0..0.9; края не проверены: .* = 0.9/);
      // both edges of the only range cannot be assembled (share < 0 and sum ≥ 100 %) — "not checked", the verdict is the main one
      const r4 = await cli(['agent-step', f, '--step', 'S', '--speed', '3', '--escalate', '0.05', '--rework', '0.1', '--range', 'rework=-0.1..0.99', '--R', '3', '--seed', '5', '--warmup', '20', '--horizon', '300']);
      expect(r4.code, JSON.stringify(r4.doc.errors)).toBe(0);
      expect(r4.doc.result.edges.map((e: any) => e.time)).toEqual(['refused', 'refused']);
      expect(r4.doc.result.edgesNote).toMatch(/^не проверено: ни один край вилок не собирается; края не проверены: .* = -0.1 \(доля переделки — от 0 до 1/);
      // a number outside its own range — the input is refused
      const r3 = await cli(['agent-step', f, '--step', 'S', '--speed', '3', '--range', 'speed=4..6', '--R', '3', '--horizon', '300']);
      expect([r3.code, r3.doc.status]).toEqual([1, 'refused']);
      expect(r3.doc.errors[0].text).toMatch(/вилка «speed» 4..6 не содержит заданного значения 3/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);

  it('без вилок — «не проверено»; без цен в модели — деньги не сравниваются', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-step-'));
    try {
      const f = join(dir, 'line.json');
      const { rate: _r, ...st } = line().stations[0]!;
      writeFileSync(f, exportSandbox({ ...line(), stations: [st] }));
      const r = await cli(['agent-step', f, '--step', 'S', '--speed', '2', '--cost', '1', '--R', '3', '--horizon', '300', '--warmup', '10']);
      expect(r.code, JSON.stringify(r.doc.errors)).toBe(0);
      expect(r.doc.result.money).toBeNull();
      expect(r.doc.result.edgesNote).toMatch(/^не проверено/);
      expect(r.doc.warnings.some((w: any) => /прибыль не сравнивалась/.test(w.text))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  it('ошибки аргументов — конверт error, код 2', async () => {
    for (const [argv, re] of [
      [['agent-step', clinic, '--speed', '2'], /--step/],
      [['agent-step', clinic, '--step', 'REG'], /--speed обязателен/],
      [['agent-step', clinic, '--step', 'REG', '--speed', 'x'], /число/],
      [['agent-step', clinic, '--step', 'REG', '--speed', '2', '--range', 'speed=3'], /ключ=мин..макс/],
      [['agent-step', clinic, '--step', 'REG', '--speed', '2', '--measured', 'speed,wow'], /неизвестно «wow»/],
      [['agent-step', clinic, '--step', 'REG', '--speed', '2', '--metric', 'profit'], /прибыль сравнивается всегда/],
      [['agent-step', clinic, '--step', 'REG', '--speed', '2', '--parallel', '0'], /--parallel: целое/],
    ] as Array<[string[], RegExp]>) {
      const r = await cli(argv);
      expect([r.code, r.doc.status, r.doc.meta.tool]).toEqual([2, 'error', 'ops agent-step']);
      expect(r.doc.errors[0].text).toMatch(re);
    }
    const p = parseAgentStepArgs(['agent-step', 'm.json', '--step', 'A', '--speed', '2', '--escalate', '0.2', '--measured', 'speed,escalate', '--range', 'speed=1..3']);
    expect(p.ok && p.args.spec).toEqual({ step: 'A', speed: 2, escalateShare: 0.2, measured: ['speed', 'escalateShare'], ranges: { speed: [1, 3] } });
  });
});
