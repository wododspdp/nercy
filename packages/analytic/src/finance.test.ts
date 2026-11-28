import { describe, it, expect } from 'vitest';
import {
  npv, signChanges, irr, irrAll, irrRuleApplicable, cashFlowPayback,
  annuityFactor, eacFromPv, assetEac, compareMutuallyExclusive,
  cashConversionCycle, frozenCapital, capitalRelease, workingCapitalFromCcc, ownVsCloud,
} from './finance.js';

/* ═══════════════════════════════════════════════════════════════════════
 * INDEPENDENT ROUTES — implemented HERE and importing nothing from
 * finance.ts. A test that checks NPV against NPV proves only self-consistency.
 * ═══════════════════════════════════════════════════════════════════════ */

/** Direct summation via Math.pow — a different numeric path than in the module. */
function npvDirect(rate: number, flows: readonly number[]): number {
  let s = 0;
  for (let t = 0; t < flows.length; t++) s += flows[t]! * Math.pow(1 + rate, -t);
  return s;
}

/** Independent bisection on top of the independent NPV. */
function bisectDirect(flows: readonly number[], lo: number, hi: number): number {
  let a = lo;
  let b = hi;
  for (let i = 0; i < 300; i++) {
    const m = (a + b) / 2;
    if (Math.sign(npvDirect(m, flows)) === Math.sign(npvDirect(a, flows))) a = m;
    else b = m;
  }
  return (a + b) / 2;
}

/** Independent root counter: grid scan for sign changes. */
function countRootsByScan(flows: readonly number[], lo: number, hi: number, step: number): number[] {
  const out: number[] = [];
  let prev = npvDirect(lo, flows);
  for (let x = lo + step; x <= hi; x += step) {
    const cur = npvDirect(x, flows);
    if (Math.sign(prev) !== Math.sign(cur) && prev !== 0) out.push(bisectDirect(flows, x - step, x));
    prev = cur;
  }
  return out;
}

/** Deterministic generator for property tests (no Math.random). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* ═══════════════════════ NPV ═══════════════════════ */

describe('Ф38: NPV — сверяется прямым суммированием, а не собой', () => {
  it('якорь проекта C = (−2000, 500, 500, 5000) при r=10%: NPV = +2624.34', () => {
    const flows = [-2000, 500, 500, 5000];
    // route 1: terms written out LITERALLY, no loop and no power
    const byHand = -2000 + 500 / 1.1 + 500 / (1.1 * 1.1) + 5000 / (1.1 * 1.1 * 1.1);
    expect(npv(0.1, flows)).toBeCloseTo(byHand, 8);
    // route 2: independent summation via Math.pow
    expect(npv(0.1, flows)).toBeCloseTo(npvDirect(0.1, flows), 8);
    // route 3: pinned decimal value from a hand calculation
    expect(npv(0.1, flows)).toBeCloseTo(2624.3426, 4);
  });

  it('якорь проекта D = (−2000, 1000, 1000, 0): NPV = −264.46, то есть УНИЧТОЖАЕТ стоимость', () => {
    const flows = [-2000, 1000, 1000, 0];
    const byHand = -2000 + 1000 / 1.1 + 1000 / 1.21;
    expect(npv(0.1, flows)).toBeCloseTo(byHand, 8);
    expect(npv(0.1, flows)).toBeCloseTo(-264.4628, 4);
    expect(npv(0.1, flows)).toBeLessThan(0);
  });

  it('при r=0 NPV вырождается в обычную сумму — вырожденный случай не должен «почти работать»', () => {
    expect(npv(0, [-100, 50, 60])).toBeCloseTo(10, 12);
  });

  it('CF[0] НЕ дисконтируется: сдвиг платежа на период меняет ответ', () => {
    expect(npv(0.1, [100])).toBe(100);
    expect(npv(0.1, [0, 100])).toBeCloseTo(100 / 1.1, 12);
  });

  it('согласие с независимым маршрутом держится на случайных потоках и ставках', () => {
    const rnd = lcg(20260729);
    for (let i = 0; i < 200; i++) {
      const n = 2 + Math.floor(rnd() * 10);
      const flows = Array.from({ length: n }, () => (rnd() - 0.5) * 2000);
      const r = -0.5 + rnd() * 1.5;
      expect(npv(r, flows)).toBeCloseTo(npvDirect(r, flows), 6);
    }
  });

  it('мусор на входе отбивается, а не тихо считается', () => {
    expect(() => npv(-1, [1, 2])).toThrow(/> −1/);
    expect(() => npv(-1.5, [1, 2])).toThrow();
    expect(() => npv(0.1, [])).toThrow(/непустым/);
    expect(() => npv(0.1, [1, NaN])).toThrow(/конечным/);
    expect(() => npv(Number.NaN, [1])).toThrow();
  });
});

