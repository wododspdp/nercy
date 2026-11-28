/**
 * `ops search` — search for variants over model levers under an objective and constraints, with a recommendation GATE.
 *
 *   ops search <net.json> [--metric m] [--budget n] [--slo-within t --slo-share p] [--finalists k]
 *        [--log journal.csv [--holdout share] [--unit sec|min|hour|ms]] [--gate-config gate.json]
 *        [--min-effect %] [--joint-budget n|all] [--R n] [--seed n] [--warmup t] [--horizon t] [--out f]
 *
 * Steps (logic/search.ts): backtest against the journal (same path as `ops backtest`) → screening of lever combinations
 * within the budget on a common seed → finalists through a fair `ops compare` on a NEW seed (materiality threshold,
 * abandoned, flip over ranges) → influence of inputs on the leader's gain → gate (threshold — `contract/search-gate.json`
 * or `--gate-config`). Gate not passed — variants are "hypotheses" and the output never says "recommend". The human
 * text is `result.text` (the CLI prints it to stderr).
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashSeed } from '@ops/core';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { outPathError, toJson, writeAtomic, opsBacktestRun, opsVariantApply, type OpsRunArgs } from './ops-run.js';
import { loadNet, opsCompare, COMPARE_METRICS, type CompareResult } from './ops-more.js';
import { exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { economicsOf } from '../logic/economics.js';
import { APPOINTMENT_METRIC, netTags, parseTagMetric, scenarioMetric, type CompareMetricId } from '../logic/scenarios.js';
import { FLIP_MAX_PARAMS, numWord, verdictWord } from '../logic/robustness.js';
import { comboText, type SloSpec } from '../logic/optimize.js';
import {
  classifyFinal, influenceOf, SEARCH_BUDGET_FALLBACK, isMeasured, parseGateConfig, pickFinalists, screenLevers, searchGate, verdictText,
  type BacktestEvidence, type FinalInput, type FinalRow, type GateResult, type InfluenceReport, type ScreenReport, type SearchGateConfig,
} from '../logic/search.js';

/** default gate config — in the repository next to the contract */
export const DEFAULT_GATE_CONFIG = fileURLToPath(new URL('../../../../contract/search-gate.json', import.meta.url));

export interface SearchArgs {
  file: string; out: string; metric?: string; budget?: number; slo?: SloSpec; finalists?: number;
  log?: string; holdout?: number; unit?: 'sec' | 'min' | 'hour' | 'ms'; gateConfig?: string;
  minEffect?: number; jointBudget?: number; R?: number; seed?: number; warmup?: number; horizon?: number;
}

