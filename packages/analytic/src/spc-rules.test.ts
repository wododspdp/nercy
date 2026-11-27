import { describe, it, expect } from 'vitest';
import {
  arlShewhart, sigmaFromMr, detectRules, capability, funnelVariance,
  expectedFalseAlarmRate, IN_CONTROL_ARL,
  D2_CONSTANTS, normCdf, xmrLimits, E2, type SpcRule,
} from './spc.js';

/** Детерминированный генератор — истину задаёт ОН, а не проверяемая формула. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Бокс–Мюллер поверх mulberry32: нормальный шум с известными параметрами. */
function normalStream(seed: number): () => number {
  const rng = mulberry32(seed);
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    const u = Math.max(1e-12, rng());
    const v = rng();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
}

describe('Ф30: ARL — два независимых маршрута', () => {
  /**
   * Анти-циркулярность: формула через СВОЙ normCdf сверяется с ОПУБЛИКОВАННЫМИ
   * значениями (370.4 при δ=0 и 43.9 при δ=1), а не сама с собой.
   */
  it('опубликованные значения ARL для карты Шухарта ±3σ', () => {
    expect(arlShewhart(0)).toBeCloseTo(370.4, 0);
    expect(arlShewhart(1)).toBeCloseTo(43.9, 0);
    expect(arlShewhart(2)).toBeCloseTo(6.30, 1);
    expect(arlShewhart(3)).toBeCloseTo(2.00, 1);
  });

  it('на СТАБИЛЬНОМ процессе карта всё равно кричит ~раз в 370 точек', () => {
    // это не дефект: 2·Φ(−3) = 0.0027 — цена чувствительности
    expect(1 / arlShewhart(0)).toBeCloseTo(2 * normCdf(-3), 9);
    expect(1 / arlShewhart(0)).toBeCloseTo(0.0027, 4);
  });

  it('ARL падает с ростом сдвига — иначе карта бесполезна', () => {
    let prev = Infinity;
    for (const d of [0, 0.5, 1, 1.5, 2, 3, 4]) {
      const a = arlShewhart(d);
      expect(a).toBeLessThan(prev);
      prev = a;
    }
    expect(arlShewhart(4)).toBeLessThan(1.5); // сдвиг в 4σ ловится почти сразу
  });

  it('ЭМПИРИЧЕСКАЯ сверка: доля тревог на генераторе сходится к 1/ARL', () => {
    // истину даёт независимый нормальный поток, а не формула ARL
    const next = normalStream(20260728);
    let alarms = 0;
    const N = 200_000;
    for (let i = 0; i < N; i++) if (Math.abs(next()) > 3) alarms++;
    const empirical = alarms / N;
    expect(empirical).toBeCloseTo(1 / arlShewhart(0), 3);
  });

  it('мусор на входе отбивается', () => {
    expect(() => arlShewhart(NaN)).toThrow();
    expect(() => arlShewhart(Infinity)).toThrow();
  });
});

describe('Ф30: σ_within и константы d₂', () => {
  it('d₂(2) = 1.128 и именно из него получается E2 = 2.66', () => {
    expect(D2_CONSTANTS[2]).toBe(1.128);
    expect(3 / D2_CONSTANTS[2]!).toBeCloseTo(E2, 2);
  });

  it('σ̂ = mR̄/1.128', () => {
    expect(sigmaFromMr(1.128)).toBeCloseTo(1, 12);
    expect(sigmaFromMr(2.256)).toBeCloseTo(2, 12);
    expect(sigmaFromMr(1.693, 3)).toBeCloseTo(1, 12);
  });

  it('на нормальном ряде σ_within близка к истинной σ', () => {
    const next = normalStream(4242);
    const series = Array.from({ length: 4000 }, () => 100 + 5 * next());
    const est = sigmaFromMr(xmrLimits(series).mrBar);
    expect(est).toBeCloseTo(5, 0);
  });

  it('неподдержанный размер подгруппы — ошибка, а не молчаливый NaN', () => {
    expect(() => sigmaFromMr(1, 11)).toThrow();
    expect(() => sigmaFromMr(-1)).toThrow();
  });
});

