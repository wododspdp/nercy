/**
 * Locks of the distribution panel and THE MAIN MEASUREMENT: on a scene
 * the person loads with a button, p95 and the share beyond the threshold give DIFFERENT conclusions.
 *
 * The scenes are checked EXACTLY at the settings with which the Builder
 * runs them (`SANDBOX_DEFAULTS`): a scene proven at another horizon says nothing
 * about what the person will see on screen.
 */
import { describe, it, expect } from 'vitest';
import { leadDistribution, simulate, type LeadDistribution, type RunResult } from '@ops/core';
import { toNetworkCfg, validateSandbox, type SandboxNet } from './sandbox.js';
import {
  bimodalScene, unimodalTwinScene, DIST_SCENES,
  distCfgFor, normalizeThreshold, pooledLeadDist, repsWithLeadDist,
  sloVerdict, tailShapeNote, histBars, SANDBOX_HIST_BINS, SANDBOX_STATION_RESERVOIR,
  DISAGREE_MIN_SHARE, DISAGREE_MIN_WORST, SANDBOX_P95_NOTE,
} from './dist-view.js';
import { SANDBOX_DEFAULTS, SANDBOX_TELEMETRY_POINTS } from '../sandbox-store.js';

/**
 * Exactly the run that `useSandboxStore.run()` makes (see sandbox-store).
 * `seed` is replaced only in the sweep over seeds — by default it is the default one.
 */
function runScene(net: SandboxNet, threshold: number | null, seed = SANDBOX_DEFAULTS.seed): RunResult[] {
  const { replications, warmup, horizon } = SANDBOX_DEFAULTS;
  const cfg = toNetworkCfg(net);
  const distribution = distCfgFor(threshold);
  const bucket = (horizon - warmup) / SANDBOX_TELEMETRY_POINTS;
  const reps: RunResult[] = [];
  for (let r = 0; r < replications; r++) {
    reps.push(simulate(cfg, { seed, replication: r, warmup, horizon, telemetry: { bucket }, distribution }));
  }
  return reps;
}

/* ═══════════ 1. Observation setup ═══════════ */

describe('Ф51-Б1 экран: порог приходит СНАРУЖИ, а не из движка', () => {
  it('без порога ключа slo нет вовсе — «нет порога» ≠ «пустой список»', () => {
    const cfg = distCfgFor(null);
    expect('slo' in cfg).toBe(false);
    expect(cfg.bins).toBe(SANDBOX_HIST_BINS);
    expect(cfg.stationReservoir).toBe(SANDBOX_STATION_RESERVOIR);
    expect(distCfgFor(12).slo).toEqual([12]);
  });

  it('мусорный ввод не становится порогом (иначе «0 нарушителей» на NaN)', () => {
    expect(normalizeThreshold(undefined)).toBe(null);
    expect(normalizeThreshold(Number.NaN)).toBe(null);
    expect(normalizeThreshold(Number.POSITIVE_INFINITY)).toBe(null);
    expect(normalizeThreshold(-1)).toBe(null);
    // zero is a legitimate threshold ("promised instantly"), and it DIFFERS from "no threshold"
    expect(normalizeThreshold(0)).toBe(0);
    expect(normalizeThreshold(12.5)).toBe(12.5);
  });
});

/* ═══════════ 2. Recomputing the threshold without a rerun ═══════════ */

