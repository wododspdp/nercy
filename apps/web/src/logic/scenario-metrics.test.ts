/**
 * Замки для вердикта по КАЖДОЙ метрике (§7 `scenarios.ts`).
 *
 * Главная опасность этой фазы — вырожденная сцена: замок держится на наборе,
 * где утверждение выполняется случайно. Поэтому каждый содержательный замок
 * здесь ПАРНЫЙ: сцена, где механика говорит «значимо», и сцена, где ТА ЖЕ
 * механика говорит «различить нельзя». Односторонний замок (только «значимо»
 * или только «нельзя») проходит и у сломанного кода — константа «всегда да»
 * зеленит первую половину, константа «всегда нет» вторую.
 */
import { describe, it, expect } from 'vitest';
import { normInv, spearman } from '@ops/analytic';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import {
  runScenarioSet, runScenarioSetAllMetrics, compareAllMetrics, multiMetricReport,
  metricAgreement, minimalDetectableEffect, criticalMultiplier,
  SCENARIO_METRICS,
  type ScenarioSpec, type ScenarioRunCfg, type ScenarioMultiRun, type ScenarioSetRun,
  type ScenarioMetricId, type MetricPairVerdict,
} from './scenarios.js';

/* ═══════════════════════ сети ═══════════════════════ */

const one = (serviceMean: number, servers = 1, serviceCv = 1): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [{ id: 'S1', serviceMean, serviceCv, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
});

const tandem1 = (m1: number, c1: number, m2: number): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: m1, serviceCv: 1, servers: c1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: m2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});

/** само-петля отказов: чем меньше попыток, тем быстрее — и тем больше потерь */
const retryLoop = (maxAttempts: number): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [
    {
      id: 'S1', serviceMean: 1.2, serviceCv: 1, servers: 1,
      out: [
        { to: SANDBOX_SINK, prob: 0.6 },
        { to: 'S1', prob: 0.4, retry: { maxAttempts, backoff: { kind: 'const', delay: 0.3 } } },
      ],
    },
  ],
});

const BASE_CFG: ScenarioRunCfg = {
  seed: 20260730, R: 12, warmup: 200, horizon: 2200, metric: 'leadMean',
};

const spec = (id: string, label: string, net: SandboxNet, baseline = false): ScenarioSpec =>
  ({ id, label, net, ...(baseline ? { baseline: true } : {}) });

const pick = (vs: readonly MetricPairVerdict[], id: ScenarioMetricId, bId = 'B'): MetricPairVerdict =>
  vs.find((v) => v.metric === id && v.bId === bId)!;

/* ═══════════════════════ 1. пять метрик — ОДИН прогон ═══════════════════════ */

describe('вердикт по метрикам · многометричный отчёт — тот же самый замер', () => {
  it('perRep каждой метрики побитово совпадает с помётричным runScenarioSet', () => {
    /**
     * Иначе «время улучшилось, а поток упал» нельзя было бы отнести к одной
     * сети: метрики оказались бы посчитаны на разных мирах.
     */
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'быстрее', one(0.9))];
    const multi = runScenarioSetAllMetrics(set, BASE_CFG);
    for (const def of SCENARIO_METRICS) {
      const single = runScenarioSet(set, { ...BASE_CFG, metric: def.id });
      expect(multi.byMetric[def.id].scenarios.map((s) => s.perRep))
        .toEqual(single.scenarios.map((s) => s.perRep));
    }
  }, 120_000);

  it('у каждой метрики назван ЗНАМЕНАТЕЛЬ, и он попадает в текст вердикта', () => {
    // «метрика по выжившим запрещена: знаменатель называется на экране»
    const rep = multiMetricReport(
      [spec('A', 'база', one(1.0), true), spec('B', 'быстрее', one(0.85))],
      BASE_CFG,
    );
    for (const v of rep.verdicts) {
      expect(v.denominator.length).toBeGreaterThan(10);
      expect(v.text).toContain(`знаменатель: ${v.denominator}`);
    }
    // время прохода — метрика по УШЕДШИМ: это и есть выжившие, и это сказано вслух
    expect(pick(rep.verdicts, 'leadMean').denominator).toContain('УШЕДШИМ в сток');
    expect(pick(rep.verdicts, 'leadMean').denominator).toContain('застрявшие в знаменатель не входят');
    expect(pick(rep.verdicts, 'lossShare').denominator).toContain('от ВОШЕДШИХ заявок');
  }, 120_000);
});

/* ═══════════════════════ 2. ПАРНЫЕ СЦЕНЫ: эффект есть / эффекта нет ═══════════════════════ */

