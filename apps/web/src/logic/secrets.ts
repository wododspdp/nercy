/**
  * Secret detector: used by the cyber layer, by the import of ALL layers (a protective refusal
  * before discarding) and by message texts (redaction). The value is never returned — only the kind of finding.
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
    // `\b` in JS without the `u` flag does not see a boundary next to Cyrillic — the boundary is given explicitly
    // "=" is an assignment, any value; ":" — only if the value looks like a password (a digit or a symbol), otherwise it is just information
  ['пароль в тексте', /(?:^|[^\p{L}\p{N}_])(?:pass(?:word)?|пароль|pwd|secret|token|api[_-]?key)\s*(?:=\s*\S{4,}|:\s*(?=\S*[\p{N}!@#$%^&*])\S{4,})/iu],
];

/** A long "random" chunk: ≥ 24 characters from the token alphabet, with both letters and digits, high entropy. */
function highEntropy(s: string): boolean {
    // a token in brackets, in « » quotes, with a trailing dot or after "crm:" — strip the punctuation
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

/** What exactly in the string looks like a secret (null — nothing). The value is never returned — only the kind. */
export function looksLikeSecret(s: string): string | null {
  for (const [what, re] of SECRET_PATTERNS) if (re.test(s)) return what;
  return highEntropy(s) ? 'длинная случайная строка (похоже на токен или ключ)' : null;
}

/** Exact patterns only (without the "long random string"). */
export function looksLikeSecretByPattern(s: string): string | null {
  for (const [what, re] of SECRET_PATTERNS) if (re.test(s)) return what;
  return null;
}

/** A string of id characters: Latin letters, digits, `_ . : -`. */
const ID_CHARS = /^[A-Za-z0-9_.:-]+$/;

/**
  * Secret in an id: finding ids are assembled by the system (`cyber-<rule>_<nodes>`), while system and node ids
  * are written by a person — long, hyphenated, with digits ("warehouse-receiving-dock-2", UUID); the "random string" check on the whole id
  * mistook them for a token. The check: exact patterns — on the whole id; "random string" — on each chunk between
  * `_ . : -`. A token of 24+ characters without separators is caught anywhere in the id; a token cut by separators into
  * chunks shorter than 24 is not (a residual risk).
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
  * Text shown to a person (message, summary, "discarded" reason): what looks like a secret becomes "[скрыто]" ("[redacted]"); a whole text
  * matching the exact patterns (the "password: …" pattern spanning words) is redacted entirely. A word made of id characters follows the id rule.
 */
export function redactSecrets(text: string): string {
  const bad = (p: string): boolean => (ID_CHARS.test(p) ? looksLikeSecretInId(p) : looksLikeSecret(p)) !== null;
  const parts = text.split(/([\s«»"',;()]+)/);
  if (!parts.some(bad) && looksLikeSecretByPattern(text) === null) return text;
  const out = parts.map((p) => (bad(p) ? '[скрыто]' : p)).join('');
  return looksLikeSecretByPattern(out) === null ? out : '(текст скрыт: похоже на секрет)';
}

/**
  * First secret-like place in a value (strings and object keys, recursively): path and kind, WITHOUT the value; none — null.
  * `idLike(path)` — id paths: a value made of id characters follows the id rule. A secret key is not included in the path (the path
  * goes into the refusal text) — the path stops at the parent.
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

/** Id paths of "Registry" and "Systems" records: id of a finding and of its place, system/interface id, interface ends and node. */
export const ID_PATHS: (path: string) => boolean = (p) => p === 'id' || p === 'from' || p === 'to' || p === 'node' || /^protocol\.where\[\d+\]$/.test(p);

/**
  * "Registry" and "Systems" layers (models go to git, and purging a secret from history is expensive): the value of a layer
  * field (the record's JSON text or a primitive) → first secret-like place. The field name (`finding:<id>`, `system:<id>`) and
  * id paths follow the id rule, everything else is checked in full.
 */
// + "lenses": the name of a side node is free text that goes into export and git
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
