import { describe, expect, it } from 'vitest';
import {
  CAPACITY,
  CONVERSION,
  CURRENCIES,
  hourlyCostFor,
  hourlyCostIn,
  LEAK_SHARE,
  PAYROLL_COVERAGE,
  RECOVERY,
  REFINE_OPTIONS,
  WEEKS_PER_MONTH,
} from '../config/estimates.js';
import { SCALE_QUESTIONS } from '../config/scale.js';
import { buildScale } from './scale-answers.js';
import { SYMPTOM_TO_NODE, type SymptomMapping } from '../config/symptom-to-node.js';
import { SYMPTOMS } from '../config/symptoms.js';
import {
  consistencyOf,
  estimate,
  minimumPayroll,
  moneyBase,
  monthlyProfit,
  monthlyRevenue,
  pickSteps,
  SCALE_QUESTION_COUNT,
  staffFactor,
  zoneTotals,
  type Refinement,
  type ScaleAnswers,
} from './estimate.js';

const USD = CURRENCIES[0]!;
const base: ScaleAnswers = { employees: 4, leads: 100, check: 1000, margin: 0.4, currency: USD };

function scale(over: Partial<ScaleAnswers> = {}): ScaleAnswers {
  return { ...base, ...over };
}

describe('оценка: вилка остаётся вилкой', () => {
  it('низ строго меньше верха на каждой строке и в итоге', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale());
    expect(est.lines.length).toBeGreaterThan(0);
    for (const line of est.lines) {
      expect(line.amount.low).toBeLessThan(line.amount.high);
    }
    expect(est.money.low).toBeLessThan(est.money.high);
    expect(est.moneyRounded.low).toBeLessThan(est.moneyRounded.high);
  });

  it('пустой выбор даёт ноль, а не «минимум шага валюты»', () => {
    const est = estimate([], scale());
    expect(est.money).toEqual({ low: 0, high: 0 });
    expect(est.moneyRounded).toEqual({ low: 0, high: 0 });
  });

  /**
   * The range must stay USEFUL. A 3.6× spread ("$3.3–12k") is formally honest,
   * but a director can do nothing with it: such a figure can be neither disputed
   * nor budgeted.
   *
   * 🔴 THE THRESHOLDS ARE SPLIT BY MEASUREMENT, NOT LOOSENED. The honest factor
   * "turns into money" (0.3–0.45) widened a SINGLE manual-work line:
   * 3–5 h/week (×1.67) × rate 11–15 (×1.36) × realisable share (×1.5) = ×3.41 —
   * measured on production code. This widening can only be removed by narrowing
   * the coefficient itself, i.e. by lying about precision that does not exist.
   *
   * The total remains usable: the channels average each other out and the full
   * set gives ×2.58 (measured). Hence two thresholds, each tied to its own
   * measurement: a line ≤ 3.5, the TOTAL of the full set ≤ 2.6.
   */
  it('итоговая вилка не шире 2,6× — иначе оценкой нельзя пользоваться', () => {
    const всё = estimate(SYMPTOMS.map((s) => s.id), scale());
    const итог = всё.money.high / всё.money.low;
    expect(итог, `полный набор дал разброс ${итог.toFixed(2)}×`).toBeLessThanOrEqual(2.6);

    for (const ids of [['chat-leads'], ['manual-report'], ['bus-factor']]) {
      const est = estimate(ids, scale());
      const ratio = est.money.high / est.money.low;
      expect(ratio, `симптомы ${ids.join(',')} дали разброс ${ratio.toFixed(2)}×`).toBeLessThanOrEqual(3.5);
    }
  });

  it('округление итога РАСШИРЯЕТ вилку, а не сужает', () => {
    const est = estimate(['chat-leads'], scale());
    expect(est.moneyRounded.low).toBeLessThanOrEqual(est.money.low);
    expect(est.moneyRounded.high).toBeGreaterThanOrEqual(est.money.high);
  });
});

describe('оценка: числа выводимые', () => {
  it('произведение сомножителей строки leak сходится с её суммой', () => {
    const est = estimate(['chat-leads'], scale());
    const line = est.lines[0]!;
    const mapping = SYMPTOM_TO_NODE.find((m) => m.symptomId === 'chat-leads')!;
    const share = LEAK_SHARE[mapping.severity];
    /**
     * Independent recomputation by the FORMULA, with coefficients from the config.
     * The numbers 0.2/0.35 used to be hard-coded here — and tuning the conversion
     * broke a test that has nothing to do with conversion. The lock guards the set
     * of factors; the values themselves are covered by monotonicity and range width.
     */
    const expectedLow = base.leads * share.low * CONVERSION.low * base.check * base.margin;
    const expectedHigh = base.leads * share.high * CONVERSION.high * base.check * base.margin;
    expect(line.amount.low).toBeCloseTo(expectedLow, 6);
    expect(line.amount.high).toBeCloseTo(expectedHigh, 6);
    /**
     * 🔴 AND SEPARATELY — THAT MARGIN TAKES PART AT ALL. Without this line,
     * removing the margin factor from the formula would survive the check above:
     * it is built from the same constants and would move together with the code.
     * The basis is external — the sum must be strictly less than the same formula
     * on REVENUE.
     */
    expect(line.amount.high).toBeLessThan(base.leads * share.high * CONVERSION.high * base.check);
    expect(line.factors.map((f) => f.label)).toContain('прибыль с заказа');
  });

  it('в строке time видно часы, недели и цену часа', () => {
    const est = estimate(['manual-report'], scale());
    const line = est.lines[0]!;
    expect(line.channel).toBe('time');
    expect(line.hours).not.toBeNull();
    const labels = line.factors.map((f) => f.label);
    expect(labels).toContain('часов в неделю');
    expect(labels).toContain('недель в месяце');
    expect(labels).toContain('час работы');
    /**
     * A comma on screen, not a dot: "4.33 weeks per month" in the middle of a
     * Russian line reads as a typo exactly where the page asks for trust.
     */
    const недели = line.factors.find((f) => f.label === 'недель в месяце')!;
    expect(недели.value).toBe('4,33');
    expect(недели.mul).toEqual({ low: WEEKS_PER_MONTH, high: WEEKS_PER_MONTH });
    // and no factor prints the multiplication sign itself — the markup draws it
    for (const f of line.factors) expect(f.value, `«${f.value}» несёт лишний ×`).not.toContain('×');
  });

  it('каждая строка несёт минимум два сомножителя — иначе пересчитывать нечего', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale());
    for (const line of est.lines) expect(line.factors.length).toBeGreaterThanOrEqual(2);
  });
});

