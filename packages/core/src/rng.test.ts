import { describe, it, expect } from 'vitest';
import { mulberry32, hashSeed } from './rng.js';

describe('mulberry32', () => {
  it('один сид → идентичный поток', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const sa = Array.from({ length: 1000 }, () => a());
    const sb = Array.from({ length: 1000 }, () => b());
    expect(sa).toEqual(sb);
  });

  it('разные сиды → разные потоки', () => {
    const a = mulberry32(1);
    const b = mulberry32(2);
    const sa = Array.from({ length: 100 }, () => a());
    const sb = Array.from({ length: 100 }, () => b());
    expect(sa).not.toEqual(sb);
  });

  it('значения в [0,1)', () => {
    const r = mulberry32(7);
    for (let i = 0; i < 10000; i++) {
      const x = r();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('hashSeed детерминирован и разделяет стримы', () => {
    expect(hashSeed(1, 'a', 0)).toBe(hashSeed(1, 'a', 0));
    expect(hashSeed(1, 'a', 0)).not.toBe(hashSeed(1, 'a', 1));
    expect(hashSeed(1, 'service', 'A')).not.toBe(hashSeed(1, 'route', 'A'));
  });
});
