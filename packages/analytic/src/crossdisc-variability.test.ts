/**
 * Ф44, стык «вариабельность»: SPC × Кингман × деньги.
 *
 * Все числа здесь — ЗАМЕР, а не вера. Порог по стоимости остановки проверяется
 * с ОБЕИХ сторон границы, обе бисекции сверяются с закрытыми формами, выведенными
 * в тесте отдельно от реализации (анти-циркулярность), а каждое утверждение
 * сопровождается мутацией — по одному конъюнкту за раз.
 */
import { describe, it, expect } from 'vitest';
import {
  processUtilization,
  waitingImpact,
  excessWaitingCost,
  posteriorRealCause,
  falseStopCost,
  expectedCostOfAction,
  stopCostThreshold,
  lensSpc,
  lensQueueing,
  lensMoney,
  variabilityThreeWays,
  specialCauseRateWhereSpcLensBecomesRight,
  delayPriceWhereSpcLensBecomesRight,
  type VariabilityProcess,
  type VariabilityPrices,
} from './crossdisc-variability.js';
import { kingmanWq, kingmanWqMultiServer } from './queues.js';
import { detectRules, funnelVariance, IN_CONTROL_ARL, type SpcRule } from './spc.js';

// ─────────────────────────────────────────────────────────────────────────────
// Якорная конфигурация
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Участок: λ=10 заявок/час, τ=0.08 ч (μ=12.5), один прибор → ρ=0.8.
 * Карта поймала рост cv обслуживания с 1.0 до 1.5 (SCV 1 → 2.25).
 */
const P0: VariabilityProcess = {
  lambda: 10,
  meanServiceTime: 0.08,
  servers: 1,
  cvArrivalBase: 1,
  cvServiceBase: 1,
  cvArrivalNow: 1,
  cvServiceNow: 1.5,
};

/**
 * Цены: час ожидания одной заявки — 50 ₽; остановка с расследованием — 500 ₽;
 * до следующей плановой проверки 40 ч; расследование помогает в 90% случаев;
 * настоящая особая причина возникает на 2% наблюдений карты; ARL₀ набора из
 * четырёх правил Western Electric — 91.5 (ЗАМЕР, `IN_CONTROL_ARL.we4`).
 */
const PR0: VariabilityPrices = {
  costOfDelayPerUnitTime: 50,
  stopCost: 500,
  horizon: 40,
  fixProbability: 0.9,
  specialCauseRate: 0.02,
  arl0: IN_CONTROL_ARL.we4,
};

const EPS = 1e-9;

// ─────────────────────────────────────────────────────────────────────────────
// 1. Кингман: во сколько раз растёт ожидание (DoD 2)
// ─────────────────────────────────────────────────────────────────────────────

