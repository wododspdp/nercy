/**
 * Tests of interval display. What is checked is not "the function returned an object" but
 * the behaviour the function was written for: a wide interval MUST get
 * an alarming grade, a narrow one must not, and crossing zero must be
 * a visible fact, not a caption.
 */
import { describe, it, expect } from 'vitest';
import {
  gradeInterval, signedDomain, fraction, crossesZero, relWhisker, REL_SPAN,
} from './interval-view.js';

describe('relWhisker — относительная шкала, на которой строки сравнимы', () => {
  it('симметричный интервал даёт симметричные усы вокруг центра', () => {
    const w = relWhisker(1, 0.8, 1.2);
    expect(w.loRel).toBeCloseTo(-0.2, 10);
    expect(w.hiRel).toBeCloseTo(0.2, 10);
    expect(w.loPos + w.hiPos).toBeCloseTo(1, 10);
  });

  it('АСИММЕТРИЯ интервала сохраняется — иначе Garwood и бутстрап рисовались бы враньём', () => {
    const w = relWhisker(1, 0.9, 1.4);
    expect(Math.abs(w.loRel)).toBeLessThan(Math.abs(w.hiRel));
    expect(0.5 - w.loPos).toBeLessThan(w.hiPos - 0.5);
  });

  it('одинаковая ОТНОСИТЕЛЬНАЯ ширина на разных масштабах даёт одинаковый ус', () => {
    const small = relWhisker(0.02, 0.018, 0.022);
    const big = relWhisker(2000, 1800, 2200);
    expect(small.loPos).toBeCloseTo(big.loPos, 10);
    expect(small.hiPos).toBeCloseTo(big.hiPos, 10);
  });

  it('ус длиннее шкалы зажимается и ПОМЕЧАЕТСЯ — тихий обрез скрыл бы новость', () => {
    const w = relWhisker(1, 0.1, 3);
    expect(w.loClamped).toBe(true);
    expect(w.hiClamped).toBe(true);
    expect(w.loPos).toBe(0);
    expect(w.hiPos).toBe(1);
  });

  /**
   * The previous version of this test took the bounds from the
   * module itself — `relWhisker(1, 1 - REL_SPAN, 1 + REL_SPAN)`. Such a test pins
   * the module's consistency with itself, not the axis scale: `REL_SPAN` could
   * be halved and all tests stayed green. The bounds are given as
   * LITERALS because ±50% is a statement about the product (the legend promises
   * the user exactly them), not an internal constant.
   */
  it('шкала — ровно ±50% от оценки: на 0.5 и 1.5 усы упираются в края без зажима', () => {
    const w = relWhisker(1, 0.5, 1.5);
    expect(w.loPos).toBeCloseTo(0, 10);
    expect(w.hiPos).toBeCloseTo(1, 10);
    expect(w.loClamped).toBe(false);
    expect(w.hiClamped).toBe(false);
  });

  it('четверти шкалы: ±25% от оценки дают позиции 0.25 и 0.75', () => {
    const w = relWhisker(1, 0.75, 1.25);
    expect(w.loPos).toBeCloseTo(0.25, 10);
    expect(w.hiPos).toBeCloseTo(0.75, 10);
  });

  it('объявленная полуширина шкалы равна 0.5 — легенда обещает пользователю её', () => {
    expect(REL_SPAN).toBe(0.5);
  });

  it('бесконечная граница помечается зажатой, а не рисуется в центре', () => {
    const w = relWhisker(1, 0.9, Infinity);
    expect(w.hiClamped).toBe(true);
    expect(w.hiPos).toBe(1);
    expect(w.loClamped).toBe(false);
  });

  it('нулевая оценка не даёт NaN-координат', () => {
    const w = relWhisker(0, -1, 1);
    expect(Number.isFinite(w.loPos)).toBe(true);
    expect(Number.isFinite(w.hiPos)).toBe(true);
  });

  it('отрицательная оценка не переворачивает ус: масштаб берётся по модулю', () => {
    const w = relWhisker(-10, -12, -8);
    expect(w.loPos).toBeLessThan(w.hiPos);
  });
});

