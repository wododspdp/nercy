/**
 * U3-П9 — ЭТАП 12 «ОТРАСЛЕВЫЕ ПРИОРЫ» (роудмап «доверие», гейт ≥ 3 кейса в отрасли; приор < замер).
 *
 * Что это. Из откалиброванных моделей кейсов одной отрасли — распределение числа по кейсам: время работы шага
 * данного ТИПА, его разброс cv, терпение, доля выхода данного типа (неявка, переделка…), разброс прихода. Для
 * неизмеренного числа новой модели той же отрасли — вилка (мин–макс по кейсам) вместо голого допущения.
 *
 * Правила (все — в коде, с отказом и причиной):
 *   • ТИП ШАГА — явная метка человека: `business[<шаг>].stepType` / `business[<шаг>].routeTypes[<цель>]` в модели
 *     или `stepTypes` / `routeTypes` в карточке кейса. Без метки число в приоры не идёт. Никаких догадок по названию.
 *   • ГЕЙТ: приор отрасли — только при ≥ `PRIORS_CONFIG.minCases` РЕАЛЬНЫХ кейсах этой отрасли. Синтетический кейс
 *     (`origin: 'synthetic'`) — не замер и в гейт не засчитывается. Иначе отказ «в отрасли N кейсов из 3».
 *     `allowSynthetic` — только для показа механизма: всё, что из него вышло, подписано «СИНТЕТИКА — не приор».
 *   • По числу: в вилку идут только ЗАМЕРЫ кейсов (метка «замер» или журнал); допущения кейсов — нет (иначе приор
 *     пересказывал бы чужие догадки). Замеров меньше `minMeasuredCases` кейсов — отказ по этому числу.
 *   • Каждый кейс — один голос (медиана его шагов этого типа): кейс с пятью врачами не перевешивает кейс с одним.
 *   • Вилка = [мин, макс] значений по кейсам. При допущении «кейсы и новый бизнес — из одной отрасли, равноправны
 *     (обмениваемы)» следующий бизнес попадает в эту вилку с вероятностью (N − 1)/(N + 1) (порядковые статистики):
 *     при N = 3 — 50 %. Так и подписано: вилка приора — разброс МЕЖДУ бизнесами, а не знание об этом клиенте.
 *   • ПРИОР ВСЕГДА СЛАБЕЕ ЗАМЕРА: число с меткой «замер», с оценкой журнала или подтверждённое — не трогается;
 *     число «из интервью» клиента и число со своей вилкой — тоже (это сказано про ЭТОТ бизнес). Приор ложится
 *     только на «условно» / «не задано» / без метки и без своей вилки. Позже пришёл замер — он перекрывает приор
 *     (метка «замер» → VOI считает число измеренным, `apply` его больше не трогает).
 *   • Метка приора в модели клиента не содержит имён других кейсов — только отрасль и число кейсов.
 *   • Время в хранилище — в минутах (единица модели переводится); единица модели неизвестна — время не берётся.
 *
 * Чистые функции; файлы и гейт «не в репозиторий» — в `cli/ops-priors.ts`. LLM здесь ничего не считает.
 */
import type { SandboxNet } from './sandbox.js';
import { edgePathOf, paramValue, rangeProblem, setMark, withParam, type ParamMark } from './param-marks.js';
import { originOf } from './origin.js';
import { meaningOf, type TimeUnit } from '../contract/migrate.js';
import { PRIORS_CONFIG } from './priors-config.js';

export const PRIOR_CARD_KIND = 'ops-architect/prior-case';
export const PRIOR_STORE_KIND = 'ops-architect/industry-priors';
/** Начало текста источника у метки приора — по нему VOI подписывает вилку «приор отрасли». */
export const PRIOR_NOTE_PREFIX = 'приор отрасли';

