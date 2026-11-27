/**
 * Фаза 11 «Реестр и решения» (§7 плана).
 *
 *  • находка: вид (потеря/риск), канал (время/деньги/риск/люди), оценка в
 *    деньгах/мес тремя точками, приоритет = деньги/мес ÷ стоимость решения,
 *    протокол (что видим, где, чем подтверждено) — ДО плана и рекомендаций;
 *  • статус «решено» — только при подтверждённой дельте снимков версий
 *    (было → стало, смысловой диф не пуст) и повторной диагностике;
 *  • сумма по реестру — Монте-Карло (P50/P90), худшие не складываются;
 *  • FAIR: ожидаемые потери в год = частота события угрозы × уязвимость ×
 *    величина потерь; кривая превышения потерь — Монте-Карло;
 *  • межслойное правило: вариант проходит, только если потери и риски падают
 *    И ни один слой не ушёл в красное (перенос проблемы в другой слой — не решение).
 *
 * Хранение — значения системы, пространство `registry`, цель `@system`, поле
 * `finding:<id>` = JSON (едет в «💾», выгрузку, версии и диф).
 */
import { mulberry32 } from '@ops/core';
import type { Range3, SourceTag } from './vars/types.js';
import { sampleRange3, quantileSorted, checkRange3, summarizeMonteCarlo } from './vars/montecarlo.js';
import { layerKey, type LayerValues, type Zone } from './layers/types.js';
import { diffSummary, type SemanticDiff } from './versions.js';
import { parseEdgeTargetId } from './layers/system.js';
import { findSecret, ID_PATHS, redactSecrets } from './secrets.js';

export type FindingKind = 'loss' | 'risk';
export type Channel = 'time' | 'money' | 'risk' | 'people';
export type FindingStatus = 'open' | 'analyzed' | 'planned' | 'solved';

export interface FindingProtocol {
  /** что видим (факт, не вывод) */
  observed: string;
  /** где (узел/ребро/путь) */
  where: string[];
  /** чем подтверждено */
  evidence: SourceTag[];
  /** слой причины */
  causeLayer?: string;
}

export interface Finding {
  id: string;
  title: string;
  kind: FindingKind;
  channel: Channel;
  /** деньги в месяц: лучший / типичный / худший */
  lossPerMonth: Range3;
  /** стоимость решения (разово, деньги) — для приоритета */
  fixCost?: number;
  /**
   * Исходная оценка FAIR (решение владельца 01.10): у находки из FAIR `lossPerMonth` — лишь показ (P10/P50/P90 ÷ 12);
   * сумма реестра и приоритет считаются из этих трёх множителей (docs/plans/rationale-fair-registry.md).
   */
  fair?: FairInput;
  protocol: FindingProtocol;
  status: FindingStatus;
  /** план и рекомендации: владелец, контроль, срок — только после протокола */
  plan?: { owner: string; control: string; due: string };
  /** «решено»: снимки было/стало (id коммитов версий) и что изменилось */
  resolution?: { before: string; after: string; diffSummary: string };
}

/** Протокол заполнен: без этого — ни плана, ни рекомендаций (§7.5). */
export function protocolComplete(f: Finding): boolean {
  const p = f.protocol;
  return p.observed.trim() !== '' && p.where.length > 0 && p.evidence.length > 0;
}

const ORDER: FindingStatus[] = ['open', 'analyzed', 'planned', 'solved'];

/**
 * Переход статуса. «разобрано» — нужен полный протокол; «в плане» — план с
 * владельцем, контролем и сроком; «решено» — дельта снимков: разные коммиты и
 * НЕпустой смысловой диф (повторная диагностика тем же методом = новый снимок).
 */
/**
 * Трогает ли смысловой диф МЕСТО находки (ревью Ф11, HIGH): узлы из `where`
 * добавлены/удалены/изменены, рёбра из/в них, значения и вычисленные цифры на
 * них. Правка самой находки (пространство registry) — не изменение модели.
 */