describe('gradeInterval — степень широты', () => {
  it('узкий интервал не тревожит и не несёт значка', () => {
    const g = gradeInterval(1.0, 0.95, 1.05);
    expect(g.grade).toBe('narrow');
    expect(g.icon).toBe('');
    expect(g.relative).toBeCloseTo(0.1, 10);
  });

  it('шире половины оценки → «широкий» со значком: это порог решения, а не косметика', () => {
    // 0.6 > 0.5 — the bounds differ by a factor of 1.9, the recommendation may diverge on them
    const g = gradeInterval(1.0, 0.7, 1.3);
    expect(g.grade).toBe('wide');
    expect(g.icon).toBe('⚠');
  });

  it('ровно на пороге 0.5 ещё НЕ широкий — граница строгая, а не «примерно»', () => {
    expect(gradeInterval(1.0, 0.75, 1.25).grade).toBe('moderate');
  });

  /**
   * On the boundary 0.2 itself there is nothing to assert: (1.1−0.9)/1.0 in double equals
   * 0.20000000000000007, and any test "exactly at the threshold" would check
   * number representability, not the classifier's behaviour. What is checked is what
   * matters to the reader — the transition on both sides of the threshold.
   */
  it('по обе стороны порога 0.2 степень разная', () => {
    expect(gradeInterval(1.0, 0.905, 1.095).grade).toBe('narrow');
    expect(gradeInterval(1.0, 0.895, 1.105).grade).toBe('moderate');
  });

  it('интервал шире самой оценки получает СВОЮ степень, а не «широкий»', () => {
    const g = gradeInterval(0.5, 0.1, 1.2);
    expect(g.grade).toBe('wider-than-estimate');
    expect(g.icon).toBe('⛔');
    expect(g.label).toContain('шире самой оценки');
  });

  it('бесконечная граница — не «узкий» по недосмотру, а явная степень', () => {
    expect(gradeInterval(1, 0.5, Infinity).grade).toBe('unbounded');
    expect(gradeInterval(1, -Infinity, 2).grade).toBe('unbounded');
    expect(gradeInterval(NaN, 0, 1).grade).toBe('unbounded');
  });

  it('нулевая оценка не даёт деления на ноль и не притворяется узкой', () => {
    const g = gradeInterval(0, -0.1, 0.1);
    expect(g.grade).toBe('unbounded');
    expect(g.relative).toBe(Infinity);
  });

  it('степень зависит от ОТНОСИТЕЛЬНОЙ ширины, а не от абсолютной', () => {
    // the same absolute width of 0.4 at different scales of the estimate
    expect(gradeInterval(100, 99.8, 100.2).grade).toBe('narrow');
    expect(gradeInterval(0.5, 0.3, 0.7).grade).toBe('wide');
  });

  /**
   * The scale is taken by the ABSOLUTE VALUE of the estimate. Without it
   * the relative width of a negative quantity comes out negative and
   * falls through all thresholds into `narrow` — i.e. a wide interval
   * pretends to be calm. For now `Estimate` is fed only non-negative
   * λ/τ/cv/W, but the module already serves signed quantities (Δprofit), and the very
   * first such use would have hit this silently.
   */
  it('отрицательная оценка: степень та же, что у её зеркала — иначе широкий станет «узким»', () => {
    expect(gradeInterval(-1, -1.3, -0.7).grade).toBe('wide');
    expect(gradeInterval(-1, -1.05, -0.95).grade).toBe('narrow');
    expect(gradeInterval(-1000, -1400, -600).relative).toBeCloseTo(0.8, 10);
  });
});

