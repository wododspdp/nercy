/**
 * Б-53 / Б-509 / Б-502: `ops calibrate <net> --log <события.csv> [--holdout д | --windows k [--test-windows i,j]] [--share …]`.
 *
 * Журнал (общий журнал событий, У-2) → цели калибровки по ОБУЧАЮЩЕЙ части (`logic/journal-targets.ts`) → та же
 * калибровка, что по `net.calibration` (подгоняются только допущения с вилкой) → проверка подогнанной модели на
 * ОТЛОЖЕННОЙ части: на каждом отложенном окне — свои цели журнала против показателя модели, совпадение — тем же
 * правилом, что у калибровки (|модель − журнал| ≤ max(допуск журнала, ½ 95 % ДИ модели)).
 * Без отложенной части цели и проверка — на одних данных; это сказано предупреждением (совпадение ничего не докажет).
 * Цели из `net.calibration` с тем же показателем заменяются журнальными; прочие остаются (предупреждение).
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { ENGINE_VERSION } from '@ops/core';
import { parseLog, type LogRecord } from '../logic/import-log.js';
import { importSandbox, exportSandbox } from '../logic/sandbox.js';
import { matched, type CalTarget, type MetricFit } from '../logic/calibration.js';
import { splitLogByTime } from '../logic/holdout.js';
import { journalTargets, parseShareSpec, splitWindows, type Censored, type JTarget, type LogWindow, type ShareSpec } from '../logic/journal-targets.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc } from './envelope.js';
import { calibrateEnvelope, emitEnvelope, opsCalibrateRun, packageAsSandboxText, putOut, readIssue, toJson, writeAtomic, type OpsRunArgs } from './ops-run.js';
import { modelUnit } from './ops-calibrate-journal.js';

export interface WindowRow { metric: string; journal: number; tol: number; n: number; model: MetricFit; matched: boolean }
export interface JournalCal {
  log: string;
  split: 'all' | 'holdout' | 'windows';
  unitSec: number;
  windows: Array<{ index: number; from: string | number; to: string | number; role: 'train' | 'test'; cases: number; values: Record<string, number> }>;
  targets: JTarget[];
  /** Б-509: обучающие окна, где показатель вне медианы обучающих окон с учётом допусков */
  atypical: Array<{ window: number; metric: string; value: number; median: number }>;
  check: Array<{ window: number; rows: WindowRow[]; matched: number; total: number; censored: Censored }>;
  notes: string[];
}

const stamp = (sec: number, iso: boolean, origin: number): string | number => (iso ? new Date(Math.round((sec + origin) * 1000)).toISOString() : +sec.toFixed(3));

