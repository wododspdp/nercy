/** Transition shares: editing edges in the Designer removes the share mark when the edge no longer exists. */
import { describe, it, expect, beforeEach } from 'vitest';
import { useSandboxStore } from '../sandbox-store.js';
import type { SandboxNet } from './sandbox.js';

const two = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, route: 'A' },
  stations: [
    { id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 0.7 }, { to: 'A', prob: 0.3 }] },
    { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
  ],
});

describe('Б2: метка доли и правка рёбер', () => {
  beforeEach(() => { useSandboxStore.setState({ net: two(), message: '' }); });
  const id = (): string => useSandboxStore.getState().net.stations[0]!.id;

  it('удаление ребра снимает метку его доли; метка другого ребра остаётся', () => {
    const s = useSandboxStore.getState();
    s.setParamMark(`${id()}.to.SINK`, { tag: 'interview', lo: 0.5, hi: 0.9 });
    s.setParamMark(`${id()}.to.${id()}`, { tag: 'assumed' });
    expect(Object.keys(useSandboxStore.getState().net.params ?? {})).toHaveLength(2);
    useSandboxStore.getState().removeEdge(id(), 1);
    const p = useSandboxStore.getState().net.params ?? {};
    expect(p[`${id()}.to.${id()}`]).toBeUndefined();
    expect(p[`${id()}.to.SINK`]?.tag).toBe('interview');
  });

  it('смена цели ребра снимает метку прежнего перехода', () => {
    useSandboxStore.getState().setParamMark(`${id()}.to.SINK`, { tag: 'interview' });
    useSandboxStore.getState().setEdge(id(), 0, { to: 'B' });
    expect(useSandboxStore.getState().net.stations[0]!.out[0]!.to).toBe('B');
    expect(useSandboxStore.getState().net.params?.[`${id()}.to.SINK`]).toBeUndefined();
  });

  it('правка доли без смены цели метку не снимает (она станет «условно» через привязку к числу)', () => {
    useSandboxStore.getState().setParamMark(`${id()}.to.SINK`, { tag: 'measured', sources: [{ kind: 'observation', role: 'диспетчер' }] });
    useSandboxStore.getState().setEdge(id(), 0, { prob: 0.6 });
    expect(useSandboxStore.getState().net.params?.[`${id()}.to.SINK`]?.tag).toBe('measured');
  });
});

/**
 * A step TEMPORARILY has two edges to one target ("+ edge" adds {SINK, 0}). The mark was set when
 * there was one edge — its owner is the edge that has led to the target longer (the new one gets a new key). Editing a FOREIGN edge
 * does not remove the mark; retargeting/removing the owner does (the mark does not move to the edge with share 0).
 */