export function diffTouches(d: SemanticDiff, where: readonly string[]): boolean {
  const w = new Set(where);
  const atTarget = (t: string): boolean => {
    if (w.has(t)) return true;
    const e = t.includes('>') ? parseEdgeTargetId(t) : null;
    return e !== null && (w.has(e.from) || w.has(e.to));
  };
  if ([...d.nodes.added, ...d.nodes.removed, ...d.nodes.changed.map((c) => c.id)].some((id) => w.has(id))) return true;
  if (d.edges.changed.some((c) => c.field === 'from' ? w.has(String(c.from)) || w.has(String(c.to)) : false)) return true;
  if (d.values.some((c) => !c.id.startsWith('registry|') && atTarget(c.id.slice(c.id.indexOf('|') + 1)))) return true;
  if (d.figures.some((c) => atTarget(c.id.slice(c.id.indexOf('@') + 1)))) return true;
  return false;
}

export function setFindingStatus(
  f: Finding,
  to: FindingStatus,
  ctx: { plan?: Finding['plan']; before?: string; after?: string; diff?: SemanticDiff } = {},
): Finding {
  // ревью (MED): назад — только «переоткрыть» (в open), и тогда план и решение снимаются
  if (to === 'open' && f.status !== 'open') {
    const { plan: _p, resolution: _r, ...rest } = f;
    return { ...rest, status: 'open' };
  }
  if (ORDER.indexOf(to) !== ORDER.indexOf(f.status) + 1) {
    throw new Error(`находка «${f.id}»: «${f.status}» → «${to}» — только следующий шаг (или переоткрыть)`);
  }
  if (to === 'analyzed' && !protocolComplete(f)) {
    throw new Error(`находка «${f.id}»: протокол не заполнен (что видим, где, чем подтверждено)`);
  }
  if (to === 'planned') {
    const p = ctx.plan ?? f.plan;
    if (!protocolComplete(f)) throw new Error(`находка «${f.id}»: план — только после протокола`);
    if (p === undefined || [p.owner, p.control, p.due].some((x) => x.trim() === '')) {
      throw new Error(`находка «${f.id}»: план — владелец, контроль и срок`);
    }
    return { ...f, status: to, plan: p };
  }
  if (to === 'solved') {
    const before = ctx.before?.trim() ?? '';
    const after = ctx.after?.trim() ?? '';
    if (before === '' || after === '' || before === after) {
      throw new Error(`находка «${f.id}»: «решено» — только при дельте снимков (два разных коммита «было» и «стало»)`);
    }
    // ревью (HIGH): диф считает не вызывающий строкой, а смысловой диф версий — и он обязан тронуть место находки
    if (ctx.diff === undefined || ctx.diff.empty) {
      throw new Error(`находка «${f.id}»: снимки «было» и «стало» не различаются — повторная диагностика ничего не показала`);
    }
    if (!diffTouches(ctx.diff, f.protocol.where)) {
      throw new Error(`находка «${f.id}»: между снимками не менялось место находки (${f.protocol.where.join(', ')}) — это не решение`);
    }
    return { ...f, status: to, resolution: { before, after, diffSummary: diffSummary(ctx.diff) } };
  }
  return { ...f, status: to };
}

const triMean = (r: Range3): number => (r.best + r.typical + r.worst) / 3;

/**
 * Средние годовые потери (решение владельца 01.10): FAIR — произведение средних независимых множителей (точно, без
 * выборки); прочие — 12 × среднее треугольника «в месяц». P50 у редкого дорогого риска мал — по нему не ранжируем.
 */
export function meanAnnualLoss(f: Finding): number {
  return f.fair !== undefined ? triMean(f.fair.tef) * triMean(f.fair.vuln) * triMean(f.fair.lm) : 12 * triMean(f.lossPerMonth);
}

/** Приоритет: средние годовые потери ÷ стоимость решения; без стоимости — нет приоритета. */
export function priorityOf(f: Finding): number | null {
  return f.fixCost !== undefined && f.fixCost > 0 ? meanAnnualLoss(f) / f.fixCost : null;
}

/**
 * Сумма по реестру в месяц — ОДИН прогон Монте-Карло: P50/P90 СУММЫ, худшие не складываются. FAIR-находка в
 * каждом розыгрыше — tef · vuln · lm ÷ 12 из исходной оценки (не треугольник по её квантилям: тот резал хвост).
 */
