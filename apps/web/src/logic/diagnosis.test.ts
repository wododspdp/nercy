import { describe, it, expect } from 'vitest';
import { gradeDiagnosis, inferCause } from './diagnosis.js';
import type { RunSummary } from './summary.js';

const task = {
  stations: [
    { id: 'A', serviceCv: 1 },
    { id: 'B', serviceCv: 2.0 },
  ],
};

function summaryWith(bottleneck: string, over: Partial<Record<string, number>> = {}): RunSummary {
  return {
    kind: 'visible', pass: false, passRate: 0.3, p95: 20, p95Sd: 1, p95Ci: { lo: 19, hi: 21 }, replications: 5, slo: 10, cost: 100, budget: 300, withinBudget: true,
    bottleneck,
    stations: [
      { id: 'A', rho: 0.9, Lq: 5, WqP95: 20, blockedShare: over['A'] ?? 0, delayContribution: 500, servers: 1 },
      { id: 'B', rho: 0.6, Lq: 2, WqP95: 8, blockedShare: over['B'] ?? 0, delayContribution: 200, servers: 1 },
    ],
  };
}

describe('диагноз', () => {
  it('верный узел + верная причина → correct', () => {
    const g = gradeDiagnosis({ nodeId: 'A', cause: 'rho_high' }, summaryWith('A'), task);
    expect(g.nodeCorrect).toBe(true);
    expect(g.causeCorrect).toBe(true);
    expect(g.correct).toBe(true);
  });

  it('неверный узел → correct=false, показывает истину', () => {
    const g = gradeDiagnosis({ nodeId: 'B', cause: 'rho_high' }, summaryWith('A'), task);
    expect(g.nodeCorrect).toBe(false);
    expect(g.correct).toBe(false);
    expect(g.trueNode).toBe('A');
  });

  it('inferCause: блокировка приоритетнее', () => {
    expect(inferCause({ id: 'A', rho: 0.9, Lq: 5, WqP95: 20, blockedShare: 0.2, delayContribution: 1, servers: 1 }, task)).toBe('buffer_blocking');
  });

  it('inferCause: высокий сервисный CV', () => {
    expect(inferCause({ id: 'B', rho: 0.5, Lq: 1, WqP95: 4, blockedShare: 0, delayContribution: 1, servers: 1 }, task)).toBe('service_cv');
  });
});

/*
 * 🔴 Проверка 17.09: две кнопки из пяти не засчитывались НИКОГДА — эвристика их
 * не умела. Сцены ниже — настоящие прогоны задач, какие мог бы сгенерировать LLM.
 */
import { CURATED, TaskDSL, type Task } from '@ops/tasks';
import { fullConfig } from '@ops/solver';
import { simulateTask } from './simulate-task.js';
import { summarize } from './summary.js';
import { VISIBLE } from './profiles.js';

function oneStation(demandCv: number, serviceCv: number): Task {
  return TaskDSL.parse({
    id: 't-arrival-cv', tier: 1, title: 'Рваный приход', domain: 'classic', narrative: 'Клиенты приходят пачками.',
    source: { id: 'SRC', route: 'КАССА' },
    stations: [{ id: 'КАССА', serviceMean: 1, serviceCv, out: [{ to: 'SINK', prob: 1 }], servers: { min: 1, max: 3, costPerServer: 100 } }],
    demand: { lambda: 0.7, cv: demandCv }, slo: { p95LeadTime: 5 }, budget: 300, principleTags: ['variability'],
  }) as Task;
}

function splitTask(pA: number, lambda = 1): Task {
  return TaskDSL.parse({
    id: 't-wrong-split', tier: 1, title: 'Кривой сплит', domain: 'classic', narrative: 'Диспетчер шлёт почти всех в A.',
    source: { id: 'SRC', route: 'DISP' },
    stations: [
      { id: 'DISP', serviceMean: 0.001, serviceCv: 0, out: [{ to: 'A', prob: pA }, { to: 'B', prob: 1 - pA }], servers: { min: 1, max: 1, costPerServer: 0 } },
      { id: 'A', serviceMean: 1, serviceCv: 1, out: [{ to: 'SINK', prob: 1 }], servers: { min: 1, max: 2, costPerServer: 100 } },
      { id: 'B', serviceMean: 1, serviceCv: 1, out: [{ to: 'SINK', prob: 1 }], servers: { min: 1, max: 2, costPerServer: 100 } },
    ],
    demand: { lambda, cv: 1 }, slo: { p95LeadTime: 5 }, budget: 300, principleTags: ['pooling'],
  }) as Task;
}

