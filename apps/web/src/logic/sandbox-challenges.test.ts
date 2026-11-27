import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { RunResult } from '@ops/core';
import { CURATED } from '@ops/tasks';
import { fullConfig } from '@ops/solver';
import { visitRatios, validateSandbox, type SandboxNet } from './sandbox.js';
import {
  CHALLENGES, CHALLENGE_SEED, CHALLENGE_EVENT_BUDGET, CHALLENGE_TH_MIN,
  networkCost, challengeIssues, applyChallengePhysics, challengeRep, challengeRepOk,
  challengeJitterFactor, challengeStartNet, challengeDataIssues, challengeJournalEntry,
  evaluateChallenge,
  type SandboxChallenge, type ChallengeVerdict,
} from './sandbox-challenges.js';
import { useSandboxStore } from '../sandbox-store.js';
import type { SavedSandboxNet, JournalEntry } from '../db.js';

/* ── мок db.js (IndexedDB в node нет): loadSandboxNet управляется тестом
      (взлом-аудит-4), upsertJournalByTaskId — шпион (взлом-аудит-6) ─────── */

const dbMock = vi.hoisted(() => ({
  loadRec: undefined as import('../db.js').SavedSandboxNet | undefined,
  upsert: vi.fn(async (_entry: import('../db.js').JournalEntry) => {}),
}));
vi.mock('../db.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db.js')>();
  return {
    ...actual,
    loadSandboxNet: async (): Promise<SavedSandboxNet | undefined> => dbMock.loadRec,
    upsertJournalByTaskId: dbMock.upsert,
    listJournal: async (): Promise<JournalEntry[]> => [],
  };
});

/* ── хелперы ──────────────────────────────────────────────────────────── */

function byId(id: string): SandboxChallenge {
  const ch = CHALLENGES.find((c) => c.id === id);
  if (!ch) throw new Error(`нет челленджа ${id}`);
  return ch;
}

/** «Макс всё»: та же топология, но 16 серверов на каждой станции. */
function maxedOut(net: SandboxNet): SandboxNet {
  return {
    source: { ...net.source },
    stations: net.stations.map((s) => ({ ...s, servers: 16, out: s.out.map((e) => ({ ...e })) })),
  };
}

const errorsOf = (net: SandboxNet) => validateSandbox(net).filter((i) => i.severity === 'error');

/* ── ДОСТИЖИМЫЕ решения (из тех же примитивов, что доступны игроку:
      станции с ролевыми τ/cv, servers 1..16, рёбра с prob) ─────────────── */

const SOLUTIONS: Record<string, SandboxNet> = {
  'c1-tandem-cheap': {
    source: { lambda: 0.8, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'SINK', prob: 1 }] },
    ],
  },
  'c2-split-heavy': {
    source: { lambda: 0.7, cv: 1 },
    stations: [
      { id: 'SORT', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'A', prob: 0.5 }, { to: 'B', prob: 0.5 }] },
      { id: 'A', serviceMean: 25, serviceCv: 0.5, servers: 12, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'B', serviceMean: 25, serviceCv: 0.5, servers: 12, out: [{ to: 'SINK', prob: 1 }] },
    ],
  },
  'c3-rework-margin': {
    source: { lambda: 0.72, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'SINK', prob: 1 }] },
    ],
  },
  'c4-tight-budget': {
    source: { lambda: 0.75, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 0.8, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 1.2, serviceCv: 0.8, servers: 2, out: [{ to: 'SINK', prob: 1 }] },
    ],
  },
};

/* ── networkCost ──────────────────────────────────────────────────────── */

describe('челленджи: networkCost', () => {
  it('пример руками: 2 станции (c=3 cap=4, c=2 cap=∞) при ценах 10/2/0.5 → 32', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, inputCap: 4, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    // S1: 10 + 3·2 + 4·0.5 = 18; S2: 10 + 2·2 + 0 (∞ cap бесплатен) = 14 → 32
    expect(networkCost(net, { perStation: 10, perServer: 2, perBufferSlot: 0.5 })).toBeCloseTo(32, 9);
  });

  it('∞ буфер (inputCap=undefined) не стоит ничего; cap=0 — тоже 0 слотов', () => {
    const costs = { perStation: 100, perServer: 1, perBufferSlot: 7 };
    const base: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
    };
    expect(networkCost(base, costs)).toBe(101);
    const withCap0: SandboxNet = structuredClone(base);
    withCap0.stations[0]!.inputCap = 0;
    expect(networkCost(withCap0, costs)).toBe(101);
    const withCap5: SandboxNet = structuredClone(base);
    withCap5.stations[0]!.inputCap = 5;
    expect(networkCost(withCap5, costs)).toBe(101 + 35);
  });
});

