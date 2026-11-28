/**
 * LOCKS ON THE ARTICLE FOR THE MAIN SYMPTOM.
 *
 *  1. Production config `articles.ts`: keys are existing symptoms only, URLs are
 *     https only with a host matching the allowlist EXACTLY.
 *  2. `mainSymptom`: the most expensive NON-absorbed line by `amount.high`;
 *     ties are broken by order in `SYMPTOMS`, not by click order.
 *  3. `pickArticle`: the article of the main symptom, otherwise of the next most
 *     expensive one; empty config gives `null`; nothing but `utm_source=diagnost`
 *     goes into the URL.
 *
 * The config is swapped via a PARAMETER (`pickArticle(est, articles, hosts)`);
 * the production file is not touched.
 */
import { describe, expect, it } from 'vitest';
import { ARTICLE_HOSTS, ARTICLES, type Article } from '../config/articles.js';
import { CURRENCIES } from '../config/estimates.js';
import { SYMPTOMS } from '../config/symptoms.js';
import { articleHref, isAllowedArticleUrl, mainSymptom, pickArticle, rankSymptoms } from './articles.js';
import { estimate, type Estimate, type ScaleAnswers } from './estimate.js';

const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };

/** Fake estimate: `mainSymptom` reads only symptomId / absorbed / amount. */
function fake(lines: Array<{ id: string; high: number; absorbed?: boolean; baseHigh?: number }>): Estimate {
  return {
    lines: lines.map((l) => ({
      symptomId: l.id,
      absorbed: l.absorbed === true,
      amount: { low: l.high / 2, high: l.high },
      baseHigh: l.baseHigh ?? l.high,
    })),
  } as unknown as Estimate;
}

const ids = SYMPTOMS.map((s) => s.id);
const [S0, S1, S2, S3] = [ids[0]!, ids[1]!, ids[2]!, ids[3]!];

describe('боевой конфиг статей', () => {
  it('ключи — только существующие симптомы', () => {
    for (const key of Object.keys(ARTICLES)) {
      expect(ids, `статья по несуществующему симптому «${key}»`).toContain(key);
    }
  });

  it('каждая статья: непустой заголовок и адрес из белого списка', () => {
    for (const [key, a] of Object.entries(ARTICLES)) {
      expect(a.title.trim(), `пустой заголовок у «${key}»`).not.toBe('');
      expect(isAllowedArticleUrl(a.url), `недопустимый адрес у «${key}»: ${a.url}`).toBe(true);
    }
  });

  it('белый список — голые имена хостов, по умолчанию в нём example.com и t.me', () => {
    for (const h of ARTICLE_HOSTS) {
      expect(h, `«${h}» — не имя хоста`).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    }
    expect(ARTICLE_HOSTS).toContain('example.com');
    expect(ARTICLE_HOSTS).toContain('t.me');
  });
});

describe('isAllowedArticleUrl — хост целиком, не суффиксом', () => {
  it.each(['https://example.com/blog/chat-leads', 'https://t.me/example_channel/12', 'https://example.com', 'https://example.com/p?x=1#h'])(
    'пропускает %s',
    (u) => expect(isAllowedArticleUrl(u)).toBe(true),
  );

  it.each([
    ['http://example.com/a', 'не https'],
    ['https://evilexample.com/a', 'суффикс без точки'],
    ['https://blog.example.com/a', 'поддомен не вписан отдельно'],
    ['https://example.com.evil.com/a', 'хост-приставка'],
    ['https://example.com@evil.com/a', 'хост после логина'],
    ['https://user@example.com/a', 'логин в адресе'],
    ['https://user:pw@example.com/a', 'логин и пароль в адресе'],
    ['https://:pw@example.com/a', 'пароль без логина'],
    ['https://example.com:8443/a', 'порт'],
    ['https://t.me./a', 'хост с точкой в конце'],
    ['javascript:alert(1)//https://example.com', 'javascript:'],
    [' https://example.com/a', 'пробел в начале'],
    ['https://example.com/a b', 'пробел внутри'],
    ['https://example.com/a\n', 'перевод строки'],
    ['HTTPS://example.com/a', 'схема не в нижнем регистре'],
    ['//example.com/a', 'без схемы'],
    ['', 'пусто'],
  ])('отвергает %s (%s)', (u) => expect(isAllowedArticleUrl(u)).toBe(false));

  it('белый список берётся из параметра, а не зашит', () => {
    expect(isAllowedArticleUrl('https://example.com/a', ['example.org'])).toBe(false);
    expect(isAllowedArticleUrl('https://example.org/a', ['example.org'])).toBe(true);
  });
});