export function registryTotal(fs: readonly Finding[], opts: { n?: number; seed?: number } = {}) {
  // ревью (MED): решённые в сумму открытых потерь не входят
  const open = fs.filter((f) => f.status !== 'solved');
  // §6: розыгрыш = месяц из года — FAIR-находка разыгрывает год с числом событий (÷ 12), прочие — треугольник
  const n = opts.n ?? 5000;
  // §7: у каждой находки свой поток (seed из id) — порядок находок не меняет сумму
  const seedOf = (id: string): number => { let h = (opts.seed ?? 1) >>> 0; for (const ch of id) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0; return h; };
  const streams = open.map((f) => mulberry32(seedOf(f.id)));
  const ys: Array<number | null> = [];
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const [j, f] of open.entries()) {
      const rnd = streams[j]!;
      const y = f.fair === undefined ? sampleRange3(f.lossPerMonth, rnd) : fairYear(f.fair, rnd).loss / 12;
      if (typeof y !== 'number' || !Number.isFinite(y)) { s = NaN; break; }
      s += y;
    }
    ys.push(Number.isFinite(s) ? s : null);
  }
  const res = summarizeMonteCarlo(ys);
  const hi = (r: Range3): number => Math.max(r.best, r.worst);
  let sumTypical = 0;
  let sumWorst = 0;
  for (const f of open) {
    if (f.fair === undefined) { sumTypical += f.lossPerMonth.typical; sumWorst += Math.max(f.lossPerMonth.best, f.lossPerMonth.worst); }
    else { sumTypical += (f.fair.tef.typical * f.fair.vuln.typical * f.fair.lm.typical) / 12; sumWorst += (hi(f.fair.tef) * hi(f.fair.vuln) * hi(f.fair.lm)) / 12; }
  }
  // ревью: находка кибер-слоя, ушедшая в реестр до исходной оценки, считается по треугольнику квантилей (хвост срезан)
  const staleFair = open.filter((f) => f.fair === undefined && f.protocol.causeLayer === 'cyber').map((f) => f.id);
  return { ...res, sumTypical, sumWorst, staleFair };
}

/* ───────────── FAIR ───────────── */

export interface FairInput {
  /** частота события угрозы в год (три точки) */
  tef: Range3;
  /** уязвимость: доля событий, ставших потерей, 0..1 (три точки) */
  vuln: Range3;
  /** величина потерь на событие, деньги (три точки) */
  lm: Range3;
}

/** Розыгрышей FAIR и seed — фиксированы: одни и те же оценки дают одни и те же деньги в реестре. */
export const FAIR_RUNS = 20_000;
export const FAIR_SEED = 1;

/**
 * Кэш Монте-Карло FAIR по оценке (решение владельца 01.10: пересчёт — не на каждое нажатие). Ключ — три множителя
 * по три точки; при переполнении кэш сбрасывается целиком (оценок в модели — единицы).
 */
const FAIR_CACHE = new Map<string, ReturnType<typeof fairMonteCarlo>>();
export const FAIR_CACHE_MAX = 256;
let fairMisses = 0;
/** для замков: сколько оценок в кэше и сколько раз Монте-Карло реально считался */
export const fairCacheStats = (): { size: number; misses: number } => ({ size: FAIR_CACHE.size, misses: fairMisses });
function fairMc(f: FairInput): ReturnType<typeof fairMonteCarlo> {
  const key = JSON.stringify([f.tef.best, f.tef.typical, f.tef.worst, f.vuln.best, f.vuln.typical, f.vuln.worst, f.lm.best, f.lm.typical, f.lm.worst]);
  const hit = FAIR_CACHE.get(key);
  if (hit !== undefined) return hit;
  fairMisses++;
  const mc = fairMonteCarlo(f, { n: FAIR_RUNS, seed: FAIR_SEED });
  if (FAIR_CACHE.size >= FAIR_CACHE_MAX) FAIR_CACHE.clear();
  FAIR_CACHE.set(key, mc);
  return mc;
}

/** Годовые потери по FAIR для карточки (решение владельца 01.10, §6). */
export interface FairSummary {
  p50: number;
  p90: number;
  /** средние годовые потери (точно: E[TEF]·E[Vuln]·E[LM]) */
  mean: number;
  /** шанс хотя бы одного события за год */
  pAny: number;
  /** потери за год, если событие случилось: P50/P90 */
  ifAny: { p50: number; p90: number } | null;
  /** редкий риск: шанс события за год ниже 50 % (⇔ P50 = 0; при точной частоте — ниже ln 2) — карточка по шансу */
  rare: boolean;
}

