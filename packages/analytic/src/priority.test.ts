/**
 * Ф50-Б6 — замки на эталоны приоритетов.
 *
 * Анти-циркулярность здесь принципиальна: закон сохранения проверяется по
 * ОСТАТОЧНОЙ РАБОТЕ, а не подстановкой Кобхэма в самого себя. Иначе тест
 * доказывал бы лишь то, что формула равна себе.
 */
import { describe, it, expect } from 'vitest';
import {
  residualWork, cobhamWq, preemptiveResumeWq, conservationCheck,
  loadSensitivity, SENSITIVITY_FACTOR,
  type PriorityClass, type PriorityResult,
} from './priority.js';
import { mm1 } from './queues.js';

/** Два класса: VIP (быстрый поток) и обычный. Суммарная загрузка 0.8. */
const TWO: PriorityClass[] = [
  { id: 'vip', lambda: 0.2, meanService: 1, priority: 1 },
  { id: 'обычный', lambda: 0.6, meanService: 1, priority: 2 },
];

describe('Ф50-Б6 Cobham: невытесняющий приоритет', () => {
  it('ОДИН класс ≡ Полячек–Хинчин (анти-циркулярность: второй маршрут к тому же числу)', () => {
    const one: PriorityClass[] = [{ id: 'все', lambda: 0.8, meanService: 1, priority: 1 }];
    const wq = cobhamWq(one).classes[0]!.Wq;
    // при cv=1 (экспоненциальное) P–K вырождается в M/M/1: Wq = ρ/(μ−λ)
    expect(wq).toBeCloseTo(mm1(0.8, 1).Wq, 12);
  });

  it('важный класс ждёт меньше, неважный — больше; числа названы', () => {
    const r = cobhamWq(TWO);
    const vip = r.classes.find((c) => c.id === 'vip')!;
    const ord = r.classes.find((c) => c.id === 'обычный')!;
    // σ_vip = 0.2 → Wq_vip = R/((1−0)(1−0.2)); R = (0.2+0.6)·2/2 = 0.8
    expect(r.residual).toBeCloseTo(0.8, 12);
    /*
     * Числа пинятся ЯВНО, а не выражением из тех же множителей: 0.8/(1·0.8)=1.0
     * и 0.8/(0.8·0.2)=5.0. Вычисленное выражение проходило бы вместе с
     * мутацией, выбрасывающей множитель (1 − σ_{k−1}).
     */
    expect(vip.Wq).toBeCloseTo(1, 12);
    expect(ord.Wq).toBeCloseTo(5, 12);
    // без приоритетов все ждали бы 4.0 (M/M/1 при ρ=0.8) — вот и перекладывание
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
    // а важный класс при этом обслуживается — у него мощности хватает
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
    // а у Cobham зависит: там начатую работу низшего класса приходится дождаться
    const cob = cobhamWq(TWO).classes.find((c) => c.id === 'vip')!;
    expect(cob.Wq).toBeGreaterThan(withOthers.Wq);
  });

  it('вытеснение сильнее сдвигает ожидание, чем невытесняющий приоритет', () => {
    const pre = preemptiveResumeWq(TWO);
    const cob = cobhamWq(TWO);
    const preLow = pre.classes.find((c) => c.id === 'обычный')!;
    const cobLow = cob.classes.find((c) => c.id === 'обычный')!;
    expect(preLow.Wq).toBeGreaterThan(cobLow.Wq);   // низшему хуже
  });
});

