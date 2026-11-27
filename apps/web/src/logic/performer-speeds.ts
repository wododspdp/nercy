/**
 * U2-П2 (Б-505) — СКОРОСТЬ ПО ИСПОЛНИТЕЛЮ из журнала: у людей одного шага разная скорость — модель должна её знать,
 * но только когда журнал её ПОКАЗЫВАЕТ, а не шум.
 *
 * Числа — кодом:
 *  - время работы — «конец − начало» (как у подбора формы, `step-fits.ts`), единица — часы;
 *  - исполнитель — колонка журнала (`LogRecord.resource`), имя сведено как в `staff-from-log.ts` (регистр, пробелы);
 *  - «различимы ли вообще» — Краскел–Уоллис по людям с ≥ `HET_MIN_GROUP` наблюдениями и практическая разница
 *    медиан (`splitTest`, те же пороги, что у проверки неоднородности Б-52: p < 0,01 И ≥ ×1,25). Не различимы —
 *    вердикт `indistinct`: скорость по людям в модель НЕ переносится, общая форма шага (отказ с причиной);
 *  - скорость человека = среднее шага (по всем вошедшим) ÷ его среднее: 2 — вдвое быстрее (то же, что `skills`);
 *  - интервал — стратифицированный бутстрэп (люди пересэмплируются порознь, база — из тех же пересэмплов), 95 %
 *    перцентильный; поток ГСЧ — от имени шага (`hashSeed`), прогон воспроизводим до бита;
 *  - человек, который держит в руках > 1,05 дела в среднем (`staffFromLog`), — отказ по нему: его «конец − начало»
 *    не время работы (внимание делится), в проверку и в базу он не входит.
 * Это НЕ рейтинг сотрудников: скорость смешана с составом заявок, который каждому достаётся (сказано в выводе).
 *
 * U3-П13 (Б-722) — ПОПРАВКА НА СОСТАВ ЗАЯВОК (тип × человек). Если у работ шага есть тип заявки (`cls`, ≥ 2 разных),
 * блок `mix`: время = тяжесть типа × медленность человека (мультипликативная модель, подгонка по ячейкам — `mixFit`),
 * скорость с поправкой = 1 ÷ медленность (средняя по работам — 1, как у сырой), «тяжесть» состава человека = средняя
 * тяжесть его типов ÷ среднее шага (> 1 — ему достаются тяжёлые). Различимость — тот же Краскел–Уоллис и те же
 * пороги на временах, делённых на тяжесть типа; интервал — бутстрэп своим потоком ГСЧ (сырые числа выше — бит-в-бит
 * прежние). «Медленный» на тяжёлых заявках с поправкой может оказаться обычным — это и проверяется. Тип, который
 * делает по сути один человек (≥ 95 % или прочим < 10 работ), не отделяет тип от человека: при доле таких работ > `MIX_CONFOUND_MAX` — отказ поправки.
 */
import { hashSeed, mulberry32 } from '@ops/core';
import type { LogRecord } from './import-log.js';
import { splitTest, HET_MIN_GROUP, HET_ALPHA, HET_EFFECT, fmtP } from './heterogeneity.js';
import { staffFromLog, MULTITASK_MIX_THRESHOLD } from './staff-from-log.js';

/** повторов бутстрэпа (потолок; на больших журналах меньше — см. `bootReps`) */
export const PERF_BOOT = 1000;
const BOOT_BUDGET = 2e7;
const bootReps = (n: number): number => Math.max(200, Math.min(PERF_BOOT, Math.floor(BOOT_BUDGET / Math.max(1, n))));

export interface PerformerSpeed {
  /** имя в журнале (самое частое написание) */
  id: string;
  n: number;
  /** среднее и cv времени работы, ч */
  mean: number;
  cv: number;
  /** скорость = среднее шага ÷ среднее человека; 95 % ДИ — бутстрэп */
  speed: number;
  lo: number;
  hi: number;
  /** 95 % ДИ своего cv (бутстрэп) */
  cvLo: number;
  cvHi: number;
  /** доля работ шага за этим человеком (среди вошедших) */
  share: number;
}

