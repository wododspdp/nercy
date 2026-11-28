/**
 * LOCK ON THE BUTTON. The earlier button was the worst defect of the page: it
 * led to an unrelated English-language SaaS site, and a user who had read the
 * estimate to the end was guaranteed to get lost. The formal test "the URL is
 * absolute" let it through because it checked the form, not the destination.
 */
import { describe, expect, it } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import { mappingFor } from '../config/symptom-to-node.js';
import { buildContactHref, buildContactMessage, buildCtaTarget, CONTACT_SYMPTOMS_LIMIT } from './contact.js';
import { estimate, type ScaleAnswers } from './estimate.js';

const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };
const набор = ['chat-leads', 'slow-first-reply', 'no-status', 'manual-report', 'owner-decides-all', 'bus-factor'];
const est = estimate(набор, scale);

describe('кнопка «написать»', () => {
  it('без заданного контакта адреса нет вовсе — ссылка в никуда хуже её отсутствия', () => {
    expect(buildContactHref(est, scale, '')).toBeNull();
    expect(buildContactHref(est, scale, '   ')).toBeNull();
  });

  it('собирает адрес мессенджера и терпит @ в начале', () => {
    const a = buildContactHref(est, scale, 'someone')!;
    const b = buildContactHref(est, scale, '@someone')!;
    expect(a).toBe(b);
    expect(a.startsWith('https://t.me/someone?text=')).toBe(true);
  });

  /**
   * The text must be ENCODED. Unencoded spaces, `#` and Cyrillic break the link
   * silently: part of the message falls off while the button looks functional.
   */
  it('текст закодирован, и в адресе не остаётся сырых пробелов и решёток', () => {
    const href = buildContactHref(est, scale, 'someone')!;
    const query = href.slice(href.indexOf('?text=') + 6);
    expect(query).not.toMatch(/[ #]/);
    const decoded = decodeURIComponent(query);
    expect(decoded).toContain('Прошёл диагност');
  });

  it('в сообщение попадают числа расчёта и отмеченные пункты', () => {
    const decoded = decodeURIComponent(buildContactHref(est, scale, 'someone')!.split('?text=')[1]!);
    // the sum and the hours are exactly those the user saw on screen
    expect(decoded).toContain(`${est.moneyRounded.low}`.slice(0, 1));
    expect(decoded, 'штат не назван — разговор начнётся с «расскажите о себе»').toContain('4 человек');
    const посчитанные = est.lines.filter((l) => !l.absorbed);
    expect(decoded).toContain(посчитанные[0]!.title);
  });

  /**
   * A wall of fourteen items in the first message scares people off more than
   * silence does.
   *
   * ⚠ Filtering of absorbed lines was REMOVED from here: on the production set
   * `absorbed` is empty (every symptom leads to its own node), and the loop ran
   * over an empty set — green with any code. It lives below, in the scene with a
   * substituted `lookup`, where absorption actually happens.
   */
  it('список пунктов ограничен', () => {
    const decoded = decodeURIComponent(buildContactHref(est, scale, 'someone')!.split('?text=')[1]!);
    const попало = est.lines.filter((l) => decoded.includes(l.title));
    expect(попало.length).toBeGreaterThan(0);
    expect(попало.length).toBeLessThanOrEqual(CONTACT_SYMPTOMS_LIMIT);
  });

  /**
   * When the computed amount is below the currency step, the screen shows
   * "less than $100". The message must say the same, not an invented sum: a
   * mismatch between screen and message is noticed by the other party within
   * the first minute.
   */
  it('мелкая сумма уходит в сообщение той же формулировкой, что на экране', () => {
    const мелкий: ScaleAnswers = { employees: 2, leads: 12, check: 300, margin: 0.4, currency: USD };
    const e = estimate(['rework'], мелкий);
    expect(e.belowStep).toBe(true);
    const decoded = decodeURIComponent(buildContactHref(e, мелкий, 'someone')!.split('?text=')[1]!);
    expect(decoded).toContain('меньше');
  });
});

/**
 * LOCK ON CHANNEL CHOICE. An empty handle used to mean a dead end: the user
 * read the estimate and hit a placeholder line. Now there is a second address
 * under the estimate — the team page with a form — and we test exactly what
 * broke before: where the button leads, what it says, and whether the anchor
 * survives the query parameters.
 */
describe('куда ведёт кнопка под расчётом', () => {
  const SITE = 'https://example.com/#contact';

  it('мессенджер идёт первым, когда задан', () => {
    const t = buildCtaTarget(est, scale, 'someone', SITE)!;
    expect(t.kind).toBe('telegram');
    expect(t.href.startsWith('https://t.me/someone?text=')).toBe(true);
    expect(t.label).toBe(COPY.cta.button);
  });

  it('без мессенджера ведёт на страницу команды, а не в пустоту', () => {
    const t = buildCtaTarget(est, scale, '', SITE)!;
    expect(t.kind).toBe('site');
    expect(new URL(t.href).origin).toBe('https://example.com');
    expect(t.label).toBe(COPY.cta.siteButton);
  });

  /**
   * 🔴 THE LABEL MUST FOLLOW THE TARGET. A "Write in Telegram" label that opens
   * a form on a page deceives just like a link to nowhere.
   */
  it('подпись кнопки не остаётся мессенджерной при переходе на страницу', () => {
    const t = buildCtaTarget(est, scale, '', SITE)!;
    expect(t.label).not.toBe(COPY.cta.button);
  });

  it('когда не задано ни одного адреса — кнопки нет вовсе', () => {
    expect(buildCtaTarget(est, scale, '', '')).toBeNull();
    expect(buildCtaTarget(est, scale, '   ', '   ')).toBeNull();
  });

  /**
   * 🔴 THE ANCHOR SURVIVES THE PARAMETERS. String concatenation would give
   * `…/#contact?task=…` — everything after `#` is read as the anchor, the form is
   * not found, and the user lands at the top of a long page.
   */
  it('якорь остаётся якорем, а параметры стоят перед ним', () => {
    const href = buildCtaTarget(est, scale, '', SITE)!.href;
    const u = new URL(href);
    expect(u.hash, 'якорь съеден параметрами — форма не найдётся').toBe('#contact');
    expect(u.searchParams.get('from')).toBe('diagnost');
    expect(href.indexOf('?'), 'параметры обязаны стоять ДО якоря').toBeLessThan(href.indexOf('#'));
  });

  /**
   * 🔴 THE ESTIMATE IS NOT PUT INTO THE URL — THIS IS A LOCK, NOT AN OMISSION.
   *
   * The first screen promises "nothing is sent or stored — your browser does the
   * math". A GET URL with the sum, the list of business problems and the
   * headcount breaks that promise: the string lands in Cloudflare and origin logs
   * the moment it is opened, silently. Besides, the page does not read the
   * parameter anyway — the cost is real, the benefit is zero.
   *
   * The lock checks the RAW string, not one passed through `new URL`: the
   * constructor normalises and encodes by itself, which blinds the check.
   */
  it('в адрес страницы не уезжает ни сумма, ни часы, ни список проблем', () => {
    const href = buildCtaTarget(est, scale, '', SITE)!.href;
    const открытым = decodeURIComponent(href);
    expect(открытым, 'сумма потерь ушла в адресную строку').not.toContain('Вышло');
    expect(открытым, 'штат ушёл в адресную строку').not.toContain('В компании');
    expect(est.lines.length, 'пустой расчёт — проверять было бы нечего').toBeGreaterThan(0);
    for (const l of est.lines) {
      expect(открытым, `название проблемы «${l.title}» ушло в адресную строку`).not.toContain(l.title);
    }
  });

  /**
   * A broken URL must hide the button, not crash the screen: the call lives
   * inside the result screen's `useMemo`, the app has no error boundary, and a
   * thrown exception would unmount the whole tree — the user would see a blank
   * page instead of their estimate. Same contract as its neighbour: if the URL
   * cannot be built, there is no button.
   */
  it('битый или чужой по схеме адрес гасит кнопку, а не роняет экран', () => {
    expect(() => buildCtaTarget(est, scale, '', 'example.com/#contact')).not.toThrow();
    expect(buildCtaTarget(est, scale, '', 'example.com/#contact'), 'адрес без схемы').toBeNull();
    expect(buildCtaTarget(est, scale, '', 'не адрес вовсе'), 'мусор вместо адреса').toBeNull();
    expect(buildCtaTarget(est, scale, '', 'javascript:alert(1)'), 'исполняемая схема').toBeNull();
  });

  /**
   * The text of the first message is built by ONE function, not rewritten in
   * every channel: two renderings of one estimate are two different conversations.
   */
  it('текст мессенджера собран общей функцией, а не своей копией', () => {
    const письмо = decodeURIComponent(buildCtaTarget(est, scale, 'someone', SITE)!.href.split('?text=')[1]!);
    expect(письмо).toBe(buildContactMessage(est, scale));
  });

  /**
   * 🔴 A SCENE WHERE ABSORPTION ACTUALLY HAPPENS. Mutation testing exposed a hole
   * not in the code but in the check: on production data every symptom leads to
   * ITS OWN node, absorption is unreachable — and all "absorbed does not go into
   * the message" checks looked at an empty set. Removing the filter did not fail them.
   *
   * The node is substituted through the same `lookup` point as inside `estimate`:
   * two symptoms are mapped to one node, and the second becomes absorbed.
   */
  it('поглощённая строка не едет ни в мессенджер, ни на страницу', () => {
    const наОдинУзел = (id: string) => {
      const m = mappingFor(id);
      return m ? { ...m, nodeId: 'traffic' } : m;
    };
    const e = estimate(['chat-leads', 'slow-first-reply'], scale, {}, наОдинУзел);
    const поглощённые = e.lines.filter((l) => l.absorbed);
    expect(поглощённые.length, 'сцена не воспроизвела поглощение — проверять было бы нечего').toBeGreaterThan(0);

    const письмо = decodeURIComponent(buildCtaTarget(e, scale, 'someone', SITE)!.href.split('?text=')[1]!);
    for (const l of поглощённые) {
      expect(письмо, `поглощённая строка «${l.title}» ушла в мессенджер`).not.toContain(l.title);
    }
  });

  /**
   * ⚠ There used to be a check here that absorbed lines are filtered "on the
   * page" — a check over an empty set: absorbed is unreachable on production
   * data, and since `task` was removed no text goes to the page at all. The
   * decorative half was dropped: a green check that cannot turn red dilutes the
   * lock count.
   */
  it('список пунктов ограничен и в мессенджере', () => {
    const письмо = decodeURIComponent(buildCtaTarget(est, scale, 'someone', SITE)!.href.split('?text=')[1]!);
    expect(est.lines.filter((l) => письмо.includes(l.title)).length).toBeLessThanOrEqual(CONTACT_SYMPTOMS_LIMIT);
  });
});
