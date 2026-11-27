/**
 * U2-П6 — `ops report <net.json> --onepager`: одна страница для собственника бизнеса-клиента (logic/owner-page.ts).
 *
 *   ops report <net.json> --onepager [--vs вариант.json[=Название]]… [--metric m] [--min-effect %]
 *     [--forecasts прогнозы.jsonl] [--md страница.md] [--html страница.html] [--out конверт.json]
 *     [--date ДД.ММ.ГГГГ] [--title «…»] [--R n] [--seed n] [--warmup t] [--horizon t]
 *
 * Что болит — прогон базы (тот же путь, что `ops run`/`ops report`: линтер, добор точности). Что предлагаем — варианты
 * `--vs` тем же сравнением, что `ops compare` (вердикт с порогом существенности, пределы разности; деньги — второе
 * сравнение по прибыли, только если все цены свои). На чём держится — устойчивость сравнения (с вариантами) или модели
 * (без них). Что проверим — прогноз на неделю из этого же прогона + записанные прогнозы этой модели (`ops forecast
 * record`, по sha256 файла). Страница всегда без имён (роли), строки с утечками сняты и названы в `warnings[]`.
 * Конверт — в `--out` (по умолчанию stdout), страница — в `--md` / `--html` и в `result.markdown` / `result.html`.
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
import { ownerSingle } from '../logic/owner-page.js'; // U3-П1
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
  /** U2-П6 (Б-801): потолок объёма расчёта ценности информации (приходов клиентов за все прогоны); 0 — не считать */
  voiBudget?: number;
}

export interface OnePagerResult {
  title: string;
  markdown: string;
  html: string;
  sections: OwnerSection[];
  /** всегда true: страница собственника не печатает имён (роли) */
  anonymized: true;
  /** строки, снятые фильтром утечек (на страницу не попали) */
  dropped: Array<{ section: string; line: string; leaks: Leak[] }>;
  /** варианты, как они названы на странице */
  options: Array<{ file: string; name: string; verdict: string }>;
}

export const ONEPAGER_USAGE = 'usage: ops report <net.json> --onepager [--vs вариант.json[=Название]]… [--metric m] [--min-effect %] [--forecasts прогнозы.jsonl] [--md f.md] [--html f.html] [--out конверт.json] [--date ДД.ММ.ГГГГ] [--title «…»] [--R n] [--seed n] [--warmup t] [--horizon t] [--voi-budget приходов]';

/** U2-П6 (Б-801): объём расчёта «что замерить» по решению по умолчанию — приходов клиентов за все его прогоны. */
export const ONEPAGER_VOI_BUDGET = 20_000_000; // ≈ 3 мин счёта (b2b: оценка 1,08·10⁶ ≈ 11 с)

/**
 * U3-П1 (Б-805): `--date` — только настоящая дата (ДД.ММ.ГГГГ или ГГГГ-ММ-ДД, год 1900–2200, день есть в месяце);
 * ISO печатается как ДД.ММ.ГГГГ. Иное — null (ошибка аргумента): текст на страницу мимо фильтра утечек не идёт.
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

/** Разбор аргументов `ops report … --onepager` (свой: флаги отчёта аналитика — --names, --levers, --presence-gap — здесь ошибка). */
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
        // «путь=Название» — подпись варианта на странице; путь без «=» — название из файла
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
        // U3-П1 (Б-805): дата печатается на странице мимо фильтра утечек — принимается только дата, иное — ошибка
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

/** Заголовок пакета (`manifest.title`); у сети 0.x — нет. */
function titleOf(text: string): string | null {
  try {
    const raw = JSON.parse(text) as { manifest?: { title?: unknown } };
    const t = raw.manifest?.title;
    return typeof t === 'string' && t.trim() !== '' ? t.trim() : null;
  } catch { return null; }
}