describe('Ф51-Б1 экран: смена порога пересчитывает ВСЁ, а не только экран', () => {
  const reps = runScene(bimodalScene(), 12);

  it('каждая репликация получает долю по НОВОМУ порогу (независимый пересчёт)', () => {
    const changed = repsWithLeadDist(reps, distCfgFor(20));
    changed.forEach((r, i) => {
      const s = r.leadDist!.slo[0]!;
      expect(s.threshold).toBe(20);
      // an independent oracle: we count violators by hand from the raw data of the same replication
      let over = 0;
      for (const lt of reps[i]!.leadTimes) if (lt > 20) over++;
      expect(s.over).toBe(over);
      expect(s.completed).toBe(reps[i]!.leadTimes.length);
      expect(s.arrived).toBe(reps[i]!.arrivals);
      // threshold 12 and threshold 20 must give DIFFERENT numbers, otherwise the lock is empty
      expect(s.over).not.toBe(reps[i]!.leadDist!.slo[0]!.over);
    });
  });

  it('форма при смене порога НЕ меняется: от порога зависят только доли', () => {
    const a = repsWithLeadDist(reps, distCfgFor(12))[0]!.leadDist!;
    const b = repsWithLeadDist(reps, distCfgFor(20))[0]!.leadDist!;
    const { slo: _a, ...формаA } = a;
    const { slo: _b, ...формаB } = b;
    expect(JSON.stringify(формаA)).toBe(JSON.stringify(формаB));
  });

  it('объединённая выборка складывает ОБА знаменателя, а не берёт первую реплику', () => {
    const pooled = pooledLeadDist(reps, distCfgFor(12));
    expect(pooled.n).toBe(reps.reduce((a, r) => a + r.leadTimes.length, 0));
    expect(pooled.slo[0]!.arrived).toBe(reps.reduce((a, r) => a + r.arrivals, 0));
    expect(pooled.n).toBeGreaterThan(reps[0]!.leadTimes.length * 2); // this is not one replication
    let over = 0;
    for (const r of reps) for (const lt of r.leadTimes) if (lt > 12) over++;
    expect(pooled.slo[0]!.over).toBe(over);
    // the histogram bounds of the pooled sample — from the overall minimum to the overall maximum
    expect(pooled.hist.hi).toBe(Math.max(...reps.map((r) => Math.max(...r.leadTimes))));
    expect(pooled.hist.counts).toHaveLength(SANDBOX_HIST_BINS);
  });

  it('histBars отдаёт ОБЕ границы корзины и долю, сходящуюся к единице', () => {
    const bars = histBars(pooledLeadDist(reps, distCfgFor(12)).hist);
    expect(bars).toHaveLength(SANDBOX_HIST_BINS);
    expect(bars[0]!.lo).toBeLessThan(bars[0]!.hi);
    for (let i = 1; i < bars.length; i++) expect(bars[i]!.lo).toBe(bars[i - 1]!.hi);
    expect(bars.reduce((a, b) => a + b.share, 0)).toBeCloseTo(1, 10);
    expect(bars[bars.length - 1]!.cdf).toBeCloseTo(1, 12);
  });
});

/* ═══════════ 3. Two conclusions about one network ═══════════ */