export interface StepPerformers {
  step: string;
  /** `distinct` — люди различимы, скорости можно переносить; `indistinct` — общая форма; `refused` — проверить нельзя */
  verdict: 'distinct' | 'indistinct' | 'refused';
  why: string;
  /** Краскел–Уоллис и отношение крайних медиан (есть при проверке) */
  p?: number;
  effect?: number;
  /** база: работ и среднее шага по вошедшим людям, ч */
  base?: { n: number; mean: number };
  people?: PerformerSpeed[];
  /** люди с < HET_MIN_GROUP наблюдениями — не вошли */
  small?: string[];
  /** люди с многозадачностью — не вошли, почему */
  multitask?: Array<{ id: string; meanConcurrent: number }>;
  /** работ без исполнителя (не вошли) */
  unlabeled?: number;
  /** повторов бутстрэпа */
  boot?: number;
  /** U3-П13 (Б-722): поправка на состав заявок — только если у работ шага ≥ 2 типа */
  mix?: PerformerMix;
}

/** U3-П13 (Б-722): доля работ шага в типах, которые делает один человек, выше которой тип от человека не отделить */
export const MIX_CONFOUND_MAX = 0.5;

export interface PerformerMix {
  /** `distinct` — с поправкой на тип различимы; `indistinct` — разница объясняется составом заявок; `refused` — поправить нельзя */
  verdict: 'distinct' | 'indistinct' | 'refused';
  why: string;
  p?: number;
  effect?: number;
  /** типы заявок шага: работ, среднее, ч; людей, которые этот тип делали */
  classes: Array<{ cls: string; n: number; mean: number; people: number }>;
  /** доля работ в типах, которые делает один человек (тип и человек не отделимы) */
  confounded: number;
  /** скорость с поправкой на тип (95 % ДИ — бутстрэп) и тяжесть состава (среднее его типов ÷ среднее шага) */
  people?: Array<{ id: string; speed: number; lo: number; hi: number; load: number }>;
}

/** Ключ человека — как в `staffFromLog`: регистр и пробелы не делают двух сотрудников. */
export const personKey = (raw: string): string => raw.trim().toLowerCase().replace(/\s+/g, ' ');

const q = (sorted: readonly number[], p: number): number => {
  const h = (sorted.length - 1) * p;
  const a = Math.floor(h);
  const b = Math.ceil(h);
  return sorted[a]! + (sorted[b]! - sorted[a]!) * (h - a);
};

/** Есть ли в журнале колонка исполнителя хоть у одной записи. */
export const hasPerformers = (records: readonly LogRecord[]): boolean => records.some((r) => r.resource !== undefined && r.resource.trim() !== '');

/**
 * Скорости по исполнителям для каждого шага журнала (шаги — по имени). Пустой список — в журнале нет исполнителя
 * (вызывающий тогда не пишет блок вовсе: выход без колонки исполнителя прежний до бита).
 */
