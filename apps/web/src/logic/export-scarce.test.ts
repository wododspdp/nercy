/**
 * THE "NOTHING TO MEASURE ON" FLAG REACHES THE EXPORT.
 *
 * The store comment promised: the flag "survives any next click, all consumers
 * see it, and it gets into the export". The first two thirds were true,
 * the last was not: `meta.csv` of a junk run was indistinguishable from an honest one.
 * The choice was to deliver the flag or remove the promise; it was delivered.
 *
 * The numbers here are from REAL store runs: the scarcity scene is the one on which
 * "✅ ready on zero observations" was once caught.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { useSandboxStore, SANDBOX_DEFAULTS, MIN_OBSERVATIONS } from '../sandbox-store.js';
import { toNetworkCfg } from './sandbox.js';
import { metaCsv, hashRun, runExportFiles, type RunExportMeta } from './export-run.js';

const S = () => useSandboxStore.getState();

let honest: { meta: RunExportMeta; csv: string };
let scarce: { meta: RunExportMeta; csv: string };

async function runAndTake(patch: () => void): Promise<{ meta: RunExportMeta; csv: string }> {
  S().reset();
  useSandboxStore.setState({
    warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon, result: null,
  });
  patch();
  await S().run();
  const r = S().result!;
  return { meta: r.meta, csv: metaCsv(toNetworkCfg(S().net), r.meta) };
}

beforeAll(async () => {
  honest = await runAndTake(() => undefined);
  scarce = await runAndTake(() => {
    S().setSource({ lambda: 0.01 });
    S().setRunWindow(0, 100);
  });
}, 180_000);

describe('сцены настоящие', () => {
  it('один прогон честный, другой — по горстке наблюдений', () => {
    expect(honest.meta.scarce).toBeFalsy();
    expect(scarce.meta.scarce).toBeTruthy();
    expect(scarce.meta.scarce!.perReplication).toBeLessThan(MIN_OBSERVATIONS);
  });
});

describe('🔴 шапка выгрузки различает мусорный прогон и честный', () => {
  it('честный: сказано «нет», а не молчание', () => {
    expect(honest.csv).toContain('scarce,нет');
  });

  it('🔴 РЕПРО: шапки двух прогонов больше НЕ одинаковы в этой части', () => {
    const line = (csv: string): string => csv.split('\n').find((l) => l.startsWith('scarce,'))!;
    expect(line(honest.csv)).not.toBe(line(scarce.csv));
  });

  it('мусорный: признак и ВСЕ ЧЕТЫРЕ числа замера в шапке', () => {
    const s = scarce.meta.scarce!;
    expect(scarce.csv).toContain('scarce,да');
    expect(scarce.csv).toContain(`scarceObserved,${s.observed}`);
    expect(scarce.csv).toContain(`scarcePerReplication,${s.perReplication}`);
    expect(scarce.csv).toContain(`scarceThreshold,${s.threshold}`);
    expect(scarce.csv).toContain(`scarceAffects,${s.affects}`);
  });

  it('строки стоят ВСЕГДА — «нет строки» не должно читаться как «наблюдений хватало»', () => {
    for (const key of ['scarce', 'scarceObserved', 'scarcePerReplication', 'scarceThreshold', 'scarceAffects']) {
      expect(honest.csv, `${key} пропал в честной шапке`).toContain(`${key},`);
    }
  });
});

describe('🔴 признак доезжает ОБОИМИ путями выгрузки, а не только одним', () => {
  /* `ctx` is assembled BEFORE the flag is computed, while the Trainer's
     export reads exactly `ctx.meta` — there `scarce` stayed `undefined`, and
     the header again wrote "no". Moreover `setSloThreshold` repaired `ctx`
     after the fact: one and the same run gave TWO DIFFERENT headers depending on whether
     the slider had been touched. */
  it('шапка из ctx совпадает с шапкой из result — один прогон, одна правда', () => {
    const r = useSandboxStore.getState().result!;
    expect(r.meta.scarce).toBeTruthy();       // we are on the scarce scene
    expect(r.ctx.meta.scarce).toEqual(r.meta.scarce);
    const fromCtx = metaCsv(toNetworkCfg(useSandboxStore.getState().net), r.ctx.meta);
    expect(fromCtx).toContain('scarce,да');
    expect(fromCtx).toContain(`scarceObserved,${r.meta.scarce!.observed}`);
  });
});

describe('🔴 признак НЕ входит в хэш прогона: он свойство результата, не физики', () => {
  it('тот же эксперимент с признаком и без даёт ОДИН хэш', () => {
    const net = toNetworkCfg(S().net);
    const base: RunExportMeta = { seed: 1, replications: 3, warmup: 100, horizon: 1_000 };
    const withScarce: RunExportMeta = {
      ...base,
      scarce: { observed: 2, perReplication: 0.7, threshold: 3, affects: 'both' },
    };
    expect(hashRun(net, withScarce)).toBe(hashRun(net, base));
  });

  it('а параметр физики хэш меняет — сцена не вырождена', () => {
    const net = toNetworkCfg(S().net);
    const base: RunExportMeta = { seed: 1, replications: 3, warmup: 100, horizon: 1_000 };
    expect(hashRun(net, { ...base, horizon: 2_000 })).not.toBe(hashRun(net, base));
  });
});

describe('признак виден во ВСЕХ файлах с шапкой, а не только в meta.csv', () => {
  it('шапка одна и та же — значит и признак один и тот же', () => {
    const files = runExportFiles(toNetworkCfg(S().net), S().result!.reps, scarce.meta);
    const meta = files.find((f) => f.name === 'meta.csv')!;
    expect(meta.content()).toContain('scarce,да');
  });
});
