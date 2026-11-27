/**
 * `ops visits` — the visit journal of the MODEL from the command line.
 *  • all replications of the run (the replication column comes first), not only the first; the replications are the same as for the departments tables;
 *  • `--rep k` — one replication in the format of the departments tab button (`modelLogCsv { full }`), readable by ops log / backtest;
 *  • CSV goes to the `--out` file, metadata (seed, window, replications, model hash) — as an envelope to stdout (envelope schema);
 *  • anonymised by default (like the report), `--names` — with names; arguments are strict.
 */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { RENTAL_LIKE } from '../logic/motivation-rental.fixture.js';
import { exportSandbox } from '../logic/sandbox.js';
import { modelLogCsv, modelLogCsvReps, REP_COLUMN, OPEN_AT_END_COLUMN } from '../logic/backtest.js';
import { visitLogCsv, visitLogCsvAll, visitLogRep, orgView } from '../logic/org-view.js';
import { departmentsAndMotivation } from '../logic/report-sections.js';
import { opsMain, parseOpsArgs, opsBacktestRun } from './ops-run.js';
import { opsVisits } from './ops-more.js';
import { OrgView } from '../components/OrgPanel.js';

const W = { seed: 5, warmup: 100, horizon: 2000 };
const RUN = { net: 'geo.json', out: '-', full: false, ...W, replications: 3 };
const schema = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contract/output.schema.json', import.meta.url)), 'utf8')) as object;
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(schema);

describe('Б-304: журнал всех повторов', () => {
  it('строки каждого повтора — modelLogCsv { full } этого повтора, номер повтора первой колонкой', () => {
    const reps = [0, 1, 2].map((k) => visitLogRep(RENTAL_LIKE, W, k));
    const csv = modelLogCsvReps(reps);
    const lines = csv.trimEnd().split('\n');
    expect(lines[0]).toBe(`${REP_COLUMN},заявка,класс,этап,исполнитель,поступление,взято в работу,завершено,${OPEN_AT_END_COLUMN}`);
    for (const [k, rep] of reps.entries()) {
      const own = modelLogCsv(rep, { full: true }).trimEnd().split('\n').slice(1);
      expect(own.length).toBeGreaterThan(0);
      expect(lines.filter((l) => l.startsWith(`${k + 1},`)).map((l) => l.slice(String(k + 1).length + 1))).toEqual(own);
    }
    expect(lines).toHaveLength(1 + reps.reduce((a, r) => a + modelLogCsv(r, { full: true }).trimEnd().split('\n').length - 1, 0));
    // replications differ (not one replication three times)
    expect(modelLogCsv(reps[1]!, { full: true })).not.toBe(modelLogCsv(reps[0]!, { full: true }));
  });

  it('повторы — те же, что у таблиц «Отделов» (departmentsRun: тот же сид, окно, номер повтора)', () => {
    const dm = departmentsAndMotivation(RENTAL_LIKE, { ...W, replications: 3 })!;
    const csv = visitLogCsvAll(RENTAL_LIKE, { ...W, replications: 3 }, { anonymize: false });
    const open = csv.trimEnd().split('\n').slice(1).filter((l) => l.endsWith(',да'));
    // unfinished at the window end by department — mean over replications; sum over departments × replications = open visits of department steps
    const depOpen = dm.dep.departments.reduce((a, d) => a + (d.openAtEnd ?? 0), 0) * 3;
    const stepsOfDeps = new Set(RENTAL_LIKE.stations.filter((s) => s.department !== undefined).map((s) => s.id));
    expect(open.filter((l) => stepsOfDeps.has(l.split(',')[3]!)).length).toBeCloseTo(depOpen, 6);
  });

  it('один повтор (rep 1) — бит-в-бит кнопка вкладки «Отделы»', () => {
    expect(visitLogCsvAll(RENTAL_LIKE, { ...W, replications: 3 }, { anonymize: true, rep: 1 })).toBe(visitLogCsv(RENTAL_LIKE, W, { anonymize: true }));
    expect(visitLogCsvAll(RENTAL_LIKE, { ...W, replications: 3 }, { anonymize: false, rep: 2 })).toBe(modelLogCsv(visitLogRep(RENTAL_LIKE, W, 1), { full: true }));
  });
});

