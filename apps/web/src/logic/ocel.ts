/**
 * Фаза 7 «Ядро-2» (§3в.2 плана): объектная модель событий — OCEL 2.0.
 *
 * Объекты разных типов (заявка, груз, документ, платёж, консоль, сделка…),
 * связи объект ↔ объект с квалификатором, события, касающиеся нескольких
 * объектов. Три потока — работа, данные, деньги (нейтрально, решение владельца 29.09) — задаются
 * типом объекта (`flow`). Прежнее `material` читается как алиас `work`.
 *
 * Здесь: разбор OCEL 2.0 JSON (allow-list, мусор — громко, id сохраняются),
 * выгрузка без потерь (круг import → export → import — то же), свёртки по
 * связанным объектам («ТНВТ консоли = Σ ТНВТ сделок») с порогами на двух
 * уровнях, маршрут по id случая (варианты).
 *
 * Плюс импорт CSV (ниже). Не здесь (записано): связи формул переменных по
 * объектам (область «объект» в движке переменных), замер на 17 МБ данных sales-team case
 * (test-data — только с твоего «да»).
 *
 * Время сравнивается МОМЕНТОМ (`ms`), не строкой: «09:00+03:00» раньше «07:00Z»
 * (ревью фазы 7, HIGH).
 */

import { parseCsvReport, detectDelimiter } from './import-log.js';
import { canonicalJson, dedupeById, overThreshold } from './import-config.js';

export type OcelAttrType = 'string' | 'float' | 'integer' | 'boolean' | 'time';
export type Flow = 'work' | 'data' | 'money';

export interface OcelType { name: string; attributes: Array<{ name: string; type: OcelAttrType }>; flow?: Flow }
export interface OcelRel { objectId: string; qualifier: string }
/** `time` необязателен: без него — значение «всегда» (круг импорт → выгрузка его не добавляет) */
export interface OcelObjAttr { name: string; time?: string; value: string | number | boolean }
export interface OcelObject { id: string; type: string; attributes: OcelObjAttr[]; relationships: OcelRel[] }
export interface OcelEvent {
  id: string;
  type: string;
  time: string;
  attributes: Array<{ name: string; value: string | number | boolean }>;
  relationships: OcelRel[];
}
export interface Ocel { objectTypes: OcelType[]; eventTypes: OcelType[]; objects: OcelObject[]; events: OcelEvent[] }

/* ───────────── разбор ───────────── */

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const TYPES: readonly OcelAttrType[] = ['string', 'float', 'integer', 'boolean', 'time'];
const FLOWS: readonly Flow[] = ['work', 'data', 'money'];
/** Алиасы прежних имён потоков (В7: живут до паритета, потом удаляются). */
const FLOW_ALIAS: Readonly<Record<string, Flow>> = { material: 'work' };

function str(x: unknown, where: string): string {
  if (typeof x !== 'string' || x === '') throw new Error(`OCEL: ${where} — нужна непустая строка`);
  return x;
}
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|z|[+-]\d{2}(?::?\d{2})?)?)?$/;
/**
 * Ревью ФИНАЛА-3: ISO 8601 допускает пояс «±hh» (Date.parse его не понимает — приводим к «±hh:00») и строчную «z»
 * (понимает). Время БЕЗ пояса — UTC (Date.parse взял бы пояс машины: результат зависел бы от компьютера).
 */
export const hasZone = (t: string): boolean => !/[T ]\d{2}:\d{2}/.test(t) || /(Z|z|[+-]\d{2}(?::?\d{2})?)$/.test(t);
const norm = (t: string): string => (hasZone(t) ? t : `${t}Z`).replace(/([+-]\d{2})$/, (_m, h: string) => (/[T ]\d{2}:\d{2}/.test(t) ? `${h}:00` : h));

/** Строгое ISO 8601 (ревью: `Date.parse` пропускал «1», «Sep 1 2026», «2026-02-30»). */
export function isIsoTime(t: string): boolean {
  const m = ISO.exec(t);
  if (m === null || Number.isNaN(Date.parse(norm(t)))) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

/** Момент времени, мс — для сравнения (строки с разными поясами строкой не сравниваются). */
export const ms = (t: string): number => Date.parse(norm(t));

/**
 * Исполнитель из значения атрибута (ревью ФИНАЛА-3): строка — без пробелов по краям; число — его строка
 * (номер сотрудника — тоже исполнитель); да/нет и прочее — пусто («false» исполнителем не бывает).
 */
export function actorValue(v: string | number | boolean | undefined): string {
  if (typeof v === 'string') return v.trim();
  return typeof v === 'number' ? String(v) : '';
}

function time(x: unknown, where: string, report: OcelImportReport | null = null): string {
  const t = str(x, where);
  if (!isIsoTime(t)) throw new Error(`OCEL: ${where} — «${t}» не время ISO 8601`);
  if (report !== null && !hasZone(t)) report.timesWithoutZone++;
  return t;
}

/** allow-list полей: незнакомое поле — громко (молча выбросить = потерять при круге). Режим «отчёт» — игнор и счёт. */
function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], where: string, report: OcelImportReport | null = null): void {
  for (const k of Object.keys(o)) {
    if (allowed.includes(k)) continue;
    if (report !== null) { dropped(report, `незнакомое поле «${k}» в ${where.replace(/\[\d+\]/g, '[]')} — пропущено`, `${where}.${k}`); continue; }
    throw new Error(`OCEL: ${where} — незнакомое поле «${k}» (молча не выбрасываю)`);
  }
}
/**
 * «Всё или ничего» → локально (решение владельца 01.10, docs/plans/rationale-local-refusals.md): в режиме «отчёт»
 * дефект одной записи отбрасывает ЭТУ запись (или поле), вид — в `report.dropped`, примеры — в `droppedExamples`.
 */
