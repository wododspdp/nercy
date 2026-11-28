import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { replicate, acrossReps, type NetworkCfg } from '@ops/core';
import { mgInfinity } from '@ops/analytic';
import {
  CAPSTONE_STAGES, CAP_M3_TASK, CAP_M5_TASK, CAP_F_TASK, CAP_M3_SLO, XBORDER_DELIVERY_TIME,
  initialProgress, isStageUnlocked, advanceProgress, capstoneComplete,
  stageFeedback, STAGE_FAIL_FEEDBACK, resumeStage, sanitizeCaseIdx, answerScene, startSession, STAGE_STREAK,
} from './capstone.js';
import { trueStationIds, scoreM3Design, m3BudgetLayouts } from './m3.js';
import { solveM5, runTrajectory, submitM5Stage, stageP95, type M5Decision } from './m5.js';
import { generateFData, baselineForecast, scoreF } from './f-mode.js';
import { generateForensics, deduceLiar, generateSpot, deduceFirstError } from './pool.js';

describe('капстоун: логика прогресса и resume', () => {
  it('старт: только первый под-эпизод открыт', () => {
    const p = initialProgress();
    expect(p.current).toBe(0);
    expect(isStageUnlocked(p, 0)).toBe(true);
    expect(isStageUnlocked(p, 1)).toBe(false);
  });

  it('сдача под-эпизода открывает следующий и двигает current', () => {
    let p = initialProgress();
    p = advanceProgress(p, CAPSTONE_STAGES[0]!.id, true, 1000);
    expect(p.current).toBe(1);
    expect(isStageUnlocked(p, 1)).toBe(true);
    expect(isStageUnlocked(p, 2)).toBe(false);
  });

  it('провал не открывает следующий (done, но не pass)', () => {
    let p = initialProgress();
    p = advanceProgress(p, CAPSTONE_STAGES[0]!.id, false, 1000);
    expect(p.current).toBe(0);
    expect(p.stages[CAPSTONE_STAGES[0]!.id]).toEqual({ done: true, pass: false, ts: 1000 });
    expect(isStageUnlocked(p, 1)).toBe(false);
  });

  it('resume: прогресс — чистые данные, восстанавливает точку входа', () => {
    let p = initialProgress();
    p = advanceProgress(p, CAPSTONE_STAGES[0]!.id, true, 1);
    p = advanceProgress(p, CAPSTONE_STAGES[1]!.id, true, 2);
    // serialize/deserialize (as from Dexie) — the state is identical
    const reloaded = JSON.parse(JSON.stringify(p));
    expect(reloaded.current).toBe(2);
    expect(isStageUnlocked(reloaded, 2)).toBe(true);
    expect(capstoneComplete(reloaded)).toBe(false);
  });

  it('капстоун пройден только когда ВСЕ под-эпизоды pass', () => {
    let p = initialProgress();
    for (const s of CAPSTONE_STAGES) p = advanceProgress(p, s.id, true, 1);
    expect(capstoneComplete(p)).toBe(true);
    expect(p.current).toBe(CAPSTONE_STAGES.length);
  });

  it('5 под-эпизодов, mLevel по возрастанию сложности', () => {
    expect(CAPSTONE_STAGES).toHaveLength(5);
    expect(CAPSTONE_STAGES.map((s) => s.kind)).toEqual(['forensics', 'm3', 'forecast', 'm5', 'defense']);
  });
});

