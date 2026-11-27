/**
 * Б-53 / Б-509 / Б-502: ЖУРНАЛ → ЦЕЛИ КАЛИБРОВКИ. Раньше цели `ops calibrate` брались только из `net.calibration`
 * (вписанные руками); теперь — из общего журнала событий, кодом, у каждой — число наблюдений и допуск из выборки.
 *
 * Цели (в единицах модели; доля — от 0 до 1):
 *  - `<шаг>.wq` — среднее ожидание (взято − поступило) на шаге; допуск — 1,96·s/√n (95 % ДИ среднего);
 *  - `leadP50`, `leadP95` — время прохода завершённой заявки (первое поступление → последнее завершение); допуск —
 *    95 % ДИ квантиля без допущения о форме (порядковые статистики: ранги n·p ± 1,96·√(n·p·(1−p)));
 *  - `share.<человек>@<шаги>` (Б-502, по запросу) — доля взятых этим человеком визитов на этих шагах; допуск —
 *    95 % интервал Уилсона.
 * Восстановленные времена (Б-54) в цели не идут. Меньше MIN_OBS наблюдений — цели нет (с причиной).
 * ⚠ Соседние визиты очереди связаны (ожидание следующего ≈ ожидание предыдущего): формулы выше считают наблюдения
 * независимыми и при загрузке занижают ДИ в разы (замер: ρ = 0,75 — окна одной модели «не совпадали» между собой).
 * Поэтому допуск — не меньше полуширины ДИ по ПАЧКАМ (batch means, стандарт анализа выхода DES): наблюдения в порядке
 * времени — B = min(10, ⌊n/20⌋) пачек, показатель в каждой, t-ДИ по пачкам; B < 5 — пачек нет, ДИ занижен (сказано).
 *
 * Б-509: одно окно бывает нетипичным (прокат: октябрь — > 3 ч 22,5 % против 12,8 % за год). Поэтому журнал режется
 * на окна по времени (заявка — в окне своего первого поступления); цели — ПУЛОМ обучающих окон, проверка — на
 * отложенных окнах, каждое отдельно; значения показателя по каждому окну — в отчёте (видно нетипичное окно).
 */
import type { LogRecord } from './import-log.js';
import type { SandboxNet } from './sandbox.js';
import type { CalTarget } from './calibration.js';
import { parseRestored } from './event-journal.js';
import { casesOf, MIN_OBS } from './backtest.js';

export interface JTarget extends CalTarget { n: number; tol: number }

const norm = (s: string): string => s.trim().toLowerCase().replace(/ё/g, 'е');

/** этап журнала → шаг модели (id или подпись) */
export function stationOf(net: SandboxNet, name: string): string | null {
  const k = norm(name);
  return net.stations.find((s) => norm(s.id) === k || (s.label !== undefined && norm(s.label) === k))?.id ?? null;
}
/** человек журнала → человек модели (id или подпись) */
export function personOf(net: SandboxNet, name: string): string | null {
  const k = norm(name);
  return (net.resources ?? []).find((r) => norm(r.id) === k || (r.label !== undefined && norm(r.label) === k))?.id ?? null;
}

const restoredOf = (r: LogRecord): Set<string> => new Set(r.restored !== undefined ? parseRestored(r.restored).fields : []);

/** 95 % ДИ квантиля p по порядковым статистикам (без допущения о форме): полуширина — большая из сторон */
export function quantileTol(sorted: readonly number[], p: number): { q: number; tol: number } {
  const n = sorted.length;
  const at = (h: number): number => { const lo = Math.floor(h); return sorted[lo]! + (h - lo) * (sorted[Math.min(lo + 1, n - 1)]! - sorted[lo]!); };
  const q = at((n - 1) * p);
  const half = 1.96 * Math.sqrt(n * p * (1 - p));
  const lo = sorted[Math.max(0, Math.floor(n * p - half) - 1)]!;
  const hi = sorted[Math.min(n - 1, Math.ceil(n * p + half) - 1)]!;
  return { q, tol: Math.max(q - lo, hi - q) };
}

/** 95 % интервал Уилсона доли k из n */
export function wilsonHalf(k: number, n: number): number {
  const z = 1.96; const z2 = z * z; const p = k / n;
  const c = (p + z2 / (2 * n)) / (1 + z2 / n);
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return Math.max(p - Math.max(0, c - h), Math.min(1, c + h) - p);
}

export interface ShareSpec { person: string; steps: string[] }

/** «человек@шаг,шаг» → спецификация */
export function parseShareSpec(s: string): ShareSpec | string {
  const at = s.indexOf('@');
  if (at <= 0 || at === s.length - 1) return `--share: «человек@шаг[,шаг…]», получено «${s}»`;
  const steps = s.slice(at + 1).split(',').map((x) => x.trim());
  if (steps.some((x) => x === '')) return `--share: пустой шаг в «${s}»`;
  return { person: s.slice(0, at).trim(), steps };
}

const r6 = (x: number): number => +x.toPrecision(6);

