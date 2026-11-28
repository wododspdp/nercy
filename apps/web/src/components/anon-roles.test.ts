/**
 * A person's label coincides with the name of a department/role/node — the person wins. The name is anonymised
 * together with the person's name (the name stays nowhere, the link "person — department named after them" is not
 * revealed), and the report carries an honest "name hidden" caveat. Departments that do not coincide with names stay as is.
 * The CLI (`ops report`) and the report panel (screen, print, Markdown) use one path.
 */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RENTAL_LIKE } from '../logic/motivation-rental.fixture.js';
import { exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { computeReportExtras, OnePagerView, reportPanelInput } from './SandboxPanel.js';
import { setMark } from '../logic/param-marks.js';
import { reportLabelsFor } from '../logic/report-sections.js';
import { onePagerFromRun } from '../logic/onepager-run.js';
import { anonymizer, netAnonymizer, onePagerHtml, onePagerMarkdown, onePagerSections } from '../logic/onepager.js';
import { useSandboxStore } from '../sandbox-store.js';
import { opsReport } from '../cli/ops-more.js';

const W = { seed: 5, warmup: 100, horizon: 2000, replications: 2 };
// as in the private reference case: the senior's label = the name of their department; the manager's label is a part of a department name
const NET: SandboxNet = {
  ...RENTAL_LIKE,
  departments: RENTAL_LIKE.departments!.map((d) => (d.id === 'senior' ? { ...d, title: 'Старший Г' } : { ...d, title: 'Филиал Менеджер А' })),
};
const NAMES = ['Старший Г', 'Менеджер А', 'Менеджер Б', 'Менеджер В'];

describe('W4b М2 (ревью W4): имя человека важнее совпавшего названия', () => {
  it('anonymizer: имя скрыто везде — и где речь о человеке, и в совпавшем названии отдела', () => {
    const people = NET.resources!.map((r) => ({ id: r.id, label: r.label! }));
    const A = anonymizer(people);
    expect(A('Отдел «Старший Г»: Старший Г в смене')).toBe('Отдел «Сотрудник 4»: Сотрудник 4 в смене');
    expect(A('Отдел «Филиал Менеджер А»; Менеджер А и Менеджер Б')).toBe('Отдел «Филиал Сотрудник 1»; Сотрудник 1 и Сотрудник 2');
    // the whole envelope (`netAnonymizer`) — the same path
    expect(netAnonymizer(NET)({ t: 'Отдел «Старший Г», Менеджер В, s1' })).toEqual({ t: 'Отдел «Сотрудник 4», Сотрудник 3, Сотрудник 4' });
  });

  it('отдел, не совпавший с именем, — своим названием', () => {
    const net: SandboxNet = { ...RENTAL_LIKE, departments: RENTAL_LIKE.departments!.map((d) => ({ ...d, title: d.id === 'senior' ? 'Старшие смены' : 'Филиал' })) };
    const A = netAnonymizer(net);
    expect(A({ t: 'Отдел «Старшие смены»: Старший Г' })).toEqual({ t: 'Отдел «Старшие смены»: Сотрудник 4' });
  });

  it('ops report и панель «Отчёт»: имён нет нигде, оговорка «скрыто вместе с именем», строки совпадают', async () => {
    const doc = await opsReport(exportSandbox(NET), 'geo.json', { net: 'n.json', out: '-', full: false, ...W } as never);
    const st = useSandboxStore.getState();
    const input0 = onePagerFromRun({
      net: st.net, result: st.result, economics: st.economics, decision: null,
      run: { seed: W.seed, replications: st.result!.replications, warmup: W.warmup, horizon: W.horizon }, title: 'Отчёт по процессу', date: 'x', anonymize: true,
    });
    const panel = reportPanelInput(input0, st.net, computeReportExtras(st.net, st.result!, W));
    const html = renderToStaticMarkup(React.createElement(OnePagerView, { input: panel, onToggle: () => {}, onPrint: () => {}, onMarkdown: () => {}, extrasState: 'fresh', onCompute: () => {} }));
    const outs = { cli: JSON.stringify(doc), md: onePagerMarkdown(panel), print: onePagerHtml(panel), screen: html };
    for (const [where, out] of Object.entries(outs)) {
      for (const n of NAMES) expect(out.includes(n), `${where}: ${n}`).toBe(false);
      expect(out, where).toContain('совпадает с именем человека — скрыто вместе с именем');
    }
    // the panel screen = the rows of ops report (shared path)
    const ui = onePagerSections(panel).map((s) => ({ ...s, lines: s.lines.map(anonymizer(panel.people, panel.steps)) }));
    for (const t of ['⚠ Что в цифрах условно', 'Отделы и передачи между ними', 'Мотивация ролей']) {
      expect(ui.find((s) => s.title === t)?.lines, t).toEqual(doc.result!.sections.find((s) => s.title === t)?.lines);
    }
    // both caveats: a full match and a name contained in a longer one
    expect(doc.result!.markdown).toContain('Название отдела, роли или узла «Сотрудник 4» совпадает с именем человека');
    expect(doc.result!.markdown).toContain('Название отдела, роли или узла «Филиал Сотрудник 1» совпадает с именем человека');
  }, 300_000);

  it('метки «Откуда числа»: имя в заметке источника скрыто и внутри названия отдела', () => {
    const net = setMark(NET, 'DEPOSIT.serviceMean', { tag: 'interview', sources: [{ kind: 'interview', note: 'журнал отдела «Старший Г», со слов Менеджер А' }] } as never);
    const input0 = onePagerFromRun({ net, result: null, economics: useSandboxStore.getState().economics, decision: null, run: { seed: 1, replications: 2, warmup: 0, horizon: 10 }, title: 't', date: 'x', anonymize: true } as never);
    expect(JSON.stringify(reportLabelsFor(net, input0))).toContain('журнал отдела «Сотрудник 4», со слов Сотрудник 1');
  });
});
