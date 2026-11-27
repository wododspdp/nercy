import { describe, expect, it } from 'vitest';
import {
  CAPACITY,
  CONVERSION,
  CURRENCIES,
  hourlyCostFor,
  hourlyCostIn,
  LEAK_SHARE,
  PAYROLL_COVERAGE,
  RECOVERY,
  REFINE_OPTIONS,
  WEEKS_PER_MONTH,
} from '../config/estimates.js';
import { SCALE_QUESTIONS } from '../config/scale.js';
import { buildScale } from './scale-answers.js';
import { SYMPTOM_TO_NODE, type SymptomMapping } from '../config/symptom-to-node.js';
import { SYMPTOMS } from '../config/symptoms.js';
import {
  consistencyOf,
  estimate,
  minimumPayroll,
  moneyBase,
  monthlyProfit,
  monthlyRevenue,
  pickSteps,
  SCALE_QUESTION_COUNT,
  staffFactor,
  zoneTotals,
  type Refinement,
  type ScaleAnswers,
} from './estimate.js';

const USD = CURRENCIES[0]!;
const base: ScaleAnswers = { employees: 4, leads: 100, check: 1000, margin: 0.4, currency: USD };

function scale(over: Partial<ScaleAnswers> = {}): ScaleAnswers {
  return { ...base, ...over };
}

describe('оценка: вилка остаётся вилкой', () => {
  it('низ строго меньше верха на каждой строке и в итоге', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale());
    expect(est.lines.length).toBeGreaterThan(0);
    for (const line of est.lines) {
      expect(line.amount.low).toBeLessThan(line.amount.high);
    }
    expect(est.money.low).toBeLessThan(est.money.high);
    expect(est.moneyRounded.low).toBeLessThan(est.moneyRounded.high);
  });

  it('пустой выбор даёт ноль, а не «минимум шага валюты»', () => {
    const est = estimate([], scale());
    expect(est.money).toEqual({ low: 0, high: 0 });
    expect(est.moneyRounded).toEqual({ low: 0, high: 0 });
  });

  /**
   * Вилка обязана оставаться ПОЛЕЗНОЙ. Разброс 3,6× («$3,3–12k») формально
   * честен, но директору с ним нечего делать: он не может ни оспорить, ни
   * заложить такую цифру.
   *
   * 🔴 ПОРОГИ РАЗВЕДЕНЫ ПО ЗАМЕРУ, А НЕ ОСЛАБЛЕНЫ. Появление честного множителя
   * «превращается в деньги» (0,3–0,45) расширило ОДИНОЧНУЮ строку ручного труда:
   * 3–5 ч/нед (×1,67) × ставка 11–15 (×1,36) × реализуемость (×1,5) = ×3,41 —
   * замер на боевом коде. Убрать это расширение можно только сузив сам
   * коэффициент, то есть соврав о точности, которой нет.
   *
   * Итог при этом остаётся пригодным: каналы усредняют друг друга, и полный
   * набор даёт ×2,58 (замер). Поэтому два разных порога, и оба привязаны к
   * своему замеру: строка ≤ 3,5, ИТОГ полного набора ≤ 2,6.
   */
  it('итоговая вилка не шире 2,6× — иначе оценкой нельзя пользоваться', () => {
    const всё = estimate(SYMPTOMS.map((s) => s.id), scale());
    const итог = всё.money.high / всё.money.low;
    expect(итог, `полный набор дал разброс ${итог.toFixed(2)}×`).toBeLessThanOrEqual(2.6);

    for (const ids of [['chat-leads'], ['manual-report'], ['bus-factor']]) {
      const est = estimate(ids, scale());
      const ratio = est.money.high / est.money.low;
      expect(ratio, `симптомы ${ids.join(',')} дали разброс ${ratio.toFixed(2)}×`).toBeLessThanOrEqual(3.5);
    }
  });

  it('округление итога РАСШИРЯЕТ вилку, а не сужает', () => {
    const est = estimate(['chat-leads'], scale());
    expect(est.moneyRounded.low).toBeLessThanOrEqual(est.money.low);
    expect(est.moneyRounded.high).toBeGreaterThanOrEqual(est.money.high);
  });
});

describe('оценка: числа выводимые', () => {
  it('произведение сомножителей строки leak сходится с её суммой', () => {
    const est = estimate(['chat-leads'], scale());
    const line = est.lines[0]!;
    const mapping = SYMPTOM_TO_NODE.find((m) => m.symptomId === 'chat-leads')!;
    const share = LEAK_SHARE[mapping.severity];
    /**
     * Независимый пересчёт по ФОРМУЛЕ, с коэффициентами из конфига. Раньше здесь
     * стояли числа 0.2/0.35 — и подкрутка конверсии владельцем роняла тест,
     * который к конверсии отношения не имеет. Замок стережёт состав множителей;
     * сами значения проверяют монотонность и ширина вилки.
     */
    const expectedLow = base.leads * share.low * CONVERSION.low * base.check * base.margin;
    const expectedHigh = base.leads * share.high * CONVERSION.high * base.check * base.margin;
    expect(line.amount.low).toBeCloseTo(expectedLow, 6);
    expect(line.amount.high).toBeCloseTo(expectedHigh, 6);
    /**
     * 🔴 И ОТДЕЛЬНО — ЧТО МАРЖА ВООБЩЕ УЧАСТВУЕТ. Без этой строки удаление
     * множителя маржи из формулы пережило бы проверку выше: она собрана из тех
     * же констант и поехала бы вместе с кодом. Основание внешнее — сумма обязана
     * быть строго меньше той же формулы по ВЫРУЧКЕ.
     */
    expect(line.amount.high).toBeLessThan(base.leads * share.high * CONVERSION.high * base.check);
    expect(line.factors.map((f) => f.label)).toContain('прибыль с заказа');
  });

  it('в строке time видно часы, недели и цену часа', () => {
    const est = estimate(['manual-report'], scale());
    const line = est.lines[0]!;
    expect(line.channel).toBe('time');
    expect(line.hours).not.toBeNull();
    const labels = line.factors.map((f) => f.label);
    expect(labels).toContain('часов в неделю');
    expect(labels).toContain('недель в месяце');
    expect(labels).toContain('час работы');
    /**
     * На экране запятая, а не точка: «4.33 недель в месяце» посреди русской
     * строки читается как опечатка ровно там, где страница просит доверия.
     */
    const недели = line.factors.find((f) => f.label === 'недель в месяце')!;
    expect(недели.value).toBe('4,33');
    expect(недели.mul).toEqual({ low: WEEKS_PER_MONTH, high: WEEKS_PER_MONTH });
    // и ни один множитель не печатает знак умножения сам — его рисует разметка
    for (const f of line.factors) expect(f.value, `«${f.value}» несёт лишний ×`).not.toContain('×');
  });

  it('каждая строка несёт минимум два сомножителя — иначе пересчитывать нечего', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale());
    for (const line of est.lines) expect(line.factors.length).toBeGreaterThanOrEqual(2);
  });
});