function dropped(report: OcelImportReport, kind: string, example: string): void {
  report.dropped[kind] = (report.dropped[kind] ?? 0) + 1;
  if (report.droppedExamples.length < 5) report.droppedExamples.push(`${kind}: ${example.length > 120 ? `${example.slice(0, 120)}…` : example}`);
}
/** Отказ, который и в режиме «отчёт» роняет вход целиком (спорный класс: целостность ссылок — вопрос владельцу). */
class OcelIntegrityError extends Error {}
/** Режим «отчёт»: запись с дефектом — отброшена (вид — в отчёте); строгий режим и отказы целостности — громко. */
function lenient<T>(report: OcelImportReport | null, kind: string, fn: () => T): T | null {
  if (report === null) return fn();
  try {
    return fn();
  } catch (e) {
    if (e instanceof OcelIntegrityError) throw e;
    dropped(report, kind, e instanceof Error ? e.message.replace(/^OCEL: /, '') : String(e));
    return null;
  }
}
function val(x: unknown, where: string): string | number | boolean {
  if (typeof x === 'string' || typeof x === 'boolean') return x;
  if (typeof x === 'number' && Number.isFinite(x)) return x;
  throw new Error(`OCEL: ${where} — значение должно быть строкой, конечным числом или да/нет`);
}
/**
 * Режим «отчёт»: значение не записано — `null`, или пустая строка у нестрокового объявленного
 * типа. Такое значение не становится атрибутом и считается в отчёте. В строгом режиме — false
 * (дальше `val` / сверка типа кричат, как раньше).
 */
function unrecorded(report: OcelImportReport | null, declared: OcelAttrType | undefined, v: unknown, key: string): boolean {
  if (report === null) return false;
  // ФИНАЛ-3 (01.10): null и у НЕобъявленного атрибута — незаписанное значение, не отказ всего лога
  // (значения нет — в undeclaredAttributes не идёт: там только оставленные значения)
  // повторное ревью: атрибут без ключа value — тоже незаписанное значение
  if (v !== null && v !== undefined && !(declared !== undefined && v === '' && declared !== 'string')) return false;
  bump(report.missingValues, key);
  return true;
}
const bump = (r: Record<string, number>, key: string): void => { r[key] = (r[key] ?? 0) + 1; };
/** режим «отчёт»: значение-массив/объект не подходит ни к одному типу OCEL — отброшено, посчитано (строгий — громко в val) */
function composite(report: OcelImportReport | null, v: unknown, key: string): boolean {
  if (report === null || typeof v !== 'object' || v === null) return false;
  bump(report.typeMismatchValues, key);
  if (report.typeExamples.length < 5) report.typeExamples.push(`${key} = ${Array.isArray(v) ? '[…]' : '{…}'} не подходит ни к одному типу — отброшено`);
  return true;
}
function rels(x: unknown, where: string, report: OcelImportReport | null = null): OcelRel[] {
  if (x === undefined) return [];
  if (!Array.isArray(x)) {
    if (report !== null) { dropped(report, 'связи записи — не массив, пропущены', where); return []; }
    throw new Error(`OCEL: ${where}.relationships — массив`);
  }
  return x.flatMap((r, i) => {
    const one = lenient(report, 'связь с дефектом — отброшена', () => {
      if (!isObj(r)) throw new Error(`OCEL: ${where}.relationships[${i}] — объект`);
      onlyKeys(r, ['objectId', 'qualifier'], `${where}.relationships[${i}]`, report);
      let q = r['qualifier'];
      if (q !== undefined && typeof q !== 'string') {
        if (report === null || !(typeof q === 'number' || typeof q === 'boolean')) throw new Error(`OCEL: ${where}.relationships[${i}].qualifier — строка`);
        dropped(report, 'квалификатор связи — не строка, взята его строка', `${where}.relationships[${i}]`);
        q = String(q);
      }
      return { objectId: str(r['objectId'], `${where}.relationships[${i}].objectId`), qualifier: (q as string | undefined) ?? '' };
    });
    return one === null ? [] : [one];
  });
}
function types(x: unknown, where: string, report: OcelImportReport | null = null): OcelType[] {
  if (!Array.isArray(x)) throw new Error(`OCEL: ${where} — массив`);
  const seen = new Map<string, string>();
  return x.flatMap((t, i) => {
    const one = lenient(report, `объявление типа (${where}) с дефектом — отброшено`, (): OcelType | null => {
      if (!isObj(t)) throw new Error(`OCEL: ${where}[${i}] — объект`);
      onlyKeys(t, ['name', 'attributes', 'flow'], `${where}[${i}]`, report);
      const name = str(t['name'], `${where}[${i}].name`);
      const prev = seen.get(name);
      if (prev !== undefined) {
        // владелец 01.10: одинаковые объявления — схлопнуть; РАЗНЫЕ — спорно (снять объявление = сменить приведение
        // значений во всём логе): отказ целиком, вопрос владельцу
        if (report !== null && prev === canonicalJson(t)) { dropped(report, `дубль объявления типа (${where}) — одинаковые схлопнуты`, `«${name}»`); return null; }
        throw new OcelIntegrityError(`OCEL: ${where} — тип «${name}» повторяется`);
      }
      seen.set(name, canonicalJson(t));
      let attrs = t['attributes'] ?? [];
      if (!Array.isArray(attrs)) {
        if (report === null) throw new Error(`OCEL: ${where}[${i}].attributes — массив`);
        dropped(report, `атрибуты типа — не массив, пропущены`, `${where} «${name}»`);
        attrs = [];
      }
      const rawFlow = t['flow'];
      let flow = typeof rawFlow === 'string' ? (FLOW_ALIAS[rawFlow] ?? rawFlow) : rawFlow;
      if (flow !== undefined && !FLOWS.includes(flow as Flow)) {
        if (report === null) throw new Error(`OCEL: ${where}[${i}].flow — work | data | money`);
        dropped(report, 'поток типа неизвестен — снят', `${where} «${name}»`);
        flow = undefined;
      }
      return {
        name,
        attributes: (attrs as unknown[]).flatMap((a, j) => {
          const decl = lenient(report, 'объявление атрибута с дефектом — атрибут считается необъявленным', () => {
            if (!isObj(a)) throw new Error(`OCEL: ${where}[${i}].attributes[${j}] — объект`);
            onlyKeys(a, ['name', 'type'], `${where}[${i}].attributes[${j}]`, report);
            const ty = a['type'];
            if (!TYPES.includes(ty as OcelAttrType)) throw new Error(`OCEL: ${where}[${i}].attributes[${j}].type «${String(ty)}» — неизвестный тип`);
            return { name: str(a['name'], `${where}[${i}].attributes[${j}].name`), type: ty as OcelAttrType };
          });
          return decl === null ? [] : [decl];
        }),
        ...(flow !== undefined ? { flow: flow as Flow } : {}),
      };
    });
    return one === null ? [] : [one];
  });
}

