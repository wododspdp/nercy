/**
 * `ops agent-step` — "put an AI agent on step X": a model variant (`logic/agent-step.ts`) against the base using the
 * same comparison as `ops compare` (time — the metric; money — profit, if the model has prices), an honest verdict
 * and a list of which agent numbers are assumptions (not measured) and which are measurements.
 *
 *   ops agent-step <net.json> --step X --speed k [--cv c] [--shape lognormal|gamma|weibull] [--parallel n]
 *        [--escalate p] [--handoff t] [--rework q] [--cost c] [--slot-rate r] [--people n]
 *        [--measured speed,escalate,…] [--range key=min..max]… [--metric m] [--min-effect %]
 *        [--harder k] [--agent-hours from..to|step] [--mixed]   (--harder: escalated jobs are harder than average;
 *        --agent-hours: the agent works set hours; --mixed: the agent next to the people of a pool step — mixed
 *        dispatch, the agent keeps its own speed and spread)
 *        [--variant-out f.json] [--out f] [--R n] [--seed n] [--warmup t] [--horizon t]
 *
 * `--slot-rate` — rate of ONE agent slot per time unit; payroll is × `--parallel` (5 slots at 4.11 = 20.55 per unit).
 * Ranges (`--range`) answer "does the verdict hold": each agent number, one at a time, at min and at max (same seed
 * and window; min(R, 30) replications), with a time and money verdict at each edge. Without ranges it says "not checked".
 * The envelope is the shared one (`envelope.ts`); `--variant-out` writes the variant as a 0.x designer file (read by all commands).
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { outPathError, toJson, writeAtomic, type OpsRunArgs } from './ops-run.js';
import { loadNet, opsCompare, COMPARE_METRICS, type CompareResult } from './ops-more.js';
import { exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { useSandboxStore, SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { scenarioReport, scenarioMetric, materialVerdict, type CompareMetricId, type MaterialVerdict } from '../logic/scenarios.js';
import { COMPARE_MIN_EFFECT_PCT } from '../logic/materiality.js';
import { FLIP_EDGE_R, verdictWord } from '../logic/robustness.js';
import {
  agentStepVariant, agentStepVerdict, withAgentNumber, AGENT_NUM_KEYS, AGENT_NUM_LABEL,
  type AgentNumKey, type AgentNumber, type AgentPerRequest, type AgentStepSpec,
} from '../logic/agent-step.js';

/** flag name → agent number key */
const FLAG_KEY: Record<string, AgentNumKey> = {
  speed: 'speed', cv: 'cv', parallel: 'parallel', escalate: 'escalateShare', handoff: 'handoff', rework: 'reworkShare', cost: 'costPerCall',
  harder: 'escalatedHarder', // U3-П13 (Б-742)
};
const KEY_FLAG = Object.fromEntries(Object.entries(FLAG_KEY).map(([f, k]) => [k, f])) as Record<AgentNumKey, string>;

export interface AgentStepArgs {
  file: string; spec: AgentStepSpec; metric: CompareMetricId; out: string; variantOut?: string;
  seed?: number; R?: number; warmup?: number; horizon?: number; minEffect?: number;
}