export async function opsCalibrateLogRun(text: string, file: string, csv: string, a: OpsRunArgs): Promise<{ code: 0 | 1; doc: OpsDoc; netText?: string }> {
  const meta = { tool: 'ops calibrate', engine: ENGINE_VERSION, file: basename(file), log: basename(a.log!), seed: a.seed ?? SANDBOX_DEFAULTS.seed, replications: a.replications ?? SANDBOX_DEFAULTS.replications };
  const m = opsMeta('calibrate', meta);
  const t = packageAsSandboxText(text);
  if ('error' in t) return { code: 1, doc: envelope('invalid', m, [issue('E_MODEL', t.error)]) };
  let imp: ReturnType<typeof importSandbox>;
  try { imp = importSandbox(t.text); } catch (e) { return { code: 1, doc: envelope('invalid', m, [issue('E_MODEL', `сеть не загружена: ${e instanceof Error ? e.message : String(e)}`)]) }; }
  const unit = modelUnit(imp.net.costs?.unitsPerWeek);
  if (typeof unit === 'string') return { code: 1, doc: envelope('refused', m, [issue('E_TIME_UNIT', unit, '/net/costs/unitsPerWeek')]) };
  // Б-533 (решение владельца 25.11: б): скрытой единицы по умолчанию нет — цели журнала в чужой единице увели бы подгонку
  if (unit.assumed) return { code: 1, doc: envelope('refused', m, [issue('E_TIME_UNIT', 'единица времени модели не записана — цели журнала перевести не во что; задайте net.costs.unitsPerWeek (168 — часы, 10080 — минуты, 7 — дни, 1 — недели) или в конструкторе «Цены находок» → «единица времени»', '/net/costs/unitsPerWeek')]) };
  const unitSec = 3600 / unit.perHour;
  const shares: ShareSpec[] = [];
  for (const s of a.share ?? []) { const p = parseShareSpec(s); if (typeof p === 'string') return { code: 1, doc: envelope('error', m, [issue('E_ARGS', p)]) }; shares.push(p); }
  let parsed: ReturnType<typeof parseLog>;
  try { parsed = parseLog(csv, a.unit !== undefined ? { timeUnit: a.unit } : {}); } catch (e) { return { code: 1, doc: envelope('invalid', m, [issue('E_LOG', `журнал не разобран: ${e instanceof Error ? e.message : String(e)}`)]) }; }
  if (parsed.records.length === 0) return { code: 1, doc: envelope('refused', m, [issue('E_LOG', 'в журнале нет ни одной распознанной строки — целей нет, модель не трогаю')]) };
  const iso = parsed.timeMode === 'iso';
  const warns = [];
  if (!iso && a.unit === undefined) warns.push(warnIssue('E_LOG', 'числовые метки времени прочитаны как СЕКУНДЫ — если журнал в минутах или часах, укажите --unit'));
  if (parsed.unrecognized.length > 0) warns.push(warnIssue('E_LOG', `в журнале не разобрано строк: ${parsed.unrecognized.length} из ${parsed.totalRows}`));

  // окна: обучающие (пул) и отложенные
  let windows: LogWindow[];
  let split: JournalCal['split'] = 'all';
  if (a.windows !== undefined) {
    const w = splitWindows(parsed.records, a.windows, a.testWindows ?? [a.windows]);
    if (typeof w === 'string') return { code: 1, doc: envelope('refused', m, [issue('E_LOG', w)]) };
    windows = w; split = 'windows';
  } else if (a.holdout !== undefined) {
    let sp: ReturnType<typeof splitLogByTime>;
    try { sp = splitLogByTime(parsed.records, a.holdout); } catch (e) { return { code: 1, doc: envelope('refused', m, [issue('E_LOG', `--holdout: ${e instanceof Error ? e.message : String(e)}`)]) }; }
    windows = [{ index: 1, from: sp.from, to: sp.cut, role: 'train', records: sp.train, cases: sp.trainCases }, { index: 2, from: sp.cut, to: sp.to, role: 'test', records: sp.test, cases: sp.testCases }];
    split = 'holdout';
  } else {
    let from = Infinity; let to = -Infinity;
    for (const r of parsed.records) { from = Math.min(from, r.arrival); to = Math.max(to, r.end ?? r.arrival); }
    windows = [{ index: 1, from, to, role: 'train', records: parsed.records, cases: new Set(parsed.records.map((r, i) => r.id ?? `#${i}`)).size }];
    warns.push(warnIssue('E_NO_HOLDOUT', 'отложенной части нет: цели и сверка — на одних данных, совпадение ничего не докажет; --holdout или --windows k'));
  }
  const train: LogRecord[] = windows.filter((w) => w.role === 'train').flatMap((w) => w.records);
  const src = `журнал ${basename(a.log!)}${split === 'all' ? '' : ', обучающая часть'}`;
  const jt = journalTargets(train, imp.net, { unitSec, share: shares, source: src });
  const notes = [...jt.notes];
  if (jt.targets.length === 0) return { code: 1, doc: envelope('refused', m, [issue('E_CALIBRATE', `по журналу ни одной цели калибровки: ${notes.join('; ') || 'нет ни ожиданий, ни завершённых заявок'}`)], warns) };
  // значения по окнам (Б-509): нетипичное окно видно, а не растворено в пуле
  const perAll = windows.map((w) => journalTargets(w.records, imp.net, { unitSec, share: shares, source: src }));
  const per = perAll.map((x) => x.targets);
  const atypical: JournalCal['atypical'] = [];
  // сравнение — с МЕДИАНОЙ обучающих окон (устойчива к одному выбросу: пул тянется к нетипичному окну и прячет его,
  // пул «без себя» ложно метит соседей). Нетипично: |окно − медиана| > допуск окна + медиана допусков окон.
  const trainIdx = windows.map((w, i) => (w.role === 'train' ? i : -1)).filter((i) => i >= 0);
  if (split === 'windows' && trainIdx.length >= 2) {
    const med = (xs: number[]): number => { const v = [...xs].sort((p, q) => p - q); const h = v.length >> 1; return v.length % 2 === 1 ? v[h]! : (v[h - 1]! + v[h]!) / 2; };
    for (const metric of new Set(trainIdx.flatMap((i) => per[i]!.map((x) => x.metric)))) {
      const have = trainIdx.map((i) => ({ i, t: per[i]!.find((x) => x.metric === metric) })).filter((x): x is { i: number; t: JTarget } => x.t !== undefined);
      if (have.length < 2) continue;
      const mv = med(have.map((x) => x.t.target)); const mt = med(have.map((x) => x.t.tol));
      for (const x of have) if (Math.abs(x.t.target - mv) > x.t.tol + mt) atypical.push({ window: windows[x.i]!.index, metric, value: x.t.target, median: +mv.toPrecision(6) });
    }
    atypical.sort((p, q) => p.window - q.window);
  }
  for (const x of atypical) warns.push(warnIssue('E_ATYPICAL', `окно ${x.window}: ${x.metric} = ${x.value} против медианы обучающих окон ${x.median} (за пределами допусков); окно нетипично (одно такое окно в роли целей увело бы калибровку)`));
  // цели журнала заменяют одноимённые цели модели
  const own = imp.net.calibration ?? [];
  const kept = own.filter((c) => !jt.targets.some((x) => x.metric === c.metric));
  if (kept.length > 0) warns.push(warnIssue('E_CALIBRATE', `цели модели без пары в журнале остаются: ${kept.map((c) => c.metric).join(', ')}`));
  const calibration: CalTarget[] = [...kept, ...jt.targets.map(({ n: _n, ...c }) => c)];
  // U3-П5 (Б-50, ревью): цели не по той же обучающей части, что срез сети, — срез больше не верен, снимается
  const { logSplit: split0, ...net1 } = imp.net;
  const keepSplit = split0 !== undefined && a.holdout === split0.holdout;
  if (split0 !== undefined && !keepSplit) warns.push(warnIssue('E_SPLIT', `срез журнала (net.logSplit, доля ${split0.holdout}) снят: цели калибровки взяты ${a.holdout !== undefined ? `с другой долей (--holdout ${a.holdout})` : a.windows !== undefined ? 'по окнам' : 'по журналу целиком'} — сверка по прежнему срезу ничего не докажет`));
  const r = await opsCalibrateRun(exportSandbox({ ...net1, ...(keepSplit ? { logSplit: split0 } : {}), calibration }, imp.positions, imp.people), file, a);
  const doc = calibrateEnvelope(meta, r);
  doc.warnings.unshift(...warns);
  if (r.report.status === 'refused') return { code: 1, doc };
  // проверка на отложенных окнах
  const fits = new Map(r.report.targets.map((x) => [x.metric, x.fitted]));
  const check: JournalCal['check'] = [];
  windows.forEach((w, i) => {
    if (w.role !== 'test') return;
    const rows: WindowRow[] = [];
    for (const wt of per[i]!) {
      const fit = fits.get(wt.metric);
      if (fit === undefined) continue;
      rows.push({ metric: wt.metric, journal: wt.target, tol: wt.tol, n: wt.n, model: fit, matched: matched(fit, wt) });
    }
    const cen = perAll[i]!.censored;
    check.push({ window: w.index, rows, matched: rows.filter((x) => x.matched).length, total: rows.length, censored: cen });
    // ревью U1P1: предупреждения проверки идут прямо в документ (раньше — в `warns` ПОСЛЕ его сборки и терялись)
    if (rows.length === 0) doc.warnings.push(warnIssue('E_CHECK', `отложенное окно ${w.index}: ни одной цели (мало наблюдений) — проверки нет`));
    if (cen.openVisits > 0 || cen.openCases > 0) doc.warnings.push(warnIssue('E_CENSORED', `отложенное окно ${w.index}: открыто к концу журнала визитов ${cen.openVisits}, заявок ${cen.openCases} — самые долгие не в журнальных числах окна, wq/lead там занижены; промах по ним может быть артефактом конца журнала`));
  });
  /*
   * Б-605 (решение владельца, u1int): отложенная часть есть, но ни в одном её окне не набралось ни одной цели —
   * калибровка НЕ проверена. Итог — отказ с причиной (не ok, модель не выдаётся): «ok + предупреждение» читалось бы
   * как «проверено на отложенной части», хотя проверки не было.
   */
  if (split !== 'all' && check.length > 0 && check.every((c) => c.total === 0)) {
    const why = windows.map((w, i) => (w.role === 'test' ? `окно ${w.index}: заявок ${w.cases}${perAll[i]!.notes.length > 0 ? ` (${perAll[i]!.notes.join('; ')})` : ''}` : null)).filter((x): x is string => x !== null);
    const fix = split === 'holdout' ? 'увеличьте долю --holdout (до 0.5) или возьмите журнал длиннее' : 'возьмите меньше окон (--windows k) или журнал длиннее';
    return { code: 1, doc: envelope('refused', doc.meta, [issue('E_CHECK', `калибровка не проверена: в отложенной части ни одной цели (нужно ≥ 20 наблюдений на цель) — ${why.join(' | ')}; модель не выдаю — ${fix}`)], doc.warnings.filter((w) => w.code !== 'E_CHECK')) };
  }
  const journal: JournalCal = {
    log: basename(a.log!), split, unitSec,
    windows: windows.map((w, i) => ({ index: w.index, from: stamp(w.from, iso, parsed.originSec), to: stamp(w.to, iso, parsed.originSec), role: w.role, cases: w.cases, values: Object.fromEntries(per[i]!.map((x) => [x.metric, x.target])) })),
    targets: jt.targets, atypical, check, notes,
  };
  for (const n of notes) doc.warnings.push(warnIssue('E_TARGET', n));
  (doc.result as Record<string, unknown>)['journal'] = journal;
  return { code: 0, doc, ...(r.netText !== undefined ? { netText: r.netText } : {}) };
}

