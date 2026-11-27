/**
 * Locks of the balance (convergence) panel.
 *
 * WHAT IS LOCKED HERE (and why this way):
 *
 * 1. THRESHOLDS — AS NUMBERS, and not "by taste" but by measurement: the calibration test runs
 *    the real engine on DISTINGUISHING scenes and requires honest scenes
 *    to lie BELOW the threshold and breaking ones ABOVE. The threshold must stand between the bands,
 *    otherwise it separates nothing.
 * 2. THE TEXT, not only the number: the panel is not covered by component tests
 *    (`environment: 'node'`), so the verdict is a pure function, and ITS text
 *    is locked. The wording "not applicable + reason" is part of the contract, not
 *    decoration.
 * 3. EVERY CONJUNCT of a branch — by its own scene: `fork && dlq` is checked in three
 *    combinations, because mutating one half of `A && B` gives a green proof
 *    when the other half is bare.
 * 4. THE PANEL AS A DETECTOR: the detector test takes a REAL run and corrupts
 *    one counter in it — exactly as an engine bug would — and
 *    requires the balance to go red. This is the executable form of the requirement.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult, type StationMetrics } from '@ops/core';
import { toNetworkCfg, type SandboxNet } from './sandbox.js';
import {
  FLOW_TOL, LITTLE_TOL, WIP_COHERENCE_MAX, SATURATED_RHO, RHO_UNRELIABLE, WIP_PLACEMENT_TOL,
  relGap, flowTerms, sceneOf, flowCheck, littleSystemCheck, littleStationChecks,
  conservationLawCheck, balanceReport, balanceHeadline, measuredWqByClass,
} from './balance.js';

/* ─────────────── scenes and the run ─────────────── */

const WARMUP = 1_000;
const HORIZON = 8_000;

function reps(net: SandboxNet, r = 3): RunResult[] {
  const out: RunResult[] = [];
  for (let i = 0; i < r; i++) {
    out.push(simulate(toNetworkCfg(net), {
      seed: 42, replication: i, warmup: WARMUP, horizon: HORIZON,
      telemetry: { bucket: (HORIZON - WARMUP) / 100 },
    }));
  }
  return out;
}