export function parseAgentStepArgs(argv: readonly string[]): { ok: true; args: AgentStepArgs } | { ok: false; error: string; out?: string } {
  const rest = argv.slice(1);
  let out = '-';
  const pos: string[] = [];
  const nums: Record<string, number> = {};
  const ranges: Partial<Record<AgentNumKey, [number, number]>> = {};
  let step: string | undefined;
  let shape: string | undefined;
  let metric: string | undefined;
  let variantOut: string | undefined;
  let measured: AgentNumKey[] | undefined;
  let agentHours: AgentStepSpec['agentHours'];
  let mixed = false;
  const NUMS = new Set(['speed', 'cv', 'parallel', 'escalate', 'handoff', 'rework', 'cost', 'slot-rate', 'people', 'seed', 'R', 'warmup', 'horizon', 'min-effect', 'harder']);
  const seen = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    if (a === '--mixed') { if (seen.has('mixed')) return { ok: false, error: '--mixed указан дважды', out }; seen.add('mixed'); mixed = true; continue; } // takes no value
    const name = a.slice(2);
    const v = rest[i + 1];
    if (v === undefined || (v.startsWith('--') && name !== 'range')) return { ok: false, error: `${a}: нет значения`, out };
    i++;
    if (name !== 'range') {
      if (seen.has(name)) return { ok: false, error: `${a} указан дважды`, out };
      seen.add(name);
    }
    if (name === 'out') out = v;
    else if (name === 'step') step = v;
    else if (name === 'shape') shape = v;
    else if (name === 'metric') metric = v;
    else if (name === 'variant-out') variantOut = v;
    else if (name === 'agent-hours') {
      if (v === 'step') agentHours = 'step';
      else {
        const g = /^(\d+(?:\.\d+)?)\.\.(\d+(?:\.\d+)?)$/.exec(v);
        if (g === null) return { ok: false, error: `--agent-hours: с..до (например 9..18) или step (как у людей шага); получено «${v}»`, out };
        agentHours = [Number(g[1]), Number(g[2])];
      }
    }
    else if (name === 'measured') {
      const keys = v.split(',').map((x) => x.trim());
      const bad = keys.filter((k) => FLAG_KEY[k] === undefined);
      if (bad.length > 0) return { ok: false, error: `--measured: ${Object.keys(FLAG_KEY).join(',')}; неизвестно «${bad.join(', ')}»`, out };
      measured = keys.map((k) => FLAG_KEY[k]!);
    } else if (name === 'range') {
      const g = /^([a-z]+)=(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)$/.exec(v);
      const key = g === null ? undefined : FLAG_KEY[g[1]!];
      if (g === null || key === undefined) return { ok: false, error: `--range: ключ=мин..макс, ключ — ${Object.keys(FLAG_KEY).join(' | ')}; получено «${v}»`, out };
      if (ranges[key] !== undefined) return { ok: false, error: `--range ${g[1]} указан дважды`, out };
      ranges[key] = [Number(g[2]), Number(g[3])];
    } else if (NUMS.has(name)) {
      const x = Number(v);
      if (v.trim() === '' || !Number.isFinite(x)) return { ok: false, error: `${a}: число, получено «${v}»`, out };
      nums[name] = x;
    } else return { ok: false, error: `неизвестный флаг ${a}`, out };
  }
  if (pos.length !== 1) return { ok: false, error: 'ops agent-step: нужен ровно один файл модели', out };
  if (step === undefined) return { ok: false, error: 'ops agent-step: --step <id шага> обязателен', out };
  if (nums['speed'] === undefined) return { ok: false, error: 'ops agent-step: --speed обязателен (во сколько раз агент быстрее людей шага; не знаете — это и есть первое число для пилота)', out };
  if (shape !== undefined && shape !== 'lognormal' && shape !== 'gamma' && shape !== 'weibull') return { ok: false, error: `--shape: lognormal | gamma | weibull, получено «${shape}»`, out };
  if (metric !== undefined && !(COMPARE_METRICS as readonly string[]).includes(metric)) return { ok: false, error: `--metric: ${COMPARE_METRICS.join(' | ')}, получено «${metric}»`, out };
  if (metric === 'profit') return { ok: false, error: '--metric profit не нужен: прибыль сравнивается всегда, когда в модели есть цены; --metric — метрика времени/потока', out };
  for (const k of ['R', 'parallel', 'people'] as const) if (nums[k] !== undefined && !(Number.isInteger(nums[k]) && nums[k]! >= 1)) return { ok: false, error: `--${k}: целое ≥ 1`, out };
  const me = nums['min-effect'];
  if (me !== undefined && !(me >= 0 && me < 100)) return { ok: false, error: '--min-effect: 0…<100 (% от базы)', out };
  const spec: AgentStepSpec = {
    step, speed: nums['speed'],
    ...(nums['cv'] !== undefined ? { cv: nums['cv'] } : {}),
    ...(shape !== undefined ? { shape: shape as AgentStepSpec['shape'] } : {}),
    ...(nums['parallel'] !== undefined ? { parallel: nums['parallel'] } : {}),
    ...(nums['escalate'] !== undefined ? { escalateShare: nums['escalate'] } : {}),
    ...(nums['handoff'] !== undefined ? { handoff: nums['handoff'] } : {}),
    ...(nums['rework'] !== undefined ? { reworkShare: nums['rework'] } : {}),
    ...(nums['cost'] !== undefined ? { costPerCall: nums['cost'] } : {}),
    ...(nums['slot-rate'] !== undefined ? { slotRate: nums['slot-rate'] } : {}),
    ...(nums['people'] !== undefined ? { people: nums['people'] } : {}),
    ...(measured !== undefined ? { measured } : {}),
    ...(Object.keys(ranges).length > 0 ? { ranges } : {}),
    ...(nums['harder'] !== undefined ? { escalatedHarder: nums['harder'] } : {}),
    ...(agentHours !== undefined ? { agentHours } : {}),
    ...(mixed ? { mixed: true } : {}), // U3-П13 (Б-740)
  };
  return {
    ok: true,
    args: {
      file: pos[0]!, spec, metric: (metric ?? 'leadP95') as CompareMetricId, out,
      ...(variantOut !== undefined ? { variantOut } : {}),
      ...(nums['seed'] !== undefined ? { seed: nums['seed'] } : {}),
      ...(nums['R'] !== undefined ? { R: nums['R'] } : {}),
      ...(nums['warmup'] !== undefined ? { warmup: nums['warmup'] } : {}),
      ...(nums['horizon'] !== undefined ? { horizon: nums['horizon'] } : {}),
      ...(me !== undefined ? { minEffect: me } : {}),
    },
  };
}

