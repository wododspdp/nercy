/**
 * U2-П1 — ценность информации по РЕШЕНИЮ (этап 1 роудмапа «доверие», `ops readiness --voi`). Б-42: эвристика
 * «размах × вес источника» (`robustness.ts`, `MeasureItem.score`) отвечала «что сильнее двигает итог»; здесь вопрос
 * другой — «какой замер может ПОМЕНЯТЬ ВЫБОР между вариантами и сколько стоит не знать число».
 *
 *   • Решение — то же правило, что печатает `ops compare`: вариант рекомендуется, только если он лучше базы значимо
 *     и существенно (`materialVerdict`, порог `--min-effect`); из таких — лучший по среднему; иначе — «оставить базу».
 *   • Неизмеренные числа — с меткой не «замер» и не подтверждённые журналом. Вилка — из метки (мин–макс); нет вилки —
 *     ДОПУЩЕНИЕ ±`VOI_DEFAULT_REL` (так и подписано в выводе). Мёртвые числа (не действуют в симуляции) — вне счёта,
 *     с причиной.
 *   • Отсев: число на ОБОИХ краях вилки (по одному, прочие — как в модели) — меняется ли рекомендация. Не меняется —
 *     EVPPI = 0 (замер выбор не поменяет), остаётся только размах метрики («двигает итог, но не решение»).
 *   • Меняется — сетка из `VOI_GRID.length` равновероятных точек (квантили треугольного мин/вероятное/макс):
 *     EVPPI = средняя по точкам потеря рекомендации «как сейчас» против рекомендации при знании числа — только там,
 *     где парная разность (общие случайные числа) значима; в шуме — 0. Порог выбора — бисекцией.
 *   • Сколько наблюдений: CI замера (95 %, t-поправка) уже расстояния от текущего числа до порога. Формула — только
 *     для среднего (время шага/дороги), потока (интервалы между приходами) и доли (биномиальная), при выполненных
 *     условиях; иначе отказ с причиной.
 *   • Стоп: совместная EVPI (все вилки сразу, `VOI_JOINT_SAMPLES` наборов) ≤ порога существенности → «дальше мерить
 *     не окупается».
 *
 * Всё детерминировано сидом (CRN движка + mulberry32 розыгрыша). LLM здесь ничего не считает.
 */
import { tCritical95 } from '@ops/analytic';
import { validateSandbox, type SandboxNet } from './sandbox.js';
import { deadCvProblem, paramValue, rangeProblem, withParam, type ParamTag } from './param-marks.js';
import { originOf, CV_MIN_N } from './origin.js';
import { meaningOf } from '../contract/migrate.js';
import { markablePaths, unreadNumber, unreadPaths } from './assumptions.js';
import { numWord, rng, specsAt, triangular } from './robustness.js';
import { materialVerdict, metricInCurrency, scenarioMetric, scenarioReport, type CompareMetricId, type ScenarioReport, type ScenarioSpec } from './scenarios.js';
import type { EconomicsSpec } from './economics.js';
import { basisOf, isPriorMark } from './industry-priors.js'; // U3-P9
import { payroll } from './payroll.js'; // U3-П1 (ревью M3)
import { COMPARE_MIN_EFFECT_PCT } from './materiality.js';
import { singleOfVoi, type SingleAssumption } from './single-assumption.js'; // U3-П1

/* ── константы метода ─────────────────────────────────────────────────── */

/** Вилка числа без вилки — ДОПУЩЕНИЕ: ±25 % от значения (доли и присутствие — внутри 0…1). */
export const VOI_DEFAULT_REL = 0.25;
/** Равновероятные точки сетки (середины пяти равных по вероятности долей треугольного распределения). */
export const VOI_GRID: readonly number[] = [0.1, 0.3, 0.5, 0.7, 0.9];
/** Повторов на точку по умолчанию (CLI `--R` перекрывает). */
export const VOI_R = 20;
/** Сколько чисел, меняющих рекомендацию на краях, идут в сетку (первые — с большей потерей на краю). */
export const VOI_MAX_PARAMS = 8;
/** Наборов «все вилки сразу» для совместной EVPI. */
export const VOI_JOINT_SAMPLES = 16;
/** Шагов бисекции порога выбора. */
export const VOI_BISECT_STEPS = 4;
/** Больше наблюдений — «замером не снять». */
export const VOI_N_MAX = 10000;
/** Нормальное приближение доли: n·p и n·(1 − p) не меньше этого. */
export const VOI_BINOM_MIN = 10;
/** cv > 1 (тяжёлый хвост) — нормальное приближение среднего не раньше этого n. */
export const VOI_HEAVY_MIN_N = 30;

/* ── типы ─────────────────────────────────────────────────────────────── */

export type VoiExcludeKind = 'measured' | 'dead' | 'structural' | 'unmovable' | 'limit' | 'metric';

export interface VoiExcluded { path: string; kind: VoiExcludeKind; why: string }

export interface VoiSampleSize {
  /** наблюдений; null — формула не применена (см. `refused`); 0 — замер не нужен (выбор в вилке не меняется) */
  n: number | null;
  /** что считать одним наблюдением */
  unit: string;
  formula?: string;
  /** условия, при которых формула верна, и какие её входы — сами допущения */
  conditions: string[];
  refused?: string;
}

export interface VoiGridPoint {
  q: number;
  value: number;
  /** id рекомендации в этой точке; null — набор не посчитан (сеть не прошла проверку) */
  recommended: string | null;
  /** потеря рекомендации «как сейчас» против рекомендации точки (единицы метрики, ≥ 0; в шуме — 0) */
  regret: number;
  /** рекомендация другая, но разность в шуме прогона */
  soft?: true;
}

export interface VoiItem {
  path: string;
  value: number;
  lo: number;
  hi: number;
  /** `mark` — вилка из метки; `default` — ДОПУЩЕНИЕ ±VOI_DEFAULT_REL (вилки у числа нет); U3-P9: `prior` — приор отрасли (разброс между бизнесами, не замер) */
  rangeBasis: 'mark' | 'default' | 'prior';
  tag: ParamTag | null;
  /** ожидаемая потеря от выбора без замера (EVPPI), единицы метрики; 0 — замер выбор не меняет */
  evppi: number;
  /** EVPPI в долях |итога рекомендации| */
  evppiRel: number | null;
  /** доля вероятности вилки, где рекомендация другая (по сетке; без сетки — 0) */
  switchShare: number;
  /** размах метрики рекомендации «как сейчас» между краями вилки — «двигает итог», не «меняет решение» */
  spread: number;
  /** рекомендация на краях вилки */
  edges: { lo: string | null; hi: string | null };
  /** порог выбора: между `holdsUpTo` (рекомендация как сейчас) и `flipsAt` (другая — `beyond`) */
  threshold: { side: 'lo' | 'hi'; holdsUpTo: number; flipsAt: number; at: number; beyond: string } | null;
  grid?: VoiGridPoint[];
  /**
   * U3-П2 (Б-703): края дали ту же рекомендацию, а точка внутри вилки — другую (немонотонное переключение);
   * поле есть только при `interior > 0` и найденном переключении
   */
  interiorSwitch?: { value: number; recommended: string };
  sample: VoiSampleSize;
  why: string;
}

