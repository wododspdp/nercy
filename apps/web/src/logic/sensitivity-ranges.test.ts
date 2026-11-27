/** Этап 1 (аудит 07.11): вилки из меток чисел идут в торнадо — плечи до краёв вилки, ранг по размаху итога. */
import { describe, it, expect } from 'vitest';
import { runTornado, paramRanges, tornadoRowText, tornadoCaption, rangeArms } from './sensitivity.js';
import { tornadoBars } from './sensitivity-view.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

// два шага: у S2 широкая вилка времени (0,3…1,2), у S1 — узкая (0,45…0,55); без вилок S1 загружен сильнее
const net = (params?: SandboxNet['params']): SandboxNet => ({
  source: { lambda: 0.8, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  ...(params ? { params } : {}),
});
const cfg = { seed: 11, R: 6, warmup: 200, horizon: 3000, metric: 'leadMean' as const, useRanges: true, maxParams: 4 };

describe('вилки в торнадо', () => {
  it('путь метки → рычаг торнадо', () => {
    const r = paramRanges(net({ 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 }, 'source.lambda': { tag: 'measured', lo: 0.7, hi: 0.9 }, 'S1.servers': { tag: 'assumed' }, 'S1.serviceCv': { tag: 'assumed', lo: 0.5 } }));
    expect([...r.keys()].sort()).toEqual(['S2.tau', 'SRC.lambda']);
  });

  it('плечи — ровно края вилки; без вилки — ±shift', () => {
    const rep = runTornado(net({ 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 } }), cfg);
    const s2 = rep.entries.find((e) => e.param.id === 'S2.tau')!;
    expect(s2.range).toEqual({ lo: 0.3, hi: 1.2, tag: 'interview' });
    expect(s2.relDown).toBeCloseTo(0.3 / 0.6 - 1, 12);
    expect(s2.relUp).toBeCloseTo(1.2 / 0.6 - 1, 12);
    const s1 = rep.entries.find((e) => e.param.id === 'S1.tau')!;
    expect(s1.range).toBeUndefined();
    expect(s1.relUp).toBeCloseTo(0.1, 12);
    expect(tornadoRowText(s2)).toMatch(/по вилке 0[.,]30…1[.,]20 \(из интервью\), размах итога/);
    expect(tornadoCaption(rep)).toMatch(/^Метрика: .*По вилкам: 1 параметр/);
  });

  it('широкая вилка поднимает параметр наверх (ранг по размаху)', () => {
    const rep = runTornado(net({ 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 }, 'S1.serviceMean': { tag: 'measured', lo: 0.45, hi: 0.55 } }), cfg);
    const ids = rep.entries.map((e) => e.param.id);
    expect(ids.indexOf('S2.tau')).toBeLessThan(ids.indexOf('S1.tau'));
    const sw = rep.entries.filter((e) => e.significant).map((e) => e.swing);
    expect([...sw].sort((a, b) => b - a)).toEqual(sw);
  });

  it('лимит рычагов не отрезает параметры с вилкой', () => {
    const rep = runTornado(net({ 'S2.serviceCv': { tag: 'interview', lo: 0.5, hi: 1.5 } }), { ...cfg, maxParams: 2 });
    expect(rep.entries.map((e) => e.param.id)).toContain('S2.cv');
  });

  it('без useRanges и без меток — прежнее поведение (ранг по |E|, ±shift)', () => {
    const rep = runTornado(net({ 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 } }), { ...cfg, useRanges: false });
    expect(rep.entries.every((e) => e.range === undefined)).toBe(true);
    expect(tornadoCaption(rep)).toMatch(/Сдвиг КАЖДОГО параметра ±/);
  });

  it('ранг по размаху, а не по эластичности: узкая вилка у чувствительного шага ниже широкой у спокойного', () => {
    const n: SandboxNet = {
      source: { lambda: 0.8, cv: 1, route: 'S1' },
      stations: [
        { id: 'S1', serviceMean: 0.9, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      params: { 'S1.serviceMean': { tag: 'measured', lo: 0.88, hi: 0.92 }, 'S2.serviceMean': { tag: 'interview', lo: 0.1, hi: 0.6 } },
    };
    const rep = runTornado(n, { ...cfg, R: 8, horizon: 6000, maxParams: 2 });
    const [a, b] = rep.entries;
    expect(a!.param.id).toBe('S2.tau');
    expect(b!.param.id).toBe('S1.tau');
    // по эластичности порядок был бы обратный — иначе тест ничего не различает
    expect(Math.abs(b!.elasticity)).toBeGreaterThan(Math.abs(a!.elasticity));
    // ревью 07.11: полоса — по размаху, иначе нижняя строка шире верхней
    const bars = tornadoBars(rep);
    expect(parseFloat(bars[0]!.widthPct)).toBeGreaterThan(parseFloat(bars[1]!.widthPct));
  });
});

