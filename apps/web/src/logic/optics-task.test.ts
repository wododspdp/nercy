/**
 * Ф45 — тесты механики «Цена одной оптики».
 *
 * Главное здесь не «функция вернула объект», а замер анти-чита: механика
 * бессмысленна, если её проходит стратегия, не понимающая предмета. Проверка
 * идёт на СОТНЯХ сидов, а не на одном удобном: одиночный инстанс скрывает
 * везение (в Ф31 стратегия «называть только CSL» давала 71% и упала до 0%
 * только на наборе с гарантированным составом).
 */
import { describe, it, expect } from 'vitest';
import {
  generateOpticsSet, gradeOpticsSet, describeSetComposition, costOfAnswerPct,
  ENOUGH_TOLERANCE_PCT, PASS_THRESHOLD, answerOfOptic,
  type OpticsAnswer, type OpticsSituation, type Optic,
} from './optics-task.js';
// ядро импортируется НАПРЯМУЮ: замок на физику обязан ломаться от сдвига ядра,
// а не проверять механику её же собственными глазами
import { bufferThreeWays, capacityByQueueing, capacityByMoney, variabilityThreeWays } from '@ops/analytic';

const SEEDS = 200;

/** Прогон стратегии по многим наборам: доля сданных и средний балл. */
function runStrategy(
  strategy: (s: OpticsSituation) => OpticsAnswer,
  seeds = SEEDS,
): { passRate: number; meanScore: number } {
  let passed = 0;
  let sum = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const set = generateOpticsSet(seed, 8);
    const v = gradeOpticsSet(set, set.map(strategy));
    if (v.passed) passed++;
    sum += v.score;
  }
  return { passRate: passed / seeds, meanScore: sum / seeds };
}

/**
 * Эталонный игрок: называет минимально достаточную дисциплину и даёт ЕЁ ответ.
 * После BLOCKER-2 это не одно и то же, что «дать оптимум»: если хватает
 * простого правила, эталонный ответ — число простого правила.
 */
const perfect = (s: OpticsSituation): OpticsAnswer =>
  ({ optic: s.minimalOptic, value: answerOfOptic(s, s.minimalOptic) ?? NaN });

describe('генерация: состав набора гарантирован, а не случаен', () => {
  it('в наборе есть и «хватает простого», и «простое разоряет» — на всех сидах', () => {
    let notGuaranteed = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const c = describeSetComposition(generateOpticsSet(seed, 8));
      if (!c.guaranteed) notGuaranteed++;
    }
    // допускаем редкие вырожденные наборы, но они обязаны быть именно редкими,
    // иначе гарантия состава — фикция
    expect(notGuaranteed / SEEDS).toBeLessThan(0.05);
  });

  it('оба рода ситуаций присутствуют', () => {
    const c = describeSetComposition(generateOpticsSet(7, 8));
    expect(c.kinds.buffer).toBeGreaterThan(0);
    expect(c.kinds.variability).toBeGreaterThan(0);
  });

  it('детерминизм по seed: один seed — тот же набор', () => {
    const a = generateOpticsSet(42, 8);
    const b = generateOpticsSet(42, 8);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const c = generateOpticsSet(43, 8);
    expect(JSON.stringify(c)).not.toBe(JSON.stringify(a));
  });

  /**
   * ЗАМОК против чита, который поймал замер: при жёстком плане состава
   * последовательность верных дисциплин была одна и та же на всех сидах
   * (queueing, spc, money, money, queueing, spc), её можно выучить и сдавать
   * набор, ничего не считая. Стратегия «число верно, дисциплина по циклу»
   * сдавала тогда 50% наборов.
   */
  it('ЗАМОК: последовательность верных дисциплин НЕ одинакова на разных сидах', () => {
    const patterns = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      patterns.add(generateOpticsSet(seed, 8).map((s) => s.minimalOptic).join(','));
    }
    // если бы порядок был фиксирован, здесь была бы ровно одна строка
    expect(patterns.size).toBeGreaterThan(10);
  });

  it('ЗАМОК: доля «хватает простого» тоже плавает, а не постоянна', () => {
    const counts = new Set<number>();
    for (let seed = 1; seed <= 60; seed++) {
      counts.add(describeSetComposition(generateOpticsSet(seed, 8)).simpleEnough);
    }
    expect(counts.size).toBeGreaterThan(1);
  });

  it('достаточность простой оптики — РЕЗУЛЬТАТ замера, а не ярлык', () => {
    for (let seed = 1; seed <= 40; seed++) {
      for (const s of generateOpticsSet(seed, 8)) {
        expect(s.simpleIsEnough).toBe(s.costOfSimplePct <= ENOUGH_TOLERANCE_PCT);
        expect(s.minimalOptic).toBe(s.simpleIsEnough
          ? (s.kind === 'buffer' ? 'queueing' : 'spc')
          : 'money');
      }
    }
  });
});