/** Рычаги, применённые `ops variant` (след в метках): id и подпись. */
export function variantLevers(text: string): Array<{ id: string; label: string }> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/рычаг «([^»]+)» \(([^)]+)\)/g)) out.set(m[1]!, m[2]!);
  return [...out].map(([id, label]) => ({ id, label }));
}

/**
 * Рычаги варианта: след `ops variant` в метках; следа нет (рычаг без новых чисел — смены) — id рычага базы словом в имени
 * файла (`variant-<id>.json`, как пишут кейсы).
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
 * U3-П1 (Б-702): цена рычагов варианта в неделю (сумма по рычагам из следа `ops variant` или имени файла); цена
 * берётся у рычага в варианте, нет — у базы. null — рычагов не найдено или цена хоть одного неизвестна.
 */
export function leverCostsOfVariant(text: string, file: string, base: SandboxNet, variant: SandboxNet | null): number | null {
  const lv = leversOfVariant(text, file, base.levers ?? []);
  if (lv.length === 0) return null;
  const cs = lv.map((x) => variant?.levers?.find((k) => k.id === x.id)?.cost ?? base.levers?.find((k) => k.id === x.id)?.cost);
  return cs.every((x) => x !== undefined && Number.isFinite(x)) ? cs.reduce<number>((a, x) => a + (x ?? 0), 0) : null;
}

/** Название варианта: «=Название» → заголовок файла, если он отличается от базы → подписи рычагов → «Вариант N». */
export function variantName(v: { name?: string; file?: string }, text: string, baseTitle: string | null, n: number, baseLevers: ReadonlyArray<{ id: string; label?: string; ops?: ReadonlyArray<unknown> }> = [], net?: SandboxNet): { name: string; fromFile: boolean } {
  if (v.name !== undefined && v.name !== '') return { name: v.name, fromFile: true };
  const t = titleOf(text);
  if (t !== null && t !== baseTitle) return { name: t, fromFile: true };
  const lv = leversOfVariant(text, v.file ?? '', baseLevers).filter((x) => x.label !== x.id);
  // U2-П6 (доделка): подпись с человеком → название по действию рычага («Цех: смена 12–21»)
  const word = (x: { id: string; label: string }): string => {
    const full = baseLevers.find((b) => b.id === x.id);
    return (net !== undefined && full !== undefined ? leverOwnerName(full, net) : null) ?? x.label;
  };
  if (lv.length > 0) return { name: lv.map(word).join(' + '), fromFile: true };
  return { name: `Вариант ${n}`, fromFile: false };
}

/** Записанные прогнозы ЭТОЙ модели (sha256 файла) — словами собственника. */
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
 * U2-П6 (Б-801): оценка объёма расчёта ценности информации сверху — приходов клиентов за все его прогоны: наборов
 * (номинал + оба края каждого числа + сетка и бисекция для меняющих выбор + совместная выборка) × вариантов × R ×
 * приходов за окно. Детерминирована (не по часам) — страница бит-в-бит при тех же входах.
 */
/** U2-П6 (ревью п.9): имя варианта в «что замерить» по его id в расчёте (v0 — как сейчас, vN — N-й вариант); неизвестный
 * id — «другой вариант», внутренний id («v3») на страницу не попадает. */
export function voiLabel(names: readonly string[]): (id: string) => string {
  return (id) => { const m = /^v(\d+)$/u.exec(id); return (m !== null ? names[Number(m[1])] : undefined) ?? 'другой вариант'; };
}

export function voiCost(net: SandboxNet, metric: CompareMetricId, variants: number, R: number, horizon: number): number {
  const c = voiCandidates(net, metric, VOI_DEFAULT_REL, []).length;
  const sets = 1 + 2 * c + Math.min(c, VOI_MAX_PARAMS) * (VOI_GRID.length + VOI_BISECT_STEPS) + VOI_JOINT_SAMPLES;
  const lam = Number(net.source?.lambda ?? 0) + (net.source?.classes ?? []).reduce((x, k) => x + Number((k as { lambda?: number }).lambda ?? 0), 0);
  return sets * (variants + 1) * Math.max(2, R) * Math.max(lam, 0) * horizon;
}