describe('оценка: монотонность по ответам масштаба', () => {
  it('больше заявок — не меньше денег', () => {
    const few = estimate(['chat-leads'], scale({ leads: 20 }));
    const many = estimate(['chat-leads'], scale({ leads: 400 }));
    expect(many.money.high).toBeGreaterThan(few.money.high);
  });

  it('больше чек — не меньше денег', () => {
    const cheap = estimate(['chat-leads'], scale({ check: 100 }));
    const rich = estimate(['chat-leads'], scale({ check: 5000 }));
    expect(rich.money.high).toBeGreaterThan(cheap.money.high);
  });

  it('больше людей — больше ручного труда, но множитель упирается в потолок', () => {
    const small = estimate(['manual-report'], scale({ employees: 3 }));
    const big = estimate(['manual-report'], scale({ employees: 40 }));
    const huge = estimate(['manual-report'], scale({ employees: 400 }));
    expect(big.hours.high).toBeGreaterThan(small.hours.high);
    expect(huge.hours.high).toBeCloseTo(big.hours.high, 6);
    expect(staffFactor(400)).toBeLessThanOrEqual(2.2);
  });

  it('штат ниже базового не уменьшает часы ниже заданных конфигом', () => {
    expect(staffFactor(1)).toBe(1);
    expect(staffFactor(5)).toBe(1);
  });
});

describe('оценка: дедупликация max-per-node', () => {
  /** two symptoms into ONE node — the production config has no such pairs */
  const collide: Record<string, SymptomMapping> = {
    'chat-leads': { symptomId: 'chat-leads', nodeId: 'traffic', channel: 'leak', severity: 3 },
    'slow-first-reply': { symptomId: 'slow-first-reply', nodeId: 'traffic', channel: 'leak', severity: 1 },
  };

  it('в сумму идёт только самый дорогой симптом узла', () => {
    const both = estimate(['chat-leads', 'slow-first-reply'], scale(), {}, (id) => collide[id]);
    const alone = estimate(['chat-leads'], scale(), {}, (id) => collide[id]);
    expect(both.lines).toHaveLength(2);
    expect(both.lines.filter((l) => l.absorbed)).toHaveLength(1);
    expect(both.money.high).toBeCloseTo(alone.money.high, 6);
  });

  it('поглощена именно слабая строка, а не первая попавшаяся', () => {
    const est = estimate(['slow-first-reply', 'chat-leads'], scale(), {}, (id) => collide[id]);
    const absorbed = est.lines.find((l) => l.absorbed);
    expect(absorbed?.symptomId).toBe('slow-first-reply');
  });

  it('разные узлы складываются', () => {
    const one = estimate(['chat-leads'], scale());
    const two = estimate(['chat-leads', 'manual-report'], scale());
    expect(two.money.high).toBeGreaterThan(one.money.high);
    expect(two.lines.every((l) => !l.absorbed)).toBe(true);
  });

  /**
   * 🔴 THE MAIN PRODUCT INVARIANT. The earlier version allowed a mismatch when a
   * cap triggered and checked only the SIGN ("the total is less than the sum of
   * lines") — a ×52 mismatch passed green. The page promises "recompute it
   * yourself", so equality must hold ALWAYS: the cap now compresses the lines
   * themselves, not the total.
   */
  it('итог ВСЕГДА равен сумме непоглощённых строк — и с потолком, и без', () => {
    const наборы = [
      { ids: ['chat-leads'], s: scale() },
      { ids: ['manual-report', 'bus-factor'], s: scale() },
      { ids: SYMPTOMS.map((x) => x.id), s: scale() },
      { ids: SYMPTOMS.map((x) => x.id), s: scale({ employees: 1, leads: 12, check: 60 }) },
      { ids: SYMPTOMS.map((x) => x.id), s: scale({ employees: 60, leads: 600, check: 20000 }) },
    ];
    for (const { ids, s } of наборы) {
      const est = estimate(ids, s);
      const строки = est.lines.filter((l) => !l.absorbed);
      const суммаВерх = строки.reduce((acc, l) => acc + l.amount.high, 0);
      const суммаНиз = строки.reduce((acc, l) => acc + l.amount.low, 0);
      const часыВерх = строки.reduce((acc, l) => acc + (l.hours?.high ?? 0), 0);
      expect(est.money.high, `верх при ${ids.length} симптомах`).toBeCloseTo(суммаВерх, 6);
      expect(est.money.low, `низ при ${ids.length} симптомах`).toBeCloseTo(суммаНиз, 6);
      expect(est.hours.high, `часы при ${ids.length} симптомах`).toBeCloseTo(часыВерх, 6);
    }
  });

  it('потолок сжимает строки, а не схлопывает вилку в точку', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale({ employees: 1, leads: 12, check: 60 }));
    expect(est.capped.time || est.capped.money).toBe(true);
    expect(est.money.low).toBeLessThan(est.money.high);
    expect(est.hours.low).toBeLessThan(est.hours.high);
  });

  it('деньги канала time сжимаются вместе с часами — экран не противоречит себе', () => {
    const ids = SYMPTOM_TO_NODE.filter((m) => m.channel === 'time').map((m) => m.symptomId);
    const est = estimate(ids, scale({ employees: 1 }));
    expect(est.capped.time).toBe(true);
    const строки = est.lines.filter((l) => !l.absorbed);
    // money per hour did not drift: total/hours = rate, as in a single line
    const ставкаИтога = est.money.high / est.hours.high;
    const ставкаСтроки = строки[0]!.amount.high / строки[0]!.hours!.high;
    expect(ставкаИтога).toBeCloseTo(ставкаСтроки, 6);
  });
});