/**
 * Дубли id объектов/событий (владелец 01.10, docs/plans/rationale-owner-answers-1001.md), режим «отчёт»: одинаковые
 * записи — одна, разные — отброшены все версии (ссылки на id станут битыми и войдут в счёт); конфликтов больше порога —
 * выгрузка битая, отказ целиком. Строгий режим — без изменений (дубль — громкая ошибка при разборе).
 */
function dedupeRecords(list: unknown[], what: 'объект' | 'событие', report: OcelImportReport | null): Set<number> | null {
  if (report === null) return null;
  const idOf = (x: unknown): string | undefined => (isObj(x) && typeof x['id'] === 'string' ? x['id'] : undefined);
  const { keep, collapsed, conflicts } = dedupeById(list, idOf);
  // ревью 01.10: в счёт — записи, а не id (конфликт из 3 версий — 3 отброшенных; схлопнутых — лишние копии)
  const per = new Map<string, number>();
  for (const x of list) { const id = idOf(x); if (id !== undefined) per.set(id, (per.get(id) ?? 0) + 1); }
  if (overThreshold(conflicts.length, list.length)) {
    throw new OcelIntegrityError(`OCEL: id повторяется с разными записями у ${conflicts.length} из ${list.length} ${what === 'объект' ? 'объектов' : 'событий'} (больше порога) — выгрузка битая`);
  }
  for (const id of collapsed) for (let n = 1; n < per.get(id)!; n++) dropped(report, `дубль id (${what}) — одинаковые записи схлопнуты`, `«${id}»`);
  for (const id of conflicts) for (let n = 0; n < per.get(id)!; n++) dropped(report, `дубль id (${what}) — записи различаются, отброшены все версии`, `«${id}»`);
  return keep;
}

/**
 * Отчёт импорта в режиме «отчёт» (экзамен 30.09, раунд 1): реальные экспорты OCEL 2.0 содержат
 * незаписанные значения (`null`, пустая строка у нестрокового типа) и ссылки на объекты вне файла.
 * Строгий режим отвергал такой лог целиком; режим «отчёт» НЕ молчит — всё посчитано здесь:
 * незаписанное значение не становится атрибутом, битая ссылка не идёт в модель, но входит в счёт.
 */
