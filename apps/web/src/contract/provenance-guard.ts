/**
 * U3-П2 (этап 7, критерий финала 3): СКВОЗНОЙ СТОРОЖ ПРОИСХОЖДЕНИЯ ЧИСЕЛ ВЫВОДА.
 *
 * Правило: у каждого числа в выводе команды `ops …` — интервал или законная причина точки (точное число из данных,
 * счётчик, эхо входа) — и источник. Раньше правило держалось ревью; здесь — машинная проверка конверта:
 *
 *   1. `numericLeaves(doc)` — все числа конверта с путём (индексы массивов → `[]`, ключи-словари → `*`);
 *   2. `autoCover` — формы происхождения, которые УЖЕ есть в выводах (новую не плодим, их узнаём):
 *        · сосед `<ключ>Ci` / `<ключ>CI` / `<ключ>Lo`+`<ключ>Hi` / `<ключ>Half` у числа `<ключ>`;
 *        · объект `{value|mean|perWeek|…, lo, hi}` или `{…, ci}` — число-значение с интервалом рядом;
 *        · края интервала: `lo`/`hi`/… внутри `ci`-подобного объекта или объекта со значением;
 *        · каноническая форма `provNum` (contract/output.schema.json `$defs/provNum`): `{value, ci | point, source}`;
 *   3. белый список (`provenance-whitelist.ts`) — законные точки с причиной у КАЖДОЙ строки и известные дыры
 *      (`kind: 'gap'`) с Б-номером. Число, не покрытое ни формой, ни списком, — провал сторожа.
 *
 * Чего сторож НЕ доказывает: что интервал ВЕРЕН (только что он есть), что источник назван верно, что сосед `ci`
 * относится к этому числу по смыслу (узнаётся по имени). Текст (Markdown/HTML страницы, строки отчёта) не разбирается —
 * числа внутри строк вне сторожа (см. docs/final-criteria.md, критерий 3).
 */

/** ключи-«значения»: в объекте с `lo`/`hi` или `ci` это число и есть оцениваемое */
export const VALUE_KEYS: ReadonlySet<string> = new Set(['value', 'mean', 'perWeek', 'est', 'estimate', 'point', 'median', 'delta', 'diff', 'p50', 'p95', 'share', 'rate', 'total', 'model', 'forecast']);
/** края интервала */
export const EDGE_KEYS: ReadonlySet<string> = new Set(['lo', 'hi', 'low', 'high', 'lower', 'upper', 'ciLo', 'ciHi']);
/** разброс рядом со значением (СО по повторам / стандартная ошибка) — форма «значение ± разброс» */
export const SPREAD_KEYS: ReadonlySet<string> = new Set(['sd', 'se']);
/** объект-интервал по имени ключа */
const CI_CONTAINER = /^(ci|CI|interval|pred|range|band|noise)$|Ci$|CI$|Interval$|Range$/;
/** причины законной точки в канонической форме `provNum.point` */
export const POINT_REASONS = ['exact', 'count', 'input', 'definition'] as const;
/** виды источника в канонической форме `provNum.source.kind` */
export const SOURCE_KINDS = ['measured', 'journal', 'assumption', 'computed', 'input'] as const;

