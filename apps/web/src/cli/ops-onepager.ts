/**
 * `ops report <net.json> --onepager`: one page for the owner of the client business (logic/owner-page.ts).
 *
 *   ops report <net.json> --onepager [--vs variant.json[=Name]]… [--metric m] [--min-effect %]
 *     [--forecasts forecasts.jsonl] [--md page.md] [--html page.html] [--out envelope.json]
 *     [--date DD.MM.YYYY] [--title "…"] [--R n] [--seed n] [--warmup t] [--horizon t]
 *
 * What hurts — the base run (same path as `ops run`/`ops report`: linter, precision top-up). What we propose — `--vs`
 * variants by the same comparison as `ops compare` (verdict with the materiality threshold, bounds of the difference;
 * money — a second comparison by profit, only if all prices are the client's own). What it rests on — robustness of
 * the comparison (with variants) or of the model (without). What we will verify — a one-week forecast from the same
 * run + recorded forecasts of this model (`ops forecast record`, by the file's sha256). The page never has names
 * (roles); lines with leaks are dropped and named in `warnings[]`. The envelope goes to `--out` (stdout by default),
 * the page to `--md` / `--html` and to `result.markdown` / `result.html`.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { useSandboxStore, SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { opsRunScene, toJson, writeAtomic, outPathError, type OpsRunArgs } from './ops-run.js';
import { opsCompare, loadNet, COMPARE_METRICS } from './ops-more.js';
import { envelope, opsMeta, issue, warnIssue, fromRunRefusal, type OpsDoc, type OpsIssue } from './envelope.js';
import { modelRobustnessOf } from '../logic/report-sections.js';
import { trainingPricesNote, economicsOf } from '../logic/economics.js';
import { valueOfInformation, voiCandidates, leverCostInModel, type VoiCfg, VOI_DEFAULT_REL, VOI_GRID, VOI_BISECT_STEPS, VOI_JOINT_SAMPLES, VOI_MAX_PARAMS } from '../logic/voi.js';
import { netAnonymizer } from '../logic/onepager.js';
import type { CompareMetricId, MaterialVerdict } from '../logic/scenarios.js';
import type { SandboxNet } from '../logic/sandbox.js';
import { ownerSingle } from '../logic/owner-page.js';
import { estOf, estText, durationH, leakContext, leverOwnerName, ownerDataOfRun, ownerVoi, ownerPage, ownerRobustness, placeName, roleAliases, type OwnerData, type OwnerForecast, type OwnerOption, type OwnerSection, type Leak } from '../logic/owner-page.js';

export const ONEPAGER_TOOL = 'report --onepager';

export interface OnePagerArgs {
  net: string;
  vs: Array<{ file: string; name?: string }>;
  metric?: CompareMetricId;
  minEffect?: number;
  forecasts?: string;
  md?: string;
  html?: string;
  out: string;
  date?: string;
  title?: string;
  replications?: number;
  seed?: number;
  warmup?: number;
  horizon?: number;
  /** ceiling of the value-of-information workload (customer arrivals over all runs); 0 — do not compute */
  voiBudget?: number;
}

export interface OnePagerResult {
  title: string;
  markdown: string;
  html: string;
  sections: OwnerSection[];
  /** always true: the owner page prints no names (roles) */
  anonymized: true;
  /** lines dropped by the leak filter (not on the page) */
  dropped: Array<{ section: string; line: string; leaks: Leak[] }>;
  /** variants as they are named on the page */
  options: Array<{ file: string; name: string; verdict: string }>;
}

export const ONEPAGER_USAGE = 'usage: ops report <net.json> --onepager [--vs вариант.json[=Название]]… [--metric m] [--min-effect %] [--forecasts прогнозы.jsonl] [--md f.md] [--html f.html] [--out конверт.json] [--date ДД.ММ.ГГГГ] [--title «…»] [--R n] [--seed n] [--warmup t] [--horizon t] [--voi-budget приходов]';

/** Default workload for "what to measure" by decision — customer arrivals over all its runs. */
export const ONEPAGER_VOI_BUDGET = 20_000_000; // ≈ 3 min of computing (b2b: estimate 1.08·10⁶ ≈ 11 s)

/**
 * `--date` — a real date only (DD.MM.YYYY or YYYY-MM-DD, year 1900–2200, the day exists in the month); ISO is printed
 * as DD.MM.YYYY. Anything else — null (argument error): no text reaches the page bypassing the leak filter.
 */