describe('оценка: монотонность по ответам масштаба', () => {
  it('больше заявок — не меньше денег', () => {
    const few = estimate(['chat-leads'], scale({ leads: 20 }));
    const many = estimate(['chat-leads'], scale({ leads: 400 }));
    expect(many.money.high).toBeGreaterThan(few.money.high);
  });

  it('больше чек — не меньше денег', () => {
    const cheap = estimate(['chat-leads'], scale({ check: 100 }));
    const rich = estimate(['chat-leads'], scale({ check: 5000 }));
    expect(rich.money.high).toBeGreaterThan(cheap.money.high);
  });

  it('больше людей — больше ручного труда, но множитель упирается в потолок', () => {
    const small = estimate(['manual-report'], scale({ employees: 3 }));
    const big = estimate(['manual-report'], scale({ employees: 40 }));
    const huge = estimate(['manual-report'], scale({ employees: 400 }));
    expect(big.hours.high).toBeGreaterThan(small.hours.high);
    expect(huge.hours.high).toBeCloseTo(big.hours.high, 6);
    expect(staffFactor(400)).toBeLessThanOrEqual(2.2);
  });

  it('штат ниже базового не уменьшает часы ниже заданных конфигом', () => {
    expect(staffFactor(1)).toBe(1);
    expect(staffFactor(5)).toBe(1);
  });
});

describe('оценка: дедупликация max-per-node', () => {
  /** два симптома в ОДИН узел — боевой конфиг таких пар не содержит */
  const collide: Record<string, SymptomMapping> = {
    'chat-leads': { symptomId: 'chat-leads', nodeId: 'traffic', channel: 'leak', severity: 3 },
    'slow-first-reply': { symptomId: 'slow-first-reply', nodeId: 'traffic', channel: 'leak', severity: 1 },
  };

  it('в сумму идёт только самый дорогой симптом узла', () => {
    const both = estimate(['chat-leads', 'slow-first-reply'], scale(), {}, (id) => collide[id]);
    const alone = estimate(['chat-leads'], scale(), {}, (id) => collide[id]);
    expect(both.lines).toHaveLength(2);
    expect(both.lines.filter((l) => l.absorbed)).toHaveLength(1);
    expect(both.money.high).toBeCloseTo(alone.money.high, 6);
  });

  it('поглощена именно слабая строка, а не первая попавшаяся', () => {
    const est = estimate(['slow-first-reply', 'chat-leads'], scale(), {}, (id) => collide[id]);
    const absorbed = est.lines.find((l) => l.absorbed);
    expect(absorbed?.symptomId).toBe('slow-first-reply');
  });

  it('разные узлы складываются', () => {
    const one = estimate(['chat-leads'], scale());
    const two = estimate(['chat-leads', 'manual-report'], scale());
    expect(two.money.high).toBeGreaterThan(one.money.high);
    expect(two.lines.every((l) => !l.absorbed)).toBe(true);
  });

  /**
   * 🔴 ГЛАВНЫЙ ИНВАРИАНТ ПРОДУКТА, ПЕРЕПИСАН ПОСЛЕ РЕВЬЮ. Прежняя версия
   * допускала расхождение при сработавшем потолке и проверяла лишь ЗНАК
   * («итог меньше суммы строк») — расхождение ×52 проходило зелёным. Страница
   * обещает «пересчитайте сами», поэтому равенство обязано держаться ВСЕГДА:
   * потолок теперь сжимает сами строки, а не итог.
   */
  it('итог ВСЕГДА равен сумме непоглощённых строк — и с потолком, и без', () => {
    const наборы = [
      { ids: ['chat-leads'], s: scale() },
      { ids: ['manual-report', 'bus-factor'], s: scale() },
      { ids: SYMPTOMS.map((x) => x.id), s: scale() },
      { ids: SYMPTOMS.map((x) => x.id), s: scale({ employees: 1, leads: 12, check: 60 }) },
      { ids: SYMPTOMS.map((x) => x.id), s: scale({ employees: 60, leads: 600, check: 20000 }) },
    ];
    for (const { ids, s } of наборы) {
      const est = estimate(ids, s);
      const строки = est.lines.filter((l) => !l.absorbed);
      const суммаВерх = строки.reduce((acc, l) => acc + l.amount.high, 0);
      const суммаНиз = строки.reduce((acc, l) => acc + l.amount.low, 0);
      const часыВерх = строки.reduce((acc, l) => acc + (l.hours?.high ?? 0), 0);
      expect(est.money.high, `верх при ${ids.length} симптомах`).toBeCloseTo(суммаВерх, 6);
      expect(est.money.low, `низ при ${ids.length} симптомах`).toBeCloseTo(суммаНиз, 6);
      expect(est.hours.high, `часы при ${ids.length} симптомах`).toBeCloseTo(часыВерх, 6);
    }
  });

  it('потолок сжимает строки, а не схлопывает вилку в точку', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale({ employees: 1, leads: 12, check: 60 }));
    expect(est.capped.time || est.capped.money).toBe(true);
    expect(est.money.low).toBeLessThan(est.money.high);
    expect(est.hours.low).toBeLessThan(est.hours.high);
  });

  it('деньги канала time сжимаются вместе с часами — экран не противоречит себе', () => {
    const ids = SYMPTOM_TO_NODE.filter((m) => m.channel === 'time').map((m) => m.symptomId);
    const est = estimate(ids, scale({ employees: 1 }));
    expect(est.capped.time).toBe(true);
    const строки = est.lines.filter((l) => !l.absorbed);
    // деньги за час не поехали: итог/часы = ставка, как и в отдельной строке
    const ставкаИтога = est.money.high / est.hours.high;
    const ставкаСтроки = строки[0]!.amount.high / строки[0]!.hours!.high;
    expect(ставкаИтога).toBeCloseTo(ставкаСтроки, 6);
  });
});