describe('капстоун: эталонный кейс РЕШАЕМ игроком, но НЕ тривиально', () => {
  // m3: the bottleneck is customs (≥3 servers needed); intake holds at 1; delivery is a ROAD.
  it('m3: тривиальная расстановка {1,1} ПРОВАЛИВАЕТСЯ', () => {
    expect(scoreM3Design({ INTAKE: 1, CUSTOMS: 1 }, CAP_M3_TASK).pass).toBe(false);
  }, 120_000);
  it('m3: недобор на узком месте {1,2} ещё не держит (замер p95=20.813 > 17)', () => {
    /* THE SECOND trap of the stage, which became the main one after the physics changed. The player can no longer
       "pump delivery" (a road takes no servers) and goes by ρ: customs at
       2 servers has ρ = 0.9·1.8/2 = 0.81 < 1 — "stable, so it holds". It does not hold:
       ρ<1 guarantees only a finite queue, not the SLO, and the road has already eaten 3 of 17. */
    const d = scoreM3Design({ INTAKE: 1, CUSTOMS: 2 }, CAP_M3_TASK);
    expect(d.pass).toBe(false);
    expect(d.p95).toBeGreaterThan(CAP_M3_SLO * 1.15); // a failure margin ≥15 % — the threshold is not "just barely"
  }, 120_000);
  it('m3: достижимое решение {1,3} держит SLO (замер p95=13.816 < 17)', () => {
    const d = scoreM3Design({ INTAKE: 1, CUSTOMS: 3 }, CAP_M3_TASK);
    expect(d.pass).toBe(true);
    expect(d.p95).toBeLessThan(CAP_M3_SLO * 0.85); // a pass margin ≥15 % from the OTHER side
    expect(d.applied).toBe(2);                     // the decision really applied to both stations
    expect(trueStationIds(CAP_M3_TASK)).toEqual(['INTAKE', 'CUSTOMS']);
  }, 120_000);

  it('m5: солвер находит выполнимый план', () => {
    expect(solveM5(CAP_M5_TASK).trajectory.feasible).toBe(true);
  });

  /**
   * THE NUMBER ON SCREEN IS RECOUNTED BY ENUMERATION, NOT DECLARED.
   * The m3 screen honestly tells the player how many layouts fit into the scene's
   * budget. Such a number must equal the enumeration, otherwise an honest-looking
   * caveat would be a new lie — just from the other side.
   */
  it('m3: расстановок в бюджете — ровно столько, сколько их перебирается', () => {
    const ids = trueStationIds(CAP_M3_TASK);
    const budget = CAP_M3_TASK.maxServers!;
    let brute = 0;
    const walk = (i: number, left: number): void => {
      if (i === ids.length) { brute += 1; return; }
      for (let s = 1; s <= left - (ids.length - i - 1); s++) walk(i + 1, left - s);
    };
    walk(0, budget);
    expect(m3BudgetLayouts(CAP_M3_TASK)).toBe(brute);
    expect(brute, 'замер в докстринге капстоуна: шесть расстановок').toBe(6);
    // without a budget there is nothing to enumerate — the number must not pretend to be finite
    expect(m3BudgetLayouts({ ...CAP_M3_TASK, maxServers: undefined })).toBe(Infinity);
  });

  // forecast: the intended path is to account for the ANNOUNCED peak; the default (baseline only) fails.
  it('forecast: ДЕФОЛТ (baseline, hw=8) НЕ бьёт бейслайн', () => {
    const data = generateFData(CAP_F_TASK);
    const base = baselineForecast(CAP_F_TASK, data.history);
    expect(scoreF(CAP_F_TASK, [...base], 8, data).pass).toBe(false);
  });
  it('forecast: ИНФОРМИРОВАННЫЙ игрок (пик +45 на 4-й день, idx3) бьёт бейслайн', () => {
    const data = generateFData(CAP_F_TASK);
    const base = baselineForecast(CAP_F_TASK, data.history);
    const informed = base.map((x, i) => (i === 3 ? x + 45 : x));
    expect(scoreF(CAP_F_TASK, informed, 8, data).pass).toBe(true);
  });

  it('forensics-под-эпизод: виноватый однозначен на его сиде', () => {
    const seed = CAPSTONE_STAGES[0]!.seed!;
    const sc = generateForensics(seed);
    expect(deduceLiar(sc)).toBe(sc.injected);
  });

  it('defense: сломанный шаг однозначен + шок ДЕТЕРМИНИРОВАН и РАЗЛИЧАЮЩ', () => {
    const seed = CAPSTONE_STAGES[4]!.seed!;
    const spot = generateSpot(seed);
    expect(deduceFirstError(spot)).toBe(spot.injected);
    // hidden shock: the optimal (shock-free) plan on the shocked task. We pin the specific
    // outcome (determinism) AND check that the shock DISCRIMINATES (without the shock the plan holds, with it — not).
    const solved = solveM5(CAP_M5_TASK);
    expect(runTrajectory(CAP_M5_TASK, solved.decisions).feasible).toBe(true); // holds without the shock
    const shocked = { ...CAP_M5_TASK, stages: CAP_M5_TASK.stages.map((s, i) => (i === 2 ? { ...s, lambda: s.lambda * 1.4 } : s)) };
    expect(runTrajectory(shocked, solved.decisions).feasible).toBe(false);    // the shock BREAKS it → "No"
  });
});