describe('АНТИ-ЧИТ: стратегии без понимания предмета проваливаются', () => {
  it('эталонный игрок сдаёт всегда — иначе набор нерешаем в принципе', () => {
    const r = runStrategy(perfect);
    expect(r.passRate).toBe(1);
    expect(r.meanScore).toBe(1);
  });

  it('«всегда считай деньги»: число верное, но набор НЕ сдан', () => {
    const r = runStrategy((s) => ({ optic: 'money', value: s.optimum }));
    // числа все верны — и всё равно провал: избыточная дисциплина тоже ошибка
    expect(r.passRate).toBeLessThan(0.5);
    expect(r.meanScore).toBeLessThan(PASS_THRESHOLD);
  });

  it('«всегда простое правило»: разоряется там, где его не хватает', () => {
    const r = runStrategy((s) => ({
      optic: s.kind === 'buffer' ? 'queueing' : 'spc',
      value: s.simpleAnswer,
    }));
    expect(r.passRate).toBeLessThan(0.5);
    expect(r.meanScore).toBeLessThan(PASS_THRESHOLD);
  });

  it('«знаю оптику, но не считаю»: объявляет верно, число берёт от простой оптики', () => {
    const r = runStrategy((s) => ({ optic: s.minimalOptic, value: s.simpleAnswer }));
    // на «хватает простого» это совпадает с оптимумом, на остальных — нет
    expect(r.passRate).toBeLessThan(1);
    expect(r.meanScore).toBeLessThan(1);
  });

  it('«считаю, но не понимаю какой дисциплиной»: число верное, оптика наугад', () => {
    let seedCounter = 0;
    const optics: Optic[] = ['queueing', 'spc', 'money', 'inventory'];
    const r = runStrategy((s) => ({ optic: optics[(seedCounter++) % optics.length]!, value: s.optimum }));
    expect(r.meanScore).toBeLessThan(PASS_THRESHOLD);
  });

  it('пустой ответ не проходит', () => {
    const r = runStrategy(() => ({ optic: 'money', value: NaN }));
    expect(r.passRate).toBe(0);
  });
});

