/**
 * Locks on the motivation UI and the report panel.
 *  • edits of departments/income/people are pure functions; the outcome is read by the same `motivationFromDepartments` as the CLI;
 *  • the editor shows the income fields of a role and a person, the source role, presence, the person's department;
 *  • the report panel shows the same sections as `ops report` (departments, motivation, "holds/measure", marks),
 *    a hypothesis is marked as a hypothesis.
 */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RENTAL_LIKE, RENTAL_LIKE_NO_INCOME } from '../logic/motivation-rental.fixture.js';
import { addDepartment, removeDepartment, setPersonDepartment, setPersonIncome, updateDepartment } from '../logic/motivation-edit.js';
import { hashableNet, exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { MotivationEditorView, type OrgActions } from './MotivationEditor.js';
import { OnePagerView, computeReportExtras, reportPanelInput } from './SandboxPanel.js';
import { onePagerFromRun } from '../logic/onepager-run.js';
import { onePagerSections } from '../logic/onepager.js';
import { useSandboxStore } from '../sandbox-store.js';
import { opsReport } from '../cli/ops-more.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { setMark } from '../logic/param-marks.js';

const W = { seed: 5, warmup: 100, horizon: 2000, replications: 2 };
const NOOP: OrgActions = { rename: () => {}, add: () => {}, remove: () => {}, updateRole: () => {}, setPersonDepartment: () => {}, setPersonIncome: () => {} };

describe('Б-205/Б-180: правка отделов и дохода', () => {
  it('RENTAL_LIKE собирается из «без дохода» правками конструктора — тот же файл модели', () => {
    let n: SandboxNet = RENTAL_LIKE_NO_INCOME;
    n = updateDepartment(n, 'branch', { income: { base: 1000, piece: [{ step: 'ISSUE', pctOfValue: 20, value: 55, share: 0.5 }] } });
    n = updateDepartment(n, 'senior', { drawnFrom: 'branch', requires: { presence: 1, offSteps: ['ISSUE'] }, income: { base: 1000, roleBonusPct: 15 } });
    expect(JSON.parse(exportSandbox(n))).toEqual(JSON.parse(exportSandbox(RENTAL_LIKE)));
  });

  it('пустое поле убирается, а не становится 0; пустой доход остаётся «включённым»; ✕ — убирает', () => {
    let n = updateDepartment(RENTAL_LIKE, 'senior', { income: { base: 1000, roleBonusPct: undefined } });
    expect(n.departments!.find((d) => d.id === 'senior')!.income).toEqual({ base: 1000 });
    n = updateDepartment(n, 'senior', { requires: { presence: undefined, offSteps: [] } });
    expect('requires' in n.departments!.find((d) => d.id === 'senior')!).toBe(false);
    n = updateDepartment(n, 'senior', { income: {} });
    expect(n.departments!.find((d) => d.id === 'senior')!.income).toEqual({});
    n = updateDepartment(n, 'senior', { income: undefined });
    expect('income' in n.departments!.find((d) => d.id === 'senior')!).toBe(false);
  });

  it('роль-источник: не сама роль и не несуществующий отдел', () => {
    expect(() => updateDepartment(RENTAL_LIKE, 'senior', { drawnFrom: 'senior' })).toThrow(/не сама/);
    expect(() => updateDepartment(RENTAL_LIKE, 'senior', { drawnFrom: 'nope' })).toThrow(/нет в модели/);
  });

  it('Б-180: отдел человека ставится и снимается; несуществующий — ошибка', () => {
    let n = setPersonDepartment(RENTAL_LIKE, 'm1', 'senior');
    expect(n.resources!.find((r) => r.id === 'm1')!.department).toBe('senior');
    n = setPersonDepartment(n, 'm1', undefined);
    expect('department' in n.resources!.find((r) => r.id === 'm1')!).toBe(false);
    expect(() => setPersonDepartment(RENTAL_LIKE, 'm1', 'nope')).toThrow(/нет в модели/);
  });

  it('свой доход человека и удаление отдела (ссылки шагов, людей и drawnFrom уходят)', () => {
    let n = setPersonIncome(RENTAL_LIKE, 's1', { base: 1500 });
    expect(n.resources!.find((r) => r.id === 's1')!.income).toEqual({ base: 1500 });
    n = removeDepartment(n, 'branch');
    expect(n.departments!.map((d) => d.id)).toEqual(['senior']);
    expect(n.departments![0]!.drawnFrom).toBeUndefined();
    expect(n.stations.filter((s) => s.department === 'branch')).toEqual([]);
    expect(n.resources!.filter((r) => r.department === 'branch')).toEqual([]);
    expect(addDepartment(n, 'Новый').departments!.at(-1)).toEqual({ id: 'dep-2', title: 'Новый' });
  });

  it('правка — не физика: хэшируемая сеть та же', () => {
    const n = setPersonIncome(updateDepartment(RENTAL_LIKE, 'senior', { income: { base: 9 } }), 'm1', { base: 1 });
    expect(JSON.stringify(hashableNet(n))).toBe(JSON.stringify(hashableNet(RENTAL_LIKE)));
  });

  it('стор: правка отдела человека меняет модель, прогон остаётся (Б-281: именованный экшен)', () => {
    useSandboxStore.setState({ net: RENTAL_LIKE });
    const before = useSandboxStore.getState().result;
    useSandboxStore.getState().orgSetPersonDepartment('m1', 'senior');
    expect(useSandboxStore.getState().net.resources!.find((r) => r.id === 'm1')!.department).toBe('senior');
    expect(useSandboxStore.getState().result).toBe(before);
    useSandboxStore.getState().orgSetPersonDepartment('m1', 'nope');
    expect(useSandboxStore.getState().message).toContain('нет в модели');
  });
});

describe('Б-205: редактор «Отделы и доход ролей» (рендер)', () => {
  const html = renderToStaticMarkup(React.createElement(MotivationEditorView, { net: RENTAL_LIKE, on: NOOP }));
  it('карточки ролей с доходом, надбавкой, сдельной частью, источником и присутствием', () => {
    expect(html).toContain('Отделы и доход ролей');
    expect(html).toContain('data-department-card="branch"');
    expect(html).toContain('data-department-card="senior"');
    expect(html).toContain('data-income-editor="dep:senior"');
    expect(html).toContain('надбавка за роль, %');
    expect(html).toContain('value="15"');
    expect(html).toContain('% от продажи');
    expect(html).toContain('роль-источник');
    expect(html).toMatch(/<option value="branch" selected="">Филиал<\/option>/);
    expect(html).toContain('присутствие, доля 0…1');
  });
  it('Б-180: у каждого человека — выбор отдела и «свой доход»', () => {
    expect(html).toContain('data-person="s1"');
    expect(html).toMatch(/aria-label="отдел: Старший Г"[^>]*>.*?<option value="senior" selected="">Старший<\/option>/s);
    expect((html.match(/\+ свой доход/g) ?? []).length).toBe(4);
  });
  it('проверка дохода L040 видна (снята с выдачи, но навык есть — здесь нет; оклад не задан — есть)', () => {
    const h2 = renderToStaticMarkup(React.createElement(MotivationEditorView, { net: updateDepartment(RENTAL_LIKE, 'senior', { income: {} }), on: NOOP }));
    expect(h2).toContain('data-income-problems');
    expect(h2).toContain('оклад не задан — считается 0');
    expect(html).not.toContain('data-income-problems');
  });
});

describe('Б-20/Б-44/Б-205: панель «Отчёт» — те же разделы, что ops report', () => {
  it('разделы и строки совпадают с ops report (с именами), гипотеза помечена', async () => {
    const doc = await opsReport(exportSandbox(RENTAL_LIKE), 'geo.json', { net: 'n.json', out: '-', full: false, ...W, names: true } as never);
    const st = useSandboxStore.getState();
    const input0 = onePagerFromRun({
      net: st.net, result: st.result, economics: st.economics, decision: null,
      run: { seed: W.seed, replications: st.result!.replications, warmup: W.warmup, horizon: W.horizon }, title: 'Отчёт по процессу', date: 'x', anonymize: false,
    });
    const x = computeReportExtras(st.net, st.result!, W);
    const ui = onePagerSections(reportPanelInput(input0, st.net, x));
    const cli = doc.result!.sections;
    for (const t of ['На чём держится вывод', 'Что измерить дальше', 'Отделы и передачи между ними', 'Мотивация ролей', 'Откуда числа (метки)']) {
      expect(ui.find((s) => s.title === t)?.lines, t).toEqual(cli.find((s) => s.title === t)?.lines);
    }
    const html = renderToStaticMarkup(React.createElement(OnePagerView, { input: reportPanelInput(input0, st.net, x), onToggle: () => {}, onPrint: () => {}, onMarkdown: () => {}, extrasState: 'fresh', onCompute: () => {} }));
    expect(html).toContain('беднее');
    expect(html).toContain('data-report-extras="fresh"');
    expect(html).not.toContain('data-hypothesis');
  }, 300_000);

  it('ревью слияния W1 24.11: «без имён» — строки совпадают с обезличенным ops report, id людей нет нигде', async () => {
    const doc = await opsReport(exportSandbox(RENTAL_LIKE), 'geo.json', { net: 'n.json', out: '-', full: false, ...W } as never);
    const st = useSandboxStore.getState();
    const input0 = onePagerFromRun({
      net: st.net, result: st.result, economics: st.economics, decision: null,
      run: { seed: W.seed, replications: st.result!.replications, warmup: W.warmup, horizon: W.horizon }, title: 'Отчёт по процессу', date: 'x', anonymize: true,
    });
    const x = computeReportExtras(st.net, st.result!, W);
    const ui = onePagerSections(reportPanelInput(input0, st.net, x));
    const cli = doc.result!.sections;
    for (const t of ['На чём держится вывод', 'Что измерить дальше', 'Отделы и передачи между ними', 'Мотивация ролей', 'Откуда числа (метки)']) {
      expect(ui.find((s) => s.title === t)?.lines, t).toEqual(cli.find((s) => s.title === t)?.lines);
    }
    const text = ui.flatMap((s) => s.lines).join('\n');
    const busy = new Set(st.net.stations.flatMap((s) => [s.id, s.label ?? s.id]));
    for (const r of st.net.resources ?? []) {
      if (busy.has(r.id)) continue;
      expect(text, r.id).not.toMatch(new RegExp(`(?<![\\p{L}\\p{N}_])${r.id}(?![\\p{L}\\p{N}_])`, 'u'));
    }
  }, 300_000);

  it('ревью слияния W1 24.11: id человека в источнике метки — в панели «без имён» заменён, как в ops report', () => {
    const tpl = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-warehouse')!.make();
    const resources = (tpl.resources ?? []).map((r, i) => (i === 0 ? { ...r, id: 'anna', label: 'Анна Смирнова', rate: 500 } : r));
    const net = setMark({ ...tpl, resources }, 'person.anna.rate', {
      tag: 'interview', sources: [{ kind: 'interview', note: 'со слов Анна Смирнова' }, { kind: 'document', note: 'ведомость, табель anna' }],
    } as never);
    const input0 = onePagerFromRun({ net, result: null, economics: useSandboxStore.getState().economics, decision: null, run: { seed: 1, replications: 2, warmup: 0, horizon: 10 }, title: 't', date: 'x', anonymize: true } as never);
    const text = onePagerSections(reportPanelInput(input0, net, null)).flatMap((s) => s.lines).join('\n');
    expect(text).toContain('табель Сотрудник 1');
    expect(text).not.toMatch(/(?<![\p{L}\p{N}_])anna(?![\p{L}\p{N}_])|Анна/u);
  });

  it('без дохода — строка мотивации помечена «гипотеза, не расчёт»', async () => {
    await opsReport(exportSandbox(RENTAL_LIKE_NO_INCOME), 'geo.json', { net: 'n.json', out: '-', full: false, ...W } as never);
    const st = useSandboxStore.getState();
    const input0 = onePagerFromRun({ net: st.net, result: st.result, economics: st.economics, decision: null, run: { seed: 5, replications: 2, warmup: 100, horizon: 2000 }, title: 't', date: 'x', anonymize: true });
    const x = computeReportExtras(st.net, st.result!, W);
    const html = renderToStaticMarkup(React.createElement(OnePagerView, { input: reportPanelInput(input0, st.net, x), onToggle: () => {}, onPrint: () => {}, onMarkdown: () => {}, extrasState: 'fresh', onCompute: () => {} }));
    expect(html).toContain('data-hypothesis');
    expect(html).toContain('гипотеза, не расчёт');
    // anonymised: people's names are nowhere
    expect(html).not.toMatch(/Менеджер [АБВ]|Старший Г/);
  }, 300_000);

  it('без расчёта — «Откуда числа» есть (свёрнуто), отделов/мотивации нет; кнопка без прогона выключена', () => {
    const input0 = onePagerFromRun({ net: RENTAL_LIKE, result: null, economics: useSandboxStore.getState().economics, decision: null, run: { seed: 1, replications: 2, warmup: 0, horizon: 10 }, title: 't', date: 'x', anonymize: true } as never);
    const html = renderToStaticMarkup(React.createElement(OnePagerView, { input: reportPanelInput(input0, RENTAL_LIKE, null), onToggle: () => {}, onPrint: () => {}, onMarkdown: () => {}, extrasState: 'no-run', onCompute: () => {} }));
    expect(html).toContain('<details');
    expect(html).toContain('Откуда числа (метки)');
    expect(html).not.toContain('Мотивация ролей');
    expect(html).toMatch(/<button disabled=""[^>]*>∑ Посчитать/);
  });
});