export type CaseOrigin = 'real' | 'synthetic';
export type PriorParam = 'serviceMean' | 'serviceCv' | 'patienceMean' | 'route' | 'arrivalCv' | 'sourcePatience';
export const TIME_PARAMS: ReadonlySet<PriorParam> = new Set(['serviceMean', 'patienceMean', 'sourcePatience']);
export const PARAM_WORD: Record<PriorParam, string> = {
  serviceMean: 'время работы', serviceCv: 'разброс времени cv', patienceMean: 'терпение на шаге', route: 'доля выхода',
  arrivalCv: 'разброс прихода cv', sourcePatience: 'терпение клиента',
};
export const MIN_PER: Record<TimeUnit, number> = { minute: 1, hour: 60, day: 1440, week: 10080 };

/** id отрасли и типа: строчные буквы (любой алфавит), цифры, «-», «_»; до 40 знаков. */
const TYPE_ID = /^[\p{Ll}\p{N}][\p{Ll}\p{N}_-]{0,39}$/u;
export const typeIdProblem = (s: unknown): string | null => (typeof s === 'string' && TYPE_ID.test(s) ? null : 'строчные буквы, цифры, «-» или «_», до 40 знаков');

/* ── карточка кейса ───────────────────────────────────────────────────── */

export interface PriorCard {
  kind: typeof PRIOR_CARD_KIND;
  version: 1;
  /** имя кейса — только для хранилища владельца; в модели клиента не появляется */
  caseId: string;
  industry: string;
  /** происхождение данных кейса: синтетика в гейт не засчитывается */
  origin: CaseOrigin;
  /** путь к модели (относительно карточки) */
  model: string;
  stepTypes?: Record<string, string>;
  /** «A.to.B» → тип выхода */
  routeTypes?: Record<string, string>;
}

export function parseCard(text: string): PriorCard | string {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return 'карточка кейса — не JSON'; }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return 'карточка кейса — объект';
  const o = raw as Record<string, unknown>;
  if (o['kind'] !== PRIOR_CARD_KIND) return `карточка кейса: kind «${PRIOR_CARD_KIND}»`;
  if (o['version'] !== 1) return 'карточка кейса: version 1';
  if (typeof o['caseId'] !== 'string' || o['caseId'].trim() === '' || o['caseId'].length > 80) return 'карточка кейса: caseId — строка до 80 знаков';
  const ind = typeIdProblem(o['industry']);
  if (ind !== null) return `карточка кейса: industry — ${ind}`;
  if (o['origin'] !== 'real' && o['origin'] !== 'synthetic') return 'карточка кейса: origin — «real» (данные клиента) или «synthetic» (синтетика, в гейт не идёт)';
  if (typeof o['model'] !== 'string' || o['model'] === '') return 'карточка кейса: model — путь к модели';
  for (const k of ['stepTypes', 'routeTypes'] as const) {
    const m = o[k];
    if (m === undefined) continue;
    if (m === null || typeof m !== 'object' || Array.isArray(m)) return `карточка кейса: ${k} — объект`;
    for (const [id, t] of Object.entries(m)) { const p = typeIdProblem(t); if (p !== null) return `карточка кейса: ${k}["${id}"] — ${p}`; }
  }
  return o as unknown as PriorCard;
}

/* ── метки типов ──────────────────────────────────────────────────────── */

export interface Labels { steps: Record<string, string>; routes: Record<string, string> }