describe('Ф50-Б6 закон сохранения Клейнрока — «перекладывание, а не ускорение»', () => {
  /**
   * ГЛАВНЫЙ замок фазы. Правая часть считается по остаточной работе и НЕ знает
   * ничего о дисциплине; левая — по ожиданиям классов. Их совпадение и есть
   * содержание урока.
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
       * АНТИ-ЦИРКУЛЯРНОСТЬ: инвариант пинится ЧИСЛОМ, посчитанным на бумаге, а
       * не сравнивается с самим собой. ρ=0.8, R=0.8 → ρR/(1−ρ) = 0.8·0.8/0.2 = 3.2.
       * Без этой строки мутация «invariant := weighted» проходила побитово —
       * проверка сравнивала величину с числом, вычисленным из неё же.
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
    // перестановка меняет ожидания КАЖДОГО класса, но не их взвешенную сумму
    const flipped = three.map((c) => ({ ...c, priority: 4 - c.priority }));
    const r2 = cobhamWq(flipped);
    const wq2: Record<string, number> = {};
    for (const c of r2.classes) wq2[c.id] = c.Wq;
    expect(wq2['A']).not.toBeCloseTo(wq['A']!, 6);
    expect(conservationCheck(flipped, wq2).invariant).toBeCloseTo(conservationCheck(three, wq).invariant, 12);
  });

  /**
   * АНТИ-ЦИРКУЛЯРНОСТЬ, вторая половина: на ВЕРНЫХ ожиданиях левая и правая
   * части совпадают, поэтому пин «invariant = 3.2» сам по себе не отличает
   * честный расчёт от подстановки `invariant := weighted`. Отличает ЛОЖНЫЙ
   * вход: подставляем заведомо неверные ожидания и требуем БОЛЬШУЮ невязку.
   */
  it('на неверных ожиданиях невязка ВЕЛИКА — иначе проверка ничего не проверяет', () => {
    const zero = conservationCheck(TWO, { vip: 0, обычный: 0 });
    expect(zero.applicable).toBe(true);
    expect(zero.weighted).toBe(0);
    expect(zero.invariant).toBeCloseTo(3.2, 12);
    expect(zero.gap).toBeCloseTo(1, 12);          // 100% мимо

    const doubled = conservationCheck(TWO, { vip: 2, обычный: 10 });
    expect(doubled.gap).toBeGreaterThan(0.9);     // вдвое завышенные — вдвое мимо
  });

  /**
   * 🔴 Ревью Б6 (HIGH): прежний замок назывался «preemptive-resume ТОЖЕ
   * сохраняет работу» и ПРОХОДИЛ — но только потому, что его сцена вырождена:
   * у обоих классов одинаковые τ и cv, и тождество выполняется случайно.
   *
   * На честной сцене закон в этой форме для вытеснения НЕ держится: остаточная
   * работа прерванной заявки меньше полной. Замер: невязка 3.77%.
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
    expect(gapPre).toBeGreaterThan(0.02);        // расходится ощутимо

    // а НЕВЫТЕСНЯЮЩИЙ Cobham на той же сцене сходится тождественно
    const cob = cobhamWq(uneven);
    const wqCob: Record<string, number> = {};
    for (const c of cob.classes) wqCob[c.id] = c.Wq;
    expect(conservationCheck(uneven, wqCob).gap).toBeLessThan(1e-12);

    // и текст, который видит человек, называет границу верно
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
 * 🔴 Ф50-Б6 (MEDIUM второго ревью): «формула есть, физики нет» — ВЕЛИЧИНА, а не проза.
 *
 * `preemptiveResumeWq` не подключён ни к движку, ни к интерфейсу. Ревьюер назвал
 * риск точно: непроверяемый практикой код гниёт молча — именно в нём жила ложная
 * теорема о законе сохранения, прожившая до второго ревью.
 *
 * Пока вытеснения в движке нет (это долг ШАГ 2 и отдельная СТОП-точка), граница
 * держится флагом `verifiedAgainstEngine`: показывать человеку непроверенное
 * число можно только СОЗНАТЕЛЬНО, сняв этот замок.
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
     * ✅ Флаг СНЯТ по факту: вытеснение реализовано в движке
     * (`StationCfg.preemption = 'resume'`), и формула сверена с замером —
     * максимальное расхождение 0.9% на 5 сидах. Пока физики не было, здесь
     * стоял `false`, и это было правдой.
     */
    const pre = preemptiveResumeWq(scene);
    expect(pre.verifiedAgainstEngine).toBe(true);
    expect(pre.discipline).toBe('preemptive-resume');
  });

  /**
   * Замок НЕ декоративен: он привязан к ЧИСЛУ. Невязка закона при вытеснении
   * обязана остаться ЗАМЕТНОЙ — это свойство дисциплины, а не ошибка. Замер
   * движка подтвердил предсказание: 3.70% при ожидавшихся ~3.8%, тогда как
   * невытесняющая дисциплина на ТОЙ ЖЕ сцене даёт 0.11%.
   */
  it('вытеснение закон в этой форме НЕ сохраняет — и после появления физики тоже', () => {
    const pre = preemptiveResumeWq(scene);
    const wq: Record<string, number> = {};
    for (const c of pre.classes) wq[c.id] = c.Wq;
    const gap = conservationCheck(scene, wq).gap;
    expect(gap).toBeGreaterThan(0.02);           // ≈3.8% — свойство дисциплины

    const cob = cobhamWq(scene);
    const wqCob: Record<string, number> = {};
    for (const c of cob.classes) wqCob[c.id] = c.Wq;
    expect(cob.verifiedAgainstEngine).toBe(true);
    expect(conservationCheck(scene, wqCob).gap).toBeLessThan(1e-12);

    // и высший класс при вытеснении ждёт МЕНЬШЕ — дисциплины действительно разные
    const topPre = pre.classes.find((c) => c.id === 'a')!.Wq;
    const topCob = cob.classes.find((c) => c.id === 'a')!.Wq;
    expect(topPre).toBeLessThan(topCob);
  });
});

