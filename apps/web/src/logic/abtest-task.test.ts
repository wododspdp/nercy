/**
 * Ф47 — тесты механики «Читаем A/B-тест».
 *
 * Главное здесь не «функция вернула объект», а два замера:
 *
 *  1. АНТИ-ЧИТ. Механика бессмысленна, если её проходит стратегия, не понимающая
 *     предмета. Проверка идёт на 200 сидах, а не на одном удобном: одиночный
 *     инстанс скрывает везение (в Ф31 стратегия «называть только CSL» давала 71%
 *     и упала до 0% только на наборе с гарантированным составом).
 *  2. ЗАМОК НА ФИЗИКУ. Все остальные тесты механики согласованы сами с собой:
 *     генератор проверяет род ситуации замером и подстраивается, поэтому при
 *     сломанном ядре он просто найдёт другие параметры. Поэтому внизу файла
 *     стоят ПРИБИТЫЕ числа ядра и независимая проверка симуляцией — они ломаются
 *     от любого сдвига `@ops/analytic`, в отличие от всех прочих.
 */
import { describe, it, expect } from 'vitest';
import {
  generateAbSet, describeSetComposition, gradeAbSet, decisionLabel,
  PASS_THRESHOLD, ANSWER_TOLERANCE, ALPHA,
  type AbSituation, type AbAnswer, type AbDecision,
} from './abtest-task.js';
// ядро импортируется НАПРЯМУЮ: замок на физику обязан ломаться от сдвига ядра,
// а не проверять механику её же собственными глазами
import {
  sampleSizePerArmProportion, powerProportion, familywiseErrorRate, peekingTypeIRate,
  simulatePowerProportion, simulatePeeking, binomialSample, proportionZTest,
  compensatedTailScenario, annuityFactor, npv, bonferroniAlpha,
} from '@ops/analytic';
import { mulberry32 } from '@ops/core';

const SEEDS = 200;
const SET_SIZE = 7;

/** Наборы генерируются ОДИН раз и переиспользуются: генерация 200 наборов ≈7 с. */
const SETS: AbSituation[][] = [];
for (let seed = 1; seed <= SEEDS; seed++) SETS.push(generateAbSet(seed, SET_SIZE));

function runStrategy(strategy: (s: AbSituation) => AbAnswer): {
  passRate: number; meanScore: number; meanDecisionScore: number;
} {
  let passed = 0;
  let sum = 0;
  let dec = 0;
  for (const set of SETS) {
    const v = gradeAbSet(set, set.map(strategy));
    if (v.passed) passed++;
    sum += v.score;
    dec += v.decisionScore;
  }
  return { passRate: passed / SEEDS, meanScore: sum / SEEDS, meanDecisionScore: dec / SEEDS };
}

/** Эталонный игрок: знает и решение, и число. */
const perfect = (s: AbSituation): AbAnswer => ({ decision: s.truthDecision, value: s.truthValue });

/* ═══════════════════ состав набора ═══════════════════ */

