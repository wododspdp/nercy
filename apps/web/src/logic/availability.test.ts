/**
 * У6 (приложение): вероятность «на месте» и «по звонку» у человека — импорт/экспорт без
 * потерь, громкие отказы, проверка до прогона, перевод в движок, вызовы в результате прогона.
 */
import { describe, it, expect } from 'vitest';
import { toNetworkCfg, exportSandbox, importSandbox, validateSandbox, shiftShare, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { opsRunScene } from '../cli/ops-run.js';

const STAFF = { period: 24, steps: [
  { until: 8, servers: 1, presence: 0.8 },
  { until: 24, servers: 0, onCall: { kind: 'lognormal' as const, mean: 0.5, cv: 0.3 } },
] };
const net = (extra: Record<string, unknown> = {}): SandboxNet => ({
  source: { lambda: 0.3, cv: 1 },
  stations: [{ id: 'S', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  // глубокая копия: правка ступени в одном тесте не должна протекать в следующий
  resources: [{ id: 'R1', skills: { S: 1 }, staffing: structuredClone(STAFF), ...extra }],
});
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);

describe('У6 (приложение): доступность человека', () => {
  it('импорт/экспорт без потерь и перевод в движок как есть', () => {
    const back = importSandbox(exportSandbox(net())).net;
    expect(back.resources![0]!.staffing).toEqual(STAFF);
    const cfg = toNetworkCfg(back);
    expect(cfg.resources![0]!.staffing).toEqual(STAFF);
    expect(errors(back)).toEqual([]);
  });

  it('мусор в presence/onCall — громкий отказ импорта; у станции — отказ (а не молча выброшено)', () => {
    const j = JSON.parse(exportSandbox(net())) as { net: { resources: Array<{ staffing: { steps: Array<Record<string, unknown>> } }>; stations: Array<Record<string, unknown>> } };
    const bad1 = structuredClone(j); bad1.net.resources[0]!.staffing.steps[0]!['presence'] = 'часто';
    expect(() => importSandbox(JSON.stringify(bad1))).toThrow(/presence должен быть числом/);
    const bad2 = structuredClone(j); bad2.net.resources[0]!.staffing.steps[1]!['onCall'] = { kind: 'lognormal', mean: 0.5 };
    expect(() => importSandbox(JSON.stringify(bad2))).toThrow(/onCall — нужно/);
    const bad3 = structuredClone(j); bad3.net.stations[0]!['staffing'] = { period: 24, steps: [{ until: 24, servers: 1, presence: 0.5 }] };
    expect(() => importSandbox(JSON.stringify(bad3))).toThrow(/задаются человеку из пула/);
  });

  it('проверка до прогона: presence вне (0; 1], дежурство в смене, дежурство с многозадачностью', () => {
    const p0 = net(); p0.resources![0]!.staffing!.steps[0]!.presence = 0;
    expect(errors(p0).join(' | ')).toMatch(/вероятность «на месте» 0/);
    const callOnShift = net(); callOnShift.resources![0]!.staffing!.steps[0]!.onCall = { kind: 'deterministic', mean: 1 };
    expect(errors(callOnShift).join(' | ')).toMatch(/только вне смены/);
    expect(errors(net({ concurrency: 2 })).join(' | ')).toMatch(/«по звонку» вместе с несколькими делами/);
  });

  it('прогон: вызовы «по звонку» доходят до результата (среднее по репликациям)', async () => {
    const { code, doc } = await opsRunScene(exportSandbox(net()), 'u6.json', { net: 'u6.json', out: '-', full: false, replications: 3, seed: 7, warmup: 48, horizon: 24 * 60 });
    expect(code).toBe(0);
    const r = doc.result!.perResource!.find((x) => x.id === 'R1')!;
    expect(r.calls!).toBeGreaterThan(50);
    expect(r.callTime! / r.calls!).toBeGreaterThan(0.4);
    expect(r.callTime! / r.calls!).toBeLessThan(0.6);
  });
});

describe('У6: находки ревью (приложение)', () => {
  it('MED: доля смены для оценки мощности учитывает «на месте» и дежурство', () => {
    expect(shiftShare({ period: 24, steps: [{ until: 24, servers: 1, presence: 0.5 }] })).toBeCloseTo(0.5, 12);
    expect(shiftShare({ period: 24, steps: [{ until: 24, servers: 0, onCall: { kind: 'deterministic', mean: 1 } }] })).toBeCloseTo(1, 12);
    expect(shiftShare({ period: 24, steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0 }] })).toBeCloseTo(1 / 3, 12);
  });
});

describe('связность присутствия (приложение)', () => {
  it('едет в движок, импорт/экспорт без потерь; без вероятности «на месте» — ошибка до кнопки', () => {
    const n = net({ presenceBlock: 24 });
    expect(toNetworkCfg(n).resources![0]!.presenceBlock).toBe(24);
    expect(importSandbox(exportSandbox(n)).net.resources![0]!.presenceBlock).toBe(24);
    expect(errors(n)).toEqual([]);
    const bad = net({ presenceBlock: 24 });
    bad.resources![0]!.staffing = { period: 24, steps: [{ until: 24, servers: 1 }] };
    expect(errors(bad).join(' | ')).toMatch(/вероятности «на месте» в расписании нет/);
    expect(errors(net({ presenceBlock: -1 })).join(' | ')).toMatch(/длина блока > 0/);
  });
});