describe('оценка: замки, найденные adversarial-ревью', () => {
  /**
   * Прежний тест сверял значение с той же константой (`String(WEEKS_PER_MONTH)`),
   * поэтому подмена 4.33 → 1 переживала весь набор: деньги канала `time` падали
   * в 4,33 раза, монотонность и ширина вилки этого не замечают. Основание должно
   * быть ВНЕШНИМ: недель в месяце ровно 52/12.
   */
  it('недель в месяце — 52/12, а не произвольное число', () => {
    expect(WEEKS_PER_MONTH).toBeCloseTo(52 / 12, 2);
    const est = estimate(['manual-report'], scale({ employees: 4 }));
    const часы = est.lines[0]!.hours!;
    // 3–5 ч/нед при штате ниже базового → 13..22 ч/мес
    expect(часы.low).toBeGreaterThan(12);
    expect(часы.high).toBeLessThan(23);
  });

  it('число ответов считает только те симптомы, что реально посчитаны', () => {
    expect(estimate(['chat-leads'], scale()).answersUsed).toBe(1 + SCALE_QUESTION_COUNT);
    expect(estimate(['нет-такого', 'chat-leads', 'и-этого-нет'], scale()).answersUsed).toBe(1 + SCALE_QUESTION_COUNT);
    expect(estimate([], scale()).answersUsed).toBe(SCALE_QUESTION_COUNT);
    // на экране называются ОБА числа, поэтому разделение обязано быть честным
    expect(estimate(['нет-такого', 'chat-leads'], scale()).symptomsUsed).toBe(1);
  });

  it('первые шаги: не больше трёх, все разные, по самым дорогим зонам', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale());
    const steps = pickSteps(est);
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.length).toBeLessThanOrEqual(3);
    expect(new Set(steps.map((s) => s.zone)).size).toBe(steps.length);
    // порядок совпадает с порядком зон по деньгам
    const топЗоны = zoneTotals(est).map((z) => z.zone);
    expect(steps.map((s) => s.zone)).toEqual(топЗоны.slice(0, steps.length));
  });

  it('один симптом — один шаг, а не пустой блок и не три одинаковых', () => {
    const steps = pickSteps(estimate(['chat-leads'], scale()));
    expect(steps).toHaveLength(1);
    expect(steps[0]!.zone).toBe('attract');
  });

  it('зоны считаются без поглощённых строк — иначе дубль двоил бы зону', () => {
    // id берутся РЕАЛЬНЫЕ: строка создаётся только если симптом существует,
    // иначе подмена маппинга ничего не проверяет — расчёт просто пропустит вход
    const collide: Record<string, SymptomMapping> = {
      'chat-leads': { symptomId: 'chat-leads', nodeId: 'traffic', channel: 'leak', severity: 3 },
      'lost-followup': { symptomId: 'lost-followup', nodeId: 'traffic', channel: 'leak', severity: 3 },
    };
    const est = estimate(['chat-leads', 'lost-followup'], scale(), {}, (id) => collide[id]);
    const зоны = zoneTotals(est);
    expect(зоны).toHaveLength(1);
    expect(зоны[0]!.amount.high).toBeCloseTo(est.lines.find((l) => !l.absorbed)!.amount.high, 6);
  });

  it('потолок берётся от ВЕРХНЕЙ границы ПРИБЫЛИ, а не от нижней и не от выручки', () => {
    const s = scale({ leads: 600, check: 20000 });
    const est = estimate(SYMPTOMS.map((x) => x.id), s);
    const отПрибыли = est.lines
      .filter((l) => !l.absorbed && l.channel !== 'time')
      .reduce((acc, l) => acc + l.amount.high, 0);
    const profit = monthlyProfit(s);
    expect(отПрибыли).toBeLessThanOrEqual(profit.high * CAPACITY.maxShareOfMargin + 1e-6);
    // если бы предел считался от profit.low, он был бы заметно ниже
    expect(отПрибыли).toBeGreaterThan(profit.low * CAPACITY.maxShareOfMargin * 0.9);
    /**
     * И отдельно — что база именно ПРИБЫЛЬ, а не выручка. Без этой строки
     * возврат `monthlyRevenue` на место `monthlyProfit` пережил бы тест: при
     * марже 0,4 предел от выручки в 2,5 раза выше и первую проверку не рушит.
     */
    expect(отПрибыли).toBeLessThan(monthlyRevenue(s).high * CAPACITY.maxShareOfMargin);
  });
});