/* ═══════════════════════ IRR ═══════════════════════ */

describe('Ф38: кратные IRR — правило «IRR > барьера» ломается на числах', () => {
  const flows = [-100, 230, -132];

  it('АЛГЕБРАИЧЕСКИЙ маршрут: подстановка x=1/(1+r) даёт квадратное уравнение с ДВУМЯ корнями', () => {
    // −100 + 230x − 132x² = 0  ⟺  132x² − 230x + 100 = 0
    const [a, b, c] = [132, -230, 100];
    const disc = b * b - 4 * a * c;
    expect(disc).toBeGreaterThan(0); // two DISTINCT real roots, not one repeated root
    const x1 = (-b - Math.sqrt(disc)) / (2 * a);
    const x2 = (-b + Math.sqrt(disc)) / (2 * a);
    const rates = [1 / x2 - 1, 1 / x1 - 1].sort((p, q) => p - q);
    expect(rates[0]).toBeCloseTo(0.1, 12);
    expect(rates[1]).toBeCloseTo(0.2, 12);
  });

  it('НЕЗАВИСИМОЕ сканирование сетки тоже находит ровно два корня', () => {
    const scanned = countRootsByScan(flows, -0.9, 5, 1e-3);
    expect(scanned).toHaveLength(2);
    expect(scanned[0]).toBeCloseTo(0.1, 6);
    expect(scanned[1]).toBeCloseTo(0.2, 6);
  });

  it('irrAll возвращает ОБА корня — возврат «первого» здесь и есть баг', () => {
    const roots = irrAll(flows);
    expect(roots).toHaveLength(2);
    expect(roots[0]).toBeCloseTo(0.1, 9);
    expect(roots[1]).toBeCloseTo(0.2, 9);
  });

  it('NPV действительно равен нулю в ОБЕИХ точках, и знак между ними меняется дважды', () => {
    expect(npv(0.1, flows)).toBeCloseTo(0, 10);
    expect(npv(0.2, flows)).toBeCloseTo(0, 10);
    expect(npv(0.05, flows)).toBeLessThan(0); // before the first root
    expect(npv(0.15, flows)).toBeGreaterThan(0); // between the roots — the project is "profitable"
    expect(npv(0.3, flows)).toBeLessThan(0); // after the second one
  });

  it('irr отдаёт kind=multiple, а правило «IRR > барьера» помечено как НЕПРИМЕНИМОЕ', () => {
    const res = irr(flows);
    expect(res.kind).toBe('multiple');
    if (res.kind !== 'multiple') throw new Error('недостижимо');
    expect(res.rates).toHaveLength(2);
    expect(irrRuleApplicable(flows)).toBe(false);
  });

  it('правило знаков Декарта согласуется: две смены знака ⇒ до двух корней', () => {
    expect(signChanges(flows)).toBe(2);
    expect(signChanges([-100, 50, 60])).toBe(1);
    expect(signChanges([-100, 0, 0, 150])).toBe(1);
    expect(signChanges([-1, 2, -3, 4])).toBe(3);
  });

  it('барьер 15% между корнями: «IRR>барьера» сказало бы «нет» дважды, а NPV положителен', () => {
    // the two rates (10% and 20%) lie on DIFFERENT sides of the 15% hurdle —
    // the formal rule cannot even state an answer
    const hurdle = 0.15;
    const roots = irrAll(flows);
    expect(roots.some((r) => r < hurdle)).toBe(true);
    expect(roots.some((r) => r > hurdle)).toBe(true);
    expect(npv(hurdle, flows)).toBeGreaterThan(0); // NPV answers unambiguously: accept
  });
});

