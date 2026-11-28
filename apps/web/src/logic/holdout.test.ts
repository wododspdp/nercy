/**
 * Splitting a log by time: a job is entirely in one part (no leakage possible), the cut is derived from the log
 * length, the share is bounded, an empty part is a refusal.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseLog, type LogRecord } from './import-log.js';
import { splitLogByTime, holdoutProblem, cutLabel, HOLDOUT_DEFAULT } from './holdout.js';

const SYN = parseLog(readFileSync('docs/cases/synthetic-log/events.csv', 'utf-8'));
const rec = (id: string | undefined, arrival: number, end?: number): LogRecord => ({ ...(id !== undefined ? { id } : {}), node: 'S', arrival, ...(end !== undefined ? { end } : {}), censored: false });

describe('П5.1: splitLogByTime', () => {
  it('синтетика: ни одна заявка не в обеих частях; части в сумме — весь журнал; каждая часть по своему правилу среза', () => {
    const sp = splitLogByTime(SYN.records, 0.25);
    const ids = (rs: LogRecord[]) => new Set(rs.map((r) => r.id));
    const tr = ids(sp.train); const te = ids(sp.test);
    expect([...tr].filter((x) => te.has(x))).toEqual([]);
    expect(sp.train.length + sp.test.length).toBe(SYN.records.length);
    expect(sp.trainCases).toBe(tr.size);
    expect(sp.testCases).toBe(te.size);
    expect(sp.trainCases + sp.testCases).toBe(new Set(SYN.records.map((r) => r.id)).size);
    // the cut is at 75% of the log length from the first arrival to the last event
    const from = Math.min(...SYN.records.map((r) => r.arrival));
    const to = Math.max(...SYN.records.map((r) => r.end ?? r.arrival));
    expect(sp.cut).toBeCloseTo(from + 0.75 * (to - from), 6);
    // the first arrival of every training job is before the cut, of a hold-out job — not earlier than the cut
    const first = new Map<string, number>();
    for (const r of SYN.records) first.set(r.id!, Math.min(first.get(r.id!) ?? Infinity, r.arrival));
    for (const id of tr) expect(first.get(id!)!).toBeLessThan(sp.cut);
    for (const id of te) expect(first.get(id!)!).toBeGreaterThanOrEqual(sp.cut);
    // the default share is 0.25
    expect(splitLogByTime(SYN.records).cut).toBe(sp.cut);
    expect(HOLDOUT_DEFAULT).toBe(0.25);
  });

  it('заявка поперёк среза и с поздней строкой ПЕРВОЙ в файле — целиком в обучающей (по первому поступлению)', () => {
    // log 0…100, cut 75: job "x" has rows at 90 (first in the file) and at 70 → both go to training
    const rs = [rec('x', 90, 95), rec('a', 0, 10), rec('x', 70, 80), rec('b', 80, 100), rec('c', 74.9, 76)];
    const sp = splitLogByTime(rs, 0.25);
    expect(sp.cut).toBe(75);
    expect(sp.train.map((r) => `${r.id}@${r.arrival}`).sort()).toEqual(['a@0', 'c@74.9', 'x@70', 'x@90']);
    expect(sp.test.map((r) => `${r.id}@${r.arrival}`)).toEqual(['b@80']);
    // "x" and "c" are training jobs that finished after the cut
    expect(sp.straddling).toBe(2);
    expect(sp.trainCases).toBe(3);
    expect(sp.testCases).toBe(1);
  });

  it('конец журнала — по завершению, а не по последнему поступлению', () => {
    // by completion the end is 200 → cut 100 and "d" (80) is training; by arrival it would be 150 → cut 75 and "d" hold-out
    const sp = splitLogByTime([rec('a', 0, 1), rec('b', 10, 200), rec('d', 80, 81), rec('c', 150, 151)], 0.5);
    expect(sp.to).toBe(200);
    expect(sp.cut).toBe(100);
    expect(sp.test.map((r) => r.id)).toEqual(['c']);
    // exactly at the cut — already hold-out
    const eq = splitLogByTime([rec('a', 0, 1), rec('b', 50, 60), rec('c', 100)], 0.5);
    expect(eq.cut).toBe(50);
    expect(eq.test.map((r) => r.id)).toEqual(['b', 'c']);
  });

  it('строки без номера заявки — каждая сама по себе (не склеиваются в одну заявку)', () => {
    const sp = splitLogByTime([rec(undefined, 0, 1), rec(undefined, 50, 51), rec(undefined, 90, 100)], 0.25);
    expect(sp.trainCases).toBe(2);
    expect(sp.testCases).toBe(1);
  });

  it('границы доли: 0.05 и 0.5 — можно; 0.04, 0.51, NaN — отказ; пустая часть и нулевая длина — отказ', () => {
    expect(holdoutProblem(0.05)).toBeNull();
    expect(holdoutProblem(0.5)).toBeNull();
    expect(holdoutProblem(0.04)).toMatch(/вне 0.05…0.5/);
    expect(holdoutProblem(0.51)).toMatch(/вне 0.05…0.5/);
    expect(holdoutProblem(NaN)).toMatch(/не число/);
    expect(() => splitLogByTime(SYN.records, 0.6)).toThrow(/вне/);
    expect(() => splitLogByTime([], 0.25)).toThrow(/пуст/);
    expect(() => splitLogByTime([rec('a', 5), rec('b', 5)], 0.25)).toThrow(/нулевая длина/);
    // one job spans the whole log — the hold-out part is empty
    expect(() => splitLogByTime([rec('a', 0, 10), rec('a', 9, 100)], 0.25)).toThrow(/одна из частей пуста/);
    // the training part is never empty: the job with the earliest arrival is always before the cut (cut > start)
  });

  it('срез словами: ISO от начала журнала; числом — секунды', () => {
    const sp = splitLogByTime([rec('a', 0, 1), rec('b', 3600, 7200)], 0.5);
    expect(cutLabel(sp, true, Date.UTC(2026, 0, 5) / 1000)).toBe('2026-01-05T01:00:00.000Z');
    expect(cutLabel(sp, false)).toBe('3600 с');
  });
});
