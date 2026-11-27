/** UX-аудит 07.11: «↷ Вернуть» — повтор отменённого; Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y. */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSandboxStore } from '../../sandbox-store.js';
import { db } from '../../db.js';
import { projectToCanvas } from '../../logic/layers/values.js';
import { RunControls, undoHotkey, isTextTarget } from './DesignerToolbar.js';

const S = () => useSandboxStore.getState();
const ids = () => S().net.stations.map((s) => s.id);
const fin = () => projectToCanvas(S().layerValues, S().systemId, 'finance');

async function fresh(): Promise<void> {
  S().reset();
  useSandboxStore.setState({ layerValues: {}, layerUndo: [], systemId: 'draft', undoStack: [], redoStack: [] });
  await db.layerValues.clear();
}

describe('повтор отменённого', () => {
  beforeEach(fresh);

  it('↶ → ↷ возвращает сеть; ещё ↶ снова отменяет (стек отката цел)', () => {
    S().addStation(null); // S1,S2
    S().setSource({ lambda: 0.5 });
    S().undo(); S().undo();
    expect(ids()).toEqual(['S1']);
    expect(S().redoStack.length).toBe(2);
    S().redo();
    expect(ids()).toEqual(['S1', 'S2']);
    expect(S().net.source.lambda).not.toBe(0.5);
    S().redo();
    expect(S().net.source.lambda).toBe(0.5);
    expect(S().redoStack.length).toBe(0);
    expect(S().message).toContain('↷');
    S().undo();
    expect(S().net.source.lambda).not.toBe(0.5);
    expect(ids()).toEqual(['S1', 'S2']);
  });

  it('повтор возвращает узлу его значения слоёв (откат их убирал)', () => {
    S().addStation(null);
    S().setLayerField('finance', 'S2', 'unitCost', 555);
    S().undo();
    expect(fin()['S2']).toBeUndefined();
    S().redo();
    expect(fin()['S2']).toEqual({ unitCost: 555 });
  });

  it('новая правка после ↶ снимает повтор', () => {
    S().addStation(null);
    S().undo();
    expect(S().redoStack.length).toBe(1);
    S().setSource({ lambda: 0.6 });
    expect(S().redoStack.length).toBe(0);
    S().redo();
    expect(S().message).toContain('Повторять нечего');
  });

  it('замена сети целиком (сброс) снимает повтор', () => {
    S().addStation(null);
    S().undo();
    S().reset();
    expect(S().redoStack.length).toBe(0);
  });

  it('повтор не переиспользует ушедший id: счётчики только вперёд', () => {
    S().addStation(null); // S2
    S().undo();
    S().addStation(null); // S3 — повтор снят
    S().undo();
    S().redo();
    expect(ids()).toEqual(['S1', 'S3']);
    S().addStation(null);
    expect(ids()).toEqual(['S1', 'S3', 'S4']);
  });
});

describe('ревью-2: повтор и то, что правится мимо истории', () => {
  beforeEach(async () => { await fresh(); await db.sandboxNets.clear(); });

  it('💾 после «↶» — повтор остаётся в сохранённой сети, а не возвращает черновик', async () => {
    S().addStation(null);
    S().setLayerField('finance', 'S2', 'unitCost', 555);
    S().undo();
    await S().saveNet('A');
    const sys = S().systemId;
    expect(sys).not.toBe('draft');
    S().setLayerField('finance', 'S1', 'unitCost', 111);
    S().redo();
    expect(S().systemId).toBe(sys);
    expect(fin()).toEqual({ S1: { unitCost: 111 }, S2: { unitCost: 555 } });
  });

  it('имя шага, данное после «↶», повтор не стирает', () => {
    S().addStation(null);
    S().undo();
    S().setLabel('S1', 'Приём');
    S().redo();
    expect(S().net.stations.find((s) => s.id === 'S1')!.label).toBe('Приём');
    expect(ids()).toEqual(['S1', 'S2']);
  });
});

