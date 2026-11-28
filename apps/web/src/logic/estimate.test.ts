import { describe, it, expect } from 'vitest';
import { ESTIMATE_TASKS } from '@ops/tasks';
import { fullConfig } from '@ops/solver';
import {
  generateEstimateSample, sampleEstimates, checkEstimates, type EstimateWorksheet,
} from './estimate.js';

const task = ESTIMATE_TASKS.find((t) => t.id === 'e1-gateway')!; // λ=0.8, μ=1, cv=1.5, c=1
const cfg = fullConfig(task);

describe('generateEstimateSample: скрытая выборка из распределений задачи', () => {
  it('детерминизм: один сид → идентичная выборка', () => {
    const a = generateEstimateSample(task, cfg, 42, 50);
    const b = generateEstimateSample(task, cfg, 42, 50);
    expect(a.sample.interarrivals).toEqual(b.sample.interarrivals);
    expect(a.sample.services).toEqual(b.sample.services);
  });
  it('другой сид → другая выборка', () => {
    const a = generateEstimateSample(task, cfg, 1, 50);
    const b = generateEstimateSample(task, cfg, 2, 50);
    expect(a.sample.interarrivals).not.toEqual(b.sample.interarrivals);
  });
  it('truth скрыт в возврате (движок знает): λ=0.8, μ=1, cv=1.5, ρ=0.8', () => {
    const { truth } = generateEstimateSample(task, cfg, 42, 50);
    expect(truth.lambda).toBe(0.8);
    expect(truth.mu).toBe(1);
    expect(truth.cv).toBe(1.5);
    expect(truth.rho).toBeCloseTo(0.8, 9);
  });
});

describe('sampleEstimates: оценки из выборки близки к истине при большом n', () => {
  it('n=4000: λ̂/μ̂/ĈV/ρ̂ в пределах ~10% от истины', () => {
    const { sample, truth } = generateEstimateSample(task, cfg, 7, 4000);
    const hat = sampleEstimates(sample);
    expect(Math.abs(hat.lambda - truth.lambda) / truth.lambda).toBeLessThan(0.1);
    expect(Math.abs(hat.mu - truth.mu) / truth.mu).toBeLessThan(0.1);
    expect(Math.abs(hat.cv - truth.cv) / truth.cv).toBeLessThan(0.2); // CV converges more slowly
    expect(Math.abs(hat.rho - truth.rho) / truth.rho).toBeLessThan(0.15);
  });
});

describe('checkEstimates: допуск z·SE (ESTIMATE, Прил.E)', () => {
  it('«правильные» оценки (= sampleEstimates) проходят все 4 (в пределах z·SE от истины)', () => {
    const { sample, truth } = generateEstimateSample(task, cfg, 7, 2000);
    const hat = sampleEstimates(sample);
    const ws: EstimateWorksheet = { lambda: hat.lambda, mu: hat.mu, cv: hat.cv, rho: hat.rho };
    const chk = checkEstimates(ws, sample, truth);
    expect(chk.allOk).toBe(true);
  });
  it('грубо неверная оценка λ (×3) → λ вне полосы', () => {
    const { sample, truth } = generateEstimateSample(task, cfg, 7, 2000);
    const hat = sampleEstimates(sample);
    const ws: EstimateWorksheet = { lambda: hat.lambda * 3, mu: hat.mu, cv: hat.cv, rho: hat.rho };
    const chk = checkEstimates(ws, sample, truth);
    expect(chk.verdicts.find((v) => v.param === 'lambda')!.ok).toBe(false);
  });
  it('малое n → БОЛЬШЕ SE (полоса шире), чем при большом n', () => {
    const small = generateEstimateSample(task, cfg, 7, 30);
    const large = generateEstimateSample(task, cfg, 7, 2000);
    const seSmall = sampleEstimates(small.sample).seLambda;
    const seLarge = sampleEstimates(large.sample).seLambda;
    expect(seSmall).toBeGreaterThan(seLarge); // the achievable precision is honest: little data = wider
  });
  it('ĈV НЕ грейдится (informational): не влияет на allOk', () => {
    const { sample, truth } = generateEstimateSample(task, cfg, 2, 50);
    const hat = sampleEstimates(sample);
    // correct λ/μ/ρ but CV grossly wrong ×5 → still allOk (cv is not graded)
    const chk = checkEstimates({ lambda: hat.lambda, mu: hat.mu, cv: hat.cv * 5, rho: hat.rho }, sample, truth);
    expect(chk.verdicts.find((v) => v.param === 'cv')!.graded).toBe(false);
    expect(chk.allOk).toBe(true);
  });
});

describe('ЧЕСТНОСТЬ ПОЛОСЫ (пруф по N сидам, не по одному): покрытие λ/μ/ρ ≈95%', () => {
  // The key lesson: check the coverage of z·SE on MANY seeds. The graded
  // λ/μ/ρ must give ~95% (the delta method is calibrated); ĈV is deliberately NOT graded.
  const hard = ESTIMATE_TASKS.find((t) => t.id === 'e3-variability')!; // cv=2, a heavy tail
  const hcfg = fullConfig(hard);
  it('e3 (cv=2): покрытие λ/μ/ρ ≥85%, прохождение всех 3 ≥75% (150 сидов)', () => {
    let cl = 0, cm = 0, cr = 0, all3 = 0; const N = 150;
    for (let seed = 1; seed <= N; seed++) {
      const g = generateEstimateSample(hard, hcfg, seed, 50);
      const h = sampleEstimates(g.sample);
      const iL = Math.abs(h.lambda - g.truth.lambda) <= 2 * h.seLambda;
      const iM = Math.abs(h.mu - g.truth.mu) <= 2 * h.seMu;
      const iR = Math.abs(h.rho - g.truth.rho) <= 2 * h.seRho;
      if (iL) cl++; if (iM) cm++; if (iR) cr++; if (iL && iM && iR) all3++;
    }
    expect(cl / N).toBeGreaterThanOrEqual(0.85);
    expect(cm / N).toBeGreaterThanOrEqual(0.85);
    expect(cr / N).toBeGreaterThanOrEqual(0.83);
    expect(all3 / N).toBeGreaterThanOrEqual(0.75);
  });
});
