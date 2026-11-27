/**
 * The step assumption "a queue until the shift is normal because…" (`stations[].queueUntilShift`) is set and
 * removed by hand: a field in the step window + the store action `setQueueUntilShift`. The check uses the real producer
 * of the finding (`lintSandbox` → L004) and of the assumptions list, not the field.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { useSandboxStore } from '../sandbox-store.js';
import { useStore } from '../store.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { lintPackage, L004_ACCEPTED_MARK } from '../contract/lint.js';
import { migrate } from '../contract/migrate.js';
import { DIAGNOSIS_LOCK_MESSAGE } from '../sandbox-store.js';
import { QUEUE_UNTIL_SHIFT_MAX, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, exportSandbox, importSandbox, type SandboxNet } from '../logic/sandbox.js';
import { QueueUntilShiftFieldView } from './SandboxPanel.js';
import { NetEditLockOverride, NET_EDIT_LOCK_TITLE } from './sandbox-tools.js';

/** warehouse: the PICK step has the assumption set by the template — remove it to start "without the assumption" */
const warehouse = (): SandboxNet => {
  const n = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-warehouse')!.make();
  return { ...n, stations: n.stations.map(({ queueUntilShift: _q, ...s }) => s) };
};
/** the real producer of the finding: package → `lintPackage` (as `ops validate`) */
const pkgOf = (net: SandboxNet) => migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: {} }, { packageId: 'q', createdAt: '2026-11-24T00:00:00Z' });
const l004 = (net: SandboxNet) => lintPackage(pkgOf(net)).issues.filter((i) => i.code === 'L004_NO_STAFF_AT_ARRIVAL' && i.text.startsWith('«PICK»'));

describe('Б-412: стор — поставить, поправить, снять', () => {
  beforeEach(() => {
    useStore.setState({ phase: 'idle' as never });
    useSandboxStore.setState({ net: warehouse(), undoStack: [], origin: null, message: '', result: { replications: 1 } as never });
  });
  afterEach(() => { useStore.setState({ phase: 'idle' as never }); });

  it('предпосылка: у PICK без допущения L004 — обычная находка', () => {
    const is = l004(useSandboxStore.getState().net);
    expect(is.length).toBeGreaterThan(0);
    expect(is.every((i) => !i.text.includes(L004_ACCEPTED_MARK))).toBe(true);
  });

  it('поставить: L004 говорит «принятое допущение» с текстом; прогон жив; шаг ↶ в истории', () => {
    const before = useSandboxStore.getState().net;
    useSandboxStore.getState().setQueueUntilShift('PICK', '  ночью сборщиков нет — ждут утра  ');
    const s = useSandboxStore.getState();
    expect(s.net.stations.find((x) => x.id === 'PICK')!.queueUntilShift).toBe('ночью сборщиков нет — ждут утра');
    const is = l004(s.net);
    expect(is.length).toBeGreaterThan(0);
    expect(is.every((i) => i.text.includes(`${L004_ACCEPTED_MARK} («ночью сборщиков нет — ждут утра»)`))).toBe(true);
    expect(s.result).not.toBeNull();
    expect(s.undoStack.at(-1)).toBe(before);
    // survives a file: export → import
    expect(importSandbox(exportSandbox(s.net)).net.stations.find((x) => x.id === 'PICK')!.queueUntilShift).toBe('ночью сборщиков нет — ждут утра');
  });

  it('снять (пусто/пробелы): поля нет, L004 снова обычная находка', () => {
    useSandboxStore.getState().setQueueUntilShift('PICK', 'норма');
    useSandboxStore.getState().setQueueUntilShift('PICK', '   ');
    const st = useSandboxStore.getState().net.stations.find((x) => x.id === 'PICK')!;
    expect('queueUntilShift' in st).toBe(false);
    expect(l004(useSandboxStore.getState().net).every((i) => !i.text.includes(L004_ACCEPTED_MARK))).toBe(true);
  });

  it('длиннее границы файла — не принято, с причиной; ровно граница — принято', () => {
    useSandboxStore.getState().setQueueUntilShift('PICK', 'я'.repeat(QUEUE_UNTIL_SHIFT_MAX + 1));
    expect(useSandboxStore.getState().net.stations.find((x) => x.id === 'PICK')!.queueUntilShift).toBeUndefined();
    expect(useSandboxStore.getState().message).toMatch(/^⛔ Допущение не принято: 301 символов/);
    useSandboxStore.getState().setQueueUntilShift('PICK', 'я'.repeat(QUEUE_UNTIL_SHIFT_MAX));
    expect(useSandboxStore.getState().net.stations.find((x) => x.id === 'PICK')!.queueUntilShift).toHaveLength(QUEUE_UNTIL_SHIFT_MAX);
  });

  it('СТОП-фаза диагноза — правка закрыта (сообщение замка), сеть та же', () => {
    const before = useSandboxStore.getState().net;
    useStore.setState({ phase: 'diagnosing' as never });
    useSandboxStore.getState().setQueueUntilShift('PICK', 'норма');
    expect(useSandboxStore.getState().net).toBe(before);
    expect(useSandboxStore.getState().message).toBe(DIAGNOSIS_LOCK_MESSAGE);
  });
});

