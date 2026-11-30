/**
 * The money dictionary of `ops intake chat` (signal S_MONEY) — data, not code. Extend it without a release with
 * `--money-words <file>`, or replace it with `--dict {"money": [...]}`.
 *
 * Entry syntax (shared with every intake dictionary, see `dictMatcher` in intake.ts):
 *  - `word`   — matches at a word start, any ending: `оплат` → оплата, оплатил;
 *  - `=word`  — a whole word only: `=нал` → «сдал нал», not «налог»; `=евро` → «40 евро», not «Европа»;
 *  - an entry without letters or digits (`$`, `€`) matches anywhere.
 * Matching is case-insensitive and folds ё to е. Besides the words, a number with a currency next to it
 * (`100usd`, `EUR 40`, `500 руб`) is money: see `MONEY_AMOUNT`.
 *
 * Found by the first forward check on live chats (T2, 01.12): currency codes, «лар», «евро», «депозит», «сумма»,
 * «оплачено» and «нал» at the end of a line were missed.
 */
import { tr } from '@ops/core';

export const MONEY_WORDS: readonly string[] = [
  // cash, transfers, payments (ru)
  'наличн', '=нал', 'налом', 'безнал', 'перевод', 'перевёл', 'перевел', 'переведи', 'оплат', 'оплач', 'предоплат', 'деньг', 'касс', 'сдач',
  'долг', 'аванс', 'залог', 'депозит', 'сумм', 'штраф', 'чек',
  // currencies (ru): words that decline match by stem, indeclinable ones only as whole words
  'руб', '=лари', '=лар', '=евро', 'доллар',
  // en
  'cash', 'transfer', 'paid', 'payment', 'pay ', 'money', 'invoice', 'deposit', 'refund', 'fine',
  // currency codes and words (whole words: `eur` must not hit "europe")
  '=usd', '=gel', '=eur', '=rub', '=gbp', '=lari', '=euro', '=euros', 'dollar',
  // signs
  '₽', '$', '€', '₾', '£',
];

/** A number glued to or next to a currency code or word: `100usd`, `50GEL`, `EUR 40`, `500 руб`. */
export const MONEY_AMOUNT: readonly RegExp[] = [
  /\d\s?(?:(?:usd|gel|eur|rub|gbp|lari|лари|лар|евро)(?![\p{L}\p{N}_])|руб|доллар|dollar)/iu,
  /(?<![\p{L}\p{N}_])(?:usd|gel|eur|rub|gbp)\s?\d/iu,
];

/**
 * `--money-words` file → entries: one per line (blank lines and lines starting with `#` are skipped), or a JSON
 * array of strings. At most 500 entries of up to 64 characters.
 */
export function parseMoneyWords(text: string): { words: string[] } | { error: string } {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let words: string[];
  if (/^\s*\[/.test(t)) {
    let j: unknown;
    try { j = JSON.parse(t); } catch (e) { return { error: tr(`--money-words: не JSON: ${e instanceof Error ? e.message : String(e)}`, `--money-words: not JSON: ${e instanceof Error ? e.message : String(e)}`) }; }
    if (!Array.isArray(j) || j.some((x) => typeof x !== 'string')) return { error: tr('--money-words: нужен массив строк', '--money-words: expected an array of strings') };
    words = (j as string[]).map((x) => x.trim()).filter((x) => x !== '');
  } else {
    words = t.split(/\r?\n/).map((x) => x.trim()).filter((x) => x !== '' && !x.startsWith('#'));
  }
  if (words.length === 0) return { error: tr('--money-words: в файле нет ни одного слова', '--money-words: the file has no words') };
  if (words.length > 500) return { error: tr(`--money-words: слов ${words.length}, больше 500`, `--money-words: ${words.length} words, more than 500`) };
  const long = words.find((w) => w.length > 64 || w === '=');
  if (long !== undefined) return { error: tr(`--money-words: «${long.slice(0, 20)}» — пустое или длиннее 64 символов`, `--money-words: "${long.slice(0, 20)}" is empty or longer than 64 characters`) };
  return { words: [...new Set(words)] };
}
