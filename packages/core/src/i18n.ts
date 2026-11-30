/**
 * Language of the human-readable CLI text (stderr lines, the stdout summary, `text`/`hint`/`why` strings of the
 * envelope). JSON field names, codes, numbers, seeds and the order of events never depend on it.
 *
 * Choice: the `--lang ru|en` flag, otherwise the `NERCY_LANG` environment variable, otherwise `DEFAULT_LANG`.
 * The default stays `ru` for now (switching it to `en` is the maintainer's decision).
 *
 * A translated string is written in place as a pair: `tr('русский текст', 'English text')` — both variants stay next to
 * each other in the code, parameters are ordinary template literals. No dictionary files, no dependencies.
 */
export type Lang = 'ru' | 'en';
export const LANGS: readonly Lang[] = ['ru', 'en'];
export const DEFAULT_LANG: Lang = 'ru';

let current: Lang = DEFAULT_LANG;

export function getLang(): Lang { return current; }
export function setLang(lang: Lang): void { current = lang; }

/** `en`, `EN`, `en-US`, `en_GB.UTF-8` → `en`; anything else → null */
export function parseLang(v: string | undefined): Lang | null {
  if (v === undefined) return null;
  const m = /^([a-z]{2})(?:[-_.].*)?$/i.exec(v.trim());
  const l = m?.[1]?.toLowerCase();
  return l === 'ru' || l === 'en' ? l : null;
}

/** The string of the current language. */
export function tr(ru: string, en: string): string { return current === 'en' ? en : ru; }

/**
 * A text pair `[ru, en]` for text that other code recognizes (a line prefix another command filters by): the producer
 * writes `trp(P)`, the reader checks `startsWithPair(line, P)` — the same in both languages, from one definition.
 */
export type TextPair = readonly [ru: string, en: string];
export function trp(p: TextPair): string { return tr(p[0], p[1]); }
export function startsWithPair(s: string, p: TextPair): boolean { return s.startsWith(p[0]) || s.startsWith(p[1]); }
/** the line without the pair prefix it starts with (or unchanged) */
export function stripPair(s: string, p: TextPair): string { return s.startsWith(p[0]) ? s.slice(p[0].length) : s.startsWith(p[1]) ? s.slice(p[1].length) : s; }

/** Locale for `toLocaleString` of numbers in human text (the number itself is the same). */
export function numLocale(): 'ru-RU' | 'en-US' { return current === 'en' ? 'en-US' : 'ru-RU'; }

/**
 * Takes `--lang X` / `--lang=X` out of argv (anywhere), else reads the environment value.
 * Returns the language and argv without the flag, or an error text.
 */
export function takeLang(argv: readonly string[], env: string | undefined): { lang: Lang; argv: string[] } | { error: string } {
  const rest: string[] = [];
  let flag: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--lang' || a.startsWith('--lang=')) {
      const v = a === '--lang' ? argv[i + 1] : a.slice('--lang='.length);
      if (a === '--lang') i++;
      if (v === undefined || v === '' || v.startsWith('--')) return { error: tr('--lang: нет значения (ru или en)', '--lang: missing value (ru or en)') };
      if (flag !== undefined) return { error: tr('--lang указан дважды', '--lang given twice') };
      flag = v;
      continue;
    }
    rest.push(a);
  }
  if (flag !== undefined) {
    const l = parseLang(flag);
    if (l === null) return { error: tr(`--lang: ru или en, получено «${flag}»`, `--lang: expected ru or en, got "${flag}"`) };
    return { lang: l, argv: rest };
  }
  if (env !== undefined && env.trim() !== '') {
    const l = parseLang(env);
    if (l === null) return { error: tr(`NERCY_LANG: ru или en, получено «${env}»`, `NERCY_LANG: expected ru or en, got "${env}"`) };
    return { lang: l, argv: rest };
  }
  return { lang: DEFAULT_LANG, argv: rest };
}
