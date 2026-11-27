/**
 * Б-40: `ops report --vs вариант.json` — отчёт на 1 стр. говорит «решение держится, если …»: вердикт и переворот вердикта
 * — те же, что у `ops compare <база> <вариант>` (тот же путь `opsCompare`, бит-в-бит), без --vs отчёт прежний.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsCompare, opsReport, reportDecisionOf, type OpsDoc } from './ops-more.js';
import { opsMoreMain } from './ops-more-main.js';
import { opsMain, parseOpsArgs, type OpsRunArgs } from './ops-run.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

/*
 * Сцена переворота (та же, что в robustness.test): база — один быстрый мастер (τ = 1), вариант — два медленных (τ = 1,7).
 * При малом потоке вариант ХУЖЕ, при большом — ЛУЧШЕ. Поток — допущение с вилкой 0,2…0,9: решение держится не везде.
 */
const mm = (servers: number, tau: number): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', label: 'Мастер', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  params: { 'source.lambda': { tag: 'assumed', lo: 0.2, hi: 0.9 } },
});
const BASE = exportSandbox(mm(1, 1));
const VAR = exportSandbox(mm(2, 1.7));
const RUN: OpsRunArgs = { net: 'base.json', out: '-', full: false, seed: 5, replications: 8, warmup: 300, horizon: 4000, metric: 'leadMean' };

const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object);
const asWritten = (d: OpsDoc): unknown => JSON.parse(JSON.stringify(d, (_k, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v)));