/** why there is no money conclusion when the step's people have no rates */
export const MONEY_TRAINING_WHY = 'по деньгам вывода нет: ставки людей шага не заданы (rate) — ФОТ по учебной ставке людей (цена прибора), прибыль только справочно (money); задайте rate людей шага';

/** whether the model has money (prices, revenue, people rates) — otherwise profit would be computed from training prices */
export const hasMoney = (net: SandboxNet): boolean => net.costs !== undefined
  || net.stations.some((s) => s.rate !== undefined) || (net.resources ?? []).some((r) => r.rate !== undefined);

export interface AgentEdge { key: AgentNumKey; side: 'lo' | 'hi'; value: number; time: MaterialVerdict | 'refused'; money: MaterialVerdict | 'refused' | null; why?: string }

export interface AgentStepResult {
  step: string;
  peopleStep: string | null;
  removedPeople: string[];
  verdict: string;
  /** time comparison (metric) — "base / agent on the step" rows as in `ops compare` */
  time: Pick<CompareResult, 'metric' | 'rows' | 'unit' | 'materiality' | 'robustness'>;
  /** by profit; null — the model has no prices */
  money: Pick<CompareResult, 'metric' | 'rows' | 'unit'> | null;
  numbers: AgentNumber[];
  /** agent number keys that are assumptions */
  assumed: AgentNumKey[];
  assumptions: string[];
  perRequest: AgentPerRequest;
  /** range edges of the agent numbers; no ranges — empty, and `edgesNote` says it was not checked */
  edges: AgentEdge[];
  edgesNote: string;
  variantOut?: string;
}

