/**
 * REGRESSION TESTS: A DISCREPANCY IN THE ANSWERS DOES NOT HIDE THE DIAGNOSIS.
 *
 * 🔴 ADDED AFTER THE FEEDBACK "a diagnostic that refuses is scary and
 * frustrating; I would leave without finishing". With contradictory answers
 * the result screen showed ONLY "The answers do not agree with each other" —
 * no number, no map. Measured on the whole preset grid: 310 combinations of
 * 625, and 99 of 125 for "more than 40 people". Every second person hit the
 * wall.
 *
 * 🔴 THE FIRST VERSION OF THESE TESTS WAS BLIND. Of 8 mutations, 7 survived:
 * the "fix" button led to a restart, the number was empty, the amounts in the
 * block were swapped, the block was hidden with `hidden`, the hint was always
 * in dollars, the button panel had `display:none`. The tests checked for a
 * class in the markup. Now they check the CONTENT, three currencies and the
 * button handler.
 *
 * 🔴 A LATER UX PASS: the block sounded like a verdict and took 568 px; for a
 * solo operator "$22 of gross profit" read as mockery; the hint on the scale
 * screen hid under the bottom panel; and the verdict could contain "$0–…".
 * Tests for each are below.
 */
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { COPY } from '../config/copy.js';
import { SCALE_QUESTIONS } from '../config/scale.js';
import { SYMPTOM_TO_NODE } from '../config/symptom-to-node.js';
import { SYMPTOMS } from '../config/symptoms.js';
import { buildContactMessage } from '../logic/contact.js';
import { consistencyOf, estimate, type ScaleAnswers } from '../logic/estimate.js';
import { formatMoney, formatMoneyRange } from '../logic/format.js';
import { buildScale, currencyByCode, gapCulprit, gapCulpritText, showsGap, type PresetChoice } from '../logic/scale-answers.js';
import { GapFinding, ResultScreen } from './ResultScreen.js';
import { noteKind, revealOffset, ScaleScreen } from './ScaleScreen.js';

const THREE = ['chat-leads', 'owner-decides-all', 'manual-report'];
const ALL = SYMPTOMS.map((s) => s.id);
const CODES = ['USD', 'GEL', 'RUB'] as const;

function choices(): PresetChoice[] {
  const ids = (q: string): string[] => SCALE_QUESTIONS.find((x) => x.id === q)!.presets.map((p) => p.id);
  const out: PresetChoice[] = [];
  for (const employees of ids('employees'))
    for (const leads of ids('leads'))
      for (const check of ids('check'))
        for (const margin of ids('margin')) out.push({ employees, leads, check, margin });
  return out;
}
const GRID = choices();

function result(scale: ScaleAnswers, symptomIds: readonly string[] = THREE): string {
  return renderToStaticMarkup(
    createElement(ResultScreen, {
      symptomIds,
      scale,
      onRestart: () => {},
      onBackToScale: () => {},
      refinements: {},
      onRefinements: () => {},
    }),
  );
}

function scaleScreen(choice: PresetChoice, code: string, notePlacement: 'top' | 'bottom' | null): string {
  const scale = buildScale(choice, code);
  return renderToStaticMarkup(
    createElement(ScaleScreen, {
      choice,
      currency: currencyByCode(code),
      gap: showsGap(scale),
      culprit: gapCulpritText(scale),
      notePlacement,
      onChoose: () => {},
      onCurrency: () => {},
      onBack: () => {},
      onNext: () => {},
    }),
  );
}

/** HTML entities back to text: the markup has `&quot;` and `&#x27;` instead of quotes */
const text = (html: string): string =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

/** content of the element with the class — first match */
function inner(html: string, cls: string, tag = '[a-z0-9]+'): string | null {
  const m = new RegExp(`<(${tag})\\b[^>]*class="${cls}"[^>]*>([\\s\\S]*?)</\\1>`).exec(html);
  return m ? m[2]! : null;
}

/** nothing is hidden by attribute or style — otherwise "in the markup" ≠ "visible" */
const hiddenSomewhere = (html: string): boolean => /\shidden(=|\s|>)|display:\s*none|visibility:\s*hidden/.test(html);

const BAD = GRID.filter((c) => !consistencyOf(buildScale(c, 'USD')).ok);
const SOLO_ID = SCALE_QUESTIONS.find((q) => q.id === 'employees')!.presets[0]!.id;