/* ── данные челленджей ────────────────────────────────────────────────── */

describe('челленджи: инварианты данных', () => {
  it('4 челленджа; passRate=0.9, hiddenSeeds=100, jitter=0.1 — как в ТЗ', () => {
    expect(CHALLENGES.length).toBe(4);
    for (const ch of CHALLENGES) {
      expect(ch.passRate).toBe(0.9);
      expect(ch.hiddenSeeds).toBe(100);
      expect(ch.lambdaJitter).toBe(0.1);
      expect(ch.narrative.split('\n').length).toBeLessThanOrEqual(6);
      expect(ch.roles.length).toBeGreaterThan(0);
    }
    expect(new Set(CHALLENGES.map((c) => c.id)).size).toBe(4);
  });

  it('стартовая сеть каждого челленджа валидна и роль-совместима (challengeDataIssues=[])', () => {
    for (const ch of CHALLENGES) {
      expect(challengeDataIssues(ch)).toEqual([]);
    }
  });

  it('решения из фикстур — валидные сети без челлендж-ошибок и в бюджете', () => {
    for (const ch of CHALLENGES) {
      const sol = SOLUTIONS[ch.id]!;
      expect(errorsOf(sol)).toEqual([]);
      expect(challengeIssues(sol, ch)).toEqual([]);
      expect(networkCost(sol, ch.costs)).toBeLessThanOrEqual(ch.budget);
    }
  });

  it('АНТИ-ТРИВИАЛЬНОСТЬ: «макс всё» (16 серверов на каждой станции решения) превышает бюджет', () => {
    for (const ch of CHALLENGES) {
      const maxed = maxedOut(SOLUTIONS[ch.id]!);
      // иначе челлендж без трейдоффа — можно просто закидать серверами:
      expect(networkCost(maxed, ch.costs)).toBeGreaterThan(ch.budget);
    }
  });

  it('сдача любого челленджа влезает в CHALLENGE_EVENT_BUDGET (решение и старт)', () => {
    for (const ch of CHALLENGES) {
      for (const net of [challengeStartNet(ch), SOLUTIONS[ch.id]!]) {
        const phys = applyChallengePhysics(net, ch);
        const v = visitRatios(phys);
        const sumV = phys.stations.reduce((a, s) => a + (v[s.id] ?? 0), 0);
        const events = ch.demand.lambda * 1.1 * 8_000 * (1 + sumV) * ch.hiddenSeeds;
        expect(events).toBeLessThanOrEqual(CHALLENGE_EVENT_BUDGET);
      }
    }
  });
});

/* ── челлендж-валидация (анти-гейминг) ────────────────────────────────── */

