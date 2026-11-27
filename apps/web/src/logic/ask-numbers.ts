/**
 * U3-П10 (этап 13): числа в тексте и в JSON — детерминированно, без LLM.
 *
 * Зачем: правило «LLM не считает и не подставляет числа» держит не просьба в промпте, а сверка после LLM:
 * каждое число в собранной команде должно буквально стоять в реплике владельца (или в модели / выводе прошлого
 * шага — по ссылке), каждое число в пересказе — в JSON-выводе команды (`ask-plan.ts`, `ask-retell.ts`).
 */

/** число в тексте: как написано, значение, позиция; `pct` — сразу за ним «%» */
/** `kind`: num — обычное число; date — часть «12.11.2026»; time — часть «9:00»; glued — цифры, слитые с латиницей/буквой («R100», «3x», «40min») */
export type TextNumberKind = 'num' | 'date' | 'time' | 'glued';
export interface TextNumber { raw: string; value: number; decimals: number; signed: boolean; pct: boolean; index: number; end: number; kind: TextNumberKind }

/** режим разбора: `source` — реплика владельца как источник (слитое с буквами — не число); `strict` — текст LLM (слитое — число, если слово не идентификатор из `idents`) */
export interface ExtractOpts { strict?: boolean; idents?: ReadonlySet<string> }

/** пробелы-разделители тысяч: обычный, неразрывный (0xA0), узкий неразрывный (0x202F) — кодами, не литералом */
const SP = ' ' + String.fromCharCode(0xa0) + String.fromCharCode(0x202f);
const NUM_RE = new RegExp(`(\\d{1,3}(?:[${SP}]\\d{3})+(?!\\d)|\\d+)(?:[.,](\\d+))?`, 'gu');
const SP_RE = new RegExp(`[${SP}]`, 'gu');
const PCT_RE = new RegExp(`^[${SP}]?%`, 'u');

/**
 * Числа в тексте. Не число: цифры внутри идентификатора (`mech3`, `L005` — слева буква/цифра/подчёркивание).
 * Минус — знак, только если перед ним не цифра/буква (`12–21` — диапазон: 12 и 21, оба положительные).
 * Разделитель тысяч — пробел (в т. ч. неразрывный) и ровно 3 цифры (`1 200`); дробь — точка или запятая;
 * `12.11.2026` — три целых, не дробь.
 */
export function extractNumbers(text: string, opts: ExtractOpts = {}): TextNumber[] {
  const out: TextNumber[] = [];
  const re = new RegExp(NUM_RE.source, NUM_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const prev = start > 0 ? text[start - 1]! : '';
    const word = (): string => {
      let a = start; let b = start + m![0].length;
      while (a > 0 && /[\p{L}\p{N}_-]/u.test(text[a - 1]!)) a--;
      while (b < text.length && /[\p{L}\p{N}_]/u.test(text[b]!)) b++;
      return text.slice(a, b);
    };
    const gluedLeft = /[\p{L}\p{N}_]/u.test(prev);
    const gluedRight = /^[A-Za-z_]/.test(text.slice(start + m[0].length, start + m[0].length + 1));
    if (gluedLeft || gluedRight) {
      // хвост идентификатора (`mech3`, `L005`) или слитое с латиницей (`3x`, `40min`, `R100`)
      if (!opts.strict || /^[\p{N}]/u.test(prev) || /^[pP]\d{1,3}$/.test(word()) || (opts.idents?.has(word()) ?? false)) { if (gluedLeft) continue; else { re.lastIndex = start + m[0].length; continue; } }
      const digits = m[0].replace(SP_RE, '').replace(',', '.');
      const v = Number(digits);
      if (Number.isFinite(v)) out.push({ raw: m[0], value: v, decimals: m[2]?.length ?? 0, signed: false, pct: false, index: start, end: start + m[0].length, kind: 'glued' });
      continue;
    }
    // дата / версия «12.11.2026»: каждая группа — отдельное целое
    const dotted = /^\d+(?:\.\d+){2,}/.exec(text.slice(start));
    if (dotted) {
      let p = start;
      for (const g of dotted[0].split('.')) {
        out.push({ raw: g, value: Number(g), decimals: 0, signed: false, pct: false, index: p, end: p + g.length, kind: 'date' });
        p += g.length + 1;
      }
      re.lastIndex = start + dotted[0].length;
      continue;
    }
    const intPart = m[1]!;
    const frac = m[2];
    const end = start + m[0].length;
    // время «9:00»: и часы, и минуты — части времени, не самостоятельные числа
    const isTime = prev === ':' || (/^:\d\d/.test(text.slice(start + intPart.length, start + intPart.length + 3)) && frac === undefined);
    let signed = false;
    let s = start;
    if (prev === '-' || prev === '−') {
      const prev2 = start > 1 ? text[start - 2]! : '';
      if (!/[\p{L}\p{N}_)]/u.test(prev2)) { signed = true; s = start - 1; }
    }
    const v = Number(intPart.replace(SP_RE, '') + (frac !== undefined ? '.' + frac : ''));
    if (!Number.isFinite(v)) continue;
    out.push({ raw: text.slice(s, end), value: signed ? -v : v, decimals: frac?.length ?? 0, signed, pct: PCT_RE.test(text.slice(end, end + 3)), index: s, end, kind: isTime ? 'time' : 'num' });
  }
  return out;
}

