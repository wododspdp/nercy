/**
 * Frame and versions — store acceptance on a real Dexie (fake-indexeddb):
 * save ×3 → a journal of 3 → rollback to the 2nd → the diff matches a manual check;
 * after a reload the history is in place.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { useSandboxStore } from '../../sandbox-store.js';
import { db } from '../../db.js';
import type { InputRecord, VarDef } from '../../logic/vars/types.js';
import { buildModel, computeAll, inputsOf } from '../../logic/vars/engine.js';
import { instKey } from '../../logic/vars/graph.js';
import { commitLog, refKey, MAIN_BRANCH } from '../../logic/versions.js';

const S = () => useSandboxStore.getState();
const v = (d: Partial<VarDef> & Pick<VarDef, 'id' | 'unit' | 'scope' | 'kind'>): VarDef => ({ name: d.id, meaning: '', ...d });
const VARS: VarDef[] = [
  v({ id: 'step_time', unit: 'ч', scope: 'node', kind: 'input' }),
  v({ id: 'hour_cost', unit: 'деньги/ч', scope: 'system', kind: 'input' }),
  v({ id: 'step_cost', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time * hour_cost' }),
];
const num = (x: number): InputRecord => ({ value: { kind: 'number', value: x }, sources: [] });
const computed = (varId: string, target: string): unknown =>
  computeAll(buildModel(S().variables, S().net), inputsOf(S().layerValues, S().systemId)).get(instKey({ varId, target }));
const log = () => {
  const h = S().history!;
  return commitLog(h.commits, h.refs.find((r) => r.key === refKey(h.systemId, 'branch', MAIN_BRANCH))?.commit);
};

describe('версии в сторе', () => {
  beforeEach(async () => {
    S().reset();
    useSandboxStore.setState({ layerValues: {}, layerUndo: [], systemId: 'draft', undoStack: [], variables: [], history: null });
    await Promise.all([db.layerValues.clear(), db.sandboxNets.clear(), db.variables.clear(), db.commits.clear(), db.snapshots.clear(), db.refs.clear()]);
    for (const d of VARS) S().upsertVariable(d);
  });

  it('«💾»×3 → журнал из 3 с «зачем» и «что»; откат ко 2-й — новый коммит с её снимком; диф = ручная сверка', async () => {
    S().setVarInput('step_time', 'S1', num(2));
    S().setVarInput('hour_cost', '@system', num(10));
    await S().saveNet('Цех', 'первая');
    S().addStation(null); // S2
    await S().saveNet('Цех', 'добавили шаг');
    S().setVarInput('step_time', 'S1', num(5));
    await S().saveNet('Цех', 'дольше S1');

    const l3 = log();
    expect(l3.map((c) => c.why)).toEqual(['дольше S1', 'добавили шаг', 'первая']);
    expect(l3[2]!.what).toBe('первая версия');
    expect(l3[1]!.what).toMatch(/^узлы \+1/);
    expect(l3[0]!.what).toBe('значения ~1, цифры ~2');

    // the 2 → 3 diff is checked by hand: only the input of S1 changed (2 → 5), the formula 20 → 50
    const d = await S().diffVersions(l3[1]!.id, l3[0]!.id);
    expect(d.nodes).toEqual({ added: [], removed: [], changed: [] });
    expect(d.values.map((x) => `${x.id}.${x.field}`)).toEqual(['vars|S1.step_time']);
    expect(d.figures.filter((f) => f.id.endsWith('@S1')).map((f) => [f.id, f.from, f.to]))
      .toEqual([['step_cost@S1', 20, 50], ['step_time@S1', 2, 5]]);

    await S().rollbackTo(l3[1]!.id);
    const l4 = log();
    expect(l4).toHaveLength(4);
    expect(l4[0]!.revertOf).toBe(l3[1]!.id);
    expect(l4[0]!.snapshot).toBe(l3[1]!.snapshot);
    expect(l4[0]!.why).toMatch(/^↶ откат к версии/);
    expect(computed('step_cost', 'S1')).toBe(20);
    expect(S().net.stations.map((s) => s.id)).toEqual(['S1', 'S2']);
  });

  it('перезагрузка (сброс стора, 📂) — история на месте', async () => {
    S().setVarInput('step_time', 'S1', num(2));
    await S().saveNet('Цех', 'а');
    await S().saveNet('Цех', 'б');
    S().reset();
    useSandboxStore.setState({ history: null });
    await S().loadNet('Цех');
    await S().refreshHistory();
    expect(log().map((c) => c.why)).toEqual(['б', 'а']);
  });

  it('метка с периодом данных; «с» позже «по» — отказ; у черновика истории нет', async () => {
    await S().saveNet('Цех', 'а');
    const id = log()[0]!.id;
    await S().tagVersion(id, 'диагноз v1', { from: '2026-07-01', to: '2026-09-30' });
    expect(S().history!.refs.find((r) => r.kind === 'tag')).toMatchObject({ name: 'диагноз v1', commit: id, period: { from: '2026-07-01', to: '2026-09-30' } });
    await S().tagVersion(id, 'кривая', { from: '2026-09-30', to: '2026-07-01' });
    expect(S().message).toMatch(/позже/);
    S().reset();
    await S().refreshHistory();
    expect(S().history).toBeNull();
  });

  it('«💾» без «зачем» — сохраняется, но это видно', async () => {
    await S().saveNet('Цех');
    expect(S().message).toMatch(/без «зачем»/);
  });

  it('откат не возвращает счётчики id: после отката к версии без S2 новая станция — S3', async () => {
    await S().saveNet('Цех', 'одна станция');
    const first = log()[0]!.id;
    S().addStation(null);
    await S().saveNet('Цех', 'две');
    await S().rollbackTo(first);
    expect(S().net.stations.map((s) => s.id)).toEqual(['S1']);
    S().addStation(null);
    expect(S().net.stations.map((s) => s.id)).toEqual(['S1', 'S3']);
  });

  it('ревью MED-3: удалили сеть — новая с тем же именем начинает историю с нуля; старая голова — в архивной метке', async () => {
    await S().saveNet('Цех', 'v1');
    await S().saveNet('Цех', 'v2');
    await S().deleteNet('Цех');
    S().reset();
    await S().saveNet('Цех', 'новая');
    const l = log();
    expect(l.map((c) => c.why)).toEqual(['новая']);
    expect(l[0]!.parents).toEqual([]);
    expect(S().history!.refs.some((r) => r.kind === 'tag' && r.name.startsWith('удалена '))).toBe(true);
    expect(await db.commits.count()).toBe(3); // the commits are not deleted
  });

  it('ревью MED-4: откат снимает вводы, которых не было в версии, — и говорит об этом', async () => {
    S().setVarInput('step_time', 'S1', num(2));
    await S().saveNet('Цех', 'v1');
    const v1 = log()[0]!.id;
    S().setVarInput('hour_cost', '@system', num(7));
    await S().saveNet('Цех', 'v2');
    await S().rollbackTo(v1);
    expect(S().message).toMatch(/снято 1 значений/);
    expect(computed('hour_cost', '@system')).not.toBe(7);
  });

  it('ревью LOW-6: «💾» сообщает успех/отказ результатом', async () => {
    expect(await S().saveNet('')).toBe(false);
    expect(await S().saveNet('Цех', 'а')).toBe(true);
  });

  it('ревью LOW-7: занятое имя метки на другой версии — отказ, не перезапись', async () => {
    await S().saveNet('Цех', 'а');
    await S().saveNet('Цех', 'б');
    const [b, a] = log();
    await S().tagVersion(a!.id, 'диагноз');
    await S().tagVersion(b!.id, 'диагноз');
    expect(S().message).toMatch(/уже стоит на другой версии/);
    expect(S().history!.refs.find((r) => r.kind === 'tag' && r.name === 'диагноз')!.commit).toBe(a!.id);
  });
});
