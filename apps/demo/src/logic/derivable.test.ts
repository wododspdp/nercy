/**
 * LOCKS ON THE PAGE'S MAIN PROMISE: "every line breaks down into factors —
 * you can recompute it yourself".
 *
 * 🔴 The opposite was once true. Measurements on production code before the fix:
 *   • "35 leads × 13–20% × 22–30% × $1.2k" multiplies to $1,201–2,520, while
 *     the right side showed "$858–1.8k";
 *   • "3–5 h/week × 4.33 × $10–$15" = $130–325, the right side showed "$4–10" —
 *     a 34× discrepancy;
 *   • two lines with LITERALLY identical factors showed $286–714 and $157–393.
 * One cause: the sum was scaled by overlap and caps, the labels never were.
 * A sceptic checks the first line in twenty seconds; having caught such a
 * discrepancy they stop reading the page, and rightly so.
 *
 * The check runs over THE WHOLE PRESET GRID (all combinations of scale answers)
 * and over all symptom subsets where overlaps and caps actually trigger — a
 * spot check of one configuration missed exactly those cases.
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

/** Full grid of scale answers: all combinations of all presets. */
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
    // guard against "the run checked nothing": the grid must be non-empty
    expect(проверено).toBeGreaterThan(10000);
  });

  /**
   * Hours are the product of ONLY the factors marked `hourly`. The hourly rate
   * and the realisable share convert work into money but do not change the
   * amount of work; the overlap and the working-time limit do.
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
   * 🔴 LOCK ON THE WAY OF EDITING ITSELF. If someone changes a line's sum
   * directly again (`line.amount = scaleRange(...)`), the checks above turn red —
   * but only if the factor was added AT ALL. Here we check the opposite: that
   * the overlap and the caps really APPEAR on screen as a label.
   */
  it('перекрытие и потолок видны подписью, а не только числом', () => {
    const перекрытие = estimate(ПОТОК, { employees: 4, leads: 100, check: 1000, margin: 0.4, currency: USD });
    const подписи = перекрытие.lines.flatMap((l) => l.factors.map((f) => f.label));
    expect(подписи.some((l) => l.includes('остаток потока')), 'каскад перекрытия невидим на экране').toBe(true);

    // a scene where the cap is guaranteed to bind: many people, little money
    const упёрлось = estimate(ALL, { employees: 60, leads: 100, check: 300, margin: 0.6, currency: USD });
    expect(упёрлось.capped.time || упёрлось.capped.money).toBe(true);
    const подписи2 = упёрлось.lines.flatMap((l) => l.factors.map((f) => f.label));
    expect(подписи2.some((l) => l.startsWith('предел')), 'потолок срезал сумму молча').toBe(true);
  });

  /** The realisable share must be IN THE LINE: it answers "hours = payroll". */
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
   * 🔴 MEASUREMENT BEFORE THE FIX: with any two or more symptoms the cap bound in
   * 125 of 125 configurations, and in 46 of them the total was EXACTLY the
   * revenue share. The page answered not "this is what your process loses" but
   * "share × your turnover": the second tick nearly doubled the number, the next
   * twelve added 15%.
   *
   * The threshold comes from OUR OWN measurement after the fix: on consistent
   * configurations the typical set NEVER hits the cap (k = 1.00 even at the
   * minimum). A 10% margin is left so the lock catches a return to the old
   * behaviour, not noise from tuning one coefficient.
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
   * 🔴 "THEN WHY FOURTEEN ITEMS". Before the fix, for a large company the first
   * tick gave $8.9–19k, the second $16–33k (hitting the cap), and the next
   * twelve added 15%. The answer must depend on what the user ticked — otherwise
   * the checklist is decorative.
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
   * 🔴 LOCK ADDED AFTER A SURVIVING MUTATION. Removing the profit cap for flow
   * and risk lines (`kMoney`) survived the whole suite: the overall cap `kTotal`
   * picked up most configurations and no difference was visible. We need a scene
   * where `kMoney` SPECIFICALLY binds — large flow losses with modest manual
   * work, i.e. a small headcount and a large flow.
   */
  it('потолок по прибыли режет поток и риски отдельно от общего потолка', () => {
    const s: ScaleAnswers = { employees: 2, leads: 600, check: 1200, margin: 0.4, currency: USD };
    const est = estimate([...ПОТОК, ...SYMPTOM_TO_NODE.filter((m) => m.channel === 'risk').map((m) => m.symptomId)], s);
    expect(est.capped.money, 'сцена подобрана неверно: потолок по прибыли не связывает').toBe(true);
    const поток = est.lines
      .filter((l) => !l.absorbed && l.channel !== 'time')
      .reduce((a, l) => a + l.amount.high, 0);
    expect(поток).toBeLessThanOrEqual(monthlyProfit(s).high * CAPACITY.maxShareOfMargin + 1e-6);
    // and the limit must be visible as a label in the line itself
    expect(est.lines.some((l) => l.factors.some((f) => f.label.startsWith('предел')))).toBe(true);
  });

  /** The hours cap stays: you cannot lose more working time than there is. */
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
   * 🔴 LOCK ADDED AFTER A SURVIVING MUTATION: collapsing the tiers into a single
   * rate was caught by nothing. The opposite was caught on a live screen — a
   * company of 16–40 people was shown a small firm's worker rate, and the reader
   * replied "I have no cheaper people". The rate is visible right in the line,
   * so one wrong figure devalues the whole column.
   */
  it('ступени строго растут и различимы на экране', () => {
    for (let i = 1; i < HOURLY_COST_BY_STAFF.length; i++) {
      const пред = HOURLY_COST_BY_STAFF[i - 1]!.rate;
      const тек = HOURLY_COST_BY_STAFF[i]!.rate;
      expect(тек.low, `ступень ${i}: низ не вырос`).toBeGreaterThan(пред.low);
      expect(тек.high, `ступень ${i}: верх не вырос`).toBeGreaterThan(пред.high);
      expect(тек.low).toBeLessThan(тек.high);
    }
    // and it reaches the estimate line instead of staying in the config
    const s = (employees: number): ScaleAnswers => ({ employees, leads: 35, check: 1200, margin: 0.4, currency: USD });
    const малый = estimate(['manual-report'], s(3)).lines[0]!.factors.find((f) => f.label === 'час работы')!;
    const крупный = estimate(['manual-report'], s(25)).lines[0]!.factors.find((f) => f.label === 'час работы')!;
    expect(крупный.mul.high, 'на экране одна и та же ставка для 3 и для 25 человек').toBeGreaterThan(малый.mul.high);
    expect(крупный.value).not.toBe(малый.value);
  });
});