describe('вердикт по метрикам · ПАРА СЦЕН: «значимо» и «различить нельзя»', () => {
  /** ЗАМЕР сцены с эффектом: станция на 15% быстрее, R=12, сид 20260730 */
  const EFFECT = [spec('A', 'как есть', one(1.0), true), spec('B', 'станция на 15% быстрее', one(0.85))];

  it('СЦЕНА С ЭФФЕКТОМ: «лучше значимо» словами, с размером и полушириной', () => {
    const rep = multiMetricReport(EFFECT, BASE_CFG);
    const lead = pick(rep.verdicts, 'leadMean');
    console.log(`[эффект] ${rep.headline}`);
    console.log(`[эффект] ${lead.text}`);

    expect(lead.verdict).toBe('better');
    // числа замера, а не «примерно»
    expect(lead.diff).toBeCloseTo(-1.9808, 3);
    expect(lead.half).toBeCloseTo(0.4205, 3);
    expect(lead.baseMean).toBeCloseTo(4.3272, 3);
    expect(lead.relDiff).toBeCloseTo(-0.4578, 3);
    // интервал разницы ноль НЕ накрывает — это то же утверждение с другой стороны
    expect(lead.ci.hi).toBeLessThan(0);
    expect(lead.text).toContain('ЛУЧШЕ ЗНАЧИМО');
    expect(lead.text).toContain('±');
    // и обещание бюджета: эффект такого размера различим при R ≤ текущего
    expect(lead.replicationsForEffect).toBeLessThanOrEqual(BASE_CFG.R);

    // p95 и WIP — тоже значимо; поток — нет: метрики РАЗНЫЕ, и вердикты разные
    expect(pick(rep.verdicts, 'leadP95').verdict).toBe('better');
    expect(pick(rep.verdicts, 'wip').verdict).toBe('better');
    expect(pick(rep.verdicts, 'throughput').verdict).toBe('indistinguishable');
    expect(rep.multiplicity.findings).toBe(3);
  }, 120_000);

  it('ТА ЖЕ СЦЕНА: по потоку — «различить нельзя» с ЧИСЛОМ репликаций', () => {
    const rep = multiMetricReport(EFFECT, BASE_CFG);
    const th = pick(rep.verdicts, 'throughput');
    console.log(`[эффект/поток] ${th.text}`);
    expect(th.verdict).toBe('indistinguishable');
    expect(th.text).toContain('РАЗЛИЧИТЬ НЕЛЬЗЯ');
    // ответ «нельзя» без числа репликаций бесполезен — число названо
    expect(th.replicationsForEffect).toBe(293);
    expect(th.text).toContain('нужно ≈293');
    expect(th.text).toContain('мощностью 80%');
    // и обратная величина: что вообще различимо на текущем бюджете
    expect(th.mde).toBeCloseTo(0.0027, 4);
    expect(th.text).toContain('различим эффект от');
  }, 120_000);

  it('СЦЕНА БЕЗ ЭФФЕКТА (парная): две ОДИНАКОВЫЕ сети на разных потоках → «нельзя» ВЕЗДЕ', () => {
    /**
     * Разница ровно ноль по построению. Если бы вердикт держался на чём угодно,
     * кроме порога, здесь он бы сработал: средние-то различаются.
     */
    const set = [spec('A', 'сеть', one(1.0), true), spec('B', 'та же сеть', one(1.0))];
    const rep = multiMetricReport(set, { ...BASE_CFG, scheme: 'independent' });
    console.log(`[A/A] ${rep.headline}`);
    console.log(`[A/A] ${rep.budget.text}`);
    expect(rep.verdicts.every((v) => v.verdict === 'indistinguishable')).toBe(true);
    expect(rep.multiplicity.findings).toBe(0);
    expect(rep.headline).toContain('РАЗЛИЧИТЬ НЕЛЬЗЯ');
    // наивный взгляд ответ БЫ дал: средние различны по всем метрикам с разбросом
    const naive = rep.verdicts.filter((v) => v.diff !== 0).length;
    expect(naive).toBe(4);
    // и бюджет назван числом
    expect(rep.budget.forAny).toBe(46);
    expect(rep.budget.text).toContain('≈46');
  }, 120_000);

  it('A/A на ОБЩИХ потоках: Δ ровно ноль — и это НЕ «мало данных»', () => {
    const set = [spec('A', 'сеть', one(1.0), true), spec('B', 'та же сеть', one(1.0))];
    const rep = multiMetricReport(set, BASE_CFG);
    for (const v of rep.verdicts) {
      expect(v.diff).toBe(0);
      expect(v.verdict).toBe('indistinguishable');
      expect(v.text).toContain('РАЗНИЦЫ НЕТ');
      expect(v.replicationsForEffect).toBe(Infinity);
    }
    expect(rep.budget.hopeless.length).toBe(5);
    expect(rep.budget.forAny).toBeNull();
    expect(rep.budget.text).toContain('ни по одному нельзя назвать бюджет');
  }, 120_000);
});

/* ═══════════════════════ 3. ЛОВУШКА «хоть где-то значимо» ═══════════════════════ */

