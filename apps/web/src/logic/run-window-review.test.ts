/**
 * Locks for defects found by an adversarial review of the run window feature.
 *
 * Every scene here is a verbatim repro, reproduced before the fix.
 * The locks are kept apart from `run-window.test.ts` on purpose: that file checks
 * that the window WORKS, this one — that it does not lie in the three places where it did.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  useSandboxStore, SANDBOX_DEFAULTS, MIN_OBSERVATIONS, STATION_TAIL_MIN,
} from '../sandbox-store.js';
import { validateSandbox } from './sandbox.js';
import { CHALLENGE_RUN, CHALLENGES } from './sandbox-challenges.js';

const S = () => useSandboxStore.getState();
const toDefaults = (): void => {
  S().reset();
  useSandboxStore.setState({
    warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon, result: null,
    // automatic precision top-up is not the subject of this file (precision/rep-pool/compare-auto/ops-run guard it): with it a store
    // run takes ~4 s and exceeds the 15 s threshold under the load of a full test run
    autoPrecision: false,
  });
};

describe('HIGH-3: окно нельзя сменить ПОСРЕДИ чанкованного прогона', () => {
  beforeEach(toDefaults);

  it('🔴 репро ревью: стор 3000/10000 против шапки 1000/8000 под «✅ Прогон готов»', async () => {
    const p = S().run(); // deliberately no await: the run proceeds replication by replication through macrotasks
    S().setRunWindow(3_000, 10_000);
    await p;

    const st = S();
    // the window did NOT change: the setter rejected the call while the run was in progress
    expect(st.warmup).toBe(1_000);
    expect(st.horizon).toBe(8_000);
    // and above all — the result header matches what is in the store
    expect(st.result!.meta.warmup).toBe(st.warmup);
    expect(st.result!.meta.horizon).toBe(st.horizon);
  });

  it('отказ НАЗЫВАЕТ причину, а не молчит', async () => {
    const p = S().run();
    S().setRunWindow(3_000, 10_000);
    const msgWhileRunning = S().message;
    await p;
    expect(msgWhileRunning).toContain('Идёт расчёт');
    // after the run the same call goes through — the ban is temporary, not permanent
    S().setRunWindow(3_000, 10_000);
    expect(S().warmup).toBe(3_000);
  });
});

describe('HIGH-4: вердикт смотрит на НАБЛЮДЕНИЯ, а не на длину окна', () => {
  beforeEach(toDefaults);

  it('🔴 репро ревью: окно 100 при λ=0.001 → ноль дошедших, и это НЕ «✅ готов»', async () => {
    S().setSource({ lambda: 0.001 });
    S().setRunWindow(0, 100);
    await S().run();

    const observed = S().result!.ctx.reps.reduce((a, r) => a + r.leadTimes.length, 0);
    expect(observed).toBe(0); // this is that very scene: there really is nothing to measure on
    expect(S().message).not.toContain('✅');
    expect(S().message).toContain('Мерить не на чем');
    // and the text contains a NUMBER, not "too little data"
    expect(S().message).toMatch(/дошло 0 заявок/);
  });

  it('граница порога: ниже — предупреждение, выше — обычный вердикт', async () => {
    // λ is chosen so that observations are few but not zero
    S().setSource({ lambda: 0.01 });
    S().setRunWindow(0, 100);
    await S().run();
    const few = S().result!.ctx.reps.reduce((a, r) => a + r.leadTimes.length, 0) / S().result!.ctx.reps.length;
    expect(few).toBeLessThan(MIN_OBSERVATIONS);
    expect(S().message).toContain('Мерить не на чем');

    toDefaults();
    await S().run();
    const many = S().result!.ctx.reps.reduce((a, r) => a + r.leadTimes.length, 0) / S().result!.ctx.reps.length;
    expect(many).toBeGreaterThan(MIN_OBSERVATIONS);
    expect(S().message).toContain('✅ Прогон готов');
  });
});

describe('MED-6: ↺ Сброс возвращает и окно прогона', () => {
  beforeEach(toDefaults);

  it('после сброса прогрев и горизонт — дефолтные, а не чужие', () => {
    S().setRunWindow(2_850, 9_850);
    expect(S().warmup).toBe(2_850);
    S().reset();
    expect(S().warmup).toBe(SANDBOX_DEFAULTS.warmup);
    expect(S().horizon).toBe(SANDBOX_DEFAULTS.horizon);
  });
});

describe('HIGH-2: гейт сдачи челленджа мерит СВОЁ окно, а не окно конструктора', () => {
  beforeEach(toDefaults);

  it('🔴 репро ревью: растянутое окно не даёт ложного отказа сдачи', { timeout: 120_000 }, async () => {
    S().startChallenge('c1-tandem-cheap');
    // the builder window is four times longer — the submission still runs on CHALLENGE_RUN
    S().setRunWindow(0, 30_000);
    await S().submitChallenge();
    expect(S().message).not.toContain('слишком тяжёлая');
    expect(S().challengeResult).not.toBeNull();
  });

  /**
   * ⏱ An explicit timeout instead of the default 5 s: the test makes TWO full challenge submissions
   * (each with R=100 hidden replications), which is expensive by construction, not because of
   * slow code. Under parallel load it honestly did not fit —
   * the check cannot be reduced to one submission, its whole point is COMPARING two.
   */
  it('и сжатое окно не снимает защиту от фриза: гейт от него не зависит', { timeout: 60_000 }, async () => {
    S().startChallenge('c1-tandem-cheap');
    S().setRunWindow(0, 100);
    await S().submitChallenge();
    // the verdict is obtained on ITS OWN window — the same as with any builder window
    expect(S().challengeResult).not.toBeNull();
    const passRate = S().challengeResult!.passRate;
    S().setRunWindow(0, 30_000);
    await S().submitChallenge();
    expect(S().challengeResult!.passRate).toBe(passRate);
  });
});