export function performerSpeeds(records: readonly LogRecord[], unitSec: number): StepPerformers[] {
  if (!hasPerformers(records)) return [];
  // многозадачность — по всему журналу (человек делит внимание между шагами тоже)
  const multi = new Map<string, number>();
  for (const m of staffFromLog(records).members) {
    if (Number.isFinite(m.meanConcurrentBusy) && m.meanConcurrentBusy > MULTITASK_MIX_THRESHOLD) multi.set(personKey(m.id), m.meanConcurrentBusy);
  }
  const bySteps = new Map<string, LogRecord[]>();
  for (const r of records) (bySteps.get(r.node) ?? bySteps.set(r.node, []).get(r.node)!).push(r);
  const steps = [...bySteps.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return steps.map((step) => stepPerformers(step, bySteps.get(step)!, unitSec, multi));
}

function stepPerformers(step: string, rs: readonly LogRecord[], unitSec: number, multi: ReadonlyMap<string, number>): StepPerformers {
  const groups = new Map<string, number[]>();
  const clsOf = new Map<string, string[]>(); // U3-П13 (Б-722): тип каждой работы, параллельно groups
  const names = new Map<string, Map<string, number>>();
  let unlabeled = 0;
  for (const r of rs) {
    if (r.start === undefined || r.end === undefined) continue;
    const x = (r.end - r.start) / unitSec;
    if (!Number.isFinite(x) || x < 0) continue;
    if (r.resource === undefined || r.resource.trim() === '') { unlabeled++; continue; }
    const k = personKey(r.resource);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(x);
    (clsOf.get(k) ?? clsOf.set(k, []).get(k)!).push(r.cls === undefined ? '' : r.cls.trim());
    const v = names.get(k) ?? names.set(k, new Map()).get(k)!;
    v.set(r.resource, (v.get(r.resource) ?? 0) + 1);
  }
  const display = (k: string): string => {
    let best = k; let bn = -1;
    for (const [raw, n] of names.get(k) ?? []) if (n > bn) { best = raw; bn = n; }
    return best;
  };
  const extra = { ...(unlabeled > 0 ? { unlabeled } : {}) };
  if (groups.size === 0) return { step, verdict: 'refused', why: 'у работ шага нет исполнителя (или нет «начала — конца»)', ...extra };
  const multitask = [...groups.keys()].filter((k) => multi.has(k)).sort().map((k) => ({ id: display(k), meanConcurrent: multi.get(k)! }));
  const mt = multitask.length > 0 ? { multitask } : {};
  const keys = [...groups.keys()].filter((k) => !multi.has(k)).sort();
  const small = keys.filter((k) => groups.get(k)!.length < HET_MIN_GROUP).map(display);
  const big = keys.filter((k) => groups.get(k)!.length >= HET_MIN_GROUP);
  const sm = small.length > 0 ? { small } : {};
  if (big.length < 2) {
    const why = big.length === 0
      ? `ни у одного исполнителя (без многозадачных) нет ${HET_MIN_GROUP} работ с «началом — концом» — сравнивать не по чему`
      : `исполнитель с ${HET_MIN_GROUP}+ работами один («${display(big[0]!)}») — сравнивать не с кем`;
    return { step, verdict: 'refused', why: `${why}; общая форма шага`, ...sm, ...mt, ...extra };
  }
  const t = splitTest('исполнитель', big.flatMap((k) => groups.get(k)!.map((x) => ({ x, g: k }))));
  const xs = big.map((k) => groups.get(k)!);
  const N = xs.reduce((a, g) => a + g.length, 0);
  const sum = (g: readonly number[]): number => g.reduce((a, b) => a + b, 0);
  const means = xs.map((g) => sum(g) / g.length);
  const base = xs.reduce((a, g) => a + sum(g), 0) / N;
  const cvOf = (g: readonly number[], m: number): number => {
    if (g.length < 2 || !(m > 0)) return 0;
    let s2 = 0;
    for (const x of g) s2 += (x - m) ** 2;
    return Math.sqrt(s2 / (g.length - 1)) / m;
  };
  if (!(base > 0) || means.some((m) => !(m > 0))) {
    return { step, verdict: 'refused', why: 'среднее время работы у кого-то из людей 0 — скорость (среднее шага ÷ среднее человека) не определена', ...sm, ...mt, ...extra };
  }
  // бутстрэп: люди порознь, база — из тех же пересэмплов
  const B = bootReps(N);
  const rng = mulberry32(hashSeed(20261126, step, 'performer-boot'));
  const sp: number[][] = xs.map(() => []);
  const cvs: number[][] = xs.map(() => []);
  for (let b = 0; b < B; b++) {
    let tot = 0;
    const ms: number[] = [];
    xs.forEach((g, i) => {
      let s = 0; let s2 = 0;
      for (let j = 0; j < g.length; j++) { const x = g[Math.floor(rng() * g.length)]!; s += x; s2 += x * x; }
      const m = s / g.length;
      ms.push(m);
      tot += s;
      const v = g.length > 1 ? Math.max(0, (s2 - g.length * m * m) / (g.length - 1)) : 0;
      cvs[i]!.push(m > 0 ? Math.sqrt(v) / m : 0);
    });
    const bm = tot / N;
    ms.forEach((m, i) => sp[i]!.push(m > 0 ? bm / m : Number.POSITIVE_INFINITY));
  }
  const people: PerformerSpeed[] = big.map((k, i) => {
    const s = [...sp[i]!].sort((a, b) => a - b);
    const c = [...cvs[i]!].sort((a, b) => a - b);
    return {
      id: display(k), n: xs[i]!.length, mean: means[i]!, cv: cvOf(xs[i]!, means[i]!),
      speed: base / means[i]!, lo: q(s, 0.025), hi: q(s, 0.975), cvLo: q(c, 0.025), cvHi: q(c, 0.975),
      share: xs[i]!.length / N,
    };
  });
  const mixB = mixOf(step, big.map(display), xs, big.map((k) => clsOf.get(k)!), base, B); // U3-П13 (Б-722)
  const common = { p: t.p!, effect: t.effect!, base: { n: N, mean: base }, people, boot: B, ...sm, ...mt, ...extra, ...(mixB !== undefined ? { mix: mixB } : {}) };
  if (t.heterogeneous !== true) {
    return {
      step, verdict: 'indistinct',
      why: `исполнители неразличимы: Краскел–Уоллис p = ${fmtP(t.p!)}, медианы различаются в ${t.effect!.toFixed(2)} раза `
        + `(различимы — при p < ${HET_ALPHA} И ≥ ×${HET_EFFECT}) — скорость по людям не переносится, общая форма шага`,
      ...common,
    };
  }
  return {
    step, verdict: 'distinct',
    why: `исполнители различимы: Краскел–Уоллис p = ${fmtP(t.p!)}, медианы различаются в ${t.effect!.toFixed(2)} раза`,
    ...common,
  };
}

/**
 * U3-П13 (Б-722): мультипликативная модель «время = тяжесть типа × медленность человека» (E[x] = m_c · θ_p) по суммам
 * ячеек человек × тип — поочерёдное уточнение (как пропорциональная подгонка): θ_p = Σ_c S_pc / Σ_c n_pc·m_c,
 * m_c = Σ_p S_pc / Σ_p n_pc·θ_p; масштаб — средняя медленность по работам = 1. Это оценка максимального
 * правдоподобия для экспоненты/гаммы с общей формой; простое «время ÷ среднее типа» смещено, когда тяжёлые
 * достаются быстрым (среднее типа само смешано с человеком).
 */
function mixFit(S: readonly (readonly number[])[], n: readonly (readonly number[])[], N: number): { theta: number[]; m: number[] } {
  const P = S.length;
  const C = S[0]!.length;
  let theta = new Array<number>(P).fill(1);
  let m = new Array<number>(C).fill(1);
  for (let it = 0; it < 500; it++) {
    const m2 = Array.from({ length: C }, (_x, c) => {
      let s = 0; let d = 0;
      for (let p = 0; p < P; p++) { s += S[p]![c]!; d += n[p]![c]! * theta[p]!; }
      return d > 0 ? s / d : 0;
    });
    const t2 = Array.from({ length: P }, (_x, p) => {
      let s = 0; let d = 0;
      for (let c = 0; c < C; c++) { s += S[p]![c]!; d += n[p]![c]! * m2[c]!; }
      return d > 0 ? s / d : 0;
    });
    let w = 0;
    for (let p = 0; p < P; p++) for (let c = 0; c < C; c++) w += n[p]![c]! * t2[p]!;
    const f = w / N;
    const t3 = t2.map((x) => x / f);
    const m3 = m2.map((x) => x * f);
    let delta = 0;
    for (let p = 0; p < P; p++) delta = Math.max(delta, Math.abs(t3[p]! - theta[p]!));
    theta = t3; m = m3;
    if (delta < 1e-12) break;
  }
  return { theta, m };
}

/**
 * U3-П13 (Б-722): поправка скорости на состав заявок. undefined — типов < 2 (поправлять не на что: блока нет,
 * выход прежний до бита). Пустой тип (у части работ нет типа) — свой тип «(без типа)».
 */
function mixOf(step: string, ids: readonly string[], xs: readonly (readonly number[])[], cs: readonly (readonly string[])[], base: number, B: number): PerformerMix | undefined {
  const named = new Set<string>();
  for (const c of cs) for (const k of c) if (k !== '') named.add(k);
  if (named.size < 2) return undefined;
  const label = (k: string): string => (k === '' ? '(без типа)' : k);
  const all = new Set<string>();
  for (const c of cs) for (const k of c) all.add(k);
  const keys = [...all].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const ci = new Map(keys.map((k, i) => [k, i]));
  const cidx = cs.map((c) => c.map((k) => ci.get(k)!));
  const P = xs.length;
  const C = keys.length;
  const N = xs.reduce((a, g) => a + g.length, 0);
  const cells = (pick?: readonly (readonly number[])[]): { S: number[][]; n: number[][] } => {
    const S = Array.from({ length: P }, () => new Array<number>(C).fill(0));
    const n = Array.from({ length: P }, () => new Array<number>(C).fill(0));
    for (let p = 0; p < P; p++) {
      const ix = pick?.[p];
      const len = xs[p]!.length;
      for (let j = 0; j < len; j++) {
        const jj = ix === undefined ? j : ix[j]!;
        const c = cidx[p]![jj]!;
        S[p]![c] += xs[p]![jj]!;
        n[p]![c] += 1;
      }
    }
    return { S, n };
  };
  const { S, n } = cells();
  const classes = keys.map((k, c) => {
    let s = 0; let cnt = 0; let people = 0;
    for (let p = 0; p < P; p++) { s += S[p]![c]!; cnt += n[p]![c]!; if (n[p]![c]! > 0) people++; }
    return { cls: label(k), n: cnt, mean: s / cnt, people };
  });
  // тип «одного человека»: у главного исполнителя типа ≥ 95 % его работ или у прочих вместе < HET_MIN_GROUP работ
  let conf = 0;
  for (let c = 0; c < C; c++) {
    let tot = 0; let top = 0;
    for (let p = 0; p < P; p++) { tot += n[p]![c]!; top = Math.max(top, n[p]![c]!); }
    if (top >= 0.95 * tot || tot - top < HET_MIN_GROUP) conf += tot;
  }
  const confounded = conf / N;
  const head = { classes, confounded };
  if (classes.some((c) => !(c.mean > 0))) return { verdict: 'refused', why: 'у какого-то типа заявок среднее время 0 — нормировать не на что', ...head };
  if (confounded > MIX_CONFOUND_MAX) {
    return {
      verdict: 'refused',
      why: `${(confounded * 100).toFixed(0)}% работ шага — в типах, которые делает по сути один человек: тип от человека не отделить `
        + '(поправка на состав заявок невозможна; сырая скорость может быть составом заявок)',
      ...head,
    };
  }
  // ревью U3-П13 (M4): люди сравнимы только через общие типы — граф «человек — тип» (ребро: у человека ≥ HET_MIN_GROUP работ
  // типа) должен быть связным. A и B — только тяжёлые, C и D — только лёгкие: ни один тип не «одного человека», но
  // разница групп неотделима от разницы типов — отказ, а не «неразличимы»
  const root = Array.from({ length: P + C }, (_, i) => i);
  const find = (i: number): number => { while (root[i] !== i) { root[i] = root[root[i]!]!; i = root[i]!; } return i; };
  for (let p = 0; p < P; p++) for (let c = 0; c < C; c++) if (n[p]![c]! >= HET_MIN_GROUP) root[find(p)] = find(P + c);
  const comps = new Set<number>();
  for (let p = 0; p < P; p++) if (xs[p]!.length > 0) comps.add(find(p));
  if (comps.size > 1) {
    return {
      verdict: 'refused',
      why: `люди распались на ${comps.size} группы, не делающие общих типов заявок (≥ ${HET_MIN_GROUP} работ общего типа): разница групп неотделима от разницы типов — поправка на состав невозможна`,
      ...head,
    };
  }
  const fit = mixFit(S, n, N);
  const rs = xs.map((g, p) => g.map((x, j) => x / fit.m[cidx[p]![j]!]!));
  const t = splitTest('исполнитель', rs.flatMap((g, p) => g.map((x) => ({ x, g: String(p).padStart(6, '0') }))));
  const load = cidx.map((c) => c.reduce((a, k) => a + fit.m[k]!, 0) / c.length / base);
  // бутстрэп своим потоком: работы человека пересэмплируются (время вместе с типом), модель подгоняется заново
  const rng = mulberry32(hashSeed(20261127, step, 'performer-mix-boot'));
  const sp: number[][] = xs.map(() => []);
  for (let b = 0; b < B; b++) {
    const pick: number[][] = xs.map((g) => {
      const ix: number[] = [];
      for (let j = 0; j < g.length; j++) ix.push(Math.floor(rng() * g.length));
      return ix;
    });
    const cb = cells(pick);
    const fb = mixFit(cb.S, cb.n, N);
    fb.theta.forEach((th, p) => sp[p]!.push(th > 0 ? 1 / th : Number.POSITIVE_INFINITY));
  }
  const people = ids.map((id, p) => {
    const s = [...sp[p]!].sort((a, b) => a - b);
    const th = fit.theta[p]!;
    return { id, speed: th > 0 ? 1 / th : Number.POSITIVE_INFINITY, lo: q(s, 0.025), hi: q(s, 0.975), load: load[p]! };
  });
  if (t.p === undefined) return { verdict: 'refused', why: `после поправки сравнить нельзя: ${t.skipped ?? '—'}`, ...head, people };
  const kw = `Краскел–Уоллис по времени, делённому на тяжесть типа: p = ${fmtP(t.p)}, медианы различаются в ${t.effect!.toFixed(2)} раза`;
  if (t.heterogeneous !== true) {
    return {
      verdict: 'indistinct',
      why: `с поправкой на тип заявки исполнители неразличимы (${kw}) — разница сырой скорости объясняется составом заявок, а не человеком`,
      p: t.p, effect: t.effect!, ...head, people,
    };
  }
  return { verdict: 'distinct', why: `с поправкой на тип заявки исполнители различимы (${kw})`, p: t.p, effect: t.effect!, ...head, people };
}

/** U3-П13 (Б-722): строка поправки на состав заявок (пусто — блока нет). */
export function mixLine(s: StepPerformers): string {
  const m = s.mix;
  if (m === undefined) return '';
  if (m.verdict === 'refused') return `поправка на состав заявок «${s.step}»: не сделана — ${m.why}`;
  const ppl = (m.people ?? []).map((p) => `${p.id} ×${r3(p.speed)} [${r3(p.lo)}; ${r3(p.hi)}] (тяжесть состава ×${r3(p.load)})`).join('; ');
  return `поправка на состав заявок «${s.step}»: ${m.why}; ${ppl}`;
}

const r3 = (x: number): string => String(+x.toPrecision(3));

/** Строка отчёта по шагу (для консоли discover и предупреждений apply-fit). */
export function performersLine(s: StepPerformers): string {
  if (s.verdict === 'refused') return `скорость по исполнителям «${s.step}»: не оценена — ${s.why}`;
  const ppl = (s.people ?? []).map((p) => `${p.id} ×${r3(p.speed)} [${r3(p.lo)}; ${r3(p.hi)}] (n=${p.n}, доля ${(p.share * 100).toFixed(0)}%)`).join('; ');
  // U3-П13 (Б-722): при типе заявки решает поправка на состав (как и apply-fit --performers-mix adjust)
  const mv = s.mix !== undefined && s.mix.verdict !== 'refused' ? s.mix.verdict : undefined;
  const tail = mv === 'indistinct'
    ? (s.verdict === 'distinct' ? ' — НЕ переносить: разница — состав заявок (apply-fit --performers этот шаг не тронет)' : '')
    : mv === 'distinct'
      ? ' — перенести в модель: ops apply-fit … --performers speed (перенесётся скорость С ПОПРАВКОЙ на тип заявки)'
      : s.verdict === 'distinct'
        ? ' — перенести в модель: ops apply-fit … --performers speed (скорость смешана с составом заявок у каждого; не рейтинг людей)'
        : '';
  const mx = mixLine(s); // U3-П13 (Б-722)
  return `скорость по исполнителям «${s.step}»: ${s.why}; ${ppl}${tail}${mx !== '' ? `; ${mx}` : ''}`;
}
