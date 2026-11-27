/**
 * U2-П2 (Б-505): `ops apply-fit --performers` — скорость по исполнителю из `ops discover --fit-out` в модель.
 * Вход — от настоящего производителя: истинная модель пула → визиты движка (`modelLogCsv` полный, как `ops visits`)
 * → `ops discover --fit-out` (черновик и файл подбора) → apply-fit.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsDiscoverApply } from './ops-run.js';
import { opsApplyFitApply, opsApplyFitMain, parseApplyFitArgs } from './ops-apply-fit.js';
import { importSandbox, exportSandbox, validateSandbox, type SandboxNet } from '../logic/sandbox.js';
import { migrate } from '../contract/migrate.js';
import { checkPackageShape } from '../contract/validate.js';
import { poolNet, journalOf } from '../logic/__fixtures__/performer-journal.js';

const A = { net: 'l.csv', out: '-', full: false, unit: 'hour' } as const;
function discovered(truth: SandboxNet): { draft: string; fits: string } {
  const r = opsDiscoverApply(journalOf(truth), { ...A, fitOut: 'f.json' });
  return { draft: r.netText!, fits: JSON.stringify(r.fits!.doc) };
}
const truth = poolNet({ A: 1, B: 2, C: 0.5 }, { lambda: 0.6 });
const D = discovered(truth);
const same = discovered(poolNet({ A: 1, B: 1, C: 1 }));

describe('U2-П2: apply-fit --performers', () => {
  it('шаг пула: навыки людей = оценка (B/A ≈ 2, C/A ≈ 0,5); форма не тронута при --shape none; допущение с интервалом', () => {
    const model = exportSandbox(poolNet({ A: 1, B: 1, C: 1 }));
    const r = opsApplyFitApply(model, D.fits, 'f.json', { mode: 'none', performers: 'speed' });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    const net = importSandbox(r.text!).net;
    const sk = Object.fromEntries(net.resources!.map((x) => [x.id, x.skills['S']!]));
    expect(sk['B']! / sk['A']!).toBeGreaterThan(1.8);
    expect(sk['B']! / sk['A']!).toBeLessThan(2.2);
    expect(sk['C']! / sk['A']!).toBeGreaterThan(0.45);
    expect(sk['C']! / sk['A']!).toBeLessThan(0.55);
    expect(net.stations[0]!.shape).toBe('gamma');
    expect(net.resources!.every((x) => x.skillCv === undefined)).toBe(true);
    expect(r.performers![0]).toMatchObject({ step: 'S', status: 'applied' });
    expect(r.warnings.join('\n')).toMatch(/правило выбора свободного — дольше всех без работы; по журналу доли работы/);
  });

  it('speed+cv: свой разброс у каждого (экспонента — cv ≈ 1); модель проходит проверку', () => {
    const r = opsApplyFitApply(exportSandbox(poolNet({ A: 1, B: 1, C: 1 })), D.fits, 'f.json', { mode: 'none', performers: 'speed+cv' });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    const net = importSandbox(r.text!).net;
    for (const x of net.resources!) expect(Math.abs(x.skillCv!['S']! - 1)).toBeLessThan(0.15);
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('неразличимые люди — шаг не тронут, причина из подбора; навыки прежние до бита', () => {
    const model = exportSandbox(poolNet({ A: 1, B: 1, C: 1 }));
    const r = opsApplyFitApply(model, same.fits, 'f.json', { mode: 'none', performers: 'speed' });
    expect(r.performers![0]).toMatchObject({ status: 'kept', why: expect.stringMatching(/неразличимы.*общая форма шага/) });
    expect(importSandbox(r.text!).net.resources).toEqual(importSandbox(model).net.resources);
  });

  it('черновик discover (свои люди, servers): без --to-pool не тронут; с --to-pool — пул из людей журнала, подписи из журнала', () => {
    const kept = opsApplyFitApply(D.draft, D.fits, 'f.json', { mode: 'none', performers: 'speed' });
    expect(kept.performers![0]).toMatchObject({ status: 'kept', why: expect.stringMatching(/--to-pool переведёт шаг/) });
    const r = opsApplyFitApply(D.draft, D.fits, 'f.json', { mode: 'none', performers: 'speed', toPool: true });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    const net = importSandbox(r.text!).net;
    expect(net.stations.find((s) => s.id === 'S')!.staffedBy).toBe('pool');
    expect(net.resources!.map((x) => x.label)).toEqual(['A', 'B', 'C']);
    expect(net.resources!.map((x) => x.id)).toEqual(['P1', 'P2', 'P3']);
    expect(r.warnings.join('\n')).toMatch(/переведён на пул: 3 чел\. из журнала вместо servers/);
  });

  it('человек журнала без пары в пуле — предупреждение, не выдумка; человек пула без работ — скорость прежняя, сказано', () => {
    const model = poolNet({ A: 1, B: 1, Z: 1.5 });
    const r = opsApplyFitApply(exportSandbox(model), D.fits, 'f.json', { mode: 'none', performers: 'speed' });
    expect(r.warnings.join('\n')).toMatch(/«C» из журнала .* в пуле такого человека нет/);
    expect(r.warnings.join('\n')).toMatch(/у «Z» в журнале нет работ .* скорость 1\.5 осталась прежней/);
    expect(importSandbox(r.text!).net.resources!.find((x) => x.id === 'Z')!.skills['S']).toBe(1.5);
  });

  it('ревью: --to-pool называет выпавших из оценки (многозадачный C); на шаге пула подпись — «несколько дел в руках»', () => {
    const M = discovered(poolNet({ A: 1, B: 2, C: 1 }, { concurrency: { C: 3 } }));
    const r = opsApplyFitApply(M.draft, M.fits, 'f.json', { mode: 'none', performers: 'speed', toPool: true });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    expect(r.warnings.join('\n')).toMatch(/работали ещё C \(несколько дел в руках\) — в пул не добавлены/);
    const p = opsApplyFitApply(exportSandbox(poolNet({ A: 1, B: 1, C: 1 })), M.fits, 'f.json', { mode: 'none', performers: 'speed' });
    expect(p.warnings.join('\n')).toMatch(/у «C» в журнале несколько дел в руках/);
  });

  it('ревью: speed после speed+cv — прежний свой разброс назван', () => {
    const cv = opsApplyFitApply(exportSandbox(poolNet({ A: 1, B: 1, C: 1 })), D.fits, 'f.json', { mode: 'none', performers: 'speed+cv' });
    const r = opsApplyFitApply(cv.text!, D.fits, 'f.json', { mode: 'none', performers: 'speed' });
    expect(r.warnings.join('\n')).toMatch(/у «A» остался прежний свой разброс cv/);
  });

  it('без --performers — выход прежний до бита (тот же текст, что без флагов)', () => {
    const a = opsApplyFitApply(D.draft, D.fits, 'f.json');
    const b = opsApplyFitApply(D.draft, D.fits, 'f.json', {});
    expect(a.text).toBe(b.text);
    expect('performers' in a).toBe(false);
  });

  it('пакет 1.0 → пакет 1.0: допущение apply-fit-performers-S с путями person.<id>.skill.S; форма пакета по контракту', () => {
    const pkg = JSON.stringify(migrate(JSON.parse(exportSandbox(poolNet({ A: 1, B: 1, C: 1 }))), { packageId: 'p', createdAt: '2026-11-26T00:00:00Z' }));
    const r = opsApplyFitApply(pkg, D.fits, 'f.json', { mode: 'none', performers: 'speed' });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    const out = JSON.parse(r.text!) as { assumptions: Array<{ id: string; text: string; paths?: string[] }> };
    const a = out.assumptions.find((x) => x.id === 'apply-fit-performers-S')!;
    expect(a.paths).toEqual(['person.A.skill.S', 'person.B.skill.S', 'person.C.skill.S']);
    expect(a.text).toMatch(/95% ДИ.*не рейтинг людей/);
    expect(checkPackageShape(JSON.parse(r.text!)).ok).toBe(true);
    // повторный перенос не плодит допущения
    const again = JSON.parse(opsApplyFitApply(r.text!, D.fits, 'f.json', { mode: 'none', performers: 'speed' }).text!) as typeof out;
    expect(again.assumptions.filter((x) => x.id === 'apply-fit-performers-S')).toHaveLength(1);
  });

  it('аргументы: --performers speed|speed+cv, --to-pool только с ним, --shape none только с ним', () => {
    const b = ['apply-fit', 'm.json', '--fits', 'f.json', '--out', 'o.json'];
    expect(parseApplyFitArgs([...b, '--performers', 'speed', '--to-pool'])).toMatchObject({ ok: true, performers: 'speed', toPool: true });
    expect(parseApplyFitArgs([...b, '--performers', 'fast'])).toMatchObject({ ok: false, error: expect.stringMatching(/speed \| speed\+cv/) });
    expect(parseApplyFitArgs([...b, '--to-pool'])).toMatchObject({ ok: false, error: expect.stringMatching(/только вместе с --performers/) });
    expect(parseApplyFitArgs([...b, '--shape', 'none'])).toMatchObject({ ok: false, error: expect.stringMatching(/переносить нечего/) });
    expect(parseApplyFitArgs(b)).toEqual({ ok: true, file: 'm.json', fits: 'f.json', out: 'o.json', mode: 'auto' });
  });

  it('CLI: файл модели → файл со скоростями; конверт несёт performers', () => {
    const d = mkdtempSync(join(tmpdir(), 'perf-'));
    writeFileSync(join(d, 'm.json'), exportSandbox(poolNet({ A: 1, B: 1, C: 1 })));
    writeFileSync(join(d, 'f.json'), D.fits);
    const out: string[] = [];
    const code = opsApplyFitMain(['apply-fit', join(d, 'm.json'), '--fits', join(d, 'f.json'), '--out', join(d, 'o.json'), '--performers', 'speed'], () => {}, (s) => out.push(s));
    expect(code).toBe(0);
    const doc = JSON.parse(out.join('')) as { meta: Record<string, unknown>; result: { performers: Array<{ status: string }> } };
    expect(doc.meta['performers']).toBe('speed');
    expect(doc.result.performers[0]!.status).toBe('applied');
    expect(importSandbox(readFileSync(join(d, 'o.json'), 'utf-8')).net.resources![1]!.skills['S']).not.toBe(1);
  });
});