describe('🔴 РЕВЬЮ-2 (BLOCKER): окно защищено у ВСЕХ длинных операций, а не у run()', () => {
  beforeEach(toDefaults);

  /**
   * The earlier guard looked only at `running`, but there are three long operations. So the lock
   * checks the INVARIANT — "a result computed on a different window is not stored" —
   * rather than a particular flag: a path that tomorrow forgets to set
   * its flag must still hit the check on the way out.
   */
  it('кривая: смена окна во время расчёта — сеттер отвергнут', { timeout: 120_000 }, async () => {
    const p = S().buildCurve('S1');
    expect(S().curveRunning).toBe(true);   // the scene is not degenerate: the computation really is running
    S().setRunWindow(3_000, 10_000);
    const msgWhileBusy = S().message;
    await p;
    expect(msgWhileBusy).toContain('Идёт расчёт');
    expect(S().warmup).toBe(1_000);        // the window did not move
    expect(S().curve).not.toBeNull();      // and the computation completed honestly
  });

  it('артефакт решения: то же самое', { timeout: 120_000 }, async () => {
    await S().run(); // the artifact needs a computed run, otherwise it does not start
    const p = S().buildDecisionArtifact();
    expect(S().decisionRunning, 'сцена вырождена: артефакт не начался').toBe(true);
    S().setRunWindow(4_000, 12_000);
    const msgWhileBusy = S().message;
    await p;
    expect(msgWhileBusy).toContain('Идёт расчёт');
    expect(S().warmup).toBe(1_000);
  });

  it('🔴 проверка НА ВЫХОДЕ ловит путь, который не выставил флаг', { timeout: 120_000 }, async () => {
    // simulate a "forgotten flag": change the window directly in the store during the computation,
    // bypassing setRunWindow — exactly how a future operation without a guard would behave
    const p = S().buildCurve('S1');
    useSandboxStore.setState({ warmup: 3_000, horizon: 10_000 });
    await p;
    expect(S().curve).toBeNull();          // the result of a foreign window was NOT stored
    expect(S().message).toContain('Окно прогона изменилось');
  });
});

describe('🔴 РЕВЬЮ-2 (MED): «мерить не на чем» переживает следующий клик', () => {
  beforeEach(toDefaults);

  it('признак едет с РЕЗУЛЬТАТОМ, а не только в статус-строке', { timeout: 120_000 }, async () => {
    S().setSource({ lambda: 0.01 });
    S().setRunWindow(0, 100);
    await S().run();

    const scarce = S().result!.scarce;
    expect(scarce).not.toBeNull();
    expect(scarce!.observed).toBeGreaterThanOrEqual(0);
    expect(scarce!.perReplication).toBeLessThan(scarce!.threshold);
    expect(S().message).toContain('Мерить не на чем');

    // repro: a neighbouring button overwrites the message with its own
    await S().buildCurve('S1');
    expect(S().message).not.toContain('Мерить не на чем'); // the message really is gone
    expect(S().result!.scarce).not.toBeNull();             // but the flag stays with the data
  });

  it('на честном прогоне признака НЕТ — предупреждение не должно стать фоном', async () => {
    await S().run();
    expect(S().result!.scarce).toBeNull();
    expect(S().message).toContain('✅ Прогон готов');
  });
});

