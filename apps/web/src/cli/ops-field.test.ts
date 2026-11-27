/**
 * Field questions and the import of answers back — on real case models from different industries (clinic, car
 * service, warehouse delivery, b2b sales, a sales-team case without a time unit). Value of information comes from the
 * real `ops readiness --voi` (`opsReadinessVoi` / CLI); the form is real `ops field-questions` output filled with
 * synthetic data of the same shape; the import is the real `ops field-answers`.
 *
 * Run: npx vitest run apps/web/src/cli/ops-field.test.ts --minWorkers=1 --maxWorkers=1
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMain } from './ops-run.js';
import { opsFieldQuestions, opsFieldAnswers, parseFieldQArgs, parseFieldAArgs, type FieldQArgs } from './ops-field.js';
import { loadNet } from './ops-more.js';
import { opsReadinessVoi } from './ops-voi.js';
import {
  fieldPlan, fieldMarkdown, fieldDocLeaks, parseFieldForm, applyFieldAnswers, voiOrder, wilson95, meanCi, fieldDate, draftGapPaths,
  FIELD_PREFILL_MAX, type FieldPlan, type FieldQuestion, type FieldRow,
} from '../logic/field-questions.js';
import { paramValue } from '../logic/param-marks.js';
import type { VoiReport } from '../logic/voi.js';
import type { SandboxNet } from '../logic/sandbox.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object);
const rd = (f: string): { text: string; file: string } => ({ text: readFileSync(join(CASES, f), 'utf8'), file: join(CASES, f) });
const netOf = (t: string): SandboxNet => (loadNet(t) as { net: SandboxNet }).net;
const W = { replications: 2, seed: 1, warmup: 100, horizon: 600 };
const qargs = (file: string, extra: Partial<FieldQArgs> = {}): FieldQArgs => ({ nets: [file], out: '-', ...W, ...extra });

/** Performer's answer: synthetic data of the same shape as the form (value in the answer unit). */
function fill(plan: FieldPlan, o: { scale?: number; only?: string[]; take?: (q: FieldQuestion) => number } = {}): FieldRow[] {
  const s = o.scale ?? 1.2;
  const rows: FieldRow[] = [];
  let line = 2;
  for (const q of plan.questions) {
    if (o.only !== undefined && !o.only.includes(q.id)) continue;
    const n = o.take?.(q) ?? q.asked;
    for (let i = 1; i <= n; i++) {
      let value: string;
      const main = q.was[q.paths[0]!]!;
      const wob = 1 + (i % 2 === 0 ? 0.1 : -0.1) * (i % 3 === 0 ? 0 : 1);
      switch (q.kind) {
        case 'duration': value = String(+(main * s / q.k! * wob).toFixed(4)).replace('.', ','); break;
        case 'flow': value = String(Math.max(1, Math.round(main * s / q.k! * wob))); break;
        case 'route': case 'mix': value = String(q.options![(i - 1) % q.options!.length]!.n); break;
        case 'presence': value = i % 10 === 0 ? 'нет' : 'да'; break;
        default: value = String(Math.round(main));
      }
      rows.push({ line: line++, blank: plan.blank, question: q.id, n: String(i), value, unit: q.unit, date: `0${1 + (i % 9)}.11.2026`, note: '' });
    }
  }
  return rows;
}
const toCsv = (rows: FieldRow[]): string => ['бланк;вопрос;№;значение;единица;дата;заметка', ...rows.map((r) => [r.blank, r.question, r.n, r.value, r.unit, r.date, r.note].join(';'))].join('\n');

/** Independent "no model numbers" check: fractional model numbers (as printed) do not occur in the document. */
function modelNumbersIn(md: string, plan: FieldPlan): string[] {
  const hits: string[] = [];
  for (const q of plan.questions) for (const v of Object.values(q.was)) {
    if (Number.isInteger(v)) continue;
    for (const d of [1, 2, 3]) {
      const f = v.toFixed(d);
      if (/^0[.,]0*$/.test(f)) continue;
      for (const t of [f, f.replace('.', ',')]) if (new RegExp(`(?<![\\d.,])${t.replace('.', '\\.')}(?![\\d])`).test(md)) hits.push(t);
    }
  }
  return hits;
}

const CASE_LIST: Array<{ name: string; file: string; vs?: string[] }> = [
  { name: 'клиника (рычаги модели, профиль прихода)', file: 'clinic/model.json' },
  { name: 'автосервис (рычаги модели)', file: 'autoservice/model.json' },
  { name: 'склад-доставка (варианты файлами)', file: 'warehouse-delivery/net.json', vs: ['warehouse-delivery/net-3waves.json'] },
];

