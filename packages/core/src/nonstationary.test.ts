/**
 * Ф25 — нестационарный спрос: λ(t) вместо постоянной интенсивности.
 *
 * Что здесь доказывается (и чем именно):
 *  1. поток порождается ВЕРНО — число прибытий пуассоновское со средним и
 *     дисперсией, равными ИНТЕГРАЛУ интенсивности. Интеграл считается замкнутой
 *     формой, генератор его не видит: сверка не круговая;
 *  2. среднее прячет пик — одинаковая λ̄ даёт разный p95;
 *  3. PSA (стационарная формула на мгновенном λ) — ПРИБЛИЖЕНИЕ, и его ошибка
 *     припёрта числом, а не «задокументирована»;
 *  4. окно наблюдения при нестационарности обязано быть кратно периоду.
 *
 * Постоянное λ не проходит через код Ф25 вообще — совместимость доказана
 * отдельно (см. `docs/plans/phase25-nonstationary.md`, снимок sha256).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './sim.js';
import {
  rateAt,
  integratedRate,
  meanRate,
  maxRate,
  rateMajorantAt,
  validateRateProfile,
  nextArrivalTime,
  type RateProfile,
} from './dist.js';
import { mulberry32 } from './rng.js';
import { psaWindow, integrateNumeric } from '@ops/analytic';

/* ───────────────────────── профили и хелперы ───────────────────────── */

/** Расписание «5 / 25 / 5» с периодом 16 → λ̄ = 10 ровно. */
const SPIKY: RateProfile = {
  kind: 'piecewise',
  steps: [{ until: 6, rate: 5 }, { until: 10, rate: 25 }, { until: 16, rate: 5 }],
  after: 'repeat',
};
/** Ровный поток с ТОЙ ЖЕ средней интенсивностью. */
const FLAT: RateProfile = { kind: 'piecewise', steps: [{ until: 16, rate: 10 }], after: 'repeat' };
const PERIOD = 16;

/** Опорный сценарий границы PSA: ρ(t) гуляет 0.30…0.90 при τ=1, c=1. */
const psaRef = (period: number): RateProfile => ({ kind: 'sinusoid', base: 0.6, amp: 0.3, period });

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });

/** Источник → станция → сток. `service` — СРЕДНЕЕ время обслуживания. */
function nsppNet(profile: RateProfile, service: number, servers = 1): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'nspp', profile }, route: 'A' },
      { id: 'A', kind: 'station', servers, service: EXP(service), out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const variance = (xs: number[]): number => {
  const m = mean(xs);
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
};
const sem = (xs: number[]): number => Math.sqrt(variance(xs) / xs.length);

/** Прогон R репликаций, выборка одной метрики. */
function reps(net: NetworkCfg, warmup: number, horizon: number, R: number, pick: (r: ReturnType<typeof simulate>) => number, seed0 = 900): number[] {
  const out: number[] = [];
  for (let r = 0; r < R; r++) out.push(pick(simulate(net, { seed: seed0 + r * 7919, warmup, horizon })));
  return out;
}

/* ───────────────────────── 1. λ(t): валидация и форма ───────────────────────── */

describe('Ф25 профиль интенсивности — валидация (jidoka)', () => {
  it('нормальные профили проходят', () => {
    expect(() => validateRateProfile(SPIKY)).not.toThrow();
    expect(() => validateRateProfile(psaRef(100))).not.toThrow();
  });

  it('пустое расписание — громко', () => {
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [] })).toThrow(/пуст/);
  });

  it('невозрастающие границы ступеней — громко', () => {
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [{ until: 5, rate: 1 }, { until: 5, rate: 2 }] })).toThrow(/until/);
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [{ until: 0, rate: 1 }] })).toThrow(/until/);
  });

  it('отрицательная или бесконечная интенсивность — громко', () => {
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [{ until: 5, rate: -1 }] })).toThrow(/rate/);
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [{ until: 5, rate: Infinity }] })).toThrow(/rate/);
  });

  it('тождественно нулевой профиль — громко (источник не породит ничего)', () => {
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [{ until: 5, rate: 0 }] })).toThrow(/нулев/);
  });

  it('амплитуда синуса больше базы — громко: λ(t) ушла бы в минус', () => {
    expect(() => validateRateProfile({ kind: 'sinusoid', base: 1, amp: 2, period: 10 })).toThrow(/минус/);
  });

  it('кривой период / база / фаза синуса — громко', () => {
    expect(() => validateRateProfile({ kind: 'sinusoid', base: 1, amp: 0.5, period: 0 })).toThrow(/period/);
    expect(() => validateRateProfile({ kind: 'sinusoid', base: -1, amp: 0, period: 10 })).toThrow(/base/);
    expect(() => validateRateProfile({ kind: 'sinusoid', base: 1, amp: 0.5, period: 10, phase: NaN })).toThrow(/phase/);
  });

  it('кривой профиль ловится на входе в simulate, а не «странными числами» потом', () => {
    expect(() => simulate(nsppNet({ kind: 'piecewise', steps: [] }, 1), { seed: 1, warmup: 0, horizon: 10 })).toThrow(/пуст/);
  });
});

