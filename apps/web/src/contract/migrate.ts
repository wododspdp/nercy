/**
 * П1 шаг 1.2: миграция файла конструктора 0.x (`ops-architect/sandbox-net`, version 1) ⇄ «Пакет модели» 1.0.0.
 *
 * Два требования, и оба — замки (`migrate.test.ts`):
 *  1. БЕЗ ПОТЕРЬ: `unmigrate(migrate(x))` возвращает ту же сеть, раскладку и «Людей» (глубокое равенство и тот же
 *     `hashNetwork`) — значит, результаты существующих моделей не меняются;
 *  2. ЧЕСТНЫЙ СМЫСЛ: живые поля метки (`source/status/confidence/sources/note/date`) — то, что говорит `originOf`:
 *     поправленный после замера параметр уезжает «условно» и без улик о прежнем числе; вид источника — по таблице Р2
 *     (наблюдение → замер, система → журнал, аналитика → оценка эксперта). Сырая метка 0.x — в служебном `legacy0x`.
 *
 * Ревью 71fcdcb: пакет агента (без `legacy0x`) переводится назад ПО СМЫСЛУ; числа журнала без метки (файлы до Б1) —
 * в пакете с `legacy0x.absent`; единица времени — из `costs.unitsPerWeek`, если она там есть.
 *
 * Детерминизм: ни часов, ни случайности внутри — дату и id пакета передаёт вызывающий.
 */
import { hashNetwork } from '@ops/core';
import type { SandboxNet, SandboxExport, PeopleExport, SandboxProvenance, XY } from '../logic/sandbox.js';
import { SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION } from '../logic/sandbox.js';
import type { ParamMark } from '../logic/param-marks.js';
import type { TrailEntry } from '../logic/mark-trail.js';
import { markedNumber, paramValue, sameMarkedNumber } from '../logic/param-marks.js';
import { originOf } from '../logic/origin.js';
import type { SourceKind, SourceTag } from '../logic/vars/types.js';
import { CONTRACT_VERSION } from './validate.js';
import { expandBlocks } from './blocks.js';

export const PACKAGE_KIND = 'ops-architect/model-package';
export const MIGRATION_TIME_UNIT_ID = 'migration-time-unit';

type Value = { kind: 'point'; value: number } | { kind: 'range'; min?: number; likely: number; max?: number } | null;
export type MarkSource = 'measurement' | 'log' | 'interview' | 'document' | 'expert' | 'assumed' | 'unset';
export type TimeUnit = 'minute' | 'hour' | 'day' | 'week';

export interface Legacy0x {
  tag?: ParamMark['tag'];
  absent?: true;
  decided?: true;
  lo?: number;
  hi?: number;
  note?: string;
  sources?: SourceTag[];
  at?: number;
  trail?: TrailEntry[];
}

export interface PackageMark {
  value: Value;
  source: MarkSource;
  status: 'confirmed' | 'gap' | 'assumed';
  confidence: 'draft' | 'confirmed' | 'decided';
  date?: string;
  question?: string;
  note?: string;
  sources?: SourceTag[];
  /** П1.6: след шагов цепочки, менявших число */
  trail?: TrailEntry[];
  legacy0x?: Legacy0x;
}

export interface ModelPackage {
  kind: typeof PACKAGE_KIND;
  contractVersion: string;
  manifest: {
    packageId: string;
    createdAt: string;
    hashes: { model: string; parameters: string };
    migratedFrom?: { kind: string; version: number };
  };
  model: Record<string, unknown> & { timeUnit: TimeUnit };
  parameters: Record<string, PackageMark>;
  assumptions: Array<{ id: string; text: string; origin: 'log-import' | 'migration' | 'human' | 'agent' }>;
  journalImport?: Omit<SandboxProvenance, 'assumptions'>;
  view?: { positions?: Record<string, XY>; people?: PeopleExport };
}

export interface MigrateOpts { packageId: string; createdAt: string }

export const fnv = (x: unknown): string => `fnv64:${hashNetwork(x)}`;

/** Р2: вид источника паспорта → источник контракта. */
const KIND_TO_SOURCE: Record<SourceKind, MarkSource> = {
  log: 'log', system: 'log', observation: 'measurement', document: 'document', analytics: 'expert', interview: 'interview',
};
/** самый сильный вид, если источников несколько */
const SOURCE_RANK: readonly MarkSource[] = ['log', 'measurement', 'document', 'expert', 'interview'];

/** `costs.unitsPerWeek` → единица времени (если записана). */
export function timeUnitOfWeek(unitsPerWeek: number | undefined): TimeUnit | null {
  switch (unitsPerWeek) {
    case 10080: return 'minute';
    case 168: return 'hour';
    case 7: return 'day';
    case 1: return 'week';
    default: return null;
  }
}