/** t₀,₉₇₅ для 4…9 степеней свободы */
const T975: Record<number, number> = { 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262 };

/**
 * Полуширина 95 % ДИ по пачкам: `xs` в порядке времени, `stat` — показатель пачки. null — пачек меньше 5.
 */
export function batchHalf<T>(xs: readonly T[], stat: (b: readonly T[]) => number): number | null {
  const B = Math.min(10, Math.floor(xs.length / 20));
  if (B < 5) return null;
  const size = Math.floor(xs.length / B);
  const v: number[] = [];
  for (let b = 0; b < B; b++) v.push(stat(xs.slice(b * size, b === B - 1 ? xs.length : (b + 1) * size)));
  const m = v.reduce((a, x) => a + x, 0) / B;
  const sd = Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / (B - 1));
  return T975[B - 1]! * sd / Math.sqrt(B);
}
const mean = (b: readonly number[]): number => b.reduce((a, x) => a + x, 0) / b.length;
const qOf = (p: number) => (b: readonly number[]): number => quantileTol([...b].sort((x, y) => x - y), p).q;

/**
 * Цели калибровки по записям журнала (время записей — секунды; `unitSec` — секунд в единице модели).
 * `notes` — почему какой-то цели нет.
 */
export interface Censored { openVisits: number; openCases: number }

export function journalTargets(records: readonly LogRecord[], net: SandboxNet, o: { unitSec: number; share?: readonly ShareSpec[]; source: string }): { targets: JTarget[]; notes: string[]; censored: Censored } {
  const targets: JTarget[] = []; const notes: string[] = [];
  const u = o.unitSec;
  // 1. ожидание по шагам
  const byStep = new Map<string, Array<{ t: number; w: number }>>();
  const unmatched = new Set<string>();
  // ревью U1P1 (MED): исключённое — с причиной и числом. Открытые к концу журнала визиты — самые долгие: без них
  // ожидание окна у конца журнала занижено (цензура справа) — это видно, а не молча
  const noStart = new Map<string, { open: number; left: number }>();
  const negative = new Map<string, number>();
  let openVisits = 0;
  for (const r of records) {
    const st = stationOf(net, r.node);
    if (st === null) { if (r.start !== undefined) unmatched.add(r.node); continue; }
    if (r.start === undefined) {
      const c = noStart.get(st) ?? noStart.set(st, { open: 0, left: 0 }).get(st)!;
      if (r.end === undefined) { c.open++; openVisits++; } else c.left++;
      continue;
    }
    const rs = restoredOf(r);
    if (rs.has('arrival') || rs.has('start')) continue;
    const w = (r.start - r.arrival) / u;
    if (w >= 0) (byStep.get(st) ?? byStep.set(st, []).get(st)!).push({ t: r.arrival, w });
    else negative.set(st, (negative.get(st) ?? 0) + 1);
  }
  for (const s of unmatched) notes.push(`этап «${s}» не найден среди шагов модели (id или подпись) — его ожидание не цель`);
  for (const [st, c] of noStart) notes.push(`${st}.wq: визитов без «взято» ${c.open + c.left} (открыто к концу журнала ${c.open}, закрыто без взятия ${c.left}) — не в цели${c.open > 0 ? '; открытые — самые долгие, ожидание у конца журнала занижено' : ''}`);
  for (const [st, k] of negative) notes.push(`${st}.wq: у ${k} визитов «взято» раньше «поступления» — ошибка журнала, не в цели`);
  for (const st of net.stations) {
    const ws = byStep.get(st.id);
    if (ws === undefined) continue;
    const xs = ws.sort((a, b) => a.t - b.t).map((x) => x.w);
    if (xs.length < MIN_OBS) { notes.push(`${st.id}.wq: в журнале ${xs.length} ожиданий < ${MIN_OBS} — не цель`); continue; }
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
    const bh = batchHalf(xs, mean);
    if (bh === null) notes.push(`${st.id}.wq: наблюдений ${xs.length} — на пачки не делится, допуск считает их независимыми (занижен при загрузке)`);
    targets.push({ metric: `${st.id}.wq`, target: r6(m), tol: r6(Math.max(1.96 * sd / Math.sqrt(xs.length), bh ?? 0)), n: xs.length, source: `${o.source}: ${xs.length} ожиданий` });
  }
  let openCases = 0;
  // 2. время прохода (только завершённые заявки, без восстановленных времён)
  if (records.some((r) => r.id !== undefined)) {
    // ключ — как у casesOf (строка без номера — «#i»): восстановленная строка без номера не проскочит в цель
    const bad = new Set(records.flatMap((r, i) => (restoredOf(r).size > 0 ? [r.id ?? `#${i}`] : [])));
    const all = casesOf(records);
    const done = all.filter((c) => c.complete && Number.isFinite(c.t1) && !bad.has(c.id));
    openCases = all.filter((c) => !c.complete).length;
    if (openCases > 0) notes.push(`время прохода: незавершённых заявок ${openCases} — не в цели; у конца журнала это самые долгие, leadP* там занижены`);
    const inTime = [...done].sort((a, b) => a.t0 - b.t0).map((c) => (c.t1 - c.t0) / u);
    const lead = [...inTime].sort((a, b) => a - b);
    if (lead.length < MIN_OBS) notes.push(`время прохода: завершённых заявок ${lead.length} < ${MIN_OBS} — не цель`);
    else for (const [metric, p] of [['leadP50', 0.5], ['leadP95', 0.95]] as const) {
      const { q, tol } = quantileTol(lead, p);
      const bh = batchHalf(inTime, qOf(p));
      targets.push({ metric, target: r6(q), tol: r6(Math.max(tol, bh ?? 0)), n: lead.length, source: `${o.source}: ${lead.length} завершённых заявок` });
    }
  } else notes.push('в журнале нет номера заявки — время прохода не цель');
  // 3. доля человека на шагах (Б-502)
  for (const sp of o.share ?? []) {
    const pid = personOf(net, sp.person);
    const sts = sp.steps.map((x) => stationOf(net, x));
    if (pid === null) { notes.push(`--share ${sp.person}: человека нет в модели (id или подпись) — не цель`); continue; }
    if (sts.some((x) => x === null)) { notes.push(`--share ${sp.person}@${sp.steps.join(',')}: шага ${sp.steps.filter((_, i) => sts[i] === null).join(', ')} нет в модели — не цель`); continue; }
    const set = new Set(sts as string[]);
    let n = 0; let k = 0; let noBy = 0;
    const seq: Array<{ t: number; x: number }> = [];
    for (const r of records) {
      if (r.start === undefined || restoredOf(r).has('start')) continue;
      const st = stationOf(net, r.node);
      if (st === null || !set.has(st)) continue;
      if (r.resource === undefined) { noBy++; continue; }
      const hit = personOf(net, r.resource) === pid;
      n++; if (hit) k++;
      seq.push({ t: r.start, x: hit ? 1 : 0 });
    }
    if (noBy > 0) notes.push(`--share ${sp.person}: у ${noBy} визитов нет исполнителя — не в доле`);
    if (n < MIN_OBS) { notes.push(`share.${pid}: визитов с исполнителем ${n} < ${MIN_OBS} — не цель`); continue; }
    const bh = batchHalf(seq.sort((a, b) => a.t - b.t).map((x) => x.x), mean);
    targets.push({ metric: `share.${pid}@${[...set].join(',')}`, target: r6(k / n), tol: r6(Math.max(wilsonHalf(k, n), bh ?? 0)), n, source: `${o.source}: ${k} из ${n} визитов` });
  }
  return { targets, notes, censored: { openVisits, openCases } };
}