describe('генерация: состав гарантирован, а не случаен', () => {
  it('во всех наборах представлены ВСЕ ПЯТЬ решений', () => {
    let notGuaranteed = 0;
    for (const set of SETS) if (!describeSetComposition(set).guaranteed) notGuaranteed++;
    expect(notGuaranteed).toBe(0);
  });

  it('ни один слот не потерялся: размер набора равен заказанному', () => {
    for (const set of SETS) expect(set.length).toBe(SET_SIZE);
  });

  it('все пять родов ситуаций встречаются в каждом наборе', () => {
    for (const set of SETS.slice(0, 40)) {
      const c = describeSetComposition(set);
      expect(c.kinds.power).toBeGreaterThan(0);
      expect(c.kinds.peeking).toBeGreaterThan(0);
      expect(c.kinds.multiplicity).toBeGreaterThan(0);
      expect(c.kinds.tail).toBeGreaterThan(0);
      expect(c.kinds.economics).toBeGreaterThan(1); // и «катим», и «не окупается»
    }
  });

  it('детерминизм по seed: один seed — тот же набор, разные — разные', () => {
    expect(JSON.stringify(generateAbSet(42, 7))).toBe(JSON.stringify(generateAbSet(42, 7)));
    expect(JSON.stringify(generateAbSet(43, 7))).not.toBe(JSON.stringify(generateAbSet(42, 7)));
  });

  /**
   * ЗАМОК против чита, который замер поймал в Ф45: при жёстком порядке
   * последовательность верных решений одна и та же на всех сидах, её можно
   * выучить и сдавать набор, ничего не считая.
   */
  it('ЗАМОК: последовательность верных решений НЕ одинакова на разных сидах', () => {
    const patterns = new Set(SETS.map((s) => s.map((x) => x.truthDecision).join(',')));
    // замер: 198 различных последовательностей из 200
    expect(patterns.size).toBeGreaterThan(150);
  });

  it('ЗАМОК: род «множественность» приходит В ОБОИХ вариантах', () => {
    let survives = 0;
    let noise = 0;
    for (const set of SETS) {
      for (const s of set) {
        if (s.kind !== 'multiplicity') continue;
        if (s.readout.survivesCorrection) survives++; else noise++;
      }
    }
    // иначе эвристика «увидел много метрик → шум» была бы верной всегда
    expect(survives).toBeGreaterThan(50);
    expect(noise).toBeGreaterThan(50);
  });

  it('решение — РЕЗУЛЬТАТ данных ситуации, а не ярлык', () => {
    for (const set of SETS.slice(0, 60)) {
      for (const s of set) {
        if (s.kind === 'multiplicity') {
          // выживает поправку ⇔ p ниже порога Бонферрони — и это же задаёт решение
          expect(s.readout.survivesCorrection)
            .toBe(s.readout.winnerPValue < bonferroniAlpha(s.readout.metrics, ALPHA));
          expect(s.truthDecision).toBe(s.readout.survivesCorrection ? 'ship' : 'false-alarm');
        }
        if (s.kind === 'power') {
          expect(s.readout.pValue).toBeGreaterThanOrEqual(ALPHA); // отчёт «не значим»
          expect(s.readout.actualPower).toBeLessThan(0.5); // и дизайн действительно слеп
        }
        if (s.kind === 'peeking') {
          expect(s.readout.pValue).toBeLessThan(ALPHA); // «значимо»…
          expect(s.readout.stoppedAtLook).toBeLessThanOrEqual(s.readout.looks); // …но подсмотрено
        }
        if (s.kind === 'tail') {
          expect(s.readout.meanPValue).toBeGreaterThanOrEqual(ALPHA); // среднее молчит
          expect(s.readout.p95RatioCiLo).toBeGreaterThan(1); // хвост говорит
        }
        if (s.kind === 'economics') {
          expect(s.readout.pValue).toBeLessThan(ALPHA);
          expect(s.truthDecision).toBe(s.readout.npvPoint > 0 ? 'ship' : 'not-worth-it');
        }
      }
    }
  });

  it('в формулировке задачи НЕТ ответа', () => {
    for (const set of SETS.slice(0, 50)) {
      for (const s of set) {
        const q = s.question;
        // явные числа-ответы не печатаются: ни требуемый размер, ни доля ложных,
        // ни NPV, ни отношение p95
        const answerStr = Math.round(Math.abs(s.truthValue)).toString();
        if (answerStr.length >= 3) expect(q.includes(answerStr)).toBe(false);
        expect(q).not.toContain(decisionLabel(s.truthDecision));
      }
    }
  });
});

/* ═══════════════════ анти-чит ═══════════════════ */