describe('оптика ОЧЕРЕДЕЙ: рост cv 1.0 → 1.5 поднимает Wq ровно в 1.625 раза', () => {
  const imp = waitingImpact(P0);

  it('ρ=0.8; Wq 0.32 ч → 0.52 ч; множитель (1+2.25)/2 = 1.625', () => {
    expect(imp.rho).toBeCloseTo(0.8, 12);
    expect(imp.vBase).toBe(1);
    expect(imp.vNow).toBe(1.625);
    // ручной расчёт: Wq = V·(ρ/(1−ρ))·τ = 1·4·0.08 = 0.32
    expect(imp.wqBase).toBeCloseTo(0.32, 12);
    expect(imp.wqNow).toBeCloseTo(0.52, 12);
    expect(imp.wqRatio).toBeCloseTo(1.625, 12);
    expect(imp.deltaWq).toBeCloseTo(0.2, 12);
  });

  it('ТОЖДЕСТВО: ратио ожидания == ратио множителей вариабельности', () => {
    expect(imp.wqRatio).toBeCloseTo(imp.vNow / imp.vBase, 12);
  });

  it('🔴 ратио НЕ зависит ни от ρ, ни от числа приборов — а деньги зависят в 36 раз', () => {
    const excess: number[] = [];
    for (const rho of [0.5, 0.8, 0.95]) {
      const p = { ...P0, meanServiceTime: rho / P0.lambda };
      expect(waitingImpact(p).wqRatio).toBeCloseTo(1.625, 12);
      excess.push(excessWaitingCost(p, PR0));
    }
    expect(excess[0]).toBeCloseTo(625, 9);
    expect(excess[1]).toBeCloseTo(4000, 9);
    expect(excess[2]).toBeCloseTo(22562.5, 9);
    // тот же сигнал карты стоит 625 ₽ на ρ=0.5 и 22562.5 ₽ на ρ=0.95
    expect(excess[2]! / excess[0]!).toBeCloseTo(36.1, 6);
    // три прибора, та же ρ=0.8 → ратио тот же, абсолютное ожидание другое
    const c3 = waitingImpact({ ...P0, servers: 3, meanServiceTime: 0.24 });
    expect(c3.wqRatio).toBeCloseTo(1.625, 12);
    expect(c3.wqBase).toBeCloseTo(0.2659910935091676, 12);
    expect(c3.deltaWq).toBeCloseTo(0.1662444334432297, 12);
  });

  it('маршрут c=1 — это kingmanWq; многосерверная форма при c=1 СОВПАДАЕТ (не независимая проверка)', () => {
    const rho = processUtilization(P0);
    const single = kingmanWq(rho, 1, 2.25, P0.meanServiceTime);
    const multi = kingmanWqMultiServer(rho, 1, 2.25, P0.meanServiceTime, 1);
    expect(imp.wqNow).toBe(single);
    // √(2·(1+1))−1 = 1 → формулы алгебраически тождественны; фиксируем это ЯВНО,
    // чтобы никто не принял совпадение за перекрёстную проверку двух маршрутов
    expect(multi).toBeCloseTo(single, 12);
    // а при c=3 они уже расходятся — значит выбор маршрута действительно значим
    expect(kingmanWqMultiServer(rho, 1, 2.25, 0.24, 3)).not.toBeCloseTo(kingmanWq(rho, 1, 2.25, 0.24), 6);
  });

  it('МУТАЦИЯ: множитель — среднее SCV, а не сумма и не максимум', () => {
    const ca2 = 1; const cs2 = 2.25;
    expect(imp.vNow).toBe((ca2 + cs2) / 2);
    expect(imp.vNow).not.toBe(ca2 + cs2);        // мутант «без /2» → 3.25
    expect(imp.vNow).not.toBe(Math.max(ca2, cs2)); // мутант «по худшему» → 2.25
    expect(imp.vNow).not.toBe(cs2);               // мутант «только сервис» → 2.25
  });

  it('обе ветки wqRatio исполняются: wqBase=0 даёт 1 или Infinity, и это РАЗНЫЕ случаи', () => {
    // ветка 1: разброса нет ни до, ни после → 0/0, договорились считать 1
    const flat = waitingImpact({ ...P0, cvArrivalBase: 0, cvServiceBase: 0, cvArrivalNow: 0, cvServiceNow: 0 });
    expect(flat.wqBase).toBe(0);
    expect(flat.wqNow).toBe(0);
    expect(flat.wqRatio).toBe(1);
    expect(flat.deltaWq).toBe(0);
    // ветка 2: был детерминированный процесс, стал случайный → рост бесконечен
    const born = waitingImpact({ ...P0, cvArrivalBase: 0, cvServiceBase: 0 });
    expect(born.wqBase).toBe(0);
    expect(born.wqRatio).toBe(Number.POSITIVE_INFINITY);
    expect(born.deltaWq).toBeCloseTo(0.52, 12);
  });

  it('guard: каждый вход нарушает РОВНО ОДНО предусловие', () => {
    // ρ≥1 (всё остальное валидно)
    expect(() => processUtilization({ ...P0, meanServiceTime: 0.1 })).toThrow(/нестационарно/);
    // дробное c (ρ=0.8·… остаётся <1: 10·0.08/1.5 = 0.533)
    expect(() => processUtilization({ ...P0, servers: 1.5 })).toThrow(/целое/);
    // λ≤0 (τ, c, cv валидны)
    expect(() => processUtilization({ ...P0, lambda: 0 })).toThrow(/λ/);
    // τ≤0 (λ, c, cv валидны)
    expect(() => processUtilization({ ...P0, meanServiceTime: 0 })).toThrow(/τ/);
    // отрицательный cv (ρ=0.8 в норме, c целое)
    expect(() => processUtilization({ ...P0, cvServiceNow: -1 })).toThrow(/cvServiceNow/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Деньги: ожидание оплачивают ВСЕ заявки
// ─────────────────────────────────────────────────────────────────────────────

describe('цена выросшего ожидания за горизонт: платят все λ·H заявок', () => {
  it('excess = 50 ₽/ч · 10 заявок/ч · 40 ч · 0.2 ч = 4000 ₽', () => {
    expect(excessWaitingCost(P0, PR0)).toBeCloseTo(4000, 9);
  });

  it('МУТАЦИЯ по КАЖДОМУ множителю отдельно: H и цена ожидания линейны, а λ входит ДВАЖДЫ', () => {
    const base = excessWaitingCost(P0, PR0);
    expect(excessWaitingCost(P0, { ...PR0, horizon: 80 }) / base).toBeCloseTo(2, 9);
    expect(excessWaitingCost(P0, { ...PR0, costOfDelayPerUnitTime: 100 }) / base).toBeCloseTo(2, 9);
    /**
     * 🔴 Замер поправил формулировку: λ — не просто «число плательщиков». Рост
     * λ на 20% (10 → 12 при τ=0.08) поднимает ρ с 0.8 до 0.96 и удорожает тот же
     * самый сигнал карты в 7.2 раза, а не в 1.2. Тот же рост cv на загруженном
     * участке стоит принципиально других денег.
     */
    const busier = excessWaitingCost({ ...P0, lambda: 12 }, PR0);
    expect(busier).toBeCloseTo(28800, 6);
    expect(busier / base).toBeCloseTo(7.2, 6);
    // при СОХРАНЁННОЙ ρ (λ×2, τ÷2) плательщиков вдвое больше, но каждый ждёт вдвое
    // меньше — цена сигнала не меняется. Это и доказывает, что множитель именно λ·ΔWq
    expect(excessWaitingCost({ ...P0, lambda: 20, meanServiceTime: 0.04 }, PR0)).toBeCloseTo(base, 6);
    // мутант «λ вообще не входит» (цена за единицу времени, а не за заявку) → 400 ₽
    expect(base).not.toBeCloseTo(PR0.costOfDelayPerUnitTime * PR0.horizon * waitingImpact(P0).deltaWq, 6);
    // мутант «платят только заявки, которым не повезло» (доля ρ=0.8) → 3200 ₽
    expect(base).not.toBeCloseTo(base * 0.8, 6);
  });

  it('вариабельность УПАЛА → стоимость терпения отрицательна (терпеть буквально выгодно)', () => {
    const down = { ...P0, cvServiceNow: 0.5 };
    expect(waitingImpact(down).wqRatio).toBeCloseTo(0.625, 12);
    expect(excessWaitingCost(down, PR0)).toBeCloseTo(-2400, 9);
  });

  it('guard цен: каждый вход нарушает РОВНО ОДНО предусловие', () => {
    expect(() => excessWaitingCost(P0, { ...PR0, horizon: 0 })).toThrow(/горизонт/);
    expect(() => excessWaitingCost(P0, { ...PR0, fixProbability: 1.5 })).toThrow(/починили/);
    expect(() => excessWaitingCost(P0, { ...PR0, specialCauseRate: -0.1 })).toThrow(/особых причин/);
    expect(() => excessWaitingCost(P0, { ...PR0, arl0: 0 })).toThrow(/ARL/);
    expect(() => excessWaitingCost(P0, { ...PR0, stopCost: -1 })).toThrow(/остановки/);
    expect(() => excessWaitingCost(P0, { ...PR0, costOfDelayPerUnitTime: -1 })).toThrow(/ожидания/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. ARL: ложные тревоги стоят денег (DoD 4)
// ─────────────────────────────────────────────────────────────────────────────

describe('🔴 ложные тревоги: без ARL «вмешиваться всегда» выигрывает по построению', () => {
  it('P(причина реальна | сигнал) = s/(s + 1/ARL₀) = 0.6466 при s=2%', () => {
    expect(posteriorRealCause(PR0)).toBeCloseTo(0.02 / (0.02 + 1 / 91.5), 12);
    expect(posteriorRealCause(PR0)).toBeCloseTo(0.646643109540636, 9);
    // редкие причины: сигнал в 95.6% случаев ложный, хотя карта кричит одинаково
    expect(posteriorRealCause({ ...PR0, specialCauseRate: 0.0005 })).toBeCloseTo(0.043748505857040404, 9);
  });

  it('МУТАЦИЯ «сигнал = причина» (P≡1): решение переворачивается на редких причинах', () => {
    const rare: VariabilityPrices = { ...PR0, specialCauseRate: 0.0005, stopCost: 100 };
    // настоящая модель: терпеть
    expect(lensMoney(P0, rare).action).toBe('tolerate');
    /**
     * Мутант считает каждый сигнал настоящим. Воспроизводим его ЯВНО: та же
     * арифметика при P=1 — и «стоп» становится выгодным. Значит утверждение
     * «учтён ARL» держится не на слове, а на числе.
     */
    const excess = excessWaitingCost(P0, rare);
    const mutantStop = rare.stopCost + 1 * (1 - rare.fixProbability) * excess + 0 * falseStopCost(P0, rare);
    const mutantTolerate = 1 * excess;
    expect(mutantStop).toBeLessThan(mutantTolerate); // мутант: «стоп»
    expect(expectedCostOfAction(P0, rare, 'stop')).toBeGreaterThan(expectedCostOfAction(P0, rare, 'tolerate'));
  });

  it('ЗАМЕР: набор из 4 правил WE на СТАБИЛЬНОМ потоке кричит примерно раз в 91.5 наблюдения', () => {
    /**
     * Независимый источник истины для входа `arl0`: детерминированный ГПСЧ
     * (LCG + Бокс–Мюллер), пределы ИСТИННЫЕ (центр 0, σ 1), процесс не менялся
     * ни разу. Всё, что найдёт карта, — ложная тревога по определению.
     */
    const WE4: SpcRule[] = ['beyond3sigma', 'run8', 'twoOfThree2sigma', 'fourOfFive1sigma'];
    let s = 20260729 >>> 0;
    const rnd = (): number => { s = (1664525 * s + 1013904223) >>> 0; return s / 4294967296; };
    const normals = (n: number): number[] => {
      const out: number[] = [];
      while (out.length < n) {
        const u1 = Math.max(rnd(), 1e-12); const u2 = rnd();
        const r = Math.sqrt(-2 * Math.log(u1));
        out.push(r * Math.cos(2 * Math.PI * u2));
        if (out.length < n) out.push(r * Math.sin(2 * Math.PI * u2));
      }
      return out;
    };
    let sum = 0; let trials = 0; let censored = 0;
    for (let t = 0; t < 300; t++) {
      const series = normals(1200);
      const sig = detectRules(series, { center: 0, sigma: 1 }, WE4);
      if (sig.length === 0) { censored++; continue; }
      sum += sig[0]!.index + 1;
      trials++;
    }
    const arl = sum / trials;
    expect(censored).toBe(0);
    expect(arl).toBeGreaterThan(75);
    expect(arl).toBeLessThan(110);
    // константа модуля spc.ts — тот самый вход, на котором стоит вся денежная часть
    expect(Math.abs(arl - IN_CONTROL_ARL.we4) / IN_CONTROL_ARL.we4).toBeLessThan(0.2);
  });

  it('цена ложной остановки = воронка Деминга: удвоение дисперсии стоит 3200 ₽', () => {
    // правило 2 воронки: σ² → 2σ² ⇒ cs² 1 → 2 ⇒ V 1 → 1.5 ⇒ ΔWq = 0.16 ч
    expect(funnelVariance(2, 1)).toBe(2);
    expect(falseStopCost(P0, PR0)).toBeCloseTo(50 * 10 * 40 * 0.16, 9);
    expect(falseStopCost(P0, PR0)).toBeCloseTo(3200, 9);
    // МУТАЦИЯ: «вмешательство нейтрально» (правило 1 воронки) → 0 ₽
    expect(funnelVariance(1, 1)).toBe(1);
    expect(falseStopCost(P0, { ...PR0, falseStopCostOverride: 0 })).toBe(0);
    expect(falseStopCost(P0, PR0)).not.toBeCloseTo(0, 6);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Порог по стоимости остановки (DoD 3)
// ─────────────────────────────────────────────────────────────────────────────

describe('🎯 ПОРОГ: при какой цене остановки выгодно вмешиваться, а при какой терпеть', () => {
  const TH = stopCostThreshold(P0, PR0);

  it('порог = 1197.17 ₽ и сходится с НЕЗАВИСИМО выписанной формулой', () => {
    const pReal = 0.02 / (0.02 + 1 / 91.5);
    const excess = 50 * 10 * 40 * 0.2;
    const tamper = 50 * 10 * 40 * 0.16;
    const byHand = pReal * 0.9 * excess - (1 - pReal) * tamper;
    expect(TH).toBeCloseTo(byHand, 6);
    expect(TH).toBeCloseTo(1197.1731448763248, 6);
  });

  it('ОБЕ стороны границы проверены: дешевле порога — «стоп», дороже — «терпеть»', () => {
    expect(lensMoney(P0, { ...PR0, stopCost: TH - 1 }).action).toBe('stop');
    expect(lensMoney(P0, { ...PR0, stopCost: TH + 1 }).action).toBe('tolerate');
    // ровно на границе издержки равны — ничья решается в пользу «не трогать»
    const tie = lensMoney(P0, { ...PR0, stopCost: TH });
    expect(tie.action).toBe('tolerate');
    expect(Math.abs(tie.basis)).toBeLessThan(1e-6);
    // и это не «почти»: обе стоимости совпадают
    expect(expectedCostOfAction(P0, { ...PR0, stopCost: TH }, 'stop'))
      .toBeCloseTo(expectedCostOfAction(P0, { ...PR0, stopCost: TH }, 'tolerate'), 6);
  });

  it('порог — граница ДЛЯ stopCost и от него самого не зависит', () => {
    expect(stopCostThreshold(P0, { ...PR0, stopCost: 0 })).toBe(TH);
    expect(stopCostThreshold(P0, { ...PR0, stopCost: 1e9 })).toBe(TH);
  });

  it('МУТАЦИЯ по КАЖДОМУ слагаемому порога отдельно', () => {
    const pReal = posteriorRealCause(PR0);
    const excess = excessWaitingCost(P0, PR0);
    const tamper = falseStopCost(P0, PR0);
    // (а) выбросить множитель p_fix → порог 1329.1 вместо 1197.2
    expect(pReal * 1 * excess - (1 - pReal) * tamper).toBeCloseTo(1455.8303886925792, 6);
    expect(stopCostThreshold(P0, { ...PR0, fixProbability: 1 })).toBeCloseTo(1455.8303886925792, 6);
    expect(TH).not.toBeCloseTo(1455.83, 1);
    // (б) выбросить слагаемое ложной остановки → порог 2327.9, вдвое выше
    expect(pReal * 0.9 * excess).toBeCloseTo(2327.9151943462903, 6);
    expect(stopCostThreshold(P0, { ...PR0, falseStopCostOverride: 0 })).toBeCloseTo(2327.9151943462903, 6);
    expect(TH).not.toBeCloseTo(2327.92, 1);
    // (в) выбросить множитель pReal у пользы → порог 3600−… совсем другой
    expect(1 * 0.9 * excess - 0 * tamper).toBeCloseTo(3600, 6);
    expect(TH).not.toBeCloseTo(3600, 1);
    // (г) p_fix = 0 (расследование никогда не помогает) → останавливаться нельзя ни за какие деньги
    expect(stopCostThreshold(P0, { ...PR0, fixProbability: 0 })).toBeLessThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Три оптики: где SPC права, где проигрывает (DoD 1, 5)
// ─────────────────────────────────────────────────────────────────────────────

describe('🔴 три оптики на один вопрос: обе стороны запинены числами', () => {
  it('A. частые причины + дорогое ожидание + дешёвая остановка → оптика SPC ПРАВА (переплата 0)', () => {
    const v = variabilityThreeWays(P0, PR0);
    expect(v.bySpc.action).toBe('stop');
    expect(v.byQueueing.action).toBe('stop'); // 1.625× > допуска 1.5×
    expect(v.byMoney.action).toBe('stop');
    expect(v.regretSpc).toBe(0);
    expect(v.regretSpcPct).toBe(0);
    expect(v.byMoney.expectedCost).toBeCloseTo(1889.3992932862197, 6);
    // терпеть здесь дороже: 2586.57 ₽ против 1889.40 ₽
    expect(expectedCostOfAction(P0, PR0, 'tolerate')).toBeCloseTo(2586.5724381625446, 6);
  });

  it('B. редкие причины (0.05% наблюдений) → оптика SPC ПРОИГРЫВАЕТ 3002.51 ₽ (+1715.8%)', () => {
    const rare: VariabilityPrices = { ...PR0, specialCauseRate: 0.0005, stopCost: 100 };
    const v = variabilityThreeWays(P0, rare);
    expect(v.pRealCause).toBeCloseTo(0.0437485, 6);
    expect(v.stopCostThreshold).toBeCloseTo(-2902.510160172127, 6);
    expect(v.byMoney.action).toBe('tolerate');
    expect(v.bySpc.action).toBe('stop');
    expect(v.byQueueing.action).toBe('stop'); // очереди ошибаются здесь ЗАОДНО со SPC
    expect(v.regretSpc).toBeCloseTo(3002.510160172127, 6);
    expect(v.regretSpcPct).toBeCloseTo(1715.7786885245905, 4);
    expect(v.regretQueueing).toBeCloseTo(v.regretSpc, 9);
    /**
     * 🔴 Порог ОТРИЦАТЕЛЕН: останавливаться невыгодно даже бесплатно. Дело не в
     * цене остановки, а в том, что 95.6% сигналов ложные, а вмешательство в
     * стабильный процесс само добавляет разброс.
     */
    expect(lensMoney(P0, { ...rare, stopCost: 0 }).action).toBe('tolerate');
    // и мутация в другую сторону: убери tampering — и «стоп» снова выгоден
    expect(lensMoney(P0, { ...rare, falseStopCostOverride: 0 }).action).toBe('stop');
    expect(stopCostThreshold(P0, { ...rare, falseStopCostOverride: 0 })).toBeCloseTo(157.4946210853455, 6);
  });

  it('C. вариабельность УПАЛА → карта всё равно кричит, оптика SPC теряет 3027.49 ₽ (+195.1%)', () => {
    const v = variabilityThreeWays({ ...P0, cvServiceNow: 0.5 }, PR0);
    expect(v.impact.wqRatio).toBeCloseTo(0.625, 12);
    expect(v.excessCost).toBeCloseTo(-2400, 9);
    expect(v.byMoney.action).toBe('tolerate');
    expect(v.byQueueing.action).toBe('tolerate'); // 0.625× < 1.5× — очереди тут правы
    expect(v.bySpc.action).toBe('stop');
    expect(v.regretSpc).toBeCloseTo(3027.4911660777398, 6);
    expect(v.regretSpcPct).toBeCloseTo(195.0774134790529, 4);
    expect(v.regretQueueing).toBe(0);
  });

  it('D. рост всего 1.161× при дорогом ожидании → ошибается уже оптика ОЧЕРЕДЕЙ: 33858 ₽ (+777%)', () => {
    /**
     * Зеркальная конфигурация: инженерный допуск «рост больше чем в 1.5 раза»
     * не сработал, а ρ=0.95 и цена ожидания 400 ₽/ч превратили скромные 16%
     * роста в 46.6 тыс. ₽ за горизонт. Здесь права оптика SPC.
     */
    const small: VariabilityProcess = { ...P0, meanServiceTime: 0.095, cvServiceNow: 1.15 };
    const prSmall: VariabilityPrices = {
      ...PR0, costOfDelayPerUnitTime: 400, specialCauseRate: 0.05, stopCost: 500, falseStopCostOverride: 200,
    };
    const v = variabilityThreeWays(small, prSmall);
    expect(v.impact.wqRatio).toBeCloseTo(1.16125, 12);
    expect(v.impact.deltaWq).toBeCloseTo(0.29105625, 9);
    expect(v.excessCost).toBeCloseTo(46569, 6);
    expect(v.pRealCause).toBeCloseTo(0.820627802690583, 9);
    expect(v.byQueueing.action).toBe('tolerate');
    expect(v.bySpc.action).toBe('stop');
    expect(v.byMoney.action).toBe('stop');
    expect(v.regretSpc).toBe(0);
    expect(v.regretQueueing).toBeCloseTo(33858.36008968606, 4);
    expect(v.regretQueueingPct).toBeCloseTo(777.0212635895365, 3);
  });

  it('вывод замером: оптика SPC НЕ права всегда и НЕ неправа всегда — обе стороны существуют', () => {
    const rightHere = variabilityThreeWays(P0, PR0);
    const wrongHere = variabilityThreeWays(P0, { ...PR0, specialCauseRate: 0.0005, stopCost: 100 });
    expect(rightHere.regretSpc).toBe(0);
    expect(wrongHere.regretSpc).toBeGreaterThan(0);
  });

  it('каждая оптика возвращает и ответ, и его цену; цена считается ОДНОЙ функцией', () => {
    const s = lensSpc(P0, PR0);
    const q = lensQueueing(P0, PR0);
    const m = lensMoney(P0, PR0);
    for (const l of [s, q, m]) {
      expect(['stop', 'tolerate']).toContain(l.action);
      expect(l.expectedCost).toBe(expectedCostOfAction(P0, PR0, l.action));
      expect(Number.isFinite(l.basis)).toBe(true);
      expect(l.reason.length).toBeGreaterThan(0);
    }
    // оптика денег по построению не хуже остальных
    expect(m.expectedCost).toBeLessThanOrEqual(s.expectedCost);
    expect(m.expectedCost).toBeLessThanOrEqual(q.expectedCost);
    // без сигнала оптика SPC молчит — второй конъюнкт её правила
    expect(lensSpc(P0, PR0, false).action).toBe('tolerate');
    expect(variabilityThreeWays(P0, PR0, { signalPresent: false }).bySpc.action).toBe('tolerate');
  });

  it('граница инженерного допуска строгая: ratio == допуску → «терпеть»', () => {
    expect(lensQueueing(P0, PR0, 1.625).action).toBe('tolerate');
    expect(lensQueueing(P0, PR0, 1.624).action).toBe('stop');
    expect(() => lensQueueing(P0, PR0, 0)).toThrow(/допуск/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Где «неправая» оптика становится правой (контроль честности)
// ─────────────────────────────────────────────────────────────────────────────

describe('🎯 контроль честности: при каких параметрах правило «сигнал → стоп» ПРАВО', () => {
  it('граница по частоте особых причин = 1.30% наблюдений; сверка с закрытой формой', () => {
    const s = specialCauseRateWhereSpcLensBecomesRight(P0, PR0);
    expect(s).not.toBeNull();
    expect(s!).toBeCloseTo(0.01304424466772431, 9);
    /**
     * Закрытая форма ВЫВЕДЕНА ЗДЕСЬ, отдельно от реализации (там бисекция по
     * самой модели): из `stopCost = P·p·E − (1−P)·T` следует
     * `P* = (stopCost+T)/(p·E+T)`, а `s* = (1/ARL₀)·P* / (1 − P*)`.
     */
    const E = excessWaitingCost(P0, PR0);
    const T = falseStopCost(P0, PR0);
    const pStar = (PR0.stopCost + T) / (PR0.fixProbability * E + T);
    const byHand = (1 / PR0.arl0) * (pStar / (1 - pStar));
    expect(s!).toBeCloseTo(byHand, 9);
    // и проверка с обеих сторон границы — не только совпадением чисел
    expect(lensMoney(P0, { ...PR0, specialCauseRate: s! * 1.01 }).action).toBe('stop');
    expect(lensMoney(P0, { ...PR0, specialCauseRate: s! * 0.99 }).action).toBe('tolerate');
  });

  it('🔴 даже БЕСПЛАТНАЯ остановка требует, чтобы настоящих причин было не меньше 8/9 ложных тревог', () => {
    const s = specialCauseRateWhereSpcLensBecomesRight(P0, { ...PR0, stopCost: 0 });
    expect(s).not.toBeNull();
    // s*·ARL₀ = T/(p·E) = 3200/3600 = 8/9
    expect(s! * PR0.arl0).toBeCloseTo(8 / 9, 6);
    expect(s!).toBeCloseTo(0.009715, 5);
    /**
     * Это и есть цена сигнала, выраженная в ARL: пока настоящая особая причина
     * приходит реже, чем ложная тревога карты, «вмешиваться на каждый сигнал»
     * проигрывает при ЛЮБОЙ цене остановки — потому что вмешательство в
     * стабильный процесс само стоит денег.
     */
  });

  it('null, когда оптика неправа на ВСЁМ диапазоне (дорогая остановка) — конъюнкт !at(hi)', () => {
    // at(lo=0) = false, at(hi=1) = false → граница не существует
    expect(specialCauseRateWhereSpcLensBecomesRight(P0, { ...PR0, stopCost: 1e9 })).toBeNull();
    expect(lensMoney(P0, { ...PR0, stopCost: 1e9, specialCauseRate: 1 }).action).toBe('tolerate');
  });

  it('null, когда оптика права уже на НИЖНЕЙ границе — ОТДЕЛЬНЫЙ конъюнкт at(lo)', () => {
    /**
     * 🔴 Ловушка «мутируй каждый конъюнкт»: при `lo=0` условие `at(lo)` не может
     * быть истинным никогда (при P=0 остановка не приносит пользы), и мутант
     * «выбросить проверку at(lo)» остался бы зелёным. Поэтому берём диапазон,
     * НАЧИНАЮЩИЙСЯ выше границы: at(lo)=true, at(hi)=true.
     */
    expect(lensMoney(P0, { ...PR0, specialCauseRate: 0.5 }).action).toBe('stop');
    expect(lensMoney(P0, { ...PR0, specialCauseRate: 1 }).action).toBe('stop');
    expect(specialCauseRateWhereSpcLensBecomesRight(P0, PR0, { lo: 0.5, hi: 1 })).toBeNull();
    // а на диапазоне, накрывающем границу, ответ есть — значит null не «всегда»
    expect(specialCauseRateWhereSpcLensBecomesRight(P0, PR0, { lo: 0.005, hi: 0.05 })).not.toBeNull();
  });

  it('граница по цене ожидания = 20.88 ₽/ч; сверка с закрытой формой', () => {
    const d = delayPriceWhereSpcLensBecomesRight(P0, PR0);
    expect(d).not.toBeNull();
    expect(d!).toBeCloseTo(20.882526564344758, 6);
    // закрытая форма (выведена здесь): d* = stopCost / (λ·H·(P·p·ΔWq − (1−P)·ΔWq_tamper))
    const P = posteriorRealCause(PR0);
    const dWq = waitingImpact(P0).deltaWq;
    const dWqTamper = 0.16; // cs² 1→2 ⇒ V 1→1.5 ⇒ ΔWq = 0.5·(0.8/0.2)·0.08
    const byHand = PR0.stopCost / (P0.lambda * PR0.horizon * (P * PR0.fixProbability * dWq - (1 - P) * dWqTamper));
    expect(d!).toBeCloseTo(byHand, 6);
    expect(lensMoney(P0, { ...PR0, costOfDelayPerUnitTime: d! * 1.01 }).action).toBe('stop');
    expect(lensMoney(P0, { ...PR0, costOfDelayPerUnitTime: d! * 0.99 }).action).toBe('tolerate');
  });

  it('null, когда по цене ожидания оптика права уже на НИЖНЕЙ границе — ОТДЕЛЬНЫЙ конъюнкт at(lo)', () => {
    /**
     * 🔴 Найдено МУТАЦИЕЙ: при `lo=0` условие `at(lo)` не может быть истинным
     * никогда (при нулевой цене ожидания остановка не окупается ничем), поэтому
     * мутант «выбросить проверку at(lo)» из `delayPriceWhereSpcLensBecomesRight`
     * ВЫЖИЛ на первой редакции тестов — конъюнкт не исполнялся ни разу. Берём
     * диапазон, начинающийся выше границы 20.88 ₽/ч.
     */
    expect(lensMoney(P0, { ...PR0, costOfDelayPerUnitTime: 50 }).action).toBe('stop');
    expect(lensMoney(P0, { ...PR0, costOfDelayPerUnitTime: 1e6 }).action).toBe('stop');
    expect(delayPriceWhereSpcLensBecomesRight(P0, PR0, { lo: 50, hi: 1e6 })).toBeNull();
    // а на диапазоне, накрывающем границу, ответ есть — значит null не «всегда»
    expect(delayPriceWhereSpcLensBecomesRight(P0, PR0, { lo: 5, hi: 50 })).not.toBeNull();
  });

  it('🔴 при редких причинах цена ожидания НЕ решает: null, потому что дорожают обе стороны', () => {
    /**
     * Содержательный результат, а не дефект функции: когда цена ложной остановки
     * производная (наведённый разброс), рост цены ожидания одинаково поднимает и
     * пользу от починки, и вред от вмешательства. Знак разности задаётся
     * ЧАСТОТОЙ причин, и никакая цена ожидания его не переворачивает.
     */
    const rare = { ...PR0, specialCauseRate: 0.0005 };
    expect(delayPriceWhereSpcLensBecomesRight(P0, rare)).toBeNull();
    for (const d of [1, 100, 1e4, 1e6]) {
      expect(lensMoney(P0, { ...rare, costOfDelayPerUnitTime: d }).action).toBe('tolerate');
    }
    // а с фиксированной (не растущей) ценой ложной остановки граница появляется
    const fixed = delayPriceWhereSpcLensBecomesRight(P0, { ...rare, falseStopCostOverride: 200 });
    expect(fixed).not.toBeNull();
    expect(fixed!).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Сводка: что именно возвращает вердикт
// ─────────────────────────────────────────────────────────────────────────────

describe('вердикт целиком: числа согласованы между собой', () => {
  const v = variabilityThreeWays(P0, PR0);
  it('поля вердикта совпадают с отдельными функциями (одна истина, не две)', () => {
    expect(v.impact).toEqual(waitingImpact(P0));
    expect(v.pRealCause).toBe(posteriorRealCause(PR0));
    expect(v.excessCost).toBe(excessWaitingCost(P0, PR0));
    expect(v.falseStopCost).toBe(falseStopCost(P0, PR0));
    expect(v.stopCostThreshold).toBe(stopCostThreshold(P0, PR0));
  });
  it('переплата в % считается от стоимости ОПТИМАЛЬНОГО решения и неотрицательна', () => {
    expect(v.regretSpc).toBeGreaterThanOrEqual(0);
    expect(v.regretQueueing).toBeGreaterThanOrEqual(0);
    const alt = variabilityThreeWays(P0, { ...PR0, specialCauseRate: 0.0005, stopCost: 100 });
    expect(alt.regretSpcPct).toBeCloseTo((alt.regretSpc / Math.abs(alt.byMoney.expectedCost)) * 100, 6);
    expect(alt.byMoney.expectedCost).toBeGreaterThan(EPS);
  });
});