/** ρ≈0.8, one station: a drained stationary scene without losses. */
const NET_CLEAN: SandboxNet = {
  source: { lambda: 0.8, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
/** ρ=1.15: the system is NOT drained, the queue grows for the whole run. */
const NET_OVERLOAD: SandboxNet = {
  source: { lambda: 1.15, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
/** patience: some jobs leave without being served — Wq is over those SERVED. */
const NET_PATIENCE: SandboxNet = {
  source: { lambda: 0.95, cv: 1, patienceMean: 2 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};
/** a tandem with two classes: the quantities differ along EVERY axis (τ, cv, share, priority, station). */
const NET_CLASSES: SandboxNet = {
  source: {
    lambda: 0.55, cv: 1,
    classes: [
      { id: 'vip', share: 0.35, priority: 1, serviceMean: 0.4, serviceCv: 0.7 },
      { id: 'обычный', share: 0.65, priority: 2, serviceMean: 1.6, serviceCv: 1.4 },
    ],
  },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.8, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
  ],
};
/** assembly: branches with DIFFERENT times so that the barrier does not wait symmetrically. */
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
/** retry + DLQ onto a finite buffer: there are losses, there is no assembly. */
const NET_DLQ: SandboxNet = {
  source: { lambda: 0.9, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1, retry: { maxAttempts: 2, backoff: { kind: 'const', delay: 0.5 } } }] },
    { id: 'S2', serviceMean: 1.0, serviceCv: 1, servers: 1, inputCap: 2, out: [{ to: 'SINK', prob: 1 }] },
  ],
};

/* ─────────────── synthetic data for branches the honest engine does not produce ─────────────── */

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

/* ─────────────────────────── THRESHOLDS ─────────────────────────── */

describe('Ф51-Б4 пороги названы числом', () => {
  it('значения порогов зафиксированы (менять — только вместе с замером)', () => {
    expect(FLOW_TOL).toBe(0.01);
    expect(LITTLE_TOL).toBe(0.03);
    expect(WIP_COHERENCE_MAX).toBe(1);
    expect(SATURATED_RHO).toBe(0.995);
    // the placement law has ITS OWN threshold, not one borrowed from Little,
    // and the ρ uncertainty band is a separate number
    expect(WIP_PLACEMENT_TOL).toBe(0.005);
    expect(RHO_UNRELIABLE).toBe(0.95);
  });

  it('КАЛИБРОВКА: честные сцены НИЖЕ порога, ломающие — ВЫШЕ (порог между полосами)', () => {
    // an honest scene: drained, no losses
    const clean = balanceReport(NET_CLEAN, reps(NET_CLEAN));
    expect(clean.flow.gap).toBeLessThan(FLOW_TOL);
    expect(clean.little.gap).toBeLessThan(LITTLE_TOL);
    expect(clean.flow.status).toBe('ok');
    expect(clean.little.status).toBe('ok');
    expect(clean.stations[0]!.status).toBe('ok');
    // and it is NOT degenerate: the numbers are noticeably non-zero
    expect(flowTerms(reps(NET_CLEAN)[0]!).arrivals).toBeGreaterThan(4_000);
    expect(clean.stations[0]!.gap).toBeLessThan(LITTLE_TOL);

    // a breaking scene: the same topology but ρ=1.15 — the residual is an order of magnitude above the threshold
    const over = balanceReport(NET_OVERLOAD, reps(NET_OVERLOAD));
    expect(over.flow.gap).toBeGreaterThan(0.10);
    expect(over.little.gap).toBeGreaterThan(0.10);
    // exactly the threshold lies between the bands
    expect(clean.flow.gap).toBeLessThan(over.flow.gap / 10);
    expect(clean.little.gap).toBeLessThan(over.little.gap / 10);
  });

  it('КАЛИБРОВКА: сцена с уходами даёт невязку Литтла в десятки процентов', () => {
    const r = reps(NET_PATIENCE);
    const worst = Math.max(...r.map((x) => relGap(x.Lsystem, x.throughput * x.leadMean)));
    // measured: 16.9…18.2% — an order of magnitude above the 3% threshold
    expect(worst).toBeGreaterThan(0.10);
    expect(worst).toBeLessThan(0.40);
  });
});

/* ─────────────────────────── FLOW BALANCE ─────────────────────────── */

describe('Ф51-Б4 баланс потока', () => {
  it('на честной сцене сходится и печатает СЛАГАЕМЫЕ, а не только вердикт', () => {
    const c = flowCheck(reps(NET_CLEAN), SCENE_PLAIN);
    expect(c.status).toBe('ok');
    expect(c.text).toContain('✅ сходится');
    expect(c.text).toMatch(/\d+ = \d+ \+ 0 \+ 0 \+ 0 \+ Δ/);
    // the denominator is named: how many jobs and how many replications stand behind the number
    expect(c.basis).toContain('худшая из 3 реплик');
    expect(c.basis).toContain('вошло');
    expect(c.basis).toContain('среднее число в системе');
  });

  it('невязка считается по ХУДШЕЙ реплике, а не по сумме (иначе знаки гасят друг друга)', () => {
    // two replications with opposite Δ: the sum would give 0, the worst — 20%
    const плюс = mkRun({ arrivals: 1_000, departures: 800, Lsystem: 500 });
    const минус = mkRun({ arrivals: 1_000, departures: 1_200, Lsystem: 500 });
    const c = flowCheck([плюс, минус], SCENE_PLAIN);
    expect(c.gap).toBeCloseTo(0.2, 6);
    expect(c.status).not.toBe('ok');
  });

  it('НЕ дренирована ≠ ошибка: рост WIP, согласованный с замером L, — это 🟡, а не 🔴', () => {
    const c = flowCheck(reps(NET_OVERLOAD), SCENE_PLAIN);
    expect(c.status).toBe('warn');
    expect(c.text).toContain('НЕ дренирована');
    expect(c.text).toContain('НЕ ошибка учёта');
    // both sides of the reconciliation are named: how many settled and what mean is needed for that
    expect(c.text).toMatch(/осело \d+ заявок/);
    expect(c.text).toMatch(/обязано быть ≥ \d/);
  });

  it('🔴 когда счётчики противоречат ЗАМЕРУ WIP: Δ большое при крошечном L', () => {
    // 500 jobs "settled" at a mean in system of 1.0 — there was nowhere to accumulate them
    const r = mkRun({ arrivals: 5_000, departures: 4_500, Lsystem: 1.0 });
    const c = flowCheck([r], SCENE_PLAIN);
    expect(c.status).toBe('fail');
    expect(c.text).toContain('РАСХОДИТСЯ');
    expect(c.text).toContain('ошибка УЧЁТА');
    expect(c.gap).toBeCloseTo(0.1, 6);
  });

  it('граница когерентности проходит ровно по |Δ|/(2·L) = 1 (порог, а не вкус)', () => {
    // Δ = 400, L = 200 → exactly 200 needed = 200 measured → not yet an error
    const наГранице = flowCheck([mkRun({ arrivals: 5_000, departures: 4_600, Lsystem: 200 })], SCENE_PLAIN);
    expect(наГранице.status).toBe('warn');
    // the same Δ with L one percent smaller — already an error
    const заГранью = flowCheck([mkRun({ arrivals: 5_000, departures: 4_600, Lsystem: 198 })], SCENE_PLAIN);
    expect(заГранью.status).toBe('fail');
  });

  it('все слагаемые участвуют: ушли / отказ / DLQ / проваленная сборка', () => {
    const t = flowTerms(mkRun({
      arrivals: 1_000, departures: 500, abandoned: 200, dropped: 150, dlqCount: 100,
      forkJoin: { branchesCreated: 0, assembled: 0, abortedParents: 50, orphanBranches: 0, lateBranches: 0 },
    }));
    expect(t.delta).toBe(0);
    expect(t.abandoned).toBe(200);
    expect(t.dropped).toBe(150);
    expect(t.dlq).toBe(100);
    expect(t.abortedParents).toBe(50);
    // the mutation "forget a term" must break the balance: we remove those who left
    const без = flowTerms(mkRun({ arrivals: 1_000, departures: 500, dropped: 150, dlqCount: 100 }));
    expect(без.delta).toBe(250);
  });

  it('КОНЪЮНКТ 1/3: сборка + DLQ → закон объявляет себя неприменимым и НАЗЫВАЕТ причину', () => {
    const r = mkRun({ dlqCount: 5, dlq: [{ id: 'DLQ', count: 5 }] });
    const c = flowCheck([r], sceneOf(NET_FORK));
    expect(c.status).toBe('n/a');
    expect(Number.isNaN(c.gap)).toBe(true);
    expect(c.text).toContain('НЕПРИМЕНИМ');
    expect(c.text).toContain('ветви');
  });

  it('КОНЪЮНКТ 2/3: сборка БЕЗ DLQ — закон считается (на голой половине зелени не будет)', () => {
    const c = flowCheck(reps(NET_FORK), sceneOf(NET_FORK));
    expect(c.status).toBe('ok');
    expect(Number.isFinite(c.gap)).toBe(true);
  });

  it('КОНЪЮНКТ 3/3: DLQ БЕЗ сборки — закон считается и DLQ входит слагаемым', () => {
    const c = flowCheck(reps(NET_DLQ), sceneOf(NET_DLQ));
    expect(c.status).toBe('ok');
    const t = flowTerms(reps(NET_DLQ)[0]!);
    expect(t.dlq).toBeGreaterThan(100);
    expect(c.text).toContain(`+ ${t.dlq}`);
  });

  it('нет данных — это NaN и ПОДПИСЬ, а не ноль', () => {
    const пусто = flowCheck([], SCENE_PLAIN);
    expect(пусто.status).toBe('n/a');
    expect(Number.isNaN(пусто.gap)).toBe(true);
    expect(пусто.text).toContain('▶ Прогон');

    const ноль = flowCheck([mkRun({ arrivals: 0, departures: 0 })], SCENE_PLAIN);
    expect(ноль.status).toBe('n/a');
    expect(Number.isNaN(ноль.gap)).toBe(true);
    expect(ноль.text).toContain('НИ ОДНОЙ заявки');
    expect(ноль.text).toContain('сходиться нечему');
  });

  it('ждущие ВНЕ системы (верёвка) названы отдельно — иначе их не видно нигде', () => {
    const r = mkRun({
      hold: [{ source: 'SRC', offered: 1_200, held: 300, heldTime: 10, heldMean: 2, heldAtEnd: 17 }],
    });
    const c = flowCheck([r], SCENE_PLAIN);
    expect(c.text).toContain('17');
    expect(c.text).toContain('верёвка');
  });
});

/* ─────────────────────────── LITTLE ─────────────────────────── */

describe('Ф51-Б4 Литтл по системе', () => {
  it('сходится на дренированной сцене без потерь — и называет ОБА числа', () => {
    const r = reps(NET_CLEAN);
    const c = littleSystemCheck(r, flowCheck(r, SCENE_PLAIN), SCENE_PLAIN);
    expect(c.status).toBe('ok');
    expect(c.text).toMatch(/L=\d+\.\d+ против λ·W=\d+\.\d+/);
    expect(c.basis).toContain('ДОШЕДШИМ до выхода');
  });

  it('при УХОДАХ полная форма объявляется неприменимой, знаменатели названы числами', () => {
    const r = reps(NET_PATIENCE);
    const c = littleSystemCheck(r, flowCheck(r, sceneOf(NET_PATIENCE)), sceneOf(NET_PATIENCE));
    expect(c.status).toBe('warn');
    expect(c.text).toContain('в ПОЛНОЙ форме неприменим');
    expect(c.text).toContain('знаменатели разные');
    expect(c.text).toContain('L ≥ λ·W');
    expect(c.basis).toContain('мимо W прошли');
    // the margin is positive: lost jobs add time but give no output
    expect(c.gap).toBeGreaterThan(0.10);
  });

  it('ослабленная форма ЛОВИТ переворот: L меньше λ·W при потерях — это 🔴', () => {
    const плохо = mkRun({
      arrivals: 1_000, departures: 700, abandoned: 300, Lsystem: 1.0,
      throughput: 0.7, leadMean: 3.0, // λ·W = 2.1 ≫ L = 1.0
    });
    const c = littleSystemCheck([плохо], flowCheck([плохо], SCENE_PLAIN), SCENE_PLAIN);
    expect(c.status).toBe('fail');
    expect(c.text).toContain('ОСЛАБЛЕННАЯ');
    expect(c.text).toContain('обязаны увеличивать L');
  });

  it('при отказе НА ВХОДЕ нулевой запас объясняется, а не выдаётся за поломку', () => {
    const net: SandboxNet = {
      source: { lambda: 1.0, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 4, out: [{ to: 'SINK', prob: 1 }] }],
    };
    const r = reps(net);
    const c = littleSystemCheck(r, flowCheck(r, sceneOf(net)), sceneOf(net));
    expect(c.status).toBe('warn');
    expect(c.text).toContain('отбитая НА ВХОДЕ');
    expect(r.every((x) => x.dropped > 100)).toBe(true);
  });

  it('НЕдренированная система: закон объявляет себя неприменимым по ОКНУ, а не «моделью»', () => {
    const r = reps(NET_OVERLOAD);
    const c = littleSystemCheck(r, flowCheck(r, SCENE_PLAIN), SCENE_PLAIN);
    expect(c.status).toBe('warn');
    expect(c.text).toContain('не дренирована');
    expect(c.text).toContain('СТАЦИОНАРНОЙ');
    expect(c.text).toContain('ошибкой модели нельзя');
  });

  it('🔴 расхождение БЕЗ объяснимой причины: потерь нет, поток сошёлся, а числа врозь', () => {
    const r = mkRun({ arrivals: 1_000, departures: 1_000, Lsystem: 5, throughput: 1, leadMean: 2 });
    const c = littleSystemCheck([r], flowCheck([r], SCENE_PLAIN), SCENE_PLAIN);
    expect(c.status).toBe('fail');
    expect(c.text).toContain('РАСХОДИТСЯ');
    expect(c.text).toContain('Объяснить нечем');
    expect(c.gap).toBeCloseTo(0.6, 6);
  });

  it('никто не дошёл до выхода → NaN и подпись, а не «мгновенно»', () => {
    const r = mkRun({ departures: 0, throughput: 0, leadMean: NaN, Lsystem: 3 });
    const c = littleSystemCheck([r], flowCheck([r], SCENE_PLAIN), SCENE_PLAIN);
    expect(c.status).toBe('n/a');
    expect(Number.isNaN(c.gap)).toBe(true);
    expect(c.text).toContain('НИ ОДНА заявка');
  });
});