describe('вердикт различает ДВЕ разные ошибки', () => {
  const set = generateOpticsSet(11, 8);
  // именно БУФЕРНАЯ: к вариабельности «расчёт очередей» неприменим вовсе,
  // и тест проверял бы неприменимость, а не расхождение половин
  const needMoney = set.find((s) => !s.simpleIsEnough && s.kind === 'buffer')!;
  const simpleOk = set.find((s) => s.simpleIsEnough)!;

  it('«не та дисциплина» и «не то число» — разные поля, а не один флаг', () => {
    // объявил простое правило и дал ЕГО ответ: число для этой дисциплины верное,
    // но дисциплина здесь недостаточна — половины расходятся
    const v = gradeOpticsSet([needMoney], [{ optic: 'queueing', value: needMoney.simpleAnswer }]);
    const p = v.perSituation[0]!;
    expect(p.valueCorrect).toBe(true);
    expect(p.opticCorrect).toBe(false);
    expect(p.correct).toBe(false);
    expect(p.reason).toContain('НЕ работает');
  });

  /**
   * Ревью Ф45 (BLOCKER-2): раньше число ВСЕГДА сверялось с денежным оптимумом,
   * поэтому честный игрок, назвавший достаточную простую дисциплину и давший ЕЁ
   * число, получал «не то число» и не сдавал, а обходчик с оптимумом сдавал.
   * Полная инверсия стимулов — этот тест её и стережёт.
   */
  it('ЗАМОК: ответ ПРОСТОЙ дисциплины засчитывается там, где её достаточно', () => {
    const v = gradeOpticsSet([simpleOk], [{ optic: simpleOk.minimalOptic, value: simpleOk.simpleAnswer }]);
    expect(v.perSituation[0]!.valueCorrect).toBe(true);
    expect(v.perSituation[0]!.correct).toBe(true);
  });

  it('избыточная дисциплина названа именно избыточной, а не «неверной»', () => {
    const v = gradeOpticsSet([simpleOk], [{ optic: 'money', value: simpleOk.optimum }]);
    expect(v.perSituation[0]!.reason).toContain('избыточна');
  });

  it('обе половины верны → correct, и причина объясняет ПОЧЕМУ', () => {
    const v = gradeOpticsSet([needMoney], [{ optic: 'money', value: needMoney.optimum }]);
    expect(v.perSituation[0]!.correct).toBe(true);
    expect(v.perSituation[0]!.reason).toContain('разорило');
  });
});

/**
 * ЗАМОК НА ФИЗИКУ. Мутационный пруф вскрыл, что все остальные тесты этого файла
 * поломку ядра НЕ ловят: генератор проверяет род ситуации замером и подстраивает
 * цены, поэтому при сломанном ядре он просто найдёт другие — механика остаётся
 * согласованной сама с собой, будучи оторванной от физики.
 *
 * Поэтому здесь ситуация задана ЖЁСТКО, а числа прибиты по замеру Ф44
 * (`docs/plans/phase44-crossdisc.md`, вывод пробника Ф45). Любой сдвиг ядра
 * ломает этот тест — в отличие от всех прочих.
 */