describe('ревью-3: повтор не воскрешает и не плодит призраков', () => {
  beforeEach(async () => { await fresh(); await db.sandboxNets.clear(); });

  it('удалили НЕ текущую сеть, в которую вёл повтор, — повтор снят, система не воскресает', async () => {
    await S().saveNet('A');
    S().reset();
    useSandboxStore.setState({ systemId: 'draft' });
    await S().loadNet('A');
    S().undo();
    const cur = S().systemId;
    expect(S().redoStack.some((r) => r.systemId.includes('A'))).toBe(true);
    await S().deleteNet('A');
    expect(S().redoStack.length).toBe(0);
    S().redo();
    expect(S().systemId).toBe(cur);
  });

  it('описание удалённого узла не возвращается призраком после ↶ → ↷', () => {
    S().addStation(null);
    S().setBusiness('S2', { title: 'Упаковка' } as never);
    expect(S().net.business?.['S2']).toBeDefined();
    S().removeStation('S2');
    S().undo();
    S().redo();
    expect(S().net.stations.map((s) => s.id)).toEqual(['S1']);
    expect(Object.keys(S().net.business ?? {})).not.toContain('S2');
  });

  it('имя человека, данное после ↶, повтор не стирает', () => {
    S().addResource();
    const rid = S().net.resources![0]!.id;
    S().addStation(null);
    S().undo();
    S().setResourceLabel(rid, 'Анна');
    S().redo();
    expect(S().net.resources!.find((r) => r.id === rid)!.label).toBe('Анна');
  });
});

describe('ревью-4: повтор и откат берегут тексты; удаление сети снимает только свои записи', () => {
  beforeEach(async () => { await fresh(); await db.sandboxNets.clear(); });

  it('удаление НЕ текущей сети снимает записи повтора до неё, правки черновика выше — остаются', async () => {
    await S().saveNet('A');
    S().reset();
    useSandboxStore.setState({ systemId: 'draft' });
    S().addStation(null);
    S().setSource({ lambda: 0.7 });
    await S().loadNet('A');
    S().undo(); S().undo();
    const sysA = S().redoStack.find((r) => r.systemId !== 'draft')?.systemId;
    expect(sysA).toBeDefined();
    const before = S().redoStack.length;
    await S().deleteNet('A');
    expect(S().redoStack.every((r) => r.systemId !== sysA)).toBe(true);
    expect(S().redoStack.length).toBeGreaterThan(0);
    expect(S().redoStack.length).toBeLessThan(before);
  });

  it('описание без узла (из файла) повтор не стирает', () => {
    useSandboxStore.setState({ net: { ...S().net, business: { X9: { title: 'призрак из файла' } as never } } });
    S().addStation(null);
    S().undo();
    S().redo();
    expect(S().net.business?.['X9']).toBeDefined();
  });

  it('откат не стирает имя шага, имя человека и описание, данные после правки', () => {
    S().addResource();
    const rid = S().net.resources![0]!.id;
    S().addStation(null);
    S().setBusiness('S1', { title: 'Приём' } as never);
    S().setResourceLabel(rid, 'Анна');
    S().setLabel('S1', 'Приём заявки');
    S().undo();
    expect(S().net.stations.find((x) => x.id === 'S1')!.label).toBe('Приём заявки');
    expect(S().net.resources!.find((r) => r.id === rid)!.label).toBe('Анна');
    expect(S().net.business?.['S1']).toBeDefined();
  });
});

