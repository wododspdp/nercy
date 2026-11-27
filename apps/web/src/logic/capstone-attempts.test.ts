/**
 * THE CAPSTONE USED TO BE BRUTE-FORCEABLE — A LOCK ON THE "AN ATTEMPT COSTS A SCENE" MECHANIC.
 *
 * Once "a failure does not lock the stage" was fixed, a wrong answer
 * stopped costing anything while the scenario stayed hard-wired (seed 90210 for forensics,
 * 71755 for defense, a single week for the clinic). There are six answer options —
 * so ≤6 clicks were GUARANTEED to pass a stage without computing anything. The trade-off
 * "dead end → infinite oracle" was neither named nor locked anywhere.
 *
 * This file locks the new mechanic (capstone.ts): the scene is burnt with every attempt,
 * passing requires STAGE_STREAK correct answers in a row, a mistake resets the streak and does NOT lock.
 * Every test carries a CONTROL on the old mechanic — otherwise "it got better" would be
 * a word, not a measurement.
 */
import { describe, it, expect } from 'vitest';
import {
  STAGE_STREAK, startSession, answerScene, sceneSeed, CAP_F_TASK,
  CAPSTONE_ID, CAPSTONE_STAGES, CAP_SHOCKS, capShock, initialProgress, advanceProgress,
  stageSession, sanitizeSession, type CapProgress, type StageSession,
} from './capstone.js';
import { CLINIC_F_TASK } from './capstone-clinic.js';
import { generateForensics, gradeForensics, deduceLiar, DASH_METRICS, generateSpot, gradeSpot, WS_STEPS, type DashMetric } from './pool.js';
import { generateFData, baselineForecast, scoreF, type FTask } from './f-mode.js';

describe('сессия попыток: серия растёт, ошибка обнуляет, тупика нет', () => {
  it('сдача = STAGE_STREAK верных ПОДРЯД, а не одна удача', () => {
    const one = answerScene(startSession(), true);
    expect(one.streak).toBe(1);
    expect(one.passed, 'одна удача этап НЕ закрывает').toBe(false);
    const two = answerScene(one, true);
    expect(two.passed, `${STAGE_STREAK} подряд — сдано`).toBe(true);
    expect(two.attempts).toBe(2);
  });

  it('ошибка между верными обнуляет серию (иначе перебор копил бы удачи)', () => {
    let s = answerScene(startSession(), true);
    s = answerScene(s, false);
    expect(s.streak).toBe(0);
    expect(s.passed).toBe(false);
    s = answerScene(s, true);
    expect(s.passed, 'верно–неверно–верно НЕ сдаёт').toBe(false);
    expect(s.attempts).toBe(3);
  });

  it('ошибка НИЧЕГО не запирает: попыток неограниченно', () => {
    let s = startSession();
    for (let i = 0; i < 50; i++) s = answerScene(s, false);
    expect(s.attempts).toBe(50);
    expect(s.passed).toBe(false);
    // after fifty failures the stage can still be passed
    s = answerScene(answerScene(s, true), true);
    expect(s.passed).toBe(true);
  });

  it('сданный этап — поглощающее состояние (переигровка идёт через кнопку)', () => {
    const passed = answerScene(answerScene(startSession(), true), true);
    expect(answerScene(passed, false)).toEqual(passed);
  });
});