describe('оценка: замки, найденные adversarial-ревью', () => {
  /**
   * The earlier test compared the value with the same constant
   * (`String(WEEKS_PER_MONTH)`), so replacing 4.33 → 1 survived the whole suite:
   * money of the `time` channel dropped 4.33 times, and monotonicity and range
   * width do not notice that. The basis must be EXTERNAL: weeks per month is
   * exactly 52/12.
   */
  it('недель в месяце — 52/12, а не произвольное число', () => {
    expect(WEEKS_PER_MONTH).toBeCloseTo(52 / 12, 2);
    const est = estimate(['manual-report'], scale({ employees: 4 }));
    const часы = est.lines[0]!.hours!;
    // 3–5 h/week with headcount below the base → 13..22 h/mo
    expect(часы.low).toBeGreaterThan(12);
    expect(часы.high).toBeLessThan(23);
  });

  it('число ответов считает только те симптомы, что реально посчитаны', () => {
    expect(estimate(['chat-leads'], scale()).answersUsed).toBe(1 + SCALE_QUESTION_COUNT);
    expect(estimate(['нет-такого', 'chat-leads', 'и-этого-нет'], scale()).answersUsed).toBe(1 + SCALE_QUESTION_COUNT);
    expect(estimate([], scale()).answersUsed).toBe(SCALE_QUESTION_COUNT);
    // the screen names BOTH numbers, so the split must be honest
    expect(estimate(['нет-такого', 'chat-leads'], scale()).symptomsUsed).toBe(1);
  });

  it('первые шаги: не больше трёх, все разные, по самым дорогим зонам', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale());
    const steps = pickSteps(est);
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.length).toBeLessThanOrEqual(3);
    expect(new Set(steps.map((s) => s.zone)).size).toBe(steps.length);
    // the order matches the order of zones by money
    const топЗоны = zoneTotals(est).map((z) => z.zone);
    expect(steps.map((s) => s.zone)).toEqual(топЗоны.slice(0, steps.length));
  });

  it('один симптом — один шаг, а не пустой блок и не три одинаковых', () => {
    const steps = pickSteps(estimate(['chat-leads'], scale()));
    expect(steps).toHaveLength(1);
    expect(steps[0]!.zone).toBe('attract');
  });

  it('зоны считаются без поглощённых строк — иначе дубль двоил бы зону', () => {
    // REAL ids are used: a line is created only if the symptom exists, otherwise
    // substituting the mapping checks nothing — the estimate simply skips the input
    const collide: Record<string, SymptomMapping> = {
      'chat-leads': { symptomId: 'chat-leads', nodeId: 'traffic', channel: 'leak', severity: 3 },
      'lost-followup': { symptomId: 'lost-followup', nodeId: 'traffic', channel: 'leak', severity: 3 },
    };
    const est = estimate(['chat-leads', 'lost-followup'], scale(), {}, (id) => collide[id]);
    const зоны = zoneTotals(est);
    expect(зоны).toHaveLength(1);
    expect(зоны[0]!.amount.high).toBeCloseTo(est.lines.find((l) => !l.absorbed)!.amount.high, 6);
  });

  it('потолок берётся от ВЕРХНЕЙ границы ПРИБЫЛИ, а не от нижней и не от выручки', () => {
    const s = scale({ leads: 600, check: 20000 });
    const est = estimate(SYMPTOMS.map((x) => x.id), s);
    const отПрибыли = est.lines
      .filter((l) => !l.absorbed && l.channel !== 'time')
      .reduce((acc, l) => acc + l.amount.high, 0);
    const profit = monthlyProfit(s);
    expect(отПрибыли).toBeLessThanOrEqual(profit.high * CAPACITY.maxShareOfMargin + 1e-6);
    // if the limit were computed from profit.low, it would be noticeably lower
    expect(отПрибыли).toBeGreaterThan(profit.low * CAPACITY.maxShareOfMargin * 0.9);
    /**
     * And separately — that the base is PROFIT, not revenue. Without this line,
     * putting `monthlyRevenue` back in place of `monthlyProfit` would survive the
     * test: at margin 0.4 the revenue-based limit is 2.5 times higher and does not
     * break the first check.
     */
    expect(отПрибыли).toBeLessThan(monthlyRevenue(s).high * CAPACITY.maxShareOfMargin);
  });
});

