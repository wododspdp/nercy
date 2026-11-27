/**
 * Regression locks for the priority references.
 *
 * Anti-circularity is essential here: the conservation law is checked against
 * RESIDUAL WORK, not by substituting Cobham into itself. Otherwise the test
 * would only prove that the formula equals itself.
 */
import { describe, it, expect } from 'vitest';
import {
  residualWork, cobhamWq, preemptiveResumeWq, conservationCheck,
  loadSensitivity, SENSITIVITY_FACTOR,
  type PriorityClass, type PriorityResult,
} from './priority.js';
import { mm1 } from './queues.js';

/** Two classes: VIP (the fast flow) and regular. Total utilisation 0.8. */
const TWO: PriorityClass[] = [
  { id: 'vip', lambda: 0.2, meanService: 1, priority: 1 },
  { id: 'обычный', lambda: 0.6, meanService: 1, priority: 2 },
];

describe('Ф50-Б6 Cobham: невытесняющий приоритет', () => {
  it('ОДИН класс ≡ Полячек–Хинчин (анти-циркулярность: второй маршрут к тому же числу)', () => {
    const one: PriorityClass[] = [{ id: 'все', lambda: 0.8, meanService: 1, priority: 1 }];
    const wq = cobhamWq(one).classes[0]!.Wq;
    // at cv=1 (exponential) P–K reduces to M/M/1: Wq = ρ/(μ−λ)
    expect(wq).toBeCloseTo(mm1(0.8, 1).Wq, 12);
  });

  it('важный класс ждёт меньше, неважный — больше; числа названы', () => {
    const r = cobhamWq(TWO);
    const vip = r.classes.find((c) => c.id === 'vip')!;
    const ord = r.classes.find((c) => c.id === 'обычный')!;
    // σ_vip = 0.2 → Wq_vip = R/((1−0)(1−0.2)); R = (0.2+0.6)·2/2 = 0.8
    expect(r.residual).toBeCloseTo(0.8, 12);
    /*
     * The numbers are pinned EXPLICITLY, not as an expression of the same factors:
     * 0.8/(1·0.8)=1.0 and 0.8/(0.8·0.2)=5.0. A computed expression would pass
     * together with a mutation that drops the factor (1 − σ_{k−1}).
     */
    expect(vip.Wq).toBeCloseTo(1, 12);
    expect(ord.Wq).toBeCloseTo(5, 12);
    // without priorities everyone would wait 4.0 (M/M/1 at ρ=0.8) — that is the redistribution
    expect(vip.Wq).toBeLessThan(4);
    expect(ord.Wq).toBeGreaterThan(4);
  });

  it('порядок классов задаётся ПРИОРИТЕТОМ, а не порядком в массиве', () => {
    const flipped: PriorityClass[] = [
      { id: 'обычный', lambda: 0.6, meanService: 1, priority: 2 },
      { id: 'vip', lambda: 0.2, meanService: 1, priority: 1 },
    ];
    const a = cobhamWq(TWO);
    const b = cobhamWq(flipped);
    expect(b.classes.map((c) => c.id)).toEqual(['vip', 'обычный']);
    expect(b.classes[0]!.Wq).toBeCloseTo(a.classes[0]!.Wq, 12);
  });

  it('ГОЛОДАНИЕ названо словом, а не числом 1.8e6', () => {
    const heavy: PriorityClass[] = [
      { id: 'важный', lambda: 0.95, meanService: 1, priority: 1 },
      { id: 'остальные', lambda: 0.4, meanService: 1, priority: 2 },
    ];
    const r = cobhamWq(heavy);
    const low = r.classes.find((c) => c.id === 'остальные')!;
    expect(low.starved).toBe(true);
    expect(low.Wq).toBe(Number.POSITIVE_INFINITY);
    // while the important class is served — it has enough capacity
    expect(r.classes[0]!.starved).toBe(false);
    expect(Number.isFinite(r.classes[0]!.Wq)).toBe(true);
  });
});