// ревью 07.11 (cd49c2e): односторонние плечи, полосы, целые числа, база вне вилки
describe('вилки в торнадо — ревью', () => {
  it('рычаг с одним плечом (вилка людей от базы вверх) не тонет: размах от базы, место по размаху', () => {
    const n = net({ 'S2.servers': { tag: 'assumed', lo: 1, hi: 3 }, 'S1.serviceMean': { tag: 'measured', lo: 0.49, hi: 0.51 } });
    n.stations[1]!.serviceMean = 1.1;
    const rep = runTornado(n, { ...cfg, maxParams: 12 });
    const sv = rep.entries.find((e) => e.param.id === 'S2.servers')!;
    expect(sv.oneSided).toBe(true);
    expect(Number.isFinite(sv.swing)).toBe(true);
    expect(sv.swing).toBeCloseTo(Math.abs(sv.yUp - rep.baseMean), 12);
    // раньше swing = NaN → место последнее; теперь выше узкой вилки S1 и не в хвосте
    const ids = rep.entries.map((e) => e.param.id);
    expect(ids.indexOf('S2.servers')).toBeLessThan(ids.indexOf('S1.tau'));
    expect(ids.indexOf('S2.servers')).toBeLessThan(ids.length - 1);
    // полоса — по размаху: шире, чем у S1.tau
    const bars = tornadoBars(rep);
    const w = (id: string): number => parseFloat(bars.find((x) => x.paramId === id)!.widthPct);
    expect(w('S2.servers')).toBeGreaterThan(w('S1.tau'));
  });

  it('полосы по вилкам убывают вместе с рангом (по размаху, не по |E|)', () => {
    const rep = runTornado(net({ 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 }, 'S1.serviceMean': { tag: 'measured', lo: 0.45, hi: 0.55 } }), cfg);
    const w = tornadoBars(rep).filter((b) => b.value !== '—').map((b) => parseFloat(b.widthPct));
    for (let i = 1; i < w.length; i++) expect(w[i]!).toBeLessThanOrEqual(w[i - 1]!);
  });

  it('rangeArms: целое число — край округлён, не уходит за вилку', () => {
    expect(rangeArms(3, { lo: 2.6, hi: 3.4 }, true)).toEqual({ down: 0, up: 0, note: expect.stringMatching(/округления совпала/) });
    expect(rangeArms(3, { lo: 1.6, hi: 4.4 }, true)).toEqual({ down: 2 / 3 - 1, up: 4 / 3 - 1 });
    expect(rangeArms(0.6, { lo: 0.3, hi: 1.2 }, false)).toEqual({ down: 0.3 / 0.6 - 1, up: 1.2 / 0.6 - 1 });
  });

  it('rangeArms: база вне вилки или мин = макс — одно плечо до дальнего края, с оговоркой', () => {
    const above = rangeArms(0.6, { lo: 0.8, hi: 1.0 }, false);
    expect(above.down).toBe(0);
    expect(above.up).toBeCloseTo(1.0 / 0.6 - 1, 12);
    expect(above.note).toMatch(/ниже вилки/);
    const below = rangeArms(1.5, { lo: 0.8, hi: 1.0 }, false);
    expect(below.up).toBe(0);
    expect(below.down).toBeCloseTo(0.8 / 1.5 - 1, 12);
    expect(below.note).toMatch(/выше вилки/);
    const point = rangeArms(0.6, { lo: 0.7, hi: 0.7 }, false);
    expect(point.down).toBe(0);
    expect(point.up).toBeCloseTo(0.7 / 0.6 - 1, 12);
    // край вилки = база — оговорки нет (обычная вилка «от базы вверх»)
    expect(rangeArms(1, { lo: 1, hi: 3 }, true)).toEqual({ down: 0, up: 2 });
  });

  it('база вне вилки: плечо вниз не идёт вверх, в строке оговорка', () => {
    const rep = runTornado(net({ 'S2.serviceMean': { tag: 'interview', lo: 0.8, hi: 1.0 } }), cfg);
    const e = rep.entries.find((x) => x.param.id === 'S2.tau')!;
    expect(Number.isNaN(e.relDown)).toBe(true);
    expect(e.relUp).toBeCloseTo(1.0 / 0.6 - 1, 12);
    expect(Number.isFinite(e.elasticity)).toBe(true);
    expect(tornadoRowText(e)).toMatch(/⚠ база 0[.,]60 ниже вилки/);
  });
});
