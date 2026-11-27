/**
 * ЗАМКИ НА ГЛАВНОЕ ОБЕЩАНИЕ СТРАНИЦЫ: «каждая строка раскладывается на
 * множители — можно пересчитать самому».
 *
 * 🔴 ЗАВЕДЕНО ПОСЛЕ ДВУХ НЕЗАВИСИМЫХ РЕВЬЮ, КОТОРЫЕ ПОЙМАЛИ ОБРАТНОЕ. Замеры на
 * боевом коде до правки:
 *   • «35 заявок × 13–20% × 22–30% × $1,2k» перемножается в $1 201–2 520, а
 *     справа стояло «$858–1,8k»;
 *   • «3–5 ч/нед × 4,33 × $10–$15» = $130–325, справа «$4–10» — расхождение 34×;
 *   • две строки с ПОБУКВЕННО одинаковыми множителями показывали $286–714 и
 *     $157–393.
 * Причина одна: сумма масштабировалась перекрытием и потолками, а подписи —
 * никогда. Скептик проверяет первую строку за двадцать секунд; поймав такое
 * расхождение, он не читает страницу дальше и прав.
 *
 * Проверка идёт ПО ВСЕЙ СЕТКЕ ПРЕСЕТОВ (все комбинации ответов масштаба) и по
 * всем подмножествам симптомов, где перекрытия и потолки реально срабатывают —
 * выборочная проверка одного расклада именно эти случаи и пропускала.
 */
import { describe, expect, it } from 'vitest';
import { CAPACITY, CURRENCIES, HOURLY_COST_BY_STAFF, PAYROLL_COVERAGE, RECOVERY, type Range } from '../config/estimates.js';
import { SCALE_QUESTIONS } from '../config/scale.js';
import { SYMPTOM_TO_NODE } from '../config/symptom-to-node.js';
import { consistencyOf, estimate, minimumPayroll, monthlyProfit, type ScaleAnswers } from './estimate.js';

const USD = CURRENCIES[0]!;
const presets = (id: string): number[] => SCALE_QUESTIONS.find((q) => q.id === id)!.presets.map((p) => p.value);
const ALL = SYMPTOM_TO_NODE.map((m) => m.symptomId);
const ПОТОК = SYMPTOM_TO_NODE.filter((m) => m.channel === 'leak').map((m) => m.symptomId);
const ТРУД = SYMPTOM_TO_NODE.filter((m) => m.channel === 'time').map((m) => m.symptomId);
const ТИПОВЫЕ = ['chat-leads', 'lost-followup', 'no-status', 'manual-report', 'bus-factor'];

/** Полная сетка ответов масштаба: все комбинации всех пресетов. */
function сетка(): ScaleAnswers[] {
  const out: ScaleAnswers[] = [];
  for (const employees of presets('employees'))
    for (const leads of presets('leads'))
      for (const check of presets('check'))
        for (const margin of presets('margin')) out.push({ employees, leads, check, margin, currency: USD });
  return out;
}

const произведение = (mults: readonly Range[]): Range =>
  mults.reduce((a, m) => ({ low: a.low * m.low, high: a.high * m.high }), { low: 1, high: 1 });

const близко = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