/** Variant against base: time (metric) + money (profit, if prices exist) + range edges of the agent numbers. */
export async function opsAgentStep(text: string, a: AgentStepArgs): Promise<OpsDoc<AgentStepResult>> {
  const meta = opsMeta('agent-step', { file: basename(a.file), step: a.spec.step, metric: a.metric });
  const l = loadNet(text);
  if (Array.isArray(l)) return envelope('invalid', meta, l);
  const base = l.net;
  const v = agentStepVariant(base, a.spec);
  if (typeof v === 'string') return envelope('refused', meta, [issue('E_AGENT_STEP', v, '/model/stations', 'contract/recipes.md «Агент на шаг X: ops agent-step»')]);
  const runArgs: Omit<OpsRunArgs, 'metric'> = {
    net: a.file, out: '-', full: false,
    ...(a.seed !== undefined ? { seed: a.seed } : {}), ...(a.R !== undefined ? { replications: a.R } : {}),
    ...(a.warmup !== undefined ? { warmup: a.warmup } : {}), ...(a.horizon !== undefined ? { horizon: a.horizon } : {}),
    ...(a.minEffect !== undefined ? { minEffect: a.minEffect } : {}),
  };
  const inputs = [{ file: 'база', text: exportSandbox(base) }, { file: `агент на «${a.spec.step}»`, text: exportSandbox(v.variant) }];
  const tdoc = await opsCompare(inputs, { ...runArgs, metric: a.metric });
  if (tdoc.status !== 'ok') return { ...tdoc, meta: { ...tdoc.meta, ...meta, tool: 'ops agent-step' } } as OpsDoc<AgentStepResult>;
  const warnings: OpsIssue[] = [...tdoc.warnings];
  const money = hasMoney(base);
  let mdoc: OpsDoc<CompareResult> | null = null;
  if (money) {
    mdoc = await opsCompare(inputs, { ...runArgs, metric: 'profit' });
    if (mdoc.status !== 'ok') return { ...mdoc, meta: { ...mdoc.meta, ...meta, tool: 'ops agent-step' } } as OpsDoc<AgentStepResult>;
  } else if (a.spec.costPerCall !== undefined || a.spec.slotRate !== undefined) {
    warnings.push(warnIssue('E_AGENT_STEP', 'цена агента задана, но в модели нет денег людей (costs, ставки) — прибыль не сравнивалась: сравнивать не с чем'));
  }
  const t = tdoc.result!;
  const m = mdoc?.result ?? null;
  const assumed = v.numbers.filter((x) => x.status === 'assumed').map((x) => x.key);
  // the step's people have no rates — payroll uses the training server price: the money verdict is conditional, say so
  const stX = base.stations.find((x) => x.id === a.spec.step)!;
  const ratesKnown = stX.staffedBy === 'pool'
    ? (base.resources ?? []).filter((r) => r.skills[a.spec.step] !== undefined).every((r) => r.rate !== undefined)
    : stX.rate !== undefined;
  const assumptions = [...v.assumptions];
  if (money && !ratesKnown) assumptions.push('ставки людей шага не заданы (rate) — их ФОТ в прибыли по учебной цене прибора; денежный вердикт условен');
  // no people rates — NO money verdict is issued from the training server price (refusal with a reason):
  // the verdict is by time, profit is informational in `money`; money at range edges does not change the verdict
  const moneyHonest = money && ratesKnown;
  const verdict = agentStepVerdict({ verdict: t.rows[1]!.verdict as MaterialVerdict, metric: scenarioMetric(a.metric).label },
    m === null || !moneyHonest ? null : { verdict: m.rows[1]!.verdict as MaterialVerdict }, assumed.map((k) => `--${KEY_FLAG[k]}`),
    money && !ratesKnown ? MONEY_TRAINING_WHY : undefined);

  // range edges of the agent numbers — one at a time, both edges; same seed and window, min(R, 30) replications
  const edges: AgentEdge[] = [];
  const ranged = AGENT_NUM_KEYS.filter((k) => a.spec.ranges?.[k] !== undefined);
  if (ranged.length > 0) {
    const st = useSandboxStore.getState();
    const mainR = Number(tdoc.meta['replications'] ?? FLIP_EDGE_R);
    const cfg = { seed: a.seed ?? SANDBOX_DEFAULTS.seed, R: Math.min(mainR, FLIP_EDGE_R), warmup: a.warmup ?? SANDBOX_DEFAULTS.warmup, horizon: a.horizon ?? SANDBOX_DEFAULTS.horizon, economics: st.economics, eventBudget: Infinity };
    const minEffect = a.minEffect ?? COMPARE_MIN_EFFECT_PCT;
    const judge = (net: SandboxNet, metric: CompareMetricId): MaterialVerdict => {
      const r = scenarioReport([{ id: 'b', label: 'база', net: base, baseline: true }, { id: 'v', label: 'агент', net }], { ...cfg, metric });
      const row = r.rows.find((x) => x.id === 'v')!;
      return materialVerdict(row.verdict as never, row.diff, r.rows.find((x) => x.id === 'b')!.mean, minEffect).verdict;
    };
    // like verdictFlips: when "as is" on reduced replications gives a different verdict than the main comparison, the
    // edges run on full R — otherwise "holds" would refer to a verdict the user never saw
    const mainV = [t.rows[1]!.verdict, m?.rows[1]!.verdict ?? null];
    if (cfg.R < mainR && (judge(v.variant, a.metric) !== mainV[0] || (money && judge(v.variant, 'profit') !== mainV[1]))) cfg.R = mainR;
    for (const k of ranged) {
      for (const side of ['lo', 'hi'] as const) {
        const value = a.spec.ranges![k]![side === 'lo' ? 0 : 1];
        const ev = agentStepVariant(base, withAgentNumber(a.spec, k, value));
        if (typeof ev === 'string') { edges.push({ key: k, side, value, time: 'refused', money: money ? 'refused' : null, why: ev }); continue; }
        edges.push({ key: k, side, value, time: judge(ev.variant, a.metric), money: money ? judge(ev.variant, 'profit') : null });
      }
    }
  }
  const mainT = t.rows[1]!.verdict;
  const mainM = moneyHonest ? m?.rows[1]!.verdict ?? null : null; // money at the training price does not judge the edges
  // an edge where the variant cannot be built is NOT a verdict flip: "edge not checked: reason"
  const w = (x: MaterialVerdict | 'refused'): string => (x === 'refused' ? 'вариант не собирается' : verdictWord(x));
  const checked = edges.filter((e) => e.time !== 'refused');
  const unchecked = edges.filter((e) => e.time === 'refused');
  const flips = checked.filter((e) => e.time !== mainT || (mainM !== null && e.money !== mainM));
  const edgeName = (e: AgentEdge): string => `${AGENT_NUM_LABEL[e.key]} = ${e.value}`;
  const tail = unchecked.length === 0 ? '' : `; края не проверены: ${unchecked.map((e) => `${edgeName(e)} (${e.why})`).join('; ')}`;
  const checkedKeys = [...new Set(checked.map((e) => e.key))];
  const edgesNote = ranged.length === 0
    ? `не проверено: у чисел агента нет вилок (--range ключ=мин..макс) — устойчивость вердикта к ним неизвестна`
    : checked.length === 0
      ? `не проверено: ни один край вилок не собирается${tail}`
      : flips.length === 0
        ? `вердикт держится на ${unchecked.length === 0 ? 'краях всех вилок' : 'проверенных краях'}: ${checkedKeys.map((k) => `${AGENT_NUM_LABEL[k]} ${a.spec.ranges![k]![0]}..${a.spec.ranges![k]![1]}`).join('; ')}${tail}`
        : `вердикт меняется: ${flips.map((e) => `${edgeName(e)} → время «${w(e.time)}»${e.money !== null ? `, деньги «${w(e.money)}»` : ''}`).join('; ')} — измерить первым: ${[...new Set(flips.map((e) => `--${KEY_FLAG[e.key]}`))].join(', ')}${tail}`;

  let variantOut: string | undefined;
  if (a.variantOut !== undefined) {
    try { writeAtomic(a.variantOut, exportSandbox(v.variant)); variantOut = basename(a.variantOut); } catch (e) {
      return envelope('error', meta, [issue('E_WRITE', `вариант не записан в ${basename(a.variantOut)}: ${e instanceof Error ? e.message : String(e)}`)]);
    }
  }
  return envelope('ok', { ...meta, replications: tdoc.meta['replications'] }, [], warnings, {
    step: a.spec.step, peopleStep: v.peopleStep, removedPeople: v.removedPeople, verdict,
    time: { metric: t.metric, rows: t.rows, unit: t.unit, materiality: t.materiality, robustness: t.robustness },
    money: m === null ? null : { metric: m.metric, rows: m.rows, unit: m.unit },
    numbers: v.numbers, assumed, assumptions, perRequest: v.perRequest, edges, edgesNote,
    ...(variantOut !== undefined ? { variantOut } : {}),
  });
}

