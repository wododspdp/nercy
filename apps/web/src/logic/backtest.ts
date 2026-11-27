/**
 * ПРОВЕРКА МОДЕЛИ НА ПРОШЛОМ (backtest). Калибровка подгоняет пару чисел; этот модуль отвечает на
 * вопрос раньше — «модель вообще похожа на этот бизнес?». Журнал за период даёт НАБЛЮДЁННОЕ, модель,
 * прогнанная на том же окне, — ПРЕДСКАЗАННОЕ; по каждому показателю — вердикт, в конце — доля совпавших.
 *
 * Показатели (из журнала кодом, не «на глаз»):
 *  - время прохода заявки (первое поступление → последнее завершение): p50, p95 — общее и по классам;
 *  - ожидание на шаге (взято в работу − поступило) и работа (завершено − взято), среднее по шагу;
 *  - поток: завершённых заявок в неделю.
 * Совпадение — |модель − журнал| ≤ max(допуск × |журнал|, ½ ширины 95% ДИ модели) (допуск 15% —
 * разброс, ниже которого фаундеру разница не меняет решения; задаётся). Заявки, не завершённые в окне,
 * в время прохода не входят (иначе хвост занижен) — их число названо.
 * Чего проверка НЕ доказывает: совпадение на прошлом не гарантирует прогноз изменений — только то,
 * что модель воспроизводит то, что уже было.
 */
import { confidenceIntervalT, quantileUnsorted } from '@ops/analytic';
import type { RunResult } from '@ops/core';
import type { LogRecord } from './import-log.js';
import type { SandboxNet } from './sandbox.js';

export interface BacktestRow {
  metric: string;
  /** наблюдений журнала меньше MIN_OBS — строка показана, но в счёт «похоже» не идёт */
  lowN?: boolean;
  /** что это — для человека */
  label: string;
  log: number;
  /** число наблюдений журнала, на которых построено значение */
  n: number;
  model: number;
  lo: number;
  hi: number;
  /** (модель / журнал − 1), % */
  diffPct: number;
  match: boolean;
}

export interface BacktestReport {
  rows: BacktestRow[];
  matched: number;
  total: number;
  /** доля совпавших показателей — «похоже / не похоже» */
  score: number;
  verdict: 'похоже' | 'частично' | 'не похоже' | 'нечего сверять';
  /** заявки без завершения в окне — не в времени прохода */
  incompleteCases: number;
  notes: string[];
  tolPct: number;
}

interface CaseObs { id: string; t0: number; t1: number; cls?: string; complete: boolean }

/** Заявки журнала: начало, конец, класс, завершена ли (все шаги закрыты). */
export function casesOf(records: readonly LogRecord[]): CaseObs[] {
  const m = new Map<string, CaseObs>();
  records.forEach((r, i) => {
    const id = r.id ?? `#${i}`;
    const end = r.end ?? -Infinity;
    const c = m.get(id);
    if (c === undefined) m.set(id, { id, t0: r.arrival, t1: end, ...(r.cls !== undefined ? { cls: r.cls } : {}), complete: r.end !== undefined && !r.censored });
    else {
      c.t0 = Math.min(c.t0, r.arrival);
      c.t1 = Math.max(c.t1, end);
      if (c.cls === undefined && r.cls !== undefined) c.cls = r.cls;
      if (r.end === undefined || r.censored) c.complete = false;
    }
  });
  return [...m.values()];
}