describe('Ф38: единственный IRR и отсутствие IRR', () => {
  it('E = (−10000, +20000) → IRR ровно 100% (аналитически r = 20000/10000 − 1)', () => {
    const res = irr([-10000, 20000]);
    expect(res.kind).toBe('unique');
    if (res.kind !== 'unique') throw new Error('недостижимо');
    expect(res.rate).toBeCloseTo(1.0, 9);
    expect(irrRuleApplicable([-10000, 20000])).toBe(true);
  });

  it('F = (−20000, +35000) → IRR ровно 75%', () => {
    const res = irr([-20000, 35000]);
    if (res.kind !== 'unique') throw new Error('ожидался единственный корень');
    expect(res.rate).toBeCloseTo(0.75, 9);
  });

  it('поток без смены знака IRR не имеет — и функция это ГОВОРИТ, а не возвращает NaN', () => {
    expect(irr([100, 200, 300]).kind).toBe('none');
    expect(irrRuleApplicable([100, 200, 300])).toBe(false);
  });

  it('IRR совпадает с независимой бисекцией на случайных однознаковых потоках', () => {
    const rnd = lcg(777);
    for (let i = 0; i < 50; i++) {
      const n = 3 + Math.floor(rnd() * 5);
      const invest = -(500 + rnd() * 2000);
      const flows = [invest, ...Array.from({ length: n }, () => rnd() * 800)];
      const res = irr(flows);
      if (res.kind !== 'unique') continue;
      const independent = bisectDirect(flows, res.rate - 0.05, res.rate + 0.05);
      expect(res.rate).toBeCloseTo(independent, 6);
    }
  });
});

/* ═══════════════════════ payback ═══════════════════════ */

describe('Ф38: ловушка payback — короче не значит лучше', () => {
  const C = [-2000, 500, 500, 5000];
  const D = [-2000, 1000, 1000, 0];

  it('C окупается за 2.2 периода, D — за 2.0', () => {
    expect(cashFlowPayback(C).periods).toBeCloseTo(2.2, 9);
    expect(cashFlowPayback(D).periods).toBeCloseTo(2.0, 9);
    // independently: cumulative flow of C after 2 periods = −1000, the third gives 5000 → 2 + 1000/5000
    expect(cashFlowPayback(C).cumulative).toEqual([-2000, -1500, -1000, 4000]);
  });

  it('payback выбирает D, NPV выбирает C — и NPV(D) отрицателен', () => {
    const cmp = compareMutuallyExclusive([{ name: 'C', flows: C }, { name: 'D', flows: D }], 0.1);
    expect(cmp.byPayback).toBe('D');
    expect(cmp.byNpv).toBe('C');
    expect(cmp.disagree).toBe(true);
    expect(cmp.correct).toBe('C');
    const dNpv = cmp.detail.find((d) => d.name === 'D')!.npv;
    expect(dNpv).toBeLessThan(0);
    expect(dNpv).toBeCloseTo(-264.4628, 4);
  });

  it('слепота payback измерима: приписать C ещё +1млн в 4-м периоде — срок НЕ изменится', () => {
    const richer = [...C, 1_000_000];
    expect(cashFlowPayback(richer).periods).toBeCloseTo(cashFlowPayback(C).periods, 12);
    expect(npv(0.1, richer)).toBeGreaterThan(npv(0.1, C) + 600_000);
  });

  it('дисконтированная окупаемость длиннее обычной — деньги дешевеют', () => {
    expect(cashFlowPayback(C, 0.1).periods).toBeGreaterThan(cashFlowPayback(C, 0).periods);
  });

  it('не окупающийся поток даёт kind=never, а не «очень большое число»', () => {
    const r = cashFlowPayback([-1000, 100, 100]);
    expect(r.kind).toBe('never');
    expect(r.periods).toBe(Number.POSITIVE_INFINITY);
  });

  it('поток, положительный с нуля, окупается мгновенно', () => {
    expect(cashFlowPayback([500, -100]).periods).toBe(0);
  });
});

/* ═══════════════════════ NPV vs IRR ═══════════════════════ */

