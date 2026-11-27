/**
 * Поиск в Справочнике (ревью С3, 06.11): подстрока без словоформ не находила «противоречия»
 * по запросу «противоречие». Каждое слово запроса ищется отдельно (все должны найтись):
 *  - у кириллического слова от 7 букв отрезается 2 буквы окончания, у 6-буквенного — 1
 *    (основа не короче 5 букв: «отказы» → «отказ», «дорога» → «дорог», «противоречие» → «противореч»);
 *  - совпадение — только С НАЧАЛА слова текста (ревью: «отка» находило «обработка», «моде» — «взаимодействия»);
 *  - однобуквенные слова запроса («c» в «Erlang C», «N − 1») не условие — иначе совпадает всё;
 *    если запрос из них одних — ищется вся фраза подстрокой, как раньше.
 * Латиница и числа не режутся. «ё» и «е» не различаются.
 */
const CYR = /^[а-яё-]+$/;
const LETTER = /[a-zа-яё0-9]/;

const norm = (s: string): string => s.toLowerCase().replace(/ё/g, 'е');

export function searchStems(query: string): string[] {
  return norm(query).split(/\s+/).filter((w) => w.length > 1)
    .map((w) => (CYR.test(w) && w.length >= 7 ? w.slice(0, -2) : CYR.test(w) && w.length === 6 ? w.slice(0, -1) : w));
}

/** `s` встречается в `h` с начала слова (перед ним — начало текста или не буква/цифра). */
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
