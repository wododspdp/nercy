/**
 * ЗАМКИ НА ОСЬ «КТО ЧИНИТ».
 *
 * Проверяется не арифметика сложения, а два свойства, на которых держится
 * смысл: расклад СХОДИТСЯ с картой (сумма ступеней = число задетых узлов) и
 * ось НЕ ВЫРОЖДЕНА (если бы всё оказалось «нужна разработка», ось перестала бы
 * что-либо сообщать и превратилась в рекламный баннер).
 */
import { describe, expect, it } from 'vitest';
import { FIX_ORDER, fixMix, fixShare } from './fix-mix.js';
import { diagnose } from './diagnose.js';
import { SYMPTOMS } from '../config/symptoms.js';
import { TREE_NODES, type FixKind } from '../config/template-tree.js';

const все = SYMPTOMS.map((s) => s.id);

describe('расклад «кто чинит»', () => {
  it('сумма ступеней равна числу задетых узлов — «прочих» не бывает', () => {
    for (const набор of [['chat-leads'], ['chat-leads', 'unknown-margin'], все]) {
      const d = diagnose(набор);
      const mix = fixMix(d);
      expect(mix.total, 'сцена пуста — сходиться было бы нечему').toBeGreaterThan(0);
      expect(mix.self + mix.setup + mix.build).toBe(mix.total);
      expect(mix.total).toBe(d.nodes.length);
    }
  });

  it('пустой выбор молчит, а не печатает NaN', () => {
    const mix = fixMix(diagnose([]));
    expect(mix.total).toBe(0);
    for (const kind of FIX_ORDER) expect(fixShare(mix, kind)).toBe(0);
  });

  /**
   * 🔴 ОСЬ ОБЯЗАНА БЫТЬ ОСЬЮ. Разметка, где всё сводится к одной ступени,
   * технически валидна и содержательно пуста: «всё чините сами» обесценивает
   * работу, «везде нужна разработка» читается как желание продать. Замок
   * держит смысл разметки, а не факт её наличия.
   */
  it('в дереве представлены все три ступени, и ни одна не проглатывает остальные', () => {
    const счёт: Record<FixKind, number> = { self: 0, setup: 0, build: 0 };
    for (const n of TREE_NODES) счёт[n.fix]++;
    for (const kind of FIX_ORDER) {
      expect(счёт[kind], `ступень «${kind}» не встречается ни у одного узла`).toBeGreaterThan(0);
    }
    const всего = TREE_NODES.length;
    for (const kind of FIX_ORDER) {
      expect(счёт[kind], `ступень «${kind}» поглотила дерево`).toBeLessThan(всего * 0.75);
    }
  });

  it('на полном наборе симптомов часть участков человек чинит сам', () => {
    const mix = fixMix(diagnose(все));
    expect(mix.self, 'нечего отдать человеку — разговор выглядит как «всё к нам»').toBeGreaterThan(0);
    expect(fixShare(mix, 'self')).toBeGreaterThan(0);
  });

  it('доли считаются от задетых и в сумме дают около сотни', () => {
    const mix = fixMix(diagnose(все));
    const сумма = FIX_ORDER.reduce((acc, kind) => acc + fixShare(mix, kind), 0);
    // округление каждой доли даёт расхождение не больше числа ступеней
    expect(Math.abs(сумма - 100)).toBeLessThanOrEqual(FIX_ORDER.length);
  });
});