describe('число выводимое: строка равна произведению своих множителей', () => {
  it('на всей сетке пресетов и на всех наборах симптомов', () => {
    const наборы = [ALL, ТИПОВЫЕ, ПОТОК, ТРУД, ['chat-leads'], ['manual-report'], ['bus-factor']];
    let проверено = 0;
    for (const s of сетка()) {
      for (const набор of наборы) {
        const est = estimate(набор, s);
        for (const line of est.lines) {
          const Π = произведение(line.factors.map((f) => f.mul));
          expect(
            близко(Π.low, line.amount.low),
            `${line.symptomId} @ ${JSON.stringify(s)}: низ ${line.amount.low} ≠ Π ${Π.low}`,
          ).toBe(true);
          expect(
            близко(Π.high, line.amount.high),
            `${line.symptomId} @ ${JSON.stringify(s)}: верх ${line.amount.high} ≠ Π ${Π.high}`,
          ).toBe(true);
          проверено += 1;
        }
      }
    }
    // страховка от «прогон ничего не проверил»: сетка обязана быть непустой
    expect(проверено).toBeGreaterThan(10000);
  });

  /**
   * Часы — произведение ТОЛЬКО множителей, помеченных `hourly`. Ставка часа и
   * доля реализуемости переводят работу в деньги, но количества работы не
   * меняют; перекрытие и предел рабочего времени — меняют.
   */
  it('часы равны произведению своих множителей, а не всех подряд', () => {
    for (const s of сетка()) {
      const est = estimate(ALL, s);
      for (const line of est.lines) {
        if (line.channel !== 'time') {
          expect(line.hours, `${line.symptomId}: часы у не-трудового канала`).toBeNull();
          continue;
        }
        const Π = произведение(line.factors.filter((f) => f.hourly === true).map((f) => f.mul));
        expect(близко(Π.high, line.hours!.high), `${line.symptomId}: часы ≠ Π часовых множителей`).toBe(true);
        expect(близко(Π.low, line.hours!.low)).toBe(true);
      }
    }
  });

  /**
   * 🔴 ЗАМОК НА САМ СПОСОБ ПРАВКИ. Если кто-то снова изменит сумму строки
   * напрямую (`line.amount = scaleRange(...)`), проверки выше покраснеют — но
   * только если множитель ВООБЩЕ был добавлен. Здесь проверяется обратное:
   * что перекрытие и потолки действительно ПОЯВЛЯЮТСЯ на экране подписью.
   */
  it('перекрытие и потолок видны подписью, а не только числом', () => {
    const перекрытие = estimate(ПОТОК, { employees: 4, leads: 100, check: 1000, margin: 0.4, currency: USD });
    const подписи = перекрытие.lines.flatMap((l) => l.factors.map((f) => f.label));
    expect(подписи.some((l) => l.includes('остаток потока')), 'каскад перекрытия невидим на экране').toBe(true);

    // сцена, где потолок гарантированно связывает: людей много, денег мало
    const упёрлось = estimate(ALL, { employees: 60, leads: 100, check: 300, margin: 0.6, currency: USD });
    expect(упёрлось.capped.time || упёрлось.capped.money).toBe(true);
    const подписи2 = упёрлось.lines.flatMap((l) => l.factors.map((f) => f.label));
    expect(подписи2.some((l) => l.startsWith('предел')), 'потолок срезал сумму молча').toBe(true);
  });

  /** Доля реализуемости обязана стоять В СТРОКЕ: это ответ на «часы = зарплата». */
  it('в строке ручного труда виден множитель «превращается в деньги»', () => {
    const est = estimate(['manual-report'], { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD });
    const f = est.lines[0]!.factors.find((x) => x.label === 'превращается в деньги');
    expect(f, 'коэффициент реализуемости спрятан — возражение «это же зарплата» остаётся без ответа').toBeDefined();
    expect(f!.mul).toEqual(RECOVERY);
    expect(f!.hourly).not.toBe(true);
  });
});