describe('Б-412: поле в окне шага (рендер)', () => {
  const render = (el: React.ReactElement, locked: boolean): string =>
    renderToStaticMarkup(React.createElement(NetEditLockOverride.Provider, { value: locked }, el));
  it('без допущения: пустое поле с подписью «не принято»; с допущением — его текст и «пусто — снять»', () => {
    const empty = render(React.createElement(QueueUntilShiftFieldView, { stationId: 'PICK', current: undefined, onCommit: () => {} }), false);
    expect(empty).toContain('Очередь до смены — норма, потому что…');
    expect(empty).toContain('пусто — не принято');
    expect(empty).toMatch(/<input[^>]*aria-label="почему очередь до смены — норма"[^>]*value=""/);
    expect(empty).toContain(`maxLength="${QUEUE_UNTIL_SHIFT_MAX}"`);
    expect(empty).not.toMatch(/disabled=""/);
    const set = render(React.createElement(QueueUntilShiftFieldView, { stationId: 'PICK', current: 'ночью ждут утра', onCommit: () => {} }), false);
    expect(set).toMatch(/<input[^>]*value="ночью ждут утра"/);
    expect(set).toContain('принятое допущение');
    expect(set).toContain('пусто — снять');
  });
  it('СТОП-фаза: поле выключено с подписью замка', () => {
    const on = render(React.createElement(QueueUntilShiftFieldView, { stationId: 'PICK', current: 'x', onCommit: () => {}, locked: true }), true);
    const tag = /<input[^>]*aria-label="почему очередь до смены — норма"[^>]*>/.exec(on)![0];
    expect(tag).toMatch(/\sdisabled=""/);
    expect(tag).toContain(`title="${NET_EDIT_LOCK_TITLE}"`);
  });
  it('проводка: окно шага ставит поле у шага со сменами/пулом и шлёт правку в `setQueueUntilShift`', () => {
    const src = readFileSync(fileURLToPath(new URL('./SandboxPanel.tsx', import.meta.url)), 'utf8');
    const insp = src.slice(src.indexOf('export function Inspector('), src.indexOf('export function targetName'));
    expect(insp).toMatch(/\{\(st\.staffing !== undefined \|\| st\.staffedBy === 'pool' \|\| st\.queueUntilShift !== undefined\) && \(\s*<QueueUntilShiftFieldView stationId=\{st\.id\} current=\{st\.queueUntilShift\} locked=\{netLocked\}\s*onCommit=\{\(why\) => setQueueUntilShift\(st\.id, why\)\} \/>/);
  });
});