/** the verdict amount built HERE, independently of `verdictMoney` */
function expectedHero(symptomIds: readonly string[], scale: ScaleAnswers): string {
  const est = estimate(symptomIds, scale);
  if (est.belowStep) return COPY.result.belowStep(formatMoney(est.currency.step, est.currency));
  if (est.moneyRounded.low === 0 && est.moneyRounded.high > 0) return `до ${formatMoney(est.moneyRounded.high, est.currency)}`;
  return formatMoneyRange(est.moneyRounded, est.currency);
}

describe('расхождение в ответах — находка, а не стена', () => {
  it('сетка действительно содержит расходящиеся расклады — иначе замок ничего не стережёт', () => {
    expect(BAD.length).toBeGreaterThan(100);
  });

  it('на КАЖДОМ раскладе сетки экран показывает число и карту', () => {
    for (const c of GRID) {
      const scale = buildScale(c, 'USD');
      const html = result(scale);
      const expected = expectedHero(THREE, scale);
      expect(text(inner(html, 'amount', 'span') ?? ''), `${JSON.stringify(c)}: нет числа`).toBe(expected);
      expect(expected, `${JSON.stringify(c)}: число пустое`).toMatch(/\d/);
      expect(html, `${JSON.stringify(c)}: нет карты`).toMatch(/class="hx-body"/);
      expect(hiddenSomewhere(html), `${JSON.stringify(c)}: что-то спрятано`).toBe(false);
    }
  });

  it('блок расхождения стоит ровно там, где ответы не сходятся, — в трёх валютах, с верными суммами по местам', () => {
    for (const code of CODES) {
      for (const c of GRID) {
        const scale = buildScale(c, code);
        const cons = consistencyOf(scale);
        const html = result(scale);
        const gap = inner(html, 'gap', 'section');
        const ждём = !cons.ok && c.employees !== SOLO_ID;
        expect(gap !== null, `${code} ${JSON.stringify(c)}: ok=${cons.ok}`).toBe(ждём);
        if (!ждём) continue;
        const t = text(gap!);
        expect(t).toContain(
          COPY.result.gapBody(formatMoney(cons.profitHigh, scale.currency), formatMoney(cons.payroll, scale.currency), scale.employees),
        );
        expect(t).toContain(COPY.result.gapHint(gapCulpritText(scale)));
        // a place to check is always named: a question or, if no single change fixes it, "the scale answers"
        expect(t).toContain(`проверьте ${gapCulpritText(scale) ?? 'ответы о масштабе'}.`);
        expect(t).toContain(COPY.result.gapBack);
        expect(html.indexOf('class="amount"'), 'блок обязан идти ПОСЛЕ числа').toBeLessThan(html.indexOf('class="gap"'));
      }
    }
  });

  /**
   * 🔴 NO BLOCK FOR A SOLO OPERATOR. For "1–2 people" the "team" is the person
   * themselves and the "payroll" is our price of their hour; "leads bring $22
   * while the team costs $3.4k" read as mockery. The test checks that diverging
   * solo combinations EXIST on the grid (otherwise it guards nothing) and that
   * the gap appears neither on the result screen, nor on the scale screen, nor
   * in the message to the team.
   */
  it('одиночке разрыв не показывается нигде, хотя ответы расходятся', () => {
    const соло = GRID.filter((c) => c.employees === SOLO_ID && !consistencyOf(buildScale(c, 'USD')).ok);
    expect(соло.length, 'на сетке нет расходящихся раскладов одиночки — замок слеп').toBeGreaterThan(10);
    for (const c of соло) {
      const scale = buildScale(c, 'USD');
      expect(showsGap(scale)).toBe(false);
      expect(result(scale)).not.toMatch(/class="gap"/);
      for (const place of ['top', 'bottom'] as const) expect(scaleScreen(c, 'USD', place)).not.toMatch(/gap-note/);
      const cons = consistencyOf(scale);
      const msg = buildContactMessage(estimate(THREE, scale), scale);
      expect(msg).not.toContain(COPY.result.gapContact(formatMoney(cons.profitHigh, scale.currency), formatMoney(cons.payroll, scale.currency)));
    }
  });

  /**
   * THE BLOCK IS A FOOTNOTE, NOT A SECTION. The heading is not a large
   * `btitle`, two paragraphs, one button, no separate "what this means"
   * paragraph. Pixels are measured in a browser; here is what keeps the block
   * short by construction.
   */
  it('блок компактный: заголовок-вопрос, два абзаца, одна кнопка, без «приговора»', () => {
    const scale = buildScale(BAD.find((c) => c.employees !== SOLO_ID)!, 'USD');
    const gap = inner(result(scale), 'gap', 'section')!;
    expect(gap).not.toMatch(/class="btitle"/);
    expect([...gap.matchAll(/<p\b/g)]).toHaveLength(2);
    expect([...gap.matchAll(/<button\b/g)]).toHaveLength(1);
    expect(COPY.result.gapTitle.endsWith('?'), 'заголовок — вопрос').toBe(true);
    expect(text(gap).length, 'блок разросся').toBeLessThan(520);
    expect(COPY.result).not.toHaveProperty('gapMeaning');
  });

  it('«из N человек» — в родительном падеже при любом N', () => {
    const body = (n: number): string => COPY.result.gapBody('$1', '$2', n);
    expect(body(1)).toContain('команда из 1 человека ');
    expect(body(2)).toContain('команда из 2 человек ');
    expect(body(5)).toContain('команда из 5 человек ');
    expect(body(21)).toContain('команда из 21 человека ');
    expect(body(11)).toContain('команда из 11 человек ');
    expect(body(60)).toContain('команда из 60 человек ');
  });

  it('кнопка «Поправить ответы» ведёт на масштаб, а не на рестарт', () => {
    const scale = buildScale(BAD[0]!, 'USD');
    const onFix = (): void => {};
    const tree = GapFinding({ consistency: consistencyOf(scale), scale, onFix });
    const buttons: ReactElement[] = [];
    const walk = (n: ReactNode): void => {
      if (Array.isArray(n)) n.forEach(walk);
      else if (isValidElement(n)) {
        if (n.type === 'button') buttons.push(n);
        walk((n.props as { children?: ReactNode }).children);
      }
    };
    walk(tree);
    expect(buttons).toHaveLength(1);
    expect((buttons[0]!.props as { onClick: unknown }).onClick).toBe(onFix);
  });

  /**
   * 🔴 The growth frame used to be hidden on a discrepancy because it argued
   * with the paragraph "the main question is bigger than the losses above".
   * That paragraph is gone, the block now says "then the estimate above holds"
   * — and the growth frame must be present.
   */
  it('при расхождении рамка роста на месте — блок ей больше не противоречит', () => {
    let проверено = 0;
    for (const c of BAD) {
      const scale = buildScale(c, 'USD');
      const est = estimate(THREE, scale);
      if (est.belowStep || est.money.high <= 0) continue;
      проверено++;
      expect(result(scale), JSON.stringify(c)).toMatch(/class="growth"/);
    }
    expect(проверено).toBeGreaterThan(100);
    expect(COPY.result.gapBody('$1', '$2', 5)).toContain('расчёт выше верен');
  });
});