describe('ревью-5: откат и повтор ЗАМЕНЫ сети целиком возвращают её имена и описания', () => {
  beforeEach(async () => { await fresh(); await db.sandboxNets.clear(); });
  const label = () => S().net.stations.find((x) => x.id === 'S1')?.label;

  it('импорт → ↶ — прежнее имя и описание; без описаний из откатанного файла; ↷ — снова из файла', () => {
    S().setLabel('S1', 'Старое');
    S().setBusiness('S1', { title: 'Старое-биз' } as never);
    const n = structuredClone(S().net);
    n.stations[0]!.label = 'Из файла';
    n.business = { S1: { title: 'Файл-биз' } as never, X9: { title: 'призрак файла' } as never };
    S().adoptNet(n, 'тест');
    expect(label()).toBe('Из файла');
    S().undo();
    expect(label()).toBe('Старое');
    expect((S().net.business?.['S1'] as { title?: string } | undefined)?.title).toBe('Старое-биз');
    expect(S().net.business?.['X9']).toBeUndefined();
    S().redo();
    expect(label()).toBe('Из файла');
  });

  it('📂 загрузка сети → ↶ — имя черновика', async () => {
    S().setLabel('S1', 'Сеть-А');
    await S().saveNet('A');
    S().reset();
    useSandboxStore.setState({ systemId: 'draft' });
    S().setLabel('S1', 'Черновик');
    await S().loadNet('A');
    expect(label()).toBe('Сеть-А');
    S().undo();
    expect(label()).toBe('Черновик');
  });

  it('правка внутри одной сети — по-прежнему текущее имя переживает ↶', () => {
    S().addStation(null);
    S().setLabel('S1', 'После');
    S().undo();
    expect(label()).toBe('После');
  });
});

describe('стор: «＋ шаг после» оставляет петли узла у него', () => {
  beforeEach(fresh);
  it('переделка на месте и возврат следующего шага — поток вперёд через новый шаг', () => {
    S().addStation(null); // S1 → S2
    S().addRework('S1', 'S1', 0.2);
    S().addRework('S2', 'S1', 0.1);
    S().addStation('S1');
    const s1 = S().net.stations.find((x) => x.id === 'S1')!;
    expect(s1.out.map((e) => e.to)).toContain('S1');
    const nova = S().net.stations.find((x) => !['S1', 'S2'].includes(x.id))!;
    expect(nova.out.map((e) => e.to)).toEqual(['S2']);
  });
});

describe('кнопки и клавиши', () => {
  beforeEach(fresh);

  it('без счётчика «(N)»; «↷ Вернуть» неактивна, пока нечего вернуть', () => {
    const html = renderToStaticMarkup(createElement(RunControls));
    expect(html).not.toMatch(/↶ \(\d+\)/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>↷ Вернуть<\/button>/);
    // активность по глубине — CDP (SSR zustand отдаёт начальное состояние стора)
  });

  it('Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y по физической клавише (русская раскладка тоже)', () => {
    const k = (code: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) =>
      undoHotkey({ code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
    expect(k('KeyZ', { ctrlKey: true })).toBe('undo');
    expect(k('KeyZ', { metaKey: true })).toBe('undo');
    expect(k('KeyZ', { ctrlKey: true, shiftKey: true })).toBe('redo');
    expect(k('KeyY', { ctrlKey: true })).toBe('redo');
    expect(k('KeyY', { ctrlKey: true, shiftKey: true })).toBeNull();
    expect(k('KeyZ')).toBeNull();
    expect(k('KeyZ', { ctrlKey: true, altKey: true })).toBeNull();
    expect(k('KeyX', { ctrlKey: true })).toBeNull();
  });

  it('в поле ввода Ctrl+Z — отмена набранного, не сети', () => {
    expect(isTextTarget({ tagName: 'input' } as never)).toBe(true);
    expect(isTextTarget({ tagName: 'TEXTAREA' } as never)).toBe(true);
    expect(isTextTarget({ tagName: 'SELECT' } as never)).toBe(true);
    expect(isTextTarget({ tagName: 'DIV', isContentEditable: true } as never)).toBe(true);
    expect(isTextTarget({ tagName: 'DIV', isContentEditable: false } as never)).toBe(false);
    expect(isTextTarget(null)).toBe(false);
  });
});