/**
 * 🔴 Ф50-Б6 (LOW второго ревью): ГОЛОДАНИЕ — НЕ ОБРЫВ РОВНО НА σ=1.
 *
 * При σ=0.97 печаталось «254.6» — число без предупреждения, хотя множитель
 * 1/((1−σ_пред)(1−σ)) там уже 33, и пара процентных пунктов загрузки меняет
 * ответ в полтора раза. Замок держит и ФЛАГ, и саму чувствительность числом:
 * иначе порог можно подвинуть куда угодно, и замок ничего не заметит.
 */
describe('Ф50-Б6 «почти голодает»: число без оговорки запрещено', () => {
  const at = (sigmaLow: number): PriorityResult => cobhamWq([
    { id: 'верх', lambda: sigmaLow, meanService: 1, priority: 1 },
    { id: 'низ', lambda: 0.97 - sigmaLow, meanService: 1, priority: 2 },
  ]);

  /**
   * 🔴 ТРЕТЬЕ РЕВЬЮ: флаг ловил σ, а обоснование было написано про множитель.
   * Контрпримеры ревьюера теперь замок: оба обязаны быть помечены, потому что
   * оба неустойчивы к двум пунктам загрузки.
   */
  it('контрпримеры ревью: Wq=286 при σ=0.945 обязан быть помечен, как и Wq=19 при σ=0.950', () => {
    const мелкийНизший = cobhamWq([
      { id: 'верх', lambda: 0.94, meanService: 1, priority: 1 },
      { id: 'низ', lambda: 0.005, meanService: 1, priority: 2 },
    ]).classes.find((c) => c.id === 'низ')!;
    expect(мелкийНизший.starved).toBe(false);
    expect(мелкийНизший.Wq).toBeGreaterThan(200);          // замер: 286.4
    expect(мелкийНизший.nearStarved, 'печаталось молча').toBe(true);

    const крупныйНизший = cobhamWq([
      { id: 'верх', lambda: 0.0001, meanService: 1, priority: 1 },
      { id: 'низ', lambda: 0.95, meanService: 1, priority: 2 },
    ]).classes.find((c) => c.id === 'низ')!;
    expect(крупныйНизший.Wq).toBeLessThan(30);             // замер: 19.0
    expect(крупныйНизший.nearStarved).toBe(true);

    // и критерий — ровно тот, что в докстринге: +2 п.п. меняют ответ в ≥1.5 раза
    expect(loadSensitivity(0.94, 0.945)).toBeGreaterThan(SENSITIVITY_FACTOR);
    expect(loadSensitivity(0.2, 0.5)).toBeLessThan(SENSITIVITY_FACTOR);
    expect(loadSensitivity(0.5, 1.2)).toBe(Number.POSITIVE_INFINITY);
  });

  /**
   * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ (BLOCKER): зона `σ < 1 ≤ σ + шаг` не покрывалась НИЧЕМ.
   *
   * Мутация «оставить в гарде только `p2 >= 1`» выживала, и при σ=0.99
   * чувствительность считалась по формуле с ОТРИЦАТЕЛЬНЫМ знаменателем:
   * `(1−0.90)(1−0.99) / ((1−0.92)(1−1.01))` = **−1.25**, то есть `-1.25 >= 1.5`
   * ложно → у класса с **Wq = 990** плашка снова пропадала. Ровно тот дефект,
   * ради которого флаг и переписывали, только на числе втрое большем.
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
    // знак важен: величина обязана быть ≥ 1, отрицательная означала бы сломанный гард
    expect(loadSensitivity(0.90, 0.99)).toBeGreaterThan(0);
  });

  /**
   * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ (MEDIUM): сами КОНСТАНТЫ не были замерены на границе —
   * `FACTOR 1.5 → 1.6` и `STEP 0.02 → 0.03` выживали. Полоса (1.5, 1.6) не
   * покрывалась ни одной сценой.
   */
  it('константы чувствительности заперты СЦЕНОЙ В ПОЛОСЕ, а не «где-то рядом»', () => {
    // λ подобрана так, что чувствительность попадает МЕЖДУ 1.5 и 1.6
    const один = cobhamWq([{ id: 'все', lambda: 0.9414, meanService: 1, priority: 1 }]).classes[0]!;
    const s = loadSensitivity(0, 0.9414);
    expect(s).toBeGreaterThan(1.5);
    expect(s).toBeLessThan(1.6);
    expect(один.nearStarved, 'порог 1.6 отменил бы пометку здесь').toBe(true);
    expect(один.Wq).toBeCloseTo(16.06, 1);

    // а шаг заперт сценой, где +0.02 ещё не критично, а +0.03 уже было бы
    const мягко = loadSensitivity(0, 0.60);
    expect(мягко).toBeLessThan(SENSITIVITY_FACTOR);
    expect(cobhamWq([{ id: 'все', lambda: 0.6, meanService: 1, priority: 1 }]).classes[0]!.nearStarved).toBe(false);
  });

  /**
   * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ (MEDIUM): НИЧЬЯ приоритетов не заперта. Мутация
   * `a.i - b.i` → `b.i - a.i` меняла ВСЕ числа и не роняла ничего.
   */
  /**
   * В5 (решение владельца, 30.09): равный приоритет — ОДНА общая очередь по приходу (так работает
   * движок). Прежний замок «ничья — порядком объявления» заменён: уровень из равных — один
   * агрегированный класс, Wq у его членов общее, порядок объявления решает только порядок вывода.
   */
  it('ничья приоритетов — общий уровень: Wq одно на уровень, порядок объявления чисел не меняет', () => {
    const tie: PriorityClass[] = [
      { id: 'первый', lambda: 0.1, meanService: 1, priority: 1 },
      { id: 'второй', lambda: 0.5, meanService: 1, priority: 1 },
    ];
    const r = cobhamWq(tie);
    expect(r.classes.map((c) => c.id)).toEqual(['первый', 'второй']);
    // R = (0.1+0.5)·2/2 = 0.6; уровень: σ_prev = 0, σ = 0.6 → Wq = 0.6 / 0.4 = 1.5 у обоих
    expect(r.classes[0]!.Wq).toBeCloseTo(0.6 / (1 * 0.4), 9);
    expect(r.classes[1]!.Wq).toBeCloseTo(0.6 / (1 * 0.4), 9);
    const flipped = cobhamWq([tie[1]!, tie[0]!]);
    expect(flipped.classes.map((c) => c.Wq)).toEqual(r.classes.map((c) => c.Wq));
    // уровень под важным классом: σ_prev = ρ важного
    const mixed = cobhamWq([{ id: 'важный', lambda: 0.2, meanService: 1, priority: 0 }, ...tie]);
    // R = (0.2+0.1+0.5)·2/2 = 0.8; важный: 0.8/(1·0.8) = 1; уровень: 0.8/(0.8·0.2) = 5
    expect(mixed.classes.map((c) => c.Wq)).toEqual([expect.closeTo(1, 9), expect.closeTo(5, 9), expect.closeTo(5, 9)]);
    // с вытеснением: у членов уровня Wq по своему E[S], σ и R_k — по уровню
    const pr = preemptiveResumeWq([{ id: 'важный', lambda: 0.2, meanService: 1, priority: 0 }, ...tie]);
    // уровень: W = 1/(1−0.2) + 0.8/(0.8·0.2) = 1.25 + 5 = 6.25 → Wq = 5.25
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
    // помеченным «почти» голодающий уже не считается: у него другой вердикт
    expect(голод.nearStarved).toBe(false);
  });

  it('ПОЧЕМУ порог именно тут: 2 п.п. загрузки меняют ответ в полтора раза', () => {
    const wqAt = (sigma: number): number => cobhamWq([
      { id: 'верх', lambda: 0.5, meanService: 1, priority: 1 },
      { id: 'низ', lambda: sigma - 0.5, meanService: 1, priority: 2 },
    ]).classes.find((c) => c.id === 'низ')!.Wq;
    // 0.95 → 0.97: множитель 1/(1−σ) идёт с 20 на 33
    expect(wqAt(0.97) / wqAt(0.95)).toBeGreaterThan(1.5);
    // а в спокойной зоне тот же шаг почти ничего не меняет — вот и разница
    expect(wqAt(0.62) / wqAt(0.60)).toBeLessThan(1.15);
  });
});