describe('U3-П6: ops field-questions — документ исполнителю на кейсах разных отраслей', () => {
  for (const c of CASE_LIST) {
    it(`${c.name}: порядок по ценности, без утечек, бланк сходится с планом`, async () => {
      const inputs = [rd(c.file), ...(c.vs ?? []).map(rd)];
      const doc = await opsFieldQuestions(inputs, qargs(c.file));
      expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
      expect(check(doc), JSON.stringify(check.errors)).toBe(true);
      const r = doc.result!;
      const net = netOf(inputs[0]!.text);
      const plan = r.plan;
      expect(plan.questions.length).toBeGreaterThan(0);
      // the real producer: the same value-of-information calculation along the same path
      const ref = await opsReadinessVoi(inputs, { net: c.file, out: '-', ...W } as never);
      const order = voiOrder(ref.result!.voi).map((x) => x.path);
      // question order = order of first paths by value (each question sits where its first number is)
      const firstIdx = plan.questions.map((q) => Math.min(...q.paths.map((p) => order.indexOf(p)).filter((i) => i >= 0)));
      expect(firstIdx.every((x) => x >= 0)).toBe(true);
      expect([...firstIdx].sort((a, b) => a - b)).toEqual(firstIdx);
      // every number of the order is in a question or in "not asked" with a reason (never silently)
      const covered = new Set([...plan.questions.flatMap((q) => q.paths), ...plan.notAsked.map((n) => n.path)]);
      for (const p of order) expect(covered.has(p), p).toBe(true);
      for (const n of plan.notAsked) expect(n.why.length).toBeGreaterThan(10);
      // document: every question with who/what/how many/form; no leaks, no model numbers, no paths
      const md = r.markdown;
      for (const q of plan.questions) {
        expect(md).toContain(`## ${q.id}. ${q.question}`);
        expect(q.whom.length).toBeGreaterThan(3);
        expect(q.asked).toBeGreaterThan(0);
      }
      expect((md.match(/^- Кого спросить: /gm) ?? []).length).toBe(plan.questions.length);
      expect((md.match(/^- Форма ответа: /gm) ?? []).length).toBe(plan.questions.length);
      expect(fieldDocLeaks(md, net)).toEqual([]);
      expect(modelNumbersIn(md, plan)).toEqual([]);
      for (const q of plan.questions) for (const p of q.paths) expect(md.includes(p), p).toBe(false);
      expect(md).not.toMatch(/модел|формул|ценност|симуляц|VOI|EVPI|±|=|λ|σ|cv\b/i);
      for (const st of net.stations) if (st.label !== undefined && st.label.trim() !== st.id) expect(new RegExp(`(?<![\\w-])${st.id}(?![\\w-])`).test(md), st.id).toBe(false);
      // form: rows = Σ min(observations, limit), form and question number in each; parses back
      const f = parseFieldForm(r.form);
      expect('rows' in f).toBe(true);
      const rows = (f as { rows: FieldRow[] }).rows;
      expect(rows.length).toBe(plan.questions.reduce((a, q) => a + Math.min(q.asked, FIELD_PREFILL_MAX), 0));
      expect(rows.every((x) => x.blank === plan.blank && plan.questions.some((q) => q.id === x.question))).toBe(true);
      // deterministic: the second time is bit-for-bit identical
      const again = await opsFieldQuestions(inputs, qargs(c.file));
      expect(JSON.stringify(again.result)).toBe(JSON.stringify(r));
    }, 600_000);
  }

  it('sales-team case (файл 0.x без единицы времени): время и поток не спрашиваются — сказано, а не молча', async () => {
    const inp = rd('sales-team/net.json');
    const doc = await opsFieldQuestions([inp], qargs(inp.file));
    expect(doc.status).toBe('ok');
    const plan = doc.result!.plan;
    expect(plan.questions.every((q) => q.kind !== 'duration' && q.kind !== 'flow')).toBe(true);
    expect(plan.notAsked.some((n) => /единица времени модели не задана/.test(n.why))).toBe(true);
    expect(doc.warnings.some((w) => w.code === 'E_FIELD_UNIT')).toBe(true);
    expect(fieldDocLeaks(doc.result!.markdown, netOf(inp.text))).toEqual([]);
  }, 600_000);
});