export function onePagerDate(s: string): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s) ?? (() => { const i = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); return i === null ? null : [i[0], i[3], i[2], i[1]] as unknown as RegExpExecArray; })();
  if (m === null) return null;
  const d = Number(m[1]); const mo = Number(m[2]); const y = Number(m[3]);
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1) return null;
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > days) return null;
  return `${m[1]}.${m[2]}.${m[3]}`;
}

/** Argument parsing for `ops report … --onepager` (its own: analyst-report flags — --names, --levers, --presence-gap — are errors here). */
export function parseOnePagerArgs(argv: readonly string[]): { ok: true; a: OnePagerArgs } | { ok: false; error: string } {
  if (argv[0] !== 'report') return { ok: false, error: 'ожидалась команда report' };
  const a: OnePagerArgs = { net: '', vs: [], out: '-' };
  const fail = (error: string) => ({ ok: false as const, error });
  const rest = argv.slice(1);
  let onepager = false;
  for (let i = 0; i < rest.length; i++) {
    let flag = rest[i]!;
    let val: string | undefined;
    const eq = flag.startsWith('--') ? flag.indexOf('=') : -1;
    if (eq > 0) { val = flag.slice(eq + 1); flag = flag.slice(0, eq); }
    if (!flag.startsWith('--')) {
      if (a.net !== '') return fail(`лишний аргумент «${flag}» (модель уже задана: ${a.net})`);
      a.net = flag; continue;
    }
    if (flag === '--onepager') { if (val !== undefined) return fail('--onepager — без значения'); onepager = true; continue; }
    if (flag === '--names') return fail('--names у --onepager нет: страница собственника всегда без имён (люди — ролями)');
    if (flag === '--levers' || flag === '--presence-gap') return fail(`${flag} — флаг отчёта аналитика (ops report без --onepager)`);
    const known = ['--vs', '--metric', '--min-effect', '--forecasts', '--md', '--html', '--out', '--date', '--title', '--R', '--seed', '--warmup', '--horizon', '--voi-budget'];
    if (!known.includes(flag)) return fail(`неизвестный флаг ${flag}`);
    if (val === undefined) { val = rest[i + 1]; i++; }
    if (val === undefined || (val.startsWith('--') && flag !== '--title')) return fail(`у флага ${flag} нет значения`);
    if (val === '') return fail(`у флага ${flag} пустое значение`);
    const int = (min: number): number | null => (/^\d+$/.test(val!) && Number(val) >= min ? Number(val) : null);
    const pos = (): number | null => (Number.isFinite(Number(val)) && Number(val) >= 0 ? Number(val) : null);
    switch (flag) {
      case '--vs': {
        // "path=Name" — the variant's label on the page; a path without "=" — the name comes from the file
        const k = val.indexOf('=');
        a.vs.push(k > 0 ? { file: val.slice(0, k), name: val.slice(k + 1).trim() } : { file: val });
        break;
      }
      case '--metric':
        if (!(COMPARE_METRICS as readonly string[]).includes(val)) return fail(`--metric: ${COMPARE_METRICS.join(' | ')}, получено «${val}»`);
        a.metric = val as CompareMetricId; break;
      case '--min-effect': { const x = pos(); if (x === null) return fail(`--min-effect — число ≥ 0, получено «${val}»`); a.minEffect = x; break; }
      case '--voi-budget': { const x = pos(); if (x === null) return fail(`--voi-budget — число ≥ 0, получено «${val}»`); a.voiBudget = x; break; }
      case '--forecasts': a.forecasts = val; break;
      case '--md': a.md = val; break;
      case '--html': a.html = val; break;
      case '--out': a.out = val; break;
      case '--date': {
        // the date is printed on the page bypassing the leak filter — only a date is accepted, anything else is an error
        const d = onePagerDate(val);
        if (d === null) return fail(`--date — дата ДД.ММ.ГГГГ или ГГГГ-ММ-ДД, получено «${val}»`);
        a.date = d; break;
      }
      case '--title': a.title = val; break;
      case '--R': { const x = int(1); if (x === null) return fail(`--R — целое ≥ 1, получено «${val}»`); a.replications = x; break; }
      case '--seed': { const x = int(0); if (x === null) return fail(`--seed — целое ≥ 0, получено «${val}»`); a.seed = x; break; }
      case '--warmup': { const x = pos(); if (x === null) return fail(`--warmup — число ≥ 0, получено «${val}»`); a.warmup = x; break; }
      case '--horizon': { const x = pos(); if (x === null || x === 0) return fail(`--horizon — число > 0, получено «${val}»`); a.horizon = x; break; }
    }
  }
  if (!onepager) return fail('нет флага --onepager');
  if (a.net === '') return fail('не задана модель: ops report <net.json> --onepager');
  if ((a.metric !== undefined || a.minEffect !== undefined) && a.vs.length === 0) return fail('--metric и --min-effect — только вместе с --vs');
  const outs = [a.out, a.md, a.html].filter((x): x is string => x !== undefined && x !== '-');
  if (new Set(outs).size !== outs.length) return fail('--out, --md и --html должны быть разными файлами');
  if ([a.net, ...a.vs.map((v) => v.file)].some((f) => outs.includes(f))) return fail('файл выхода совпадает с моделью или вариантом');
  return { ok: true, a };
}