/** Годовые потери пути/находки по FAIR (Монте-Карло с числом событий). */
export function fairAnnual(f: FairInput): FairSummary {
  const mc = fairMc(f);
  const lef = triMean(f.tef) * triMean(f.vuln);
  return { p50: mc.p50, p90: mc.p90, mean: lef * triMean(f.lm), pAny: mc.pAny, ifAny: mc.ifAny, rare: mc.pAny < 0.5 || mc.p50 === 0 };
}

/** Строка карточки: редкий риск — шанс, ущерб если случится, среднее; частый — P50/P90 и среднее. */
export function fairCardText(s: FairSummary): string {
  const m = (x: number): string => String(Math.round(x));
  const avg = `в среднем ≈ ${m(s.mean)} в год`;
  if (s.rare) {
    // округление вниз: «редкий» не показывает «≈ 50 %»
    const pct = s.pAny < 0.001 ? '< 0.1 %' : `≈ ${Math.floor(s.pAny * 1000) / 10} %`;
    const ifs = s.ifAny === null ? 'если случится: нет оценки' : `если случится — потери за такой год: P50 ≈ ${m(s.ifAny.p50)}, P90 ≈ ${m(s.ifAny.p90)}`;
    return `редкий риск: шанс события за год ${pct}; ${ifs}; ${avg}`;
  }
  return `потери по FAIR в год: P50 ≈ ${m(s.p50)}, P90 ≈ ${m(s.p90)}; ${avg}`;
}

/**
 * Решение владельца 01.10: деньги в карточке — не крайние границы (произведение всех лучших / всех худших точек
 * даёт невероятные хвосты), а квантили годовых потерь Монте-Карло FAIR ÷ 12: лучший — P10, типичный — P50,
 * худший — P90. Это ПОКАЗ: сумма реестра и приоритет считаются из исходной оценки (`Finding.fair`).
 */
export function fairMonthly(f: FairInput): Range3 {
  const mc = fairMc(f);
  return { best: mc.p10 / 12, typical: mc.p50 / 12, worst: mc.p90 / 12 };
}

/** Оценка FAIR: три множителя по три точки, не меньше 0, уязвимость — доля 0..1; иначе — громко. */
export function checkFair(x: FairInput): void {
  for (const k of ['tef', 'vuln', 'lm'] as const) {
    const r = (x as unknown as Record<string, unknown>)?.[k] as Range3 | undefined;
    if (r === undefined || r === null || typeof r !== 'object') throw new Error(`FAIR: ${k} — нужна оценка тремя точками`);
    const e = checkRange3(r);
    if (e !== null) throw new Error(`FAIR: ${k}: ${e.message}`);
    // ревью (MED): частота и потери не бывают отрицательными
    if (Math.min(r.best, r.worst, r.typical) < 0) throw new Error(`FAIR: ${k} — не меньше 0`);
  }
  if (Math.max(x.vuln.best, x.vuln.worst, x.vuln.typical) > 1) throw new Error('FAIR: уязвимость — доля 0..1');
}

/** Точечная оценка FAIR по типичным значениям: ALE = TEF × Vuln × LM (ручная сверка). */
export function fairPoint(x: FairInput): { lef: number; ale: number } {
  const lef = x.tef.typical * x.vuln.typical;
  return { lef, ale: lef * x.lm.typical };
}

/**
 * Монте-Карло FAIR: годовые потери по выборкам; кривая превышения потерь —
 * P(потери > x) по квантилям. Уязвимость вне [0; 1] — громко.
 */
/** Пороги приближений (rationale-fair-registry.md §6): Пуассон счётом — до λ = 30; сумма ущербов поштучно — до 1000 событий. */
export const POISSON_EXACT_MAX = 30;
export const SUM_EXACT_MAX = 1000;
const normal01 = (rnd: () => number): number => Math.sqrt(-2 * Math.log(Math.max(rnd(), 1e-12))) * Math.cos(2 * Math.PI * rnd());
/** дисперсия треугольного распределения (a, мода c, b) */
const triVar = (r: Range3): number => {
  const a = Math.min(r.best, r.worst), b = Math.max(r.best, r.worst), c = r.typical;
  return (a * a + b * b + c * c - a * b - a * c - b * c) / 18;
};
/** Число событий за год ~ Пуассон(λ): счёт до e^−λ (Кнут); при λ > POISSON_EXACT_MAX — нормальное приближение. */
export function poisson(lambda: number, rnd: () => number): number {
  if (!(lambda > 0)) return 0;
  if (lambda > POISSON_EXACT_MAX) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * normal01(rnd)));
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do { k++; p *= rnd(); } while (p > L);
  return k - 1;
}