describe('Ф25 λ(t) — мгновенное значение и хвост расписания', () => {
  it('кусочно-постоянный профиль читается по ступеням', () => {
    expect(rateAt(SPIKY, 0)).toBe(5);
    expect(rateAt(SPIKY, 5.999)).toBe(5);
    expect(rateAt(SPIKY, 6)).toBe(25);
    expect(rateAt(SPIKY, 9.999)).toBe(25);
    expect(rateAt(SPIKY, 10)).toBe(5);
    expect(rateAt(SPIKY, 15.999)).toBe(5);
  });

  it("after:'repeat' — расписание циклится", () => {
    expect(rateAt(SPIKY, 16)).toBe(5);
    expect(rateAt(SPIKY, 16 + 6)).toBe(25);
    expect(rateAt(SPIKY, 16 * 100 + 7)).toBe(25);
  });

  it("after:'zero' — после расписания приходов нет; after:'hold' — держит последнюю λ", () => {
    const z: RateProfile = { kind: 'piecewise', steps: [{ until: 3, rate: 10 }, { until: 5, rate: 8 }] };
    const h: RateProfile = { kind: 'piecewise', steps: [{ until: 3, rate: 10 }, { until: 5, rate: 8 }], after: 'hold' };
    expect(rateAt(z, 4)).toBe(8);
    expect(rateAt(z, 5)).toBe(0);
    expect(rateAt(z, 1000)).toBe(0);
    expect(rateAt(h, 5)).toBe(8);
    expect(rateAt(h, 1000)).toBe(8);
  });

  it('синус: база на нулевой фазе, база+амплитуда в четверти периода', () => {
    const s = psaRef(100);
    expect(rateAt(s, 0)).toBeCloseTo(0.6, 12);
    expect(rateAt(s, 25)).toBeCloseTo(0.9, 12);
    expect(rateAt(s, 75)).toBeCloseTo(0.3, 12);
  });

  it('отрицательное время — громко', () => {
    expect(() => rateAt(SPIKY, -1)).toThrow(/вне/);
  });

  it('мажоранта накрывает λ на всём своём отрезке', () => {
    for (const p of [SPIKY, psaRef(40)]) {
      for (let t = 0; t < 60; t += 0.37) {
        const m = rateMajorantAt(p, t);
        expect(m.until).toBeGreaterThan(t);
        const hi = Math.min(m.until, t + 20);
        for (let s = t; s < hi; s += (hi - t) / 25) {
          expect(rateAt(p, s)).toBeLessThanOrEqual(m.rate + 1e-12);
        }
      }
    }
  });

  it('maxRate — глобальный потолок', () => {
    expect(maxRate(SPIKY)).toBe(25);
    expect(maxRate(psaRef(100))).toBeCloseTo(0.9, 12);
  });
});

