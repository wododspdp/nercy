/**
 * HETEROGENEITY: one time shape per step and one arrival profile are honest only if, within the step (across job
 * classes, performers, hours of the day), the service time is the same and arrivals by hour are flat or already
 * described by a profile. Otherwise a fit "over the whole step" mixes different groups: the shape comes out with a
 * "heavy tail" that no single group has, and the lever "speed up the step" hits the wrong group.
 *
 * The numbers are computed in code:
 *  - service time by group: Kruskal–Wallis (rank-based — robust to time tails), tie correction,
 *    p from χ² with (k−1) degrees of freedom (χ² CDF = P(df/2, H/2), the regularized incomplete gamma);
 *  - arrivals by hour of day and day of week: a χ² goodness-of-fit test of "the rate is constant" with the EXPECTATION
 *    based on window exposure (how many hours each hour of the day was inside the window, with fractions at the
 *    edges) — without it the partial days at the edges would produce false "heterogeneity";
 *  - class shares by hour: a χ² independence test "class × day block".
 * The verdict "heterogeneous" requires both p < `HET_ALPHA` AND a practical difference (`HET_EFFECT` on
 * medians/rates): on a large log everything is significant, while a decision is needed only where the difference
 * changes the conclusion.
 */
import type { LogRecord } from './import-log.js';
import { gammaP, fitShapes, SHAPE_LABEL, shapeWord } from './fit-dist.js';
import { getLang, tr } from '@ops/core';

const BY_WORD_EN: Record<string, string> = { 'тип заявки': 'item type', 'исполнитель': 'performer', 'часы суток': 'hour of day', 'дни недели': 'day of week', 'типы по часам': 'types by hour' };
/** a split code (`by`, stored in files) in the CLI language */
export const byWord = (by: string): string => (getLang() === 'en' ? BY_WORD_EN[by] ?? by : by);
const WD_EN: Record<string, string> = { пн: 'Mon', вт: 'Tue', ср: 'Wed', чт: 'Thu', пт: 'Fri', сб: 'Sat', вс: 'Sun' };
/** a bin label (stored: "9–10 ч", "пн") in the CLI language */
const binWord = (b: string): string => (getLang() === 'en' ? WD_EN[b] ?? b.replace(/ ч$/, ' h') : b);
import { caseStarts, hourOfWeek, windowExposure, type WeekClock } from './log-profile.js';

/** significance threshold (three tests per step — hence stricter than 0.05) */
export const HET_ALPHA = 0.01;
/** practical difference: ratio of the extreme medians (time) or rates (arrivals) */
export const HET_EFFECT = 1.25;
/** a group with fewer observations is left out of the test (and reported as such) */
export const HET_MIN_GROUP = 10;
/** day blocks for the "by hour" split of service time and class shares: [0,6) [6,10) [10,14) [14,18) [18,24) */
export const DAY_BLOCKS: ReadonlyArray<readonly [number, number]> = [[0, 6], [6, 10], [10, 14], [14, 18], [18, 24]];
const blockLabel = (b: readonly [number, number]): string => `${b[0]}–${b[1]} ч`;

/** p-value of χ² with df degrees of freedom: 1 − P(df/2, x/2) */
export function chi2Sf(x: number, df: number): number {
  if (!(x > 0)) return 1;
  return Math.max(0, 1 - gammaP(df / 2, x / 2));
}

