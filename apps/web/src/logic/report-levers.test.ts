/**
 * The "What to change — model levers" section of the "Report" panel.
 *  • the section is built in one place (`reportLeversSection`) — checked against the section of the real `ops report --levers` (word for word);
 *  • the panel takes the card from the store (`buildLeverCard` — the same search as in the "Decision" tab), only a fresh one
 *    (same model and same run); the section goes before "Where the numbers come from"; "no names" works as in the other sections;
 *  • rendering: the button, its states, the section on the page and in Markdown.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { opsReport } from '../cli/ops-more.js';
import { opsOptimizeRun, type OpsRunArgs } from '../cli/ops-run.js';
import { BUSINESS_TEMPLATES } from './business-templates.js';
import { exportSandbox, type SandboxNet } from './sandbox.js';
import { onePagerMarkdown, onePagerSections } from './onepager.js';
import { onePagerFromRun } from './onepager-run.js';
import { reportLeversSection, REPORT_LEVERS_TITLE, REPORT_NO_LEVERS } from './report-levers.js';
import type { LeverCard } from './lever-card.js';
import { useSandboxStore } from '../sandbox-store.js';
import { OnePagerView, reportLeversState, reportPanelInput, type ReportLeversState } from '../components/SandboxPanel.js';

const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'n.json', out: '-', full: false, seed: 1, replications: 2, warmup: 0, horizon: 400 };
/** a warehouse with a named person and two levers (like the `ops-report-levers.test.ts` lock) */
const warehouse = (): SandboxNet => {
  const tpl = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-warehouse')!.make();
  const resources = tpl.resources!.map((r, i) => (i === 0 ? { ...r, id: 'anna', label: 'Анна Смирнова' } : r));
  const s0 = tpl.stations[0]!.id;
  return {
    ...tpl, resources,
    costs: { ...(tpl.costs ?? {}), currency: '₾' },
    levers: [
      { id: 'плюс', label: 'Анна Смирнова на первом шаге', cost: 300, ops: [{ hire: { id: 'anna2', like: 'anna' } }] },
      // not `set ${s0}.servers`: on a pool step that field does not change the physics (run bit-for-bit) and such a lever is rejected; the second person is a hire
      { id: 'быстрее', label: 'Анна Смирнова быстрее', cost: 50, ops: [{ scale: `${s0}.serviceMean`, by: 0.8 }] },
    ],
  };
};
const CARD: LeverCard = { title: REPORT_LEVERS_TITLE, verdict: 'Сделать: «Анна Смирнова быстрее» — 50 ₾/нед', lines: ['Цель — x', 'Метод: y'] };
const W = { seed: 1, replications: 2, warmup: 0, horizon: 400 };

describe('Б-395: сборка раздела — та же, что у `ops report --levers`', () => {
  it('с рычагами: раздел отчёта CLI == reportLeversSection(карточка того же перебора)', async () => {
    const net = warehouse();
    const text = exportSandbox(net);
    const rep = (await opsReport(text, 'n.json', { ...RUN, names: true, reportLevers: true })).result!;
    const opt = await opsOptimizeRun(text, 'n.json', { ...RUN, names: true });
    const mine = reportLeversSection(net, opt);
    expect(mine.card).toEqual(opt.card);
    expect(rep.sections.find((s) => s.title === REPORT_LEVERS_TITLE)).toEqual({ title: mine.title, lines: mine.lines });
  }, 240_000);

  it('без рычагов: «Нет данных» и предупреждение — те же слова и путь, что у CLI', async () => {
    const { levers: _l, ...net } = warehouse();
    const doc = await opsReport(exportSandbox(net as SandboxNet), 'n.json', { ...RUN, reportLevers: true });
    const mine = reportLeversSection(net as SandboxNet, null);
    expect(doc.result!.sections.find((s) => s.title === REPORT_LEVERS_TITLE)).toEqual({ title: mine.title, lines: mine.lines });
    expect(doc.warnings.filter((w) => w.code === 'E_LEVERS').map((w) => [w.path, w.text])).toEqual([[mine.refusal!.path, `--levers: ${mine.refusal!.text}`]]);
  }, 120_000);

  it('перебор отказан — «Нет данных: перебор рычагов отказан: …», без карточки', () => {
    const r = reportLeversSection(warehouse(), { error: 'прогон отклонён' });
    expect(r).toEqual({ title: REPORT_LEVERS_TITLE, lines: ['Нет данных: перебор рычагов отказан: прогон отклонён'], refusal: { text: 'перебор рычагов отказан: прогон отклонён' } });
    expect(reportLeversSection(warehouse(), { card: CARD }).lines).toEqual([CARD.verdict, ...CARD.lines]);
  });
});