/** Число событий за год БЕЗ нуля (усечённый Пуассон, ≥ 1): обращение функции распределения выше P(0). */
export function poissonAtLeastOne(lambda: number, rnd: () => number): number {
  if (!(lambda > 0)) return 1;
  if (lambda > POISSON_EXACT_MAX) return Math.max(1, Math.round(lambda + Math.sqrt(lambda) * normal01(rnd)));
  const p0 = Math.exp(-lambda);
  const u = p0 + rnd() * (1 - p0);
  let k = 0;
  let p = p0;
  let cdf = p0;
  while (u > cdf && k < 10_000) { k++; p *= lambda / k; cdf += p; }
  return Math.max(1, k);
}

/** Годовые потери при заданном числе событий: сумма ущербов по каждому (при большом числе — нормальное приближение). */
function lossOf(x: FairInput, events: number, rnd: () => number): number {
  if (events > SUM_EXACT_MAX) return Math.max(0, events * triMean(x.lm) + Math.sqrt(events * triVar(x.lm)) * normal01(rnd));
  let loss = 0;
  for (let i = 0; i < events; i++) {
    const l = sampleRange3(x.lm, rnd);
    if (typeof l !== 'number') return NaN;
    loss += l;
  }
  return loss;
}

/**
 * Решение владельца 01.10 (rationale-fair-registry.md §6): розыгрыш = год. Частота событий потерь λ = TEF · Vuln,
 * число событий N ~ Пуассон(λ), ущерб — по КАЖДОМУ событию (треугольник LM), годовые потери — их сумма.
 */
export function fairYear(x: FairInput, rnd: () => number): { events: number; loss: number; lambda: number } {
  const t = sampleRange3(x.tef, rnd);
  const v = sampleRange3(x.vuln, rnd);
  if (typeof t !== 'number' || typeof v !== 'number') return { events: 0, loss: NaN, lambda: NaN };
  const events = poisson(t * v, rnd);
  return { events, loss: lossOf(x, events, rnd), lambda: t * v };
}

export function fairMonteCarlo(x: FairInput, opts: { n?: number; seed?: number } = {}): {
  mean: number; p10: number; p50: number; p90: number; exceedance: Array<{ loss: number; prob: number }>;
  /** шанс хотя бы одного события за год — точно: среднее 1 − e^−λ по розыгрышам λ (§7) */
  pAny: number;
  /** потери за год, в котором было хотя бы одно событие (усечённый Пуассон, §7): P50/P90 */
  ifAny: { p50: number; p90: number } | null;
} {
  checkFair(x);
  if (opts.n !== undefined && !(Number.isInteger(opts.n) && opts.n >= 1)) throw new Error('FAIR: число розыгрышей — целое ≥ 1');
  const n = opts.n ?? 5000;
  const rnd = mulberry32(opts.seed ?? 1);
  const out: number[] = [];
  const lams: number[] = [];
  const cum: number[] = [];
  let pAnySum = 0;
  for (let i = 0; i < n; i++) {
    const y = fairYear(x, rnd);
    if (!Number.isFinite(y.loss)) continue;
    out.push(y.loss);
    const w = 1 - Math.exp(-y.lambda);
    pAnySum += w;
    lams.push(y.lambda);
    cum.push(pAnySum);
  }
  // «если случится» (§8): частота из УСЛОВНОГО распределения при N ≥ 1 — перевыбор розыгрышей λ с весом 1 − e^−λ,
  // затем число событий без нуля; устойчиво и для почти невозможного риска (без отбраковки)
  const hit: number[] = [];
  if (pAnySum > 0) {
    for (let i = 0; i < n; i++) {
      const u = rnd() * pAnySum;
      let lo = 0;
      let hi = cum.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid]! < u) lo = mid + 1; else hi = mid; }
      const loss = lossOf(x, poissonAtLeastOne(lams[lo]!, rnd), rnd);
      if (Number.isFinite(loss)) hit.push(loss);
    }
  }
  out.sort((a, b) => a - b);
  hit.sort((a, b) => a - b);
  const mean = out.reduce((a, b) => a + b, 0) / out.length;
  const exceedance = [0.5, 0.25, 0.1, 0.05, 0.01].map((p) => ({ loss: quantileSorted(out, 1 - p), prob: p }));
  return {
    mean, p10: quantileSorted(out, 0.1), p50: quantileSorted(out, 0.5), p90: quantileSorted(out, 0.9), exceedance,
    pAny: pAnySum / out.length,
    ifAny: hit.length === 0 ? null : { p50: quantileSorted(hit, 0.5), p90: quantileSorted(hit, 0.9) },
  };
}

