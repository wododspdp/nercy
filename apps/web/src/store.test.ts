import { describe, it, expect, beforeEach } from 'vitest';
import type { RunResult } from '@ops/core';
import { useStore } from './store.js';
import { SyncRunner, type SimRunner } from './logic/runner.js';

/**
 * Полная игровая петля через store (SyncRunner, без Dexie):
 * выбор → Run(fail) → диагноз-до-правки → правка → Run(pass) → Сдать(pass).
 */
describe('store: игровая петля', () => {
  beforeEach(() => {
    // чистое состояние: тесты делят singleton-стор
    useStore.setState({
      runner: new SyncRunner(),
      persist: false,
      task: null,
      phase: 'build',
      running: false,
      visible: null,
      hidden: null,
      fails: 0,
      anyWrongDiagnosis: false,
      selectedNode: null,
      lastDiagnosis: null,
    });
  });

  it('🔴 смена задачи уносит контекст разбора: чужой записи в панелях не остаётся', async () => {
    /**
     * Ревью: `selectTask` сбрасывал visible/hidden, но НЕ `runContext`, а условие
     * рендера панелей (`RightPanel`) не требует visible. После смены задачи игрок
     * видел запись затора, графики, деньги и шапку выгрузки с `source` ПРЕДЫДУЩЕЙ
     * задачи. С покраской узлов по кадру это стало бы ещё заметнее: узлы новой
     * задачи красились бы записью старой.
     */
    const s = useStore.getState();
    await s.selectTask('t1-little-cafe');
    await useStore.getState().runVisible();
    const after = useStore.getState();
    expect(after.runContext).not.toBeNull();
    expect(after.runContext!.meta.source).toBe('t1-little-cafe');
    expect(after.runContext!.net.stations.some((st) => st.id === 'BAR')).toBe(true);

    // закрываем диагноз — иначе смена задачи заблокирована (и это правильно)
    useStore.getState().submitDiagnosis('rho_high');
    await useStore.getState().selectTask('t1-kingman-gateway');
    const next = useStore.getState();
    expect(next.task?.id).toBe('t1-kingman-gateway');
    expect(next.runContext).toBeNull(); // ← ключевое: чужой записи больше нет
    expect(next.frame).toBeNull();
  });

  it('практический прогон и сдача прогноза не оставляют запись от другого сида', async () => {
    const s = useStore.getState();
    await s.selectTask('t1-little-cafe');
    await useStore.getState().runVisible();
    expect(useStore.getState().runContext).not.toBeNull();
    // практика гоняется без телеметрии — старая запись обязана уйти
    useStore.setState({ practiceOnly: true });
    await useStore.getState().runPractice();
    expect(useStore.getState().runContext).toBeNull();
  });

  it('fail → диагноз блокирует правку → фикс → pass → hidden сдан', async () => {
    const s = useStore.getState();
    await s.selectTask('t1-little-cafe');
    expect(useStore.getState().config.servers['BAR']).toBe(1);

    // Run стартовой конфигурации → провал, редактор блокируется
    await useStore.getState().runVisible();
    expect(useStore.getState().visible?.pass).toBe(false);
    expect(useStore.getState().phase).toBe('diagnosing');
    expect(useStore.getState().fails).toBe(1);
    expect(useStore.getState().canEdit()).toBe(false);

    // правка ЗАБЛОКИРОВАНА до диагноза
    useStore.getState().setServers('BAR', 2);
    expect(useStore.getState().config.servers['BAR']).toBe(1); // не изменилось

    // диагноз (узел авто-выбран = горлышко)
    expect(useStore.getState().selectedNode).toBe('BAR');
    useStore.getState().submitDiagnosis('rho_high');
    expect(useStore.getState().lastDiagnosis?.correct).toBe(true);
    expect(useStore.getState().phase).toBe('build');
    expect(useStore.getState().canEdit()).toBe(true);

    // теперь правка проходит
    useStore.getState().setServers('BAR', 2);
    expect(useStore.getState().config.servers['BAR']).toBe(2);

    // Run → pass, доступно «Сдать»
    await useStore.getState().runVisible();
    expect(useStore.getState().visible?.pass).toBe(true);
    expect(useStore.getState().canSubmit()).toBe(true);

    // Сдать на hidden
    await useStore.getState().submitHidden();
    expect(useStore.getState().hidden?.pass).toBe(true);
    expect(useStore.getState().phase).toBe('passed');
  });

  it('неверный диагноз помечает anyWrongDiagnosis', async () => {
    await useStore.getState().selectTask('t1-little-cafe');
    await useStore.getState().runVisible();
    useStore.getState().selectNode('OUT'); // не горлышко
    useStore.getState().submitDiagnosis('wrong_split');
    expect(useStore.getState().lastDiagnosis?.correct).toBe(false);
    expect(useStore.getState().anyWrongDiagnosis).toBe(true);
    // истина названа словами (проверка 17.09): подпись причины, не её id
    expect(useStore.getState().message).toContain('«Утилизация выше порога (ρ→1)»');
    expect(useStore.getState().message).not.toContain('rho_high');
  });

  // регресс HIGH-1: правка после PASS инвалидирует visible → «Сдать» гаснет
  it('правка после visible-PASS сбрасывает visible (нельзя сдать старое)', async () => {
    await useStore.getState().selectTask('t1-little-cafe');
    useStore.getState().setServers('BAR', 2);
    await useStore.getState().runVisible();
    expect(useStore.getState().visible?.pass).toBe(true);
    expect(useStore.getState().canSubmit()).toBe(true);
    // правим конфиг → visible должен обнулиться, «Сдать» недоступно
    useStore.getState().setServers('BAR', 1);
    expect(useStore.getState().visible).toBeNull();
    expect(useStore.getState().canSubmit()).toBe(false);
  });

  // регресс MED: смена задачи заблокирована в phase='diagnosing'
  it('нельзя сменить задачу во время диагноза', async () => {
    await useStore.getState().selectTask('t1-little-cafe');
    await useStore.getState().runVisible(); // fail → diagnosing
    expect(useStore.getState().phase).toBe('diagnosing');
    await useStore.getState().selectTask('t1-kingman-gateway');
    expect(useStore.getState().task?.id).toBe('t1-little-cafe'); // не сменилась
  });

  // регресс MED: провал hidden журналируется (ветка 🔴 жива).
  // MockRunner: visible (jitter 0) проходит, hidden (jitter>0) валит — как урок вариабельности.
  it('провал hidden пишет журнал 🔴 при неверном диагнозе', async () => {
    const fakeRun = (p95: number): RunResult => ({
      throughput: 1, departures: 100, leadTimes: [], leadMean: p95, leadP50: p95, leadP95: p95,
      Lsystem: 1, dropped: 0, windowLen: 1,
      arrivals: 100, dlq: [], dlqCount: 0,
      retry: { attempts: 0, succeeded: 0, successByAttempt: [], exhausted: 0, rejected: 0, backoffTime: 0 },
      stations: [{ id: 'GATE', rho: 0.5, Lq: 1, Wq: 1, WqP50: 1, WqP95: 1, blockedShare: 0, delayContribution: 100, served: 100 }],
    });
    const mock: SimRunner = {
      async run(req): Promise<RunResult[]> {
        const p95 = (req.opts.jitter ?? 0) > 0 ? 999 : 1; // hidden → провал
        return Array.from({ length: req.opts.R }, () => fakeRun(p95));
      },
      dispose() {},
    };
    useStore.setState({ runner: mock, persist: false });
    await useStore.getState().selectTask('t1-kingman-gateway');
    useStore.getState().setServers('GATE', 2);
    await useStore.getState().runVisible();
    expect(useStore.getState().visible?.pass).toBe(true);
    useStore.setState({ anyWrongDiagnosis: true }); // грязный диагноз
    await useStore.getState().submitHidden();
    expect(useStore.getState().hidden?.pass).toBe(false);
    expect(useStore.getState().message).toContain('🔴'); // журнал провала = 🔴
  });
});

