import { describe, it, expect } from 'vitest';
import { replicate } from '@ops/core';
import { optimalStaffing } from '@ops/analytic';
import {
  evaluateEconomics,
  buildCostCurve,
  costBreakdown,
  DEFAULT_ECONOMICS,
  MAX_LOSS_SHARE,
  specWarnings,
  degradationWarning,
  money,
  type EconomicsSpec,
} from './economics.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const RUN = { seed: 20260728, R: 5, warmup: 1_000, horizon: 8_000 };
const runOne = (net: SandboxNet) => replicate(toNetworkCfg(net), RUN);

/** Один узел, λ=2.4, τ=1 → нагрузка R=2.4 эрланга: интересный диапазон c=3..8. */
const net: SandboxNet = {
  source: { lambda: 2.4, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};

/**
 * ВСЕ статьи затрат ненулевые: с прежним SPEC три цены из пяти стояли по нулю,
 * и целые ветки расчёта не исполнялись — 12 мутаций из 20 проходили незамеченными
 * (ревью Ф24, H-6).
 */
const SPEC: EconomicsSpec = {
  ...DEFAULT_ECONOMICS,
  costPerServer: 1,
  costOfDelayPerUnitTime: 0.8,
  revenuePerUnit: 6,
  slaBreachPenalty: 2,
  sloLeadTime: 6,
  costPerVisit: 0.3,
  costPerBufferSlot: 0.05,
  lostPenalty: 6,
};

describe('Ф24: деньги считаются честно', () => {
  const reps = runOne(net);
  const e = evaluateEconomics(net, reps, SPEC);

  it('затраты складываются из своих частей без остатка', () => {
    expect(e.serverCost + e.bufferCost + e.delayCost + e.visitCost + e.penaltyCost + e.lossCost).toBeCloseTo(e.totalCost, 9);
    expect(e.profit).toBeCloseTo(e.revenue - e.totalCost, 9);
    const parts = costBreakdown(e);
    expect(parts.reduce((a, p) => a + p.share, 0)).toBeCloseTo(1, 9);
  });

  it('каждая статья разбивки несёт СВОЁ число и ни одна не потеряна', () => {
    // мутанты «переставить ярлыки» и «выбросить строку буферов» проходили:
    // сверялась только сумма долей
    const parts = costBreakdown(e);
    const byLabel = new Map(parts.map((p) => [p.label, p.value]));
    // Д4: «серверы» → ФОТ (ставка × оплачиваемое время по сменам)
    expect(byLabel.get('ФОТ (люди по сменам)')).toBeCloseTo(e.serverCost, 9);
    expect(byLabel.get('буферы')).toBeCloseTo(e.bufferCost, 9);
    expect(byLabel.get('время в системе')).toBeCloseTo(e.delayCost, 9);
    expect(byLabel.get('визиты')).toBeCloseTo(e.visitCost, 9);
    expect(byLabel.get('штрафы SLA')).toBeCloseTo(e.penaltyCost, 9);
    // Б-2: «потери» — одно число (e.losses); строка разбивки — только штраф сверх выручки
    expect(byLabel.get('штраф за потерю (сверх выручки)')).toBeCloseTo(e.lossCost, 9);
    expect(byLabel.has('потери')).toBe(false);
    expect(parts).toHaveLength(6);
  });

  it('визиты и буферы стоят своих денег (мутация цены обязана ловиться)', () => {
    // мутанты «visitCost × 1000» и «bufferCost × 7» проходили: обе цены были 0
    const visits = reps.reduce((a, r) => a + r.stations.reduce((s, st) => s + st.served, 0), 0) / reps.length;
    expect(e.visitCost).toBeCloseTo(SPEC.costPerVisit * visits, 6);
    expect(e.visitCost).toBeGreaterThan(0);
    const capped: SandboxNet = {
      ...net,
      stations: [{ ...net.stations[0]!, inputCap: 8 }],
    };
    const eCap = evaluateEconomics(capped, runOne(capped), SPEC);
    expect(eCap.bufferCost).toBeCloseTo(8 * SPEC.costPerBufferSlot * (RUN.horizon - RUN.warmup), 6);
  });

  it('штраф берётся ровно с опоздавших, а не с кого попало', () => {
    // мутанты «инвертировать сравнение» и «+1000 нарушений» проходили: штраф был 0
    const late = reps.reduce((a, r) => a + r.leadTimes.filter((lt) => lt > SPEC.sloLeadTime).length, 0) / reps.length;
    const lost = reps.reduce((a, r) => a + r.dropped + r.dlqCount, 0) / reps.length;
    expect(e.penaltyCost).toBeCloseTo(SPEC.slaBreachPenalty * (late + lost), 6);
    expect(late).toBeGreaterThan(0); // нарушители в этой сети есть — ветка живая
    expect(e.breachShare).toBeGreaterThan(0);
    expect(e.breachShare).toBeLessThan(1);
  });

  it('деньги подписаны деньгами, и знак не теряется', () => {
    // мутация «$ → RUB» проходила: формат нигде не ассертился.
    // Разделитель разрядов у ru-RU — НЕРАЗРЫВНЫЙ пробел (U+00A0), поэтому
    // сравнивать с обычным пробелом нельзя: строки выглядят одинаково и не равны
    const norm = (s: string): string => s.replace(/ /g, ' ');
    expect(norm(money(41041))).toBe('$41 041');
    expect(norm(money(-75785))).toBe('−$75 785');
    expect(money(0)).toBe('$0');
    expect(money(NaN)).toBe('—');
    expect(money(Infinity)).toBe('—');
    expect(money(12)).toContain('$');
  });

  it('серверы стоят за ВРЕМЯ, а не за прогон', () => {
    // 3 сервера × 1 за единицу времени × окно 7000
    expect(e.serverCost).toBeCloseTo(3 * 1 * (RUN.horizon - RUN.warmup), 6);
  });

  it('ожидание считается по ВСЕМ заявкам в системе, включая застрявших', () => {
    // delayCost = costOfDelay · Lsystem · окно; сверяем с движком напрямую
    const window = RUN.horizon - RUN.warmup;
    const meanL = reps.reduce((a, r) => a + r.Lsystem, 0) / reps.length;
    expect(e.delayCost).toBeCloseTo(SPEC.costOfDelayPerUnitTime * meanL * window, 6);
    // и это НЕ то же самое, что сумма завершённых ожиданий: она меньше
    const finishedWait = reps.reduce((a, r) => a + r.stations.reduce((s, st) => s + st.delayContribution, 0), 0) / reps.length;
    expect(meanL * window).toBeGreaterThan(finishedWait);
  });
});

describe('Ф24 БЛОКИРУЮЩИЙ анти-гейминг: деградация не должна выигрывать', () => {
  it('сеть, которая никого не обслуживает, проигрывает рабочей по прибыли', () => {
    /**
     * Самый дешёвый способ «не платить за ожидание» — не пускать заявки вовсе.
     * Член `revenuePerUnit × доехавшие` обязан делать такую стратегию убыточной,
     * иначе экономический режим превращается в соревнование по отбрасыванию
     * (ровно тот чит, что закрывали во взлом-аудите Ф20).
     */
    const dead: SandboxNet = {
      source: { lambda: 2.4, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const working: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: 4 }] };

    const eDead = evaluateEconomics(dead, runOne(dead), SPEC);
    const eWork = evaluateEconomics(working, runOne(working), SPEC);

    // потери теперь входят в ЗАТРАТЫ, поэтому «мёртвая» дороже по обеим меркам:
    // замер — прибыль −75 785 против +51 976, затраты 106 082 против 48 451
    expect(eDead.profit).toBeLessThan(eWork.profit);
    expect(eDead.totalCost).toBeGreaterThan(eWork.totalCost);
    expect(eDead.lost).toBeGreaterThan(0); // и её потери видны отдельной строкой
    expect(eDead.lostRevenue).toBeGreaterThan(0);
    expect(eDead.lossCost).toBeGreaterThan(0);
  });

  it('🔴 ронять заявки НЕ выгоднее, чем опаздывать (штраф выше выручки)', () => {
    /**
     * Чит из ревью Ф24 (H-1): штраф брался только с ДОЕХАВШИХ, поэтому при штрафе
     * 30 и выручке 10 душащая вход конфигурация давала +58 135 против −54 444
     * у честной. Теперь потерянная заявка тоже считается нарушившей обещание,
     * плюс отдельный штраф за потерю.
     */
    const harsh: EconomicsSpec = { ...SPEC, slaBreachPenalty: 30, revenuePerUnit: 10, sloLeadTime: 5, lostPenalty: 10 };
    const honest: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: 3 }] };
    const choking: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: 3, inputCap: 1 }] };
    const eHonest = evaluateEconomics(honest, runOne(honest), harsh);
    const eChoke = evaluateEconomics(choking, runOne(choking), harsh);
    expect(eChoke.lost).toBeGreaterThan(100); // душение реально теряет заявки
    expect(eChoke.profit).toBeLessThan(eHonest.profit); // и это НЕ выгодно
    // замер: честная +81 288 против −1 597 у душащей
  });

  it('🔴 на ДЕФОЛТНЫХ ценах душение вход не выигрывает ни в одной известной точке', () => {
    /**
     * Ревью нашло 17 конфигураций на дефолтных ценах, где терять заявки выгоднее,
     * и `specWarnings` молчал (мерил медиану, а платит система хвостом). Здесь —
     * замок на конкретные точки из того скана.
     */
    const mk = (lambda: number, servers: number, inputCap?: number): SandboxNet => ({
      source: { lambda, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers, ...(inputCap !== undefined ? { inputCap } : {}), out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    });
    for (const [lambda, c, cap] of [[3.5, 4, 3], [4.5, 5, 5], [2.4, 3, 5]] as const) {
      const honest = mk(lambda, c);
      const choke = mk(lambda, c, cap);
      const eH = evaluateEconomics(honest, runOne(honest), DEFAULT_ECONOMICS);
      const eC = evaluateEconomics(choke, runOne(choke), DEFAULT_ECONOMICS);
      expect(eC.lost).toBeGreaterThan(0); // конфигурация действительно теряет
      expect(eC.profit).toBeLessThan(eH.profit); // и проигрывает честной
    }
  });

  it('гард по потерям стоит и на РЕКОМЕНДАЦИИ, а не только на «минимуме под SLO»', () => {
    // ревью: mostProfitable выбирался по всем точкам, и тренажёр советовал
    // конфигурацию, нарушающую собственный порог потерь
    const capped: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, inputCap: 1 }] };
    const c = buildCostCurve(capped, 'S1', [3, 4, 5, 6, 7], SPEC, runOne);
    const warn = degradationWarning(c);
    if (c.mostProfitable!.lossShare > MAX_LOSS_SHARE) {
      expect(warn).not.toBeNull();
      expect(warn!).toMatch(/ТЕРЯЕТ/);
      expect(warn!).toMatch(/цену потери/);
    } else {
      expect(warn).toBeNull();
    }
  });

  it('предупреждение о ценах меряет ХВОСТ, а не медиану', () => {
    // при p50=1.5 гард молчал, хотя заявки хвоста стоят кратно дороже
    const spec: EconomicsSpec = { ...DEFAULT_ECONOMICS, lostPenalty: 5, revenuePerUnit: 5, slaBreachPenalty: 0 };
    expect(specWarnings(spec, { meanLeadTime: 1.5, anyMeetsSlo: true })).toHaveLength(0);
    const byTail = specWarnings(spec, { meanLeadTime: 1.5, anyMeetsSlo: true, tailLeadTime: 8 });
    expect(byTail.join(' ')).toMatch(/ронять заявку/);
  });

  it('режим, где ронять рационально, не скрывается — он ОБЪЯВЛЯЕТСЯ', () => {
    /**
     * Честная граница модели. При недостижимом обещании (slo=2 при фактическом
     * времени в системе ≈5) и дешёвой потере душение действительно выгоднее:
     * замер −49 105 против −65 994. Это не дефект — так бывает и в жизни
     * (овербукинг). Дефектом было бы молчание, поэтому такие цены помечаются.
     */
    const impossible: EconomicsSpec = { ...SPEC, slaBreachPenalty: 30, revenuePerUnit: 10, sloLeadTime: 2, lostPenalty: 10 };
    const warnings = specWarnings(impossible, { meanLeadTime: 5, anyMeetsSlo: false });
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.join(' ')).toMatch(/недостижимо/);

    // а на здоровых ценах предупреждений нет
    expect(specWarnings(SPEC, { meanLeadTime: 3, anyMeetsSlo: true })).toHaveLength(0);
  });

  it('предупреждение о дешёвой потере срабатывает по ценам, а не по сети', () => {
    const cheapLoss: EconomicsSpec = { ...SPEC, lostPenalty: 0, slaBreachPenalty: 0, revenuePerUnit: 1, costOfDelayPerUnitTime: 5 };
    const w = specWarnings(cheapLoss, { meanLeadTime: 4, anyMeetsSlo: true });
    expect(w.join(' ')).toMatch(/ронять заявку/);
  });

  it('🔴 при дорогом ожидании «не пускать» тоже не выигрывает', () => {
    // второй чит ревью: delay 5 / revenue 1 → лучшей была inputCap=0, c=1,
    // терявшая 13 374 из 18 424 заявок
    const cruel: EconomicsSpec = { ...SPEC, costOfDelayPerUnitTime: 5, revenuePerUnit: 1, slaBreachPenalty: 0, lostPenalty: 25 };
    const honest: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: 4 }] };
    const choking: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, servers: 1, inputCap: 0 }] };
    const eHonest = evaluateEconomics(honest, runOne(honest), cruel);
    const eChoke = evaluateEconomics(choking, runOne(choking), cruel);
    expect(eChoke.lost).toBeGreaterThan(1000);
    expect(eChoke.profit).toBeLessThan(eHonest.profit);
  });

  it('потери не растворяются: доехавшие и потерянные считаются раздельно', () => {
    const lossy: SandboxNet = {
      source: { lambda: 2.4, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, inputCap: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const reps = runOne(lossy);
    const e = evaluateEconomics(lossy, reps, SPEC);
    expect(e.lost).toBeGreaterThan(0);
    expect(e.revenue).toBeCloseTo(SPEC.revenuePerUnit * e.served, 6);
    expect(e.lostRevenue).toBeCloseTo(SPEC.revenuePerUnit * e.lost, 6);
  });
});