/** Kruskal–Wallis with tie correction. Groups must be non-empty. */
export function kruskalWallis(groups: ReadonlyArray<readonly number[]>): { H: number; df: number; p: number } {
  const all: Array<{ x: number; g: number }> = [];
  groups.forEach((xs, g) => { for (const x of xs) all.push({ x, g }); });
  const N = all.length;
  all.sort((a, b) => a.x - b.x);
  const rankSum = new Array<number>(groups.length).fill(0);
  let ties = 0;
  for (let i = 0; i < N;) {
    let j = i;
    while (j + 1 < N && all[j + 1]!.x === all[i]!.x) j++;
    const r = (i + j) / 2 + 1; // mean rank of the tie group
    for (let k = i; k <= j; k++) rankSum[all[k]!.g]! += r;
    const t = j - i + 1;
    ties += t * t * t - t;
    i = j + 1;
  }
  let H = 0;
  groups.forEach((xs, g) => { if (xs.length > 0) H += (rankSum[g]! * rankSum[g]!) / xs.length; });
  H = (12 / (N * (N + 1))) * H - 3 * (N + 1);
  const corr = 1 - ties / (N * N * N - N);
  if (corr > 0) H /= corr;
  const df = groups.length - 1;
  return { H, df, p: chi2Sf(H, df) };
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const h = (s.length - 1) / 2;
  return (s[Math.floor(h)]! + s[Math.ceil(h)]!) / 2;
};

export interface GroupStat { group: string; n: number; median: number; mean: number; cv: number; shape?: string }
export interface SplitTest {
  by: 'тип заявки' | 'исполнитель' | 'часы суток';
  /** the test was not run — why */
  skipped?: string;
  groups?: GroupStat[];
  /** groups left out of the test (fewer than HET_MIN_GROUP observations) */
  small?: string[];
  /** observations without a group label (left out) */
  unlabeled?: number;
  H?: number;
  df?: number;
  p?: number;
  /** ratio of the extreme medians */
  effect?: number;
  heterogeneous?: boolean;
}

function groupStat(group: string, xs: number[]): GroupStat {
  const n = xs.length;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  let shape: string | undefined;
  try { shape = SHAPE_LABEL[fitShapes(xs).best.kind]; } catch { shape = undefined; }
  return { group, n, median: median(xs), mean, cv: mean > 0 ? sd / mean : 0, ...(shape !== undefined ? { shape } : {}) };
}

/** Tests one split: labels → groups → Kruskal–Wallis + practical difference. */
export function splitTest(by: SplitTest['by'], labelled: ReadonlyArray<{ x: number; g: string | undefined }>): SplitTest {
  const m = new Map<string, number[]>();
  let unlabeled = 0;
  for (const { x, g } of labelled) {
    if (g === undefined) { unlabeled++; continue; }
    (m.get(g) ?? m.set(g, []).get(g)!).push(x);
  }
  if (m.size === 0) return { by, skipped: tr(`в журнале нет колонки «${by}»`, `the journal has no "${byWord(by)}" column`) };
  const big = [...m.entries()].filter(([, xs]) => xs.length >= HET_MIN_GROUP).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const small = [...m.entries()].filter(([, xs]) => xs.length < HET_MIN_GROUP).map(([g]) => g).sort();
  if (big.length < 2) {
    return { by, skipped: big.length === 0 ? tr(`ни в одной группе нет ${HET_MIN_GROUP} наблюдений`, `no group has ${HET_MIN_GROUP} observations`) : tr(`одна группа с ${HET_MIN_GROUP}+ наблюдениями — сравнивать не с чем`, `one group with ${HET_MIN_GROUP}+ observations: nothing to compare with`), ...(small.length > 0 ? { small } : {}) };
  }
  const kw = kruskalWallis(big.map(([, xs]) => xs));
  const groups = big.map(([g, xs]) => groupStat(g, xs));
  const meds = groups.map((s) => s.median);
  const lo = Math.min(...meds);
  const hi = Math.max(...meds);
  const effect = lo > 0 ? hi / lo : hi > 0 ? Number.POSITIVE_INFINITY : 1;
  return {
    by, groups, ...(small.length > 0 ? { small } : {}), H: kw.H, df: kw.df, p: kw.p, effect,
    heterogeneous: kw.p < HET_ALPHA && effect >= HET_EFFECT,
    ...(unlabeled > 0 ? { unlabeled } : {}),
  };
}

/** Day block of a record (by service start). */
export function dayBlock(tSec: number, clock: WeekClock): string {
  const h = hourOfWeek(tSec, clock) % 24;
  const b = DAY_BLOCKS.find(([a, z]) => h >= a && h < z) ?? DAY_BLOCKS[DAY_BLOCKS.length - 1]!;
  return blockLabel(b);
}

