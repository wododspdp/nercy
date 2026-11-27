/**
 * Ф35 — ЗАМОК кросс-валидации: расхождение с независимым эталоном ловится
 * обычным прогоном тестов, без Python в контуре.
 *
 * Полная сверка живёт в `tools/crossval` (SimPy 4.1.2, R=200, TOST). Она
 * тяжёлая и требует venv, поэтому её результат зафиксирован якорями в
 * `crossval-anchors.json`, а здесь проверяется, что движок не уехал от них.
 *
 * Что этот замок ловит и чего НЕ ловит — важно понимать честно:
 *  • ЛОВИТ: регресс движка относительно поведения, подтверждённого независимой
 *    реализацией на момент снятия якорей.
 *  • НЕ ЛОВИТ: общую ошибку модели (обе реализации могут ошибаться одинаково,
 *    если неверна сама постановка) — model risk кросс-валидацией не снимается.
 *
 * Репликаций здесь меньше, чем при снятии якорей (R=200), поэтому допуск взят
 * по правилу Приложения E — `max(10%, 2·SD)`, где SD — разброс МЕЖДУ
 * репликациями из якоря. Ужимать допуск под меньшее число прогонов было бы
 * ровно тем дефектом, за который в этом проекте браковались тесты.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { simulate, type NetworkCfg } from './sim.js';

interface AnchorMetric {
  mean: number;
  sd: number;
  ci95HalfWidth: number;
  tol: number;
  closedForm?: number;
}

interface AnchorScenario {
  id: string;
  group: string;
  title: string;
  warmup: number;
  horizon: number;
  net: NetworkCfg;
  metrics: Record<string, AnchorMetric>;
}

interface AnchorFile {
  referenceEngine: string;
  referenceSeed: number;
  R: number;
  scenarios: AnchorScenario[];
}

const HERE = dirname(fileURLToPath(import.meta.url));
const ANCHORS_PATH = resolve(HERE, '../../../tools/crossval/crossval-anchors.json');

const anchors = JSON.parse(readFileSync(ANCHORS_PATH, 'utf-8')) as AnchorFile;

/** Репликаций в замке: меньше, чем при снятии якорей, — допуск это учитывает. */
const R = 30;
const SEED_BASE = 987_654_321;

/**
 * Достаёт метрику по ключу якоря: `A.Wq` — станционная, `throughput` — системная.
 * Возвращает `undefined`, если ключа нет, — вызывающий обязан считать это
 * провалом, а не поводом тихо пропустить проверку.
 */
function pick(res: ReturnType<typeof simulate>, key: string): number | undefined {
  // производные метрики — считаются ровно так же, как в харнессе
  // (`tools/crossval/run_ts.ts`), иначе замок сверял бы не то, что якорь
  if (key === 'lossFraction') return res.arrivals > 0 ? res.dropped / res.arrivals : 0;

  const dot = key.indexOf('.');
  if (dot < 0) {
    const v = (res as unknown as Record<string, unknown>)[key];
    return typeof v === 'number' ? v : undefined;
  }
  const node = key.slice(0, dot);
  const metric = key.slice(dot + 1);
  const st = res.stations.find((s) => s.id === node);
  if (st !== undefined) {
    const v = (st as unknown as Record<string, unknown>)[metric];
    return typeof v === 'number' ? v : undefined;
  }
  // Ф27: метрики барьера (`J.assemblyMean`, `J.branchSojournMean[0]`, …)
  const j = res.joins?.find((x) => x.id === node);
  if (j !== undefined) {
    const m = /^branchSojournMean\[(\d+)\]$/.exec(metric);
    if (m) return j.branchSojournMean[Number(m[1])];
    const v = (j as unknown as Record<string, unknown>)[metric];
    return typeof v === 'number' ? v : undefined;
  }
  return undefined;
}

function meanOf(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

describe('Ф35 замок: движок не уехал от независимого эталона (SimPy)', () => {
  it('файл якорей на месте и не пуст', () => {
    expect(anchors.scenarios.length).toBeGreaterThan(0);
    expect(anchors.referenceEngine).toContain('simpy');
    expect(anchors.R).toBeGreaterThanOrEqual(100);
  });

  for (const sc of anchors.scenarios) {
    describe(`${sc.id} — ${sc.title}`, () => {
      const runs = Array.from({ length: R }, (_, i) =>
        simulate(sc.net, { seed: SEED_BASE + i * 7919, warmup: sc.warmup, horizon: sc.horizon }));

      for (const [key, a] of Object.entries(sc.metrics)) {
        it(`${key}: якорь ${a.mean.toFixed(4)} ± ${a.tol.toFixed(4)}`, () => {
          const vals = runs.map((r) => pick(r, key)).filter((v): v is number => v !== undefined);
          // метрика, которой в результате нет, — это не «прошло», а провал:
          // молчаливый пропуск превратил бы замок в декорацию
          expect(vals.length, `метрика ${key} не найдена в результате прогона`).toBe(R);
          const got = meanOf(vals);
          const diff = Math.abs(got - a.mean);
          expect(
            diff,
            `${key}: движок ${got.toFixed(4)}, якорь ${a.mean.toFixed(4)}, `
            + `расхождение ${diff.toFixed(4)} > допуска ${a.tol.toFixed(4)}`,
          ).toBeLessThanOrEqual(a.tol);
        });
      }
    });
  }
});
