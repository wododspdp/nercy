import { describe, it, expect } from 'vitest';
import {
  CLINIC_ID, CLINIC_STAGES, CLINIC_TRUE_NET, CLINIC_M3_TASK, CLINIC_F_TASK, CLINIC_M5_TASK,
  CLINIC_SHOCKS, generateClinicWeek, naiveLongestService, rhoHatFromWeek, gradeClinicForensics,
  CLINIC_WEEK_VARIANTS,
} from './capstone-clinic.js';
import {
  CAPSTONE_ID, CAPSTONE_STAGES, CAP_M3_TASK, CAP_M5_TASK,
  initialProgress, isStageUnlocked, advanceProgress, capstoneComplete,
} from './capstone.js';
import { trueStationIds, scoreM3Design, generateM3Log, logHints } from './m3.js';
import { solveM5, runTrajectory, submitM5Stage, stageP95, type M5Decision } from './m5.js';
import { generateFData, baselineForecast, scoreF } from './f-mode.js';
import { generateSpot, deduceFirstError } from './pool.js';

// lesson "an oracle = false solvability": for each sub-episode — a trivial FAIL path
// + a PASS path REACHABLE by the player (a real engine run); the information needed to succeed is observable.

describe('клиника: реестр кейса и раздельный прогресс', () => {
  it('5 под-эпизодов той же M-лестницы; id НЕ пересекаются с первым кейсом', () => {
    expect(CLINIC_ID).not.toBe(CAPSTONE_ID);
    expect(CLINIC_STAGES).toHaveLength(5);
    expect(CLINIC_STAGES.map((s) => s.kind)).toEqual(['forensics', 'm3', 'forecast', 'm5', 'defense']);
    const ids1 = new Set(CAPSTONE_STAGES.map((s) => s.id));
    for (const s of CLINIC_STAGES) expect(ids1.has(s.id), `коллизия stage id ${s.id}`).toBe(false);
    // sub-episode tasks have different ids as well (the journal/db is keyed by taskId)
    expect(CLINIC_M3_TASK.id).not.toBe(CAP_M3_TASK.id);
    expect(CLINIC_M5_TASK.id).not.toBe(CAP_M5_TASK.id);
  });

  it('прогресс generic: каскад/complete работают на CLINIC_STAGES', () => {
    let p = initialProgress(CLINIC_ID);
    expect(p.caseId).toBe(CLINIC_ID);
    expect(isStageUnlocked(p, 1, CLINIC_STAGES)).toBe(false);
    p = advanceProgress(p, CLINIC_STAGES[0]!.id, true, 1, CLINIC_STAGES);
    expect(p.current).toBe(1);
    expect(isStageUnlocked(p, 1, CLINIC_STAGES)).toBe(true);
    // a failure does not advance
    p = advanceProgress(p, CLINIC_STAGES[1]!.id, false, 2, CLINIC_STAGES);
    expect(p.current).toBe(1);
    expect(isStageUnlocked(p, 2, CLINIC_STAGES)).toBe(false);
    for (const s of CLINIC_STAGES) p = advanceProgress(p, s.id, true, 3, CLINIC_STAGES);
    expect(capstoneComplete(p, CLINIC_STAGES)).toBe(true);
    // resume: plain data, JSON round trip (as from Dexie)
    const reloaded = JSON.parse(JSON.stringify(p));
    expect(reloaded.caseId).toBe(CLINIC_ID);
    expect(capstoneComplete(reloaded, CLINIC_STAGES)).toBe(true);
  });

  it('кейс — не копипаст логистики: другая λ/SLO/структура/ловушка', () => {
    expect(CLINIC_M3_TASK.lambda).not.toBe(CAP_M3_TASK.lambda);
    expect(CLINIC_M3_TASK.slo).not.toBe(CAP_M3_TASK.slo);
    // structure: the clinic has a rework loop (OSMOTR→OSMOTR) and a probabilistic split; the corridor is a linear chain
    const outs = (net: typeof CLINIC_TRUE_NET, id: string) => {
      const n = net.nodes.find((x) => x.id === id);
      return n && n.kind === 'station' ? n.out : [];
    };
    expect(outs(CLINIC_TRUE_NET, 'OSMOTR').some((e) => e.to === 'OSMOTR' && e.prob > 0)).toBe(true);
    expect(outs(CLINIC_TRUE_NET, 'OSMOTR').some((e) => e.to === 'WARD' && e.prob < 1)).toBe(true);
    for (const n of CAP_M3_TASK.trueNet.nodes) {
      if (n.kind === 'station') expect(n.out.filter((e) => e.prob > 0)).toHaveLength(1); // the corridor is linear
    }
    // the m5 trap: the clinic has a cheap technology (outsourcing with a cap), the corridor does not
    expect(CLINIC_M5_TASK.cheap).toBeDefined();
    expect(CAP_M5_TASK.cheap).toBeUndefined();
    expect(CLINIC_M5_TASK.serviceMean).not.toBe(CAP_M5_TASK.serviceMean);
  });
});