describe('Б-40: ops report --vs', () => {
  it('решение и «держится, если …» — те же, что ops compare; разделы отчёта о решении; итог модели — строкой', async () => {
    const doc = await opsReport(BASE, 'base.json', RUN, { text: VAR, file: 'var.json' });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const d = doc.result!.decision!;
    const { metric: _m, ...rest } = RUN;
    const cmp = await opsCompare([{ text: BASE, file: 'base.json' }, { text: VAR, file: 'var.json' }], { ...rest, metric: 'leadMean' });
    // бит-в-бит с ops compare: строка варианта, переворот, порог существенности
    expect(JSON.stringify(d)).toBe(JSON.stringify(reportDecisionOf(cmp.result!)));
    expect(d.row).toEqual(cmp.result!.rows[1]);
    expect(d.robustness).toEqual(cmp.result!.robustness);
    expect(d.row.verdict).toBe('worse');
    expect(d.recommended).toBe('оставить «base.json» (вариант хуже)');
    expect(d.robustness.holds).toBe(false);
    expect(doc.meta).toMatchObject({ tool: 'ops report', vs: 'var.json', metric: 'leadMean' });
    const md = doc.result!.markdown;
    // раздел «Решение» — вердикт сравнения словами (а не «карточка решения не собрана»)
    expect(md).not.toContain('Карточка решения не собрана');
    expect(md).toContain('- Рекомендация: оставить «base.json» (вариант хуже).');
    expect(md).toMatch(/- «var\.json» против «base\.json» по метрике «[^»]+» \([^)]+\): хуже — база [\d.]+, вариант [\d.]+, разность [\d.]+ \(интервал разности [\d.]+…[\d.]+\); порог существенности 5 % от базы/);
    // «держится, если …» — порог переворота по вилке потока
    const holds = doc.result!.sections.find((s) => s.title === 'На чём держится вывод')!.lines;
    expect(holds[0]).toBe(`${d.robustness.headline}.`);
    expect(holds[0]).toMatch(/^Вывод держится, если source\.lambda ≤ [\d.]+/);
    expect(holds[holds.length - 1]).toBe(`Итог модели (база без варианта): ${doc.result!.robustness!.headline}.`);
    const measure = doc.result!.sections.find((s) => s.title === 'Что измерить дальше')!.lines;
    // U3-П1 (Б-700): было — эвристика Б-42 («1. source.lambda (условно, вилка 0.2…0.9): переворачивает вердикт»);
    // стало — ценность информации по решению (как ops readiness --voi), первым мерить — то же число
    expect(measure[0]).toBe('По решению (ценность информации, как ops readiness --voi):');
    expect(measure).toContain('Мерить первым: source.lambda');
    expect(check(asWritten(doc)), ajv.errorsText(check.errors)).toBe(true);
  }, 180_000);

  it('Б-41: пары краёв и доля наборов входа — в «держится» отчёта и в схеме вывода', async () => {
    const pair = (servers: number, tau: number): string => exportSandbox({
      ...mm(servers, tau),
      params: { 'source.lambda': { tag: 'assumed', lo: 0.25, hi: 0.5 }, 'source.cv': { tag: 'assumed', lo: 0.5, hi: 2 } },
    });
    const doc = await opsReport(pair(1, 1), 'base.json', RUN, { text: pair(2, 1.7), file: 'var.json' });
    expect(doc.status).toBe('ok');
    const r = doc.result!.decision!.robustness;
    expect(r.pairFlips!.length).toBeGreaterThan(0);
    expect(r.verdictShare![0]!.valid).toBe(16);
    expect(r.jointHolds).toBe(false);
    const holds = doc.result!.sections.find((s) => s.title === 'На чём держится вывод')!.lines;
    expect(holds[0]).toContain('два края вместе переворачивают');
    expect(holds[0]).toContain('все вилки сразу (16 наборов входа)');
    expect(holds.some((l) => l.includes('не держится, если вместе source.cv = 2 и source.lambda = 0.5'))).toBe(true);
    expect(check(asWritten(doc)), ajv.errorsText(check.errors)).toBe(true);
  }, 180_000);

  it('без --vs — прежний отчёт: решения нет, «На чём держится вывод» — о модели', async () => {
    const doc = await opsReport(BASE, 'base.json', RUN);
    expect(doc.status).toBe('ok');
    expect(doc.result!.decision).toBeUndefined();
    expect(doc.meta['vs']).toBeUndefined();
    expect(doc.result!.markdown).toContain('Карточка решения не собрана');
    expect(doc.result!.sections.find((s) => s.title === 'На чём держится вывод')!.lines[0]).toBe(`${doc.result!.robustness!.headline}.`);
  }, 120_000);

  it('вариант не годен — отказ отчёта находками сравнения; метрика чужая — E_ARGS; файла нет — E_READ (код 2)', async () => {
    const bad = await opsReport(BASE, 'base.json', RUN, { text: '{', file: 'bad.json' });
    expect(bad.status).toBe('invalid');
    expect(bad.code).toBe(1);
    expect(bad.meta.tool).toBe('ops report');
    expect(bad.errors[0]).toMatchObject({ code: 'L000_SHAPE', path: '/1' });
    expect(bad.errors[0]!.text).toContain('bad.json');
    expect(check(asWritten(bad)), ajv.errorsText(check.errors)).toBe(true);
    const metric = await opsReport(BASE, 'base.json', { ...RUN, metric: 'чушь' }, { text: VAR, file: 'var.json' });
    expect(metric).toMatchObject({ status: 'error', code: 2, errors: [{ code: 'E_ARGS' }] });
    const dir = mkdtempSync(join(tmpdir(), 'ops-vs-'));
    try {
      const f = join(dir, 'base.json');
      writeFileSync(f, BASE);
      let out = '';
      const code = await opsMoreMain({ ...RUN, cmd: 'report', net: f, vs: join(dir, 'нет.json') } as OpsRunArgs, () => {}, (s) => { out += s; });
      expect(code).toBe(2);
      expect(JSON.parse(out)).toMatchObject({ status: 'error', code: 2, meta: { tool: 'ops report', vs: 'нет.json' }, errors: [{ code: 'E_READ' }] });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);
});

describe('Б-40: --vs в разборе аргументов и через хаб ops', () => {
  const p = (argv: string[]) => { const r = parseOpsArgs(argv); return r.ok ? r.args : `ERR ${r.error}`; };
  it('только у report; значение обязательно; --metric/--min-effect у report — только с --vs; --vs ≠ --out и ≠ базы', () => {
    expect(p(['report', 'b.json', '--vs', 'v.json', '--metric', 'leadMean', '--min-effect', '10'])).toMatchObject({ cmd: 'report', vs: 'v.json', metric: 'leadMean', minEffect: 10 });
    expect(p(['report', 'b.json', '--vs=v.json'])).toMatchObject({ vs: 'v.json' });
    expect(p(['report', 'b.json', '--vs'])).toMatch(/^ERR у флага --vs нет значения/);
    expect(p(['report', 'b.json', '--vs', '--metric', 'leadMean'])).toMatch(/^ERR у флага --vs нет значения/);
    expect(p(['report', 'b.json', '--vs='])).toMatch(/^ERR у флага --vs пустой путь/);
    expect(p(['compare', 'b.json', 'v.json', '--vs', 'x.json'])).toMatch(/^ERR --vs — только для ops report/);
    expect(p(['report', 'b.json', '--metric', 'leadMean'])).toMatch(/^ERR --metric у ops report — только вместе с --vs/);
    expect(p(['report', 'b.json', '--min-effect', '10'])).toMatch(/^ERR --min-effect у ops report — только вместе с --vs/);
    expect(p(['explain', 'b.json', '--min-effect', '10'])).toMatch(/^ERR --min-effect — только для ops compare, ops directions и ops report --vs/);
    expect(p(['report', 'b.json', '--vs', 'o.json', '--out', 'o.json'])).toMatch(/^ERR --vs совпадает с --out или с базой/);
    expect(p(['report', 'b.json', '--vs', 'b.json'])).toMatch(/^ERR --vs совпадает с --out или с базой/);
    const plain = parseOpsArgs(['report', 'b.json']);
    expect(plain.ok && !('vs' in plain.args)).toBe(true);
  });

  it('opsMain([report, база, --vs, вариант]) — то же решение, что opsReport с вариантом; --min-effect доходит до порога', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-vs-hub-'));
    try {
      const b = join(dir, 'base.json'); const v = join(dir, 'var.json');
      writeFileSync(b, BASE); writeFileSync(v, VAR);
      let out = '';
      const code = await opsMain(['report', b, '--vs', v, '--metric', 'leadMean', '--min-effect', '10', '--R', '8', '--seed', '5', '--warmup', '300', '--horizon', '4000'], () => {}, (s) => { out += s; });
      expect(code).toBe(0);
      const doc = JSON.parse(out) as OpsDoc<{ decision: { row: unknown; robustness: unknown; materiality: { minEffectPct: number } } }>;
      expect(doc.meta).toMatchObject({ tool: 'ops report', vs: 'var.json', metric: 'leadMean' });
      const direct = await opsReport(BASE, b, { ...RUN, net: b, minEffect: 10 }, { text: VAR, file: v });
      const d = JSON.parse(JSON.stringify(direct.result!.decision)) as NonNullable<typeof doc.result>["decision"];
      expect(doc.result!.decision.row).toEqual(d.row);
      expect(doc.result!.decision.robustness).toEqual(d.robustness);
      expect(doc.result!.decision.materiality.minEffectPct).toBe(10);
      expect(check(doc), ajv.errorsText(check.errors)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 180_000);
});
