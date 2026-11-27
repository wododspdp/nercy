import { describe, it, expect, beforeEach } from 'vitest';
import type { RunResult } from '@ops/core';
import { useStore } from './store.js';
import { SyncRunner, type SimRunner } from './logic/runner.js';

/**
 * The full game loop through the store (SyncRunner, without Dexie):
 * select → Run(fail) → diagnosis before the edit → edit → Run(pass) → Submit(pass).
 */
describe('store: игровая петля', () => {
  beforeEach(() => {
    // a clean state: the tests share a singleton store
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
     * `selectTask` reset visible/hidden but NOT `runContext`, while the render
     * condition of the panels (`RightPanel`) does not require visible. After a task change the player
     * saw the congestion recording, charts, money and the export header with the `source` of the PREVIOUS
     * task. With node colouring by frame it would be even more noticeable: the nodes of the new
     * task would be coloured by the recording of the old one.
     */
    const s = useStore.getState();
    await s.selectTask('t1-little-cafe');
    await useStore.getState().runVisible();
    const after = useStore.getState();
    expect(after.runContext).not.toBeNull();
    expect(after.runContext!.meta.source).toBe('t1-little-cafe');
    expect(after.runContext!.net.stations.some((st) => st.id === 'BAR')).toBe(true);

    // close the diagnosis — otherwise changing the task is blocked (and rightly so)
    useStore.getState().submitDiagnosis('rho_high');
    await useStore.getState().selectTask('t1-kingman-gateway');
    const next = useStore.getState();
    expect(next.task?.id).toBe('t1-kingman-gateway');
    expect(next.runContext).toBeNull(); // ← the key point: the foreign recording is gone
    expect(next.frame).toBeNull();
  });

  it('практический прогон и сдача прогноза не оставляют запись от другого сида', async () => {
    const s = useStore.getState();
    await s.selectTask('t1-little-cafe');
    await useStore.getState().runVisible();
    expect(useStore.getState().runContext).not.toBeNull();
    // practice runs without telemetry — the old recording must go
    useStore.setState({ practiceOnly: true });
    await useStore.getState().runPractice();
    expect(useStore.getState().runContext).toBeNull();
  });

  it('fail → диагноз блокирует правку → фикс → pass → hidden сдан', async () => {
    const s = useStore.getState();
    await s.selectTask('t1-little-cafe');
    expect(useStore.getState().config.servers['BAR']).toBe(1);

    // Run of the start configuration → fail, the editor is locked
    await useStore.getState().runVisible();
    expect(useStore.getState().visible?.pass).toBe(false);
    expect(useStore.getState().phase).toBe('diagnosing');
    expect(useStore.getState().fails).toBe(1);
    expect(useStore.getState().canEdit()).toBe(false);

    // the edit is BLOCKED until the diagnosis
    useStore.getState().setServers('BAR', 2);
    expect(useStore.getState().config.servers['BAR']).toBe(1); // unchanged

    // the diagnosis (the node is auto-selected = the bottleneck)
    expect(useStore.getState().selectedNode).toBe('BAR');
    useStore.getState().submitDiagnosis('rho_high');
    expect(useStore.getState().lastDiagnosis?.correct).toBe(true);
    expect(useStore.getState().phase).toBe('build');
    expect(useStore.getState().canEdit()).toBe(true);

    // now the edit goes through
    useStore.getState().setServers('BAR', 2);
    expect(useStore.getState().config.servers['BAR']).toBe(2);

    // Run → pass, "Submit" is available
    await useStore.getState().runVisible();
    expect(useStore.getState().visible?.pass).toBe(true);
    expect(useStore.getState().canSubmit()).toBe(true);

    // Submit on hidden
    await useStore.getState().submitHidden();
    expect(useStore.getState().hidden?.pass).toBe(true);
    expect(useStore.getState().phase).toBe('passed');
  });

  it('неверный диагноз помечает anyWrongDiagnosis', async () => {
    await useStore.getState().selectTask('t1-little-cafe');
    await useStore.getState().runVisible();
    useStore.getState().selectNode('OUT'); // not the bottleneck
    useStore.getState().submitDiagnosis('wrong_split');
    expect(useStore.getState().lastDiagnosis?.correct).toBe(false);
    expect(useStore.getState().anyWrongDiagnosis).toBe(true);
    // the truth is named in words: the label of the cause, not its id
    expect(useStore.getState().message).toContain('«Утилизация выше порога (ρ→1)»');
    expect(useStore.getState().message).not.toContain('rho_high');
  });

  // regression: an edit after PASS invalidates visible → "Submit" goes out
  it('правка после visible-PASS сбрасывает visible (нельзя сдать старое)', async () => {
    await useStore.getState().selectTask('t1-little-cafe');
    useStore.getState().setServers('BAR', 2);
    await useStore.getState().runVisible();
    expect(useStore.getState().visible?.pass).toBe(true);
    expect(useStore.getState().canSubmit()).toBe(true);
    // edit the config → visible must be reset, "Submit" unavailable
    useStore.getState().setServers('BAR', 1);
    expect(useStore.getState().visible).toBeNull();
    expect(useStore.getState().canSubmit()).toBe(false);
  });

  // regression: changing the task is blocked in phase='diagnosing'
  it('нельзя сменить задачу во время диагноза', async () => {
    await useStore.getState().selectTask('t1-little-cafe');
    await useStore.getState().runVisible(); // fail → diagnosing
    expect(useStore.getState().phase).toBe('diagnosing');
    await useStore.getState().selectTask('t1-kingman-gateway');
    expect(useStore.getState().task?.id).toBe('t1-little-cafe'); // not changed
  });

  // regression: a hidden fail is journalled (the 🔴 branch is alive).
  // MockRunner: visible (jitter 0) passes, hidden (jitter>0) fails — as a lesson in variability.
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
        const p95 = (req.opts.jitter ?? 0) > 0 ? 999 : 1; // hidden → fail
        return Array.from({ length: req.opts.R }, () => fakeRun(p95));
      },
      dispose() {},
    };
    useStore.setState({ runner: mock, persist: false });
    await useStore.getState().selectTask('t1-kingman-gateway');
    useStore.getState().setServers('GATE', 2);
    await useStore.getState().runVisible();
    expect(useStore.getState().visible?.pass).toBe(true);
    useStore.setState({ anyWrongDiagnosis: true }); // a dirty diagnosis
    await useStore.getState().submitHidden();
    expect(useStore.getState().hidden?.pass).toBe(false);
    expect(useStore.getState().message).toContain('🔴'); // the fail journal = 🔴
  });
});

