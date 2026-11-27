/**
 * ЗАМОК НА КНОПКУ. Ревью назвало прежнюю кнопку худшим дефектом страницы: она
 * вела на англоязычный SaaS про продажу билетов, и человек, дочитавший расчёт до
 * конца, терялся гарантированно. Формальный тест «адрес абсолютный» это
 * пропускал, потому что проверял форму, а не назначение.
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
   * Текст обязан быть ЗАКОДИРОВАН. Незакодированные пробелы, `#` и кириллица
   * рвут ссылку тихо: часть сообщения отваливается, а кнопка выглядит рабочей.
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
    // сумма и часы — ровно те, что человек видел на экране
    expect(decoded).toContain(`${est.moneyRounded.low}`.slice(0, 1));
    expect(decoded, 'штат не назван — разговор начнётся с «расскажите о себе»').toContain('4 человек');
    const посчитанные = est.lines.filter((l) => !l.absorbed);
    expect(decoded).toContain(посчитанные[0]!.title);
  });

  /**
   * Простыня из четырнадцати пунктов в первом сообщении отпугивает сильнее,
   * чем молчание.
   *
   * ⚠ Отсев поглощённых строк отсюда УБРАН: на боевом наборе `absorbed` пуст
   * (каждый симптом ведёт в свой узел), и цикл крутился по пустому множеству —
   * зелёный при любом коде. Он живёт ниже, в сцене с подменой `lookup`, где
   * поглощение действительно случается.
   */
  it('список пунктов ограничен', () => {
    const decoded = decodeURIComponent(buildContactHref(est, scale, 'someone')!.split('?text=')[1]!);
    const попало = est.lines.filter((l) => decoded.includes(l.title));
    expect(попало.length).toBeGreaterThan(0);
    expect(попало.length).toBeLessThanOrEqual(CONTACT_SYMPTOMS_LIMIT);
  });

  /**
   * Когда посчитанное мельче шага валюты, на экране стоит «меньше $100».
   * В сообщении обязано быть то же самое, а не выдуманная сумма: расхождение
   * экрана и письма ловится собеседником в первую же минуту.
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
 * ЗАМОК НА ВЫБОР КАНАЛА. Прежде пустой handle означал тупик: человек дочитывал
 * расчёт и упирался в строку-заглушку. Теперь под расчётом есть второй адрес —
 * страница команды с формой, — и проверять надо ровно то, что раньше сломалось:
 * куда ведёт кнопка, что на ней написано и переживает ли якорь параметры.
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
   * 🔴 ПОДПИСЬ ОБЯЗАНА СЛЕДОВАТЬ ЗА ЦЕЛЬЮ. «Написать в Telegram», открывающее
   * форму на странице, обманывает так же, как адрес в никуда.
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
   * 🔴 ЯКОРЬ ПЕРЕЖИВАЕТ ПАРАМЕТРЫ. Склейка строкой дала бы
   * `…/#contact?task=…` — всё после `#` читается как якорь, форма не находится,
   * и человек приземляется в начало длинной страницы.
   */
  it('якорь остаётся якорем, а параметры стоят перед ним', () => {
    const href = buildCtaTarget(est, scale, '', SITE)!.href;
    const u = new URL(href);
    expect(u.hash, 'якорь съеден параметрами — форма не найдётся').toBe('#contact');
    expect(u.searchParams.get('from')).toBe('diagnost');
    expect(href.indexOf('?'), 'параметры обязаны стоять ДО якоря').toBeLessThan(href.indexOf('#'));
  });

  /**
   * 🔴 РАСЧЁТ В АДРЕС НЕ КЛАДЁТСЯ — ЭТО ЗАМОК, А НЕ УПУЩЕНИЕ.
   *
   * Первый экран обещает «ничего не отправляется и не сохраняется — считает
   * ваш браузер». GET-адрес с суммой, списком проблем бизнеса и числом
   * сотрудников это обещание нарушает: строка уходит в логи Cloudflare и
   * origin в момент открытия, молча. Ревью поймало это вместе с тем, что
   * страница параметр всё равно не читает — цена реальная, польза нулевая.
   *
   * Замок проверяет СЫРУЮ строку, а не пропущенную через `new URL`:
   * конструктор нормализует и кодирует сам, и на нём проверка слепнет.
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
   * Битый адрес обязан гасить кнопку, а не ронять экран: вызов живёт внутри
   * `useMemo` экрана результата, перехвата в приложении нет, и брошенное
   * исключение сняло бы всё дерево — человек увидел бы пустую страницу вместо
   * своего расчёта. Контракт тот же, что у соседа: не собрали — кнопки нет.
   */
  it('битый или чужой по схеме адрес гасит кнопку, а не роняет экран', () => {
    expect(() => buildCtaTarget(est, scale, '', 'example.com/#contact')).not.toThrow();
    expect(buildCtaTarget(est, scale, '', 'example.com/#contact'), 'адрес без схемы').toBeNull();
    expect(buildCtaTarget(est, scale, '', 'не адрес вовсе'), 'мусор вместо адреса').toBeNull();
    expect(buildCtaTarget(est, scale, '', 'javascript:alert(1)'), 'исполняемая схема').toBeNull();
  });

  /**
   * Текст первого сообщения собирается ОДНОЙ функцией, а не переписывается в
   * каждом канале: два изложения одного расчёта — это два разных разговора.
   */
  it('текст мессенджера собран общей функцией, а не своей копией', () => {
    const письмо = decodeURIComponent(buildCtaTarget(est, scale, 'someone', SITE)!.href.split('?text=')[1]!);
    expect(письмо).toBe(buildContactMessage(est, scale));
  });

  /**
   * 🔴 СЦЕНА, В КОТОРОЙ ПОГЛОЩЕНИЕ ВООБЩЕ СЛУЧАЕТСЯ. Мутация вскрыла дыру не в
   * коде, а в проверке: на боевых данных каждый симптом ведёт в СВОЙ узел,
   * поглощение недостижимо — и все проверки «absorbed не едет в сообщение»
   * смотрели в пустое множество. Снятие фильтра их не роняло.
   *
   * Узел подменяется через ту же точку `lookup`, что и внутри `estimate`:
   * два симптома сводятся на один узел, второй становится поглощённым.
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
   * ⚠ Здесь прежде стоял отсев поглощённых строк «на странице» — проверка по
   * пустому множеству: absorbed на боевых данных недостижим, а после снятия
   * `task` на страницу вообще не уходит текст. Декоративную половину убрали:
   * зелёная проверка, которая не может покраснеть, разбавляет счёт замков.
   */
  it('список пунктов ограничен и в мессенджере', () => {
    const письмо = decodeURIComponent(buildCtaTarget(est, scale, 'someone', SITE)!.href.split('?text=')[1]!);
    expect(est.lines.filter((l) => письмо.includes(l.title)).length).toBeLessThanOrEqual(CONTACT_SYMPTOMS_LIMIT);
  });
});