describe('Ф24 DoD: деньги меняют ответ, иначе фаза бессмысленна', () => {
  const curve = buildCostCurve(net, 'S1', [3, 4, 5, 6, 7, 8], SPEC, runOne);

  it('кривая имеет ВНУТРЕННИЙ минимум прибыли-максимума, а не край', () => {
    expect(curve.points).toHaveLength(6);
    const best = curve.mostProfitable!;
    expect(best.servers).toBeGreaterThan(3); // не самый левый
    expect(best.servers).toBeLessThan(8); // и не самый правый
  });

  it('🔴 оптимум по деньгам НЕ совпадает с «минимум серверов, лишь бы SLO»', () => {
    // это и есть DoD Ф24: если совпало — экономика не добавила решения
    expect(curve.minServersMeetingSlo).not.toBeNull();
    expect(curve.moneyChangesAnswer).toBe(true);
    expect(curve.mostProfitable!.servers).not.toBe(curve.minServersMeetingSlo!.servers);
  });

  it('🔴 вывод «деньги меняют ответ» УСТОЙЧИВ к сиду, а не артефакт одного прогона', () => {
    /**
     * BLOCKER ревью Ф24: на прежних дефолтных ценах зазор был 0.4%, а разброс
     * той же величины по 12 сидам — от −0.10% до +0.56%; на seed=7 вердикт
     * переворачивался. Теперь вывод обязан держаться на РАЗНЫХ сидах.
     */
    for (const seed of [42, 7, 999, 2024]) {
      const c = buildCostCurve(net, 'S1', [3, 4, 5, 6, 7, 8], SPEC, (v) =>
        replicate(toNetworkCfg(v), { ...RUN, seed }),
      );
      expect(c.verdict.kind).toBe('money-wins');
      expect(c.mostProfitable!.servers).not.toBe(c.minServersMeetingSlo!.servers);
      // и разница значимо больше шума, а не «чуть-чуть»
      expect(c.verdict.profitGap).toBeGreaterThan(2 * c.verdict.profitGapSe);
    }
  });

  it('🔴 SE не зависит от длины свипа: лишние точки не «доказывают» значимость', () => {
    /**
     * Ревью: делителем было число ТОЧЕК КРИВОЙ вместо числа репликаций, и на одних
     * и тех же данных вердикт переворачивался — «не значимо» на 2 точках и
     * «деньги победили» на 10. Добавление конфигураций, ничего не говорящих об
     * этой паре, меняло вывод.
     */
    const short = buildCostCurve(net, 'S1', [3, 4], SPEC, runOne);
    const long = buildCostCurve(net, 'S1', [3, 4, 5, 6, 7, 8, 9, 10], SPEC, runOne);
    // пара сравнения одна и та же
    expect(long.mostProfitable!.servers).toBe(short.mostProfitable!.servers);
    expect(long.minServersMeetingSlo!.servers).toBe(short.minServersMeetingSlo!.servers);
    // значит и SE обязан совпасть до последнего знака
    expect(long.verdict.profitGapSe).toBeCloseTo(short.verdict.profitGapSe, 9);
    expect(long.verdict.profitGap).toBeCloseTo(short.verdict.profitGap, 9);
    expect(long.verdict.kind).toBe(short.verdict.kind);
  });

  it('🔴 SE подчиняется закону 1/√R, а не просто «падает»', () => {
    /**
     * Ревью: прежний тест устраивала ЛЮБАЯ убывающая величина — мутация
     * «делить на константу √2» его проходила. Пиним сам закон: при учетверении
     * репликаций SE обязан упасть примерно вдвое.
     */
    const se = (R: number): number =>
      buildCostCurve(net, 'S1', [3, 4], SPEC, (v) => replicate(toNetworkCfg(v), { ...RUN, R })).verdict.profitGapSe;
    const se4 = se(4);
    const se16 = se(16);
    const ratio = se4 / se16;
    expect(ratio).toBeGreaterThan(1.4); // √4 = 2; полоса широкая, но константу отсекает
    expect(ratio).toBeLessThan(3.2);
  });

  it('🔴 SE считается по ПАРНЫМ разностям, а не по двум независимым выборкам', () => {
    /**
     * Точки кривой гоняются на ОДНИХ сидах, поэтому прибыли коррелируют, и
     * парный SE отличается от независимого. Мутация «взять независимую оценку»
     * проходила прошлый набор — здесь она обязана краснеть.
     */
    const curve2 = buildCostCurve(net, 'S1', [3, 4], SPEC, runOne);
    const best = curve2.mostProfitable!;
    const minSlo = curve2.minServersMeetingSlo!;
    const n = Math.min(best.profitPerRep.length, minSlo.profitPerRep.length);
    expect(n).toBeGreaterThan(1);

    const diffs = Array.from({ length: n }, (_, i) => best.profitPerRep[i]! - minSlo.profitPerRep[i]!);
    const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
    const sdOf = (xs: number[]): number => {
      const m = mean(xs);
      return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
    };
    const paired = sdOf(diffs) / Math.sqrt(n);
    const independent = Math.sqrt((best.profitSd ** 2 + minSlo.profitSd ** 2) / n);

    expect(curve2.verdict.profitGapSe).toBeCloseTo(paired, 9);
    // и две оценки действительно различаются — иначе тест ничего не различает
    expect(Math.abs(paired - independent) / independent).toBeGreaterThan(0.01);
  });

  it('незначимая разница называется незначимой, а не «деньги победили»', () => {
    // цены, при которых оптимум и гейт почти неразличимы: вердикт обязан это признать
    const flat: EconomicsSpec = { ...SPEC, costOfDelayPerUnitTime: 0.02, revenuePerUnit: 6 };
    const c = buildCostCurve(net, 'S1', [3, 4], flat, runOne);
    if (c.verdict.kind === 'money-wins') {
      expect(c.verdict.profitGap).toBeGreaterThan(2 * c.verdict.profitGapSe);
    } else {
      expect(['not-significant', 'same-answer']).toContain(c.verdict.kind);
      expect(c.verdict.text).toMatch(/не значим|одну конфигурацию/);
    }
  });

  it('🔴 «минимум под обещание» не засчитывает конфигурацию, режущую поток', () => {
    /**
     * Ревью Ф24 (H-2): leadP95 считается по доехавшим, поэтому один сервер с
     * крошечным буфером «выполнял обещание», роняя 68% потока, и становился
     * minServersMeetingSlo. Тот же чит, против которого в челленджах Ф20 стоит
     * условие dropped=0.
     */
    const capped: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, inputCap: 1 }] };
    const c = buildCostCurve(capped, 'S1', [1, 2, 3, 4, 5, 6], SPEC, runOne);
    const one = c.points.find((p) => p.servers === 1)!;
    expect(one.leadP95).toBeLessThan(SPEC.sloLeadTime); // по времени «проходит»
    expect(one.lossShare).toBeGreaterThan(0.1); // но роняет поток
    expect(one.meetsSlo).toBe(false); // и обещание НЕ засчитано
    expect(c.minServersMeetingSlo!.servers).toBeGreaterThan(1);
    expect(c.minServersMeetingSlo!.lossShare).toBeLessThanOrEqual(MAX_LOSS_SHARE);
  });

  it('минимум под обещание — именно МИНИМУМ (мутация «максимум» ловится)', () => {
    const meeting = curve.points.filter((p) => p.meetsSlo);
    expect(meeting.length).toBeGreaterThan(1); // есть из чего выбирать
    expect(curve.minServersMeetingSlo!.servers).toBe(Math.min(...meeting.map((p) => p.servers)));
  });

  it('форма кривой объяснима: слева платим ожиданием, справа — простоем', () => {
    const first = curve.points[0]!;
    const last = curve.points[curve.points.length - 1]!;
    expect(first.economics.delayCost).toBeGreaterThan(last.economics.delayCost); // ожидание падает
    expect(first.economics.serverCost).toBeLessThan(last.economics.serverCost); // мощность дорожает
    expect(first.rho).toBeGreaterThan(last.rho);
  });

  it('DES-оптимум согласуется с аналитическим (тот же порядок, ±1 сервер)', () => {
    // анти-циркулярность: замкнутая форма приходит к ответу совсем другим путём
    const analytic = optimalStaffing(2.4, 1, SPEC.costPerServer, SPEC.costOfDelayPerUnitTime);
    expect(Math.abs(curve.cheapest!.servers - analytic.servers)).toBeLessThanOrEqual(1);
  });

  it('дороже ожидание — оптимум сдвигается вправо (больше серверов)', () => {
    const pricey = buildCostCurve(net, 'S1', [3, 4, 5, 6, 7, 8], { ...SPEC, costOfDelayPerUnitTime: 8 }, runOne);
    expect(pricey.mostProfitable!.servers).toBeGreaterThanOrEqual(curve.mostProfitable!.servers);
  });

  it('вырожденные входы отбиваются', () => {
    expect(() => buildCostCurve(net, 'НЕТУ', [3], SPEC, runOne)).toThrow(/нет в сети/);
    expect(() => buildCostCurve(net, 'S1', [], SPEC, runOne)).toThrow(/пустой диапазон/);
    expect(() => buildCostCurve(net, 'S1', [0], SPEC, runOne)).toThrow(/целое/);
  });
});

describe('Ф41 · ревью M-18: предупреждение о SLO называет ту величину, по которой судит', () => {
  it('судим по хвосту → в тексте хвост, а не медиана', () => {
    const w = specWarnings(DEFAULT_ECONOMICS, { meanLeadTime: 3.9, tailLeadTime: 18.2, anyMeetsSlo: false });
    const slo = w.find((x) => x.includes('недостижимо'))!;
    // раньше здесь стояло «фактическое время в системе ≈3.9» при обещании ≤10 —
    // предупреждение противоречило само себе и выглядело как поломка модели
    expect(slo).toMatch(/ХВОСТА \(p95\) ≈18\.2/);
    expect(slo).toMatch(/при медиане ≈3\.9/);
    expect(slo).not.toMatch(/недостижимо ни одной конфигурацией: фактическое время в системе ≈3\.9/);
  });
});
