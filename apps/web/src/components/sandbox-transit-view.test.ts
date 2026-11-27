/**
 * ЭКРАННЫЙ ЗАМОК НА НОВУЮ ФИЗИКУ (дорога, сборка, потери) — аудит 15.09.
 *
 * История. Ф54 завела проверку «схема задачи рисует дорогу своим глифом» —
 * и она была зелёной, пока сам рисовальщик (`logic/task-graph.ts` через
 * `GraphCanvas`) лежал несмонтированным с 30.07: App.tsx его не импортировал.
 * Замок стоял на функции, а не на фиче, и правки 11.08 «дорога, сборка и потери
 * ВИДНЫ на экране задачи» вносились в мёртвый файл. Человек в это время видел
 * задачу в живом конструкторе — без дороги вовсе.
 *
 * Поэтому проверки перенесены на ЖИВОЙ путь (`sandboxLayout` из SandboxPanel,
 * который рисует то, на что смотрит игрок), а мёртвые модули удалены. Смысл
 * проверок сохранён дословно: дорога — не сток, её выходное ребро нарисовано,
 * ветви и барьер видны, мёртвая очередь читается как ПОТЕРЯ, а у задачи без
 * новой физики схема остаётся прежней.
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
        // время в пути названо прямо в подписи, и число берётся ИЗ ЗАДАЧИ:
        // литерал разъезжается с данными молча (Ф54 уже ждала 7 при плече 6)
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
    // сцена обязана существовать, а не молча выродиться в пустые циклы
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
    expect(label).not.toContain('▣'); // не спутать с успешным выходом

    // ребро в потери подписано ЧИСЛОМ попыток — именно его крутит игрок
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
   * Сеть вправе начинаться с дороги (сперва везём, потом обрабатываем), с
   * расщепителя или с барьера. Набор «известных» узлов для стрелки от источника
   * состоял из одних станций — и на валидной сети такой вход висел БЕЗ ВХОДА:
   * координаты выданы, узел нарисован, а откуда в него приходят заявки, не видно
   * (найдено независимым ревью).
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
   * Граф draggable, позиции узлов сохраняются — но DLQ позиционировался жёстко
   * «под стоком» и сохранённую позицию игнорировал: узел молча возвращался на
   * место, что читается как сломанный холст (найдено независимым ревью).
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