describe('оценка: уточнение своими числами', () => {
  /**
   * The point of refinement is not "precision for its own sake" but ownership of
   * the number. While the formula holds a typical coefficient, it is our
   * estimate of someone else's business; once the user puts in their own, the
   * estimate becomes theirs and the range narrows.
   */
  it('уточнение СУЖАЕТ вилку — иначе смысла проходить второй раз нет', () => {
    const типовая = estimate(['chat-leads'], scale());
    const своя = estimate(['chat-leads'], scale(), { 'chat-leads': { share: 0.07 } });
    const разбросТиповой = типовая.money.high / типовая.money.low;
    const разбросСвой = своя.money.high / своя.money.low;
    expect(разбросСвой).toBeLessThan(разбросТиповой);
  });

  it('своё число ДЕЙСТВИТЕЛЬНО меняет результат, а не украшает его', () => {
    const мало = estimate(['chat-leads'], scale(), { 'chat-leads': { share: 0.03 } });
    const много = estimate(['chat-leads'], scale(), { 'chat-leads': { share: 0.3 } });
    expect(много.money.high).toBeGreaterThan(мало.money.high * 5);
  });

  it('уточнение работает во всех трёх каналах', () => {
    const пары: Array<[string, Refinement]> = [
      ['chat-leads', { share: 0.25 }],
      ['manual-report', { hoursPerWeek: 12 }],
      ['bus-factor', { timesPerYear: 12 }],
    ];
    for (const [id, ref] of пары) {
      const типовая = estimate([id], scale());
      const своя = estimate([id], scale(), { [id]: ref });
      expect(своя.money.high, `канал симптома ${id} не реагирует на уточнение`).not.toBeCloseTo(
        типовая.money.high,
        2,
      );
      expect(своя.lines[0]!.refined).toBe(true);
    }
  });

  it('точность считает уточнённые строки и показывает разброс', () => {
    const est = estimate(['chat-leads', 'manual-report', 'bus-factor'], scale(), {
      'chat-leads': { share: 0.1 },
    });
    expect(est.precision.refined).toBe(1);
    expect(est.precision.total).toBe(3);
    expect(est.precision.spread).toBeGreaterThan(1);
    expect(est.precision.spread).toBeLessThan(estimate(['chat-leads', 'manual-report', 'bus-factor'], scale()).precision.spread + 0.01);
  });

  it('уточнение всех строк сужает итог заметно сильнее одного', () => {
    const ids = ['chat-leads', 'manual-report', 'bus-factor'];
    const одно = estimate(ids, scale(), { 'chat-leads': { share: 0.1 } });
    const всё = estimate(ids, scale(), {
      'chat-leads': { share: 0.1 },
      'manual-report': { hoursPerWeek: 4 },
      'bus-factor': { timesPerYear: 2 },
    });
    expect(всё.precision.spread).toBeLessThan(одно.precision.spread);
    expect(всё.precision.refined).toBe(3);
  });

  it('уточнённая строка всё равно остаётся вилкой — человек помнит, а не выгружает', () => {
    const est = estimate(['chat-leads'], scale(), { 'chat-leads': { share: 0.12 } });
    expect(est.money.low).toBeLessThan(est.money.high);
    expect(est.money.high / est.money.low).toBeGreaterThan(1.1);
  });

  /**
   * 🔴 LOCK ON A LIVE DEFECT. Lines were sorted by the CURRENT sum, and after a
   * refinement the line instantly moved elsewhere — the user tapped "3%" and
   * lost sight of the very line they were refining.
   */
  it('порядок строк не меняется от уточнения', () => {
    const ids = ['chat-leads', 'manual-report', 'bus-factor'];
    const до = estimate(ids, scale()).lines.map((l) => l.symptomId);
    for (const ref of [{ 'chat-leads': { share: 0.03 } }, { 'chat-leads': { share: 0.3 } }]) {
      const после = estimate(ids, scale(), ref).lines.map((l) => l.symptomId);
      expect(после, `порядок поехал при уточнении ${JSON.stringify(ref)}`).toEqual(до);
    }
  });

  it('сумма строк сходится с итогом и при уточнении', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale(), {
      'chat-leads': { share: 0.2 },
      'manual-report': { hoursPerWeek: 8 },
    });
    const сумма = est.lines.filter((l) => !l.absorbed).reduce((a, l) => a + l.amount.high, 0);
    expect(est.money.high).toBeCloseTo(сумма, 6);
  });
});