describe('U3-П6: план из настоящего отчёта voi — ветки', () => {
  const inp = rd('autoservice/model.json');
  const net = netOf(inp.text);
  let voi: VoiReport;
  const getVoi = async (): Promise<VoiReport> => { voi ??= (await opsReadinessVoi([inp], { net: inp.file, out: '-', ...W } as never)).result!.voi; return voi; };

  it('стоп «дальше мерить не окупается» → ни одного вопроса «в первую очередь»; без стопа меняющие выбор — первыми', async () => {
    const v = await getVoi();
    const it0 = v.items.find((i) => /\.serviceMean$/.test(i.path))!;
    const sw = { ...it0, switchShare: 0.4, evppi: 3, sample: { n: 42, unit: 'x', conditions: [] } };
    const live: VoiReport = { ...v, stop: { stop: false, why: '' }, items: [sw, ...v.items.filter((i) => i !== it0).map((i) => ({ ...i, switchShare: 0, evppi: 0 }))] };
    const p = fieldPlan(net, live, { hoursPerUnit: 1 });
    expect(p.questions[0]!.paths).toContain(it0.path);
    expect(p.questions[0]!.priority).toBe(1);
    expect(p.questions[0]!.asked).toBe(42);
    expect(p.questions[0]!.askedFrom).toBe('decision');
    expect(p.questions.slice(1).every((q) => q.priority === 2)).toBe(true);
    const stopped = fieldPlan(net, { ...live, stop: { stop: true, why: 'x' } }, { hoursPerUnit: 1 });
    expect(stopped.questions.every((q) => q.priority === 2)).toBe(true);
    expect(fieldMarkdown(stopped)).not.toContain('в первую очередь');
    // grid limit (excluded kind limit) — after choice-changing ones, before those "moving only the total"
    const lim = v.items.find((i) => i.path !== it0.path && /\.serviceMean$/.test(i.path))!;
    const withLimit: VoiReport = { ...live, items: live.items.filter((i) => i.path !== lim.path), excluded: [...v.excluded, { path: lim.path, kind: 'limit', why: 'лимит' }] };
    const pl = fieldPlan(net, withLimit, { hoursPerUnit: 1 });
    expect(pl.questions[1]!.paths).toContain(lim.path);
    expect(pl.questions[1]!.priority).toBe(1);
  }, 600_000);

  it('пробелы черновика (gaps.json ops draft, формат U3-П5) — хвостом после ценности: не хватает → раньше; метрики сверки и вопросы выгрузки — «не спрошено»', async () => {
    const v = await getVoi();
    const sid = net.stations[0]!.id;
    // format — DraftGaps (ops-draft.ts): kind, nodes[].unknowns[{path, kind, …}]
    const gapsFile = { kind: 'ops-architect/draft-gaps', version: 1, model: 'm.json', journal: 'j.csv', nodes: [
      { node: sid, kind: 'step', unknowns: [
        { path: `${sid}.wq`, what: 'сколько ждут', why: 'не сошлось', kind: 'mismatch', source: 'backtest' },
        { path: `${sid}.servers`, what: 'сколько людей', why: 'нет', kind: 'missing', source: 'readiness', core: true },
      ] },
      { node: '*', kind: 'model', unknowns: [{ path: '*', what: 'как читать выгрузку', why: 'дата?', kind: 'question', source: 'import' }] },
    ] };
    const doc = await opsFieldQuestions([inp], { nets: [inp.file], out: '-', max: 99 }, JSON.stringify({ meta: { tool: 'ops readiness' }, status: 'ok', result: { voi: v } }), JSON.stringify(gapsFile));
    expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
    const plan = doc.result!.plan;
    const cnt = plan.questions.find((q) => q.kind === 'count')!;
    expect(cnt.paths).toEqual([`${sid}.servers`]);
    expect(plan.questions.indexOf(cnt)).toBeGreaterThanOrEqual(plan.questions.filter((q) => q.priority === 1 && q.kind !== 'count').length);
    expect(plan.notAsked.find((n) => n.path === `${sid}.wq`)!.why).toMatch(/метрика сверки/);
    expect(plan.notAsked.find((n) => n.path === '*')!.why).toMatch(/выгрузки/);
    expect(fieldDocLeaks(doc.result!.markdown, net)).toEqual([]);
    const bad = await opsFieldQuestions([inp], { nets: [inp.file], out: '-' }, JSON.stringify({ meta: { tool: 'ops readiness' }, status: 'ok', result: { voi: v } }), '{"kind":"x"}');
    expect(bad.status).toBe('error');
  }, 600_000);

  it('лимит вопросов — остальное в «не спрошено» с причиной; имя человека в подписи шага — вопрос не печатается', async () => {
    const v = await getVoi();
    const p = fieldPlan(net, v, { hoursPerUnit: 1, max: 1 });
    expect(p.questions.length).toBe(1);
    expect(p.notAsked.some((n) => /лимит вопросов \(1\)/.test(n.why))).toBe(true);
    // a named person is in the pool, and the name is in the label of the step the question is about;
    // a step label is a business name (its words are not a person name, as on the owner page); a delay-stage label is
    // not: the filter catches the person name in it and the question does not reach the document
    const all = fieldPlan(net, v, { hoursPerUnit: 1, max: 99 });
    const tq = all.questions.find((q) => q.node.kind === 'transit')!;
    expect(tq).toBeDefined();
    const tid = tq.node.id;
    const named: SandboxNet = {
      ...net,
      transits: net.transits!.map((t) => (t.id === tid ? { ...t, label: `${t.label ?? t.id}, звонит Иван Петров` } : t)),
      resources: [...(net.resources ?? []), { id: 'ivan', label: 'Иван Петров', skills: {} }],
    };
    const pn = fieldPlan(named, v, { hoursPerUnit: 1, max: 99 });
    expect(pn.questions.some((q) => q.node.id === tid)).toBe(false);
    expect(pn.notAsked.some((n) => tq.paths.includes(n.path) && /имя человека/.test(n.why))).toBe(true);
    expect(fieldDocLeaks(fieldMarkdown(pn), named)).toEqual([]);
    expect(fieldDocLeaks(fieldMarkdown(fieldPlan(named, v, { hoursPerUnit: 1, max: 99 })), named)).toEqual([]);
  }, 600_000);
});