const runArgs = (a: OnePagerArgs): OpsRunArgs => ({
  net: a.net, out: '-', full: false,
  ...(a.replications !== undefined ? { replications: a.replications } : {}),
  ...(a.seed !== undefined ? { seed: a.seed } : {}),
  ...(a.warmup !== undefined ? { warmup: a.warmup } : {}),
  ...(a.horizon !== undefined ? { horizon: a.horizon } : {}),
});

/** Package title (`manifest.title`); a 0.x network has none. */
function titleOf(text: string): string | null {
  try {
    const raw = JSON.parse(text) as { manifest?: { title?: unknown } };
    const t = raw.manifest?.title;
    return typeof t === 'string' && t.trim() !== '' ? t.trim() : null;
  } catch { return null; }
}

/** Levers applied by `ops variant` (trace in the marks): id and label. */
export function variantLevers(text: string): Array<{ id: string; label: string }> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/рычаг «([^»]+)» \(([^)]+)\)/g)) out.set(m[1]!, m[2]!);
  return [...out].map(([id, label]) => ({ id, label }));
}

/**
 * Levers of a variant: the `ops variant` trace in the marks; no trace (a lever without new numbers — shifts) — the
 * base lever id as a word in the file name (`variant-<id>.json`, as the cases write them).
 */
export function leversOfVariant(text: string, file: string, baseLevers: ReadonlyArray<{ id: string; label?: string }>): Array<{ id: string; label: string }> {
  const trail = variantLevers(text);
  if (trail.length > 0) return trail;
  const name = basename(file).replace(/\.json$/i, '');
  const tokens = new Set(name.split(/[^A-Za-z0-9_]+/));
  return baseLevers.filter((l) => tokens.has(l.id))
    .map((l) => ({ id: l.id, label: l.label?.trim() || l.id }));
}

/**
 * Weekly price of the variant's levers (sum over levers from the `ops variant` trace or the file name); the price is
 * taken from the lever in the variant, otherwise from the base. null — no levers found or some price is unknown.
 */
export function leverCostsOfVariant(text: string, file: string, base: SandboxNet, variant: SandboxNet | null): number | null {
  const lv = leversOfVariant(text, file, base.levers ?? []);
  if (lv.length === 0) return null;
  const cs = lv.map((x) => variant?.levers?.find((k) => k.id === x.id)?.cost ?? base.levers?.find((k) => k.id === x.id)?.cost);
  return cs.every((x) => x !== undefined && Number.isFinite(x)) ? cs.reduce<number>((a, x) => a + (x ?? 0), 0) : null;
}

/** Variant name: "=Name" → the file title if it differs from the base → lever labels → a numbered default name. */
export function variantName(v: { name?: string; file?: string }, text: string, baseTitle: string | null, n: number, baseLevers: ReadonlyArray<{ id: string; label?: string; ops?: ReadonlyArray<unknown> }> = [], net?: SandboxNet): { name: string; fromFile: boolean } {
  if (v.name !== undefined && v.name !== '') return { name: v.name, fromFile: true };
  const t = titleOf(text);
  if (t !== null && t !== baseTitle) return { name: t, fromFile: true };
  const lv = leversOfVariant(text, v.file ?? '', baseLevers).filter((x) => x.label !== x.id);
  // a label with a person → a name by the lever action (department: shift hours)
  const word = (x: { id: string; label: string }): string => {
    const full = baseLevers.find((b) => b.id === x.id);
    return (net !== undefined && full !== undefined ? leverOwnerName(full, net) : null) ?? x.label;
  };
  if (lv.length > 0) return { name: lv.map(word).join(' + '), fromFile: true };
  return { name: `Вариант ${n}`, fromFile: false };
}