export interface NumLeaf {
  /** нормализованный путь: `.result.perStation[].wq` */
  path: string;
  value: number;
  /** ключ числа (для `[]` — ключ массива) */
  key: string;
  /** объект, где лежит число (для элемента массива — undefined) */
  parent: Record<string, unknown> | undefined;
  /** ключ, под которым лежит `parent` (для правила «край внутри ci») */
  parentKey: string | undefined;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number';

/**
 * Ключ-словарь (id шага, человека, параметра, метрики) → `*`. Свои поля конверта — camelCase латиницей
 * (`leadP95`, `perStation`); всё прочее (кириллица, точки, двоеточия, `_`, `-`, цифры в начале, `@`) — словарь.
 * Словари с camelCase-ключами (id шага `reg`) перечислены в `MAP_CONTAINERS`.
 */
export const MAP_CONTAINERS: ReadonlySet<string> = new Set(['byStation', 'byPerson', 'byStep', 'byParam', 'byMetric', 'byKind', 'byTag', 'byCls', 'perParam', 'metrics', 'labels', 'people', 'display']);
const FIELD = /^[a-z][A-Za-z0-9]*$/;
/** поля конверта не camelCase: R (повторов) */
const FIELD_EXTRA: ReadonlySet<string> = new Set(['R']);
/** `parentKey` — ключ объекта-родителя; у элементов массива он с `[]` (словарём элемент массива не бывает) */
export function normKey(key: string, parentKey: string | undefined): string {
  if (parentKey !== undefined && MAP_CONTAINERS.has(parentKey)) return '*';
  if (/^v\d+$/.test(key)) return '*'; // id вариантов compare (v0, v1, …)
  return FIELD.test(key) || FIELD_EXTRA.has(key) ? key : '*';
}

export function numericLeaves(doc: unknown): NumLeaf[] {
  const out: NumLeaf[] = [];
  const walk = (x: unknown, path: string, key: string, parent: Record<string, unknown> | undefined, parentKey: string | undefined): void => {
    if (isNum(x)) { out.push({ path, value: x, key, parent, parentKey }); return; }
    if (Array.isArray(x)) { for (const v of x) walk(v, `${path}[]`, key, undefined, `${key}[]`); return; }
    if (isObj(x)) for (const [k, v] of Object.entries(x)) walk(v, `${path}.${normKey(k, key)}`, k, x, key);
  };
  walk(doc, '', '', undefined, undefined);
  return out;
}

const hasInterval = (o: unknown): boolean => o === null /* ДИ объявлен неизвестным (повторов < 2) — честная форма */
  || (isObj(o) && isNum(o['lo']) && isNum(o['hi']))
  || (isObj(o) && (o['lo'] === null || o['hi'] === null) && 'lo' in o && 'hi' in o)
  || (Array.isArray(o) && o.length === 2 && o.every(isNum));

/** Чем покрыто число по формам вывода; null — не покрыто. */
export function autoCover(l: NumLeaf): string | null {
  const p = l.parent;
  if (p === undefined) return null;
  const k = l.key;
  // каноническая форма provNum
  if (k === 'value' && isObj(p['source']) && typeof (p['source'] as Record<string, unknown>)['kind'] === 'string' && ('ci' in p ? hasInterval(p['ci']) : typeof p['point'] === 'string')) return 'provNum';
  // сосед-интервал по имени
  for (const s of ['Ci', 'CI', 'Interval', 'Range']) if (`${k}${s}` in p && hasInterval(p[`${k}${s}`])) return `сосед ${k}${s}`;
  if (isNum(p[`${k}Lo`]) && isNum(p[`${k}Hi`])) return `сосед ${k}Lo/${k}Hi`;
  if (isNum(p[`${k}Half`]) || isNum(p[`${k}HalfWidth`])) return `сосед ${k}Half`;
  if (isNum(p[`${k}Se`]) || isNum(p[`${k}Sd`])) return `сосед ${k}Se`;
  // значение ± разброс по повторам ({mean, sd} / {mean, se}); сам разброс — мера неопределённости
  // (у описания распределения прогона — `hist` рядом — sd о разбросе заявок, а не о точности среднего: не форма)
  const spreadObj = !('hist' in p) && isNum(p['mean']) && [...SPREAD_KEYS].some((x) => isNum(p[x]));
  if (k === 'mean' && spreadObj) return 'значение ± разброс';
  if (SPREAD_KEYS.has(k) && spreadObj) return 'разброс значения';
  if (/(Se|Sd)$/.test(k) && isNum(p[k.slice(0, -2)])) return 'разброс значения';
  // края
  if (EDGE_KEYS.has(k) && l.parentKey !== undefined && CI_CONTAINER.test(l.parentKey)) return 'край интервала';
  const objHasLoHi = (isNum(p['lo']) && isNum(p['hi'])) || (isNum(p['ciLo']) && isNum(p['ciHi']));
  if (EDGE_KEYS.has(k) && objHasLoHi && Object.keys(p).some((x) => VALUE_KEYS.has(x) && isNum(p[x]))) return 'край интервала';
  // ciLo/ciHi — ДИ разности (`diff`) в строке сравнения; остальные числа строки ими НЕ покрыты
  if (k === 'diff' && isNum(p['ciLo']) && isNum(p['ciHi'])) return 'значение с интервалом';
  // значение с интервалом рядом
  if (VALUE_KEYS.has(k) && k !== 'diff' && ((isNum(p['lo']) && isNum(p['hi'])) || ('ci' in p && hasInterval(p['ci'])))) return 'значение с интервалом';
  // U3-П2 (интеграция с U3-П1, money-trust): значение + `noise` {lo, hi} — 95 % по повторам; null (повторов < 2) — не форма
  if (VALUE_KEYS.has(k) && k !== 'diff' && isObj(p['noise']) && isNum((p['noise'] as Record<string, unknown>)['lo']) && isNum((p['noise'] as Record<string, unknown>)['hi'])) return 'значение с интервалом (noise)';
  return null;
}

/* ── белый список ───────────────────────────────────────────────────────── */

export type WhyKind =
  /** точное число из данных (счёт строк, сумма по журналу) — интервал не нужен */
  | 'exact'
  /** счётчик событий прогона/входа — целое, интервал ему не нужен по смыслу */
  | 'count'
  /** эхо входа или настройки (сид, R, окно, порог) — источник = вход */
  | 'input'
  /** служебное (код выхода, версия, бюджет, номер) — не вывод о бизнесе */
  | 'meta'
  /** описание распределения/ряда прогона (гистограмма, квантили одного прогона) — разброс виден из самой формы */
  | 'shape'
  /** часть числа, у которого интервал есть уровнем выше (разложение по причинам суммы с ДИ) */
  | 'part'
  /** ИЗВЕСТНАЯ ДЫРА: вывод без интервала/источника — с Б-номером; не законная точка */
  | 'gap';

export interface WhiteRow {
  /** команда (`meta.tool` без «ops »); `*` — любая */
  cmd: string;
  /** путь-шаблон: `*` — один сегмент, `**` — любые (`.result.**.n`) */
  path: string;
  kind: WhyKind;
  why: string;
  /** Б-номер (обязателен у `gap`) */
  b?: string;
  /** кто чинит (у `gap` от другого потока: «U3-П1 чинит») */
  owner?: string;
  /**
   * ревью U3-П2 (п.1): у широкой строки (`**`) — точный список путей, увиденных на кейсах; путь вне списка
   * строкой НЕ покрыт (новое число под широкой строкой сторож назовёт, а не пропустит молча)
   */
  only?: readonly string[];
}

/** путь-шаблон → RegExp: сегменты `.x`, `[]`; `*` — одно имя, `**` — что угодно */
export function pathRe(glob: string): RegExp {
  let s = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') { s += '.*'; i++; continue; }
    if (c === '*') { s += '[^.\\[\\]]+'; continue; }
    s += c.replace(/[.[\]()+?^$|\\{}]/g, '\\$&');
  }
  return new RegExp(`^${s}$`);
}

