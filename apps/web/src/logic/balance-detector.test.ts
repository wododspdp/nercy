/**
 * Locks for defects in the balance checks found by two independent audits.
 *
 * WHY A SEPARATE FILE. What is locked here is not "features" but SPECIFIC defects, each of
 * which got past a green suite. Every lock below carries a "before/after"
 * NUMBER in its comment — otherwise a lock cannot be told from decoration.
 *
 * THE MAIN RULE OF THIS FILE: a lock must go red from a mutation of EXACTLY ITS OWN
 * conjunct. Mutating one half of `A && B` gives a green proof when the other half is bare,
 * so the applicability `hasPool || hasMultitask` is checked by THREE scenes, and
 * the terms of the placement formula — one by one.
 *
 * ⚠ Some locks deliberately corrupt the `RunResult` OBJECT — that checks the function
 * and does not prove the requirement. Only a mutation of the ENGINE proves it; its numbers
 * are in the header of `balance-wip.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult, type StationMetrics } from '@ops/core';
import { toNetworkCfg, type SandboxNet } from './sandbox.js';
import {
  WIP_PLACEMENT_TOL, LITTLE_TOL, RHO_UNRELIABLE, SATURATED_RHO,
  sceneOf, flowCheck, littleSystemCheck, littleStationChecks, wipPlacementCheck,
  balanceReport, balanceHeadline, coverageAndon, flowTerms,
} from './balance.js';

const WARMUP = 1_000;
const HORIZON = 8_000;

function reps(net: SandboxNet, r = 3, seed = 42): RunResult[] {
  const out: RunResult[] = [];
  for (let i = 0; i < r; i++) {
    out.push(simulate(toNetworkCfg(net), {
      seed, replication: i, warmup: WARMUP, horizon: HORIZON,
      telemetry: { bucket: (HORIZON - WARMUP) / 100 },
    }));
  }
  return out;
}

/* ───────────────────────────── scenes ───────────────────────────── */

const NET_CLEAN: SandboxNet = {
  source: { lambda: 0.8, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
const NET_PATIENCE: SandboxNet = {
  source: { lambda: 0.95, cv: 1, patienceMean: 2 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
/** ρ=1.15: NONE of the substantive laws works. */
const NET_OVERLOAD: SandboxNet = {
  source: { lambda: 1.15, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
/** λ=1.0 — the stability boundary: the measured ρ̂ wanders 0.9643…1.0000 across seeds. */
const NET_RHO1: SandboxNet = {
  source: { lambda: 1.0, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
/** THE ROPE (CONWIP): jobs wait OUTSIDE the system, `entry` is stamped on arrival. */
const NET_ROPE: SandboxNet = {
  source: { lambda: 0.9, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
  rules: [{ id: 'rope', watch: { kind: 'wip' }, above: 5, below: 2 }],
};
/** a tandem where the second station's queue is ALWAYS EMPTY: c=50 at τ=0.01. */
const NET_EMPTYQ: SandboxNet = {
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.01, serviceCv: 0, servers: 50, out: [{ to: 'SINK', prob: 1 }] },
  ],
};
/** blocking: S2 has no buffer at all — S1 holds a finished job at its output. */
const NET_BLOCK: SandboxNet = {
  source: { lambda: 0.7, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 1.2, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: 'SINK', prob: 1 }] },
  ],
};
/** a retry with a LONG pause: the job is "nowhere" — neither in a queue nor in service. */
const NET_RETRY5: SandboxNet = {
  source: { lambda: 0.7, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1, retry: { maxAttempts: 3, backoff: { kind: 'const', delay: 5 } } }] },
    { id: 'S2', serviceMean: 1.0, serviceCv: 1, servers: 1, inputCap: 1, out: [{ to: 'SINK', prob: 1 }] },
  ],
};
/** a shift schedule: 3 servers for half the window and 1 for the other half with `servers: 1` in the network. */
const NET_SHIFTS: SandboxNet = {
  source: { lambda: 0.7, cv: 1 },
  stations: [{
    id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1,
    staffing: { steps: [{ until: 500, servers: 3 }, { until: 1_000, servers: 1 }], period: 1_000 },
    out: [{ to: 'SINK', prob: 1 }],
  }],
};
const NET_FORK: SandboxNet = {
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: 'F1', prob: 1 }] },
    { id: 'B1', serviceMean: 1.0, serviceCv: 1, servers: 1, out: [{ to: 'J1', prob: 1 }] },
    { id: 'B2', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'J1', prob: 1 }] },
  ],
  forks: [{ id: 'F1', branches: ['B1', 'B2'] }],
  joins: [{ id: 'J1', out: [{ to: 'SINK', prob: 1 }] }],
};
const NET_POOL: SandboxNet = {
  source: { lambda: 0.6, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'SINK', prob: 1 }] }],
  resources: [{ id: 'Аня', skills: { S1: 1 } }],
};
const NET_MULTITASK: SandboxNet = {
  source: { lambda: 0.4, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'SINK', prob: 1 }] }],
  resources: [{ id: 'Аня', skills: { S1: 1 }, concurrency: 3 }],
};