/** Метки модели (`business`) + карточки. Конфликт, неизвестный шаг, плохой id — ошибка (не молчаливый пропуск). */
export function labelsOf(net: SandboxNet, card?: Pick<PriorCard, 'stepTypes' | 'routeTypes'>): Labels | { errors: string[] } {
  const errors: string[] = [];
  const steps: Record<string, string> = {};
  const routes: Record<string, string> = {};
  const ids = new Set(net.stations.map((s) => s.id));
  const put = (into: Record<string, string>, k: string, t: string, where: string): void => {
    const p = typeIdProblem(t);
    if (p !== null) { errors.push(`${where}: тип «${t}» — ${p}`); return; }
    if (into[k] !== undefined && into[k] !== t) { errors.push(`${where}: тип «${t}» спорит с «${into[k]}» — метка должна быть одна`); return; }
    into[k] = t;
  };
  for (const [id, b] of Object.entries(net.business ?? {})) {
    if (b.stepType !== undefined) {
      if (!ids.has(id)) errors.push(`business["${id}"].stepType: шага «${id}» в модели нет`);
      else put(steps, id, b.stepType, `business["${id}"].stepType`);
    }
    for (const [to, t] of Object.entries(b.routeTypes ?? {})) put(routes, `${id}.to.${to}`, t, `business["${id}"].routeTypes["${to}"]`);
  }
  for (const [id, t] of Object.entries(card?.stepTypes ?? {})) {
    if (!ids.has(id)) errors.push(`карточка: stepTypes — шага «${id}» в модели нет`);
    else put(steps, id, t, `карточка: stepTypes["${id}"]`);
  }
  for (const [p, t] of Object.entries(card?.routeTypes ?? {})) {
    if (edgePathOf(p) === null) errors.push(`карточка: routeTypes — «${p}» не путь выхода (нужно «A.to.B»)`);
    else put(routes, p, t, `карточка: routeTypes["${p}"]`);
  }
  for (const p of Object.keys(routes)) if (paramValue(net, p) === undefined) errors.push(`метка выхода «${p}»: такого выхода нет (или в эту цель ведут два ребра)`);
  return errors.length > 0 ? { errors } : { steps, routes };
}

export interface LabeledPath { path: string; key: string; param: PriorParam; type: string }

/** Числа модели, у которых есть тип: шаги с меткой (время, cv, своё терпение), выходы с меткой, приход. */
export function labeledPaths(net: SandboxNet, labels: Labels): LabeledPath[] {
  const out: LabeledPath[] = [];
  const add = (path: string, param: PriorParam, type: string): void => { out.push({ path, param, type, key: `${param}:${type}` }); };
  for (const st of net.stations) {
    const t = labels.steps[st.id];
    if (t === undefined) continue;
    add(`${st.id}.serviceMean`, 'serviceMean', t);
    add(`${st.id}.serviceCv`, 'serviceCv', t);
    if ((st.patienceMean ?? 0) > 0) add(`${st.id}.patienceMean`, 'patienceMean', t);
  }
  for (const [p, t] of Object.entries(labels.routes)) add(p, 'route', t);
  // приход: без типа (один на модель); при профиле λ(t) cv прихода не действует — в приор не идёт
  if (net.source.profile === undefined) add('source.cv', 'arrivalCv', '*');
  if ((net.source.patienceMean ?? 0) > 0) add('source.patienceMean', 'sourcePatience', '*');
  return out;
}

export type PointBasis = 'measured' | 'interview' | 'assumed' | 'gap';

/** Откуда число: замер/журнал/подтверждено → measured; иначе — как говорит метка. */
export function basisOf(net: SandboxNet, path: string): PointBasis {
  const o = originOf(net, path);
  // журнал — в любом виде: оценка `provenance` к этому числу или источник «журнал» у метки (даже при «условно»)
  if (o.tag === 'measured' || o.journal !== undefined || o.sources.some((s) => s.kind === 'log') || meaningOf(net, path).status === 'confirmed') return 'measured';
  if (o.tag === 'interview') return 'interview';
  if (o.tag === 'gap') return 'gap';
  return 'assumed';
}

/**
 * Ревью M1: для СБОРКИ приора — строже, чем для «перекрывает ли приор». В вилку идёт только то, что сам проект
 * называет замером: метка «замер» (не устаревшая — `originOf` переводит правленое в «условно»), подтверждённое
 * число, годная оценка журнала без метки. Слабый журнал под меткой «условно» (`weakJournal`, `--with-restored`)
 * приор перекрыть не даст (`basisOf`), но и в чужой приор замером не пойдёт.
 */
export function countsAsMeasurement(net: SandboxNet, path: string): boolean {
  return originOf(net, path).tag === 'measured' || meaningOf(net, path).status === 'confirmed';
}

/* ── точки кейса и хранилище ──────────────────────────────────────────── */

export interface CasePoint { key: string; value: number; basis: Exclude<PointBasis, 'gap'>; path: string }

export interface StoreCase { caseId: string; industry: string; origin: CaseOrigin; points: CasePoint[]; skipped: Array<{ path: string; why: string }> }

