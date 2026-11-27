/**
 * Б-52 — НЕОДНОРОДНОСТЬ: одна форма времени на шаг и один профиль прихода честны, только если внутри шага
 * (по типам заявок, исполнителям, часам суток) время работы одинаково, а приход по часам — ровный или уже задан
 * профилем. Иначе подбор «в целом по шагу» смешивает разные группы: форма выходит «тяжёлым хвостом», которого
 * у каждой группы нет, а рычаг «ускорить шаг» бьёт не по той группе.
 *
 * Числа — кодом:
 *  - время работы по группам: Краскел–Уоллис (ранговый — устойчив к хвостам времени), поправка на связи,
 *    p — по χ² с (k−1) степенями (χ²-CDF = P(df/2, H/2), регуляризованная неполная гамма);
 *  - приход по часам суток и дням недели: χ² согласия «интенсивность постоянна» с ОЖИДАНИЕМ по экспозиции окна
 *    (сколько часов каждый час суток был в окне, с долями на краях) — без неё неполные сутки по краям дали бы
 *    ложную «неоднородность»;
 *  - доли типов по часам: χ² независимости «тип × блок суток».
 * Вердикт «неоднородно» — только при p < `HET_ALPHA` И практической разнице (`HET_EFFECT` по медианам/интенсивностям):
 * на большом журнале значимо всё, а решение нужно там, где разница меняет вывод.
 */
import type { LogRecord } from './import-log.js';
import { gammaP, fitShapes, SHAPE_LABEL } from './fit-dist.js';
import { caseStarts, hourOfWeek, windowExposure, type WeekClock } from './log-profile.js';

/** порог значимости (три проверки на шаг — поэтому строже 0,05) */
export const HET_ALPHA = 0.01;
/** практическая разница: отношение крайних медиан (время) или интенсивностей (приход) */
export const HET_EFFECT = 1.25;
/** меньше наблюдений в группе — группа в проверку не идёт (сказано) */
export const HET_MIN_GROUP = 10;
/** блоки суток для «по часам» у времени работы и долей типов: [0,6) [6,10) [10,14) [14,18) [18,24) */
export const DAY_BLOCKS: ReadonlyArray<readonly [number, number]> = [[0, 6], [6, 10], [10, 14], [14, 18], [18, 24]];
const blockLabel = (b: readonly [number, number]): string => `${b[0]}–${b[1]} ч`;

/** p-значение χ² с df степенями свободы: 1 − P(df/2, x/2) */
export function chi2Sf(x: number, df: number): number {
  if (!(x > 0)) return 1;
  return Math.max(0, 1 - gammaP(df / 2, x / 2));
}

/** Краскел–Уоллис с поправкой на связи. Группы — непустые. */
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
    const r = (i + j) / 2 + 1; // средний ранг связки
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
  /** проверка не сделана — почему */
  skipped?: string;
  groups?: GroupStat[];
  /** группы, не вошедшие в проверку (меньше HET_MIN_GROUP наблюдений) */
  small?: string[];
  /** наблюдений без метки группы (не вошли) */
  unlabeled?: number;
  H?: number;
  df?: number;
  p?: number;
  /** отношение крайних медиан */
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

