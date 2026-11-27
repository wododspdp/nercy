/**
 * ЗАМОК НА ВИДИМУЮ ПОДПИСЬ УЗЛА (аудит 15.09, второй круг).
 *
 * Замер, ради которого замок написан. Предыдущий круг перенёс проверки новой
 * физики с мёртвого рисовальщика на живой `sandboxLayout` — и это был шаг в
 * верную сторону, но остановился на слое ПОД экраном: `sandbox-transit-view`
 * проверяет `nodes[].data.label`, то есть ДАННЫЕ для холста. Мутация
 * `{data.label}` → `{''}` в `NetworkCanvas.tsx:42` — единственном месте, где
 * подпись превращается в разметку, — пережила весь набор (221 файл, 4535
 * тестов, exit 0): схема могла рисовать безымянные прямоугольники, и никто бы
 * не заметил.
 *
 * Здесь подпись РЕНДЕРИТСЯ. `IONode` тянет `Handle` из React Flow, которому
 * нужен стор, поэтому рендер идёт внутри `ReactFlowProvider` — без него узел
 * падает (проверено).
 *
 * Второе: число в подписи берётся ИЗ ЗАДАЧИ (`task.transits[].meanTime`), а не
 * из перенесённой сети. Сверять экран с выводом переносчика — значит сверять
 * переносчик с самим собой; ровно на этом предыдущая редакция замка ослабла.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { CURATED, type Task, type Config } from '@ops/tasks';
import { taskToSandboxNet, sandboxLayoutPositions, type SandboxNet } from '../logic/sandbox.js';
import { sandboxLayout } from './SandboxPanel.js';
import { IONode } from './NetworkCanvas.js';
import { visibleText } from './Why.js';

const cfgOf = (t: Task): Config => ({
  servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])),
  buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
});
const netOf = (t: Task): SandboxNet => taskToSandboxNet(t, cfgOf(t));

/** Весь видимый текст узлов вида io — так, как его увидит игрок. */
const renderedIoText = (t: Task): string => {
  const net = netOf(t);
  const { nodes } = sandboxLayout(net, null, sandboxLayoutPositions(net));
  return nodes
    .filter((n) => n.type === 'io')
    .map((n) => visibleText(renderToStaticMarkup(
      createElement(ReactFlowProvider, null, createElement(IONode, { data: n.data as { label: string } })),
    )))
    .join(' | ');
};

const TRANSIT_TASKS = CURATED.filter((t) => (t.transits?.length ?? 0) > 0);
// повторы живут на РЁБРАХ станции, а не на станции: фильтр по `s.retry` давал
// пустой набор, и замок на DLQ молча не стерёг ничего (поймано при первом прогоне)
const RETRY_TASKS = CURATED.filter((t) => t.stations.some((s) => (s.out ?? []).some((e) => e.retry !== undefined)));

describe('схема конструктора: подпись узла доходит до разметки', () => {
  it('в банке есть задача с дорогой (иначе замок ничего не стережёт)', () => {
    expect(TRANSIT_TASKS.length).toBeGreaterThan(0);
  });

  for (const t of TRANSIT_TASKS) {
    it(`${t.id}: дорога и её время в пути НАПЕЧАТАНЫ, а не только посчитаны`, () => {
      const text = renderedIoText(t);
      expect(text, 'глиф дороги в разметке').toContain('🛣');
      for (const tr of t.transits ?? []) {
        // число ИЗ ЗАДАЧИ, а не из перенесённой сети
        expect(text, `время в пути ${tr.meanTime} из задачи`).toContain(tr.meanTime.toFixed(2));
      }
    });
  }

  it('в банке есть задача с повторами (иначе замок на DLQ ничего не стережёт)', () => {
    expect(RETRY_TASKS.length).toBeGreaterThan(0);
  });

  it('сток подписан на экране', () => {
    expect(renderedIoText(TRANSIT_TASKS[0]!)).toContain('SINK');
  });

  for (const t of RETRY_TASKS) {
    it(`${t.id}: мёртвая очередь читается как ПОТЕРЯ прямо в разметке`, () => {
      const text = renderedIoText(t);
      expect(text).toContain('DLQ');
      expect(text.toLowerCase()).toContain('потер');
    });
  }
});