describe('клиника · 1 forensics: узкое место по данным недели (истина — DES)', () => {
  const week = generateClinicWeek();

  it('истина движка: узкое место — ОСМОТР (max delayContribution), детерминировано', () => {
    expect(week.bottleneck).toBe('OSMOTR');
    // regeneration → the same verdict (fixed seed)
    expect(generateClinicWeek().bottleneck).toBe('OSMOTR');
  });

  it('тривиальный путь FAIL: «самый долгий сервис» указывает на ПАЛАТУ — это не узкое место', () => {
    const naive = naiveLongestService(week);
    expect(naive).toBe('WARD'); // τ̂ of the ward is the largest — the bait works
    expect(gradeClinicForensics(week, naive).correct).toBe(false);
  });

  it('достижимый путь PASS: ρ̂=served·τ̂/(c·T) из ПОКАЗАННЫХ строк → argmax = OSMOTR', () => {
    // the information needed to succeed is rendered: rows contain served/τ̂/staff, the window is known
    expect(week.windowLen).toBeGreaterThan(0);
    for (const r of week.rows) {
      expect(r.served).toBeGreaterThan(0);
      expect(r.meanServiceHat).toBeGreaterThan(0);
      expect(r.servers).toBeGreaterThanOrEqual(1);
    }
    const rho = rhoHatFromWeek(week);
    const top = rho.reduce((a, b) => (b.rhoHat > a.rhoHat ? b : a));
    expect(top.id).toBe('OSMOTR');
    expect(gradeClinicForensics(week, top.id).correct).toBe(true);
  });
});

describe('клиника · 2 m3: модель потока РЕШАЕМА, но НЕ тривиальна (истина — DES)', () => {
  it('лог наблюдаем: λ̂≈1.15, у осмотра видна петля (→OSMOTR) и сплит (→WARD)', () => {
    const hints = logHints(generateM3Log(CLINIC_M3_TASK.trueNet, CLINIC_M3_TASK.lambda, CLINIC_M3_TASK.demandCv, 42, 200));
    expect(hints.lambdaHat).toBeGreaterThan(0.95);
    expect(hints.lambdaHat).toBeLessThan(1.4);
    const osm = hints.stations.find((s) => s.id === 'OSMOTR')!;
    expect(osm.routing.some((r) => r.to === 'OSMOTR' && r.frac > 0.03)).toBe(true); // rework is observable
    expect(osm.routing.some((r) => r.to === 'WARD' && r.frac > 0.15 && r.frac < 0.45)).toBe(true);
    expect(trueStationIds(CLINIC_M3_TASK)).toEqual(['TRIAGE', 'OSMOTR', 'WARD']);
  });

  it('тривиальная расстановка {1,1,1} ПРОВАЛИВАЕТСЯ (нестабильна)', () => {
    expect(scoreM3Design({ TRIAGE: 1, OSMOTR: 1, WARD: 1 }, CLINIC_M3_TASK).pass).toBe(false);
  }, 120_000);

  it('недобор на осмотре {2,2,1} НЕ держит (петля раздувает λ осмотра)', () => {
    const r = scoreM3Design({ TRIAGE: 2, OSMOTR: 2, WARD: 1 }, CLINIC_M3_TASK);
    expect(r.pass).toBe(false);
    expect(r.p95).toBeGreaterThan(CLINIC_M3_TASK.slo);
  }, 120_000);

  it('триаж на 1 посте {1,3,1} НЕ держит (весь поток идёт через триаж)', () => {
    expect(scoreM3Design({ TRIAGE: 1, OSMOTR: 3, WARD: 1 }, CLINIC_M3_TASK).pass).toBe(false);
  }, 120_000);

  it('достижимое решение {2,3,1} держит SLO — палата на 1 посте ок («жалобы» — ложь)', () => {
    const r = scoreM3Design({ TRIAGE: 2, OSMOTR: 3, WARD: 1 }, CLINIC_M3_TASK);
    expect(r.pass).toBe(true);
    expect(r.p95).toBeLessThan(CLINIC_M3_TASK.slo);
    expect(r.applied).toBe(3);
  }, 120_000);
});