describe('вердикт по метрикам · поправка на СЕМЬЮ, а не на сценарии', () => {
  /**
   * Сцена подобрана замером: «+прибор на не-горлышке» даёт эффект, чья
   * t-статистика ложится СТРОГО МЕЖДУ порогом одного сравнения (2.365) и порогом
   * семьи из пяти метрик (3.499). Ровно тот случай, где «значимость» рождается
   * из числа проверенных осей, а не из физики.
   */
  const WINDOW = [
    spec('A', 'как есть', tandem1(0.15, 1, 1.0), true),
    spec('B', '+прибор на не-горлышке', tandem1(0.15, 2, 1.0)),
  ];
  const CFG: ScenarioRunCfg = { ...BASE_CFG, R: 8 };

  it('🔴 t в ОКНЕ между порогами: без поправки на метрики — находка, с поправкой — нет', () => {
    const rep = multiMetricReport(WINDOW, CFG);
    const m = rep.multiplicity;
    const lead = pick(rep.verdicts, 'leadMean');
    const wip = pick(rep.verdicts, 'wip');
    console.log(
      `[ловушка] m=${m.comparisons} порог ${m.criticalPlain.toFixed(3)}→${m.criticalAdjusted.toFixed(3)}; `
      + `leadMean t=${lead.tStat.toFixed(3)}, wip t=${wip.tStat.toFixed(3)}; `
      + `находок: с поправкой ${m.findings}, только по сценариям ${m.findingsIfMetricsIgnored}, без поправки ${m.findingsUncorrected}`,
    );

    // семья: 1 вариант × 5 метрик
    expect(m.scenariosCompared).toBe(1);
    expect(m.metricsCompared).toBe(5);
    expect(m.comparisons).toBe(5);
    expect(m.alphaAdjusted).toBeCloseTo(0.01, 12);
    expect(m.criticalPlain).toBeCloseTo(2.3646242516, 6);
    expect(m.criticalAdjusted).toBeCloseTo(3.4994832973, 6);

    // ЗАМЕР: обе t лежат строго в окне
    expect(lead.tStat).toBeCloseTo(2.794, 2);
    expect(lead.tStat).toBeGreaterThan(m.criticalPlain);
    expect(lead.tStat).toBeLessThan(m.criticalAdjusted);
    expect(wip.tStat).toBeGreaterThan(m.criticalPlain);
    expect(wip.tStat).toBeLessThan(m.criticalAdjusted);

    // ⇒ вердикт «различить нельзя», а флаг «прошло бы без поправки» поднят
    expect(lead.verdict).toBe('indistinguishable');
    expect(lead.significantWithoutMultiplicity).toBe(true);
    expect(wip.verdict).toBe('indistinguishable');
    expect(wip.significantWithoutMultiplicity).toBe(true);

    // цена названа числом: 0 находок против 2
    expect(m.findings).toBe(0);
    expect(m.findingsUncorrected).toBe(2);
    /**
     * ⚠ КЛЮЧЕВОЕ ЧИСЛО ЗАМКА. Здесь ОДИН вариант, поэтому «поправка только на
     * сценарии» = отсутствие поправки. Если размер семьи посчитать как (k−1)
     * вместо (k−1)·M, порог упадёт с 3.499 до 2.365 и обе находки вернутся.
     */
    expect(m.findingsIfMetricsIgnored).toBe(2);
    expect(rep.warnings.some((w) => w.text.includes('Ловушка «хоть где-то значимо»'))).toBe(true);
    expect(rep.headline).toContain('РАЗЛИЧИТЬ НЕЛЬЗЯ');
  }, 120_000);

  it('ПАРНАЯ ПОЛОВИНА: на крупном эффекте та же поправка находку НЕ отбирает', () => {
    /**
     * Без этой половины замок проходил бы у кода, который просто всегда говорит
     * «различить нельзя»: порог, задранный до бесконечности, зеленит предыдущий
     * тест целиком.
     */
    const rep = multiMetricReport(
      [spec('A', 'как есть', one(1.0), true), spec('B', 'вдвое быстрее', one(0.5))],
      CFG,
    );
    const lead = pick(rep.verdicts, 'leadMean');
    console.log(`[ловушка/парная] t=${lead.tStat.toFixed(2)} > ${rep.multiplicity.criticalAdjusted.toFixed(3)} → «${lead.verdict}»`);
    expect(lead.tStat).toBeGreaterThan(rep.multiplicity.criticalAdjusted);
    expect(lead.verdict).toBe('better');
    expect(rep.multiplicity.findings).toBeGreaterThan(0);
    expect(rep.multiplicity.findings).toBe(rep.multiplicity.findingsUncorrected);
    expect(rep.headline).toContain('Поправка ничего не отобрала');
  }, 120_000);

  it('размер семьи растёт с числом вариантов: (k−1)·M, а не k−1 и не M', () => {
    const three = [
      spec('A', 'база', one(1.0), true), spec('B', 'b', one(0.97)), spec('C', 'c', one(0.94)),
    ];
    const rep = multiMetricReport(three, BASE_CFG);
    expect(rep.multiplicity.scenariosCompared).toBe(2);
    expect(rep.multiplicity.comparisons).toBe(10);
    expect(rep.multiplicity.alphaAdjusted).toBeCloseTo(0.005, 12);
    // FWER без поправки при 10 сравнениях — 40.1%, а не 5%
    expect(rep.multiplicity.fwerUncorrected).toBeCloseTo(1 - 0.95 ** 10, 12);
    expect(rep.multiplicity.fwerUncorrected).toBeCloseTo(0.4013, 4);
    expect(rep.multiplicity.note).toContain('40.1%');
    // цена в репликациях = (порог с поправкой / порог без)²
    expect(rep.multiplicity.replicationFactor)
      .toBeCloseTo(rep.multiplicity.thresholdFactor ** 2, 12);
  }, 120_000);

  it('Holm не слабее Бонферрони на той же семье', () => {
    const rep = multiMetricReport(
      [spec('A', 'база', one(1.0), true), spec('B', 'b', one(0.9)), spec('C', 'c', one(0.99))],
      BASE_CFG,
    );
    expect(rep.multiplicity.holmFindings).toBeGreaterThanOrEqual(rep.multiplicity.findings);
    for (const v of rep.verdicts) {
      if (v.verdict !== 'indistinguishable') expect(v.holmRejects).toBe(true);
    }
  }, 120_000);
});