describe('оценка: перекрытие потерь (двойной счёт)', () => {
  const поток = ['chat-leads', 'slow-first-reply', 'lost-followup'];

  /**
   * 🔴 LOCK FROM A MEASUREMENT. Three symptoms describe ONE lead flow, and with
   * naive addition they took up to 52% of all requests — while revenue in the
   * same model is computed from the WHOLE flow. A remainder cascade physically
   * cannot exceed the flow itself.
   */
  it('потери потока не превышают самой выручки, из которой считаются', () => {
    for (const s of [scale(), scale({ leads: 12, check: 60 }), scale({ leads: 600, check: 20000 })]) {
      const est = estimate(поток, s);
      const потерии = est.lines.filter((l) => !l.absorbed).reduce((acc, l) => acc + l.amount.high, 0);
      expect(потерии).toBeLessThan(monthlyRevenue(s).high);
    }
  });

  /**
   * 🔴 THE LOCK IS TIED TO THE PARAMETER, NOT TO AN EYEBALLED NUMBER. The
   * earlier 0.85 threshold was taken from the loss shares of that time; after
   * they were lowered it started failing on a CORRECT cascade — the size of the
   * double-counting discount is proportional to the shares themselves, and a
   * fixed threshold guards the old coefficients, not the rule.
   *
   * Now the expected value is computed by the sequential-funnel formula straight
   * from `LEAK_SHARE`: the second line is taken from the remainder after the
   * first, the third — from the remainder after two. Editing the coefficients
   * does not break the lock; replacing the cascade with a naive sum does.
   */
  it('три симптома про поток складываются каскадом по остатку, а не наивно', () => {
    const s = scale();
    const вместе = estimate(поток, s);
    const порознь = поток.map((id) => ({ id, high: estimate([id], s).lines[0]!.amount.high }));
    // cascade order — by descending sum, as in the model itself
    порознь.sort((a, b) => b.high - a.high);

    let остаток = 1;
    let ожидаемо = 0;
    for (const { id, high } of порознь) {
      ожидаемо += high * остаток;
      остаток *= 1 - LEAK_SHARE[SYMPTOM_TO_NODE.find((m) => m.symptomId === id)!.severity].high;
    }
    expect(вместе.money.high).toBeCloseTo(ожидаемо, 6);

    // and separately — that the cascade removes anything at all and the lines did not collapse into one
    const наивно = порознь.reduce((a, x) => a + x.high, 0);
    expect(вместе.money.high).toBeLessThan(наивно);
    expect(вместе.money.high).toBeGreaterThan(порознь[0]!.high);
  });

  /**
   * PROPORTIONS are checked, not absolute sums: on top of the overlap there is
   * the capacity cap, which compresses all lines at once. The ratio "addition to
   * the most expensive one" does not depend on the cap — that is what the lock
   * rests on.
   */
  it('в группе уменьшаются добавки, а не самый дорогой симптом', () => {
    const s = scale({ leads: 20, check: 5000 });
    const вместе = estimate(поток, s);
    const самый = вместе.lines.find((l) => l.symptomId === 'chat-leads')!;
    const добавка = вместе.lines.find((l) => l.symptomId === 'lost-followup')!;

    const порознь = {
      самый: estimate(['chat-leads'], s).lines[0]!.amount.high,
      добавка: estimate(['lost-followup'], s).lines[0]!.amount.high,
    };
    const отношениеПорознь = порознь.добавка / порознь.самый;
    const отношениеВместе = добавка.amount.high / самый.amount.high;
    expect(отношениеВместе).toBeLessThan(отношениеПорознь * 0.95);
  });

  it('симптомы из РАЗНЫХ групп не перекрываются', () => {
    const вместе = estimate(['chat-leads', 'manual-docs'], scale());
    const порознь =
      estimate(['chat-leads'], scale()).money.high + estimate(['manual-docs'], scale()).money.high;
    expect(вместе.money.high).toBeCloseTo(порознь, 6);
  });

  it('часы трёх симптомов про разбросанные данные тоже не складываются наивно', () => {
    const данные = ['no-single-base', 'no-status', 'manual-report'];
    const вместе = estimate(данные, scale());
    const порознь = данные.reduce((acc, id) => acc + estimate([id], scale()).hours.high, 0);
    expect(вместе.hours.high).toBeLessThan(порознь * 0.85);
  });
});

