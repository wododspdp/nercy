import { describe, it, expect } from 'vitest';
import { mm1, little, mmc, mmck, erlangC, erlangB, kingmanWq, mgInfinity } from './queues.js';
import { criticalFractile, eoq, newsvendorNormal, normInv } from './newsvendor.js';
import { checkExact } from './tolerance.js';

describe('M/M/1 закрытые формы (точно)', () => {
  it('ρ=0.5, μ=1, λ=0.5 → учебные значения', () => {
    const r = mm1(0.5, 1);
    expect(checkExact(r.rho, 0.5).ok).toBe(true);
    expect(checkExact(r.L, 1).ok).toBe(true);
    expect(checkExact(r.Lq, 0.5).ok).toBe(true);
    expect(checkExact(r.W, 2).ok).toBe(true);
    expect(checkExact(r.Wq, 1).ok).toBe(true);
  });

  it('тождество Литтла на M/M/1: L = λ·W и Lq = λ·Wq (точно)', () => {
    const lambda = 0.7;
    const r = mm1(lambda, 1);
    expect(checkExact(little(lambda, r.W), r.L).ok).toBe(true);
    expect(checkExact(little(lambda, r.Wq), r.Lq).ok).toBe(true);
  });

  it('нестационарность ρ≥1 → ошибка', () => {
    expect(() => mm1(1.2, 1)).toThrow();
  });
});

describe('Кингман (VUT)', () => {
  it('сводится к M/M/1 точно при Ca²=Cs²=1', () => {
    const lambda = 0.8;
    const mu = 1;
    const r = mm1(lambda, mu);
    const wq = kingmanWq(r.rho, 1, 1, 1 / mu);
    expect(checkExact(wq, r.Wq).ok).toBe(true);
  });

  it('M/G/1 (Поллачек–Хинчин) — Кингман точен при Ca²=1', () => {
    // ρ=0.7, μ=1, cs²=0.25 → Wq = 0.7/0.3 · (1+0.25)/2 · 1
    const wq = kingmanWq(0.7, 1, 0.25, 1);
    expect(checkExact(wq, (0.7 / 0.3) * ((1 + 0.25) / 2)).ok).toBe(true);
  });
});

describe('M/M/c (Erlang C)', () => {
  it('c=1 сводится к M/M/1', () => {
    const r1 = mm1(0.6, 1);
    const rc = mmc(0.6, 1, 1);
    expect(checkExact(rc.Wq, r1.Wq).ok).toBe(true);
    expect(checkExact(erlangC(0.6, 1), 0.6).ok).toBe(true); // P(wait)=ρ при c=1
  });

  it('erlangC(a=1.2, c=2) = 0.45 (числовой пин ряда, c≥2)', () => {
    // ручной расчёт: sum=2.2, top=1.8 → 1.8/4.0 = 0.45
    expect(checkExact(erlangC(1.2, 2), 0.45).ok).toBe(true);
    expect(checkExact(mmc(1.2, 1, 2).pWait, 0.45).ok).toBe(true);
    expect(checkExact(mmc(1.2, 1, 2).Wq, 0.5625).ok).toBe(true);
  });

  it('🔴 большая нагрузка: ряд не переполняется (было NaN при c≈1000)', () => {
    /**
     * Прямое `a^n/n!` при a=1000 уходит в Infinity, и `Infinity/Infinity` давало
     * NaN — `mmc(1000, 1, 1001).Lq` молча возвращал NaN вместо числа. Нашлось при
     * построении экономического эталона Ф24 (перебор числа серверов до тысяч).
     */
    for (const [lambda, c] of [[1000, 1001], [1000, 1100], [5000, 5100]] as const) {
      const m = mmc(lambda, 1, c);
      expect(Number.isFinite(m.Lq)).toBe(true);
      expect(Number.isFinite(m.pWait)).toBe(true);
      expect(m.pWait).toBeGreaterThan(0);
      expect(m.pWait).toBeLessThanOrEqual(1);
    }
    // и монотонность сохраняется: больше серверов → меньше очередь
    expect(mmc(1000, 1, 1100).Lq).toBeLessThan(mmc(1000, 1, 1010).Lq);

    // перекрёстная проверка НЕЗАВИСИМЫМ маршрутом (Erlang B по рекурсии):
    // C = B / (1 − ρ(1 − B)) — erlangC этой формулой не пользуется
    const a = 1000;
    const c = 1050;
    const B = erlangB(a, c);
    const rho = a / c;
    expect(erlangC(a, c)).toBeCloseTo(B / (1 - rho * (1 - B)), 9);
  });

  it('🔴 M/M/c/K: вероятности образуют распределение (Σp_n = 1) при большой нагрузке', () => {
    /**
     * Ревью нашло: после нормировки весов `p0` считался как `1/sum`, хотя `t[0]`
     * уже не равен единице — возвращалось истинное p0, умноженное на maxT
     * (при a=8, c=4, K=30 — в 1.15e10 раз). Остальные метрики не врали, потому
     * что множитель сокращался, и единственный якорь (`mmck(0.5,1,1,3)`, a<1)
     * был слеп: там maxT = t[0] = 1.
     *
     * Проверяем не поле, а ИНВАРИАНТ: восстановленное по докстрингу распределение
     * обязано суммироваться в единицу.
     */
    for (const [lambda, c, K] of [[2.4, 3, 10], [3, 2, 2], [5, 2, 15], [8, 4, 30], [0.5, 1, 3]] as const) {
      const r = mmck(lambda, 1, c, K);
      // p_n = p0 · a^n/n! (n ≤ c) и p0 · a^n/(c!·c^(n−c)) (n > c)
      let sum = r.p0;
      let t = 1;
      for (let n = 1; n <= K; n++) {
        t = (t * lambda) / Math.min(n, c);
        sum += r.p0 * t;
      }
      expect(sum).toBeCloseTo(1, 9);
      expect(r.p0).toBeGreaterThan(0);
      expect(r.p0).toBeLessThanOrEqual(1);
      expect(r.pBlock).toBeLessThanOrEqual(1);
    }
  });

  it('pooling: объединённая очередь M/M/2 режет Wq против двух раздельных M/M/1', () => {
    // Раздельно: два независимых потока λ=0.6 на своих серверах μ=1 (две очереди).
    // Пул: один общий поток λ=1.2 на 2 сервера μ=1 (одна очередь, M/M/2).
    const separate = mm1(0.6, 1).Wq; // 1.5
    const pooled = mmc(1.2, 1, 2).Wq; // 0.5625
    expect(pooled).toBeLessThan(separate);
  });
});

