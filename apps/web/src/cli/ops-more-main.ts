/**
 * П1.5: файловая обвязка команд агента (`ops-more.ts` — чистые функции: текст на вход, конверт на выход).
 * Конверт пишется всегда, когда известен путь; без --out — в stdout. Код выхода = `doc.code` (3 — не записан).
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { opsExplain, opsCompare, opsDirections, opsDiff, opsReport, opsReadiness, opsVisits, envelope, opsMeta, issue, COMPARE_METRICS, type OpsDoc } from './ops-more.js';
import { toJson, writeAtomic, type OpsRunArgs } from './ops-run.js';
import { scenarioMetric, parseTagMetric, type CompareMetricId } from '../logic/scenarios.js'; // U3-П7: parseTagMetric

function emit(doc: OpsDoc, a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): number {
  const json = toJson(doc as never);
  if (a.out === '-') stdout(json);
  else {
    try { writeAtomic(a.out, json); } catch (e) { log(`ops: результат не записан в ${a.out}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
  }
  log(`ops: ${doc.meta.tool} — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
  return doc.code;
}

export async function opsMoreMain(a: OpsRunArgs, log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const files = a.nets ?? [a.net];
  const inputs: Array<{ text: string; file: string }> = [];
  for (const f of files) {
    try { inputs.push({ text: readFileSync(f, 'utf-8'), file: f }); } catch (e) {
      // «не читается» — ошибка входа, а не невалидная модель: код 2, статус error (Б-12: код 1 больше не значит и то и другое)
      // в конверте — имя файла и код ОС, без абсолютного пути (конверт уходит агенту и в примеры контракта)
      const why = (e as { code?: unknown }).code;
      return emit(envelope('error', opsMeta(a.cmd!, { file: basename(f) }), [issue('E_READ', `файл «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a, log, stdout);
    }
  }
  const [first] = inputs as [{ text: string; file: string }];
  switch (a.cmd) {
    case 'explain': return emit(await opsExplain(first.text, first.file, a, { levers: a.noLevers !== true, anonymize: a.anonymize === true }), a, log, stdout);
    case 'report': {
      // Б-40: `--vs вариант.json` — решение «вариант против базы» в отчёте (поле `vs` — из parseOpsArgs)
      const vsFile = a.vs;
      if (vsFile === undefined) return emit(await opsReport(first.text, first.file, a), a, log, stdout);
      let vsText: string;
      try { vsText = readFileSync(vsFile, 'utf-8'); } catch (e) {
        const why = (e as { code?: unknown }).code;
        return emit(envelope('error', opsMeta('report', { file: basename(first.file), vs: basename(vsFile) }), [issue('E_READ', `файл варианта «${basename(vsFile)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a, log, stdout);
      }
      const doc = await opsReport(first.text, first.file, a, { text: vsText, file: vsFile });
      if (doc.result?.decision !== undefined) log(`ops: решение — ${doc.result.decision.robustness.headline}`);
      if (doc.result?.decision !== undefined) log(`ops: ${doc.result.decision.single.text}`); // U3-П1
      return emit(doc, a, log, stdout);
    }
    case 'readiness': {
      // U2-P1: --voi — ценность информации по решению; текст — в stderr, конверт — как всегда
      if (a.voi !== true) return emit(opsReadiness(first.text, first.file), a, log, stdout);
      const { opsReadinessVoi } = await import('./ops-voi.js');
      const doc = await opsReadinessVoi(inputs, a);
      for (const line of doc.result?.voi.text ?? []) log(`ops: ${line}`);
      return emit(doc, a, log, stdout);
    }
    case 'visits': {
      // Б-304: --out — ФАЙЛ-артефакт (CSV), конверт с метаданными — в stdout; при --out - CSV едет в конверте (result.csv)
      const doc = await opsVisits(first.text, first.file, a);
      if (doc.status === 'ok' && a.out !== '-' && doc.result !== undefined) {
        const { csv, ...rest } = doc.result;
        try { writeAtomic(a.out, csv ?? ''); } catch (e) { log(`ops: журнал не записан в ${a.out}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
        doc.result = { ...rest, out: basename(a.out) };
        log(`ops: журнал визитов модели → ${a.out} (${rest.rep === null ? `все ${rest.replications} повтор(ов), колонка «повтор»` : `повтор ${rest.rep} из ${rest.replications}`})`);
      }
      return emit(doc, { ...a, out: '-' }, log, stdout);
    }
    case 'diff': return emit(opsDiff(inputs[0]!, inputs[1]!), a, log, stdout);
    case 'compare': {
      // U3-П7 (Б-824): + tag:<метка> (поток с меткой выхода) и tag:<метка>:time (время прохода с меткой)
      if (a.metric !== undefined && !(COMPARE_METRICS as readonly string[]).includes(a.metric) && parseTagMetric(a.metric) === null) {
        return emit(envelope('error', opsMeta('compare'), [issue('E_ARGS', `--metric: ${COMPARE_METRICS.join(' | ')} | tag:<метка> | tag:<метка>:time, получено «${a.metric}»`)]), a, log, stdout);
      }
      const { metric, ...rest } = a;
      const doc = await opsCompare(inputs, { ...rest, ...(metric !== undefined ? { metric: metric as CompareMetricId } : {}) }, log); // U2-П8 (Б-840): оценка времени в лог
      // Б-413: единица чисел (у прибыли — валюта модели)
      if (doc.result !== undefined) log(`ops: ${scenarioMetric(doc.result.metric).label} — в ${doc.result.unit}`);
      if (doc.result !== undefined) log(`ops: ${doc.result.materiality.text}`);
      if (doc.result !== undefined) log(`ops: ${doc.result.single.text}`); // U3-П1: держится ли на одном допущении
      return emit(doc, a, log, stdout);
    }
    case 'directions': {
      if (a.metric !== undefined && !(COMPARE_METRICS as readonly string[]).includes(a.metric)) {
        return emit(envelope('error', opsMeta('directions'), [issue('E_ARGS', `--metric: ${COMPARE_METRICS.join(' | ')}, получено «${a.metric}»`)]), a, log, stdout);
      }
      const { metric, ...rest } = a;
      const doc = await opsDirections(first.text, first.file, { ...rest, ...(metric !== undefined ? { metric: metric as CompareMetricId } : {}) });
      // Б-425: единица чисел — как у compare (у прибыли — валюта модели)
      if (doc.result !== undefined) log(`ops: ${scenarioMetric(doc.result.metric).label} — в ${doc.result.unit}`);
      if (doc.result !== undefined) log(`ops: ${doc.result.materiality.text}`);
      return emit(doc, a, log, stdout);
    }
    default: return 2;
  }
}