describe('оценка: уточнение своими числами', () => {
  /**
   * Смысл уточнения — не «точность ради точности», а принадлежность числа.
   * Пока в формуле типовой коэффициент, это наша оценка чужого бизнеса; как
   * только человек подставил своё — оценка становится его, и вилка сужается.
   */
  it('уточнение СУЖАЕТ вилку — иначе смысла проходить второй раз нет', () => {
    const типовая = estimate(['chat-leads'], scale());
    const своя = estimate(['chat-leads'], scale(), { 'chat-leads': { share: 0.07 } });
    const разбросТиповой = типовая.money.high / типовая.money.low;
    const разбросСвой = своя.money.high / своя.money.low;
    expect(разбросСвой).toBeLessThan(разбросТиповой);
  });

  it('своё число ДЕЙСТВИТЕЛЬНО меняет результат, а не украшает его', () => {
    const мало = estimate(['chat-leads'], scale(), { 'chat-leads': { share: 0.03 } });
    const много = estimate(['chat-leads'], scale(), { 'chat-leads': { share: 0.3 } });
    expect(много.money.high).toBeGreaterThan(мало.money.high * 5);
  });

  it('уточнение работает во всех трёх каналах', () => {
    const пары: Array<[string, Refinement]> = [
      ['chat-leads', { share: 0.25 }],
      ['manual-report', { hoursPerWeek: 12 }],
      ['bus-factor', { timesPerYear: 12 }],
    ];
    for (const [id, ref] of пары) {
      const типовая = estimate([id], scale());
      const своя = estimate([id], scale(), { [id]: ref });
      expect(своя.money.high, `канал симптома ${id} не реагирует на уточнение`).not.toBeCloseTo(
        типовая.money.high,
        2,
      );
      expect(своя.lines[0]!.refined).toBe(true);
    }
  });

  it('точность считает уточнённые строки и показывает разброс', () => {
    const est = estimate(['chat-leads', 'manual-report', 'bus-factor'], scale(), {
      'chat-leads': { share: 0.1 },
    });
    expect(est.precision.refined).toBe(1);
    expect(est.precision.total).toBe(3);
    expect(est.precision.spread).toBeGreaterThan(1);
    expect(est.precision.spread).toBeLessThan(estimate(['chat-leads', 'manual-report', 'bus-factor'], scale()).precision.spread + 0.01);
  });

  it('уточнение всех строк сужает итог заметно сильнее одного', () => {
    const ids = ['chat-leads', 'manual-report', 'bus-factor'];
    const одно = estimate(ids, scale(), { 'chat-leads': { share: 0.1 } });
    const всё = estimate(ids, scale(), {
      'chat-leads': { share: 0.1 },
      'manual-report': { hoursPerWeek: 4 },
      'bus-factor': { timesPerYear: 2 },
    });
    expect(всё.precision.spread).toBeLessThan(одно.precision.spread);
    expect(всё.precision.refined).toBe(3);
  });

  it('уточнённая строка всё равно остаётся вилкой — человек помнит, а не выгружает', () => {
    const est = estimate(['chat-leads'], scale(), { 'chat-leads': { share: 0.12 } });
    expect(est.money.low).toBeLessThan(est.money.high);
    expect(est.money.high / est.money.low).toBeGreaterThan(1.1);
  });

  /**
   * 🔴 ЗАМОК ПО ЖИВОМУ ДЕФЕКТУ. Строки сортировались по ТЕКУЩЕЙ сумме, и после
   * уточнения строка мгновенно уезжала на другое место — человек нажимал «3%»
   * и терял из вида ту самую строку, которую уточнял.
   */
  it('порядок строк не меняется от уточнения', () => {
    const ids = ['chat-leads', 'manual-report', 'bus-factor'];
    const до = estimate(ids, scale()).lines.map((l) => l.symptomId);
    for (const ref of [{ 'chat-leads': { share: 0.03 } }, { 'chat-leads': { share: 0.3 } }]) {
      const после = estimate(ids, scale(), ref).lines.map((l) => l.symptomId);
      expect(после, `порядок поехал при уточнении ${JSON.stringify(ref)}`).toEqual(до);
    }
  });

  it('сумма строк сходится с итогом и при уточнении', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale(), {
      'chat-leads': { share: 0.2 },
      'manual-report': { hoursPerWeek: 8 },
    });
    const сумма = est.lines.filter((l) => !l.absorbed).reduce((a, l) => a + l.amount.high, 0);
    expect(est.money.high).toBeCloseTo(сумма, 6);
  });
});

describe('оценка: перекрытие потерь (двойной счёт)', () => {
  const поток = ['chat-leads', 'slow-first-reply', 'lost-followup'];

  /**
   * 🔴 ЗАМОК ПО ЗАМЕРУ РЕВЬЮ. Три симптома описывают ОДИН поток заявок, и при
   * наивном сложении забирали до 52% всех обращений — при том что выручка в той
   * же модели считается со ВСЕГО потока. Каскад по остатку физически не может
   * превысить сам поток.
   */
  it('потери потока не превышают самой выручки, из которой считаются', () => {
    for (const s of [scale(), scale({ leads: 12, check: 60 }), scale({ leads: 600, check: 20000 })]) {
      const est = estimate(поток, s);
      const потерии = est.lines.filter((l) => !l.absorbed).reduce((acc, l) => acc + l.amount.high, 0);
      expect(потерии).toBeLessThan(monthlyRevenue(s).high);
    }
  });

  /**
   * 🔴 ЗАМОК ПРИВЯЗАН К ПАРАМЕТРУ, А НЕ К ЧИСЛУ «НА ГЛАЗ». Прежний порог 0,85
   * был снят с тогдашних долей потерь; после их снижения он начал краснеть на
   * ИСПРАВНОМ каскаде — величина скидки за двойной счёт пропорциональна самим
   * долям, и фиксированный порог стережёт не правило, а старые коэффициенты.
   *
   * Теперь ожидаемое значение считается по формуле последовательной воронки
   * прямо из `LEAK_SHARE`: вторая строка берётся от остатка после первой,
   * третья — от остатка после двух. Правка коэффициентов замок не рушит,
   * подмена каскада на наивную сумму — рушит.
   */
  it('три симптома про поток складываются каскадом по остатку, а не наивно', () => {
    const s = scale();
    const вместе = estimate(поток, s);
    const порознь = поток.map((id) => ({ id, high: estimate([id], s).lines[0]!.amount.high }));
    // порядок каскада — по убыванию суммы, как в самой модели
    порознь.sort((a, b) => b.high - a.high);

    let остаток = 1;
    let ожидаемо = 0;
    for (const { id, high } of порознь) {
      ожидаемо += high * остаток;
      остаток *= 1 - LEAK_SHARE[SYMPTOM_TO_NODE.find((m) => m.symptomId === id)!.severity].high;
    }
    expect(вместе.money.high).toBeCloseTo(ожидаемо, 6);

    // и отдельно — что каскад вообще что-то снимает, а строки не схлопнулись в одну
    const наивно = порознь.reduce((a, x) => a + x.high, 0);
    expect(вместе.money.high).toBeLessThan(наивно);
    expect(вместе.money.high).toBeGreaterThan(порознь[0]!.high);
  });

  /**
   * Проверяются ПРОПОРЦИИ, а не абсолютные суммы: поверх перекрытия работает
   * потолок ёмкости, который сжимает все строки разом. Отношение «добавка к
   * самому дорогому» от потолка не зависит — на нём и стоит замок.
   */
  it('в группе уменьшаются добавки, а не самый дорогой симптом', () => {
    const s = scale({ leads: 20, check: 5000 });
    const вместе = estimate(поток, s);
    const самый = вместе.lines.find((l) => l.symptomId === 'chat-leads')!;
    const добавка = вместе.lines.find((l) => l.symptomId === 'lost-followup')!;

    const порознь = {
      самый: estimate(['chat-leads'], s).lines[0]!.amount.high,
      добавка: estimate(['lost-followup'], s).lines[0]!.amount.high,
    };
    const отношениеПорознь = порознь.добавка / порознь.самый;
    const отношениеВместе = добавка.amount.high / самый.amount.high;
    expect(отношениеВместе).toBeLessThan(отношениеПорознь * 0.95);
  });

  it('симптомы из РАЗНЫХ групп не перекрываются', () => {
    const вместе = estimate(['chat-leads', 'manual-docs'], scale());
    const порознь =
      estimate(['chat-leads'], scale()).money.high + estimate(['manual-docs'], scale()).money.high;
    expect(вместе.money.high).toBeCloseTo(порознь, 6);
  });

  it('часы трёх симптомов про разбросанные данные тоже не складываются наивно', () => {
    const данные = ['no-single-base', 'no-status', 'manual-report'];
    const вместе = estimate(данные, scale());
    const порознь = данные.reduce((acc, id) => acc + estimate([id], scale()).hours.high, 0);
    expect(вместе.hours.high).toBeLessThan(порознь * 0.85);
  });
});

