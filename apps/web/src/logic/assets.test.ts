/**
 * П2 шаг 2.5 — совместные ресурсы в песочнице: поле `assets` у сети и `needs` у шага по всем слоям
 * (тип → копия → проверка → движок → файл → пакет). Физику стерегут замки ядра (`packages/core/src/assets.test.ts`).
 *
 * Известные ответы (принцип 4):
 *   • без поля / пустой набор — прогон бит-в-бит как прежде;
 *   • 2 врача + 1 кабинет — M/M/1 по кабинету: Wq = ρ/(μ−λ) (±6%).
 */
import { describe, it, expect } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { simulate } from '@ops/core';
import { toNetworkCfg, validateSandbox, exportSandbox, importSandbox, addStation, estimateEventCount, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { checkPackageShape } from '../contract/validate.js';
import { migrate } from '../contract/migrate.js';

const clinic = (over: Partial<SandboxNet> = {}, needs: string[] | null = ['room']): SandboxNet => ({
  source: { lambda: 0.7, cv: 1, shape: 'gamma' },
  stations: [{
    id: 'S', serviceMean: 1, serviceCv: 1, shape: 'gamma', servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }],
    ...(needs !== null ? { needs } : {}),
  }],
  assets: [{ id: 'room', capacity: 1 }],
  ...over,
});
const RUN = { seed: 7, warmup: 2_000, horizon: 202_000 };
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);

describe('П2.5 песочница: совместные ресурсы', () => {
  it('без поля и с пустым набором — движок получает ту же сеть, прогон бит-в-бит', () => {
    const plain: SandboxNet = { source: { lambda: 0.7, cv: 1 }, stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const empty: SandboxNet = { ...plain, stations: [{ ...plain.stations[0]!, needs: [] }] };
    expect(toNetworkCfg(empty)).toEqual(toNetworkCfg(plain));
    expect(isDeepStrictEqual(simulate(toNetworkCfg(empty), RUN), simulate(toNetworkCfg(plain), RUN))).toBe(true);
  });

  it('2 врача + 1 кабинет — M/M/1 по кабинету (Wq ≈ 2,33 ±6%)', () => {
    const cfg = toNetworkCfg(clinic());
    expect(cfg.assets).toEqual([{ id: 'room', capacity: 1 }]);
    expect(cfg.nodes.find((n) => n.id === 'S')).toMatchObject({ needs: ['room'] });
    const r = simulate(cfg, RUN);
    const wq = r.stations[0]!.Wq;
    expect(wq / (0.7 / 0.3), `Wq ${wq.toFixed(3)}`).toBeGreaterThan(0.94);
    expect(wq / (0.7 / 0.3)).toBeLessThan(1.06);
    expect(r.assets![0]!.usedMax).toBe(1);
  });

  it('проверка: несуществующий ресурс, ёмкость, неиспользуемый ресурс — ошибки; верная сеть — без ошибок', () => {
    expect(errors(clinic())).toEqual([]);
    expect(errors(clinic({}, ['nope'])).join()).toMatch(/несуществующий ресурс/);
    expect(errors(clinic({ assets: [{ id: 'room', capacity: 0 }] })).join()).toMatch(/ёмкость/);
    expect(errors(clinic({}, null)).join()).toMatch(/ни одна станция/);
  });

  it('правка конструктора не теряет ресурсы (копия сети)', () => {
    const n0 = clinic();
    const n = addStation(n0, 'S');
    expect(n.assets).toEqual([{ id: 'room', capacity: 1 }]);
    expect(n.stations[0]!.needs).toEqual(['room']);
    // копия глубокая: правка новой сети не трогает старую (иначе ↶ отмена возвращала бы уже изменённое)
    n.stations[0]!.needs!.push('x');
    n.assets![0]!.capacity = 9;
    expect(n0.stations[0]!.needs).toEqual(['room']);
    expect(n0.assets![0]!.capacity).toBe(1);
  });

  it('файл и пакет: поля переживают круг и проходят схему контракта', () => {
    const n = clinic({ assets: [{ id: 'room', capacity: 2, schedule: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 2 }] } }] });
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.assets).toEqual(n.assets);
    expect(back.stations[0]!.needs).toEqual(['room']);
    const pkg = migrate(JSON.parse(exportSandbox(n)), { packageId: 'assets', createdAt: '2026-11-22T00:00:00Z' });
    expect(checkPackageShape(pkg).ok).toBe(true);
    const broken = structuredClone(pkg) as unknown as { model: { assets: Array<Record<string, unknown>> } };
    broken.model.assets[0]!['color'] = 'red';
    expect(checkPackageShape(broken).ok).toBe(false);
    expect(() => importSandbox(JSON.stringify({ ...JSON.parse(exportSandbox(n)), net: { ...JSON.parse(exportSandbox(n)).net, assets: 'room' } }))).toThrow(/assets/);
  });

  it('П2.6: поломки и окна обслуживания — круг через файл, схема, проверка, бюджет событий', () => {
    const n = clinic({
      assets: [{
        id: 'room', capacity: 1,
        failure: { up: { kind: 'exponential', mean: 9 }, down: { kind: 'lognormal', mean: 1, cv: 0.5 } },
        maintenance: { period: 24, windows: [[22, 2]] },
      }],
    });
    expect(errors(n)).toEqual([]);
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.assets).toEqual(n.assets);
    expect(toNetworkCfg(n).assets).toEqual(n.assets);
    const pkg = migrate(JSON.parse(exportSandbox(n)), { packageId: 'fail', createdAt: '2026-11-22T00:00:00Z' });
    expect(checkPackageShape(pkg).ok).toBe(true);
    const broken = structuredClone(pkg) as unknown as { model: { assets: Array<{ failure: Record<string, unknown> }> } };
    broken.model.assets[0]!.failure['mtbf'] = 9;
    expect(checkPackageShape(broken).ok).toBe(false);
    expect(errors(clinic({ assets: [{ id: 'room', capacity: 1, failure: { up: { kind: 'exponential', mean: 0 }, down: { kind: 'exponential', mean: 1 } } }] })).join()).toMatch(/поломки/);
    // поломки и окна — события сверх потока: бюджет растёт (гейт против фриза вкладки не занижен)
    const plain = clinic();
    expect(estimateEventCount(n, 10_000, 2)).toBeGreaterThan(estimateEventCount(plain, 10_000, 2) + 2 * (10_000 / 10) * 3 - 1);
  });
});