describe('оценка: потолок здравого смысла', () => {
  const all = SYMPTOMS.map((s) => s.id);

  it('нельзя терять больше времени, чем есть у компании', () => {
    for (const employees of [1, 2, 4, 10, 60]) {
      const est = estimate(all, scale({ employees }));
      const fund = employees * CAPACITY.hoursPerEmployeeMonth;
      expect(
        est.hours.high,
        `при ${employees} сотрудниках вышло ${est.hours.high.toFixed(0)} ч из фонда ${fund} ч`,
      ).toBeLessThanOrEqual(fund * CAPACITY.maxShareOfTime + 1e-6);
    }
  });

  /**
   * 🔴 Only the channels computed from revenue are limited by it — lost flow and
   * risk events. Manual-work costs hit the TIME budget: the earlier version
   * clamped them by revenue, and a single line "3–5 h/week × $10–15" gave a
   * total BELOW itself.
   */
  it('потери потока и рисков не превышают долю выручки', () => {
    for (const leads of [12, 35, 100, 600]) {
      const est = estimate(all, scale({ leads }));
      const отВыручки = est.lines
        .filter((l) => !l.absorbed && l.channel !== 'time')
        .reduce((acc, l) => acc + l.amount.high, 0);
      const profit = monthlyProfit(scale({ leads })).high;
      expect(отВыручки).toBeLessThanOrEqual(profit * CAPACITY.maxShareOfMargin + 1e-6);
    }
  });

  it('строка ручного труда никогда не больше итога — потолок не бьёт по своему же слагаемому', () => {
    for (const scenario of [
      { employees: 2, leads: 12, check: 60 },
      { employees: 4, leads: 35, check: 1200 },
      { employees: 25, leads: 260, check: 5000 },
    ]) {
      const est = estimate(['manual-report'], scale(scenario));
      const строка = est.lines[0]!;
      expect(est.money.high, `${JSON.stringify(scenario)}`).toBeGreaterThanOrEqual(строка.amount.high - 1e-6);
    }
  });

  /**
   * 🔴 LOCK FROM A MEASUREMENT: for a company of two people with 12 leads at $60
   * the estimate reached 852% of its own monthly revenue — manual work was not
   * limited by money at all. A number of that order reads as a broken calculator.
   *
   * 🔴 The earlier version ran four scenes in dollars and divided by
   * max(profit, payroll) — a value that on consistent answers is GREATER than
   * `moneyBase`, i.e. it measured more leniently than the cap promises. The
   * invariant held thanks to grid discreteness (maximum 0.792 against a 0.8
   * threshold): changing the ₽ rate gave 2,010 violations, `PAYROLL_COVERAGE`
   * 0.5 → 0.35 gave 36,115, and the lock stayed silent. Now: the whole grid × 3
   * currencies × three symptom sets × without refinements and with maximum ones,
   * divided by a base recomputed here.
   */
  describe('итог ≤ доли денег компании (общий срез по moneyBase)', () => {
    const труд = SYMPTOM_TO_NODE.filter((m) => m.channel === 'time').map((m) => m.symptomId);
    const безТруда = SYMPTOM_TO_NODE.filter((m) => m.channel !== 'time').map((m) => m.symptomId);
    const НАБОРЫ = [
      ['все', all],
      ['только труд', труд],
      ['без труда', безТруда],
    ] as const;
    /** maximum of each channel among the refinement options on screen */
    const МАКС: Record<string, Refinement> = Object.fromEntries(
      SYMPTOM_TO_NODE.map((m) => [
        m.symptomId,
        m.channel === 'leak'
          ? { share: Math.max(...REFINE_OPTIONS.leak) }
          : m.channel === 'time'
            ? { hoursPerWeek: Math.max(...REFINE_OPTIONS.time) }
            : { timesPerYear: Math.max(...REFINE_OPTIONS.riskPerYear) },
      ]),
    );
    const УТОЧНЕНИЯ = [
      ['без уточнений', {}],
      ['максимум уточнений', МАКС],
    ] as const;

    /** the base is computed HERE, independently of `moneyBase`: otherwise the lock divides by what it checks */
    function основа(s: ScaleAnswers): number {
      const прибыль = monthlyProfit(s).high;
      const фонд = minimumPayroll(s);
      return прибыль >= PAYROLL_COVERAGE * фонд ? прибыль : Math.max(прибыль, фонд);
    }

    function сетка(): Array<{ code: string; s: ScaleAnswers; tag: string }> {
      const ids = (q: string): string[] => SCALE_QUESTIONS.find((x) => x.id === q)!.presets.map((p) => p.id);
      const out: Array<{ code: string; s: ScaleAnswers; tag: string }> = [];
      for (const cur of CURRENCIES)
        for (const employees of ids('employees'))
          for (const leads of ids('leads'))
            for (const check of ids('check'))
              for (const margin of ids('margin')) {
                const choice = { employees, leads, check, margin };
                out.push({ code: cur.code, s: buildScale(choice, cur.code), tag: `${cur.code} ${JSON.stringify(choice)}` });
              }
      return out;
    }
    const СЕТКА = сетка();

    it('сетка полная: 625 раскладов × 3 валюты', () => {
      expect(СЕТКА).toHaveLength(625 * 3);
    });

    it('на всей сетке итог не выше порога от основы — во всех валютах, наборах и уточнениях', () => {
      for (const { s, tag } of СЕТКА) {
        // the cap base in the code matches the base computed here independently
        expect(moneyBase(s), tag).toBeCloseTo(основа(s), 6);
        for (const [набор, ids] of НАБОРЫ)
          for (const [утч, ref] of УТОЧНЕНИЯ) {
            const est = estimate(ids, s, ref);
            const доля = est.money.high / основа(s);
            expect(доля, `${tag} ${набор} ${утч}: ${(доля * 100).toFixed(1)}% денег компании`).toBeLessThanOrEqual(
              CAPACITY.maxTotalShareOfMargin + 1e-9,
            );
          }
      }
    });

    /**
     * AN EMERGENCY BRAKE, NOT THE ANSWER FORMULA. On the presets the cap does not
     * bind: the total is strictly below the threshold. If a config edit (hourly
     * rate, `PAYROLL_COVERAGE`, coefficients) brings the presets to the threshold,
     * the cap will silently start cutting typical answers — that must be a
     * conscious decision, so this turns red.
     */
    it('на пресетах общий срез не связывает — он аварийный', () => {
      let связал = 0;
      const примеры: string[] = [];
      for (const { s, tag } of СЕТКА)
        for (const [набор, ids] of НАБОРЫ)
          for (const [утч, ref] of УТОЧНЕНИЯ) {
            const доля = estimate(ids, s, ref).money.high / основа(s);
            if (доля >= CAPACITY.maxTotalShareOfMargin - 1e-6) {
              связал++;
              if (примеры.length < 3) примеры.push(`${tag} ${набор} ${утч}`);
            }
          }
      expect(связал, `срез связал на пресетах ${связал} раз: ${примеры.join('; ')}`).toBe(0);
    });

    /**
     * AN OFF-GRID SCENE WHERE SPECIFICALLY THIS CAP BINDS. Without the cap this
     * gives 80.25% of the company's money (measured): 8 people, 100 leads, check
     * ₾2,987, margin 0.15, all symptoms and maximum refinements. The second scene
     * has no refinements at all.
     */
    const ВНЕ_СЕТКИ = [
      {
        tag: '₾ 8 чел / 100 заявок / ₾2 987 / 0,15 / максимум уточнений',
        s: { employees: 8, leads: 100, check: 2987, margin: 0.15, currency: CURRENCIES.find((c) => c.code === 'GEL')! },
        ref: МАКС,
      },
      {
        tag: '₽ 2 чел / 5 заявок / ₽450k / 0,15 / без уточнений',
        s: { employees: 2, leads: 5, check: 450000, margin: 0.15, currency: CURRENCIES.find((c) => c.code === 'RUB')! },
        ref: {},
      },
    ];

    it('вне сетки срез связывает: итог ровно на пороге, множитель виден в КАЖДОЙ строке, флаг поднят', () => {
      for (const { tag, s, ref } of ВНЕ_СЕТКИ) {
        const est = estimate(all, s, ref);
        expect(est.money.high / основа(s), tag).toBeCloseTo(CAPACITY.maxTotalShareOfMargin, 9);
        expect(est.capped.money, tag).toBe(true);
        // the cap is overall: it is present in labour lines too, where the flow limit does not reach
        for (const line of est.lines.filter((l) => !l.absorbed)) {
          expect(
            line.factors.some((f) => f.label === 'предел вашей прибыли'),
            `${tag}: «${line.title}» без видимого среза`,
          ).toBe(true);
        }
      }
    });

    it('вне сетки срез не трогает часы — только деньги', () => {
      for (const { tag, s, ref } of ВНЕ_СЕТКИ) {
        const толькоТруд = estimate(труд, s, ref);
        const всё = estimate(all, s, ref);
        expect(всё.hours.high, `${tag}: верх часов просел`).toBeCloseTo(толькоТруд.hours.high, 9);
        expect(всё.hours.low, `${tag}: низ часов просел`).toBeCloseTo(толькоТруд.hours.low, 9);
      }
    });

    /**
     * LABEL BY MODE. With the current config the cap is unreachable on disagreeing
     * answers (the total there is ≤ ~0.4 of payroll), so the mode is tested under
     * a config edit: the threshold is lowered and the cap must name itself correctly.
     */
    it('подпись среза: «предел вашей прибыли» на согласованных, «предел размера компании» на расходящихся', () => {
      const cap = CAPACITY as { maxTotalShareOfMargin: number };
      const было = cap.maxTotalShareOfMargin;
      try {
        cap.maxTotalShareOfMargin = 0.005;
        const согласованные = scale({ employees: 4, leads: 100, check: 1000, margin: 0.4 });
        const расходящиеся = scale({ employees: 60, leads: 12, check: 60, margin: 0.1 });
        expect(consistencyOf(согласованные).ok).toBe(true);
        expect(consistencyOf(расходящиеся).ok).toBe(false);
        for (const [s, label, чужая] of [
          [согласованные, 'предел вашей прибыли', 'предел размера компании'],
          [расходящиеся, 'предел размера компании', 'предел вашей прибыли'],
        ] as const) {
          const est = estimate(all, s);
          expect(est.money.high / основа(s)).toBeCloseTo(0.005, 9);
          const строкаТруда = est.lines.find((l) => l.channel === 'time' && !l.absorbed)!;
          expect(строкаТруда.factors.map((f) => f.label)).toContain(label);
          expect(строкаТруда.factors.map((f) => f.label)).not.toContain(чужая);
          // labour only: the flow limit is irrelevant here, the flag is raised by the overall cap itself
          const труда = estimate(труд, s);
          expect(труда.money.high / основа(s)).toBeCloseTo(0.005, 9);
          expect(труда.capped.money, 'срез связал, а флаг молчит').toBe(true);
        }
      } finally {
        cap.maxTotalShareOfMargin = было;
      }
    });
  });

  /**
   * 🔴 LOCK FROM A MEASUREMENT — "HOURS DROPPED BECAUSE OF AN EXTRA TICK".
   *
   * The earlier overall cap compressed both money and hours with one multiplier.
   * On a live screen this was absurd: for a company of 2 people / 12 leads / $60
   * check, seven symptoms about manual work showed "5–9 hours", while the same
   * seven PLUS seven more about flow and risks showed "4–9 hours". Marked more
   * pain, got less work. One such frame devalues the whole screen.
   *
   * Invariant: adding symptoms of OTHER channels cannot reduce hours — the
   * amount of manual work does not depend on revenue or risks.
   */
  it('часы не уменьшаются от симптомов, к ручному труду не относящихся', () => {
    const труд = SYMPTOM_TO_NODE.filter((m) => m.channel === 'time').map((m) => m.symptomId);
    const прочее = SYMPTOM_TO_NODE.filter((m) => m.channel !== 'time').map((m) => m.symptomId);
    for (const s of [
      scale({ employees: 2, leads: 12, check: 60 }),
      scale({ employees: 4, leads: 35, check: 1200 }),
      scale({ employees: 25, leads: 260, check: 5000 }),
    ]) {
      const толькоТруд = estimate(труд, s);
      const всё = estimate([...труд, ...прочее], s);
      expect(всё.hours.high, `${JSON.stringify(s)}: верх часов просел`).toBeGreaterThanOrEqual(
        толькоТруд.hours.high - 1e-9,
      );
      expect(всё.hours.low, `${JSON.stringify(s)}: низ часов просел`).toBeGreaterThanOrEqual(
        толькоТруд.hours.low - 1e-9,
      );
    }
  });

  /**
   * The basis is EXTERNAL — the hourly rate and the realisable share from the
   * config. Money per hour of manual work must equal `rate × realisable share`,
   * otherwise hours and money on screen describe different amounts of work.
   *
   * A scene WITHOUT caps (profit limits touch only money, and the ratio would
   * legitimately drift) — so a single time symptom is taken on a roomy scale
   * where no cap binds.
   */
  it('деньги за час равны ставке × доля реализуемости, а не просто ставке', () => {
    for (const s of [scale({ employees: 4, leads: 35, check: 5000 }), scale({ employees: 25, leads: 260, check: 5000 })]) {
      const est = estimate(['manual-report'], s);
      expect(est.capped).toEqual({ time: false, money: false });
      const заЧас = est.money.high / est.hours.high;
      const ставка = hourlyCostFor(s.employees).high * s.currency.perBase;
      expect(заЧас, 'деньги за час уехали от конфига').toBeCloseTo(ставка * RECOVERY.high, 6);
      // and separately: without the realisable-share factor it would be EXACTLY the rate
      expect(заЧас).toBeLessThan(ставка);
    }
  });

  it('потолок сообщается флагом, а не срабатывает молча', () => {
    const tiny = estimate(all, scale({ employees: 1, leads: 12, check: 60 }));
    expect(tiny.capped.time || tiny.capped.money).toBe(true);
  });

  it('на обычном наборе потолок не трогает оценку', () => {
    const est = estimate(['chat-leads', 'manual-report'], scale());
    expect(est.capped).toEqual({ time: false, money: false });
  });

  it('срезается только верх — низ остаётся нетронутым, если он ниже потолка', () => {
    const est = estimate(all, scale({ employees: 1 }));
    expect(est.money.low).toBeGreaterThan(0);
    expect(est.hours.low).toBeGreaterThan(0);
    expect(est.hours.low).toBeLessThanOrEqual(est.hours.high);
  });
});