describe('гард согласованности ответов', () => {
  /**
   * The configuration "10 people / 100 leads / $300 check" is picked with three
   * taps and looks plausible, but per the model it gives a payroll three times
   * the revenue. No number may be shown for it under any coefficients.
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
   * The guard must be tied to the PARAMETER, not to an eyeballed threshold: we
   * check that the decision flips exactly at the `PAYROLL_COVERAGE` boundary,
   * not somewhere nearby.
   */
  it('решение меняется именно на границе PAYROLL_COVERAGE', () => {
    const s: ScaleAnswers = { employees: 4, leads: 100, check: 1000, margin: 0.4, currency: USD };
    const payroll = minimumPayroll(s);
    const нужнаяПрибыль = PAYROLL_COVERAGE * payroll;
    const текущая = monthlyProfit(s).high;
    expect(consistencyOf(s).ok).toBe(текущая >= нужнаяПрибыль);
    // just below the boundary — rejected, just above — accepted
    const k = нужнаяПрибыль / текущая;
    expect(consistencyOf({ ...s, margin: s.margin * k * 0.99 }).ok).toBe(false);
    expect(consistencyOf({ ...s, margin: s.margin * k * 1.01 }).ok).toBe(true);
  });

  /** The guard must not cut off more than half of the grid — otherwise it is a filter, not a guard. */
  it('не отсекает большинство осмысленных раскладов', () => {
    const g = сетка();
    const ok = g.filter((s) => consistencyOf(s).ok);
    expect(ok.length / g.length, 'гард отсекает слишком много — порог задран').toBeGreaterThan(0.4);
  });
});

describe('вероятность остаётся вероятностью', () => {
  /**
   * 🔴 MEASURED: choosing "every month" gave `around(1)` and the screen showed
   * "probability per month 82–118%". Clamping happened BEFORE the range was widened.
   */
  it('уточнение «каждый месяц» не даёт вероятности больше 100%', () => {
    const s: ScaleAnswers = { employees: 4, leads: 100, check: 1000, margin: 0.4, currency: USD };
    for (const timesPerYear of [1, 3, 6, 12, 24]) {
      const est = estimate(['bus-factor'], s, { 'bus-factor': { timesPerYear } });
      const f = est.lines[0]!.factors.find((x) => x.label === 'вероятность в месяц')!;
      expect(f.mul.high, `${timesPerYear} раз в год дало ${(f.mul.high * 100).toFixed(0)}%`).toBeLessThanOrEqual(1);
      expect(f.mul.low).toBeGreaterThan(0);
      /**
       * And ON SCREEN too: the `mul` check catches the model, but the label is built
       * by separate formatting — "82–118%" was caught by eye. One hundred is
       * allowed, anything above is not.
       */
      for (const n of f.value.match(/\d+/g) ?? []) {
        expect(Number(n), `на экране осталось «${f.value}»`).toBeLessThanOrEqual(100);
      }
    }
  });
});

describe('ручной труд зависит от потока заказов там, где работа на каждый заказ', () => {
  /**
   * 🔴 MEASURED: "we type invoices and contracts by hand" showed the same 33–56
   * hours at 12 leads a month and at 600.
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