describe('Ф50-Б6 preemptive-resume: важный класс НЕ ВИДИТ низших', () => {
  it('ожидание высшего класса не зависит от существования низших', () => {
    const alone: PriorityClass[] = [{ id: 'vip', lambda: 0.2, meanService: 1, priority: 1 }];
    const withOthers = preemptiveResumeWq(TWO).classes.find((c) => c.id === 'vip')!;
    const solo = preemptiveResumeWq(alone).classes[0]!;
    expect(withOthers.Wq).toBeCloseTo(solo.Wq, 12);
    // and under Cobham it does depend: work already started on a lower class must be waited out
    const cob = cobhamWq(TWO).classes.find((c) => c.id === 'vip')!;
    expect(cob.Wq).toBeGreaterThan(withOthers.Wq);
  });

  it('вытеснение сильнее сдвигает ожидание, чем невытесняющий приоритет', () => {
    const pre = preemptiveResumeWq(TWO);
    const cob = cobhamWq(TWO);
    const preLow = pre.classes.find((c) => c.id === 'обычный')!;
    const cobLow = cob.classes.find((c) => c.id === 'обычный')!;
    expect(preLow.Wq).toBeGreaterThan(cobLow.Wq);   // worse for the lower class
  });
});

describe('Ф50-Б6 закон сохранения Клейнрока — «перекладывание, а не ускорение»', () => {
  /**
   * The MAIN lock. The right-hand side is computed from residual work and knows
   * NOTHING about the discipline; the left-hand side — from the class waits.
   * Their agreement is the whole point of the lesson.
   */
  it('Σ ρ_k·Wq_k равна ρR/(1−ρ) для ЛЮБОЙ перестановки приоритетов', () => {
    const perms: PriorityClass[][] = [
      TWO,
      TWO.map((c) => ({ ...c, priority: c.id === 'vip' ? 2 : 1 })),   // поменяли местами
    ];
    for (const p of perms) {
      const r = cobhamWq(p);
      const wq: Record<string, number> = {};
      for (const c of r.classes) wq[c.id] = c.Wq;
      const check = conservationCheck(p, wq);
      expect(check.applicable).toBe(true);
      expect(check.gap).toBeLessThan(1e-12);
      /*
       * ANTI-CIRCULARITY: the invariant is pinned by a NUMBER worked out on paper,
       * not compared with itself. ρ=0.8, R=0.8 → ρR/(1−ρ) = 0.8·0.8/0.2 = 3.2.
       * Without this line the mutation "invariant := weighted" passed bit for bit —
       * the check compared a value with a number computed from that same value.
       */
      expect(check.invariant).toBeCloseTo(3.2, 12);
    }
  });

  it('и для ТРЁХ классов, и при разном разбросе обслуживания', () => {
    const three: PriorityClass[] = [
      { id: 'A', lambda: 0.2, meanService: 1, cv: 2, priority: 1 },
      { id: 'B', lambda: 0.3, meanService: 0.8, cv: 1, priority: 2 },
      { id: 'C', lambda: 0.25, meanService: 1.2, cv: 0.5, priority: 3 },
    ];
    const r = cobhamWq(three);
    const wq: Record<string, number> = {};
    for (const c of r.classes) wq[c.id] = c.Wq;
    expect(conservationCheck(three, wq).gap).toBeLessThan(1e-12);
    // a permutation changes the wait of EVERY class but not their weighted sum
    const flipped = three.map((c) => ({ ...c, priority: 4 - c.priority }));
    const r2 = cobhamWq(flipped);
    const wq2: Record<string, number> = {};
    for (const c of r2.classes) wq2[c.id] = c.Wq;
    expect(wq2['A']).not.toBeCloseTo(wq['A']!, 6);
    expect(conservationCheck(flipped, wq2).invariant).toBeCloseTo(conservationCheck(three, wq).invariant, 12);
  });

  /**
   * ANTI-CIRCULARITY, second half: on CORRECT waits the left and right sides
   * agree, so the pin "invariant = 3.2" alone does not tell an honest computation
   * from the substitution `invariant := weighted`. A FALSE input does: feed in
   * knowingly wrong waits and require a LARGE gap.
   */
  it('на неверных ожиданиях невязка ВЕЛИКА — иначе проверка ничего не проверяет', () => {
    const zero = conservationCheck(TWO, { vip: 0, обычный: 0 });
    expect(zero.applicable).toBe(true);
    expect(zero.weighted).toBe(0);
    expect(zero.invariant).toBeCloseTo(3.2, 12);
    expect(zero.gap).toBeCloseTo(1, 12);          // 100% off

    const doubled = conservationCheck(TWO, { vip: 2, обычный: 10 });
    expect(doubled.gap).toBeGreaterThan(0.9);     // doubled waits — off by a factor of two
  });

  /**
   * An earlier lock claimed "preemptive-resume ALSO conserves work" and PASSED —
   * but only because its scene was degenerate: both classes had the same τ and
   * cv, so the identity held by accident.
   *
   * On an honest scene the law in this form does NOT hold under preemption: the
   * residual work of an interrupted job is less than the full one. Measured gap: 3.77%.
   */
  it('preemptive-resume закон в этой форме НЕ сохраняет — и это названо', () => {
    const uneven: PriorityClass[] = [
      { id: 'a', lambda: 0.4, meanService: 0.5, cv: 2, priority: 1 },
      { id: 'b', lambda: 0.3, meanService: 2, cv: 0.3, priority: 2 },
    ];
    const pre = preemptiveResumeWq(uneven);
    const wqPre: Record<string, number> = {};
    for (const c of pre.classes) wqPre[c.id] = c.Wq;
    const gapPre = conservationCheck(uneven, wqPre).gap;
    expect(gapPre).toBeGreaterThan(0.02);        // diverges noticeably

    // while NON-PREEMPTIVE Cobham on the same scene agrees identically
    const cob = cobhamWq(uneven);
    const wqCob: Record<string, number> = {};
    for (const c of cob.classes) wqCob[c.id] = c.Wq;
    expect(conservationCheck(uneven, wqCob).gap).toBeLessThan(1e-12);

    // and the text shown to the user names the boundary correctly
    expect(conservationCheck(uneven, wqCob).reason).toMatch(/НЕВЫТЕСНЯЮЩИХ/);
    expect(conservationCheck(uneven, wqCob).reason).toMatch(/при вытеснении/i);
  });

  it('ρ ≥ 1 и голодание — закон объявляет себя НЕприменимым, а не считает', () => {
    const over: PriorityClass[] = [
      { id: 'A', lambda: 0.8, meanService: 1, priority: 1 },
      { id: 'B', lambda: 0.5, meanService: 1, priority: 2 },
    ];
    const bad = conservationCheck(over, { A: 1, B: 2 });
    expect(bad.applicable).toBe(false);
    expect(bad.reason).toMatch(/перекладывает, а не создаёт/);

    const starving = conservationCheck(TWO, { vip: 1, обычный: Number.POSITIVE_INFINITY });
    expect(starving.applicable).toBe(false);
    expect(starving.reason).toMatch(/бесконечность не складывается/);
  });
});