function grade(t: Task, cause: Parameters<typeof gradeDiagnosis>[0]['cause']) {
  const cfg = fullConfig(t);
  const s = summarize(t, cfg, simulateTask(t, cfg, VISIBLE), 'visible');
  return gradeDiagnosis({ nodeId: s.bottleneck!, cause }, s, t);
}

describe('🔴 «Вариабельность прихода» достижима', () => {
  it('cv прихода 3 на узле у источника → истина arrival_cv, кнопка засчитана', () => {
    const g = grade(oneStation(3, 1), 'arrival_cv');
    expect(g.trueCause).toBe('arrival_cv');
    expect(g.correct).toBe(true);
  });
  it('рваный приход доезжает до горлышка ниже по течению через слабо загруженный узел', () => {
    const t = TaskDSL.parse({
      id: 't-arrival-cv-down', tier: 1, title: 'Рваный приход', domain: 'classic', narrative: 'Пачками, через быстрый приём.',
      source: { id: 'SRC', route: 'ПРИЁМ' },
      stations: [
        { id: 'ПРИЁМ', serviceMean: 0.1, serviceCv: 1, out: [{ to: 'КАССА', prob: 1 }], servers: { min: 1, max: 1, costPerServer: 0 } },
        { id: 'КАССА', serviceMean: 1, serviceCv: 1, out: [{ to: 'SINK', prob: 1 }], servers: { min: 1, max: 3, costPerServer: 100 } },
      ],
      demand: { lambda: 0.7, cv: 3 }, slo: { p95LeadTime: 5 }, budget: 300, principleTags: ['variability'],
    }) as Task;
    const g = grade(t, 'arrival_cv');
    expect(g.trueNode).toBe('КАССА');
    expect(g.trueCause).toBe('arrival_cv');
  });
  it('контроль: пуассоновский приход при той же сети → не arrival_cv', () => {
    expect(grade(oneStation(1, 1), 'arrival_cv').trueCause).toBe('rho_high');
  });
  it('обслуживание рванее прихода → service_cv (берётся бОльшая вариабельность)', () => {
    expect(grade(oneStation(1.6, 2.5), 'service_cv').trueCause).toBe('service_cv');
  });
});

describe('🔴 «Ошибочный сплит» достижим', () => {
  it('сплит 90/10 на равные ветви → истина wrong_split', () => {
    const g = grade(splitTask(0.9), 'wrong_split');
    expect(g.trueNode).toBe('A');
    expect(g.trueCause).toBe('wrong_split');
    expect(g.correct).toBe(true);
  });
  it('контроль: сплит 60/40 (как t1-split-operators) — перегрева с простоем нет → rho_high', () => {
    expect(grade(splitTask(0.6), 'wrong_split').trueCause).toBe('rho_high');
  });
  it('контроль по условию «перегрев»: разрыв большой (75/25), но горлышко не горячее → rho_high', () => {
    expect(grade(splitTask(0.75), 'wrong_split').trueCause).toBe('rho_high');
  });
  it('контроль по условию «простой соседа»: оба плеча горячие (55/45 при λ=1.6) → rho_high', () => {
    const g = grade(splitTask(0.55, 1.6), 'wrong_split');
    expect(g.trueNode).toBe('A');
    expect(g.trueCause).toBe('rho_high');
  });
});