export interface OcelImportReport {
  /** связей событие→объект в файле (включая битые) */
  e2o: number;
  /** связей объект→объект в файле (включая битые) */
  o2o: number;
  e2oDangling: number;
  o2oDangling: number;
  /** «тип.атрибут» → сколько незаписанных значений отброшено */
  missingValues: Record<string, number>;
  /** первые битые ссылки — для человека */
  danglingExamples: string[];
  /** ФИНАЛ-3: «тип.атрибут» → значений число/да-нет у объявленного string, взята их строка (без потерь) */
  coercedValues: Record<string, number>;
  /** «тип.атрибут» → значений, не подошедших к объявленному типу иначе; в модель не идут */
  typeMismatchValues: Record<string, number>;
  /** «тип.атрибут» → значений атрибута, не объявленного в типе; значение остаётся */
  undeclaredAttributes: Record<string, number>;
  /** первые случаи приведения/отброса — для человека */
  typeExamples: string[];
  /** меток времени без пояса (читаются как UTC) */
  timesWithoutZone: number;
  /** «всё или ничего» → локально: вид отброшенного/пропущенного → число */
  dropped: Record<string, number>;
  /** первые случаи — для человека */
  droppedExamples: string[];
  /** типы, не объявленные в objectTypes/eventTypes, но встреченные у записей — объявлены неявно (без атрибутов) */
  implicitTypes: string[];
  /** владелец 01.10: типы, отличающиеся только регистром, — группы имён (предупреждение; не сливаются) */
  caseClashTypes: string[];
}

/** OCEL 2.0 JSON → модель. Висячая ссылка, дубль id, неизвестный тип, `null` в значении — громкая ошибка. */
export function parseOcel(text: string): Ocel {
  return parseWith(text, null);
}

/** OCEL 2.0 JSON → модель + отчёт: незаписанные значения и битые ссылки посчитаны, а не роняют импорт. */
export function parseOcelReport(text: string): { ocel: Ocel; report: OcelImportReport } {
  const dict = (): Record<string, number> => Object.create(null) as Record<string, number>;
  const report: OcelImportReport = {
    e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: dict(), danglingExamples: [],
    coercedValues: dict(), typeMismatchValues: dict(), undeclaredAttributes: dict(), typeExamples: [], timesWithoutZone: 0,
    dropped: dict(), droppedExamples: [], implicitTypes: [], caseClashTypes: [],
  };
  const ocel = parseWith(text, report);
  return { ocel, report };
}