describe('Ф51-Б1 экран: вердикт по границе и вердикт по доле — разные вещи', () => {
  const d = pooledLeadDist(runScene(bimodalScene(), 12), distCfgFor(12));

  it('вердикта нет, если такого порога в прогоне не считали (а не «ноль нарушителей»)', () => {
    expect(sloVerdict(d, 999)).toBe(null);
  });

  it('на бимодальной сцене граница внутри SLO, а за порогом — живые наблюдения', () => {
    const v = sloVerdict(d, 12)!;
    expect(v.p95Ok).toBe(true);
    expect(v.p95).toBeLessThan(12);
    expect(v.over).toBeGreaterThan(100);
    expect(v.overShare).toBeGreaterThan(0.03);
    expect(v.worstRatio).toBeGreaterThan(9);
    expect(v.disagree).toBe(true);
  });

  /**
   * A mutation of EACH conjunct of `p95 ≤ threshold && someone is beyond the threshold`: both
   * halves are checked by their own scene, otherwise one of them could be absent.
   */
  it('когда граница ЗА порогом, расхождения нет — предупреждение не кричит зря', () => {
    const v = sloVerdict(pooledLeadDist(runScene(bimodalScene(), 2), distCfgFor(2)), 2)!;
    expect(v.p95Ok).toBe(false);
    expect(v.over).toBeGreaterThan(0);
    expect(v.disagree).toBe(false); // p95 and the share say the same — "did not fit"
  });

  it('когда за порогом НИКОГО, расхождения тоже нет — хотя граница внутри SLO', () => {
    const порог = Math.ceil(d.max) + 1; // to the right of the whole sample
    const v = sloVerdict(pooledLeadDist(runScene(bimodalScene(), порог), distCfgFor(порог)), порог)!;
    expect(v.p95Ok).toBe(true);
    expect(v.over).toBe(0);
    expect(v.overShare).toBe(0);
    expect(v.disagree).toBe(false);
  });

  it('подпись к форме хвоста привязана к ЧИСЛУ, а не к ощущению', () => {
    expect(tailShapeNote(d)).toContain('второй режим'); // P99/P50 ≈ 28
    const плоский = pooledLeadDist(runScene(unimodalTwinScene(), 12), distCfgFor(12));
    expect(плоский.tailRatio).toBeLessThan(10);
    expect(tailShapeNote(плоский)).not.toContain('второй режим');
  });

  /**
   * "THE CONCLUSIONS DIFFER" DID NOT DISTINGUISH THOSE VERY TWO SCENES.
   *
   * The condition was `p95 ≤ threshold && over > 0` — true almost always when
   * the bound is inside the SLO. A live proof of the defect: on the UNIMODAL twin at SLO 20
   * the banner was lit ("8 observations, 0.036 %") on 9 seeds of 10. The loudest
   * badge of the panel carried no information: it lit up both where there is nothing
   * to show and where 3 % of customers wait six times longer than promised.
   */
  it('плашка МОЛЧИТ, когда за порогом ничтожно мало и недалеко', () => {
    const близнец = pooledLeadDist(runScene(unimodalTwinScene(), 20), distCfgFor(20));
    const w = sloVerdict(близнец, 20)!;
    // a repro of the former defect: observations beyond the threshold EXIST, the bound is inside the SLO
    expect(w.p95Ok).toBe(true);
    expect(w.over).toBeGreaterThan(0);
    expect(w.over).toBeLessThan(20);
    // …but they are 0.036 % and the worst one did not go even one and a half times beyond — nothing to shout about
    expect(w.overShare).toBeLessThan(DISAGREE_MIN_SHARE);
    expect(w.worstRatio).toBeLessThan(DISAGREE_MIN_WORST);
    expect(w.disagree, 'до правки здесь было true').toBe(false);
    // and yet we are NOT completely silent: a quiet sign exists, the numbers did not vanish from the screen
    expect(w.disagreeMinor).toBe(true);
  });

  it('а на бимодальной сцене плашка ГОРИТ — оба входа проверены по отдельности', () => {
    const би = pooledLeadDist(runScene(bimodalScene(), 20), distCfgFor(20));
    const v = sloVerdict(би, 20)!;
    expect(v.overShare).toBeGreaterThan(DISAGREE_MIN_SHARE); // 3.05 % against 0.5 %
    expect(v.worstRatio).toBeGreaterThan(DISAGREE_MIN_WORST); // 5.81 against 3
    expect(v.disagree).toBe(true);
    expect(v.disagreeMinor).toBe(false);
  });

  /**
   * A MUTATION OF EACH CONJUNCT of the new condition. There are four: `p95Ok`, `over > 0`,
   * `share ≥ threshold`, `worst ≥ threshold`. The last two are joined by OR — so
   * each must BE ABLE to light the badge alone, otherwise one of them is dead.
   */
  it('вход «доля» зажигает плашку в одиночку — при коротком хвосте', () => {
    // many violators, but all just slightly beyond the threshold: worstRatio < 3
    const values = new Array<number>(900).fill(1).concat(new Array<number>(100).fill(11));
    const v = sloVerdict(leadDistribution(values, 1000, { slo: [10] }), 10)!;
    expect(v.p95Ok).toBe(false); // p95 = 11 > 10 — there should be no disagreement here
    const v2 = sloVerdict(leadDistribution(
      new Array<number>(970).fill(1).concat(new Array<number>(30).fill(11)), 1000, { slo: [10] },
    ), 10)!;
    expect(v2.p95Ok).toBe(true);   // p95 = 1 ≤ 10
    expect(v2.overShare).toBe(0.03);
    expect(v2.worstRatio).toBe(1.1); // the tail is SHORT — the second input is silent
    expect(v2.worstRatio).toBeLessThan(DISAGREE_MIN_WORST);
    expect(v2.disagree, 'должна зажечься одной только долей').toBe(true);
  });

  it('вход «худший» зажигает плашку в одиночку — при ничтожной доле', () => {
    // one customer out of 10 000, but went 50 times beyond the threshold
    const values = new Array<number>(9999).fill(1).concat([500]);
    const v = sloVerdict(leadDistribution(values, 10_000, { slo: [10] }), 10)!;
    expect(v.p95Ok).toBe(true);
    expect(v.overShare).toBe(0.0001);
    expect(v.overShare).toBeLessThan(DISAGREE_MIN_SHARE); // the share is silent
    expect(v.worstRatio).toBe(50);
    expect(v.disagree, 'должна зажечься одним только хвостом').toBe(true);
  });

  it('оба входа молчат — плашки нет, но факт не спрятан', () => {
    const values = new Array<number>(9999).fill(1).concat([12]);
    const v = sloVerdict(leadDistribution(values, 10_000, { slo: [10] }), 10)!;
    expect(v.overShare).toBeLessThan(DISAGREE_MIN_SHARE);
    expect(v.worstRatio).toBeLessThan(DISAGREE_MIN_WORST);
    expect(v.over).toBe(1);
    expect(v.disagree).toBe(false);
    expect(v.disagreeMinor).toBe(true);
  });

  /**
   * THE BOUNDARY `p95 == threshold` WAS NOT LOCKED — the mutant `<=` → `<`
   * survived. It would declare a violator someone who fit EXACTLY within the promised
   * time, and this affects two quantities at once: `p95Ok` and `disagree`.
   */
  it('p95 РОВНО на пороге — это «уложились»: обещание «≤ T» включает T', () => {
    // 99 values of 5 and one 9: p95 = exactly 5 (position 94.05 between two fives)
    const values = new Array<number>(99).fill(5).concat([9]);
    const d = leadDistribution(values, 100, { slo: [5] });
    expect(d.p95).toBe(5); // the scene hits EXACTLY the boundary, not near it
    const v = sloVerdict(d, 5)!;
    expect(v.p95Ok, 'мутант «<» дал бы false').toBe(true);
    expect(v.p95Slack).toBe(0); // the slack is exactly zero, and that is legitimate
    expect(v.over).toBe(1);     // "beyond the threshold" is strictly greater, i.e. only the 9
    expect(v.worstRatio).toBe(1.8);
    /*
     * And the badge itself depends on `p95Ok`: both quantities the mutant affects.
     * The share here is 1 % ≥ 0.5 %, i.e. the disagreement is MATERIAL and the badge must
     * be lit; the `<` mutant would have `p95Ok = false` ⇒ `disagree = false`.
     */
    expect(v.overShare).toBe(0.01);
    expect(v.disagree, 'мутант «<» погасил бы плашку').toBe(true);
    expect(v.disagreeMinor).toBe(false);
    // and move the threshold a hair DOWN — and it is "did not fit", i.e. the lock is not vacuous
    const ниже = sloVerdict(leadDistribution(values, 100, { slo: [4.999] }), 4.999)!;
    expect(ниже.p95Ok).toBe(false);
    expect(ниже.disagree).toBe(false);
    // …and a hair UP — "fit" again: the lock stands exactly on the boundary
    expect(sloVerdict(leadDistribution(values, 100, { slo: [5.001] }), 5.001)!.p95Ok).toBe(true);
  });
});