/** значение строки-аргумента как числа (точка или запятая; знак); не число — null */
export function parseArgNumber(s: string): number | null {
  const t = s.trim().replace('−', '-').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

export const sameNumber = (a: number, b: number): boolean => a === b || Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));

/** лист JSON-документа: путь `a.b[2].c`, родитель и ключ (для поиска интервала рядом) */
export interface JsonLeaf { path: string; value: number; parent: Record<string, unknown> | unknown[]; key: string | number }
export interface JsonTextLeaf { path: string; text: string }

/** все числовые листы и все строки (строки — отдельно: числа в готовом тексте вывода, `markdown` отчёта и т. п.) */
export function jsonLeaves(doc: unknown): { nums: JsonLeaf[]; texts: JsonTextLeaf[] } {
  const nums: JsonLeaf[] = [];
  const texts: JsonTextLeaf[] = [];
  const visit = (parent: Record<string, unknown> | unknown[], key: string | number, v: unknown, path: string): void => {
    if (typeof v === 'number') { if (Number.isFinite(v)) nums.push({ path, value: v, parent, key }); return; }
    if (typeof v === 'string') { texts.push({ path, text: v }); return; }
    walk(v, path);
  };
  const walk = (o: unknown, path: string): void => {
    if (Array.isArray(o)) { o.forEach((v, i) => { visit(o, i, v, `${path}[${i}]`); }); return; }
    if (o !== null && typeof o === 'object') {
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) visit(o as Record<string, unknown>, k, v, path === '' ? k : `${path}.${k}`);
    }
  };
  walk(doc, '');
  return { nums, texts };
}

const PATH_RE = /^[\p{L}\p{N}_$-]+(?:\.[\p{L}\p{N}_$-]+|\[\d+\])*$/u;
export const isJsonPath = (p: string): boolean => PATH_RE.test(p);

/** значение по пути `a.b[2].c` (тот же синтаксис, что `jsonLeaves`); нет пути — undefined */
export function getPath(doc: unknown, path: string): unknown {
  if (!PATH_RE.test(path)) return undefined;
  let cur: unknown = doc;
  for (const part of path.match(/[^.[\]]+|\[\d+\]/gu) ?? []) {
    if (cur === null || typeof cur !== 'object') return undefined;
    if (part.startsWith('[')) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[Number(part.slice(1, -1))];
    } else {
      if (Array.isArray(cur) || !Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
      cur = (cur as Record<string, unknown>)[part];
    }
  }
  return cur;
}

/** лист по пути — с родителем (для интервала); не число — null */
export function leafAt(doc: unknown, path: string): JsonLeaf | null {
  const v = getPath(doc, path);
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const m = /^(.*?)(?:\.([^.[\]]+)|\[(\d+)\])$/u.exec(path);
  const parentPath = m ? m[1]! : '';
  const key: string | number = m ? (m[2] ?? Number(m[3])) : path;
  const parent = parentPath === '' ? doc : getPath(doc, parentPath);
  if (parent === null || typeof parent !== 'object') return null;
  return { path, value: v, parent: parent as Record<string, unknown>, key };
}

/** интервал рядом с числом в выводе: `{lo, hi}` или полуширина `±` */
export type Interval = { lo: number; hi: number } | { pm: number; se?: boolean };

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ciObj = (v: unknown): { lo: number; hi: number } | null => {
  if (Array.isArray(v) && v.length === 2 && num(v[0]) && num(v[1])) return { lo: v[0], hi: v[1] };
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (num(o['lo']) && num(o['hi'])) return { lo: o['lo'], hi: o['hi'] };
  }
  return null;
};

/** ключи, которые САМИ — границы интервала (их цитировать можно без пары) */
const BOUND_KEY = /^(lo|hi|ciLo|ciHi|low|high|hw)$|(Lo|Hi|Se|Hw|HalfWidth)$/;

/**
 * Соглашения вывода ops об интервалах (contract/output.schema.json, кейсы docs/cases/*\/out):
 * `<x>Ci: {lo,hi}` (departments), `diff` + `ciLo/ciHi` (compare), `<x>Lo/<x>Hi`, `<x>Se` / `<x>Hw` — полуширина,
 * у `value`/`mean`/`estimate` — соседние `lo/hi`, `ci` или `hw`.
 */