function parseWith(text: string, report: OcelImportReport | null): Ocel {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('OCEL: это не JSON'); }
  if (!isObj(raw)) throw new Error('OCEL: ожидался объект');
  onlyKeys(raw, ['objectTypes', 'eventTypes', 'objects', 'events'], 'корень', report);
  const objectTypes = types(raw['objectTypes'], 'objectTypes', report);
  const eventTypes = types(raw['eventTypes'], 'eventTypes', report);
  const oT = new Set(objectTypes.map((t) => t.name));
  const eT = new Set(eventTypes.map((t) => t.name));
  /** режим «отчёт»: тип записи не объявлен — объявить неявно (без атрибутов), посчитать */
  const implicit = (list: OcelType[], known: Set<string>, type: string, kind: string): boolean => {
    if (report === null) return false;
    known.add(type);
    list.push({ name: type, attributes: [] });
    report.implicitTypes.push(`${kind} «${type}»`);
    return true;
  };
  const oDeclRaw = new Map(objectTypes.map((t) => [t.name, new Map(t.attributes.map((a) => [a.name, a.type]))]));
  const eDeclRaw = new Map(eventTypes.map((t) => [t.name, new Map(t.attributes.map((a) => [a.name, a.type]))]));
  if (!Array.isArray(raw['objects']) || !Array.isArray(raw['events'])) throw new Error('OCEL: нужны массивы objects и events');
  const ids = new Set<string>();
  /** атрибуты записи: не массив — пусто; атрибут с дефектом (нет имени, время не ISO, мусор в значении) — отброшен */
  const attrList = (x: unknown, where: string): unknown[] => {
    if (Array.isArray(x)) return x;
    if (report === null) throw new Error(`OCEL: ${where}.attributes — массив`);
    dropped(report, 'атрибуты записи — не массив, пропущены', where);
    return [];
  };
  const keepObj = dedupeRecords(raw['objects'], 'объект', report);
  const objects: OcelObject[] = raw['objects'].flatMap((o, i) => {
    if (keepObj !== null && !keepObj.has(i)) return [];
    const one = lenient(report, 'объект с дефектом — отброшен', (): OcelObject => {
      if (!isObj(o)) throw new Error(`OCEL: objects[${i}] — объект`);
      onlyKeys(o, ['id', 'type', 'attributes', 'relationships'], `objects[${i}]`, report);
      const id = str(o['id'], `objects[${i}].id`);
      // строгий режим: дубль id — громко (режим «отчёт» разобрал дубли заранее — dedupeRecords)
      if (ids.has(id)) throw new OcelIntegrityError(`OCEL: объект «${id}» повторяется`);
      const type = str(o['type'], `objects[${i}].type`);
      if (!oT.has(type) && !implicit(objectTypes, oT, type, 'тип объекта')) throw new Error(`OCEL: объект «${id}» — тип «${type}» не объявлен`);
      ids.add(id);
      return {
        id, type,
        attributes: attrList(o['attributes'] ?? [], `objects[${i}]`).flatMap((a, j) => {
          const one2 = lenient(report, 'атрибут объекта с дефектом — отброшен', () => {
            if (!isObj(a)) throw new Error(`OCEL: objects[${i}].attributes[${j}] — объект`);
            onlyKeys(a, ['name', 'time', 'value'], `objects[${i}].attributes[${j}]`, report);
            const t = a['time'] === undefined ? undefined : time(a['time'], `objects[${i}].attributes[${j}].time`, report);
            const name = str(a['name'], `objects[${i}].attributes[${j}].name`);
            if (unrecorded(report, oDeclRaw.get(type)?.get(name), a['value'], `${type}.${name}`)) return [];
            if (composite(report, a['value'], `${type}.${name}`)) return [];
            return [{ name, ...(t !== undefined ? { time: t } : {}), value: val(a['value'], `объект «${id}».${String(a['name'])}`) }];
          });
          return one2 ?? [];
        }),
        relationships: rels(o['relationships'], `objects[${i}]`, report),
      };
    });
    return one === null ? [] : [one];
  });
  const evIds = new Set<string>();
  const keepEv = dedupeRecords(raw['events'], 'событие', report);
  const events: OcelEvent[] = raw['events'].flatMap((e, i) => {
    if (keepEv !== null && !keepEv.has(i)) return [];
    const one = lenient(report, 'событие с дефектом (нет id/типа/времени ISO) — отброшено', (): OcelEvent => {
      if (!isObj(e)) throw new Error(`OCEL: events[${i}] — объект`);
      onlyKeys(e, ['id', 'type', 'time', 'attributes', 'relationships'], `events[${i}]`, report);
      const id = str(e['id'], `events[${i}].id`);
      // строгий режим: дубль id события — громко (режим «отчёт» — dedupeRecords)
      if (evIds.has(id)) throw new OcelIntegrityError(`OCEL: событие «${id}» повторяется`);
      const type = str(e['type'], `events[${i}].type`);
      const t = time(e['time'], `events[${i}].time`, report);
      if (!eT.has(type) && !implicit(eventTypes, eT, type, 'тип события')) throw new Error(`OCEL: событие «${id}» — тип «${type}» не объявлен`);
      evIds.add(id);
      return {
        id, type, time: t,
        attributes: attrList(e['attributes'] ?? [], `events[${i}]`).flatMap((a, j) => {
          const one2 = lenient(report, 'атрибут события с дефектом — отброшен', () => {
            if (!isObj(a)) throw new Error(`OCEL: events[${i}].attributes[${j}] — объект`);
            onlyKeys(a, ['name', 'value'], `events[${i}].attributes[${j}]`, report);
            const name = str(a['name'], `events[${i}].attributes[${j}].name`);
            if (unrecorded(report, eDeclRaw.get(type)?.get(name), a['value'], `${type}.${name}`)) return [];
            if (composite(report, a['value'], `${type}.${name}`)) return [];
            return [{ name, value: val(a['value'], `событие «${id}».${String(a['name'])}`) }];
          });
          return one2 ?? [];
        }),
        relationships: rels(e['relationships'], `events[${i}]`, report),
      };
    });
    return one === null ? [] : [one];
  });
  if (report !== null) {
    // владелец 01.10: типы, отличающиеся только регистром («Order»/«order»), — предупреждение, не слияние
    const clash = (list: OcelType[], kind: string): void => {
      const by = new Map<string, string[]>();
      for (const t of list) { const k = t.name.toLowerCase(); by.set(k, [...(by.get(k) ?? []), t.name]); }
      for (const names of by.values()) if (names.length > 1) report.caseClashTypes.push(`${kind}: ${names.map((n) => `«${n}»`).join(', ')}`);
    };
    clash(objectTypes, 'тип объекта');
    clash(eventTypes, 'тип события');
    // режим «отчёт»: битая ссылка входит в счёт и в примеры, но не в модель
    const keep = (from: string, list: OcelRel[], kind: 'e2o' | 'o2o'): OcelRel[] => list.filter((r) => {
      report[kind]++;
      if (ids.has(r.objectId)) return true;
      report[kind === 'e2o' ? 'e2oDangling' : 'o2oDangling']++;
      if (report.danglingExamples.length < 5) report.danglingExamples.push(`${from} → ${r.objectId}`);
      return false;
    });
    for (const o of objects) o.relationships = keep(`объект «${o.id}»`, o.relationships, 'o2o');
    for (const e of events) e.relationships = keep(`событие «${e.id}»`, e.relationships, 'e2o');
  }
  for (const o of objects) for (const r of o.relationships) {
    if (!ids.has(r.objectId)) throw new Error(`OCEL: объект «${o.id}» ссылается на несуществующий «${r.objectId}»`);
  }
  for (const e of events) for (const r of e.relationships) {
    if (!ids.has(r.objectId)) throw new Error(`OCEL: событие «${e.id}» ссылается на несуществующий объект «${r.objectId}»`);
  }
  // ревью (MED): атрибут обязан быть объявлен в типе, значение — подходить к объявленному типу
  const declared = (list: OcelType[]): Map<string, Map<string, OcelAttrType>> =>
    new Map(list.map((t) => [t.name, new Map(t.attributes.map((a) => [a.name, a.type]))]));
  const oDecl = declared(objectTypes);
  const eDecl = declared(eventTypes);
  const fits = (ty: OcelAttrType, v: string | number | boolean): boolean => {
    if (ty === 'string') return typeof v === 'string';
    if (ty === 'boolean') return typeof v === 'boolean';
    if (ty === 'time') return typeof v === 'string' && isIsoTime(v);
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) && (ty === 'float' || Number.isInteger(n));
  };
  // ФИНАЛ-3 (rationale-import-type-mismatch.md): в режиме «отчёт» расхождение значения и объявления не роняет лог —
  // без потерь приводится к string, иначе отбрасывается; необъявленный атрибут остаётся; всё посчитано
  const short = (v: string | number | boolean): string => { const j = JSON.stringify(v); return j.length > 40 ? `${j.slice(0, 40)}…` : j; };
  const example = (x: string): void => { if (report !== null && report.typeExamples.length < 5) report.typeExamples.push(x); };
  const settle = <A extends { name: string; value: string | number | boolean }>(decl: Map<string, OcelAttrType> | undefined, typeName: string, a: A, where: string): A[] => {
    const ty = decl?.get(a.name);
    const key = `${typeName}.${a.name}`;
    if (ty === undefined) {
      if (report === null) throw new Error(`OCEL: ${where} — атрибут «${a.name}» не объявлен в типе`);
      bump(report.undeclaredAttributes, key);
      example(`${key}: атрибут не объявлен в типе — значение оставлено`);
      return [a];
    }
    if (fits(ty, a.value)) return [a];
    if (report === null) throw new Error(`OCEL: ${where} — «${a.name}» = ${JSON.stringify(a.value)} не подходит к типу ${ty}`);
    if (ty === 'string' && (typeof a.value === 'number' || typeof a.value === 'boolean')) {
      bump(report.coercedValues, key);
      example(`${key} = ${short(a.value)} → "${String(a.value)}" (объявлен string)`);
      return [{ ...a, value: String(a.value) }];
    }
    bump(report.typeMismatchValues, key);
    example(`${key} = ${short(a.value)} не подходит к типу ${ty} — отброшено`);
    return [];
  };
  for (const o of objects) o.attributes = o.attributes.flatMap((a) => settle(oDecl.get(o.type), o.type, a, `объект «${o.id}»`));
  for (const e of events) e.attributes = e.attributes.flatMap((a) => settle(eDecl.get(e.type), e.type, a, `событие «${e.id}»`));
  return { objectTypes, eventTypes, objects, events };
}

