/**
 * SCREEN LOCK ON THE NEW PHYSICS (road, assembly, losses).
 *
 * History. A check "the task diagram draws a road with its own glyph" existed —
 * and it was green while the renderer itself (`logic/task-graph.ts` through
 * `GraphCanvas`) lay unmounted: App.tsx did not import it.
 * The lock stood on a function, not on the feature, and the edits "road, assembly and losses
 * are VISIBLE on the task screen" went into a dead file. Meanwhile a person saw
 * the task in the live constructor — with no road at all.
 *
 * So the checks were moved onto the LIVE path (`sandboxLayout` from SandboxPanel,
 * which draws what the player looks at), and the dead modules were removed. The meaning
 * of the checks is kept verbatim: a road is not a sink, its outgoing edge is drawn,
 * branches and the barrier are visible, a dead-letter queue reads as a LOSS, and a task without
 * the new physics keeps its earlier diagram.
 */
import { describe, it, expect } from 'vitest';
import { CURATED, type Task, type Config } from '@ops/tasks';
import { taskToSandboxNet, sandboxLayoutPositions, validateSandbox, type SandboxNet } from '../logic/sandbox.js';
import { sandboxLayout } from './SandboxPanel.js';

const cfgOf = (t: Task): Config => ({
  servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])),
  buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
});

const task = (id: string): Task => CURATED.find((t) => t.id === id)!;
const netOf = (t: Task): SandboxNet => taskToSandboxNet(t, cfgOf(t));
const draw = (t: Task): ReturnType<typeof sandboxLayout> => {
  const net = netOf(t);
  return sandboxLayout(net, null, sandboxLayoutPositions(net));
};
const labelOf = (n: { data: unknown }): string => String((n.data as { label?: unknown }).label ?? '');

const TRANSIT_TASKS = CURATED.filter((t) => (t.transits?.length ?? 0) > 0);

describe('схема конструктора: дорога видна', () => {
  it('в банке есть задача с дорогой (иначе замок ничего не стережёт)', () => {
    expect(TRANSIT_TASKS.length).toBeGreaterThan(0);
  });

  for (const t of TRANSIT_TASKS) {
    it(`${t.id}: каждая дорога получает координаты на схеме`, () => {
      const net = netOf(t);
      const pos = sandboxLayoutPositions(net);
      for (const tr of net.transits ?? []) {
        expect(pos[tr.id], `координаты дороги ${tr.id}`).toBeDefined();
      }
    });

    it(`${t.id}: дорога нарисована СВОИМ глифом, а не глифом стока «▣»`, () => {
      const { nodes } = draw(t);
      for (const tr of netOf(t).transits ?? []) {
        const node = nodes.find((n) => n.id === tr.id);
        expect(node, `узел дороги ${tr.id} на схеме`).toBeDefined();
        const label = labelOf(node!);
        expect(label).toContain('🛣');
        expect(label).not.toContain('▣');
        // the travel time is named right in the label, and the number is taken FROM THE TASK:
        // a literal drifts from the data silently (a check once expected 7 with a leg of 6)
        expect(label).toContain(tr.meanTime.toFixed(2));
      }
    });

    it(`${t.id}: выходное ребро дороги НАРИСОВАНО — станция за ней не висит без входа`, () => {
      const net = netOf(t);
      const { edges } = draw(t);
      for (const tr of net.transits ?? []) {
        for (const e of tr.out) {
          expect(
            edges.some((x) => x.source === tr.id && x.target === e.to),
            `ребро ${tr.id} → ${e.to}`,
          ).toBe(true);
        }
      }
    });

    it(`${t.id}: сток при этом остался стоком (мы не перекрасили всё подряд)`, () => {
      const io = draw(t).nodes.filter((n) => n.type === 'io');
      expect(io.some((n) => labelOf(n).includes('▣'))).toBe(true);
    });
  }
});

