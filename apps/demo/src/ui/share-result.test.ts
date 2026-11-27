/**
 * REGRESSION TESTS FOR THE "FORWARD THE RESULT" BUTTON AND OPENING VIA A LINK.
 *
 * The repo has no DOM, so every decision is moved to where it can be seen
 * without a browser: the channel is a pure function, the execution is a
 * function with a fake `navigator`, the markup is a hook-free component
 * (modelled on `GapFinding`). Opening via a link is checked by a static
 * render of the root with a fake `window`: state initialisers run in it,
 * effects do not, and that is exactly the first frame a recipient sees.
 *
 * The file is `.test.ts`, not `.tsx`: the root `vitest.config.ts` only collects those.
 */
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import { Diagnostic } from '../Diagnostic.js';
import { estimate } from '../logic/estimate.js';
import { formatMoneyRange } from '../logic/format.js';
import { refineChoices } from '../logic/result-link.js';
import { buildScale } from '../logic/scale-answers.js';
import { ReceivedNote, receivedText } from './ReceivedNote.js';
import { ResultScreen } from './ResultScreen.js';
import { pickShareChannel, shareLink, ShareResultView, type ShareNavigator } from './ShareResult.js';

const URL_ = 'https://diagnost.example.com/#pain=chat-leads&employees=small&leads=some&check=m&margin=mid&cur=USD';

function buttons(tree: ReactNode): ReactElement[] {
  const out: ReactElement[] = [];
  const walk = (n: ReactNode): void => {
    if (Array.isArray(n)) n.forEach(walk);
    else if (isValidElement(n)) {
      if (n.type === 'button') out.push(n);
      walk((n.props as { children?: ReactNode }).children);
    }
  };
  walk(tree);
  return out;
}

describe('кнопка «Переслать»: выбор канала', () => {
  it('есть navigator.share — системное окно', () => {
    expect(pickShareChannel({ share: async () => {}, clipboard: { writeText: async () => {} } })).toBe('share');
  });
  it('нет share, есть буфер — копирование', () => {
    expect(pickShareChannel({ clipboard: { writeText: async () => {} } })).toBe('clipboard');
  });
  it('нет ни того, ни другого — ссылка глазами', () => {
    expect(pickShareChannel({})).toBe('manual');
    expect(pickShareChannel(undefined)).toBe('manual');
  });
});

describe('кнопка «Переслать»: исполнение', () => {
  it('share получает ИМЕННО адрес страницы, а в тексте нет чисел', async () => {
    const got: Array<{ title?: string; text?: string; url?: string }> = [];
    let copied = false;
    const nav: ShareNavigator = {
      share: async (d) => void got.push(d),
      clipboard: { writeText: async () => void (copied = true) },
    };
    expect(await shareLink(URL_, nav)).toBe('shared');
    expect(got).toHaveLength(1);
    expect(got[0]!.url).toBe(URL_);
    expect(`${got[0]!.title} ${got[0]!.text}`).not.toMatch(/\d/);
    expect(copied).toBe(false);
  });

  it('человек закрыл окно «Поделиться» — ничего не копируем', async () => {
    let copied = false;
    const nav: ShareNavigator = {
      share: async () => {
        throw Object.assign(new Error('cancel'), { name: 'AbortError' });
      },
      clipboard: { writeText: async () => void (copied = true) },
    };
    expect(await shareLink(URL_, nav)).toBe('idle');
    expect(copied).toBe(false);
  });

  it('share отказал по другой причине — падаем на буфер', async () => {
    let text = '';
    const nav: ShareNavigator = {
      share: async () => {
        throw Object.assign(new Error('no'), { name: 'NotAllowedError' });
      },
      clipboard: { writeText: async (t) => void (text = t) },
    };
    expect(await shareLink(URL_, nav)).toBe('copied');
    expect(text).toBe(URL_);
  });

  it('буфер: копирует адрес и сообщает «скопировано»', async () => {
    let text = '';
    expect(await shareLink(URL_, { clipboard: { writeText: async (t) => void (text = t) } })).toBe('copied');
    expect(text).toBe(URL_);
  });

  it('буфер закрыт — показываем ссылку глазами, не молчим', async () => {
    const nav: ShareNavigator = {
      clipboard: {
        writeText: async () => {
          throw new Error('denied');
        },
      },
    };
    expect(await shareLink(URL_, nav)).toBe('manual');
    expect(await shareLink(URL_, {})).toBe('manual');
  });
});