describe('U3-П6: ops field-answers — ответы обратно в модель', () => {
  const inp = rd('clinic/model.json');
  let plan: FieldPlan; let questionsText: string;
  const prep = async (): Promise<void> => {
    if (plan !== undefined) return;
    const d = await opsFieldQuestions([inp], qargs(inp.file));
    plan = d.result!.plan; questionsText = JSON.stringify(d);
  };

  it('полный бланк: каждое число — новое значение, интервал, метка «замер», источник «замер в поле, дата, N»; diff; повтор — идемпотентен', async () => {
    await prep();
    const rows = fill(plan);
    const { doc, netText } = opsFieldAnswers(inp.text, questionsText, toCsv(rows), { modelFile: inp.file });
    expect(doc.status).toBe('ok');
    expect(check(doc), JSON.stringify(check.errors)).toBe(true);
    const r = doc.result!.import;
    expect(r.rejectedRows).toEqual([]);
    expect(r.short).toEqual([]);
    const net1 = netOf(netText!);
    for (const q of plan.questions) {
      const a = r.applied.find((x) => x.question === q.id);
      expect(a, `${q.id} ${q.kind} ${JSON.stringify(r.notImported)}`).toBeDefined();
      expect(a!.full).toBe(true);
      for (const [p, v] of Object.entries(a!.values)) {
        expect(v.lo).toBeLessThanOrEqual(v.value);
        expect(v.hi).toBeGreaterThanOrEqual(v.value);
        expect(paramValue(net1, p)).toBeCloseTo(v.value, 9);
        const m = net1.params![p]!;
        expect(m.tag).toBe('measured');
        expect(m.lo).toBe(v.lo); expect(m.hi).toBe(v.hi);
        const src = m.sources!.filter((s) => s.note?.includes(`бланк ${plan.blank}, ${q.id}`));
        expect(src.length).toBe(1);
        expect(src[0]!.kind).toBe('observation');
        expect(src[0]!.note).toMatch(new RegExp(`^замер в поле: ${a!.n} набл\\. `));
        expect(src[0]!.date).toMatch(/^2026-11-0\d$/);
      }
      // time: mean of answers (in the answer unit) × k
      if (q.kind === 'duration' || q.kind === 'flow') {
        const xs = rows.filter((x) => x.question === q.id).map((x) => Number(x.value.replace(',', '.')));
        expect(a!.values[q.paths[0]!]!.value).toBeCloseTo(meanCi(xs).mean * q.k!, 4);
      }
    }
    expect(r.diff.length).toBeGreaterThan(0);
    for (const d of r.diff) expect(d.after.tag).toBe('measured');
    // re-importing the same form into the model with answers changes nothing, the model text is bit-for-bit the same
    const again = opsFieldAnswers(netText!, questionsText, toCsv(rows), { modelFile: inp.file });
    expect(again.doc.result!.import.diff.filter((d) => JSON.stringify(d.before) !== JSON.stringify(d.after))).toEqual([]);
    expect(again.doc.result!.import.diff).toEqual([]);
    expect(again.netText).toBe(netText);
    // numbers that were not asked about stay as they were
    const net0 = netOf(inp.text);
    const asked = new Set(plan.questions.flatMap((q) => q.paths));
    for (const p of Object.keys(net0.params ?? {})) if (!asked.has(p)) expect(net1.params?.[p]).toEqual(net0.params![p]);
  }, 600_000);

  it('непонятые строки и неполные ответы — отдельными списками с причиной, не молча', async () => {
    await prep();
    const q0 = plan.questions[0]!;
    const q1 = plan.questions[1]!;
    const base = fill(plan, { only: [q0.id] });
    const bad: FieldRow[] = [
      { line: 900, blank: plan.blank, question: q0.id, n: '901', value: 'много', unit: q0.unit, date: '', note: '' },
      { line: 901, blank: plan.blank, question: q0.id, n: '902', value: '5', unit: 'попугаи', date: '', note: '' },
      { line: 902, blank: 'deadbeef', question: q0.id, n: '903', value: '5', unit: q0.unit, date: '', note: '' },
      { line: 903, blank: plan.blank, question: 'Q99', n: '1', value: '5', unit: '', date: '', note: '' },
      { line: 904, blank: plan.blank, question: q0.id, n: '904', value: '', unit: q0.unit, date: '', note: 'врач ушёл на обед, не засекли' },
      { line: 905, blank: plan.blank, question: q0.id, n: '1', value: base[0]!.value, unit: q0.unit, date: '', note: '' },
      { line: 906, blank: plan.blank, question: q0.id, n: '905', value: base[0]!.value, unit: q0.unit, date: '31.02.2026', note: '' },
      { line: 907, blank: plan.blank, question: q0.id, n: '', value: '', unit: q0.unit, date: '', note: '' },
    ];
    // the second question has one observation (below the minimum)
    const one = fill(plan, { only: [q1.id], take: () => 1 });
    const all = [...base, ...bad, ...one];
    const { doc } = opsFieldAnswers(inp.text, questionsText, toCsv(all), { modelFile: inp.file });
    const r = doc.result!.import;
    // row number in the form: header is 1, rows follow in order
    const why = (line: number): string => r.rejectedRows.find((x) => x.line === all.findIndex((y) => y.line === line) + 2)?.why ?? '';
    expect(why(900)).toMatch(/«много» — нуж(но|ен)/);
    expect(why(901)).toMatch(/единица изменена/);
    expect(why(902)).toMatch(/не этого набора/);
    expect(why(903)).toMatch(/вопроса «Q99» в наборе нет/);
    expect(why(904)).toMatch(/только заметка: «врач ушёл на обед/);
    expect(why(905)).toMatch(/повторена/);
    expect(why(906)).toMatch(/дата «31\.02\.2026» не разобрана/);
    expect(r.rejectedRows.some((x) => x.line === all.findIndex((y) => y.line === 907) + 2)).toBe(false); // an empty template row is not an answer
    expect(r.applied.map((a) => a.question)).toEqual([q0.id]);
    expect(r.notImported.find((x) => x.question === q1.id)!.why).toMatch(/наблюдений 1 — меньше 2/);
    for (const q of plan.questions.slice(2)) expect(r.notImported.find((x) => x.question === q.id)!.why).toMatch(/ответа нет/);
    expect(doc.warnings.filter((w) => w.code === 'E_FIELD_ROW').length).toBe(r.rejectedRows.length);
  }, 600_000);

  it('набрано меньше, чем просили: число и вилка обновлены, метка «замер» НЕ поставлена (ценность информации его ещё видит)', async () => {
    await prep();
    const q = plan.questions.find((x) => x.asked >= 4)!;
    const rows = fill(plan, { only: [q.id], take: (x) => Math.floor(x.asked / 2) });
    const { doc, netText } = opsFieldAnswers(inp.text, questionsText, toCsv(rows), { modelFile: inp.file });
    const r = doc.result!.import;
    expect(r.short).toEqual([{ question: q.id, got: Math.floor(q.asked / 2), asked: q.asked }]);
    const net1 = netOf(netText!);
    for (const p of r.applied[0]!.paths) {
      expect(net1.params![p]!.tag).not.toBe('measured');
      expect(net1.params![p]!.lo).toBeDefined();
      expect(net1.params![p]!.sources!.some((s) => s.note!.includes(` из ${q.asked} (бланк`))).toBe(true);
    }
    expect(doc.warnings.some((w) => w.code === 'E_FIELD_SHORT')).toBe(true);
  }, 600_000);

  it('JSON-бланк — то же, что CSV', async () => {
    await prep();
    const rows = fill(plan);
    const json = JSON.stringify({ kind: 'ops-field-form', blank: plan.blank, rows: rows.map((x) => ({ вопрос: x.question, '№': Number(x.n), значение: x.value, единица: x.unit, дата: x.date, заметка: '' })) });
    const a = opsFieldAnswers(inp.text, questionsText, toCsv(rows), { modelFile: inp.file });
    const b = opsFieldAnswers(inp.text, questionsText, json, { modelFile: inp.file });
    expect(b.netText).toBe(a.netText);
    expect(JSON.stringify(b.doc.result!.import.diff)).toBe(JSON.stringify(a.doc.result!.import.diff));
  }, 600_000);
});