export function parseSearchArgs(argv: readonly string[]): { ok: true; args: SearchArgs } | { ok: false; error: string; out?: string } {
  const rest = argv.slice(1);
  let out = '-';
  const pos: string[] = [];
  const s: Record<string, string> = {};
  const NUMS = new Set(['budget', 'slo-within', 'slo-share', 'finalists', 'holdout', 'min-effect', 'R', 'seed', 'warmup', 'horizon']);
  const STRS = new Set(['out', 'metric', 'log', 'unit', 'gate-config', 'joint-budget']);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const name = a.slice(2);
    if (!NUMS.has(name) && !STRS.has(name)) return { ok: false, error: `неизвестный флаг ${a}`, out };
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('--')) return { ok: false, error: `${a}: нет значения`, out };
    i++;
    if (s[name] !== undefined) return { ok: false, error: `${a} указан дважды`, out };
    s[name] = v;
    if (name === 'out') out = v;
  }
  const n: Record<string, number> = {};
  for (const k of NUMS) {
    if (s[k] === undefined) continue;
    const x = Number(s[k]);
    if (s[k]!.trim() === '' || !Number.isFinite(x)) return { ok: false, error: `--${k}: число, получено «${s[k]}»`, out };
    n[k] = x;
  }
  if (pos.length !== 1) return { ok: false, error: `ops search: нужен ровно один файл модели, получено ${pos.length}`, out };
  if ((n['slo-within'] === undefined) !== (n['slo-share'] === undefined)) return { ok: false, error: 'SLO задаётся парой: --slo-within <срок> --slo-share <доля>', out };
  if (n['slo-within'] !== undefined && !(n['slo-within'] > 0)) return { ok: false, error: '--slo-within: срок > 0', out };
  if (n['slo-share'] !== undefined && !(n['slo-share'] > 0 && n['slo-share'] <= 1)) return { ok: false, error: '--slo-share: доля в (0; 1]', out };
  if (n['budget'] !== undefined && !(n['budget'] >= 0)) return { ok: false, error: '--budget: ≥ 0 (цена рычагов в неделю)', out };
  for (const k of ['finalists', 'R'] as const) if (n[k] !== undefined && !(Number.isInteger(n[k]) && n[k]! >= (k === 'R' ? 2 : 1))) return { ok: false, error: `--${k}: целое ≥ ${k === 'R' ? 2 : 1}`, out };
  if (n['min-effect'] !== undefined && !(n['min-effect'] >= 0 && n['min-effect'] < 100)) return { ok: false, error: '--min-effect: 0…<100 (% от базы)', out };
  if (n['holdout'] !== undefined && s['log'] === undefined) return { ok: false, error: '--holdout — только с журналом --log', out };
  if (s['unit'] !== undefined && !['sec', 'min', 'hour', 'ms'].includes(s['unit'])) return { ok: false, error: '--unit: sec | min | hour | ms', out };
  let jointBudget: number | undefined;
  if (s['joint-budget'] !== undefined) {
    jointBudget = s['joint-budget'] === 'all' ? Infinity : Number(s['joint-budget']);
    if (s['joint-budget'].trim() === '' || !(jointBudget >= 0)) return { ok: false, error: '--joint-budget: число событий ≥ 0 или all', out };
  }
  return {
    ok: true,
    args: {
      file: pos[0]!, out,
      ...(s['metric'] !== undefined ? { metric: s['metric'] } : {}),
      ...(n['budget'] !== undefined ? { budget: n['budget'] } : {}),
      ...(n['slo-within'] !== undefined ? { slo: { within: n['slo-within'], share: n['slo-share']! } } : {}),
      ...(n['finalists'] !== undefined ? { finalists: n['finalists'] } : {}),
      ...(s['log'] !== undefined ? { log: s['log'] } : {}),
      ...(n['holdout'] !== undefined ? { holdout: n['holdout'] } : {}),
      ...(s['unit'] !== undefined ? { unit: s['unit'] as SearchArgs['unit'] } : {}),
      ...(s['gate-config'] !== undefined ? { gateConfig: s['gate-config'] } : {}),
      ...(n['min-effect'] !== undefined ? { minEffect: n['min-effect'] } : {}),
      ...(jointBudget !== undefined ? { jointBudget } : {}),
      ...(n['R'] !== undefined ? { R: n['R'] } : {}),
      ...(n['seed'] !== undefined ? { seed: n['seed'] } : {}),
      ...(n['warmup'] !== undefined ? { warmup: n['warmup'] } : {}),
      ...(n['horizon'] !== undefined ? { horizon: n['horizon'] } : {}),
    },
  };
}

export interface SearchResult {
  metric: CompareMetricId;
  metricLabel: string;
  unit: string;
  lowerIsBetter: boolean;
  gate: GateResult;
  gateConfig: string;
  screen: ScreenReport;
  influence: InfluenceReport | null;
  /** numbers whose ranges were used to check the finalists' verdict flip, and where each range comes from */
  flipSet: Array<{ path: string; lo: number; hi: number; basis: 'mark' | 'assumed-rel'; measured: boolean }>;
  /** finalists after the fair comparison on a new seed; empty — no finalists */
  final: FinalRow[];
  finalSeed: number | null;
  finalR: number | null;
  compareWarnings: string[];
  /** the chosen variant — only when the gate is passed; otherwise the field is absent */
  recommended?: { levers: string[]; cost: number; label: string };
  text: string[];
}

const fmt = (x: number): string => numWord(x).replace('.', ',');