// ── THE DELIVERY LEG IS A ROAD, NOT A STATION ───────────────────────────────
// Before this fix the capstone modelled delivery as a station with a queue — exactly the
// error the road model was introduced to remove. Here it is locked by a number from both sides:
// the road reference (M/G/∞, external) and the price of the substitution (the same leg length as a station).
describe('🔴 Ф53: плечо доставки в капстоуне — дорога, и это меняет числа', () => {
  const RUN = { seed: 8_675_309, R: 40, warmup: 3_000, horizon: 50_000 };
  /** the true corridor network with the player's decision {INTAKE:1, CUSTOMS:3}. */
  const solvedNet: NetworkCfg = {
    nodes: CAP_M3_TASK.trueNet.nodes.map((n) =>
      n.kind === 'station' && n.id === 'CUSTOMS' ? { ...n, servers: 3 } : n),
  };

  it('узел DELIVERY имеет kind=transit — станцией он воспроизводил ошибку фазы', () => {
    const d = CAP_M3_TASK.trueNet.nodes.find((n) => n.id === 'DELIVERY');
    expect(d?.kind).toBe('transit');
    expect(trueStationIds(CAP_M3_TASK)).not.toContain('DELIVERY');
  });

  it('🔴 дорогу НЕЛЬЗЯ купить серверами: исход байт-в-байт тот же', () => {
    const bare = scoreM3Design({ INTAKE: 1, CUSTOMS: 3 }, CAP_M3_TASK);
    const bought = scoreM3Design({ INTAKE: 1, CUSTOMS: 3, DELIVERY: 9 }, CAP_M3_TASK);
    expect(bought.applied).toBe(2);        // DELIVERY is not a station → was not reconfigured
    expect(bought.p95).toBe(bare.p95);     // and p95 did not move by a bit
  }, 120_000);

  it('🔴 ловушка «слуха» ЖИВА: качать доставку вместо таможни — провал', () => {
    // A player who believed the legend pours capacity into the LONGEST step (leg 3.0 > customs 1.8).
    // Measured: p95 = 18 213 at a threshold of 17 — a failure by a factor of 1071, not "by a hair".
    const d = scoreM3Design({ INTAKE: 1, CUSTOMS: 1, DELIVERY: 9 }, CAP_M3_TASK);
    expect(d.pass).toBe(false);
    expect(d.p95).toBeGreaterThan(CAP_M3_SLO * 100);
  }, 120_000);

  it('🔴 эталон M/G/∞ (внешний): в пути = λ·E[S] = 2.7, а очереди на плече нет', () => {
    const rs = replicate(solvedNet, RUN);
    const inTransit = acrossReps(rs, (r) => r.transits![0]!.inTransitMean).mean;
    const meanTime = acrossReps(rs, (r) => r.transits![0]!.meanTime).mean;
    const blocked = acrossReps(rs, (r) => r.transits![0]!.blockedMean).mean;
    const ref = mgInfinity(CAP_M3_TASK.lambda, XBORDER_DELIVERY_TIME);
    expect(ref.L).toBeCloseTo(2.7, 10);
    expect(inTransit).toBeGreaterThan(ref.L * 0.9);   // measured 2.697
    expect(inTransit).toBeLessThan(ref.L * 1.1);
    expect(meanTime).toBeGreaterThan(XBORDER_DELIVERY_TIME * 0.9);
    expect(meanTime).toBeLessThan(XBORDER_DELIVERY_TIME * 1.1);
    expect(blocked).toBe(0);                          // a sink is behind the road — nobody waits at unloading
  }, 120_000);

  it('🔴 ЦЕНА ПОДМЕНЫ: то же плечо станцией — ρ→1, Lq≈15 000, p95 ×2169', () => {
    const asStation: NetworkCfg = {
      nodes: solvedNet.nodes.map((n) => (n.id === 'DELIVERY'
        ? { id: 'DELIVERY', kind: 'station' as const, servers: 1,
            service: { kind: 'exponential' as const, mean: XBORDER_DELIVERY_TIME },
            out: [{ to: 'SINK', prob: 1 }] }
        : n)),
    };
    const road = acrossReps(replicate(solvedNet, RUN), (r) => r.leadP95).mean;
    const stRs = replicate(asStation, RUN);
    const st = acrossReps(stRs, (r) => r.leadP95).mean;
    const rho = acrossReps(stRs, (r) => r.stations.find((s) => s.id === 'DELIVERY')!.rho).mean;
    const lq = acrossReps(stRs, (r) => r.stations.find((s) => s.id === 'DELIVERY')!.Lq).mean;
    expect(rho).toBeGreaterThan(0.99);   // measured 1.000 — the server is busy all the time
    expect(lq).toBeGreaterThan(100);     // measured 14 983 — a queue the road does not have
    expect(st).toBeGreaterThan(road * 100); // measured 29 960 against 13.816 = ×2169
    expect(road).toBeLessThan(CAP_M3_SLO);  // and only the road passes the SLO at all
  }, 180_000);
});