export interface VoiAlternative { id: string; label: string; mean: number; verdict: string }

export interface VoiReport {
  metric: CompareMetricId;
  metricLabel: string;
  unit: string;
  lowerIsBetter: boolean;
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  minEffectPct: number;
  defaultRel: number;
  alternatives: VoiAlternative[];
  /** рекомендация при числах «как в модели»; null — развилки нет (один вариант) */
  decision: { id: string; label: string; text: string } | null;
  decisionWhy?: string;
  /** по убыванию EVPPI, потом доли переключения, потом размаха */
  items: VoiItem[];
  /** что мерить первым (путь) — только число, которое меняет выбор; null — такого нет */
  measureFirst: string | null;
  /** как упорядочил бы чистый размах метрики (для сравнения: размах ≠ ценность для решения) */
  spreadOrder: string[];
  joint: { samples: number; valid: number; switchShare: number; evpi: number; evpiRel: number | null } | null;
  stop: { stop: boolean; why: string;
    /**
     * U3-П1 (этап 7): порог стопа — откуда и почему. Потеря выбора без замеров сравнивается с порогом существенности
     * решения (`--min-effect` % от среднего базы; по умолчанию — конфиг `COMPARE_MIN_EFFECT_PCT`, logic/materiality.ts)
     */
    threshold?: VoiStopThreshold };
  excluded: VoiExcluded[];
  /** U3-П1: держится ли рекомендация на одном допущении (по порогам выбора чисел, по одному); null — развилки нет */
  single?: SingleAssumption | null;
  /** U3-П1 (Б-702): цена рычагов вариантов в решении — вычтена ли из прибыли и почему */
  leverCost?: VoiLeverCost[];
  /** прогонов набора (точек × все варианты × R повторов) */
  runs: number;
  /** U3-П2 (Б-703): точек внутри вилки с каждой стороны (только при `interior > 0`) */
  interior?: number;
  method: string;
  text: string[];
}

/** U3-П1: порог стопа «дальше мерить не окупается». */
export interface VoiStopThreshold {
  /** порог в единицах метрики */
  value: number;
  unit: string;
  /** % от среднего базы */
  pct: number;
  /** откуда процент: флаг `--min-effect` или конфиг по умолчанию */
  from: 'flag' | 'config';
  /** где конфиг: имя константы и файл */
  config: string;
  /** обоснование порога словами */
  basis: string;
}

/** U3-П1 (Б-702): цена рычага варианта (в неделю, оценка заказчика) в решении. */
export interface VoiLeverCost {
  id: string;
  label: string;
  perWeek: number;
  /** за окно расчёта (горизонт − прогрев); null — единица времени не задана (costs.unitsPerWeek) */
  perWindow: number | null;
  /** вычтена из прибыли варианта во всех точках расчёта */
  applied: boolean;
  why: string;
}

export interface VoiCfg {
  seed: number;
  R?: number;
  warmup: number;
  horizon: number;
  metric: CompareMetricId;
  economics?: EconomicsSpec;
  minEffectPct: number;
  eventBudget?: number;
  defaultRel?: number;
  maxParams?: number;
  jointSamples?: number;
  /**
   * U3-П2 (Б-703): точек ВНУТРИ вилки с каждой стороны от числа у кандидатов с одинаковой рекомендацией на обоих краях
   * (равномерно между числом и краем). 0 / нет — как раньше (немонотонное переключение не ловится, так и сказано в `method`).
   */
  interior?: number;
  /** U3-П1: процент порога пришёл флагом (`--min-effect`), а не из конфига по умолчанию */
  minEffectFrom?: 'flag' | 'config';
  /**
   * U3-П1 (Б-702): цена рычагов вариантов в неделю — id варианта → цена и откуда она уже может быть в модели. Только у
   * метрики «прибыль» вычитается `perWeek × недель окна` (иначе по прибыли рычаг выигрывает бесплатно), если её нет в
   * ФОТ модели (`inModel`); у метрики времени не вычитается — сказано в выводе. Нет поля — как было.
   */
  leverCosts?: Readonly<Record<string, { label: string; perWeek: number; inModel: boolean }>>;
}

/**
 * U3-П1 (Б-702): ставка нанятого — уже ФОТ модели? Вариант добавил человека со ставкой или людей на шаг со ставкой —
 * цена рычага в прибыли уже есть (вычесть её ещё раз — двойной счёт).
 */
export function leverCostInModel(base: SandboxNet, variant: SandboxNet): boolean {
  // ревью U3-П1 (M3): тот же ФОТ, что в прибыли (`payroll`: смены, пул, внешние, обед), за неделю с начала; без своей
  // цены прибора в файле учебная цена — не деньги бизнеса, её рост «ценой в модели» не считается (0)
  const window = base.costs?.unitsPerWeek ?? 168;
  const fallback = base.costs?.costPerServer ?? 0;
  const b = payroll(base, window, fallback).total;
  const v = payroll(variant, window, fallback).total;
  return v > b + 1e-9 * Math.max(1, Math.abs(b));
}

/** U3-П1 (Б-702): отчёт сравнения с ценой рычагов, вычтенной из прибыли вариантов (вердикт пары — тем же порогом, что у движка). */
export function withLeverCost(rep: ScenarioReport, perWindow: ReadonlyMap<string, number>): ScenarioReport {
  if (perWindow.size === 0) return rep;
  const rows = rep.rows.map((r) => {
    const c = perWindow.get(r.id);
    if (c === undefined || c === 0) return r;
    const diff = r.diff - c; const ciLo = r.ciLo - c; const ciHi = r.ciHi - c;
    if (r.verdict === 'not-run') return { ...r, mean: r.mean - c, diff, ciLo, ciHi };
    const half = (r.ciHi - r.ciLo) / 2;
    // тот же порог, что у движка: |разность| > половины интервала. Интервал нулевой (ревью M2): движок различает только
    // точную пару — тогда и до вычета вердикт был «лучше/хуже»; нулевой разброс неточной пары он держит «неразличимо»
    const exact = half === 0 && r.verdict !== 'indistinguishable';
    const significant = Number.isFinite(half) && (half > 0 ? Math.abs(diff) > half : exact && diff !== 0);
    const verdict = significant ? (diff > 0 ? 'better' as const : 'worse' as const) : 'indistinguishable' as const;
    return { ...r, mean: r.mean - c, diff, ciLo, ciHi, verdict };
  });
  const scenarios = rep.run.scenarios.map((s) => {
    const c = perWindow.get(s.id);
    return c === undefined || c === 0 ? s : { ...s, mean: s.mean - c, perRep: s.perRep.map((x) => x - c) };
  });
  return { ...rep, rows, run: { ...rep.run, scenarios } };
}

/* ── кандидаты ────────────────────────────────────────────────────────── */