/* ═══════════ 3b. Two p95 on one screen ═══════════ */

/**
 * `SandboxRunResult.leadP95` (the mean of quantiles over replications) and
 * `leadDist.p95` (the quantile of the pooled sample) were printed on one screen
 * under ONE WORD "p95", one line above the other.
 *
 * ⚠ WHAT IS LOCKED HERE AND WHAT IS NOT. Locked: (a) the fact and size of the divergence,
 * (b) the opposite ranking, (c) the caption explaining the difference. The markup of
 * the distribution panel is locked by a render in `components/distribution-panel.test.ts`.
 * The totals header in `SandboxPanel` is NOT locked by a render: it reads zustand (on
 * a server render that is the initial state — see the probe in that same file),
 * so its markup was not extracted from the component.
 * This is stated, not hidden.
 */
describe('Ф51-Б1 ревью: два p95 — разные величины, и это сказано вслух', () => {
  const reps = runScene(bimodalScene(), 20);
  const пул = pooledLeadDist(reps, distCfgFor(20));
  const среднееРеплик = reps.reduce((a, r) => a + r.leadP95, 0) / reps.length;

  it('они РАСХОДЯТСЯ, и не на округление (замер: 7.7701 против 7.4493, 4.31 %)', () => {
    expect(среднееРеплик).toBeCloseTo(7.7701, 3);
    expect(пул.p95).toBeCloseTo(7.4493, 3);
    expect(Math.abs(среднееРеплик - пул.p95) / пул.p95).toBeGreaterThan(0.04);
    // the per-quantile spread over replications is the cause: 6.595 … 9.199
    const p95 = reps.map((r) => r.leadP95).sort((a, b) => a - b);
    expect(p95[0]!).toBeCloseTo(6.595, 3);
    expect(p95[p95.length - 1]!).toBeCloseTo(9.199, 3);
  });

  it('и РАНЖИРУЮТ СЦЕНЫ ПРОТИВОПОЛОЖНО — это не «почти одно и то же»', () => {
    const близнецReps = runScene(unimodalTwinScene(), 20);
    const близнецПул = pooledLeadDist(близнецReps, distCfgFor(20));
    const близнецСреднее = близнецReps.reduce((a, r) => a + r.leadP95, 0) / близнецReps.length;
    // by the mean of replications the BIMODAL one is worse (7.7701 > 7.6299)
    expect(среднееРеплик).toBeGreaterThan(близнецСреднее);
    // by the pool the TWIN is worse (7.6417 > 7.4493) — the reverse order
    expect(близнецПул.p95).toBeGreaterThan(пул.p95);
  });

  it('при пороге между ними два определения дают ПРОТИВОПОЛОЖНЫЕ вердикты', () => {
    const порог = (среднееРеплик + пул.p95) / 2; // 7.6097
    expect(порог).toBeGreaterThan(пул.p95);
    expect(порог).toBeLessThan(среднееРеплик);
    // the panel's verdict (by the pool) is "fit"
    expect(sloVerdict(pooledLeadDist(reps, distCfgFor(порог)), порог)!.p95Ok).toBe(true);
    // while by the mean of replications it is "did not fit". The economics stood exactly on this
    expect(среднееРеплик <= порог).toBe(false);
  });

  it('подпись НАЗЫВАЕТ обе величины и говорит, какая идёт в вердикт SLO', () => {
    expect(SANDBOX_P95_NOTE).toContain('ср.по репликациям');
    expect(SANDBOX_P95_NOTE).toContain('объединённой выборки');
    // the main thing: it says they can rank oppositely
    expect(SANDBOX_P95_NOTE).toContain('ПРОТИВОПОЛОЖНО');
    // and which quantity decides
    expect(SANDBOX_P95_NOTE).toMatch(/Вердикт SLO[^.]*объединённой выборке/);
  });
});

