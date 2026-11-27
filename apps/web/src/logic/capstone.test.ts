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
    // сериализуем/десериализуем (как из Dexie) — состояние идентично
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
  // m3: узкое место — таможня (нужно ≥3 сервера); приём при 1 держит; доставка — ДОРОГА.
  it('m3: тривиальная расстановка {1,1} ПРОВАЛИВАЕТСЯ', () => {
    expect(scoreM3Design({ INTAKE: 1, CUSTOMS: 1 }, CAP_M3_TASK).pass).toBe(false);
  }, 120_000);
  it('m3: недобор на узком месте {1,2} ещё не держит (замер p95=20.813 > 17)', () => {
    /* ВТОРАЯ ловушка этапа, ставшая главной после смены физики. Игрок больше не может
       «качать доставку» (дорога серверов не принимает) и идёт по ρ: у таможни при
       2 серверах ρ = 0.9·1.8/2 = 0.81 < 1 — «стабильно, значит держим». Не держим:
       ρ<1 гарантирует лишь конечную очередь, а не SLO, и дорога уже съела 3 из 17. */
    const d = scoreM3Design({ INTAKE: 1, CUSTOMS: 2 }, CAP_M3_TASK);
    expect(d.pass).toBe(false);
    expect(d.p95).toBeGreaterThan(CAP_M3_SLO * 1.15); // запас провала ≥15 % — порог не «впритык»
  }, 120_000);
  it('m3: достижимое решение {1,3} держит SLO (замер p95=13.816 < 17)', () => {
    const d = scoreM3Design({ INTAKE: 1, CUSTOMS: 3 }, CAP_M3_TASK);
    expect(d.pass).toBe(true);
    expect(d.p95).toBeLessThan(CAP_M3_SLO * 0.85); // запас прохода ≥15 % с ДРУГОЙ стороны
    expect(d.applied).toBe(2);                     // решение реально применилось к обеим станциям
    expect(trueStationIds(CAP_M3_TASK)).toEqual(['INTAKE', 'CUSTOMS']);
  }, 120_000);

  it('m5: солвер находит выполнимый план', () => {
    expect(solveM5(CAP_M5_TASK).trajectory.feasible).toBe(true);
  });

  /**
   * 🔴 ЧИСЛО НА ЭКРАНЕ ПЕРЕСЧИТАНО ПЕРЕБОРОМ, А НЕ ЗАЯВЛЕНО.
   * Экран m3 честно говорит игроку, сколько расстановок помещается в бюджет
   * сцены. Такое число обязано равняться перебору, иначе честная на вид
   * оговорка была бы новой ложью — просто с другой стороны.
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
    // без бюджета перебирать нечего — число не должно притворяться конечным
    expect(m3BudgetLayouts({ ...CAP_M3_TASK, maxServers: undefined })).toBe(Infinity);
  });

  // forecast: задуманный путь — учесть АНОНСИРОВАННЫЙ пик; дефолт (только baseline) проваливается.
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
    // hidden-шок: оптимальный (без шока) план на шокированной задаче. Пиним конкретный
    // исход (детерминизм) И проверяем, что шок РАЗЛИЧАЮЩ (без шока план держит, с шоком — нет).
    const solved = solveM5(CAP_M5_TASK);
    expect(runTrajectory(CAP_M5_TASK, solved.decisions).feasible).toBe(true); // без шока держит
    const shocked = { ...CAP_M5_TASK, stages: CAP_M5_TASK.stages.map((s, i) => (i === 2 ? { ...s, lambda: s.lambda * 1.4 } : s)) };
    expect(runTrajectory(shocked, solved.decisions).feasible).toBe(false);    // шок СРЫВАЕТ → «Нет»
  });
});

// ── Ф53: ПЛЕЧО ДОСТАВКИ — ДОРОГА, А НЕ СТАНЦИЯ ───────────────────────────────
// До этой правки капстоун моделировал доставку станцией с очередью — ровно той
// ошибкой, которую Ф53 объявила ошибкой. Здесь она заперта числом с обеих сторон:
// эталон дороги (M/G/∞, внешний) и цена подмены (та же длина плеча станцией).
describe('🔴 Ф53: плечо доставки в капстоуне — дорога, и это меняет числа', () => {
  const RUN = { seed: 8_675_309, R: 40, warmup: 3_000, horizon: 50_000 };
  /** истинная сеть коридора с решением игрока {INTAKE:1, CUSTOMS:3}. */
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
    expect(bought.applied).toBe(2);        // DELIVERY не станция → не переконфигурировался
    expect(bought.p95).toBe(bare.p95);     // и p95 не сдвинулся ни на бит
  }, 120_000);

  it('🔴 ловушка «слуха» ЖИВА: качать доставку вместо таможни — провал', () => {
    // Игрок, поверивший легенде, льёт мощность в самый ДОЛГИЙ шаг (плечо 3.0 > таможни 1.8).
    // Замер: p95 = 18 213 при пороге 17 — провал в 1071 раз, а не «на волосок».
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
    expect(inTransit).toBeGreaterThan(ref.L * 0.9);   // замер 2.697
    expect(inTransit).toBeLessThan(ref.L * 1.1);
    expect(meanTime).toBeGreaterThan(XBORDER_DELIVERY_TIME * 0.9);
    expect(meanTime).toBeLessThan(XBORDER_DELIVERY_TIME * 1.1);
    expect(blocked).toBe(0);                          // за дорогой сток — ждать на разгрузке некому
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
    expect(rho).toBeGreaterThan(0.99);   // замер 1.000 — прибор занят всё время
    expect(lq).toBeGreaterThan(100);     // замер 14 983 — очередь, которой у дороги нет
    expect(st).toBeGreaterThan(road * 100); // замер 29 960 против 13.816 = ×2169
    expect(road).toBeLessThan(CAP_M3_SLO);  // и только дорога вообще проходит SLO
  }, 180_000);
});