/**
 * Predict mode: the worksheet loop through the store (SyncRunner, without Dexie).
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
    expect(useStore.getState().visible).toBeNull(); // did not start
    expect(useStore.getState().runsUsed).toBe(0);

    useStore.getState().togglePractice();
    await useStore.getState().runPractice();
    expect(useStore.getState().visible).not.toBeNull(); // the numbers are shown
    expect(useStore.getState().runsUsed).toBe(1);
    expect(useStore.getState().predictCheck).toBeNull(); // the forecast is NOT graded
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
    // ρ=0.8, Wq=4, CT=5, L=4 (analytics). p95 comes from DES, set surely within the band (a wide one).
    for (const [step, v] of [['rho', 0.8], ['wq', 4], ['ct', 5], ['l', 4]] as const) {
      useStore.getState().setWorksheetField(step, v);
    }
    // p95 is taken from the practice run to land in the sim band
    useStore.getState().togglePractice();
    await useStore.getState().runPractice();
    const p95 = useStore.getState().visible!.p95;
    useStore.getState().setWorksheetField('p95', p95);

    await useStore.getState().submitPrediction();
    const chk = useStore.getState().predictCheck!;
    expect(chk).not.toBeNull();
    // the analytic steps ρ/Wq/CT/L must match (an exact forecast)
    for (const s of ['rho', 'wq', 'ct', 'l'] as const) {
      expect(chk.verdicts.find((v) => v.step === s)!.ok).toBe(true);
    }
    expect(useStore.getState().predictTruth?.station).toBe('GATE');
    expect(useStore.getState().runsUsed).toBe(2); // practice + submit
  });
});

/**
 * Theory gates: the gate loop through the store.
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
    // answer with the references of the INSTANCES from the store, not of the bank templates: the problems
    // are parametrised, and a template has other numbers (see gate-param.test.ts)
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
 * Estimate mode: the "statistics" gate + estimation from a sample.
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
    expect(useStore.getState().task).toBeNull(); // not selected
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
    expect(useStore.getState().estimateTruth!.lambda).toBe(0.8); // the engine holds the truth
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
    expect(useStore.getState().visible?.pass).toBe(false); // the scene: the start configuration fails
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