/* ═══════════ 4. Acceptance: a scene where p95 and the histogram disagree ═══════════ */

/**
 * THE ACCEPTANCE CRITERION ON SCREEN — AND ITS CORRECTED WORDING.
 *
 * THE PREVIOUS VERSION CLAIMED: "BY p95 the twin is WORSE (7.642 against 7.449, +2.6 %)
 * — i.e. by the bound one would choose the bimodal network", and the lock stood exactly on
 * that: an assertion that the twin's p95 is greater than the bimodal one's. The claim held ON
 * SEED 42. A measurement over 10 seeds at the same Builder defaults:
 *
 *   seed     p95 bimod.  p95 twin     ratio       share>20 bimod. share>20 twin
 *      42      7.4493      7.6417      1.0258       3.0484 %       0.0362 %
 *       7      7.1896      7.2963      1.0148       3.0491 %       0.0181 %
 *      11      8.0396      8.3303      1.0362       2.8845 %       0.2580 %
 *     100      7.4305      7.8282      1.0535       3.0141 %       0.0000 %
 *       1      7.9431      7.8915      0.9935 ←     3.0801 %       0.1182 %
 *       2      8.4387      8.2157      0.9736 ←     3.2293 %       0.3214 %
 *       3      7.2636      7.1553      0.9851 ←     3.0410 %       0.1133 %
 *    2026      8.0554      8.0423      0.9984 ←     3.0016 %       0.0045 %
 *     555      8.1052      7.9520      0.9811 ←     2.9437 %       0.1239 %
 *   31337      8.7959      8.0431      0.9144 ←     3.0659 %       0.1446 %
 *
 * The sign of the difference flips on 6 seeds of 10 (arrows). The claimed "+2.6 %"
 * lies INSIDE the noise: the p95 of the bimodal scene itself wanders 7.19…8.80 (±10 %).
 * The paired 95 % confidence interval of the difference covers zero: −0.031 ± 0.231.
 * This is not the first time an acceptance criterion turned out to be a seed artifact; a claim
 * that breaks on a change of seed must not be published.
 *
 * THE NEW WORDING — what holds on EVERY seed:
 *   • p95 does NOT DISTINGUISH the networks. The ratio is in 0.914…1.054, the sign is undetermined;
 *   • the share beyond the threshold DISTINGUISHES on every seed: 2.88…3.23 % against
 *     0.0000…0.3214 %, a factor of 10.05…∞.
 * This is stronger than the previous conclusion, not weaker: "the bound answers the wrong question"
 * is a more general lesson than "the bound got the sign wrong on one run".
 */