export function intervalOf(leaf: JsonLeaf): Interval | null {
  if (Array.isArray(leaf.parent) || typeof leaf.key !== 'string') return null;
  const p = leaf.parent;
  const k = leaf.key;
  if (BOUND_KEY.test(k)) return null;
  const ci = ciObj(p[`${k}Ci`]) ?? ciObj(p[`${k.replace(/Rate$/, '')}Ci`]); // hitRate ↔ hitCi
  if (ci) return ci;
  if (num(p[`${k}Lo`]) && num(p[`${k}Hi`])) return { lo: p[`${k}Lo`] as number, hi: p[`${k}Hi`] as number };
  if (k === 'diff' && num(p['ciLo']) && num(p['ciHi'])) return { lo: p['ciLo'], hi: p['ciHi'] };
  if (num(p[`${k}Se`])) return { pm: p[`${k}Se`] as number, se: true }; // стандартная ошибка — не 95 % полуширина, так и подписывается
  for (const pm of [`${k}Hw`, `${k}HalfWidth`]) if (num(p[pm])) return { pm: p[pm] as number };
  if (k === 'value' || k === 'mean' || k === 'estimate') {
    if (num(p['lo']) && num(p['hi'])) return { lo: p['lo'], hi: p['hi'] };
    if (num(p['hw'])) return { pm: p['hw'] };
  }
  const c = ciObj(p['ci']); // `coverage` + `ci` и т. п.: общий интервал объекта — у любого его числа, кроме счётчиков
  if (c && !/^(n|count|reps|replications|hits|total|windows)$/.test(k)) return c;
  return null;
}

/** граница интервала (`lo`/`hi`, `ciLo`/`ciHi`, `<x>Lo`/`<x>Hi`) → значение парной границы; не граница — null */
export function boundPartner(leaf: JsonLeaf): number | null {
  if (Array.isArray(leaf.parent) || typeof leaf.key !== 'string') return null;
  const p = leaf.parent;
  const k = leaf.key;
  const pair: Record<string, string> = { lo: 'hi', hi: 'lo', low: 'high', high: 'low', ciLo: 'ciHi', ciHi: 'ciLo' };
  const other = pair[k] ?? (k.endsWith('Lo') ? k.slice(0, -2) + 'Hi' : k.endsWith('Hi') ? k.slice(0, -2) + 'Lo' : undefined);
  return other !== undefined && num(p[other]) ? p[other] as number : null;
}

/**
 * Записанное число соответствует значению вывода, если это его округление до написанных знаков
 * (`61,99` ← 61.988…), знак — буквально (без минуса — только неотрицательное: «−2,08» ← −2.08, но «2,08» ← −2.08 — нет),
 * у «N %» — ещё и доля ×100 (`17 %` ← 0.1702).
 */
export function writtenMatches(t: Pick<TextNumber, 'value' | 'decimals' | 'signed' | 'pct'>, v: number): boolean {
  const tol = 0.5 * 10 ** -t.decimals + 1e-9;
  const cands = t.pct ? [v, v * 100] : [v];
  for (const c of cands) {
    // без явного минуса — только неотрицательное значение: «выросло на 2,08» при −2,08 не пройдёт (направление не перевернуть)
    if (!t.signed && c < -tol) continue;
    if (Math.abs(c - t.value) <= tol) return true;
  }
  return false;
}

/** формат числа для пересказа: детерминированно, по-русски (запятая, минус «−»), ≈ 3 значащие цифры */
export function fmtNumber(v: number): string {
  const a = Math.abs(v);
  const d = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : a === 0 ? 0 : Math.min(6, 2 - Math.floor(Math.log10(a)));
  const s = a.toFixed(d).replace('.', ',');
  return (v < 0 && Number(a.toFixed(d)) !== 0 ? '−' : '') + s;
}

/**
 * Числа, которые `extractNumbers` не видит: словами-множителями и долями («вдвое», «на треть», «в три раза»,
 * «половина»), цифрами не-ASCII («３０», «٣», «½»). В тексте LLM это — посчитанное или подставленное число,
 * сверить с выводом нельзя → текст отклоняется. Порядковые («третий курьер») — не числа.
 */
const NUMBER_WORDS = /(?<![\p{L}])(вдвое|втрое|вчетверо|впятеро|вшестеро|вдесятеро|полтора|полторы|половин\p{L}*|трет(?:ь|и|ью)|четверт(?:ь|и|ью)|(?:в|на)\s+(?:два|две|три|четыре|пять|шесть|семь|восемь|девять|десять|сто)\s+раз\p{L}*|(?:одн[аиу]|две|три|четыре|пять)\s+(?:трет\p{L}*|четверт\p{L}*|пят\p{L}*|десят\p{L}*))(?![\p{L}])/giu;
export function hiddenNumbers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(NUMBER_WORDS)) out.push(m[0]);
  for (const m of text.matchAll(/[\p{Nd}\p{No}\p{Nl}]/gu)) if (!/[0-9]/.test(m[0])) out.push(m[0]);
  return out;
}
