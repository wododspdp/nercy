/**
 * П5.1 — ОТЛОЖЕННАЯ ВЫБОРКА ЖУРНАЛА ПО ВРЕМЕНИ. Находка 1 аудита 16.11: в пути CSV схема строилась и
 * проверялась на одном журнале — «модель = история» тогда ничего не доказывает (модель повторяет то,
 * из чего её собрали). Здесь журнал режется на ОБУЧАЮЩУЮ часть (по ней — числа схемы) и ОТЛОЖЕННУЮ
 * (по ней — только сверка).
 *
 * Правило (решение Р5-2 по умолчанию):
 *  - срез `cut = from + (1 − доля)·(to − from)`, где from — первое поступление журнала, to — последнее
 *    событие (завершение, а если его нет — поступление);
 *  - заявка целиком идёт в ту часть, где её ПЕРВОЕ поступление: начатая до среза — обучающая, даже если
 *    закончилась после. Поэтому одна заявка в обе части попасть не может — по построению, а не проверкой;
 *  - строка без номера заявки — сама себе заявка (ключ — номер строки), правило то же.
 * Срез считается по ВСЕМУ журналу, поэтому одна и та же доля у `discover/log` и `backtest` даёт одно и то
 * же разбиение (разные доли — уже не гарантия, см. Б-50).
 */
import type { LogRecord } from './import-log.js';

export const HOLDOUT_DEFAULT = 0.25;
export const HOLDOUT_MIN = 0.05;
export const HOLDOUT_MAX = 0.5;

export interface LogSplit {
  holdout: number;
  /** момент среза (в единицах меток журнала — секунды) */
  cut: number;
  from: number;
  to: number;
  train: LogRecord[];
  test: LogRecord[];
  trainCases: number;
  testCases: number;
  /** обучающие заявки, закончившиеся уже после среза (они заняты в начале отложенной части, но в ней не видны) */
  straddling: number;
}

/** Ключ заявки: номер из журнала, а без него — номер строки (как у `casesOf` проверки на прошлом). */
const caseKey = (r: LogRecord, i: number): string => (r.id !== undefined ? `id:${r.id}` : `#${i}`);

export function holdoutProblem(h: number): string | null {
  if (!Number.isFinite(h)) return `доля отложенной части — не число: ${h}`;
  if (h < HOLDOUT_MIN || h > HOLDOUT_MAX) return `доля отложенной части ${h} вне ${HOLDOUT_MIN}…${HOLDOUT_MAX} (обычно ${HOLDOUT_DEFAULT} — последняя четверть по времени)`;
  return null;
}

export function splitLogByTime(records: readonly LogRecord[], holdout: number = HOLDOUT_DEFAULT): LogSplit {
  const bad = holdoutProblem(holdout);
  if (bad !== null) throw new Error(bad);
  if (records.length === 0) throw new Error('журнал пуст — делить нечего');
  let from = Infinity; let to = -Infinity;
  for (const r of records) {
    from = Math.min(from, r.arrival);
    to = Math.max(to, r.end ?? r.arrival, r.arrival);
  }
  if (!(to > from)) throw new Error('у журнала нулевая длина по времени — по времени не разделить');
  const cut = from + (1 - holdout) * (to - from);
  // первое поступление каждой заявки
  const t0 = new Map<string, number>();
  records.forEach((r, i) => { const k = caseKey(r, i); const v = t0.get(k); if (v === undefined || r.arrival < v) t0.set(k, r.arrival); });
  const train: LogRecord[] = []; const test: LogRecord[] = [];
  const trainKeys = new Set<string>(); const testKeys = new Set<string>();
  const lastEnd = new Map<string, number>();
  records.forEach((r, i) => {
    const k = caseKey(r, i);
    if (t0.get(k)! < cut) { train.push(r); trainKeys.add(k); lastEnd.set(k, Math.max(lastEnd.get(k) ?? -Infinity, r.end ?? r.arrival)); }
    else { test.push(r); testKeys.add(k); }
  });
  // обучающая пустой не бывает: самая ранняя заявка всегда до среза (cut > from)
  if (test.length === 0) throw new Error(`после среза одна из частей пуста (обучающая ${trainKeys.size}, отложенная 0 заявок) — все заявки начались до среза: журнал слишком короткий или это одна долгая заявка`);
  let straddling = 0;
  for (const e of lastEnd.values()) if (e > cut) straddling++;
  return { holdout, cut, from, to, train, test, trainCases: trainKeys.size, testCases: testKeys.size, straddling };
}

/** Срез словами для отчёта: ISO-метка (метки разбора — секунды от `originSec`) или число секунд. */
export function cutLabel(s: LogSplit, iso: boolean, originSec = 0): string {
  return iso ? new Date(Math.round((originSec + s.cut) * 1000)).toISOString() : `${+s.cut.toPrecision(10)} с`;
}