/** Числа кейса по меткам; время → минуты. «Не задано» — не число кейса. */
export function casePoints(net: SandboxNet, unit: TimeUnit | null, labels: Labels): { points: CasePoint[]; skipped: Array<{ path: string; why: string }> } {
  const points: CasePoint[] = [];
  const skipped: Array<{ path: string; why: string }> = [];
  for (const lp of labeledPaths(net, labels)) {
    const v = paramValue(net, lp.path);
    if (v === undefined || !Number.isFinite(v)) { skipped.push({ path: lp.path, why: 'числа нет' }); continue; }
    const b0 = basisOf(net, lp.path);
    if (b0 === 'gap') { skipped.push({ path: lp.path, why: 'не задано (заглушка) — не число кейса' }); continue; }
    let value = v;
    if (TIME_PARAMS.has(lp.param)) {
      if (unit === null) { skipped.push({ path: lp.path, why: 'единица времени модели не записана — время в приор не берётся' }); continue; }
      value = v * MIN_PER[unit];
    }
    const b: CasePoint['basis'] = countsAsMeasurement(net, lp.path) ? 'measured' : b0 === 'interview' ? 'interview' : 'assumed';
    points.push({ key: lp.key, value, basis: b, path: lp.path });
  }
  return { points, skipped };
}

export interface PriorStore {
  kind: typeof PRIOR_STORE_KIND;
  version: 1;
  /** true — только агрегаты без имён кейсов и путей (такой файл можно держать где угодно) */
  aggregated: boolean;
  cases?: StoreCase[];
  industries?: Record<string, AggIndustry>;
}

export interface AggParam {
  /** медианы кейсов (замеры), по возрастанию — без имён */
  real: number[];
  synthetic: number[];
  /** кейсов, где число есть, но не замер (допущение/интервью) — в вилку не идут */
  notMeasured: { real: number; synthetic: number };
}
export interface AggIndustry { cases: { real: number; synthetic: number }; params: Record<string, AggParam> }

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Агрегат по отраслям: кейс — один голос (медиана его замеров по ключу). */
export function aggregate(cases: readonly StoreCase[]): Record<string, AggIndustry> {
  // ревью LOW: id «constructor» / «__proto__» не должен попадать в прототип — словари без прототипа
  const out: Record<string, AggIndustry> = Object.create(null) as Record<string, AggIndustry>;
  for (const c of cases) {
    const ind = (out[c.industry] ??= { cases: { real: 0, synthetic: 0 }, params: Object.create(null) as Record<string, AggParam> });
    ind.cases[c.origin]++;
    const byKey = new Map<string, { m: number[]; other: number }>();
    for (const p of c.points) {
      const e = byKey.get(p.key) ?? { m: [], other: 0 };
      if (p.basis === 'measured') e.m.push(p.value); else e.other++;
      byKey.set(p.key, e);
    }
    for (const [k, e] of byKey) {
      const a = (ind.params[k] ??= { real: [], synthetic: [], notMeasured: { real: 0, synthetic: 0 } });
      if (e.m.length > 0) a[c.origin].push(median(e.m)); else a.notMeasured[c.origin]++;
    }
  }
  for (const ind of Object.values(out)) for (const a of Object.values(ind.params)) { a.real.sort((x, y) => x - y); a.synthetic.sort((x, y) => x - y); }
  return out;
}

export function storeAggregate(store: PriorStore): Record<string, AggIndustry> {
  if (!store.aggregated) return aggregate(store.cases ?? []);
  const out: Record<string, AggIndustry> = Object.create(null) as Record<string, AggIndustry>;
  for (const [k, v] of Object.entries(store.industries ?? {})) out[k] = { cases: v.cases, params: Object.assign(Object.create(null) as Record<string, AggParam>, v.params) };
  return out;
}

const isCount = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0;
const sortedFinite = (x: unknown): boolean => Array.isArray(x) && x.every((v, i) => typeof v === 'number' && Number.isFinite(v) && (i === 0 || (x[i - 1] as number) <= v));

/**
 * Ревью M5: агрегат проверяется на внутреннюю согласованность (иначе «3 кейса» и 8 чисел в вилке — подпись
 * «8 кейсов»). Подделку целиком (выдуманные кейсы) файл не отличит — хранилище есть доверенный файл владельца;
 * это сказано в отчёте. null — годен.
 */