/**
 * Predict-режим (Ф7): worksheet-петля через store (SyncRunner, без Dexie).
 */
describe('store: predict-режим', () => {
  beforeEach(() => {
    useStore.setState({
      runner: new SyncRunner(), persist: false, task: null, phase: 'build',
      running: false, visible: null, hidden: null,
      worksheet: { rho: 0, wq: 0, ct: 0, l: 0, p95: 0 },
      predictCheck: null, predictTruth: null, runsUsed: 0, practiceOnly: false,
    });
  });

  it('selectTask predict → isPredict, worksheet сброшен, runsUsed=0', async () => {
    await useStore.getState().selectTask('p1-mm1-gateway');
    expect(useStore.getState().isPredict()).toBe(true);
    expect(useStore.getState().runBudget()).toBe(3);
    expect(useStore.getState().runsUsed).toBe(0);
    expect(useStore.getState().worksheet.rho).toBe(0);
  });

  it('runPractice заблокирован без practiceOnly; с ним — прогон без степ-чека', async () => {
    await useStore.getState().selectTask('p1-mm1-gateway');
    await useStore.getState().runPractice();
    expect(useStore.getState().visible).toBeNull(); // не запустился
    expect(useStore.getState().runsUsed).toBe(0);

    useStore.getState().togglePractice();
    await useStore.getState().runPractice();
    expect(useStore.getState().visible).not.toBeNull(); // числа показаны
    expect(useStore.getState().runsUsed).toBe(1);
    expect(useStore.getState().predictCheck).toBeNull(); // прогноз НЕ оценён
  });

  it('setWorksheetField обновляет поле и сбрасывает прошлый степ-чек', async () => {
    await useStore.getState().selectTask('p1-mm1-gateway');
    useStore.setState({ predictCheck: { verdicts: [], firstDivergent: null, grade: '🟢' } });
    useStore.getState().setWorksheetField('rho', 0.8);
    expect(useStore.getState().worksheet.rho).toBe(0.8);
    expect(useStore.getState().predictCheck).toBeNull();
  });

  it('submitPrediction: точный прогноз M/M/1 → предсказание оценено, runsUsed++', async () => {
    await useStore.getState().selectTask('p1-mm1-gateway');
    // ρ=0.8, Wq=4, CT=5, L=4 (аналитика). p95 — из DES, ставим заведомо в полосе (широкая).
    for (const [step, v] of [['rho', 0.8], ['wq', 4], ['ct', 5], ['l', 4]] as const) {
      useStore.getState().setWorksheetField(step, v);
    }
    // p95 берём из практического прогона, чтобы попасть в sim-полосу
    useStore.getState().togglePractice();
    await useStore.getState().runPractice();
    const p95 = useStore.getState().visible!.p95;
    useStore.getState().setWorksheetField('p95', p95);

    await useStore.getState().submitPrediction();
    const chk = useStore.getState().predictCheck!;
    expect(chk).not.toBeNull();
    // аналитические шаги ρ/Wq/CT/L должны совпасть (точный прогноз)
    for (const s of ['rho', 'wq', 'ct', 'l'] as const) {
      expect(chk.verdicts.find((v) => v.step === s)!.ok).toBe(true);
    }
    expect(useStore.getState().predictTruth?.station).toBe('GATE');
    expect(useStore.getState().runsUsed).toBe(2); // practice + submit
  });
});

