/**
 * The ceiling of the observation series — loudly and BEFORE the start;
 * not a refusal but a series plan — cut breakdowns/points and name it.
 *
 * Measured: a network of 202 nodes / 100 pool people / 3 classes passed validateSandbox and failed
 * only after ▶ (a run error about the telemetry ceiling of 500000). The judge here is the core itself:
 * at the ceiling boundary the network check must say "will not start" exactly when
 * simulate throws — otherwise the check silently diverges from the engine again.
 */
import { describe, it, expect } from 'vitest';
import { simulate, SERIES_POINT_BUDGET } from '@ops/core';
import {
  SANDBOX_SINK, toNetworkCfg, validateSandbox, sandboxSeriesValues, sandboxTelemetryPlan, SANDBOX_TELEMETRY_POINTS,
  type SandboxNet, type TelemetryPlan,
} from './sandbox.js';

function chain(stations: number, classes: number, people: number): SandboxNet {
  const ids = Array.from({ length: stations }, (_, i) => `S${i + 1}`);
  return {
    source: {
      lambda: 0.2,
      cv: 1,
      ...(classes > 0 ? { classes: Array.from({ length: classes }, (_, i) => ({ id: `c${i + 1}`, share: 1, priority: i + 1 })) } : {}),
    },
    stations: ids.map((id, i) => ({
      id,
      serviceMean: 1,
      serviceCv: 1,
      servers: 1,
      ...(people > 0 ? { staffedBy: 'pool' as const } : {}),
      out: [{ to: i + 1 < ids.length ? ids[i + 1]! : SANDBOX_SINK, prob: 1 }],
    })),
    ...(people > 0 ? { resources: Array.from({ length: people }, (_, i) => ({ id: `R${i + 1}`, skills: Object.fromEntries(ids.map((s) => [s, 1])) })) } : {}),
  } as SandboxNet;
}

const ceilingError = (net: SandboxNet): boolean =>
  validateSandbox(net).some((i) => i.severity === 'error' && i.text.includes('ряд наблюдения'));
const ceilingWarn = (net: SandboxNet): string | undefined =>
  validateSandbox(net).find((i) => i.severity === 'warn' && i.text.includes('ряд наблюдения'))?.text;

/** Whether the core throws on telemetry — with the breakdowns from the plan (or full ones if plan is not passed). */
function coreRejects(net: SandboxNet, plan?: TelemetryPlan): boolean {
  const cfg = toNetworkCfg(net);
  const horizon = 10;
  const points = plan?.points ?? SANDBOX_TELEMETRY_POINTS;
  const byClass = plan ? plan.byClass : (net.source.classes?.length ?? 0) > 0;
  const byResource = plan ? plan.byResource : net.stations.some((s) => s.staffedBy === 'pool');
  try {
    simulate(cfg, {
      seed: 1, replication: 0, warmup: 0, horizon,
      telemetry: {
        bucket: horizon / points,
        ...(byClass ? { byClass: true as const } : {}),
        ...(byResource ? { byResource: true as const } : {}),
      },
    });
    return false;
  } catch (e) {
    return String(e).includes('telemetry');
  }
}

const planOf = (net: SandboxNet): TelemetryPlan => {
  const p = sandboxTelemetryPlan(net);
  if ('error' in p) throw new Error(p.error);
  return p;
};