export function aggProblem(industries: unknown): string | null {
  if (industries === null || typeof industries !== 'object' || Array.isArray(industries)) return 'industries — объект';
  for (const [ind, v0] of Object.entries(industries)) {
    const v = v0 as Partial<AggIndustry> | null;
    if (typeIdProblem(ind) !== null) return `отрасль «${ind}»: ${typeIdProblem(ind)}`;
    if (v === null || typeof v !== 'object' || v.cases === null || typeof v.cases !== 'object' || !isCount(v.cases.real) || !isCount(v.cases.synthetic)) return `«${ind}»: cases {real, synthetic} — целые ≥ 0`;
    if (v.params === null || typeof v.params !== 'object') return `«${ind}»: params — объект`;
    for (const [k, a0] of Object.entries(v.params)) {
      const a = a0 as Partial<AggParam> | null;
      if (a === null || typeof a !== 'object' || !sortedFinite(a.real) || !sortedFinite(a.synthetic) || a.notMeasured === undefined || !isCount(a.notMeasured.real) || !isCount(a.notMeasured.synthetic)) return `«${ind}» / «${k}»: real/synthetic — числа по возрастанию, notMeasured — целые`;
      if (a.real!.length + a.notMeasured.real > v.cases.real || a.synthetic!.length + a.notMeasured.synthetic > v.cases.synthetic) return `«${ind}» / «${k}»: чисел больше, чем кейсов (${v.cases.real} реальных, ${v.cases.synthetic} синтетических) — агрегат несогласован`;
    }
  }
  return null;
}

export function parseStore(text: string): PriorStore | string {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return 'хранилище приоров — не JSON'; }
  const o = raw as Partial<PriorStore> | null;
  if (o === null || typeof o !== 'object' || o.kind !== PRIOR_STORE_KIND || o.version !== 1) return `хранилище приоров: kind «${PRIOR_STORE_KIND}», version 1`;
  if (o.aggregated === true ? (o.industries === null || typeof o.industries !== 'object') : !Array.isArray(o.cases)) return 'хранилище приоров: нет cases (полное) или industries (агрегат)';
  if (o.aggregated === true) { const why = aggProblem(o.industries); if (why !== null) return `хранилище приоров: ${why}`; }
  else {
    for (const c of o.cases as unknown[]) {
      const x = c as Partial<StoreCase> | null;
      if (x === null || typeof x !== 'object' || typeof x.caseId !== 'string' || typeIdProblem(x.industry) !== null || (x.origin !== 'real' && x.origin !== 'synthetic') || !Array.isArray(x.points)
        || !x.points.every((p) => p !== null && typeof p === 'object' && typeof p.key === 'string' && typeof p.value === 'number' && Number.isFinite(p.value) && (p.basis === 'measured' || p.basis === 'interview' || p.basis === 'assumed'))) return 'хранилище приоров: кейс без caseId/industry/origin или с битыми точками';
    }
  }
  return o as PriorStore;
}

/* ── гейт и приор числа ───────────────────────────────────────────────── */

export interface PriorsCfg { minCases: number; minMeasuredCases: number; allowSynthetic: boolean }
export const priorsCfg = (over: Partial<PriorsCfg> = {}): PriorsCfg => ({ minCases: PRIORS_CONFIG.minCases, minMeasuredCases: PRIORS_CONFIG.minMeasuredCases, allowSynthetic: false, ...over });

export interface GateResult { ok: boolean; industry: string; real: number; synthetic: number; counted: number; need: number; synthetic_used: boolean; why: string }