describe('U3-П6: ревью — единицы, устаревший план, чужой бланк, замер не понижается', () => {
  const inp = rd('clinic/model.json');
  let plan: FieldPlan; let questionsText: string;
  const prep = async (): Promise<void> => {
    if (plan !== undefined) return;
    const d = await opsFieldQuestions([inp], qargs(inp.file));
    plan = d.result!.plan; questionsText = JSON.stringify(d);
  };
  const rowsOf = (q: FieldQuestion, vals: string[], blank = plan.blank): FieldRow[] =>
    vals.map((value, i) => ({ line: i + 2, blank, question: q.id, n: String(i + 1), value, unit: q.unit, date: '05.11.2026', note: '' }));

  it('перевод единиц — независимым счётом: 30 мин → 0,5 ч модели; 3 ч → 3; поток 100 в день → λ × 100 / (λ̄·24)', async () => {
    await prep();
    const net0 = netOf(inp.text);
    expect(plan.hoursPerUnit).toBe(1); // clinic: timeUnit hour
    const qm = plan.questions.find((q) => q.kind === 'duration' && q.unit === 'мин')!;
    const qh = plan.questions.find((q) => q.kind === 'duration' && q.unit === 'ч')!;
    const qf = plan.questions.find((q) => q.kind === 'flow')!;
    const alt = (a: string, b: string, n: number): string[] => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? a : b));
    const rows = [...rowsOf(qm, alt('20', '40', qm.asked)), ...rowsOf(qh, alt('2', '4', qh.asked)), ...rowsOf(qf, Array.from({ length: qf.asked }, () => '100'))]
      .map((r, i) => ({ ...r, line: i + 2 }));
    const { doc, netText } = opsFieldAnswers(inp.text, questionsText, toCsv(rows), { modelFile: inp.file });
    expect(doc.status).toBe('ok');
    const net1 = netOf(netText!);
    expect(paramValue(net1, qm.paths.find((p) => p.endsWith('.serviceMean'))!)).toBeCloseTo(0.5, 9);
    expect(paramValue(net1, qh.paths.find((p) => p.endsWith('.meanTime'))!)).toBeCloseTo(3, 9);
    // expected per day by the model — mean of the arrival profile × 24 h (the clinic profile is hourly, the unit is an hour);
    // independent of the code: area of the step profile from the case file over a day (the last step runs to 24 h)
    const steps = (JSON.parse(inp.text) as { source?: { profile?: { steps: Array<{ until: number; rate: number }> } }; model?: { source?: { profile?: { steps: Array<{ until: number; rate: number }> } } } });
    const st = (steps.model?.source ?? steps.source)!.profile!.steps;
    expect(st.at(-1)!.until).toBe(24);
    let prev = 0; let perDay = 0;
    for (const x of st) { perDay += x.rate * (x.until - prev); prev = x.until; }
    expect(net1.source.lambda / net0.source.lambda).toBeCloseTo(100 / perDay, 4);
  }, 600_000);

  it('единица времени модели сменилась после вопросов — время и поток не переносятся, с причиной', async () => {
    await prep();
    const d = JSON.parse(questionsText) as { result: { plan: FieldPlan } };
    d.result.plan.hoursPerUnit = 1 / 60;
    const q = plan.questions.find((x) => x.kind === 'duration')!;
    const qr = plan.questions.find((x) => x.kind === 'route')!;
    const rows = [...fill(plan, { only: [q.id, qr.id] })];
    const { doc } = opsFieldAnswers(inp.text, JSON.stringify(d), toCsv(rows), { modelFile: inp.file });
    const r = doc.result!.import;
    expect(r.notImported.find((x) => x.question === q.id)!.why).toMatch(/единица времени модели изменилась/);
    expect(r.applied.map((a) => a.question)).toEqual([qr.id]); // shares do not depend on the unit
  }, 600_000);

  it('полностью чужой бланк — отказ, модель не записывается', async () => {
    await prep();
    const rows = fill(plan).map((r) => ({ ...r, blank: 'deadbeef' }));
    const { doc, netText } = opsFieldAnswers(inp.text, questionsText, toCsv(rows), { modelFile: inp.file });
    expect(doc.status).toBe('refused');
    expect(doc.errors[0]!.code).toBe('E_FIELD_NOTHING');
    expect(netText).toBeUndefined();
    expect(check(doc), JSON.stringify(check.errors)).toBe(true);
  }, 600_000);

  it('число уже «замер» другим бланком — неполный новый замер его не понижает и не перезаписывает', async () => {
    await prep();
    const first = opsFieldAnswers(inp.text, questionsText, toCsv(fill(plan)), { modelFile: inp.file });
    const net1 = netOf(first.netText!);
    const q = plan.questions.find((x) => x.kind === 'duration' && x.asked >= 4)!;
    const main = q.paths.find((p) => /\.(serviceMean|meanTime)$/.test(p))!;
    expect(net1.params![main]!.tag).toBe('measured');
    const d = JSON.parse(questionsText) as { result: { plan: FieldPlan } };
    d.result.plan.blank = 'other123';
    const half = fill(d.result.plan, { only: [q.id], take: (x) => Math.floor(x.asked / 2), scale: 2 });
    const second = opsFieldAnswers(first.netText!, JSON.stringify(d), toCsv(half), { modelFile: inp.file });
    expect(second.doc.status).toBe('refused'); // nothing transferred
    expect(second.netText).toBeUndefined();
    expect(second.doc.warnings.some((w) => w.code === 'E_FIELD_NOT_IMPORTED' && w.text.startsWith(q.id) && /уже замерено другим источником/.test(w.text))).toBe(true);
  }, 600_000);

  it('ветки порядка и объёма на краях отчёта voi: ценность > 0 без смены выбора — в первую очередь; разброс «если будет время» не раздувает объём числа выбора', () => {
    // an edge the real voi does not produce reliably on the cases (evppi > 0 with switch share 0) — a report of the same shape built by hand
    const net0 = netOf(inp.text);
    const a = 'THER'; const b = 'CARD';
    expect(net0.stations.some((s) => s.id === a) && net0.stations.some((s) => s.id === b)).toBe(true);
    const rep = (items: Array<{ path: string; evppi: number; switchShare: number; n: number | null }>): VoiReport => ({
      items: items.map((i) => ({ path: i.path, evppi: i.evppi, switchShare: i.switchShare, sample: { n: i.n } })), excluded: [], stop: { stop: false, why: '' },
      decision: null, metricLabel: 'x',
    } as unknown as VoiReport);
    const o = voiOrder(rep([{ path: `${a}.serviceMean`, evppi: 0.1, switchShare: 0, n: null }, { path: `${b}.serviceMean`, evppi: 0, switchShare: 0, n: null }]));
    expect(o.map((x) => x.priority)).toEqual([1, 2]);
    // the choice switches only at a probe inside the range (--voi-interior) — VOI says measure first → priority 1
    const ri = rep([{ path: `${b}.serviceMean`, evppi: 0, switchShare: 0, n: null }, { path: `${a}.serviceMean`, evppi: 0, switchShare: 0, n: null }]);
    (ri.items[1] as { interiorSwitch?: unknown }).interiorSwitch = { value: 0.3, recommended: 'v1' };
    expect(voiOrder(ri).map((x) => [x.path, x.priority])).toEqual([[`${a}.serviceMean`, 1], [`${b}.serviceMean`, 2]]);
    const p = fieldPlan(net0, rep([{ path: `${a}.serviceMean`, evppi: 1, switchShare: 0.5, n: 4 }, { path: `${a}.serviceCv`, evppi: 0, switchShare: 0, n: null }]), { hoursPerUnit: 1 });
    expect(p.questions.length).toBe(1);
    expect(p.questions[0]!.asked).toBe(4);
    expect(p.questions[0]!.priority).toBe(1);
    // draft gaps: "missing" comes before the rest, order within a kind follows the file
    const dg = draftGapPaths({ kind: 'ops-architect/draft-gaps', nodes: [{ node: a, kind: 'step', unknowns: [
      { path: `${a}.service`, kind: 'assumed' }, { path: `${b}.servers`, kind: 'missing' }, { path: `${a}.servers`, kind: 'missing' },
    ] }] });
    expect('error' in dg).toBe(false);
    expect((dg as { gaps: Array<{ path: string }> }).gaps.map((g) => g.path)).toEqual([`${b}.servers`, `${a}.servers`, `${a}.serviceMean`]);
  });

  it('разброс — только при ≥ 100 наблюдениях, cv = ст. откл. ÷ среднее (независимый счёт)', async () => {
    await prep();
    const qm = plan.questions.find((q) => q.kind === 'duration' && q.unit === 'мин' && q.paths.some((p) => p.endsWith('.serviceCv')))!;
    const xs = Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? 20 : 40));
    const { doc, netText } = opsFieldAnswers(inp.text, questionsText, toCsv(rowsOf(qm, xs.map(String))), { modelFile: inp.file });
    expect(doc.status).toBe('ok');
    const mean = 30;
    const sd = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (xs.length - 1));
    expect(paramValue(netOf(netText!), qm.paths.find((p) => p.endsWith('.serviceCv'))!)).toBeCloseTo(sd / mean, 5);
  }, 600_000);

  it('у типа обращений свой профиль или своё время на шаге входа — поток, доли типов и время шага входа не спрашиваются, с причиной', async () => {
    const net0 = netOf(inp.text);
    const cls = net0.source.classes!;
    const withProfile: SandboxNet = { ...net0, source: { ...net0.source, classes: cls.map((c, i) => (i === 0 ? { ...c, profile: net0.source.profile! } : c)) } };
    const withOwn: SandboxNet = { ...net0, source: { ...net0.source, classes: cls.map((c, i) => (i === 0 ? { ...c, serviceMean: 0.2 } : c)) } };
    const entry = net0.source.route;
    const items = (paths: string[]): VoiReport => ({
      items: paths.map((path) => ({ path, evppi: 1, switchShare: 0.5, sample: { n: 10 } })), excluded: [], stop: { stop: false, why: '' },
      decision: null, metricLabel: 'x',
    } as unknown as VoiReport);
    const regPath = `${net0.stations[0]!.id}.serviceMean`;
    const pp = fieldPlan(withProfile, items(['source.lambda', `class.${cls[0]!.id}.share`]), { hoursPerUnit: 1 });
    expect(pp.questions).toEqual([]);
    expect(pp.notAsked.filter((n) => /свой профиль прихода/.test(n.why)).length).toBe(2);
    const po = fieldPlan(withOwn, items([regPath]), { hoursPerUnit: 1 });
    expect(entry === undefined || entry === net0.stations[0]!.id).toBe(true);
    expect(po.questions).toEqual([]);
    expect(po.notAsked[0]!.why).toMatch(/своё время на этом шаге/);
  }, 600_000);
});