interface Cand { path: string; value: number; lo: number; hi: number; basis: 'mark' | 'default' | 'prior' /* U3-P9 */; tag: ParamTag | null }

const isInt = (path: string): boolean => /\.servers$/.test(path);
// ревью U2-П1 (п.9): доли агента (переделка, эскалация) и пригодность подзадачи — тоже 0…1
const isShareLike = (path: string): boolean => /\.to\./.test(path) || /^class\.[^.]+\.share$/.test(path) || /^person\.[^.]+\.presence$/.test(path)
  || /\.agent\.(reworkShare|escalateShare)$/.test(path) || /\.sub\.[^.]+\.fit$/.test(path);
const isMoney = (path: string): boolean => (/\.rate$/.test(path) && (path.startsWith('person.') || !path.includes('.to.'))) || /\.agent\.costPerCall$/.test(path);
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** Неизмеренные живые числа модели с вилкой (метка или допущение ±rel); прочие — в `excluded` с причиной. */
export function voiCandidates(net: SandboxNet, metric: CompareMetricId, rel: number, excluded: VoiExcluded[]): Cand[] {
  const out: Cand[] = [];
  const paths = markablePaths(net);
  if (net.source.profile !== undefined && !paths.includes('source.lambda')) paths.push('source.lambda');
  // `markablePaths` молча отбрасывает числа, которые движок не читает, — назвать их (мёртвые), а не потерять
  // U3-П2 (Б-701): тот же список, что readiness называет в `unread` (`unreadPaths`), — один источник правды
  for (const { path: p } of unreadPaths(net)) if (!paths.includes(p)) paths.push(p);
  for (const path of paths) {
    const value = paramValue(net, path);
    if (value === undefined || !Number.isFinite(value)) continue;
    if (path === 'costs.unitsPerWeek') continue; // единица времени — не число процесса
    const o = originOf(net, path);
    // U3-P9 (ревью M4): у числа с вилкой приора журнал — замер (как в `ops priors apply`), приор больше не в счёт
    if (o.tag === 'measured' || meaningOf(net, path).status === 'confirmed' || (isPriorMark(net.params?.[path]) && basisOf(net, path) === 'measured')) {
      excluded.push({ path, kind: 'measured', why: 'уже измерено (замер или журнал) — в ценность информации не входит' });
      continue;
    }
    // мёртвые числа: движок их не читает (λ при профиле — масштаб профиля, он действует)
    const dead = deadCvProblem(net, path) ?? (path !== 'source.lambda' && unreadNumber(net, path) ? `«${path}» в симуляции не действует (задаёт профиль или расписание)` : null);
    if (dead !== null) { excluded.push({ path, kind: 'dead', why: dead }); continue; }
    if (isMoney(path) && metric !== 'profit') { excluded.push({ path, kind: 'metric', why: `ставка — деньги: на метрику «${metric}» не действует` }); continue; }
    const mark = net.params?.[path];
    let lo: number; let hi: number; let basis: Cand['basis'];
    if (mark?.lo !== undefined && mark.hi !== undefined) {
      lo = Math.min(mark.lo, mark.hi); hi = Math.max(mark.lo, mark.hi); basis = isPriorMark(mark) ? 'prior' : 'mark'; // U3-P9: вилка из приора отрасли
    } else {
      if (isInt(path)) { excluded.push({ path, kind: 'structural', why: 'число людей/мест — структура (пересчитывается, а не оценивается); сомневаетесь — задайте вилку' }); continue; }
      if (value === 0) { excluded.push({ path, kind: 'unmovable', why: 'число 0: относительная вилка пуста — задайте вилку (мин–макс)' }); continue; }
      lo = value * (1 - rel); hi = value * (1 + rel); basis = 'default';
      if (lo > hi) [lo, hi] = [hi, lo];
      if (isShareLike(path)) { lo = Math.max(0, lo); hi = Math.min(1, hi); }
    }
    if (isInt(path)) { lo = Math.max(1, Math.ceil(lo)); hi = Math.floor(hi); }
    if (!(hi > lo)) { excluded.push({ path, kind: 'unmovable', why: 'вилка-точка: двигать некуда' }); continue; }
    const rp = rangeProblem(net, path, { tag: mark?.tag ?? 'assumed', lo, hi });
    if (rp !== null) { excluded.push({ path, kind: 'unmovable', why: rp }); continue; }
    try { withParam(net, path, lo); withParam(net, path, hi); } catch (e) {
      excluded.push({ path, kind: 'unmovable', why: e instanceof Error ? e.message : String(e) });
      continue;
    }
    out.push({ path, value, lo, hi, basis, tag: o.tag ?? null });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/* ── объём выборки ────────────────────────────────────────────────────── */

const Z95 = 1.959964;
/**
 * Наименьшее n, при котором 95 % полуширина t·σ/√n ≤ δ (t — Стьюдент, n − 1 степеней). Старт — нормальная оценка
 * (t ≥ z, меньше не бывает), дальше — по одному: итерация n ← (t·σ/δ)² у малых n колеблется (6 ↔ 7).
 */
export function nForHalfWidth(sigma: number, delta: number): number {
  let n = Math.max(2, Math.ceil((Z95 * sigma / delta) ** 2));
  if (n > VOI_N_MAX * 10) return n;
  while (tCritical95(n - 1) * sigma / Math.sqrt(n) > delta) n++;
  return n;
}

const tagWord = (net: SandboxNet, path: string): string => {
  const t = originOf(net, path).tag;
  return t === 'measured' ? 'замер' : t === 'interview' ? 'из интервью' : t === 'gap' ? 'не задано' : 'допущение';
};

/**
 * Сколько наблюдений нужно, чтобы 95 % интервал числа стал уже расстояния `delta` от текущего значения до порога
 * выбора («если замер подтвердит текущее число, вывод перестанет от него зависеть»). Только при выполненных условиях.
 */
export function sampleSizeFor(net: SandboxNet, path: string, value: number, delta: number, at?: number): VoiSampleSize {
  const refuse = (unit: string, why: string, conditions: string[] = []): VoiSampleSize => ({ n: null, unit, conditions, refused: why });
  if (!(delta > 0) || !Number.isFinite(delta)) return refuse('—', 'порог выбора совпал с текущим числом: варианты равноценны здесь — замером развилку не снять');
  const cap = (n: number, unit: string, formula: string, conditions: string[]): VoiSampleSize => (n > VOI_N_MAX
    ? refuse(unit, `нужно больше ${VOI_N_MAX} наблюдений (${n}): число у самой границы выбора, варианты почти равноценны — замером развилку не снять, решайте по другим основаниям`, conditions)
    : { n, unit, formula, conditions });
  // среднее времени: шаг, свой класс, дорога
  const mean = /^(.+)\.serviceMean$/.exec(path) ?? /^(.+)\.meanTime$/.exec(path);
  if (mean !== null) {
    const owner = mean[1]!;
    let cv: number | undefined; let cvPath: string;
    const cls = /^class\.([^.]+)$/.exec(owner);
    if (cls !== null) { cv = net.source.classes?.find((c) => c.id === cls[1])?.serviceCv; cvPath = `class.${cls[1]}.serviceCv`; }
    else if (path.endsWith('.meanTime')) { cv = net.transits?.find((t) => t.id === owner)?.cv; cvPath = `${owner}.cv`; }
    else {
      const st = net.stations.find((s) => s.id === owner);
      // ревью U2-П1 (п.4): у формы «по квантилям» разброс задают точки, serviceCv не действует — σ из него не брать
      if (st?.shape === 'quantiles') return refuse('выполнений шага', 'форма «по квантилям журнала»: разброс задают точки, а не cv — нормальная формула объёма к ним не применяется; ориентир — журнал, из которого точки сняты');
      cv = st?.serviceCv; cvPath = `${owner}.serviceCv`;
    }
    const unit = path.endsWith('.meanTime') ? 'поездок (время в пути, по одной)' : 'выполнений шага (время каждого, по одному)';
    if (cv === undefined || !Number.isFinite(cv)) return refuse(unit, `разброс одного наблюдения неизвестен (${cvPath} не задан) — σ взять неоткуда`);
    if (!(cv > 0)) return refuse(unit, `${cvPath} = 0 (время ровное): разброса нет — формула объёма не нужна, но cv = 0 само допущение; проверьте его одним-двумя замерами`);
    const sigma = cv * value;
    let n = nForHalfWidth(sigma, delta);
    const conditions = [
      'наблюдения независимы: разные заявки, не подряд у одного исполнителя и не в один час',
      `σ одного наблюдения = cv × среднее = ${numWord(cv)} × ${numWord(value)}; cv — ${tagWord(net, cvPath)} (${cvPath})`,
      'нормальное приближение среднего (95 %, t-поправка)',
    ];
    if (cv > 1) { n = Math.max(n, VOI_HEAVY_MIN_N); conditions.push(`cv > 1 (тяжёлый хвост): не меньше ${VOI_HEAVY_MIN_N} наблюдений`); }
    return cap(n, unit, `n = (t·cv·μ/δ)², δ = ${numWord(delta)}`, conditions);
  }
  // поток: интервалы между приходами
  if (path === 'source.lambda' || /^class\.[^.]+\.lambda$/.test(path)) {
    if (!(value > 0)) return refuse('приходов', 'поток 0 — нечего наблюдать');
    const profile = path === 'source.lambda' ? net.source.profile !== undefined : true;
    const cva = profile ? 1 : net.source.cv;
    if (!(cva > 0)) return refuse('приходов', 'source.cv = 0 (приход по часам ровно): разброса нет — хватит одного честного подсчёта за период');
    // ревью U2-П1 (п.3): λ̂ = 1/ḡ — граница интервала λ не переходит порог λₜ ⇔ относительная полуширина ≤ |λₜ − λ|/λₜ
    const lt = at !== undefined && at > 0 ? at : value;
    const rel = delta / lt;
    const n = nForHalfWidth(cva, rel);
    const conditions = [
      profile ? 'приход по профилю: внутри часа — пуассоновский (cv интервалов = 1); считать целыми периодами профиля (сутки/неделя), иначе пики перекосят среднюю'
        : `cv интервалов между приходами = ${numWord(cva)} — ${tagWord(net, 'source.cv')} (source.cv)`,
      'приходы независимы (поток не подстроен под очередь)',
      `≈ ${numWord(n / value)} ед. времени наблюдения при текущем потоке`,
    ];
    return cap(n, 'приходов (подряд, с отметкой времени)', `n = (t·cvₐ·λ/δ)², δ = ${numWord(delta)}`, conditions);
  }
  // доля: биномиальная
  if (isShareLike(path)) {
    const p = value;
    const unit = path.startsWith('person.') ? 'случайных проверок «на месте ли» (в разные часы смены)' : path.startsWith('class.') ? 'заявок (какого они типа)' : `заявок, вышедших из «${path.slice(0, path.indexOf('.to.'))}» (куда ушла)`;
    if (!(p > 0 && p < 1)) return refuse(unit, `доля ${numWord(p)} на краю 0…1: нормальное приближение не годится — нужна точная биномиальная оценка`);
    let n = Math.max(2, Math.ceil(Z95 ** 2 * p * (1 - p) / delta ** 2));
    const floor = Math.ceil(VOI_BINOM_MIN / Math.min(p, 1 - p));
    const conditions = ['наблюдения независимы (разные заявки / случайные моменты, не подряд)', `нормальное приближение доли: n·p ≥ ${VOI_BINOM_MIN} и n·(1−p) ≥ ${VOI_BINOM_MIN}`];
    if (n < floor) { n = floor; conditions.push(`поднято до ${floor}: иначе n·p < ${VOI_BINOM_MIN}`); }
    return cap(n, unit, `n = z²·p(1−p)/δ², δ = ${numWord(delta)}`, conditions);
  }
  if (isInt(path)) return refuse('пересчёт', 'людей/места пересчитывают, а не оценивают выборкой: одного честного пересчёта по сменам хватит');
  if (/\.(serviceCv|cv)$/.test(path)) return refuse('наблюдений', `для разброса (cv) формула объёма требует формы распределения (нормальность), её нет; ориентир — журнал от ${CV_MIN_N} записей`);
  if (isMoney(path)) return refuse('документ', 'ставка — из документа (ведомость, договор), а не из выборки');
  return refuse('наблюдений', 'для этого числа формулы объёма выборки нет — замерьте и посмотрите, сузилась ли вилка');
}

/* ── решение ──────────────────────────────────────────────────────────── */

/** Рекомендация точки и сырьё для парных разностей (экспорт — для замков). */
export interface Decided { id: string; sign: number; means: Map<string, number>; per: Map<string, number[]>; keys: Map<string, string | undefined>; baseMean: number }

/** Рекомендация по отчёту сравнения — правило `ops compare`: значимо и существенно лучше базы, из таких — лучший. */
export function decide(rep: ScenarioReport, baseId: string, lowerIsBetter: boolean, minEffectPct: number): Decided {
  const sign = lowerIsBetter ? -1 : 1;
  const baseRow = rep.rows.find((r) => r.id === baseId)!;
  let best = baseId;
  let bestU = -Infinity;
  for (const r of rep.rows) {
    if (r.id === baseId) continue;
    if (materialVerdict(r.verdict, r.diff, baseRow.mean, minEffectPct).verdict !== 'better') continue;
    const u = sign * r.mean;
    if (u > bestU || (u === bestU && r.id < best)) { best = r.id; bestU = u; }
  }
  const means = new Map(rep.run.scenarios.map((s) => [s.id, s.mean]));
  const per = new Map(rep.run.scenarios.map((s) => [s.id, s.perRep]));
  const keys = new Map(rep.run.scenarios.map((s) => [s.id, s.engineKey]));
  return { id: best, sign, means, per, keys, baseMean: baseRow.mean };
}

/** Потеря рекомендации `d0` против `d` в этой точке: парная разность значима (95 %, t) — она; иначе 0 (в шуме). */
export function regretOf(dd: Decided, d0: string): { regret: number; soft: boolean } {
  if (dd.id === d0) return { regret: 0, soft: false };
  const a = dd.per.get(d0) ?? []; const b = dd.per.get(dd.id) ?? [];
  const n = Math.min(a.length, b.length);
  const ds: number[] = [];
  for (let i = 0; i < n; i++) { const x = dd.sign * (b[i]! - a[i]!); if (Number.isFinite(x)) ds.push(x); }
  if (ds.length < 2) return { regret: 0, soft: true };
  const m = ds.reduce((s, x) => s + x, 0) / ds.length;
  const sd = Math.sqrt(ds.reduce((s, x) => s + (x - m) ** 2, 0) / (ds.length - 1));
  const exact = sd === 0 && dd.keys.get(d0) !== undefined && dd.keys.get(d0) === dd.keys.get(dd.id);
  const sig = exact ? m > 0 : sd > 0 && m - tCritical95(ds.length - 1) * sd / Math.sqrt(ds.length) > 0;
  return sig ? { regret: m, soft: false } : { regret: 0, soft: true };
}

/* ── стоп-критерий ────────────────────────────────────────────────────── */

export interface VoiStopIn {
  hasDecision: boolean;
  candidates: number;
  joint: VoiReport['joint'];
  /** наибольшая EVPPI одного числа */
  maxItem: number;
  /** хоть одно число по одному меняет рекомендацию где-то в вилке */
  anySwitch: boolean;
  /** ревью U2-П1 (п.6): чисел, меняющих выбор на краю, не вошедших в сетку (лимит) — их потеря не посчитана */
  capped: number;
  /** U3-П2 (Б-703, ревью п.3): числа, у которых проба внутри вилки меняет выбор, а сетка прошла мимо (EVPPI по сетке 0 — занижена) */
  interiorMissed?: readonly string[];
  /** повторов на точку (для подсказки «поднимите --R») */
  R: number;
  /** порог существенности в единицах метрики (`--min-effect` % от среднего базы) */
  material: number;
  best: { path: string; evppi: number; n: number | null } | null;
  unit: string;
  minEffectPct: number;
  decisionLabel: string;
}

/**
 * «Дальше мерить не окупается»: (1) ни одно число — ни по одному, ни все сразу — выбор не меняет; или (2) и совместная
 * EVPI, и наибольшая EVPPI числа — не больше порога существенности (ожидаемая потеря от выбора без замеров мала).
 */
export function voiStop(x: VoiStopIn): VoiReport['stop'] {
  const j = x.joint;
  if (!x.hasDecision) return { stop: false, why: 'развилки нет (один вариант): ценность информации для решения не определена — ниже только размах метрики; дайте варианты файлами или рычаги в модели' };
  if (x.candidates === 0) return { stop: true, why: 'неизмеренных живых чисел нет — мерить нечего' };
  // U3-П2 (Б-703): переключение поймано пробой внутри вилки, сетка его не видит — «не окупается» не доказано
  if (x.interiorMissed !== undefined && x.interiorMissed.length > 0 && x.maxItem <= x.material) {
    return { stop: false, why: `не доказано «не окупается»: у ${x.interiorMissed.join(', ')} выбор меняется внутри вилки (проба --voi-interior), а сетка ${VOI_GRID.length} точек прошла мимо — потеря по сетке занижена; мерить ${x.interiorMissed[0]} или поднять --voi-interior` };
  }
  if (j !== null && j.valid > 0 && j.switchShare === 0 && x.maxItem === 0 && !x.anySwitch && x.capped === 0) {
    return { stop: true, why: `дальше мерить не окупается: ни одно число в своей вилке — ни по одному, ни все сразу (${j.valid} наборов) — рекомендацию «${x.decisionLabel}» не меняет` };
  }
  // ревью U2-П1 (п.1): выбор меняется, а потеря везде «в шуме» (0) — это «не различить при R», а не «знание не нужно»
  const noisy = (x.anySwitch && x.maxItem === 0) || (j !== null && j.switchShare > 0 && j.evpi === 0);
  if (noisy) return { stop: false, why: `не различить: рекомендация в вилке меняется, но разница вариантов там в шуме прогона (R = ${x.R}) — поднимите --R; «не окупается» при таком R не доказано` };
  if (x.capped > 0) return { stop: false, why: `не все числа, меняющие выбор, посчитаны (лимит сетки, ещё ${x.capped}) — «не окупается» не доказано` };
  if (j !== null && Number.isFinite(j.evpi) && j.evpi <= x.material && x.maxItem <= x.material) {
    return { stop: true, why: `дальше мерить не окупается: ожидаемая потеря от выбора без замеров (EVPI все вилки сразу) ${numWord(j.evpi)} ${x.unit} ≤ порога существенности ${numWord(x.material)} (${x.minEffectPct} % от среднего базы)` };
  }
  return {
    stop: false,
    why: x.best === null
      ? `по одному число выбор не меняет, а все вместе — меняют (${Math.round((j?.switchShare ?? 0) * 100)} % наборов): мерить те, у кого размах больше`
      : `мерить окупается: ${x.best.path} — ожидаемая потеря без замера ${numWord(x.best.evppi)} ${x.unit} (порог существенности ${numWord(x.material)}); после ${x.best.n ?? '?'} наблюдений пересчитайте`,
  };
}

/* ── главный расчёт ───────────────────────────────────────────────────── */

export function valueOfInformation(specs: readonly ScenarioSpec[], cfg: VoiCfg): VoiReport | { refused: string } {
  const base = specs.find((s) => s.baseline === true) ?? specs[0]!;
  const def = metricInCurrency(scenarioMetric(cfg.metric), base.net.costs?.currency);
  const R = Math.max(2, Math.trunc(cfg.R ?? VOI_R));
  const rel = cfg.defaultRel ?? VOI_DEFAULT_REL;
  const runCfg = { seed: cfg.seed, R, warmup: cfg.warmup, horizon: cfg.horizon, metric: cfg.metric, ...(cfg.economics !== undefined ? { economics: cfg.economics } : {}), ...(cfg.eventBudget !== undefined ? { eventBudget: cfg.eventBudget } : {}) };
  const excluded: VoiExcluded[] = [];
  const cands = voiCandidates(base.net, cfg.metric, rel, excluded);
  // U3-П1 (Б-702): цена рычагов — за окно, только у прибыли и если её нет в ФОТ модели
  const upw = base.net.costs?.unitsPerWeek;
  const weeks = upw !== undefined && upw > 0 ? (cfg.horizon - cfg.warmup) / upw : null;
  const costPerWindow = new Map<string, number>();
  const leverCost: VoiLeverCost[] = [];
  for (const [id, lc] of Object.entries(cfg.leverCosts ?? {})) {
    if (!(lc.perWeek > 0) || !specs.some((sp) => sp.id === id)) continue;
    const perWindow = weeks === null ? null : lc.perWeek * weeks;
    const why = cfg.metric !== 'profit' ? `метрика «${cfg.metric}» — не деньги: цена рычага в решение не входит (по этой метрике рычаг «бесплатный»); решение с ценой — --metric profit`
      : lc.inModel ? 'цена уже в ФОТ модели (у добавленных людей есть ставка) — второй раз не вычитается'
      : perWindow === null ? 'единица времени не задана (costs.unitsPerWeek) — цену в неделю в окно расчёта не перевести; решение без цены рычага'
      : `вычтено из прибыли варианта: ${numWord(lc.perWeek)} в неделю × ${numWord(weeks!)} недель окна = ${numWord(perWindow)}`;
    const applied = cfg.metric === 'profit' && !lc.inModel && perWindow !== null;
    if (applied) costPerWindow.set(id, perWindow!);
    leverCost.push({ id, label: lc.label, perWeek: lc.perWeek, perWindow, applied, why });
  }
  let runs = 0;
  const cache = new Map<string, Decided | null>();
  const at = (vals: ReadonlyArray<readonly [string, number]>): Decided | null => {
    const key = vals.map(([p, v]) => `${p}=${v}`).join('|');
    if (cache.has(key)) return cache.get(key)!;
    let d: Decided | null = null;
    try {
      const ss = specsAt(specs, base, vals);
      if (!ss.some((x) => validateSandbox(x.net, { horizon: cfg.horizon, replications: 1, ...(cfg.eventBudget !== undefined ? { eventBudget: cfg.eventBudget } : {}) }).some((i) => i.severity === 'error'))) {
        runs++;
        const rep = withLeverCost(scenarioReport(ss, runCfg), costPerWindow); // U3-П1 (Б-702)
        if (rep.rows.every((r) => Number.isFinite(r.mean))) d = decide(rep, base.id, def.lowerIsBetter, cfg.minEffectPct);
      }
    } catch { d = null; }
    cache.set(key, d);
    return d;
  };
  const nominal = at([]);
  if (nominal === null) return { refused: 'набор вариантов не посчитан на числах модели (сеть не прошла проверку или метрика не определена) — ценность информации считать не от чего' };
  const d0 = nominal.id;
  const labelOf = (id: string | null): string => (id === null ? 'не посчитано' : specs.find((s) => s.id === id)?.label ?? id);
  const alternatives: VoiAlternative[] = specs.map((s) => ({
    id: s.id, label: s.label, mean: nominal.means.get(s.id) ?? NaN,
    verdict: '',
  }));
  const u0 = nominal.means.get(d0)!;
  const relTo = (x: number): number | null => (Number.isFinite(u0) && u0 !== 0 ? x / Math.abs(u0) : null);
  const hasDecision = specs.length >= 2;

  /* отсев: края */
  interface Screened { c: Cand; dlo: Decided | null; dhi: Decided | null; edgeRegret: number; spread: number; inner?: { value: number; d: Decided } }
  const interior = Math.max(0, Math.min(4, Math.trunc(cfg.interior ?? 0)));
  const screened: Screened[] = cands.map((c) => {
    const dlo = at([[c.path, c.lo]]);
    const dhi = at([[c.path, c.hi]]);
    const m = (d: Decided | null): number => (d === null ? NaN : d.means.get(d0)!);
    const spread = Math.abs(m(dhi) - m(dlo));
    let edgeRegret = Math.max(dlo === null ? 0 : regretOf(dlo, d0).regret, dhi === null ? 0 : regretOf(dhi, d0).regret);
    // U3-П2 (Б-703): края дали прежний выбор — пробы внутри вилки (между числом и каждым краем), ближние к числу первыми
    let inner: Screened['inner'];
    if (interior > 0 && hasDecision && dlo !== null && dhi !== null && dlo.id === d0 && dhi.id === d0) {
      const probes: number[] = [];
      for (let j = 1; j <= interior; j++) for (const edge of [c.lo, c.hi]) {
        let v = c.value + (edge - c.value) * j / (interior + 1);
        if (isInt(c.path)) v = Math.round(v);
        if (!near(v, c.value) && !near(v, edge) && !probes.some((x) => near(x, v))) probes.push(v);
      }
      for (const v of probes) {
        const d = at([[c.path, v]]);
        if (d === null || d.id === d0) continue;
        edgeRegret = Math.max(edgeRegret, regretOf(d, d0).regret);
        inner ??= { value: v, d };
      }
    }
    return { c, dlo, dhi, edgeRegret, spread: Number.isFinite(spread) ? spread : NaN, ...(inner !== undefined ? { inner } : {}) };
  });
  // ревью U2-П1 (п.2): край не посчитан — о выборе на нём ничего не известно; не «та же рекомендация», а вне счёта
  for (const s of screened) if (s.dlo === null || s.dhi === null) excluded.push({ path: s.c.path, kind: 'unmovable', why: `край вилки ${s.dlo === null ? numWord(s.c.lo) : numWord(s.c.hi)} не посчитан (сеть на краю не прошла проверку или метрика не определена) — выбор там неизвестен` });
  const switching = screened.filter((s) => hasDecision && ((s.dlo !== null && s.dlo.id !== d0) || (s.dhi !== null && s.dhi.id !== d0) || s.inner !== undefined))
    .sort((a, b) => b.edgeRegret - a.edgeRegret || (a.c.path < b.c.path ? -1 : 1));
  const cap = cfg.maxParams ?? VOI_MAX_PARAMS;
  const gridded = new Set(switching.slice(0, cap).map((s) => s.c.path));
  const capped = switching.slice(cap).length;
  for (const s of switching.slice(cap)) excluded.push({ path: s.c.path, kind: 'limit', why: `лимит ${cap} чисел в сетке: рекомендация меняется ${s.inner !== undefined ? 'внутри вилки (проба)' : 'на краю вилки'}, потеря ${s.inner !== undefined ? 'в пробе' : 'на краю'} ${numWord(s.edgeRegret)} — меньше, чем у вошедших` });

  const items: VoiItem[] = [];
  for (const s of screened) {
    if (excluded.some((e) => e.path === s.c.path)) continue;
    const c = s.c;
    const edges = { lo: s.dlo?.id ?? null, hi: s.dhi?.id ?? null };
    const basisWord = c.basis === 'default' ? `вилка ±${Math.round(rel * 100)} % — ДОПУЩЕНИЕ (у числа нет вилки)`
      // U3-P9 (ревью M3): вилка приора — словами, синтетика названа
      : c.basis === 'prior' ? `вилка приора отрасли — разброс между бизнесами, не замер этого${/СИНТЕТИКА/.test(base.net.params?.[c.path]?.source ?? '') ? ' (СИНТЕТИКА — показ механизма, не знание)' : ''}`
        : 'вилка из метки';
    if (!gridded.has(c.path)) {
      items.push({
        path: c.path, value: c.value, lo: c.lo, hi: c.hi, rangeBasis: c.basis, tag: c.tag, evppi: 0, evppiRel: hasDecision ? 0 : null, switchShare: 0, spread: s.spread, edges, threshold: null,
        sample: { n: 0, unit: '—', conditions: [], ...(hasDecision ? {} : { n: null, refused: 'развилки нет — объём замера считать не к чему' }) },
        why: hasDecision ? `на обоих краях вилки (${numWord(c.lo)}…${numWord(c.hi)}; ${basisWord}) рекомендация та же — замер выбор не поменяет; итог сдвигается на ${numWord(s.spread)}`
          : `итог сдвигается на ${numWord(s.spread)} между краями вилки (${basisWord})`,
      });
      continue;
    }
    // сетка: равновероятные точки треугольного распределения
    const grid: VoiGridPoint[] = VOI_GRID.map((q) => {
      let v = triangular(q, c.lo, c.value, c.hi);
      if (isInt(c.path)) v = Math.min(c.hi, Math.max(c.lo, Math.round(v)));
      const d = at([[c.path, v]]);
      if (d === null) return { q, value: v, recommended: null, regret: 0 };
      const r = regretOf(d, d0);
      return { q, value: v, recommended: d.id, regret: r.regret, ...(r.soft ? { soft: true as const } : {}) };
    });
    const valid = grid.filter((g) => g.recommended !== null);
    const evppi = valid.length === 0 ? 0 : valid.reduce((a, g) => a + g.regret, 0) / valid.length;
    const switchShare = valid.length === 0 ? 0 : valid.filter((g) => g.recommended !== d0).length / valid.length;
    // порог: ближайшая к числу точка с другой рекомендацией (сетка + края), бисекция от числа к ней
    const pts = [...grid.map((g) => ({ value: g.value, id: g.recommended })), { value: c.lo, id: edges.lo }, { value: c.hi, id: edges.hi }, ...(s.inner !== undefined ? [{ value: s.inner.value, id: s.inner.d.id as string | null }] : [])]
      .filter((p) => p.id !== null && p.id !== d0)
      .sort((a, b) => Math.abs(a.value - c.value) - Math.abs(b.value - c.value) || a.value - b.value);
    let threshold: VoiItem['threshold'] = null;
    if (pts.length > 0) {
      const far = pts[0]!;
      // ближняя к числу точка с прежней рекомендацией на той же стороне
      const sameSide = (v: number): boolean => (far.value - c.value) * (v - c.value) > 0;
      const keep = grid.filter((g) => g.recommended === d0 && sameSide(g.value) && Math.abs(g.value - c.value) < Math.abs(far.value - c.value))
        .sort((a, b) => Math.abs(b.value - c.value) - Math.abs(a.value - c.value));
      let a = keep[0]?.value ?? c.value;
      let b = far.value;
      let beyond = far.id!;
      for (let k = 0; k < VOI_BISECT_STEPS; k++) {
        let m = (a + b) / 2;
        if (isInt(c.path)) m = Math.round(m);
        if (near(m, a) || near(m, b)) break;
        const d = at([[c.path, m]]);
        if (d === null) break;
        if (d.id === d0) a = m; else { b = m; beyond = d.id; }
      }
      threshold = { side: far.value < c.value ? 'lo' : 'hi', holdsUpTo: a, flipsAt: b, at: (a + b) / 2, beyond };
    }
    const sample = threshold === null
      ? { n: 0, unit: '—', conditions: [] }
      : sampleSizeFor(base.net, c.path, c.value, Math.abs(c.value - threshold.at), threshold.at);
    const soft = evppi === 0 && switchShare > 0;
    items.push({
      path: c.path, value: c.value, lo: c.lo, hi: c.hi, rangeBasis: c.basis, tag: c.tag, evppi, evppiRel: relTo(evppi), switchShare, spread: s.spread, edges, threshold, grid,
      ...(s.inner !== undefined ? { interiorSwitch: { value: s.inner.value, recommended: s.inner.d.id } } : {}), sample,
      why: (s.inner !== undefined ? `на обоих краях вилки выбор прежний, но внутри (при ${numWord(s.inner.value)}) — «${labelOf(s.inner.d.id)}»: переключение немонотонное; ${switchShare === 0 ? `сетка ${VOI_GRID.length} точек прошла мимо — потеря ${numWord(evppi)} по сетке занижена (нижняя оценка); ` : ''}` : '') + (threshold === null
        ? `на краю вилки рекомендация другая, внутри (сетка ${VOI_GRID.length} точек) — та же; ${basisWord}`
        : `${soft ? 'рекомендация меняется, но разность в шуме прогона (варианты около порога почти равноценны)' : `ожидаемая потеря без замера ${numWord(evppi)} ${def.unit}`}; выбор меняется при ${c.path} ${threshold.side === 'lo' ? '≤' : '≥'} ≈${numWord(threshold.at)} (сейчас ${numWord(c.value)}) → «${labelOf(threshold.beyond)}»; ${basisWord}`),
    });
  }
  items.sort((a, b) => b.evppi - a.evppi || b.switchShare - a.switchShare || (Number.isFinite(b.spread) ? b.spread : -1) - (Number.isFinite(a.spread) ? a.spread : -1) || (a.path < b.path ? -1 : 1));
  const spreadOrder = [...items].sort((a, b) => (Number.isFinite(b.spread) ? b.spread : -1) - (Number.isFinite(a.spread) ? a.spread : -1) || (a.path < b.path ? -1 : 1)).map((x) => x.path);

  /* совместная EVPI: все вилки сразу */
  let joint: VoiReport['joint'] = null;
  if (hasDecision && cands.length > 0) {
    const N = Math.max(2, Math.trunc(cfg.jointSamples ?? VOI_JOINT_SAMPLES));
    const u = rng(cfg.seed);
    let valid = 0; let sw = 0; let sum = 0;
    for (let k = 0; k < N; k++) {
      const vals: Array<[string, number]> = cands.map((c) => {
        let v = triangular(u(), c.lo, c.value, c.hi);
        if (isInt(c.path)) v = Math.min(c.hi, Math.max(c.lo, Math.round(v)));
        return [c.path, v];
      });
      const d = at(vals);
      if (d === null) continue;
      valid++;
      if (d.id !== d0) sw++;
      sum += regretOf(d, d0).regret;
    }
    const evpi = valid > 0 ? sum / valid : NaN;
    joint = { samples: N, valid, switchShare: valid > 0 ? sw / valid : NaN, evpi, evpiRel: relTo(evpi) };
  }

  /* стоп-критерий */
  // ревью U2-П1 (п.10): порог — от среднего базы, как у правила решения (materialVerdict)
  const material = Math.abs(nominal.baseMean) * cfg.minEffectPct / 100;
  // U3-П2 (Б-703): число с переключением только в пробе — тоже кандидат «мерить первым» (после посчитанных сеткой)
  const best = items.find((x) => x.evppi > 0) ?? items.find((x) => x.switchShare > 0) ?? items.find((x) => x.interiorSwitch !== undefined) ?? null;
  const interiorMissed = items.filter((x) => x.interiorSwitch !== undefined && x.switchShare === 0).map((x) => x.path);
  const maxItem = items.reduce((m, x) => Math.max(m, x.evppi), 0);
  const stop = voiStop({
    hasDecision, candidates: cands.length, joint, maxItem, anySwitch: items.some((x) => x.switchShare > 0), capped, R, material, ...(interiorMissed.length > 0 ? { interiorMissed } : {}),
    best: best === null ? null : { path: best.path, evppi: best.evppi, n: best.sample.n }, unit: def.unit, minEffectPct: cfg.minEffectPct, decisionLabel: labelOf(d0),
  });
  const decision = hasDecision ? { id: d0, label: labelOf(d0), text: d0 === base.id ? `оставить «${labelOf(d0)}» (ни один вариант не лучше значимо и существенно)` : `«${labelOf(d0)}» (лучше базы значимо и существенно)` } : null;
  const altOut = alternatives.map((a) => ({ ...a, verdict: a.id === base.id ? 'база' : a.id === d0 ? 'рекомендовано' : 'не рекомендовано' }));
  const measureFirst = hasDecision ? (best?.path ?? null) : null;
  const method = `решение — правило ops compare (значимо и существенно лучше базы, порог ${cfg.minEffectPct} %); числа — по одному, прочие как в модели: края вилки → если рекомендация меняется, сетка ${VOI_GRID.length} равновероятных точек треугольного мин/вероятное/макс и бисекция порога (${VOI_BISECT_STEPS} шага); потеря — только значимая парная разность (95 %, общие случайные числа), в шуме — 0; совместно — ${joint?.samples ?? 0} наборов все вилки сразу; каждая точка — все варианты × ${R} повторов; ${interior > 0 ? `при одинаковом выборе на краях — ещё ${interior} точ. внутри вилки с каждой стороны (Б-703): переключение между пробами не ловится` : 'немонотонное переключение внутри вилки при одинаковых краях не ловится'}`;
  const rep: VoiReport = {
    metric: cfg.metric, metricLabel: def.label, unit: def.unit, lowerIsBetter: def.lowerIsBetter, seed: cfg.seed, R, warmup: cfg.warmup, horizon: cfg.horizon,
    minEffectPct: cfg.minEffectPct, defaultRel: rel, alternatives: altOut, decision, ...(hasDecision ? {} : { decisionWhy: 'один вариант — выбирать не из чего' }),
    items, measureFirst, spreadOrder, joint, stop, excluded, runs, ...(interior > 0 ? { interior } : {}), method, text: [],
  };
  // U3-П1 (этап 7): порог стопа — откуда и почему; держится ли рекомендация на одном допущении; цена рычагов
  rep.stop.threshold = {
    value: material, unit: def.unit, pct: cfg.minEffectPct, from: cfg.minEffectFrom ?? 'config',
    config: `COMPARE_MIN_EFFECT_PCT = ${COMPARE_MIN_EFFECT_PCT} % (logic/materiality.ts)`,
    basis: 'порог существенности самого решения: разницу меньше него правило выбора (ops compare) и так не считает поводом менять вариант — значит, и ожидаемая потеря выбора без замеров меньше него не окупает замер в единицах этого решения',
  };
  rep.single = singleOfVoi(rep);
  if (leverCost.length > 0) rep.leverCost = leverCost;
  rep.text = voiText(rep);
  return rep;
}

/** Человеческий текст (stderr CLI и отчёт): решение, что мерить, сколько, стоп, что исключено. */
export function voiText(r: VoiReport): string[] {
  const L: string[] = [];
  L.push(`Ценность информации по метрике «${r.metricLabel}» (${r.unit}), ${r.R} повторов на точку, сид ${r.seed}`);
  L.push(r.decision === null ? `Решение: ${r.decisionWhy}` : `Решение сейчас: ${r.decision.text}`);
  L.push(`${r.stop.stop ? 'СТОП' : 'Дальше'}: ${r.stop.why}`);
  // U3-П1: порог стопа с источником и обоснованием; держится ли на одном допущении; цена рычагов
  const th = r.stop.threshold;
  if (th !== undefined) L.push(`Порог стопа: ${numWord(th.value)} ${th.unit} = ${numWord(th.pct)} % от среднего базы (${th.from === 'flag' ? 'флаг --min-effect' : `конфиг ${th.config}`}); обоснование: ${th.basis}`);
  if (r.single !== undefined && r.single !== null) L.push(r.single.text);
  for (const c of r.leverCost ?? []) L.push(`Цена рычага ${c.label} (${numWord(c.perWeek)} в неделю): ${c.why}`);
  if (r.measureFirst !== null) L.push(`Мерить первым: ${r.measureFirst}`);
  for (const x of r.items.filter((i) => i.switchShare > 0 || i.evppi > 0)) {
    const s = x.sample;
    const nWord = s.n === null ? `объём — отказ: ${s.refused}` : s.n === 0 ? 'замер не нужен' : `≈${s.n} ${s.unit} (${s.formula})`;
    L.push(`  ${x.path}: ${x.why}; ${nWord}`);
  }
  const quiet = r.items.filter((i) => i.switchShare === 0 && i.evppi === 0);
  if (quiet.length > 0) L.push(`Выбор не меняют (${quiet.length}): ${quiet.slice(0, 6).map((x) => `${x.path} (размах ${numWord(x.spread)})`).join(', ')}${quiet.length > 6 ? ` и ещё ${quiet.length - 6}` : ''}`);
  if (r.spreadOrder.length > 0) L.push(`Для сравнения — по размаху метрики первым было бы: ${r.spreadOrder.slice(0, 3).join(', ')} (размах ≠ ценность для решения)`);
  if (r.joint !== null) L.push(`Все вилки сразу: ${r.joint.valid} наборов из ${r.joint.samples}, выбор другой в ${Math.round(r.joint.switchShare * 100)} %, EVPI ${numWord(r.joint.evpi)} ${r.unit}`);
  if (r.items.some((x) => x.rangeBasis === 'default')) L.push(`⚠ у чисел без вилки вилка ±${Math.round(r.defaultRel * 100)} % — допущение, не знание; задайте свои вилки — ответ станет точнее`);
  // U3-P9: вилка из приора отрасли — разброс между бизнесами отрасли, а не знание об этом бизнесе
  const pri = r.items.filter((x) => x.rangeBasis === 'prior');
  if (pri.length > 0) L.push(`ⓘ вилка из приора отрасли (${pri.map((x) => x.path).slice(0, 6).join(', ')}) — разброс между бизнесами отрасли, не замер этого бизнеса; замер её заменит${pri.some((x) => /СИНТЕТИКА/.test(x.why)) ? ' ⚠ СИНТЕТИКА — показ механизма, не знание об отрасли' : ''}`);
  if (r.excluded.length > 0) L.push(`Вне счёта (${r.excluded.length}): ${r.excluded.slice(0, 6).map((e) => `${e.path} — ${e.why}`).join('; ')}${r.excluded.length > 6 ? `; и ещё ${r.excluded.length - 6}` : ''}`);
  return L;
}

