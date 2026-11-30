import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_LANG, getLang, numLocale, parseLang, setLang, takeLang, tr, trp, startsWithPair, stripPair } from './i18n.js';

afterEach(() => setLang(DEFAULT_LANG));

describe('i18n: language choice', () => {
  it('default is ru (switching to en is the maintainer\'s decision)', () => {
    expect(DEFAULT_LANG).toBe('ru');
    expect(takeLang(['next', 'x'], undefined)).toEqual({ lang: 'ru', argv: ['next', 'x'] });
  });

  it('--lang X and --lang=X anywhere in argv are taken out', () => {
    expect(takeLang(['next', '--lang', 'en', 'x', '--json'], undefined)).toEqual({ lang: 'en', argv: ['next', 'x', '--json'] });
    expect(takeLang(['--lang=ru', 'next', 'x'], undefined)).toEqual({ lang: 'ru', argv: ['next', 'x'] });
  });

  it('the flag beats NERCY_LANG; NERCY_LANG beats the default', () => {
    expect(takeLang(['next', '--lang', 'ru'], 'en')).toEqual({ lang: 'ru', argv: ['next'] });
    expect(takeLang(['next'], 'en')).toEqual({ lang: 'en', argv: ['next'] });
    expect(takeLang(['next'], 'en_US.UTF-8')).toEqual({ lang: 'en', argv: ['next'] });
    expect(takeLang(['next'], '  ')).toEqual({ lang: 'ru', argv: ['next'] });
  });

  it('a bad value, a missing value or a repeated flag is an error, not a silent fallback', () => {
    expect(takeLang(['next', '--lang', 'de'], undefined)).toHaveProperty('error');
    expect(takeLang(['next', '--lang'], undefined)).toHaveProperty('error');
    expect(takeLang(['next', '--lang', '--json'], undefined)).toHaveProperty('error');
    expect(takeLang(['next', '--lang', 'en', '--lang', 'ru'], undefined)).toHaveProperty('error');
    expect(takeLang(['next'], 'fr')).toHaveProperty('error');
  });

  it('parseLang accepts case and region forms', () => {
    expect(parseLang('EN')).toBe('en');
    expect(parseLang('ru-RU')).toBe('ru');
    expect(parseLang('english')).toBeNull();
    expect(parseLang(undefined)).toBeNull();
  });

  it('tr and numLocale follow the current language', () => {
    expect(getLang()).toBe('ru');
    expect(tr('да', 'yes')).toBe('да');
    expect(numLocale()).toBe('ru-RU');
    setLang('en');
    expect(tr('да', 'yes')).toBe('yes');
    expect(numLocale()).toBe('en-US');
  });
});

describe('text pairs: a prefix written in one language is recognized in both', () => {
  const P = ['допущение: ', 'assumption: '] as const;
  it('trp writes the current language; startsWithPair / stripPair read either', () => {
    expect(trp(P)).toBe('допущение: ');
    setLang('en');
    expect(trp(P)).toBe('assumption: ');
    for (const l of ['допущение: x', 'assumption: x']) { expect(startsWithPair(l, P)).toBe(true); expect(stripPair(l, P)).toBe('x'); }
    expect(startsWithPair('other', P)).toBe(false);
    expect(stripPair('other', P)).toBe('other');
  });
});