export async function opsAgentStepMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const emit = (doc: OpsDoc, out: string): number => {
    const json = toJson(doc);
    if (out === '-') stdout(json);
    else { try { writeAtomic(out, json); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; } }
    log(`ops: ops agent-step — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
    return doc.code;
  };
  const p = parseAgentStepArgs(argv);
  if (!p.ok) return emit(envelope('error', opsMeta('agent-step'), [issue('E_ARGS', p.error)]), p.out !== undefined && outPathError(p.out) === null ? p.out : '-');
  const a = p.args;
  for (const o of [a.out, a.variantOut]) {
    const err = o === undefined || o === '-' ? null : outPathError(o);
    if (err !== null) return emit(envelope('error', opsMeta('agent-step'), [issue('E_ARGS', err)]), '-');
  }
  let text: string;
  try { text = readFileSync(a.file, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return emit(envelope('error', opsMeta('agent-step', { file: basename(a.file) }), [issue('E_READ', `файл «${basename(a.file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a.out);
  }
  const doc = await opsAgentStep(text, a);
  if (doc.result !== undefined) {
    log(`ops: вердикт — ${doc.result.verdict}`);
    log(`ops: ${doc.result.perRequest.text}`);
    log(`ops: устойчивость к числам агента — ${doc.result.edgesNote}`);
  }
  return emit(doc, a.out);
}