/** Recorded forecasts of THIS model (file sha256) — in the owner's words. */
export function forecastsFor(jsonl: string, modelText: string, net: SandboxNet): OwnerForecast[] {
  const sha = createHash('sha256').update(modelText, 'utf8').digest('hex');
  const alias = roleAliases(net);
  const out: OwnerForecast[] = [];
  for (const line of jsonl.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    let r: { kind?: unknown; model?: { sha256?: unknown }; measure?: unknown; thresholdH?: unknown; steps?: unknown; value?: unknown; lo?: unknown; hi?: unknown; checkAfter?: unknown };
    try { r = JSON.parse(line); } catch { continue; }
    if (r.kind !== 'ops-forecast' || r.model?.sha256 !== sha) continue;
    const value = Number(r.value); const lo = Number(r.lo); const hi = Number(r.hi); const thr = Number(r.thresholdH);
    if (!Number.isFinite(value) || !Number.isFinite(thr)) continue;
    const steps = Array.isArray(r.steps) ? r.steps.map(String) : [];
    const places = [...new Set(steps.map((s) => {
      const ap = /^(.+): согласование$/.exec(s);
      if (ap !== null) return placeName(net, `${ap[1]}~согласование~0`, alias);
      return placeName(net, s, alias);
    }).filter((x): x is string => x !== null))];
    const where = places.length === 0 ? 'выбранных участках' : places.map((p) => (p.startsWith('согласовании') || p.startsWith('решении') ? p : `«${p}»`)).join(', ');
    const what = r.measure === 'response'
      ? `Доля дел на ${where}, законченных позже ${durationH(thr)} от поступления`
      : `Доля клиентов на ${where}, ждавших дольше ${durationH(thr)}`;
    const until = typeof r.checkAfter === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.checkAfter) ? r.checkAfter.slice(0, 10).split('-').reverse().join('.') : null;
    out.push({ what, expect: estText({ mean: value, lo, hi }, (x) => `${(x * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`), until });
  }
  return out;
}

/**
 * Upper bound of the value-of-information workload — customer arrivals over all its runs: sets (nominal + both edges
 * of every number + grid and bisection for choice-changing ones + joint sample) × variants × R × arrivals per window.
 * Deterministic (not clock-based) — the page is bit-for-bit the same for the same inputs.
 */
/** Variant name in "what to measure" by its id in the calculation (v0 — as is now, vN — the N-th variant); an unknown
 * id becomes "another variant", an internal id ("v3") never reaches the page. */
export function voiLabel(names: readonly string[]): (id: string) => string {
  return (id) => { const m = /^v(\d+)$/u.exec(id); return (m !== null ? names[Number(m[1])] : undefined) ?? 'другой вариант'; };
}

export function voiCost(net: SandboxNet, metric: CompareMetricId, variants: number, R: number, horizon: number): number {
  const c = voiCandidates(net, metric, VOI_DEFAULT_REL, []).length;
  const sets = 1 + 2 * c + Math.min(c, VOI_MAX_PARAMS) * (VOI_GRID.length + VOI_BISECT_STEPS) + VOI_JOINT_SAMPLES;
  const lam = Number(net.source?.lambda ?? 0) + (net.source?.classes ?? []).reduce((x, k) => x + Number((k as { lambda?: number }).lambda ?? 0), 0);
  return sets * (variants + 1) * Math.max(2, R) * Math.max(lam, 0) * horizon;
}

