/**
 * Детектор секретов (перенесён из кибер-слоя 01.10): им пользуются кибер-слой, импорт ВСЕХ слоёв (защитный отказ
 * перед отбрасыванием) и тексты сообщений (скрытие). Значение не возвращается — только вид находки.
 */
const SECRET_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['ключ OpenAI/Anthropic-подобный', /\bsk-[A-Za-z0-9_-]{16,}/],
  ['токен GitHub', /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ['ключ AWS', /\bAKIA[0-9A-Z]{16}\b/],
  ['ключ Google API', /\bAIza[0-9A-Za-z_-]{30,}/],
  ['токен Slack', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['токен Telegram-бота', /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/],
  ['закрытый ключ', /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----/],
  ['токен Bearer', /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/],
  ['токен в адресе', /[?&][\w-]*(?:token|key|secret|sig|signature|password|pass)[\w-]*=[^\s&]{6,}/i],
  ['hex-ключ', /(?:^|[^0-9a-fA-F])[0-9a-fA-F]{32,}(?![0-9a-fA-F])/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['строка подключения с паролем', /[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:[^\s@/]+@/i],
  // `\b` в JS без флага `u` не видит границу у кириллицы — граница задана явно
  // «=» — присваивание, значение любое; «:» — только если значение похоже на пароль (цифра или знак), иначе это сведения
  ['пароль в тексте', /(?:^|[^\p{L}\p{N}_])(?:pass(?:word)?|пароль|pwd|secret|token|api[_-]?key)\s*(?:=\s*\S{4,}|:\s*(?=\S*[\p{N}!@#$%^&*])\S{4,})/iu],
];

/** Длинный «случайный» кусок: ≥ 24 символа из алфавита токенов, есть и буквы, и цифры, высокая энтропия. */
function highEntropy(s: string): boolean {
  // ревью: токен в скобках, «ёлочках», с точкой в конце или после «crm:» — отделяем пунктуацию
  for (const w of s.split(/[^A-Za-z0-9+/=_-]+/)) {
    if (w.length < 24 || !/^[A-Za-z0-9+/=_-]+$/.test(w) || !/[0-9]/.test(w) || !/[A-Za-z]/.test(w)) continue;
    const c = new Map<string, number>();
    for (const ch of w) c.set(ch, (c.get(ch) ?? 0) + 1);
    let h = 0;
    for (const k of c.values()) { const p = k / w.length; h -= p * Math.log2(p); }
    if (h >= 4) return true;
  }
  return false;
}

/** Что именно в строке похоже на секрет (null — не похоже). Значение не возвращается — только вид. */
export function looksLikeSecret(s: string): string | null {
  for (const [what, re] of SECRET_PATTERNS) if (re.test(s)) return what;
  return highEntropy(s) ? 'длинная случайная строка (похоже на токен или ключ)' : null;
}

/** Только точные шаблоны (без «длинной случайной строки»). */
export function looksLikeSecretByPattern(s: string): string | null {
  for (const [what, re] of SECRET_PATTERNS) if (re.test(s)) return what;
  return null;
}

/** Строка из символов id: латиница, цифры, `_ . : -`. */
const ID_CHARS = /^[A-Za-z0-9_.:-]+$/;

/**
 * Секрет в id (ревью 01.10, раунды 1–5): id находок собирает система (`cyber-<правило>_<узлы>`), id систем и узлов
 * пишет человек — длинные, через дефис, с цифрами («warehouse-receiving-dock-2», UUID); «случайная строка» по id целиком
 * ложно принимала их за токен. Проверка: точные шаблоны — по id целиком, «случайная строка» — по каждому куску между
 * `_ . : -`. Токен длиной от 24 знаков без разделителей ловится в любом месте id; токен, разрезанный разделителями на
 * куски короче 24, — нет (остаточный риск, docs/plans/rationale-owner-answers-1001.md).
 */
export function looksLikeSecretInId(s: string): string | null {
  const p = looksLikeSecretByPattern(s);
  if (p !== null) return p;
  for (const piece of s.split(/[_.:-]+/)) {
    const w = looksLikeSecret(piece);
    if (w !== null) return w;
  }
  return null;
}

/**
 * Текст для показа человеку (сообщение, сводка, причина «отброшено»): похожее на секрет — «[скрыто]»; текст целиком —
 * по точным шаблонам (шаблон «пароль: …» на стыке слов) — скрыт целиком. Слово из символов id — по правилу id.
 */
export function redactSecrets(text: string): string {
  const bad = (p: string): boolean => (ID_CHARS.test(p) ? looksLikeSecretInId(p) : looksLikeSecret(p)) !== null;
  const parts = text.split(/([\s«»"',;()]+)/);
  if (!parts.some(bad) && looksLikeSecretByPattern(text) === null) return text;
  const out = parts.map((p) => (bad(p) ? '[скрыто]' : p)).join('');
  return looksLikeSecretByPattern(out) === null ? out : '(текст скрыт: похоже на секрет)';
}

/**
 * Первое похожее на секрет место в значении (строки и ключи объектов, вглубь): путь и вид, БЕЗ значения; нет — null.
 * `idLike(path)` — пути id: значение из символов id — по правилу id. Ключ-секрет не входит в путь (ревью 01.10: путь
 * шёл в текст отказа) — путь до родителя.
 */
export function findSecret(x: unknown, idLike: (path: string) => boolean = () => false, path = ''): { path: string; what: string } | null {
  if (typeof x === 'string') {
    const what = idLike(path) && ID_CHARS.test(x) ? looksLikeSecretInId(x) : looksLikeSecret(x);
    return what === null ? null : { path, what };
  }
  if (Array.isArray(x)) {
    for (let i = 0; i < x.length; i++) { const r = findSecret(x[i], idLike, `${path}[${i}]`); if (r !== null) return r; }
    return null;
  }
  if (x !== null && typeof x === 'object') {
    for (const [k, v] of Object.entries(x)) {
      const kw = looksLikeSecret(k);
      if (kw !== null) return { path, what: `ключ поля — ${kw}` };
      const r = findSecret(v, idLike, path === '' ? k : `${path}.${k}`);
      if (r !== null) return r;
    }
  }
  return null;
}

/** Пути id у записей «Реестра» и «Систем»: id находки и её места, id системы/интерфейса, концы и узел интерфейса. */
export const ID_PATHS: (path: string) => boolean = (p) => p === 'id' || p === 'from' || p === 'to' || p === 'node' || /^protocol\.where\[\d+\]$/.test(p);

/**
 * Слои «Реестр» и «Системы» (владелец 01.10: модели уходят в git, секрет в истории вычищать дорого): значение поля
 * слоя (JSON-текст записи или примитив) → первое похожее на секрет место. Имя поля (`finding:<id>`, `system:<id>`) и
 * пути id — по правилу id, остальное — полностью.
 */
// И5 (ревью MED): + «lenses» — название бокового узла это свободный текст, он уходит в экспорт и git
export const SECRET_GUARDED_NS = ['registry', 'systems', 'lenses'] as const;
export function layerFieldSecret(field: string, v: unknown): { path: string; what: string } | null {
  const kw = ID_CHARS.test(field) ? looksLikeSecretInId(field) : looksLikeSecret(field);
  if (kw !== null) return { path: '', what: `имя поля — ${kw}` };
  if (typeof v === 'string') {
    let parsed: unknown;
    try { parsed = JSON.parse(v); } catch { return findSecret(v); }
    if (parsed !== null && typeof parsed === 'object') return findSecret(parsed, ID_PATHS);
    return findSecret(v);
  }
  return null;
}
