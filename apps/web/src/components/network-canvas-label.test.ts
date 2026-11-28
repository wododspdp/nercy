/**
 * LOCK ON THE VISIBLE NODE LABEL.
 *
 * The measurement the lock was written for. An earlier round moved the checks of new
 * physics from a dead renderer onto the live `sandboxLayout` — a step in the
 * right direction, but it stopped at the layer BELOW the screen: `sandbox-transit-view`
 * checks `nodes[].data.label`, i.e. the DATA for the canvas. The mutation
 * `{data.label}` → `{''}` in `NetworkCanvas.tsx` — the only place where
 * a label turns into markup — survived the whole suite (221 files, 4535
 * tests, exit 0): the diagram could draw nameless rectangles and nobody would
 * notice.
 *
 * Here the label IS RENDERED. `IONode` pulls `Handle` from React Flow, which
 * needs a store, so the render goes inside `ReactFlowProvider` — without it the node
 * crashes (checked).
 *
 * Second: the number in the label is taken FROM THE TASK (`task.transits[].meanTime`), not
 * from the transferred network. Checking the screen against the converter's output means checking
 * the converter against itself; that is exactly where the earlier version of the lock weakened.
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

/** All visible text of io nodes — as the player will see it. */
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
// retries live on the station's EDGES, not on the station: a filter by `s.retry` gave
// an empty set, and the DLQ lock silently guarded nothing (caught on the first run)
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
        // the number FROM THE TASK, not from the transferred network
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
