/**
 * Three canvas/menu defects found in a live browser:
 *  1. the "30%" label on a retry loop is in the markup but not visible (the edge
 *     ran through the node, the label — under it);
 *  2. after a task change a part of the diagram is beyond the canvas edge until a manual "Fit View";
 *  3. at 390px the menu took ≈56 % of the first screen.
 * The on-screen proof is in the browser; here are locks on what ensures it.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ReactFlowProvider, Position } from '@xyflow/react';
import { CURATED, type Task, type Config } from '@ops/tasks';
import { taskToSandboxNet, sandboxLayoutPositions } from '../logic/sandbox.js';
import { sandboxLayout } from './SandboxPanel.js';
import { SelfLoopEdge, selfLoopPath, EDGE_TYPES, SELF_LOOP_RISE } from './NetworkCanvas.js';

const here = dirname(fileURLToPath(import.meta.url));
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const cfgOf = (t: Task): Config => ({
  servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])),
  buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
});

describe('петля повтора видна', () => {
  const task = CURATED.find((t) => t.stations.some((s) => s.out.some((e) => e.to === s.id)))!;
  const net = taskToSandboxNet(task, cfgOf(task));
  const { edges } = sandboxLayout(net, null, sandboxLayoutPositions(net));
  const loops = edges.filter((e) => e.source === e.target);

  it('сцена непустая: в банке есть задача с петлёй, и у петли есть подпись', () => {
    expect(loops.length).toBeGreaterThan(0);
    expect(loops.some((e) => typeof e.label === 'string' && e.label.endsWith('%'))).toBe(true);
  });

  it('каждая петля рисуется типом selfLoop, и он зарегистрирован на холсте', () => {
    for (const e of loops) expect(e.type).toBe('selfLoop');
    expect(EDGE_TYPES['selfLoop']).toBe(SelfLoopEdge);
    // ordinary edges do not change their type
    expect(edges.filter((e) => e.source !== e.target).every((e) => e.type === undefined)).toBe(true);
  });

  it('дуга и подпись — ВЫШЕ портов узла', () => {
    const { path, labelY } = selfLoopPath(300, 100, 200, 100);
    expect(labelY).toBeLessThan(100 - SELF_LOOP_RISE / 2);
    const ys = [...path.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[2]));
    expect(Math.min(...ys)).toBe(100 - SELF_LOOP_RISE);
  });

  it('SelfLoopEdge печатает подпись', () => {
    const html = renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement('svg', null,
      createElement(SelfLoopEdge, {
        id: 'L', source: 'A', target: 'A', sourceX: 300, sourceY: 100, targetX: 200, targetY: 100,
        sourcePosition: Position.Right, targetPosition: Position.Left, label: '30%',
      } as unknown as Parameters<typeof SelfLoopEdge>[0]))));
    expect(html).toContain('30%');
    expect(html).toContain(`C 360 ${100 - SELF_LOOP_RISE}`);
  });

  it('холст отдаёт edgeTypes в React Flow', () => {
    const src = stripComments(readFileSync(join(here, 'NetworkCanvas.tsx'), 'utf-8'));
    expect(src).toMatch(/<ReactFlow[\s\S]*?edgeTypes=\{EDGE_TYPES\}/);
  });
});

describe('смена задачи перемонтирует холст (fitView срабатывает заново)', () => {
  it('NetworkCanvas в конструкторе получает key от id задачи', () => {
    const src = stripComments(readFileSync(join(here, 'SandboxPanel.tsx'), 'utf-8'));
    expect(src).toMatch(/<NetworkCanvas\s+key=\{`canvas-\$\{origin\?\.taskId \?\? 'free'\}`\}/);
  });
});

describe('меню на узком экране — одна строка', () => {
  it('в media ≤640px у .topbar nowrap + собственная прокрутка', () => {
    const css = readFileSync(join(here, '..', 'styles.css'), 'utf-8');
    const m = /@media \(max-width: 640px\) \{([\s\S]*?)\n\}/.exec(css);
    expect(m).not.toBeNull();
    const block = m![1]!;
    const topbar = /\.topbar \{([^}]*)\}/.exec(block)![1]!;
    expect(topbar).toMatch(/flex-wrap: nowrap/);
    expect(topbar).toMatch(/overflow-x: auto/);
    expect(block).toMatch(/\.navtab \{ white-space: nowrap; \}/);
  });
});