describe('Б2: метка доли, когда в цель временно два ребра', () => {
  const three = (): SandboxNet => ({
    source: { lambda: 0.5, cv: 1, route: 'A' },
    stations: [
      { id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 0.7 }, { to: 'B', prob: 0.3 }] },
      { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
    ],
  });
  const S = () => useSandboxStore.getState();
  const mark = () => S().net.params?.['A.to.SINK'];
  beforeEach(() => {
    useSandboxStore.setState({ net: three(), message: '', undoStack: [], redoStack: [] });
    // as in real use: the network went through the store (edge keys assigned) — then the mark is set
    S().setEdge('A', 0, { prob: 0.7 });
    S().setParamMark('A.to.SINK', { tag: 'interview', lo: 0.5, hi: 0.9 });
    useSandboxStore.setState({ undoStack: [], redoStack: [] });
  });

  it('+ ребро и правка доли НОВОГО ребра — метка живого ребра цела; удаление нового — цела и снова однозначна', () => {
    S().addEdge('A');
    S().setEdge('A', 2, { prob: 0.1 });
    expect(mark()?.tag).toBe('interview');
    S().removeEdge('A', 2);
    expect(mark()?.tag).toBe('interview');
    expect(S().net.stations[0]!.out.map((e) => e.to)).toEqual(['SINK', 'B']);
  });

  it('«смена» цели на ту же самую — не смена: метка цела', () => {
    S().setEdge('A', 0, { to: 'SINK', prob: 0.6 });
    expect(mark()?.tag).toBe('interview');
  });

  it('+ ребро и перецелить НОВОЕ ребро — метка старого цела', () => {
    S().addEdge('A');
    S().setEdge('A', 2, { to: 'B' });
    expect(mark()?.tag).toBe('interview');
  });

  it('MED-5: + ребро и перецелить СТАРОЕ (помеченное) — метка снята, а не переехала на новое с долей 0', () => {
    S().addEdge('A');
    S().setEdge('A', 0, { to: 'B' });
    expect(S().net.stations[0]!.out.filter((e) => e.to === 'SINK').map((e) => e.prob)).toEqual([0]);
    expect(mark()).toBeUndefined();
  });

  it('+ ребро и удалить СТАРОЕ (помеченное) — метка снята', () => {
    S().addEdge('A');
    S().removeEdge('A', 0);
    expect(mark()).toBeUndefined();
  });

  it('смена цели единственного ребра снимает метку, ↶ её возвращает', () => {
    S().setEdge('A', 0, { to: 'B' });
    expect(mark()).toBeUndefined();
    S().undo();
    expect(S().net.stations[0]!.out[0]!.to).toBe('SINK');
    expect(mark()?.tag).toBe('interview');
  });

  it('удаление единственного ребра снимает метку, ↶ её возвращает', () => {
    S().removeEdge('A', 0);
    expect(mark()).toBeUndefined();
    S().undo();
    expect(mark()?.tag).toBe('interview');
  });

  it('снятие повтора снимает метку самопетли; метка выхода вперёд цела', () => {
    S().setRetryLoop('A', 0.2, 3, 0);
    S().setParamMark('A.to.A', { tag: 'assumed' });
    S().removeRetryLoop('A');
    expect(S().net.params?.['A.to.A']).toBeUndefined();
    expect(mark()?.tag).toBe('interview');
  });
});

describe('аудит a19dd77: два ребра в одну цель временно — метка доли не теряется', () => {
  it('↶ в состояние с двумя рёбрами и правка через редьюсер (addStation) метку сохраняют', () => {
    useSandboxStore.setState({ undoStack: [], redoStack: [], message: '', net: {
      source: { lambda: 0.5, cv: 1, route: 'A' },
      stations: [
        { id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 0.7 }, { to: 'B', prob: 0.3 }] },
        { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      ] } });
    const S = () => useSandboxStore.getState();
    S().setParamMark('A.to.SINK', { tag: 'interview', lo: 0.5, hi: 0.9 });
    S().addEdge('A');
    S().setEdge('A', 2, { prob: 0.1 });
    S().undo();
    expect(S().net.params?.['A.to.SINK']?.tag).toBe('interview');
    S().undo();
    expect(S().net.params?.['A.to.SINK']?.tag).toBe('interview');
    S().addEdge('A');
    S().addStation('B');
    expect(S().net.params?.['A.to.SINK']?.tag).toBe('interview');
  });
  it('импорт: неоднозначная метка доли названа в предупреждении, а не молча', async () => {
    const { importSandbox, exportSandbox } = await import('./sandbox.js');
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1, route: 'A', classes: [{ id: 'X', share: 0.5, priority: 1 }, { id: 'Y', share: 0.5, priority: 2 }] },
      stations: [{ id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 0.5, classes: ['X'] }, { to: 'SINK', prob: 0.5, classes: ['Y'] }] }],
      params: { 'A.to.SINK': { tag: 'assumed', lo: 0.2, hi: 0.6 } },
    };
    const r = importSandbox(exportSandbox(net));
    expect(r.warnings.some((w) => /^метки долей переходов: A\.to\.SINK — /.test(w))).toBe(true);
  });
});