/** Смысл числа по пути — то, что видит любой экран (`originOf`). Без сырья 0.x. */
export function meaningOf(net: SandboxNet, path: string): Omit<PackageMark, 'legacy0x'> {
  const o = originOf(net, path);
  const m = net.params?.[path];
  const v = paramValue(net, path);
  const tag = o.tag ?? m?.tag;
  const orphan = v === undefined || !Number.isFinite(v);
  const gap = tag === 'gap' || orphan;
  const lo = o.lo; const hi = o.hi;
  const value: Value = gap ? null
    : lo !== undefined || hi !== undefined
      ? { kind: 'range', ...(lo !== undefined ? { min: lo } : {}), likely: v!, ...(hi !== undefined ? { max: hi } : {}) }
      : { kind: 'point', value: v! };
  const mapped = o.sources.map((s) => KIND_TO_SOURCE[s.kind]);
  const best = SOURCE_RANK.find((k) => mapped.includes(k));
  const source: MarkSource = tag === 'gap' ? 'unset'
    : best ?? (tag === 'interview' ? 'interview' : tag === 'measured' ? 'measurement' : 'assumed');
  const confidence = gap ? 'draft' : o.confidence;
  const status: PackageMark['status'] = gap ? 'gap' : tag === 'measured' && confidence !== 'draft' ? 'confirmed' : 'assumed';
  const dates = o.sources.map((s) => s.date).filter((d): d is string => d !== undefined).sort();
  return {
    value, source, status, confidence,
    ...(dates.length > 0 ? { date: dates[dates.length - 1]! } : {}),
    ...(orphan ? { question: `числа по пути «${path}» в модели нет — метка без числа` } : {}),
    ...(o.note !== undefined ? { note: o.note } : {}),
    ...(o.sources.length > 0 ? { sources: o.sources } : {}),
    ...(m?.trail !== undefined && m.trail.length > 0 ? { trail: m.trail } : {}),
  };
}

function legacyOf(m: ParamMark): Legacy0x {
  return {
    tag: m.tag,
    ...(m.decided === true ? { decided: true as const } : {}),
    ...(m.lo !== undefined ? { lo: m.lo } : {}),
    ...(m.hi !== undefined ? { hi: m.hi } : {}),
    ...(m.source !== undefined ? { note: m.source } : {}),
    ...(m.sources !== undefined ? { sources: m.sources } : {}),
    ...(m.at !== undefined ? { at: m.at } : {}),
    ...(m.trail !== undefined && m.trail.length > 0 ? { trail: m.trail } : {}),
  };
}

/** Метка 1.0 → метка 0.x: из сырья, если оно есть; иначе (пакет агента) — по смыслу. null — метки в 0.x не было. */
function unmark(p: PackageMark): ParamMark | null {
  const l = p.legacy0x;
  if (l?.absent === true) return null;
  if (l?.tag !== undefined) {
    return {
      tag: l.tag,
      ...(l.note !== undefined ? { source: l.note } : {}),
      ...(l.lo !== undefined ? { lo: l.lo } : {}),
      ...(l.hi !== undefined ? { hi: l.hi } : {}),
      ...(l.sources !== undefined ? { sources: l.sources } : {}),
      ...(l.decided === true ? { decided: true as const } : {}),
      ...(l.at !== undefined ? { at: l.at } : {}),
      ...(l.trail !== undefined ? { trail: l.trail } : {}),
    };
  }
  const tag: ParamMark['tag'] = p.status === 'gap' ? 'gap'
    : p.source === 'interview' ? 'interview'
      : (p.source === 'measurement' || p.source === 'log') && p.status === 'confirmed' ? 'measured' : 'assumed';
  const range = p.value !== null && p.value.kind === 'range' ? p.value : undefined;
  return {
    tag,
    ...(p.note !== undefined ? { source: p.note } : {}),
    ...(range?.min !== undefined ? { lo: range.min } : {}),
    ...(range?.max !== undefined ? { hi: range.max } : {}),
    ...(p.sources !== undefined ? { sources: p.sources } : {}),
    ...(p.confidence === 'decided' ? { decided: true as const } : {}),
    ...(p.trail !== undefined ? { trail: p.trail } : {}),
  };
}

/** Пути, которые описывает журнал без метки (файлы до Б1): смысл есть, метки нет. */
function journalOnlyPaths(net: SandboxNet): string[] {
  if (net.provenance === undefined) return [];
  const cand = ['source.lambda', 'source.cv', ...net.stations.flatMap((s) => [`${s.id}.serviceMean`, `${s.id}.serviceCv`])];
  return cand.filter((p) => net.params?.[p] === undefined && originOf(net, p).tag !== undefined);
}