describe('сцена сгорает: сид попытки меняет САМ сценарий', () => {
  it('сцена 0 — исходный сид этапа (калибровка кейса не сдвинулась)', () => {
    expect(sceneSeed(90210, 0)).toBe(90210);
    expect(sceneSeed(71755, 0)).toBe(71755);
  });

  it('сиды попыток различны и лежат в допустимом диапазоне', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 64; i++) {
      const v = sceneSeed(90210, i);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      seen.add(v);
    }
    expect(seen.size, 'сиды попыток обязаны отличаться').toBe(64);
  });

  it('🔴 МЕНЯЕТСЯ НЕ СИД, А ОТВЕТ: врущая метрика гуляет по сценам', () => {
    const liars = new Set<string>();
    for (let i = 0; i < 24; i++) liars.add(generateForensics(sceneSeed(90210, i)).injected);
    expect(liars.size, `врущих метрик на 24 сценах: ${[...liars].sort().join(', ')}`).toBeGreaterThanOrEqual(4);
    // CONTROL: with the old mechanic (hard-wired seed) the answer is THE SAME all 24 times
    const fixed = new Set<string>();
    for (let i = 0; i < 24; i++) fixed.add(generateForensics(90210).injected);
    expect(fixed.size, 'контроль: вшитый сид давал один ответ').toBe(1);
  });

  it('🔴 то же для defense: сломанный шаг ведомости гуляет по сценам', () => {
    const steps = new Set<string>();
    for (let i = 0; i < 24; i++) steps.add(generateSpot(sceneSeed(71755, i)).injected);
    expect(steps.size, `сломанных шагов на 24 сценах: ${[...steps].sort().join(', ')}`).toBeGreaterThanOrEqual(3);
    const fixed = new Set<string>();
    for (let i = 0; i < 24; i++) fixed.add(generateSpot(71755).injected);
    expect(fixed.size, 'контроль: вшитый сид давал один сломанный шаг').toBe(1);
  });
});

/**
 * THE MAIN LOCK: A BOT THAT DOES NOT COMPUTE NO LONGER PASSES THE STAGE.
 *
 * The bot cycles through the options — exactly what a real player did. The control
 * runs THE SAME bot on the OLD mechanic (hard-wired scene, pass on the first correct answer)
 * and must give 100 %: without it "it got better" is not backed by anything.
 */
describe('🔴 перебор больше не сдаёт этап (с контролем на старой механике)', () => {
  const BOT_CLICKS = DASH_METRICS.length; // this many clicks used to GUARANTEE a pass

  const botPasses = (base: number, rotating: boolean, streakNeeded: number, clicks: number): boolean => {
    let attempts = 0;
    let streak = 0;
    for (let i = 0; i < clicks; i++) {
      const sc = generateForensics(rotating ? sceneSeed(base, attempts) : base);
      const ok = gradeForensics(sc, DASH_METRICS[i % DASH_METRICS.length]!).correct;
      attempts += 1;
      streak = ok ? streak + 1 : 0;
      if (streak >= streakNeeded) return true;
    }
    return false;
  };

  const BASES = Array.from({ length: 200 }, (_, i) => 1_000 + i * 37);

  it('КОНТРОЛЬ: на старой механике перебор закрывал этап в 100 % случаев', () => {
    const won = BASES.filter((b) => botPasses(b, false, 1, BOT_CLICKS)).length;
    expect(won, `${won}/${BASES.length} — перебор был гарантией`).toBe(BASES.length);
  });

  it('на новой механике тот же перебор выигрывает в единичных случаях', () => {
    const won = BASES.filter((b) => botPasses(b, true, STAGE_STREAK, BOT_CLICKS)).length;
    const share = won / BASES.length;
    console.log(`[перебор forensics] новая механика: ${won}/${BASES.length} = ${(share * 100).toFixed(1)} % (контроль на старой: 100 %)`);
    expect(share, `перебор закрыл ${won}/${BASES.length} = ${(share * 100).toFixed(1)} %`).toBeLessThan(0.3);
  });

  it('🔴 но игрок, который СЧИТАЕТ, сдаёт ровно за STAGE_STREAK попыток — тупика нет', () => {
    for (const base of BASES.slice(0, 50)) {
      let ses = startSession();
      while (!ses.passed && ses.attempts < 20) {
        const sc = generateForensics(sceneSeed(base, ses.attempts));
        const pick = deduceLiar(sc);
        expect(pick, `сцена ${base}/${ses.attempts}: виноватый обязан выводиться по тождествам`).not.toBeNull();
        ses = answerScene(ses, gradeForensics(sc, pick!).correct);
      }
      expect(ses.attempts, `база ${base}: знающий игрок`).toBe(STAGE_STREAK);
    }
  });

  it('defense: ведомость + булев шок — перебор десяти комбинаций больше не гарантия', () => {
    const combos = WS_STEPS.length; // 5 worksheet steps; the shock is another ×2, but it is not rotated
    let won = 0;
    for (const base of BASES) {
      let attempts = 0;
      let streak = 0;
      for (let i = 0; i < combos; i++) {
        const sc = generateSpot(sceneSeed(base, attempts));
        const ok = gradeSpot(sc, WS_STEPS[i % WS_STEPS.length]!).correct;
        attempts += 1;
        streak = ok ? streak + 1 : 0;
        if (streak >= STAGE_STREAK) { won += 1; break; }
      }
    }
    console.log(`[перебор defense] новая механика: ${won}/${BASES.length} = ${(won / BASES.length * 100).toFixed(1)} %`);
    expect(won / BASES.length, `перебор закрыл защиту ${won}/${BASES.length}`).toBeLessThan(0.3);
    // CONTROL: with a hard-wired seed the same brute force ALWAYS hit
    const fixedWon = BASES.filter((base) => WS_STEPS.some((st) => gradeSpot(generateSpot(base), st).correct)).length;
    expect(fixedWon, 'контроль: на вшитой сцене перебор всегда находил шаг').toBe(BASES.length);
  });
});