/** Owner page: model and variant texts in, envelope out (files are written by `opsOnePagerMain`). */
export async function opsOnePager(base: { text: string; file: string }, variants: ReadonlyArray<{ text: string; file: string; name?: string }>, a: OnePagerArgs, forecastsText?: string): Promise<OpsDoc<OnePagerResult>> {
  const ra = runArgs(a);
  const run = await opsRunScene(base.text, base.file, ra, { lintGate: true });
  if (run.code !== 0) return { ...fromRunRefusal('report', run), meta: { ...fromRunRefusal('report', run).meta, tool: `ops ${ONEPAGER_TOOL}` } } as OpsDoc<OnePagerResult>;
  const st = useSandboxStore.getState();
  // base snapshot: the comparison below runs the store again
  const net = st.net;
  const reps = st.result!.reps;
  const R = st.result!.replications;
  const ownPrices = trainingPricesNote(st.economics) === null;
  const w = { seed: a.seed ?? SANDBOX_DEFAULTS.seed, warmup: a.warmup ?? SANDBOX_DEFAULTS.warmup, horizon: a.horizon ?? SANDBOX_DEFAULTS.horizon };
  const baseTitle = titleOf(base.text);
  // also when called as a function (not CLI) the date must be a date; anything else does not reach the page
  const pageDate = a.date === undefined ? 'дата не указана' : onePagerDate(a.date) ?? 'дата не указана';
  const data: OwnerData = ownerDataOfRun({ net, reps, economics: st.economics, ownPrices, title: a.title ?? baseTitle ?? 'Процесс: что болит и что предлагаем', date: pageDate });
  const alias = roleAliases(net);
  const warnings: OpsIssue[] = [...(run.doc.warnings ?? []) as OpsIssue[]];
  if (a.date !== undefined && onePagerDate(a.date) === null) warnings.push(warnIssue('W_ONEPAGER_DATE', '--date: не дата (ДД.ММ.ГГГГ или ГГГГ-ММ-ДД) — на странице «дата не указана»'));
  const meta = opsMeta(ONEPAGER_TOOL, { ...run.doc.meta, tool: `ops ${ONEPAGER_TOOL}`, ...(variants.length > 0 ? { vs: variants.map((v) => basename(v.file)), metric: a.metric ?? 'leadP95' } : {}) });
  const nets: SandboxNet[] = [net];
  const named: OnePagerResult['options'] = [];
  if (variants.length === 0) {
    const { robustness } = modelRobustnessOf(net, w, R);
    data.robustness = robustness === null ? null : ownerRobustness(robustness, net, alias, data.hoursPerUnit, data.unitsPerWeek, 'pains');
  } else {
    // profit at training prices is not business money: compare by time, money is "not estimated"
    const profitNoPrices = a.metric === 'profit' && !ownPrices;
    if (profitNoPrices) warnings.push(warnIssue('W_ONEPAGER_MONEY', '--metric profit: цены выручки/ставок/ожидания — учебные (не заданы свои) — на странице сравнение по времени (leadP95), деньги «не оценены»'));
    const metric = profitNoPrices ? 'leadP95' : a.metric ?? 'leadP95';
    const cmpArgs = { ...ra, metric, ...(a.minEffect !== undefined ? { minEffect: a.minEffect } : {}) };
    const inputs = [{ text: base.text, file: base.file }, ...variants.map((v) => ({ text: v.text, file: v.file }))];
    let perRep: ReadonlyArray<{ id: string; perRep: readonly number[] }> = [];
    const cmp = await opsCompare(inputs, cmpArgs, undefined, (rep) => { perRep = rep.run.scenarios; });
    if (cmp.status !== 'ok') return { ...cmp, meta: { ...cmp.meta, tool: `ops ${ONEPAGER_TOOL}` } } as unknown as OpsDoc<OnePagerResult>;
    const c = cmp.result!;
    // variant money — only at own prices (the trainer's training prices are not business money)
    let money: typeof c | null = null;
    let moneyWhy: string | undefined = ownPrices ? undefined : 'не оценены — нет цен бизнеса (выручка, ставки, цена ожидания)';
    if (ownPrices && metric !== 'profit') {
      const pm = await opsCompare(inputs, { ...cmpArgs, metric: 'profit' });
      if (pm.status === 'ok') money = pm.result!; else { moneyWhy = 'не оценены — расчёт денег не удался'; warnings.push(warnIssue('W_ONEPAGER_MONEY', `деньги вариантов не посчитаны: ${pm.errors.map((e) => e.text).join('; ')}`)); }
    } else if (metric === 'profit' && ownPrices) money = c;
    const rows: OwnerOption[] = [];
    variants.forEach((v, i) => {
      const row = c.rows[i + 1]!;
      const nm = variantName(v, v.text, baseTitle, i + 1, net.levers ?? [], net);
      if (!nm.fromFile) warnings.push(warnIssue('W_ONEPAGER_NAME', `вариант «${basename(v.file)}» без названия — на странице «${nm.name}»; задайте --vs ${basename(v.file)}=Название`));
      const mr = money?.rows[i + 1];
      const lv = leversOfVariant(v.text, v.file, net.levers ?? []);
      const l = loadNet(v.text);
      if (!Array.isArray(l)) nets.push(l.net);
      const leverCost = lv.map((x) => (Array.isArray(l) ? undefined : l.net.levers?.find((k) => k.id === x.id)?.cost) ?? net.levers?.find((k) => k.id === x.id)?.cost);
      const cost = leverCost.length > 0 && leverCost.every((x) => x !== undefined && Number.isFinite(x)) ? leverCost.reduce<number>((s, x) => s + (x ?? 0), 0) : undefined;
      rows.push({
        name: nm.name, verdict: row.verdict as MaterialVerdict, base: c.rows[0]!.mean,
        diff: { mean: row.diff, lo: row.ciLo, hi: row.ciHi },
        money: mr !== undefined ? { mean: mr.diff, lo: mr.ciLo, hi: mr.ciHi } : null,
        ...(mr === undefined && moneyWhy !== undefined ? { moneyWhy } : {}),
        ...(cost !== undefined ? { costPerWeek: cost } : {}),
        ...(cost !== undefined && !Array.isArray(l) && leverCostInModel(net, l.net) ? { costInModel: true } : {}),
        // "now" and "with the change" — with bounds over replications of the same comparison
        now: estOf(perRep[0]?.perRep ?? []), after: estOf(perRep[i + 1]?.perRep ?? []),
      });
      named.push({ file: basename(v.file), name: nm.name, verdict: row.verdict });
    });
    data.options = { metric, minEffectPct: c.materiality.minEffectPct, base: 'как сейчас', rows, precisionMet: c.precision.met };
    data.robustness = ownerRobustness(c.robustness, net, alias, data.hoursPerUnit, data.unitsPerWeek, 'options');
    // "what to measure first" — by the DECISION (value of information, logic/voi.ts); refused or too expensive — order
    // by swing with an honest note on the page
    const vnets = variants.map((v) => { const l = loadNet(v.text); return Array.isArray(l) ? null : l.net; });
    const est = voiCost(net, metric, variants.length, R, w.horizon);
    const budget = a.voiBudget ?? ONEPAGER_VOI_BUDGET;
    if (budget === 0) data.voiFallback = 'этот расчёт выключен';
    else if (vnets.some((x) => x === null)) data.voiFallback = 'не все варианты удалось прочитать';
    else if (est > budget) {
      data.voiFallback = 'расчёт по вашим данным слишком долгий';
      warnings.push(warnIssue('W_ONEPAGER_VOI', `ценность информации не считалась: объём ≈ ${Math.round(est)} приходов больше потолка ${budget} (--voi-budget) — «что замерить» по размаху`));
    } else {
      const names = ['как сейчас', ...rows.map((r) => r.name)];
      const specs = [{ id: 'v0', label: names[0]!, net, baseline: true }, ...vnets.map((x, i) => ({ id: `v${i + 1}`, label: names[i + 1]!, net: x! }))];
      // the variant's lever price enters a profit decision (if it is not in the model payroll)
      const leverCosts: NonNullable<VoiCfg['leverCosts']> = Object.fromEntries(rows.flatMap((r, i) => (r.costPerWeek !== undefined ? [[`v${i + 1}`, { label: `«${r.name}»`, perWeek: r.costPerWeek, inModel: leverCostInModel(net, vnets[i]!) }]] : [])));
      const v = valueOfInformation(specs, { seed: w.seed, R, warmup: w.warmup, horizon: w.horizon, metric, economics: economicsOf(net), minEffectPct: c.materiality.minEffectPct, eventBudget: Infinity,
        minEffectFrom: a.minEffect !== undefined ? 'flag' : 'config', ...(Object.keys(leverCosts).length > 0 ? { leverCosts } : {}) });
      if ('refused' in v) {
        data.voiFallback = 'расчёт не сложился на ваших числах';
        warnings.push(warnIssue('W_ONEPAGER_VOI', `ценность информации — отказ: ${v.refused}`));
      } else {
        data.voi = ownerVoi(v, net, alias, data.hoursPerUnit, data.unitsPerWeek, voiLabel(names));
        if (v.single != null) { const t = ownerSingle(v.single, net, alias, data.hoursPerUnit, data.unitsPerWeek); if (t !== undefined) data.single = t; }
      }
    }
    // without value of information — "rests on a single assumption" from the comparison's verdict flips
    if (data.single === undefined && data.voi == null) { const t = ownerSingle(c.single, net, alias, data.hoursPerUnit, data.unitsPerWeek); if (t !== undefined) data.single = t; }
  }
  if (forecastsText !== undefined) {
    data.forecasts = forecastsFor(forecastsText, base.text, net);
    if (data.forecasts.length === 0) warnings.push(warnIssue('W_ONEPAGER_FORECAST', 'в файле прогнозов нет записей этой модели (сверка по sha256 файла модели) — записать: ops forecast record'));
  }
  // the process and variant names are business words (stop-list whitelist)
  const page = ownerPage(data, net, leakContext(nets, [data.title, ...named.map((x) => x.name)]));
  for (const d of page.dropped) warnings.push(warnIssue('W_ONEPAGER_LEAK', `строка снята со страницы (${d.section}): ${d.leaks.map((x) => `${x.what} «${x.match}»`).join(', ')} — «${d.line}»`));
  // warnings are for the analyst; names in them (linter texts) go through the same anonymisation as ops report
  const anonWarnings = netAnonymizer(net)(warnings);
  return envelope('ok', meta, [], anonWarnings, {
    title: page.title, markdown: page.markdown, html: page.html, sections: page.sections, anonymized: true,
    dropped: netAnonymizer(net)(page.dropped), options: named,
  });
}