describe('Ф38: NPV vs IRR при разном масштабе — при взаимоисключении верен NPV', () => {
  const E = { name: 'E', flows: [-10_000, 20_000] };
  const F = { name: 'F', flows: [-20_000, 35_000] };

  it('E: IRR 100%, NPV@10% = +8181.82; F: IRR 75%, NPV@10% = +11818.18', () => {
    expect(npv(0.1, E.flows)).toBeCloseTo(-10_000 + 20_000 / 1.1, 9);
    expect(npv(0.1, E.flows)).toBeCloseTo(8181.8182, 4);
    expect(npv(0.1, F.flows)).toBeCloseTo(-20_000 + 35_000 / 1.1, 9);
    expect(npv(0.1, F.flows)).toBeCloseTo(11_818.1818, 4);
  });

  it('IRR выбирает E, NPV выбирает F, критерии РАСХОДЯТСЯ', () => {
    const cmp = compareMutuallyExclusive([E, F], 0.1);
    expect(cmp.byIrr).toBe('E');
    expect(cmp.byNpv).toBe('F');
    expect(cmp.disagree).toBe(true);
    expect(cmp.correct).toBe('F');
  });

  it('почему верен F: приростной поток (F−E) сам по себе выгоден', () => {
    // (−20000+10000, 35000−20000) = (−10000, +15000): IRR 50% > 10%, NPV > 0
    const incremental = [-10_000, 15_000];
    expect(npv(0.1, incremental)).toBeGreaterThan(0);
    expect(npv(0.1, incremental)).toBeCloseTo(npv(0.1, F.flows) - npv(0.1, E.flows), 8);
    const res = irr(incremental);
    if (res.kind !== 'unique') throw new Error('ожидался единственный корень');
    expect(res.rate).toBeCloseTo(0.5, 9);
  });

  it('при кратных IRR критерий IRR помечается как неприменимый (byIrr = null)', () => {
    const cmp = compareMutuallyExclusive(
      [{ name: 'ok', flows: [-100, 150] }, { name: 'multi', flows: [-100, 230, -132] }],
      0.1,
    );
    expect(cmp.byIrr).toBeNull();
  });

  it('одного проекта для сравнения мало', () => {
    expect(() => compareMutuallyExclusive([E], 0.1)).toThrow(/минимум два/);
  });
});

/* ═══════════════════════ EAC ═══════════════════════ */