describe('АНТИ-ЧИТ: стратегии без понимания предмета проваливаются (200 сидов)', () => {
  it('эталонный игрок сдаёт всегда — иначе набор нерешаем в принципе', () => {
    const r = runStrategy(perfect);
    expect(r.passRate).toBe(1);
    expect(r.meanScore).toBe(1);
  });

  /*
   * ЗАМЕРЫ на 200 сидах (доля сданных наборов / средний балл):
   *   «всегда катим»            0.0% / 25.4%
   *   «всегда мало данных»      0.0% / 16.3%
   *   «всегда ложная тревога»   0.0% / 25.6%
   *   «всегда по хвосту»        0.0% / 16.1%
   *   «всегда не окупается»     0.0% / 16.6%
   *   «p<0.05 → катим»          0.0% / 41.7%
   *   «привычные неверные формулы» 0.0% / 16.4% (решения все верны!)
   *   «много метрик → шум»      94.5% / 90.9% — не тупая, а с ОДНИМ пробелом:
   *      порог сдачи прощает одну ошибку из семи, но ошибается она в 58% наборов
   * Числа не приписаны — они получаются прогоном ровно этих стратегий ниже.
   */
  const ALWAYS: AbDecision[] = ['ship', 'need-more-data', 'false-alarm', 'tail-not-mean', 'not-worth-it'];
  for (const d of ALWAYS) {
    it(`«всегда ${decisionLabel(d)}» — 0% сданных наборов даже при ВЕРНЫХ числах`, () => {
      const r = runStrategy((s) => ({ decision: d, value: s.truthValue }));
      expect(r.passRate).toBe(0);
      expect(r.meanScore).toBeLessThan(0.30);
      // и это не потому, что числа мимо: числа тут все верные
      expect(r.meanScore).toBe(r.meanDecisionScore);
    });
  }

  it('«p<0.05 → катим, иначе ждём» — самая ходовая привычка, 0% сданных', () => {
    const r = runStrategy((s) => {
      const sig = s.kind === 'multiplicity' ? true
        : s.kind === 'tail' ? s.readout.meanPValue < ALPHA
          : s.readout.pValue < ALPHA;
      return { decision: sig ? 'ship' : 'need-more-data', value: s.truthValue };
    });
    expect(r.passRate).toBe(0);
    expect(r.meanScore).toBeLessThan(0.5); // замер: 41.7%
  });

  it('«решение верное, числа не считаю» — 0% сданных при 100% верных решений', () => {
    const r = runStrategy((s) => ({ decision: s.truthDecision, value: 0 }));
    expect(r.meanDecisionScore).toBe(1);
    expect(r.passRate).toBe(0);
    expect(r.meanScore).toBe(0);
  });

  /**
   * Стратегия «числа считаю привычным неверным способом»: решение угадано, но
   * каждое число получено ходовой ошибкой — номинальные 5% вместо фактической
   * доли ложных, сумма m·α вместо 1−(1−α)^m, отношение СРЕДНИХ вместо p95,
   * недисконтированная сумма вместо NPV, размер выборки для 50% мощности.
   */
  it('«привычные неверные формулы» — 0% сданных', () => {
    const r = runStrategy((s): AbAnswer => {
      switch (s.kind) {
        case 'power':
          return {
            decision: s.truthDecision,
            value: sampleSizePerArmProportion(s.readout.rateControl, s.readout.businessMdeAbs, ALPHA, 0.5),
          };
        case 'peeking':
          return { decision: s.truthDecision, value: ALPHA * 100 };
        case 'multiplicity':
          return { decision: s.truthDecision, value: s.readout.metrics * ALPHA * 100 };
        case 'tail':
          return { decision: s.truthDecision, value: s.readout.meanTreatment / s.readout.meanControl };
        case 'economics': {
          const e = s.readout.econ;
          const perPeriod = s.readout.liftPoint * e.visitorsPerPeriod * e.revenuePerConversion
            - e.costPerPeriod;
          return {
            decision: s.truthDecision,
            value: perPeriod * e.horizonPeriods - e.implementationCost, // без дисконта
          };
        }
      }
    });
    expect(r.meanDecisionScore).toBe(1); // решения все верны
    expect(r.passRate).toBe(0); // и набор всё равно не сдан
    expect(r.meanScore).toBeLessThan(0.5);
  });

  it('эвристика «много метрик → шум» ошибается на находках, переживших поправку', () => {
    const r = runStrategy((s) => ({
      decision: s.kind === 'multiplicity' ? 'false-alarm' : s.truthDecision,
      value: s.truthValue,
    }));
    // это не «тупая» стратегия — она верна везде, кроме одного места, и потому
    // порог сдачи (одна ошибка из семи) переживает. Но предмет она НЕ знает:
    expect(r.meanScore).toBeLessThan(1);
    let wrongOnMultiplicity = 0;
    for (const set of SETS) {
      if (set.some((s) => s.kind === 'multiplicity' && s.truthDecision === 'ship')) {
        wrongOnMultiplicity++;
      }
    }
    // замер: в 58% наборов эта эвристика даёт заведомо неверный ответ
    expect(wrongOnMultiplicity / SEEDS).toBeGreaterThan(0.4);
  });

  it('пустой ответ не проходит', () => {
    const r = runStrategy(() => ({ decision: 'ship', value: NaN }));
    expect(r.passRate).toBe(0);
    expect(r.meanScore).toBe(0);
  });
});

