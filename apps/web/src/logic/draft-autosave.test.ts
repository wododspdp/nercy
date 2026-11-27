/**
 * The network draft survives a reload. A live reload is proven separately in the browser (5 nodes and the step name
 * came back, the undo stack is clean); here — writing, parsing, restore conditions and the refusal on a secret.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DRAFT_KEY, DRAFT_DEBOUNCE_MS, packDraft, unpackDraft, draftTime, type DraftStorage } from './draft-autosave.js';
import { useSandboxStore, scheduleDraftSave, restoreDraft, draftText, flushDraftSave, resetDraftRestoreForTest, DRAFT_SECRET_MESSAGE, REPLACE_CANCELLED } from '../sandbox-store.js';
import { layerKey } from './layers/types.js';
import { DRAFT_SYSTEM } from './layers/system.js';

const memStore = (): DraftStorage & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); } };
};

describe('запись черновика', () => {
  it('pack → unpack — та же сеть и время', () => {
    const rec = unpackDraft(packDraft('{"x":1}', new Date('2026-11-06T20:40:00Z')))!;
    expect(rec.text).toBe('{"x":1}');
    expect(rec.at).toBe('2026-11-06T20:40:00.000Z');
  });
  it('битая, пустая, чужая версия — null (старт приложения не падает)', () => {
    expect(unpackDraft(null)).toBeNull();
    expect(unpackDraft('не json')).toBeNull();
    expect(unpackDraft(JSON.stringify({ v: 2, at: '2026-11-06T20:40:00Z', text: '{}' }))).toBeNull();
    expect(unpackDraft(JSON.stringify({ v: 1, at: 'вчера', text: '{}' }))).toBeNull();
    expect(unpackDraft(JSON.stringify({ v: 1, at: '2026-11-06T20:40:00Z', text: '' }))).toBeNull();
  });
  it('время — день.месяц часы:минуты', () => {
    expect(draftTime(new Date(2026, 10, 6, 9, 5).toISOString())).toBe('06.11 09:05');
  });
});

describe('автосохранение и восстановление', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useSandboxStore.getState().reset();
    useSandboxStore.setState({ undoStack: [], layerUndo: [], challenge: null, origin: null });
    resetDraftRestoreForTest();
  });
  afterEach(() => { vi.useRealTimers(); });

  it('правка → через паузу черновик записан; повторные правки в паузе — одна запись', () => {
    const st = memStore();
    const set = vi.spyOn(st, 'setItem');
    scheduleDraftSave(st);
    scheduleDraftSave(st);
    vi.advanceTimersByTime(DRAFT_DEBOUNCE_MS - 1);
    expect(set).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(set).toHaveBeenCalledTimes(1);
    const rec = unpackDraft(st.m.get(DRAFT_KEY) ?? null)!;
    expect(rec.text).toContain('"stations"');
  });

  it('восстановление на нетронутом старте: сеть из черновика, стек отмены чистый, сообщение со временем', () => {
    const st = memStore();
    const s = useSandboxStore.getState();
    const net = { ...s.net, stations: s.net.stations.map((x) => ({ ...x, label: 'Упаковка' })) };
    st.setItem(DRAFT_KEY, packDraft(draftText({ ...s, net })!, new Date(2026, 10, 6, 21, 40)));
    expect(restoreDraft(st)).toBe(true);
    const after = useSandboxStore.getState();
    expect(after.net.stations[0]!.label).toBe('Упаковка');
    expect(after.undoStack).toHaveLength(0);
    expect(after.message).toContain('Восстановлен черновик от 06.11 21:40');
  });

  it('человек уже правил (стек отмены не пуст) — черновик НЕ подменяет его сеть', () => {
    const st = memStore();
    st.setItem(DRAFT_KEY, packDraft(draftText(useSandboxStore.getState())!, new Date()));
    useSandboxStore.setState({ undoStack: [useSandboxStore.getState().net] as never });
    expect(restoreDraft(st)).toBe(false);
  });

  it('челлендж открыт — ни запись, ни восстановление', () => {
    const st = memStore();
    useSandboxStore.setState({ challenge: { id: 'c1' } as never });
    scheduleDraftSave(st);
    vi.advanceTimersByTime(DRAFT_DEBOUNCE_MS);
    expect(st.m.size).toBe(0);
    st.setItem(DRAFT_KEY, packDraft('{}', new Date()));
    expect(restoreDraft(st)).toBe(false);
  });

  it('битый черновик — false, сеть не тронута', () => {
    const st = memStore();
    const before = useSandboxStore.getState().net;
    st.setItem(DRAFT_KEY, 'мусор');
    expect(restoreDraft(st)).toBe(false);
    expect(useSandboxStore.getState().net).toBe(before);
  });

  it('нет хранилища (node / приватный режим) — молча ничего', () => {
    expect(restoreDraft(null)).toBe(false);
    expect(() => scheduleDraftSave(null)).not.toThrow();
  });
});

describe('ревью UX: автосохранение', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useSandboxStore.getState().reset();
    useSandboxStore.setState({ undoStack: [], layerUndo: [], challenge: null, origin: null, layerValues: {} });
    resetDraftRestoreForTest();
  });
  afterEach(() => { vi.useRealTimers(); });

  it('(С3) восстановление — одно на запуск: второй вызов (StrictMode) ничего не делает', () => {
    const st = memStore();
    st.setItem(DRAFT_KEY, packDraft(draftText(useSandboxStore.getState())!, new Date()));
    expect(restoreDraft(st)).toBe(true);
    const spy = vi.spyOn(useSandboxStore.getState(), 'importJson');
    expect(restoreDraft(st)).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('(С1) сохранённая сеть (net:X) и сеть задачи в черновик не пишутся', () => {
    const st = memStore();
    useSandboxStore.setState({ systemId: 'net:Склад' });
    scheduleDraftSave(st); vi.advanceTimersByTime(DRAFT_DEBOUNCE_MS);
    expect(st.m.size).toBe(0);
    useSandboxStore.setState({ systemId: DRAFT_SYSTEM, origin: { taskId: 't1' } as never });
    scheduleDraftSave(st); vi.advanceTimersByTime(DRAFT_DEBOUNCE_MS);
    expect(st.m.size).toBe(0);
  });

  it('(С2) секрет в слоях — прежний черновик стёрт, сообщение один раз; секрет в хранилище не попал', () => {
    const st = memStore();
    st.setItem(DRAFT_KEY, packDraft('{"old":1}', new Date()));
    const tok = ['gh', 'p_', 'Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6'].join('');
    useSandboxStore.setState({ layerValues: { [layerKey(DRAFT_SYSTEM, 'registry', '@system')]: { 'finding:f1': tok } } });
    scheduleDraftSave(st); vi.advanceTimersByTime(DRAFT_DEBOUNCE_MS);
    expect(st.m.has(DRAFT_KEY)).toBe(false);
    expect(useSandboxStore.getState().message).toBe(DRAFT_SECRET_MESSAGE);
    useSandboxStore.setState({ message: 'другое' });
    scheduleDraftSave(st); vi.advanceTimersByTime(DRAFT_DEBOUNCE_MS);
    expect(useSandboxStore.getState().message).toBe('другое');
    expect([...st.m.values()].join('')).not.toContain(tok);
  });

  it('(мелкое) закрытие вкладки дописывает отложенную правку сразу', () => {
    const st = memStore();
    scheduleDraftSave(st);
    expect(st.m.size).toBe(0);
    flushDraftSave();
    expect(st.m.has(DRAFT_KEY)).toBe(true);
  });

  it('отмена замены сети — не «восстановлено»', () => {
    const st = memStore();
    st.setItem(DRAFT_KEY, packDraft(draftText(useSandboxStore.getState())!, new Date()));
    const s = useSandboxStore.getState();
    vi.spyOn(s, 'importJson').mockImplementation(() => { useSandboxStore.setState({ message: REPLACE_CANCELLED }); });
    expect(restoreDraft(st)).toBe(false);
  });
});
