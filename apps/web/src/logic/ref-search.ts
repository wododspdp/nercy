/**
 * Search in the Reference: a plain substring without word forms did not find «противоречия»
 * for the query «противоречие». Each query word is searched separately (all must be found):
 *  - a Cyrillic word of 7+ letters loses 2 ending letters, a 6-letter one loses 1
 *    (the stem is at least 5 letters: «отказы» → «отказ», «дорога» → «дорог», «противоречие» → «противореч»);
 *  - a match counts only AT THE START of a text word («отка» used to find «обработка», «моде» — «взаимодействия»);
 *  - one-letter query words ("c" in "Erlang C", "N − 1") are not a condition — otherwise everything matches;
 *    if the query consists only of them, the whole phrase is searched as a substring, as before.
 * Latin words and numbers are not trimmed. «ё» and «е» are not distinguished.
 */
const CYR = /^[а-яё-]+$/;
const LETTER = /[a-zа-яё0-9]/;

const norm = (s: string): string => s.toLowerCase().replace(/ё/g, 'е');

export function searchStems(query: string): string[] {
  return norm(query).split(/\s+/).filter((w) => w.length > 1)
    .map((w) => (CYR.test(w) && w.length >= 7 ? w.slice(0, -2) : CYR.test(w) && w.length === 6 ? w.slice(0, -1) : w));
}

/** `s` occurs in `h` at the start of a word (preceded by the start of the text or a non-letter/non-digit). */
function atWordStart(h: string, s: string): boolean {
  for (let i = h.indexOf(s); i !== -1; i = h.indexOf(s, i + 1)) {
    if (i === 0 || !LETTER.test(h[i - 1]!)) return true;
  }
  return false;
}

export function refMatches(haystack: string, query: string): boolean {
  const q = norm(query).trim();
  if (q === '') return true;
  const h = norm(haystack);
  const stems = searchStems(q);
  if (stems.length === 0) return h.includes(q);
  return stems.every((s) => atWordStart(h, s));
}
