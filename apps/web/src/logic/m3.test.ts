import { describe, it, expect } from 'vitest';
import { M3_TASKS } from './m3-tasks.js';
import { scoreM3Fit, scoreM3Design, generateM3Log, logHints, structuralHint, type M3Model } from './m3.js';

const rework = M3_TASKS.find((t) => t.id === 'm3-rework')!;

// The CORRECT model (matches the true structure): PROC → QC(rework 20%) → SINK
const CORRECT: M3Model = {
  sourceRoute: 'PROC',
  stations: [
    { id: 'PROC', serviceMean: 1, serviceCv: 1, servers: 1 },
    { id: 'QC', serviceMean: 1, serviceCv: 1, servers: 1 },
  ],
  edges: [
    { from: 'PROC', to: 'QC', prob: 1 },
    { from: 'QC', to: 'SINK', prob: 0.8 },
    { from: 'QC', to: 'QC', prob: 0.2 },
  ],
};

describe('M3 лог-подсказки: инференс параметров из наблюдений', () => {
  it('λ̂≈0.5; PROC serviceMean̂≈1; QC маршрут ≈0.8/0.2 (rework виден)', () => {
    const log = generateM3Log(rework.trueNet, rework.lambda, rework.demandCv, 42, 200);
    const h = logHints(log);
    expect(h.lambdaHat).toBeGreaterThan(0.4);
    expect(h.lambdaHat).toBeLessThan(0.6);
    const qc = h.stations.find((s) => s.id === 'QC')!;
    const backToQc = qc.routing.find((r) => r.to === 'QC')!.frac;
    expect(backToQc).toBeGreaterThan(0.1); // the loop is observable
    expect(backToQc).toBeLessThan(0.3);
  });
});

describe('M3 fit: верная модель проходит, кривая фейлит, парсимония ловит лишнее', () => {
  it('ВЕРНАЯ модель (совпадает по структуре) → fit проходит', () => {
    const r = scoreM3Fit(CORRECT, rework);
    expect(r.fit, JSON.stringify(r.verdicts.map((v) => `${v.metric}:${v.relDiff.toFixed(2)}:${v.ok}`))).toBe(true);
    expect(r.parsimonyPenalty).toBe(0);
  });

  it('🔴 потерянная rework-петля (QC→SINK 100%) → fit ФЕЙЛИТ', () => {
    const noLoop: M3Model = {
      ...CORRECT,
      edges: [{ from: 'PROC', to: 'QC', prob: 1 }, { from: 'QC', to: 'SINK', prob: 1 }],
    };
    expect(scoreM3Fit(noLoop, rework).fit).toBe(false);
  });

  it('🎣 red herring: добавлен лишний «архивный» узел → парсимония-penalty>0', () => {
    const withArchive: M3Model = {
      sourceRoute: 'PROC',
      stations: [...CORRECT.stations, { id: 'ARCHIVE', serviceMean: 0.01, serviceCv: 1, servers: 1 }],
      edges: [
        { from: 'PROC', to: 'QC', prob: 1 },
        { from: 'QC', to: 'ARCHIVE', prob: 0.8 }, { from: 'QC', to: 'QC', prob: 0.2 },
        { from: 'ARCHIVE', to: 'SINK', prob: 1 },
      ],
    };
    expect(scoreM3Fit(withArchive, rework).parsimonyPenalty).toBeGreaterThan(0);
  });

  it('structuralHint (Ф12 §5): называет расхождение — верная=✅, потеря петли=CT ниже', () => {
    expect(structuralHint(scoreM3Fit(CORRECT, rework), CORRECT, rework)).toContain('согласуется');
    const noLoop: M3Model = { ...CORRECT, edges: [{ from: 'PROC', to: 'QC', prob: 1 }, { from: 'QC', to: 'SINK', prob: 1 }] };
    const h = structuralHint(scoreM3Fit(noLoop, rework), noLoop, rework);
    expect(h).toContain('CT ниже'); // loop lost → load underestimated
  });
});

describe('M3 design: РЕШЕНИЕ (по наблюдаемым id) держит hidden на ИСТИННОЙ модели', () => {
  it('QC=1 → p95 > SLO; QC=2 → проходит (решение развязано от fit-модели)', () => {
    const oneSrv = scoreM3Design({ QC: 1 }, rework);
    const two = scoreM3Design({ QC: 2 }, rework);
    expect(oneSrv.applied).toBe(1);
    expect(two.p95).toBeLessThan(oneSrv.p95); // debottlenecking QC brings p95 down
    expect(two.pass).toBe(true);
    expect(oneSrv.pass).toBe(false); // 1 server does not hold the SLO → a decision is needed
  });
  it('решение с НЕнаблюдаемым id → applied=0 (не применилось, ревью B)', () => {
    const r = scoreM3Design({ WRONGID: 5 }, rework);
    expect(r.applied).toBe(0); // signal: use the observed station ids
  });
});