// ── a failure does NOT reveal the truth (fixed seed → a retake would be a PASS by the hint) ──
describe('stageFeedback: провал НЕ раскрывает истину', () => {
  // a mutant (the old code) always printed the lying node / the bottleneck station /
  // the broken step and "the shock broke the plan" — these assertions catch it.
  const truths = [
    '✅ Верно. Врала: Работа в системе',
    '✅ Верно. Узкое место (по суммарному ожиданию, DES): Осмотр врача',
    '✅ Верно. Сломан: Вероятность ожидания; шок: план СОРВАН',
  ];
  it('failed-строка нейтральна: НЕ содержит истину-подстроку, зовёт пересмотреть данные', () => {
    for (const truth of truths) {
      const fb = stageFeedback({ passed: false, streak: 0 }, truth);
      expect(fb).toBe(STAGE_FAIL_FEEDBACK);
      expect(fb).not.toContain(truth);
      expect(fb).not.toContain('Врала');
      expect(fb).not.toContain('Узкое место');
      expect(fb).not.toContain('Сломан');
      expect(fb).not.toContain('СОРВАН');
      expect(fb).toContain('❌');
      expect(fb).toContain('Пересмотри данные');
    }
  });
  it('passed-строка содержит полный разбор (истину)', () => {
    for (const truth of truths) expect(stageFeedback({ passed: true, streak: STAGE_STREAK }, truth)).toBe(truth);
  });
  it('🔴 верный ответ, открывший серию, НЕ печатается как «Неверно» — и истину не раскрывает', () => {
    const afterCorrect = answerScene(startSession(), true);
    expect(afterCorrect.passed).toBe(false); // scene: the series is not completed
    for (const truth of truths) {
      const fb = stageFeedback(afterCorrect, truth);
      expect(fb).not.toContain('Неверно');
      expect(fb).toContain('✅ Верно');
      expect(fb).toContain(`серия 1 из ${STAGE_STREAK}`);
      expect(fb).not.toContain(truth);
      expect(fb).not.toContain('Врала');
    }
    // control: correct, then incorrect — "Incorrect" again
    expect(stageFeedback(answerScene(afterCorrect, false), truths[0]!)).toBe(STAGE_FAIL_FEEDBACK);
  });
});

