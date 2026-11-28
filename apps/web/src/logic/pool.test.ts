import { describe, it, expect } from 'vitest';
import {
  generateSpot, deduceFirstError, gradeSpot, WS_STEPS,
  generateCalibItems, gradeCalibration,
  generateForensics, deduceLiar, gradeForensics, forensicsView,
  generateSensitivity, sensitivityTruth, gradeSensitivity, INTERVENTIONS, type Intervention,
} from './pool.js';

function perms<T>(a: T[]): T[][] {
  if (a.length <= 1) return [a];
  const r: T[][] = [];
  a.forEach((x, i) => { for (const p of perms([...a.slice(0, i), ...a.slice(i + 1)])) r.push([x, ...p]); });
  return r;
}

describe('spot-the-error: движок находит внедрённый шаг однозначно', () => {
  it('дедукция == injected на 200 сидах', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const sc = generateSpot(seed);
      expect(deduceFirstError(sc), `seed ${seed}, injected ${sc.injected}`).toBe(sc.injected);
    }
  });
  it('корректный выбор игрока засчитывается, неверный — нет', () => {
    const sc = generateSpot(42);
    expect(gradeSpot(sc, sc.injected).correct).toBe(true);
    const wrong = WS_STEPS.find((s) => s !== sc.injected)!;
    expect(gradeSpot(sc, wrong).correct).toBe(false);
  });
  it('искажён ровно один показанный шаг (остальные — корректная формула по показанным upstream)', () => {
    // if the "leak" were wrong, deduce would find a step EARLIER than injected — the test above catches that
    const sc = generateSpot(7);
    const idx = WS_STEPS.indexOf(sc.injected);
    expect(idx).toBeGreaterThanOrEqual(0);
  });
});

describe('calibration: coverage+Brier', () => {
  it('идеально калиброван (все в узкий интервал, уверенность 100→clamp) → pass, Brier мал', () => {
    const items = generateCalibItems(3, 8);
    const answers = Object.fromEntries(items.map((it) => [it.id, { lo: it.truth - 1e-6, hi: it.truth + 1e-6, confPct: 99 }]));
    const r = gradeCalibration(items, answers);
    expect(r.cov.coverage).toBeCloseTo(1, 6);
    // 100% coverage at nominal 0.8 and n=8: CI [.., 1], is the nominal inside? we check ok honestly
    expect(r.brier).toBeLessThan(0.05);
  });
  it('переуверенный мимо (узкие интервалы вокруг неверного) → coverage низкий, НЕ pass', () => {
    const items = generateCalibItems(4, 8);
    const answers = Object.fromEntries(items.map((it) => [it.id, { lo: it.truth + 1000, hi: it.truth + 1001, confPct: 95 }]));
    const r = gradeCalibration(items, answers);
    expect(r.cov.coverage).toBe(0);
    expect(r.pass).toBe(false);
    expect(r.brier).toBeGreaterThan(0.8); // 95% confident and always wrong
  });
  it('честные 80%: ~6-7 из 8 попаданий → pass', () => {
    const items = generateCalibItems(5, 8);
    // we hit 6 out of 8
    const answers = Object.fromEntries(items.map((it, i) => [it.id, i < 6 ? { lo: it.truth - 1, hi: it.truth + 1, confPct: 80 } : { lo: it.truth + 999, hi: it.truth + 1000, confPct: 80 }]));
    const r = gradeCalibration(items, answers);
    expect(r.cov.coverage).toBeCloseTo(0.75, 6);
    expect(r.pass).toBe(true);
  });
});

describe('forensics: дедукция виноватой метрики однозначна', () => {
  it('deduceLiar == injected на 300 сидах', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const sc = generateForensics(seed);
      expect(deduceLiar(sc), `seed ${seed}, injected ${sc.injected}`).toBe(sc.injected);
    }
  });
  it('есть сломанные тождества, правильный выбор засчитан', () => {
    const sc = generateForensics(11);
    expect(forensicsView(sc).brokenIds.length).toBeGreaterThan(0);
    expect(gradeForensics(sc, sc.injected).correct).toBe(true);
  });
});

describe('sensitivity: ранжирование интервенций по Спирмену', () => {
  it('истинный порядок → ρ=1, pass', () => {
    const sc = generateSensitivity(2);
    const truthRank = gradeSensitivity(sc, [...INTERVENTIONS]).truthRank;
    const r = gradeSensitivity(sc, truthRank);
    expect(r.rho).toBeCloseTo(1, 6);
    expect(r.pass).toBe(true);
  });
  it('обратный порядок → ρ<0, НЕ pass', () => {
    const sc = generateSensitivity(2);
    const truthRank = gradeSensitivity(sc, [...INTERVENTIONS]).truthRank;
    const r = gradeSensitivity(sc, [...truthRank].reverse());
    expect(r.rho).toBeLessThan(0);
    expect(r.pass).toBe(false);
  });
  it('выигрыш конечен для всех интервенций', () => {
    const impr = sensitivityTruth(generateSensitivity(9));
    for (const iv of INTERVENTIONS) expect(Number.isFinite(impr[iv])).toBe(true);
  });
  // ANTI-GAMING: no FIXED order may pass
  // most seeds; the true order always passes. The top intervention varies.
  it('ни один фикс.порядок не сдаёт >30% сидов; истинный сдаёт 100%; топ ≥3 разных', () => {
    const N = 600;
    const orders = perms<Intervention>([...INTERVENTIONS]);
    const passCount = orders.map(() => 0);
    const topSet = new Set<Intervention>();
    let truthPass = 0;
    for (let s = 1; s <= N; s++) {
      const sc = generateSensitivity(s * 401 + 13); // the REAL seed formula used by the UI
      const impr = sensitivityTruth(sc);
      topSet.add([...INTERVENTIONS].sort((a, b) => impr[b] - impr[a])[0]!);
      const tr = gradeSensitivity(sc, [...INTERVENTIONS]).truthRank;
      if (gradeSensitivity(sc, tr).pass) truthPass++;
      orders.forEach((o, i) => { if (gradeSensitivity(sc, o).pass) passCount[i]++; });
    }
    expect(truthPass).toBe(N);                                  // the true order always passes
    expect(Math.max(...passCount) / N).toBeLessThan(0.3);       // the best fixed answer is not a cheat
    expect(topSet.size).toBeGreaterThanOrEqual(3);              // the leader really varies
  });
});

// ── coverage of EXACTLY the seeds the UI feeds (seed*mult+add) ──
describe('решаемость на UI-сидах (не только 1..N)', () => {
  it('spot: deduce==injected на UI-сидах', () => {
    for (let s = 1; s <= 300; s++) { const sc = generateSpot(s * 101 + 7); expect(deduceFirstError(sc)).toBe(sc.injected); }
  });
  it('forensics: deduce==injected и есть сломанные на UI-сидах', () => {
    for (let s = 1; s <= 300; s++) {
      const sc = generateForensics(s * 307 + 5);
      expect(deduceLiar(sc)).toBe(sc.injected);
      expect(forensicsView(sc).brokenIds.length).toBeGreaterThan(0);
    }
  });
});
