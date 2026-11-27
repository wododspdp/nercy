/**
 * Patience shape (lognormal / gamma / Weibull) for a step and for the source. Known answers:
 *   • without the field — exponential, bit-for-bit as before (same engine config);
 *   • the shape reaches the engine as a distribution with the same mean and cv;
 *   • a "threshold" shape (Weibull cv 0.3) at short waits loses FAR fewer customers than an exponential of the same mean —
 *     the exponential has many very impatient ones (density is highest at zero), a Weibull with k > 1 has almost none;
 *   • the Erlang A reference refuses (it is derived for the exponential); shape validation; file and package survive a round trip.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type StationCfg } from '@ops/core';
import { toNetworkCfg, validateSandbox, exportSandbox, importSandbox, patienceReference, SANDBOX_SINK, type SandboxNet, type SandboxStation } from './sandbox.js';
import { checkPackageShape } from '../contract/validate.js';
import { migrate } from '../contract/migrate.js';

const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);
const one = (st: Partial<SandboxStation> = {}): SandboxNet => ({
  source: { lambda: 9, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 10, patienceMean: 2, out: [{ to: SANDBOX_SINK, prob: 1 }], ...st }],
});
const cfgOf = (n: SandboxNet) => toNetworkCfg(n).nodes.find((x) => x.id === 'S') as StationCfg;

describe('U3-П13 (Б-867): форма терпения', () => {
  it('без формы — экспонента (прежний конфиг); с формой — распределение с тем же средним и cv', () => {
    expect(cfgOf(one()).patience).toEqual({ kind: 'exponential', mean: 2 });
    expect(cfgOf(one({ patienceShape: 'weibull', patienceCv: 0.3 })).patience).toEqual({ kind: 'weibull', mean: 2, cv: 0.3 });
    expect(cfgOf(one({ patienceShape: 'lognormal', patienceCv: 1.5 })).patience).toEqual({ kind: 'lognormal', mean: 2, cv: 1.5 });
    const src: SandboxNet = { ...one(), source: { lambda: 9, cv: 1, patienceMean: 3, patienceShape: 'gamma', patienceCv: 0.5 }, stations: [{ ...one().stations[0]!, patienceMean: undefined } as SandboxStation] };
    delete src.stations[0]!.patienceMean;
    const s0 = toNetworkCfg(src).nodes.find((x) => x.kind === 'source') as { patience?: unknown };
    expect(s0.patience).toEqual({ kind: 'gamma', mean: 3, cv: 0.5 });
  });

  it('порог (Вейбулл cv 0,3) теряет клиентов в разы меньше экспоненты того же среднего (ожидания короткие)', () => {
    const run = (n: SandboxNet) => simulate(toNetworkCfg(n), { seed: 2, warmup: 100, horizon: 20_100 });
    const ex = run(one());
    const wb = run(one({ patienceShape: 'weibull', patienceCv: 0.3 }));
    const ab = (r: ReturnType<typeof run>) => r.stations.find((s) => s.id === 'S')!.abandoned!;
    expect(ab(ex)).toBeGreaterThan(50);
    // seed 2: 3214 against 11114 (≈ 0.29) — the queue under Weibull is longer (fewer leave), hence not "several-fold by P(T < w)"
    expect(ab(wb)).toBeLessThan(ab(ex) * 0.4);
  }, 60_000);

  it('Erlang A — отказ при форме (для экспоненты — как было)', () => {
    expect(patienceReference(one())!.applicable).toBe(true);
    const c = patienceReference(one({ patienceShape: 'weibull', patienceCv: 0.3 }))!;
    expect(c.applicable).toBe(false);
    expect(c.reason).toMatch(/выведен для ЭКСПОНЕНЦИАЛЬНОГО терпения/);
  });

  it('проверка: форма без cv, cv ≤ 0, неизвестная форма, форма без среднего; у источника — тоже', () => {
    expect(errors(one({ patienceShape: 'weibull' })).join('\n')).toMatch(/парой patienceShape \+ patienceCv/);
    expect(errors(one({ patienceShape: 'gamma', patienceCv: 0 })).join('\n')).toMatch(/patienceCv — число > 0/);
    expect(errors(one({ patienceShape: 'beta' as never, patienceCv: 1 })).join('\n')).toMatch(/форма «beta»/);
    expect(errors(one({ patienceMean: 0, patienceShape: 'gamma', patienceCv: 1 })).join('\n')).toMatch(/без patienceMean > 0 не действует/);
    expect(errors({ ...one(), source: { lambda: 9, cv: 1, patienceMean: 3, patienceCv: 0.5 } }).join('\n')).toMatch(/терпение клиента: форма терпения задаётся парой/);
    expect(errors(one({ patienceShape: 'weibull', patienceCv: 0.3 }))).toEqual([]);
  });

  it('файл и пакет: форма переживает круг; схема пакета её принимает, мусор — нет', () => {
    const n: SandboxNet = { ...one({ patienceShape: 'lognormal', patienceCv: 1.2 }), source: { lambda: 9, cv: 1, patienceMean: 5, patienceShape: 'weibull', patienceCv: 0.4 } };
    const back = importSandbox(exportSandbox(n)).net;
    expect([back.stations[0]!.patienceShape, back.stations[0]!.patienceCv]).toEqual(['lognormal', 1.2]);
    expect([back.source.patienceShape, back.source.patienceCv]).toEqual(['weibull', 0.4]);
    const pkg = migrate(JSON.parse(exportSandbox(n)), { packageId: 'u3p13', createdAt: '2026-11-27T00:00:00Z' });
    expect(checkPackageShape(pkg).ok).toBe(true);
    const bad = structuredClone(pkg) as unknown as { model: { stations: Array<Record<string, unknown>> } };
    bad.model.stations[0]!['patienceShape'] = 'exp';
    expect(checkPackageShape(bad).ok).toBe(false);
  });
});