export async function opsCalibrateLogMain(a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const meta = { tool: 'ops calibrate', engine: ENGINE_VERSION, file: basename(a.net), log: basename(a.log!) };
  const texts: string[] = [];
  for (const f of [a.net, a.log!]) {
    try { texts.push(readFileSync(f, 'utf-8')); } catch (e) { return emitEnvelope(envelope('error', opsMeta('calibrate', meta), [readIssue(f, e)]), a.out, log, stdout); }
  }
  const r = await opsCalibrateLogRun(texts[0]!, a.net, texts[1]!, a);
  try {
    putOut(a.out, toJson(r.doc), stdout);
    if (r.netText !== undefined && a.netOut !== undefined) writeAtomic(a.netOut, r.netText);
  } catch (e) { log(`ops: результат не записан: ${e instanceof Error ? e.message : String(e)}`); return 3; }
  for (const w of r.doc.warnings) log(`ops: ⚠ ${w.text}`);
  const j = (r.doc.result as { journal?: JournalCal } | undefined)?.journal;
  if (j !== undefined) {
    for (const t of j.targets) log(`ops: цель ${t.metric} = ${t.target} ± ${t.tol} (n=${t.n}) — ${t.source}`);
    for (const c of j.check) log(`ops: отложенное окно ${c.window}: совпало ${c.matched} из ${c.total}${c.rows.filter((x) => !x.matched).map((x) => `; ${x.metric}: журнал ${x.journal}, модель ${+x.model.mean.toPrecision(4)}`).join('')}`);
  }
  log(`ops: calibrate --log — ${r.doc.status}${r.doc.errors.length > 0 ? `: ${r.doc.errors.map((e) => e.text).join(' | ')}` : ''}`);
  return r.doc.code === 0 ? 0 : r.doc.code;
}