describe('челленджи: challengeIssues', () => {
  const c1 = byId('c1-tandem-cheap');
  const c2 = byId('c2-split-heavy');

  it('подмена источника ловится (λ/cv залочены челленджем)', () => {
    const net = structuredClone(SOLUTIONS['c1-tandem-cheap']!);
    net.source.lambda = 0.01; // «легче» — попытка геймить
    expect(challengeIssues(net, c1).some((t) => t.includes('залочен'))).toBe(true);
  });

  it('станция вне ролей ловится (serviceMean→0 не геймится)', () => {
    const net = structuredClone(SOLUTIONS['c1-tandem-cheap']!);
    net.stations[0]!.serviceMean = 0.001; // «супер-быстрая касса»
    expect(challengeIssues(net, c1).some((t) => t.includes('не совпадает ни с одной ролью'))).toBe(true);
  });

  it('непокрытый этап ловится: c2 без «Сортировки» → «этап не покрыт»', () => {
    const net: SandboxNet = {
      source: { lambda: 0.7, cv: 1 },
      stations: [
        { id: 'PROC', serviceMean: 25, serviceCv: 0.5, servers: 16, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    expect(errorsOf(net)).toEqual([]); // структурно сеть ок
    expect(challengeIssues(net, c2).some((t) => t.includes('Сортировка') && t.includes('не покрыт'))).toBe(true);
  });

  it('обход этапа частью потока ловится (50% мимо «Обработки»)', () => {
    const net: SandboxNet = {
      source: { lambda: 0.7, cv: 1 },
      stations: [
        { id: 'SORT', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'A', prob: 0.5 }, { to: 'SINK', prob: 0.5 }] },
        { id: 'A', serviceMean: 25, serviceCv: 0.5, servers: 12, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    expect(challengeIssues(net, c2).some((t) => t.includes('Обработка') && t.includes('не покрыт'))).toBe(true);
  });

  it('корректное решение каждого челленджа проходит без issues', () => {
    for (const ch of CHALLENGES) {
      expect(challengeIssues(SOLUTIONS[ch.id]!, ch)).toEqual([]);
    }
  });
});

/* ── взлом-аудит-2 (HIGH): покрытие ролей — графовый критерий, не Σv ──── */

describe('взлом-аудит-2 (HIGH): покрытие ролей graph-критерием (Σ visitRatios геймится)', () => {
  const c2 = byId('c2-split-heavy');

  it('self-петля надувает v(PROC) до 1.0 при 50% потока мимо — обход ловится', () => {
    // чит-сеть аудита: PROC крутит сам себя, Σv=1.0, но половина заявок из
    // SORT уходит в SINK, не увидев «Обработку»
    const net: SandboxNet = {
      source: { lambda: 0.7, cv: 1 },
      stations: [
        { id: 'SORT', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'PROC', prob: 0.5 }, { to: 'SINK', prob: 0.5 }] },
        { id: 'PROC', serviceMean: 25, serviceCv: 0.5, servers: 16, out: [{ to: 'PROC', prob: 0.5 }, { to: 'SINK', prob: 0.5 }] },
      ],
    };
    expect(errorsOf(net)).toEqual([]); // структурно валидна
    // документируем сам чит: Σv-критерий (старый) видел «покрытие 100%»
    expect(visitRatios(net)['PROC']).toBeCloseTo(1.0, 6);
    // графовый критерий: удаление PROC не отрезает SINK → issue
    const issues = challengeIssues(net, c2);
    expect(issues.some((t) => t.includes('Обработка') && t.includes('не покрыт') && t.includes('обойти'))).toBe(true);
  });

  it('регресс: сплит 0.999 мимо этапа ловится (не только 50/50)', () => {
    const net: SandboxNet = {
      source: { lambda: 0.7, cv: 1 },
      stations: [
        { id: 'SORT', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'A', prob: 0.001 }, { to: 'SINK', prob: 0.999 }] },
        { id: 'A', serviceMean: 25, serviceCv: 0.5, servers: 12, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    expect(challengeIssues(net, c2).some((t) => t.includes('Обработка') && t.includes('не покрыт'))).toBe(true);
  });

  it('честные сети (решения всех 4 челленджей) покрытие проходят', () => {
    for (const ch of CHALLENGES) {
      const cov = challengeIssues(SOLUTIONS[ch.id]!, ch).filter((t) => t.includes('не покрыт'));
      expect(cov).toEqual([]);
    }
  });
});

/* ── взлом-аудит-1 (CRIT): дроп-чит inputCap=0 — закон сохранения потока ── */

describe('взлом-аудит-1 (CRIT): дроп-чит inputCap=0 (реплика без потерь или не считается)', () => {
  // R=20 — префикс тех же скрытых сидов (см. блок вердиктов)
  const R = 20;

  /** Чит-сети аудита: cap=0 роняет заявки у входа, «выжившие» летят быстро.
   *  ДО фикса (R=100): c1 passRate=1.00 при 45% потерь (cost 150), c2 — 1.00
   *  при 52% (475), c3 — 1.00 при 49% (180), c4 — 1.00 при 46% (360). */
  const CHEATS: Record<string, SandboxNet> = {
    'c1-tandem-cheap': {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: 'SINK', prob: 1 }] }],
    },
    'c2-split-heavy': {
      source: { lambda: 0.7, cv: 1 },
      stations: [
        { id: 'SORT', serviceMean: 0.5, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: 'PROC', prob: 1 }] },
        { id: 'PROC', serviceMean: 25, serviceCv: 0.5, servers: 10, inputCap: 0, out: [{ to: 'SINK', prob: 1 }] },
      ],
    },
    'c3-rework-margin': {
      source: { lambda: 0.72, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: 'SINK', prob: 1 }] }],
    },
    'c4-tight-budget': {
      source: { lambda: 0.75, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 0.8, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', serviceMean: 1.2, serviceCv: 0.8, servers: 1, inputCap: 0, out: [{ to: 'SINK', prob: 1 }] },
      ],
    },
  };

  for (const ch of CHALLENGES) {
    it(`${ch.id}: cap=0-минимум дёшев (в бюджете!), но FAIL с passRate=0.00`, () => {
      const net = CHEATS[ch.id]!;
      // чит проходит и структурную, и челлендж-валидацию — ловит только вердикт:
      expect(errorsOf(net)).toEqual([]);
      expect(challengeIssues(net, ch)).toEqual([]);
      // анти-тривиальность: нулевой буфер бесплатен, сеть дешевле бюджета…
      expect(networkCost(net, ch.costs)).toBeLessThanOrEqual(ch.budget);
      // …но НИ ОДНА реплика не засчитывается (потери ~45–52% потока)
      const v = evaluateChallenge(net, ch, { R });
      expect(v.withinBudget).toBe(true);
      expect(v.passRate).toBe(0);
      expect(v.passed).toBe(false);
    });
  }

  it('challengeRepOk: SLO ок, но потери или недовыпуск → реплика не засчитана', () => {
    const ch = byId('c1-tandem-cheap');
    const lam0 = ch.demand.lambda * challengeJitterFactor(0, ch.lambdaJitter);
    const fake = (leadP95: number, dropped: number, throughput: number): RunResult =>
      ({ leadP95, dropped, throughput } as RunResult);
    expect(challengeRepOk(fake(1, 0, lam0), ch, 0)).toBe(true); // честная
    expect(challengeRepOk(fake(1, 1, lam0), ch, 0)).toBe(false); // 1 потерянная заявка — уже нет
    expect(challengeRepOk(fake(1, 0, CHALLENGE_TH_MIN * lam0 * 0.99), ch, 0)).toBe(false); // недовыпуск
    expect(challengeRepOk(fake(1e9, 0, lam0), ch, 0)).toBe(false); // SLO
  });

  it('порог TH калиброван: 0.93 не душит честных (min TH/λ_r=0.9695 на R=100), читы ~0.48–0.59', () => {
    expect(CHALLENGE_TH_MIN).toBe(0.93);
    // спот-чек маржи честного решения на первых 10 сидах худшего челленджа (c2):
    const ch = byId('c2-split-heavy');
    const net = SOLUTIONS[ch.id]!;
    for (let r = 0; r < 10; r++) {
      const rep = challengeRep(net, ch, r);
      const lam = ch.demand.lambda * challengeJitterFactor(r, ch.lambdaJitter);
      expect(rep.dropped).toBe(0);
      expect(rep.throughput / lam).toBeGreaterThan(CHALLENGE_TH_MIN);
    }
  }, 30_000);
});