describe('Ф30: правила детекции', () => {
  const limits = { center: 0, sigma: 1 };

  it('точка за 3σ ловится, точка внутри — нет', () => {
    expect(detectRules([0, 0, 3.5, 0], limits, ['beyond3sigma'])).toHaveLength(1);
    expect(detectRules([0, 0, 2.9, 0], limits, ['beyond3sigma'])).toHaveLength(0);
    expect(detectRules([0, -3.5, 0], limits, ['beyond3sigma'])[0]!.index).toBe(1);
  });

  it('серия ловится на ВОСЬМОЙ точке, а не на шестой', () => {
    const seven = [0.1, 0.2, 0.3, 0.1, 0.2, 0.3, 0.1];
    expect(detectRules(seven, limits, ['run8'])).toHaveLength(0);
    const eight = [...seven, 0.2];
    const sig = detectRules(eight, limits, ['run8']);
    expect(sig).toHaveLength(1);
    expect(sig[0]!.index).toBe(7);
  });

  it('«шесть подряд по одну сторону» — НЕ правило: P≈3% на любом стабильном ряде', () => {
    // 2·(1/2)^6 = 3.1% против 2·(1/2)^8 = 0.78% — вчетверо больше ложных тревог
    expect(2 * 0.5 ** 6).toBeCloseTo(0.03125, 6);
    expect(2 * 0.5 ** 8).toBeCloseTo(0.0078125, 6);
    expect(detectRules([0.1, 0.1, 0.1, 0.1, 0.1, 0.1], limits, ['run8'])).toHaveLength(0);
  });

  it('тренд из 6 монотонных ловится в обе стороны', () => {
    expect(detectRules([1, 2, 3, 4, 5, 6], limits, ['trend6'])).toHaveLength(1);
    expect(detectRules([6, 5, 4, 3, 2, 1], limits, ['trend6'])).toHaveLength(1);
    expect(detectRules([1, 2, 3, 3, 5, 6], limits, ['trend6'])).toHaveLength(0); // плато рвёт тренд
  });

  it('2 из 3 за 2σ — только с ОДНОЙ стороны', () => {
    expect(detectRules([2.5, 0, 2.6], limits, ['twoOfThree2sigma'])).toHaveLength(1);
    // разные стороны: не сигнал, хотя обе за 2σ
    expect(detectRules([2.5, 0, -2.6], limits, ['twoOfThree2sigma'])).toHaveLength(0);
  });

  it('4 из 5 за 1σ — только с одной стороны', () => {
    expect(detectRules([1.2, 1.3, 0, 1.4, 1.5], limits, ['fourOfFive1sigma'])).toHaveLength(1);
    expect(detectRules([1.2, -1.3, 0, 1.4, 1.5], limits, ['fourOfFive1sigma'])).toHaveLength(0);
  });

  it('ARL до ПЕРВОГО сигнала: 4 правила WE дают ≈91.5 против 370 у одного', () => {
    /**
     * DoD фазы, переписанный по ЗАМЕРУ. В плане v5 стояло 91.25 — веб-сверка
     * показала, что такого числа нет ни в одном источнике (Champ & Woodall дают
     * 91.75), и независимый замер здесь согласился с источниками, а не с планом.
     *
     * Считается именно ARL — среднее число точек ДО ПЕРВОГО сигнала. Это НЕ то
     * же, что «число срабатываний / длину ряда»: окна правил перекрываются, одна
     * тревога может дать несколько срабатываний подряд.
     */
    const arl = (rules: SpcRule[], trials = 1500): number => {
      let total = 0;
      for (let t = 0; t < trials; t++) {
        const next = normalStream(555 + t * 13);
        const buf: number[] = [];
        let n = 0;
        for (;;) {
          buf.push(next());
          n++;
          if (buf.length > 12) buf.shift();
          if (detectRules(buf, limits, rules).some((s) => s.index === buf.length - 1)) break;
          if (n > 20_000) break;
        }
        total += n;
      }
      return total / trials;
    };
    const WE4: SpcRule[] = ['beyond3sigma', 'run8', 'twoOfThree2sigma', 'fourOfFive1sigma'];
    const one = arl(['beyond3sigma']);
    const we4 = arl(WE4);
    // одно правило: замер обязан сойтись с замкнутой формой 370.4
    expect(one).toBeGreaterThan(300);
    expect(one).toBeLessThan(450);
    expect(one).toBeCloseTo(arlShewhart(0), -2);
    // четыре правила WE: замер 91.5 при опубликованных 91.75
    expect(we4).toBeGreaterThan(75);
    expect(we4).toBeLessThan(110);
    // и главное утверждение фазы: больше правил → ЧАЩЕ ложные тревоги, вчетверо
    expect(one / we4).toBeGreaterThan(3);
    expect(one / we4).toBeLessThan(5);
  }, 300_000);

  it('сумма маргинальных вероятностей — НЕ 1/ARL для комбинации правил', () => {
    /**
     * Ловушка, в которую я попал сам: сложить вероятности правил и назвать это
     * частотой тревог. Для ОДНОГО правила это верно, для набора — завышает в
     * ~1.7 раза, потому что окна перекрываются и события коррелированы.
     */
    const WE4: SpcRule[] = ['beyond3sigma', 'run8', 'twoOfThree2sigma', 'fourOfFive1sigma'];
    // одно правило: сумма == 1/ARL точно
    expect(1 / expectedFalseAlarmRate(['beyond3sigma'])).toBeCloseTo(arlShewhart(0), 6);
    // набор: сумма даёт ≈53, а настоящий ARL ≈91.5 — расхождение в 1.7 раза
    const naive = 1 / expectedFalseAlarmRate(WE4);
    expect(naive).toBeGreaterThan(45);
    expect(naive).toBeLessThan(60);
    expect(IN_CONTROL_ARL.we4 / naive).toBeGreaterThan(1.5);
  });

  it('σ ≤ 0 — ошибка, а не деление на ноль', () => {
    expect(() => detectRules([1, 2], { center: 0, sigma: 0 }, ['beyond3sigma'])).toThrow();
  });
});