/* ═══════════════════════ 4. ЛОЖНОПОЛОЖИТЕЛЬНЫЕ — числом ═══════════════════════ */

describe('вердикт по метрикам · доля ложных срабатываний на ОДИНАКОВЫХ сценариях', () => {
  it('🔴 A/A по ДВУМ ансамблям сидов: доля ложных срабатываний названа числом', () => {
    /**
     * Разница между сценариями ровно ноль ПО ПОСТРОЕНИЮ (сети идентичны), сиды
     * разведены. Всё, что вердикт здесь «найдёт», — ложь. Один сид ничего не
     * доказывает (`feedback_single_instance_hides_luck`), поэтому не один
     * ансамбль, а два независимых: 40 + 40 наборов.
     *
     * ЗАМЕР (80 наборов, R=10, 5 метрик = 320 измеренных ячеек):
     *  • наборов хотя бы с одной находкой: С ПОПРАВКОЙ 3/80 = 3.8% при номинале
     *    5% — FWER держится; БЕЗ ПОПРАВКИ 14/80 = 17.5%, то есть примерно каждый
     *    шестой A/A-набор родил бы «вывод»;
     *  • ложных ЯЧЕЕК: с поправкой 6/320 = 1.9% при номинале α′ = 1%,
     *    без поправки 24/320 = 7.5% при номинале 5%.
     *
     * ⚠ Честная оговорка, которую замер вскрыл: и с поправкой, и без неё доля
     * превышений выходит в 1.5–1.9 раза выше номинала. Поправка лечит
     * МНОЖЕСТВЕННОСТЬ, а не ненормальность: при R=10 парные разности имеют
     * тяжёлые хвосты, и t-порог их не покрывает. Общий уровень набора при этом
     * остаётся под номиналом, потому что метрики скоррелированы и ложные находки
     * КУЧКУЮТСЯ в одних и тех же наборах (6 ячеек пришлись на 3 набора).
     */
    const set = [spec('A', 'сеть', one(1.0), true), spec('B', 'та же сеть', one(1.0))];
    const ensembles = [
      { name: 'A', seeds: Array.from({ length: 40 }, (_, k) => 7000 + k * 131) },
      { name: 'Б', seeds: Array.from({ length: 40 }, (_, k) => 900_001 + k * 7919) },
    ];
    let setsCorrected = 0;
    let setsUncorrected = 0;
    let cellsCorrected = 0;
    let cellsUncorrected = 0;
    let cellsMeasured = 0;
    for (const ens of ensembles) {
      let c = 0;
      let u = 0;
      for (const seed of ens.seeds) {
        const rep = multiMetricReport(set, { ...BASE_CFG, R: 10, seed, scheme: 'independent' });
        if (rep.multiplicity.findings > 0) c++;
        if (rep.multiplicity.findingsUncorrected > 0) u++;
        cellsCorrected += rep.multiplicity.findings;
        cellsUncorrected += rep.multiplicity.findingsUncorrected;
        cellsMeasured += rep.verdicts.filter((v) => v.se > 0).length;
      }
      console.log(`[ложные · ансамбль ${ens.name}] наборов с находкой: с поправкой ${c}/40, без поправки ${u}/40`);
      setsCorrected += c;
      setsUncorrected += u;
    }
    const total = ensembles.reduce((a, e) => a + e.seeds.length, 0);
    console.log(
      `[ложные · ИТОГО ${total} наборов] с поправкой ${setsCorrected}/${total} = `
      + `${(setsCorrected / total * 100).toFixed(1)}% (номинал 5%), без поправки ${setsUncorrected}/${total} = `
      + `${(setsUncorrected / total * 100).toFixed(1)}%; ячеек: с поправкой ${cellsCorrected}/${cellsMeasured} = `
      + `${(cellsCorrected / cellsMeasured * 100).toFixed(1)}% (номинал 1%), без поправки ${cellsUncorrected}/${cellsMeasured} = `
      + `${(cellsUncorrected / cellsMeasured * 100).toFixed(1)}% (номинал 5%)`,
    );

    // 320 измеренных ячеек: 5 метрик × 80 наборов минус вырожденные (потерь нет)
    expect(cellsMeasured).toBe(320);
    // поправка держит уровень набора около номинала (замер 3/80; порог замка — 8)
    expect(setsCorrected).toBeLessThanOrEqual(8);
    // и она не декоративна: без неё находок в разы больше (замер 14/80)
    expect(setsUncorrected).toBeGreaterThanOrEqual(10);
    expect(setsUncorrected).toBeGreaterThan(setsCorrected * 2);
    expect(cellsUncorrected).toBeGreaterThan(cellsCorrected * 2);
  }, 600_000);

  it('ПАРНАЯ ПОЛОВИНА: на РЕАЛЬНОМ эффекте тот же ансамбль находит его всегда', () => {
    /**
     * Иначе предыдущий замок проходил бы у кода, который никогда ничего не
     * находит: «0% ложных» достигается отказом отвечать.
     */
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'на 10% быстрее', one(0.9))];
    const SEEDS = 20;
    let hits = 0;
    for (let k = 0; k < SEEDS; k++) {
      const rep = multiMetricReport(set, { ...BASE_CFG, R: 10, seed: 7000 + k * 131 });
      if (pick(rep.verdicts, 'leadMean').verdict === 'better') hits++;
    }
    console.log(`[мощность] реальный эффект найден в ${hits}/${SEEDS} наборах`);
    expect(hits).toBe(SEEDS);
  }, 240_000);
});