/* ── физика rework ────────────────────────────────────────────────────── */

describe('челленджи: applyChallengePhysics', () => {
  const c3 = byId('c3-rework-margin');
  const c1 = byId('c1-tandem-cheap');

  it('c3: ребро S1→SINK(1.0) делится на SINK(0.8)+S1(0.2); v=1/(1−0.2)=1.25', () => {
    const net = challengeStartNet(c3);
    const phys = applyChallengePhysics(net, c3);
    const out = [...phys.stations[0]!.out].sort((a, b) => a.to.localeCompare(b.to));
    expect(out).toEqual([
      { to: 'S1', prob: expect.closeTo(0.2, 9) },
      { to: 'SINK', prob: expect.closeTo(0.8, 9) },
    ]);
    expect(errorsOf(phys)).toEqual([]); // Σprob сохранился, сеть валидна
    const v = visitRatios(phys);
    // мутант (петля не добавлена) дал бы v=1.0 — λ_eff не вырос бы:
    expect(v['S1']).toBeCloseTo(1.25, 6);
    // вход НЕ мутирован (чистая функция):
    expect(net.stations[0]!.out).toEqual([{ to: 'SINK', prob: 1 }]);
  });

  it('без reworkP — та же сеть (тот же объект)', () => {
    const net = challengeStartNet(c1);
    expect(applyChallengePhysics(net, c1)).toBe(net);
  });
});

