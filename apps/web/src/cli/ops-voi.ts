/**
 * U2-П1: `ops readiness <net> [вариант.json…] --voi` — ценность информации по решению (`logic/voi.ts`). Конверт —
 * прежний `ops readiness` (числа и поля те же) плюс `result.voi`; человеческий текст — `result.voi.text` (CLI печатает
 * его в stderr). Варианты: файлы после базы (как у `ops compare`); без файлов — каждый рычаг модели (`net.levers`)
 * по одному, тем же путём, что `ops variant`. Нет ни того ни другого — развилки нет, только размах метрики.
 */
import { basename } from 'node:path';
import { loadNet, opsReadiness, envelope, issue, type OpsDoc, type ReadinessResult } from './ops-more.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { economicsOf } from '../logic/economics.js';
import { applyLeversMarked } from '../logic/optimize.js';
import { COMPARE_METRICS, APPOINTMENT_METRIC, type CompareMetricId, type ScenarioSpec } from '../logic/scenarios.js';
import { COMPARE_MIN_EFFECT_PCT } from '../logic/materiality.js';
import { valueOfInformation, leverCostInModel, VOI_R, type VoiReport, type VoiCfg } from '../logic/voi.js';
import { leverCostsOfVariant } from './ops-onepager.js'; // U3-П1 (Б-702)
import type { OpsRunArgs } from './ops-run.js';

export type ReadinessVoiResult = ReadinessResult & { voi: VoiReport };

/** Метрика по умолчанию: у модели с выручкой — прибыль (решение в деньгах), иначе p95 времени (как compare). */
export function voiDefaultMetric(net: { costs?: { revenuePerUnit?: number } }): CompareMetricId {
  return net.costs?.revenuePerUnit !== undefined ? 'profit' : 'leadP95';
}

export async function opsReadinessVoi(inputs: ReadonlyArray<{ text: string; file: string }>, a: OpsRunArgs): Promise<OpsDoc<ReadinessVoiResult>> {
  const first = inputs[0]!;
  const doc = opsReadiness(first.text, first.file) as OpsDoc<ReadinessVoiResult>;
  if (doc.status !== 'ok' || doc.result === undefined) return doc;
  const l = loadNet(first.text);
  if (Array.isArray(l)) return doc;
  const net = l.net;
  const known = [...COMPARE_METRICS.map((m) => m.id), APPOINTMENT_METRIC.id] as string[];
  if (a.metric !== undefined && !known.includes(a.metric)) {
    return envelope('error', doc.meta, [issue('E_ARGS', `--metric: ${known.join(' | ')}, получено «${a.metric}»`)]) as OpsDoc<ReadinessVoiResult>;
  }
  const metric = (a.metric as CompareMetricId | undefined) ?? voiDefaultMetric(net);
  const specs: ScenarioSpec[] = [{ id: 'v0', label: basename(first.file), net, baseline: true }];
  let variantsFrom: 'files' | 'levers' | 'none' = 'none';
  // U3-П1 (Б-702): цена рычага варианта (в неделю) — в решение по прибыли
  const leverCosts: Record<string, NonNullable<VoiCfg['leverCosts']>[string]> = {};
  if (inputs.length > 1) {
    variantsFrom = 'files';
    for (const [i, x] of inputs.slice(1).entries()) {
      const v = loadNet(x.text);
      if (Array.isArray(v)) return envelope('invalid', doc.meta, v.map((e) => ({ ...e, path: `/${i + 1}${e.path === '/' ? '' : e.path}`, text: `${basename(x.file)}: ${e.text}` }))) as OpsDoc<ReadinessVoiResult>;
      specs.push({ id: `v${i + 1}`, label: basename(x.file), net: v.net });
      const lc = leverCostsOfVariant(x.text, x.file, net, v.net);
      if (lc !== null) leverCosts[`v${i + 1}`] = { label: `«${basename(x.file)}»`, perWeek: lc, inModel: leverCostInModel(net, v.net) };
    }
  } else if ((net.levers ?? []).length > 0) {
    variantsFrom = 'levers';
    for (const lv of net.levers!) {
      try {
        const vnet = applyLeversMarked(net, [lv.id], 'variant');
        specs.push({ id: `lever:${lv.id}`, label: `рычаг «${lv.id}»${lv.label !== undefined ? ` (${lv.label})` : ''}`, net: vnet });
        if (Number.isFinite(lv.cost)) leverCosts[`lever:${lv.id}`] = { label: `«${lv.id}»`, perWeek: lv.cost, inModel: leverCostInModel(net, vnet) }; // U3-П1
      } catch (e) {
        doc.warnings.push({ code: 'E_LEVERS', level: 'warn', path: '/model/levers', paramId: lv.id, text: `рычаг «${lv.id}» не применён: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
  }
  const seed = a.seed ?? SANDBOX_DEFAULTS.seed;
  const warmup = a.warmup ?? SANDBOX_DEFAULTS.warmup;
  const horizon = a.horizon ?? SANDBOX_DEFAULTS.horizon;
  const R = Math.max(2, Math.trunc(a.replications ?? VOI_R)); // ревью U2-П1 (п.7): meta — то R, что посчитано
  Object.assign(doc.meta, { voi: true, ...(a.voiInterior !== undefined ? { voiInterior: a.voiInterior } : {}) /* U3-П2 */, metric, seed, replications: R, warmup, horizon, variants: variantsFrom, ...(inputs.length > 1 ? { files: inputs.map((x) => basename(x.file)) } : {}) });
  const v = valueOfInformation(specs, {
    seed, R, warmup, horizon, metric, economics: economicsOf(net), minEffectPct: a.minEffect ?? COMPARE_MIN_EFFECT_PCT, eventBudget: Infinity,
    ...(a.voiInterior !== undefined ? { interior: a.voiInterior } : {}), // U3-П2 (Б-703)
    minEffectFrom: a.minEffect !== undefined ? 'flag' : 'config', ...(Object.keys(leverCosts).length > 0 ? { leverCosts } : {}), // U3-П1
  });
  if ('refused' in v) return envelope('refused', doc.meta, [issue('E_VOI', v.refused)]) as OpsDoc<ReadinessVoiResult>;
  doc.result = { ...doc.result, voi: v };
  return doc;
}
