/**
 * The output schema of agent commands (`contract/output.schema.json`) — the examples in `contract/examples/output/` and the LIVE
 * envelopes of every command conform to it; the schema rejects a broken envelope (the schema guards something).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsExplain, opsCompare, opsDiff, opsReport, opsReadiness, type OpsDoc } from '../cli/ops-more.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { RENTAL_LIKE, RENTAL_LIKE_NO_INCOME } from '../logic/motivation-rental.fixture.js';

const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const schema = JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object;
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(schema);
const ok = (doc: unknown): string | true => (check(doc) ? true : ajv.errorsText(check.errors));
/** as the CLI writes it: NaN/±∞ as a string */
const asWritten = (d: OpsDoc): unknown => JSON.parse(JSON.stringify(d, (_k, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v)));

const RUN = { net: 'n.json', out: '-', full: false, seed: 3, replications: 3, warmup: 100, horizon: 3000 };
const workshop = (): SandboxNet => BUSINESS_TEMPLATES.find((t) => t.id === 'biz-workshop')!.make();

describe('П1.5: contract/output.schema.json', () => {
  const EX = join(ROOT, 'examples', 'output');
  const files = readdirSync(EX);

  it('у каждой команды есть пример; каждый пример проходит схему', () => {
    for (const tool of ['explain', 'compare', 'diff', 'report', 'readiness']) expect(files.some((f) => f.startsWith(`${tool}-`)), tool).toBe(true);
    for (const f of files) expect(ok(JSON.parse(readFileSync(join(EX, f), 'utf8'))), f).toBe(true);
  });

  it('живые конверты всех пяти команд (ok и отказ) проходят схему', async () => {
    const ws = exportSandbox(workshop());
    const ws3 = workshop(); ws3.stations.find((s) => s.id === 'MAKE')!.servers = 3;
    const over: SandboxNet = { source: { lambda: 9, cv: 1, route: 'S1' }, stations: [{ id: 'S1', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const docs: OpsDoc[] = [
      await opsExplain(ws, 'ws.json', RUN),
      await opsExplain(exportSandbox(over), 'over.json', RUN),
      await opsCompare([{ text: ws, file: 'a.json' }, { text: exportSandbox(ws3), file: 'b.json' }], RUN),
      opsDiff({ text: ws, file: 'a' }, { text: exportSandbox(ws3), file: 'b' }),
      opsDiff({ text: ws, file: 'a' }, { text: '[]', file: 'b' }),
      await opsReport(ws, 'ws.json', RUN),
      opsReadiness(ws, 'ws.json'),
    ];
    expect(docs.map((d) => d.status)).toEqual(['ok', 'invalid', 'ok', 'ok', 'invalid', 'ok', 'ok']);
    for (const d of docs) expect(ok(asWritten(d)), `${d.meta.tool} ${d.status}`).toBe(true);
  }, 120_000);

  it('П10: report и explain модели с отделами проходят схему; испорченный блок отделов — нет', async () => {
    const w = workshop();
    const ids = w.stations.map((s) => s.id);
    const net: SandboxNet = {
      ...w,
      departments: [{ id: 'front', title: 'Приём' }, { id: 'shop', title: 'Цех' }],
      stations: w.stations.map((s, i) => ({ ...s, department: i < Math.ceil(ids.length / 2) ? 'front' : 'shop' })),
    };
    const rep = await opsReport(exportSandbox(net), 'ws.json', RUN);
    const exp = await opsExplain(exportSandbox(net), 'ws.json', RUN, { levers: false });
    expect((rep.result as { departments?: unknown }).departments).toBeDefined();
    for (const d of [rep, exp]) expect(ok(asWritten(d)), d.meta.tool).toBe(true);
    const bad = structuredClone(asWritten(exp)) as { result: { departments: { handoffs: unknown } } };
    bad.result.departments.handoffs = 'нет';
    expect(ok(bad)).not.toBe(true);
  }, 120_000);

  it('Б-175: мотивация ролей (оба режима) проходит схему; испорченный вердикт — нет', async () => {
    const docs = [
      await opsReport(exportSandbox(RENTAL_LIKE), 'geo.json', RUN),
      await opsExplain(exportSandbox(RENTAL_LIKE), 'geo.json', RUN, { levers: false }),
      await opsExplain(exportSandbox(RENTAL_LIKE_NO_INCOME), 'geo.json', RUN, { levers: false }),
    ];
    expect(docs.map((d) => (d.result as { motivation?: { mode: string } }).motivation?.mode)).toEqual(['income', 'income', 'hypothesis']);
    for (const d of docs) expect(ok(asWritten(d)), d.meta.tool).toBe(true);
    const bad = structuredClone(asWritten(docs[1]!)) as { result: { motivation: { roles: Array<{ verdict: unknown }> } } };
    bad.result.motivation.roles[0]!.verdict = 'плохо';
    expect(ok(bad)).not.toBe(true);
    // "indistinguishable" is a legitimate verdict of the schema
    const indistinct = structuredClone(asWritten(docs[1]!)) as typeof bad;
    indistinct.result.motivation.roles[0]!.verdict = 'indistinct';
    expect(ok(indistinct)).toBe(true);
  }, 120_000);

  it('Б-176/177/182/183/203/204: новые поля отделов и мотивации описаны в схеме; испорченные — отвергаются', async () => {
    const doc = asWritten(await opsReport(exportSandbox(RENTAL_LIKE), 'geo.json', RUN)) as { result: { departments: Record<string, Array<Record<string, unknown>>>; motivation: Record<string, Array<Record<string, unknown>>> } };
    expect(ok(doc)).toBe(true);
    const h0 = doc.result.departments.handoffs![0]!;
    expect(['lossPerUnitCi', 'aheadOfNext', 'money', 'openAtEnd'].every((k) => k in h0)).toBe(true);
    const spoil: Array<[string, (d: typeof doc) => void]> = [
      ['ДИ отдела', (d) => { d.result.departments.departments![0]!.timePerPassCi = { lo: 'a', hi: 1 }; }],
      ['топ с шумом', (d) => { d.result.departments.handoffs![0]!.aheadOfNext = 'да'; }],
      ['деньги стыка', (d) => { d.result.departments.handoffs![0]!.money = { perUnit: 1 }; }],
      ['незаконченные', (d) => { d.result.departments.handoffs![0]!.openAtEnd = 'много'; }],
      ['основа времени', (d) => { d.result.departments.people![0]!.timeBasis = 'на глаз'; }],
      ['ДИ дохода', (d) => { d.result.motivation.people![0]!.totalCi = 5; }],
      ['разница сверх шума', (d) => { d.result.motivation.roles![0]!.gapSure = 'нет'; }],
      ['симптом в пределах шума', (d) => { d.result.motivation.roles![0]!.noisySymptoms = ['noAssignment']; }],
    ];
    for (const [name, f] of spoil) {
      const bad = structuredClone(doc);
      f(bad);
      expect(ok(bad), name).not.toBe(true);
    }
  }, 120_000);

  it('испорченный конверт схема отвергает (каждое правило по отдельности)', () => {
    const good = JSON.parse(readFileSync(join(EX, 'explain-workshop.json'), 'utf8')) as Record<string, unknown>;
    const bad = (f: (d: Record<string, unknown> & { result: Record<string, unknown>; meta: Record<string, unknown> }) => void): unknown => {
      const d = structuredClone(good) as Parameters<typeof f>[0];
      f(d);
      return d;
    };
    expect(ok(good)).toBe(true);
    const cases: Array<[string, unknown]> = [
      ['ok с ошибкой', bad((d) => { d['errors'] = [{ code: 'E_MODEL', level: 'error', path: '/', text: 'x' }]; })],
      ['ok с кодом 1', bad((d) => { d['code'] = 1; })],
      ['ok без result', bad((d) => { delete (d as Record<string, unknown>)['result']; })],
      ['invalid с result', bad((d) => { d['status'] = 'invalid'; d['code'] = 1; d['errors'] = [{ code: 'L006_OVERLOAD', level: 'error', path: '/', text: 'x' }]; })],
      ['error с кодом 1', bad((d) => { d['status'] = 'error'; d['code'] = 1; delete (d as Record<string, unknown>)['result']; d['errors'] = [{ code: 'E_READ', level: 'error', path: '/', text: 'x' }]; })],
      ['доля > 1', bad((d) => { (d.result['waitCauses'] as Record<string, number>)['busy'] = 1.5; })],
      ['рычаг без paramId', bad((d) => { delete (d.result['lever'] as Record<string, unknown>)['paramId']; })],
      ['неизвестный инструмент', bad((d) => { d.meta['tool'] = 'ops nope'; })],
      ['находка без пути', bad((d) => { d['warnings'] = [{ code: 'L007_PARAM_NO_SOURCE', level: 'warn', text: 'x' }]; })],
      ['лишнее поле конверта', bad((d) => { (d as Record<string, unknown>)['extra'] = 1; })],
      ['предупреждение уровня error', bad((d) => { d['warnings'] = [{ code: 'L007_PARAM_NO_SOURCE', level: 'error', path: '/', text: 'x' }]; })],
    ];
    for (const [name, doc] of cases) expect(ok(doc), name).not.toBe(true);
  });

  it('П3/П9: блок robustness — живой переворот и разброс входа проходят схему; испорченный блок схема отвергает', async () => {
    // base — one fast worker, variant — two slow ones; the flow range flips the verdict at the upper edge
    const mm = (servers: number, tau: number): SandboxNet => ({
      source: { lambda: 0.3, cv: 1, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      params: { 'source.lambda': { tag: 'assumed', lo: 0.2, hi: 0.9 } },
    });
    const R = { ...RUN, seed: 5, replications: 8, warmup: 300, horizon: 4000 };
    const cmp = await opsCompare([{ text: exportSandbox(mm(1, 1)), file: 'a.json' }, { text: exportSandbox(mm(2, 1.7)), file: 'b.json' }], { ...R, metric: 'leadMean' });
    const exp = await opsExplain(exportSandbox(mm(1, 1)), 'a.json', R);
    expect((cmp.result as { robustness: { holds: boolean } }).robustness.holds).toBe(false);
    expect((exp.result as { robustness: { input: unknown } }).robustness.input).not.toBeNull();
    for (const d of [cmp, exp]) expect(ok(asWritten(d)), d.meta.tool).toBe(true);
    const good = asWritten(cmp) as { result: { robustness: Record<string, unknown> & { measureFirst: Array<Record<string, unknown>>; flips: Array<Record<string, unknown>> } } };
    const bad = (f: (r: typeof good.result.robustness) => void): unknown => { const d = structuredClone(good); f(d.result.robustness); return d; };
    const cases: Array<[string, unknown]> = [
      ['без robustness', (() => { const d = structuredClone(good) as { result: Record<string, unknown> }; delete d.result['robustness']; return d; })()],
      ['holds строкой', bad((r) => { r['holds'] = 'да'; })],
      ['текст не «Вывод …»', bad((r) => { r['text'] = 'всё хорошо'; })],
      ['что измерить без пути', bad((r) => { delete r.measureFirst[0]!['path']; })],
      ['неизвестный источник', bad((r) => { r.measureFirst[0]!['source'] = 'гадание'; })],
      ['вес > 1', bad((r) => { r.measureFirst[0]!['weight'] = 2; })],
      ['переворот без краёв', bad((r) => { r.flips[0]!['edges'] = []; })],
      ['неизвестный вердикт', bad((r) => { (r.flips[0]!['nominal'] as Record<string, unknown>)['verdict'] = 'так себе'; })],
      ['вид не compare/model', bad((r) => { r['kind'] = 'x'; })],
    ];
    expect(ok(good)).toBe(true);
    for (const [name, doc] of cases) expect(ok(doc), name).not.toBe(true);
  }, 120_000);
});