describe('клиника · 3 forecast: эпид-волна против наивного бейслайна', () => {
  const data = generateFData(CLINIC_F_TASK);
  const base = baselineForecast(CLINIC_F_TASK, data.history);

  it('тривиальный путь FAIL: чистый бейслайн (hw=10) волну не знает — не бьёт', () => {
    expect(scoreF(CLINIC_F_TASK, [...base], 10, data).pass).toBe(false);
  });

  it('достижимый путь PASS: анонс (+50 на 2-й день, +30 на 3-й) учтён → бьёт бейслайн', () => {
    const informed = base.map((x, i) => (i === 1 ? x + 50 : i === 2 ? x + 30 : x));
    const s = scoreF(CLINIC_F_TASK, informed, 10, data);
    expect(s.pass).toBe(true);
    expect(s.pinball).toBeLessThan(s.pinballBaseline);
  });

  it('инфо для успеха РЕНДЕРИТСЯ: нарратив называет надбавки и дни волны', () => {
    // ForecastStage prints task.narrative verbatim — the announced numbers are available to the player
    expect(CLINIC_F_TASK.narrative).toContain('+50');
    expect(CLINIC_F_TASK.narrative).toContain('+30');
    expect(CLINIC_F_TASK.narrative).toContain('2-й день');
    expect(CLINIC_F_TASK.narrative).toContain('3-й');
  });
});

describe('клиника · 4 m5: найм с лагом + необратимая ловушка аутсорса', () => {
  it('тривиальный путь FAIL: без найма SLO падает', () => {
    expect(runTrajectory(CLINIC_M5_TASK, CLINIC_M5_TASK.stages.map(() => ({ hire: 0, fire: 0 }))).feasible).toBe(false);
  });

  it('ловушка: аутсорс НЕ спасти даже max-наймом — падает ИМЕННО на пике (потолок 8 < нужных 9)', () => {
    const dec: M5Decision[] = [{ hire: 3, fire: 0, tech: 'cheap' }, { hire: 3, fire: 0 }, { hire: 3, fire: 0 }, { hire: 0, fire: 0 }];
    const t = runTrajectory(CLINIC_M5_TASK, dec);
    expect(t.tech).toBe('cheap');
    expect(t.feasible).toBe(false);
    expect(t.stages[2]!.pass).toBe(false);                    // the peak is broken by the cap
    expect(t.stages[2]!.capacity).toBe(CLINIC_M5_TASK.cheap!.maxCapacity); // hit exactly the cap
    // the temptation is real: outsourcing holds all NON-peak stages (and is half the price)
    expect(t.stages.filter((_, i) => i !== 2).every((s) => s.pass)).toBe(true);
    expect(CLINIC_M5_TASK.cheap!.costPerStage).toBeLessThan(CLINIC_M5_TASK.flex.costPerStage);
  });

  it('солвер (эталон): выполнимый план существует и выбирает СВОЙ ШТАТ (flex)', () => {
    const solved = solveM5(CLINIC_M5_TASK);
    expect(solved.trajectory.feasible).toBe(true);
    expect(solved.trajectory.tech).toBe('flex');
  });

  it('достижимый путь PASS: явный план игрока (нанять 1→3 заранее, уволить на спаде) держит SLO', () => {
    const dec: M5Decision[] = [{ hire: 1, fire: 0, tech: 'flex' }, { hire: 3, fire: 0 }, { hire: 0, fire: 0 }, { hire: 0, fire: 3 }];
    const t = runTrajectory(CLINIC_M5_TASK, dec);
    expect(t.feasible).toBe(true);
    // capacities by stage: 5 → 6 → 9 (peak) → 6
    expect(t.stages.map((s) => s.capacity)).toEqual([5, 6, 9, 6]);
  });

  it('инфо для успеха РЕНДЕРИТСЯ: нарратив называет потолок аутсорса и лаг', () => {
    expect(CLINIC_M5_TASK.narrative).toContain('потолок 8');
    expect(CLINIC_M5_TASK.narrative).toContain('через 1 этап');
  });
});