describe('Ф30: способность процесса — Cpk врёт на нестабильном', () => {
  it('на стабильном ряде Cp и Pp близки', () => {
    const next = normalStream(99);
    const series = Array.from({ length: 300 }, () => 100 + next());
    const c = capability(series, 94, 106);
    expect(c.stable).toBe(true);
    expect(c.warning).toBeUndefined();
    expect(Math.abs(c.cp - c.pp) / c.cp).toBeLessThan(0.15);
  });

  it('ДРЕЙФ уровня: Cpk остаётся «хорошим», а Ppk обваливается — и это сказано вслух', () => {
    const next = normalStream(5);
    // процесс медленно уползает: разброс «точка к точке» тот же, уровень едет
    const series = Array.from({ length: 200 }, (_, i) => 100 + i * 0.05 + next());
    const c = capability(series, 94, 116);
    expect(c.sigmaOverall).toBeGreaterThan(c.sigmaWithin * 2);
    expect(c.ppk).toBeLessThan(c.cpk);
    // и главное — инструмент не отдаёт Cpk молча
    expect(c.stable).toBe(false);
    expect(c.warning).toMatch(/НЕ статистически управляем/);
    expect(c.warning).toMatch(/предсказательной силы/);
  });

  it('мусор на входе отбивается', () => {
    expect(() => capability([1], 0, 10)).toThrow();
    expect(() => capability([1, 2], 10, 0)).toThrow();
  });
});