describe('Ф38: EAC — единственный способ сравнить активы с разным сроком службы', () => {
  const r = 0.1;
  const A = { name: 'A', capex: 100_000, opexPerPeriod: 10_000, life: 3 };
  const B = { name: 'B', capex: 140_000, opexPerPeriod: 8_000, life: 5 };

  it('аннуитетный фактор: закрытая форма против ПРЯМОЙ суммы дисконт-факторов', () => {
    const af3direct = 1 / 1.1 + 1 / 1.1 ** 2 + 1 / 1.1 ** 3;
    const af5direct = af3direct + 1 / 1.1 ** 4 + 1 / 1.1 ** 5;
    expect(annuityFactor(r, 3)).toBeCloseTo(af3direct, 12);
    expect(annuityFactor(r, 5)).toBeCloseTo(af5direct, 12);
    expect(annuityFactor(r, 3)).toBeCloseTo(2.4868520, 6);
    expect(annuityFactor(r, 5)).toBeCloseTo(3.7907868, 6);
  });

  it('AF при r=0 равен числу периодов (0/0 в формуле — выделенный случай)', () => {
    expect(annuityFactor(0, 7)).toBe(7);
  });

  it('PV затрат: A = 124868.52, B = 170326.29 — по ПРЯМОМУ суммированию', () => {
    const pvA = 100_000 + 10_000 / 1.1 + 10_000 / 1.1 ** 2 + 10_000 / 1.1 ** 3;
    const pvB = 140_000 + 8_000 * (1 / 1.1 + 1 / 1.1 ** 2 + 1 / 1.1 ** 3 + 1 / 1.1 ** 4 + 1 / 1.1 ** 5);
    expect(assetEac(A, r).pvCost).toBeCloseTo(pvA, 8);
    expect(assetEac(B, r).pvCost).toBeCloseTo(pvB, 8);
    expect(assetEac(A, r).pvCost).toBeCloseTo(124_868.5199, 3);
    expect(assetEac(B, r).pvCost).toBeCloseTo(170_326.2942, 3);
  });

  it('МАРШРУТ 2 (обратное приведение): постоянный платёж X, дающий тот же PV, найден бисекцией', () => {
    for (const asset of [A, B]) {
      const target = assetEac(asset, r).pvCost;
      // independently: find X such that Σ_{t=1..n} X/(1+r)^t = target
      const pvOfConstant = (x: number): number => {
        let s = 0;
        for (let t = 1; t <= asset.life; t++) s += x / Math.pow(1 + r, t);
        return s;
      };
      let lo = 0;
      let hi = 1_000_000;
      for (let i = 0; i < 200; i++) {
        const m = (lo + hi) / 2;
        if (pvOfConstant(m) < target) lo = m;
        else hi = m;
      }
      expect(assetEac(asset, r).eac).toBeCloseTo((lo + hi) / 2, 6);
    }
  });

  it('EAC: A = 50211.48/год, B = 44931.65/год — B ДЕШЕВЛЕ, хотя дороже по ценнику', () => {
    const eacA = assetEac(A, r).eac;
    const eacB = assetEac(B, r).eac;
    expect(eacA).toBeCloseTo(50_211.48, 2);
    expect(eacB).toBeCloseTo(44_931.65, 2);
    expect(eacB).toBeLessThan(eacA);
    // yet by sticker price and by PV of costs B LOOKS more expensive — that is the trap
    expect(B.capex).toBeGreaterThan(A.capex);
    expect(assetEac(B, r).pvCost).toBeGreaterThan(assetEac(A, r).pvCost);
  });

  it('сравнение по PV затрат выбрало бы A — то есть ошиблось бы', () => {
    const cheaperByPv = assetEac(A, r).pvCost < assetEac(B, r).pvCost ? 'A' : 'B';
    const cheaperByEac = assetEac(A, r).eac < assetEac(B, r).eac ? 'A' : 'B';
    expect(cheaperByPv).toBe('A');
    expect(cheaperByEac).toBe('B');
    expect(cheaperByPv).not.toBe(cheaperByEac);
  });

  it('нейтрализация ловушки: на ОДИНАКОВОМ сроке ранги по PV и по EAC обязаны совпасть', () => {
    const rnd = lcg(31337);
    for (let i = 0; i < 100; i++) {
      const life = 2 + Math.floor(rnd() * 8);
      const p = { name: 'p', capex: rnd() * 200_000, opexPerPeriod: rnd() * 30_000, life };
      const q = { name: 'q', capex: rnd() * 200_000, opexPerPeriod: rnd() * 30_000, life };
      const byPv = assetEac(p, r).pvCost < assetEac(q, r).pvCost;
      const byEac = assetEac(p, r).eac < assetEac(q, r).eac;
      expect(byPv).toBe(byEac);
    }
  });

  it('остаточная стоимость дисконтируется и снижает EAC', () => {
    const withSalvage = assetEac({ ...A, salvage: 20_000 }, r);
    expect(withSalvage.pvCost).toBeCloseTo(assetEac(A, r).pvCost - 20_000 / 1.1 ** 3, 8);
    expect(withSalvage.eac).toBeLessThan(assetEac(A, r).eac);
  });

  it('eacFromPv согласован с assetEac и отбивает мусор', () => {
    expect(eacFromPv(124_868.5199, r, 3)).toBeCloseTo(assetEac(A, r).eac, 3);
    expect(() => annuityFactor(0.1, 0)).toThrow(/целым > 0/);
    expect(() => annuityFactor(0.1, 2.5)).toThrow(/целым/);
    expect(() => eacFromPv(Number.NaN, 0.1, 3)).toThrow();
  });
});

/* ═══════════════ CCC and the bridge to Little's law ═══════════════ */