function mkStation(p: Partial<StationMetrics> & { id: string }): StationMetrics {
  return {
    rho: 0.5, Lq: 1, Wq: 1, WqP50: 1, WqP95: 2, blockedShare: 0,
    delayContribution: 0, served: 100, ...p,
  };
}
function mkRun(p: Partial<RunResult> = {}): RunResult {
  const windowLen = p.windowLen ?? 1_000;
  return {
    throughput: 1, departures: 1_000, leadTimes: [], leadMean: 2, leadP50: 2, leadP95: 4,
    Lsystem: 2, stations: [mkStation({ id: 'S1' })], dropped: 0, arrivals: 1_000,
    dlq: [], dlqCount: 0,
    retry: { attempts: 0, succeeded: 0, successByAttempt: [], exhausted: 0, rejected: 0, backoffTime: 0 },
    windowLen, ...p,
  };
}
const SCENE_PLAIN = sceneOf(NET_CLEAN);

/* ══════════════ 1. CALIBRATION OF THE OWN THRESHOLD ══════════════ */

describe('Ф51-Б4: у закона размещения WIP СВОЙ порог, а не одолженный у Литтла', () => {
  /**
   * BEFORE: a comparison with `LITTLE_TOL` (3%) — the threshold of the NEIGHBOURING law, whose
   * honest band is 1.14…1.99%. The own noise of placement is two orders of magnitude smaller,
   * and the gap let through the engine mutation "the occupancy integral is overstated by 2.9%":
   * the panel printed ✅ 2.82% while the full test suite went red in seven files.
   */
  it('КАЛИБРОВКА размещения WIP: 8 честных сцен НИЖЕ порога, ломающие — ВЫШЕ', () => {
    const честные: Array<[string, SandboxNet]> = [
      ['чистая', NET_CLEAN], ['терпение', NET_PATIENCE], ['перегруз', NET_OVERLOAD],
      ['ρ=1', NET_RHO1], ['верёвка', NET_ROPE], ['пустая очередь', NET_EMPTYQ],
      ['блокировка', NET_BLOCK], ['повтор с паузой 5', NET_RETRY5], ['смены', NET_SHIFTS],
    ];
    let worst = 0;
    for (const [имя, net] of честные) {
      for (const seed of [1, 42, 777]) {
        const c = wipPlacementCheck(reps(net, 3, seed), sceneOf(net));
        expect(c.status, `${имя}@${seed}`).toBe('ok');
        worst = Math.max(worst, c.gap);
      }
    }
    // MEASURED: the worst honest residual is 0.0772% (the "retry with pause 5" scene)
    expect(worst).toBeLessThan(0.001);
    expect(worst).toBeLessThan(WIP_PLACEMENT_TOL / 5);

    // THE BREAKING band: understating the occupancy integral by 2.9% — the weakest of
    // the errors the law must catch. The previous 3% threshold let it through.
    const дрейф = reps(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem * 1.029 }));
    const c = wipPlacementCheck(дрейф, sceneOf(NET_PATIENCE));
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(WIP_PLACEMENT_TOL * 5);
    // and the threshold lies BETWEEN the bands instead of touching them
    expect(worst).toBeLessThan(WIP_PLACEMENT_TOL);
    expect(WIP_PLACEMENT_TOL).toBeLessThan(c.gap);
  });

  it('порог НЕ одолжен: 2.9% дрейфа краснит размещение и НЕ краснит Литтла', () => {
    // exactly the mutation that used to go unnoticed: 2.82% < 3% = LITTLE_TOL
    const дрейф = reps(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem * 1.029 }));
    const scene = sceneOf(NET_PATIENCE);
    expect(wipPlacementCheck(дрейф, scene).status).toBe('fail');
    // with losses Little is monotone in the wrong direction — it will not see this
    expect(littleSystemCheck(дрейф, flowCheck(дрейф, scene), scene).status).not.toBe('fail');
    expect(2.82 / 100).toBeLessThan(LITTLE_TOL); // why the previous threshold was silent — as a number
  });

  it('порог сам ЗАПЕРТ числом: его нельзя раздвинуть или схлопнуть незаметно', () => {
    expect(WIP_PLACEMENT_TOL).toBe(0.005);
    // widen to the foreign one: then the 2.9% drift passes again
    const дрейф = wipPlacementCheck(
      reps(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem * 1.029 })), sceneOf(NET_PATIENCE),
    );
    expect(дрейф.gap).toBeLessThan(LITTLE_TOL);
    expect(дрейф.gap).toBeGreaterThan(WIP_PLACEMENT_TOL);
    // collapse to zero: then the honest scene stops passing
    const честно = wipPlacementCheck(reps(NET_RETRY5), sceneOf(NET_RETRY5));
    expect(честно.gap).toBeGreaterThan(0);
    expect(честно.gap).toBeLessThan(WIP_PLACEMENT_TOL);
  });
});