/* ═══════════════════════ 5. МУТАЦИОННЫЕ ЗАМКИ на конъюнкты порога ═══════════════════════ */

describe('вердикт по метрикам · оба конъюнкта порога несут вес', () => {
  /**
   * Синтетический прогон: perRep задаются напрямую, чтобы поставить систему в
   * вырожденное состояние, которого через движок не добиться (лог-нормальные
   * времена не дают точных совпадений).
   */
  const syntheticMulti = (a: number[], b: number[]): ScenarioMultiRun => {
    const mk = (id: string, label: string, xs: number[]): ScenarioSetRun['scenarios'][number] => ({
      id, label, perRep: xs, mean: xs.reduce((p, q) => p + q, 0) / xs.length,
      sd: 0, se: 0, lossShare: 0, seed: 1, netHash: id, issues: [],
    });
    const run = (metric: ScenarioMetricId): ScenarioSetRun => ({
      metric, scheme: 'crn', seed: 1, R: a.length, warmup: 0, horizon: 1,
      engineVersion: 'synthetic', baselineId: 'A',
      scenarios: [mk('A', 'база', a), mk('B', 'вариант', b)],
    });
    return {
      scheme: 'crn', seed: 1, R: a.length, warmup: 0, horizon: 1,
      engineVersion: 'synthetic', baselineId: 'A',
      byMetric: Object.fromEntries(SCENARIO_METRICS.map((m) => [m.id, run(m.id)])) as Record<ScenarioMetricId, ScenarioSetRun>,
    };
  };

  it('🔴 КОНЪЮНКТ `se > 0`: постоянная НЕнулевая разность значимой НЕ считается', () => {
    /**
     * diffs = [1,1,1,1,1,1]: разброс ровно ноль ⇒ полуширина ноль. Без этого
     * конъюнкта прошла бы любая разница, включая случайную.
     */
    const rep = compareAllMetrics(syntheticMulti([10, 12, 14, 16, 11, 13], [11, 13, 15, 17, 12, 14]));
    const v = pick(rep.verdicts, 'leadMean');
    console.log(`[конъюнкт se>0] Δ=${v.diff} se=${v.se} half=${v.half} → «${v.verdict}»`);
    expect(v.diff).toBe(1);
    expect(v.se).toBe(0);
    expect(v.half).toBe(0);
    expect(v.verdict).toBe('indistinguishable');
    // и «нет данных» — это NaN с подписью, а не ноль
    expect(Number.isNaN(v.mde)).toBe(true);
    expect(Number.isNaN(v.replicationsForEffect)).toBe(true);
    expect(v.text).toContain('НЕ ИЗМЕРЕН');
    expect(v.text).toContain('не «нулевая погрешность»');
    expect(rep.budget.unmeasured.length).toBe(5);
  });

  it('🔴 КОНЪЮНКТ `|Δ| > half`: разница ВНУТРИ интервала значимой НЕ считается', () => {
    /**
     * Парная половина к предыдущему: разброс есть (se > 0), но разница мала.
     * Если убрать второй конъюнкт, тут появится вердикт.
     */
    const small = compareAllMetrics(syntheticMulti(
      [10, 12, 14, 16, 11, 13],
      [10.4, 11.6, 14.5, 15.5, 11.4, 12.6],
    ));
    const v = pick(small.verdicts, 'leadMean');
    console.log(`[конъюнкт |Δ|>half] Δ=${v.diff.toFixed(4)} half=${v.half.toFixed(4)} → «${v.verdict}»`);
    expect(v.se).toBeGreaterThan(0);
    expect(Math.abs(v.diff)).toBeLessThan(v.half);
    expect(v.verdict).toBe('indistinguishable');

    // ПАРНО: та же механика на большей разнице даёт вердикт
    const big = compareAllMetrics(syntheticMulti(
      [10, 12, 14, 16, 11, 13],
      [8.4, 9.6, 12.5, 13.5, 9.4, 10.6],
    ));
    const w = pick(big.verdicts, 'leadMean');
    console.log(`[конъюнкт |Δ|>half парно] Δ=${w.diff.toFixed(4)} half=${w.half.toFixed(4)} → «${w.verdict}»`);
    expect(Math.abs(w.diff)).toBeGreaterThan(w.half);
    expect(w.verdict).toBe('better');
  });

  it('направление «лучше» задаёт метрика, а не знак разности', () => {
    const rep = compareAllMetrics(syntheticMulti(
      [10, 12, 14, 16, 11, 13],
      [8.4, 9.6, 12.5, 13.5, 9.4, 10.6],
    ));
    // один и тот же отрицательный Δ: для времени это «лучше», для потока «хуже»
    expect(pick(rep.verdicts, 'leadMean').diff).toBeLessThan(0);
    expect(pick(rep.verdicts, 'leadMean').verdict).toBe('better');
    expect(pick(rep.verdicts, 'throughput').diff).toBeLessThan(0);
    expect(pick(rep.verdicts, 'throughput').verdict).toBe('worse');
  });

  it('R=1: SE не оценена — «нельзя» и подпись, а не «нулевая погрешность»', () => {
    const rep = multiMetricReport(
      [spec('A', 'база', one(1.0), true), spec('B', 'вдвое быстрее', one(0.5))],
      { ...BASE_CFG, R: 1 },
    );
    for (const v of rep.verdicts) expect(v.verdict).toBe('indistinguishable');
    expect(rep.warnings.some((w) => w.text.includes('не измерено'))).toBe(true);
    expect(criticalMultiplier(0.01, 1)).toBe(Infinity);
  }, 120_000);
});