describe('схема конструктора: сборка и потери', () => {
  it('расщепитель и барьер — отдельные узлы, ветви нарисованы', () => {
    const t = task('t2-forkjoin-slowest');
    const net = netOf(t);
    const { nodes, edges } = draw(t);
    for (const f of net.forks ?? []) {
      expect(labelOf(nodes.find((n) => n.id === f.id)!), `расщепитель ${f.id}`).toContain('⑂');
      for (const b of f.branches) {
        expect(edges.some((e) => e.source === f.id && e.target === b), `ветвь ${f.id} → ${b}`).toBe(true);
      }
    }
    for (const j of net.joins ?? []) {
      expect(labelOf(nodes.find((n) => n.id === j.id)!), `барьер ${j.id}`).toContain('⑃');
      expect(edges.some((e) => e.source === j.id), `выход барьера ${j.id}`).toBe(true);
    }
    // the scene must exist, not silently degenerate into empty loops
    expect((net.forks ?? []).length).toBeGreaterThan(0);
    expect((net.joins ?? []).length).toBeGreaterThan(0);
  });

  it('🔴 мёртвая очередь видна как ПОТЕРЯ, а не как обычный выход', () => {
    const t = task('t1-retry-capacity');
    const net = netOf(t);
    const { nodes, edges } = draw(t);
    const dlq = nodes.find((n) => labelOf(n).includes('💀'));
    expect(dlq, 'узел мёртвой очереди на схеме').toBeDefined();
    const label = labelOf(dlq!);
    expect(label).toContain('потери');
    expect(label).not.toContain('▣'); // not to be confused with a successful exit

    // the edge into losses is labelled with the NUMBER of attempts — exactly what the player tunes
    const attempts = net.stations.flatMap((s) => s.out).find((e) => e.retry)?.retry?.maxAttempts;
    expect(attempts, 'в задаче есть ребро с повторами').toBeDefined();
    const вПотери = edges.find((e) => e.target === dlq!.id);
    expect(вПотери, 'ребро в мёртвую очередь').toBeDefined();
    expect(String(вПотери!.label)).toContain(String(attempts));
  });

  it('у задачи БЕЗ новой физики схема прежняя: ни 🛣, ни ⑂, ни 💀', () => {
    const labels = draw(task('t1-little-cafe')).nodes.map(labelOf).join(' ');
    expect(labels).not.toContain('🛣');
    expect(labels).not.toContain('⑂');
    expect(labels).not.toContain('💀');
  });
});

describe('схема конструктора: вход потока не обязан быть станцией', () => {
  /*
   * A network may start with a road (first transport, then process), with a
   * splitter or with a barrier. The set of "known" nodes for the arrow from the source
   * consisted of stations only — and on a valid network such an entry hung WITHOUT AN INPUT:
   * coordinates assigned, the node drawn, but where items come into it from is not
   * visible.
   */
  const netFromRoad: SandboxNet = {
    source: { lambda: 0.5, cv: 1, route: 'ПОДВОЗ' },
    stations: [{ id: 'ЦЕХ', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'SINK', prob: 1 }] }],
    transits: [{ id: 'ПОДВОЗ', meanTime: 3, cv: 1, out: [{ to: 'ЦЕХ', prob: 1 }] }],
  };

  it('сеть, начинающаяся с дороги, валидна для конструктора', () => {
    expect(validateSandbox(netFromRoad).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('🔴 стрелка от источника к дороге-входу нарисована', () => {
    const { edges } = sandboxLayout(netFromRoad, null, sandboxLayoutPositions(netFromRoad));
    expect(edges.some((e) => e.source === 'SRC' && e.target === 'ПОДВОЗ'), 'SRC → ПОДВОЗ').toBe(true);
  });
});

describe('схема конструктора: перетащенная мёртвая очередь остаётся где поставили', () => {
  /*
   * The graph is draggable and node positions are saved — but the DLQ was positioned rigidly
   * "under the sink" and ignored the saved position: the node silently went back to its
   * place, which reads as a broken canvas.
   */
  const t = task('t1-retry-capacity');

  it('без сохранённой позиции DLQ стоит под стоком', () => {
    const net = netOf(t);
    const pos = sandboxLayoutPositions(net);
    const { nodes } = sandboxLayout(net, null, pos);
    const dlq = nodes.find((n) => n.id === 'DLQ')!;
    expect(dlq.position).toEqual({ x: pos['SINK']!.x, y: pos['SINK']!.y + 120 });
  });

  it('🔴 сохранённая позиция DLQ уважается', () => {
    const net = netOf(t);
    const saved = { DLQ: { x: 777, y: 333 } };
    const { nodes } = sandboxLayout(net, null, sandboxLayoutPositions(net, saved));
    expect(nodes.find((n) => n.id === 'DLQ')!.position).toEqual({ x: 777, y: 333 });
  });
});