describe('Ф51-Б4 Литтл по станциям', () => {
  it('на каждой станции своя строка, и обе сходятся на тандеме с классами', () => {
    const r = reps(NET_CLASSES);
    const cs = littleStationChecks(r, flowCheck(r, sceneOf(NET_CLASSES)));
    expect(cs.map((c) => c.id)).toEqual(['little-station-S1', 'little-station-S2']);
    expect(cs.every((c) => c.status === 'ok')).toBe(true);
    // the scene is NOT degenerate: the stations have different Lq
    const lq = r[0]!.stations.map((s) => s.Lq);
    expect(Math.abs(lq[0]! - lq[1]!)).toBeGreaterThan(0.01);
  });

  it('УХОДЫ с очереди: Wq по дождавшимся — полная форма неприменима, оба знаменателя названы', () => {
    const r = reps(NET_PATIENCE);
    const c = littleStationChecks(r, flowCheck(r, sceneOf(NET_PATIENCE)))[0]!;
    expect(c.status).toBe('warn');
    expect(c.text).toContain('ДОЖДАВШИМСЯ');
    expect(c.text).toContain('не примиряет');
    expect(c.basis).toContain('ушли не дождавшись');
    expect(c.basis).toContain('ВЗЯТЫМ В ОБСЛУЖИВАНИЕ');
  });

  it('насыщенная станция (ρ ≥ 0.995) объявляет неприменимость по НАСЫЩЕНИЮ', () => {
    const r = reps(NET_OVERLOAD);
    const c = littleStationChecks(r, flowCheck(r, SCENE_PLAIN))[0]!;
    expect(c.status).toBe('warn');
    expect(c.text).toContain('насыщена');
    expect(r.every((x) => x.stations[0]!.rho >= SATURATED_RHO)).toBe(true);
  });

  /**
   * THREE bands, not two. The earlier lock held a single threshold 0.995 and claimed that
   * ρ=0.99 "is computed" — on the λ=1.0 scene this turned out to be the hole: the measured ρ̂ there
   * lies in 0.9643…1.0000, i.e. on both sides of 0.995, and the verdict flipped
   * with the seed. Now an explicit uncertainty band stands between "computed" and "saturated".
   */
  it('полосы ρ разделяются ТРЕМЯ порогами: 0.90 считается, 0.96 — не проверяем, 0.999 — насыщена', () => {
    // λ = served/window = 0.1; Lq = λ·Wq = 0.1·10 = 1 — the equality holds EXACTLY,
    // so the scenes are distinguished by ρ alone, not by fitted numbers
    const mk = (rho: number) => mkRun({
      stations: [mkStation({ id: 'S1', rho, Lq: 1, Wq: 10, served: 100 })], windowLen: 1_000,
    });
    const ниже = mk(0.90); const серёдка = mk(0.96); const выше = mk(0.999);
    const flowOk = flowCheck([ниже], SCENE_PLAIN);
    expect(littleStationChecks([ниже], flowOk)[0]!.status).toBe('ok');

    const mid = littleStationChecks([серёдка], flowOk)[0]!;
    expect(mid.status).toBe('warn');
    expect(mid.text).toContain('не отличает 0.95 от 1.00');
    expect(mid.text).not.toContain('насыщена');

    const hi = littleStationChecks([выше], flowOk)[0]!;
    expect(hi.status).toBe('warn');
    expect(hi.text).toContain('насыщена');

    // and the bands are DIFFERENT: the thresholds stand in the declared order
    expect(RHO_UNRELIABLE).toBeLessThan(SATURATED_RHO);
  });

  it('🔴 расхождение на станции без уходов и без насыщения', () => {
    // λ·Wq = 0.1·10 = 1 against Lq = 2 → a residual of exactly 50%
    const r = mkRun({ stations: [mkStation({ id: 'S1', rho: 0.5, Lq: 2, Wq: 10, served: 100 })], windowLen: 1_000 });
    const c = littleStationChecks([r], flowCheck([r], SCENE_PLAIN))[0]!;
    expect(c.status).toBe('fail');
    expect(c.text).toContain('РАСХОДИТСЯ');
    expect(c.gap).toBeCloseTo(0.5, 6);
  });

  it('станция без единого взятия в обслуживание → NaN и подпись', () => {
    const r = mkRun({ stations: [mkStation({ id: 'S1', served: 0, Wq: NaN, Lq: 0 })] });
    const c = littleStationChecks([r], flowCheck([r], SCENE_PLAIN))[0]!;
    expect(c.status).toBe('n/a');
    expect(Number.isNaN(c.gap)).toBe(true);
    expect(c.text).toContain('не ждут вовсе');
  });
});