const band = (xs: number[]) => {
  const v = xs.filter(Number.isFinite);
  if (v.length === 0) return { mean: NaN, lo: NaN, hi: NaN };
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  if (v.length < 2) return { mean: m, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(v);
  return { mean: m, lo: ci.lo, hi: ci.hi };
};

export const MIN_OBS = 20;
/** меньше репликаций — 95% ДИ модели слишком широк для сверки */
export const MIN_REPS = 5;

/**
 * Сравнить журнал с прогоном модели на том же окне. `unitSec` — секунд в единице модели (часы — 3600).
 * Модель обязана быть прогнана с тем же составом шагов (id станций = названия этапов журнала).
 */
export function backtest(net: SandboxNet, records: readonly LogRecord[], reps: readonly RunResult[], opts: { unitSec: number; windowLen: number; tolPct?: number }): BacktestReport {
  const tol = (opts.tolPct ?? 15) / 100;
  const u = opts.unitSec;
  const notes: string[] = [];
  const rows: BacktestRow[] = [];
  const push = (metric: string, label: string, log: number, n: number, modelXs: number[]) => {
    if (!Number.isFinite(log) || n === 0) return;
    const b = band(modelXs);
    if (!Number.isFinite(b.mean)) { notes.push(`${label}: в модели нет этого показателя — не сравнивается`); return; }
    // ревью П1 (MED): при R < 5 t-интервал так широк (R = 2: ×12,7), что «совпало» почти гарантировано —
    // тогда совпадение только по допуску
    const half = Number.isFinite(b.hi) && reps.length >= MIN_REPS ? (b.hi - b.lo) / 2 : 0;
    const match = Math.abs(b.mean - log) <= Math.max(tol * Math.abs(log), half);
    const lowN = n < MIN_OBS;
    rows.push({ metric, label, log, n, model: b.mean, lo: b.lo, hi: b.hi, diffPct: log !== 0 ? (b.mean / log - 1) * 100 : NaN, match, ...(lowN ? { lowN } : {}) });
    if (lowN) notes.push(`${label}: в журнале всего ${n} наблюдений — показан, но в счёт «похоже» не идёт`);
  };

  if (reps.length < MIN_REPS) notes.push(`репликаций ${reps.length} < ${MIN_REPS}: ДИ модели не используется, совпадение — только по допуску ${opts.tolPct ?? 15}%`);
  // ревью П1 (MED): без номера заявки шаги одной заявки не связать — время прохода и поток были бы ложью
  const withId = records.some((r) => r.id !== undefined);
  if (!withId) notes.push('в журнале нет номера заявки — время прохода и поток не сверяются (каждая строка выглядела бы заявкой)');
  notes.push('журнал начинается без прогрева и обрезан справа: при сильной загрузке его ожидание в начале и p95 могут быть занижены относительно модели');
  // 1. время прохода: общее и по классам (только завершённые заявки)
  const cases = withId ? casesOf(records) : [];
  const done = cases.filter((c) => c.complete && Number.isFinite(c.t1));
  const incomplete = cases.length - done.length;
  if (incomplete > 0) notes.push(`${incomplete} заявок не завершены в окне журнала — в время прохода не входят`);
  const lead = (cs: CaseObs[]) => cs.map((c) => (c.t1 - c.t0) / u);
  const all = lead(done);
  push('leadP50', 'время прохода, медиана', quantileUnsorted(all, 0.5), all.length, reps.map((r) => r.leadP50));
  push('leadP95', 'время прохода, p95', quantileUnsorted(all, 0.95), all.length, reps.map((r) => r.leadP95));
  const classes = [...new Set(done.map((c) => c.cls).filter((x): x is string => x !== undefined))];
  for (const k of classes) {
    const xs = lead(done.filter((c) => c.cls === k));
    const modelK = reps.map((r) => r.leadByClass?.find((c) => c.id === k)?.p95 ?? NaN);
    push(`${k}.leadP95`, `время прохода класса «${k}», p95`, quantileUnsorted(xs, 0.95), xs.length, modelK);
  }

  // 2. шаги: ожидание и работа
  const ids = new Set(net.stations.map((s) => s.id));
  const steps = [...new Set(records.map((r) => r.node))];
  for (const s of steps) {
    if (!ids.has(s)) { notes.push(`этап «${s}» есть в журнале, но нет на схеме — не сравнивается`); continue; }
    const rs = records.filter((r) => r.node === s && r.start !== undefined);
    const waits = rs.map((r) => (r.start! - r.arrival) / u).filter((x) => x >= 0);
    push(`${s}.wq`, `ожидание на шаге «${s}», среднее`, waits.length > 0 ? waits.reduce((a, b) => a + b, 0) / waits.length : NaN, waits.length,
      reps.map((r) => r.stations.find((x) => x.id === s)?.Wq ?? NaN));
    const work = rs.filter((r) => r.end !== undefined).map((r) => (r.end! - r.start!) / u);
    const st = net.stations.find((x) => x.id === s)!;
    // ревью П1 (MED): у модели «работа» — параметр; при людях пула (скорость, многозадачность) или своём
    // времени класса фактическая работа другая — сверка условна
    if (st.staffedBy === 'pool' || (net.source.classes ?? []).some((c) => c.serviceMean !== undefined)) {
      notes.push(`работа на шаге «${s}»: у модели это заданный параметр, а шаг ведут люди пула или у класса своё время — сверка условна`);
    }
    // время работы у модели — заданный параметр (одинаков во всех репликациях): ДИ нет, сверка по допуску
    push(`${s}.service`, `работа на шаге «${s}», среднее`, work.length > 0 ? work.reduce((a, b) => a + b, 0) / work.length : NaN, work.length, reps.map(() => st.serviceMean));
  }

  // 3. поток: завершённых заявок в неделю
  const span = (Math.max(...records.map((r) => r.end ?? r.arrival)) - Math.min(...records.map((r) => r.arrival))) / u;
  const perWeekUnits = 168 * 3600 / u;
  if (span > 0 && withId) push('throughput', 'завершённых заявок в неделю', done.length / span * perWeekUnits, done.length, reps.map((r) => r.throughput * perWeekUnits));

  const counted = rows.filter((r) => !r.lowN);
  const matched = counted.filter((r) => r.match).length;
  const score = counted.length > 0 ? matched / counted.length : NaN;
  // ревью П1 (MED): пустой счёт — не «не похоже», а «нечего сверять»
  const verdict = counted.length === 0 ? 'нечего сверять' : score >= 0.8 ? 'похоже' : score >= 0.5 ? 'частично' : 'не похоже';
  return { rows, matched, total: counted.length, score, verdict, incompleteCases: incomplete, notes, tolPct: tol * 100 };
}

/**
 * Журнал событий МОДЕЛИ (`telemetry.eventLog`) → записи журнала в формате разбора (секунды).
 * Эталон для проверки на прошлом и черновика схемы: журнал с известной истиной.
 */
export function modelLogRecords(rep: RunResult, unitSec: number): LogRecord[] {
  return (rep.eventLog ?? []).map((e) => ({
    id: String(e.id), node: e.node, ...(e.cls !== undefined ? { cls: e.cls } : {}),
    arrival: e.arrival * unitSec, start: e.start * unitSec, end: e.end * unitSec,
    service: (e.end - e.start) * unitSec, lead: (e.end - e.arrival) * unitSec, censored: false,
  }));
}

/** Б-277: заголовок колонки «визит не закончен к концу окна» (разбор журнала её не привязывает — показывает как есть) */
export const OPEN_AT_END_COLUMN = 'незаконченный к концу окна';

/**
 * Журнал модели → CSV в формате, который читает разбор журнала (время — числами в единицах модели).
 * Б-277: `full` — ещё исполнитель пула (`by`, Б-177) и визиты, НЕ законченные к концу окна (`eventLogOpen`, Б-176):
 * у них пусто «завершено» (и «взято в работу», если не начат) — разбор читает их как цензурированные справа.
 * Без `full` — прежний формат бит-в-бит (эталоны проверки на прошлом и разбора).
 */
export function modelLogCsv(rep: RunResult, opts: { full?: boolean } = {}): string {
  if (opts.full !== true) {
    const rows = ['заявка,класс,этап,поступление,взято в работу,завершено'];
    for (const e of rep.eventLog ?? []) rows.push(`${e.id},${e.cls ?? ''},${e.node},${e.arrival},${e.start},${e.end}`);
    return rows.join('\n') + '\n';
  }
  const rows = [`заявка,класс,этап,исполнитель,поступление,взято в работу,завершено,${OPEN_AT_END_COLUMN}`];
  for (const e of rep.eventLog ?? []) rows.push(`${e.id},${e.cls ?? ''},${e.node},${e.by ?? ''},${e.arrival},${e.start},${e.end},`);
  for (const e of rep.eventLogOpen ?? []) rows.push(`${e.id},${e.cls ?? ''},${e.node},${e.by ?? ''},${e.arrival},${e.start ?? ''},,да`);
  return rows.join('\n') + '\n';
}

/** Б-304: заголовок колонки номера повтора в журнале всех повторов */
export const REP_COLUMN = 'повтор';

/**
 * Б-304: журнал модели ВСЕХ повторов прогона — строки `modelLogCsv(…, { full: true })` каждого повтора, первой колонкой
 * номер повтора (с 1). Номера заявок у повторов свои (у каждого с нуля) — заявку различает пара «повтор, заявка».
 * Для разбора (`ops log` / `ops backtest`) — журнал одного повтора: повторы идут параллельно, а не друг за другом,
 * и склейка в один журнал дала бы поток в R раз гуще.
 */
export function modelLogCsvReps(reps: readonly RunResult[]): string {
  const rows: string[] = [];
  reps.forEach((rep, k) => {
    const lines = modelLogCsv(rep, { full: true }).split('\n').filter((l) => l !== '');
    if (k === 0) rows.push(`${REP_COLUMN},${lines[0]!}`);
    for (const l of lines.slice(1)) rows.push(`${k + 1},${l}`);
  });
  return rows.join('\n') + '\n';
}