describe('Б-304: ops visits', () => {
  it('конверт по схеме, метаданные прогона, CSV всех повторов в result.csv при --out -; без имён', async () => {
    const doc = await opsVisits(exportSandbox(RENTAL_LIKE), 'geo.json', RUN);
    expect(doc.status).toBe('ok');
    expect(check(JSON.parse(JSON.stringify(doc)))).toBe(true);
    expect(doc.meta).toMatchObject({ tool: 'ops visits', seed: 5, warmup: 100, horizon: 2000, replications: 3 });
    expect(typeof doc.meta['netHash']).toBe('string');
    const r = doc.result!;
    expect(r.rep).toBeNull();
    expect(r.columns[0]).toBe(REP_COLUMN);
    expect(r.csv).toBe(visitLogCsvAll(RENTAL_LIKE, { ...W, replications: 3 }, { anonymize: true }));
    expect(r.visits).toBe(r.csv!.trimEnd().split('\n').length - 1);
    expect(r.openAtEnd).toBe(r.csv!.trimEnd().split('\n').filter((l) => l.endsWith(',да')).length);
    expect(r.openAtEnd).toBeGreaterThan(0);
    expect(r.openAtEnd).toBeLessThan(r.visits);
    for (const p of RENTAL_LIKE.resources!) expect(JSON.stringify(doc)).not.toContain(p.label!);
    const named = await opsVisits(exportSandbox(RENTAL_LIKE), 'geo.json', { ...RUN, names: true });
    expect(named.result!.csv).toBe(visitLogCsvAll(RENTAL_LIKE, { ...W, replications: 3 }, { anonymize: false }));
  }, 120_000);

  it('--rep вне повторов — отказ словами; --rep 2 — один повтор', async () => {
    const bad = await opsVisits(exportSandbox(RENTAL_LIKE), 'geo.json', { ...RUN, rep: 4 });
    expect(bad.status).toBe('refused');
    expect(bad.errors[0]!.text).toContain('1…3');
    expect(check(JSON.parse(JSON.stringify(bad)))).toBe(true);
    const one = await opsVisits(exportSandbox(RENTAL_LIKE), 'geo.json', { ...RUN, rep: 2 });
    expect(one.result!.rep).toBe(2);
    expect(one.result!.csv).toBe(visitLogCsvAll(RENTAL_LIKE, { ...W, replications: 3 }, { anonymize: true, rep: 2 }));
  }, 120_000);

  it('файлами: CSV в --out, конверт в stdout; --rep 1 читает ops backtest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-visits-'));
    try {
      const net = join(dir, 'geo.json');
      writeFileSync(net, exportSandbox(RENTAL_LIKE));
      const out = join(dir, 'j.csv');
      let so = '';
      const code = await opsMain(['visits', net, '--out', out, '--R', '3', '--seed', '5', '--warmup', '100', '--horizon', '2000', '--names'], () => {}, (s) => { so += s; });
      expect(code).toBe(0);
      const env = JSON.parse(so) as { status: string; result: { out: string; csv?: string; replications: number } };
      expect(env.status).toBe('ok');
      expect(env.result.out).toBe('j.csv');
      expect(env.result.csv).toBeUndefined();
      expect(readFileSync(out, 'utf8')).toBe(visitLogCsvAll(RENTAL_LIKE, { ...W, replications: 3 }, { anonymize: false }));
      const out1 = join(dir, 'j1.csv');
      expect(await opsMain(['visits', net, '--out', out1, '--R', '3', '--seed', '5', '--warmup', '100', '--horizon', '2000', '--rep', '1', '--names'], () => {}, () => {})).toBe(0);
      const r = await opsBacktestRun(exportSandbox(RENTAL_LIKE), readFileSync(out1, 'utf8'), { net: 'n.json', out: '-', full: false, replications: 2, seed: 3, warmup: 100, unit: 'hour' } as never);
      expect(r.error).toBeUndefined();
      expect(r.code).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);

  it('аргументы: --rep только у visits, номер с 1; --out обязателен; --names у visits принят', () => {
    expect(parseOpsArgs(['visits', 'a.json', '--out', 'j.csv', '--rep', '2']).ok).toBe(true);
    expect(parseOpsArgs(['visits', 'a.json', '--out', 'j.csv', '--names']).ok).toBe(true);
    const r0 = parseOpsArgs(['visits', 'a.json', '--out', 'j.csv', '--rep', '0']);
    expect(r0.ok === false && r0.error).toContain('с 1');
    const rr = parseOpsArgs(['report', 'a.json', '--rep', '2']);
    expect(rr.ok === false && rr.error).toContain('только для ops visits');
    const no = parseOpsArgs(['visits', 'a.json']);
    expect(no.ok === false && no.error).toContain('нет пути выхода');
    const ok = parseOpsArgs(['visits', 'a.json', '--out', 'j.csv', '--rep', '2']);
    expect(ok.ok && ok.args.rep).toBe(2);
  });
});

describe('Б-304: кнопка «все повторы» во вкладке «Отделы»', () => {
  it('есть, когда передан обработчик, с числом повторов', () => {
    const dm = departmentsAndMotivation(RENTAL_LIKE, { ...W, replications: 3 })!;
    const v = orgView(RENTAL_LIKE, dm.dep, dm.mot, { anonymize: false });
    const p = { view: v, state: 'fresh' as const, hasDeps: true, anonymize: false, onToggle: () => {}, onCompute: () => {}, onCsv: () => {} };
    expect(renderToStaticMarkup(React.createElement(OrgView, { ...p, onCsvAll: () => {}, reps: 3 }))).toMatch(/data-org-csv-all=""[^>]*>⤓ все повторы \(3\)/);
    expect(renderToStaticMarkup(React.createElement(OrgView, p))).not.toContain('data-org-csv-all');
  });
});