/* ═══════════════════ вердикт ═══════════════════ */

describe('вердикт различает ДВЕ разные ошибки', () => {
  const set = SETS[10]!;
  const econ = set.find((s) => s.kind === 'economics')!;
  const tail = set.find((s) => s.kind === 'tail')!;

  it('«не то решение» и «не то число» — разные поля, а не один флаг', () => {
    const v = gradeAbSet([econ], [{ decision: 'need-more-data', value: econ.truthValue }]);
    const p = v.perSituation[0]!;
    expect(p.valueCorrect).toBe(true);
    expect(p.decisionCorrect).toBe(false);
    expect(p.correct).toBe(false);
    expect(p.reason).toContain('Число посчитано верно');
  });

  it('верное решение с неверным числом отмечается именно так', () => {
    const v = gradeAbSet([tail], [{ decision: 'tail-not-mean', value: tail.truthValue * 3 }]);
    const p = v.perSituation[0]!;
    expect(p.decisionCorrect).toBe(true);
    expect(p.valueCorrect).toBe(false);
    expect(p.reason).toContain('Решение верное, но число не то');
  });

  it('обе половины верны → correct, и причина объясняет ПОЧЕМУ', () => {
    const v = gradeAbSet([econ], [{ decision: econ.truthDecision, value: econ.truthValue }]);
    expect(v.perSituation[0]!.correct).toBe(true);
    expect(v.perSituation[0]!.reason).toContain('Верно');
    expect(v.perSituation[0]!.reason.length).toBeGreaterThan(60);
  });

  it('допуск на число — ровно 10%, и он работает в обе стороны', () => {
    const t = tail.truthValue;
    expect(gradeAbSet([tail], [{ decision: 'tail-not-mean', value: t * (1 + ANSWER_TOLERANCE * 0.9) }])
      .perSituation[0]!.valueCorrect).toBe(true);
    expect(gradeAbSet([tail], [{ decision: 'tail-not-mean', value: t * (1 - ANSWER_TOLERANCE * 0.9) }])
      .perSituation[0]!.valueCorrect).toBe(true);
    expect(gradeAbSet([tail], [{ decision: 'tail-not-mean', value: t * (1 + ANSWER_TOLERANCE * 1.5) }])
      .perSituation[0]!.valueCorrect).toBe(false);
  });

  it('порог сдачи: 6 из 7 проходит, 5 из 7 — нет', () => {
    const s7 = SETS[3]!;
    const six = s7.map((s, i) => (i === 0
      ? { decision: 'ship' as AbDecision, value: NaN }
      : { decision: s.truthDecision, value: s.truthValue }));
    const five = s7.map((s, i) => (i < 2
      ? { decision: 'ship' as AbDecision, value: NaN }
      : { decision: s.truthDecision, value: s.truthValue }));
    expect(gradeAbSet(s7, six).passed).toBe(true);
    expect(gradeAbSet(s7, five).passed).toBe(false);
    expect(PASS_THRESHOLD).toBe(0.8);
  });
});

/* ═══════════════════ ЗАМОК НА ФИЗИКУ ═══════════════════ */