/**
 * PASSABILITY OF THE ROTATED FORECAST.
 *
 * Changing the demand realization between attempts kills fitting to a single series, but it
 * must not make the stage impassable. Measured with a strategy a player can reach:
 * "seasonal naive baseline + the uplifts ANNOUNCED in the legend".
 */
describe('прогноз: ротация сцены не запирает этап', () => {
  const reasonablePlayer = (task: FTask, scene: number): boolean => {
    const t = { ...task, seed: sceneSeed(task.seed, scene) };
    const data = generateFData(t);
    const base = baselineForecast(t, data.history);
    const point = base.map((v, i) => {
      const at = t.trainLen + i;
      const spike = (t.spec.spikes ?? []).find((sp) => sp.at === at);
      return v + (spike ? spike.magnitude : 0);
    });
    return scoreF(t, point, 15, data).pass;
  };

  for (const task of [CAP_F_TASK, CLINIC_F_TASK]) {
    it(`${task.id}: разумный игрок бьёт бейслайн на сценах 0..9`, () => {
      for (let scene = 0; scene < 10; scene++) {
        expect(reasonablePlayer(task, scene), `сцена ${scene}`).toBe(true);
      }
    });

    it(`${task.id}: сцены РАЗНЫЕ — история не повторяется`, () => {
      const seen = new Set<string>();
      for (let scene = 0; scene < 10; scene++) {
        const t = { ...task, seed: sceneSeed(task.seed, scene) };
        seen.add(generateFData(t).history.join(','));
      }
      expect(seen.size, 'десять сцен — десять разных рядов').toBe(10);
    });
  }
});

/**
 * THE DEFENSE SHOCK ROTATES WITH THE SCENE.
 *
 * The defect "the shock answer did not rotate" had been fixed
 * in the mechanic but NOT LOCKED: the mutation
 * `capShock` → `shocks[0]` survived the full apps/web test run
 * before this test existed. Here the rotation is locked with a control on the old behaviour.
 */