describe('потолок остаётся аварийным срезом, а не формулой ответа', () => {
  /**
   * 🔴 ЗАМЕР РЕВЬЮ ДО ПРАВКИ: при любых двух и более симптомах потолок связывал
   * в 125 раскладах из 125, а в 46 из них итог равнялся РОВНО доле выручки.
   * Страница отвечала не «столько теряет ваш процесс», а «доля × ваш оборот»:
   * вторая галочка почти удваивала число, следующие двенадцать добавляли 15%.
   *
   * Порог — из СОБСТВЕННОГО замера после правки: на согласованных раскладах
   * типовой набор не упирается в потолок НИ РАЗУ (k = 1,00 даже в минимуме).
   * Оставлен запас в 10%, чтобы замок ловил возврат к старому поведению, а не
   * шум от правки одного коэффициента.
   */
  it('на типовом наборе и согласованных ответах потолок почти не связывает', () => {
    const согласованные = сетка().filter((s) => consistencyOf(s).ok);
    expect(согласованные.length, 'гард согласованности отсёк вообще всё').toBeGreaterThan(100);
    const связал = согласованные.filter((s) => {
      const e = estimate(ТИПОВЫЕ, s);
      return e.capped.money || e.capped.time;
    });
    const доля = связал.length / согласованные.length;
    expect(доля, `потолок связал в ${(доля * 100).toFixed(0)}% раскладов — он стал формулой ответа`).toBeLessThanOrEqual(0.1);
  });

  /**
   * 🔴 «ЗАЧЕМ ТОГДА ЧЕТЫРНАДЦАТЬ ПУНКТОВ». До правки на крупной компании первая
   * галочка давала $8,9–19k, вторая $16–33k (упор в потолок), а следующие
   * двенадцать добавляли 15%. Ответ обязан зависеть от того, что человек
   * отметил, — иначе чек-лист декоративен.
   */
  it('итог растёт с числом отмеченных пунктов, а не упирается со второй галочки', () => {
    const s: ScaleAnswers = { employees: 25, leads: 260, check: 1200, margin: 0.4, currency: USD };
    const суммы = [1, 2, 3, 5, 7, 10, ALL.length].map((n) => estimate(ALL.slice(0, n), s).money.high);
    for (let i = 1; i < суммы.length; i++) {
      expect(суммы[i]!, `набор из ${i} не должен уменьшать итог`).toBeGreaterThanOrEqual(суммы[i - 1]! - 1e-9);
    }
    const хвост = суммы[суммы.length - 1]! / суммы[1]!;
    expect(хвост, `от 2 галочек до всех итог вырос лишь в ${хвост.toFixed(2)}× — пункты ни на что не влияют`).toBeGreaterThan(1.5);
  });

  /**
   * 🔴 ЗАМОК ЗАВЕДЁН ПО ВЫЖИВШЕЙ МУТАЦИИ. Снятие потолка по прибыли для строк
   * потока и рисков (`kMoney`) переживало весь набор: общий потолок `kTotal`
   * подхватывал большинство раскладов, и разницы не было видно. Нужна сцена,
   * где связывает ИМЕННО `kMoney` — много потерь потока при скромном ручном
   * труде, то есть штат маленький, а поток большой.
   */
  it('потолок по прибыли режет поток и риски отдельно от общего потолка', () => {
    const s: ScaleAnswers = { employees: 2, leads: 600, check: 1200, margin: 0.4, currency: USD };
    const est = estimate([...ПОТОК, ...SYMPTOM_TO_NODE.filter((m) => m.channel === 'risk').map((m) => m.symptomId)], s);
    expect(est.capped.money, 'сцена подобрана неверно: потолок по прибыли не связывает').toBe(true);
    const поток = est.lines
      .filter((l) => !l.absorbed && l.channel !== 'time')
      .reduce((a, l) => a + l.amount.high, 0);
    expect(поток).toBeLessThanOrEqual(monthlyProfit(s).high * CAPACITY.maxShareOfMargin + 1e-6);
    // и предел обязан быть виден подписью в самой строке
    expect(est.lines.some((l) => l.factors.some((f) => f.label.startsWith('предел')))).toBe(true);
  });

  /** Потолок часов остаётся: больше рабочего времени, чем есть, потерять нельзя. */
  it('часы никогда не превышают доли фонда рабочего времени', () => {
    for (const s of сетка()) {
      const est = estimate(ALL, s);
      const фонд = s.employees * CAPACITY.hoursPerEmployeeMonth * CAPACITY.maxShareOfTime;
      expect(est.hours.high, `${JSON.stringify(s)}: часов больше фонда`).toBeLessThanOrEqual(фонд + 1e-6);
    }
  });
});

describe('ставка часа зависит от размера компании', () => {
  /**
   * 🔴 ЗАМОК ЗАВЕДЁН ПО ВЫЖИВШЕЙ МУТАЦИИ: сплющивание ступеней в одну ставку
   * не поймал никто. Ревью поймало обратное на живом экране — компании из
   * 16–40 человек показывалась ставка исполнителя маленькой фирмы, и читатель
   * отвечал «у меня людей дешевле нет». Ставка видна прямо в строке, поэтому
   * одна неверная цифра обесценивает весь столбик.
   */
  it('ступени строго растут и различимы на экране', () => {
    for (let i = 1; i < HOURLY_COST_BY_STAFF.length; i++) {
      const пред = HOURLY_COST_BY_STAFF[i - 1]!.rate;
      const тек = HOURLY_COST_BY_STAFF[i]!.rate;
      expect(тек.low, `ступень ${i}: низ не вырос`).toBeGreaterThan(пред.low);
      expect(тек.high, `ступень ${i}: верх не вырос`).toBeGreaterThan(пред.high);
      expect(тек.low).toBeLessThan(тек.high);
    }
    // и это доходит до строки расчёта, а не остаётся в конфиге
    const s = (employees: number): ScaleAnswers => ({ employees, leads: 35, check: 1200, margin: 0.4, currency: USD });
    const малый = estimate(['manual-report'], s(3)).lines[0]!.factors.find((f) => f.label === 'час работы')!;
    const крупный = estimate(['manual-report'], s(25)).lines[0]!.factors.find((f) => f.label === 'час работы')!;
    expect(крупный.mul.high, 'на экране одна и та же ставка для 3 и для 25 человек').toBeGreaterThan(малый.mul.high);
    expect(крупный.value).not.toBe(малый.value);
  });
});