/** Three splits of a step's service time: job class, performer, day block (by service start). */
export function serviceSplits(rs: readonly LogRecord[], unitSec: number, clock?: WeekClock): SplitTest[] {
  const done = rs.filter((r) => r.start !== undefined && r.end !== undefined && Number.isFinite((r.end - r.start) / unitSec));
  const xs = done.map((r) => ({ r, x: (r.end! - r.start!) / unitSec }));
  return [
    splitTest('тип заявки', xs.map(({ r, x }) => ({ x, g: r.cls }))),
    splitTest('исполнитель', xs.map(({ r, x }) => ({ x, g: r.resource }))),
    clock === undefined
      ? { by: 'часы суток', skipped: tr('часы суток не известны (нет часов журнала)', 'the hours of day are unknown (no journal clock)') }
      : splitTest('часы суток', xs.map(({ r, x }) => ({ x, g: dayBlock(r.start!, clock) }))),
  ];
}

/** Report line for a split (heterogeneous ones only — a homogeneous split is silent in the console but stays in the file). */
export function splitLine(step: string, s: SplitTest): string | undefined {
  if (s.heterogeneous !== true) return undefined;
  const gs = s.groups!.map((g) => `${binWord(g.group)} ${+g.median.toPrecision(3)} ${tr('ч', 'h')} (n=${g.n}${g.shape !== undefined ? `, ${shapeWord(g.shape)}` : ''})`).join('; ');
  const hint = s.by === 'тип заявки'
    ? tr('задайте время по типу (classes[].serviceMean / serviceCv)', 'set the time per type (classes[].serviceMean / serviceCv)')
    : s.by === 'исполнитель'
      ? tr('разная скорость людей: пул с людьми разной скорости или отдельные шаги', 'people differ in speed: a pool of people with different speeds, or separate steps')
      : tr('время зависит от часа: проверьте смены/усталость; одна форма на шаг усредняет пик и тишину', 'the time depends on the hour: check shifts / fatigue; one shape per step averages the peak and the quiet');
  return tr(`⚠ шаг «${step}»: время работы различается по ${s.by === 'тип заявки' ? 'типам заявок' : s.by === 'исполнитель' ? 'исполнителям' : 'часам суток'} `
    + `(Краскел–Уоллис p = ${fmtP(s.p!)}, медианы различаются в ${s.effect!.toFixed(2)} раза: ${gs}) — одна форма на шаг смешивает группы; ${hint}`,
    `⚠ step "${step}": work time differs by ${s.by === 'тип заявки' ? 'item type' : s.by === 'исполнитель' ? 'performer' : 'hour of day'} `
    + `(Kruskal–Wallis p = ${fmtP(s.p!)}, medians differ ${s.effect!.toFixed(2)} times: ${gs}); one shape per step mixes the groups; ${hint}`);
}

export const fmtP = (p: number): string => (p < 1e-6 ? '< 1e-6' : p < 0.001 ? p.toExponential(1) : p.toFixed(3));

/* ── arrivals ───────────────────────────────────────────────────────── */

export interface ArrivalTest {
  by: 'часы суток' | 'дни недели' | 'типы по часам';
  skipped?: string;
  chi2?: number;
  df?: number;
  p?: number;
  /** ratio of the extreme rates (hours/days) or of the extreme class shares (classes by hour) */
  effect?: number;
  heterogeneous?: boolean;
  /** rate (jobs per hour) by bin — for hours and days */
  rates?: Array<{ bin: string; n: number; perHour: number }>;
}

/** χ²: minimum expected count per cell (Cochran's rule) — below it the cell's contribution does not follow the χ² distribution. */
export const CHI2_MIN_EXPECTED = 5;

