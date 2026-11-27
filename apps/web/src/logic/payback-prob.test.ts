/**
 * The probability of paying back. The judges:
 *  - P = the share of replications; a manual recount over paired Δprofit (the same runner, the same seeds) gives the same k;
 *  - deterministic: two builds of the artifact → the same P;
 *  - without a horizon the artifact is bit for bit as before (no new field);
 *  - boundaries: "paid back exactly" counts, a zero benefit at a zero price does not; the Wilson interval is verified.
 */
import { describe, it, expect } from 'vitest';
import { replicate } from '@ops/core';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { DEFAULT_ECONOMICS, evaluateRunEconomics } from './economics.js';
import { candidateInterventions, applyIntervention } from './interventions.js';
import { buildScenarios } from './uncertainty.js';
import { buildDecision, renderDecisionMarkdown } from './decision.js';
import { paybackProbability, paybackProbabilityText, wilson } from './payback-prob.js';

describe('П6 6.2: paybackProbability — чистая функция', () => {
  it('k — репликации с Δ > 0 и Δ/окно·горизонт ≥ цены; «ровно» считается', () => {
    // window 10, horizon 100 → a replication pays back a price of 50 at Δ ≥ 5
    const x = paybackProbability(50, [5, 4.999, 10, -3, 0], 10, 100);
    expect(x).toMatchObject({ k: 2, n: 5, p: 0.4, horizon: 100 });
  });
  it('нулевая цена: окупается только положительная выгода', () => {
    expect(paybackProbability(0, [0, 1, -1], 10, 100).k).toBe(1);
  });
  it('Уилсон: 5 из 5 — не 100% с уверенностью, нижний край ≈ 56.6%', () => {
    const w = wilson(5, 5);
    expect(w.lo).toBeCloseTo(0.5655, 3);
    expect(w.hi).toBe(1);
    const h = wilson(5, 10);
    expect(h.lo).toBeCloseTo(0.2366, 3);
    expect(h.hi).toBeCloseTo(0.7634, 3);
    expect(wilson(0, 5).lo).toBe(0);
  });
  it('Уилсон не выходит за [0; 1] из-за округления (16 из 16 → hi ровно 1; 0 из 27 → lo ровно 0)', () => {
    // without clamping, in floating point hi(16,16) = 1.0000000000000002 and lo(0,27) < 0 — a "probability" outside [0; 1]
    expect(wilson(16, 16).hi).toBe(1);
    expect(wilson(0, 27).lo).toBe(0);
  });
  it('битый вход — ошибка, а не молчаливое число', () => {
    expect(() => paybackProbability(-1, [1], 10, 10)).toThrow();
    expect(() => paybackProbability(1, [1], 0, 10)).toThrow();
    expect(() => paybackProbability(1, [1], 10, 0)).toThrow();
    expect(() => paybackProbability(1, [], 10, 10)).toThrow();
    expect(() => paybackProbability(1, [Number.NaN], 10, 10)).toThrow();
  });
  it('текст называет долю, k из n и интервал', () => {
    expect(paybackProbabilityText(paybackProbability(50, [5, 10, 1, 1, 1], 10, 100))).toMatch(/40% \(2 из 5 повторов; 95% ДИ 12%…77%\)/);
  });
});

describe('П6 6.2: вероятность окупиться в артефакте решения', () => {
  const RUN = { seed: 20261121, R: 5, warmup: 300, horizon: 3_000 };
  const runner = async (n: SandboxNet) => replicate(toNetworkCfg(n), RUN);
  const meta = { seed: RUN.seed, replications: RUN.R, warmup: RUN.warmup, horizon: RUN.horizon, source: 'тест' };
  // c=3, ρ=0.8: "+1 server" is profitable; without provenance — the base scenario only (cheap)
  const net: SandboxNet = {
    source: { lambda: 2.4, cv: 1, route: 'S1' },
    stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  };
  const CAPEX = 3_000;
  const candidates = candidateInterventions(net, { capex: { 'add-server': CAPEX } });
  const build = (paybackHorizon?: number) => buildDecision({
    net, spec: DEFAULT_ECONOMICS, candidates, scenarios: buildScenarios(net), run: runner, meta,
    ...(paybackHorizon !== undefined ? { paybackHorizon } : {}),
  });

  it('P = доля репликаций (ручной пересчёт), детерминирована, без горизонта — артефакт прежний', async () => {
    // a manual recount of the paired Δ by the same runner
    const add = candidates.find((c) => c.kind === 'add-server')!;
    const base = await runner(net);
    const variantNet = applyIntervention(net, add);
    const variant = await runner(variantNet);
    const diffs = variant.map((r, i) => evaluateRunEconomics(variantNet, r, DEFAULT_ECONOMICS, RUN.warmup).profit
      - evaluateRunEconomics(net, base[i]!, DEFAULT_ECONOMICS, RUN.warmup).profit);
    expect(diffs.every((d) => d > 0)).toBe(true);
    const win = base[0]!.windowLen;
    // the horizon is exactly at the third largest benefit: three replications of five pay back
    const sorted = [...diffs].sort((a, b) => b - a);
    expect(new Set(sorted).size).toBe(5);
    const horizon = (CAPEX * win) / sorted[2]!;

    const a = await build(horizon);
    const ev = a.ranked.find((e) => e.intervention.kind === 'add-server')!;
    expect(ev.paybackProb).toBeDefined();
    const manualK = diffs.filter((d) => d > 0 && (d / win) * horizon >= CAPEX).length;
    expect(ev.paybackProb!.k).toBe(manualK);
    expect(ev.paybackProb!.n).toBe(5);
    expect(ev.paybackProb!.p).toBe(manualK / 5);
    expect(manualK).toBe(3);

    // deterministic
    const again = await build(horizon);
    expect(again.ranked.find((e) => e.intervention.kind === 'add-server')!.paybackProb).toEqual(ev.paybackProb);

    // in the report — on the recommended one
    expect(a.recommended?.intervention.kind).toBe('add-server');
    expect(renderDecisionMarkdown(a)).toMatch(/Шанс окупиться:.*3 из 5 повторов/);

    // without a horizon: no field, and the artifact is bit for bit the one with a horizon minus the new field
    const plain = await build();
    expect(plain.ranked.every((e) => e.paybackProb === undefined)).toBe(true);
    const strip = (x: unknown): string => JSON.stringify(x, (k, v) => (k === 'paybackProb' ? undefined : v));
    expect(strip(plain)).toBe(strip(a));
    expect(renderDecisionMarkdown(plain)).not.toMatch(/Шанс окупиться/);
  }, 300_000);
});
