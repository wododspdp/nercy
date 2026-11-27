import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';
import { singleStationNet } from './builders.js';
import { kingmanWqMultiServer, checkPinnedBand } from '@ops/analytic';

/**
 * Аппроксимация Sakasegawa (многосерверный Кингман) для G/G/c ранее НЕ имела
 * DES-оракула. Ф6: DES G/G/c (lognormal вход+сервис) против Sakasegawa в
 * ЗАКРЕПЛЁННОЙ полосе (R6: число в тесте, не проза).
 *
 * ЗАДОКУМЕНТИРОВАННОЕ РАСХОЖДЕНИЕ (числом, ENFORCED по 3 сидам). Полная таблица
 * с обоснованием — docs/validation-discrepancies.md. При НИЗКОЙ вариабельности
 * (ca²=0.25, cs²=0.5625) Sakasegawa СИСТЕМАТИЧЕСКИ ПЕРЕОЦЕНИВАЕТ Wq; разрыв
 * сжимается с ростом ρ (интерполяция калибрована к M/M/c):
 *     c=2 ρ=0.70 → ≈30% | c=2 ρ=0.85 → ≈13% | c=2 ρ=0.90 → ≈8% | c=3 ρ=0.80 → ≈23%
 * DES доверенный: M/M/2 валидирован против Erlang C ±6% (mmc.test.ts).
 *
 * Полоса ДВУСТОРОННЯЯ [relLo, relHi] с relLo>0 — сильнее одностороннего «≤hi»:
 * сломанный движок, вернувший ≈Sak (relDiff→0), ПРОВАЛИТСЯ, а не пролезет.
 * Каждый сид проверяется ОТДЕЛЬНО → робастность закреплена, а не заявлена.
 */
describe('Sakasegawa G/G/c vs DES в закреплённой полосе', () => {
  const cvA = 0.5;
  const cvS = 0.75;
  const seeds = [1313, 7, 2024] as const;

  // [c, ρ, horizon, [relLo, relHi]]. Полосы впритык к наблюдаемому + скромный запас.
  const configs: Array<[c: number, rho: number, horizon: number, band: [number, number]]> = [
    [2, 0.70, 400_000, [0.25, 0.35]], // набл. 29.6–31.0%
    [2, 0.85, 600_000, [0.08, 0.18]], // набл. 12.3–13.9%
    [2, 0.90, 800_000, [0.04, 0.13]], // набл. 6.6–9.5%
    [3, 0.80, 500_000, [0.17, 0.28]], // набл. 22.0–23.8%
  ];

  for (const [c, rho, horizon, [lo, hi]] of configs) {
    const lambda = rho * c; // μ=1 на сервер → ρ = λ/(c·μ)
    const wqK = kingmanWqMultiServer(rho, cvA * cvA, cvS * cvS, 1, c);

    for (const seed of seeds) {
      const net = singleStationNet(
        { kind: 'lognormal', mean: 1 / lambda, cv: cvA },
        { kind: 'lognormal', mean: 1, cv: cvS },
        c,
      );
      const res = simulate(net, { seed, warmup: 40_000, horizon });

      it(`c=${c} ρ=${rho} seed=${seed}: DES=${res.stations[0]!.Wq.toFixed(3)} vs Sak=${wqK.toFixed(3)}, полоса [${(lo * 100).toFixed(0)}%,${(hi * 100).toFixed(0)}%]`, () => {
        const chk = checkPinnedBand(res.stations[0]!.Wq, wqK, hi, lo);
        // eslint-disable-next-line no-console
        console.log(`   [sakasegawa c=${c} ρ=${rho} seed=${seed}] relDiff=${(chk.relDiff * 100).toFixed(1)}% (пин [${(lo * 100).toFixed(0)}%,${(hi * 100).toFixed(0)}%])`);
        expect(chk.ok, chk.detail).toBe(true);
      });
    }
  }
});