/* ─────────────────────── CONSERVATION BY CLASS ─────────────────────── */

describe('Ф51-Б4 закон сохранения вынесен в общую витрину', () => {
  it('на двух классах считается и печатает ОБЕ стороны равенства', () => {
    const c = conservationLawCheck(NET_CLASSES, reps(NET_CLASSES));
    expect(c.status).toBe('ok');
    expect(c.basis).toContain('замер Σρ_k·Wq_k=');
    expect(c.basis).toContain('против инварианта');
    expect(c.basis).toContain('реплик с данными');
    expect(c.text).toMatch(/сходится|расхождение/);
  });

  it('классов НЕТ — закон говорит это вслух и указывает, где ручка', () => {
    const c = conservationLawCheck(NET_CLEAN, reps(NET_CLEAN));
    expect(c.status).toBe('n/a');
    expect(Number.isNaN(c.gap)).toBe(true);
    expect(c.text).toContain('НЕПРИМЕНИМ');
    expect(c.text).toContain('вырождается в одно');
    expect(c.text).toContain('SRC');
    expect(c.basis).toContain('классов у источника: 0');
  });

  it('ОДИН класс — тоже неприменим: сумма из одного слагаемого ничего не проверяет', () => {
    const один: SandboxNet = {
      source: { lambda: 0.6, cv: 1, classes: [{ id: 'один', share: 1, priority: 1, serviceMean: 1 }] },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
    };
    const c = conservationLawCheck(один, reps(один));
    expect(c.status).toBe('n/a');
    expect(c.text).toContain('всего один');
  });

  it('на сети со СБОРКОЙ эталона нет — отказ, а не число (и без падения)', () => {
    const форкКлассы: SandboxNet = {
      ...NET_FORK,
      source: {
        ...NET_FORK.source,
        classes: [
          { id: 'vip', share: 0.4, priority: 1, serviceMean: 0.3 },
          { id: 'обычный', share: 0.6, priority: 2, serviceMean: 0.9 },
        ],
      },
    };
    const c = conservationLawCheck(форкКлассы, reps(форкКлассы));
    expect(c.status).toBe('n/a');
    expect(c.text).toContain('НЕПРИМЕНИМ');
    expect(c.text).toContain('барьер');
  });

  it('Wq класса усредняется по репликациям С ДАННЫМИ, и их число возвращается', () => {
    const r = reps(NET_CLASSES);
    const m = measuredWqByClass(r, 'S1');
    expect(Object.keys(m.wq).sort()).toEqual(['vip', 'обычный'].sort());
    expect(m.repsWithData['vip']).toBe(3);
    expect(m.served['обычный']).toBeGreaterThan(m.served['vip']!);
    // a class without data → NaN, not zero
    const пусто = measuredWqByClass([mkRun({
      stations: [mkStation({ id: 'S1', byClass: [{ id: 'x', priority: 1, Wq: NaN, WqP95: NaN, served: 0 }] })],
    })], 'S1');
    expect(Number.isNaN(пусто.wq['x']!)).toBe(true);
    expect(пусто.repsWithData['x']).toBe(0);
  });
});

