import { describe, it, expect } from 'vitest';
import {
  practicalCapacity, capacityCostRate, tdabcReport, traditionalAbc, smearedIdleCost,
  reworkLoopCost, stationCostBreakdown,
  throughputPerConstraintUnit, pureMixProfit, absorptionCosting, reconcileTaVsAbc,
  acceptWhenCapacityIsBought,
  type TdabcActivity, type ConstrainedProduct,
} from './tdabc.js';

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* ═══════════════════════════════════════════════════════════════════════
 * ANCHOR: Kaplan R. S., Anderson S. R., "Time-Driven Activity-Based Costing",
 * HBS Working Paper 04-045, pp. 4, 6–9. The primary source was read VERBATIM
 * (PDF from hbs.edu), not through a secondary retelling.
 * ═══════════════════════════════════════════════════════════════════════ */

const KA_COST = 560_000; // $ per quarter
const KA_CAPACITY = 700_000; // minutes of practical capacity
const KA_ACTIVITIES: TdabcActivity[] = [
  { name: 'handle customer order', unitTime: 40, quantity: 9_800 },
  { name: 'process customer complaint', unitTime: 220, quantity: 280 },
  { name: 'perform credit check', unitTime: 250, quantity: 500 },
];

describe('Ф36: TDABC-якорь Kaplan & Anderson — сверен с первоисточником', () => {
  it('ставка мощности $0.80/мин (независимо: 560000/700000)', () => {
    expect(capacityCostRate(KA_COST, KA_CAPACITY)).toBeCloseTo(0.8, 12);
    expect(capacityCostRate(KA_COST, KA_CAPACITY)).toBeCloseTo(560_000 / 700_000, 15);
  });

  it('практическая мощность = 80% теоретической: 31680 мин/квартал → 25344 (в статье округлено до 25000)', () => {
    expect(practicalCapacity(31_680, 0.8)).toBeCloseTo(25_344, 9);
    // 28 employees × 25344 = 709 632; the paper rounds to "about 700,000" —
    // the 700 000 anchor is valid ONLY as a rounding and must not be pinned as the exact product
    expect(28 * practicalCapacity(31_680, 0.8)).toBeCloseTo(709_632, 6);
    expect(Math.abs(709_632 - KA_CAPACITY) / KA_CAPACITY).toBeLessThan(0.014);
  });

  it('ставки драйверов $32 / $176 / $200 — а НЕ $6.40 / $35.20 / $40 из первой редакции аддендума', () => {
    const rep = tdabcReport(KA_COST, KA_CAPACITY, KA_ACTIVITIES);
    expect(rep.lines.map((l) => l.driverRate)).toEqual([
      expect.closeTo(32, 9), expect.closeTo(176, 9), expect.closeTo(200, 9),
    ]);
    // independently, literally
    expect(rep.lines[0]!.driverRate).toBeCloseTo(40 * 0.8, 12);
    expect(rep.lines[1]!.driverRate).toBeCloseTo(220 * 0.8, 12);
    expect(rep.lines[2]!.driverRate).toBeCloseTo(250 * 0.8, 12);
  });

  it('минуты и стоимости по строкам: 392000/$313600 · 61600/$49280 · 125000/$100000', () => {
    const rep = tdabcReport(KA_COST, KA_CAPACITY, KA_ACTIVITIES);
    expect(rep.lines.map((l) => l.totalMinutes)).toEqual([392_000, 61_600, 125_000]);
    expect(rep.lines[0]!.totalCost).toBeCloseTo(313_600, 6);
    expect(rep.lines[1]!.totalCost).toBeCloseTo(49_280, 6);
    expect(rep.lines[2]!.totalCost).toBeCloseTo(100_000, 6);
  });

  it('итог: 578600 мин = $462880, утилизация 83%, простой 121400 мин = $97120', () => {
    const rep = tdabcReport(KA_COST, KA_CAPACITY, KA_ACTIVITIES);
    expect(rep.usedMinutes).toBe(578_600);
    expect(rep.usedCost).toBeCloseTo(462_880, 6);
    expect(rep.utilization).toBeCloseTo(578_600 / 700_000, 12);
    expect(Math.round(rep.utilization * 100)).toBe(83);
    expect(rep.unusedMinutes).toBe(121_400);
    expect(rep.unusedCost).toBeCloseTo(97_120, 6);
  });

  it('ТОЖДЕСТВО баланса: поглощённое + простой = поставленная стоимость, без остатка', () => {
    const rep = tdabcReport(KA_COST, KA_CAPACITY, KA_ACTIVITIES);
    expect(rep.usedCost + rep.unusedCost).toBeCloseTo(KA_COST, 6);
  });

  it('«впятеро другие» числа дают ТЕ ЖЕ произведения — вот почему сошедшаяся реконструкция не пруф', () => {
    // the disproved version: 8/44/50 min at volumes 49000/1400/2500
    const disproved: TdabcActivity[] = [
      { name: 'handle customer order', unitTime: 8, quantity: 49_000 },
      { name: 'process customer complaint', unitTime: 44, quantity: 1_400 },
      { name: 'perform credit check', unitTime: 50, quantity: 2_500 },
    ];
    const wrong = tdabcReport(KA_COST, KA_CAPACITY, disproved);
    const right = tdabcReport(KA_COST, KA_CAPACITY, KA_ACTIVITIES);
    // the totals MATCH to the minute and to the cent…
    expect(wrong.usedMinutes).toBe(right.usedMinutes);
    expect(wrong.unusedCost).toBeCloseTo(right.unusedCost, 6);
    // …while the driver rates differ by exactly a factor of five — so EVERY number must be checked
    expect(wrong.lines[0]!.driverRate * 5).toBeCloseTo(right.lines[0]!.driverRate, 9);
  });
});

