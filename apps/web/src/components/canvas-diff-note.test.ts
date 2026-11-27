/**
 * 🔴 ПРОВЕРКА 17.09, ЖИВОЙ CHROME: «на холсте ВЫДАЧА c=1, а Сдать засчитала c=2».
 * Замки: (1) предупреждение у кнопки сдачи напечатано и называет расхождение;
 * (2) сквозной путь через ОБА стора — правка на схеме видна как расхождение,
 * перенос его снимает, а решение задачи действительно меняется.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CanvasDiffNote } from './TaskDock.js';
import { applyNetToTask } from './TaskBoundsBar.js';
import { visibleText } from './Why.js';
import { canvasTaskDiff } from '../logic/task-bounds.js';
import { useStore } from '../store.js';
import { useSandboxStore } from '../sandbox-store.js';
import { SyncRunner } from '../logic/runner.js';

const text = (el: ReturnType<typeof createElement>): string => visibleText(renderToStaticMarkup(el)).replace(/\s+/g, ' ');
const noop = (): void => {};

describe('предупреждение у «🏁 Сдать»', () => {
  it('совпадает — ничего не рисуется', () => {
    expect(renderToStaticMarkup(createElement(CanvasDiffNote, { diff: { kind: 'same' }, canApply: true, onApply: noop }))).toBe('');
  });

  it('расхождение названо и предложен перенос', () => {
    const t = text(createElement(CanvasDiffNote, {
      diff: { kind: 'differs', diffs: ['приборы ВЫДАЧА: на схеме 1, сдаётся 2'] }, canApply: true, onApply: noop,
    }));
    expect(t).toContain('Схема не совпадает с тем, что уйдёт в сдачу');
    expect(t).toContain('приборы ВЫДАЧА: на схеме 1, сдаётся 2');
    expect(t).toContain('перенести схему в задачу');
  });

  it('другая задача на схеме — сказано, что сдаётся решение по условию', () => {
    const t = text(createElement(CanvasDiffNote, { diff: { kind: 'changed-problem' }, canApply: true, onApply: noop }));
    expect(t).toContain('уже другая задача');
    expect(t).toContain('сдаёт решение по условию задачи');
  });
});

describe('сквозной путь: схема → расхождение → перенос', () => {
  beforeEach(() => {
    useStore.setState({
      runner: new SyncRunner(), persist: false, task: null, phase: 'build', running: false,
      visible: null, hidden: null, fails: 0, anyWrongDiagnosis: false, selectedNode: null, lastDiagnosis: null,
    });
  });

  it('t1-little-cafe: BAR=2 на схеме при BAR=1 в задаче → расхождение; перенос → совпало и сдаётся BAR=2', async () => {
    await useStore.getState().selectTask('t1-little-cafe');
    const task = useStore.getState().task!;
    useSandboxStore.getState().loadFromTask(task, useStore.getState().config);
    expect(canvasTaskDiff(task, useSandboxStore.getState().net, useStore.getState().config)).toEqual({ kind: 'same' });

    useSandboxStore.getState().updateStation('BAR', { servers: 2 });
    const diff = canvasTaskDiff(task, useSandboxStore.getState().net, useStore.getState().config);
    expect(diff).toEqual({ kind: 'differs', diffs: ['приборы BAR: на схеме 2, сдаётся 1'] });

    expect(applyNetToTask(task, useSandboxStore.getState().net)).toEqual([]);
    expect(useStore.getState().config.servers['BAR']).toBe(2);
    expect(canvasTaskDiff(task, useSandboxStore.getState().net, useStore.getState().config)).toEqual({ kind: 'same' });
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/*
 * Монтирование запирается разбором исходника: SSR-рендер берёт НАЧАЛЬНОЕ
 * состояние zustand-стора (задачи нет), и панель в нём предупреждение не рисует
 * никогда. Комментарии вырезаются до разбора — иначе замок прочитал бы сам себя.
 * Живой пруф монтирования — в браузере (CDP), см. коммит.
 */
describe('предупреждение СМОНТИРОВАНО в панели задачи', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'TaskDock.tsx'), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/\{\s*\}/g, '');
  const body = src.slice(src.indexOf('export function TaskDock('));

  it('TaskDock считает расхождение по ТЕКУЩЕЙ схеме и решению задачи', () => {
    expect(body).toMatch(/canvasTaskDiff\(task, sandboxNet, config\)/);
    expect(body).toMatch(/origin\.taskId === task\.id/);
  });

  it('и рисует его сразу после кнопки «🏁 Сдать»', () => {
    const btn = body.indexOf('🏁 Сдать</button>');
    // рендер БЕЗУСЛОВЕН по отношению к расхождению: только `canvasDiff !== null &&` и сам компонент
    const m = /\{\s*canvasDiff !== null && \(\s*<CanvasDiffNote\s/.exec(body);
    expect(m, 'выражение рендера предупреждения не найдено или обёрнуто в лишнее условие').not.toBeNull();
    const note = m!.index;
    expect(btn).toBeGreaterThan(0);
    expect(note).toBeGreaterThan(btn);
    // между кнопкой и предупреждением нет другой панели
    expect(body.slice(btn, note)).not.toMatch(/<(label|div className="callout)/);
    // итог переноса доезжает до экрана (ревью 17.09)
    expect(body.slice(note)).toMatch(/applyNote=\{applyNote\}/);
    expect(body).toMatch(/setApplyNote\(cut === null/);
  });
});

describe('🔴 итог переноса назван (ревью 17.09)', () => {
  it('урезанный перенос объясняет, почему расхождение осталось', () => {
    const t = text(createElement(CanvasDiffNote, {
      diff: { kind: 'differs', diffs: ['приборы BAR: на схеме 9, сдаётся 4'] }, canApply: true, onApply: noop,
      applyNote: 'перенесено с урезанием до границ задачи: приборы BAR: 9 → 4. Остальное правится на схеме.',
    }));
    expect(t).toContain('приборы BAR: 9 → 4');
  });

  it('applyNetToTask сообщает об урезании (приборов больше максимума задачи)', async () => {
    useStore.setState({
      runner: new SyncRunner(), persist: false, task: null, phase: 'build', running: false,
      visible: null, hidden: null, fails: 0, anyWrongDiagnosis: false, selectedNode: null, lastDiagnosis: null,
    });
    await useStore.getState().selectTask('t1-little-cafe');
    const task = useStore.getState().task!;
    useSandboxStore.getState().loadFromTask(task, useStore.getState().config);
    const max = task.stations.find((s) => s.id === 'BAR')!.servers.max;
    useSandboxStore.getState().updateStation('BAR', { servers: max + 3 });
    const cut = applyNetToTask(task, useSandboxStore.getState().net);
    expect(cut).toEqual([`приборы BAR: ${max + 3} → ${max}`]);
  });
});