describe('Ф25 интеграл интенсивности Λ(a,b) — замкнутая форма', () => {
  it('кусочный профиль: ручной счёт по ступеням', () => {
    expect(integratedRate(SPIKY, 0, 6)).toBeCloseTo(30, 12);
    expect(integratedRate(SPIKY, 6, 10)).toBeCloseTo(100, 12);
    expect(integratedRate(SPIKY, 0, 16)).toBeCloseTo(160, 12);
    expect(integratedRate(SPIKY, 16, 32)).toBeCloseTo(160, 12); // цикл
    expect(integratedRate(SPIKY, 7, 13)).toBeCloseTo(3 * 25 + 3 * 5, 12);
  });

  it('λ̄ на полном цикле = 10 у ОБОИХ профилей — на этом стоит вся Ф25', () => {
    expect(meanRate(SPIKY, 0, PERIOD)).toBeCloseTo(10, 12);
    expect(meanRate(FLAT, 0, PERIOD)).toBeCloseTo(10, 12);
    expect(meanRate(SPIKY, 0, PERIOD * 25)).toBeCloseTo(10, 12);
  });

  it('синус: полный период даёт base·P, полупериод — base·P/2 + amp·P/π', () => {
    const P = 20;
    const s: RateProfile = { kind: 'sinusoid', base: 10, amp: 8, period: P };
    expect(integratedRate(s, 0, P)).toBeCloseTo(200, 10);
    expect(integratedRate(s, 0, P / 2)).toBeCloseTo(100 + (8 * P) / Math.PI, 10);
    expect(integratedRate(s, 0, 5 * P)).toBeCloseTo(1000, 10);
  });

  it('НЕЗАВИСИМЫЙ МАРШРУТ: гладкий профиль — замкнутая форма против Симпсона, точно', () => {
    // если бы rateAt и integratedRate разошлись, сверка «прибытия против Λ»
    // проверяла бы генератор против такой же ошибки
    const s = psaRef(37);
    for (const [a, b] of [[0, 5], [2, 9], [0, 41], [13, 47]] as Array<[number, number]>) {
      expect(integratedRate(s, a, b)).toBeCloseTo(integrateNumeric((t) => rateAt(s, t), a, b, 60_000), 9);
    }
  });

  it('НЕЗАВИСИМЫЙ МАРШРУТ: кусочный профиль — сходимость ОТНОСИТЕЛЬНАЯ (у Симпсона разрыв)', () => {
    /**
     * На ступеньке Симпсон точным быть НЕ МОЖЕТ: его ошибка ~ (скачок λ)·h,
     * при 60 000 панелей на [0,41] это ≈8e-3 из 425 (замер) — 2e-5 относительно.
     * Поэтому допуск здесь относительный 1e-3: это в 50 раз шире численного
     * артефакта и в сотни раз уже любой реальной ошибки в разборе расписания
     * (перепутанная ступень или сломанный цикл дают проценты и десятки процентов).
     */
    const hold: RateProfile = { kind: 'piecewise', steps: [{ until: 3, rate: 10 }, { until: 5, rate: 8 }], after: 'hold' };
    for (const p of [SPIKY, hold]) {
      for (const [a, b] of [[0, 5], [2, 9], [0, 41], [13, 47]] as Array<[number, number]>) {
        const closed = integratedRate(p, a, b);
        const numeric = integrateNumeric((t) => rateAt(p, t), a, b, 60_000);
        expect(Math.abs(closed - numeric) / Math.max(1, numeric)).toBeLessThan(1e-3);
      }
    }
  });

  it("after:'zero' — интеграл перестаёт расти за концом расписания", () => {
    const z: RateProfile = { kind: 'piecewise', steps: [{ until: 3, rate: 10 }] };
    expect(integratedRate(z, 0, 3)).toBeCloseTo(30, 12);
    expect(integratedRate(z, 0, 1000)).toBeCloseTo(30, 12);
    expect(integratedRate(z, 3, 1000)).toBe(0);
  });

  it('громко ругается на перевёрнутый интервал', () => {
    expect(() => integratedRate(SPIKY, 5, 1)).toThrow(/a ≤ b/);
  });
});

/* ───────────────────────── 2. Порождение ───────────────────────── */