/* ═══════════════════════ 6. БЮДЖЕТ: обещание проверяется прогоном ═══════════════════════ */

describe('вердикт по метрикам · названное число репликаций РАБОТАЕТ', () => {
  it('🎯 на обещанном R вердикт появляется, на прежнем — нет', () => {
    /**
     * Число репликаций — не украшение отчёта. Если обещание «нужно R≈N» не
     * проверять прогоном, оно превращается в цифру, которую никто не сверял.
     */
    const WINDOW = [
      spec('A', 'как есть', tandem1(0.15, 1, 1.0), true),
      spec('B', '+прибор на не-горлышке', tandem1(0.15, 2, 1.0)),
    ];
    const small = multiMetricReport(WINDOW, { ...BASE_CFG, R: 8 });
    const need = pick(small.verdicts, 'leadMean').replicationsForEffect;
    expect(pick(small.verdicts, 'leadMean').verdict).toBe('indistinguishable');
    expect(Number.isFinite(need)).toBe(true);

    const big = multiMetricReport(WINDOW, { ...BASE_CFG, R: need });
    const after = pick(big.verdicts, 'leadMean');
    console.log(`[обещание] R=8 → «нельзя» (нужно ${need}); R=${need} → «${after.verdict}» (t=${after.tStat.toFixed(3)})`);
    expect(after.verdict).not.toBe('indistinguishable');
  }, 240_000);

  it('бюджет назван честно, даже когда он абсурден', () => {
    const rep = multiMetricReport(
      [spec('A', 'сеть', one(1.0), true), spec('B', 'та же сеть', one(1.0))],
      { ...BASE_CFG, scheme: 'independent' },
    );
    // на A/A наблюдённая разница — чистый шум, и честный бюджет огромен
    expect(rep.budget.forAll!).toBeGreaterThan(10_000);
    expect(rep.budget.forAny!).toBeLessThan(rep.budget.forAll!);
    expect(rep.budget.text).toContain('Чтобы закрыть ВСЕ');
  }, 120_000);
});

/* ═══════════════════════ 7. MDE: сверка с закрытой формой ═══════════════════════ */

