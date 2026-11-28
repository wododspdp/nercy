/**
 * `ops report --levers` — the "what to change — model levers" report section: the same card and the same numbers as
 * `ops optimize` with the same flags (seed, R, window). Without the flag the report is bit-for-bit unchanged.
 * The input is the real commands (`opsReport`, `opsOptimizeRun`, `opsMain`); the model is the warehouse template with levers.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsReport } from './ops-more.js';
import { opsMain, opsOptimizeRun, parseOpsArgs, type OpsRunArgs } from './ops-run.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { sectionMarkdown } from '../logic/report-sections.js';

const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'n.json', out: '-', full: false, seed: 1, replications: 2, warmup: 0, horizon: 400 };
const TITLE = 'Что изменить — рычаги модели';
/** a warehouse with a named person and two levers; a lever label contains the name (anonymisation) */
const warehouse = (): SandboxNet => {
  const tpl = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-warehouse')!.make();
  const resources = tpl.resources!.map((r, i) => (i === 0 ? { ...r, id: 'anna', label: 'Анна Смирнова' } : r));
  const s0 = tpl.stations[0]!.id;
  return {
    ...tpl, resources,
    costs: { ...(tpl.costs ?? {}), currency: '₾' },
    levers: [
      { id: 'плюс', label: 'Анна Смирнова на первом шаге', cost: 300, ops: [{ hire: { id: 'anna2', like: 'anna' } }] },
      // not `set ${s0}.servers`: for a pool step that field does not change physics (the run is bit-for-bit the same) and such a lever is rejected; a second person is a hire
      { id: 'быстрее', label: 'Анна Смирнова быстрее', cost: 50, ops: [{ scale: `${s0}.serviceMean`, by: 0.8 }] },
    ],
  };
};

describe('Б-395: ops report --levers', () => {
  it('раздел = карточка ops optimize с теми же флагами; перед «Откуда числа»; без флага — отчёт прежний', async () => {
    const net = warehouse();
    const text = exportSandbox(net);
    const plain = (await opsReport(text, 'n.json', { ...RUN, names: true })).result!;
    const lev = (await opsReport(text, 'n.json', { ...RUN, names: true, reportLevers: true })).result!;
    const opt = await opsOptimizeRun(text, 'n.json', { ...RUN, names: true });
    const card = opt.card!;
    expect(card.verdict).toMatch(/^(Сделать|Не существенно|Менять нечего)/);
    // without the flag — neither the section nor the card
    expect(plain.sections.map((s) => s.title)).not.toContain(TITLE);
    expect(plain.leverCard).toBeUndefined();
    expect(plain.markdown).not.toContain(TITLE);
    // with the flag — the same card, word for word
    expect(lev.leverCard).toEqual(card);
    const i = lev.sections.findIndex((s) => s.title === TITLE);
    expect(lev.sections[i]!.lines).toEqual([card.verdict, ...card.lines]);
    expect(lev.sections[i + 1]!.title).toBe('Откуда числа (метки)');
    // the rest is the same: without the lever section the report equals the report without the flag (sections and Markdown)
    expect(lev.sections.filter((s) => s.title !== TITLE)).toEqual(plain.sections);
    const md = lev.markdown.split('\n');
    const from = md.indexOf(`## ${TITLE}`);
    const to = md.indexOf('## Откуда числа (метки)');
    expect(from).toBeGreaterThan(0);
    expect(md.slice(from, to)).toEqual(sectionMarkdown({ title: TITLE, lines: [card.verdict, ...card.lines] }, false));
    expect(md.slice(from + 2, to - 1).every((l) => l.startsWith('- '))).toBe(true);
    expect([...md.slice(0, from), ...md.slice(to)].join('\n')).toBe(plain.markdown);
    expect(lev.robustness).toEqual(plain.robustness);
  }, 240_000);

  it('обезличенный отчёт: имя человека в подписи рычага заменено и в разделе, и в карточке', async () => {
    const net = warehouse();
    const anon = (await opsReport(exportSandbox(net), 'n.json', { ...RUN, reportLevers: true })).result!;
    const sec = anon.sections.find((s) => s.title === TITLE)!;
    expect(JSON.stringify([sec, anon.leverCard, anon.markdown])).not.toMatch(/Анна|Смирнова/);
    expect(sec.lines.join('\n')).toMatch(/«Сотрудник 1 (на первом шаге|быстрее)»/);
    expect(JSON.stringify(anon.leverCard)).toMatch(/«Сотрудник 1 (на первом шаге|быстрее)»/);
  }, 240_000);

  it('рычагов нет — раздел «Нет данных» и предупреждение E_LEVERS; отчёт не падает', async () => {
    const { levers: _l, ...net } = warehouse();
    const doc = await opsReport(exportSandbox(net as SandboxNet), 'n.json', { ...RUN, reportLevers: true });
    expect(doc.status).toBe('ok');
    expect(doc.result!.sections.find((s) => s.title === TITLE)!.lines).toEqual(['Нет данных: рычагов в модели нет — задайте net.levers (правки с ценой в неделю); перебирать нечего']);
    expect(doc.result!.leverCard).toBeUndefined();
    expect(doc.warnings.filter((w) => w.code === 'E_LEVERS').map((w) => [w.path, w.text])).toEqual([['/model/levers', '--levers: рычагов в модели нет — задайте net.levers (правки с ценой в неделю); перебирать нечего']]);
  }, 120_000);

  it('флаг: только у report и без значения; через opsMain раздел доходит до файла', async () => {
    const p = parseOpsArgs(['report', 'n.json', '--levers']);
    expect(p.ok && p.args.reportLevers).toBe(true);
    const q = parseOpsArgs(['report', 'n.json']);
    expect(q.ok && q.args.reportLevers).toBeUndefined();
    expect(parseOpsArgs(['report', 'n.json', '--levers=1']).ok).toBe(false);
    expect(parseOpsArgs(['explain', 'n.json', '--levers']).ok).toBe(false);
    const dir = mkdtempSync(join(tmpdir(), 'b395-'));
    try {
      writeFileSync(join(dir, 'n.json'), exportSandbox(warehouse()));
      expect(await opsMain(['report', join(dir, 'n.json'), '--levers', '--R', '2', '--warmup', '0', '--horizon', '400', '--out', join(dir, 'r.json')], () => {})).toBe(0);
      const r = JSON.parse(readFileSync(join(dir, 'r.json'), 'utf-8'));
      expect(r.result.sections.map((s: { title: string }) => s.title)).toContain(TITLE);
      expect(r.result.leverCard.title).toBe(TITLE);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 240_000);
});