describe('🔴 РЕВЬЮ-2 (HIGH): сдача челленджа не блокируется окном конструктора', () => {
  beforeEach(toDefaults);

  it('растянутое окно не гасит кнопку: бюджет считается по СДАЧНОМУ окну', { timeout: 120_000 }, async () => {
    S().startChallenge('c1-tandem-cheap');
    // measured: at R=50 the button went dark from horizon ≈25 040
    S().setReplications(50);
    S().setRunWindow(1_000, 30_000);

    // what the button reads: errors for the SUBMISSION window, not the builder's
    const forSubmit = validateSandbox(S().net, {
      horizon: CHALLENGE_RUN.horizon, replications: CHALLENGES[0]!.hiddenSeeds,
    }).filter((i) => i.severity === 'error');
    expect(forSubmit).toHaveLength(0);

    // meanwhile the builder window really is heavy — the scene is not degenerate
    const forBuilder = S().issues.filter((i) => i.severity === 'error');
    expect(forBuilder.length).toBeGreaterThan(0);

    // and the submission itself goes through
    await S().submitChallenge();
    expect(S().challengeResult).not.toBeNull();
  });
});

describe('🔴 ХВОСТ-1: у гейта и у формы РАЗНЫЕ знаменатели, и это сказано', () => {
  beforeEach(toDefaults);

  it('репро ревью: 101 наблюдение на 50 реплик — форма считается, средние шумны', { timeout: 120_000 }, async () => {
    S().setSource({ lambda: 0.02 });
    S().setReplications(50);
    S().setRunWindow(0, 110);
    await S().run();

    const r = S().result!;
    expect(r.scarce).not.toBeNull();
    expect(r.scarce!.perReplication).toBeLessThan(MIN_OBSERVATIONS); // the gate fired
    // while the pooled sample is NOT a handful — and the flag tells them apart
    expect(r.scarce!.observed).toBeGreaterThan(MIN_OBSERVATIONS);
    expect(r.scarce!.affects).toBe('per-replication');
    // the distribution panel really built the shape from the pool
    expect(r.leadDist.n).toBe(r.scarce!.observed);
  });

  it('когда мало И в пуле — приговор общий', async () => {
    S().setSource({ lambda: 0.001 });
    S().setRunWindow(0, 100);
    await S().run();
    expect(S().result!.scarce!.affects).toBe('both');
  });
});

describe('🔴 ХВОСТ-2: у станции есть свой знаменатель', () => {
  beforeEach(toDefaults);

  it('репро ревью: редкий маршрут — 🔴 мало наблюдений, а не «тут не ждут»', { timeout: 120_000 }, async () => {
    // SRC → MAIN → (0.1 %) RARE: a node with a handful of jobs against thousands on the main one
    const main = S().net.stations[0]!;
    S().addBranch(main.id);                    // a 50/50 branch…
    const rare = S().net.stations.find((x) => x.id !== main.id)!;
    const toRare = S().net.stations.find((x) => x.id === main.id)!
      .out.findIndex((e) => e.to === rare.id);
    S().setEdge(main.id, toRare, { prob: 0.001 });   // …becomes a rare route
    const toSink = S().net.stations.find((x) => x.id === main.id)!
      .out.findIndex((e) => e.to !== rare.id);
    S().setEdge(main.id, toSink, { prob: 0.999 });
    await S().run();

    const st = S().result!.perStation.find((x) => x.id === rare!.id)!;
    const mainSt = S().result!.perStation.find((x) => x.id === main!.id)!;
    expect(mainSt.served).toBeGreaterThan(1_000);   // the scene is not degenerate
    /**
     * THE EARLIER LOCK WAS SOFT — "less than 60". It also passed with a
     * threshold that does NOT FIRE on this scene: a measurement gave 7.4 served
     * at threshold 3, and the "⚠ few" mark was silent. Now the mark is required to
     * FIRE on the scene it was made for.
     */
    expect(st.served).toBeLessThan(STATION_TAIL_MIN);        // the mark lights up
    expect(mainSt.served).toBeGreaterThan(STATION_TAIL_MIN); // and on the main one it does not
    // the global flag is silent — the run as a whole is rich, and that is the point of the finding
    expect(S().result!.scarce).toBeNull();
  });

  it('на обычной станции число обслуженных есть и оно большое', async () => {
    await S().run();
    for (const st of S().result!.perStation) {
      expect(Number.isFinite(st.served)).toBe(true);
      expect(st.served).toBeGreaterThan(MIN_OBSERVATIONS);
    }
  });
});