describe('Б-395: панель «Отчёт» — карточка из стора, только свежая', () => {
  const net = warehouse();
  it('состояния: нет рычагов / не перебрано / идёт / свежая / устарела (модель, сид, повторы, окно)', () => {
    const { levers: _l, ...bare } = net;
    expect(reportLeversState(bare as SandboxNet, W, null, false)).toEqual({ state: 'no-levers', section: null });
    expect(reportLeversState(net, W, null, false)).toEqual({ state: 'none', section: null });
    expect(reportLeversState(net, W, { net, run: W, card: CARD }, true)).toEqual({ state: 'busy', section: null });
    expect(reportLeversState(net, W, { net, run: W, card: CARD }, false)).toEqual({ state: 'fresh', section: { title: REPORT_LEVERS_TITLE, lines: [CARD.verdict, ...CARD.lines] } });
    expect(reportLeversState(net, W, { net: { ...net }, run: W, card: CARD }, false).state).toBe('stale');
    for (const k of ['seed', 'replications', 'warmup', 'horizon'] as const) {
      expect(reportLeversState(net, W, { net, run: { ...W, [k]: W[k] + 1 }, card: CARD }, false).state).toBe('stale');
    }
  });

  beforeEach(() => {
    useSandboxStore.setState({ net, ...W, leverCard: null, decisionRunning: false, running: false, curveRunning: false });
  });

  it('настоящий перебор стора → раздел перед «Откуда числа»; с именами и «без имён»; в Markdown — тем же текстом', async () => {
    await useSandboxStore.getState().buildLeverCard();
    const lc = useSandboxStore.getState().leverCard!;
    expect(lc.card.verdict).toMatch(/^(Сделать|Не существенно|Менять нечего)/);
    // panel card (store) == the card of `ops optimize` / `ops report --levers` with the same seed, R and window
    expect(lc.card).toEqual((await opsOptimizeRun(exportSandbox(net), 'n.json', { ...RUN, names: true })).card);
    const st = reportLeversState(net, W, lc, false);
    expect(st.state).toBe('fresh');
    expect(st.section!.lines).toEqual([lc.card.verdict, ...lc.card.lines]);
    for (const anonymize of [false, true]) {
      const input0 = onePagerFromRun({ net, result: null, economics: useSandboxStore.getState().economics, decision: null, run: { ...W }, title: 'Отчёт по процессу', date: '—', anonymize });
      const input = reportPanelInput(input0, net, null, st.section);
      const secs = onePagerSections(input);
      const i = secs.findIndex((s) => s.title === REPORT_LEVERS_TITLE);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(secs[i + 1]!.title).toBe('Откуда числа (метки)');
      const body = secs[i]!.lines.join('\n');
      if (anonymize) {
        expect(body).not.toMatch(/Анна|Смирнова/);
        expect(onePagerMarkdown(input)).not.toMatch(/Анна|Смирнова/);
      } else {
        expect(secs[i]!.lines).toEqual(st.section!.lines);
      }
      expect(onePagerMarkdown(input)).toContain(`## ${REPORT_LEVERS_TITLE}`);
      // without the section — the same page as before (bit-for-bit)
      const plain = onePagerSections(reportPanelInput(input0, net, null));
      expect(secs.filter((s) => s.title !== REPORT_LEVERS_TITLE)).toEqual(plain);
    }
  }, 120_000);
});

describe('Б-395: рендер панели — кнопка и раздел', () => {
  const net = warehouse();
  const input0 = onePagerFromRun({ net, result: null, economics: useSandboxStore.getState().economics, decision: null, run: { ...W }, title: 'Отчёт по процессу', date: '—', anonymize: false });
  const page = (state: ReportLeversState, section: { title: string; lines: string[] } | null = null): string =>
    renderToStaticMarkup(React.createElement(OnePagerView, {
      input: reportPanelInput(input0, net, null, section), onToggle: () => {}, onPrint: () => {}, onMarkdown: () => {},
      levers: { state, onBuild: () => {} },
    }));
  const btn = (html: string): string => /<div class="row note"[^>]*data-report-levers="[^"]*"[^>]*>\s*<button[^>]*>[^<]*<\/button>/.exec(html)![0];
  it('не перебрано: кнопка активна, раздела нет', () => {
    const h = page('none');
    expect(btn(h)).toContain('⚖ Что изменить — рычаги модели');
    expect(btn(h)).not.toMatch(/disabled=""/);
    expect(h).not.toContain(`data-section="${REPORT_LEVERS_TITLE}"`);
  });
  it('нет рычагов / идёт перебор — кнопка выключена, сказано почему', () => {
    const n = page('no-levers');
    expect(btn(n)).toMatch(/disabled=""/);
    expect(n).toContain(`раздела не будет: ${REPORT_NO_LEVERS}`);
    const b = page('busy');
    expect(btn(b)).toMatch(/disabled=""/);
    expect(btn(b)).toContain('⏳ считаю…');
  });
  it('свежая карточка: раздел на странице строками карточки; устарела — предупреждение, раздела нет', () => {
    const h = page('fresh', { title: REPORT_LEVERS_TITLE, lines: [CARD.verdict, ...CARD.lines] });
    expect(h).toContain(`data-section="${REPORT_LEVERS_TITLE}"`);
    for (const l of [CARD.verdict, ...CARD.lines]) expect(h).toContain(l.replace(/«/g, '«'));
    expect(btn(h)).toContain('↻ Перебрать рычаги заново');
    const s = page('stale');
    expect(s).toContain('устарел, переберите заново');
    expect(s).not.toContain(`data-section="${REPORT_LEVERS_TITLE}"`);
  });
  it('без пропа `levers` (прежние вызовы) — кнопки нет', () => {
    const h = renderToStaticMarkup(React.createElement(OnePagerView, { input: input0, onToggle: () => {}, onPrint: () => {}, onMarkdown: () => {} }));
    expect(h).not.toContain('data-report-levers');
  });
});