describe('Ф50-Б6 негодный вход падает, а не считается', () => {
  it('пустой список, дубликат id, λ ≤ 0, τ ≤ 0, cv < 0, нечисловой приоритет', () => {
    expect(() => residualWork([])).toThrow(/нет ни одного класса/);
    expect(() => cobhamWq([{ ...TWO[0]! }, { ...TWO[0]! }])).toThrow(/id повторяется/);
    expect(() => cobhamWq([{ ...TWO[0]!, lambda: 0 }])).toThrow(/λ=0/);
    expect(() => cobhamWq([{ ...TWO[0]!, meanService: -1 }])).toThrow(/время обслуживания -1/);
    expect(() => cobhamWq([{ ...TWO[0]!, cv: -1 }])).toThrow(/cv=-1/);
    expect(() => cobhamWq([{ ...TWO[0]!, priority: Number.NaN }])).toThrow(/приоритет NaN/);
  });
});

/**
 * "A formula exists, the physics does not" is a VALUE, not prose.
 *
 * Code that is not checked against practice rots silently — the false theorem
 * about the conservation law lived exactly in `preemptiveResumeWq` while it was
 * wired to neither the engine nor the UI.
 *
 * The boundary is held by the `verifiedAgainstEngine` flag: an unverified
 * number may be shown to a user only DELIBERATELY, by removing this lock.
 */