describe('вердикт по метрикам · MDE проверен НЕЗАВИСИМОЙ формулой', () => {
  /**
   * MDE считается делением пополам по функции мощности из `@ops/analytic`.
   * Проверять его той же функцией — самопроверка, поэтому эталон выписан
   * отдельно: δ = (z_{1−α/2} + z_power)·σ_d/√R.
   */
  const closedForm = (sdDiff: number, R: number, alpha: number, power: number): number =>
    (normInv(1 - alpha / 2) + normInv(power)) * sdDiff / Math.sqrt(R);

  it('совпадает с закрытой формой на пяти точках — расхождение пинится ЧИСЛОМ', () => {
    /**
     * Расхождение не нулевое, и это не небрежность. Деление пополам решает
     * уравнение `normCdf(ncp − z) = power` точно, а эталон выписан через
     * `normInv`; `normCdf` и `normInv` — разные приближения и не являются точными
     * обратными друг другу. Остаток round-trip и виден: ≈3.4·10⁻¹⁰ относительных.
     * Число названо здесь, а не описано словами в комментарии к коду.
     */
    const worst: number[] = [];
    for (const [sd, R, alpha, power] of [
      [1, 12, 0.01, 0.8], [2.5, 8, 0.05, 0.8], [0.3, 40, 0.005, 0.9],
      [10, 5, 0.0125, 0.8], [0.001, 100, 0.01, 0.75],
    ] as const) {
      const got = minimalDetectableEffect(sd, R, alpha, power);
      const want = closedForm(sd, R, alpha, power);
      worst.push(Math.abs(got - want) / want);
      expect(got).toBeCloseTo(want, 8);
    }
    const maxRel = Math.max(...worst);
    console.log(`[MDE] максимальное ОТНОСИТЕЛЬНОЕ расхождение с закрытой формой ${maxRel.toExponential(2)}`);
    expect(maxRel).toBeLessThan(1e-9);
    // и оно не ноль: две формулы действительно независимы, а не одна и та же
    expect(maxRel).toBeGreaterThan(0);
  });

  it('масштаб верен: вчетверо больше репликаций → вдвое меньший различимый эффект', () => {
    // если в формуле окажется R вместо √R, это отношение станет 4, а не 2
    const a = minimalDetectableEffect(1, 10, 0.01, 0.8);
    const b = minimalDetectableEffect(1, 40, 0.01, 0.8);
    console.log(`[MDE] R=10 → ${a.toFixed(4)}; R=40 → ${b.toFixed(4)}; отношение ${(a / b).toFixed(6)}`);
    expect(a / b).toBeCloseTo(2, 9);
  });

  it('MDE строже порога вердикта: всё, что выше MDE, различено. Разрыв назван числом', () => {
    /**
     * Порог решения — t-квантиль (мощность 50% ровно на пороге), а MDE — размер
     * эффекта под мощность 80% по НОРМАЛЬНОМУ приближению. Отношение
     * MDE/(crit·SE) при R=12 и α'=0.01 равно 1.100 — это не погрешность, а цена
     * перехода от «увидим в половине случаев» к «увидим в 80%».
     */
    const rep = multiMetricReport(
      [spec('A', 'как есть', one(1.0), true), spec('B', 'станция на 15% быстрее', one(0.85))],
      BASE_CFG,
    );
    const measured = rep.verdicts.filter((v) => v.se > 0);
    expect(measured.length).toBeGreaterThan(0);
    const ratios = measured.map((v) => v.mde / (rep.multiplicity.criticalAdjusted * v.se));
    console.log(`[MDE/порог] ${ratios.map((r) => r.toFixed(4)).join(' ')}`);
    for (const r of ratios) expect(r).toBeCloseTo(1.1001, 3);
    for (const v of measured) {
      if (Math.abs(v.diff) >= v.mde) expect(v.verdict).not.toBe('indistinguishable');
    }
  }, 120_000);

  it('неизмеренный разброс → MDE = NaN, а не ноль', () => {
    expect(Number.isNaN(minimalDetectableEffect(0, 12, 0.01, 0.8))).toBe(true);
    expect(Number.isNaN(minimalDetectableEffect(1, 1, 0.01, 0.8))).toBe(true);
    // ноль означал бы «различим любой эффект» — ровно наоборот
    expect(minimalDetectableEffect(1, 12, 0.01, 0.8)).toBeGreaterThan(0);
  });
});

/* ═══════════════════════ 8. СОГЛАСОВАННОСТЬ метрик (spearman) ═══════════════════════ */