describe('потолок ряда наблюдения — план ряда совпадает с ядром', () => {
  it('ровно на потолке — полный ряд; на одно значение больше — ядро отказало бы полному, план режет людей, и ядро принимает', () => {
    // 50 × (1 + 4·3 + 87) × 100 = 500 000 — at the ceiling; 88 people — 505 000
    const at = chain(50, 3, 87);
    const over = chain(50, 3, 88);
    expect(sandboxSeriesValues(at).values).toBe(SERIES_POINT_BUDGET);
    expect(planOf(at)).toMatchObject({ points: 100, byClass: true, byResource: true, cut: [] });
    expect(ceilingWarn(at)).toBeUndefined();
    expect(coreRejects(at)).toBe(false);
    expect(coreRejects(over)).toBe(true); // the core will not accept the full series
    expect(planOf(over)).toMatchObject({ points: 100, byClass: true, byResource: false });
    expect(coreRejects(over, planOf(over))).toBe(false);
    expect(ceilingError(over)).toBe(false);
    expect(ceilingWarn(over)).toContain('ряд по людям пула (88 чел.)');
  });

  it('люди без станции пула в ряд не идут: ресурсы есть, pool нет — people = 0 (ядро ряд по людям не пишет)', () => {
    const withPool = chain(4, 0, 5);
    const noPool = { ...withPool, stations: withPool.stations.map(({ staffedBy: _s, ...s }) => s) } as SandboxNet;
    expect(sandboxSeriesValues(withPool).people).toBe(5);
    expect(sandboxSeriesValues(noPool).people).toBe(0);
  });

  it('разрезы только когда есть на что резать; без разрезов — реже точки, но не реже 10', () => {
    const plain = chain(4999, 0, 0);
    expect(sandboxSeriesValues(plain).values).toBe(SANDBOX_TELEMETRY_POINTS * 4999);
    expect(planOf(plain)).toMatchObject({ points: 100, cut: [] });
    const just = chain(5001, 0, 0);
    expect(planOf(just)).toMatchObject({ points: 99, byClass: false, byResource: false });
    expect(coreRejects(just, planOf(just))).toBe(false);
    expect(ceilingWarn(just)).toContain('точек ряда 99 вместо 100');
    // even 10 points do not fit — a loud refusal
    const huge = sandboxTelemetryPlan({ ...chain(2, 0, 0), stations: Array.from({ length: 50_001 }, (_, i) => ({ id: `S${i + 1}`, serviceMean: 1, serviceCv: 1, servers: 1, out: [] })) });
    expect('error' in huge && huge.error).toMatch(/не запустится/);
  });

  it('сеть из замера 30.09 (202 узла, 100 людей, 3 класса) — запускается без разреза по людям, и это названо', () => {
    const net = chain(202, 3, 100);
    expect(ceilingError(net)).toBe(false);
    expect(planOf(net)).toMatchObject({ points: 100, byClass: true, byResource: false });
    const w = ceilingWarn(net)!;
    expect(w).toContain('ряд по людям пула (100 чел.)');
    expect(w).toContain('Итоговые метрики это не трогает');
    expect(coreRejects(net, planOf(net))).toBe(false);
  });
});

describe('Ф5а: ▶ стора на сети сверх полного ряда — запускается с урезанным рядом', () => {
  it('50 станций × 88 людей × 3 класса: прогон готов, без ошибки телеметрии', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const S = useSandboxStore.getState;
    S().reset();
    S().importJson(JSON.stringify({ net: chain(50, 3, 88), positions: {} }));
    S().setRunWindow(5, 60);
    useSandboxStore.setState({ replications: 1 });
    await S().run();
    expect(S().message).not.toMatch(/Ошибка прогона|telemetry/);
    expect(S().result).not.toBeNull();
    S().reset();
  }, 120_000);
});

describe('ревью 5а MED-2: ровно на потолке — ядро считает точки во float', () => {
  it('200 станций × 24 человека без классов: окна 0..57, 0..69, 10..67 — прогон стора не падает', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const S = useSandboxStore.getState;
    // 200 × (1 + 24) × 100 = 500 000 — exactly the ceiling
    const net = chain(200, 0, 24);
    expect(sandboxSeriesValues(net).values).toBe(SERIES_POINT_BUDGET);
    for (const [w, h] of [[0, 57], [0, 69], [10, 67]] as const) {
      S().reset();
      S().importJson(JSON.stringify({ net, positions: {} }));
      useSandboxStore.setState({ warmup: w, horizon: h, replications: 1 });
      await S().run();
      expect(S().message, `окно ${w}..${h}`).not.toMatch(/Ошибка прогона|telemetry|потолок/);
      expect(S().result, `окно ${w}..${h}`).not.toBeNull();
    }
    S().reset();
  }, 120_000);
});