/** Adjacent cells are merged while the expectation is < `CHI2_MIN_EXPECTED`; an undersized tail goes into the last cell. */
function poolCells(cells: ReadonlyArray<{ n: number; x: number; e: number }>): Array<{ n: number; x: number; e: number }> {
  const out: Array<{ n: number; x: number; e: number }> = [];
  let cur = { n: 0, x: 0, e: 0 };
  for (const c of cells) {
    cur = { n: cur.n + c.n, x: cur.x + c.x, e: cur.e + c.e };
    if (cur.e >= CHI2_MIN_EXPECTED) { out.push(cur); cur = { n: 0, x: 0, e: 0 }; }
  }
  if (cur.e > 0) {
    const last = out[out.length - 1];
    if (last !== undefined) { last.n += cur.n; last.x += cur.x; last.e += cur.e; } else out.push(cur);
  }
  return out.filter((c) => c.e >= CHI2_MIN_EXPECTED);
}

function chi2Gof(counts: number[], expo: number[], labels: string[], by: ArrivalTest['by']): ArrivalTest {
  const idx = expo.map((e, i) => (e > 0 ? i : -1)).filter((i) => i >= 0);
  const N = idx.reduce((a, i) => a + counts[i]!, 0);
  const E = idx.reduce((a, i) => a + expo[i]!, 0);
  if (idx.length < 2 || N === 0) return { by, skipped: tr('окно журнала не покрывает двух корзин', 'the journal window does not cover two bins') };
  const rates = idx.map((i) => ({ bin: labels[i]!, n: counts[i]!, perHour: counts[i]! / expo[i]! }));
  /*
   * χ² is wrong when the expected count in a cell is < 5 (one or two jobs give a huge contribution). Adjacent bins
   * (in hour/day order) are merged until the expectation reaches ≥ 5; the tail goes into the last one. Fewer than two
   * cells means "too little data" and no verdict. With plentiful data nothing is merged and the numbers are unchanged.
   */
  const pools = poolCells(idx.map((i) => ({ n: counts[i]!, x: expo[i]!, e: (N * expo[i]!) / E })));
  if (pools.length < 2) return { by, skipped: tr(`мало данных: заявок ${N} — ожидание в корзине < 5 даже после объединения соседних; вердикта нет`, `too little data: ${N} items; the expected count per bin is < 5 even after merging neighbours; no verdict`), rates };
  let chi2 = 0;
  for (const c of pools) chi2 += (c.n - c.e) ** 2 / c.e;
  const df = pools.length - 1;
  // practical difference — over cells with expectation ≥ 5; an empty cell gets a 0.5-job correction (the ratio stays finite, not ∞)
  const solid = pools.map((c) => Math.max(c.n, 0.5) / c.x);
  const effect = Math.max(...solid) / Math.min(...solid);
  const p = chi2Sf(chi2, df);
  return { by, chi2, df, p, effect, heterogeneous: p < HET_ALPHA && effect >= HET_EFFECT, rates };
}

/**
 * Arrivals in the log (the first event of a job), see `arrivalTests` below: whether they are flat across hours of
 * the day and days of the week, and whether class shares change by hour. The exposure window is [first arrival;
 * last arrival]: there are no arrivals after the last one by construction, and the tail of a long job (its "done"
 * comes later) would add empty hours — a false "dip".
 */
/**
 * "Class × day block" table for the χ² independence test with expectation ≥ `CHI2_MIN_EXPECTED` in every cell.
 * First, rare classes (with a small expectation in some block) are merged into one "other" row; then adjacent
 * blocks are merged until the smallest row has enough expectation. If that fails (fewer than 2 rows or blocks) — null.
 */
