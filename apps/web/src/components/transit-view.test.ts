/**
 * THE ROAD ON SCREEN AND IN THE EXPORT.
 *
 * "In transit on average N" must be shown SEPARATELY from queues, and it must be said
 * aloud that the breakdowns by class and performer do not apply to a road. The lock
 * renders the panel itself (`renderToStaticMarkup`, the `node` environment) — by the
 * rule: a screen defect is locked on the screen, not a layer below it.
 *
 * The numbers are taken from a REAL store run, not from literals.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSandboxStore, SANDBOX_DEFAULTS, type SandboxRunResult } from '../sandbox-store.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { transitsCsv, runExportFiles } from '../logic/export-run.js';
import { ResultsView } from './SandboxPanel.js';
import { visibleText } from './Why.js';

const S = () => useSandboxStore.getState();

/** A station followed by a delivery leg. */
const roadNet: SandboxNet = {
  source: { lambda: 0.8, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'ROAD', prob: 1 }] }],
  transits: [{ id: 'ROAD', label: 'плечо доставки', meanTime: 5, cv: 0.5, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};

let withRoad: SandboxRunResult;
let plain: SandboxRunResult;

beforeAll(async () => {
  S().reset();
  useSandboxStore.setState({
    warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon, result: null, net: roadNet,
  });
  await S().run();
  withRoad = S().result!;

  S().reset();
  useSandboxStore.setState({ result: null });
  await S().run();
  plain = S().result!;
}, 180_000);

const render = (r: SandboxRunResult): string =>
  renderToStaticMarkup(createElement(ResultsView, { result: r, origin: null }));

describe('сцена настоящая', () => {
  it('прогон с дорогой дал метрики дороги, прогон без — нет', () => {
    expect(withRoad.perTransit).toHaveLength(1);
    expect(withRoad.perTransit[0]!.id).toBe('ROAD');
    expect(plain.perTransit).toHaveLength(0);
  });

  it('в пути ≈ λ·E[S] = 4 — движок и экран говорят об одном', () => {
    const t = withRoad.perTransit[0]!;
    expect(t.inTransitMean).toBeGreaterThan(3.6);
    expect(t.inTransitMean).toBeLessThan(4.4);
  });
});

describe('🔴 Ф53: дорога показана ОТДЕЛЬНО от очередей', () => {
  it('блок «в пути» есть, и в нём число ИЗ РЕЗУЛЬТАТА', () => {
    const html = render(withRoad);
    const t = withRoad.perTransit[0]!;
    expect(html).toContain('В пути (узлы-задержки)');
    expect(html).toContain(t.inTransitMean.toFixed(2));
    expect(html).toContain('плечо доставки'); // the node label gets through
  });

  it('🔴 дороги НЕТ в таблице станций — у неё нет ни ρ, ни Lq', () => {
    // a row of the queue table starts with the node id in a cell
    expect(render(withRoad)).not.toMatch(/<tr><td>ROAD<\/td>/);
    expect(withRoad.perStation.map((s) => s.id)).toEqual(['S1']);
  });

  it('🔴 сказано ВСЛУХ, что разрезы к дороге не применяются', () => {
    const seen = visibleText(render(withRoad));
    expect(seen).toContain('по классу заявки и по исполнителю');
    expect(seen).toContain('НЕ применяются');
  });

  it('названо, почему очереди там нет — а не просто опущено', () => {
    const seen = visibleText(render(withRoad));
    expect(seen).toContain('приборов бесконечно много');
    expect(seen).toContain('M/G/∞');
  });

  it('«ждут разгрузки» названо отдельно от «в пути»', () => {
    expect(visibleText(render(withRoad))).toContain('ждут разгрузки');
  });

  it('сеть без дороги блока не получает вовсе', () => {
    expect(render(plain)).not.toContain('В пути (узлы-задержки)');
  });
});

describe('🔴 Ф53: дорога довезена до выгрузки', () => {
  it('отдельный файл transits.csv появляется только при дороге', () => {
    const withF = runExportFiles(toNetworkCfg(roadNet), withRoad.reps, withRoad.meta);
    expect(withF.map((f) => f.name)).toContain('transits.csv');
    const noF = runExportFiles(toNetworkCfg(S().net), plain.reps, plain.meta);
    expect(noF.map((f) => f.name)).not.toContain('transits.csv');
  });

  it('в файле — те же числа, что на экране, по каждой репликации', () => {
    const csv = transitsCsv(withRoad.reps)!;
    expect(csv).toContain('inTransitMean');
    expect(csv).toContain('blockedMean');
    // data rows exactly by the number of replications (one road)
    const lines = csv.trimEnd().split('\n').length - 1;
    expect(lines).toBe(withRoad.replications);
    // and the first replication prints its own, not the mean over all
    expect(csv).toContain(String(withRoad.reps[0]!.transits![0]!.inTransitMean));
  });

  it('без дороги файла нет — а не пустой файл с шапкой', () => {
    expect(transitsCsv(plain.reps)).toBeNull();
  });
});