/* ══════════════ 2. TERMS OF THE PLACEMENT FORMULA ══════════════ */

describe('Ф51-Б4: каждое слагаемое формулы размещения WIP заперто ОТДЕЛЬНО', () => {
  /**
   * Each lock below goes red exactly from "remove its own term" — the scene is chosen
   * so that WITHOUT it the residual flies beyond the threshold and with it stays in the noise.
   */
  it('ЗАБЛОКИРОВАННЫЕ приборы входят в «в работе» (иначе 🔴 ~8%)', () => {
    const r = reps(NET_BLOCK);
    // the scene is not degenerate: blocking really occurs
    const blocked = Math.max(...r.map((x) => Math.max(...x.stations.map((s) => s.blockedShare))));
    expect(blocked).toBeGreaterThan(0.05);
    expect(wipPlacementCheck(r, sceneOf(NET_BLOCK)).status).toBe('ok');
    // the mutation "blockedShare is not counted" — reproduced with data
    const без = r.map((x) => ({ ...x, stations: x.stations.map((s) => ({ ...s, blockedShare: 0 })) }));
    const c = wipPlacementCheck(без, sceneOf(NET_BLOCK));
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(0.05);
  });

  it('ПАУЗА ПОВТОРА входит в сумму (иначе 🔴 в десятки процентов)', () => {
    const r = reps(NET_RETRY5);
    const backoff = Math.max(...r.map((x) => x.retry.backoffTime / x.windowLen));
    expect(backoff).toBeGreaterThan(0.5); // jobs really hang in the pause
    expect(wipPlacementCheck(r, sceneOf(NET_RETRY5)).status).toBe('ok');
    const без = r.map((x) => ({ ...x, retry: { ...x.retry, backoffTime: 0 } }));
    const c = wipPlacementCheck(без, sceneOf(NET_RETRY5));
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(0.2);
    // and the term is NAMED in the denominator, not dissolved in the sum
    expect(wipPlacementCheck(r, sceneOf(NET_RETRY5)).basis).toContain('пауза повтора');
  });

  it('serversMean ПОБЕЖДАЕТ штатное число приборов при сменах (иначе 🔴 ~6%)', () => {
    const r = reps(NET_SHIFTS);
    const sm = r[0]!.stations[0]!.serversMean;
    expect(sm).toBeDefined();
    expect(Math.abs(sm! - 1)).toBeGreaterThan(0.5); // shifts really change capacity
    expect(wipPlacementCheck(r, sceneOf(NET_SHIFTS)).status).toBe('ok');
    // the mutation "ignore serversMean" → servers: 1 is taken from the network
    const без = r.map((x) => ({
      ...x,
      stations: x.stations.map((s) => { const { serversMean: _drop, ...rest } = s; return rest; }),
    }));
    const c = wipPlacementCheck(без, sceneOf(NET_SHIFTS));
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(0.02);
  });

  it('берётся ХУДШАЯ реплика, а не первая: дефект во 2-й из 3 не прячется', () => {
    const r = reps(NET_CLEAN);
    const порча = r.map((x, i) => (i === 1 ? { ...x, Lsystem: x.Lsystem * 1_000 } : x));
    const c = wipPlacementCheck(порча, SCENE_PLAIN);
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(0.9);
    // the denominator contract: EXACTLY the replication whose numbers are printed is named
    expect(c.basis).toContain('(№2)');
    // and the first replication is still honest — so "by the first one" would give ✅
    expect(wipPlacementCheck([r[0]!], SCENE_PLAIN).status).toBe('ok');
  });
});

