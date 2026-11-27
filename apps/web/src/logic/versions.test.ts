/**
 * A model snapshot, the commit graph, the semantic diff — acceptance locks
 * ("snapshot → restore → snapshot = the same canonicalJson"; the diff = a manual reconciliation).
 */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, ensureEdgeKeys, addStation, type SandboxNet } from './sandbox.js';
import type { VarDef } from './vars/types.js';
import { encodeInput } from './vars/engine.js';
import { layerKey } from './layers/types.js';
import { parseKeyFor } from './layers/values.js';
import {
  takeSnapshot, snapshotValues, snapshotHash, snapshotCanonical, makeCommit, commitLog, commitLogReport,
  semanticDiff, diffSummary, SNAPSHOT_SYSTEM,
} from './versions.js';

const net = (): SandboxNet => ensureEdgeKeys({
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, buffer: Infinity, out: [{ to: SANDBOX_SINK, prob: 1 }] } as never,
  ],
});

const VARS: VarDef[] = [
  { id: 'step_time', name: 'Время шага', meaning: '', unit: 'ч', scope: 'node', kind: 'input' },
  { id: 'hour_cost', name: 'Час', meaning: '', unit: 'деньги/ч', scope: 'system', kind: 'input' },
  { id: 'step_cost', name: 'Цена шага', meaning: '', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time * system.hour_cost' },
];

const inp = (v: number): string => encodeInput({ value: { kind: 'number', value: v }, sources: [] });

function state(sys: string, t: number, cost: number): { net: SandboxNet; variables: VarDef[]; layerValues: Record<string, Record<string, string>>; systemId: string } {
  return {
    net: net(),
    variables: VARS,
    systemId: sys,
    layerValues: {
      [layerKey(sys, 'vars', 'S1')]: { step_time: inp(t) },
      [layerKey(sys, 'vars', '@system')]: { hour_cost: inp(cost) },
      [layerKey('чужая', 'vars', 'S1')]: { step_time: inp(99) },
    },
  };
}

describe('снимок модели v1', () => {
  it('снимок → восстановление → снимок = тот же canonicalJson и хэш (Infinity не теряется)', () => {
    const s = state('net:A', 2, 10);
    const a = takeSnapshot(s);
    const restored = { net: a.net, variables: a.variables, systemId: 'net:B', layerValues: snapshotValues(a, 'net:B') };
    const b = takeSnapshot(restored);
    expect(snapshotCanonical(b)).toBe(snapshotCanonical(a));
    expect(snapshotHash(b)).toBe(snapshotHash(a));
    expect((a.net.stations[1] as unknown as { buffer: number }).buffer).toBe(Infinity);
  });

  it('в снимок идут значения ТОЛЬКО своей системы, под нейтральным именем', () => {
    const a = takeSnapshot(state('net:A', 2, 10));
    expect(Object.keys(a.values).every((k) => parseKeyFor(SNAPSHOT_SYSTEM, k) !== null)).toBe(true);
    expect(Object.keys(a.values)).toHaveLength(2);
  });

  it('снимок не делит объекты с живой моделью', () => {
    const s = state('net:A', 2, 10);
    const a = takeSnapshot(s);
    s.net.stations[0]!.serviceMean = 7;
    expect(a.net.stations[0]!.serviceMean).toBe(1);
  });

  it('хэш различает ∞ и «не задано» и не зависит от порядка каталога', () => {
    const a = takeSnapshot(state('net:A', 2, 10));
    const b = structuredClone(a);
    delete (b.net.stations[1] as unknown as { buffer?: number }).buffer;
    expect(snapshotHash(b)).not.toBe(snapshotHash(a));
    // JSON carries ∞ as null — without an explicit encoding "∞" and "null" would coincide
    const n = structuredClone(a);
    (n.net.stations[1] as unknown as { buffer: number | null }).buffer = null;
    expect(snapshotHash(n)).not.toBe(snapshotHash(a));
    const c = takeSnapshot({ ...state('net:A', 2, 10), variables: [...VARS].reverse() });
    expect(snapshotHash(c)).toBe(snapshotHash(a));
  });
});

describe('граф коммитов', () => {
  it('«💾»×3 → журнал из 3, новые сверху; откат = новый коммит со старым снимком', () => {
    const c1 = makeCommit({ systemId: 'net:A', parents: [], snapshot: 'h1', why: 'первая', what: '', ts: 1 });
    const c2 = makeCommit({ systemId: 'net:A', parents: [c1.id], snapshot: 'h2', why: 'вторая', what: '', ts: 2 });
    const c3 = makeCommit({ systemId: 'net:A', parents: [c2.id], snapshot: 'h3', why: 'третья', what: '', ts: 3 });
    expect(commitLog([c1, c2, c3], c3.id).map((c) => c.why)).toEqual(['третья', 'вторая', 'первая']);
    const back = makeCommit({ systemId: 'net:A', parents: [c3.id], snapshot: c2.snapshot, why: 'откат', what: '', ts: 4, revertOf: c2.id });
    const log = commitLog([c1, c2, c3, back], back.id);
    expect(log).toHaveLength(4);
    expect(log[0]!.snapshot).toBe('h2');
  });

  it('id коммита детерминирован содержимым; разное «зачем» — разный id', () => {
    const a = makeCommit({ systemId: 's', parents: [], snapshot: 'h', why: 'x', what: '', ts: 1 });
    expect(makeCommit({ systemId: 's', parents: [], snapshot: 'h', why: 'x', what: '', ts: 1 }).id).toBe(a.id);
    expect(makeCommit({ systemId: 's', parents: [], snapshot: 'h', why: 'y', what: '', ts: 1 }).id).not.toBe(a.id);
  });

  it('дыра или цикл в истории — громкая ошибка, а не обрезанный журнал', () => {
    const c2 = makeCommit({ systemId: 's', parents: ['нет-такого'], snapshot: 'h', why: '', what: '', ts: 2 });
    expect(() => commitLog([c2], c2.id)).toThrow(/повреждена/);
    const loop = { id: 'L', systemId: 's', parents: ['L'], snapshot: 'h', why: '', what: '', ts: 1 };
    expect(() => commitLog([loop], 'L')).toThrow(/цикл/);
  });

  it('«всё или ничего» → локально (01.10): журнал ДО дыры/цикла + причина обрыва (экран показывает и то, и другое)', () => {
    const c1 = makeCommit({ systemId: 's', parents: ['нет-такого'], snapshot: 'h1', why: 'первая', what: '', ts: 1 });
    const c2 = makeCommit({ systemId: 's', parents: [c1.id], snapshot: 'h2', why: 'вторая', what: '', ts: 2 });
    const r = commitLogReport([c1, c2], c2.id);
    expect(r.log.map((c) => c.why)).toEqual(['вторая', 'первая']);
    expect(r.broken).toMatch(/нет коммита нет-такого.*повреждена/);
    const loop = { id: 'L', systemId: 's', parents: ['L'], snapshot: 'h', why: 'w', what: '', ts: 1 };
    expect(commitLogReport([loop], 'L')).toEqual({ log: [loop], broken: 'история: цикл на коммите L' });
    expect(commitLogReport([c2], undefined)).toEqual({ log: [], broken: null });
  });
});

describe('смысловой диф', () => {
  it('ручная сверка: добавлен узел, изменено время, переписан ввод — и цифра формулы сдвинулась', () => {
    const a = takeSnapshot(state('net:A', 2, 10));
    const s = state('net:A', 3, 10);
    s.net = addStation(s.net, null);
    s.net.stations[0]!.serviceMean = 1.5;
    const b = takeSnapshot(s);
    const d = semanticDiff(a, b);
    expect(d.nodes.added).toEqual(['S3']);
    expect(d.nodes.removed).toEqual([]);
    expect(d.nodes.changed).toEqual([{ id: 'S1', field: 'serviceMean', from: 1, to: 1.5 }]);
    // S2→SINK became S2→S3 (a new key) + a new S3→SINK
    expect(d.edges.removed).toEqual(['e2']);
    expect(d.edges.added.sort()).toEqual(['e3', 'e4']);
    expect(d.values).toEqual([{ id: 'vars|S1', field: 'step_time', from: inp(2), to: inp(3) }]);
    // the new S3 has no input — the diff names this instead of staying silent
    expect(d.figures).toEqual([
      { id: 'step_cost@S1', field: 'значение', from: 20, to: 30 },
      { id: 'step_cost@S3', field: 'значение', from: undefined, to: 'ошибка: missing-input' },
      { id: 'step_time@S1', field: 'значение', from: 2, to: 3 },
      { id: 'step_time@S3', field: 'значение', from: undefined, to: 'ошибка: missing-input' },
    ]);
    expect(diffSummary(d)).toBe('узлы +1 ~1, рёбра +2 −1, значения ~1, цифры ~4');
  });

  it('ревью утра 29.09: цифры в дифе — в единице паспорта, не в каноне (100 → 150.15 ₾/мес)', () => {
    const snap = (x: number) => takeSnapshot({
      net: net(), systemId: 'net:A',
      variables: [{ id: 'rent', name: 'Аренда', meaning: '', unit: 'деньги/мес', scope: 'system', kind: 'input' }],
      layerValues: { [layerKey('net:A', 'vars', '@system')]: { rent: inp(x) } },
    });
    expect(semanticDiff(snap(100), snap(150.15)).figures).toEqual([{ id: 'rent@@system', field: 'значение', from: 100, to: 150.15 }]);
  });

  it('одинаковые снимки — пустой диф; только счётчики — тоже пусто по смыслу узлов', () => {
    const a = takeSnapshot(state('net:A', 2, 10));
    expect(semanticDiff(a, a).empty).toBe(true);
    expect(diffSummary(semanticDiff(a, a))).toBe('без изменений модели');
  });

  it('ревью HIGH-1: правило «верёвки» и происхождение — в дифе, а не «без изменений»', () => {
    const a = takeSnapshot(state('net:A', 2, 10));
    const s = state('net:A', 2, 10);
    s.net = { ...s.net, rules: [{ id: 'R1', watch: { kind: 'wip' }, above: 8, below: 4 }] };
    const d = semanticDiff(a, takeSnapshot(s));
    expect(d.empty).toBe(false);
    expect(d.other.map((c) => `${c.id}.${c.field}`)).toEqual(['сеть.rules']);
    expect(diffSummary(d)).toBe('прочее ~1 (rules)');
    const b2 = { ...a, rules: [{ id: 'правило' }] };
    expect(semanticDiff(a, b2).other.map((c) => `${c.id}.${c.field}`)).toEqual(['снимок.rules']);
  });

  it('переменная: изменён паспорт — названо поле', () => {
    const a = takeSnapshot(state('net:A', 2, 10));
    const b = takeSnapshot({ ...state('net:A', 2, 10), variables: VARS.map((v) => (v.id === 'hour_cost' ? { ...v, name: 'Ставка' } : v)) });
    expect(semanticDiff(a, b).variables.changed).toEqual([{ id: 'hour_cost', field: 'name', from: 'Час', to: 'Ставка' }]);
  });
});