/** ГЕЙТ этапа 12: реальных кейсов отрасли ≥ порога. Синтетика — только с allowSynthetic и с пометкой. */
export function industryGate(agg: Record<string, AggIndustry>, industry: string, cfg: PriorsCfg): GateResult {
  const c = agg[industry]?.cases ?? { real: 0, synthetic: 0 };
  const counted = c.real + (cfg.allowSynthetic ? c.synthetic : 0);
  const ok = counted >= cfg.minCases;
  const synthWord = c.synthetic > 0 ? (cfg.allowSynthetic ? `, из них синтетических ${c.synthetic} (СИНТЕТИКА — не замер, показ механизма)` : `; синтетических ${c.synthetic} — не засчитываются (синтетика — не замер)`) : '';
  const why = ok
    ? `гейт выполнен: в отрасли «${industry}» ${counted} кейсов из ${cfg.minCases}${synthWord}`
    : `в отрасли «${industry}» ${c.real} кейсов из ${cfg.minCases}${synthWord} — приор отрасли не применяю`;
  return { ok, industry, real: c.real, synthetic: c.synthetic, counted, need: cfg.minCases, synthetic_used: cfg.allowSynthetic && c.synthetic > 0, why };
}

export interface Prior { lo: number; hi: number; likely: number; n: number; coverage: number; synthetic: boolean }

/** Вилка приора по ключу (в единицах хранилища: время — минуты). Отказ — с причиной. */
export function priorFor(agg: Record<string, AggIndustry>, industry: string, key: string, cfg: PriorsCfg): Prior | { refused: string } {
  const g = industryGate(agg, industry, cfg);
  if (!g.ok) return { refused: g.why };
  const a = agg[industry]!.params[key];
  const vals = [...(a?.real ?? []), ...(cfg.allowSynthetic ? (a?.synthetic ?? []) : [])].sort((x, y) => x - y);
  const notM = (a?.notMeasured.real ?? 0) + (cfg.allowSynthetic ? (a?.notMeasured.synthetic ?? 0) : 0);
  if (vals.length < cfg.minMeasuredCases) {
    return { refused: `«${key}»: замер есть в ${vals.length} кейсах из ${cfg.minMeasuredCases}${notM > 0 ? ` (ещё в ${notM} — допущение, в приор не идёт)` : ''}` };
  }
  const lo = vals[0]!; const hi = vals[vals.length - 1]!;
  if (!(hi > lo)) return { refused: `«${key}»: все ${vals.length} кейсов дали одно число — вилка-точка, разброса между бизнесами не видно` };
  const n = vals.length;
  return { lo, hi, likely: median(vals), n, coverage: (n - 1) / (n + 1), synthetic: g.synthetic_used }; // ревью LOW: гейт открыла синтетика — пометка, даже если вилка из реальных
}

/* ── применение к новой модели ────────────────────────────────────────── */

export type ApplyStatus = 'applied' | 'measured' | 'interview' | 'own-range' | 'refused' | 'dead';
export interface ApplyItem { path: string; key: string; status: ApplyStatus; why: string; value?: number; lo?: number; hi?: number; was?: number; n?: number }

const sig = (x: number): number => +x.toPrecision(4);

export function priorNote(industry: string, p: Prior, loM: number, hiM: number, likelyM: number): string {
  return `${PRIOR_NOTE_PREFIX} «${industry}», ${p.n} кейсов${p.synthetic ? ' (СИНТЕТИКА — не замер)' : ''}: ${sig(loM)}–${sig(hiM)}, медиана ${sig(likelyM)}; следующий бизнес в вилке ≈ ${Math.round(p.coverage * 100)} %`;
}

/** Метка — приор отрасли (не замер): по тексту источника, который пишет только `applyPriors`. */
export function isPriorMark(m: ParamMark | undefined): boolean {
  return m !== undefined && m.tag !== 'measured' && typeof m.source === 'string' && m.source.startsWith(PRIOR_NOTE_PREFIX);
}

/**
 * Приор отрасли на неизмеренные числа модели. Гейт не выполнен — ни одного числа (все `refused` с причиной гейта).
 * Замер/журнал/интервью/своя вилка — не трогаются. «Не задано» получает медиану приора; прочие — своё число, вилку
 * приора (число вне вилки — вилка расширяется до него, с пометкой).
 */