/* ══════════════ 3. APPLICABILITY GUARDS — EVERY CONJUNCT ══════════════ */

describe('Ф51-Б4: гарды применимости размещения WIP заперты по одному', () => {
  it('СБОРКА → «неприменим», а НЕ зелёная галочка с «нет числа»', () => {
    const c = wipPlacementCheck(reps(NET_FORK), sceneOf(NET_FORK));
    expect(c.status).toBe('n/a');
    expect(Number.isNaN(c.gap)).toBe(true);
    expect(c.text).toContain('НЕПРИМЕНИМ');
    expect(c.text).toContain('сборка');
    // and the headline does not count this as a success
    const h = balanceHeadline([c]);
    expect(h).not.toContain('Сошлось');
  });

  it('КОНЪЮНКТ 1/3 пула: общий пул БЕЗ многозадачности → «неприменим»', () => {
    const s = sceneOf(NET_POOL);
    expect(s.hasPool).toBe(true);
    expect(s.hasMultitask).toBe(false);
    const c = wipPlacementCheck(reps(NET_POOL), s);
    expect(c.status).toBe('n/a');
    expect(c.text).toContain('НЕПРИМЕНИМ');
    expect(c.basis).toContain('общий пул');
  });

  it('КОНЪЮНКТ 2/3 пула: многозадачность → «неприменим» и причина ДРУГАЯ', () => {
    const s = sceneOf(NET_MULTITASK);
    expect(s.hasMultitask).toBe(true);
    const c = wipPlacementCheck(reps(NET_MULTITASK), s);
    expect(c.status).toBe('n/a');
    expect(c.basis).toContain('многозадачность');
  });

  it('КОНЪЮНКТ 3/3 пула: НИ пула, НИ многозадачности → закон считается', () => {
    const s = sceneOf(NET_CLEAN);
    expect(s.hasPool).toBe(false);
    expect(s.hasMultitask).toBe(false);
    const c = wipPlacementCheck(reps(NET_CLEAN), s);
    expect(c.status).toBe('ok');
    expect(Number.isFinite(c.gap)).toBe(true);
  });

  it('нет ρ / нет числа приборов / нет Lq — КАЖДОЕ по отдельности даёт отказ с ПРИЧИНОЙ', () => {
    const базовый = mkRun({ Lsystem: 1.5, stations: [mkStation({ id: 'S1', rho: 0.5, Lq: 1 })] });
    // (a) utilization is undefined
    const безРо = wipPlacementCheck(
      [{ ...базовый, stations: [mkStation({ id: 'S1', rho: NaN, Lq: 1 })] }], SCENE_PLAIN,
    );
    expect(безРо.status).toBe('n/a');
    expect(безРо.text).toContain('загрузка');
    // (b) the station is not in the network → the number of servers is unknown
    const безПриборов = wipPlacementCheck(
      [{ ...базовый, stations: [mkStation({ id: 'ЧУЖАЯ', rho: 0.5, Lq: 1 })] }], SCENE_PLAIN,
    );
    expect(безПриборов.status).toBe('n/a');
    expect(безПриборов.text).toContain('число приборов');
    // (c) the queue is undefined
    const безОчереди = wipPlacementCheck(
      [{ ...базовый, stations: [mkStation({ id: 'S1', rho: 0.5, Lq: NaN })] }], SCENE_PLAIN,
    );
    expect(безОчереди.status).toBe('n/a');
    expect(безОчереди.text).toContain('очередь');
    // and NONE of the three gives green: a corrupted replication used to drop out silently
    for (const c of [безРо, безПриборов, безОчереди]) {
      expect(c.status).not.toBe('ok');
      expect(c.basis).toContain('реплика 1 из 1');
      expect(c.basis.length).toBeGreaterThan(30);
    }
  });

  it('ничего не посчиталось → «нет данных», а НЕ «✅ невязка −100%»', () => {
    // L=0 and the sum is 0: relGap(0,0)=NaN on every replication, worstGap stays -1
    const пусто = mkRun({
      Lsystem: 0, stations: [mkStation({ id: 'S1', rho: 0, Lq: 0, blockedShare: 0 })],
    });
    const c = wipPlacementCheck([пусто], SCENE_PLAIN);
    expect(c.status).toBe('n/a');
    expect(Number.isNaN(c.gap)).toBe(true);
    expect(c.text).not.toContain('✅');
    // the denominator on this branch is NOT an empty trailing list of terms
    expect(c.basis).not.toMatch(/слагаемые: $/);
    expect(c.basis).toContain('ни на одной');
  });

  it('без прогона размещение WIP тоже зовёт нажать ▶ Прогон', () => {
    const rep = balanceReport(NET_CLEAN, []);
    expect(rep.wip.status).toBe('n/a');
    expect(rep.wip.text).toContain('▶ Прогон');
  });
});