describe('Newsvendor / EOQ', () => {
  it('критический фрактиль', () => {
    expect(checkExact(criticalFractile(3, 1), 0.75).ok).toBe(true);
  });
  it('newsvendor normal: фрактиль 0.5 → заказ = μ', () => {
    expect(checkExact(newsvendorNormal(100, 20, 1, 1), 100, 1e-6).ok).toBe(true);
  });
  it('normInv в хвостах (Acklam, не только p=0.5)', () => {
    expect(checkExact(normInv(0.975), 1.959963985, 1e-4).ok).toBe(true);
    expect(checkExact(normInv(0.99), 2.326347874, 1e-4).ok).toBe(true);
    expect(checkExact(normInv(0.995), 2.575829304, 1e-4).ok).toBe(true);
    expect(checkExact(normInv(0.025), -1.959963985, 1e-4).ok).toBe(true);
    // симметрия
    expect(checkExact(normInv(0.1), -normInv(0.9), 1e-6).ok).toBe(true);
  });
  it('EOQ: D=1000,K=10,h=2 → sqrt(10000)=100', () => {
    expect(checkExact(eoq(1000, 10, 2), 100).ok).toBe(true);
  });
});

/**
 * Ф35 (кросс-валидация с SimPy): `rho` в M/M/c/K — ПРЕДЛОЖЕННАЯ нагрузка и может
 * быть ≥ 1; симулятор же считает РЕАЛИЗОВАННУЮ загрузку. На сценарии сверки они
 * дали 1.2 против 0.883, и прямое сравнение читалось бы как «ошибка движка 36%».
 * Тест держит различие явным, чтобы поле `rhoActual` нельзя было тихо потерять.
 */
describe('M/M/c/K: предложенная нагрузка против реализованной', () => {
  it('при перегрузке rho ≥ 1, а rhoActual строго меньше 1', () => {
    const r = mmck(2.4, 1, 2, 5); // offered ρ = 1.2
    expect(r.rho).toBeGreaterThan(1);
    expect(r.rhoActual).toBeLessThan(1);
    expect(r.rhoActual).toBeGreaterThan(0);
  });

  it('реализованная загрузка считается по ПРИНЯТОМУ потоку', () => {
    const lambda = 2.4; const mu = 1; const c = 2; const K = 5;
    const r = mmck(lambda, mu, c, K);
    // независимый маршрут: λ·(1−pBlock)/(c·μ)
    expect(r.rhoActual).toBeCloseTo((lambda * (1 - r.pBlock)) / (c * mu), 12);
    // и это НЕ то же самое, что предложенная нагрузка
    expect(Math.abs(r.rho - r.rhoActual)).toBeGreaterThan(0.3);
  });

  it('без потерь обе величины совпадают — различие берётся именно из потерь', () => {
    const r = mmck(0.5, 1, 1, 200); // ёмкость велика, pBlock ≈ 0
    expect(r.pBlock).toBeLessThan(1e-9);
    expect(r.rhoActual).toBeCloseTo(r.rho, 9);
  });
});

describe('Ф53: M/G/∞ — узел без очереди', () => {
  it('L = λ·E[S] (Литтл при бесконечных приборах)', () => {
    expect(mgInfinity(0.8, 5).L).toBeCloseTo(4, 12);
    expect(mgInfinity(2, 12).L).toBeCloseTo(24, 12);
  });

  it('🔴 дисперсия РАВНА среднему — распределение пуассоновское (Такач)', () => {
    /* Это и есть второй независимый маршрут проверки движка. Мутация «потерять
       дисперсию» пережила замки ядра: там сверялся ЗАМЕР симулятора, а сам
       эталон не был закрыт ничем. */
    for (const [lam, s] of [[0.8, 5], [2, 12], [0.1, 100]] as Array<[number, number]>) {
      const r = mgInfinity(lam, s);
      expect(r.variance).toBe(r.L);
      expect(r.variance).toBeGreaterThan(0);
    }
  });

  it('ожидания в очереди НЕТ, а время в системе = время в пути', () => {
    const r = mgInfinity(0.8, 5);
    expect(r.Wq).toBe(0);
    expect(r.W).toBe(5);
  });

  it('вырожденный вход отвергается громко, а не считается', () => {
    expect(() => mgInfinity(0, 5)).toThrow();
    expect(() => mgInfinity(-1, 5)).toThrow();
    expect(() => mgInfinity(0.8, -1)).toThrow();
  });
});
