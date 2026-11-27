import { describe, expect, it } from 'vitest';
import { CASCADE_DEPTH, nodeById, TREE_NODES } from '../config/template-tree.js';
import type { SymptomMapping } from '../config/symptom-to-node.js';
import { MOTION } from '../config/motion.js';
import { cascadeDelay, diagnose, indexInLevel, levelSizes, painStyle } from './diagnose.js';

describe('каскад: что тянется следом', () => {
  it('симптом зажигает свой узел на нулевом уровне', () => {
    const d = diagnose(['chat-leads']);
    const traffic = d.byId.get('traffic');
    expect(traffic?.level).toBe(0);
    expect(traffic?.symptomIds).toEqual(['chat-leads']);
    expect(traffic?.via).toBeNull();
  });

  it('связи первого порядка подтягиваются следующим уровнем', () => {
    const d = diagnose(['chat-leads']);
    for (const pulled of nodeById('traffic')!.pulls) {
      expect(d.byId.get(pulled)?.level).toBe(1);
      expect(d.byId.get(pulled)?.via).toBe('traffic');
    }
  });

  /**
   * 🔴 ПЕРЕПИСАН ПОСЛЕ ВЫЖИВШЕЙ МУТАЦИИ. Прежняя версия сверяла уровни с самой
   * константой `CASCADE_DEPTH` — то есть сцена бралась из порога, и подмена
   * константы на 4 оставляла тест зелёным. Основание должно быть ВНЕШНИМ:
   * своя разметка расстояний по дереву плюс прямое число 2.
   */
  it('обрыв на двух шагах: узлы третьего круга не зажигаются', () => {
    // независимый BFS: расстояние от traffic по связям pulls
    const dist = new Map<string, number>([['traffic', 0]]);
    let frontier = ['traffic'];
    for (let step = 1; step <= 4; step++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const p of nodeById(id)?.pulls ?? []) {
          if (dist.has(p)) continue;
          dist.set(p, step);
          next.push(p);
        }
      }
      frontier = next;
    }

    const d = diagnose(['chat-leads']);
    const maxLevel = Math.max(...d.nodes.map((n) => n.level));
    expect(maxLevel).toBe(2);
    expect(CASCADE_DEPTH).toBe(2);

    const thirdCircle = [...dist.entries()].filter(([, s]) => s === 3).map(([id]) => id);
    expect(thirdCircle.length).toBeGreaterThan(0);
    for (const id of thirdCircle) {
      expect(d.byId.has(id), `узел «${id}» лежит в третьем круге и показываться не должен`).toBe(false);
    }
  });

  it('каскад затухает: подтянутый болит слабее источника, но не исчезает', () => {
    const d = diagnose(['chat-leads']); // severity 3
    expect(d.byId.get('traffic')?.pain).toBe(3);
    for (const pulled of nodeById('traffic')!.pulls) {
      expect(d.byId.get(pulled)?.pain).toBe(2);
    }
    const second = d.nodes.filter((n) => n.level === 2);
    expect(second.length).toBeGreaterThan(0);
    for (const n of second) expect(n.pain).toBe(1);
  });

  it('затухание не опускает боль до нуля — иначе узел выглядел бы здоровым', () => {
    const d = diagnose(['lost-followup']); // severity 2 → 1 → 1
    for (const n of d.nodes) expect(n.pain).toBeGreaterThan(0);
  });

  it('свой симптом сильнее чужой тени: каскад не перезаписывает горящий узел', () => {
    // qualify тянется из firstreply, но у него есть собственный симптом
    const d = diagnose(['slow-first-reply', 'lost-followup']);
    const qualify = d.byId.get('qualify');
    expect(qualify?.level).toBe(0);
    expect(qualify?.symptomIds).toEqual(['lost-followup']);
  });

  /**
   * 🔴 ПЕРЕПИСАН ПОСЛЕ ВЫЖИВШЕЙ МУТАЦИИ. Проверялся только порядок «слабый,
   * потом сильный» — при нём подмена `Math.max(...)` на «последний победил»
   * даёт тот же ответ. Ловит только ОБРАТНЫЙ порядок, поэтому проверяются оба.
   */
  it('несколько симптомов в один узел: боль по самому сильному в ЛЮБОМ порядке', () => {
    const collide: Record<string, SymptomMapping> = {
      a: { symptomId: 'a', nodeId: 'traffic', channel: 'leak', severity: 1 },
      b: { symptomId: 'b', nodeId: 'traffic', channel: 'leak', severity: 3 },
    };

    const weakFirst = diagnose(['a', 'b'], (id) => collide[id]);
    expect(weakFirst.byId.get('traffic')?.pain).toBe(3);
    expect(weakFirst.byId.get('traffic')?.symptomIds).toEqual(['a', 'b']);

    // сильный первым: «последний победил» дал бы здесь 1
    const strongFirst = diagnose(['b', 'a'], (id) => collide[id]);
    expect(strongFirst.byId.get('traffic')?.pain).toBe(3);
    expect(strongFirst.byId.get('traffic')?.symptomIds).toEqual(['b', 'a']);
  });

  it('пустой выбор не зажигает ничего', () => {
    const d = diagnose([]);
    expect(d.nodes).toHaveLength(0);
    expect(d.affected).toBe(0);
    expect(d.total).toBe(TREE_NODES.length);
  });

  it('неизвестный симптом молча игнорируется, а не роняет карту', () => {
    const d = diagnose(['такого-нет']);
    expect(d.nodes).toHaveLength(0);
  });

  it('узел появляется в диагнозе ровно один раз', () => {
    const d = diagnose(['chat-leads', 'manual-report', 'bus-factor']);
    const ids = d.nodes.map((n) => n.nodeId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('каскад: тайминг анимации', () => {
  it('уровень задаёт задержку — второй круг позже первого', () => {
    const d = diagnose(['chat-leads']);
    const idx = indexInLevel(d.nodes);
    const first = d.nodes.find((n) => n.level === 1)!;
    const second = d.nodes.find((n) => n.level === 2)!;
    expect(cascadeDelay(first, idx.get(first.nodeId)!, MOTION)).toBeLessThan(
      cascadeDelay(second, idx.get(second.nodeId)!, MOTION),
    );
  });

  /**
   * 🔴 ЗАМОК ПО РЕВЬЮ. Прежний тест сравнивал только «первый узел уровня 1
   * раньше первого узла уровня 2» — это верно и при нумерации по порядковому
   * номеру, поэтому подмена `node.level` → `node.order` выживала. А именно
   * против неё написан комментарий в `cascadeDelay`: при order-нумерации десять
   * узлов первого круга растягивают волну на секунды, и связь «этот тянет вот
   * этот» перестаёт читаться.
   */
  it('все узлы одного уровня укладываются в интервал короче одного шага каскада', () => {
    const d = diagnose(['chat-leads', 'manual-report', 'bus-factor', 'lost-followup']);
    const idx = indexInLevel(d.nodes);
    const sizes = levelSizes(d.nodes);
    const поУровням = new Map<number, number[]>();
    for (const n of d.nodes) {
      const t = cascadeDelay(n, idx.get(n.nodeId) ?? 0, MOTION, sizes.get(n.level) ?? 1);
      поУровням.set(n.level, [...(поУровням.get(n.level) ?? []), t]);
    }
    for (const [level, времена] of поУровням) {
      const разброс = Math.max(...времена) - Math.min(...времена);
      expect(разброс, `уровень ${level} растянут на ${разброс} мс`).toBeLessThan(MOTION.cascadeStep);
    }
  });

  it('шаг каскада укладывается в требование 0,4–0,7 с', () => {
    expect(MOTION.cascadeStep).toBeGreaterThanOrEqual(400);
    expect(MOTION.cascadeStep).toBeLessThanOrEqual(700);
  });

  it('переключение больное/здоровое укладывается в 1–2 с', () => {
    expect(MOTION.compareSwitch).toBeGreaterThanOrEqual(1000);
    expect(MOTION.compareSwitch).toBeLessThanOrEqual(2000);
  });

  it('нумерация внутри уровня начинается с нуля и не повторяется', () => {
    const d = diagnose(['chat-leads', 'manual-report']);
    const idx = indexInLevel(d.nodes);
    const zero = d.nodes.filter((n) => n.level === 0).map((n) => idx.get(n.nodeId));
    expect(zero).toEqual([0, 1]);
  });
});

describe('состояние узла читается не только цветом', () => {
  it('у каждой ступени свой значок', () => {
    const marks = [0, 1, 2, 3].map((p) => painStyle(p as 0 | 1 | 2 | 3).mark);
    expect(new Set(marks).size).toBe(4);
  });

  it('у каждой ступени свой цвет-токен', () => {
    const colors = [0, 1, 2, 3].map((p) => painStyle(p as 0 | 1 | 2 | 3).color);
    expect(new Set(colors).size).toBe(4);
    for (const c of colors) expect(c.startsWith('var(--')).toBe(true);
  });
});