describe('Ф36: ABC размазывает простой — и это тождество, а не риторика', () => {
  it('классические ставки по опросу 70/10/20: $40 / $200 / $224 (WP 04-045, p. 4)', () => {
    const abc = traditionalAbc(KA_COST, [
      { name: 'handle customer order', timeShare: 0.7, quantity: 9_800 },
      { name: 'process customer complaint', timeShare: 0.1, quantity: 280 },
      { name: 'perform credit check', timeShare: 0.2, quantity: 500 },
    ]);
    expect(abc.map((l) => l.assignedCost)).toEqual([
      expect.closeTo(392_000, 6), expect.closeTo(56_000, 6), expect.closeTo(112_000, 6),
    ]);
    expect(abc[0]!.driverRate).toBeCloseTo(40, 9);
    expect(abc[1]!.driverRate).toBeCloseTo(200, 9);
    expect(abc[2]!.driverRate).toBeCloseTo(224, 9);
    // the whole cost is allocated — this model physically has no "idle" line
    expect(abc.reduce((s, l) => s + l.assignedCost, 0)).toBeCloseTo(KA_COST, 6);
  });

  it('ГЛАВНОЕ ТОЖДЕСТВО: сумма размазанного по операциям = стоимость простоя $97120', () => {
    const abc = traditionalAbc(KA_COST, [
      { name: 'handle customer order', timeShare: 0.7, quantity: 9_800 },
      { name: 'process customer complaint', timeShare: 0.1, quantity: 280 },
      { name: 'perform credit check', timeShare: 0.2, quantity: 500 },
    ]);
    const rep = tdabcReport(KA_COST, KA_CAPACITY, KA_ACTIVITIES);
    const sm = smearedIdleCost(abc, rep);
    // independently, literally: (40−32)×9800 + (200−176)×280 + (224−200)×500
    expect(sm.perActivity[0]!.smeared).toBeCloseTo(78_400, 6);
    expect(sm.perActivity[1]!.smeared).toBeCloseTo(6_720, 6);
    expect(sm.perActivity[2]!.smeared).toBeCloseTo(12_000, 6);
    expect(sm.total).toBeCloseTo(97_120, 6);
    expect(sm.total).toBeCloseTo(rep.unusedCost, 6);
  });

  it('тождество держится на СЛУЧАЙНЫХ долях и объёмах, а не только на якоре', () => {
    const rnd = lcg(4242);
    for (let i = 0; i < 200; i++) {
      const q = [1 + rnd() * 5000, 1 + rnd() * 500, 1 + rnd() * 900];
      const t = [1 + rnd() * 60, 1 + rnd() * 300, 1 + rnd() * 300];
      const raw = [rnd() + 0.05, rnd() + 0.05, rnd() + 0.05];
      const sum = raw[0]! + raw[1]! + raw[2]!;
      const shares = raw.map((x) => x / sum);
      const cost = 100_000 + rnd() * 900_000;
      const cap = 200_000 + rnd() * 900_000;
      const names = ['a', 'b', 'c'];
      const rep = tdabcReport(cost, cap, names.map((n, k) => ({ name: n, unitTime: t[k]!, quantity: q[k]! })));
      const abc = traditionalAbc(cost, names.map((n, k) => ({ name: n, timeShare: shares[k]!, quantity: q[k]! })));
      expect(smearedIdleCost(abc, rep).total).toBeCloseTo(rep.unusedCost, 4);
    }
  });

  it('расхождение объёмов между моделями — ошибка входа, а не повод «примерно сравнить»', () => {
    const abc = traditionalAbc(KA_COST, [{ name: 'handle customer order', timeShare: 1, quantity: 100 }]);
    const rep = tdabcReport(KA_COST, KA_CAPACITY, [{ name: 'handle customer order', unitTime: 40, quantity: 9_800 }]);
    expect(() => smearedIdleCost(abc, rep)).toThrow(/объёмы/);
  });

  it('доли, не дающие в сумме 1, отбиваются: иначе «размазано» перестаёт быть тождеством', () => {
    expect(() => traditionalAbc(KA_COST, [{ name: 'x', timeShare: 0.7, quantity: 10 }])).toThrow(/доли/);
  });
});