describe('🔴 hidden-шок защиты меняется вместе со сценой', () => {
  it('шок сцены n — n-й по кругу, и круг реально замыкается', () => {
    const n = CAP_SHOCKS.length;
    expect(n, 'шоков меньше двух — ротировать нечего').toBeGreaterThan(1);
    for (let scene = 0; scene < n * 3; scene++) {
      expect(capShock(CAP_SHOCKS, scene), `сцена ${scene}`).toEqual(CAP_SHOCKS[scene % n]);
    }
    // a negative index must not fall outside the array
    expect(capShock(CAP_SHOCKS, -1)).toEqual(CAP_SHOCKS[n - 1]);
  });

  it('🔴 соседние сцены дают РАЗНЫЙ шок (иначе половина задания — память)', () => {
    const shown = CAP_SHOCKS.map((_, i) => capShock(CAP_SHOCKS, i));
    const uniq = new Set(shown.map((s) => `${s.stageIdx}:${s.factor}`));
    expect(uniq.size, `на ${CAP_SHOCKS.length} сценах шоков: ${uniq.size}`).toBe(CAP_SHOCKS.length);
    for (let i = 1; i < shown.length; i++) {
      expect(shown[i], `сцены ${i - 1} и ${i} не смеют совпадать`).not.toEqual(shown[i - 1]);
    }
    // CONTROL: with the old behaviour (hard-wired pair) all scenes gave THE SAME shock
    const fixed = new Set(CAP_SHOCKS.map(() => `${CAP_SHOCKS[0]!.stageIdx}:${CAP_SHOCKS[0]!.factor}`));
    expect(fixed.size, 'контроль: вшитый шок был один на все сцены').toBe(1);
  });
});

/**
 * THE ATTEMPT COUNTER LIVES IN STORAGE, NOT IN SCREEN STATE.
 *
 * Previously the sub-episode held `useState<StageSession>(startSession)`
 * and only `CapProgress` went to Dexie. F5 or switching to a
 * neighbouring sub-episode → `attempts=0` → scene 0 again. That bypassed the WHOLE
 * "an attempt costs a scene" mechanic on all six stages at once.
 */
describe('🔴 попытка едет в прогресс: F5 не откатывает сцену', () => {
  const ID = CAPSTONE_STAGES[0]!.id;
  const M3_ID = CAPSTONE_STAGES[1]!.id;

  /** as the panel does it: every submission stores BOTH the outcome AND the session in the progress. */
  const play = (outcomes: boolean[]): CapProgress => {
    let p = initialProgress(CAPSTONE_ID);
    let s = startSession();
    outcomes.forEach((ok, i) => {
      s = answerScene(s, ok);
      p = advanceProgress(p, ID, s.passed, 1_000 + i, CAPSTONE_STAGES, s);
    });
    return p;
  };

  it('две неудачи → из хранилища поднимается попытка 3, а не первая', () => {
    const p = play([false, false]);
    expect(stageSession(p, ID)).toEqual({ attempts: 2, streak: 0, passed: false });
    // "F5": component state is destroyed, ONLY the progress record remains
    const scene = stageSession(p, ID).attempts;
    expect(sceneSeed(CAPSTONE_STAGES[0]!.seed!, scene), 'сцена после перезагрузки — своя')
      .not.toBe(sceneSeed(CAPSTONE_STAGES[0]!.seed!, 0));
  });

  it('сессии под-эпизодов НЕ смешиваются между собой', () => {
    const p = play([false, false, false]);
    expect(stageSession(p, ID).attempts).toBe(3);
    expect(stageSession(p, M3_ID), 'соседний этап чужую попытку не наследует').toEqual(startSession());
  });

  it('прогресс переживает сериализацию хранилища (Dexie кладёт структурную копию)', () => {
    const p = play([true, false]);
    const roundtrip = JSON.parse(JSON.stringify(p)) as CapProgress;
    expect(stageSession(roundtrip, ID)).toEqual(stageSession(p, ID));
    expect(stageSession(roundtrip, ID).attempts).toBe(2);
  });

  it('advanceProgress БЕЗ сессии не стирает уже записанные', () => {
    const p = play([false]);
    const next = advanceProgress(p, M3_ID, false, 9_999, CAPSTONE_STAGES);
    expect(stageSession(next, ID).attempts, 'чужая запись обязана уцелеть').toBe(1);
  });

  it('записи, сделанные ДО этой правки, читаются как «сессий нет»', () => {
    const legacy = { caseId: CAPSTONE_ID, current: 0, stages: {} } as CapProgress;
    expect(stageSession(legacy, ID)).toEqual(startSession());
  });

  it('мусор из хранилища не «досдаёт» этап и не ломает экран', () => {
    expect(sanitizeSession(null)).toEqual(startSession());
    expect(sanitizeSession('сорок два')).toEqual(startSession());
    expect(sanitizeSession({ attempts: -5, streak: 1.5, passed: 'да' })).toEqual(startSession());
    // a planted streak without a pass must not reach the threshold
    expect(sanitizeSession({ attempts: 1, streak: 99, passed: false }).streak).toBe(STAGE_STREAK - 1);
    // and a passed one must not end up below the threshold
    expect(sanitizeSession({ attempts: 9, streak: 0, passed: true })).toEqual({ attempts: 9, streak: STAGE_STREAK, passed: true });
  });
});