describe('ЗАМОК: механика привязана к ядру, а не только к себе', () => {
  const SYS = { lambda: 0.9, mu: 1, c: 1, lossTarget: 0.01, serviceTarget: 0.95, maxK: 80 };
  const EXPENSIVE = {
    revenuePerUnit: 10, costPerBufferSlot: 0.4, lostPenalty: 6,
    costOfDelayPerUnitTime: 1.5, costPerServer: 2,
  };

  it('прибитые ответы трёх оптик на эталонной ситуации', () => {
    expect(capacityByQueueing(SYS)).toBe(23);
    expect(capacityByMoney(SYS, EXPENSIVE)).toBe(3);
    const v = bufferThreeWays(SYS, EXPENSIVE);
    expect(v.byInventory.K).toBe(4);
    expect(v.costOfQueueingLens!).toBeGreaterThan(1000);
    expect(v.byQueueing!.profit).toBeLessThan(0);
  });

  /**
   * Ревью Ф45 (HIGH-1): замок держал только буфер. Две мутации в ядре
   * вариабельности проходили при 20/20 зелёных — снятие множителя λ в цене
   * ожидания (ломает «платят ВСЕ заявки») и обнуление слагаемого ложной
   * остановки (ломает воронку Деминга). Половина физики механики держалась ни
   * на чём. Числа прибиты по замеру Ф44 (`docs/plans/phase44-variability.md`).
   */
  it('прибитые числа ядра ВАРИАБЕЛЬНОСТИ: рост очереди, апостериор, порог', () => {
    const process = {
      lambda: 10, meanServiceTime: 0.08, servers: 1,
      cvArrivalBase: 1, cvArrivalNow: 1, cvServiceBase: 1, cvServiceNow: 1.5,
    };
    const prices = {
      costOfDelayPerUnitTime: 100, stopCost: 500, horizon: 50,
      fixProbability: 0.9, specialCauseRate: 0.02, arl0: 91.5,
    };
    const v = variabilityThreeWays(process, prices);
    // множитель Кингмана 1.0 → 1.625 при cv 1.0→1.5 (SCV 1→2.25)
    expect(v.impact.wqRatio).toBeCloseTo(1.625, 3);
    // P(причина|сигнал) = s/(s + 1/ARL0) = 0.02/(0.02 + 1/91.5)
    expect(v.pRealCause).toBeCloseTo(0.02 / (0.02 + 1 / 91.5), 6);
    /*
     * Цена выросшего ожидания = цена × λ × горизонт × Δ Wq: платят ВСЕ заявки.
     * Изолировать λ сравнением двух систем НЕЛЬЗЯ — при фиксированной загрузке
     * произведение λ·Wq постоянно по закону Литтла, и первая версия этого теста
     * ждала отношения 2, получая 1. Поэтому число ПРИБИТО: 100 × 10 × 50 × 0.2.
     * Снятие любого сомножителя его меняет.
     */
    expect(v.impact.deltaWq).toBeCloseTo(0.2, 9);
    expect(v.excessCost).toBeCloseTo(10_000, 6);
    // цена ложной остановки — из воронки Деминга (удвоение дисперсии)
    expect(v.falseStopCost).toBeCloseTo(8_000, 6);
    expect(v.stopCostThreshold).toBeCloseTo(2992.932862, 5);
    /*
     * Ожидаемая стоимость ОСТАНОВКИ прибита отдельно: замок по одному лишь
     * порогу мутацию «обнулить слагаемое ложной остановки в expectedCostOfAction»
     * не ловил — порог считается другой функцией. Число = 500 + 0.6466·0.1·10000
     * + 0.3534·8000.
     */
    expect(v.byMoney.expectedCost).toBeCloseTo(3973.498233, 5);
    expect(v.bySpc.action).toBe('stop');
    // ложная остановка входит в решение: без неё порог был бы выше
    expect(v.stopCostThreshold).toBeLessThan(v.pRealCause * prices.fixProbability * v.excessCost);
  });

  it('прибитые каналы: слоты и ожидание рушат инженерную оптику ПОРОЗНЬ', () => {
    const slotsOnly = bufferThreeWays(SYS, { ...EXPENSIVE, costOfDelayPerUnitTime: 0 });
    const waitOnly = bufferThreeWays(SYS, { ...EXPENSIVE, costPerBufferSlot: 0 });
    expect(slotsOnly.costOfQueueingLens!).toBeGreaterThan(100);
    expect(slotsOnly.byMoney.K).toBe(5);
    expect(waitOnly.costOfQueueingLens!).toBeGreaterThan(100);
    expect(waitOnly.byMoney.K).toBe(4);
  });
});

describe('цена ответа считается ядром, а не приписывается', () => {
  it('оптимальный ответ стоит 0, а заведомо плохой — заметно дороже', () => {
    const s = generateOpticsSet(5, 8).find((x) => x.kind === 'buffer' && !x.simpleIsEnough)!;
    expect(costOfAnswerPct(s, s.optimum)).toBeCloseTo(0, 6);
    expect(costOfAnswerPct(s, s.simpleAnswer)).toBeGreaterThan(ENOUGH_TOLERANCE_PCT);
  });

  it('цена ответа растёт по мере удаления от оптимума — монотонно вправо', () => {
    const s = generateOpticsSet(9, 8).find((x) => x.kind === 'buffer' && !x.simpleIsEnough)!;
    const near = costOfAnswerPct(s, s.optimum + 2);
    const far = costOfAnswerPct(s, s.optimum + 20);
    expect(far).toBeGreaterThan(near);
  });

  it('ответ «поставь максимум» НЕ получает оценку оптимального', () => {
    // первая редакция брала прибыль из вердикта с урезанным диапазоном, и это
    // был максимум при ёмкости ≤ K, а не прибыль ПРИ K — ответ «90 мест»
    // оценивался бы как оптимальный
    const s = generateOpticsSet(3, 8).find((x) => x.kind === 'buffer' && !x.simpleIsEnough)!;
    expect(costOfAnswerPct(s, 90)).toBeGreaterThan(ENOUGH_TOLERANCE_PCT);
  });
});