// ── resume by the progress of the SELECTED case + the localStorage guard ──────
describe('resumeStage / sanitizeCaseIdx', () => {
  it('resumeStage: current в границах кейса; полный прогресс → последний под-эпизод', () => {
    let p = initialProgress();
    expect(resumeStage(p, CAPSTONE_STAGES)).toBe(0);
    p = advanceProgress(p, CAPSTONE_STAGES[0]!.id, true, 1);
    p = advanceProgress(p, CAPSTONE_STAGES[1]!.id, true, 2);
    expect(resumeStage(p, CAPSTONE_STAGES)).toBe(2);
    for (const s of CAPSTONE_STAGES) p = advanceProgress(p, s.id, true, 3);
    expect(p.current).toBe(CAPSTONE_STAGES.length);      // beyond the end of the list
    expect(resumeStage(p, CAPSTONE_STAGES)).toBe(CAPSTONE_STAGES.length - 1); // clamped
  });
  it('sanitizeCaseIdx: валидные проходят, мусор/вне диапазона → 0', () => {
    expect(sanitizeCaseIdx('0', 2)).toBe(0);
    expect(sanitizeCaseIdx('1', 2)).toBe(1);
    expect(sanitizeCaseIdx(null, 2)).toBe(0);
    expect(sanitizeCaseIdx(undefined, 2)).toBe(0);
    expect(sanitizeCaseIdx('', 2)).toBe(0);
    expect(sanitizeCaseIdx('abc', 2)).toBe(0);
    expect(sanitizeCaseIdx('99', 2)).toBe(0);
    expect(sanitizeCaseIdx('-1', 2)).toBe(0);
    expect(sanitizeCaseIdx('1.5', 2)).toBe(0);
  });
});

// ── PASS of the M5 stage = proxy pre-filter AND DES confirmation ──────────
describe('submitM5Stage: прокси И DES (xborder)', () => {
  it('солвер-план: прокси feasible, DES реально гоняется и подтверждает → pass', () => {
    const solved = solveM5(CAP_M5_TASK);
    const sub = submitM5Stage(CAP_M5_TASK, solved.decisions);
    expect(sub.proxy.feasible).toBe(true);
    expect(sub.des).not.toBeNull();
    expect(sub.des!).toHaveLength(CAP_M5_TASK.stages.length);
    expect(sub.des!.every((s) => s.pass)).toBe(true);
    expect(sub.pass).toBe(true);
    // the DES numbers are a real run, not a copy of the proxy (the mutant "des=proxy" is caught)
    for (let i = 0; i < sub.des!.length; i++) {
      expect(sub.des![i]!.p95).toBeGreaterThan(0);
      expect(Number.isFinite(sub.des![i]!.p95)).toBe(true);
      expect(sub.des![i]!.p95).not.toBe(sub.proxy.stages[i]!.p95);
    }
  }, 120_000);

  it('мутант «только прокси» ловится: DES-заглушка с провалом → pass=false при feasible-прокси', () => {
    const solved = solveM5(CAP_M5_TASK);
    const sub = submitM5Stage(CAP_M5_TASK, solved.decisions, 0,
      () => [{ stage: 0, p95: 999, pass: false }]);
    expect(sub.proxy.feasible).toBe(true); // the proxy passed…
    expect(sub.pass).toBe(false);          // …but without DES confirmation there is no PASS
  });

  it('infeasible-прокси — предфильтр: DES НЕ запускается (des=null), pass=false', () => {
    const noHire: M5Decision[] = CAP_M5_TASK.stages.map(() => ({ hire: 0, fire: 0 }));
    const sub = submitM5Stage(CAP_M5_TASK, noHire, 0,
      () => { throw new Error('DES не должен запускаться при infeasible-прокси'); });
    expect(sub.proxy.feasible).toBe(false);
    expect(sub.des).toBeNull();
    expect(sub.pass).toBe(false);
  });
});

