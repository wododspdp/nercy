/**
 * LOCKS ON THE "WHO FIXES IT" AXIS.
 *
 * What is tested is not addition arithmetic but two properties the meaning
 * rests on: the breakdown ADDS UP to the map (sum of tiers = number of affected
 * nodes) and the axis is NOT DEGENERATE (if everything turned out "needs
 * development", the axis would stop saying anything and become an ad banner).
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
   * 🔴 THE AXIS MUST BE AN AXIS. A labelling where everything falls into one
   * tier is technically valid and substantively empty: "fix it all yourself"
   * devalues the work, "development needed everywhere" reads as a wish to sell.
   * The lock holds the meaning of the labelling, not the fact that it exists.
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
    // rounding each share gives a discrepancy of at most the number of tiers
    expect(Math.abs(сумма - 100)).toBeLessThanOrEqual(FIX_ORDER.length);
  });
});