describe('🔴 вердикты курированного банка от новой эвристики не изменились', () => {
  /* замер 17.09 до правки — истинная причина на стартовой конфигурации, VISIBLE */
  const EXPECTED: Record<string, string> = {
    't1-little-cafe': 'BAR/rho_high', 't1-kingman-gateway': 'GATE/rho_high',
    't1-variability-manual': 'MANUAL/service_cv', 't1-pooling-retainer': 'POOL/rho_high',
    't1-buffer-ward': 'TRIAGE/buffer_blocking', 't1-split-operators': 'A/rho_high',
    't2-toc-bottleneck': 'S2/rho_high', 't2-subordination': 'SLOW/rho_high',
    't2-buffer-sizing': 'S1/buffer_blocking', 't2-two-streams': 'SHARED/rho_high',
    't2-frontier-tradeoff': 'GATE/rho_high', 't2-rework-loop': 'WORK/rho_high',
    't1-retry-capacity': 'ОБРАБОТКА/rho_high', 't1-transit-leadtime': 'ВЫДАЧА/rho_high',
    't2-forkjoin-slowest': 'МЕДЛЕННАЯ/rho_high',
  };
  it('таблица покрывает весь банк', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(CURATED.map((t) => t.id).sort());
  });
  for (const t of CURATED) {
    it(`${t.id}`, () => {
      const g = grade(t, 'rho_high');
      expect(`${g.trueNode}/${g.trueCause}`).toBe(EXPECTED[t.id]);
    }, 120_000);
  }
});

import { diagnosisTruth } from './diagnosis.js';

describe('🔴 блокировка: засчитывается и заблокированный узел, и держащий буфер (проверка 17.09)', () => {
  const ward = CURATED.find((t) => t.id === 't1-buffer-ward')!;
  const sizing = CURATED.find((t) => t.id === 't2-buffer-sizing')!;

  it('t1-buffer-ward: «WARD + блокировка» верно, «TRIAGE + блокировка» верно', () => {
    const w = grade(ward, 'buffer_blocking');
    expect(w.trueNode).toBe('TRIAGE');
    expect(w.blockingBuffer).toBe('WARD');
    const cfg = fullConfig(ward);
    const s = summarize(ward, cfg, simulateTask(ward, cfg, VISIBLE), 'visible');
    expect(gradeDiagnosis({ nodeId: 'WARD', cause: 'buffer_blocking' }, s, ward).correct).toBe(true);
    expect(gradeDiagnosis({ nodeId: 'TRIAGE', cause: 'buffer_blocking' }, s, ward).correct).toBe(true);
    // причина всё равно обязана совпасть
    expect(gradeDiagnosis({ nodeId: 'WARD', cause: 'rho_high' }, s, ward).correct).toBe(false);
  });

  it('t2-buffer-sizing: S2 засчитан, а S3 (дальше по течению) — нет', () => {
    const cfg = fullConfig(sizing);
    const s = summarize(sizing, cfg, simulateTask(sizing, cfg, VISIBLE), 'visible');
    expect(gradeDiagnosis({ nodeId: 'S2', cause: 'buffer_blocking' }, s, sizing).correct).toBe(true);
    expect(gradeDiagnosis({ nodeId: 'S3', cause: 'buffer_blocking' }, s, sizing).nodeCorrect).toBe(false);
  });

  it('контроль: без блокировки узел с буфером ниже горлышка НЕ засчитывается', () => {
    const summary = {
      kind: 'visible', pass: false, passRate: 0, p95: 20, p95Sd: 1, p95Ci: { lo: 19, hi: 21 }, replications: 5,
      slo: 10, cost: 0, budget: 300, withinBudget: true, bottleneck: 'TRIAGE',
      stations: [
        { id: 'TRIAGE', rho: 0.9, Lq: 5, WqP95: 20, blockedShare: 0, delayContribution: 500, servers: 1 },
        { id: 'WARD', rho: 0.5, Lq: 1, WqP95: 3, blockedShare: 0, delayContribution: 100, servers: 1 },
      ],
    } as const;
    const g = gradeDiagnosis({ nodeId: 'WARD', cause: 'rho_high' }, { ...summary, stations: [...summary.stations] }, ward);
    expect(g.trueCause).toBe('rho_high');
    expect(g.blockingBuffer).toBeUndefined();
    expect(g.nodeCorrect).toBe(false);
  });

  it('экран называет пару и причину словами, а не id', () => {
    const t = diagnosisTruth(grade(ward, 'rho_high'));
    expect(t).toContain('TRIAGE');
    expect(t).toContain('буфером WARD');
    expect(t).toContain('«Блокировка буфером»');
    expect(t).not.toContain('buffer_blocking');
  });
});