function poolContingency(tab: number[][]): { cells: number[][]; rowSum: number[]; colSum: number[]; N: number } | null {
  const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
  const N = sum(tab.map(sum));
  if (N === 0) return null;
  const colSum0 = tab[0]!.map((_, j) => sum(tab.map((r) => r[j]!)));
  const minCol = Math.min(...colSum0);
  // rare classes: expectation in the smallest block is below the threshold
  const rare = tab.filter((r) => (sum(r) * minCol) / N < CHI2_MIN_EXPECTED);
  let rows = tab.filter((r) => (sum(r) * minCol) / N >= CHI2_MIN_EXPECTED);
  if (rare.length > 0) rows = [...rows, colSum0.map((_, j) => sum(rare.map((r) => r[j]!)))];
  const minRow = Math.min(...rows.map(sum));
  // merge adjacent blocks while the smallest row's expectation is below the threshold; an undersized tail goes into the last one
  const groups: number[][] = [];
  let cur: number[] = []; let acc = 0;
  colSum0.forEach((c, j) => {
    cur.push(j); acc += c;
    if ((minRow * acc) / N >= CHI2_MIN_EXPECTED) { groups.push(cur); cur = []; acc = 0; }
  });
  if (cur.length > 0) { if (groups.length > 0) groups[groups.length - 1]!.push(...cur); else groups.push(cur); }
  const cells = rows.map((r) => groups.map((g) => sum(g.map((j) => r[j]!))));
  const rowSum = cells.map(sum);
  const colSum = groups.map((_, k) => sum(cells.map((r) => r[k]!)));
  // every block is built so that the smallest row's expectation is ≥ the threshold — hence so is every cell's
  if (cells.length < 2 || colSum.length < 2) return null;
  return { cells, rowSum, colSum, N };
}