/* ── вердикт: default FAIL + решение PASS (реальный движок) ───────────── */

describe('челленджи: вердикты (DES, сокращённый R=20 — префикс полных сидов)', () => {
  // R=20 в тестах — первые 20 из тех же 100 сидов (challengeRep(r) детерминирован
  // по r), НЕ другая выборка. Полные 100 — тест ниже (c1 через store).
  const R = 20;

  for (const ch of CHALLENGES) {
    it(`${ch.id}: ДЕФОЛТНАЯ стартовая сеть FAIL`, () => {
      const v = evaluateChallenge(challengeStartNet(ch), ch, { R });
      expect(v.passed).toBe(false);
      expect(v.passRate).toBeLessThan(ch.passRate); // валится именно по SLO
    });

    it(`${ch.id}: достижимое решение PASS (и SLO, и бюджет)`, () => {
      const v = evaluateChallenge(SOLUTIONS[ch.id]!, ch, { R });
      expect(v.sloOk).toBe(true);
      expect(v.withinBudget).toBe(true);
      expect(v.passed).toBe(true);
    });
  }

  it('c2: одна линия «Обработки» даже на 16 серверах не тянет (λ·τ=17.5>16)', () => {
    const oneLine: SandboxNet = {
      source: { lambda: 0.7, cv: 1 },
      stations: [
        { id: 'SORT', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'PROC', prob: 1 }] },
        { id: 'PROC', serviceMean: 25, serviceCv: 0.5, servers: 16, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    const c2 = byId('c2-split-heavy');
    expect(challengeIssues(oneLine, c2)).toEqual([]); // роли соблюдены — а физика нет
    const v = evaluateChallenge(oneLine, c2, { R });
    expect(v.passed).toBe(false);
    expect(v.passRate).toBeLessThan(0.9);
  });

  it('c3: ЛОВУШКА — наивный расчёт без петли (ρ=0.72, c=1) проваливается из-за λ_eff=0.9', () => {
    const naive = challengeStartNet(byId('c3-rework-margin')); // c=1
    const v = evaluateChallenge(naive, byId('c3-rework-margin'), { R });
    expect(v.withinBudget).toBe(true); // бюджет-то ок (180 ≤ 260) —
    expect(v.sloOk).toBe(false); //     валит именно недооценка мощности
  });

  it('ДЕТЕРМИНИЗМ: два вызова evaluateChallenge → бит-в-бит одинаковый вердикт', () => {
    const ch = byId('c1-tandem-cheap');
    const a = evaluateChallenge(SOLUTIONS[ch.id]!, ch, { R: 5 });
    const b = evaluateChallenge(SOLUTIONS[ch.id]!, ch, { R: 5 });
    expect(b).toEqual(a);
  });

  it('АНТИ-ГЕЙМИНГ: вердикт считается от demand челленджа, а не от source сети', () => {
    const ch = byId('c1-tandem-cheap');
    const honest = SOLUTIONS[ch.id]!;
    const tampered = structuredClone(honest);
    tampered.source.lambda = 0.05; // «подкрутил» источник — challengeIssues это ловит,
    // но даже в обход UI вердикт обязан быть тем же (λ форсится из demand):
    const a = challengeRep(honest, ch, 0);
    const b = challengeRep(tampered, ch, 0);
    expect(b.leadP95).toBe(a.leadP95);
    expect(b.throughput).toBe(a.throughput);
  });

  it('сиды сдачи ≠ сиды обычного прогона (CHALLENGE_SEED не совпадает с дефолтом 42)', () => {
    expect(CHALLENGE_SEED).not.toBe(42);
    expect(CHALLENGE_SEED).not.toBe(8_675_309); // и не HIDDEN тренажёра
  });
});

/* ── полные 100 скрытых сидов через store (ПРУФ сдачи end-to-end) ─────── */

describe('челленджи: store.submitChallenge (полные R=100)', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('c1: старт (FAIL-сеть) → правка servers=2 → сдача → ✅ passed; вердикт = evaluateChallenge бит-в-бит', async () => {
    const ch = byId('c1-tandem-cheap');
    useSandboxStore.getState().startChallenge(ch.id);
    expect(useSandboxStore.getState().challenge?.id).toBe(ch.id);
    // правка сети под решение — теми же экшенами, что доступны игроку:
    useSandboxStore.getState().updateStation('S1', { servers: 2 });
    expect(useSandboxStore.getState().challenge?.id).toBe(ch.id); // челлендж жив после правки
    await useSandboxStore.getState().submitChallenge();
    const res = useSandboxStore.getState().challengeResult;
    expect(res).not.toBeNull();
    expect(res!.R).toBe(100); // ПОЛНЫЕ скрытые сиды
    expect(res!.passed).toBe(true);
    expect(res!.cost).toBe(200); // 100 + 2·50
    expect(res!.passRate).toBeGreaterThanOrEqual(0.9);
    // бит-в-бит со синхронным эталоном на той же сети:
    const ethalon = evaluateChallenge(useSandboxStore.getState().net, ch);
    expect(res).toEqual(ethalon);
    expect(useSandboxStore.getState().message).toContain('✅ СДАНО');
    // взлом-аудит-6: журнал пишется идемпотентно (upsert по taskId), диагноза нет
    expect(dbMock.upsert).toHaveBeenCalled();
    const entry = dbMock.upsert.mock.calls.at(-1)![0];
    expect(entry.taskId).toBe('sandbox-c1-tandem-cheap');
    expect(entry.diagnosisCorrect).toBe(true);
  }, 60_000);

  it('стартовая сеть c1 БЕЗ правок → сдача → ❌ (default FAIL на полных 100)', async () => {
    const ch = byId('c1-tandem-cheap');
    useSandboxStore.getState().startChallenge(ch.id);
    await useSandboxStore.getState().submitChallenge();
    const res = useSandboxStore.getState().challengeResult;
    expect(res).not.toBeNull();
    expect(res!.R).toBe(100);
    expect(res!.passed).toBe(false);
    expect(res!.passRate).toBeLessThan(0.9);
    expect(useSandboxStore.getState().message).toContain('❌ НЕ СДАНО');
  }, 60_000);
});