// ── a guard: "the shock trap is alive with a margin" ────────────────────────────
describe('страж xborder: hidden-шок различающ с запасом ≥2%', () => {
  // IF THIS TEST FAILED AFTER AN EDIT of mmc/the proxy (stageP95) — the protection trap is dead;
  // revise the case parameters (stage λ / shock factor) instead of weakening the assertions.
  it('без шока пик держит с запасом; с шоком (×1.4) рвёт с запасом', () => {
    const solved = solveM5(CAP_M5_TASK);
    const peak = solved.trajectory.stages[2]!;
    expect(peak.p95).toBeLessThan(peak.slo * 0.98);   // actual: 7.575 vs 12 (ratio 0.63)
    const mu = 1 / CAP_M5_TASK.serviceMean;
    const shockedP95 = stageP95(CAP_M5_TASK.stages[2]!.lambda * 1.4, mu, peak.capacity);
    expect(shockedP95).toBeGreaterThan(peak.slo * 1.02); // actual: Infinity (saturation 6.3 ≥ 5·μ)
  });
});

// ── UI invariants at the level of the CapstonePanel source ─────────────
describe('инвариант UI: честная кнопка M5 + фидбек без утечки истины', () => {
  const src = readFileSync(resolve(process.cwd(), 'apps/web/src/components/CapstonePanel.tsx'), 'utf8');
  it('M5-этап сдаётся через submitM5Stage (прокси И DES), старой лживой кнопки нет', () => {
    expect(src).toMatch(/submitM5Stage\(/);
    expect(src).not.toContain('Проверить траекторию (DES)'); // the button lied: DES was not called
  });
  it('все раскрывающие истину блоки идут через stageFeedback (3 этапа)', () => {
    expect((src.match(/stageFeedback\(/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(src).not.toContain('Врала: <b>');
    expect(src).not.toContain('Сломан: <b>');
  });
  it('🔴 фидбек получает СЕССИЮ, а не «сдан/не сдан» — иначе верный ответ печатается как неверный', () => {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const calls = code.match(/stageFeedback\([^,]*,/g) ?? [];
    expect(calls.length).toBe(3);
    for (const c of calls) expect(c).toBe('stageFeedback(ses,');
  });
});

describe('инвариант v3: LLM НЕ считает числа (grading-путь без llm-client)', () => {
  const TRUTH_MODULES = [
    'apps/web/src/logic/capstone.ts', 'apps/web/src/logic/capstone-clinic.ts',
    'apps/web/src/logic/pool.ts', 'apps/web/src/logic/m3.ts',
    'apps/web/src/logic/m5.ts', 'apps/web/src/logic/f-mode.ts', 'apps/web/src/logic/predict.ts',
    'apps/web/src/logic/estimate.ts', 'apps/web/src/logic/gate.ts', 'apps/web/src/logic/diagnosis.ts',
    'apps/web/src/components/CapstonePanel.tsx', 'apps/web/src/components/PoolPanel.tsx',
  ];
  it('ни один grading-модуль не импортит llm-client/fetchGenerate/fetchExplain', () => {
    for (const rel of TRUTH_MODULES) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      expect(src, `${rel} не должен тянуть LLM`).not.toMatch(/llm-client|fetchGenerate|fetchExplain/);
    }
  });
});