describe('mainSymptom — самая дорогая не поглощённая строка', () => {
  it('по верхней границе денег, а не по типовому порядку строк', () => {
    const est = fake([
      { id: S0, high: 100, baseHigh: 900 },
      { id: S1, high: 300, baseHigh: 50 },
      { id: S2, high: 200 },
    ]);
    expect(mainSymptom(est)).toBe(S1);
    expect(rankSymptoms(est)).toEqual([S1, S2, S0]);
  });

  it('поглощённая строка не бывает главной, даже самая дорогая', () => {
    const est = fake([
      { id: S0, high: 999, absorbed: true },
      { id: S1, high: 10 },
    ]);
    expect(mainSymptom(est)).toBe(S1);
    expect(rankSymptoms(est)).toEqual([S1]);
  });

  it('равенство — порядком в SYMPTOMS, независимо от порядка строк', () => {
    const a = fake([{ id: S3, high: 50 }, { id: S1, high: 50 }, { id: S2, high: 50 }]);
    const b = fake([{ id: S2, high: 50 }, { id: S3, high: 50 }, { id: S1, high: 50 }]);
    expect(rankSymptoms(a)).toEqual([S1, S2, S3]);
    expect(rankSymptoms(b)).toEqual([S1, S2, S3]);
  });

  it('симптом не повторяется в ранжировании, даже если строк у него две', () => {
    expect(rankSymptoms(fake([{ id: S1, high: 9 }, { id: S1, high: 8 }, { id: S0, high: 1 }]))).toEqual([S1, S0]);
  });

  it('нет посчитанных строк — null', () => {
    expect(mainSymptom(fake([]))).toBeNull();
    expect(mainSymptom(fake([{ id: S0, high: 5, absorbed: true }]))).toBeNull();
  });

  it('на настоящем расчёте: совпадает с независимым максимумом и не зависит от порядка ответов', () => {
    const picked = ['chat-leads', 'owner-decides-all', 'manual-report', 'late-payments', 'bus-factor'];
    const est = estimate(picked, scale);
    const counted = est.lines.filter((l) => !l.absorbed);
    expect(counted.length, 'сцена: нужны несколько посчитанных строк').toBeGreaterThan(2);
    const max = Math.max(...counted.map((l) => l.amount.high));
    const top = counted.filter((l) => l.amount.high === max).map((l) => l.symptomId);
    const main = mainSymptom(est)!;
    expect(top).toContain(main);
    expect(mainSymptom(estimate([...picked].reverse(), scale))).toBe(main);
  });
});

describe('pickArticle — главный, иначе следующий по дороговизне', () => {
  const est = fake([
    { id: S0, high: 100 },
    { id: S1, high: 300 },
    { id: S2, high: 200 },
    { id: S3, high: 900, absorbed: true },
  ]);
  const art = (n: string): Article => ({ title: `Статья ${n}`, url: `https://t.me/example_channel/${n}` });

  it('пустой конфиг — статьи нет', () => {
    expect(pickArticle(est, {})).toBeNull();
  });

  it('боевой конфиг (сегодня пустой) — статьи нет ни на одном расчёте', () => {
    if (Object.keys(ARTICLES).length > 0) return; // articles have been filled in — the lock below is about the swapped config
    expect(pickArticle(estimate(ids, scale))).toBeNull();
  });

  it('есть у главного — берётся статья главного', () => {
    const got = pickArticle(est, { [S0]: art('0'), [S1]: art('1'), [S2]: art('2') });
    expect(got).toEqual({ symptomId: S1, isMain: true, title: 'Статья 1', href: 'https://t.me/example_channel/1?utm_source=diagnost' });
  });

  it('у главного нет — следующий по дороговизне, а не первый попавшийся', () => {
    const got = pickArticle(est, { [S0]: art('0'), [S2]: art('2') });
    expect(got?.symptomId).toBe(S2);
    expect(got?.isMain).toBe(false);
  });

  it('у главного битый адрес или пустой заголовок — фолбэк на следующий', () => {
    expect(pickArticle(est, { [S1]: { title: 'x', url: 'https://evilexample.com/1' }, [S2]: art('2') })?.symptomId).toBe(S2);
    expect(pickArticle(est, { [S1]: { title: '  ', url: 'https://t.me/c/1' }, [S2]: art('2') })?.symptomId).toBe(S2);
  });

  it('статья только у поглощённого симптома — блока нет', () => {
    expect(pickArticle(est, { [S3]: art('3') })).toBeNull();
  });

  it('белый список подменяется параметром', () => {
    expect(pickArticle(est, { [S1]: { title: 'x', url: 'https://example.org/1' } })).toBeNull();
    expect(pickArticle(est, { [S1]: { title: 'x', url: 'https://example.org/1' } }, ['example.org'])?.symptomId).toBe(S1);
  });
});

describe('адрес статьи — без ответов человека', () => {
  it('дописывается ровно utm_source=diagnost, остальное как в конфиге', () => {
    expect(articleHref('https://t.me/example_channel/12')).toBe('https://t.me/example_channel/12?utm_source=diagnost');
    expect(articleHref('https://example.com/p?x=1#h')).toBe('https://example.com/p?x=1&utm_source=diagnost#h');
  });

  it('один и тот же адрес при любых ответах: ничего из расчёта в него не попадает', () => {
    const config = Object.fromEntries(ids.map((id, i) => [id, { title: `T${i}`, url: `https://example.com/a/${i}` }]));
    const a = pickArticle(estimate(['chat-leads'], scale), config)!;
    const b = pickArticle(estimate(['chat-leads'], { ...scale, employees: 40, leads: 400 }), config)!;
    expect(a.symptomId).toBe('chat-leads');
    expect(b.href).toBe(a.href);
    const q = new URL(a.href).searchParams;
    expect([...q.keys()]).toEqual(['utm_source']);
  });
});