describe('числа на расходящихся ответах не абсурдны', () => {
  /**
   * Measured on the first version: 68 combinations with "$0–…", in 82 the hours
   * cost three or more times the money, and the worst "ceiling of your profit"
   * factor was 0.006. The reference is the consistent combinations: the worst
   * cap there is 0.445, with no zeros.
   */
  it('нет «0–…» в числе и нет среза «предел» глубже, чем на согласованных', () => {
    for (const set of [THREE, ALL]) {
      for (const c of GRID) {
        const est = estimate(set, buildScale(c, 'USD'));
        if (est.money.high > 0 && !est.belowStep) expect(est.moneyRounded.low, `${JSON.stringify(c)}: «0–…»`).toBeGreaterThan(0);
        for (const line of est.lines)
          for (const f of line.factors)
            if (f.label.startsWith('предел')) {
              const k = typeof f.mul === 'number' ? f.mul : f.mul.high;
              expect(k, `${JSON.stringify(c)}: «${f.label}» ×${k}`).toBeGreaterThan(0.4);
            }
      }
    }
  });
});

describe('«$0–…» в приговоре', () => {
  /**
   * 🔴 With a lower bound that rounded to zero the verdict said "$0–200" —
   * which reads both as "maybe nothing" and as a failure. Now it is "up to
   * $200". The run covers the whole grid × 3 currencies × every symptom one at
   * a time (that is where the zero lower bound lives); the screen and the
   * message to the team must say the same thing.
   */
  it('нижний ноль не выходит на экран и в сообщение: «до X», одинаково в обоих местах', () => {
    const одиночные = SYMPTOM_TO_NODE.map((m) => [m.symptomId]);
    let нулей = 0;
    for (const code of CODES)
      for (const c of GRID)
        for (const set of [...одиночные, THREE]) {
          const scale = buildScale(c, code);
          const est = estimate(set, scale);
          if (est.money.high <= 0) continue;
          const hero = expectedHero(set, scale);
          if (est.moneyRounded.low === 0 && !est.belowStep) нулей++;
          expect(hero, `${code} ${JSON.stringify(c)} ${set.join(',')}`).not.toMatch(/(^|[^\d,])0–/);
          const msg = buildContactMessage(est, scale);
          expect(msg, `${code} ${JSON.stringify(c)}: сообщение разошлось с экраном`).toContain(`Вышло ${hero} в месяц`);
          expect(msg).not.toMatch(/Вышло [^\d]*0–/);
        }
    expect(нулей, 'на сетке нет ни одного нижнего нуля — замок слеп').toBeGreaterThan(0);
  });

  it('экран результата показывает «до X» там, где низ округлился в ноль', () => {
    let нашли = 0;
    for (const code of CODES)
      for (const c of GRID)
        for (const m of SYMPTOM_TO_NODE) {
          if (нашли >= 20) break;
          const scale = buildScale(c, code);
          const est = estimate([m.symptomId], scale);
          if (est.belowStep || est.moneyRounded.low !== 0 || est.moneyRounded.high <= 0) continue;
          нашли++;
          const amount = text(inner(result(scale, [m.symptomId]), 'amount', 'span') ?? '');
          expect(amount).toBe(`до ${formatMoney(est.moneyRounded.high, est.currency)}`);
        }
    expect(нашли).toBeGreaterThan(0);
  });
});