/**
 * MEASURING BRUTE FORCE AFTER THE FIX — STATISTICS, NOT A PROOF.
 *
 * The bot computes nothing but REMEMBERS its tries (like a real player): on each
 * scene it cycles through the metrics it has not tried there yet. Two world models:
 *   · `remountResets = true`  — as it was BEFORE the fix: F5 returned attempts=0,
 *     i.e. scene 0, and the bot could hammer one scene until it learnt the answer;
 *   · `remountResets = false` — as it is now: the attempt is stored in the progress, and
 *     a reload returns THE SAME scene, i.e. gives nothing.
 * The numbers below are a mean over 200 bases, not a claim of impossibility.
 */
describe('замер перебора после починки (статистика на 200 базах)', () => {
  /**
   * @param remountResets a reload resets the attempt counter (old behaviour)
   * @returns how many ATTEMPTS (form submissions) the bot spent before a STAGE_STREAK streak
   */
  const botAttempts = (base: number, remountResets: boolean, cap = 400): number => {
    let ses = startSession();
    /** what the bot has already tried on each scene (its own memory) */
    const tried = new Map<number, Set<DashMetric>>();
    /** learnt scene answers */
    const known = new Map<number, DashMetric>();
    let cursor = 0; // cycle through the options — otherwise the "bot" would keep poking one metric
    let spent = 0;
    while (!ses.passed && spent < cap) {
      const scene = ses.attempts;
      const sc = generateForensics(sceneSeed(base, scene));
      const seen = tried.get(scene) ?? new Set<DashMetric>();
      let pick: DashMetric | undefined = known.get(scene);
      if (pick === undefined) {
        for (let k = 0; k < DASH_METRICS.length && pick === undefined; k++) {
          const cand = DASH_METRICS[(cursor + k) % DASH_METRICS.length]!;
          if (!seen.has(cand)) pick = cand;
        }
        pick = pick ?? DASH_METRICS[cursor % DASH_METRICS.length]!;
        cursor += 1;
      }
      const ok = gradeForensics(sc, pick).correct;
      seen.add(pick); tried.set(scene, seen);
      if (ok) known.set(scene, pick);
      ses = answerScene(ses, ok);
      spent += 1;
      // "reload": the bot presses F5 after a miss to get back to a scene whose answer
      // it has already learnt. This makes sense ONLY if F5 resets the counter —
      // i.e. exactly the behaviour before the fix.
      if (remountResets && !ok) ses = startSession();
    }
    return spent;
  };

  const BASES = Array.from({ length: 200 }, (_, i) => 7_000 + i * 13);
  const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

  it('🔴 перезагрузка была ДЕШЕВЛЕ честного прохода — замер обеих моделей мира', () => {
    // before the fix F5 reset attempts (model remountResets=true);
    // after the fix the attempt is stored in the progress and F5 returns THE SAME scene —
    // i.e. the bot behaves exactly like an honest playthrough.
    const honest = BASES.map((b) => botAttempts(b, false));
    const reload = BASES.map((b) => botAttempts(b, true));
    console.log(
      `[перебор forensics] бот с памятью, ничего не считающий: честно ${mean(honest).toFixed(1)} попыток `
      + `| ДО правки с перезагрузкой ${mean(reload).toFixed(1)} `
      + `| ПОСЛЕ правки перезагрузка даёт ту же сцену ⇒ ${mean(honest).toFixed(1)}. `
      + 'Это СТАТИСТИКА на 200 базах, а не доказательство невозможности.',
    );
    // CONTROL: the hole was real — in the old world model F5 saved attempts
    expect(mean(reload), 'контроль: без персистентности перезагрузка экономила').toBeLessThan(mean(honest));
  });

  it('тот, кто СЧИТАЕТ, по-прежнему сдаёт ровно за STAGE_STREAK попыток', () => {
    for (const base of BASES.slice(0, 30)) {
      let ses = startSession();
      while (!ses.passed && ses.attempts < 20) {
        const sc = generateForensics(sceneSeed(base, ses.attempts));
        ses = answerScene(ses, gradeForensics(sc, deduceLiar(sc)!).correct);
      }
      expect(ses.attempts, `база ${base}`).toBe(STAGE_STREAK);
    }
  });
});