export function applyPriors(net: SandboxNet, unit: TimeUnit | null, labels: Labels, agg: Record<string, AggIndustry>, industry: string, cfg: PriorsCfg): { net: SandboxNet; items: ApplyItem[]; gate: GateResult } {
  const gate = industryGate(agg, industry, cfg);
  const items: ApplyItem[] = [];
  let out = net;
  for (const lp of labeledPaths(net, labels)) {
    const v = paramValue(out, lp.path);
    const base = { path: lp.path, key: lp.key };
    if (v === undefined || !Number.isFinite(v)) { items.push({ ...base, status: 'refused', why: 'числа нет' }); continue; }
    const b = basisOf(out, lp.path);
    if (b === 'measured') { items.push({ ...base, status: 'measured', why: 'замер/журнал перекрывает приор — число не тронуто', value: v }); continue; }
    if (b === 'interview') { items.push({ ...base, status: 'interview', why: 'число из интервью этого бизнеса — приор не подставлен (задайте вилку сами)', value: v }); continue; }
    const mark = out.params?.[lp.path];
    // ревью LOW: число правили после замера — след замера не затираем приором, человек разбирается сам
    // (только у бывшего замера/журнала: поправленное допущение — обычное допущение)
    const stale = mark?.tag === 'measured' || (mark?.sources ?? []).some((s) => s.kind === 'log') ? originOf(out, lp.path).staleNote : undefined;
    if (stale !== undefined) { items.push({ ...base, status: 'refused', why: `${stale} — приор не подставлен, сначала разберитесь с замером`, value: v }); continue; }
    if (mark?.lo !== undefined && mark.hi !== undefined && !isPriorMark(mark)) { items.push({ ...base, status: 'own-range', why: 'у числа своя вилка — приор её не заменяет', value: v }); continue; }
    // гейт — внутри priorFor (тот же текст причины); отдельной проверки не нужно (мутант M14 эквивалентен)
    const p = priorFor(agg, industry, lp.key, cfg);
    if ('refused' in p) { items.push({ ...base, status: 'refused', why: p.refused, value: v }); continue; }
    if (TIME_PARAMS.has(lp.param) && unit === null) { items.push({ ...base, status: 'refused', why: 'единица времени модели не записана — время приора (минуты) не перевести', value: v }); continue; }
    const k = TIME_PARAMS.has(lp.param) ? 1 / MIN_PER[unit!] : 1;
    const likely = sig(p.likely * k);
    let lo = sig(p.lo * k); let hi = sig(p.hi * k);
    // ревью H1: долю выхода не сдвигаем никогда — сдвиг перекроит соседние выходы (и их замеры); «не задано» у доли
    // получает только вилку приора, число остаётся как есть
    const gap = b === 'gap' && lp.param !== 'route';
    const value = gap ? likely : v;
    let why = gap ? `не задано → медиана приора ${likely}` : b === 'gap' ? 'не задано (доля выхода): вилка приора, число не сдвинуто — сдвиг перекроил бы соседние выходы' : 'допущение → вилка приора';
    if (value < lo || value > hi) { why += `; число ${value} вне вилки отрасли ${lo}–${hi} — вилка расширена до него (проверьте допущение)`; lo = Math.min(lo, value); hi = Math.max(hi, value); }
    const { lo: _l, hi: _h, source: _s, at, ...rest } = mark ?? { tag: 'assumed' as const };
    // «не задано» получает новое число — прежнее `at` о старом числе; у допущения число то же, `at` остаётся
    const next: ParamMark = { ...rest, ...(!gap && at !== undefined ? { at } : {}), tag: 'assumed', source: priorNote(industry, p, lo, hi, likely), lo, hi };
    const rp = rangeProblem(out, lp.path, next);
    if (rp !== null) { items.push({ ...base, status: 'dead', why: rp, value: v }); continue; }
    try {
      let n2 = gap ? withParam(out, lp.path, value) : out;
      withParam(n2, lp.path, lo); withParam(n2, lp.path, hi);
      n2 = setMark(n2, lp.path, next);
      out = n2;
    } catch (e) { items.push({ ...base, status: 'refused', why: e instanceof Error ? e.message : String(e), value: v }); continue; }
    items.push({ ...base, status: 'applied', why, value, lo, hi, n: p.n, ...(gap ? { was: v } : {}) });
  }
  return { net: out, items, gate };
}
