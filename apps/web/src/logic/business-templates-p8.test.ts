/**
 * П8 «Библиотека заготовок» — замки.
 *
 * 1. У каждой заготовки названо «когда подходит / когда нет», и подсказка кнопки это показывает.
 * 2. Каждая заготовка (и черновик) проходит проверку до прогона — `biz-bank` чинён через `probByClass` (Б-5).
 * 3. «Проверена» ⇒ «есть сверка по известному ответу» (`checkedBy`), у черновика названо, почему он черновик
 *    (`DRAFT_WHY`). Сами сверки — здесь же: колл-центр — Эрланг A (M/M/c+M), кафе — E[max] двух экспонент в сборке,
 *    банк — доли маршрута по классам.
 * 4. Стабильность по каждой заготовке: хэш конфигурации движка зафиксирован числом, тот же сид → те же байты.
 *    Хэши clinic / workshop / warehouse стерегут и замки приёмки П1: их сеть не должна меняться молча.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { replicate, type RunResult } from '@ops/core';
import { erlangA } from '@ops/analytic';
import { BUSINESS_TEMPLATES, DRAFT_TEMPLATES, DRAFT_WHY, templateHint, type BusinessTemplate } from './business-templates.js';
import { validateSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const ALL: readonly BusinessTemplate[] = [...BUSINESS_TEMPLATES, ...DRAFT_TEMPLATES];
const tpl = (id: string): SandboxNet => ALL.find((t) => t.id === id)!.make();
const sha = (x: unknown): string => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

describe('П8: «когда подходит / когда нет»', () => {
  for (const t of ALL) {
    it(`${t.id}: оба поля названы и видны в подсказке кнопки`, () => {
      expect(t.whenFits.trim().length, `${t.id}: «когда подходит» пусто`).toBeGreaterThan(20);
      expect(t.whenNot.trim().length, `${t.id}: «когда нет» пусто`).toBeGreaterThan(20);
      expect(t.whenFits).not.toBe(t.whenNot);
      const hint = templateHint(t);
      expect(hint.split('\n')).toEqual([
        t.about, `Подходит: ${t.whenFits}`, `Не подходит: ${t.whenNot}`,
        ...(t.checkedBy !== undefined ? [`Сверено: ${t.checkedBy}`] : []),
      ]);
    });
  }

  it('проверенная называет сверку; у каждого черновика названо, почему он ещё не проверен', () => {
    for (const t of BUSINESS_TEMPLATES) {
      expect(t.checkedBy?.trim().length ?? 0, `${t.id}: проверена без сверки`).toBeGreaterThan(10);
      expect(DRAFT_WHY[t.id], `${t.id}: проверена, а причина «черновик» висит`).toBeUndefined();
    }
    for (const t of DRAFT_TEMPLATES) expect(DRAFT_WHY[t.id]?.trim().length ?? 0, `${t.id}: черновик без причины`).toBeGreaterThan(10);
    expect(Object.keys(DRAFT_WHY).sort()).toEqual(DRAFT_TEMPLATES.map((t) => t.id).sort());
    // без сверки — не проверена (сверка есть у колл-центра, но его держит замок точности)
    for (const t of ALL) if (t.checkedBy === undefined) expect(BUSINESS_TEMPLATES.includes(t), t.id).toBe(false);
    for (const id of ['biz-b2b', 'biz-autoservice']) expect(templateHint(ALL.find((t) => t.id === id)!)).not.toContain('Сверено');
  });

  it('кнопка заготовки показывает подсказку целиком, а не только about (компонентных тестов нет — замок по исходнику)', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'SandboxPanel.tsx'), 'utf-8');
    const at = src.indexOf('BUSINESS_TEMPLATES.map');
    expect(at).toBeGreaterThan(0);
    expect(src.slice(at, at + 200)).toContain('title={templateHint(t)}');
  });

  it('состав библиотеки: проверенные и черновики (банк — проверенный с Б-320; автосервис — черновик до П2.5)', () => {
    expect(BUSINESS_TEMPLATES.map((t) => t.id)).toEqual(['biz-clinic', 'biz-workshop', 'biz-warehouse', 'biz-cafe', 'biz-bank']);
    expect(DRAFT_TEMPLATES.map((t) => t.id)).toEqual(['biz-callcenter', 'biz-b2b', 'biz-autoservice']);
    const auto = ALL.find((t) => t.id === 'biz-autoservice')!;
    expect(auto.whenNot).toContain('П2.5');
    expect(tpl('biz-autoservice').stations.map((s) => s.id)).toEqual(['RECV', 'DIAG', 'LIFT', 'WASH']);
  });
});

describe('П8: каждая заготовка проходит проверку до прогона', () => {
  for (const t of ALL) {
    it(`${t.id}: ошибок нет`, () => {
      const errors = validateSandbox(t.make(), { horizon: 168 * 6, replications: 3 }).filter((i) => i.severity === 'error').map((i) => i.text);
      expect(errors).toEqual([]);
    });
  }

  it('Б-5: банк — доли по классам, а не два ребра на один шаг (Σprob = 1, у каждого класса — тоже 1)', () => {
    const score = tpl('biz-bank').stations.find((s) => s.id === 'SCORE')!;
    expect(score.out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 12);
    expect(new Set(score.out.map((e) => e.to)).size).toBe(score.out.length);
    for (const cid of ['простая', 'сложная']) expect(score.out.reduce((a, e) => a + e.probByClass![cid]!, 0)).toBeCloseTo(1, 12);
  });
});

describe('П8: сверка ключевой механики по известному ответу', () => {
  /**
   * Колл-центр → Эрланг A. Упрощённая сцена: только операторы шаблона (их c, τ), терпение шаблона, ровный поток
   * `source.lambda` без профиля, смен и повторов. Форма — gamma при cv = 1, то есть ровно экспонента (lognormal при
   * cv = 1 — НЕ экспонента и даёт ~12% ушедших вместо 13,3%, бэклог Б-72). Все четыре аргумента различимы: λ=30, μ=10, c=4, θ=20.
   */
  it('колл-центр: доля ушедших и очередь у операторов — Эрланг A с допуском', () => {
    const cc = tpl('biz-callcenter');
    const op = cc.stations.find((s) => s.id === 'OP')!;
    const lambda = cc.source.lambda;
    const scene: SandboxNet = {
      source: { lambda, cv: 1, shape: 'gamma', patienceMean: cc.source.patienceMean },
      stations: [{ id: 'OP', serviceMean: op.serviceMean, serviceCv: 1, shape: 'gamma', servers: op.servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    expect(validateSandbox(scene, { horizon: 1020, replications: 5 }).filter((i) => i.severity === 'error')).toEqual([]);
    const ref = erlangA(lambda, 1 / op.serviceMean, op.servers, 1 / cc.source.patienceMean!);
    expect(ref.pAbandon).toBeCloseTo(0.1329, 3);
    const reps = replicate(toNetworkCfg(scene), { seed: 42, R: 5, warmup: 20, horizon: 1020 });
    const pA = mean(reps.map((r) => (r.abandoned ?? 0) / r.arrivals));
    const lq = mean(reps.map((r) => r.stations[0]!.Lq));
    expect(Math.abs(pA - ref.pAbandon), `ушли: DES ${pA} против Эрланга A ${ref.pAbandon}`).toBeLessThan(0.005);
    expect(Math.abs(lq - ref.Lq) / ref.Lq, `Lq: DES ${lq} против Эрланга A ${ref.Lq}`).toBeLessThan(0.05);
  });

  /**
   * Кафе → сборка ждёт самую долгую часть. Упрощённая сцена: людей хватает всем (16 на шаге — очередей нет), кухня
   * и напитки — экспоненты (gamma, cv = 1), поток ровный. Время до клиента = приём + E[max(Exp a, Exp b)] + курьер,
   * E[max] = a + b − ab/(a+b). «Ждёт первую» дала бы 0.56, «сумму» — 0.77.
   */
  it('кафе: время до клиента = приём + E[max] кухни и напитков + курьер', () => {
    const cafe = tpl('biz-cafe');
    const { params: _p, ...rest } = cafe;
    const scene: SandboxNet = { ...rest, source: { lambda: cafe.source.lambda, cv: 1 }, stations: cafe.stations.map((s) => ({ ...s, servers: 16, shape: 'gamma' as const })) };
    const m = (id: string): number => cafe.stations.find((s) => s.id === id)!.serviceMean;
    const a = m('KITCHEN'); const b = m('BAR');
    const expected = m('TAKE') + (a + b - (a * b) / (a + b)) + cafe.transits!.find((t) => t.id === 'COURIER')!.meanTime;
    expect(expected).toBeCloseTo(0.73, 10);
    const reps = replicate(toNetworkCfg(scene), { seed: 42, R: 4, warmup: 20, horizon: 1020 });
    for (const r of reps) for (const s of r.stations) expect(s.Wq, `${s.id}: в упрощённой сцене очереди быть не должно`).toBeLessThan(1e-3);
    const lead = mean(reps.map((r) => r.leadMean));
    expect(Math.abs(lead - expected), `DES ${lead} против ${expected}`).toBeLessThan(0.01);
  });

  /**
   * Банк → маршрут по классам. Доля класса, ушедшего на ручную проверку, — ровно его `probByClass`: простая 0.4,
   * сложная 1. Общая смесь (0.58) одинакова и при сломанном разделении, поэтому сверка — ПО КЛАССУ. Допуск — 3σ бинома.
   */
  it('банк: на ручную проверку уходит доля класса из probByClass', () => {
    const bank = tpl('biz-bank');
    const want: Record<string, number> = { 'простая': 0.4, 'сложная': 1 };
    const reps: RunResult[] = replicate(toNetworkCfg(bank), { seed: 42, R: 3, warmup: 168, horizon: 168 * 6 });
    for (const [cid, p] of Object.entries(want)) {
      const served = (id: string): number => reps.reduce((acc, r) => acc + r.stations.find((s) => s.id === id)!.byClass!.find((c) => c.id === cid)!.served, 0);
      const n = served('SCORE');
      const share = served('MANUAL') / n;
      const tol = Math.max(3 * Math.sqrt((p * (1 - p)) / n), 3 / n) + 0.01; // + край окна: начатые до окна, взятые в нём
      expect(n).toBeGreaterThan(1000 * (cid === 'простая' ? 2 : 0.8));
      expect(Math.abs(share - p), `${cid}: на ручной ${share}, ждали ${p} ± ${tol}`).toBeLessThan(tol);
    }
  });
});

/**
 * Хэш конфигурации движка (`toNetworkCfg`) по каждой заготовке. Поменял заготовку намеренно — поменяй число здесь
 * и назови в коммите, чей результат сдвинулся. clinic / workshop / warehouse: на них стоят замки приёмки П1.
 */
const CFG_HASH: Record<string, string> = {
  'biz-clinic': '13d80191fd6faa95',
  'biz-callcenter': 'a8c7d734a4d5d8df',
  'biz-workshop': '23247ccb68bb70ef',
  'biz-warehouse': 'f55cf159449808f0',
  'biz-cafe': '6ae3e407edd854bf',
  'biz-b2b': '2822603db914a0ce',
  'biz-bank': '012ccd01cf0fda6b',
  'biz-autoservice': 'a200cbf2b8c99c3c',
};

describe('П8: стабильность по каждой заготовке', () => {
  it('у каждой заготовки есть зафиксированный хэш, лишних нет', () => {
    expect(Object.keys(CFG_HASH).sort()).toEqual(ALL.map((t) => t.id).sort());
  });

  for (const t of ALL) {
    it(`${t.id}: хэш конфигурации зафиксирован; тот же сид → те же байты, другой сид → другие`, () => {
      const cfg = toNetworkCfg(t.make());
      expect(sha(toNetworkCfg(t.make())), `${t.id}: make() даёт разные сети`).toBe(sha(cfg));
      expect(sha(cfg), `${t.id}: конфигурация заготовки изменилась`).toBe(CFG_HASH[t.id]);
      const run = (seed: number): string => sha(replicate(cfg, { seed, R: 2, warmup: 24, horizon: 24 + 168 }));
      const a = run(42);
      expect(run(42), `${t.id}: тот же сид — другой результат`).toBe(a);
      expect(run(43), `${t.id}: сид не влияет на прогон`).not.toBe(a);
    }, 60_000);
  }
});