describe('оценка: часы и зоны', () => {
  it('часы копятся только с канала time', () => {
    const risky = estimate(['bus-factor'], scale());
    expect(risky.hours).toEqual({ low: 0, high: 0 });
    const manual = estimate(['manual-report'], scale());
    expect(manual.hours.high).toBeGreaterThan(0);
  });

  it('зоны отсортированы по убыванию верхней границы', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale());
    const zones = zoneTotals(est);
    expect(zones.length).toBeGreaterThan(1);
    for (let i = 1; i < zones.length; i++) {
      expect(zones[i - 1]!.amount.high).toBeGreaterThanOrEqual(zones[i]!.amount.high);
    }
  });

  it('рисковое событие считается от месячной выручки', () => {
    const rev = monthlyRevenue(scale());
    expect(rev.low).toBeCloseTo(base.leads * CONVERSION.low * base.check, 6);
    expect(rev.high).toBeCloseTo(base.leads * CONVERSION.high * base.check, 6);
  });
});

describe('оценка: валюта', () => {
  /**
   * 🔴 THE INVARIANT IS SPLIT BY THE NATURE OF THE QUANTITY.
   *
   * This used to say "the answer does not depend on currency: conversion at the
   * exchange rate gives the same" — true only because the hourly rate was
   * converted at the exchange rate. The exchange rate converts MONEY, not the
   * wage level: the page declared a minimum payroll of ₾5,443 per person per
   * month ($12/hour × 168 × 2.7) for a company of 6–15 people, and a reader who
   * knows their market discarded the whole column.
   *
   * What remains true and is tested: FLOW losses (leads × share × conversion ×
   * profit per order) do not depend on the labour market and must convert at the
   * exchange rate exactly. What deliberately does NOT hold: manual-work lines —
   * they are tied to their market, and "the same business" in Tbilisi and New
   * York pays differently per hour.
   */
  it('потери потока пересчитываются курсом ровно — они не про рынок труда', () => {
    for (const code of ['GEL', 'RUB']) {
      const cur = CURRENCIES.find((c) => c.code === code)!;
      const вUsd = estimate(['chat-leads'], scale());
      const вВалюте = estimate(['chat-leads'], scale({ currency: cur, check: base.check * cur.perBase }));
      expect(вВалюте.money.high / cur.perBase, `${code}: верх`).toBeCloseTo(вUsd.money.high, 4);
      expect(вВалюте.money.low / cur.perBase, `${code}: низ`).toBeCloseTo(вUsd.money.low, 4);
    }
  });

  it('ручной труд считается по СВОЕЙ ставке рынка, а не по курсу базовой', () => {
    const gel = CURRENCIES.find((c) => c.code === 'GEL')!;
    const inUsd = estimate(['manual-report'], scale());
    const inGel = estimate(['manual-report'], scale({ currency: gel }));
    // hours are the same work: the market changes the price of an hour, not their number
    expect(inGel.hours.high).toBeCloseTo(inUsd.hours.high, 6);
    // while the money for it is at the Georgian rate, which is NOT the dollar rate converted
    const поКурсу = inUsd.money.high * gel.perBase;
    expect(inGel.money.high).not.toBeCloseTo(поКурсу, 2);
    expect(inGel.money.high / inGel.hours.high).toBeCloseTo(
      hourlyCostIn(base.employees, gel).high * RECOVERY.high,
      6,
    );
  });

  /**
   * Market rates must stay tiered by headcount — in the same order as the base
   * ones. Otherwise a "dedicated specialist" would be cheaper than a generalist.
   */
  it('у каждой валюты со своей таблицей ступени растут со штатом', () => {
    for (const cur of CURRENCIES) {
      if (!cur.hourly) continue;
      const ставки = [2, 10, 25, 60].map((e) => hourlyCostIn(e, cur));
      for (let i = 1; i < ставки.length; i++) {
        expect(ставки[i]!.low, `${cur.code}: ступень ${i} не выше предыдущей`).toBeGreaterThan(ставки[i - 1]!.low);
        expect(ставки[i]!.high).toBeGreaterThan(ставки[i - 1]!.high);
        expect(ставки[i]!.high).toBeGreaterThan(ставки[i]!.low);
      }
    }
  });

  /**
   * A currency WITHOUT its own table must keep working via the exchange rate:
   * that is how any new currency behaves until rates are specified for it.
   */
  it('валюта без своей таблицы считается по курсу базовой ставки', () => {
    const выдуманная = { code: 'XXX', symbol: '¤', perBase: 4, step: 500 };
    expect(hourlyCostIn(10, выдуманная).low).toBeCloseTo(hourlyCostFor(10).low * 4, 9);
    expect(hourlyCostIn(10, выдуманная).high).toBeCloseTo(hourlyCostFor(10).high * 4, 9);
  });

  /**
   * 🔴 THE CONSISTENCY GUARD JUDGES BY THE SAME RATE that is printed in the
   * lines. Otherwise the page refuses to compute based on one figure while
   * showing another.
   */
  it('минимальный фонд оплаты считается по ставке рынка показа', () => {
    const gel = CURRENCIES.find((c) => c.code === 'GEL')!;
    const s = scale({ currency: gel, employees: 10 });
    expect(minimumPayroll(s)).toBeCloseTo(10 * CAPACITY.hoursPerEmployeeMonth * hourlyCostIn(10, gel).low, 6);
    // and it is noticeably lower than the earlier exchange-rate version, which gave ₾54,432
    expect(minimumPayroll(s)).toBeLessThan(10 * CAPACITY.hoursPerEmployeeMonth * hourlyCostFor(10).low * gel.perBase);
  });

  it('мельче шага валюты — отдельное состояние, одинаковое во всех валютах', () => {
    for (const code of ['USD', 'GEL', 'RUB']) {
      const cur = CURRENCIES.find((c) => c.code === code)!;
      const est = estimate(['rework'], {
        employees: 2,
        leads: 12,
        check: 60 * cur.perBase,
        margin: 0.4,
        currency: cur,
      });
      expect(est.belowStep, `${code}: копейки обязаны читаться как «меньше шага»`).toBe(true);
    }
  });
});