/* ══════════════ 4. HEADLINE: STRUCTURE DOES NOT SILENCE THE LAWS ══════════════ */

describe('Ф51-Б4: структурная проверка НЕ гасит предупреждение шапки', () => {
  /**
   * MEASURED, ρ=1.15, seed 42. BEFORE (before placement was wired in):
   * "⚠ Checked: 0 of 4 — no law worked in its full form… This is NOT
   * 'all is well'". THEN (after wiring, before this fix):
   * "Matched 1 of 5, with a caveat 3, not applicable 1" — under overload the panel
   * began with the word "Matched", because ONE structural row was green.
   */
  it('перегруз: ни один ЗАКОН не сработал → шапка предупреждает, хотя структура зелена', () => {
    const rep = balanceReport(NET_OVERLOAD, reps(NET_OVERLOAD));
    expect(rep.wip.status).toBe('ok'); // the structure honestly matches
    expect(rep.all.filter((c) => c.role === 'закон' && c.status === 'ok')).toHaveLength(0);
    expect(rep.headline).toContain('Проверено: 0 из');
    expect(rep.headline).toContain('НЕ «всё хорошо»');
    expect(rep.headline).not.toMatch(/^Сошлось/);
    // and the structural row is not silenced — it is reported separately
    expect(rep.headline).toContain('Бухгалтерия модели');
  });

  it('роль проставлена у КАЖДОЙ строки, и структурная ровно одна', () => {
    const rep = balanceReport(NET_CLEAN, reps(NET_CLEAN));
    for (const c of rep.all) expect(['закон', 'структура']).toContain(c.role);
    expect(rep.all.filter((c) => c.role === 'структура').map((c) => c.id)).toEqual(['wip-placement']);
  });

  it('на честной сцене шапка по-прежнему говорит «Сошлось»', () => {
    const rep = balanceReport(NET_CLEAN, reps(NET_CLEAN));
    expect(rep.headline).toMatch(/^Сошлось/);
  });

  it('🔴 при расхождении шапка красная независимо от ролей', () => {
    const порча = reps(NET_CLEAN).map((r) => ({ ...r, Lsystem: r.Lsystem * 1_000 }));
    expect(balanceReport(NET_CLEAN, порча).headline).toContain('ПРОТИВОРЕЧИТ СЕБЕ');
  });
});

/* ══════════════ 5. THE ROPE: L AND W ON ONE DENOMINATOR ══════════════ */