describe('вердикт по метрикам · спорят ли метрики между собой', () => {
  it('🔴 СПОР: меньше попыток = быстрее, но потерь больше → ρ = −1 и предупреждение', () => {
    const set = [
      spec('A', '12 попыток', retryLoop(12), true),
      spec('B', '4 попытки', retryLoop(4)),
      spec('C', '1 попытка', retryLoop(1)),
    ];
    const rep = multiMetricReport(set, { ...BASE_CFG, R: 10, horizon: 4000, warmup: 400 });
    console.log(`[спор] ${rep.agreement.text}`);
    expect(rep.agreement.scenarios).toBe(3);
    expect(rep.agreement.conflicts.length).toBe(6);
    expect(rep.agreement.medianRho).toBe(-1);
    expect(rep.agreement.minRho).toBe(-1);
    expect(rep.agreement.text).toContain('СПОРЯТ');
    // конкретная пара: время против доли потерь
    const pair = rep.agreement.pairs.find(
      (p) => (p.a === 'leadMean' && p.b === 'lossShare') || (p.a === 'lossShare' && p.b === 'leadMean'),
    )!;
    expect(pair.rho).toBe(-1);
    // и это доведено до человека, а не осталось числом в отчёте
    expect(rep.warnings.some((w) => w.text.includes('ПРОТИВОПОЛОЖНО'))).toBe(true);
    expect(rep.warnings.some((w) => w.text.includes('РАЗМЕН'))).toBe(true);
    expect(rep.warnings.some((w) => w.text.includes('БОЛЬШЕЙ доле потерь'))).toBe(true);
  }, 240_000);

  it('ПАРНАЯ ПОЛОВИНА: где метрики согласны, спор НЕ выдумывается', () => {
    const set = [
      spec('A', 'как есть', one(1.0), true),
      spec('B', 'быстрее на 10%', one(0.9)),
      spec('C', 'быстрее на 20%', one(0.8)),
    ];
    const rep = multiMetricReport(set, BASE_CFG);
    console.log(`[согласие] ${rep.agreement.text}`);
    expect(rep.agreement.conflicts.length).toBe(0);
    expect(rep.agreement.medianRho).toBe(1);
    expect(rep.agreement.text).toContain('согласны');
    expect(rep.warnings.some((w) => w.text.includes('ПРОТИВОПОЛОЖНО'))).toBe(false);
  }, 120_000);

  it('метрика без разброса и метрика без подкреплённого порядка ИСКЛЮЧЕНЫ и НАЗВАНЫ', () => {
    const set = [
      spec('A', 'как есть', one(1.0), true),
      spec('B', 'быстрее на 10%', one(0.9)),
      spec('C', 'быстрее на 20%', one(0.8)),
    ];
    const rep = multiMetricReport(set, BASE_CFG);
    // потерь нет нигде → ранга нет вовсе
    expect(rep.agreement.flatMetrics).toContain('lossShare');
    // поток при том же λ практически не меняется: порядок по нему — жеребьёвка
    console.log(`[исключения] flat=${rep.agreement.flatMetrics.join(',')} unsupported=${rep.agreement.unsupportedMetrics.join(',')}`);
    expect(rep.agreement.unsupportedMetrics).toContain('throughput');
    expect(rep.agreement.text).toContain('неподкреплённые');
    // остались только метрики с подкреплённым порядком
    const used = new Set(rep.agreement.pairs.flatMap((p) => [p.a, p.b]));
    expect(used.has('lossShare')).toBe(false);
    expect(used.has('throughput')).toBe(false);
    expect(rep.agreement.pairs.length).toBe(3);
  }, 120_000);

  it('🔴 сценариев меньше трёх → ρ НЕ ОПРЕДЕЛЕНА (NaN с подписью), а не «полное согласие»', () => {
    /**
     * На двух точках ранговая корреляция всегда ровно ±1 — это свойство длины
     * выборки. Выдать «ρ = 1, метрики согласны» здесь значило бы показать
     * артефакт как вывод.
     */
    const rep = multiMetricReport(
      [spec('A', 'база', one(1.0), true), spec('B', 'быстрее', one(0.85))],
      BASE_CFG,
    );
    expect(rep.agreement.scenarios).toBe(2);
    expect(rep.agreement.pairs).toEqual([]);
    expect(Number.isNaN(rep.agreement.medianRho)).toBe(true);
    expect(Number.isNaN(rep.agreement.minRho)).toBe(true);
    expect(rep.agreement.text).toContain('НЕ ОПРЕДЕЛЕНА');
    // а вот чему равен spearman на двух точках — вот почему его тут нельзя звать
    expect(spearman([1, 2], [5, 9])).toBe(1);
    expect(spearman([1, 2], [9, 5])).toBe(-1);
  }, 120_000);

  it('ориентация «лучше» учтена: время инвертируется перед ранжированием', () => {
    /**
     * Если убрать инверсию `lowerIsBetter`, «время» и «поток» станут спорить на
     * наборе, где они на самом деле согласны — быстрее обслуживание значит и
     * меньше время, и (слабо) больше поток.
     */
    const set = [
      spec('A', 'как есть', one(1.4), true),
      spec('B', 'быстрее', one(1.1)),
      spec('C', 'ещё быстрее', one(0.8)),
    ];
    const multi = runScenarioSetAllMetrics(set, BASE_CFG);
    const agree = metricAgreement(multi);
    const leadWip = agree.pairs.find(
      (p) => (p.a === 'leadMean' && p.b === 'wip') || (p.a === 'wip' && p.b === 'leadMean'),
    )!;
    // обе метрики «меньше — лучше»: после инверсии обе растут в одну сторону
    const leadMeans = multi.byMetric.leadMean.scenarios.map((s) => s.mean);
    const wipMeans = multi.byMetric.wip.scenarios.map((s) => s.mean);
    console.log(`[ориентация] lead=${leadMeans.map((x) => x.toFixed(3)).join(',')} wip=${wipMeans.map((x) => x.toFixed(3)).join(',')} ρ=${leadWip.rho}`);
    expect(leadWip.rho).toBe(1);
    // сырой (без ориентации) ранг времени против ориентированного ранга потока
    const thMeans = multi.byMetric.throughput.scenarios.map((s) => s.mean);
    expect(spearman(leadMeans, thMeans)).toBe(-spearman(leadMeans.map((x) => -x), thMeans));
  }, 120_000);
});