export interface LogWindow { index: number; from: number; to: number; role: 'train' | 'test'; records: LogRecord[]; cases: number }

const caseKey = (r: LogRecord, i: number): string => (r.id !== undefined ? `id:${r.id}` : `#${i}`);

/** Журнал → k окон равной длины по времени; заявка — в окне первого поступления. `test` — номера (с 1) отложенных окон. */
export function splitWindows(records: readonly LogRecord[], k: number, test: readonly number[]): LogWindow[] | string {
  if (!(Number.isInteger(k) && k >= 2)) return `--windows: нужно целое ≥ 2, получено ${k}`;
  const bad = test.filter((t) => !(Number.isInteger(t) && t >= 1 && t <= k));
  if (bad.length > 0) return `--test-windows: номера окон 1…${k}, получено ${bad.join(', ')}`;
  if (test.length === 0 || test.length >= k) return `--test-windows: отложить нужно хотя бы одно и не все ${k} окон`;
  let from = Infinity; let to = -Infinity;
  for (const r of records) { from = Math.min(from, r.arrival); to = Math.max(to, r.end ?? r.arrival, r.arrival); }
  if (!(to > from)) return 'у журнала нулевая длина по времени — на окна не разделить';
  const len = (to - from) / k;
  const t0 = new Map<string, number>();
  records.forEach((r, i) => { const key = caseKey(r, i); const v = t0.get(key); if (v === undefined || r.arrival < v) t0.set(key, r.arrival); });
  const tests = new Set(test);
  const ws: LogWindow[] = Array.from({ length: k }, (_, i) => ({ index: i + 1, from: from + i * len, to: from + (i + 1) * len, role: tests.has(i + 1) ? 'test' : 'train', records: [], cases: 0 }));
  const keys = ws.map(() => new Set<string>());
  records.forEach((r, i) => {
    const key = caseKey(r, i);
    const w = Math.min(k - 1, Math.floor((t0.get(key)! - from) / len));
    ws[w]!.records.push(r); keys[w]!.add(key);
  });
  ws.forEach((w, i) => { w.cases = keys[i]!.size; });
  const empty = ws.filter((w) => w.records.length === 0).map((w) => w.index);
  if (empty.length > 0) return `окна ${empty.join(', ')} пусты — окон слишком много для этого журнала`;
  return ws;
}