/* ─────────────────────── THE WHOLE PANEL ─────────────────────── */

describe('Ф51-Б4 витрина целиком', () => {
  it('шапка не выдаёт «неприменимо» за «всё хорошо»', () => {
    const ноль = balanceHeadline([
      { id: 'a', title: '', gap: NaN, gapKind: 'невязка', role: 'закон', threshold: NaN, status: 'n/a', text: '', basis: '' },
      { id: 'b', title: '', gap: NaN, gapKind: 'невязка', role: 'закон', threshold: NaN, status: 'warn', text: '', basis: '' },
    ]);
    expect(ноль).toContain('НЕ «всё хорошо»');
    expect(ноль).toContain('0 из 2');

    const плохо = balanceHeadline([
      { id: 'a', title: '', gap: 0.5, gapKind: 'невязка', role: 'закон', threshold: 0.01, status: 'fail', text: '', basis: '' },
      { id: 'b', title: '', gap: 0, gapKind: 'невязка', role: 'закон', threshold: 0.01, status: 'ok', text: '', basis: '' },
    ]);
    expect(плохо).toContain('ПРОТИВОРЕЧИТ СЕБЕ');
    expect(плохо).toContain('1 из 2');

    const хорошо = balanceHeadline([
      { id: 'a', title: '', gap: 0, gapKind: 'невязка', role: 'закон', threshold: 0.01, status: 'ok', text: '', basis: '' },
      { id: 'b', title: '', gap: NaN, gapKind: 'невязка', role: 'закон', threshold: NaN, status: 'n/a', text: '', basis: '' },
    ]);
    expect(хорошо).toContain('Сошлось 1 из 2');
    expect(хорошо).toContain('неприменимо 1');
  });

  it('отчёт собирает четыре закона + строку на каждую станцию, у КАЖДОЙ есть знаменатель', () => {
    const rep = balanceReport(NET_CLASSES, reps(NET_CLASSES));
    // 4 = flow + Little over the system + WIP PLACEMENT + conservation by class.
    // WIP placement was added later: the law had been written but not called,
    // so the panel did not go red on phantom work in progress (see balance-wip.test.ts).
    expect(rep.all).toHaveLength(3 + rep.stations.length + 1);
    expect(rep.all.map((c) => c.id)).toContain('wip-placement');
    expect(rep.stations).toHaveLength(2);
    for (const c of rep.all) {
      expect(c.title.length).toBeGreaterThan(8);
      expect(c.text.length).toBeGreaterThan(20);
      expect(c.basis.length).toBeGreaterThan(8);
    }
    expect(rep.headline).toContain('знаменатель');
  });

  it('без прогона витрина зовёт нажать ▶ Прогон, а не показывает пустоту', () => {
    const rep = balanceReport(NET_CLEAN, []);
    expect(rep.flow.status).toBe('n/a');
    expect(rep.little.text).toContain('▶ Прогон');
    expect(rep.conservation.text).toContain('▶ Прогон');
    expect(rep.stations).toHaveLength(0);
  });

  it('сцена читается из СЕТИ: признаки применимости не выдумываются на месте', () => {
    expect(sceneOf(NET_FORK).hasFork).toBe(true);
    expect(sceneOf(NET_CLEAN).hasFork).toBe(false);
    expect(sceneOf(NET_PATIENCE).lossyNet).toBe(true);
    expect(sceneOf(NET_DLQ).lossyNet).toBe(true);
    expect(sceneOf(NET_CLEAN).lossyNet).toBe(false);
    expect(sceneOf(NET_CLASSES).hasClasses).toBe(true);
    expect(sceneOf(NET_CLEAN).sourceCv).toBe(1);
  });

  it('relGap: 0 против 0 — это НЕТ ДАННЫХ (NaN), а не «сошлось»', () => {
    expect(Number.isNaN(relGap(0, 0))).toBe(true);
    expect(Number.isNaN(relGap(NaN, 1))).toBe(true);
    expect(relGap(2, 1)).toBeCloseTo(0.5, 9);
    expect(relGap(1, 2)).toBeCloseTo(0.5, 9);
  });
});