describe('🔴 блокировка за развилкой: засчитан только узел С БУФЕРОМ', () => {
  it('X → {P без буфера, Q с буфером}: держит Q, «P + блокировка» не засчитан', () => {
    const task = {
      stations: [
        { id: 'X', serviceCv: 1, out: [{ to: 'P', prob: 0.5 }, { to: 'Q', prob: 0.5 }] },
        { id: 'P', serviceCv: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'Q', serviceCv: 1, out: [{ to: 'SINK', prob: 1 }], buffer: { min: 0, max: 3, costPerUnit: 10 } },
      ],
    };
    const summary: RunSummary = {
      kind: 'visible', pass: false, passRate: 0, p95: 20, p95Sd: 1, p95Ci: { lo: 19, hi: 21 }, replications: 5,
      slo: 10, cost: 0, budget: 300, withinBudget: true, bottleneck: 'X',
      stations: [
        { id: 'X', rho: 0.6, Lq: 5, WqP95: 20, blockedShare: 0.3, delayContribution: 500, servers: 1 },
        { id: 'P', rho: 0.3, Lq: 0, WqP95: 1, blockedShare: 0, delayContribution: 10, servers: 1 },
        { id: 'Q', rho: 0.5, Lq: 1, WqP95: 3, blockedShare: 0, delayContribution: 50, servers: 1 },
      ],
    };
    expect(gradeDiagnosis({ nodeId: 'Q', cause: 'buffer_blocking' }, summary, task).blockingBuffer).toBe('Q');
    expect(gradeDiagnosis({ nodeId: 'Q', cause: 'buffer_blocking' }, summary, task).correct).toBe(true);
    expect(gradeDiagnosis({ nodeId: 'P', cause: 'buffer_blocking' }, summary, task).nodeCorrect).toBe(false);
  });
});

describe('🔴 рёбра повтора не считаются ни «буфером за узлом», ни «ветвью сплита» (ревью 17.09)', () => {
  const view = (id: string, rho: number, blockedShare: number) =>
    ({ id, rho, Lq: 1, WqP95: 3, blockedShare, delayContribution: id === 'X' ? 500 : 10, servers: 1 });
  const summary = (stations: ReturnType<typeof view>[]): RunSummary => ({
    kind: 'visible', pass: false, passRate: 0, p95: 20, p95Sd: 1, p95Ci: { lo: 19, hi: 21 }, replications: 5,
    slo: 10, cost: 0, budget: 300, withinBudget: true, bottleneck: 'X', stations,
  });

  it('блокировка: ребро ПОВТОРА в буферную станцию не делает её «держащей буфер»', () => {
    const task = {
      stations: [
        { id: 'X', serviceCv: 1, out: [{ to: 'Q', prob: 0.3, retry: { maxAttempts: 2 } }, { to: 'P', prob: 0.7 }] },
        { id: 'Q', serviceCv: 1, out: [{ to: 'SINK', prob: 1 }], buffer: { min: 0, max: 3, costPerUnit: 1 } },
        { id: 'P', serviceCv: 1, out: [{ to: 'SINK', prob: 1 }], buffer: { min: 0, max: 3, costPerUnit: 1 } },
      ],
    };
    const g = gradeDiagnosis({ nodeId: 'P', cause: 'buffer_blocking' }, summary([view('X', 0.6, 0.3), view('Q', 0.3, 0), view('P', 0.5, 0)]), task);
    expect(g.blockingBuffer).toBe('P');
    expect(g.correct).toBe(true);
  });

  it('сплит: ребро ПОВТОРА к простаивающей станции — не соседняя ветвь', () => {
    const task = {
      stations: [
        { id: 'D', serviceCv: 1, out: [{ to: 'X', prob: 0.5 }, { to: 'B', prob: 0.5, retry: { maxAttempts: 2 } }] },
        { id: 'X', serviceCv: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'B', serviceCv: 1, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    const g = gradeDiagnosis({ nodeId: 'X', cause: 'rho_high' }, summary([view('D', 0.1, 0), view('X', 0.95, 0), view('B', 0.1, 0)]), task);
    expect(g.trueCause).toBe('rho_high');
  });
});