export interface GuardFinding { cmd: string; path: string; sample: number }
export interface GuardResult {
  /** не покрыто ни формой, ни списком */
  uncovered: GuardFinding[];
  /** путь → чем покрыт (для отчёта и таблицы инвентаризации) */
  covered: Map<string, string>;
  /** строки белого списка, которые сработали (индексы) */
  used: Set<number>;
  /** gap-строки, ВСЕ числа которых теперь покрыты формой — дыру закрыли, строку пора снять */
  closedGaps: Set<number>;
  /** gap-строки, сработавшие хоть раз НЕ покрытым числом */
  openGaps: Set<number>;
}

export function newGuardResult(): GuardResult {
  return { uncovered: [], covered: new Map(), used: new Set(), closedGaps: new Set(), openGaps: new Set() };
}

/** Проверить конверт команды `cmd` и сложить в `acc`. */
export function guardDoc(cmd: string, doc: unknown, rows: readonly WhiteRow[], acc: GuardResult = newGuardResult()): GuardResult {
  const res = rows.map((r): { test(p: string): boolean } | null => {
    if (r.cmd !== '*' && r.cmd !== cmd) return null;
    const re = pathRe(r.path);
    if (r.only === undefined) return re;
    const known = new Set(r.only);
    return { test: (p) => re.test(p) && known.has(p) };
  });
  const seenUncovered = new Set(acc.uncovered.map((u) => `${u.cmd} ${u.path}`));
  for (const l of numericLeaves(doc)) {
    const auto = autoCover(l);
    const idx = res.findIndex((re) => re !== null && re.test(l.path));
    if (auto !== null) {
      acc.covered.set(`${cmd} ${l.path}`, auto);
      if (idx >= 0 && rows[idx]!.kind === 'gap' && !acc.openGaps.has(idx)) acc.closedGaps.add(idx);
      continue;
    }
    if (idx >= 0) {
      acc.used.add(idx);
      acc.covered.set(`${cmd} ${l.path}`, `${rows[idx]!.kind}: ${rows[idx]!.why}`);
      if (rows[idx]!.kind === 'gap') { acc.openGaps.add(idx); acc.closedGaps.delete(idx); }
      continue;
    }
    const key = `${cmd} ${l.path}`;
    if (!seenUncovered.has(key)) { seenUncovered.add(key); acc.uncovered.push({ cmd, path: l.path, sample: l.value }); }
  }
  return acc;
}