describe('Ф36: перегруз показывается так же честно, как простой', () => {
  it('потребление сверх практической мощности даёт ОТРИЦАТЕЛЬНУЮ неиспользованную мощность', () => {
    const rep = tdabcReport(100_000, 10_000, [{ name: 'x', unitTime: 1, quantity: 12_000 }]);
    expect(rep.unusedMinutes).toBe(-2_000);
    expect(rep.unusedCost).toBeCloseTo(-20_000, 9);
    expect(rep.utilization).toBeCloseTo(1.2, 12);
    expect(rep.usedCost + rep.unusedCost).toBeCloseTo(100_000, 6);
  });

  it('ставка считается от ПРАКТИЧЕСКОЙ мощности, а не от фактического потребления', () => {
    const rep = tdabcReport(100_000, 10_000, [{ name: 'x', unitTime: 1, quantity: 5_000 }]);
    expect(rep.capacityCostRate).toBeCloseTo(10, 12); // 100000/10000, NOT 100000/5000 = 20
    expect(rep.unusedCost).toBeCloseTo(50_000, 6);
  });

  it('мусор отбивается', () => {
    expect(() => tdabcReport(100, 0, KA_ACTIVITIES)).toThrow(/практическая мощность/);
    expect(() => tdabcReport(-1, 100, KA_ACTIVITIES)).toThrow(/стоимость/);
    expect(() => tdabcReport(100, 100, [])).toThrow(/хотя бы одна операция/);
    expect(() => tdabcReport(100, 100, [{ name: 'x', unitTime: -1, quantity: 1 }])).toThrow(/unitTime/);
    expect(() => practicalCapacity(100, 0)).toThrow(/доля/);
    expect(() => practicalCapacity(100, 1.2)).toThrow(/доля/);
  });
});

describe('Ф36: цена одного цикла rework-петли', () => {
  it('p=0.2, время 10 мин, ставка $0.80: цикл $8, ожидаемых проходов 1.25, переплата $2', () => {
    const r = reworkLoopCost(10, 0.8, 0.2);
    expect(r.perVisit).toBeCloseTo(8, 12);
    expect(r.expectedVisits).toBeCloseTo(1.25, 12);
    expect(r.expectedTotal).toBeCloseTo(10, 12);
    expect(r.reworkPremium).toBeCloseTo(2, 12);
  });

  it('НЕЗАВИСИМЫЙ маршрут: частичная сумма геометрического ряда Σp^k сходится к 1/(1−p)', () => {
    for (const p of [0, 0.1, 0.2, 0.5, 0.8, 0.9]) {
      let partial = 0;
      for (let k = 0; k < 4000; k++) partial += Math.pow(p, k);
      expect(reworkLoopCost(10, 0.8, p).expectedVisits).toBeCloseTo(partial, 6);
    }
  });

  it('рост НЕ линейный: 0.2 → +25%, 0.5 → +100%, 0.9 → +900%', () => {
    const base = reworkLoopCost(10, 0.8, 0).expectedTotal;
    expect(reworkLoopCost(10, 0.8, 0.2).expectedTotal / base).toBeCloseTo(1.25, 9);
    expect(reworkLoopCost(10, 0.8, 0.5).expectedTotal / base).toBeCloseTo(2.0, 9);
    expect(reworkLoopCost(10, 0.8, 0.9).expectedTotal / base).toBeCloseTo(10.0, 9);
  });

  it('p=0 — переделок нет, переплата ноль', () => {
    const r = reworkLoopCost(10, 0.8, 0);
    expect(r.expectedVisits).toBe(1);
    expect(r.reworkPremium).toBe(0);
  });

  it('p=1 — не число, а диагноз: заявка не покидает узел никогда', () => {
    expect(() => reworkLoopCost(10, 0.8, 1)).toThrow(/\[0,1\)/);
    expect(() => reworkLoopCost(10, 0.8, -0.1)).toThrow();
  });
});