/*
 * In a live browser, "always press W" passed the dashboard in exactly 7 clicks.
 *
 * The lock above ran the bot over a hundred DIFFERENT bases and measured the win share — but the product
 * has ONE base (`CAPSTONE_STAGES[0].seed`). A population over bases describes no
 * real player: everyone gets the same scene sequence, and any
 * fixed strategy that won once wins for everybody.
 * Now the population is over learner SALTS on the PRODUCTION base of the stage.
 */
import { playerSceneSeed, withSalt, newSalt } from './capstone.js';

const DASH_BASE = CAPSTONE_STAGES.find((s) => s.kind === 'forensics')!.seed!;
const DEF_BASE = CAPSTONE_STAGES.find((s) => s.kind === 'defense')!.seed!;

/** The salt as the panel sets it: WITH THE ANSWER, effective from the next scene. Deterministic for the measurement. */
function answerWithSalt(ses: StageSession, correct: boolean, salt: number): StageSession {
  const salted = ses.salt !== undefined ? ses : { ...ses, salt, saltFrom: ses.attempts + 1 };
  return answerScene(salted, correct);
}

/** How many clicks the "always `metric`" strategy needs to pass (or null beyond `limit`). */
function alwaysClicks(metric: string, salt: number | undefined, limit: number): number | null {
  let ses = startSession();
  while (!ses.passed && ses.attempts < limit) {
    const sc = generateForensics(playerSceneSeed(DASH_BASE, ses.attempts, ses));
    ses = salt === undefined ? answerScene(ses, sc.injected === metric) : answerWithSalt(ses, sc.injected === metric, salt);
  }
  return ses.passed ? ses.attempts : null;
}