/* ───────────── межслойное правило ───────────── */

/**
 * Вариант решения проходит, только если потери+риски падают И ни один слой не
 * ушёл в красное там, где красного не было (перенос проблемы — не решение).
 */
export function variantPasses(
  base: { loss: number; zones: Record<string, Record<string, Zone>> },
  variant: { loss: number; zones: Record<string, Record<string, Zone>> },
): { passes: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!(variant.loss < base.loss)) reasons.push(`потери и риски не падают (${base.loss} → ${variant.loss})`);
  for (const [layer, zs] of Object.entries(variant.zones)) {
    for (const [node, z] of Object.entries(zs)) {
      if (z === 'red' && base.zones[layer]?.[node] !== 'red') reasons.push(`слой «${layer}»: «${node}» ушёл в красное`);
    }
  }
  return { passes: reasons.length === 0, reasons };
}

/* ───────────── хранение ───────────── */

const KINDS: FindingKind[] = ['loss', 'risk'];
const CHANNELS: Channel[] = ['time', 'money', 'risk', 'people'];

export function findingsFromValues(values: LayerValues, systemId: string): Finding[] {
  const r = findingsFromValuesReport(values, systemId);
  if (r.rejected.length > 0) throw new Error(r.rejected[0]!.reason);
  return r.findings;
}

/**
 * «Всё или ничего» → локально (01.10): битая или ставшая невалидной находка — в `rejected` (id и причина), остальные
 * читаются. Отправка в реестр такую находку не перезаписывает (статус и план не теряются) и называет её.
 */