describe('Ф51-Б4: верёвка — витрина больше не обвиняет исправный движок', () => {
  /**
   * BEFORE, on an HONEST engine: "🔴 THE MODEL CONTRADICTS ITSELF… Little: L=3.122
   * against λ·W=10.415, residual 70.03%. Nothing explains it" — on 6 seeds out of 6
   * (58.4/61.6/70.0/65.3/68.6/63.3%). The cause stood ONE LINE ABOVE on the same
   * screen: "Outside, not yet admitted, 11 more jobs are waiting (the rope)".
   * NOW: the extended form `L + waiting_outside = λ·W`, residual 0.001…1.03%
   * on 18 runs (6 seeds × 3 replications).
   */
  it('РЕАЛЬНАЯ верёвка (не синтетика): Литтл сходится на ВСЕХ сидах', () => {
    for (const seed of [1, 7, 42, 101, 777, 2024]) {
      const r = reps(NET_ROPE, 3, seed);
      // the scene is not degenerate: the rope really fired within the window
      const held = r.reduce((a, x) => a + flowTerms(x).held, 0);
      expect(held, `seed ${seed}`).toBeGreaterThan(1_000);
      const rep = balanceReport(NET_ROPE, r);
      expect(rep.little.status, `seed ${seed}`).toBe('ok');
      expect(rep.little.gap, `seed ${seed}`).toBeLessThan(LITTLE_TOL);
      expect(rep.headline, `seed ${seed}`).not.toContain('ПРОТИВОРЕЧИТ');
    }
  });

  it('прежняя, УЗКАЯ форма на той же сцене расходилась бы в разы — сцена не вырождена', () => {
    const r = reps(NET_ROPE, 3, 42);
    // what used to be printed: L WITHOUT those waiting outside against λ·W
    const узко = Math.max(...r.map((x) => {
      const lw = x.throughput * x.leadMean;
      return Math.abs(x.Lsystem - lw) / Math.max(x.Lsystem, lw);
    }));
    expect(узко).toBeGreaterThan(0.5); // measured: 70.03%
    // while the extended form is within the noise
    expect(balanceReport(NET_ROPE, r).little.gap).toBeLessThan(0.02);
  });

  it('слагаемое НАЗВАНО: и в вердикте, и в знаменателе', () => {
    const rep = balanceReport(NET_ROPE, reps(NET_ROPE, 3, 42));
    expect(rep.little.text).toContain('L+снаружи=');
    expect(rep.little.text).toContain('верёвка');
    expect(rep.little.basis).toContain('ждут СНАРУЖИ');
    expect(rep.little.basis).toContain('придержала');
  });

  it('признак верёвки читается ИЗ СЕТИ, а не из факта срабатывания', () => {
    expect(sceneOf(NET_ROPE).hasGate).toBe(true);
    expect(sceneOf(NET_CLEAN).hasGate).toBe(false);
  });

  it('верёвка объявлена, а замера удержания нет → «неприменим», а не 🔴 «объяснить нечем»', () => {
    // an old export: the network has rules, the result has no hold
    const r = [mkRun({ Lsystem: 3, throughput: 1, leadMean: 10, departures: 1_000 })];
    const c = littleSystemCheck(r, flowCheck(r, SCENE_PLAIN), sceneOf(NET_ROPE));
    expect(c.status).toBe('n/a');
    expect(c.text).toContain('НЕПРИМЕНИМ');
    expect(c.text).toContain('верёвка');
    // and without the rope flag the same pair of numbers is an honest discrepancy
    const без = littleSystemCheck(r, flowCheck(r, SCENE_PLAIN), SCENE_PLAIN);
    expect(без.status).toBe('fail');
  });

  it('MED-7: строка размещения WIP объясняет, почему ждущих снаружи она НЕ считает', () => {
    const rep = balanceReport(NET_ROPE, reps(NET_ROPE, 3, 42));
    expect(rep.wip.status).toBe('ok');
    expect(rep.wip.text).toContain('Ждущие СНАРУЖИ');
    expect(rep.wip.text).toContain('знаменатель у этой строки');
    // on a scene without a rope this caveat is absent — it is not decoration
    expect(balanceReport(NET_CLEAN, reps(NET_CLEAN)).wip.text).not.toContain('Ждущие СНАРУЖИ');
  });
});

/* ══════════════ 6. A STATION WITHOUT A QUEUE: A CHECK MARK ON THE UNCOMPUTED ══════════════ */