describe('кнопка «Переслать»: разметка', () => {
  it('одна кнопка, и на ней висит именно onShare', () => {
    const onShare = (): void => {};
    const b = buttons(ShareResultView({ status: 'idle', url: '', onShare }));
    expect(b).toHaveLength(1);
    expect((b[0]!.props as { onClick: unknown }).onClick).toBe(onShare);
  });

  it('после копирования видно подтверждение, до — нет', () => {
    const idle = renderToStaticMarkup(ShareResultView({ status: 'idle', url: '', onShare: () => {} }));
    const done = renderToStaticMarkup(ShareResultView({ status: 'copied', url: URL_, onShare: () => {} }));
    expect(idle).not.toContain(COPY.share.copied);
    expect(done).toContain(COPY.share.copied);
    expect(done).toContain('role="status"');
  });

  it('без буфера ссылка стоит на экране целиком', () => {
    const html = renderToStaticMarkup(ShareResultView({ status: 'manual', url: URL_, onShare: () => {} }));
    expect(html).toContain(COPY.share.manual);
    expect(html).toContain(`value="${URL_.replace(/&/g, '&amp;')}"`);
  });

  it('кнопка стоит на экране результата', () => {
    const html = renderToStaticMarkup(
      createElement(ResultScreen, {
        symptomIds: ['chat-leads'],
        scale: buildScale({ employees: 'small', leads: 'some', check: 'm', margin: 'mid' }, 'USD'),
        onRestart: () => {},
        onBackToScale: () => {},
        refinements: {},
        onRefinements: () => {},
      }),
    );
    expect(html).toContain(COPY.share.button);
    expect(html).toMatch(/class="share\b/);
  });
});

describe('открытие по ссылке: первый кадр у получателя', () => {
  const g = globalThis as unknown as { window?: unknown };
  const before = g.window;
  afterEach(() => {
    g.window = before;
  });

  function openAt(search: string, hash: string): string {
    g.window = { location: { search, hash, pathname: '/', href: `https://x/${search}${hash}` } };
    return renderToStaticMarkup(createElement(Diagnostic));
  }

  it('полный набор — сразу результат с ТЕМ ЖЕ числом, включая валюту и уточнение', () => {
    const pains = ['chat-leads', 'manual-report'];
    const choice = { employees: 'mid', leads: 'many', check: 'l', margin: 'high' };
    const refinements = { 'chat-leads': refineChoices('chat-leads')[4]! };
    const est = estimate(pains, buildScale(choice, 'GEL'), refinements);
    const plain = estimate(pains, buildScale(choice, 'GEL'));
    const want = formatMoneyRange(est.moneyRounded, CURRENCIES.find((c) => c.code === 'GEL')!);
    // the refinement must change the number, otherwise the test is blind to it
    expect(est.moneyRounded).not.toEqual(plain.moneyRounded);

    const html = openAt(
      '?pain=chat-leads,manual-report',
      '#employees=mid&leads=many&check=l&margin=high&cur=GEL&ref=chat-leads.e',
    );
    expect(html).toContain('class="amount"');
    const amount = /class="amount"[^>]*>([^<]*)</.exec(html)?.[1];
    expect(amount).toBe(want);
  });

  it('битый набор — первый экран, а не результат на наших пресетах', () => {
    const html = openAt('?pain=chat-leads', '#employees=zzz&leads=many&check=l&margin=high&cur=GEL');
    expect(html).not.toContain('class="amount"');
  });

  it('только галочки — первый экран, как раньше', () => {
    expect(openAt('?pain=chat-leads', '')).not.toContain('class="amount"');
    expect(openAt('', '#pain=chat-leads')).not.toContain('class="amount"');
  });

  it('галочки во фрагменте + полный набор — сразу результат', () => {
    const html = openAt('', '#pain=chat-leads&employees=mid&leads=many&check=l&margin=high&cur=GEL');
    expect(html).toContain('class="amount"');
  });
});

describe('режим получателя: плашка и приговор', () => {
  const g = globalThis as unknown as { window?: unknown };
  const before = g.window;
  afterEach(() => {
    g.window = before;
  });
  const CHOICE = { employees: 'mid', leads: 'many', check: 'l', margin: 'high' };

  function resultHtml(received: typeof CHOICE | null): string {
    return renderToStaticMarkup(
      createElement(ResultScreen, {
        symptomIds: ['chat-leads'],
        scale: buildScale(CHOICE, 'GEL'),
        onRestart: () => {},
        onBackToScale: () => {},
        refinements: {},
        onRefinements: () => {},
        received,
        onStartOwn: () => {},
      }),
    );
  }

  it('открыт по ссылке — плашка с ответами отправителя над приговором и «по этим ответам»', () => {
    g.window = { location: { search: '', hash: '', pathname: '/', href: 'https://x/' } };
    const html = renderToStaticMarkup(
      createElement(Diagnostic),
    );
    // root without a link — the ordinary first screen, no recipient note
    expect(html).not.toContain(COPY.received.button);

    g.window = {
      location: {
        search: '',
        hash: '#pain=chat-leads&employees=mid&leads=many&check=l&margin=high&cur=GEL',
        pathname: '/',
        href: 'https://x/',
      },
    };
    const linked = renderToStaticMarkup(createElement(Diagnostic));
    const text = receivedText(buildScale(CHOICE, 'GEL'));
    expect(text).toContain('штат 6–15');
    expect(text).toContain('заявок 50–150 в месяц');
    expect(text).toMatch(/чек ≈₾[^,\s]+, маржа 50–70%\.$/);
    expect(linked).toContain(text);
    expect(linked).toContain(COPY.received.button);
    expect(linked).toContain(COPY.received.verdictLead);
    expect(linked).not.toContain(COPY.result.verdictLead);
    // the note comes BEFORE the verdict
    expect(linked.indexOf(text)).toBeLessThan(linked.indexOf('class="verdict"'));
  });

  it('пройден сам — ни плашки, ни «этим»', () => {
    const html = resultHtml(null);
    expect(html).not.toContain(COPY.received.button);
    expect(html).toContain(COPY.result.verdictLead);
    expect(html).not.toContain(COPY.received.verdictLead);
  });

  it('ResultScreen с received — плашка и «по этим ответам»', () => {
    const html = resultHtml(CHOICE);
    expect(html).toContain(COPY.received.button);
    expect(html).toContain(COPY.received.verdictLead);
    expect(html).not.toContain(COPY.result.verdictLead);
  });

  it('на кнопке «Пройти самому» висит именно onStartOwn', () => {
    const onStartOwn = (): void => {};
    const b = buttons(ReceivedNote({ scale: buildScale(CHOICE, 'GEL'), onStartOwn }));
    expect(b).toHaveLength(1);
    expect((b[0]!.props as { onClick: unknown }).onClick).toBe(onStartOwn);
  });
});
