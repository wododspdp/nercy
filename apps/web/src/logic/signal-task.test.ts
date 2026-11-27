import { describe, it, expect } from 'vitest';
import {
  generateSignalSeries, generateSignalSet, whatChartSees, gradeSignalSet,
  SIGNAL_MIN_STABLE, SIGNAL_MIN_SHIFTED, type SignalAnswer, type SignalSeries,
} from './signal-task.js';

const SEEDS = Array.from({ length: 120 }, (_, i) => 5000 + i * 23);

/** passRate of a policy given by CODE, over the sets. */
function passRate(policy: (s: SignalSeries) => SignalAnswer): number {
  let pass = 0;
  for (const seed of SEEDS) {
    const set = generateSignalSet(seed);
    if (gradeSignalSet(set, set.map(policy)).pass) pass++;
  }
  return pass / SEEDS.length;
}

describe('Ф30 · М30.2: набор гарантирует, что обе константные политики провалятся', () => {
  it('в каждом наборе есть и стабильные ряды, и сдвиги', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      const set = generateSignalSet(seed);
      const stable = set.filter((s) => s.truth === 'stable').length;
      const shifted = set.length - stable;
      expect(stable).toBeGreaterThanOrEqual(SIGNAL_MIN_STABLE);
      expect(shifted).toBeGreaterThanOrEqual(SIGNAL_MIN_SHIFTED);
    }
  });

  it('🔴 «всегда стабилен» (никогда не вмешиваться) — 0%', () => {
    expect(passRate(() => 'stable')).toBe(0);
  });

  it('🔴 «всегда сдвиг» (вмешиваться всегда) — 0%, в обе стороны', () => {
    expect(passRate(() => 'up')).toBe(0);
    expect(passRate(() => 'down')).toBe(0);
  });

  it('«угадываю направление, но всегда вижу сдвиг» тоже не проходит', () => {
    // even knowing the sign of the shift but unable to tell a stable series — a failure
    expect(passRate((s) => (s.truth === 'stable' ? 'up' : s.truth))).toBe(0);
  });

  it('честный игрок (знает истину) проходит всегда — задача решаема', () => {
    expect(passRate((s) => s.truth)).toBe(1);
  });
});

describe('Ф30 · М30.2: задачи РЕШАЕМЫ — сигнал есть в данных', () => {
  it('каждый сдвинутый ряд виден карте (иначе честный получал бы провал ни за что)', () => {
    for (const seed of SEEDS.slice(0, 60)) {
      for (const s of generateSignalSet(seed)) {
        if (s.truth === 'stable') continue;
        const seen = whatChartSees(s);
        expect(seen.detected).toBe(true);
        expect(seen.firstSignalAt).not.toBeNull();
        // the signal comes NO earlier than the shift itself
        expect(seen.firstSignalAt!).toBeGreaterThanOrEqual(s.shiftAt!);
      }
    }
  });

  it('сдвиг ставится с запасом хвоста: после него остаётся, где сработать', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      for (const s of generateSignalSet(seed)) {
        if (s.shiftAt === undefined) continue;
        expect(s.values.length - s.shiftAt).toBeGreaterThanOrEqual(10);
        expect(s.deltaSigma!).toBeGreaterThanOrEqual(1.5);
      }
    }
  });

  it('стабильный ряд действительно стабилен: истина не подмешана в данные', () => {
    const s = generateSignalSeries(42, 'stable', { length: 400, center: 100, sigma: 5 });
    const half = Math.floor(s.values.length / 2);
    const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
    // the levels of the first and second halves do not diverge — there is no shift
    expect(Math.abs(mean(s.values.slice(0, half)) - mean(s.values.slice(half)))).toBeLessThan(2);
    expect(s.shiftAt).toBeUndefined();
  });
});

describe('Ф30 · М30.2: вердикт различает роды ошибок', () => {
  const set = generateSignalSet(5001);

  it('ошибка I рода названа именно так и связана с tampering', () => {
    const answers = set.map((s) => (s.truth === 'stable' ? 'up' : s.truth)) as SignalAnswer[];
    const v = gradeSignalSet(set, answers);
    expect(v.pass).toBe(false);
    expect(v.falseAlarms).toBeGreaterThan(0);
    expect(v.missed).toBe(0);
    expect(v.hint).toMatch(/I рода/);
    expect(v.hint).toMatch(/tampering/);
  });

  it('ошибка II рода названа именно так и не выдаётся за осторожность', () => {
    const answers = set.map((s) => (s.truth === 'stable' ? 'stable' : 'stable')) as SignalAnswer[];
    const v = gradeSignalSet(set, answers);
    expect(v.missed).toBeGreaterThan(0);
    expect(v.falseAlarms).toBe(0);
    expect(v.hint).toMatch(/II рода/);
    expect(v.hint).toMatch(/не осторожность|вторая половина/);
  });

  it('перепутанное направление — отдельный род ошибки, не пропуск', () => {
    const answers = set.map((s) => {
      if (s.truth === 'stable') return 'stable';
      return s.truth === 'up' ? 'down' : 'up';
    }) as SignalAnswer[];
    const v = gradeSignalSet(set, answers);
    expect(v.wrongDirection).toBeGreaterThan(0);
    expect(v.missed).toBe(0);
    expect(v.falseAlarms).toBe(0);
    expect(v.hint).toMatch(/направление/);
  });

  it('пропущенный ответ считается как «стабилен», а не как верный', () => {
    const v = gradeSignalSet(set, []);
    expect(v.pass).toBe(false);
    expect(v.missed).toBeGreaterThan(0);
  });
});