/** Проверка одного разбиения: метки → группы → Краскел–Уоллис + практическая разница. */
export function splitTest(by: SplitTest['by'], labelled: ReadonlyArray<{ x: number; g: string | undefined }>): SplitTest {
  const m = new Map<string, number[]>();
  let unlabeled = 0;
  for (const { x, g } of labelled) {
    if (g === undefined) { unlabeled++; continue; }
    (m.get(g) ?? m.set(g, []).get(g)!).push(x);
  }
  if (m.size === 0) return { by, skipped: `в журнале нет колонки «${by}»` };
  const big = [...m.entries()].filter(([, xs]) => xs.length >= HET_MIN_GROUP).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const small = [...m.entries()].filter(([, xs]) => xs.length < HET_MIN_GROUP).map(([g]) => g).sort();
  if (big.length < 2) {
    return { by, skipped: big.length === 0 ? `ни в одной группе нет ${HET_MIN_GROUP} наблюдений` : `одна группа с ${HET_MIN_GROUP}+ наблюдениями — сравнивать не с чем`, ...(small.length > 0 ? { small } : {}) };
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

/** Блок суток записи (по началу работы) — или undefined, если часа нет. */
export function dayBlock(tSec: number, clock: WeekClock): string {
  const h = hourOfWeek(tSec, clock) % 24;
  const b = DAY_BLOCKS.find(([a, z]) => h >= a && h < z) ?? DAY_BLOCKS[DAY_BLOCKS.length - 1]!;
  return blockLabel(b);
}

/** Три разбиения времени работы шага: тип заявки, исполнитель, блок суток (по началу работы). */
export function serviceSplits(rs: readonly LogRecord[], unitSec: number, clock?: WeekClock): SplitTest[] {
  const done = rs.filter((r) => r.start !== undefined && r.end !== undefined && Number.isFinite((r.end - r.start) / unitSec));
  const xs = done.map((r) => ({ r, x: (r.end! - r.start!) / unitSec }));
  return [
    splitTest('тип заявки', xs.map(({ r, x }) => ({ x, g: r.cls }))),
    splitTest('исполнитель', xs.map(({ r, x }) => ({ x, g: r.resource }))),
    clock === undefined
      ? { by: 'часы суток', skipped: 'часы суток не известны (нет часов журнала)' }
      : splitTest('часы суток', xs.map(({ r, x }) => ({ x, g: dayBlock(r.start!, clock) }))),
  ];
}

/** Строка отчёта по разбиению (только для неоднородных — однородное молчит в консоли, но лежит в файле). */
export function splitLine(step: string, s: SplitTest): string | undefined {
  if (s.heterogeneous !== true) return undefined;
  const gs = s.groups!.map((g) => `${g.group} ${+g.median.toPrecision(3)} ч (n=${g.n}${g.shape !== undefined ? `, ${g.shape}` : ''})`).join('; ');
  const hint = s.by === 'тип заявки'
    ? 'задайте время по типу (classes[].serviceMean / serviceCv)'
    : s.by === 'исполнитель'
      ? 'разная скорость людей: пул с людьми разной скорости или отдельные шаги'
      : 'время зависит от часа: проверьте смены/усталость; одна форма на шаг усредняет пик и тишину';
  return `⚠ шаг «${step}»: время работы различается по ${s.by === 'тип заявки' ? 'типам заявок' : s.by === 'исполнитель' ? 'исполнителям' : 'часам суток'} `
    + `(Краскел–Уоллис p = ${fmtP(s.p!)}, медианы различаются в ${s.effect!.toFixed(2)} раза: ${gs}) — одна форма на шаг смешивает группы; ${hint}`;
}

export const fmtP = (p: number): string => (p < 1e-6 ? '< 1e-6' : p < 0.001 ? p.toExponential(1) : p.toFixed(3));

/* ── приход ─────────────────────────────────────────────────────────── */

export interface ArrivalTest {
  by: 'часы суток' | 'дни недели' | 'типы по часам';
  skipped?: string;
  chi2?: number;
  df?: number;
  p?: number;
  /** отношение крайних интенсивностей (часы/дни) или крайних долей типа (типы по часам) */
  effect?: number;
  heterogeneous?: boolean;
  /** интенсивность (заявок в час) по корзинам — для часов и дней */
  rates?: Array<{ bin: string; n: number; perHour: number }>;
}

/** χ²: минимальное ожидание в ячейке (правило Кохрена) — ниже вклад ячейки в χ² не подчиняется распределению χ². */
export const CHI2_MIN_EXPECTED = 5;

/** Ревью слияния U1 (L2): соседние ячейки — вместе, пока ожидание < `CHI2_MIN_EXPECTED`; недобор хвоста — в последнюю. */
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
  if (idx.length < 2 || N === 0) return { by, skipped: 'окно журнала не покрывает двух корзин' };
  const rates = idx.map((i) => ({ bin: labels[i]!, n: counts[i]!, perHour: counts[i]! / expo[i]! }));
  /*
   * Ревью слияния U1 (L2): χ² врёт при ожидании < 5 в ячейке (одна-две заявки дают огромный вклад). Соседние корзины
   * (по порядку часов/дней) объединяются, пока ожидание не станет ≥ 5; хвост — в последнюю. Меньше двух ячеек —
   * «мало данных», вердикта нет. При обильных данных объединений нет — числа прежние.
   */
  const pools = poolCells(idx.map((i) => ({ n: counts[i]!, x: expo[i]!, e: (N * expo[i]!) / E })));
  if (pools.length < 2) return { by, skipped: `мало данных: заявок ${N} — ожидание в корзине < 5 даже после объединения соседних; вердикта нет`, rates };
  let chi2 = 0;
  for (const c of pools) chi2 += (c.n - c.e) ** 2 / c.e;
  const df = pools.length - 1;
  // практическая разница — по ячейкам с ожиданием ≥ 5; пустая ячейка — поправка 0,5 заявки (отношение конечно, не ∞)
  const solid = pools.map((c) => Math.max(c.n, 0.5) / c.x);
  const effect = Math.max(...solid) / Math.min(...solid);
  const p = chi2Sf(chi2, df);
  return { by, chi2, df, p, effect, heterogeneous: p < HET_ALPHA && effect >= HET_EFFECT, rates };
}

/**
 * Приход по журналу (первое событие заявки): ровный ли он по часам суток и дням недели, и меняются ли доли типов
 * по часам. Окно экспозиции — [первый приход; последний приход]: после последнего прихода приходов нет по построению,
 * и хвост долгой заявки (её «готово» позже) добавлял бы пустые часы — ложный «провал» (ревью слияния U1, H1).
 */
/**
 * Ревью слияния U1 (L2): таблица «тип × блок суток» для χ² независимости с ожиданием ≥ `CHI2_MIN_EXPECTED` в каждой
 * ячейке. Сперва редкие типы (у которых в каком-то блоке ожидание мало) — в одну строку «прочие»; потом соседние
 * блоки — вместе, пока ожидание у самой малой строки не станет достаточным. Не вышло (строк или блоков < 2) — null.
 */
function poolContingency(tab: number[][]): { cells: number[][]; rowSum: number[]; colSum: number[]; N: number } | null {
  const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
  const N = sum(tab.map(sum));
  if (N === 0) return null;
  const colSum0 = tab[0]!.map((_, j) => sum(tab.map((r) => r[j]!)));
  const minCol = Math.min(...colSum0);
  // редкие типы: ожидание в самом малом блоке < порога
  const rare = tab.filter((r) => (sum(r) * minCol) / N < CHI2_MIN_EXPECTED);
  let rows = tab.filter((r) => (sum(r) * minCol) / N >= CHI2_MIN_EXPECTED);
  if (rare.length > 0) rows = [...rows, colSum0.map((_, j) => sum(rare.map((r) => r[j]!)))];
  const minRow = Math.min(...rows.map(sum));
  // соседние блоки — вместе, пока ожидание у самой малой строки < порога; недобор хвоста — в последний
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
  // каждый блок набран так, что ожидание самой малой строки ≥ порога, — значит и у всех ячеек
  if (cells.length < 2 || colSum.length < 2) return null;
  return { cells, rowSum, colSum, N };
}

export function arrivalTests(records: readonly LogRecord[], clock: WeekClock): ArrivalTest[] {
  const starts = caseStarts(records);
  if (starts.length === 0) return [];
  let from = Infinity;
  let to = -Infinity;
  // окно — от первого до последнего ПОСТУПЛЕНИЯ заявки (не прихода на любой шаг: в многошаговом журнале
  // поздний шаг последней заявки растянул бы окно экспозицией без поступлений — ложный «провал» по дням)
  for (const s of starts) { from = Math.min(from, s.t); to = Math.max(to, s.t); }
  const { hours } = windowExposure({ from, to }, clock);
  const out: ArrivalTest[] = [];
  // часы суток
  const hc = new Array<number>(24).fill(0);
  const he = new Array<number>(24).fill(0);
  for (const s of starts) hc[Math.floor(hourOfWeek(s.t, clock)) % 24]!++;
  hours.forEach((h, i) => { he[i % 24]! += h; });
  out.push(chi2Gof(hc, he, hc.map((_, i) => `${i}–${i + 1} ч`), 'часы суток'));
  // дни недели — только при ≥ 2 неделях (иначе день недели наблюдался один раз и путается с трендом)
  const weeks = (to - from) / (168 * 3600);
  if (weeks < 2) out.push({ by: 'дни недели', skipped: `окно ${weeks.toFixed(1)} нед. — нужно ≥ 2, чтобы день недели не путался с разовым днём` });
  else {
    const dc = new Array<number>(7).fill(0);
    const de = new Array<number>(7).fill(0);
    for (const s of starts) dc[Math.floor(hourOfWeek(s.t, clock) / 24)]!++;
    hours.forEach((h, i) => { de[Math.floor(i / 24)]! += h; });
    out.push(chi2Gof(dc, de, ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'], 'дни недели'));
  }
  // доли типов по блокам суток: χ² независимости
  const cls = [...new Set(starts.map((s) => s.cls).filter((c): c is string => c !== undefined))].sort();
  if (cls.length < 2) out.push({ by: 'типы по часам', skipped: cls.length === 0 ? 'в журнале нет типа заявки' : 'тип заявки один' });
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
    if (cols0.length < 2) out.push({ by: 'типы по часам', skipped: 'приходы лишь в одном блоке суток' });
    else {
      const t2 = poolContingency(tab.map((row) => cols0.map((j) => row[j]!)));
      if (t2 === null) out.push({ by: 'типы по часам', skipped: `мало данных: ожидание в ячейках «тип × блок суток» < ${CHI2_MIN_EXPECTED} даже после объединения редких типов и соседних блоков; вердикта нет` });
      else {
        const { cells, rowSum, colSum, N } = t2;
        let chi2 = 0;
        for (let i = 0; i < cells.length; i++) for (let j = 0; j < colSum.length; j++) { const e = (rowSum[i]! * colSum[j]!) / N; chi2 += (cells[i]![j]! - e) ** 2 / e; }
        const df = (cells.length - 1) * (colSum.length - 1);
        // практическая разница: самое сильное отношение доли типа в блоке к его средней доле (блоки с ≥ 20 заявками);
        // пустая ячейка — поправка 0,5 заявки (ревью L2: отношение конечно, не ∞)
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
    return `⚠ доли типов заявок меняются по часам суток (χ² p = ${fmtP(t.p!)}, доля типа в блоке отличается от средней до ${t.effect!.toFixed(2)} раза) — одна доля типа на весь день смешивает утро и вечер`;
  }
  const r = t.rates!.filter((x) => x.n > 0);
  const top = r.reduce((a, b) => (b.perHour > a.perHour ? b : a));
  const low = r.reduce((a, b) => (b.perHour < a.perHour ? b : a));
  return `⚠ приход неоднороден по ${t.by === 'часы суток' ? 'часам суток' : 'дням недели'} (χ² p = ${fmtP(t.p!)}; `
    + `пик ${top.bin} ${+top.perHour.toPrecision(3)}/ч, минимум ${low.bin} ${+low.perHour.toPrecision(3)}/ч) — `
    + (hasProfile ? 'в черновике это несёт профиль по часам недели' : 'нужен профиль по часам (одна λ на сутки усредняет пик и тишину)');
}