export function arrivalTests(records: readonly LogRecord[], clock: WeekClock): ArrivalTest[] {
  const starts = caseStarts(records);
  if (starts.length === 0) return [];
  let from = Infinity;
  let to = -Infinity;
  // the window runs from the first to the last job ARRIVAL into the process (not an arrival at any step: in a
  // multi-step log a late step of the last job would stretch the window with exposure that has no arrivals — a false "dip" by day)
  for (const s of starts) { from = Math.min(from, s.t); to = Math.max(to, s.t); }
  const { hours } = windowExposure({ from, to }, clock);
  const out: ArrivalTest[] = [];
  // hours of the day
  const hc = new Array<number>(24).fill(0);
  const he = new Array<number>(24).fill(0);
  for (const s of starts) hc[Math.floor(hourOfWeek(s.t, clock)) % 24]!++;
  hours.forEach((h, i) => { he[i % 24]! += h; });
  out.push(chi2Gof(hc, he, hc.map((_, i) => `${i}–${i + 1} ч`), 'часы суток'));
  // days of the week — only with ≥ 2 weeks (otherwise each weekday is observed once and is confounded with the trend)
  const weeks = (to - from) / (168 * 3600);
  if (weeks < 2) out.push({ by: 'дни недели', skipped: tr(`окно ${weeks.toFixed(1)} нед. — нужно ≥ 2, чтобы день недели не путался с разовым днём`, `a window of ${weeks.toFixed(1)} weeks; ≥ 2 are needed so that a weekday is not confused with a one-off day`) });
  else {
    const dc = new Array<number>(7).fill(0);
    const de = new Array<number>(7).fill(0);
    for (const s of starts) dc[Math.floor(hourOfWeek(s.t, clock) / 24)]!++;
    hours.forEach((h, i) => { de[Math.floor(i / 24)]! += h; });
    out.push(chi2Gof(dc, de, ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'], 'дни недели'));
  }
  // class shares by day block: χ² independence test
  const cls = [...new Set(starts.map((s) => s.cls).filter((c): c is string => c !== undefined))].sort();
  if (cls.length < 2) out.push({ by: 'типы по часам', skipped: cls.length === 0 ? tr('в журнале нет типа заявки', 'the journal has no item type') : tr('тип заявки один', 'only one item type') });
  else {
    const tab = cls.map(() => new Array<number>(DAY_BLOCKS.length).fill(0));
    for (const s of starts) {
      if (s.cls === undefined) continue;
      const h = hourOfWeek(s.t, clock) % 24;
      const b = DAY_BLOCKS.findIndex(([a, z]) => h >= a && h < z);
      tab[cls.indexOf(s.cls)]![b < 0 ? DAY_BLOCKS.length - 1 : b]!++;
    }
    const colSum0 = DAY_BLOCKS.map((_, j) => tab.reduce((a, row) => a + row[j]!, 0));
    const cols0 = colSum0.map((s, j) => (s > 0 ? j : -1)).filter((j) => j >= 0);
    if (cols0.length < 2) out.push({ by: 'типы по часам', skipped: tr('приходы лишь в одном блоке суток', 'arrivals in only one block of the day') });
    else {
      const t2 = poolContingency(tab.map((row) => cols0.map((j) => row[j]!)));
      if (t2 === null) out.push({ by: 'типы по часам', skipped: tr(`мало данных: ожидание в ячейках «тип × блок суток» < ${CHI2_MIN_EXPECTED} даже после объединения редких типов и соседних блоков; вердикта нет`, `too little data: the expected count in "type × block of day" cells is < ${CHI2_MIN_EXPECTED} even after merging rare types and neighbouring blocks; no verdict`) });
      else {
        const { cells, rowSum, colSum, N } = t2;
        let chi2 = 0;
        for (let i = 0; i < cells.length; i++) for (let j = 0; j < colSum.length; j++) { const e = (rowSum[i]! * colSum[j]!) / N; chi2 += (cells[i]![j]! - e) ** 2 / e; }
        const df = (cells.length - 1) * (colSum.length - 1);
        // practical difference: the strongest ratio of a class's share in a block to its mean share (blocks with ≥ 20 jobs);
        // an empty cell gets a 0.5-job correction (the ratio stays finite, not ∞)
        let effect = 1;
        for (let i = 0; i < cells.length; i++) {
          const share = rowSum[i]! / N;
          for (let j = 0; j < colSum.length; j++) {
            if (colSum[j]! < 20) continue;
            const sj = Math.max(cells[i]![j]!, 0.5) / colSum[j]!;
            effect = Math.max(effect, sj / share, share / sj);
          }
        }
        const p = chi2Sf(chi2, df);
        out.push({ by: 'типы по часам', chi2, df, p, effect, heterogeneous: p < HET_ALPHA && effect >= HET_EFFECT });
      }
    }
  }
  return out;
}

export function arrivalLine(t: ArrivalTest, hasProfile: boolean): string | undefined {
  if (t.heterogeneous !== true) return undefined;
  if (t.by === 'типы по часам') {
    return tr(`⚠ доли типов заявок меняются по часам суток (χ² p = ${fmtP(t.p!)}, доля типа в блоке отличается от средней до ${t.effect!.toFixed(2)} раза) — одна доля типа на весь день смешивает утро и вечер`, `⚠ the shares of item types change by hour of day (χ² p = ${fmtP(t.p!)}, a type share in a block differs from the mean up to ${t.effect!.toFixed(2)} times); one type share for the whole day mixes morning and evening`);
  }
  const r = t.rates!.filter((x) => x.n > 0);
  const top = r.reduce((a, b) => (b.perHour > a.perHour ? b : a));
  const low = r.reduce((a, b) => (b.perHour < a.perHour ? b : a));
  return tr(`⚠ приход неоднороден по ${t.by === 'часы суток' ? 'часам суток' : 'дням недели'} (χ² p = ${fmtP(t.p!)}; `
    + `пик ${top.bin} ${+top.perHour.toPrecision(3)}/ч, минимум ${low.bin} ${+low.perHour.toPrecision(3)}/ч) — `
    + (hasProfile ? 'в черновике это несёт профиль по часам недели' : 'нужен профиль по часам (одна λ на сутки усредняет пик и тишину)'),
    `⚠ arrivals are uneven by ${t.by === 'часы суток' ? 'hour of day' : 'day of week'} (χ² p = ${fmtP(t.p!)}; `
    + `peak ${binWord(top.bin)} ${+top.perHour.toPrecision(3)}/h, low ${binWord(low.bin)} ${+low.perHour.toPrecision(3)}/h); `
    + (hasProfile ? 'in the draft an hour-of-week profile carries this' : 'an hourly profile is needed (one λ per day averages the peak and the quiet)'));
}