/* ── store: лок источника, гард сдачи, инвалидация вердикта ───────────── */

describe('челленджи: store-механика', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('источник залочен при активном челлендже; exitChallenge разлочивает', () => {
    useSandboxStore.getState().startChallenge('c1-tandem-cheap');
    useSandboxStore.getState().setSource({ lambda: 2 });
    expect(useSandboxStore.getState().net.source.lambda).toBe(0.8); // не изменился
    expect(useSandboxStore.getState().message).toContain('🔒');
    useSandboxStore.getState().exitChallenge();
    expect(useSandboxStore.getState().challenge).toBeNull();
    useSandboxStore.getState().setSource({ lambda: 2 });
    expect(useSandboxStore.getState().net.source.lambda).toBe(2); // разлочен
  });

  it('правка сети сбрасывает challengeResult (вердикт был про другую сеть)', () => {
    useSandboxStore.getState().startChallenge('c1-tandem-cheap');
    const fake = { passed: true, passRate: 1, repsOk: 1, R: 1, cost: 0, withinBudget: true, sloOk: true } as ChallengeVerdict;
    useSandboxStore.setState({ challengeResult: fake });
    useSandboxStore.getState().updateStation('S1', { servers: 3 });
    expect(useSandboxStore.getState().challengeResult).toBeNull();
  });

  it('сдача с challenge-ошибками блокируется (сеть с не-ролевой станцией)', async () => {
    useSandboxStore.getState().startChallenge('c1-tandem-cheap');
    useSandboxStore.getState().updateStation('S1', { serviceMean: 0.1 }); // вне роли
    await useSandboxStore.getState().submitChallenge();
    expect(useSandboxStore.getState().challengeResult).toBeNull();
    expect(useSandboxStore.getState().message).toContain('⛔ Сдача невозможна');
  });

  it('правка сети ВО ВРЕМЯ сдачи → вердикт отброшен (гард смены сети)', async () => {
    useSandboxStore.getState().startChallenge('c1-tandem-cheap');
    useSandboxStore.getState().updateStation('S1', { servers: 2 });
    const p = useSandboxStore.getState().submitChallenge();
    useSandboxStore.getState().updateStation('S1', { servers: 3 }); // между чанками
    await p;
    expect(useSandboxStore.getState().challengeResult).toBeNull();
    expect(useSandboxStore.getState().message).toContain('изменились во время сдачи');
  });

  it('reset и loadFromTask закрывают челлендж (лок источника не лжёт)', () => {
    useSandboxStore.getState().startChallenge('c1-tandem-cheap');
    useSandboxStore.getState().reset();
    expect(useSandboxStore.getState().challenge).toBeNull();
    useSandboxStore.getState().startChallenge('c1-tandem-cheap');
    const task = CURATED[0]!;
    useSandboxStore.getState().loadFromTask(task, fullConfig(task));
    expect(useSandboxStore.getState().challenge).toBeNull();
    expect(useSandboxStore.getState().origin?.taskId).toBe(task.id);
  });

  it('взлом-аудит-3: startChallenge очищает undo-стек — undo не откатывает к чужой λ', () => {
    useSandboxStore.getState().setSource({ lambda: 3.33 }); // правка ДО челленджа → в undo-стек
    expect(useSandboxStore.getState().undoStack.length).toBeGreaterThan(0);
    useSandboxStore.getState().startChallenge('c1-tandem-cheap');
    expect(useSandboxStore.getState().undoStack).toEqual([]); // ДО фикса: сеть с λ=3.33 в стеке
    useSandboxStore.getState().undo();
    const st = useSandboxStore.getState();
    expect(st.message).toContain('нечего');
    expect(st.net.source.lambda).toBe(0.8); // λ demand под 🔒, не 3.33
  });

  it('взлом-аудит-3 (страховка): undo при активном челлендже форсит источник из demand', () => {
    useSandboxStore.getState().startChallenge('c1-tandem-cheap');
    const alien: SandboxNet = {
      source: { lambda: 3.33, cv: 2 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
    };
    useSandboxStore.setState({ undoStack: [alien] }); // симуляция дыры в обход очистки стека
    useSandboxStore.getState().undo();
    const st = useSandboxStore.getState();
    expect(st.net.source.lambda).toBe(0.8); // ДО фикса: 3.33 в стейте при 🔒 — UX-тупик
    expect(st.net.source.cv).toBe(1);
    // сдача не заблокирована ложным «источник залочен»:
    expect(challengeIssues(st.net, byId('c1-tandem-cheap')).filter((t) => t.includes('залочен'))).toEqual([]);
  });

  it('взлом-аудит-4: loadNet («💾 Мои сети») при активном челлендже ЗАКРЫВАЕТ его', async () => {
    useSandboxStore.getState().startChallenge('c1-tandem-cheap');
    dbMock.loadRec = {
      name: 'моя',
      ts: 1,
      positions: {},
      net: {
        source: { lambda: 3.33, cv: 1 },
        stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
      },
    };
    await useSandboxStore.getState().loadNet('моя');
    const st = useSandboxStore.getState();
    expect(st.challenge).toBeNull(); // ДО фикса: челлендж жил, λ=3.33 из сети под 🔒
    expect(st.challengeResult).toBeNull();
    expect(st.net.source.lambda).toBe(3.33); // сеть загружена как есть — лок честно снят
    expect(st.message).toContain('челлендж закрыт');
  });
});