/**
 * Theory gates (Ф8): gate-петля через store.
 */
describe('store: theory gate', () => {
  beforeEach(() => {
    useStore.setState({
      persist: false, view: 'trainer', gateBlock: null, gateAnswers: {}, gateResult: null,
    });
  });

  it('выбор блока → ответы → сдать: все верно → passed', async () => {
    useStore.getState().selectGateBlock('kingman');
    expect(useStore.getState().gateBlock).toBe('kingman');
    // отвечаем эталонами ИНСТАНСОВ из стора, а не шаблонов банка: задачи
    // параметризованы, и у шаблона числа другие (см. gate-param.test.ts)
    for (const p of useStore.getState().gateProblems) {
      useStore.getState().setGateAnswer(p.id, p.ask.kind === 'value' ? { value: p.answer!.value! } : { choice: p.answer!.choice! });
    }
    await useStore.getState().submitGate();
    const r = useStore.getState().gateResult!;
    expect(r.passed).toBe(true);
    expect(r.score).toBe(1);
    expect(useStore.getState().message).toContain('сдан');
  });

  it('правка ответа сбрасывает прошлый результат', () => {
    useStore.getState().selectGateBlock('little');
    useStore.setState({ gateResult: { verdicts: [], correct: 0, total: 3, score: 0, passed: false } });
    useStore.getState().setGateAnswer('g-little-1', { value: 1 });
    expect(useStore.getState().gateResult).toBeNull();
  });
});