/** Файл конструктора 0.x → пакет 1.0.0. */
export function migrate(exp: SandboxExport, opts: MigrateOpts): ModelPackage {
  const { params, provenance, idSeq, edgeSeq, personSeq, ...rest } = exp.net;
  const counters = {
    ...(idSeq !== undefined ? { idSeq } : {}),
    ...(edgeSeq !== undefined ? { edgeSeq } : {}),
    ...(personSeq !== undefined ? { personSeq } : {}),
  };
  const known = timeUnitOfWeek(exp.net.costs?.unitsPerWeek);
  const model = { timeUnit: known ?? 'hour', ...rest, ...(Object.keys(counters).length > 0 ? { counters } : {}) };
  const parameters: Record<string, PackageMark> = {};
  // Б-387: порядок меток — как в файле 0.x (не по алфавиту). Потребители (`ops report` «Не проверено», перебор) идут по
  // `net.params` в порядке ключей: сортировка при переводе меняла, какая вилка названа первой, — числа те же, текст
  // другой. Пути журнала без метки (в 0.x их нет в `params`) — следом, по алфавиту; назад они не едут (`absent`)
  const own = Object.keys(params ?? {});
  const paths = [...own, ...journalOnlyPaths(exp.net).filter((p) => !own.includes(p)).sort()];
  for (const path of paths) {
    const m = params?.[path];
    parameters[path] = { ...meaningOf(exp.net, path), legacy0x: m !== undefined ? legacyOf(m) : { absent: true } };
  }
  const assumptions: ModelPackage['assumptions'] = [
    ...(provenance?.assumptions ?? []).map((text, i) => ({ id: `log-import-${i + 1}`, text, origin: 'log-import' as const })),
    ...(known === null ? [{ id: MIGRATION_TIME_UNIT_ID, text: 'Единица времени модели — час: в файле конструктора 0.x она не записана', origin: 'migration' as const }] : []),
  ];
  let journalImport: ModelPackage['journalImport'];
  if (provenance !== undefined) { const { assumptions: _a, ...j } = provenance; journalImport = j; }
  const hasPeople = exp.people !== undefined && Object.keys(exp.people).length > 0;
  const hasPos = Object.keys(exp.positions ?? {}).length > 0;
  return {
    kind: PACKAGE_KIND,
    contractVersion: CONTRACT_VERSION,
    manifest: {
      packageId: opts.packageId,
      createdAt: opts.createdAt,
      hashes: { model: fnv(model), parameters: fnv(parameters) },
      migratedFrom: { kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION },
    },
    model,
    parameters,
    assumptions,
    ...(journalImport !== undefined ? { journalImport } : {}),
    ...(hasPos || hasPeople ? { view: { ...(hasPos ? { positions: exp.positions } : {}), ...(hasPeople ? { people: exp.people! } : {}) } } : {}),
  };
}

/** Пакет 1.0.0 → файл конструктора 0.x (для мигрированного — тот же, что был до миграции). */
export function unmigrate(pkg0: ModelPackage): SandboxExport {
  // П1.7: у конструктора блоков нет — он получает раскрытую модель (те же примитивы, что ручная сборка)
  const ex = expandBlocks(pkg0);
  if (ex.issues.length > 0) throw new Error(`составные блоки не раскрыты: ${ex.issues.map((i) => `${i.code} ${i.path}: ${i.text}`).join(' | ')}`);
  const pkg = ex.pkg;
  const { timeUnit: _t, counters, ...rest } = pkg.model as Record<string, unknown> & { counters?: Record<string, number> };
  const net = { ...rest, ...(counters ?? {}) } as unknown as SandboxNet;
  const marks: Array<[string, ParamMark]> = [];
  for (const p of Object.keys(pkg.parameters)) {
    const pm = pkg.parameters[p]!;
    const m = unmark(pm);
    if (m === null) continue;
    // слепая приёмка П1 (21.11): метка пакета агента говорит, к какому числу она относится (`value`), — это и есть
    // число замера. Без `at` импорт привязывал КАЖДУЮ метку к числу файла с предупреждением «метки без своего числа».
    // Привязка — только если число модели совпадает со значением метки (иначе — прежнее предупреждение); `at` —
    // действующее число (при профиле λ — средняя профиля), как у меток конструктора
    const v = paramValue(net, p);
    if (m.at === undefined && pm.legacy0x?.tag === undefined && pm.value?.kind === 'point' && v !== undefined && sameMarkedNumber(p, v, pm.value.value)) {
      const at = markedNumber(net, p);
      if (at !== undefined) m.at = at;
    }
    marks.push([p, m]);
  }
  if (marks.length > 0) net.params = Object.fromEntries(marks);
  if (pkg.journalImport !== undefined) {
    net.provenance = {
      ...pkg.journalImport,
      assumptions: pkg.assumptions.filter((a) => a.origin === 'log-import').map((a) => a.text),
    } as SandboxProvenance;
  }
  return {
    kind: SANDBOX_EXPORT_KIND,
    version: SANDBOX_EXPORT_VERSION,
    net,
    positions: pkg.view?.positions ?? {},
    ...(pkg.view?.people !== undefined ? { people: pkg.view.people } : {}),
  };
}