describe('оценка: потолок здравого смысла', () => {
  const all = SYMPTOMS.map((s) => s.id);

  it('нельзя терять больше времени, чем есть у компании', () => {
    for (const employees of [1, 2, 4, 10, 60]) {
      const est = estimate(all, scale({ employees }));
      const fund = employees * CAPACITY.hoursPerEmployeeMonth;
      expect(
        est.hours.high,
        `при ${employees} сотрудниках вышло ${est.hours.high.toFixed(0)} ч из фонда ${fund} ч`,
      ).toBeLessThanOrEqual(fund * CAPACITY.maxShareOfTime + 1e-6);
    }
  });

  /**
   * 🔴 ПЕРЕПИСАН: выручкой ограничиваются только те каналы, которые от неё и
   * считаются — потерянный поток и рисковые события. Затраты на ручной труд
   * упираются в фонд ВРЕМЕНИ: прежняя версия зажимала их выручкой, и одна
   * строка «3–5 ч/нед × $10–15» давала итог НИЖЕ самой себя.
   */
  it('потери потока и рисков не превышают долю выручки', () => {
    for (const leads of [12, 35, 100, 600]) {
      const est = estimate(all, scale({ leads }));
      const отВыручки = est.lines
        .filter((l) => !l.absorbed && l.channel !== 'time')
        .reduce((acc, l) => acc + l.amount.high, 0);
      const profit = monthlyProfit(scale({ leads })).high;
      expect(отВыручки).toBeLessThanOrEqual(profit * CAPACITY.maxShareOfMargin + 1e-6);
    }
  });

  it('строка ручного труда никогда не больше итога — потолок не бьёт по своему же слагаемому', () => {
    for (const scenario of [
      { employees: 2, leads: 12, check: 60 },
      { employees: 4, leads: 35, check: 1200 },
      { employees: 25, leads: 260, check: 5000 },
    ]) {
      const est = estimate(['manual-report'], scale(scenario));
      const строка = est.lines[0]!;
      expect(est.money.high, `${JSON.stringify(scenario)}`).toBeGreaterThanOrEqual(строка.amount.high - 1e-6);
    }
  });

  /**
   * 🔴 ЗАМОК ПО ЗАМЕРУ: у компании из двух человек с 12 заявками по $60 оценка
   * доходила до 852% её же месячной выручки — ручной труд не был ограничен
   * деньгами вообще. Число такого порядка читается как поломка калькулятора.
   *
   * 🔴 ПЕРЕПИСАН ПО АУДИТУ 24.09. Прежняя редакция гоняла четыре сцены в долларах
   * и делила на max(прибыль, фонд) — величину, которая на согласованных ответах
   * БОЛЬШЕ `moneyBase`, то есть мерила мягче, чем обещает срез. Инвариант при
   * этом держался дискретностью сетки (максимум 0,792 при пороге 0,8): правка
   * ставки ₽ давала 2 010 превышений, `PAYROLL_COVERAGE` 0,5 → 0,35 — 36 115,
   * и замок молчал. Теперь: вся сетка × 3 валюты × три набора симптомов × без
   * уточнений и с максимальными, деление на основу, посчитанную здесь заново.
   */
  describe('итог ≤ доли денег компании (общий срез по moneyBase)', () => {
    const труд = SYMPTOM_TO_NODE.filter((m) => m.channel === 'time').map((m) => m.symptomId);
    const безТруда = SYMPTOM_TO_NODE.filter((m) => m.channel !== 'time').map((m) => m.symptomId);
    const НАБОРЫ = [
      ['все', all],
      ['только труд', труд],
      ['без труда', безТруда],
    ] as const;
    /** максимум каждого канала из вариантов уточнения на экране */
    const МАКС: Record<string, Refinement> = Object.fromEntries(
      SYMPTOM_TO_NODE.map((m) => [
        m.symptomId,
        m.channel === 'leak'
          ? { share: Math.max(...REFINE_OPTIONS.leak) }
          : m.channel === 'time'
            ? { hoursPerWeek: Math.max(...REFINE_OPTIONS.time) }
            : { timesPerYear: Math.max(...REFINE_OPTIONS.riskPerYear) },
      ]),
    );
    const УТОЧНЕНИЯ = [
      ['без уточнений', {}],
      ['максимум уточнений', МАКС],
    ] as const;

    /** основа считается ЗДЕСЬ, независимо от `moneyBase`: иначе замок делит на то, что проверяет */
    function основа(s: ScaleAnswers): number {
      const прибыль = monthlyProfit(s).high;
      const фонд = minimumPayroll(s);
      return прибыль >= PAYROLL_COVERAGE * фонд ? прибыль : Math.max(прибыль, фонд);
    }

    function сетка(): Array<{ code: string; s: ScaleAnswers; tag: string }> {
      const ids = (q: string): string[] => SCALE_QUESTIONS.find((x) => x.id === q)!.presets.map((p) => p.id);
      const out: Array<{ code: string; s: ScaleAnswers; tag: string }> = [];
      for (const cur of CURRENCIES)
        for (const employees of ids('employees'))
          for (const leads of ids('leads'))
            for (const check of ids('check'))
              for (const margin of ids('margin')) {
                const choice = { employees, leads, check, margin };
                out.push({ code: cur.code, s: buildScale(choice, cur.code), tag: `${cur.code} ${JSON.stringify(choice)}` });
              }
      return out;
    }
    const СЕТКА = сетка();

    it('сетка полная: 625 раскладов × 3 валюты', () => {
      expect(СЕТКА).toHaveLength(625 * 3);
    });

    it('на всей сетке итог не выше порога от основы — во всех валютах, наборах и уточнениях', () => {
      for (const { s, tag } of СЕТКА) {
        // основа среза в коде совпадает с основой, посчитанной здесь независимо
        expect(moneyBase(s), tag).toBeCloseTo(основа(s), 6);
        for (const [набор, ids] of НАБОРЫ)
          for (const [утч, ref] of УТОЧНЕНИЯ) {
            const est = estimate(ids, s, ref);
            const доля = est.money.high / основа(s);
            expect(доля, `${tag} ${набор} ${утч}: ${(доля * 100).toFixed(1)}% денег компании`).toBeLessThanOrEqual(
              CAPACITY.maxTotalShareOfMargin + 1e-9,
            );
          }
      }
    });

    /**
     * АВАРИЙНЫЙ ТОРМОЗ, А НЕ ФОРМУЛА ОТВЕТА. На пресетах срез не связывает: итог
     * строго ниже порога. Если правка конфига (ставка часа, `PAYROLL_COVERAGE`,
     * коэффициенты) подводит пресеты к порогу, срез начнёт молча резать типовые
     * ответы — и это решение обязано быть осознанным, поэтому здесь красное.
     */
    it('на пресетах общий срез не связывает — он аварийный', () => {
      let связал = 0;
      const примеры: string[] = [];
      for (const { s, tag } of СЕТКА)
        for (const [набор, ids] of НАБОРЫ)
          for (const [утч, ref] of УТОЧНЕНИЯ) {
            const доля = estimate(ids, s, ref).money.high / основа(s);
            if (доля >= CAPACITY.maxTotalShareOfMargin - 1e-6) {
              связал++;
              if (примеры.length < 3) примеры.push(`${tag} ${набор} ${утч}`);
            }
          }
      expect(связал, `срез связал на пресетах ${связал} раз: ${примеры.join('; ')}`).toBe(0);
    });

    /**
     * СЦЕНА ВНЕ СЕТКИ, ГДЕ СРЕЗ СВЯЗЫВАЕТ ИМЕННО. Без среза здесь 80,25% денег
     * компании (замер аудита): 8 человек, 100 заявок, чек ₾2 987, маржа 0,15,
     * все симптомы и максимум уточнений. Вторая сцена — без уточнений вовсе.
     */
    const ВНЕ_СЕТКИ = [
      {
        tag: '₾ 8 чел / 100 заявок / ₾2 987 / 0,15 / максимум уточнений',
        s: { employees: 8, leads: 100, check: 2987, margin: 0.15, currency: CURRENCIES.find((c) => c.code === 'GEL')! },
        ref: МАКС,
      },
      {
        tag: '₽ 2 чел / 5 заявок / ₽450k / 0,15 / без уточнений',
        s: { employees: 2, leads: 5, check: 450000, margin: 0.15, currency: CURRENCIES.find((c) => c.code === 'RUB')! },
        ref: {},
      },
    ];

    it('вне сетки срез связывает: итог ровно на пороге, множитель виден в КАЖДОЙ строке, флаг поднят', () => {
      for (const { tag, s, ref } of ВНЕ_СЕТКИ) {
        const est = estimate(all, s, ref);
        expect(est.money.high / основа(s), tag).toBeCloseTo(CAPACITY.maxTotalShareOfMargin, 9);
        expect(est.capped.money, tag).toBe(true);
        // срез общий: он есть и в строках труда, куда предел по потоку не заходит
        for (const line of est.lines.filter((l) => !l.absorbed)) {
          expect(
            line.factors.some((f) => f.label === 'предел вашей прибыли'),
            `${tag}: «${line.title}» без видимого среза`,
          ).toBe(true);
        }
      }
    });

    it('вне сетки срез не трогает часы — только деньги', () => {
      for (const { tag, s, ref } of ВНЕ_СЕТКИ) {
        const толькоТруд = estimate(труд, s, ref);
        const всё = estimate(all, s, ref);
        expect(всё.hours.high, `${tag}: верх часов просел`).toBeCloseTo(толькоТруд.hours.high, 9);
        expect(всё.hours.low, `${tag}: низ часов просел`).toBeCloseTo(толькоТруд.hours.low, 9);
      }
    });

    /**
     * ПОДПИСЬ ПО РЕЖИМУ. На текущем конфиге на расходящихся ответах срез не
     * достижим (итог там ≤ ~0,4 фонда), поэтому режим проверяется под правкой
     * конфига: порог опускается, и срез обязан назвать себя верно.
     */
    it('подпись среза: «предел вашей прибыли» на согласованных, «предел размера компании» на расходящихся', () => {
      const cap = CAPACITY as { maxTotalShareOfMargin: number };
      const было = cap.maxTotalShareOfMargin;
      try {
        cap.maxTotalShareOfMargin = 0.005;
        const согласованные = scale({ employees: 4, leads: 100, check: 1000, margin: 0.4 });
        const расходящиеся = scale({ employees: 60, leads: 12, check: 60, margin: 0.1 });
        expect(consistencyOf(согласованные).ok).toBe(true);
        expect(consistencyOf(расходящиеся).ok).toBe(false);
        for (const [s, label, чужая] of [
          [согласованные, 'предел вашей прибыли', 'предел размера компании'],
          [расходящиеся, 'предел размера компании', 'предел вашей прибыли'],
        ] as const) {
          const est = estimate(all, s);
          expect(est.money.high / основа(s)).toBeCloseTo(0.005, 9);
          const строкаТруда = est.lines.find((l) => l.channel === 'time' && !l.absorbed)!;
          expect(строкаТруда.factors.map((f) => f.label)).toContain(label);
          expect(строкаТруда.factors.map((f) => f.label)).not.toContain(чужая);
          // только труд: предел по потоку тут не при делах, флаг поднимает сам общий срез
          const труда = estimate(труд, s);
          expect(труда.money.high / основа(s)).toBeCloseTo(0.005, 9);
          expect(труда.capped.money, 'срез связал, а флаг молчит').toBe(true);
        }
      } finally {
        cap.maxTotalShareOfMargin = было;
      }
    });
  });

  /**
   * 🔴 ЗАМОК ПО ЗАМЕРУ РЕВЬЮ — «ЧАСЫ ПАДАЛИ ОТ ЛИШНЕЙ ГАЛОЧКИ».
   *
   * Прежний общий потолок сжимал одним множителем и деньги, и часы. На живом
   * экране это давало абсурд: у компании 2 человека / 12 заявок / чек $60 семь
   * симптомов про ручной труд показывали «5–9 часов», а те же семь ПЛЮС ещё
   * семь про поток и риски — «4–9 часов». Отметил больше боли, получил меньше
   * работы. Один такой кадр обесценивает весь экран.
   *
   * Инвариант: добавление симптомов ДРУГИХ каналов не может уменьшить часы —
   * количество ручной работы не зависит от выручки и от рисков.
   */
  it('часы не уменьшаются от симптомов, к ручному труду не относящихся', () => {
    const труд = SYMPTOM_TO_NODE.filter((m) => m.channel === 'time').map((m) => m.symptomId);
    const прочее = SYMPTOM_TO_NODE.filter((m) => m.channel !== 'time').map((m) => m.symptomId);
    for (const s of [
      scale({ employees: 2, leads: 12, check: 60 }),
      scale({ employees: 4, leads: 35, check: 1200 }),
      scale({ employees: 25, leads: 260, check: 5000 }),
    ]) {
      const толькоТруд = estimate(труд, s);
      const всё = estimate([...труд, ...прочее], s);
      expect(всё.hours.high, `${JSON.stringify(s)}: верх часов просел`).toBeGreaterThanOrEqual(
        толькоТруд.hours.high - 1e-9,
      );
      expect(всё.hours.low, `${JSON.stringify(s)}: низ часов просел`).toBeGreaterThanOrEqual(
        толькоТруд.hours.low - 1e-9,
      );
    }
  });

  /**
   * Основание ВНЕШНЕЕ — ставка часа и доля реализуемости из конфига. Деньги за
   * час ручной работы обязаны равняться `ставка × реализуемость`, иначе часы и
   * деньги на экране описывают разное количество работы.
   *
   * Сцена БЕЗ потолков (пределы по прибыли трогают только деньги, и отношение
   * поехало бы законно) — поэтому берётся один time-симптом на просторном
   * масштабе, где ни один потолок не связывает.
   */
  it('деньги за час равны ставке × доля реализуемости, а не просто ставке', () => {
    for (const s of [scale({ employees: 4, leads: 35, check: 5000 }), scale({ employees: 25, leads: 260, check: 5000 })]) {
      const est = estimate(['manual-report'], s);
      expect(est.capped).toEqual({ time: false, money: false });
      const заЧас = est.money.high / est.hours.high;
      const ставка = hourlyCostFor(s.employees).high * s.currency.perBase;
      expect(заЧас, 'деньги за час уехали от конфига').toBeCloseTo(ставка * RECOVERY.high, 6);
      // и отдельно: без множителя реализуемости было бы РОВНО ставкой
      expect(заЧас).toBeLessThan(ставка);
    }
  });

  it('потолок сообщается флагом, а не срабатывает молча', () => {
    const tiny = estimate(all, scale({ employees: 1, leads: 12, check: 60 }));
    expect(tiny.capped.time || tiny.capped.money).toBe(true);
  });

  it('на обычном наборе потолок не трогает оценку', () => {
    const est = estimate(['chat-leads', 'manual-report'], scale());
    expect(est.capped).toEqual({ time: false, money: false });
  });

  it('срезается только верх — низ остаётся нетронутым, если он ниже потолка', () => {
    const est = estimate(all, scale({ employees: 1 }));
    expect(est.money.low).toBeGreaterThan(0);
    expect(est.hours.low).toBeGreaterThan(0);
    expect(est.hours.low).toBeLessThanOrEqual(est.hours.high);
  });
});