describe('signedDomain — ноль в кадре, кадр не тратится впустую', () => {
  it('ноль ВСЕГДА внутри домена и не на самом краю: за ним выгода становится убытком', () => {
    const positive = signedDomain([{ lo: 10, hi: 100 }]);
    expect(positive.min).toBeLessThan(0);
    expect(positive.max).toBeGreaterThan(100);

    const negative = signedDomain([{ lo: -100, hi: -10 }]);
    expect(negative.max).toBeGreaterThan(0);
    expect(negative.min).toBeLessThan(-100);
  });

  /**
   * A symmetric domain wasted half of the frame. With all
   * values positive (a typical artifact) the bars were squeezed into the right half,
   * and the distinguishability of variants halved. Exactly this is checked: the share
   * of the frame occupied by data.
   */
  it('при всех положительных значениях данные занимают БОЛЬШЕ половины кадра', () => {
    const d = signedDomain([{ lo: 13858, hi: 20399 }, { lo: 46863, hi: 67631 }]);
    const usedShare = (67631 - 0) / (d.max - d.min);
    expect(usedShare).toBeGreaterThan(0.5);
  });

  it('масштаб берётся по САМОЙ дальней границе набора, а не по первой', () => {
    const d = signedDomain([{ lo: -1, hi: 2 }, { lo: -500, hi: 3 }]);
    expect(d.min).toBeLessThanOrEqual(-500);
  });

  it('отрицательные и положительные значения вместе умещаются целиком', () => {
    const d = signedDomain([{ lo: -30, hi: 100 }]);
    expect(d.min).toBeLessThan(-30);
    expect(d.max).toBeGreaterThan(100);
  });

  it('пустой набор не схлопывает домен в точку', () => {
    const d = signedDomain([]);
    expect(d.max).toBeGreaterThan(d.min);
    expect(d.min).toBeLessThan(0);
    expect(d.max).toBeGreaterThan(0);
  });

  it('единственное нулевое значение не схлопывает домен', () => {
    const d = signedDomain([{ lo: 0, hi: 0 }]);
    expect(d.max).toBeGreaterThan(d.min);
  });

  /**
   * `fraction` clamps the coordinate silently, so a bar
   * that did not fit the domain would simply look short. The lock keeps
   * this hole unreachable: the domain MUST cover everything it is built from.
   * If the lock breaks, so does the claim "going off the scale is impossible here".
   */
  it('ЗАМОК: домен покрывает каждое значение, из которого построен', () => {
    const sets = [
      [{ lo: 13858, hi: 20399 }, { lo: 46863, hi: 67631 }],
      [{ lo: -5000, hi: -100 }],
      [{ lo: -300, hi: 900 }, { lo: 12, hi: 15 }],
      [{ lo: 0, hi: 0 }, { lo: -1e-9, hi: 1e-9 }],
    ];
    for (const s of sets) {
      const d = signedDomain(s);
      for (const v of s) {
        expect(fraction(d, v.lo)).toBeGreaterThan(0);
        expect(fraction(d, v.lo)).toBeLessThan(1);
        expect(fraction(d, v.hi)).toBeGreaterThan(0);
        expect(fraction(d, v.hi)).toBeLessThan(1);
      }
    }
  });

  it('ЗАМОК: бесконечная граница не попадает в домен и не рвёт его', () => {
    const d = signedDomain([{ lo: 100, hi: Infinity }, { lo: -50, hi: 200 }]);
    expect(Number.isFinite(d.min)).toBe(true);
    expect(Number.isFinite(d.max)).toBe(true);
    expect(fraction(d, 200)).toBeLessThan(1);
    expect(fraction(d, -50)).toBeGreaterThan(0);
  });
});

describe('fraction — позиция на оси', () => {
  it('центр домена даёт 0.5', () => {
    expect(fraction({ min: 0, max: 10 }, 5)).toBeCloseTo(0.5, 10);
  });

  it('значение за пределами домена зажимается, а не уезжает из кадра', () => {
    expect(fraction({ min: 0, max: 10 }, 40)).toBe(1);
    expect(fraction({ min: 0, max: 10 }, -40)).toBe(0);
  });

  it('вырожденный домен не даёт NaN', () => {
    expect(fraction({ min: 5, max: 5 }, 5)).toBe(0);
  });
});

describe('crossesZero — меняется ли знак вывода', () => {
  it('интервал через ноль опознаётся', () => {
    expect(crossesZero(-10, 5)).toBe(true);
  });

  it('интервал целиком по одну сторону — нет', () => {
    expect(crossesZero(1, 5)).toBe(false);
    expect(crossesZero(-5, -1)).toBe(false);
  });

  it('касание нуля границей считается пересечением: ноль внутри диапазона', () => {
    expect(crossesZero(0, 5)).toBe(true);
    expect(crossesZero(-5, 0)).toBe(true);
  });

  it('бесконечная граница не даёт молчаливого false', () => {
    expect(crossesZero(-Infinity, 5)).toBe(false);
  });
});
