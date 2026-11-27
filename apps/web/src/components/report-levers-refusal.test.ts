/**
 * The lever search refused — the report panel said so only in the store message line, while
 * `ops report --levers` — in a "no data: the lever search refused: …" section. Now the store keeps the refusal
 * (`leverCardError`: network, run, reason), and the panel shows the section through the same builder (`reportLeversSection`).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SANDBOX_SINK, exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { onePagerSections } from '../logic/onepager.js';
import { onePagerFromRun } from '../logic/onepager-run.js';
import { reportLeversSection, REPORT_LEVERS_TITLE } from '../logic/report-levers.js';
import { useSandboxStore, setReplaceConfirm } from '../sandbox-store.js';
import { OnePagerView, reportLeversState, reportPanelInput } from './SandboxPanel.js';

/** the lever edits a station that does not exist — the search refuses (applyLever fails loudly) */
const broken: SandboxNet = {
  source: { lambda: 0.9, cv: 1 },
  stations: [{ id: 'S', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  levers: [{ id: 'мимо', label: 'Второй человек не туда', cost: 100, ops: [{ set: 'НЕТ.servers', value: 2 }] }],
  costs: { currency: '₾' },
};
const fixed: SandboxNet = { ...broken, levers: [{ id: 'второй', label: 'Второй человек на выдаче', cost: 100, ops: [{ set: 'S.servers', value: 2 }] }] };
const RUN = { seed: 9, replications: 2, warmup: 50, horizon: 600 };

beforeEach(() => {
  useSandboxStore.setState({ net: broken, ...RUN, leverCard: null, leverCardError: null, decisionRunning: false, running: false, curveRunning: false });
});

describe('🔴 Б-451: отказ перебора рычагов — в сторе и разделом панели «Отчёт»', () => {
  it('стор: отказ хранится с сетью, прогоном и причиной; карточки нет; следующий удачный перебор отказ снимает', async () => {
    await useSandboxStore.getState().buildLeverCard();
    let s = useSandboxStore.getState();
    expect(s.leverCard).toBeNull();
    expect(s.decisionRunning).toBe(false);
    expect(s.leverCardError).not.toBeNull();
    expect(s.leverCardError!.net).toBe(broken);
    expect(s.leverCardError!.run).toEqual(RUN);
    expect(s.leverCardError!.error).toContain('рычаг «мимо»');
    // the message line — as it was
    expect(s.message).toBe(`Ошибка перебора рычагов: ${s.leverCardError!.error}`);

    useSandboxStore.setState({ net: fixed });
    await useSandboxStore.getState().buildLeverCard();
    s = useSandboxStore.getState();
    expect(s.leverCard).not.toBeNull();
    expect(s.leverCardError).toBeNull();
  }, 60_000);

  it('панель: отказ той же модели и прогона — раздел «Нет данных: перебор рычагов отказан: …» словами reportLeversSection', async () => {
    await useSandboxStore.getState().buildLeverCard();
    const err = useSandboxStore.getState().leverCardError!;
    const st = reportLeversState(broken, RUN, null, false, err);
    expect(st.state).toBe('refused');
    const want = reportLeversSection(broken, { error: err.error });
    expect(st.section).toEqual({ title: want.title, lines: want.lines });
    expect(st.section!.lines).toEqual([`Нет данных: перебор рычагов отказан: ${err.error}`]);
    // a refusal about another model or another run — "stale", no section
    expect(reportLeversState({ ...broken }, RUN, null, false, err)).toEqual({ state: 'stale', section: null });
    expect(reportLeversState(broken, { ...RUN, seed: RUN.seed + 1 }, null, false, err)).toEqual({ state: 'stale', section: null });
    // a new search is running — "computing", not a refusal; without a refusal — "not searched"
    expect(reportLeversState(broken, RUN, null, true, err).state).toBe('busy');
    expect(reportLeversState(broken, RUN, null, false, null)).toEqual({ state: 'none', section: null });
  }, 60_000);

  it('рендер: раздел на странице, кнопка активна (перебрать снова), под кнопкой сказано про отказ', async () => {
    await useSandboxStore.getState().buildLeverCard();
    const err = useSandboxStore.getState().leverCardError!;
    const st = reportLeversState(broken, RUN, null, false, err);
    const input0 = onePagerFromRun({ net: broken, result: null, economics: useSandboxStore.getState().economics, decision: null, run: { ...RUN }, title: 'Отчёт по процессу', date: '—', anonymize: false });
    const input = reportPanelInput(input0, broken, null, st.section);
    const sec = onePagerSections(input).find((x) => x.title === REPORT_LEVERS_TITLE);
    expect(sec?.lines).toEqual([`Нет данных: перебор рычагов отказан: ${err.error}`]);
    const h = renderToStaticMarkup(React.createElement(OnePagerView, {
      input, onToggle: () => {}, onPrint: () => {}, onMarkdown: () => {}, levers: { state: st.state, onBuild: () => {} },
    }));
    expect(h).toContain(`data-section="${REPORT_LEVERS_TITLE}"`);
    expect(h).toContain('Нет данных: перебор рычагов отказан: рычаг «мимо»');
    expect(h).toContain('data-report-levers="refused"');
    const btn = /data-report-levers="refused"[^>]*>\s*<button[^>]*>/.exec(h)![0];
    expect(btn).not.toMatch(/disabled=""/);
    expect(h).toContain('⛔ перебор отказан — причина в разделе «Что изменить» ниже');
  }, 60_000);

  it('ревью В3: загрузили другую модель — отказ и карточка сняты, панель не пишет «устарело» про чужой перебор', async () => {
    setReplaceConfirm(() => true);
    try {
      await useSandboxStore.getState().buildLeverCard();
      expect(useSandboxStore.getState().leverCardError).not.toBeNull();
      // an edit of the same model — "stale" stays (the search happened, the model changed)
      const edited = { ...broken };
      useSandboxStore.setState({ net: edited });
      expect(reportLeversState(edited, RUN, null, false, useSandboxStore.getState().leverCardError).state).toBe('stale');
      // loading another model (JSON import) — the refusal is cleared
      useSandboxStore.getState().importJson(exportSandbox(fixed));
      const s = useSandboxStore.getState();
      expect(s.net.levers?.[0]?.id).toBe('второй');
      expect(s.leverCardError).toBeNull();
      expect(s.leverCard).toBeNull();
      expect(reportLeversState(s.net, RUN, s.leverCard, false, s.leverCardError)).toEqual({ state: 'none', section: null });
      // a successful card is about the earlier model too: loading another one clears it as well
      await useSandboxStore.getState().buildLeverCard();
      expect(useSandboxStore.getState().leverCard).not.toBeNull();
      useSandboxStore.getState().importJson(exportSandbox(broken));
      expect(useSandboxStore.getState().leverCard).toBeNull();
    } finally {
      setReplaceConfirm(null);
    }
  }, 60_000);

  it('проводка: панель «Отчёт» читает отказ из стора и отдаёт его в reportLeversState (серверный рендер стора не видит)', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'SandboxPanel.tsx'), 'utf8');
    expect(src).toMatch(/const (\w+) = useSandboxStore\(\(s\) => s\.leverCardError\);[\s\S]{0,200}reportLeversState\(net, \{ seed, replications, warmup, horizon \}, leverCardSt, leverBusy, \1\)/);
  });
});