// ── ревью MED: провал НЕ раскрывает истину (фикс. сид → пересдача была бы PASS по подсказке) ──
describe('stageFeedback: провал НЕ раскрывает истину', () => {
  // мутант (старый код) всегда печатал «Врала: <узел>» / «Узкое место: <пост>» /
  // «Сломан: <шаг>; шок план СОРВАН» — эти ассерты его ловят.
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
    expect(afterCorrect.passed).toBe(false); // сцена: серия не добрана
    for (const truth of truths) {
      const fb = stageFeedback(afterCorrect, truth);
      expect(fb).not.toContain('Неверно');
      expect(fb).toContain('✅ Верно');
      expect(fb).toContain(`серия 1 из ${STAGE_STREAK}`);
      expect(fb).not.toContain(truth);
      expect(fb).not.toContain('Врала');
    }
    // контроль: верный, затем неверный — снова «Неверно»
    expect(stageFeedback(answerScene(afterCorrect, false), truths[0]!)).toBe(STAGE_FAIL_FEEDBACK);
  });
});

// ── ревью LOW: resume по прогрессу ВЫБРАННОГО кейса + guard localStorage ──────
describe('resumeStage / sanitizeCaseIdx', () => {
  it('resumeStage: current в границах кейса; полный прогресс → последний под-эпизод', () => {
    let p = initialProgress();
    expect(resumeStage(p, CAPSTONE_STAGES)).toBe(0);
    p = advanceProgress(p, CAPSTONE_STAGES[0]!.id, true, 1);
    p = advanceProgress(p, CAPSTONE_STAGES[1]!.id, true, 2);
    expect(resumeStage(p, CAPSTONE_STAGES)).toBe(2);
    for (const s of CAPSTONE_STAGES) p = advanceProgress(p, s.id, true, 3);
    expect(p.current).toBe(CAPSTONE_STAGES.length);      // за границей списка
    expect(resumeStage(p, CAPSTONE_STAGES)).toBe(CAPSTONE_STAGES.length - 1); // зажато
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

// ── ревью MED: PASS этапа M5 = прокси-предфильтр И DES-подтверждение ──────────
describe('submitM5Stage: прокси И DES (xborder)', () => {
  it('солвер-план: прокси feasible, DES реально гоняется и подтверждает → pass', () => {
    const solved = solveM5(CAP_M5_TASK);
    const sub = submitM5Stage(CAP_M5_TASK, solved.decisions);
    expect(sub.proxy.feasible).toBe(true);
    expect(sub.des).not.toBeNull();
    expect(sub.des!).toHaveLength(CAP_M5_TASK.stages.length);
    expect(sub.des!.every((s) => s.pass)).toBe(true);
    expect(sub.pass).toBe(true);
    // DES-числа — реальный прогон, а не копия прокси (мутант «des=proxy» ловится)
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
    expect(sub.proxy.feasible).toBe(true); // прокси прошёл…
    expect(sub.pass).toBe(false);          // …но без DES-подтверждения PASS нет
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

// ── ревью LOW: страж «шок-ловушка живая с запасом» ────────────────────────────
describe('страж xborder: hidden-шок различающ с запасом ≥2%', () => {
  // ЕСЛИ ЭТОТ ТЕСТ УПАЛ ПОСЛЕ ПРАВКИ mmc/прокси (stageP95) — ловушка защиты убита,
  // пересмотри параметры кейса (λ этапов / factor шока), а не ослабляй ассерты.
  it('без шока пик держит с запасом; с шоком (×1.4) рвёт с запасом', () => {
    const solved = solveM5(CAP_M5_TASK);
    const peak = solved.trajectory.stages[2]!;
    expect(peak.p95).toBeLessThan(peak.slo * 0.98);   // факт: 7.575 vs 12 (ratio 0.63)
    const mu = 1 / CAP_M5_TASK.serviceMean;
    const shockedP95 = stageP95(CAP_M5_TASK.stages[2]!.lambda * 1.4, mu, peak.capacity);
    expect(shockedP95).toBeGreaterThan(peak.slo * 1.02); // факт: Infinity (насыщение 6.3 ≥ 5·μ)
  });
});

// ── ревью MED (оба): UI-инварианты уровня исходника CapstonePanel ─────────────
describe('инвариант UI: честная кнопка M5 + фидбек без утечки истины', () => {
  const src = readFileSync(resolve(process.cwd(), 'apps/web/src/components/CapstonePanel.tsx'), 'utf8');
  it('M5-этап сдаётся через submitM5Stage (прокси И DES), старой лживой кнопки нет', () => {
    expect(src).toMatch(/submitM5Stage\(/);
    expect(src).not.toContain('Проверить траекторию (DES)'); // кнопка врала: DES не вызывался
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