describe('U3-П6: доли и присутствие — интервалы и отказы', () => {
  it('Уилсон и t-интервал — как в учебнике; дата — строго', () => {
    const w = wilson95(5, 10);
    expect(w.lo).toBeCloseTo(0.2366, 3); expect(w.hi).toBeCloseTo(0.7634, 3);
    const c = meanCi([10, 12, 14]);
    expect(c.mean).toBe(12); expect(c.hi - c.mean).toBeCloseTo(4.303 * 2 / Math.sqrt(3), 3);
    expect(fieldDate('01.11.2026')).toBe('2026-11-01');
    expect(fieldDate('2026-02-29')).toBeNull();
    expect(fieldDate('1.1.2026')).toBe('2026-01-01');
  });

  it('склад: доли выходов шага — сумма 1, вилка Уилсона у каждой; тип обращения, не встреченный ни разу, — отказ', async () => {
    const inp = rd('warehouse-delivery/net.json');
    const net = netOf(inp.text);
    const st = net.stations.find((s) => s.out.length >= 2 && s.out.every((e) => e.to === 'SINK' || net.stations.some((x) => x.id === e.to)) && s.out.every((e) => e.probByClass === undefined && e.probByTag === undefined && e.when === undefined && e.classes === undefined))!;
    expect(st).toBeDefined();
    const v = (await opsReadinessVoi([inp], { net: inp.file, out: '-', ...W } as never)).result!.voi;
    const path = `${st.id}.to.${st.out[0]!.to}`;
    const item = { ...v.items[0]!, path, value: st.out[0]!.prob, switchShare: 0.5, evppi: 1, sample: { n: 40, unit: 'x', conditions: [] } };
    const plan = fieldPlan(net, { ...v, stop: { stop: false, why: '' }, items: [item] }, { hoursPerUnit: 1 });
    const q = plan.questions[0]!;
    expect(q.kind).toBe('route');
    expect(q.paths.length).toBe(st.out.length);
    expect(q.asked).toBe(40);
    const r = applyFieldAnswers(net, plan, fill(plan));
    const after = r.net.stations.find((s) => s.id === st.id)!.out;
    expect(after.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 5);
    for (const p of q.paths) {
      const m = r.net.params![p]!;
      expect(m.tag).toBe('measured');
      expect(m.lo!).toBeLessThan(m.hi!);
    }
  }, 600_000);
});