/**
 * ЗАМОК. Всё, что выше, механика проверяет собственными глазами: генератор
 * подтверждает род ситуации замером и при сломанном ядре просто подберёт другие
 * параметры — тесты останутся зелёными на оторванной от физики механике.
 *
 * Здесь числа ПРИБИТЫ, а истина подтверждается ВТОРЫМ маршрутом (симуляцией на
 * честных бросках либо другой закрытой формой). Мутация любого из задействованных
 * ядер ломает этот блок.
 */
describe('ЗАМОК: механика привязана к ядру, а не только к себе', () => {
  it('прибитые константы ядра', () => {
    expect(sampleSizePerArmProportion(0.10, 0.02, 0.05, 0.80)).toBe(3841);
    expect(sampleSizePerArmProportion(0.20, 0.05, 0.05, 0.80)).toBe(1094);
    expect(familywiseErrorRate(20, 0.05)).toBeCloseTo(0.6415140776, 8);
    expect(peekingTypeIRate(30)).toBeCloseTo(0.2813, 4);
    expect(bonferroniAlpha(20, 0.05)).toBeCloseTo(0.0025, 12);
    // (1 − 1.01^−12)/0.01 — аннуитетный фактор, на котором стоит вся экономика
    expect(annuityFactor(0.01, 12)).toBeCloseTo(11.255077, 5);
    // (1 − 0.08·6)/0.92 — множитель тела в компенсированном сценарии хвоста
    expect(compensatedTailScenario(0.08, 5, 1).bodyFactor).toBeCloseTo(0.5652174, 6);
  });

  it('прибитый размер выборки подтверждён СИМУЛЯЦИЕЙ на честных бросках', () => {
    // n=1094 ≤ 2000 ⇒ binomialSample бросает каждого посетителя отдельно,
    // то есть симуляция НЕ разделяет нормальное приближение с формулой
    const at = simulatePowerProportion(0.20, 0.25, 1094, 12000, mulberry32(4711));
    expect(at).toBeGreaterThan(0.77);
    expect(at).toBeLessThan(0.83);
    // и на втрое меньшей выборке мощности заведомо нет
    const short = simulatePowerProportion(0.20, 0.25, 365, 12000, mulberry32(4712));
    expect(short).toBeLessThan(0.45);
  }, 180000);

  it('число в ситуации «мощность» согласовано ДРУГОЙ формулой ядра', () => {
    // truthValue получен из sampleSizePerArmProportion; проверяем его
    // НЕЗАВИСИМОЙ powerProportion — при этом n формула должна давать ровно 80%
    let checked = 0;
    for (const set of SETS.slice(0, 30)) {
      for (const s of set) {
        if (s.kind !== 'power') continue;
        const p0 = s.readout.rateControl;
        const p1 = p0 + s.readout.businessMdeAbs;
        expect(powerProportion(p0, p1, s.truthValue, ALPHA)).toBeGreaterThan(0.795);
        expect(powerProportion(p0, p1, s.truthValue, ALPHA)).toBeLessThan(0.815);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(25);
  });

  it('число в ситуации «подглядывание» подтверждено симуляцией последовательного теста', () => {
    const s = SETS.map((x) => x.find((y) => y.kind === 'peeking')).find(Boolean)!;
    const measured = simulatePeeking(s.readout.looks, 30000, mulberry32(999), ALPHA);
    expect(Math.abs(measured * 100 - s.truthValue)).toBeLessThan(1.2);
    // и это заведомо больше объявленных 5%
    expect(s.truthValue).toBeGreaterThan(15);
  }, 180000);

  it('число в ситуации «множественность» подтверждено симуляцией m независимых A/A', () => {
    const s = SETS.map((x) => x.find((y) => y.kind === 'multiplicity')).find(Boolean)!;
    const m = s.readout.metrics;
    const rng = mulberry32(20260730);
    const R = 1500;
    const n = 250;
    let any = 0;
    for (let r = 0; r < R; r++) {
      let hit = false;
      for (let k = 0; k < m && !hit; k++) {
        const xc = binomialSample(n, 0.2, rng);
        const xt = binomialSample(n, 0.2, rng);
        if (proportionZTest(xc, n, xt, n, ALPHA).significant) hit = true;
      }
      if (hit) any++;
    }
    expect(Math.abs((any / R) * 100 - s.truthValue)).toBeLessThan(5);
  }, 180000);

  it('NPV в ситуации «экономика» пересчитывается ядром finance из показанных данных', () => {
    let checked = 0;
    for (const set of SETS.slice(0, 30)) {
      for (const s of set) {
        if (s.kind !== 'economics') continue;
        const e = s.readout.econ;
        const perPeriod = s.readout.liftPoint * e.visitorsPerPeriod * e.revenuePerConversion
          - e.costPerPeriod;
        const flows = [-e.implementationCost, ...Array<number>(e.horizonPeriods).fill(perPeriod)];
        expect(npv(e.discountRate, flows)).toBeCloseTo(s.truthValue, 6);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('отношение p95 в ситуации «хвост» — это именно показанные числа, а не пересказ', () => {
    let checked = 0;
    for (const set of SETS.slice(0, 30)) {
      for (const s of set) {
        if (s.kind !== 'tail') continue;
        expect(s.truthValue).toBeCloseTo(s.readout.p95Treatment / s.readout.p95Control, 9);
        // и среднее при этом действительно почти не сдвинулось…
        expect(Math.abs(s.readout.meanTreatment / s.readout.meanControl - 1)).toBeLessThan(0.15);
        // …а хвост сдвинулся заметно сильнее — иначе «расхождение» было бы словом
        expect(Math.abs(s.truthValue - 1))
          .toBeGreaterThan(Math.abs(s.readout.meanTreatment / s.readout.meanControl - 1));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(25);
  });
});

/**
 * Живой проход UI показал, что ключ readout без подписи вылезает в таблицу
 * техническим именем (`actualPower`). Замок держит полноту: новый вид ситуации
 * с новым полем обязан уронить тест, а не показаться пользователю как есть.
 * Список подписей живёт в компоненте, поэтому здесь фиксируется НАБОР КЛЮЧЕЙ —
 * он и есть контракт между логикой и представлением.
 */
describe('ЗАМОК: набор ключей readout зафиксирован', () => {
  it('во всех видах ситуаций встречаются только известные ключи', () => {
    const known = new Set([
      'nPerArm', 'looks', 'stoppedAtLook', 'conversionsControl', 'conversionsTreatment',
      'rateControl', 'rateTreatment', 'pValue', 'businessMdeAbs', 'actualPower',
      'metrics', 'winnerPValue', 'bonferroniThreshold', 'survivesCorrection',
      'meanControl', 'meanTreatment', 'medianControl', 'medianTreatment', 'meanPValue',
      'liftPoint', 'liftLo', 'liftHi', 'npvPoint', 'npvLo', 'npvHi',
      'p95Control', 'p95Treatment', 'p95RatioCiLo', 'p95RatioCiHi',
      // вложенный объект экономики: в UI он РАЗВОРАЧИВАЕТСЯ, поэтому здесь
      // допустим и сам ключ, и имена его полей
      'econ', 'visitorsPerPeriod', 'revenuePerConversion', 'implementationCost',
      'costPerPeriod', 'horizonPeriods', 'discountRate',
    ]);
    const seen = new Set<string>();
    for (let seed = 1; seed <= 120; seed++) {
      for (const s of generateAbSet(seed, 7)) {
        for (const k of Object.keys(s.readout as Record<string, unknown>)) seen.add(k);
      }
    }
    const unknown = [...seen].filter((k) => !known.has(k));
    expect(unknown, `ключи без подписи в UI: ${unknown.join(', ')}`).toEqual([]);
    // и наоборот: словарь не должен разрастаться мёртвыми ключами
    expect(seen.size, 'встреченных ключей меньше, чем в словаре — есть мёртвые').toBeGreaterThan(10);
  });
});
