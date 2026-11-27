/**
 * U2-П2 (Б-505): скорость по исполнителю из журнала. Журнал — визиты ДВИЖКА истинной модели (`modelLogCsv` полный,
 * тот же, что пишет `ops visits`), прочитанные настоящим парсером (`parseLog`). Истина известна: скорость каждого
 * задана в модели, и оценка обязана её накрыть интервалом.
 */
import { describe, it, expect } from 'vitest';
import { performerSpeeds, performersLine } from './performer-speeds.js';
import { stepFits } from './step-fits.js';
import { parseLog } from './import-log.js';
import { modelLogCsv } from './backtest.js';
import { visitLogRep } from './org-view.js';
import { poolNet, journalOf } from './__fixtures__/performer-journal.js';

const recs = (csv: string) => parseLog(csv, { timeUnit: 'hour' }).records;

describe('U2-П2: скорость по исполнителю из журнала', () => {
  it('три человека ×1 / ×2 / ×0,5 — различимы; интервал каждого накрывает истину (база — среднее шага по журналу)', () => {
    const truth: Record<string, number> = { A: 1, B: 2, C: 0.5 };
    const [s] = performerSpeeds(recs(journalOf(poolNet(truth, { lambda: 0.6 }))), 3600);
    expect(s!.verdict).toBe('distinct');
    expect(s!.people!.map((p) => p.id)).toEqual(['A', 'B', 'C']);
    // истинная база = Σ доля_i · τ/скорость_i (τ = 1), истинная скорость_i = база · скорость_i
    const base = s!.people!.reduce((a, p) => a + p.share / truth[p.id]!, 0);
    for (const p of s!.people!) {
      const want = base * truth[p.id]!;
      expect(p.lo).toBeLessThanOrEqual(want);
      expect(p.hi).toBeGreaterThanOrEqual(want);
      expect(p.lo).toBeLessThan(p.speed);
      expect(p.hi).toBeGreaterThan(p.speed);
    }
    const sp = Object.fromEntries(s!.people!.map((p) => [p.id, p.speed]));
    expect(sp['B']! / sp['A']!).toBeGreaterThan(1.8);
    expect(sp['B']! / sp['A']!).toBeLessThan(2.2);
    // экспонента: свой cv ≈ 1 у каждого
    for (const p of s!.people!) expect(p.cvLo).toBeLessThan(1.15), expect(p.cvHi).toBeGreaterThan(0.85);
    expect(performersLine(s!)).toMatch(/различимы.*B ×/);
  });

  it('одинаковые люди — «неразличимы», отказ с причиной (общая форма шага)', () => {
    const [s] = performerSpeeds(recs(journalOf(poolNet({ A: 1, B: 1, C: 1 }))), 3600);
    expect(s!.verdict).toBe('indistinct');
    expect(s!.why).toMatch(/неразличимы.*общая форма шага/);
  });

  it('один человек — отказ «сравнивать не с кем»; журнал без исполнителя — блока нет вовсе', () => {
    const [s] = performerSpeeds(recs(journalOf(poolNet({ A: 1 }, { lambda: 0.5 }))), 3600);
    expect(s!.verdict).toBe('refused');
    expect(s!.why).toMatch(/сравнивать не с кем/);
    const bare = modelLogCsv(visitLogRep(poolNet({ A: 1, B: 2 }), { seed: 1, warmup: 50, horizon: 1050 }, 0));
    expect(performerSpeeds(recs(bare), 3600)).toEqual([]);
    expect(stepFits(recs(bare), 3600).rows.every((r) => !('performers' in r))).toBe(true);
  });

  it('многозадачный человек — не входит (его «конец − начало» не время работы), названо', () => {
    const [s] = performerSpeeds(recs(journalOf(poolNet({ A: 1, B: 1, C: 1 }, { lambda: 2.4, concurrency: { C: 3 } }))), 3600);
    expect(s!.multitask?.map((m) => m.id)).toEqual(['C']);
    expect(s!.people!.map((p) => p.id)).toEqual(['A', 'B']);
  });

  it('воспроизводимо до бита: два вызова — одни числа (поток бутстрэпа от имени шага)', () => {
    const r = recs(journalOf(poolNet({ A: 1, B: 2 })));
    expect(performerSpeeds(r, 3600)).toEqual(performerSpeeds(r, 3600));
  });

  it('файл подбора: у шага блок performers, строка отчёта — только у различимых', () => {
    const sf = stepFits(recs(journalOf(poolNet({ A: 1, B: 2 }))), 3600);
    expect(sf.rows[0]!.performers?.verdict).toBe('distinct');
  });
});