describe('клиника · 4b: сдача этапа через submitM5Stage — прокси И DES (ревью MED)', () => {
  it('решение игрока [+1,+3,0,-3] flex: DES реально гоняется и подтверждает → PASS', () => {
    const dec: M5Decision[] = [{ hire: 1, fire: 0, tech: 'flex' }, { hire: 3, fire: 0 }, { hire: 0, fire: 0 }, { hire: 0, fire: 3 }];
    const sub = submitM5Stage(CLINIC_M5_TASK, dec);
    expect(sub.proxy.feasible).toBe(true);
    expect(sub.des).not.toBeNull();
    expect(sub.des!).toHaveLength(4);
    expect(sub.des!.every((s) => s.pass && Number.isFinite(s.p95) && s.p95 > 0)).toBe(true);
    expect(sub.pass).toBe(true);
    // a real run, not a copy of the proxy (the "des=proxy" mutant is caught)
    for (let i = 0; i < 4; i++) expect(sub.des![i]!.p95).not.toBe(sub.proxy.stages[i]!.p95);
  }, 120_000);

  it('cheap-максимум: прокси-предфильтр отсекает (des НЕ гоняется), pass=false', () => {
    // IMPORTANT (measured): a direct verifyTrajectoryDES at the cheap maximum would give
    // p95≈1.71 < SLO 1.8 — DES alone MISSES the trap. The trap rests on
    // the proxy pre-filter (1.8585 > 1.8), so the composition is strictly "proxy AND DES"
    // with the pre-filter — the order must not be changed.
    const dec: M5Decision[] = [{ hire: 3, fire: 0, tech: 'cheap' }, { hire: 3, fire: 0 }, { hire: 3, fire: 0 }, { hire: 0, fire: 0 }];
    const sub = submitM5Stage(CLINIC_M5_TASK, dec, 0,
      () => { throw new Error('DES не должен запускаться при infeasible-прокси'); });
    expect(sub.proxy.feasible).toBe(false);
    expect(sub.proxy.stages[2]!.pass).toBe(false); // it is the peak that is broken
    expect(sub.des).toBeNull();
    expect(sub.pass).toBe(false);
  });
});

describe('клиника · стражи: ловушка и шок живые с запасом ≥2% (ревью LOW)', () => {
  // IF ANY OF THESE TESTS FAILS AFTER EDITING mmc/the proxy (stageP95) — the trap
  // is dead; revisit the case parameters (peak λ / outsourcing cap / shock factor),
  // do NOT weaken the assertions. The case numbers are fixed by design — do not change them.
  const mu = 1 / CLINIC_M5_TASK.serviceMean; // = 2
  const slo = CLINIC_M5_TASK.stages[2]!.slo; // = 1.8

  it('ловушка аутсорса: cheap-максимум на пике рвёт SLO с запасом >2% (факт ≈3.25%)', () => {
    const peakP95 = stageP95(CLINIC_M5_TASK.stages[2]!.lambda, mu, CLINIC_M5_TASK.cheap!.maxCapacity);
    expect(peakP95).toBeGreaterThan(slo * 1.02); // actual: 1.8585 vs 1.836
    // while in-house staff (9 positions) holds the peak with margin — the trap can be avoided
    expect(stageP95(CLINIC_M5_TASK.stages[2]!.lambda, mu, 9)).toBeLessThan(slo * 0.98); // actual: 1.6287
  });

  it('hidden-шок: без шока пик держит с запасом; пик ×1.3 рвёт с запасом (факт ratio ≈1.49)', () => {
    const solved = solveM5(CLINIC_M5_TASK);
    const peak = solved.trajectory.stages[CLINIC_SHOCKS[0]!.stageIdx]!;
    expect(peak.p95).toBeLessThan(slo * 0.98);
    const shockedP95 = stageP95(
      CLINIC_M5_TASK.stages[CLINIC_SHOCKS[0]!.stageIdx]!.lambda * CLINIC_SHOCKS[0]!.factor,
      mu, peak.capacity,
    );
    expect(shockedP95).toBeGreaterThan(slo * 1.02); // actual: 2.6871 vs 1.836
  });
});