describe('Ф30: воронка Деминга — вмешательство УДВАИВАЕТ разброс', () => {
  it('алгебра: правило 1 → σ², правило 2 → 2σ², правило 4 → n·σ²', () => {
    expect(funnelVariance(1, 4)).toBe(4);
    expect(funnelVariance(2, 4)).toBe(8);
    expect(funnelVariance(4, 4, 10)).toBe(40);
  });

  it('ЭМПИРИЧЕСКАЯ сверка на генераторе: 2.0 ровно, а не «примерно хуже»', () => {
    /**
     * DoD-1: истину задаёт независимый поток шума, эталон — алгебра.
     * Правило 2: X_k = ε_k − ε_(k−1) ⇒ Var = 2σ².
     */
    const next = normalStream(31337);
    const N = 100_000;
    const eps = Array.from({ length: N }, () => next());
    const varOf = (xs: number[]): number => {
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
    };
    const rule1 = eps.slice(1);
    const rule2 = eps.slice(1).map((e, i) => e - eps[i]!);
    const v1 = varOf(rule1);
    const v2 = varOf(rule2);
    expect(v1).toBeCloseTo(1, 1);
    expect(v2 / v1).toBeCloseTo(2, 1);
    expect(v2 / v1).toBeCloseTo(funnelVariance(2, 1) / funnelVariance(1, 1), 1);
  });

  it('правило 4 расходится: разброс растёт БЕЗ предела', () => {
    const next = normalStream(1234);
    const N = 20_000;
    const walkAt = (steps: number): number[] => {
      const runs = 400;
      const out: number[] = [];
      for (let r = 0; r < runs; r++) {
        let pos = 0;
        for (let s = 0; s < steps; s++) pos += next();
        out.push(pos);
      }
      return out;
    };
    const varOf = (xs: number[]): number => {
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
    };
    const v10 = varOf(walkAt(10));
    const v40 = varOf(walkAt(40));
    // Var(n) = n·σ² ⇒ учетверение шагов учетверяет дисперсию
    expect(v40 / v10).toBeGreaterThan(2.5);
    expect(v40 / v10).toBeLessThan(6);
    expect(N).toBeGreaterThan(0);
  });

  it('мусор на входе отбивается', () => {
    expect(() => funnelVariance(1, -1)).toThrow();
    expect(() => funnelVariance(4, 1, 0)).toThrow();
    expect(() => funnelVariance(4, 1, 1.5)).toThrow();
  });
});

describe('Ф30 · ревью: критерий стабильности — поправка на множественность', () => {
  it('🔴 одиночный выброс 7.2σ БОЛЬШЕ не проглатывается (кейс ревью)', () => {
    // ряд n=60: ровное чередование ±0.5 и одна точка +8
    const series: number[] = Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? 0.5 : -0.5));
    series[30] = 8;
    const c = capability(series, -20, 20);
    expect(c.stable).toBe(false);
    expect(c.warning).toMatch(/выброс/);
    expect(c.warning).toMatch(/случайно такой не появляется/);
  });

  it('...но и «любая точка за 3σ» не объявляется аномалией: иначе стабильных не бывает', () => {
    /**
     * На идеальном процессе из 300 точек хотя бы одна выходит за 3σ в 55% случаев
     * (1−0.9973³⁰⁰). Критерий «любая за 3σ» назвал бы больше половины стабильных
     * процессов нестабильными — и вердикт перестал бы что-либо значить.
     */
    let stableCount = 0;
    for (let t = 0; t < 40; t++) {
      const next = normalStream(3000 + t * 17);
      const series = Array.from({ length: 300 }, () => 100 + next());
      if (capability(series, 94, 106).stable) stableCount++;
    }
    expect(stableCount / 40).toBeGreaterThan(0.7);
  });

  it('срабатывания склеиваются в ЭПИЗОДЫ — иначе единицы не сходятся с ARL', () => {
    // 20 одинаковых точек выше центра: run8 срабатывает многократно подряд,
    // но событие ОДНО (замер ревью: 13 срабатываний)
    const series = [...Array.from({ length: 6 }, (_, i) => (i % 2 ? 1 : -1)), ...Array(20).fill(0.6)];
    const raw = detectRules(series, { center: 0, sigma: 1 }, ['run8']);
    expect(raw.length).toBeGreaterThan(5);
    // а capability считает это одним эпизодом и не объявляет процесс «в 13 раз хуже»
    const c = capability(series, -10, 10);
    expect(c.warning ?? '').not.toMatch(/1[0-9] эпизод/);
  });
});
