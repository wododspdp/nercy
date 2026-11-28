/**
 * The variable system — the junction with the screen and the store: a strict list,
 * a passport editor with on-the-fly unit checks, value entry at the target,
 * projection onto the same id, the life cycle of variable values (save/load, undo,
 * export) — the same as for layer values.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSandboxStore } from '../../sandbox-store.js';
import { db, saveNetWithLayers } from '../../db.js';
import { layerKey } from '../../logic/layers/types.js';
import { SANDBOX_SINK, type SandboxNet } from '../../logic/sandbox.js';
import type { InputRecord, VarDef } from '../../logic/vars/types.js';
import { buildModel, computeAll, inputsOf } from '../../logic/vars/engine.js';
import { instKey } from '../../logic/vars/graph.js';
import { StrictListView, VarEditorView, checkDraft, InputEditorView, TargetVarsView, ReferenceSeedsView, DesignerErrorBoundary, FormulaRowView, DefaultsView } from './vars-ui.js';
import { displayOf } from '../../logic/vars/engine.js';
import { VarsTray } from './vars-ui.js';
import { visibleText } from '../Why.js';

const flat = (el: ReturnType<typeof createElement>): string => visibleText(renderToStaticMarkup(el)).replace(/\s+/g, ' ');
const S = () => useSandboxStore.getState();
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5)); };

const net2: SandboxNet = {
  source: { lambda: 0.5, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
const v = (d: Partial<VarDef> & Pick<VarDef, 'id' | 'unit' | 'scope' | 'kind'>): VarDef => ({ name: d.id, meaning: '', ...d });
const VARS: VarDef[] = [
  v({ id: 'step_time', name: 'Время шага', unit: 'ч', scope: 'node', kind: 'input' }),
  v({ id: 'hour_cost', name: 'Цена часа', unit: 'деньги/ч', scope: 'system', kind: 'input' }),
  v({ id: 'step_cost', name: 'Цена шага', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time * hour_cost' }),
];
const num = (x: number, sources: InputRecord['sources'] = []): InputRecord => ({ value: { kind: 'number', value: x }, sources });

function engineFor(inputs: Record<string, InputRecord>) {
  const model = buildModel(VARS, net2);
  const recs = new Map(Object.entries(inputs));
  return { model, inputs: recs, vals: computeAll(model, recs) };
}

describe('строгий список и редактор паспорта', () => {
  it('группы по измерению и области; ошибка паспорта и дубль помечены', () => {
    const model = buildModel([...VARS,
      v({ id: 'bad', name: 'Плохая', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time + hour_cost' }),
      v({ id: 'step_cost2', name: 'Цена шага 2', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'hour_cost * step_time' })], net2);
    const t = flat(createElement(StrictListView, { model, selected: null, onSelect: () => {} }));
    expect(t).toContain('деньги · узел');
    expect(t).toContain('время · узел');
    expect(t).toContain('⛔ unit-mismatch');
    expect(t).toContain('⚠ дубль');
  });

  it('«часы + деньги» ловится при вводе формулы, сохранить нельзя', () => {
    const bad = v({ id: 'x', name: 'X', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time + hour_cost' });
    expect(checkDraft(bad, VARS, net2)).toMatch(/время|деньги/);
    const html = renderToStaticMarkup(createElement(VarEditorView, { initial: bad, others: VARS, net: net2, onSave: () => {} }));
    expect(html).toMatch(/<button class="primary" disabled=""/);
  });

  it('верный паспорт проходит; id проверяется', () => {
    expect(checkDraft(v({ id: 'ok_one', name: 'Ок', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time * hour_cost' }), VARS, net2)).toBeNull();
    expect(checkDraft(v({ id: 'Плохо', name: 'X', unit: 'ч', scope: 'node', kind: 'input' }), VARS, net2)).toMatch(/id/);
  });
});

describe('значения у цели: проекция на тот же id', () => {
  it('ввод у S2 даёт число формулы у S2, а у S1 — «нет значения»', () => {
    const engine = engineFor({ 'step_time@S2': num(2), 'hour_cost@@system': num(50) });
    // visibleText cuts <details> out whole — the section is open, so we read the markup
    const s2 = renderToStaticMarkup(createElement(TargetVarsView, { engine, scope: 'node', target: 'S2', onInput: () => {} }));
    const s1 = renderToStaticMarkup(createElement(TargetVarsView, { engine, scope: 'node', target: 'S1', onInput: () => {} }));
    expect(s2).toContain('100 деньги');
    expect(s1).toContain('⛔ missing-input');
  });

  it('уверенность из источников: один — черновик, лог — подтверждено', () => {
    const def = VARS[0]!;
    expect(flat(createElement(InputEditorView, { def, rec: num(1, [{ kind: 'interview' }]), onChange: () => {} }))).toContain('черновик');
    expect(flat(createElement(InputEditorView, { def, rec: num(1, [{ kind: 'log' }]), onChange: () => {} }))).toContain('подтверждено');
  });

  it('справочник предлагает переменные и помечает взятые', () => {
    const t = flat(createElement(ReferenceSeedsView, { existing: new Set(['m_wip']), onAdopt: () => {}, query: 'wip', onQuery: () => {} }));
    expect(t).toContain('Из справочника');
    expect(t).toMatch(/в модели|взять/);
  });

  it('лоток «🧮 Переменные» (нижняя панель Проектировщика)', () => {
    expect(flat(createElement(DesignerErrorBoundary, null, createElement(VarsTray)))).toContain('Строгий список');
  });
});

describe('стор: каталог и значения переменных — тот же жизненный цикл, что у слоёв', () => {
  beforeEach(async () => {
    S().reset();
    useSandboxStore.setState({ layerValues: {}, layerUndo: [], systemId: 'draft', undoStack: [], variables: [] });
    await db.layerValues.clear();
    await db.sandboxNets.clear();
    await db.variables.clear();
    for (const d of VARS) S().upsertVariable(d);
  });

  const computed = (varId: string, target: string): unknown => {
    const s = S();
    const model = buildModel(s.variables, s.net);
    return computeAll(model, inputsOf(s.layerValues, s.systemId)).get(instKey({ varId, target }));
  };

  it('Ф4: «💾» черновика ПЕРЕНОСИТ значения; «💾» сохранённой сети под другим именем — КОПИРУЕТ', async () => {
    S().setVarInput('step_time', 'S1', num(3));
    await S().saveNet('A');
    expect(inputsOf(S().layerValues, 'draft').size).toBe(0);
    expect(inputsOf(S().layerValues, 'net:A').has('step_time@S1')).toBe(true);
    S().setVarInput('step_time', 'S1', num(5));
    await S().saveNet('B');
    expect(S().systemId).toBe('net:B');
    expect(inputsOf(S().layerValues, 'net:A').has('step_time@S1')).toBe(true);
    expect(inputsOf(S().layerValues, 'net:B').has('step_time@S1')).toBe(true);
  });

  it('Ф4 (ревью MED-1): старая сеть с параллельными рёбрами — значение «S1>SINK» без цели не остаётся призраком и названо', async () => {
    const old: SandboxNet = {
      source: { lambda: 0.5, cv: 1, route: 'S1', classes: [{ id: 'a', share: 0.5, priority: 0 }, { id: 'b', share: 0.5, priority: 1 }] },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1, classes: ['a'] }, { to: SANDBOX_SINK, prob: 1, classes: ['b'] }] }],
    };
    const sys = 'net:old';
    await saveNetWithLayers({ name: 'old', net: old, positions: {}, ts: 1 }, sys, [
      { key: layerKey(sys, 'finance', 'S1>SINK'), systemId: sys, layerId: 'finance', targetId: 'S1>SINK', fields: { unitCost: 5 }, ts: 1 },
    ]);
    await S().loadNet('old');
    expect(Object.keys(S().layerValues).filter((k) => k.includes('S1%3ESINK') || k.includes('S1>SINK'))).toEqual([]);
    expect(S().message).toMatch(/1 записей значений без цели/);
  });

  it('каталог пишется на диск сразу', async () => {
    await settle();
    expect((await db.variables.toArray()).map((x) => x.id).sort()).toEqual(['hour_cost', 'step_cost', 'step_time']);
  });

  it('изменил ввод — формула пересчитана', () => {
    S().setVarInput('step_time', 'S1', num(2));
    S().setVarInput('hour_cost', '@system', num(10));
    expect(computed('step_cost', 'S1')).toBe(20);
    S().setVarInput('hour_cost', '@system', num(30));
    expect(computed('step_cost', 'S1')).toBe(60);
  });

  it('💾 → сброс → 📂: значения переменных возвращаются с сетью', async () => {
    S().setVarInput('step_time', 'S1', num(3));
    S().setVarInput('hour_cost', '@system', num(10));
    await S().saveNet('V');
    S().reset();
    expect(computed('step_cost', 'S1')).not.toBe(30);
    await S().loadNet('V');
    expect(computed('step_cost', 'S1')).toBe(30);
  });

  it('удалённый узел теряет значения переменных; «↶» возвращает', () => {
    S().addStation('S1');
    S().setVarInput('step_time', 'S2', num(4));
    S().removeStation('S2');
    S().addStation('S1'); // the same id S2
    expect(inputsOf(S().layerValues, S().systemId).has('step_time@S2')).toBe(false);
    S().undo(); // undo of the addition
    S().undo(); // undo of the removal
    expect(inputsOf(S().layerValues, S().systemId).get('step_time@S2')?.value).toEqual({ kind: 'number', value: 4 });
  });

  it('значения переменных едут в JSON-выгрузке', () => {
    S().setVarInput('hour_cost', '@system', num(7));
    const j = JSON.parse(S().exportJson());
    expect(Object.keys(j.layers.vars)).toEqual(['@system']);
  });
});

describe('аудит фазы 3: интерфейс', () => {
  it('новая переменная с занятым id — ошибка, а правка своей — нет', () => {
    const dup = v({ id: 'step_time', name: 'Другая', unit: 'деньги', scope: 'system', kind: 'input' });
    expect(checkDraft(dup, VARS, net2, true)).toMatch(/занят/);
    expect(checkDraft(VARS[0]!, VARS, net2, false)).toBeNull();
  });

  it('три точки с «типичным» вне диапазона — видимая ошибка у поля', () => {
    const rec: InputRecord = { value: { kind: 'range', range: { best: 1, typical: 9, worst: 3 } }, sources: [] };
    expect(renderToStaticMarkup(createElement(InputEditorView, { def: VARS[0]!, rec, onChange: () => {} }))).toMatch(/⛔/);
  });

  it('ввод в старой единице показан ПЕРЕСЧИТАННЫМ в единицу паспорта и подписан', () => {
    const rec: InputRecord = { value: { kind: 'range', range: { best: 30, typical: 60, worst: 90 } }, sources: [], unit: 'мин' };
    const html = renderToStaticMarkup(createElement(InputEditorView, { def: VARS[0]!, rec, onChange: () => {} }));
    expect(html).toContain('введено в «мин», пересчитано');
    expect(html).toMatch(/value="0\.5"/); // 30 min → 0.5 h
    expect(html).toMatch(/value="1\.5"/); // 90 min → 1.5 h
  });

  it('граница ошибок ловит упавший кусок и называет ошибку', () => {
    const Boom = (): JSX.Element => { throw new Error('бум'); };
    // a server render does not trigger boundaries — check the mechanism itself
    expect(DesignerErrorBoundary.getDerivedStateFromError(new Error('бум'))).toEqual({ error: 'бум' });
    void Boom;
  });

  it('раскрытое «почему» показывает формулу и входы, но Монте-Карло не считает без кнопки', () => {
    const range: InputRecord = { value: { kind: 'range', range: { best: 1, typical: 2, worst: 4 } }, sources: [] };
    const engine = engineFor({ 'step_time@S2': range, 'hour_cost@@system': num(50) });
    const key = 'step_cost@S2';
    const html = renderToStaticMarkup(createElement(FormulaRowView, {
      engine, def: VARS[2]!, instance: key, computed: displayOf(engine.model, key, engine.vals), initialOpen: true,
    }));
    expect(html).toContain('step_time * hour_cost');
    expect(html).toContain('посчитать P50');
    expect(html).not.toContain('Три точки →');
  });

  it('число формулы кликается, Монте-Карло не считается без запроса', () => {
    const engine = engineFor({ 'step_time@S2': num(2), 'hour_cost@@system': num(50) });
    const html = renderToStaticMarkup(createElement(TargetVarsView, { engine, scope: 'node', target: 'S2', onInput: () => {} }));
    expect(html).toContain('почему такое число');
    expect(html).not.toContain('P50');
  });
});

describe('аудит фазы 3: стор', () => {
  beforeEach(async () => {
    S().reset();
    useSandboxStore.setState({ layerValues: {}, layerUndo: [], systemId: 'draft', undoStack: [], variables: [] });
    for (const d of VARS) S().upsertVariable(d);
  });

  it('удаление паспорта обратимо: значения остаются; стираются только явно и только поле переменной', () => {
    S().setVarInput('step_time', 'S1', num(5));
    S().setVarInput('hour_cost', '@system', num(9));
    S().setLayerField('finance', 'S1', 'step_time', 3); // a field of another layer with the same name
    S().removeVariable('step_time');
    expect(inputsOf(S().layerValues, S().systemId).has('step_time@S1')).toBe(true);
    S().wipeVarInputs('step_time');
    const ins = inputsOf(S().layerValues, S().systemId);
    expect(ins.has('step_time@S1')).toBe(false);
    expect(ins.has('hour_cost@@system')).toBe(true);
    expect(S().layerValues['draft|finance|S1']).toEqual({ step_time: 3 });
  });

  it('значения человека и ребра переживают правку сети и отсекаются, когда цель пропала', () => {
    S().addStation('S1');
    S().addResource();
    const person = S().net.resources![0]!.id;
    S().setVarInput('hour_cost', person, num(1));
    S().setVarInput('hour_cost', 'S1>S2', num(2));
    S().setSource({ lambda: 0.4 });
    let ins = inputsOf(S().layerValues, S().systemId);
    expect(ins.has(`hour_cost@${person}`)).toBe(true);
    expect(ins.has('hour_cost@S1>S2')).toBe(true);
    S().removeResource(person);
    ins = inputsOf(S().layerValues, S().systemId);
    expect(ins.has(`hour_cost@${person}`)).toBe(false);
    S().undo();
    expect(inputsOf(S().layerValues, S().systemId).has(`hour_cost@${person}`)).toBe(true);
  });
});

describe('повторный аудит фазы 3: замки на местах применения', () => {
  it('редактор новой переменной: занятый id запрещает сохранение (вызов checkDraft с isNew)', () => {
    const html = renderToStaticMarkup(createElement(VarEditorView, {
      initial: v({ id: 'step_time', name: 'Другая', unit: 'деньги', scope: 'system', kind: 'input' }),
      isNew: true, others: VARS, net: net2, onSave: () => {},
    }));
    expect(html).toContain('уже занят');
    expect(html).toMatch(/<button class="primary" disabled=""/);
  });

  it('редактор предупреждает о значениях, оставшихся от удалённой переменной с этим id', () => {
    const html = renderToStaticMarkup(createElement(VarEditorView, {
      initial: v({ id: 'old_x', name: 'X', unit: 'ч', scope: 'node', kind: 'input' }),
      isNew: true, others: VARS, net: net2, onSave: () => {}, leftovers: () => 2, onWipe: () => {},
    }));
    expect(html).toContain('остались значения прежней переменной (2)');
  });

  it('инспектор и лоток переменных обёрнуты границей ошибок', async () => {
    const { readFileSync } = await import('node:fs');
    const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const panel = strip(readFileSync(new URL('./DesignerPanel.tsx', import.meta.url), 'utf8'));
    expect(panel).toMatch(/<DesignerErrorBoundary><DesignerInspector [\s\S]*?\/><\/DesignerErrorBoundary>/);
    // the live variables tray is in the bottom panel of DesignerPanel
    expect(panel).toMatch(/<DesignerErrorBoundary><VarsTray \/><\/DesignerErrorBoundary>/);
  });
});

describe('значение по умолчанию на экране (решение владельца 29.09)', () => {
  it('узел без своего значения показывает «по умолчанию», лоток — редактор умолчаний', () => {
    const engine = engineFor({ 'step_time@@system': num(3), 'hour_cost@@system': num(10) });
    const node = renderToStaticMarkup(createElement(TargetVarsView, { engine, scope: 'node', target: 'S1', onInput: () => {} }));
    expect(node).toContain('по умолчанию: 3 ч');
    expect(node).toContain('30 деньги'); // the node formula is computed from the default
    const defs = renderToStaticMarkup(createElement(DefaultsView, { engine, onInput: () => {} }));
    expect(defs).toContain('По умолчанию');
    expect(defs).toContain('Время шага');
    expect(defs).not.toContain('Цена часа'); // a system variable is not a "default", it is the system itself
  });
});

describe('процент — формат показа доли (решение 30.09)', () => {
  const P = v({ id: 'p', name: 'Наценка', unit: '%', scope: 'system', kind: 'input' });
  it('хранится 0.2 — в поле ввода 20; формула показывает «80 %»', () => {
    const html = renderToStaticMarkup(createElement(InputEditorView, { def: P, rec: num(0.2), onChange: () => {} }));
    expect(html).toMatch(/value="20"/);
    const model = buildModel([P, v({ id: 'q', name: 'Остаток', unit: '%', scope: 'system', kind: 'formula', expr: '1 - p' })], net2);
    const recs = new Map([['p@@system', num(0.2)]]);
    const engine = { model, inputs: recs, vals: computeAll(model, recs) };
    const t = renderToStaticMarkup(createElement(TargetVarsView, { engine, scope: 'system', target: '@system', onInput: () => {} }));
    expect(t).toContain('80 %');
  });
});