describe('🔴 соль ученика: последовательность сцен не общая на всех', () => {
  it('контроль дефекта: без соли на боевой базе «всегда W» сдаёт за 7 кликов — у КАЖДОГО', () => {
    expect(alwaysClicks('w', undefined, 50)).toBe(7);
  });

  it('с солью «всегда W» за ≤7 кликов проходит лишь у малой доли учеников', () => {
    const salts = Array.from({ length: 400 }, (_, i) => i * 2_654_435_761 % 4_294_967_291 + 1);
    const quick = salts.filter((s) => alwaysClicks('w', s, 7) !== null).length;
    const share = quick / salts.length;
    console.log(`[всегда W ≤7 кликов] с солью: ${quick}/${salts.length} = ${(share * 100).toFixed(1)} % (без соли: 100 %)`);
    // theory with 6 equally likely options: a streak of 2 within ≤7 attempts = 14 %
    expect(share).toBeLessThan(0.25);
  });

  it('ни одна фиксированная метрика не выигрывает у всех учеников одинаково быстро', () => {
    const salts = [11, 22, 33, 44, 55, 66, 77, 88];
    for (const m of DASH_METRICS) {
      const clicks = new Set(salts.map((s) => alwaysClicks(m, s, 200)));
      expect(clicks.size, `«всегда ${m}»: одинаково у всех`).toBeGreaterThan(1);
    }
  });

  it('🔴 до первого ответа соли нет и сцена прежняя: F5 не пересдаёт сцену', () => {
    const fresh = startSession();
    expect(fresh.salt).toBeUndefined();
    expect(playerSceneSeed(DASH_BASE, 0, fresh)).toBe(sceneSeed(DASH_BASE, 0));
    // an old record without a salt in the middle of the attempts — the current scene is the same as before the update
    const legacy = sanitizeSession({ attempts: 4, streak: 0, passed: false });
    expect(playerSceneSeed(DASH_BASE, 4, legacy)).toBe(sceneSeed(DASH_BASE, 4));
  });

  it('соль из ответа действует со СЛЕДУЮЩЕЙ сцены, а показанная остаётся', () => {
    const s = withSalt(startSession());
    expect(s.saltFrom).toBe(1);
    expect(playerSceneSeed(DASH_BASE, 0, s)).toBe(sceneSeed(DASH_BASE, 0));
    const after = answerScene(s, false);
    expect(playerSceneSeed(DASH_BASE, 1, after)).not.toBe(sceneSeed(DASH_BASE, 1));
    const legacy = withSalt(sanitizeSession({ attempts: 4, streak: 1, passed: false }));
    expect(legacy.saltFrom).toBe(5);
    expect(playerSceneSeed(DASH_BASE, 4, legacy)).toBe(sceneSeed(DASH_BASE, 4));
  });

  it('одна соль — одни и те же сцены (после F5 сцена та же)', () => {
    const saved = sanitizeSession(JSON.parse(JSON.stringify(answerScene(withSalt(startSession()), false))));
    const a = [1, 2, 3].map((i) => generateForensics(playerSceneSeed(DASH_BASE, i, saved)).injected);
    const b = [1, 2, 3].map((i) => generateForensics(playerSceneSeed(DASH_BASE, i, saved)).injected);
    expect(saved.salt).toBeGreaterThan(0);
    expect(a).toEqual(b);
  });

  it('ведомость защиты тоже солится: у двух учеников разные последовательности ответов', () => {
    const seq = (salt: number): string[] =>
      Array.from({ length: 12 }, (_, i) => generateSpot(playerSceneSeed(DEF_BASE, i, { salt, saltFrom: 0 })).injected);
    expect(seq(101)).not.toEqual(seq(202));
  });

  it('соль переживает ответ, хранилище и не затирается повторным withSalt', () => {
    const s = withSalt(startSession());
    expect(s.salt).toBeGreaterThan(0);
    expect(answerScene(s, false).salt).toBe(s.salt);
    expect(answerScene(answerScene(s, true), true).salt).toBe(s.salt);
    const stored = sanitizeSession(JSON.parse(JSON.stringify(answerScene(s, true))));
    expect(stored.salt).toBe(s.salt);
    expect(stored.saltFrom).toBe(1);
    expect(withSalt(s)).toEqual(s);
    expect(sanitizeSession({ attempts: 1, streak: 0, passed: false, salt: -5, saltFrom: 1 }).salt).toBeUndefined();
    expect(sanitizeSession({ attempts: 1, streak: 0, passed: false, salt: 7 }).salt, 'соль без границы — битая запись').toBeUndefined();
    expect(newSalt()).not.toBe(newSalt());
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

describe('🔴 соль СМОНТИРОВАНА: этапы панели берут сцену через соль и заводят её С ОТВЕТОМ', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'CapstonePanel.tsx'), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  const body = (name: string): string => {
    const i = src.indexOf(`export function ${name}(`);
    const j = src.indexOf('\nexport function ', i + 10);
    return src.slice(i, j < 0 ? undefined : j);
  };

  for (const [stage, gen] of [['ForensicsStage', 'generateForensics'], ['DefenseStage', 'generateSpot']] as const) {
    it(`${stage}: сцена через playerSceneSeed(…, ses), ответ через withSalt`, () => {
      const b = body(stage);
      expect(b).toContain(`${gen}(playerSceneSeed(seed, sceneIdx, ses))`);
      expect(b).toMatch(/answerScene\(withSalt\(ses\), /);
    });
  }

  it('ClinicForensicsStage: расстановка недели берётся СО СДВИГОМ круга, ответ солится', () => {
    const b = body('ClinicForensicsStage');
    expect(b).toContain('generateClinicWeek(playerSceneIndex(sceneIdx, ses, CLINIC_WEEK_VARIANTS.length))');
    expect(b).toMatch(/answerScene\(withSalt\(ses\), /);
  });

  it('DefenseStage: шок берётся СО СДВИГОМ круга', () => {
    expect(body('DefenseStage')).toContain('capShock(shocks, playerSceneIndex(sceneIdx, ses, shocks.length))');
  });
});

/*
 * The salt did not reach every mechanic. The clinic picks the staffing from
 * a cycle of 6 and the defense shock answer from a cycle of 4: the order was the same for
 * everyone, so "on attempt N the answer is X" could be passed around as a cheat sheet. The salt now shifts the cycle.
 */
import { playerSceneIndex, CAP_SHOCKS as SHOCKS } from './capstone.js';
import { CLINIC_WEEK_VARIANTS, generateClinicWeek } from './capstone-clinic.js';

describe('🔴 круговые сцены сдвинуты солью ученика', () => {
  const salted = (salt: number): StageSession => ({ attempts: 0, streak: 0, passed: false, salt, saltFrom: 0 });

  it('клиника: у двух учеников порядок узких мест разный', () => {
    const seq = (ses: StageSession): string[] => [0, 1, 2, 3, 4, 5]
      .map((i) => generateClinicWeek(playerSceneIndex(i, ses, CLINIC_WEEK_VARIANTS.length)).bottleneck);
    const a = seq(salted(1));
    const b = seq(salted(3));
    expect(a).not.toEqual(b);
    // the scene still comes from the same cycle: the set of answers has not changed
    expect(new Set(a)).toEqual(new Set(b));
  });

  it('защита: чётность ответа про шок больше не общая', () => {
    const shockSeq = (ses: StageSession): string => [0, 1, 2, 3, 4, 5, 6, 7]
      .map((i) => `${capShock(SHOCKS, playerSceneIndex(i, ses, SHOCKS.length)).stageIdx}${capShock(SHOCKS, playerSceneIndex(i, ses, SHOCKS.length)).factor}`)
      .join('|');
    expect(shockSeq(salted(1))).not.toEqual(shockSeq(salted(2)));
  });

  it('до saltFrom круг не сдвигается — показанная сцена не меняется', () => {
    const ses: StageSession = { attempts: 3, streak: 0, passed: false, salt: 12345, saltFrom: 4 };
    expect(playerSceneIndex(3, ses, 6)).toBe(3);
    expect(playerSceneIndex(4, ses, 6)).not.toBe(4);
    expect(playerSceneIndex(2, startSession(), 6)).toBe(2);
  });

  it('сдвиг постоянен для ученика: один и тот же номер даёт ту же сцену', () => {
    const ses = salted(777);
    expect(playerSceneIndex(5, ses, 6)).toBe(playerSceneIndex(5, ses, 6));
  });
});