export function findingsFromValuesReport(values: LayerValues, systemId: string): { findings: Finding[]; rejected: Array<{ id: string; reason: string }>; recomputed: Array<{ id: string; reason: string }> } {
  const f = values[layerKey(systemId, 'registry', '@system')] ?? {};
  const out: Finding[] = [];
  const rejected: Array<{ id: string; reason: string }> = [];
  /** владелец 01.10: деньги карточки разошлись с оценкой FAIR — пересчёт по оценке, но громко (не тихо) */
  const recomputed: Array<{ id: string; reason: string }> = [];
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith('finding:')) continue;
    try {
    if (typeof v !== 'string') throw new Error(`${k}: ожидался JSON-текст`);
    let x: Finding;
    try { x = JSON.parse(v) as Finding; } catch { throw new Error(`${k}: битый JSON`); }
    if (x.id !== k.slice('finding:'.length)) throw new Error(`${k}: id внутри «${x.id}» не совпадает с ключом`);
    // финальное ревью: исходная оценка первична — при чтении карточка пересчитывается из неё (смена числа
    // розыгрышей или ГСЧ не делает реестр нечитаемым); сверка «показ = оценка» — только при записи
    if (x.fair !== undefined) {
      try { checkFair(x.fair); } catch (e) { throw new Error(`находка «${x.id}»: ${(e as Error).message}`); }
      const m = fairMonthly(x.fair);
      const was = x.lossPerMonth as Range3 | undefined;
      const fmt = (r: Range3 | undefined): string => (r === undefined || r === null || typeof r !== 'object' ? '—' : `${r.best} / ${r.typical} / ${r.worst}`);
      const recomp = was === undefined || was === null || typeof was !== 'object' || m.best !== was.best || m.typical !== was.typical || m.worst !== was.worst
        ? { id: x.id, reason: `деньги в карточке (${fmt(was)}) разошлись с оценкой FAIR — показано по оценке (${fmt(m)})` }
        : null;
      x = { ...x, lossPerMonth: m };
      checkFinding(x);
      out.push(x);
      if (recomp !== null) recomputed.push(recomp);
      continue;
    }
    checkFinding(x);
    out.push(x);
    } catch (e) {
      rejected.push({ id: k.slice('finding:'.length), reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { findings: out.sort((a, b) => (a.id < b.id ? -1 : 1)), rejected, recomputed: recomputed.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

function checkFinding(x: Finding): void {
  if (!/^[A-Za-z0-9_.-]+$/.test(x.id)) throw new Error(`находка: id «${x.id}» — латиница, цифры, _ . -`);
  if (!KINDS.includes(x.kind)) throw new Error(`находка «${x.id}»: вид — loss | risk`);
  if (!CHANNELS.includes(x.channel)) throw new Error(`находка «${x.id}»: канал — time | money | risk | people`);
  if (!ORDER.includes(x.status)) throw new Error(`находка «${x.id}»: статус неизвестен`);
  const e = checkRange3(x.lossPerMonth);
  if (e !== null) throw new Error(`находка «${x.id}»: оценка: ${e.message}`);
  // ревью (HIGH): хранилище/импорт не обходят правила статусов
  const i = ORDER.indexOf(x.status);
  if (i >= 1 && !protocolComplete(x)) throw new Error(`находка «${x.id}»: «${x.status}» без полного протокола`);
  if (i >= 2 && (x.plan === undefined || [x.plan.owner, x.plan.control, x.plan.due].some((v) => typeof v !== 'string' || v.trim() === ''))) {
    throw new Error(`находка «${x.id}»: «${x.status}» без плана (владелец, контроль, срок)`);
  }
  if (x.status === 'solved') {
    const r = x.resolution;
    if (r === undefined || r.before.trim() === '' || r.after.trim() === '' || r.before.trim() === r.after.trim() || r.diffSummary.trim() === '' || r.diffSummary === 'без изменений модели') {
      throw new Error(`находка «${x.id}»: «решено» без дельты снимков`);
    }
  }
  if (Math.min(x.lossPerMonth.best, x.lossPerMonth.typical, x.lossPerMonth.worst) < 0) throw new Error(`находка «${x.id}»: оценка потерь — не меньше 0`);
  if (x.fixCost !== undefined && !(Number.isFinite(x.fixCost) && x.fixCost >= 0)) throw new Error(`находка «${x.id}»: стоимость решения — не меньше 0`);
  if (x.fair !== undefined) {
    try { checkFair(x.fair); } catch (e) { throw new Error(`находка «${x.id}»: ${(e as Error).message}`); }
    // ревью: показ (квантили) и исходная оценка не расходятся — иначе карточка показывает одни деньги, а сумма — другие
    const m = fairMonthly(x.fair);
    if (m.best !== x.lossPerMonth.best || m.typical !== x.lossPerMonth.typical || m.worst !== x.lossPerMonth.worst) {
      throw new Error(`находка «${x.id}»: деньги в карточке разошлись с оценкой FAIR — пересчитайте (отправьте в реестр заново)`);
    }
  }
}

export function putFinding(values: LayerValues, systemId: string, x: Finding | { id: string; delete: true }): LayerValues {
  const key = layerKey(systemId, 'registry', '@system');
  const fields = { ...(values[key] ?? {}) };
  const f = `finding:${x.id}`;
  if ('delete' in x) delete fields[f];
  else {
    checkFinding(x);
    // владелец 01.10: секретов в реестре не храним (модели уходят в git); id (собирает система) — только точные шаблоны
    const hit = findSecret(x, ID_PATHS);
    if (hit !== null) throw new Error(`реестр: находка «${redactSecrets(x.id)}» — ${hit.path === '' ? 'ключ поля' : `поле «${hit.path}»`}: ${hit.what}. Секреты не храним: только сведения о них. Не сохранено.`);
    fields[f] = JSON.stringify(x);
  }
  const next = { ...values };
  if (Object.keys(fields).length === 0) delete next[key];
  else next[key] = fields;
  return next;
}