describe('оценка: часы и зоны', () => {
  it('часы копятся только с канала time', () => {
    const risky = estimate(['bus-factor'], scale());
    expect(risky.hours).toEqual({ low: 0, high: 0 });
    const manual = estimate(['manual-report'], scale());
    expect(manual.hours.high).toBeGreaterThan(0);
  });

  it('зоны отсортированы по убыванию верхней границы', () => {
    const est = estimate(SYMPTOMS.map((s) => s.id), scale());
    const zones = zoneTotals(est);
    expect(zones.length).toBeGreaterThan(1);
    for (let i = 1; i < zones.length; i++) {
      expect(zones[i - 1]!.amount.high).toBeGreaterThanOrEqual(zones[i]!.amount.high);
    }
  });

  it('рисковое событие считается от месячной выручки', () => {
    const rev = monthlyRevenue(scale());
    expect(rev.low).toBeCloseTo(base.leads * CONVERSION.low * base.check, 6);
    expect(rev.high).toBeCloseTo(base.leads * CONVERSION.high * base.check, 6);
  });
});

describe('оценка: валюта', () => {
  /**
   * 🔴 ИНВАРИАНТ РАЗДЕЛЁН ПО ПРИРОДЕ ВЕЛИЧИНЫ (2026-08-17, замечание владельца).
   *
   * Прежде здесь стояло «ответ не зависит от валюты: пересчёт по курсу даёт то
   * же самое» — и это было верно ровно потому, что ставка часа переводилась
   * курсом. Курс переводит ДЕНЬГИ, но не уровень оплаты труда: страница
   * объявляла компании из 6–15 человек минимальный фонд ₾5 443 на человека в
   * месяц ($12/час × 168 × 2,7), и читатель, знающий свой рынок, отбрасывал
   * весь столбик.
   *
   * Что осталось верным и проверяется: потери ПОТОКА (заявки × доля × конверсия
   * × прибыль с заказа) от рынка труда не зависят и обязаны пересчитываться
   * курсом ровно. Что сознательно НЕ выполняется: строки ручного труда — они
   * привязаны к своему рынку, и «тот же бизнес» в Тбилиси и Нью-Йорке платит за
   * час разное.
   */
  it('потери потока пересчитываются курсом ровно — они не про рынок труда', () => {
    for (const code of ['GEL', 'RUB']) {
      const cur = CURRENCIES.find((c) => c.code === code)!;
      const вUsd = estimate(['chat-leads'], scale());
      const вВалюте = estimate(['chat-leads'], scale({ currency: cur, check: base.check * cur.perBase }));
      expect(вВалюте.money.high / cur.perBase, `${code}: верх`).toBeCloseTo(вUsd.money.high, 4);
      expect(вВалюте.money.low / cur.perBase, `${code}: низ`).toBeCloseTo(вUsd.money.low, 4);
    }
  });

  it('ручной труд считается по СВОЕЙ ставке рынка, а не по курсу базовой', () => {
    const gel = CURRENCIES.find((c) => c.code === 'GEL')!;
    const inUsd = estimate(['manual-report'], scale());
    const inGel = estimate(['manual-report'], scale({ currency: gel }));
    // часы — та же работа: рынок меняет цену часа, а не их количество
    expect(inGel.hours.high).toBeCloseTo(inUsd.hours.high, 6);
    // а деньги за неё — по грузинской ставке, и это НЕ курс от долларовой
    const поКурсу = inUsd.money.high * gel.perBase;
    expect(inGel.money.high).not.toBeCloseTo(поКурсу, 2);
    expect(inGel.money.high / inGel.hours.high).toBeCloseTo(
      hourlyCostIn(base.employees, gel).high * RECOVERY.high,
      6,
    );
  });

  /**
   * Ставки рынка обязаны оставаться ступенчатыми по штату — тем же порядком,
   * что базовые. Иначе «выделенный специалист» окажется дешевле универсала.
   */
  it('у каждой валюты со своей таблицей ступени растут со штатом', () => {
    for (const cur of CURRENCIES) {
      if (!cur.hourly) continue;
      const ставки = [2, 10, 25, 60].map((e) => hourlyCostIn(e, cur));
      for (let i = 1; i < ставки.length; i++) {
        expect(ставки[i]!.low, `${cur.code}: ступень ${i} не выше предыдущей`).toBeGreaterThan(ставки[i - 1]!.low);
        expect(ставки[i]!.high).toBeGreaterThan(ставки[i - 1]!.high);
        expect(ставки[i]!.high).toBeGreaterThan(ставки[i]!.low);
      }
    }
  });

  /**
   * Валюта БЕЗ своей таблицы обязана продолжать работать по курсу: так себя
   * ведёт любая новая валюта до того, как владелец пропишет ей ставки.
   */
  it('валюта без своей таблицы считается по курсу базовой ставки', () => {
    const выдуманная = { code: 'XXX', symbol: '¤', perBase: 4, step: 500 };
    expect(hourlyCostIn(10, выдуманная).low).toBeCloseTo(hourlyCostFor(10).low * 4, 9);
    expect(hourlyCostIn(10, выдуманная).high).toBeCloseTo(hourlyCostFor(10).high * 4, 9);
  });

  /**
   * 🔴 ГАРД СОГЛАСОВАННОСТИ СУДИТ ПО ТОЙ ЖЕ СТАВКЕ, что печатается в строках.
   * Иначе страница отказывается считать по одной цифре, а показывает другую.
   */
  it('минимальный фонд оплаты считается по ставке рынка показа', () => {
    const gel = CURRENCIES.find((c) => c.code === 'GEL')!;
    const s = scale({ currency: gel, employees: 10 });
    expect(minimumPayroll(s)).toBeCloseTo(10 * CAPACITY.hoursPerEmployeeMonth * hourlyCostIn(10, gel).low, 6);
    // и это заметно меньше прежнего «курсом»: прежняя формула давала ₾54 432
    expect(minimumPayroll(s)).toBeLessThan(10 * CAPACITY.hoursPerEmployeeMonth * hourlyCostFor(10).low * gel.perBase);
  });

  it('мельче шага валюты — отдельное состояние, одинаковое во всех валютах', () => {
    for (const code of ['USD', 'GEL', 'RUB']) {
      const cur = CURRENCIES.find((c) => c.code === code)!;
      const est = estimate(['rework'], {
        employees: 2,
        leads: 12,
        check: 60 * cur.perBase,
        margin: 0.4,
        currency: cur,
      });
      expect(est.belowStep, `${code}: копейки обязаны читаться как «меньше шага»`).toBe(true);
    }
  });
});
