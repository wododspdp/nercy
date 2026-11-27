/**
 * П3 — устойчивость вывода (план `docs/plans/03-sensitivity.md`, шаги 3.2–3.4). Всё считает движок на общих
 * случайных числах (CRN) и детерминированный код: тот же сид → тот же вывод бит-в-бит. LLM здесь ничего не считает.
 *
 *   • `verdictFlips`   — переворот вердикта сравнения: какое допущение в пределах СВОЕЙ вилки (мин–макс метки) меняет
 *                        вердикт пары «вариант против базы», на каком краю, на сколько, и где порог (бисекция по вердикту).
 *   • `inputSpread`    — неопределённость входа: числа с вилками разыгрываются целиком (вложенный Монте-Карло, не
 *                        линеаризация); интервал «от входа» и «от случайности» — раздельно.
 *   • `compareRobustness` / `modelRobustness` — «вывод держится, если X в пределах …; измерить первым: …» и список
 *                        «что измерить» по ценности информации (путь числа — как в `parameters[]` пакета: экспорт
 *                        для Сборщика).
 */
import { replicateReps } from './replicate-hook.js'; // U3-П12 (Б-845): пул повторов CLI, числа те же
import { estimateEventCount, toNetworkCfg, validateSandbox, type SandboxNet } from './sandbox.js';
import { edgePathOf, isPresence, paramValue, sweepPlan, withParam } from './param-marks.js';
import { meaningOf, type MarkSource } from '../contract/migrate.js';
import { scenarioReport, materialVerdict, type CompareMetricId, type MaterialVerdict, type ScenarioReport, type ScenarioSpec } from './scenarios.js';
import { originPathOf, sensMetric, type SensMetricId, type TornadoReport } from './sensitivity.js';
import { money, type EconomicsSpec } from './economics.js';
import { markablePaths } from './assumptions.js';
import type { DecisionArtifact } from './decision.js';

/* ── общее ────────────────────────────────────────────────────────────── */

/** Сколько чисел с вилкой проверяет переворот (дальше — названы в `notChecked`). */
export const FLIP_MAX_PARAMS = 8;
/**
 * Б-381 (решение владельца «а», 24.11): повторов на краях вилок, в бисекции порога и на «как есть», с которым края
 * сравниваются, — не больше этого (основное сравнение — со своим R, его числа не трогаются). private reference case: R = 200 → края
 * по 30, переворот в разы быстрее и грубее (шире ДИ → чаще «неразличимо»). Сиды повторов — по номеру: эти 30 — первые
 * 30 повторов основного сравнения.
 */
export const FLIP_EDGE_R = 30;
/**
 * Б-41: пары краёв — сколько первых по очереди чисел (слабее известные и шире вилка — раньше) сочетаются попарно:
 * 6 → 15 пар, у пары — один угол «оба края в сторону переворота» (у «неразличимо» — два: обе стороны).
 */
export const FLIP_PAIR_MAX_PARAMS = 6;
/** Б-41: наборов входа (все вилки сразу) для доли, где вердикт держится. */
export const VERDICT_SAMPLES = 16;
/**
 * U2-П8 (Б-41, замер 26.11): бюджет сочетаний — событий DES (`estimateEventCount` по всем сценариям угла/набора на R
 * краёв) на пары краёв и наборы входа вместе. Детерминирован (не время): тот же сид — те же байты. Замер на большой
 * модели (private reference case, 14 шагов, 15 вилок, R 200 → края 30): без бюджета сочетания — 100 млн событий, +224 с к 239 с
 * остального `ops compare` (итого 7 мин 43 с). 30 млн ≈ +70 с там же (замер после: 311 с). Влезла целиком — числа бит-в-бит
 * как без бюджета: проверено тестом только на M/M/1 (`robustness-budget.test.ts`). Обычная модель с вилками и краями по
 * 30 (заготовки, private reference case) по оценке НЕ влезает (65–400 млн) — обрезка там норма.
 * Пары берут не больше половины (поровну между вариантами), остаток — наборам входа. Не влезло — названо
 * «не проверено» в строке вывода (с именем варианта), а не молча.
 */
export const JOINT_EVENT_BUDGET = 30_000_000;
/** Шагов бисекции порога переворота: вилка сужается в 2⁴ = 16 раз. */
export const FLIP_BISECT_STEPS = 4;
/** Наборов входа во вложенном Монте-Карло по умолчанию. */
export const INPUT_SAMPLES = 16;
/** «Вывод модели держится» = итог в пределах вилок меняется не больше чем на эту долю. */
export const HOLD_REL = 0.1;
/** Квантили интервала «от входа» (90 %). */
export const INPUT_Q = [0.05, 0.95] as const;
/** z для 90 % интервала окна «от случайности» (нормальное приближение). */
const Z90 = 1.6448536269514722;

/**
 * Вес источника в ценности информации: что слабее знаем — то ценнее измерить. Замер / журнал уже измерены (вилка у
 * них — точность замера), документ и интервью — со слов, «условно», «эксперт», «не задано» — допущение.
 */
export const SOURCE_WEIGHT: Record<MarkSource, number> = {
  measurement: 0.25, log: 0.25, document: 0.75, interview: 0.75, expert: 1, assumed: 1, unset: 1,
};

const VERDICT_WORD: Record<MaterialVerdict, string> = { better: 'лучше', worse: 'хуже', indistinguishable: 'неразличимо', 'not-run': 'не посчитано', immaterial: 'не существенно' };
export const verdictWord = (v: MaterialVerdict): string => VERDICT_WORD[v];

/** Число словами: до 4 значащих цифр, без хвоста float (детерминированно). */
export function numWord(x: number): string {
  if (!Number.isFinite(x)) return '—';
  return String(Number(x.toPrecision(4)));
}