describe('подсказка на экране масштаба', () => {
  it('появляется только при расхождении и только когда разрешено местом; кнопка дальше открыта всегда', () => {
    for (const code of CODES) {
      for (const c of GRID) {
        const scale = buildScale(c, code);
        const gap = showsGap(scale);
        for (const place of ['top', 'bottom', null] as const) {
          const html = scaleScreen(c, code, place);
          const note = inner(html, 'gap-note', 'p');
          expect(note !== null, `${code} ${JSON.stringify(c)} ${place}: gap=${gap}`).toBe(gap && place !== null);
          if (note !== null) {
            expect(text(note)).toBe(COPY.scale.gapNote(gapCulpritText(scale)));
            // top — before the first question, bottom — after the last one
            const firstField = html.indexOf('class="field"');
            if (place === 'top') expect(html.indexOf('gap-note')).toBeLessThan(firstField);
            else expect(html.indexOf('gap-note')).toBeGreaterThan(html.lastIndexOf('class="field"'));
          }
          const next = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].find((m) => m[2] === COPY.scale.next);
          expect(next, 'кнопки «дальше» нет').toBeDefined();
          expect(next![1], `${JSON.stringify(c)}: кнопка «дальше» заблокирована`).not.toMatch(/\bdisabled\b|aria-disabled/);
          expect(hiddenSomewhere(html), `${JSON.stringify(c)}: что-то спрятано`).toBe(false);
        }
      }
    }
  });

  /** two lines on a phone: no amounts and no list of causes — the gist and one place to check */
  it('подсказка короткая: без сумм, одно место для проверки', () => {
    for (const culprit of [...Object.values(COPY.scale.culprit), null]) {
      const t = COPY.scale.gapNote(culprit);
      expect(t.length, t).toBeLessThan(110);
      expect(t).not.toMatch(/\d/);
      expect(t).toContain(culprit ?? 'ответы о масштабе');
    }
  });

  it('после правки — одна строка «Теперь сходится», и только если расхождение было', () => {
    expect(noteKind(true, false)).toBe('gap');
    expect(noteKind(true, true)).toBe('gap');
    expect(noteKind(false, true)).toBe('fixed');
    expect(noteKind(false, false)).toBeNull();
    expect(COPY.scale.gapFixed.length).toBeLessThan(40);
  });

  it('подсказка подводится над нижней панелью ровно настолько, насколько её закрывает', () => {
    // as measured: 54 px visible, the rest under the panel
    expect(revealOffset(800, 844, 120, 12)).toBe(800 - (844 - 120 - 12));
    expect(revealOffset(700, 844, 120, 12)).toBe(0);
    expect(revealOffset(712, 844, 120, 12)).toBe(0);
    expect(revealOffset(713, 844, 120, 12)).toBe(1);
  });
});