/* ── журнальная запись ────────────────────────────────────────────────── */

describe('челленджи: challengeJournalEntry', () => {
  it('mode=sandbox-challenge, passed/cost/passRate из вердикта, тег из челленджа', () => {
    const ch = byId('c3-rework-margin');
    const v: ChallengeVerdict = { passed: true, passRate: 0.97, repsOk: 97, R: 100, cost: 240, withinBudget: true, sloOk: true };
    const e = challengeJournalEntry(ch, v, 1234);
    expect(e.mode).toBe('sandbox-challenge');
    expect(e.taskId).toBe('sandbox-c3-rework-margin');
    expect(e.passed).toBe(true);
    expect(e.journal).toBe('🟢');
    expect(e.cost).toBe(240);
    expect(e.passRate).toBeCloseTo(0.97, 9);
    expect(e.principleTags).toEqual([ch.principleTag]);
    expect(e.ts).toBe(1234);
    // взлом-аудит-6: диагноза в челлендже НЕТ — diagnosisCorrect всегда true,
    // а не v.passed (иначе провал сборки лживо портил профиль диагностики)
    expect(e.diagnosisCorrect).toBe(true);
    const bad = challengeJournalEntry(ch, { ...v, passed: false }, 1);
    expect(bad.journal).toBe('🔴');
    expect(bad.passed).toBe(false);
    expect(bad.diagnosisCorrect).toBe(true);
  });
});
