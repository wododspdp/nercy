/**
 * `ops readiness <net> [variant.json…] --voi` — value of information for the decision (`logic/voi.ts`). The envelope
 * is the usual `ops readiness` (same numbers and fields) plus `result.voi`; the human text is `result.voi.text` (the
 * CLI prints it to stderr). Variants: files after the base (as in `ops compare`); without files — each model lever
 * (`net.levers`) one at a time, along the same path as `ops variant`. Neither — no fork, only the metric swing.
 */
import { basename } from 'node:path';
import { loadNet, opsReadiness, envelope, issue, type OpsDoc, type ReadinessResult } from './ops-more.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { economicsOf } from '../logic/economics.js';
import { applyLeversMarked } from '../logic/optimize.js';
import { COMPARE_METRICS, APPOINTMENT_METRIC, type CompareMetricId, type ScenarioSpec } from '../logic/scenarios.js';
import { COMPARE_MIN_EFFECT_PCT } from '../logic/materiality.js';
import { valueOfInformation, leverCostInModel, VOI_R, type VoiReport, type VoiCfg } from '../logic/voi.js';
import { leverCostsOfVariant } from './ops-onepager.js';
import type { OpsRunArgs } from './ops-run.js';
import { tr } from '@ops/core';

export type ReadinessVoiResult = ReadinessResult & { voi: VoiReport };

/** Default metric: profit for a model with revenue (a decision in money), otherwise p95 of time (as compare). */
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
    return envelope('error', doc.meta, [issue('E_ARGS', tr(`--metric: ${known.join(' | ')}, получено «${a.metric}»`, `--metric: ${known.join(' | ')}, got "${a.metric}"`))]) as OpsDoc<ReadinessVoiResult>;
  }
  const metric = (a.metric as CompareMetricId | undefined) ?? voiDefaultMetric(net);
  const specs: ScenarioSpec[] = [{ id: 'v0', label: basename(first.file), net, baseline: true }];
  let variantsFrom: 'files' | 'levers' | 'none' = 'none';
  // price of the variant's lever (per week) — goes into the profit decision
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
        specs.push({ id: `lever:${lv.id}`, label: tr(`рычаг «${lv.id}»${lv.label !== undefined ? ` (${lv.label})` : ''}`, `lever "${lv.id}"${lv.label !== undefined ? ` (${lv.label})` : ''}`), net: vnet });
        if (Number.isFinite(lv.cost)) leverCosts[`lever:${lv.id}`] = { label: `«${lv.id}»`, perWeek: lv.cost, inModel: leverCostInModel(net, vnet) };
      } catch (e) {
        doc.warnings.push({ code: 'E_LEVERS', level: 'warn', path: '/model/levers', paramId: lv.id, text: tr(`рычаг «${lv.id}» не применён: ${e instanceof Error ? e.message : String(e)}`, `lever "${lv.id}" is not applied: ${e instanceof Error ? e.message : String(e)}`) });
      }
    }
  }
  const seed = a.seed ?? SANDBOX_DEFAULTS.seed;
  const warmup = a.warmup ?? SANDBOX_DEFAULTS.warmup;
  const horizon = a.horizon ?? SANDBOX_DEFAULTS.horizon;
  const R = Math.max(2, Math.trunc(a.replications ?? VOI_R)); // meta holds the R that was actually computed
  Object.assign(doc.meta, { voi: true, ...(a.voiInterior !== undefined ? { voiInterior: a.voiInterior } : {}) , metric, seed, replications: R, warmup, horizon, variants: variantsFrom, ...(inputs.length > 1 ? { files: inputs.map((x) => basename(x.file)) } : {}) });
  const v = valueOfInformation(specs, {
    seed, R, warmup, horizon, metric, economics: economicsOf(net), minEffectPct: a.minEffect ?? COMPARE_MIN_EFFECT_PCT, eventBudget: Infinity,
    ...(a.voiInterior !== undefined ? { interior: a.voiInterior } : {}),
    minEffectFrom: a.minEffect !== undefined ? 'flag' : 'config', ...(Object.keys(leverCosts).length > 0 ? { leverCosts } : {}),
  });
  if ('refused' in v) return envelope('refused', doc.meta, [issue('E_VOI', v.refused)]) as OpsDoc<ReadinessVoiResult>;
  doc.result = { ...doc.result, voi: v };
  return doc;
}