describe('какой ответ проверить', () => {
  /**
   * The hint names ONE question. Tested by brute force, independently of the
   * implementation: the first question in the order "leads, bill, margin,
   * people" whose SINGLE change removes the discrepancy is named; `null` —
   * exactly when no question has such a change.
   */
  /*
   * 🔴 ADJACENT PRESET ONLY. Any preset used to qualify: "check the average
   * bill" was shown where only the extreme "≈$20k" fixed the gap while "≈$60"
   * was selected. Tested by enumerating neighbours by preset index, without
   * the code under test.
   */
  it('назван первый вопрос, смена которого на СОСЕДНИЙ пресет снимает расхождение; нет такого — null', () => {
    const порядок = ['leads', 'check', 'margin', 'employees'] as const;
    let безВиновника = 0;
    let дальнийСпасал = 0;
    let внизСпасал = 0;
    for (const code of CODES)
      for (const c of GRID.filter((x) => !consistencyOf(buildScale(x, code)).ok)) {
        const scale = buildScale(c, code);
        const ids = (q: (typeof порядок)[number]): string[] => SCALE_QUESTIONS.find((x) => x.id === q)!.presets.map((p) => p.id);
        const okWith = (q: (typeof порядок)[number], id: string | undefined): boolean =>
          id !== undefined && consistencyOf(buildScale({ ...c, [q]: id }, code)).ok;
        const fixes = (q: (typeof порядок)[number]): boolean => {
          const at = ids(q).indexOf(c[q]);
          return okWith(q, ids(q)[at - 1]) || okWith(q, ids(q)[at + 1]);
        };
        const ждём = порядок.find(fixes) ?? null;
        if (ждём === null) безВиновника++;
        // combinations where only a DISTANT preset fixes it — exactly what must not be named
        const дальний = порядок.find((q) => ids(q).some((id, i) => Math.abs(i - ids(q).indexOf(c[q])) > 1 && okWith(q, id)));
        if (дальний !== undefined && дальний !== ждём && !fixes(дальний)) дальнийСпасал++;
        if (ждём !== null && !okWith(ждём, ids(ждём)[ids(ждём).indexOf(c[ждём]) + 1])) внизСпасал++;
        expect(gapCulprit(scale), `${code} ${JSON.stringify(c)}`).toBe(ждём);
        expect(gapCulpritText(scale)).toBe(ждём === null ? null : COPY.scale.culprit[ждём]);
      }
    // both branches must occur, otherwise one of them is untested
    expect(безВиновника).toBeGreaterThan(0);
    expect(дальнийСпасал, 'на сетке нет раскладов, где чинит лишь дальний пресет — замок слеп').toBeGreaterThan(0);
    expect(внизСпасал, 'на сетке нет раскладов, где чинит шаг вниз — замок слеп к нижнему соседу').toBeGreaterThan(0);
  });

  it('на согласованных ответах никого не обвиняет', () => {
    for (const c of GRID.filter((x) => consistencyOf(buildScale(x, 'USD')).ok)) expect(gapCulprit(buildScale(c, 'USD'))).toBeNull();
  });
});

describe('сообщение команде', () => {
  it('несёт разрыв, когда он показан на экране, и молчит о нём иначе', () => {
    for (const c of GRID) {
      const scale = buildScale(c, 'USD');
      const cons = consistencyOf(scale);
      const msg = buildContactMessage(estimate(THREE, scale), scale);
      const line = COPY.result.gapContact(formatMoney(cons.profitHigh, scale.currency), formatMoney(cons.payroll, scale.currency));
      expect(msg.includes(line), JSON.stringify(c)).toBe(showsGap(scale));
    }
  });
});

describe('провод «поправить» внутри экрана результата', () => {
  /**
   * 🔴 A TEST ON THE SOURCE TEXT — A LIMITATION, NOT A SOLUTION. `GapFinding`
   * is checked behaviourally (the button calls exactly `onFix`), but the fact
   * that the screen passes `onBackToScale` into `onFix` cannot be checked
   * without a DOM: the screen uses hooks and the repo has no DOM library. The
   * mutation "onFix={onRestart}" survived all behavioural tests — hence the
   * comparison against comment-stripped source here. Renaming the prop will
   * fail this test falsely; that is the price until there is a DOM.
   */
  it('экран передаёт в блок onBackToScale, а не рестарт', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./ResultScreen.tsx', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const uses = [...src.matchAll(/<GapFinding\b([^>]*)\/>/g)].map((m) => m[1]!);
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatch(/\bonFix=\{onBackToScale\}/);
  });
});