describe('Ф36: АНТИ-ГЕЙМИНГ «взять максимум серверов»', () => {
  it('при неизменной работе рост числа серверов ЛИНЕЙНО растит сожжённые простоем деньги', () => {
    const busy = 8_000;
    const prev = { idle: -Infinity, util: Infinity };
    for (const c of [1, 2, 4, 8]) {
      const b = stationCostBreakdown(c, 5_000, 10_000, busy);
      expect(b.idleCost).toBeGreaterThan(prev.idle);
      expect(b.utilization).toBeLessThan(prev.util); // ρ drops — and that looks like an "improvement"
      expect(b.absorbedCost + b.idleCost).toBeCloseTo(b.totalCost, 6);
      prev.idle = b.idleCost;
      prev.util = b.utilization;
    }
  });

  it('раскладка одного сервера: 10000 мин × 0.85 = 8500 практических, занято 8000', () => {
    const b = stationCostBreakdown(1, 5_000, 10_000, 8_000);
    expect(b.practicalMinutes).toBeCloseTo(8_500, 9);
    expect(b.rate).toBeCloseTo(5_000 / 8_500, 12);
    expect(b.absorbedCost).toBeCloseTo((8_000 * 5_000) / 8_500, 6);
    expect(b.idleCost).toBeCloseTo((500 * 5_000) / 8_500, 6);
  });

  it('мусор отбивается', () => {
    expect(() => stationCostBreakdown(0, 100, 100, 10)).toThrow(/серверов/);
    expect(() => stationCostBreakdown(1.5, 100, 100, 10)).toThrow(/целым/);
    expect(() => stationCostBreakdown(1, 100, 100, -1)).toThrow(/занятое/);
  });
});

/* ═══════════ Throughput Accounting vs ABC ═══════════ */

const X: ConstrainedProduct = { name: 'X', price: 150, materialCost: 40, constraintTimePerUnit: 2 };
const Y: ConstrainedProduct = { name: 'Y', price: 80, materialCost: 20, constraintTimePerUnit: 1 };
const CAPACITY = 1_000; // machine-hours
const OE = 40_000;

describe('Ф36: TA и ABC дают ПРОТИВОПОЛОЖНЫЕ рекомендации — расхождение вычислимо', () => {
  it('throughput на час ограничения: X = $55, Y = $60 → TA выбирает Y', () => {
    expect(throughputPerConstraintUnit(X)).toBeCloseTo(55, 12); // (150−40)/2
    expect(throughputPerConstraintUnit(Y)).toBeCloseTo(60, 12); // (80−20)/1
  });

  it('полное поглощение при ставке $40/час: себестоимость X = $120, Y = $60 → ABC «выбирает» X', () => {
    const abc = absorptionCosting([X, Y], CAPACITY, OE);
    expect(OE / CAPACITY).toBe(40);
    expect(abc[0]!.fullCost).toBeCloseTo(120, 12); // 40 + 40×2
    expect(abc[0]!.marginPerUnit).toBeCloseTo(30, 12);
    expect(abc[1]!.fullCost).toBeCloseTo(60, 12); // 20 + 40×1
    expect(abc[1]!.marginPerUnit).toBeCloseTo(20, 12);
  });

  it('НЕЗАВИСИМЫЙ судья — прямая прибыль за окно: Y даёт $20000, X даёт $15000', () => {
    // literally: X — 1000/2 = 500 units × ($150−$40) − $40000
    expect(pureMixProfit(X, CAPACITY, OE)).toBeCloseTo(500 * 110 - 40_000, 9);
    expect(pureMixProfit(X, CAPACITY, OE)).toBeCloseTo(15_000, 9);
    expect(pureMixProfit(Y, CAPACITY, OE)).toBeCloseTo(1_000 * 60 - 40_000, 9);
    expect(pureMixProfit(Y, CAPACITY, OE)).toBeCloseTo(20_000, 9);
  });

  it('расхождение возвращается ПОЛЕМ, а не декларируется: TA=Y, ABC-по-единице=X, цена ошибки $5000', () => {
    const rec = reconcileTaVsAbc([X, Y], CAPACITY, OE);
    expect(rec.taChoice).toBe('Y');
    expect(rec.abcPerUnitChoice).toBe('X');
    expect(rec.disagree).toBe(true);
    expect(rec.correctAtFixedCapacity).toBe('Y');
    expect(rec.costOfWrongChoice).toBeCloseTo(5_000, 9);
  });

  it('ТЕОРЕМА: делённый на ограничение ABC даёт ТОТ ЖЕ ранг, что TA — ломает не разнесение, а забытое ограничение', () => {
    // marginPerUnit/time = throughput/time − OE rate, and the rate is the same for everyone
    const rnd = lcg(90210);
    for (let i = 0; i < 300; i++) {
      const mk = (name: string): ConstrainedProduct => ({
        name,
        price: 20 + rnd() * 400,
        materialCost: rnd() * 100,
        constraintTimePerUnit: 0.2 + rnd() * 5,
      });
      const prods = [mk('p'), mk('q'), mk('s')];
      const cap = 500 + rnd() * 3000;
      const oe = rnd() * 80_000;
      const rec = reconcileTaVsAbc(prods, cap, oe);
      expect(rec.abcPerConstraintChoice).toBe(rec.taChoice);
      // and at fixed capacity TA is the correct one — by direct profit calculation
      expect(rec.correctAtFixedCapacity).toBe(rec.taChoice);
    }
  });

  it('расхождение не универсально: при пропорциональных ценах школы согласны, и поле это показывает', () => {
    const A: ConstrainedProduct = { name: 'A', price: 200, materialCost: 40, constraintTimePerUnit: 2 };
    const B: ConstrainedProduct = { name: 'B', price: 80, materialCost: 20, constraintTimePerUnit: 1 };
    const rec = reconcileTaVsAbc([A, B], CAPACITY, OE);
    expect(rec.taChoice).toBe('A'); // 80 > 60
    expect(rec.abcPerUnitChoice).toBe('A');
    expect(rec.disagree).toBe(false);
    expect(rec.costOfWrongChoice).toBeCloseTo(0, 9);
  });

  it('мусор отбивается', () => {
    expect(() => reconcileTaVsAbc([X], CAPACITY, OE)).toThrow(/минимум два/);
    expect(() => throughputPerConstraintUnit({ ...X, constraintTimePerUnit: 0 })).toThrow(/время/);
    expect(() => pureMixProfit(X, 0, OE)).toThrow(/мощность ограничения/);
    expect(() => absorptionCosting([X], -1, OE)).toThrow(/мощность ограничения/);
  });
});