describe('Ф51-Б1 DoD (экран): p95 НЕ различает сцены, а доля различает — на 10 сидах', () => {
  /** The seeds are fixed by a list: "random" seeds would make the lock irreproducible. */
  const SEEDS = [42, 7, 11, 100, 1, 2, 3, 2026, 555, 31337] as const;
  const замер = SEEDS.map((seed) => {
    const би = pooledLeadDist(runScene(bimodalScene(), 20, seed), distCfgFor(20));
    const бли = pooledLeadDist(runScene(unimodalTwinScene(), 20, seed), distCfgFor(20));
    return { seed, би, бли };
  });
  const доля = (d: LeadDistribution): number => d.slo[0]!.overAmongCompleted;
  /** The default seed — what the person sees without touching the settings. */
  const { би, бли } = замер.find((x) => x.seed === SANDBOX_DEFAULTS.seed)!;

  it('обе сцены валидны и не вырождены НА КАЖДОМ сиде (иначе замер ни о чём)', () => {
    for (const net of [bimodalScene(), unimodalTwinScene()]) {
      expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
    }
    for (const { seed, би: b, бли: u } of замер) {
      expect(b.n, `сид ${seed}`).toBeGreaterThan(10_000);
      expect(u.n, `сид ${seed}`).toBeGreaterThan(10_000);
    }
  });

  it('обе сцены доступны кнопками панели', () => {
    expect(DIST_SCENES.map((s) => s.id)).toEqual(['bimodal', 'unimodal-twin']);
  });

  /**
   * THE MAIN LOCK BY MEASUREMENT No. 1: p95 DOES NOT DISTINGUISH THE NETWORKS.
   * Two independent pieces of evidence: (a) the sign of the difference goes both ways,
   * (b) the size of the difference is small everywhere. The sign alone is not enough — it could wander at
   * a huge spread; the size alone is not enough — it could be small and one-sided.
   */
  it('ЗНАК разницы p95 переворачивается от сида к сиду — порядка НЕТ', () => {
    const хужеБлизнец = замер.filter(({ би: b, бли: u }) => u.p95 > b.p95).map((x) => x.seed);
    const хужеБимодальная = замер.filter(({ би: b, бли: u }) => u.p95 <= b.p95).map((x) => x.seed);
    expect(хужеБлизнец, 'сиды, где p95 ставит близнеца хуже').not.toHaveLength(0);
    expect(хужеБимодальная, 'сиды, где p95 ставит хуже бимодальную').not.toHaveLength(0);
    // measured: 4 against 6. We require at least 3 on each side — "one
    // outlying seed" must not count as proof of instability
    expect(хужеБлизнец.length).toBeGreaterThanOrEqual(3);
    expect(хужеБимодальная.length).toBeGreaterThanOrEqual(3);
  });

  it('РАЗМЕР разницы p95 всюду внутри шума: отношение не уходит от 1 и на 10 %', () => {
    for (const { seed, би: b, бли: u } of замер) {
      // measured: 0.9144…1.0535, the worst deviation 8.6 %
      expect(Math.abs(u.p95 / b.p95 - 1), `сид ${seed}: ${u.p95} против ${b.p95}`).toBeLessThan(0.10);
    }
  });

  /**
   * THE CONFIDENCE INTERVAL THAT WAS MISSING. The paired difference of p95 over seeds:
   * mean −0.031, sd 0.322, se 0.102 ⇒ the 95 % INTERVAL [−0.262, 0.199]
   * (t₀.₉₇₅ at 9 degrees of freedom = 2.262). It COVERS ZERO — statistically
   * there is no difference. That is exactly why "+2.6 %" could not be declared a result.
   */
  it('парный доверительный интервал разности p95 НАКРЫВАЕТ НОЛЬ', () => {
    const d = замер.map(({ би: b, бли: u }) => u.p95 - b.p95);
    const m = d.reduce((a, x) => a + x, 0) / d.length;
    const sd = Math.sqrt(d.reduce((a, x) => a + (x - m) ** 2, 0) / (d.length - 1));
    const se = sd / Math.sqrt(d.length);
    const T = 2.262; // t₀.₉₇₅, df = 9
    expect(m - T * se, `CI = [${(m - T * se).toFixed(4)}, ${(m + T * se).toFixed(4)}]`).toBeLessThan(0);
    expect(m + T * se).toBeGreaterThan(0);
    // and the interval is not infinite — otherwise "covers zero" is worth nothing
    expect(T * se).toBeLessThan(1);
    // the "+2.6 %" from seed 42 (≈0.19) lies INSIDE the interval, i.e. it is noise
    expect(0.19).toBeLessThan(m + T * se);
  });

  /**
   * THE MAIN LOCK BY MEASUREMENT No. 2: THE SHARE BEYOND THE THRESHOLD ALWAYS DISTINGUISHES.
   * Here neither the sign nor the size wanders: on EACH of the 10 seeds the bimodal network
   * violates at least 10 times more often. This is the essence of the feature.
   */
  it('ДОЛЯ ЗА ПОРОГОМ различает на КАЖДОМ сиде — в 10 раз и больше', () => {
    for (const { seed, би: b, бли: u } of замер) {
      // measured: 2.8845…3.2293 % against 0.0000…0.3214 %
      expect(доля(b), `сид ${seed}`).toBeGreaterThan(0.025);
      expect(доля(u), `сид ${seed}`).toBeLessThan(0.005);
      // the factor: measured 10.05…∞ (on seed 100 the twin has ZERO violators)
      expect(доля(b) / доля(u), `сид ${seed}`).toBeGreaterThan(5);
    }
    // and the gap is not "slightly above the threshold": the minimum over 10 seeds is well above 5
    const кратности = замер.map(({ би: b, бли: u }) => доля(b) / доля(u));
    expect(Math.min(...кратности)).toBeGreaterThan(9);
  });

  it('хвост и максимум разводят сети на КАЖДОМ сиде — там, где p95 их путает', () => {
    for (const { seed, би: b, бли: u } of замер) {
      // minima over 10 seeds: max 2.375, p99 2.156, P99/P50 2.840, skewness 1.647
      expect(b.max / u.max, `сид ${seed} max`).toBeGreaterThan(2);
      expect(b.p99 / u.p99, `сид ${seed} p99`).toBeGreaterThan(2);
      expect(b.tailRatio / u.tailRatio, `сид ${seed} P99/P50`).toBeGreaterThan(2.5);
      expect(b.skewness / u.skewness, `сид ${seed} асимметрия`).toBeGreaterThan(1.5);
    }
  });

  it('и это ВИДНО НА ЭКРАНЕ на каждом сиде: у бимодальной расхождение выводов, у близнеца — нет', () => {
    for (const { seed, би: b, бли: u } of замер) {
      const v = sloVerdict(b, 20)!;
      expect(v.p95Ok, `сид ${seed}`).toBe(true);        // the bound is inside the SLO
      expect(v.disagree, `сид ${seed}`).toBe(true);     // but ~3 % of observations are beyond it
      expect(v.worstRatio, `сид ${seed}`).toBeGreaterThan(4);
      const w = sloVerdict(u, 20)!;
      expect(w.p95Ok, `сид ${seed}`).toBe(true);
      // for the twin the badge is SILENT — before the fix it was lit on 9 seeds of 10
      expect(w.disagree, `сид ${seed}: близнец не имеет права кричать`).toBe(false);
      expect(w.worstRatio, `сид ${seed}`).toBeLessThan(3);
    }
  });

  it('гистограмма ВИДИТ вторую горку на каждом сиде, а у близнеца её нет', () => {
    // the measure: the largest rise of the count AFTER a dip, as a share of all observations
    const втораяГорка = (counts: number[]): number => {
      const n = counts.reduce((a, b) => a + b, 0);
      let пик = 0;
      for (let i = 1; i < counts.length; i++) if (counts[i]! > counts[пик]!) пик = i;
      let провал = Number.POSITIVE_INFINITY;
      let лучший = 0;
      for (let j = пик + 1; j < counts.length; j++) {
        лучший = Math.max(лучший, counts[j]! - провал);
        провал = Math.min(провал, counts[j]!);
      }
      return лучший / n;
    };
    /*
     * THE THRESHOLDS ARE TAKEN FROM A MEASUREMENT OVER 18 SEEDS (10 of the sweep + 8 of the hold-out), not by eye:
     *   bimodal      0.8511 … 1.5709 %   twin     0.0181 … 0.0917 %
     *   ratio        12.1 … 86.8
     * The threshold "> 0.6 %" lies 1.42 times below the worst bimodal, "< 0.15 %" —
     * 1.64 times above the worst twin, "> 8×" — 1.51 times below the worst
     * ratio. The first version of the lock set "< 0.05 %" from the single seed 42 and
     * went red on seed 7 (0.0815 %) — exactly the same defect, "a threshold from one
     * run", that this whole block cures.
     */
    for (const { seed, би: b, бли: u } of замер) {
      const a = втораяГорка(b.hist.counts);
      const c = втораяГорка(u.hist.counts);
      expect(a, `сид ${seed}: бимодальная обязана дать второй пик`).toBeGreaterThan(0.006);
      expect(c, `сид ${seed}: одногорбая не обязана и не даёт`).toBeLessThan(0.0015);
      expect(a / c, `сид ${seed}`).toBeGreaterThan(8);
    }
  });

  it('на дефолтном сиде числа те самые, что напечатаны в доке сцены', () => {
    // the scene caption must agree with what the person sees after pressing the button
    expect(би.p95).toBeCloseTo(7.4493, 3);
    expect(бли.p95).toBeCloseTo(7.6417, 3);
    expect(доля(би)).toBeCloseTo(0.030484, 5);
    expect(доля(бли)).toBeCloseTo(0.000362, 5);
    expect(би.n).toBe(17_452);
    expect(бли.n).toBe(22_126);
  });
});