describe('гард согласованности ответов', () => {
  /**
   * Расклад «10 человек / 100 заявок / чек $300» выбирается тремя нажатиями и
   * выглядит правдоподобно, но по модели даёт фонд оплаты труда втрое выше
   * выручки. Показывать на нём число нельзя ни при каких коэффициентах.
   */
  it('ловит расклад, где прибыль не покрывает даже фонда оплаты труда', () => {
    const плохой: ScaleAnswers = { employees: 10, leads: 100, check: 300, margin: 0.22, currency: USD };
    const c = consistencyOf(плохой);
    expect(c.ok).toBe(false);
    expect(c.profitHigh).toBeLessThan(c.payroll * PAYROLL_COVERAGE);
    expect(c.payroll).toBeCloseTo(minimumPayroll(плохой), 6);
  });

  it('нормальный расклад проходит', () => {
    for (const s of [
      { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD },
      { employees: 25, leads: 260, check: 1200, margin: 0.4, currency: USD },
    ] as ScaleAnswers[]) {
      expect(consistencyOf(s).ok, `${JSON.stringify(s)} отвергнут напрасно`).toBe(true);
    }
  });

  /**
   * Гард обязан быть привязан к ПАРАМЕТРУ, а не к порогу «на глаз»: проверяем,
   * что решение меняется ровно на границе `PAYROLL_COVERAGE`, а не в стороне.
   */
  it('решение меняется именно на границе PAYROLL_COVERAGE', () => {
    const s: ScaleAnswers = { employees: 4, leads: 100, check: 1000, margin: 0.4, currency: USD };
    const payroll = minimumPayroll(s);
    const нужнаяПрибыль = PAYROLL_COVERAGE * payroll;
    const текущая = monthlyProfit(s).high;
    expect(consistencyOf(s).ok).toBe(текущая >= нужнаяПрибыль);
    // чуть ниже границы — отвергается, чуть выше — принимается
    const k = нужнаяПрибыль / текущая;
    expect(consistencyOf({ ...s, margin: s.margin * k * 0.99 }).ok).toBe(false);
    expect(consistencyOf({ ...s, margin: s.margin * k * 1.01 }).ok).toBe(true);
  });

  /** Гард не должен отсекать больше половины сетки — иначе он не гард, а фильтр. */
  it('не отсекает большинство осмысленных раскладов', () => {
    const g = сетка();
    const ok = g.filter((s) => consistencyOf(s).ok);
    expect(ok.length / g.length, 'гард отсекает слишком много — порог задран').toBeGreaterThan(0.4);
  });
});

describe('вероятность остаётся вероятностью', () => {
  /**
   * 🔴 ЗАМЕР РЕВЬЮ: выбор «каждый месяц» давал `around(1)` и на экран выходила
   * «вероятность в месяц 82–118%». Обрезка стояла ДО размытия вилки.
   */
  it('уточнение «каждый месяц» не даёт вероятности больше 100%', () => {
    const s: ScaleAnswers = { employees: 4, leads: 100, check: 1000, margin: 0.4, currency: USD };
    for (const timesPerYear of [1, 3, 6, 12, 24]) {
      const est = estimate(['bus-factor'], s, { 'bus-factor': { timesPerYear } });
      const f = est.lines[0]!.factors.find((x) => x.label === 'вероятность в месяц')!;
      expect(f.mul.high, `${timesPerYear} раз в год дало ${(f.mul.high * 100).toFixed(0)}%`).toBeLessThanOrEqual(1);
      expect(f.mul.low).toBeGreaterThan(0);
      /**
       * И на ЭКРАНЕ тоже: проверка `mul` ловит модель, но подпись собирается
       * отдельным форматированием — ревью поймало «82–118%» именно глазами.
       * Сотня допустима, всё что выше — нет.
       */
      for (const n of f.value.match(/\d+/g) ?? []) {
        expect(Number(n), `на экране осталось «${f.value}»`).toBeLessThanOrEqual(100);
      }
    }
  });
});

describe('ручной труд зависит от потока заказов там, где работа на каждый заказ', () => {
  /**
   * 🔴 ЗАМЕР РЕВЬЮ: «счета и договоры набиваем руками» показывал одинаковые
   * 33–56 часов при 12 заявках в месяц и при 600.
   */
  it('документы по заказу растут с потоком, недельная сводка — нет', () => {
    const s = (leads: number): ScaleAnswers => ({ employees: 4, leads, check: 1200, margin: 0.4, currency: USD });
    const мало = estimate(['manual-docs'], s(12)).hours.high;
    const много = estimate(['manual-docs'], s(600)).hours.high;
    expect(много, 'работа на каждый заказ не заметила роста потока в 50 раз').toBeGreaterThan(мало * 1.5);

    const сводкаМало = estimate(['manual-report'], s(12)).hours.high;
    const сводкаМного = estimate(['manual-report'], s(600)).hours.high;
    expect(сводкаМного, 'недельная сводка не обязана расти с потоком').toBeCloseTo(сводкаМало, 6);
  });
});