describe('Ф36: примирение по ГОРИЗОНТУ — короткий и длинный отвечают противоположно', () => {
  const Z: ConstrainedProduct = { name: 'Z', price: 100, materialCost: 40, constraintTimePerUnit: 2 };

  it('throughput $30/час при цене мощности $40/час: свободная мощность → брать, покупная → отказать', () => {
    expect(throughputPerConstraintUnit(Z)).toBeCloseTo(30, 12);
    const d = acceptWhenCapacityIsBought(Z, 40, 500);
    expect(d.shortHorizon).toBe('accept');
    expect(d.longHorizon).toBe('reject');
    expect(d.diverge).toBe(true);
  });

  it('прямая проверка обоих горизонтов арифметикой, а не доверием к функции', () => {
    const hours = 500;
    // short run: OE is already paid, profit grows by the throughput
    expect(30 * hours).toBeGreaterThan(0);
    // long run: capacity will have to be bought at $40/hour
    expect(30 * hours - 40 * hours).toBeLessThan(0);
  });

  it('при throughput выше цены мощности горизонты согласны', () => {
    const d = acceptWhenCapacityIsBought(X, 40, 500); // 55 > 40
    expect(d.shortHorizon).toBe('accept');
    expect(d.longHorizon).toBe('accept');
    expect(d.diverge).toBe(false);
  });

  it('без свободной мощности короткий горизонт тоже отказывает — вытеснять нечего', () => {
    const d = acceptWhenCapacityIsBought(X, 40, 0);
    expect(d.shortHorizon).toBe('reject');
    expect(d.longHorizon).toBe('accept');
    expect(d.diverge).toBe(true);
  });

  it('убыточный по материалам продукт отвергают ОБА горизонта', () => {
    const loss: ConstrainedProduct = { name: 'L', price: 30, materialCost: 40, constraintTimePerUnit: 1 };
    const d = acceptWhenCapacityIsBought(loss, 40, 500);
    expect(d.shortHorizon).toBe('reject');
    expect(d.longHorizon).toBe('reject');
    expect(d.diverge).toBe(false);
  });

  it('мусор отбивается', () => {
    expect(() => acceptWhenCapacityIsBought(X, -1, 100)).toThrow(/цена мощности/);
    expect(() => acceptWhenCapacityIsBought(X, 40, -1)).toThrow(/свободная мощность/);
  });
});
