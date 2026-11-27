/**
 * File plumbing for the agent commands (`ops-more.ts` holds pure functions: text in, envelope out).
 * The envelope is always written when the path is known; without --out — to stdout. Exit code = `doc.code` (3 — not written).
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { opsExplain, opsCompare, opsDirections, opsDiff, opsReport, opsReadiness, opsVisits, envelope, opsMeta, issue, COMPARE_METRICS, type OpsDoc } from './ops-more.js';
import { toJson, writeAtomic, type OpsRunArgs } from './ops-run.js';
import { scenarioMetric, parseTagMetric, type CompareMetricId } from '../logic/scenarios.js';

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
      // "unreadable" is an input error, not an invalid model: code 2, status error (code 1 must not mean both);
      // the envelope has the file name and the OS code, no absolute path (the envelope goes to the agent and into contract examples)
      const why = (e as { code?: unknown }).code;
      return emit(envelope('error', opsMeta(a.cmd!, { file: basename(f) }), [issue('E_READ', `файл «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a, log, stdout);
    }
  }
  const [first] = inputs as [{ text: string; file: string }];
  switch (a.cmd) {
    case 'explain': return emit(await opsExplain(first.text, first.file, a, { levers: a.noLevers !== true, anonymize: a.anonymize === true }), a, log, stdout);
    case 'report': {
      // `--vs variant.json` — the "variant versus base" decision in the report (the `vs` field comes from parseOpsArgs)
      const vsFile = a.vs;
      if (vsFile === undefined) return emit(await opsReport(first.text, first.file, a), a, log, stdout);
      let vsText: string;
      try { vsText = readFileSync(vsFile, 'utf-8'); } catch (e) {
        const why = (e as { code?: unknown }).code;
        return emit(envelope('error', opsMeta('report', { file: basename(first.file), vs: basename(vsFile) }), [issue('E_READ', `файл варианта «${basename(vsFile)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a, log, stdout);
      }
      const doc = await opsReport(first.text, first.file, a, { text: vsText, file: vsFile });
      if (doc.result?.decision !== undefined) log(`ops: решение — ${doc.result.decision.robustness.headline}`);
      if (doc.result?.decision !== undefined) log(`ops: ${doc.result.decision.single.text}`);
      return emit(doc, a, log, stdout);
    }
    case 'readiness': {
      // --voi — value of information for the decision; the text goes to stderr, the envelope as always
      if (a.voi !== true) return emit(opsReadiness(first.text, first.file), a, log, stdout);
      const { opsReadinessVoi } = await import('./ops-voi.js');
      const doc = await opsReadinessVoi(inputs, a);
      for (const line of doc.result?.voi.text ?? []) log(`ops: ${line}`);
      return emit(doc, a, log, stdout);
    }
    case 'visits': {
      // --out is a FILE artefact (CSV), the envelope with metadata goes to stdout; with --out - the CSV travels inside the envelope (result.csv)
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
      // also tag:<tag> (flow with the exit tag) and tag:<tag>:time (lead time with the tag)
      if (a.metric !== undefined && !(COMPARE_METRICS as readonly string[]).includes(a.metric) && parseTagMetric(a.metric) === null) {
        return emit(envelope('error', opsMeta('compare'), [issue('E_ARGS', `--metric: ${COMPARE_METRICS.join(' | ')} | tag:<метка> | tag:<метка>:time, получено «${a.metric}»`)]), a, log, stdout);
      }
      const { metric, ...rest } = a;
      const doc = await opsCompare(inputs, { ...rest, ...(metric !== undefined ? { metric: metric as CompareMetricId } : {}) }, log); // time estimate goes to the log
      // unit of the numbers (for profit — the model currency)
      if (doc.result !== undefined) log(`ops: ${scenarioMetric(doc.result.metric).label} — в ${doc.result.unit}`);
      if (doc.result !== undefined) log(`ops: ${doc.result.materiality.text}`);
      if (doc.result !== undefined) log(`ops: ${doc.result.single.text}`); // whether it rests on a single assumption
      return emit(doc, a, log, stdout);
    }
    case 'directions': {
      if (a.metric !== undefined && !(COMPARE_METRICS as readonly string[]).includes(a.metric)) {
        return emit(envelope('error', opsMeta('directions'), [issue('E_ARGS', `--metric: ${COMPARE_METRICS.join(' | ')}, получено «${a.metric}»`)]), a, log, stdout);
      }
      const { metric, ...rest } = a;
      const doc = await opsDirections(first.text, first.file, { ...rest, ...(metric !== undefined ? { metric: metric as CompareMetricId } : {}) });
      // unit of the numbers — as in compare (for profit — the model currency)
      if (doc.result !== undefined) log(`ops: ${scenarioMetric(doc.result.metric).label} — в ${doc.result.unit}`);
      if (doc.result !== undefined) log(`ops: ${doc.result.materiality.text}`);
      return emit(doc, a, log, stdout);
    }
    default: return 2;
  }
}