/**
 * THE TWIN'S λ IS A CALIBRATION OF EQUALITY, NOT A FIT TO A SEED.
 *
 * The previous comment in `dist-view.ts` admitted that λ=0.63 was used rather than 0.615 as in
 * the core, because otherwise the twin would come out BETTER by p95 too and the comparison would stop
 * being a paradox. It read as a fit for the sake of the desired SIGN.
 *
 * The honest statement: λ calibrates the EQUALITY of mean p95 — the comparison by p95
 * must be a tie so that it becomes visible that the share distinguishes. This is checked on
 * a SEPARATE set of seeds that took part neither in choosing λ nor in the sweep above:
 * such a hold-out catches a fit and lets a calibration through.
 */
describe('Ф51-Б1 ревью: λ близнеца проверена на ХОЛДАУТ-сидах', () => {
  const HOLDOUT = [777, 888, 999, 12345, 54321, 2027, 313, 8080] as const;
  const пары = HOLDOUT.map((seed) => ({
    seed,
    би: pooledLeadDist(runScene(bimodalScene(), 20, seed), distCfgFor(20)),
    бли: pooledLeadDist(runScene(unimodalTwinScene(), 20, seed), distCfgFor(20)),
  }));
  const ср = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

  it('на сидах, которых не было в свипе, средние p95 сходятся (замер: 7.997 против 8.054)', () => {
    const a = ср(пары.map((x) => x.би.p95));
    const b = ср(пары.map((x) => x.бли.p95));
    expect(Math.abs(b - a) / a, `${a.toFixed(4)} против ${b.toFixed(4)}`).toBeLessThan(0.03);
  });

  it('знак на холдауте тоже гуляет — значит p95 и там не различает', () => {
    const хужеБлизнец = пары.filter((x) => x.бли.p95 > x.би.p95).length;
    expect(хужеБлизнец).toBeGreaterThan(0);          // measured: 4
    expect(хужеБлизнец).toBeLessThan(HOLDOUT.length); // measured: 4 of 8
  });

  it('а доля различает и на холдауте — на КАЖДОМ сиде (замер: минимум 12.6×)', () => {
    for (const { seed, би, бли } of пары) {
      const b = би.slo[0]!.overAmongCompleted;
      const u = бли.slo[0]!.overAmongCompleted;
      expect(b, `сид ${seed}`).toBeGreaterThan(0.025);
      expect(u, `сид ${seed}`).toBeLessThan(0.005);
      expect(b / u, `сид ${seed}`).toBeGreaterThan(5);
    }
  });
});