describe('Ф51-Б4: станционный Литтл не ставит ✅ на законе, который не считался', () => {
  /**
   * BEFORE: "✅ matches: Lq=— against λ·Wq=—, residual -100.00% ≤ 3.00%",
   * with the denominator next to it — "over 16791 jobs". The "no data" guard (present in
   * `littleSystemCheck`) was missing here, `wGap` kept its initial −1 and
   * passed the threshold.
   */
  it('очередь пуста всегда → «нет данных», а не ✅ с невязкой −100%', () => {
    const r = reps(NET_EMPTYQ);
    const cs = littleStationChecks(r, flowCheck(r, sceneOf(NET_EMPTYQ)));
    const s2 = cs.find((c) => c.id === 'little-station-S2')!;
    // the scene is not degenerate: the station really serves thousands of jobs
    const served = r.reduce((a, x) => a + x.stations.find((s) => s.id === 'S2')!.served, 0);
    expect(served).toBeGreaterThan(10_000);
    expect(s2.status).toBe('n/a');
    expect(Number.isNaN(s2.gap)).toBe(true);
    expect(s2.text).not.toContain('✅');
    expect(s2.text).toContain('НЕ «сошлось»');
    // the neighbouring station is still computed honestly — the guard did not switch the law off entirely
    expect(cs.find((c) => c.id === 'little-station-S1')!.status).toBe('ok');
  });

  it('отрицательная невязка не имеет права проходить порог НИ НА ОДНОЙ строке', () => {
    const rep = balanceReport(NET_EMPTYQ, reps(NET_EMPTYQ));
    for (const c of rep.all) {
      if (c.status === 'ok') expect(c.gap).toBeGreaterThanOrEqual(0);
    }
  });

  it('λ станции берётся из ОКНА СВОЕЙ реплики, а не из первой', () => {
    // two replications with DIFFERENT windows: by reps[0].windowLen the second would give half the λ
    const a = mkRun({ windowLen: 1_000, stations: [mkStation({ id: 'S1', rho: 0.5, Lq: 1, Wq: 10, served: 100 })] });
    const b = mkRun({ windowLen: 2_000, stations: [mkStation({ id: 'S1', rho: 0.5, Lq: 1, Wq: 10, served: 200 })] });
    // both have λ=0.1 and Lq=λ·Wq=1 → the law matches EXACTLY
    const c = littleStationChecks([a, b], flowCheck([a], SCENE_PLAIN))[0]!;
    expect(c.status).toBe('ok');
    expect(c.gap).toBeLessThan(1e-9);
    // and if the window were taken from the first replication, the second would get λ=0.2 and a 50% residual
    expect(Math.abs(1 - (200 / 1_000) * 10) / Math.max(1, (200 / 1_000) * 10)).toBeCloseTo(0.5, 6);
  });
});

/* ══════════════ 7. THE NUMBER'S LABEL AND THE DENOMINATOR OF THE WORST REPLICATION ══════════════ */

describe('Ф51-Б4: «невязка» и «запас» — разные ярлыки, знаменатель от той же реплики', () => {
  it('при потерях число называется ЗАПАСОМ, а не невязкой', () => {
    const r = reps(NET_PATIENCE);
    const c = littleSystemCheck(r, flowCheck(r, sceneOf(NET_PATIENCE)), sceneOf(NET_PATIENCE));
    expect(c.gapKind).toBe('запас');
    expect(c.gap).toBeGreaterThan(0.1);
    // on an honest scene — an ordinary residual with a threshold
    const clean = balanceReport(NET_CLEAN, reps(NET_CLEAN)).little;
    expect(clean.gapKind).toBe('невязка');
    expect(Number.isFinite(clean.threshold)).toBe(true);
  });

  it('односторонняя форма ПРЯМО говорит, что в эту сторону она не детектор', () => {
    const r = reps(NET_PATIENCE);
    const c = littleSystemCheck(r, flowCheck(r, sceneOf(NET_PATIENCE)), sceneOf(NET_PATIENCE));
    expect(c.text).toContain('НЕ ДЕТЕКТОР');
    expect(c.text).toContain('монотонно');
    expect(c.text).toContain('Баланс WIP');
    // and this is NOT an empty promise: L inflated 1000-fold leaves it 🟡 while wip goes red
    const порча = r.map((x) => ({ ...x, Lsystem: x.Lsystem * 1_000 }));
    const scene = sceneOf(NET_PATIENCE);
    expect(littleSystemCheck(порча, flowCheck(порча, scene), scene).status).toBe('warn');
    expect(wipPlacementCheck(порча, scene).status).toBe('fail');
  });

  it('знаменатель называет ТУ ЖЕ реплику, чьи числа напечатаны рядом', () => {
    const r = reps(NET_CLEAN);
    const порча = r.map((x, i) => (i === 2 ? { ...x, Lsystem: x.Lsystem * 1.5 } : x));
    const c = littleSystemCheck(порча, flowCheck(порча, SCENE_PLAIN), SCENE_PLAIN);
    expect(c.basis).toContain('(№3)');
    expect(c.basis).toContain('ЭТОЙ реплики');
    // and the departures number in the denominator is of one replication, not the sum of three
    const сумма = r.reduce((a, x) => a + x.departures, 0);
    expect(c.basis).not.toContain(String(сумма));
    expect(c.basis).toContain(String(r[2]!.departures));
  });
});