/** Numbers for the flip check: the most influential (weight > 0), at most FLIP_MAX_PARAMS. Range — from marks; none — ±rel (assumption). */
function flipSetOf(base: SandboxNet, infl: InfluenceReport | null): SearchResult['flipSet'] {
  if (infl === null) return [];
  const out: SearchResult['flipSet'] = [];
  for (const it of infl.items) {
    if (out.length >= FLIP_MAX_PARAMS) break;
    if (!(it.weight > 0)) continue;
    const m = base.params?.[it.path];
    if (m?.lo !== undefined && m.hi !== undefined && m.lo < m.hi) out.push({ path: it.path, lo: m.lo, hi: m.hi, basis: 'mark', measured: it.measured });
    else if (!it.measured) out.push({ path: it.path, lo: it.lo, hi: it.hi, basis: 'assumed-rel', measured: false });
    // a measurement without a range — precision is not stated, nothing to flip with (shown in the output by influence weight)
  }
  return out;
}

/** Working copy for the comparison: ranges only on the chosen numbers (the flip checks exactly those); the model does not change. */
function withFlipRanges(net: SandboxNet, set: SearchResult['flipSet']): SandboxNet {
  const n = structuredClone(net);
  const params: NonNullable<SandboxNet['params']> = {};
  for (const [p, m] of Object.entries(n.params ?? {})) { const { lo: _lo, hi: _hi, ...rest } = m; params[p] = rest; }
  for (const x of set) params[x.path] = { ...(params[x.path] ?? { tag: 'assumed' }), lo: x.lo, hi: x.hi };
  if (Object.keys(params).length > 0) n.params = params;
  return n;
}