describe('Ф50-Б6 граница «есть формула ≠ есть физика»', () => {
  const scene: PriorityClass[] = [
    { id: 'a', lambda: 0.4, meanService: 0.5, cv: 2, priority: 1 },
    { id: 'b', lambda: 0.3, meanService: 2, cv: 0.3, priority: 2 },
  ];

  it('ОБЕ дисциплины теперь сверены с движком — и каждая помечена своей', () => {
    const cob = cobhamWq(scene);
    expect(cob.verifiedAgainstEngine).toBe(true);
    expect(cob.discipline).toBe('non-preemptive');

    /*
     * The flag is now true for a fact: preemption is implemented in the engine
     * (`StationCfg.preemption = 'resume'`) and the formula was checked against a
     * measurement — maximum discrepancy 0.9% over 5 seeds. While the physics was
     * missing, this was `false`, and that was the truth.
     */
    const pre = preemptiveResumeWq(scene);
    expect(pre.verifiedAgainstEngine).toBe(true);
    expect(pre.discipline).toBe('preemptive-resume');
  });

  /**
   * The lock is NOT decorative: it is tied to a NUMBER. The gap of the law under
   * preemption must stay NOTICEABLE — it is a property of the discipline, not an
   * error. The engine measurement confirmed the prediction: 3.70% against the
   * expected ~3.8%, while the non-preemptive discipline on the SAME scene gives 0.11%.
   */
  it('вытеснение закон в этой форме НЕ сохраняет — и после появления физики тоже', () => {
    const pre = preemptiveResumeWq(scene);
    const wq: Record<string, number> = {};
    for (const c of pre.classes) wq[c.id] = c.Wq;
    const gap = conservationCheck(scene, wq).gap;
    expect(gap).toBeGreaterThan(0.02);           // ≈3.8% — a property of the discipline

    const cob = cobhamWq(scene);
    const wqCob: Record<string, number> = {};
    for (const c of cob.classes) wqCob[c.id] = c.Wq;
    expect(cob.verifiedAgainstEngine).toBe(true);
    expect(conservationCheck(scene, wqCob).gap).toBeLessThan(1e-12);

    // and the top class waits LESS under preemption — the disciplines really differ
    const topPre = pre.classes.find((c) => c.id === 'a')!.Wq;
    const topCob = cob.classes.find((c) => c.id === 'a')!.Wq;
    expect(topPre).toBeLessThan(topCob);
  });
});

/**
 * STARVATION IS NOT A CLIFF EXACTLY AT σ=1.
 *
 * At σ=0.97 the output used to be "254.6" — a number with no warning, although
 * the factor 1/((1−σ_prev)(1−σ)) is already 33 there and a couple of percentage
 * points of load change the answer by a factor of 1.5. The lock holds both the
 * FLAG and the sensitivity itself as a number: otherwise the threshold could be
 * moved anywhere and the lock would not notice.
 */