describe('U3-П6: CLI целиком — readiness --voi → field-questions → field-answers', () => {
  it('файлы, конверты по схеме, модель с ответами читается и проходит проверку', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'u3p6-'));
    const model = join(CASES, 'autoservice/model.json');
    const run = async (argv: string[]): Promise<{ code: number; out: string; err: string[] }> => { let out = ''; const err: string[] = []; const code = await opsMain(argv, (s) => { err.push(s); }, (s) => { out += s; }); return { code, out, err }; };
    const voi = join(dir, 'voi.json');
    expect((await run(['readiness', model, '--voi', '--R', '2', '--seed', '1', '--warmup', '100', '--horizon', '600', '--out', voi])).code).toBe(0);
    const q = join(dir, 'q.json'); const md = join(dir, 'задание.md'); const form = join(dir, 'бланк.csv');
    const a = await run(['field-questions', model, '--voi', voi, '--md', md, '--form', form, '--out', q]);
    expect(a.code, a.err.join('\n')).toBe(0);
    const qd = JSON.parse(readFileSync(q, 'utf8'));
    expect(check(qd), JSON.stringify(check.errors)).toBe(true);
    expect(qd.result.voiFrom).toBe('file');
    expect(readFileSync(md, 'utf8')).toBe(qd.result.markdown);
    // the performer filled in the form (the one that was issued)
    const plan: FieldPlan = qd.result.plan;
    writeFileSync(join(dir, 'ответы.csv'), toCsv(fill(plan)), 'utf8');
    const outNet = join(dir, 'model-field.json');
    const b = await run(['field-answers', model, '--questions', q, '--answers', join(dir, 'ответы.csv'), '--net-out', outNet, '--out', join(dir, 'a.json')]);
    expect(b.code, b.err.join('\n')).toBe(0);
    const ad = JSON.parse(readFileSync(join(dir, 'a.json'), 'utf8'));
    expect(check(ad), JSON.stringify(check.errors)).toBe(true);
    expect(existsSync(outNet)).toBe(true);
    const v = await run(['validate', outNet]);
    expect(JSON.parse(v.out).status).toBe('ok');
    // after the measurements these numbers are no longer "unmeasured": a repeated value-of-information run skips them
    const voi2 = await opsReadinessVoi([{ text: readFileSync(outNet, 'utf8'), file: outNet }], { net: outNet, out: '-', ...W } as never);
    const measured = new Set(ad.result.import.applied.filter((x: { full: boolean }) => x.full).flatMap((x: { paths: string[] }) => x.paths));
    for (const it of voi2.result!.voi.items) expect(measured.has(it.path), it.path).toBe(false);
    // the input is not overwritten
    expect(parseFieldAArgs(['field-answers', model, '--questions', q, '--answers', form, '--net-out', model])).toMatchObject({ ok: false });
    expect(parseFieldQArgs(['field-questions', model, '--voi', voi, '--R', '3'])).toMatchObject({ ok: false });
    // a voi envelope from another model is refused
    const other = await run(['field-questions', join(CASES, 'clinic/model.json'), '--voi', voi]);
    expect(JSON.parse(other.out).status).toBe('refused');
  }, 600_000);
});
