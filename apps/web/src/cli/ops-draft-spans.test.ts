/**
 * `ops draft` on a milestone export (`--spans`): the directory is created, a too-short check window skips the
 * backtest stage with its reason instead of failing the draft, the draft is also written as a 1.0 model package
 * (`model-package.json`) that ops validate / backtest read, and the backtest compares "time between marks" rather
 * than wait and work. Input: the synthetic flower-shop export (`__fixtures__/import/flowers-milestones.synth.csv`).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain } from './ops-run.js';
import { parseDraftArgs, type DraftReport } from './ops-draft.js';
import { MIN_OBSERVED_WINDOW } from '../sandbox-store.js';

const FX = 'apps/web/src/cli/__fixtures__/import';
const SRC = join(FX, 'flowers-milestones.synth.csv');
const MAP = join(FX, 'flowers-milestones.map.json');
const run = async (argv: string[]): Promise<{ code: number; out: string; log: string[] }> => {
  let out = ''; const log: string[] = [];
  const code = await opsMain(argv, (s) => { log.push(s); }, (s) => { out += s; });
  return { code, out, log };
};
type Doc = { status: string; code: number; result: DraftReport; warnings: Array<{ code: string; text: string }> };
const draft = (dir: string, holdout: string) => run(['draft', SRC, '--adapter', 'csv', '--map', MAP, '--spans', '--dir', dir, '--holdout', holdout, '--no-voi', '--R', '2']);

describe('ops draft --spans: short hold-out window → backtest skipped with a reason, draft ok', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'ops-draft-spans-')), 'nested', 'draft');
  let r: Awaited<ReturnType<typeof run>>; let doc: Doc;
  beforeAll(async () => { r = await draft(dir, '0.25'); doc = JSON.parse(r.out) as Doc; }, 120_000);

  it('the missing --dir (two levels) is created', () => {
    expect(existsSync(join(dir, 'draft-report.json'))).toBe(true);
    expect(r.log.join('\n')).toContain('каталог создан');
  });

  it('backtest skipped with the window reason and a hold-out hint computed from the journal; the draft is ok', () => {
    expect(r.code).toBe(0);
    expect(doc.status).toBe('ok');
    const bt = doc.result.stages.find((s) => s.id === 'backtest')!;
    expect(bt.status).toBe('skipped');
    expect(bt.why).toMatch(new RegExp(`^сверки нет: .* не короче ${MIN_OBSERVED_WINDOW} ч .*--holdout 0\\.\\d+`));
    expect(doc.warnings.some((w) => w.code === 'E_DRAFT_STAGE' && /backtest пропущен/.test(w.text))).toBe(true);
    expect(doc.result.verified.summary).toMatch(/^сверки нет: /);
    expect(doc.result.stages.filter((s) => s.id !== 'backtest').every((s) => s.status === 'ok')).toBe(true);
  });

  it('the import ran in milestone mode and discover says "between marks"', () => {
    const imp = JSON.parse(readFileSync(join(dir, '01-import.json'), 'utf-8')) as { result: { report: { spans?: { skipped: Record<string, number> } } } };
    expect(imp.result.report.spans!.skipped.approve).toBeGreaterThan(0);
    const disc = JSON.parse(readFileSync(join(dir, '02-discover.json'), 'utf-8')) as { result: { report: string[] } };
    expect(disc.result.report.join('\n')).toMatch(/шаг «reply»: \d+ визитов, время между отметками \(ожидание включено, не чистая работа\)/);
  });

  it('model-package.json: a 1.0 package that ops validate accepts; the report says how to use it', async () => {
    const pkg = doc.result.package!;
    expect(pkg).toMatchObject({ file: 'model-package.json', status: 'ok' });
    expect(pkg.next).toMatch(/model\.json рабочей папки/);
    expect(doc.result.files.package).toBe('model-package.json');
    const text = readFileSync(join(dir, 'model-package.json'), 'utf-8');
    expect(JSON.parse(text).kind).toBe('ops-architect/model-package');
    expect((await run(['validate', join(dir, 'model-package.json'), '--out', join(dir, 'v.json')])).code).toBe(0);
  });
});

describe('ops draft --spans: a hold-out that fits → the check runs on "time between marks"', () => {
  it('backtest ok; step rows are .span (wait + work of the model), no wait/work rows; package backtest = draft backtest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-draft-spans2-'));
    const r = await draft(dir, '0.4');
    const doc = JSON.parse(r.out) as Doc;
    expect(doc.status).toBe('ok');
    expect(doc.result.stages.find((s) => s.id === 'backtest')!.status).toBe('ok');
    const bt = JSON.parse(readFileSync(join(dir, '05-backtest.json'), 'utf-8')) as { result: { rows: Array<{ metric: string; label: string }>; notes: string[] } };
    const metrics = bt.result.rows.map((x) => x.metric);
    expect(metrics.filter((m) => m.endsWith('.span')).length).toBeGreaterThanOrEqual(3);
    expect(metrics.some((m) => m.endsWith('.wq') || m.endsWith('.service'))).toBe(false);
    expect(bt.result.notes.join(' ')).toMatch(/журнал отметок .* ожидание и работа порознь не видны/);
    // the package gives the same check as the 0.x draft model
    const r2 = await run(['backtest', join(dir, 'model-package.json'), '--log', join(dir, 'journal.csv'), '--out', join(dir, 'bt-pkg.json'), '--R', '2']);
    expect(r2.code).toBe(0);
    const pk = JSON.parse(readFileSync(join(dir, 'bt-pkg.json'), 'utf-8')) as { result: { rows: unknown[] } };
    expect(pk.result.rows).toEqual(bt.result.rows);
  }, 120_000);
});

describe('ops draft --spans: arguments', () => {
  it('--spans only for csv / rentprog', () => {
    expect(parseDraftArgs(['draft', 'x', '--adapter', 'csv', '--map', 'm', '--spans', '--dir', 'd'])).toMatchObject({ ok: true, a: { spans: true } });
    const bad = parseDraftArgs(['draft', 'x', '--adapter', 'events', '--spans', '--dir', 'd']);
    expect(bad.ok ? '' : bad.error).toMatch(/--spans — режим отметок импорта/);
  });
});