/** Модель → OCEL 2.0 JSON (порядок как в модели; id не меняются). */
export function exportOcel(m: Ocel): string {
  return JSON.stringify(m, null, 2);
}

/* ───────────── свёртки по связям ───────────── */

/** Последнее (по времени) значение числового атрибута объекта; нет — undefined. */
export function objAttr(o: OcelObject, name: string): number | undefined {
  let best: OcelObjAttr | undefined;
  const at = (a: OcelObjAttr): number => (a.time === undefined ? -Infinity : ms(a.time));
  for (const a of o.attributes) if (a.name === name && (best === undefined || at(a) >= at(best))) best = a;
  const v = best?.value;
  // число строкой («12.5») — число (тип проверен при разборе)
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

export type Agg = 'sum' | 'avg' | 'count' | 'min' | 'max';

export interface Rollup {
  /** тип объекта-родителя (консоль) */
  parent: string;
  /** тип объекта-ребёнка (сделка) */
  child: string;
  /** квалификатор связи (пусто — любой); связь в любую сторону */
  qualifier?: string;
  attr: string;
  agg: Agg;
}

export interface RollupRow { parentId: string; value: number | null; children: string[]; missing: string[] }

/**
 * Свёртка по связанным объектам: для каждого родителя — агрегат атрибута детей.
 * Связь берётся с обеих сторон (консоль → сделки или сделка → консоль). Ребёнок
 * без атрибута — в `missing` (громко: «Σ» по неполным данным — не число, а null).
 */
export function rollup(m: Ocel, r: Rollup): RollupRow[] {
  const byId = new Map(m.objects.map((o) => [o.id, o]));
  const kids = new Map<string, Set<string>>();
  const link = (p: string, c: string): void => { kids.set(p, (kids.get(p) ?? new Set()).add(c)); };
  const q = (x: OcelRel): boolean => r.qualifier === undefined || x.qualifier === r.qualifier;
  const sameType = r.parent === r.child;
  for (const o of m.objects) {
    for (const x of o.relationships) {
      if (!q(x) || x.objectId === o.id) continue; // связь с собой — не ребёнок себя (ревью)
      const other = byId.get(x.objectId)!;
      if (o.type === r.parent && other.type === r.child) link(o.id, other.id);
      // один тип у родителя и ребёнка: направление — только «родитель → ребёнок» (как записано)
      if (!sameType && o.type === r.child && other.type === r.parent) link(other.id, o.id);
    }
  }
  const out: RollupRow[] = [];
  for (const p of m.objects.filter((o) => o.type === r.parent)) {
    const children = [...(kids.get(p.id) ?? [])].sort();
    const vals: number[] = [];
    const missing: string[] = [];
    for (const c of children) {
      const v = objAttr(byId.get(c)!, r.attr);
      if (v === undefined) missing.push(c); else vals.push(v);
    }
    let value: number | null;
    if (r.agg === 'count') value = children.length;
    else if (children.length === 0) value = r.agg === 'sum' ? 0 : null; // Σ по пустому = 0; среднее/мин/макс — нет
    else if (missing.length > 0 || vals.length === 0) value = null;
    else if (r.agg === 'sum') value = vals.reduce((a, b) => a + b, 0);
    else if (r.agg === 'avg') value = vals.reduce((a, b) => a + b, 0) / vals.length;
    else if (r.agg === 'min') value = Math.min(...vals);
    else value = Math.max(...vals);
    out.push({ parentId: p.id, value, children, missing });
  }
  return out;
}

export interface Threshold { max?: number; min?: number }
export type Zone = 'ok' | 'red' | 'unknown';

const zoneOf = (v: number | null | undefined, t: Threshold): Zone =>
  (v === null || v === undefined ? 'unknown'
    : (t.max !== undefined && v > t.max) || (t.min !== undefined && v < t.min) ? 'red' : 'ok');

/**
 * Пороги на ДВУХ уровнях: у каждой сделки свой, у консоли — свой по свёртке.
 * Консоль краснеет независимо от сделок (все сделки в норме, а сумма — нет).
 */
export function twoLevelZones(m: Ocel, r: Rollup, child: Threshold, parent: Threshold): {
  children: Record<string, Zone>;
  parents: Record<string, Zone>;
} {
  const children: Record<string, Zone> = {};
  for (const o of m.objects) if (o.type === r.child) children[o.id] = zoneOf(objAttr(o, r.attr), child);
  const parents: Record<string, Zone> = {};
  for (const row of rollup(m, r)) parents[row.parentId] = zoneOf(row.value, parent);
  return { children, parents };
}

/* ───────────── маршрут по id случая ───────────── */

/**
 * Маршрут объекта: типы событий, касавшихся его, по времени (равное время — по
 * id события). Варианты — одинаковые маршруты, по убыванию числа случаев.
 */
export function routesOf(
  m: Ocel,
  objectType: string,
  isRouteEvent: (e: OcelEvent) => boolean = () => true,
): { routes: Record<string, string[]>; variants: Array<{ route: string[]; count: number; ids: string[] }> } {
  const want = new Set(m.objects.filter((o) => o.type === objectType).map((o) => o.id));
  const evs = new Map<string, OcelEvent[]>();
  for (const e of m.events) {
    if (!isRouteEvent(e)) continue;
    // событие с объектом дважды (разные квалификаторы, «o1;o1» в CSV) — в маршруте один раз
    for (const oid of new Set(e.relationships.map((r) => r.objectId))) {
      if (want.has(oid)) evs.set(oid, [...(evs.get(oid) ?? []), e]);
    }
  }
  const routes: Record<string, string[]> = {};
  for (const id of [...want].sort()) {
    const list = [...(evs.get(id) ?? [])].sort((a, b) => (ms(a.time) - ms(b.time)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    routes[id] = list.map((e) => e.type);
  }
  const byRoute = new Map<string, string[]>();
  for (const [id, r] of Object.entries(routes)) {
    const k = JSON.stringify(r);
    byRoute.set(k, [...(byRoute.get(k) ?? []), id]);
  }
  const variants = [...byRoute.entries()]
    .map(([k, ids]) => ({ route: JSON.parse(k) as string[], count: ids.length, ids }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : JSON.stringify(a.route) < JSON.stringify(b.route) ? -1 : 1));
  return { routes, variants };
}

/* ───────────── импорт CSV (плоский лог событий с колонками объектов) ───────────── */


/**
 * CSV → OCEL: колонки `event_id`, `activity`, `timestamp` и по колонке на тип
 * объекта `object:<тип>` (id через «;»). Объекты создаются по первым
 * упоминаниям (без атрибутов), типы — по колонкам. Нет обязательной колонки,
 * пустой id события, дубль id, не время — громкая ошибка со строкой.
 */
export function parseOcelCsv(text: string): Ocel {
  const r = parseOcelCsvReport(text);
  if (r.rejected.length > 0) throw new Error(r.rejected[0]!.reason);
  // строгий разбор: и одинаковый повтор event_id — громко
  if (r.warnings.length > 0) throw new Error(r.warnings[0]!);
  return r.ocel;
}

/**
 * «Всё или ничего» → локально (01.10): строка с пустым event_id/activity, временем не ISO или конфликтом типа объекта —
 * в `rejected` (номер строки и причина), остальные строки читаются. Лишние ячейки (колонки сдвинулись) — по-прежнему
 * отказ целиком. Повтор event_id (владелец 01.10): одинаковые строки — одна (в `warnings`), разные — все строки этого
 * id в `rejected`; конфликтов больше порога — выгрузка битая, отказ целиком.
 */
export function parseOcelCsvReport(text: string): { ocel: Ocel; rejected: Array<{ line: number; reason: string }>; warnings: string[]; multilineLines: number[] } {
  const rejected: Array<{ line: number; reason: string }> = [];
  const warnings: string[] = [];
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const delim = detectDelimiter(firstLine);
  // id объектов в ячейке — через «;» или «|»; при разделителе файла «;» — только «|» или в кавычках
  // (ревью, MED: иначе «o1;o2» разъезжается по колонкам — ловится проверкой длины строки ниже)
  const idSep = /[;|]/;
  // ревью 01.10: номер строки ФАЙЛА (после многострочного поля номер записи отстаёт) и список многострочных записей
  const { rows, lines, multiline } = parseCsvReport(text, delim);
  if (rows.length < 2) throw new Error('OCEL CSV: нужна шапка и хотя бы одна строка');
  const head = rows[0]!.map((h) => h.trim());
  const col = (name: string): number => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error(`OCEL CSV: нет колонки «${name}»`);
    return i;
  };
  const iId = col('event_id');
  const iAct = col('activity');
  const iTime = col('timestamp');
  const objCols = head.map((h, i) => ({ h, i })).filter((x) => x.h.startsWith('object:'))
    .map(({ h, i }) => ({ h: `object:${h.slice('object:'.length).trim()}`, i }));
  if (objCols.length === 0) throw new Error('OCEL CSV: нет ни одной колонки «object:<тип>»');
  const colTypes = objCols.map(({ h }) => h.slice('object:'.length));
  if (colTypes.some((t) => t === '')) throw new Error('OCEL CSV: колонка «object:» без типа');
  if (new Set(colTypes).size !== colTypes.length) throw new Error('OCEL CSV: колонка типа объекта повторяется');
  const objects = new Map<string, OcelObject>();
  const events: OcelEvent[] = [];
  const acts = new Set<string>();
  // дубли event_id — заранее: одинаковые строки (без хвостовых пустых ячеек) — одна, разные — отброшены все
  const body = rows.slice(1);
  const rowKey = (r: string[]): string[] => { const t = r.map((c) => c.trim()); while (t.length > 0 && t[t.length - 1] === '') t.pop(); return t; };
  const nonEmpty = body.filter((r) => !r.every((c) => c.trim() === '')).length;
  const dd = dedupeById(body.map(rowKey), (t) => (t.every((c) => c === '') || (t[iId] ?? '') === '' ? undefined : t[iId]));
  if (overThreshold(dd.conflicts.length, nonEmpty)) {
    throw new Error(`OCEL CSV: event_id повторяется с разными строками у ${dd.conflicts.length} из ${nonEmpty} событий (больше порога) — выгрузка битая`);
  }
  const conflictIds = new Set(dd.conflicts);
  for (const id of dd.collapsed) warnings.push(`OCEL CSV: событие «${id}» повторяется одинаковыми строками — схлопнуто в одно`);
  const seen = new Set<string>();
  body.forEach((r, k) => {
    if (r.every((c) => c.trim() === '')) return;
    const line = lines[k + 1] ?? k + 2;
    if (r.length > head.length) {
      throw new Error(`OCEL CSV, строка ${line}: ячеек ${r.length} при ${head.length} колонках — `
        + `id объектов при разделителе «${delim}» пиши через «|» или бери ячейку в кавычки`);
    }
    const id = (r[iId] ?? '').trim();
    const reject = (reason: string): void => { rejected.push({ line, reason: `OCEL CSV, строка ${line}: ${reason}` }); };
    if (id === '') return reject('пустой event_id');
    if (conflictIds.has(id)) return reject(`событие «${id}» повторяется с разными строками — отброшены все версии`);
    if (!dd.keep.has(k)) return;
    if (seen.has(id)) throw new Error(`OCEL CSV, строка ${line}: событие «${id}» повторяется`);
    seen.add(id);
    const act = (r[iAct] ?? '').trim();
    if (act === '') return reject('пустая activity');
    const t = (r[iTime] ?? '').trim();
    if (!isIsoTime(t)) return reject(`«${t}» не время ISO 8601`);
    // объекты строки — сначала проверить все, потом записать: отказанная строка не оставляет объектов
    const rowObjs: Array<{ oid: string; type: string }> = [];
    for (const { h, i } of objCols) {
      const type = h.slice('object:'.length);
      for (const oid of (r[i] ?? '').split(idSep).map((x) => x.trim()).filter(Boolean)) {
        const prevType = (objects.get(oid) ?? rowObjs.find((o) => o.oid === oid))?.type;
        if (prevType !== undefined && prevType !== type) return reject(`объект «${oid}» — тип «${type}», а раньше был «${prevType}»`);
        rowObjs.push({ oid, type });
      }
    }
    acts.add(act);
    const relationships: OcelRel[] = [];
    for (const { oid, type } of rowObjs) {
      if (!objects.has(oid)) objects.set(oid, { id: oid, type, attributes: [], relationships: [] });
      relationships.push({ objectId: oid, qualifier: '' });
    }
    events.push({ id, type: act, time: t, attributes: [], relationships });
  });
  return {
    ocel: {
      objectTypes: objCols.map(({ h }) => ({ name: h.slice('object:'.length), attributes: [] })),
      eventTypes: [...acts].sort().map((name) => ({ name, attributes: [] })),
      objects: [...objects.values()],
      events,
    },
    rejected,
    warnings,
    multilineLines: multiline.filter((x) => x > 0).map((x) => lines[x] ?? x + 1),
  };
}