export async function opsSearch(text: string, file: string, a: SearchArgs, log: (s: string) => void = () => {}, readText: (p: string) => string = (p) => readFileSync(p, 'utf-8')): Promise<OpsDoc<SearchResult>> {
  const meta = opsMeta('search', { file: basename(file) });
  const l = loadNet(text);
  if (Array.isArray(l)) return envelope('invalid', meta, l);
  const net = l.net;
  const warnings: OpsIssue[] = [];
  // metric
  const known = [...COMPARE_METRICS, APPOINTMENT_METRIC.id] as string[];
  const metric = (a.metric ?? (net.costs?.revenuePerUnit !== undefined ? 'profit' : 'leadP95')) as CompareMetricId;
  const tm = parseTagMetric(metric);
  if (!known.includes(metric) && tm === null) return envelope('error', meta, [issue('E_ARGS', `--metric: ${known.join(' | ')} | tag:<метка> | tag:<метка>:time, получено «${metric}»`)]);
  if (tm !== null && !netTags(net).has(tm.tag)) return envelope('refused', meta, [issue('E_SEARCH', `--metric ${metric}: метки выхода «${tm.tag}» нет на рёбрах модели`)]);
  const def = scenarioMetric(metric);
  // gate config
  const gatePath = a.gateConfig ?? DEFAULT_GATE_CONFIG;
  let gateCfg: SearchGateConfig | { error: string };
  try { gateCfg = parseGateConfig(JSON.parse(readText(gatePath))); } catch (e) { gateCfg = { error: `конфиг гейта «${basename(gatePath)}» не прочитан (${e instanceof Error ? e.message : String(e)})` }; }
  // config not read — search budgets come from code (no second read of the file), the gate is closed
  const C = 'error' in gateCfg ? SEARCH_BUDGET_FALLBACK : gateCfg;
  if ('error' in gateCfg) warnings.push(warnIssue('E_GATE_CONFIG', `${gateCfg.error}; бюджеты поиска — встроенные, гейт закрыт`));
  const seed = a.seed ?? SANDBOX_DEFAULTS.seed;
  const warmup = a.warmup ?? SANDBOX_DEFAULTS.warmup;
  const horizon = a.horizon ?? SANDBOX_DEFAULTS.horizon;
  const economics = economicsOf(net);
  const budget = a.budget ?? net.optimize?.budget;
  const slo = a.slo ?? net.optimize?.slo;
  Object.assign(meta, { metric, seed, warmup, horizon, ...(budget !== undefined ? { budget } : {}), gateConfig: basename(gatePath) });

  // 1. backtest (before the comparison: both use the run store)
  let bt: BacktestEvidence | null = null;
  if (a.log !== undefined) {
    let csv: string;
    try { csv = readText(a.log); } catch (e) { return envelope('error', meta, [issue('E_READ', `журнал «${basename(a.log)}» не читается (${(e as { code?: unknown }).code ?? ''})`)]); }
    const btArgs = { cmd: 'backtest', net: file, out: '-', full: true, seed, warmup, ...(a.R !== undefined ? { replications: a.R } : {}), ...(a.unit !== undefined ? { unit: a.unit } : {}), ...(a.holdout !== undefined ? { holdout: a.holdout } : {}) } as OpsRunArgs;
    const r = await opsBacktestRun(text, csv, btArgs);
    if (r.code !== 0 || r.report === undefined) warnings.push(warnIssue('E_BACKTEST', `backtest не посчитан: ${r.error ?? '—'} — гейт не пройдёт`));
    else bt = { verdict: r.report.verdict, score: r.report.score, matched: r.report.matched, total: r.report.total, holdout: a.holdout !== undefined };
  }

  // 2. screening
  const R = a.R ?? C.screenR;
  const screen = screenLevers(net, { seed, R, warmup, horizon, metric, economics, ...(budget !== undefined ? { budget } : {}), ...(slo !== undefined ? { slo } : {}), maxFullCombos: C.maxFullCombos, eventBudget: C.eventBudget.screen });
  if ('refused' in screen) return envelope('refused', meta, [issue('E_SEARCH', screen.refused)], warnings);
  log(`ops search: скрининг — ${screen.search}, сочетаний ${screen.evals} из ${screen.planned} в бюджете, событий ${numWord(screen.events.spent)} из ${numWord(screen.events.budget)}`);
  const finalists = pickFinalists(screen, a.finalists ?? C.finalists);

  // 3. influence of inputs on the leader's gain (from screening)
  let infl: InfluenceReport | null = null;
  const influenceFor = (ids: string[]): InfluenceReport | string => {
    const lv = opsVariantApply(exportSandbox(net), ids);
    const ll = lv.netText === undefined ? null : loadNet(lv.netText);
    if (ll === null || Array.isArray(ll)) return `вариант «${comboText(ids)}» не собран: ${lv.errors.join('; ')}`;
    return influenceOf(net, ll.net, ids, { seed, R: Math.min(R, C.influenceR), warmup, horizon, metric, economics, rel: C.influenceRel, eventBudget: C.eventBudget.influence });
  };
  const leader = finalists[0];
  if (leader !== undefined) {
    const x = influenceFor(leader.levers);
    if (typeof x === 'string') return envelope('refused', meta, [issue('E_SEARCH', x)], warnings);
    infl = x;
  }

  // 4. finalists — a fair compare on a new seed, flip over the ranges of the most influential numbers
  const flipSet = flipSetOf(net, infl);
  let final: FinalInput[] = [];
  let finalSeed: number | null = null;
  let finalR: number | null = null;
  const compareWarnings: string[] = [];
  if (finalists.length > 0) {
    const work = withFlipRanges(net, flipSet);
    const workText = exportSandbox(work);
    const inputs = [{ text: workText, file: basename(file) }];
    for (const f of finalists) {
      const v = opsVariantApply(workText, f.levers);
      if (v.netText === undefined) return envelope('refused', meta, [issue('E_SEARCH', `вариант «${comboText(f.levers)}» не собран: ${v.errors.join('; ')}`)], warnings);
      inputs.push({ text: v.netText, file: comboText(f.levers) });
    }
    finalSeed = hashSeed(seed, 'u3p7-search-final');
    const cArgs = { cmd: 'compare', net: file, out: '-', full: false, seed: finalSeed, warmup, horizon, ...(a.R !== undefined ? { replications: a.R } : {}), ...(a.minEffect !== undefined ? { minEffect: a.minEffect } : {}), ...(a.jointBudget !== undefined ? { jointBudget: a.jointBudget } : {}), metric } as unknown as Omit<OpsRunArgs, 'metric'> & { metric: CompareMetricId };
    const cmp = await opsCompare(inputs, cArgs, (s) => log(s.replace(/^ops compare/, 'ops search (финал)')));
    if (cmp.status !== 'ok' || cmp.result === undefined) {
      return envelope(cmp.status === 'ok' ? 'refused' : cmp.status, meta, [...cmp.errors, issue('E_SEARCH', 'финальное сравнение не посчитано — вывода нет')], warnings);
    }
    const c: CompareResult = cmp.result;
    finalR = c.precision.reps;
    compareWarnings.push(...c.warnings);
    const rb = c.robustness;
    final = finalists.map((f, i) => {
      const id = `v${i + 1}`;
      const row = c.rows.find((x) => x.id === id)!;
      const flips = (rb.flips ?? []).filter((x) => x.variantId === id && x.flips).map((x) => {
        const e = x.edges.find((d) => d.flips)!;
        return { paths: [x.path], measured: isMeasured(net, x.path), text: `${x.path} = ${fmt(e.value)} (вилка ${fmt(x.lo)}…${fmt(x.hi)}, сейчас ${fmt(x.base)}) → «${verdictWord(e.verdict)}»` };
      });
      for (const p of rb.pairFlips ?? []) {
        if (p.variantId !== id) continue;
        flips.push({ paths: [...p.paths], measured: p.paths.every((x) => isMeasured(net, x)), text: `${p.paths[0]} = ${fmt(p.values[0])} и ${p.paths[1]} = ${fmt(p.values[1])} вместе → «${verdictWord(p.verdict)}»` });
      }
      const sh = (rb.verdictShare ?? []).find((v) => v.variantId === id);
      // what was NOT checked is named; an edge of a number from the set cannot be applied — robustness is not proven
      const notChecked = rb.notChecked.filter((x) => flipSet.some((s) => s.path === x.path)).map((x) => `${x.path}: ${x.why}`);
      const joint = rb.jointHolds === true ? 'и в сочетании' : rb.pairFlips === undefined && rb.verdictShare === undefined ? 'в сочетании — не проверено' : 'в сочетании — проверено не полностью (бюджет событий сочетаний)';
      const checked = flipSet.length === 0 ? 'переворачивать нечем — у влиятельных чисел нет вилок (у замеров без вилки точность не названа)' : `по одному вилки ${flipSet.length} самых влиятельных чисел вердикт не меняют; ${joint}`;
      return {
        levers: f.levers, cost: f.cost, label: comboText(f.levers), verdict: row.verdictWithLosses ?? row.verdict,
        mean: row.mean, diff: row.diff, ciLo: row.ciLo, ciHi: row.ciHi, flips, notChecked, checked,
        ...(sh !== undefined && sh.valid > 0 ? { share: { held: sh.held, valid: sh.valid } } : {}),
      };
    });
  }

  // 5. gate and classification
  // the gate uses the influence on THE variant being proposed (the screening leader may have dropped out in the final)
  const pick = classifyFinal(final, true, def.lowerIsBetter).find((r) => r.status === 'recommended');
  if (pick !== undefined && infl !== null && pick.levers.join('+') !== infl.leader.join('+')) {
    const x = influenceFor(pick.levers);
    if (typeof x !== 'string') infl = x;
  }
  const gate = searchGate(gateCfg, bt, infl);
  const rows = classifyFinal(final, gate.passed, def.lowerIsBetter);
  const rec = rows.find((r) => r.status === 'recommended');
  const result: SearchResult = {
    metric, metricLabel: def.label, unit: def.unit, lowerIsBetter: def.lowerIsBetter, gate, gateConfig: basename(gatePath), screen, influence: infl, flipSet,
    final: rows, finalSeed, finalR, compareWarnings,
    ...(rec !== undefined ? { recommended: { levers: rec.levers, cost: rec.cost, label: rec.label } } : {}),
    text: [],
  };
  result.text = searchText(result);
  return envelope('ok', meta, [], warnings, result);
}

