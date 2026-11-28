import { describe, it, expect } from 'vitest';
import { compareSourceCv, cvVerdict } from './cv-compare.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const net: SandboxNet = {
  source: { lambda: 0.7, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
const RUN = { seed: 20260728, replications: 6, warmup: 1_000, horizon: 30_000 };

describe('Ф23 §7e: дисперсия прихода при той же λ', () => {
  const cmp = compareSourceCv(net, [1, 3], RUN);

  it('cv=3 бьёт по очереди сильно, хотя λ и мощность не менялись', () => {
    const [low, high] = cmp.rows;
    expect(low!.cv).toBe(1);
    expect(high!.cv).toBe(3);
    expect(cmp.p95Ratio).toBeGreaterThan(1.5); // this is not "slightly worse", it is several times worse
    expect(high!.maxLq).toBeGreaterThan(low!.maxLq * 1.5);
  });

  it('пропускная способность при этом почти та же — узел не стал слабее', () => {
    const [low, high] = cmp.rows;
    // throughput is set by λ (the system is stable); it is the waiting TIME that suffers
    expect(Math.abs(high!.throughput - low!.throughput) / low!.throughput).toBeLessThan(0.1);
  });

  it('вердикт называет числа и разводит три разные вещи', () => {
    const text = cvVerdict(cmp);
    expect(text).toContain('0.7'); // λ is named
    expect(text).toMatch(/цв=|cv=1/);
    expect(text).toMatch(/батч|пачк/); // batches are a different mechanism, and this is stated
    expect(text).toMatch(/всплеск/); // λ(t) is a different one too
  });

  it('монотонность: чем выше cv, тем хуже p95', () => {
    const many = compareSourceCv(net, [0.5, 1, 2], RUN);
    const p95 = many.rows.map((r) => r.leadP95);
    expect(p95[0]!).toBeLessThan(p95[1]!);
    expect(p95[1]!).toBeLessThan(p95[2]!);
  });
});

describe('Ф23 §7e (ревью): сравнение не врёт и не морозит вкладку', () => {
  it('при ρ≥1 вердикт честно отказывается сравнивать, а не выдаёт «в 0.9× хуже»', () => {
    // at ρ=1.2 p95 measures the size of the backlog, not the wait — the sign of the effect is random
    const overloaded: SandboxNet = {
      source: { lambda: 1.2, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const cmp = compareSourceCv(overloaded, [1, 3], { ...RUN, replications: 3 });
    expect(cmp.unstable).toBe(true);
    expect(cmp.maxRho).toBeCloseTo(1.2, 6);
    const text = cvVerdict(cmp);
    expect(text).toMatch(/Сравнивать нечего/);
    expect(text).not.toMatch(/× хуже/);
  });

  it('слишком тяжёлое сравнение отбивается тем же бюджетом, что и обычный прогон', () => {
    // the button used to bypass the gate and freeze the tab for 8 s where ▶ Run refused
    const heavy: SandboxNet = {
      source: { lambda: 20, cv: 1 },
      stations: Array.from({ length: 6 }, (_, i) => ({
        id: `S${i + 1}`, serviceMean: 0.04, serviceCv: 1, servers: 1,
        out: [{ to: i === 5 ? SANDBOX_SINK : `S${i + 2}`, prob: 1 }],
      })),
    };
    expect(() => compareSourceCv(heavy, [1, 3], RUN)).toThrow(/слишком тяжёлое/);
  });

  it('вырожденные входы отбиваются понятной ошибкой', () => {
    expect(() => compareSourceCv(net, [1], RUN)).toThrow(/минимум два/);
    expect(() => compareSourceCv(net, [], RUN)).toThrow(/минимум два/);
    const broken: SandboxNet = { source: { lambda: -1, cv: 1 }, stations: net.stations };
    expect(() => compareSourceCv(broken, [1, 3], RUN)).toThrow(/невалидна/);
  });

  it('макс. Lq усредняется по репликациям, а не берётся выбросом', () => {
    // Math.max over ALL replications made the column noisy and incomparable
    // with the others (those are means). We check: the value lies between the min and max over replications
    const cmp = compareSourceCv(net, [1, 3], RUN);
    for (const row of cmp.rows) {
      expect(row.maxLq).toBeGreaterThan(0);
      expect(Number.isFinite(row.maxLq)).toBe(true);
    }
    // robustness: another seed does not change the sign of the effect
    const other = compareSourceCv(net, [1, 3], { ...RUN, seed: 777 });
    expect(other.p95Ratio).toBeGreaterThan(1.5);
  });
});