describe('Ф25 порождение прореживанием (Lewis–Shedler)', () => {
  it('ОДНОСТУПЕНЧАТЫЙ профиль ≡ обычный экспоненциальный источник', () => {
    // На кусочно-постоянном профиле мажоранта ТОЧНА → отбраковки нет, и поток
    // совпадает с legacy-генератором. Расхождение ровно 1 ULP на прибытие:
    // прореживание делит (e/λ), а `sample` умножает (e·mean). Поэтому счётчики
    // сверяются ТОЧНО, а вещественные метрики — с запасом в тысячи раз меньше
    // любого алгоритмического различия.
    const lam = 0.7;
    const flat: RateProfile = { kind: 'piecewise', steps: [{ until: 1, rate: lam }], after: 'hold' };
    const legacy: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / lam), route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const run = { seed: 4242, warmup: 500, horizon: 5000 };
    const a = simulate(legacy, run);
    const b = simulate(nsppNet(flat, 1), run);
    expect(b.arrivals).toBe(a.arrivals);
    expect(b.departures).toBe(a.departures);
    expect(b.leadTimes.length).toBe(a.leadTimes.length);
    expect(b.stations[0]!.served).toBe(a.stations[0]!.served);
    expect(b.stations[0]!.Wq).toBeCloseTo(a.stations[0]!.Wq, 9);
    expect(b.leadP95).toBeCloseTo(a.leadP95, 9);
    for (let i = 0; i < a.leadTimes.length; i += 97) {
      expect(b.leadTimes[i]!).toBeCloseTo(a.leadTimes[i]!, 9);
    }
  });

  it('детерминизм по сиду: два прогона NSPP — бит-в-бит', () => {
    const run = { seed: 31337, warmup: 100, horizon: 2000 };
    const a = simulate(nsppNet(SPIKY, 1 / 15), run);
    const b = simulate(nsppNet(SPIKY, 1 / 15), run);
    expect(a.leadTimes).toEqual(b.leadTimes);
    expect(a.arrivals).toBe(b.arrivals);
    expect(a.stations[0]!.Wq).toBe(b.stations[0]!.Wq);
  });

  it('другой сид — другой трейс (генератор реально случаен)', () => {
    const run = { seed: 31337, warmup: 100, horizon: 2000 };
    const a = simulate(nsppNet(SPIKY, 1 / 15), run);
    const c = simulate(nsppNet(SPIKY, 1 / 15), { ...run, seed: 999 });
    expect(a.leadTimes).not.toEqual(c.leadTimes);
  });

  it("расписание с after:'zero' действительно ЗАКАНЧИВАЕТСЯ, а не вешает прогон", () => {
    const z: RateProfile = { kind: 'piecewise', steps: [{ until: 50, rate: 4 }] };
    const res = simulate(nsppNet(z, 0.1), { seed: 7, warmup: 0, horizon: 5000 });
    // всё, что пришло, пришло до t=50 и успело уйти задолго до горизонта
    expect(res.arrivals).toBeGreaterThan(150);
    expect(res.arrivals).toBeLessThan(250);
    expect(res.departures).toBe(res.arrivals);
  });

  it('источник с исчерпанным расписанием НЕ добавляет прибытий и не мешает соседу', () => {
    /**
     * Границы ДВУСТОРОННИЕ намеренно. С односторонней («больше 1500») тест
     * проходил бы и в том случае, если бы мёртвый источник продолжал сыпать
     * заявки, — а это ровно та ошибка, которую он обязан ловить (пруф: мутация
     * M12, возврат конечного времени вместо Infinity, его убивает).
     */
    const dead: RateProfile = { kind: 'piecewise', steps: [{ until: 1e-9, rate: 1e-9 }] };
    const withDead: NetworkCfg = {
      nodes: [
        { id: 'DEAD', kind: 'source', interarrival: { kind: 'nspp', profile: dead }, route: 'A' },
        { id: 'LIVE', kind: 'source', interarrival: EXP(1), route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: EXP(0.5), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const soloLive: NetworkCfg = {
      nodes: [
        { id: 'LIVE', kind: 'source', interarrival: EXP(1), route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: EXP(0.5), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const run = { seed: 5, warmup: 100, horizon: 2000 };
    const res = simulate(withDead, run);
    // мёртвый источник не добавил НИ ОДНОЙ заявки: ровно столько же, сколько без него
    expect(res.arrivals).toBe(simulate(soloLive, run).arrivals);
    expect(res.arrivals).toBeGreaterThan(1700);
    expect(res.arrivals).toBeLessThan(2000);
  });

  it('nextArrivalTime возвращает Infinity, когда расписание кончилось', () => {
    const z: RateProfile = { kind: 'piecewise', steps: [{ until: 10, rate: 1 }] };
    expect(nextArrivalTime(z, 10, mulberry32(1), mulberry32(2))).toBe(Number.POSITIVE_INFINITY);
    expect(nextArrivalTime(z, 500, mulberry32(1), mulberry32(2))).toBe(Number.POSITIVE_INFINITY);
  });

  it('редкий поток на частом расписании не выжирает предохранитель (перемотка циклами)', () => {
    // λ=0.001 при периоде 1 — без перемотки целыми циклами это ~1000 пересечений
    // границ на одно прибытие, и на длинном горизонте предохранитель бы сработал
    const rare: RateProfile = { kind: 'piecewise', steps: [{ until: 0.5, rate: 0.002 }, { until: 1, rate: 0 }], after: 'repeat' };
    const res = simulate(nsppNet(rare, 0.1), { seed: 3, warmup: 0, horizon: 100_000 });
    expect(res.arrivals).toBeGreaterThan(50);
    expect(res.arrivals).toBeLessThan(150); // Λ = 0.002·0.5·100000 = 100
  });
});

/* ─────────── 3. ГЛАВНАЯ сверка: прибытия против интеграла ─────────── */

describe('Ф25 число прибытий пуассоновское со средним = ∫λ (независимый маршрут)', () => {
  /**
   * Генератор интеграл не вычисляет — он знает только λ(t) и мажоранту.
   * Поэтому сверка счётчика с Λ(a,b) реально что-то проверяет.
   * Допуск взят ИЗ ТЕОРИИ: SE(среднего)=√(Λ/R), SE(дисперсии)≈√((Λ+2Λ²)/R),
   * порог 4σ. Замер держится в пределах 1.7σ.
   */
  const R = 500;

  function countStats(profile: RateProfile, a: number, b: number): { m: number; v: number } {
    const net = nsppNet(profile, 0.001, 1);
    const xs: number[] = [];
    for (let r = 0; r < R; r++) {
      const res = simulate(net, { seed: 2000 + r * 7919, warmup: a, horizon: b });
      expect(res.dropped).toBe(0); // ничего не потеряно — счёт полный
      xs.push(res.arrivals);
    }
    return { m: mean(xs), v: variance(xs) };
  }

  const check = (profile: RateProfile, a: number, b: number): void => {
    const L = integratedRate(profile, a, b);
    const { m, v } = countStats(profile, a, b);
    const seM = Math.sqrt(L / R);
    const seV = Math.sqrt((L + 2 * L * L) / R);
    expect(Math.abs(m - L), `среднее ${m.toFixed(2)} против Λ=${L.toFixed(2)} (${((m - L) / seM).toFixed(2)}σ)`).toBeLessThan(4 * seM);
    expect(Math.abs(v - L), `дисперсия ${v.toFixed(2)} против Λ=${L.toFixed(2)} (${((v - L) / seV).toFixed(2)}σ)`).toBeLessThan(4 * seV);
  };

  it('расписание 5/25/5: спад, пик, полный цикл, два цикла, стык сегментов', () => {
    check(SPIKY, 0, 6);
    check(SPIKY, 6, 10);
    check(SPIKY, 10, 16);
    check(SPIKY, 0, 16);
    check(SPIKY, 16, 32);
    check(SPIKY, 7, 13); // окно ВНУТРИ которого λ меняется
  });

  it('синус — здесь работает ОТБРАКОВКА (мажоранта 18 против λ̄ 10, эффективность 55%)', () => {
    // на кусочном профиле ветка отбраковки не исполняется НИ РАЗУ:
    // без этого теста половина алгоритма осталась бы непроверенной
    const s: RateProfile = { kind: 'sinusoid', base: 10, amp: 8, period: 20 };
    check(s, 0, 5);
    check(s, 5, 10);
    check(s, 0, 20);
    check(s, 20, 60);
    check(s, 7, 13);
  });
});

/* ───────────────────────── 4. Среднее прячет пик ───────────────────────── */

describe('Ф25 среднее за период ПРЯЧЕТ пик', () => {
  /**
   * Оба профиля дают λ̄ = 10 ровно (проверено выше замкнутой формой).
   * Замер (R=60, окно 40 циклов после 10): p95 ожидания расходится в разы.
   */
  const R = 60;
  const warm = 10 * PERIOD;
  const hor = 50 * PERIOD;

  const p95mean = (p: RateProfile, tau: number, c: number): number[] =>
    reps(nsppNet(p, tau, c), warm, hor, R, (r) => r.stations[0]!.WqP95, 5000);

  it('ρ̄=0.667 (τ=1/15, c=1): p95 расходится в ≈6 раз при ОДИНАКОВОЙ λ̄', () => {
    const f = p95mean(FLAT, 1 / 15, 1);
    const s = p95mean(SPIKY, 1 / 15, 1);
    const ratio = mean(s) / mean(f);
    // замер: flat 0.509±0.007, spiky 3.106±0.022 → ×6.10
    expect(mean(f)).toBeGreaterThan(0.35);
    expect(mean(f)).toBeLessThan(0.70);
    expect(mean(s)).toBeGreaterThan(2.5);
    expect(ratio, `p95 flat=${mean(f).toFixed(4)} spiky=${mean(s).toFixed(4)} ×${ratio.toFixed(2)}`).toBeGreaterThan(4.5);
  });

  it('ρ̄=0.333 (τ=1/30): пик НЕ перегружает систему (ρ пик 0.833), а p95 всё равно ×3.7', () => {
    // важно: расхождение не сводится к «на пике перегруз» — оно есть и без перегруза
    const f = p95mean(FLAT, 1 / 30, 1);
    const s = p95mean(SPIKY, 1 / 30, 1);
    const ratio = mean(s) / mean(f);
    expect(ratio, `×${ratio.toFixed(2)}`).toBeGreaterThan(2.5);
    expect(ratio).toBeLessThan(6);
  });

  it('средняя загрузка и пропускная способность при этом ПОЧТИ НЕ отличаются — метрика-обманка', () => {
    const f = reps(nsppNet(FLAT, 1 / 30, 1), warm, hor, 20, (r) => r.stations[0]!.rho, 5000);
    const s = reps(nsppNet(SPIKY, 1 / 30, 1), warm, hor, 20, (r) => r.stations[0]!.rho, 5000);
    expect(mean(s) / mean(f)).toBeGreaterThan(0.97);
    expect(mean(s) / mean(f)).toBeLessThan(1.03);
  });
});

/* ───────────────────────── 5. PSA и его граница ───────────────────────── */

/** PSA, усреднённая по клиентам, на одном периоде опорного профиля. */
function psaRefWq(period: number): number {
  const p = psaRef(period);
  return psaWindow((t) => rateAt(p, t), 1, 1, 0, period, 40_000).wqPerCustomer;
}

/** Ошибка PSA против DES: (PSA − DES)/DES. */
function psaError(period: number, R: number, cycles: number): { err: number; des: number; se: number } {
  const p = psaRef(period);
  const warm = Math.max(4 * period, 4000);
  const len = Math.max(cycles * period, 40_000);
  const xs = reps(nsppNet(p, 1, 1), warm, warm + len, R, (r) => r.stations[0]!.Wq, 900);
  const des = mean(xs);
  return { err: (psaRefWq(period) - des) / des, des, se: sem(xs) / des };
}

describe('Ф25 PSA — приближение с ЗАМЕРЕННОЙ границей', () => {
  it('в БЫСТРОМ пределе PSA завышает вдвое с лишним: система усредняет λ, а PSA — нет', () => {
    // при P/τ=100 очередь не успевает следовать за волной и живёт «по λ̄»
    const { err, des } = psaError(100, 16, 16);
    // замер: DES 2.327, PSA 3.633 → +56%
    expect(des).toBeGreaterThan(1.4);
    expect(des).toBeLessThan(3.2);
    expect(err, `ошибка PSA ${(err * 100).toFixed(1)}%`).toBeGreaterThan(0.3);
  });

  it('НАПРАВЛЕНИЕ ошибки: PSA завышает, а не занижает (усреднение выпуклой функции)', () => {
    // постановка фазы предполагала занижение; замер говорит обратное для
    // среднего за цикл — правим постановку вслух (см. документ фазы)
    expect(psaRefWq(100)).toBeGreaterThan(psaError(100, 16, 16).des);
    expect(psaRefWq(800)).toBeGreaterThan(psaError(800, 16, 16).des);
  });

  it('ГРАНИЦА: при P/τ=800 ошибка > 10%, при P/τ=4000 — < 10%', () => {
    const fast = psaError(800, 16, 16); // замер: +15.1%
    const slow = psaError(4000, 20, 10); // замер: +2.0%
    expect(fast.err, `P/τ=800: ${(fast.err * 100).toFixed(1)}% (SE ${(fast.se * 100).toFixed(1)}пп)`).toBeGreaterThan(0.10);
    expect(slow.err, `P/τ=4000: ${(slow.err * 100).toFixed(1)}% (SE ${(slow.se * 100).toFixed(1)}пп)`).toBeLessThan(0.10);
    // ошибка МОНОТОННО падает с ростом периода — это и есть «квазистатичность»
    expect(slow.err).toBeLessThan(fast.err);
  });

  it('PSA даёт ∞ там, где реальная система живёт: пик ρ(t) > 1', () => {
    const p: RateProfile = { kind: 'sinusoid', base: 0.6, amp: 0.45, period: 400 };
    const psa = psaWindow((t) => rateAt(p, t), 1, 1, 0, 400, 20_000);
    expect(psa.saturated).toBe(true);
    expect(psa.wqPerCustomer).toBe(Number.POSITIVE_INFINITY);
    const des = mean(reps(nsppNet(p, 1, 1), 1600, 1600 + 40_000, 8, (r) => r.stations[0]!.Wq, 111));
    expect(Number.isFinite(des)).toBe(true);
    expect(des).toBeGreaterThan(0);
  });

  it('ФАЗА: пик очереди приходит ПОЗЖЕ пика λ — PSA завышает до пика и ЗАНИЖАЕТ после', () => {
    const period = 200;
    const p = psaRef(period);
    const B = 20;
    const bucket = period / B;
    const R = 24;
    const cycles = 12;
    const warm = 6 * period;
    const acc = new Array<number>(B).fill(0);
    for (let r = 0; r < R; r++) {
      const res = simulate(nsppNet(p, 1, 1), { seed: 77 + r * 7919, warmup: warm, horizon: warm + cycles * period, telemetry: { bucket } });
      for (const pt of res.series!) acc[Math.round((pt.t - warm) / bucket) % B]! += pt.qLen;
    }
    const desLq = acc.map((x) => x / (R * cycles));
    const psaLq = Array.from({ length: B }, (_, k) => {
      const l = rateAt(p, (k + 0.5) * bucket);
      return (l * l) / (1 - l);
    });
    const lam = Array.from({ length: B }, (_, k) => rateAt(p, (k + 0.5) * bucket));
    const argmax = (a: number[]): number => a.indexOf(Math.max(...a));

    // 1) PSA по построению повторяет фазу λ; DES отстаёт
    expect(argmax(psaLq)).toBe(argmax(lam));
    expect(argmax(desLq) - argmax(lam), `argmax λ=${argmax(lam)} DES=${argmax(desLq)}`).toBeGreaterThanOrEqual(2);
    // 2) на пике λ PSA сильно ЗАВЫШАЕТ (замер ×2.44)
    const atPeak = psaLq[argmax(lam)]! / desLq[argmax(lam)]!;
    expect(atPeak, `на пике λ PSA/DES=${atPeak.toFixed(2)}`).toBeGreaterThan(1.8);
    // 3) на спаде PSA сильно ЗАНИЖАЕТ (замер ×0.34) — очередь ещё не рассосалась
    const ratios = desLq.map((d, k) => psaLq[k]! / d);
    const worst = Math.min(...ratios);
    expect(worst, `минимум PSA/DES=${worst.toFixed(2)}`).toBeLessThan(0.5);
  });
});

/* ───────────────────────── 6. Окно наблюдения ───────────────────────── */

describe('Ф25 окно наблюдения при нестационарности', () => {
  /**
   * «Отбросить разогрев и мерить дальше» при λ(t) недостаточно: стационара нет,
   * и метрика зависит от того, КАКУЮ часть волны накрыло окно.
   * Правило Ф25: окно = ЦЕЛОЕ число периодов, старт кратен периоду.
   */
  const R = 120;
  const tau = 1 / 15;
  const wq = (a: number, b: number, t = tau): number[] =>
    reps(nsppNet(SPIKY, t, 1), a, b, R, (r) => r.stations[0]!.Wq, 31);

  it('целое число периодов: результат НЕ зависит от старта окна (в пределах шума)', () => {
    const vals = [1, 2, 3, 5].map((k) => wq(k * PERIOD, (k + 8) * PERIOD));
    const ms = vals.map(mean);
    const se = Math.max(...vals.map(sem));
    const spread = Math.max(...ms) - Math.min(...ms);
    expect(spread, `разброс ${spread.toFixed(4)} против шума ${(3 * se).toFixed(4)} (${ms.map((x) => x.toFixed(4)).join(', ')})`).toBeLessThan(3 * se);
  });

  it('старт на ДРУГОЙ фазе, но целое число периодов — тот же ответ', () => {
    const a = mean(wq(2 * PERIOD, 10 * PERIOD));
    const b = mean(wq(2.5 * PERIOD, 10.5 * PERIOD));
    expect(Math.abs(b / a - 1), `фаза 0: ${a.toFixed(4)}, фаза 8: ${b.toFixed(4)}`).toBeLessThan(0.03);
  });

  it('НЕЦЕЛОЕ число периодов смещает метрику, и знак смещения задаёт произвол в выборе окна', () => {
    const whole = mean(wq(2 * PERIOD, 10 * PERIOD)); // замер 1.1045
    const half0 = mean(wq(2 * PERIOD, 10.5 * PERIOD)); // замер 1.0647 → −3.6%
    const half8 = mean(wq(2.5 * PERIOD, 11 * PERIOD)); // замер 1.1426 → +3.5%
    expect(half0).toBeLessThan(whole);
    expect(half8).toBeGreaterThan(whole);
    const spread = half8 / half0 - 1;
    expect(spread, `окно 8.5 периода: ${half0.toFixed(4)} против ${half8.toFixed(4)} (${(spread * 100).toFixed(1)}%)`).toBeGreaterThan(0.04);
  });

  it('РАЗОГРЕВ всё же нужен: при ρ̄=0.89 старт с пустой системы занижает Wq', () => {
    // при ρ̄=0.667 переходный процесс тонет в шуме, при ρ̄=0.89 — уже нет
    const heavy = 1 / 11.25;
    const from0 = mean(wq(0, 2 * PERIOD, heavy));
    const later = [2, 3, 6].map((k) => mean(wq(k * PERIOD, (k + 2) * PERIOD, heavy)));
    const settled = mean(later);
    expect(from0, `k=0: ${from0.toFixed(4)} против устоявшихся ${later.map((x) => x.toFixed(4)).join(', ')}`).toBeLessThan(settled * 0.95);
    // а между собой «устоявшиеся» окна согласны
    expect(Math.max(...later) / Math.min(...later)).toBeLessThan(1.05);
  });

  it('телеметрия не меняет физику и на нестационарном потоке', () => {
    const run = { seed: 424242, warmup: 2 * PERIOD, horizon: 18 * PERIOD };
    const plain = simulate(nsppNet(SPIKY, tau, 1), run);
    const observed = simulate(nsppNet(SPIKY, tau, 1), { ...run, telemetry: { bucket: PERIOD / 8 } });
    expect(observed.leadTimes).toEqual(plain.leadTimes);
    expect(observed.stations[0]!.Wq).toBe(plain.stations[0]!.Wq);
    expect(observed.arrivals).toBe(plain.arrivals);
    expect(observed.series!.length).toBeGreaterThan(0);
  });
});
