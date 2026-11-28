/**
 * A person's own variability (`skillCv`) and "longest idle" dispatch (`dispatch idle`) in the
 * interface layer — file round trip, wiring into the engine, refusals before the run, old networks bit-for-bit.
 */
import { describe, it, expect } from 'vitest';
import { validateSandbox, toNetworkCfg, exportSandbox, importSandbox, type SandboxNet } from './sandbox.js';
import { simulate } from '@ops/core';

function net(extra: Partial<NonNullable<SandboxNet['resources']>[number]> = {}, st: Partial<SandboxNet['stations'][number]> = {}): SandboxNet {
  return {
    source: { lambda: 0.8, cv: 1, route: 'L' },
    stations: [{ id: 'L', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', shape: 'gamma', out: [{ to: 'SINK', prob: 1 }], ...st }],
    resources: [{ id: 'A', skills: { L: 1 } }, { id: 'B', skills: { L: 0.5 }, ...extra }],
  };
}
const errors = (n: SandboxNet) => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);

describe('U2-П2: свой разброс человека в модели', () => {
  it('в движок: форма шага, среднее ÷ скорость, cv человека; у остальных поля нет', () => {
    const cfg = toNetworkCfg(net({ skillCv: { L: 0.3 } }));
    expect(cfg.resources![1]!.serviceAt).toEqual({ L: { kind: 'gamma', mean: 2, cv: 0.3 } });
    expect('serviceAt' in cfg.resources![0]!).toBe(false);
  });

  it('без поля — конфиг движка и прогон те же до бита (ключа serviceAt нет)', () => {
    const cfg = toNetworkCfg(net());
    expect(cfg.resources!.some((r) => 'serviceAt' in r)).toBe(false);
    const a = simulate(toNetworkCfg(net()), { seed: 7, warmup: 50, horizon: 3000 });
    const b = simulate(toNetworkCfg(net({ skillCv: {} })), { seed: 7, warmup: 50, horizon: 3000 });
    expect(b.leadTimes).toEqual(a.leadTimes);
  });

  it('cv человека, равный cv шага, — те же числа распределения, но свой поток ГСЧ (прогон другой, среднее то же в пределах шума)', () => {
    const base = simulate(toNetworkCfg(net()), { seed: 7, warmup: 500, horizon: 60000 });
    const own = simulate(toNetworkCfg(net({ skillCv: { L: 1 } })), { seed: 7, warmup: 500, horizon: 60000 });
    const busy = (r: typeof base) => r.resources!.find((x) => x.id === 'B')!.utilization;
    expect(Math.abs(busy(own) - busy(base))).toBeLessThan(0.03);
  });

  it('круг через файл сохраняет skillCv и dispatch idle', () => {
    const n = net({ skillCv: { L: 0.4 } }, { dispatch: { mode: 'idle' } });
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.resources![1]!.skillCv).toEqual({ L: 0.4 });
    expect(back.stations[0]!.dispatch).toEqual({ mode: 'idle' });
  });

  it('битый skillCv в файле — громкий отказ импорта', () => {
    const t = JSON.parse(exportSandbox(net())) as { net: SandboxNet };
    (t.net.resources![1] as unknown as Record<string, unknown>)['skillCv'] = { L: 'много' };
    expect(() => importSandbox(JSON.stringify(t))).toThrow(/skillCv — объект «шаг → cv/);
  });

  it('отказы до прогона: шаг без навыка, cv < 0, форма по квантилям, время типов заявок', () => {
    // without the skill (step deleted / skill removed) it is a dead field, not a refusal; it does not reach the engine
    expect(errors(net({ skillCv: { X: 0.3 } }))).toEqual([]);
    expect(toNetworkCfg(net({ skillCv: { X: 0.3 } })).resources!.some((r) => r.serviceAt !== undefined)).toBe(false);
    expect(errors(net({ skillCv: { L: -1 } })).join('\n')).toMatch(/нужно cv ≥ 0/);
    expect(errors(net({ concurrency: 2 }, { dispatch: { mode: 'idle' } })).join('\n')).toMatch(/нескольких делах в руках/); // the refusal happens already in the sandbox
    expect(errors(net({ skillCv: { L: 0.3 } }, { shape: 'quantiles', serviceQuantiles: [[0, 0.5], [0.5, 1], [1, 2]] })).join('\n')).toMatch(/по квантилям журнала/);
    const cls = net({ skillCv: { L: 0.3 } });
    cls.source.classes = [{ id: 'x', share: 1, priority: 1, serviceMean: 2 }];
    expect(errors(cls).join('\n')).toMatch(/своим временем типов заявок/);
    expect(errors(net({ skillCv: { L: 0.3 } }))).toEqual([]);
  });

  it('dispatch idle проходит проверку и в движок едет как есть', () => {
    const n = net({}, { dispatch: { mode: 'idle' } });
    expect(errors(n)).toEqual([]);
    expect((toNetworkCfg(n).nodes.find((x) => x.id === 'L') as { dispatch?: unknown }).dispatch).toEqual({ mode: 'idle' });
  });
});
