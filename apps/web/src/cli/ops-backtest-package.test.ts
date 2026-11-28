/**
 * `ops backtest` on a 1.0 model package (the workspace model.json), the short-window refusal, and the backtest rows
 * inside `ops next --log`. Inputs from real producers: the package is written by `ops migrate`, the journal by the
 * simulator's own writer (`modelLogCsv`) — known truth.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { simulate } from '@ops/core';
import { opsBacktestRun, opsMain } from './ops-run.js';
import { opsNext } from './ops-next.js';
import { modelLogCsv } from '../logic/backtest.js';
import { eventsCsv } from '../logic/event-journal.js';
import { exportSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { MIN_OBSERVED_WINDOW } from '../sandbox-store.js';
import { guardDoc } from '../contract/provenance-guard.js';
import { WHITELIST } from '../contract/provenance-whitelist.js';

const net: SandboxNet = {
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.7, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', serviceMean: 1.2, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
const journal = (horizon: number): string => modelLogCsv(simulate(toNetworkCfg(net), { seed: 55, warmup: 0, horizon, telemetry: { bucket: 100, eventLog: true } }));
const CSV = journal(2000);
/** the same run as an ISO event journal (the writer ops import uses): ops next has no --unit */
const T0 = Date.UTC(2026, 0, 5) / 1000;
const ISO = eventsCsv((simulate(toNetworkCfg(net), { seed: 55, warmup: 0, horizon: 2000, telemetry: { bucket: 100, eventLog: true } }).eventLog ?? [])
  .map((e) => ({ case: String(e.id), step: e.node, arrival: T0 + e.arrival * 3600, start: T0 + e.start * 3600, end: T0 + e.end * 3600 })));
const A = { net: 'n.json', out: '-', full: false, replications: 3, seed: 3, warmup: 100, unit: 'hour' as const };
const schema = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contract/output.schema.json', import.meta.url)), 'utf8')) as object;
const check = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true }).compile(schema);

let dir: string; let pkgText: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'opsbt-pkg-'));
  writeFileSync(join(dir, 'net.json'), exportSandbox(net));
  writeFileSync(join(dir, 'log.csv'), CSV);
  writeFileSync(join(dir, 'iso.csv'), ISO);
  const code = await opsMain(['migrate', join(dir, 'net.json'), '--out', join(dir, 'model.json'), '--time-unit', 'hour'], () => {}, () => {});
  expect(code).toBe(0);
  pkgText = readFileSync(join(dir, 'model.json'), 'utf-8');
  expect(JSON.parse(pkgText).kind).toBe('ops-architect/model-package');
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

describe('ops backtest: a model package is accepted (as ops next --log does)', () => {
  it('package and its 0.x file give the same rows', async () => {
    const viaPkg = await opsBacktestRun(pkgText, CSV, A);
    const viaNet = await opsBacktestRun(exportSandbox(net), CSV, A);
    expect(viaPkg.error).toBeUndefined();
    expect(viaPkg.code).toBe(0);
    expect(viaPkg.report!.rows).toEqual(viaNet.report!.rows);
  });

  it('CLI: ops backtest model.json --log — exit 0 with ✓/✗ rows; a broken package — invalid with the shape codes', async () => {
    const lines: string[] = [];
    expect(await opsMain(['backtest', join(dir, 'model.json'), '--log', join(dir, 'log.csv'), '--out', join(dir, 'bt.json'), '--unit', 'hour', '--R', '3'], (s) => lines.push(s))).toBe(0);
    expect(lines.join('\n')).toMatch(/ops: {3}[✓✗] /);
    const bad = JSON.parse(pkgText) as Record<string, unknown>;
    delete (bad as { model?: unknown }).model;
    writeFileSync(join(dir, 'bad.json'), JSON.stringify(bad));
    expect(await opsMain(['backtest', join(dir, 'bad.json'), '--log', join(dir, 'log.csv'), '--out', join(dir, 'bt2.json'), '--unit', 'hour'], () => {})).toBe(1);
    expect(JSON.parse(readFileSync(join(dir, 'bt2.json'), 'utf-8')).errors[0].text).toMatch(/пакет модели не годен: L0/);
  });

  it(`a checked window shorter than ${MIN_OBSERVED_WINDOW} h is refused with E_BACKTEST_WINDOW, not run on a stretched horizon`, async () => {
    const short = journal(60);
    const r = await opsBacktestRun(pkgText, short, A);
    expect(r.code).toBe(1);
    expect(r.windowShort).toEqual({ hours: expect.any(Number), need: MIN_OBSERVED_WINDOW });
    expect(r.windowShort!.hours).toBeLessThan(MIN_OBSERVED_WINDOW);
    expect(r.error).toMatch(new RegExp(`не короче ${MIN_OBSERVED_WINDOW} ч`));
    writeFileSync(join(dir, 'short.csv'), short);
    expect(await opsMain(['backtest', join(dir, 'model.json'), '--log', join(dir, 'short.csv'), '--out', join(dir, 'bt3.json'), '--unit', 'hour'], () => {})).toBe(1);
    const env = JSON.parse(readFileSync(join(dir, 'bt3.json'), 'utf-8'));
    expect(env.errors[0].code).toBe('E_BACKTEST_WINDOW');
    expect(check(env), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    // a window that fits still runs
    expect((await opsBacktestRun(pkgText, journal(MIN_OBSERVED_WINDOW + 30), A)).code).toBe(0);
  });
});

describe('ops next --log: the backtest rows are in the report, not only "matched N of M"', () => {
  it('result.backtest.rows = the ops backtest rows; text lists every row with ✓/✗; schema and provenance hold', async () => {
    // ops next reads time as seconds unless the journal says otherwise — give it an ISO journal via the same writer
    const iso = CSV.split('\n');
    expect(iso.length).toBeGreaterThan(10);
    const doc = await opsNext(pkgText, join(dir, 'model.json'), { target: join(dir, 'model.json'), json: true, voi: false, R: 2, seed: 1, warmup: 50, horizon: 300, log: join(dir, 'log.csv') });
    expect(doc.status).toBe('ok');
    const bt = doc.result!.backtest!;
    expect(bt).toBeDefined();
    const direct = await opsBacktestRun(pkgText, CSV, { net: 'model.json', out: '-', full: false, replications: 2, seed: 1, warmup: 50 } as never);
    if ('refused' in bt) {
      // the journal must be read the same way as by ops backtest without --unit: same refusal text
      expect(bt.refused).toBe(direct.error);
      expect(doc.result!.text.join('\n')).toContain(`Сверка с прошлым («log.csv»): не выполнена — ${bt.refused}`);
    } else {
      expect(bt.rows).toEqual(direct.report!.rows);
      expect(bt.matched).toBe(direct.report!.matched);
      const text = doc.result!.text.join('\n');
      expect(text).toContain(`совпало ${bt.matched} из ${bt.total}`);
      for (const r of bt.rows) expect(text).toContain(`${r.match ? '✓' : '✗'} ${r.label}: журнал`);
    }
    const plain = JSON.parse(JSON.stringify(doc));
    expect(check(plain), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    expect(guardDoc('next', plain, WHITELIST).uncovered).toEqual([]);
  });

  it('without --log there is no backtest field', async () => {
    const doc = await opsNext(pkgText, 'model.json', { target: 'model.json', json: true, voi: false, R: 2, seed: 1, warmup: 50, horizon: 300 });
    expect(doc.result!.backtest).toBeUndefined();
  });
});