/**
 * Estimate-режим (Ф9): гейт «statistics» + оценка по выборке.
 */
describe('store: estimate-режим', () => {
  beforeEach(() => {
    useStore.setState({
      persist: false, task: null, journalEntries: [],
      estimateSample: null, estimateTruth: null,
      estimateWorksheet: { lambda: 0, mu: 0, cv: 0, rho: 0 }, estimateCheck: null,
    });
  });

  it('estimate ЗАКРЫТ без gate-блока statistics', async () => {
    await useStore.getState().selectTask('e1-gateway');
    expect(useStore.getState().task).toBeNull(); // не выбралась
    expect(useStore.getState().message).toContain('statistics');
  });

  it('после statistics-gate → estimate открыт, выборка сгенерена, истина скрыта в truth', async () => {
    useStore.setState({ journalEntries: [{
      taskId: 'gate-statistics', tier: 1, principleTags: ['statistics'], journal: '🟢',
      passed: true, cost: 0, passRate: 1, fails: 0, diagnosisCorrect: true, ts: 1, mode: 'gate',
    }] });
    await useStore.getState().selectTask('e1-gateway');
    expect(useStore.getState().isEstimate()).toBe(true);
    expect(useStore.getState().estimateSample!.n).toBe(50);
    expect(useStore.getState().estimateTruth!.lambda).toBe(0.8); // движок держит истину
  });

  it('верные оценки (из выборки) → все в z·SE, журнал mode=estimate', async () => {
    useStore.setState({ journalEntries: [{
      taskId: 'gate-statistics', tier: 1, principleTags: ['statistics'], journal: '🟢',
      passed: true, cost: 0, passRate: 1, fails: 0, diagnosisCorrect: true, ts: 1, mode: 'gate',
    }] });
    await useStore.getState().selectTask('e1-gateway');
    const { sampleEstimates } = await import('./logic/estimate.js');
    const hat = sampleEstimates(useStore.getState().estimateSample!);
    for (const [p, v] of [['lambda', hat.lambda], ['mu', hat.mu], ['cv', hat.cv], ['rho', hat.rho]] as const) {
      useStore.getState().setEstimateField(p, v);
    }
    await useStore.getState().submitEstimate();
    expect(useStore.getState().estimateCheck!.allOk).toBe(true);
  });
});

describe('🔴 сдача без успешного видимого прогона невозможна и мимо кнопки (проверка 17.09)', () => {
  it('submitHidden после провального прогона ничего не сдаёт', async () => {
    useStore.setState({
      runner: new SyncRunner(), persist: false, task: null, phase: 'build', running: false,
      visible: null, hidden: null, fails: 0, anyWrongDiagnosis: false, selectedNode: null, lastDiagnosis: null,
    });
    await useStore.getState().selectTask('t1-little-cafe');
    await useStore.getState().runVisible();
    expect(useStore.getState().visible?.pass).toBe(false); // сцена: стартовая конфигурация проваливается
    await useStore.getState().submitHidden();
    expect(useStore.getState().hidden).toBeNull();
    expect(useStore.getState().phase).not.toBe('passed');
  });

  it('контроль: без прогона вовсе — тоже ничего', async () => {
    useStore.setState({ visible: null, hidden: null, running: false });
    await useStore.getState().selectTask('t1-little-cafe');
    await useStore.getState().submitHidden();
    expect(useStore.getState().hidden).toBeNull();
  });
});