describe('Ф38: Cash Conversion Cycle = DIO + DSO − DPO', () => {
  const anchor = { inventory: 200, cogs: 1460, receivables: 150, revenue: 3650, payables: 100 };

  it('якорь 50 + 15 − 25 = 40 дней (Richards & Laughlin, Financial Management 9(1), 1980)', () => {
    const r = cashConversionCycle(anchor);
    // independently, literally: 200/1460×365 · 150/3650×365 · 100/1460×365
    expect(r.dio).toBeCloseTo((200 / 1460) * 365, 12);
    expect(r.dio).toBeCloseTo(50, 9);
    expect(r.dso).toBeCloseTo(15, 9);
    expect(r.dpo).toBeCloseTo(25, 9);
    expect(r.ccc).toBeCloseTo(40, 9);
  });

  it('запасы и кредиторка меряются от COGS, дебиторка — от ВЫРУЧКИ (разные знаменатели не опечатка)', () => {
    // if DIO were computed from revenue it would be 20 days instead of 50 — understated exactly by the margin
    const wrong = (200 / 3650) * 365;
    expect(wrong).toBeCloseTo(20, 9);
    expect(cashConversionCycle(anchor).dio).not.toBeCloseTo(wrong, 1);
  });

  it('отрицательный CCC законен: оборот финансируют поставщики', () => {
    const r = cashConversionCycle({ ...anchor, payables: 400 });
    expect(r.ccc).toBeLessThan(0);
    expect(r.ccc).toBeCloseTo(50 + 15 - 100, 9);
  });

  it('квартальный период считается от своего числа дней', () => {
    const r = cashConversionCycle({ inventory: 200, cogs: 365, receivables: 150, revenue: 730, payables: 100, daysInPeriod: 90 });
    expect(r.dio).toBeCloseTo((200 / 365) * 90, 12);
  });

  it('мусор отбивается', () => {
    expect(() => cashConversionCycle({ ...anchor, cogs: 0 })).toThrow(/COGS/);
    expect(() => cashConversionCycle({ ...anchor, revenue: -1 })).toThrow(/выручка/);
    expect(() => cashConversionCycle({ ...anchor, inventory: -5 })).toThrow(/inventory/);
    expect(() => cashConversionCycle({ ...anchor, daysInPeriod: 0 })).toThrow(/дней/);
  });
});

describe('Ф38: МОСТ CCC ↔ закон Литтла — операции и финансы это одно число', () => {
  it('v·L = v·λ·W: два разных имени для одной величины дают один результат', () => {
    const v = 120; // value of one job
    const lambda = 50; // jobs per day
    const cccDays = 40; // from the anchor above — this is the W for money
    const viaLittle = frozenCapital(v, lambda, cccDays);
    const viaFinance = workingCapitalFromCcc(v, lambda, cccDays);
    expect(viaLittle.wip).toBeCloseTo(2000, 9); // L = 50 × 40
    expect(viaLittle.frozen).toBeCloseTo(240_000, 6);
    expect(viaFinance).toBeCloseTo(viaLittle.frozen, 6);
    // independently, literally
    expect(viaFinance).toBeCloseTo(120 * 50 * 40, 9);
  });

  it('сокращение W вдвое высвобождает половину капитала ЕДИНОВРЕМЕННО плюс поток экономии', () => {
    const holdingPerDay = 0.2 / 365; // 20% per year
    const rel = capitalRelease(120, 50, 40, 20, holdingPerDay);
    expect(rel.oneTime).toBeCloseTo(120_000, 6); // 240k − 120k
    expect(rel.perPeriod).toBeCloseTo(holdingPerDay * 120_000, 9);
    expect(rel.perPeriod * 365).toBeCloseTo(24_000, 6); // 20% of the released 120k per year
  });

  it('АНТИ-ГЕЙМИНГ: отброшенные заявки капитал НЕ высвобождают, а сжигают — отдельной строкой', () => {
    const honest = capitalRelease(120, 50, 40, 20, 0, 0);
    const byDropping = capitalRelease(120, 50, 40, 20, 0, 5); // 5 jobs/day thrown away
    expect(honest.oneTime).toBeCloseTo(byDropping.oneTime, 9); // the "improvement" looks the same…
    expect(honest.burnedByDropped).toBe(0);
    expect(byDropping.burnedByDropped).toBeCloseTo(600, 9); // …but 600/day is burned
    expect(byDropping.burnedByDropped).toBeGreaterThan(0);
  });

  it('ставка держания даёт поток, а не разовую сумму: frozen — запас, holdingCostRate — поток', () => {
    const f = frozenCapital(250, 8, 3, 0.001);
    expect(f.wip).toBeCloseTo(24, 12);
    expect(f.frozen).toBeCloseTo(6000, 9);
    expect(f.holdingCostRate).toBeCloseTo(6, 9);
    expect(frozenCapital(250, 8, 3).holdingCostRate).toBe(0); // no flow without a rate
  });

  it('нулевой поток и нулевое время дают нулевой капитал, а не NaN', () => {
    expect(frozenCapital(100, 0, 5).frozen).toBe(0);
    expect(frozenCapital(100, 5, 0).frozen).toBe(0);
  });

  it('отрицательный CCC переводится в ОТРИЦАТЕЛЬНЫЙ (высвобожденный) оборотный капитал', () => {
    expect(workingCapitalFromCcc(120, 50, -10)).toBeCloseTo(-60_000, 6);
  });

  it('мусор отбивается', () => {
    expect(() => frozenCapital(-1, 5, 5)).toThrow(/стоимость заявки/);
    expect(() => frozenCapital(100, -1, 5)).toThrow(/λ/);
    expect(() => frozenCapital(100, 5, -1)).toThrow(/W/);
    expect(() => frozenCapital(100, 5, 5, -0.1)).toThrow(/ставка держания/);
    expect(() => capitalRelease(100, 5, 5, 1, 0, -3)).toThrow(/отбрасывания/);
  });
});