export async function opsOnePagerMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const emit = (doc: OpsDoc, out: string): number => {
    const json = toJson(doc as never);
    if (out === '-') stdout(json);
    else { try { writeAtomic(out, json); } catch (e) { log(`ops: конверт не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; } }
    log(`ops: ${doc.meta.tool} — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
    return doc.code;
  };
  const meta = opsMeta(ONEPAGER_TOOL);
  const p = parseOnePagerArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${ONEPAGER_USAGE}`); return emit(envelope('error', meta, [issue('E_ARGS', p.error)]), '-'); }
  const a = p.a;
  for (const f of [a.out, a.md, a.html]) {
    if (f === undefined || f === '-') continue;
    const err = outPathError(f);
    if (err !== null) return emit(envelope('error', meta, [issue('E_ARGS', err)]), '-');
  }
  const read = (f: string, what: string): string | OpsDoc => {
    try { return readFileSync(f, 'utf-8'); } catch (e) {
      const why = (e as { code?: unknown }).code;
      return envelope('error', opsMeta(ONEPAGER_TOOL, { file: basename(f) }), [issue('E_READ', `${what} «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]);
    }
  };
  const baseText = read(a.net, 'файл модели');
  if (typeof baseText !== 'string') return emit(baseText, a.out);
  const vs: Array<{ text: string; file: string; name?: string }> = [];
  for (const v of a.vs) {
    const t = read(v.file, 'файл варианта');
    if (typeof t !== 'string') return emit(t, a.out);
    vs.push({ text: t, file: v.file, ...(v.name !== undefined ? { name: v.name } : {}) });
  }
  let fc: string | undefined;
  if (a.forecasts !== undefined) {
    const t = read(a.forecasts, 'файл прогнозов');
    if (typeof t !== 'string') return emit(t, a.out);
    fc = t;
  }
  const doc = await opsOnePager({ text: baseText, file: a.net }, vs, a, fc);
  if (doc.status === 'ok' && doc.result !== undefined) {
    for (const [f, body, what] of [[a.md, doc.result.markdown, 'Markdown'], [a.html, doc.result.html, 'HTML']] as const) {
      if (f === undefined || f === '-') continue;
      try { writeAtomic(f, body); log(`ops: страница (${what}) → ${f}`); } catch (e) { log(`ops: страница не записана в ${f}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
    }
    if (doc.result.dropped.length > 0) log(`ops: ⚠ фильтр утечек снял строк: ${doc.result.dropped.length} (см. warnings)`);
  }
  return emit(doc, a.out);
}