/** Страница собственника: текст модели и вариантов на вход, конверт на выход (файлы пишет `opsOnePagerMain`). */
export async function opsOnePager(base: { text: string; file: string }, variants: ReadonlyArray<{ text: string; file: string; name?: string }>, a: OnePagerArgs, forecastsText?: string): Promise<OpsDoc<OnePagerResult>> {
  const ra = runArgs(a);
  const run = await opsRunScene(base.text, base.file, ra, { lintGate: true });
  if (run.code !== 0) return { ...fromRunRefusal('report', run), meta: { ...fromRunRefusal('report', run).meta, tool: `ops ${ONEPAGER_TOOL}` } } as OpsDoc<OnePagerResult>;
  const st = useSandboxStore.getState();
  // снимок базы: сравнение ниже прогоняет хранилище заново
  const net = st.net;
  const reps = st.result!.reps;
  const R = st.result!.replications;
  const ownPrices = trainingPricesNote(st.economics) === null;
  const w = { seed: a.seed ?? SANDBOX_DEFAULTS.seed, warmup: a.warmup ?? SANDBOX_DEFAULTS.warmup, horizon: a.horizon ?? SANDBOX_DEFAULTS.horizon };
  const baseTitle = titleOf(base.text);
  // U3-П1 (Б-805): дата и при вызове функцией (не CLI) — только дата; иное на страницу не идёт
  const pageDate = a.date === undefined ? 'дата не указана' : onePagerDate(a.date) ?? 'дата не указана';
  const data: OwnerData = ownerDataOfRun({ net, reps, economics: st.economics, ownPrices, title: a.title ?? baseTitle ?? 'Процесс: что болит и что предлагаем', date: pageDate });
  const alias = roleAliases(net);
  const warnings: OpsIssue[] = [...(run.doc.warnings ?? []) as OpsIssue[]];
  if (a.date !== undefined && onePagerDate(a.date) === null) warnings.push(warnIssue('W_ONEPAGER_DATE', '--date: не дата (ДД.ММ.ГГГГ или ГГГГ-ММ-ДД) — на странице «дата не указана»')); // U3-П1 (Б-805)
  const meta = opsMeta(ONEPAGER_TOOL, { ...run.doc.meta, tool: `ops ${ONEPAGER_TOOL}`, ...(variants.length > 0 ? { vs: variants.map((v) => basename(v.file)), metric: a.metric ?? 'leadP95' } : {}) });
  const nets: SandboxNet[] = [net];
  const named: OnePagerResult['options'] = [];
  if (variants.length === 0) {
    const { robustness } = modelRobustnessOf(net, w, R);
    data.robustness = robustness === null ? null : ownerRobustness(robustness, net, alias, data.hoursPerUnit, data.unitsPerWeek, 'pains');
  } else {
    // ревью п.1: прибыль по учебным ценам — не деньги бизнеса: сравнение по времени, деньги «не оценены»
    const profitNoPrices = a.metric === 'profit' && !ownPrices;
    if (profitNoPrices) warnings.push(warnIssue('W_ONEPAGER_MONEY', '--metric profit: цены выручки/ставок/ожидания — учебные (не заданы свои) — на странице сравнение по времени (leadP95), деньги «не оценены»'));
    const metric = profitNoPrices ? 'leadP95' : a.metric ?? 'leadP95';
    const cmpArgs = { ...ra, metric, ...(a.minEffect !== undefined ? { minEffect: a.minEffect } : {}) };
    const inputs = [{ text: base.text, file: base.file }, ...variants.map((v) => ({ text: v.text, file: v.file }))];
    let perRep: ReadonlyArray<{ id: string; perRep: readonly number[] }> = [];
    const cmp = await opsCompare(inputs, cmpArgs, undefined, (rep) => { perRep = rep.run.scenarios; });
    if (cmp.status !== 'ok') return { ...cmp, meta: { ...cmp.meta, tool: `ops ${ONEPAGER_TOOL}` } } as unknown as OpsDoc<OnePagerResult>;
    const c = cmp.result!;
    // деньги вариантов — только по своим ценам (учебные цены тренажёра — не деньги бизнеса)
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
        ...(cost !== undefined && !Array.isArray(l) && leverCostInModel(net, l.net) ? { costInModel: true } : {}), // U3-П1 (ревью M1)
        // бэклог 5: «сейчас» и «с изменением» — с пределами по повторам того же сравнения
        now: estOf(perRep[0]?.perRep ?? []), after: estOf(perRep[i + 1]?.perRep ?? []),
      });
      named.push({ file: basename(v.file), name: nm.name, verdict: row.verdict });
    });
    data.options = { metric, minEffectPct: c.materiality.minEffectPct, base: 'как сейчас', rows, precisionMet: c.precision.met };
    data.robustness = ownerRobustness(c.robustness, net, alias, data.hoursPerUnit, data.unitsPerWeek, 'options');
    // U2-П6 (Б-801): «что замерить первым» — по РЕШЕНИЮ (ценность информации, logic/voi.ts); отказ или дорого — порядок
    // по размаху с честной пометкой на странице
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
      // U3-П1 (Б-702): цена рычага варианта — в решение по прибыли (если её нет в ФОТ модели)
      const leverCosts: NonNullable<VoiCfg['leverCosts']> = Object.fromEntries(rows.flatMap((r, i) => (r.costPerWeek !== undefined ? [[`v${i + 1}`, { label: `«${r.name}»`, perWeek: r.costPerWeek, inModel: leverCostInModel(net, vnets[i]!) }]] : [])));
      const v = valueOfInformation(specs, { seed: w.seed, R, warmup: w.warmup, horizon: w.horizon, metric, economics: economicsOf(net), minEffectPct: c.materiality.minEffectPct, eventBudget: Infinity,
        minEffectFrom: a.minEffect !== undefined ? 'flag' : 'config', ...(Object.keys(leverCosts).length > 0 ? { leverCosts } : {}) });
      if ('refused' in v) {
        data.voiFallback = 'расчёт не сложился на ваших числах';
        warnings.push(warnIssue('W_ONEPAGER_VOI', `ценность информации — отказ: ${v.refused}`));
      } else {
        data.voi = ownerVoi(v, net, alias, data.hoursPerUnit, data.unitsPerWeek, voiLabel(names));
        if (v.single != null) { const t = ownerSingle(v.single, net, alias, data.hoursPerUnit, data.unitsPerWeek); if (t !== undefined) data.single = t; } // U3-П1
      }
    }
    // U3-П1: без ценности информации — «держится на одном допущении» по переворотам вердикта сравнения
    if (data.single === undefined && data.voi == null) { const t = ownerSingle(c.single, net, alias, data.hoursPerUnit, data.unitsPerWeek); if (t !== undefined) data.single = t; }
  }
  if (forecastsText !== undefined) {
    data.forecasts = forecastsFor(forecastsText, base.text, net);
    if (data.forecasts.length === 0) warnings.push(warnIssue('W_ONEPAGER_FORECAST', 'в файле прогнозов нет записей этой модели (сверка по sha256 файла модели) — записать: ops forecast record'));
  }
  // ревью п.3: название процесса и вариантов — слова бизнеса (белый список стоп-листа)
  const page = ownerPage(data, net, leakContext(nets, [data.title, ...named.map((x) => x.name)]));
  for (const d of page.dropped) warnings.push(warnIssue('W_ONEPAGER_LEAK', `строка снята со страницы (${d.section}): ${d.leaks.map((x) => `${x.what} «${x.match}»`).join(', ')} — «${d.line}»`));
  // предупреждения — аналитику; имена в них (тексты линтера) — тем же обезличиванием, что у ops report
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