/* ═══════════ CapEx vs OpEx: the Berkeley inequality + NPV ═══════════ */

describe('Ф38: своё железо vs облако — делить на утилизацию, а не сравнивать ценники', () => {
  it('ценник своего ниже, но при утилизации 30% эффективная стоимость ВЫШЕ облачной', () => {
    const own = ownVsCloud(0.99139, 0.3, 2.0);
    expect(own.effectiveOwnCost).toBeCloseTo(0.99139 / 0.3, 12);
    expect(own.effectiveOwnCost).toBeCloseTo(3.3046, 3);
    expect(own.cheaper).toBe('cloud');
    expect(0.99139).toBeLessThan(2.0); // by sticker price owning is "cheaper"
    expect(own.breakEvenUtilization).toBeCloseTo(0.49570, 5);
  });

  it('та же конфигурация при утилизации 80% выигрывает у облака — симметричный кейс', () => {
    const own = ownVsCloud(0.99139, 0.8, 2.0);
    expect(own.cheaper).toBe('own');
    expect(own.effectiveOwnCost).toBeCloseTo(1.2392, 4);
  });

  it('порог безубыточности проверяется НЕЗАВИСИМО — через NPV пятилетних потоков', () => {
    const af5 = 1 / 1.1 + 1 / 1.1 ** 2 + 1 / 1.1 ** 3 + 1 / 1.1 ** 4 + 1 / 1.1 ** 5;
    // own: 300k upfront + 20k/year for 5 years, capacity 100k units/year
    const pvOwn = 300_000 + 20_000 * af5;
    expect(pvOwn).toBeCloseTo(375_815.7354, 3);
    const eacOwn = pvOwn / af5;
    expect(eacOwn).toBeCloseTo(99_139.24, 2);
    // at demand 30k/year the unit cost of owning = 3.30 > 2.00 for cloud
    expect(eacOwn / 30_000).toBeCloseTo(3.3046, 3);
    const pvCloudLow = 30_000 * 2.0 * af5;
    expect(pvCloudLow).toBeLessThan(pvOwn); // NPV confirms cloud
    // at demand 80k/year — the other way round
    const pvCloudHigh = 80_000 * 2.0 * af5;
    expect(pvCloudHigh).toBeGreaterThan(pvOwn);
    // and both conclusions match ownVsCloud on the same inputs
    expect(ownVsCloud(eacOwn / 100_000, 0.3, 2.0).cheaper).toBe('cloud');
    expect(ownVsCloud(eacOwn / 100_000, 0.8, 2.0).cheaper).toBe('own');
  });

  it('утилизация 100% — единственный случай, когда сравнение ценников не врёт', () => {
    expect(ownVsCloud(2.0, 1, 2.0).cheaper).toBe('tie');
    expect(ownVsCloud(1.9, 1, 2.0).cheaper).toBe('own');
  });

  it('мусор отбивается: нулевая утилизация — не «бесконечно дёшево»', () => {
    expect(() => ownVsCloud(1, 0, 2)).toThrow(/утилизация/);
    expect(() => ownVsCloud(1, 1.5, 2)).toThrow(/утилизация/);
    expect(() => ownVsCloud(1, 0.5, 0)).toThrow(/облака/);
    expect(() => ownVsCloud(-1, 0.5, 2)).toThrow(/своего/);
  });
});
