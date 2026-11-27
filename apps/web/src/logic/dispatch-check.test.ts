/**
 * Reconciling the idle-performer selection rule (any / idle) with the log shares. The log is ENGINE visits of the true
 * pool model (the rule is known), the fit file is a real `ops discover --fit-out`, the transfer is `ops apply-fit
 * --performers speed --performers-dispatch check|auto`. The truth: the rule the log was born with.
 */
import { describe, it, expect } from 'vitest';
import { opsDiscoverApply } from '../cli/ops-run.js';
import { opsApplyFitApply, parseApplyFitArgs } from '../cli/ops-apply-fit.js';
import { importSandbox, exportSandbox, type SandboxNet } from './sandbox.js';
import { poolNet, journalOf } from './__fixtures__/performer-journal.js';

const fitsOf = (truth: SandboxNet): string => JSON.stringify(opsDiscoverApply(journalOf(truth), { net: 'l.csv', out: '-', full: false, unit: 'hour', fitOut: 'f.json' }).fits!.doc);
const speeds = { A: 1, B: 2, C: 0.5 };
const anyNet = (lambda: number): SandboxNet => { const n = poolNet(speeds, { lambda }); delete n.stations[0]!.dispatch; return n; };
const blank = exportSandbox(anyNet(0.6)); // the model: the default rule (any), skills 1 — apply-fit will transfer the speeds
const blankModel = (): string => { const n = anyNet(0.6); n.resources = n.resources!.map((r) => ({ ...r, skills: { S: 1 } })); return exportSandbox(n); };

describe('U3-П13 (Б-723): правило выбора свободного против журнала', () => {
  it('журнал рождён «дольше всех без работы» — сверка: подтверждает idle; auto ставит idle с допущением', () => {
    const fits = fitsOf(poolNet(speeds, { lambda: 0.6 }));
    const r = opsApplyFitApply(blankModel(), fits, 'f.json', { mode: 'none', performers: 'speed', performersDispatch: 'auto' });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    const d = r.performers![0]!.dispatch!;
    expect(d.verdict).toBe('fits');
    expect(d.best).toBe('idle');
    const tv = Object.fromEntries(d.rules!.map((x) => [x.rule, x.tvd]));
    expect(tv['idle']!).toBeLessThan(0.1);
    expect(tv['any']!).toBeGreaterThan(tv['idle']! + 0.05);
    const net = importSandbox(r.text!).net;
    expect(net.stations[0]!.dispatch).toEqual({ mode: 'idle' });
    expect(r.warnings.join('\n')).toMatch(/правило выбора поставлено «idle» \(--performers-dispatch auto\)/);
  }, 120_000);

  it('журнал рождён «быстрые первыми» — сверка подтверждает any; check модель не меняет', () => {
    const fits = fitsOf(anyNet(0.6));
    const model = blankModel();
    const r = opsApplyFitApply(model, fits, 'f.json', { mode: 'none', performers: 'speed', performersDispatch: 'check' });
    const d = r.performers![0]!.dispatch!;
    expect(d.verdict).toBe('fits');
    expect(d.best).toBe('any');
    expect(importSandbox(r.text!).net.stations[0]!.dispatch).toBeUndefined();
    expect(r.warnings.join('\n')).toMatch(/сверка правила выбора с журналом — доли журнала повторяет «быстрые первыми \(any\)»/);
  }, 120_000);

  it('auto не затирает правило иного вида (приоритет) — только any/idle (ревью M5)', () => {
    const n = anyNet(0.6);
    n.resources = n.resources!.map((r) => ({ ...r, skills: { S: 1 } }));
    n.stations[0]!.dispatch = { mode: 'priority', order: ['C', 'A', 'B'] };
    const r = opsApplyFitApply(exportSandbox(n), fitsOf(poolNet(speeds, { lambda: 0.6 })), 'f.json', { mode: 'none', performers: 'speed', performersDispatch: 'auto' });
    expect(importSandbox(r.text!).net.stations[0]!.dispatch).toEqual({ mode: 'priority', order: ['C', 'A', 'B'] });
    expect(r.warnings.join(' ')).toMatch(/правило выбора «priority» не тронуто/);
  }, 120_000);

  it('без флага — сверки нет (прежний перенос); флаг только с --performers', () => {
    const r = opsApplyFitApply(blank, fitsOf(poolNet(speeds, { lambda: 0.6 })), 'f.json', { mode: 'none', performers: 'speed' });
    expect(r.performers![0]!.dispatch).toBeUndefined();
    expect(parseApplyFitArgs(['apply-fit', 'm.json', '--fits', 'f.json', '--out', 'o.json', '--performers-dispatch', 'auto'])).toMatchObject({ ok: false, error: expect.stringMatching(/только вместе с --performers/) });
  }, 120_000);
});