describe('клиника · 5 defense: spot-the-error + hidden-шок', () => {
  it('сломанный шаг ведомости однозначен на сиде кейса', () => {
    const seed = CLINIC_STAGES[4]!.seed!;
    const sc = generateSpot(seed);
    expect(deduceFirstError(sc)).toBe(sc.injected);
  });

  it('шок ДЕТЕРМИНИРОВАН и РАЗЛИЧАЮЩ: без шока план держит, пик +30% его срывает', () => {
    const solved = solveM5(CLINIC_M5_TASK);
    expect(runTrajectory(CLINIC_M5_TASK, solved.decisions).feasible).toBe(true);
    const { stageIdx, factor } = CLINIC_SHOCKS[0]!;
    const shocked = {
      ...CLINIC_M5_TASK,
      stages: CLINIC_M5_TASK.stages.map((s, i) => (i === stageIdx ? { ...s, lambda: s.lambda * factor } : s)),
    };
    expect(runTrajectory(shocked, solved.decisions).feasible).toBe(false); // the answer "No" is reachable by calculation
  });
});

/**
 * WEEK SCENES: CYCLING THROUGH THREE POSTS NO LONGER PASSES THE STAGE.
 *
 * There was ONE hard-wired week and three answer options — the answer "examination" was memorized on
 * the first pass, and the stage was passed by clicking. Now every attempt gets its own
 * staffing, and different staffings have DIFFERENT bottlenecks. Two requirements
 * for such a rotation, both checked by the engine, not by promise:
 *   1) the answer really varies (otherwise the rotation is decoration);
 *   2) the path reachable by the player (argmax ρ̂ over the SHOWN rows) matches
 *      the engine's truth (max delayContribution) in EVERY scene — otherwise changing
 *      the staffing would make the stage unfair.
 */
describe('клиника · 1 forensics: сцены недели меняют ответ и остаются решаемыми', () => {
  const weeks = CLINIC_WEEK_VARIANTS.map((_, i) => generateClinicWeek(i));

  it('сцена 0 — исходная неделя кейса (расстановка 2/2/1, узкое место ОСМОТР)', () => {
    expect(generateClinicWeek(0)).toEqual(generateClinicWeek());
    expect(weeks[0]!.bottleneck).toBe('OSMOTR');
  });

  it('🔴 узкое место ГУЛЯЕТ по сценам — заучить один ответ нельзя', () => {
    const answers = weeks.map((w) => w.bottleneck);
    expect(new Set(answers).size, `ответы по сценам: ${answers.join(', ')}`).toBeGreaterThanOrEqual(3);
  });

  it('🔴 в КАЖДОЙ сцене достижимый путь (argmax ρ̂) совпадает с истиной движка', () => {
    weeks.forEach((w, i) => {
      const byRho = rhoHatFromWeek(w).reduce((a, b) => (b.rhoHat > a.rhoHat ? b : a)).id;
      expect(byRho, `сцена ${i} (${CLINIC_WEEK_VARIANTS[i]!.join('/')}): ρ̂ против delayContribution`).toBe(w.bottleneck);
      expect(gradeClinicForensics(w, byRho).correct).toBe(true);
    });
  });

  it('сцены различимы глазом: показанные строки не повторяются', () => {
    const shown = weeks.map((w) => w.rows.map((r) => `${r.id}:${r.servers}:${r.served}`).join('|'));
    expect(new Set(shown).size, 'каждая сцена — свои числа').toBe(weeks.length);
  });

  it('индекс сцены заворачивается по кругу (попыток может быть сколько угодно)', () => {
    const n = CLINIC_WEEK_VARIANTS.length;
    expect(generateClinicWeek(n).bottleneck).toBe(weeks[0]!.bottleneck);
    expect(generateClinicWeek(n + 2).bottleneck).toBe(weeks[2]!.bottleneck);
  });
});
