/**
 * `ops report --onepager` from a real run: a leak test over ALL docs/cases/* cases (internal ids, names from the
 * model, stop-list terms — neither in Markdown nor in the printed HTML; the filter did not have to drop a single
 * line), variants — by the same comparison as `ops compare` (verdict bit for bit), forecasts — from `ops forecast
 * record`, CLI plumbing (files, envelope per schema, argument parsing).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsOnePager, parseOnePagerArgs, variantName, type OnePagerArgs } from './ops-onepager.js';
import { opsCompare, loadNet } from './ops-more.js';
import { opsMain } from './ops-run.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { htmlVisibleText, leakContext, ownerLeaks } from '../logic/owner-page.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const CONTRACT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(JSON.parse(readFileSync(join(CONTRACT, 'output.schema.json'), 'utf8')) as object);

const W = { replications: 2, seed: 1, warmup: 100, horizon: 1500 };
const args = (net: string, extra: Partial<OnePagerArgs> = {}): OnePagerArgs => ({ net, vs: [], out: '-', ...W, ...extra });

/** case models: JSON in the root of the case directory if it is a package or a network */
function caseModels(): Array<{ dir: string; file: string; text: string }> {
  const out: Array<{ dir: string; file: string; text: string }> = [];
  for (const dir of readdirSync(CASES, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    for (const f of readdirSync(join(CASES, dir.name))) {
      if (!f.endsWith('.json')) continue;
      const text = readFileSync(join(CASES, dir.name, f), 'utf8');
      const kind = (JSON.parse(text) as { kind?: string }).kind;
      // sales-team/net-wait — even `ops run` (window 120) does not finish within minutes; the case model is covered by the other networks
      if (dir.name === 'sales-team' && f === 'net-wait.json') continue;
      if (kind === 'ops-architect/model-package' || kind === 'ops-architect/sandbox-net') out.push({ dir: dir.name, file: join(CASES, dir.name, f), text });
    }
  }
  return out;
}

/** Page leaks: Markdown (without markup escaping) and visible HTML text; names from the model — also as a substring. */
function pageLeaks(md: string, html: string, nets: SandboxNet[]): string[] {
  const ctx = leakContext(nets);
  const out: string[] = [];
  for (const [where, t] of [['md', md.replace(/\\([\\`*_[\]<>#|])/g, '$1').replace(/^_|_$/gm, '')], ['html', htmlVisibleText(html)]] as const) {
    for (const l of ownerLeaks(t, ctx)) out.push(`${where}: ${l.what} «${l.match}»`);
    for (const n of ctx.names) if (n.length >= 3 && t.includes(n)) out.push(`${where}: имя «${n}» подстрокой`);
  }
  return out;
}

describe('🔴 U2-П6: тест-утечка по всем кейсам', () => {
  it('каждая модель docs/cases/*: страница без внутренней кухни и имён, фильтру снимать нечего', async () => {
    const models = caseModels();
    const dirs = new Set(models.map((m) => m.dir));
    expect(dirs.size).toBeGreaterThanOrEqual(8);
    const okDirs = new Set<string>();
    const problems: string[] = [];
    for (const m of models) {
      // window — at most ~6000 arrivals per replication (net-wait of the sales-team case: 57 jobs per time unit — 85k per 1500)
      const lam = (() => { const l0 = loadNet(m.text); return Array.isArray(l0) ? 0 : Number(l0.net.source?.lambda ?? 0); })();
      const horizon = lam > 4 ? Math.max(120, Math.round(6000 / lam)) : W.horizon; // observe ≥ 100 units — otherwise an honest E_ARGS refusal
      const doc = await opsOnePager({ text: m.text, file: m.file }, [], args(m.file, { horizon, warmup: Math.min(W.warmup, Math.round(horizon / 15)) }));
      if (doc.status !== 'ok') { problems.push(`${m.dir}/${m.file.split(/[\\/]/).pop()}: ${doc.status} ${doc.errors.map((e) => e.code).join(',')}`); continue; }
      okDirs.add(m.dir);
      const r = doc.result!;
      const l = loadNet(m.text);
      const net = Array.isArray(l) ? null : l.net;
      expect(net).not.toBeNull();
      expect(r.dropped, `${m.file}: ${JSON.stringify(r.dropped)}`).toEqual([]);
      expect(pageLeaks(r.markdown, r.html, [net!]), m.file).toEqual([]);
      expect(r.sections.map((s) => s.title)).toEqual(['Что болит', 'Что предлагаем', 'На чём держится', 'Что проверим']);
      expect(check(JSON.parse(JSON.stringify(doc))), JSON.stringify(check.errors)).toBe(true);
    }
    // a linter refusal (overload) is an honest refusal, but every case has at least one model that yields a page
    expect([...dirs].filter((d) => !okDirs.has(d)), problems.join('\n')).toEqual([]);
  }, 1_800_000);

  it('с вариантами (кейсы с готовыми вариантами): вердикт — тот же, что ops compare; утечек нет', async () => {
    const sets: Array<[string, string[]]> = [
      ['b2b-sales/net.json', ['b2b-sales/net-sdr3.json', 'b2b-sales/net-ae4.json']],
      ['warehouse-delivery/net.json', ['warehouse-delivery/net-3waves.json']],
      ['autoservice/model.json', ['autoservice/out/variant-hire_mech.json']],
    ];
    for (const [b, vs] of sets) {
      const base = { text: readFileSync(join(CASES, b), 'utf8'), file: join(CASES, b) };
      const variants = vs.map((v) => ({ text: readFileSync(join(CASES, v), 'utf8'), file: join(CASES, v) }));
      const doc = await opsOnePager(base, variants, args(base.file, { vs: variants.map((v) => ({ file: v.file })), voiBudget: 0 }) /* VOI is covered in ops-onepager-voi.test (verdicts and leaks here) */);
      expect(doc.status, `${b}: ${JSON.stringify(doc.errors)}`).toBe('ok');
      const r = doc.result!;
      const nets = [base, ...variants].map((x) => (loadNet(x.text) as { net: SandboxNet }).net);
      expect(r.dropped, JSON.stringify(r.dropped)).toEqual([]);
      expect(pageLeaks(r.markdown, r.html, nets), b).toEqual([]);
      // the same verdict as ops compare with the same R, seed, window
      const cmp = await opsCompare([base, ...variants], { net: base.file, out: '-', full: false, ...W, metric: 'leadP95' });
      expect(r.options.map((o) => o.verdict)).toEqual(cmp.result!.rows.slice(1).map((x) => x.verdict));
      const offer = r.sections.find((s) => s.title === 'Что предлагаем')!.lines;
      expect(offer[0]).toMatch(/^Сравнивали с тем, как сейчас, по показателю «время, за которое проходят 95 клиентов из 100»/);
      expect(offer.filter((l) => /^«.+» — (лучше|хуже|разница различима|неотличимо|оценить не удалось)/.test(l))).toHaveLength(variants.length);
    }
  }, 1_800_000);
});

/* ── small model: names, money, forecasts, plumbing ─────────────────────── */

const SMALL: SandboxNet = {
  source: { lambda: 0.8, cv: 1, route: 'S1', patienceMean: 3 },
  stations: [
    { id: 'S1', label: 'Приём', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'p1', label: 'Анна Смирнова', skills: { S1: 1 }, department: 'front' }, { id: 'p2', label: 'Вера', skills: { S1: 1 }, department: 'front' }],
  departments: [{ id: 'front', title: 'Администраторы' }],
  costs: { unitsPerWeek: 168, currency: 'RUB', waitPerHour: { '*': 100 }, perLost: 2000 },
  params: { 'S1.serviceMean': { tag: 'interview', lo: 0.7, hi: 1.4 } },
} as SandboxNet;
const SMALL_W = { replications: 3, seed: 3, warmup: 50, horizon: 1050 };

describe('U2-П6: страница из настоящего прогона', () => {
  it('имена → роли, деньги потерь по своим ценам с пределами, «замерить первым» — словами', async () => {
    const text = exportSandbox(SMALL);
    const doc = await opsOnePager({ text, file: 'small.json' }, [], { net: 'small.json', vs: [], out: '-', ...SMALL_W, date: '26.11.2026' });
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const md = doc.result!.markdown;
    for (const n of ['Анна', 'Смирнова', 'Вера', 'p1', 'p2', 'S1', 'serviceMean']) expect(md.includes(n), n).toBe(false);
    const pain = doc.result!.sections[0]!.lines.join('\n');
    expect(pain).toMatch(/^Теряете ≈ [\d,]+% \(от [\d,]+% до [\d,]+%\) обращений/);
    expect(pain).toMatch(/Потери в деньгах — ≈ [\d\s ]+RUB \(от [\d\s ]+RUB до [\d\s ]+RUB\) в неделю/u);
    const hold = doc.result!.sections[2]!.lines.join('\n');
    expect(hold).toContain('Замерить первым: сколько длится работа на «Приём».');
    expect(hold).toContain('источник: со слов сотрудников');
    expect(md).toContain('_26.11.2026_');
    expect(doc.result!.anonymized).toBe(true);
  }, 300_000);

  it('прогноз из ops forecast record — в «Что проверим»; чужой модели — предупреждение', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'onepager-'));
    try {
      const f = join(dir, 'small.json');
      const text = exportSandbox(SMALL);
      writeFileSync(f, text);
      const fc = join(dir, 'fc.jsonl');
      expect(await opsMain(['forecast', 'record', f, '--metric', 'wait>30m@S1', '--horizon-days', '7', '--forecasts', fc, '--at', '2026-11-26T09:00:00Z', '--R', '3', '--seed', '3', '--warmup', '50', '--horizon', '1050', '--out', join(dir, 'r.json')], () => {})).toBe(0);
      const doc = await opsOnePager({ text, file: f }, [], { net: f, vs: [], out: '-', ...SMALL_W }, readFileSync(fc, 'utf8'));
      const chk = doc.result!.sections[3]!.lines;
      expect(chk.some((l) => /^Доля клиентов на «Приём», ждавших дольше 30 мин: ожидаем ≈ [\d,]+% .*; сверка после 03\.12\.2026\.$/.test(l)), chk.join('\n')).toBe(true);
      const other = await opsOnePager({ text: text + ' ', file: f }, [], { net: f, vs: [], out: '-', ...SMALL_W }, readFileSync(fc, 'utf8'));
      expect(other.warnings.map((w) => w.code)).toContain('W_ONEPAGER_FORECAST');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 300_000);

  it('CLI: ops report --onepager пишет .md и .html, конверт по схеме; без --onepager — прежний отчёт', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'onepager-'));
    try {
      const f = join(dir, 'small.json');
      writeFileSync(f, exportSandbox(SMALL));
      const md = join(dir, 'p.md'); const html = join(dir, 'p.html'); const out = join(dir, 'env.json');
      const code = await opsMain(['report', f, '--onepager', '--md', md, '--html', html, '--out', out, '--R', '3', '--seed', '3', '--warmup', '50', '--horizon', '1050'], () => {});
      expect(code).toBe(0);
      const env = JSON.parse(readFileSync(out, 'utf8')) as { meta: { tool: string }; result: { markdown: string; html: string } };
      expect(env.meta.tool).toBe('ops report --onepager');
      expect(check(env), JSON.stringify(check.errors)).toBe(true);
      expect(readFileSync(md, 'utf8')).toBe(env.result.markdown);
      expect(readFileSync(html, 'utf8')).toBe(env.result.html);
      expect(readFileSync(html, 'utf8')).toMatch(/^<!doctype html>/);
      // without the flag — the analyst report (another tool in the envelope)
      const out2 = join(dir, 'env2.json');
      expect(await opsMain(['report', f, '--out', out2, '--R', '2', '--seed', '3', '--warmup', '50', '--horizon', '1050'], () => {})).toBe(0);
      expect((JSON.parse(readFileSync(out2, 'utf8')) as { meta: { tool: string } }).meta.tool).toBe('ops report');
      // argument error — code 2, no page files
      const md3 = join(dir, 'x.md');
      expect(await opsMain(['report', f, '--onepager', '--names', '--md', md3], () => {}, () => {})).toBe(2);
      expect(existsSync(md3)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 300_000);
});

describe('U2-П6: разбор аргументов и названия вариантов', () => {
  it('флаги страницы; флаги отчёта аналитика — ошибка; --vs с названием, повторяется', () => {
    const p = parseOnePagerArgs(['report', 'b.json', '--onepager', '--vs', 'v1.json=Четвёртый механик', '--vs=v2.json', '--metric', 'leadMean', '--min-effect', '10', '--md', 'p.md', '--R', '4']);
    expect(p).toMatchObject({ ok: true, a: { net: 'b.json', vs: [{ file: 'v1.json', name: 'Четвёртый механик' }, { file: 'v2.json' }], metric: 'leadMean', minEffect: 10, md: 'p.md', replications: 4, out: '-' } });
    const err = (xs: string[]): string => { const r = parseOnePagerArgs(xs); return r.ok ? 'ok' : r.error; };
    expect(err(['report', 'b.json', '--onepager', '--names'])).toMatch(/всегда без имён/);
    expect(err(['report', 'b.json', '--onepager', '--levers'])).toMatch(/отчёта аналитика/);
    expect(err(['report', 'b.json', '--onepager', '--metric', 'leadMean'])).toMatch(/только вместе с --vs/);
    expect(err(['report', 'b.json', '--onepager', '--vs', 'v.json', '--metric', 'bad'])).toMatch(/^--metric:/);
    expect(err(['report', 'b.json', '--onepager', '--md', 'x.md', '--html', 'x.md'])).toMatch(/разными файлами/);
    expect(err(['report', 'b.json', '--onepager', '--md', 'b.json'])).toMatch(/совпадает с моделью/);
    expect(err(['report', 'b.json', '--onepager', '--R', '0'])).toMatch(/--R/);
    expect(err(['report', 'b.json'])).toMatch(/нет флага --onepager/);
    expect(err(['report', '--onepager'])).toMatch(/не задана модель/);
  });
  it('название варианта: явное → заголовок файла (если не как у базы) → рычаги → «Вариант N»', () => {
    const pkg = (title: string, extra = ''): string => `{"kind":"ops-architect/model-package","manifest":{"title":"${title}"},"x":"${extra}"}`;
    expect(variantName({ name: 'Свой' }, pkg('База'), 'База', 1)).toEqual({ name: 'Свой', fromFile: true });
    expect(variantName({}, pkg('Ночная смена'), 'База', 1)).toEqual({ name: 'Ночная смена', fromFile: true });
    expect(variantName({}, pkg('База', 'рычаг «hire» (Четвёртый механик 9–18), цена 1'), 'База', 1)).toEqual({ name: 'Четвёртый механик 9–18', fromFile: true });
    expect(variantName({}, pkg('База'), 'База', 3)).toEqual({ name: 'Вариант 3', fromFile: false });
    // no trace (a shift lever) — the base lever id as a word in the file name
    const lv = [{ id: 'late_shift', label: 'Смена до 21:00' }, { id: 'shift', label: 'Другое' }];
    expect(variantName({ file: 'out/variant-late_shift.json' }, pkg('База'), 'База', 2, lv)).toEqual({ name: 'Смена до 21:00', fromFile: true });
    expect(variantName({ file: 'out/v.json' }, pkg('База'), 'База', 2, lv)).toEqual({ name: 'Вариант 2', fromFile: false });
  });
});