/* ─────────────────────── DETECTOR ─────────────────────── */

describe('Ф51-Б4 витрина как ДЕТЕКТОР ошибок учёта', () => {
  /**
   * We take a REAL run and corrupt exactly one counter in it — the way
   * an engine bug would. The panel must go red. This is the executable
   * requirement: "a mutation breaks the balance before a unit lock does".
   */
  it('ушедшие по нетерпению перестали считаться → баланс краснеет', () => {
    const честно = reps(NET_PATIENCE);
    expect(flowCheck(честно, sceneOf(NET_PATIENCE)).status).toBe('ok');
    const порча = честно.map((r) => ({ ...r, abandoned: 0 }));
    const c = flowCheck(порча, sceneOf(NET_PATIENCE));
    expect(c.status).toBe('fail');
    expect(c.text).toContain('ошибка УЧЁТА');
    // and the residual is not "on the edge" but several-fold: ~1800 settled at L≈1.2
    expect(c.gap).toBeGreaterThan(0.2);
  });

  it('заявка посчитана на входе дважды → баланс краснеет', () => {
    const порча = reps(NET_CLEAN).map((r) => ({ ...r, arrivals: Math.round(r.arrivals * 1.05) }));
    const c = flowCheck(порча, SCENE_PLAIN);
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(FLOW_TOL);
  });

  it('интеграл числа в системе занижен на 10% → Литтл краснеет, баланс остаётся зелёным', () => {
    const порча = reps(NET_CLEAN).map((r) => ({ ...r, Lsystem: r.Lsystem * 0.9 }));
    const flow = flowCheck(порча, SCENE_PLAIN);
    expect(flow.status).toBe('ok'); // the counters are intact — their law is not supposed to catch this
    const c = littleSystemCheck(порча, flow, SCENE_PLAIN);
    expect(c.status).toBe('fail');
    expect(c.text).toContain('Объяснить нечем');
    expect(c.gap).toBeGreaterThan(LITTLE_TOL);
  });

  it('ожидания на станции завышены на 8% → станционный Литтл краснеет', () => {
    const порча = reps(NET_CLEAN).map((r) => ({
      ...r,
      stations: r.stations.map((s) => ({ ...s, Wq: s.Wq * 1.08 })),
    }));
    const c = littleStationChecks(порча, flowCheck(порча, SCENE_PLAIN))[0]!;
    expect(c.status).toBe('fail');
    expect(c.gap).toBeGreaterThan(LITTLE_TOL);
  });
});