const pct = (x: number): string => `${(x * 100).toFixed(0)} %`;

/** Human text. Gate not passed — not a single "recommend" (locked by a test). */
export function searchText(r: SearchResult): string[] {
  const out: string[] = [];
  const u = r.unit;
  const g = r.gate;
  out.push(g.passed
    ? `Гейт пройден: backtest ${g.backtest!.matched}/${g.backtest!.total}, доля измеренных (по влиянию) ${pct(g.measuredShare!)} ≥ ${pct(g.threshold!.minMeasuredShare)}.`
    : `Гейт НЕ пройден — варианты ниже только гипотезы для проверки, не вывод: ${g.reasons.join('; ')}.`);
  const s = r.screen;
  out.push(`Скрининг (${s.search}, «${r.metricLabel}», общий сид ${s.seed}, ${s.R} повторов): посчитано ${s.evals} из ${s.planned} сочетаний в бюджете${s.overBudget > 0 ? `, вне бюджета ${s.overBudget}` : ''}${s.notChecked.length > 0 ? `, не проверено ${s.notChecked.length}` : ''}; база ${fmt(s.base.mean)} ${u} [${fmt(s.base.lo)}; ${fmt(s.base.hi)}].`);
  for (const c of s.cut) out.push(`  ✗ SLO отсёк «${comboText(c.levers)}»: ${c.reason}`);
  if (r.final.length === 0) out.push('Ни одно сочетание в бюджете не лучше базы по скринингу — менять нечего (или задайте другие рычаги).');
  else out.push(`Финалисты — заново на новом сиде ${r.finalSeed} (${r.finalR} повторов), как ops compare: порог существенности, ушедшие, переворот по вилкам.`);
  for (const f of r.final) {
    const head = f.status === 'recommended' ? '★ рекомендую' : f.status === 'alternative' ? '· тоже годится' : f.status === 'hypothesis' ? '? гипотеза' : f.status === 'on-assumption' ? '⚠ на допущении' : '· без выигрыша';
    out.push(`${head}: «${f.label}» (цена ${fmt(f.cost)}/нед) — ${fmt(f.mean)} ${u}, разность с базой ${fmt(f.diff)} [${fmt(f.ciLo)}; ${fmt(f.ciHi)}], «${verdictText(f.verdict)}»; ${f.why}.`);
  }
  if (r.influence !== null) {
    const top = r.influence.items.slice(0, 5).filter((x) => x.weight > 0);
    if (top.length > 0) out.push(`Что двигает вывод (сдвиг выигрыша лидера при ±${Math.round(r.influence.rel * 100)} %): ${top.map((x) => `${x.path} ${pct(x.share)} (${x.measured ? 'замер' : 'не измерено'})`).join(', ')}.`);
  }
  if (r.flipSet.some((x) => x.basis === 'assumed-rel')) out.push(`Вилки для проверки переворота у неизмеренных без своей вилки — ДОПУЩЕНИЕ ±${Math.round((r.influence?.rel ?? 0) * 100)} %: ${r.flipSet.filter((x) => x.basis === 'assumed-rel').map((x) => x.path).join(', ')}.`);
  if (!g.passed && g.heaviestUnmeasured.length > 0) out.push(`Чтобы гейт открылся, замерить первым: ${g.heaviestUnmeasured.map((h) => h.path).join(', ')}.`);
  return out;
}

export async function opsSearchMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const emit = (doc: OpsDoc, out: string): number => {
    const json = toJson(doc);
    if (out === '-') stdout(json);
    else { try { writeAtomic(out, json); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; } }
    log(`ops: ops search — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
    return doc.code;
  };
  const p = parseSearchArgs(argv);
  if (!p.ok) return emit(envelope('error', opsMeta('search'), [issue('E_ARGS', p.error)]), p.out !== undefined && outPathError(p.out) === null ? p.out : '-');
  const a = p.args;
  const err = a.out === '-' ? null : outPathError(a.out);
  if (err !== null) return emit(envelope('error', opsMeta('search'), [issue('E_ARGS', err)]), '-');
  let text: string;
  try { text = readFileSync(a.file, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return emit(envelope('error', opsMeta('search', { file: basename(a.file) }), [issue('E_READ', `файл «${basename(a.file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a.out);
  }
  const doc = await opsSearch(text, a.file, a, log);
  for (const line of doc.result?.text ?? []) log(`ops: ${line}`);
  return emit(doc, a.out);
}