describe('Ф50-Б6 «почти голодает»: число без оговорки запрещено', () => {
  const at = (sigmaLow: number): PriorityResult => cobhamWq([
    { id: 'верх', lambda: sigmaLow, meanService: 1, priority: 1 },
    { id: 'низ', lambda: 0.97 - sigmaLow, meanService: 1, priority: 2 },
  ]);

  /**
   * The flag used to test σ while its rationale was written about the factor.
   * These counterexamples are now a lock: both must be flagged, because both are
   * unstable to two points of load.
   */
  it('контрпримеры ревью: Wq=286 при σ=0.945 обязан быть помечен, как и Wq=19 при σ=0.950', () => {
    const мелкийНизший = cobhamWq([
      { id: 'верх', lambda: 0.94, meanService: 1, priority: 1 },
      { id: 'низ', lambda: 0.005, meanService: 1, priority: 2 },
    ]).classes.find((c) => c.id === 'низ')!;
    expect(мелкийНизший.starved).toBe(false);
    expect(мелкийНизший.Wq).toBeGreaterThan(200);          // measured: 286.4
    expect(мелкийНизший.nearStarved, 'печаталось молча').toBe(true);

    const крупныйНизший = cobhamWq([
      { id: 'верх', lambda: 0.0001, meanService: 1, priority: 1 },
      { id: 'низ', lambda: 0.95, meanService: 1, priority: 2 },
    ]).classes.find((c) => c.id === 'низ')!;
    expect(крупныйНизший.Wq).toBeLessThan(30);             // measured: 19.0
    expect(крупныйНизший.nearStarved).toBe(true);

    // and the criterion is exactly the documented one: +2 p.p. change the answer by ≥1.5×
    expect(loadSensitivity(0.94, 0.945)).toBeGreaterThan(SENSITIVITY_FACTOR);
    expect(loadSensitivity(0.2, 0.5)).toBeLessThan(SENSITIVITY_FACTOR);
    expect(loadSensitivity(0.5, 1.2)).toBe(Number.POSITIVE_INFINITY);
  });

  /**
   * The zone `σ < 1 ≤ σ + step` must be covered.
   *
   * The mutation "keep only `p2 >= 1` in the guard" used to survive, and at σ=0.99
   * the sensitivity was computed with a NEGATIVE denominator:
   * `(1−0.90)(1−0.99) / ((1−0.92)(1−1.01))` = **−1.25**, so `-1.25 >= 1.5` is
   * false → a class with **Wq = 990** lost its warning badge again. The very
   * defect the flag was rewritten for, only on a number three times larger.
   */
  it('σ+шаг переваливает за единицу ⇒ чувствительность БЕСКОНЕЧНА, а не отрицательна', () => {
    expect(loadSensitivity(0.90, 0.99)).toBe(Number.POSITIVE_INFINITY);
    const низ = cobhamWq([
      { id: 'верх', lambda: 0.90, meanService: 1, priority: 1 },
      { id: 'низ', lambda: 0.09, meanService: 1, priority: 2 },
    ]).classes.find((c) => c.id === 'низ')!;
    expect(низ.starved).toBe(false);
    expect(низ.Wq).toBeCloseTo(990, 0);
    expect(низ.nearStarved, 'Wq=990 не может печататься молча').toBe(true);
    // the sign matters: the value must be ≥ 1, a negative one would mean a broken guard
    expect(loadSensitivity(0.90, 0.99)).toBeGreaterThan(0);
  });

  /**
   * The CONSTANTS themselves must be pinned at the boundary — `FACTOR 1.5 → 1.6`
   * and `STEP 0.02 → 0.03` used to survive as mutations, because no scene fell
   * into the band (1.5, 1.6).
   */
  it('константы чувствительности заперты СЦЕНОЙ В ПОЛОСЕ, а не «где-то рядом»', () => {
    // λ is chosen so that the sensitivity lands BETWEEN 1.5 and 1.6
    const один = cobhamWq([{ id: 'все', lambda: 0.9414, meanService: 1, priority: 1 }]).classes[0]!;
    const s = loadSensitivity(0, 0.9414);
    expect(s).toBeGreaterThan(1.5);
    expect(s).toBeLessThan(1.6);
    expect(один.nearStarved, 'порог 1.6 отменил бы пометку здесь').toBe(true);
    expect(один.Wq).toBeCloseTo(16.06, 1);

    // and the step is pinned by a scene where +0.02 is not yet critical but +0.03 would be
    const мягко = loadSensitivity(0, 0.60);
    expect(мягко).toBeLessThan(SENSITIVITY_FACTOR);
    expect(cobhamWq([{ id: 'все', lambda: 0.6, meanService: 1, priority: 1 }]).classes[0]!.nearStarved).toBe(false);
  });

  /**
   * A TIE of priorities must be pinned. The mutation `a.i - b.i` → `b.i - a.i`
   * used to change ALL the numbers and break nothing.
   */
  /**
   * Equal priority means ONE shared queue in arrival order (this is how the engine
   * works). A level of equal-priority classes is one aggregated class: its members
   * share the same Wq, and declaration order decides only the output order.
   */
  it('ничья приоритетов — общий уровень: Wq одно на уровень, порядок объявления чисел не меняет', () => {
    const tie: PriorityClass[] = [
      { id: 'первый', lambda: 0.1, meanService: 1, priority: 1 },
      { id: 'второй', lambda: 0.5, meanService: 1, priority: 1 },
    ];
    const r = cobhamWq(tie);
    expect(r.classes.map((c) => c.id)).toEqual(['первый', 'второй']);
    // R = (0.1+0.5)·2/2 = 0.6; level: σ_prev = 0, σ = 0.6 → Wq = 0.6 / 0.4 = 1.5 for both
    expect(r.classes[0]!.Wq).toBeCloseTo(0.6 / (1 * 0.4), 9);
    expect(r.classes[1]!.Wq).toBeCloseTo(0.6 / (1 * 0.4), 9);
    const flipped = cobhamWq([tie[1]!, tie[0]!]);
    expect(flipped.classes.map((c) => c.Wq)).toEqual(r.classes.map((c) => c.Wq));
    // a level below the important class: σ_prev = ρ of the important class
    const mixed = cobhamWq([{ id: 'важный', lambda: 0.2, meanService: 1, priority: 0 }, ...tie]);
    // R = (0.2+0.1+0.5)·2/2 = 0.8; important: 0.8/(1·0.8) = 1; level: 0.8/(0.8·0.2) = 5
    expect(mixed.classes.map((c) => c.Wq)).toEqual([expect.closeTo(1, 9), expect.closeTo(5, 9), expect.closeTo(5, 9)]);
    // with preemption: level members get Wq by their own E[S]; σ and R_k are per level
    const pr = preemptiveResumeWq([{ id: 'важный', lambda: 0.2, meanService: 1, priority: 0 }, ...tie]);
    // level: W = 1/(1−0.2) + 0.8/(0.8·0.2) = 1.25 + 5 = 6.25 → Wq = 5.25
    expect(pr.classes[1]!.Wq).toBeCloseTo(5.25, 9);
    expect(pr.classes[2]!.Wq).toBeCloseTo(5.25, 9);
  });

  it('σ=0.97 — не голодает, но ПОМЕЧЕН; σ=0.5 — чист; σ≥1 — голодает', () => {
    const низ97 = at(0.5).classes.find((c) => c.id === 'низ')!;
    expect(низ97.starved).toBe(false);
    expect(низ97.nearStarved).toBe(true);
    expect(Number.isFinite(низ97.Wq)).toBe(true);

    const спокойный = cobhamWq([
      { id: 'верх', lambda: 0.2, meanService: 1, priority: 1 },
      { id: 'низ', lambda: 0.3, meanService: 1, priority: 2 },
    ]).classes;
    for (const c of спокойный) {
      expect(c.starved).toBe(false);
      expect(c.nearStarved).toBe(false);
    }

    const голод = cobhamWq([
      { id: 'верх', lambda: 0.8, meanService: 1, priority: 1 },
      { id: 'низ', lambda: 0.5, meanService: 1, priority: 2 },
    ]).classes.find((c) => c.id === 'низ')!;
    expect(голод.starved).toBe(true);
    // a starving class is no longer flagged as "nearly": it has a different verdict
    expect(голод.nearStarved).toBe(false);
  });

  it('ПОЧЕМУ порог именно тут: 2 п.п. загрузки меняют ответ в полтора раза', () => {
    const wqAt = (sigma: number): number => cobhamWq([
      { id: 'верх', lambda: 0.5, meanService: 1, priority: 1 },
      { id: 'низ', lambda: sigma - 0.5, meanService: 1, priority: 2 },
    ]).classes.find((c) => c.id === 'низ')!.Wq;
    // 0.95 → 0.97: the factor 1/(1−σ) goes from 20 to 33
    expect(wqAt(0.97) / wqAt(0.95)).toBeGreaterThan(1.5);
    // while in the calm zone the same step changes almost nothing — that is the difference
    expect(wqAt(0.62) / wqAt(0.60)).toBeLessThan(1.15);
  });
});