/* ══════════════ 8. COVERAGE ANDON ══════════════ */

describe('Ф51-Б4: чего витрина НЕ проверяет — сказано вслух', () => {
  it('вытеснение названо непокрытым, пока ручки нет в конструкторе', () => {
    const a = coverageAndon(NET_CLEAN);
    expect(a.length).toBeGreaterThan(0);
    expect(a.join(' ')).toContain('Вытеснение');
    expect(a.join(' ')).toContain('не покрыто');
  });

  it('появится ручка `preemption` — андон станет КРАСНЫМ сам', () => {
    const сВытеснением = {
      ...NET_CLEAN,
      stations: [{ ...NET_CLEAN.stations[0]!, preemption: 'resume' } as never],
    } as SandboxNet;
    const a = coverageAndon(сВытеснением).join(' ');
    expect(a).toContain('🔴');
    expect(a).toContain('НЕ ПОКРЫТО');
    expect(a).toContain('S1');
  });

  it('андон доезжает до отчёта', () => {
    expect(balanceReport(NET_CLEAN, reps(NET_CLEAN)).andon.length).toBeGreaterThan(0);
  });
});

/* ══════════════ 9. THE ρ BAND ══════════════ */

describe('Ф51-Б4: полоса неопределённости ρ откалибрована ЗАМЕРОМ', () => {
  /**
   * The previous threshold caption ("on drained scenes the maximum is 0.978, the threshold
   * 0.995 touches none") was made WITHOUT the ρ=1 scene and is refuted by measurement.
   */
  it('КАЛИБРОВКА ρ: честные сцены ниже 0.95, сцена λ=1.0 — вся выше', () => {
    const честные: SandboxNet[] = [NET_CLEAN, NET_PATIENCE, NET_ROPE, NET_BLOCK, NET_RETRY5, NET_SHIFTS];
    let maxЧестных = 0;
    for (const net of честные) {
      for (const seed of [1, 42, 777]) {
        for (const r of reps(net, 3, seed)) {
          for (const s of r.stations) if (Number.isFinite(s.rho)) maxЧестных = Math.max(maxЧестных, s.rho);
        }
      }
    }
    let minКритической = 1;
    for (const seed of [1, 7, 42, 101, 777, 2024]) {
      for (const r of reps(NET_RHO1, 3, seed)) {
        for (const s of r.stations) minКритической = Math.min(minКритической, s.rho);
      }
    }
    // MEASURED: honest ≤ 0.9108, λ=1.0 ≥ 0.9643 — the 0.95 threshold lies in the gap
    expect(maxЧестных).toBeLessThan(RHO_UNRELIABLE);
    expect(minКритической).toBeGreaterThan(RHO_UNRELIABLE);
    // and the previous single threshold did NOT split this gap
    expect(minКритической).toBeLessThan(SATURATED_RHO);
  });

  it('на λ=1.0 вердикт станции ОДИН И ТОТ ЖЕ на всех сидах (раньше скакал)', () => {
    for (const seed of [1, 7, 42, 101, 777, 2024]) {
      const r = reps(NET_RHO1, 3, seed);
      const c = littleStationChecks(r, flowCheck(r, sceneOf(NET_RHO1)))[0]!;
      expect(c.status, `seed ${seed}`).toBe('warn');
      expect(c.status, `seed ${seed}`).not.toBe('ok');
    }
  });

  it('на честной ρ=0.8 полоса не срабатывает — гард не съел здоровую сцену', () => {
    const r = reps(NET_CLEAN);
    expect(littleStationChecks(r, flowCheck(r, SCENE_PLAIN))[0]!.status).toBe('ok');
  });
});
