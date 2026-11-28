/**
 * Performer share from the journal → fitting the work dispatch weight (`dispatch: weighted`).
 * The journal is ENGINE visits of the true model (pool A, B at step S, weight of B = 3) with the performer (`by`),
 * converted to the generic journal. Assumed model: equal weights; `ops calibrate --log --share B@S --fit-weight
 * S@B=0.2:6` must arrive at ≈ 3.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain, parseOpsArgs } from './ops-run.js';
import { eventsCsv, type JEvent } from '../logic/event-journal.js';
import { visitLogRep } from '../logic/org-view.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { freeWeights, weightPath } from '../logic/calibration.js';
import type { JournalCal } from './ops-calibrate-log.js';

const pool = (wB: number | undefined, mode: 'weighted' | 'any' = 'weighted'): SandboxNet => ({
  source: { lambda: 0.4, cv: 1 },
  stations: [{ id: 'S', label: 'Сборка', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }], dispatch: mode === 'weighted' ? { mode, weights: wB === undefined ? {} : { B: wB } } : { mode: 'any' } }],
  resources: [{ id: 'A', label: 'Анна', skills: { S: 1 } }, { id: 'B', label: 'Борис', skills: { S: 1 } }],
  costs: { unitsPerWeek: 168 },
});
const T0 = Date.parse('2026-08-01T00:00:00Z') / 1000;
const journal = (seed: number, hours: number): JEvent[] => {
  const rep = visitLogRep(pool(3), { seed, warmup: 50, horizon: 50 + hours }, 0);
  const name: Record<string, string> = { A: 'Анна', B: 'Борис' };
  return (rep.eventLog ?? []).map((e) => ({ case: `c${e.id}`, step: 'Сборка', ...(e.by !== undefined ? { by: name[e.by] ?? e.by } : {}), arrival: T0 + (e.arrival - 50) * 3600, start: T0 + (e.start - 50) * 3600, end: T0 + (e.end - 50) * 3600 }));
};

describe('Б-502: вилка веса — только для пригодного шага и человека пула', () => {
  it('нет веса у человека пула — 1 (как в движке); не weighted / не в пуле / один человек — не подгоняется, с причиной', () => {
    const notes: string[] = [];
    expect(freeWeights(pool(undefined), [{ station: 'S', person: 'B', lo: 0.2, hi: 6 }], notes)).toEqual([expect.objectContaining({ path: weightPath('S', 'B'), base: 1, lo: 0.2, hi: 6 })]);
    expect(freeWeights(pool(3, 'any'), [{ station: 'S', person: 'B', lo: 0.2, hi: 6 }], notes)).toEqual([]);
    expect(freeWeights(pool(3), [{ station: 'S', person: 'C', lo: 0.2, hi: 6 }], notes)).toEqual([]);
    const solo = pool(3); solo.resources = [solo.resources![1]!];
    expect(freeWeights(solo, [{ station: 'S', person: 'B', lo: 0.2, hi: 6 }], notes)).toEqual([]);
    expect(notes).toEqual([expect.stringMatching(/не по весам/), expect.stringMatching(/«C» нет среди людей/), expect.stringMatching(/один человек/)]);
  });
  it('аргументы: «шаг@человек=мин:макс», мин < макс, только calibrate', () => {
    const b = ['calibrate', 'n.json', '--out', 'r.json'];
    expect(parseOpsArgs([...b, '--fit-weight', 'S@B=0.2:6;S@A=1:2'])).toMatchObject({ ok: true, args: { fitWeights: [{ station: 'S', person: 'B', lo: 0.2, hi: 6 }, { station: 'S', person: 'A', lo: 1, hi: 2 }] } });
    expect(parseOpsArgs([...b, '--fit-weight', 'S@B=6:2'])).toMatchObject({ ok: false, error: expect.stringMatching(/мин < макс/) });
    expect(parseOpsArgs([...b, '--fit-weight', 'S=1:2'])).toMatchObject({ ok: false, error: expect.stringMatching(/шаг@человек/) });
    expect(parseOpsArgs(['run', 'n.json', '--out', 'r.json', '--fit-weight', 'S@B=1:2'])).toMatchObject({ ok: false, error: expect.stringMatching(/только для ops calibrate/) });
  });
});

describe('Б-502: журнал (исполнитель) → цель share → подгонка веса', () => {
  it('вес B 1 → ≈ 3; цель доли — из журнала с Уилсоном; отложенная часть совпала; след веса — только в отчёте (сказано)', async () => {
    const d = mkdtempSync(join(tmpdir(), 'calw-'));
    writeFileSync(join(d, 'net.json'), exportSandbox(pool(1)));
    writeFileSync(join(d, 'ev.csv'), eventsCsv(journal(5, 4000)));
    const out: string[] = [];
    const code = await opsMain(['calibrate', join(d, 'net.json'), '--log', join(d, 'ev.csv'), '--holdout', '0.25', '--share', 'Борис@Сборка', '--fit-weight', 'S@B=0.2:6',
      '--out', '-', '--net-out', join(d, 'fit.json'), '--R', '5', '--warmup', '50', '--horizon', '3050', '--budget', '20'], () => {}, (s) => out.push(s));
    const doc = JSON.parse(out.join('')) as { warnings: Array<{ text: string }>; result: { params: Array<{ path: string; fitted: number }>; journal: JournalCal } };
    expect(code).toBe(0);
    const t = doc.result.journal.targets.find((x) => x.metric === 'share.B@S')!;
    expect(t.target).toBeGreaterThan(0.6);
    expect(t.source).toMatch(/из \d+ визитов/);
    const w = doc.result.params.find((p) => p.path === 'S.dispatch.weights.B')!.fitted;
    expect(w).toBeGreaterThan(2);
    expect(w).toBeLessThan(4.5);
    expect(doc.result.journal.check[0]!.rows.find((r) => r.metric === 'share.B@S')!.matched).toBe(true);
    expect(JSON.parse(readFileSync(join(d, 'fit.json'), 'utf-8')).net.stations[0].dispatch.weights.B).toBe(w);
    expect(doc.warnings.some((x) => /без следа в net\.params/.test(x.text))).toBe(true);
  }, 300_000);
});