const isIntegerPath = (path: string): boolean => /\.servers$/.test(path);
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const mean = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const sdOf = (xs: readonly number[]): number => {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
};
/** Квантиль type 7 (как R/NumPy по умолчанию). */
export function quantile(xs: readonly number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  const h = (s.length - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return s[lo]! + (h - lo) * (s[hi]! - s[lo]!);
}

/** Источник числа так, как его видит пакет (`parameters[].source`). */
export function sourceOf(net: SandboxNet, path: string): MarkSource {
  return meaningOf(net, path).source;
}

/** Числа с вилкой (мин < макс), которые перебор умеет поставить на край — тот же отбор, что `sweepPlan`. */
interface RangedNumber { path: string; base: number; lo: number; hi: number; source: MarkSource }
function rangedNumbers(net: SandboxNet, refused: Array<{ path: string; why: string }>): RangedNumber[] {
  const why: string[] = [];
  const plan = sweepPlan(net, why);
  // sweepPlan отдаёт причины строкой; путь в них назван в начале или внутри — соотносим по вхождению
  for (const [path, m] of Object.entries(net.params ?? {})) {
    if (m.lo === undefined || m.hi === undefined) continue;
    if (plan.some((p) => p.path === path)) continue;
    const w = why.find((x) => x.includes(path));
    if (w !== undefined) refused.push({ path, why: w });
  }
  return plan
    .filter((p) => p.lo.value < p.hi.value)
    .map((p) => ({ path: p.path, base: p.base, lo: p.lo.value, hi: p.hi.value, source: sourceOf(net, p.path) }));
}

/** Очередь проверки: слабые источники раньше, потом шире вилка (относительно числа), путь — ключ на равных. */
function byPriority(a: RangedNumber, b: RangedNumber): number {
  const w = SOURCE_WEIGHT[b.source] - SOURCE_WEIGHT[a.source];
  if (w !== 0) return w;
  const rel = (x: RangedNumber): number => (x.hi - x.lo) / Math.max(Math.abs(x.base), 1e-12);
  const r = rel(b) - rel(a);
  if (r !== 0) return r;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/* ── 3.2 переворот вердикта ───────────────────────────────────────────── */

export interface FlipCfg {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  metric: CompareMetricId;
  economics?: EconomicsSpec;
  /** лимит чисел; дефолт `FLIP_MAX_PARAMS` */
  maxParams?: number;
  /** Б-381: повторов на краях (и на «как есть» для них); дефолт `FLIP_EDGE_R`, больше `R` не бывает */
  edgeR?: number;
  /** Б1: бюджет событий пересчётов — тот же, что у основного сравнения (`ScenarioRunCfg.eventBudget`) */
  eventBudget?: number;
  /**
   * п.9: порог существенности, % от среднего базы — вердикт краёв тот же, что печатает compare (`materialVerdict`);
   * без поля — статистический вердикт движка
   */
  minEffectPct?: number;
  /**
   * ревью волны 2 (Б-381): отчёт основного сравнения на `R` (тот же `scenarioReport`, что видит пользователь) —
   * с ним сверяется вердикт «как есть» на `edgeR`; без поля — считается заново
   */
  main?: ScenarioReport;
  /**
   * Б-41: сочетания допущений — пары краёв и доля наборов входа (все вилки сразу), где вердикт держится; дефолт — да.
   * false — только по одному допущению (как до Б-41)
   */
  joint?: boolean;
  /** Б-41: наборов входа; дефолт `VERDICT_SAMPLES` */
  samples?: number;
  /** U2-П8: бюджет событий сочетаний; дефолт `JOINT_EVENT_BUDGET`, `Infinity` — без бюджета */
  jointEventBudget?: number;
  /**
   * U3-П13 (Б-741): проверять и числа С ВИЛКОЙ, которых в базе нет (их ввёл вариант — например, числа агента
   * `ops agent-step --variant-out`): край ставится только этому варианту, база и прочие — как есть; в сочетания не
   * входят. Нет поля — как раньше (только числа базы).
   */
  variantNumbers?: boolean;
}

/** Б-41: два допущения на краях вместе переворачивают вердикт, хотя каждое по одному — нет */
export interface PairFlip {
  paths: [string, string];
  /** значения чисел в базе на этом углу (края вилок) */
  values: [number, number];
  variantId: string;
  variantLabel: string;
  nominal: MaterialVerdict;
  verdict: MaterialVerdict;
  /** парная разность «вариант − база» на углу */
  diff: number;
}

/** Б-41: вердикт пары при всех вилках сразу — доля наборов входа, где он тот же, что «как есть» */
export interface VerdictShare {
  variantId: string;
  variantLabel: string;
  nominal: MaterialVerdict;
  /** наборов разыграно / посчитано (не прошедшие проверку сети — вне счёта) / с прежним вердиктом */
  samples: number;
  valid: number;
  held: number;
  /** held / valid; NaN — ни одного посчитанного */
  share: number;
  /** сколько наборов дали какой вердикт */
  verdicts: Partial<Record<MaterialVerdict, number>>;
}

export interface FlipEdge {
  side: 'lo' | 'hi';
  /** значение числа в базе на этом краю */
  value: number;
  verdict: MaterialVerdict;
  /** парная разность «вариант − база» на краю (единицы метрики) */
  diff: number;
  flips: boolean;
}

export interface FlipCheck {
  path: string;
  variantId: string;
  variantLabel: string;
  source: MarkSource;
  base: number;
  lo: number;
  hi: number;
  nominal: { verdict: MaterialVerdict; diff: number };
  edges: FlipEdge[];
  flips: boolean;
  /**
   * Порог переворота (бисекция по вердикту между числом и краем, где вердикт сменился): `holdsUpTo` — последнее
   * проверенное значение с прежним вердиктом, `flipsAt` — первое с другим; переворот лежит между ними.
   * null — переворота нет (или нет на этом краю).
   */
  threshold: { side: 'lo' | 'hi'; holdsUpTo: number; flipsAt: number; verdictBeyond: MaterialVerdict } | null;
  /** доля пути от числа до края, на которой вердикт ещё держится (0…1); меньше — хрупче; null — переворота нет */
  fragility: number | null;
  /** вариант двигал это число сам — допущение перенесено относительно (×доля у дробных, +разность у целых) */
  relative?: true;
  /** U3-П13 (Б-741): числа нет в базе — его ввёл вариант, край поставлен только ему */
  variantOnly?: true;
}

export interface FlipReport {
  metric: CompareMetricId;
  /** Б-381: повторов, на которых проверены края (≤ `fullR`) */
  R: number;
  /** Б-381: повторов основного сравнения (`FlipCfg.R`); больше `R` — края проверены грубее, это сказано в выводе */
  fullR?: number;
  /**
   * ревью волны 2 (Б-381): на стольких повторах вердикт «как есть» не совпал с основным сравнением — поэтому края
   * проверены на всех `fullR` повторах (`R = fullR`); без поля — совпал (или края и так на полном R)
   */
  edgeMismatchR?: number;
  seed: number;
  checks: FlipCheck[];
  /** числа с вилкой, которые проверить не удалось или не дошла очередь — с причиной */
  notChecked: Array<{ path: string; why: string }>;
  /** Б-41: пары краёв — сколько углов посчитано и какие переворачивают вердикт (только с `joint`, от двух чисел) */
  pairs?: { checked: number; flips: PairFlip[]; /** U2-П8: углов не посчитано — бюджет событий сочетаний */ skipped?: number;
    /** U2-П8 (ревью): те же пропуски по вариантам (у каждого — своя доля бюджета пар) */ skippedBy?: Array<{ variantId: string; variantLabel: string; skipped: number }> };
  /** Б-41: все вилки сразу — доля наборов входа, где вердикт держится (только с `joint`) */
  input?: { samples: number; params: string[]; method: string; byVariant: VerdictShare[]; /** U2-П8: задумано наборов (больше `samples` — бюджет) */ planned?: number };
  /** U2-П8: сочетания упёрлись в бюджет событий (`JOINT_EVENT_BUDGET`): бюджет и потрачено; без поля — посчитаны целиком */
  jointBudget?: { events: number; spent: number };
}

/** Число варианта на «краю» базы: то же число — край; вариант его двигал — относительно (×доля / +разность у целых). */
export function applyEdge(specNet: SandboxNet, baseNet: SandboxNet, path: string, v: number): SandboxNet {
  const b0 = paramValue(baseNet, path)!;
  const c = paramValue(specNet, path);
  if (c === undefined) return specNet;
  if (near(c, b0)) return withParam(specNet, path, v);
  let t = isIntegerPath(path) ? c + (v - b0) : b0 !== 0 ? c * (v / b0) : c + (v - b0);
  if (isIntegerPath(path)) t = Math.max(1, Math.round(t));
  // ревью слияния W4: вариант поднял присутствие — относительный край выходит за 1 (вероятность «на месте»);
  // упор в 1 (человек всегда на месте), иначе withParam бросал и число уходило в «не проверено»
  if (isPresence(path)) t = Math.min(1, t);
  // Б-400: то же у доли перехода (`S1.to.S2`) — вариант поднял долю, относительный край > 1; упор в 1
  // (ниже 0 относительный край не уходит: c·v/b0 и c + v − b0 при b0 = 0 — оба ≥ 0)
  if (edgePathOf(path) !== null) t = Math.min(1, t);
  return withParam(specNet, path, t);
}

/**
 * Переворот вердикта сравнения. База — `specs[0]` (с `baseline`). Номинал считается заново тем же `scenarioReport` на
 * тех же R и сиде, что и края: вердикты сопоставимы ровно (общие случайные числа, одни повторы).
 */
export function verdictFlips(specs: readonly ScenarioSpec[], cfg: FlipCfg): FlipReport {
  const base = specs.find((s) => s.baseline === true) ?? specs[0]!;
  const edgeR = Math.min(cfg.R, Math.max(2, Math.trunc(cfg.edgeR ?? FLIP_EDGE_R)));
  const runCfgAt = (R: number) => ({ seed: cfg.seed, R, warmup: cfg.warmup, horizon: cfg.horizon, metric: cfg.metric, ...(cfg.economics !== undefined ? { economics: cfg.economics } : {}), ...(cfg.eventBudget !== undefined ? { eventBudget: cfg.eventBudget } : {}) });
  const notChecked: FlipReport['notChecked'] = [];
  const all = rangedNumbers(base.net, notChecked).sort(byPriority);
  const cap = cfg.maxParams ?? FLIP_MAX_PARAMS;
  for (const x of all.slice(cap)) notChecked.push({ path: x.path, why: `лимит ${cap} чисел: проверены слабее известные и с более широкой вилкой` });
  const queue = all.slice(0, cap);
  const rowOf = (r: ScenarioReport, id: string) => r.rows.find((x) => x.id === id)!;
  // п.9: вердикт — с тем же порогом, что печатает compare (база — среднее базы ЭТОГО прогона: на краю она своя)
  const verdictOf = (r: ScenarioReport, id: string): MaterialVerdict => {
    const row = rowOf(r, id);
    return cfg.minEffectPct === undefined ? row.verdict : materialVerdict(row.verdict, row.diff, rowOf(r, base.id).mean, cfg.minEffectPct).verdict;
  };
  const others = specs.filter((s) => s.id !== base.id);
  // ревью волны 2 (Б-381): «как есть» на edgeR повторах может дать другой вердикт, чем основное сравнение на R, —
  // тогда «держится» говорило бы о вердикте, которого пользователь не видел. Такой случай — края на полном R (как до Б-381)
  // U3-П13 (Б-741): числа с вилкой, которых нет среди вилок базы (ввёл вариант), — край только этому варианту. Считаются
  // ДО «как есть»: база без вилок тоже проходит сверку Б-381 (иначе вердикт на edgeR мог бы не совпасть с основным)
  const basePaths = new Set(all.map((x) => x.path));
  const variantOwn = new Map<string, RangedNumber[]>();
  if (cfg.variantNumbers === true) {
    for (const s of others) {
      const refusedHere: Array<{ path: string; why: string }> = [];
      const own: RangedNumber[] = [];
      for (const x of rangedNumbers(s.net, refusedHere).filter((y) => !basePaths.has(y.path)).sort(byPriority)) {
        // вилка, не содержащая числа варианта (метка скопирована, а число вариант сдвинул), — край был бы ложным
        if (x.base < x.lo || x.base > x.hi) notChecked.push({ path: x.path, why: `вариант «${s.label}»: число ${x.base} вне своей вилки ${x.lo}..${x.hi} — вилка не про это число, край не ставится` });
        else own.push(x);
      }
      for (const r of refusedHere) if (!basePaths.has(r.path) && !notChecked.some((z) => z.path === r.path)) notChecked.push({ path: r.path, why: `вариант «${s.label}»: ${r.why}` });
      if (own.length > 0) variantOwn.set(s.id, own);
    }
  }
  let R = edgeR;
  let nominal = queue.length === 0 && variantOwn.size === 0 ? null : scenarioReport(specs, runCfgAt(edgeR)); // U3-П13: + числа варианта
  let edgeMismatchR: number | undefined;
  if (nominal !== null && edgeR < cfg.R) {
    const main = cfg.main ?? scenarioReport(specs, runCfgAt(cfg.R));
    if (others.some((s) => verdictOf(nominal!, s.id) !== verdictOf(main, s.id))) {
      edgeMismatchR = edgeR;
      R = cfg.R;
      nominal = cfg.main ?? main;
    }
  }
  const runCfg = runCfgAt(R);
  const report = (ss: readonly ScenarioSpec[]): ScenarioReport => scenarioReport(ss, runCfg);
  const checks: FlipCheck[] = [];
  // Б-41: края каждого проверенного числа — для пар
  const edgesOf = new Map<string, Array<{ side: 'lo' | 'hi'; value: number; rep: ScenarioReport }>>();
  for (const x of queue) {
    const cache = new Map<number, ScenarioReport>();
    // вариант, двинувший это число сам, получает допущение относительно (`applyEdge`) — это сказано в проверке
    const relative = new Set(others.filter((s) => { const c = paramValue(s.net, x.path); return c !== undefined && !near(c, x.base); }).map((s) => s.id));
    let failed: string | null = null;
    const at = (v: number): ScenarioReport | null => {
      const hit = cache.get(v);
      if (hit !== undefined) return hit;
      try {
        const ss = specs.map((s) => (s.id === base.id ? { ...s, net: withParam(s.net, x.path, v) } : { ...s, net: applyEdge(s.net, base.net, x.path, v) }));
        const r = report(ss);
        cache.set(v, r);
        return r;
      } catch (e) {
        failed = e instanceof Error ? e.message : String(e);
        return null;
      }
    };
    const edgeRuns = (['lo', 'hi'] as const).map((side) => ({ side, value: side === 'lo' ? x.lo : x.hi }))
      .filter((e) => !near(e.value, x.base))
      .map((e) => ({ ...e, rep: at(e.value) }));
    if (failed !== null || edgeRuns.some((e) => e.rep === null)) {
      notChecked.push({ path: x.path, why: `край вилки не поставить: ${failed ?? '—'}` });
      continue;
    }
    if (edgeRuns.length === 0) {
      notChecked.push({ path: x.path, why: 'вилка совпала с числом — двигать некуда' });
      continue;
    }
    edgesOf.set(x.path, edgeRuns.map((e) => ({ side: e.side, value: e.value, rep: e.rep! })));
    for (const s of others) {
      const nom = rowOf(nominal!, s.id);
      const nomV = verdictOf(nominal!, s.id);
      const edges: FlipEdge[] = edgeRuns.map((e) => {
        const r = rowOf(e.rep!, s.id);
        const v = verdictOf(e.rep!, s.id);
        const counted = v !== 'not-run' && nomV !== 'not-run';
        return { side: e.side, value: e.value, verdict: v, diff: r.diff, flips: counted && v !== nomV };
      });
      // порог — у ближайшего к числу края, где вердикт сменился (хрупче — он); на равных — нижний
      let threshold: FlipCheck['threshold'] = null;
      let fragility: number | null = null;
      for (const e of edges.filter((d) => d.flips)) {
        let a = x.base;
        let b = e.value;
        let beyond = e.verdict;
        for (let k = 0; k < FLIP_BISECT_STEPS; k++) {
          let m = (a + b) / 2;
          if (isIntegerPath(x.path)) m = Math.round(m);
          if (near(m, a) || near(m, b)) break;
          const r = at(m);
          if (r === null) break;
          const v = verdictOf(r, s.id);
          if (v === nomV) a = m; else { b = m; beyond = v; }
        }
        const f = Math.abs(a - x.base) / Math.abs(e.value - x.base);
        if (fragility === null || f < fragility) {
          fragility = f;
          threshold = { side: e.side, holdsUpTo: a, flipsAt: b, verdictBeyond: beyond };
        }
      }
      checks.push({
        path: x.path, variantId: s.id, variantLabel: s.label, source: x.source, base: x.base, lo: x.lo, hi: x.hi,
        nominal: { verdict: nomV, diff: nom.diff }, edges, flips: edges.some((d) => d.flips), threshold, fragility,
        ...(relative.has(s.id) ? { relative: true as const } : {}),
      });
    }
  }
  const hadNominal = queue.length > 0; // U3-П13: сочетания — только по числам базы, как раньше
  if (variantOwn.size > 0 && nominal !== null) {
    for (const s of others) {
      const own = variantOwn.get(s.id);
      if (own === undefined) continue;
      const nomRow = rowOf(nominal, s.id);
      const nomV = verdictOf(nominal, s.id);
      for (const x of own) {
        let failed: string | null = null;
        const cache = new Map<number, ScenarioReport>();
        const at = (v: number): ScenarioReport | null => {
          const hit = cache.get(v);
          if (hit !== undefined) return hit;
          try {
            const r = report(specs.map((z) => (z.id === s.id ? { ...z, net: withParam(z.net, x.path, v) } : z)));
            cache.set(v, r);
            return r;
          } catch (e) { failed = e instanceof Error ? e.message : String(e); return null; }
        };
        const runs = (['lo', 'hi'] as const).map((side) => ({ side, value: side === 'lo' ? x.lo : x.hi })).filter((e) => !near(e.value, x.base)).map((e) => ({ ...e, rep: at(e.value) }));
        if (failed !== null || runs.some((e) => e.rep === null)) { notChecked.push({ path: x.path, why: `вариант «${s.label}»: край вилки не поставить: ${failed ?? '—'}` }); continue; }
        if (runs.length === 0) { notChecked.push({ path: x.path, why: `вариант «${s.label}»: вилка совпала с числом — двигать некуда` }); continue; }
        const edges: FlipEdge[] = runs.map((e) => {
          const v = verdictOf(e.rep!, s.id);
          return { side: e.side, value: e.value, verdict: v, diff: rowOf(e.rep!, s.id).diff, flips: v !== 'not-run' && nomV !== 'not-run' && v !== nomV };
        });
        let threshold: FlipCheck['threshold'] = null;
        let fragility: number | null = null;
        for (const e of edges.filter((d) => d.flips)) {
          let a = x.base; let b = e.value; let beyond = e.verdict;
          for (let k = 0; k < FLIP_BISECT_STEPS; k++) {
            let m = (a + b) / 2;
            if (isIntegerPath(x.path)) m = Math.round(m);
            if (near(m, a) || near(m, b)) break;
            const r = at(m);
            if (r === null) break;
            const v = verdictOf(r, s.id);
            if (v === nomV) a = m; else { b = m; beyond = v; }
          }
          const f = Math.abs(a - x.base) / Math.abs(e.value - x.base);
          if (fragility === null || f < fragility) { fragility = f; threshold = { side: e.side, holdsUpTo: a, flipsAt: b, verdictBeyond: beyond }; }
        }
        checks.push({
          path: x.path, variantId: s.id, variantLabel: s.label, source: x.source, base: x.base, lo: x.lo, hi: x.hi,
          nominal: { verdict: nomV, diff: nomRow.diff }, edges, flips: edges.some((d) => d.flips), threshold, fragility, variantOnly: true,
        });
      }
    }
  }
  const joint = cfg.joint !== false && hadNominal && nominal !== null
    ? jointChecks(specs, base, others, all, queue, edgesOf, checks, (r, id) => verdictOf(r, id), (id) => verdictOf(nominal!, id), report, cfg, R)
    : null;
  return {
    metric: cfg.metric, R, fullR: cfg.R, seed: cfg.seed, checks, notChecked, ...(edgeMismatchR !== undefined ? { edgeMismatchR } : {}),
    ...(joint?.pairs !== undefined ? { pairs: joint.pairs } : {}), ...(joint !== null ? { input: joint.input } : {}),
    ...(joint?.budget !== undefined ? { jointBudget: joint.budget } : {}),
  };
}

/** Сеть каждого сценария с числами базы `vals` (база — как есть, вариант — `applyEdge`: двинутое им — относительно). */
export function specsAt(specs: readonly ScenarioSpec[], base: ScenarioSpec, vals: ReadonlyArray<readonly [string, number]>): ScenarioSpec[] {
  return specs.map((s) => {
    let n = s.net;
    for (const [path, v] of vals) n = s.id === base.id ? withParam(n, path, v) : applyEdge(n, base.net, path, v);
    return { ...s, net: n };
  });
}

/**
 * Б-41: сочетания допущений. (1) Пары краёв: первые `FLIP_PAIR_MAX_PARAMS` чисел очереди попарно, только те, что
 * поодиночке вердикт пары «вариант против базы» не переворачивают; угол — каждое число на том краю, что сильнее двигает
 * разность к перевороту («лучше»/«хуже» — к нулю и за него; «неразличимо»/«не существенно» — от нуля, обе стороны).
 * (2) Все вилки сразу: `samples` наборов входа (треугольное мин/вероятное/макс, как `inputSpread`; сид — сравнения),
 * на тех же повторах, что края, — доля наборов с прежним вердиктом. Тот же сид — те же байты.
 */
function jointChecks(
  specs: readonly ScenarioSpec[], base: ScenarioSpec, others: readonly ScenarioSpec[], all: readonly RangedNumber[], queue: readonly RangedNumber[],
  edgesOf: ReadonlyMap<string, Array<{ side: 'lo' | 'hi'; value: number; rep: ScenarioReport }>>, checks: readonly FlipCheck[],
  verdictOf: (r: ScenarioReport, id: string) => MaterialVerdict, nominalOf: (id: string) => MaterialVerdict,
  report: (ss: readonly ScenarioSpec[]) => ScenarioReport, cfg: FlipCfg, R: number,
): { pairs?: NonNullable<FlipReport['pairs']>; input: NonNullable<FlipReport['input']>; budget?: NonNullable<FlipReport['jointBudget']> } {
  const rowDiff = (r: ScenarioReport, id: string): number => r.rows.find((x) => x.id === id)!.diff;
  // U2-П8: бюджет событий сочетаний (пары — до половины, остаток — наборам входа); стоимость — до прогона, по оценке
  const budget = cfg.jointEventBudget ?? JOINT_EVENT_BUDGET;
  let spent = 0;
  let cut = false;
  const costOf = (ss: readonly ScenarioSpec[]): number => ss.reduce((t, x) => t + estimateEventCount(x.net, cfg.horizon, R), 0);
  const cache = new Map<string, ScenarioReport | null>();
  // room — сколько событий ещё можно потратить на этот угол; посчитанный ранее угол (кэш) бесплатен и не «пропущен»
  const at = (vals: ReadonlyArray<readonly [string, number]>, room: number): ScenarioReport | null | 'budget' => {
    const key = vals.map(([p, v]) => `${p}=${v}`).join('|');
    if (cache.has(key)) return cache.get(key)!;
    let r: ScenarioReport | null = null;
    try {
      const ss = specsAt(specs, base, vals);
      const c = costOf(ss);
      if (c > room) return 'budget';
      spent += c;
      r = report(ss);
    } catch { r = null; }
    cache.set(key, r);
    return r;
  };
  /* ── пары краёв ── */
  const cand = queue.filter((x) => edgesOf.has(x.path)).slice(0, FLIP_PAIR_MAX_PARAMS);
  let pairs: NonNullable<FlipReport['pairs']> | undefined;
  if (cand.length >= 2) {
    const flips: PairFlip[] = [];
    let checkedN = 0;
    let skipped = 0;
    const skippedBy: Array<{ variantId: string; variantLabel: string; skipped: number }> = [];
    // ревью u2p8: бюджет пар (половина) — поровну между вариантами; недобранное вариантом переходит следующим
    // (доля = остаток / оставшихся вариантов), а не «первый вариант забирает всё»
    const pairCap = budget / 2;
    const live = others.filter((s) => nominalOf(s.id) !== 'not-run');
    let pairSpent = 0;
    for (const [vi, s] of live.entries()) {
      const nomV = nominalOf(s.id);
      const share = (pairCap - pairSpent) / (live.length - vi);
      const startSpent = spent;
      let vSkipped = 0;
      let pairsCut = false;
      const alone = new Set(checks.filter((c) => c.variantId === s.id && c.flips).map((c) => c.path));
      const xs = cand.filter((x) => !alone.has(x.path));
      // направление к перевороту: «лучше»/«хуже» — разность к нулю (знак номинала), иначе — от нуля в обе стороны
      const nomDiff = checks.find((c) => c.variantId === s.id)?.nominal.diff ?? NaN;
      const dirs: number[] = nomV === 'better' || nomV === 'worse' ? [Number.isFinite(nomDiff) && nomDiff < 0 ? 1 : -1] : [1, -1];
      for (let i = 0; i < xs.length; i++) {
        for (let j = i + 1; j < xs.length; j++) {
          const seen = new Set<string>();
          for (const d of dirs) {
            const pick = (x: RangedNumber) => [...edgesOf.get(x.path)!].sort((a, b) => d * (rowDiff(b.rep, s.id) - rowDiff(a.rep, s.id)) || (a.side < b.side ? -1 : 1))[0]!;
            const ea = pick(xs[i]!);
            const eb = pick(xs[j]!);
            const key = `${ea.value}|${eb.value}`;
            if (seen.has(key)) continue;
            seen.add(key);
            // после упора варианта в долю — только углы из кэша (посчитанные другим вариантом), новых не считаем
            const r = at([[xs[i]!.path, ea.value], [xs[j]!.path, eb.value]], pairsCut ? -1 : share - (spent - startSpent));
            if (r === 'budget') { pairsCut = true; vSkipped++; continue; }
            if (r === null) continue;
            checkedN++;
            const v = verdictOf(r, s.id);
            if (v !== 'not-run' && v !== nomV) {
              flips.push({ paths: [xs[i]!.path, xs[j]!.path], values: [ea.value, eb.value], variantId: s.id, variantLabel: s.label, nominal: nomV, verdict: v, diff: rowDiff(r, s.id) });
            }
          }
        }
      }
      pairSpent += spent - startSpent;
      skipped += vSkipped;
      if (vSkipped > 0) skippedBy.push({ variantId: s.id, variantLabel: s.label, skipped: vSkipped });
    }
    pairs = { checked: checkedN, flips, ...(skipped > 0 ? { skipped, skippedBy } : {}) };
    if (skipped > 0) cut = true;
  }
  /* ── все вилки сразу ── */
  const nums = [...all].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .filter((x) => !isIntegerPath(x.path) || Math.floor(x.hi) >= Math.max(1, Math.ceil(x.lo)));
  const N = Math.max(2, Math.trunc(cfg.samples ?? VERDICT_SAMPLES));
  const u = rng(cfg.seed);
  const tally = new Map<string, { valid: number; held: number; verdicts: Partial<Record<MaterialVerdict, number>> }>(others.map((s) => [s.id, { valid: 0, held: 0, verdicts: {} }]));
  let drawn = 0;
  for (let k = 0; k < N && nums.length > 0; k++) {
    const vals: Array<[string, number]> = nums.map((x) => {
      let v = triangular(u(), x.lo, x.base, x.hi);
      if (isIntegerPath(x.path)) v = Math.min(Math.floor(x.hi), Math.max(Math.max(1, Math.ceil(x.lo)), Math.round(v)));
      return [x.path, v];
    });
    let r: ScenarioReport | null = null;
    let over = false;
    try {
      const ss = specsAt(specs, base, vals);
      if (!ss.some((x) => validateSandbox(x.net, { horizon: cfg.horizon, replications: 1 }).some((i) => i.severity === 'error'))) {
        const c = costOf(ss);
        if (spent + c > budget) over = true;
        else { spent += c; r = report(ss); }
      }
    } catch { r = null; }
    if (over) { cut = true; break; }
    drawn++;
    if (r === null) continue;
    for (const s of others) {
      const v = verdictOf(r, s.id);
      if (v === 'not-run') continue;
      const t = tally.get(s.id)!;
      t.valid++;
      t.verdicts[v] = (t.verdicts[v] ?? 0) + 1;
      if (v === nominalOf(s.id)) t.held++;
    }
  }
  const byVariant: VerdictShare[] = others.map((s) => {
    const t = tally.get(s.id)!;
    return { variantId: s.id, variantLabel: s.label, nominal: nominalOf(s.id), samples: nums.length === 0 ? 0 : drawn, valid: t.valid, held: t.held, share: t.valid > 0 ? t.held / t.valid : NaN, verdicts: t.verdicts };
  });
  return {
    ...(pairs !== undefined ? { pairs } : {}),
    input: {
      samples: nums.length === 0 ? 0 : drawn, params: nums.map((x) => x.path), byVariant,
      ...(nums.length > 0 && drawn < N ? { planned: N } : {}),
      method: `все вилки сразу: ${drawn < N && nums.length > 0 ? `${drawn} из ${N} (бюджет событий сочетаний)` : N} наборов входа (треугольное мин/вероятное/макс, целые — внутрь вилки; вариант, двинувший число, — относительно), на тех же повторах, что края; доля наборов с вердиктом «как есть»`,
    },
    ...(cut ? { budget: { events: budget, spent } } : {}),
  };
}

/* ── 3.3 неопределённость входа ───────────────────────────────────────── */

export interface InputSpreadCfg {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  metric: SensMetricId;
  /** наборов входа; дефолт `INPUT_SAMPLES` */
  samples?: number;
}

export interface InputSpread {
  metric: SensMetricId;
  metricLabel: string;
  samples: number;
  R: number;
  seed: number;
  /** числа, разыгранные из вилок (пути меток) */
  params: string[];
  /** итог на номинале (все числа — как в модели) и SE его среднего */
  base: number;
  baseSe: number;
  /** разброс ОТ ВХОДА: 5–95 % средних по наборам (общие сиды — шум прогона общий для всех наборов) */
  fromInput: { lo: number; hi: number; sd: number };
  /** разброс ОТ СЛУЧАЙНОСТИ: одно окно прогона на номинале, ±1,645·sd повторов (90 %) */
  fromNoise: { lo: number; hi: number; sd: number };
  /** доля входа в дисперсии итога одного окна: sdВх² / (sdВх² + sdСл²) */
  inputShare: number;
  /** средние по наборам — в порядке розыгрыша (сырьё; детерминировано сидом) */
  perSample: number[];
  /** наборы, которые не прошли проверку сети или не дали числа */
  skipped: number;
  method: string;
}

/** mulberry32 — маленький ГПСЧ с сидом: розыгрыш входа детерминирован и не трогает потоки движка. */
export function rng(seed: number): () => number {
  let a = (Math.imul(seed >>> 0, 2654435761) ^ 0x5bd1e995) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Треугольное (мин / вероятное / макс); вероятное вне вилки прижимается к краю. */
export function triangular(u: number, lo: number, likely: number, hi: number): number {
  const c = Math.min(hi, Math.max(lo, likely));
  const w = hi - lo;
  if (!(w > 0)) return lo;
  const fc = (c - lo) / w;
  return u < fc ? lo + Math.sqrt(u * w * (c - lo)) : hi - Math.sqrt((1 - u) * w * (hi - c));
}

/**
 * Вложенный Монте-Карло: N наборов чисел из вилок, каждый — R повторов на ОБЩИХ сидах (как база). Без вилок —
 * `null` и причина. Линеаризации нет: у насыщения (ρ → 1 на краю) интервал входа несимметричен ровно как в движке.
 */
export function inputSpread(net: SandboxNet, cfg: InputSpreadCfg): { spread: InputSpread | null; why?: string; notUsed: Array<{ path: string; why: string }> } {
  const notUsed: Array<{ path: string; why: string }> = [];
  const nums = rangedNumbers(net, notUsed).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // у целых — только целые внутри вилки; нет ни одного — число не разыгрывается
  const usable = nums.filter((x) => !isIntegerPath(x.path) || Math.floor(x.hi) >= Math.max(1, Math.ceil(x.lo)));
  for (const x of nums) if (!usable.includes(x)) notUsed.push({ path: x.path, why: 'в вилке нет ни одного целого — не разыгрывается' });
  if (usable.length === 0) return { spread: null, why: 'у чисел модели нет вилок (мин–макс) — разыгрывать вход нечем', notUsed };
  const metric = sensMetric(cfg.metric);
  const run = (n: SandboxNet): number[] => replicateReps(toNetworkCfg(n), { seed: cfg.seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon }).map(metric.pick);
  const basePer = run(net);
  const N = Math.max(2, Math.trunc(cfg.samples ?? INPUT_SAMPLES));
  const u = rng(cfg.seed);
  const perSample: number[] = [];
  let skipped = 0;
  for (let k = 0; k < N; k++) {
    let n = net;
    for (const x of usable) {
      const r = u();
      let v = triangular(r, x.lo, x.base, x.hi);
      if (isIntegerPath(x.path)) v = Math.min(Math.floor(x.hi), Math.max(Math.max(1, Math.ceil(x.lo)), Math.round(v)));
      try { n = withParam(n, x.path, v); } catch { /* число не ставится в этом сочетании — остаётся прежним */ }
    }
    if (validateSandbox(n, { horizon: cfg.horizon, replications: cfg.R }).some((i) => i.severity === 'error')) { skipped++; continue; }
    const m = mean(run(n));
    if (Number.isFinite(m)) perSample.push(m); else skipped++;
  }
  const b = mean(basePer);
  const sdN = sdOf(basePer);
  const sdI = sdOf(perSample);
  const inputShare = Number.isFinite(sdI) && Number.isFinite(sdN) && sdI ** 2 + sdN ** 2 > 0 ? sdI ** 2 / (sdI ** 2 + sdN ** 2) : NaN;
  return {
    spread: {
      metric: cfg.metric, metricLabel: metric.label, samples: N, R: cfg.R, seed: cfg.seed,
      params: usable.map((x) => x.path),
      base: b, baseSe: Number.isFinite(sdN) ? sdN / Math.sqrt(basePer.length) : NaN,
      fromInput: { lo: quantile(perSample, INPUT_Q[0]), hi: quantile(perSample, INPUT_Q[1]), sd: sdI },
      fromNoise: { lo: b - Z90 * sdN, hi: b + Z90 * sdN, sd: sdN },
      inputShare, perSample, skipped,
      method: `вложенный Монте-Карло: ${N} наборов из вилок (треугольное мин/вероятное/макс, целые — внутрь вилки) × ${cfg.R} повторов на общих сидах; вход — 5–95 % средних по наборам, случайность — окно на номинале ±1,645·sd`,
    },
    notUsed,
  };
}

/* ── 3.4 «держится» и «что измерить» ──────────────────────────────────── */

export interface MeasureItem {
  /** путь числа — тот же, что ключ `parameters[]` пакета (экспорт для Сборщика) */
  path: string;
  value: number | null;
  lo: number | null;
  hi: number | null;
  source: MarkSource;
  weight: number;
  /** ценность информации: переворот → 1 + (1 − хрупкость); иначе — размах итога × вес источника (единицы метрики) */
  score: number;
  /** число переворачивает вердикт в пределах своей вилки */
  flips: boolean;
  why: string;
  /**
   * Б-43: люди шага без вилки — торнадо двигает их на ±1 человека (2 → 1 — это −50 %, а не ±10 %): размах с числами
   * «±10 %» несравним. Такие строки идут в «что измерить» отдельно, после остальных, и в «измерить первым» не попадают.
   */
  personStep?: true;
}

export interface Robustness {
  kind: 'compare' | 'model';
  /** вывод держится при каждом допущении в пределах своей вилки */
  holds: boolean;
  /** первая половина `text`: на чём держится (без «измерить первым») */
  headline: string;
  /** «вывод держится, если X в пределах …; измерить первым: …» — одна строка для сводки и отчёта */
  text: string;
  /** условия — по строке на число с вилкой */
  holdsIf: string[];
  /** что измерить, по убыванию ценности информации */
  measureFirst: MeasureItem[];
  /** числа с вилкой, которые проверены */
  checked: string[];
  /**
   * чего не проверили — с причиной (слабые числа без вилки, лимит, отказ края); Б-45: `unmarked` — число модели вовсе
   * без метки (в конце списка, по размаху торнадо)
   */
  notChecked: Array<{ path: string; why: string; unmarked?: true }>;
  flips?: FlipCheck[];
  input?: InputSpread | null;
  /** Б-41: только compare — пары краёв, переворачивающие вердикт вместе (каждое по одному — нет) */
  pairFlips?: PairFlip[];
  /** Б-41: только compare — доля наборов входа (все вилки сразу), где вердикт пары держится */
  verdictShare?: VerdictShare[];
  /** Б-41: только compare — держится и по одному, и парами краёв, и во всех наборах входа */
  jointHolds?: boolean;
  /** U2-П8: только compare — сочетания упёрлись в бюджет событий: часть углов/наборов НЕ проверена (сказано в тексте) */
  jointBudget?: { events: number; spent: number; pairsSkipped: number; samples: number; planned: number };
}

const byMeasure = (a: MeasureItem, b: MeasureItem): number =>
  Number(b.flips) - Number(a.flips) || b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** Б-45: почему число без метки не проверено — текст строки «Не проверено» */
export const UNMARKED_WHY = 'число без метки (откуда — не сказано) и без вилки: устойчивость к нему не проверить — поставьте метку с вилкой (мин–макс)';

/**
 * Неподтверждённые числа без вилки (`status` ≠ confirmed): о разбросе ничего не известно — проверить нельзя, назвать надо.
 * Сперва числа с меткой (по пути), потом (Б-45) числа модели вовсе без метки — те, что модель читает (`markablePaths`),
 * а метки (`net.params`) у них нет и журнал их не подтверждает. Порядок без метки — по размаху торнадо `swing`
 * (сильнее двигает итог — раньше; так первые строки «Не проверено» в отчёте — важные), дальше по пути.
 */
function unrangedWeak(net: SandboxNet, swing?: ReadonlyMap<string, number>): Array<{ path: string; why: string; unmarked?: true }> {
  const out: Array<{ path: string; why: string; unmarked?: true }> = [];
  for (const [path, m] of Object.entries(net.params ?? {})) {
    // мутация показала: «уже проверено» отдельно не нужно — проверенное число всегда с мин–макс
    if (m.lo !== undefined && m.hi !== undefined) continue;
    // единица времени — не число процесса; подтверждённый замер — не допущение
    if (path === 'costs.unitsPerWeek' || meaningOf(net, path).status === 'confirmed') continue;
    if (paramValue(net, path) === undefined) continue;
    out.push({ path, why: 'допущение без вилки (мин–макс): устойчивость к нему не проверить — задайте вилку' });
  }
  out.sort((a, b) => (a.path < b.path ? -1 : 1));
  const unmarked: string[] = [];
  for (const path of markablePaths(net)) {
    if (net.params?.[path] !== undefined || path === 'costs.unitsPerWeek') continue;
    // число из журнала (замер) — подтверждено и без метки
    if (meaningOf(net, path).status === 'confirmed') continue;
    if (paramValue(net, path) === undefined) continue;
    unmarked.push(path);
  }
  const sw = (p: string): number => { const x = swing?.get(p); return x !== undefined && Number.isFinite(x) ? x : -1; };
  unmarked.sort((a, b) => sw(b) - sw(a) || (a < b ? -1 : a > b ? 1 : 0));
  return [...out, ...unmarked.map((path) => ({ path, why: UNMARKED_WHY, unmarked: true as const }))];
}

const measureLine = (xs: readonly MeasureItem[]): string => {
  const main = xs.filter((x) => x.personStep !== true);
  const people = xs.filter((x) => x.personStep === true);
  const head = main.length === 0 ? 'измерять первым нечего' : `измерить первым: ${main.slice(0, 3).map((x) => x.path).join(', ')}`;
  return people.length === 0 ? head : `${head}; отдельно — люди ±1 человек: ${people.slice(0, 3).map((x) => x.path).join(', ')}`;
};

/** Сравнение: держится ли вердикт каждой пары при каждом допущении в его вилке. */
export function compareRobustness(base: SandboxNet, rep: FlipReport): Robustness {
  const holdsIf: string[] = [];
  const byPath = new Map<string, FlipCheck[]>();
  for (const c of rep.checks) byPath.set(c.path, [...(byPath.get(c.path) ?? []), c]);
  const items: MeasureItem[] = [];
  for (const [path, cs] of byPath) {
    const c0 = cs[0]!;
    const flipping = cs.filter((c) => c.flips);
    for (const c of flipping) {
      const t = c.threshold!;
      const cmp = t.side === 'hi' ? '≤' : '≥';
      holdsIf.push(`«${c.variantLabel}: ${verdictWord(c.nominal.verdict)}» держится, если ${path} ${cmp} ${numWord(t.holdsUpTo)} (вилка ${numWord(c.lo)}…${numWord(c.hi)}, сейчас ${numWord(c.base)}); к ${numWord(t.flipsAt)} — «${verdictWord(t.verdictBeyond)}»; на краю ${numWord(t.side === 'hi' ? c.hi : c.lo)} разность ${numWord(c.edges.find((e) => e.side === t.side)!.diff)} вместо ${numWord(c.nominal.diff)}`);
    }
    const fr = flipping.map((c) => c.fragility!).reduce((a, b) => Math.min(a, b), 1);
    const delta = cs.flatMap((c) => c.edges.map((e) => Math.abs(e.diff - c.nominal.diff))).filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
    const w = SOURCE_WEIGHT[c0.source];
    items.push({
      path, value: c0.base, lo: c0.lo, hi: c0.hi, source: c0.source, weight: w,
      score: flipping.length > 0 ? 1 + (1 - fr) : delta * w,
      flips: flipping.length > 0,
      why: flipping.length > 0
        ? `переворачивает вердикт в пределах вилки (держится ${Math.round(fr * 100)} % пути до края)`
        : `вердикт не меняет; разность сдвигается до ${numWord(delta)} × вес источника ${w}`,
    });
  }
  items.sort(byMeasure);
  const checked = [...byPath.keys()].sort();
  const notChecked = [...rep.notChecked, ...unrangedWeak(base)];
  const holds = rep.checks.every((c) => !c.flips);
  const head = holds
    ? (checked.length === 0
      ? 'Вывод держится: у допущений нет вилок — переворачивать нечем (это не проверка чисел: задайте вилки допущениям)'
      : `Вывод держится: каждое допущение в пределах своей вилки вердикт не меняет (${checked.join(', ')})`)
    : `Вывод держится, если ${holdsIf.map((h) => h.replace(/^.*?держится, если /, '').replace(/;.*$/, '')).join(' и ')}`;
  // Б-381: края проверены на меньшем числе повторов — сказано прямо (вердикты краёв грубее основного сравнения)
  const coarse = rep.fullR !== undefined && rep.R < rep.fullR && checked.length > 0
    ? ` (края вилок — по ${rep.R} повторов из ${rep.fullR} основного сравнения: проверка грубее, «как есть» для краёв — на тех же ${rep.R})`
    : rep.edgeMismatchR !== undefined && checked.length > 0
      ? ` (края проверены на всех ${rep.R} повторах: на ${rep.edgeMismatchR} повторах вывод «как есть» другой)` : '';
  // Б-41: сочетания — пары краёв и все вилки сразу (доля наборов входа с прежним вердиктом)
  const pf = rep.pairs?.flips ?? [];
  for (const p of pf) {
    holdsIf.push(`«${p.variantLabel}: ${verdictWord(p.nominal)}» не держится, если вместе ${p.paths[0]} = ${numWord(p.values[0])} и ${p.paths[1]} = ${numWord(p.values[1])} (края вилок; по одному вердикт держится): там «${verdictWord(p.verdict)}», разность ${numWord(p.diff)}`);
    for (const [k, path] of p.paths.entries()) {
      const it = items.find((x) => x.path === path);
      const other = p.paths[1 - k]!;
      if (it !== undefined && !it.flips && !it.why.includes(`вместе с ${other}`)) it.why += `; вместе с ${other} на краю — «${verdictWord(p.verdict)}»`;
    }
  }
  const pairLine = pf.length === 0 ? (rep.pairs !== undefined && rep.pairs.checked > 0 ? `; пары краёв (${rep.pairs.checked}) вердикт не меняют` : '')
    : `; два края вместе переворачивают: ${pf.slice(0, 2).map((p) => `${p.paths[0]} = ${numWord(p.values[0])} и ${p.paths[1]} = ${numWord(p.values[1])} → «${p.variantLabel}: ${verdictWord(p.verdict)}»`).join('; ')}${pf.length > 2 ? ` и ещё ${pf.length - 2}` : ''}`;
  // U2-П8: сочетания упёрлись в бюджет событий — сколько НЕ проверено, прямо в строке
  const skipped = rep.pairs?.skipped ?? 0;
  const byV = rep.pairs?.skippedBy ?? [];
  const pairCut = skipped > 0 ? `; пары краёв: не проверено ${skipped} из ${skipped + (rep.pairs?.checked ?? 0)}${byV.length > 0 ? ` (${byV.map((x) => `«${x.variantLabel}» — ${x.skipped}`).join(', ')})` : ''} — бюджет событий сочетаний` : '';
  const planned = rep.input?.planned;
  const vs = (rep.input?.samples ?? 0) > 0 ? rep.input!.byVariant : [];
  const sampleCut = planned !== undefined ? `; все вилки сразу: не проверено ${planned - (rep.input?.samples ?? 0)} из ${planned} наборов входа — бюджет событий сочетаний` : '';
  const shareLine = vs.length === 0 ? '' : `; все вилки сразу (${rep.input!.samples} наборов входа): ${vs.map((v) => (v.valid === 0
    ? `«${v.variantLabel}» — ни один набор не посчитан`
    : `«${v.variantLabel}: ${verdictWord(v.nominal)}» держится в ${v.held} из ${v.valid}`)).join(', ')}`;
  const budgetCut = rep.jointBudget !== undefined;
  const jointHolds = holds && pf.length === 0 && vs.every((v) => v.valid > 0 && v.held === v.valid) && !budgetCut;
  /*
   * Ревью слияния U1 (L1): holds — «по одному», jointHolds — «и в сочетании». Раньше при holds && !jointHolds строка
   * начиналась «Вывод держится: …», а «в сочетании — нет» терялось в хвосте. Теперь итог говорит это первым.
   */
  const jointBroken = pf.length > 0 || vs.some((v) => v.valid > 0 && v.held < v.valid);
  const each = checked.length > 0 ? ` (${checked.join(', ')})` : '';
  const jointHead = !holds ? head
    : jointBroken ? `Вывод держится по одному, в сочетании — нет: каждое допущение в пределах своей вилки вердикт не меняет${each}, а вместе — меняют`
      // ревью u2p8: бюджет не дал посчитать НИ одной пары и ни одного набора — это «не проверено», не «не полностью»
      : budgetCut && (rep.pairs?.checked ?? 0) === 0 && vs.length === 0 ? `Вывод держится по одному, в сочетании — не проверено (бюджет событий сочетаний): каждое допущение в пределах своей вилки вердикт не меняет${each}`
      : budgetCut && vs.every((v) => v.valid > 0 && v.held === v.valid) ? `Вывод держится по одному, в сочетании — проверено не полностью (бюджет событий сочетаний): каждое допущение в пределах своей вилки вердикт не меняет${each}`
        : !jointHolds ? `Вывод держится по одному, в сочетании — не проверено: каждое допущение в пределах своей вилки вердикт не меняет${each}, наборы «все вилки сразу» не посчитаны`
          : head;
  // оговорка о числе повторов краёв — в конце: она и о парах, и о наборах входа (те же повторы)
  const headline = `${jointHead}${pairLine}${pairCut}${shareLine}${sampleCut}${coarse}`;
  return {
    kind: 'compare', holds, headline, text: `${headline}; ${measureLine(items)}`, holdsIf, measureFirst: items, checked, notChecked, flips: rep.checks,
    ...(rep.pairs !== undefined ? { pairFlips: pf } : {}), ...(rep.input !== undefined ? { verdictShare: rep.input.byVariant } : {}),
    ...(rep.pairs !== undefined || rep.input !== undefined ? { jointHolds } : {}),
    ...(budgetCut ? { jointBudget: { ...rep.jointBudget!, pairsSkipped: skipped, samples: rep.input?.samples ?? 0, planned: planned ?? rep.input?.samples ?? 0 } } : {}),
  };
}

/** W4b (М4): дороги — больше этой доли среднего времени прохода → «держится» меряется по работе без дорог. */
export const ROAD_DOMINANT = 0.5;

export interface RoadShare {
  /** время в дорогах на ушедшую заявку (среднее по повторам: Σ доехавших × их среднее время ÷ ушедших) */
  perJob: number;
  /** доля среднего времени прохода */
  share: number;
  /** самая тяжёлая дорога */
  top: { id: string; label: string; meanTime: number; perJob: number } | null;
}

/**
 * W4b (М4, сквозная проверка private reference case 24.11): сколько среднего времени прохода — дороги (транзиты). На private reference case
 * «поздний штраф» 198 ч у 3,7 % заявок — это 82 % среднего; «держится в пределах 10 %» по такому среднему говорит о
 * дороге, а не о работе людей. Считается по базовым повторам торнадо (без нового прогона). null — дорог нет.
 */
export function roadShareOf(net: SandboxNet, reps: ReadonlyArray<{ departures: number; leadMean: number; transits?: ReadonlyArray<{ id: string; exited: number; meanTime: number }> }>): RoadShare | null {
  if ((net.transits ?? []).length === 0 || reps.length === 0) return null;
  const byId = new Map<string, number>();
  let lead = 0;
  for (const r of reps) {
    lead += r.leadMean;
    for (const t of r.transits ?? []) {
      const x = r.departures > 0 && t.exited > 0 && Number.isFinite(t.meanTime) ? (t.exited * t.meanTime) / r.departures : 0;
      byId.set(t.id, (byId.get(t.id) ?? 0) + x);
    }
  }
  const n = reps.length;
  const per = [...byId].map(([id, s]) => ({ id, perJob: s / n })).sort((a, b) => b.perJob - a.perJob || (a.id < b.id ? -1 : 1));
  const perJob = per.reduce((a, x) => a + x.perJob, 0);
  const leadMean = lead / n;
  const t0 = per[0];
  const tr = t0 === undefined ? undefined : (net.transits ?? []).find((t) => t.id === t0.id);
  return {
    perJob,
    share: leadMean > 0 ? perJob / leadMean : 0,
    top: t0 === undefined || tr === undefined || !(t0.perJob > 0) ? null : { id: t0.id, label: tr.label?.trim() || tr.id, meanTime: tr.meanTime, perJob: t0.perJob },
  };
}

/** Модель (`explain`, `report`): итог при допущениях в вилках и что измерить — из торнадо по вилкам и разброса входа. */
export function modelRobustness(net: SandboxNet, tornado: TornadoReport | null, input: InputSpread | null, inputNotUsed: ReadonlyArray<{ path: string; why: string }> = []): Robustness {
  const items: MeasureItem[] = [];
  const holdsIf: string[] = [];
  const checked: string[] = [];
  const base = tornado?.baseMean ?? NaN;
  // W4b (М4): дороги — большая часть среднего → отклонение меряется от работы без дорог (дороги вилками не двигаются)
  const roads = tornado !== null && tornado.metric === 'leadMean' ? roadShareOf(net, tornado.baseReps) : null;
  const byWork = roads !== null && roads.share >= ROAD_DOMINANT && base - roads.perJob > 0;
  const denom = byWork ? base - roads!.perJob : base;
  let worst = 0;
  // Б-45: размах торнадо по пути — порядок чисел без метки в «Не проверено»
  const swingByPath = new Map<string, number>();
  for (const e of tornado?.entries ?? []) {
    const p = originPathOf(e.param);
    if (p !== null && Number.isFinite(e.swing)) swingByPath.set(p, Math.max(swingByPath.get(p) ?? 0, e.swing));
  }
  for (const e of tornado?.entries ?? []) {
    const path = originPathOf(e.param);
    if (path === null) continue;
    const src = sourceOf(net, path);
    const w = SOURCE_WEIGHT[src];
    const sw = Number.isFinite(e.swing) ? e.swing : 0;
    const r = e.range;
    if (r !== undefined) {
      checked.push(path);
      const ys = [e.yDown, e.yUp].filter(Number.isFinite);
      const dev = ys.length === 0 || !(Math.abs(denom) > 0) ? 0 : Math.max(...ys.map((y) => Math.abs(y - base) / Math.abs(denom)));
      worst = Math.max(worst, dev);
      if (ys.length > 0) holdsIf.push(`${path} в вилке ${numWord(Math.min(r.lo, r.hi))}…${numWord(Math.max(r.lo, r.hi))} → итог ${numWord(Math.min(...ys))}…${numWord(Math.max(...ys))} (база ${numWord(base)}, до ${Math.round(dev * 100)} %${byWork ? ` работы без дорог ${numWord(denom)}` : ''})`);
    }
    if (!e.significant && r === undefined) continue;
    const meaning = meaningOf(net, path);
    // Б-43: люди без вилки — сдвиг ±1 человек (округление ±10 % до соседнего целого), называем как есть
    const person = r === undefined && e.param.kind === 'servers';
    const v = e.param.value;
    const arm = (rel: number): string => (Number.isFinite(rel) ? String(Math.round(v * (1 + rel))) : '—');
    items.push({
      path, value: v, lo: r !== undefined ? Math.min(r.lo, r.hi) : null, hi: r !== undefined ? Math.max(r.lo, r.hi) : null,
      source: meaning.source, weight: w, score: sw * w, flips: false,
      why: r !== undefined
        ? `в пределах вилки двигает итог на ${numWord(sw)} × вес источника ${w}${e.significant ? '' : ' (в пределах шума прогона)'}`
        : person
          ? `вилки нет: ±1 человек (${arm(e.relDown)} / ${v} / ${arm(e.relUp)}) двигает итог на ${numWord(sw)} × вес источника ${w} — это не ±${Math.round((tornado?.shift ?? 0) * 100)} %, с остальными не сравнивается`
          : `вилки нет: чувствительность ±${Math.round((tornado?.shift ?? 0) * 100)} % двигает итог на ${numWord(sw)} × вес источника ${w}`,
      ...(person ? { personStep: true as const } : {}),
    });
  }
  items.sort(byMeasure);
  // Б-43: люди ±1 — после остальных (порядок внутри групп прежний)
  items.sort((a, b) => Number(a.personStep === true) - Number(b.personStep === true));
  if (input !== null && Math.abs(input.base) > 0) {
    const d = byWork ? input.base - roads!.perJob : input.base;
    if (Math.abs(d) > 0) worst = Math.max(worst, Math.abs(input.fromInput.lo - input.base) / Math.abs(d), Math.abs(input.fromInput.hi - input.base) / Math.abs(d));
  }
  const holds = worst <= HOLD_REL;
  checked.sort();
  const notChecked = [
    ...(tornado?.unusedRanges ?? []).filter((u) => u.acts).map((u) => ({ path: u.path, why: u.why })),
    ...inputNotUsed,
    ...unrangedWeak(net, swingByPath),
  ];
  const inputLine = input === null ? '' : `; все вилки сразу (${input.samples} наборов) — итог ${numWord(input.fromInput.lo)}…${numWord(input.fromInput.hi)} от входа, ±${numWord(Z90 * input.fromNoise.sd)} от случайности окна`;
  const metric0 = tornado?.metricLabel ?? 'итог';
  // W4b (М4): по чему мерили — по среднему целиком или по работе без дорог; крупная дорога названа
  const metric = byWork ? `${metric0} без дорог` : metric0;
  const roadLine = roads === null || roads.top === null || !(roads.share >= 0.1) ? ''
    : `; из среднего ${numWord(base)} дороги — ${numWord(roads.perJob)} (${Math.round(roads.share * 100)} %), больше всех «${roads.top.label}» (${numWord(roads.top.meanTime)} в пути, ${numWord(roads.top.perJob)} на заявку)${byWork ? `: «держится» меряется по работе без дорог ${numWord(denom)}` : ''}`;
  const head = checked.length === 0 && input === null
    ? `Вывод держится: у допущений нет вилок — итог «${metric}» по ним не проверить (задайте вилки)${roadLine}`
    : holds
      ? `Вывод держится: «${metric}» в пределах ${Math.round(HOLD_REL * 100)} % при ${[...new Set([...checked, ...(input?.params ?? [])])].sort().join(', ')} в своих вилках${inputLine}${roadLine}`
      : `Вывод не держится в ${Math.round(HOLD_REL * 100)} %: в пределах вилок «${metric}» уходит до ${Math.round(worst * 100)} % — держится, если сузить вилки (${holdsIf.slice(0, 3).join('; ')})${inputLine}${roadLine}`;
  return { kind: 'model', holds, headline: head, text: `${head}; ${measureLine(items)}`, holdsIf, measureFirst: items, checked, notChecked, input };
}

/* ── Б-302: карточка решения ──────────────────────────────────────────── */

/** Сценарий карточки, сдвигающий ВСЕ числа сразу: в нём переворот есть, а «какое число виновато» — нет. */
const ALL_AT_ONCE = 'worst-corner';

/**
 * Б-302 (мандат владельца 24.11): «держится / что измерить» карточки решения — тем же видом `Robustness` (kind
 * `compare`) и теми же строками (`robustnessLines`), что `ops compare` и «Отчёт», но БЕЗ второго тяжёлого расчёта:
 * из уже посчитанного артефакта — выгода рекомендации (или лучшего финалиста) в каждом сценарии интервалов замера
 * (`perScenario`), её исчезновение (`flips`) и смена лидера (`leaderChanges`). Какие числа сдвинул сценарий — по
 * значениям его сети против базы (`markablePaths` / `paramValue`), а не по тексту подписи.
 *  • держится — выгода > 0 и лидер тот же в каждом посчитанном сценарии;
 *  • «что измерить» — числа сценариев, где решение не держится, первыми; дальше — по сдвигу выгоды × вес источника.
 *    Сценарий «все сразу» (худший угол) числу не приписывается: в нём сдвинуто всё.
 * null — сценариев нет (числа без интервалов замера) или финалистов не проверяли: проверять нечем.
 */
export function decisionRobustness(a: Pick<DecisionArtifact, 'recommended' | 'ranked' | 'scenarios'>): Robustness | null {
  const ev = a.recommended ?? a.ranked.find((e) => e.robustnessChecked) ?? null;
  if (ev === null || !ev.robustnessChecked || ev.perScenario.length < 2) return null;
  const base = a.scenarios.scenarios.find((s) => s.id === 'base')!.net;
  const label = ev.intervention.label;
  const paths = markablePaths(base);
  const shifted = (net: SandboxNet): string[] => paths.filter((p) => {
    const x = paramValue(base, p);
    const y = paramValue(net, p);
    return x !== undefined && y !== undefined && !near(x, y);
  });
  const bad = (id: string): 'flip' | 'leader' | null => (ev.flips.includes(id as never) ? 'flip' : ev.leaderChanges.includes(id as never) ? 'leader' : null);
  const holdsIf: string[] = [];
  const byPath = new Map<string, { flips: boolean; drop: number; why: string; values: number[] }>();
  const checked = new Set<string>();
  for (const p of ev.perScenario) {
    if (p.scenarioId === 'base') continue;
    const sc = a.scenarios.scenarios.find((s) => s.id === p.scenarioId);
    if (sc === undefined) continue;
    const moved = shifted(sc.net);
    const b = bad(p.scenarioId);
    const what = sc.shifts.length > 0 ? ` (${sc.shifts.join(', ')})` : '';
    if (b !== null) {
      holdsIf.push(`«${label}: выгода ${money(ev.gain)}» держится, если не «${sc.label}»${what}: там Δприбыли ${money(p.gain)} — ${b === 'flip' ? 'выгода исчезает' : 'выигрывает другой вариант'}`);
    }
    if (p.scenarioId === ALL_AT_ONCE) continue;
    const drop = ev.gain - p.gain;
    for (const path of moved) {
      checked.add(path);
      const cur = byPath.get(path) ?? { flips: false, drop: 0, why: '', values: [paramValue(base, path)!] };
      cur.values.push(paramValue(sc.net, path)!);
      if (b !== null && !cur.flips) cur.why = `в сценарии «${sc.label}» выгода ${money(ev.gain)} → ${money(p.gain)}: ${b === 'flip' ? 'исчезает' : 'выигрывает другой вариант'}`;
      if (b !== null) cur.flips = true;
      cur.drop = Math.max(cur.drop, Math.abs(drop));
      byPath.set(path, cur);
    }
  }
  const items: MeasureItem[] = [...byPath].map(([path, x]) => {
    const source = sourceOf(base, path);
    const w = SOURCE_WEIGHT[source];
    return {
      path, value: paramValue(base, path) ?? null, lo: Math.min(...x.values), hi: Math.max(...x.values), source, weight: w,
      score: x.flips ? 1 + Math.min(1, x.drop / Math.max(Math.abs(ev.gain), 1e-9)) : x.drop * w,
      flips: x.flips,
      why: x.flips ? x.why : `решение держится; по сценариям выгода сдвигается до ${money(x.drop)} × вес источника ${w}`,
    };
  });
  items.sort(byMeasure);
  const scenariosChecked = ev.perScenario.filter((p) => p.scenarioId !== 'base');
  const holds = ev.gain > 0 && scenariosChecked.every((p) => bad(p.scenarioId) === null);
  const failing = scenariosChecked.filter((p) => bad(p.scenarioId) !== null).map((p) => `«${p.label}»`);
  const head = ev.gain <= 0
    ? `Решения нет: «${label}» и на базе не даёт выгоды (${money(ev.gain)}) — держаться нечему`
    : holds
      ? `Решение держится: «${label}» выгодно и остаётся лучшим во всех ${scenariosChecked.length} сценариях интервалов замера (${scenariosChecked.map((p) => p.label).join(', ')})`
      : `Решение держится, если числа не уходят в ${failing.join(', ')} — там выгода «${label}» исчезает или выигрывает другой вариант`;
  return {
    kind: 'compare', holds, headline: head, text: `${head}; ${measureLine(items)}`, holdsIf, measureFirst: items,
    checked: [...checked].sort(),
    notChecked: a.scenarios.notes.map((n) => ({ path: 'сценарии', why: n.replace(/\.$/, '') })),
  };
}

const SOURCE_WORD: Record<MarkSource, string> = { measurement: 'замер', log: 'журнал', interview: 'интервью', document: 'документ', expert: 'эксперт', assumed: 'условно', unset: 'не задано' };

/** «1 число / 2 числа / 5 чисел» */
const numbersWord = (n: number): string => {
  const d = n % 10; const h = n % 100;
  return d === 1 && h !== 11 ? 'число' : d >= 2 && d <= 4 && (h < 12 || h > 14) ? 'числа' : 'чисел';
};

/** П9: строки отчёта на 1 стр. — «на чём держится вывод» и «что измерить дальше» (первые 5, причина — у каждого). */
export function robustnessLines(r: Robustness): { holds: string[]; measure: string[] } {
  // Б-45: числа без метки — одной строкой после остальных (их бывает десятки; иначе их скрывало «И ещё не проверено: N»)
  const named = r.notChecked.filter((x) => x.unmarked !== true);
  const unmarked = r.notChecked.filter((x) => x.unmarked === true);
  const holds = [
    `${r.headline}.`,
    ...r.holdsIf.slice(0, 5),
    ...named.slice(0, 3).map((x) => `Не проверено: ${x.path} — ${x.why}.`),
    ...(named.length > 3 ? [`И ещё не проверено: ${named.length - 3}.`] : []),
    ...(unmarked.length > 0 ? [`Не проверено — ${unmarked.length} ${numbersWord(unmarked.length)} без метки (откуда — не сказано, вилки нет): ${unmarked.slice(0, 5).map((x) => x.path).join(', ')}${unmarked.length > 5 ? ` и ещё ${unmarked.length - 5}` : ''}${r.kind === 'model' ? ' (сильнее двигают итог — первыми)' : ''}.`] : []),
  ];
  // Б-43: люди ±1 человек — не в нумерованном списке (размах несравним), а одной строкой после него
  const people = r.measureFirst.filter((m) => m.personStep === true);
  const measure = [
    ...r.measureFirst.filter((m) => m.personStep !== true).slice(0, 5).map((m, i) => `${i + 1}. ${m.path} (${SOURCE_WORD[m.source]}${m.lo !== null && m.hi !== null ? `, вилка ${numWord(m.lo)}…${numWord(m.hi)}` : ''}): ${m.why}.`),
    ...(people.length > 0 ? [`Отдельно — люди без вилки, ±1 человек (с числами выше не сравнивается): ${people.slice(0, 5).map((m) => `${m.path} (${SOURCE_WORD[m.source]}) — итог сдвигается на ${numWord(m.score / m.weight)}`).join('; ')}.`] : []),
  ];
  return { holds, measure };
}
