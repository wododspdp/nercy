import { describe, it, expect } from 'vitest';
import { generateLadder } from './generate-ladder.js';
import type { LlmFn } from './llm.js';

const mock = (json: string): LlmFn => async () => json;

const validM3 = JSON.stringify({
  id: 'gen-m3-x', title: 'T', narrative: 'a\nb\nc', lambda: 0.5, demandCv: 1, slo: 12, sourceRoute: 'PROC',
  stations: [
    { id: 'PROC', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'QC', prob: 1 }] },
    { id: 'QC', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 0.8 }, { to: 'QC', prob: 0.2 }] },
  ],
  redHerring: 'архив копирует, не узел',
});

const validM4 = JSON.stringify({
  id: 'gen-m4-x', title: 'T', narrative: 'a', trainLen: 35, horizon: 7, period: 7, seed: 7,
  spec: { kind: 'spec', trend: { base: 30, slope: 0.5 }, seasonal: { weekly: [1.1, 1.1, 1.1, 1.2, 1.2, 0.7, 0.6] }, cv: 1 },
});

describe('generateLadder M3: валидация на истинной модели (движок)', () => {
  it('валидная структура → ok', async () => {
    const r = await generateLadder('M3', 'reconciliation', { llm: mock(validM3), maxAttempts: 1 });
    expect(r.ok, JSON.stringify(r.rejections)).toBe(true);
  });
  it('тривиальная (1 станция без петли) → reject', async () => {
    const bad = JSON.stringify({ ...JSON.parse(validM3), stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }] });
    const r = await generateLadder('M3', 'x', { llm: mock(bad), maxAttempts: 1 });
    expect(r.ok).toBe(false);
    expect(r.rejections[0]).toContain('тривиальна');
  });
  it('нестабильная (ρ≥1) → reject (движок ловит throughput≪λ)', async () => {
    const bad = JSON.stringify({ ...JSON.parse(validM3), lambda: 3 }); // QC with a self-loop at λ=3 → overload
    const r = await generateLadder('M3', 'x', { llm: mock(bad), maxAttempts: 1 });
    expect(r.ok).toBe(false);
    expect(r.rejections[0]).toContain('нестабильна');
  });
  it('барьер allow-list: любое лишнее поле (даже переименованный эталон) → reject', async () => {
    for (const extra of [{ answer: 42 }, { trueRhos: [0.5] }, { groundTruth: 1 }, { fit: 9 }]) {
      const bad = JSON.stringify({ ...JSON.parse(validM3), ...extra });
      const r = await generateLadder('M3', 'x', { llm: mock(bad), maxAttempts: 1 });
      expect(r.ok, JSON.stringify(extra)).toBe(false);
      expect(r.rejections[0]).toContain('барьер');
    }
  });
  it('нефизичный serviceMean≤0 → reject (ревью BLOCKER)', async () => {
    const bad = JSON.stringify({ ...JSON.parse(validM3), stations: [
      { id: 'PROC', serviceMean: 0, serviceCv: 1, servers: 1, out: [{ to: 'QC', prob: 1 }] },
      { id: 'QC', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
    ] });
    const r = await generateLadder('M3', 'x', { llm: mock(bad), maxAttempts: 1 });
    expect(r.ok).toBe(false);
    expect(r.rejections[0]).toContain('serviceMean');
  });
  it('out.to на фантом-узел → reject', async () => {
    const bad = JSON.stringify({ ...JSON.parse(validM3), stations: [
      { id: 'PROC', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'GHOST', prob: 1 }] },
      { id: 'QC', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
    ] });
    const r = await generateLadder('M3', 'x', { llm: mock(bad), maxAttempts: 1 });
    expect(r.ok).toBe(false);
    expect(r.rejections[0]).toContain('не станция/SINK');
  });
});

describe('generateLadder M4: валидация паттерна (есть навык бить наивный)', () => {
  it('валидный паттерн (тренд+сезон) → ok', async () => {
    const r = await generateLadder('M4', 'ticketing', { llm: mock(validM4), maxAttempts: 1 });
    expect(r.ok, JSON.stringify(r.rejections)).toBe(true);
  });
  it('без структуры (плоский / пустой seasonal / плоский weekly) → reject (ревью BLOCKER)', async () => {
    for (const spec of [
      { kind: 'spec', trend: { base: 30, slope: 0 }, cv: 1 },
      { kind: 'spec', trend: { base: 30, slope: 0 }, seasonal: { weekly: [1, 1, 1, 1, 1, 1, 1] }, cv: 1 },
    ]) {
      const r = await generateLadder('M4', 'x', { llm: mock(JSON.stringify({ ...JSON.parse(validM4), spec })), maxAttempts: 1 });
      expect(r.ok, JSON.stringify(spec)).toBe(false);
      expect(r.rejections[0]).toContain('структуры');
    }
  });
  it('фантом-spike вне горизонта (at<trainLen) → reject (не про всплеск)', async () => {
    const spec = { kind: 'spec', trend: { base: 30, slope: 0 }, spikes: [{ at: 5, magnitude: 40, label: 'x' }], cv: 1 };
    const r = await generateLadder('M4', 'x', { llm: mock(JSON.stringify({ ...JSON.parse(validM4), spec })), maxAttempts: 1 });
    expect(r.ok).toBe(false);
    expect(r.rejections[0]).toContain('структуры'); // spike outside the horizon → no real structure
  });
});
