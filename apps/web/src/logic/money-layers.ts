/**
 * U3-П4 (этап 8): СЛОИ НА УЗЛЕ, посчитанные движком — неформальный обход, ABC классов, цикл денег.
 *
 * 1. ОБХОД = маршрут модели с меткой пути (`Edge.tag`). Своё время обхода — сам маршрут (пропуск шага, другой шаг);
 *    цена риска — `costs.bypass[метка].risks` («с вероятностью p — потеря cost»). Принцип владельца: обход
 *    ОТСЛЕЖИВАТЬ, не запрещать. Поэтому вывод — две цены: во что обходится обход (риск × сколько раз) и во что
 *    обойдётся его запрет. Запрет — второй прогон движка на тех же сидах: доля обхода уходит на регламентные рёбра
 *    того же узла (работа ложится на регламентный путь), а доля `banLeak` остаётся, но уже ВНЕ системы (данных не
 *    будет, риск тот же — и его не видно).
 * 2. ABC по классам заявок (выручка / маржа / нагрузка): счётчики ушедших по «класс × метки» (`departedMix`) и
 *    занятость шагов по классам (`busyByClass`) — из движка; цены — человек (`net.costs`).
 * 3. ЦИКЛ ДЕНЕГ по классу: от затрат (приём заявки — верхняя оценка срока) до оплаты: время прохода класса (движок) +
 *    задержка оплаты (вход), минус предоплата; деньги в обороте — по Литтлу (поток × время).
 *
 * Каждое число — среднее по репликациям с 95% ДИ; вилка входа (`[мин, макс]`) расширяет края. LLM не считает.
 * Новая семантика: только при ключах `costs.bypass/revenueByClass/revenueByTag/directByClass/payment`; ничего из
 * этого не идёт в движок и в хэш сценария — существующие модели считаются бит-в-бит.
 */
import { simulate, type RunResult } from '@ops/core';
import { confidenceIntervalT } from '@ops/analytic';
import { toNetworkCfg, validateSandbox, type SandboxEdge, type SandboxNet } from './sandbox.js';
import { moneyOfFindings } from './findings-money.js';
import { lostCount } from './losses.js';
import { rangeOf, type NumOrRange, type PaymentTerms } from './money-layers-spec.js';

export interface LayerRunCfg { seed: number; R: number; warmup: number; horizon: number }

/** среднее и 95% ДИ по репликациям (одна репликация — разброс неизвестен: NaN, а не ноль) */
export interface Band { mean: number; lo: number; hi: number }

function band(xs: readonly number[], floor0 = false): Band {
  // ревью U3-П4 (M1): пустой ряд — «нет данных» (NaN), а не ноль
  if (xs.length === 0) return { mean: NaN, lo: NaN, hi: NaN };
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  if (xs.length < 2) return { mean: m, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(xs);
  return { mean: m, lo: floor0 ? Math.max(0, ci.lo) : ci.lo, hi: ci.hi };
}

/** Прогон для слоёв: тот же движок, учёт классов и меток включён (только наблюдение — физика та же). */
export function runLayerReps(net: SandboxNet, cfg: LayerRunCfg): RunResult[] | { refused: string } {
  const errs = validateSandbox(net, { horizon: cfg.horizon, replications: cfg.R, eventBudget: Infinity }).filter((i) => i.severity === 'error');
  if (errs.length > 0) return { refused: `модель не проходит проверку: ${errs.slice(0, 3).map((i) => (i.where ? `${i.where}: ${i.text}` : i.text)).join('; ')}` };
  const W = cfg.horizon - cfg.warmup;
  if (!(W > 0)) return { refused: 'окно наблюдения пустое (horizon ≤ warmup)' };
  const engine = toNetworkCfg(net);
  const hasCls = (net.source.classes?.length ?? 0) > 0;
  const telemetry = { bucket: W, leadByClass: true, departedMix: true, ...(hasCls ? { byClass: true } : {}) };
  const out: RunResult[] = [];
  for (let r = 0; r < cfg.R; r++) out.push(simulate(engine, { seed: cfg.seed, replication: r, warmup: cfg.warmup, horizon: cfg.horizon, telemetry }));
  return out;
}

/* ───────────────────────────── 1. ОБХОД ───────────────────────────── */

const holders = (net: SandboxNet): Array<{ id: string; out: SandboxEdge[] }> => [...net.stations, ...(net.transits ?? []), ...(net.joins ?? [])];

/**
 * Сеть «обход запрещён»: на каждом узле с ребром метки `tag` его вес × (1 − leak) переходит на регламентные рёбра
 * того же узла (пропорционально их весам) — общий вес, вес класса (`probByClass`) и вес метки (`probByTag`) отдельно.
 * Доля `leak` остаётся на ребре обхода: при запрете она уходит вне системы. Окна (`when`) и списки классов
 * (`classes`) у рёбер узла — отказ: куда «подчинившийся» пойдёт в закрытое окно, модель не знает (Б-960).
 */
export function banBypassNet(net: SandboxNet, tag: string, leak: number): SandboxNet | { refused: string } {
  const next = structuredClone(net);
  let found = 0;
  for (const h of holders(next)) {
    const bi = h.out.map((e, i) => (e.tag === tag ? i : -1)).filter((i) => i >= 0);
    if (bi.length === 0) continue;
    found += bi.length;
    if (h.out.some((e) => e.when !== undefined || e.classes !== undefined)) {
      return { refused: `узел «${h.id}»: у рёбер есть окна времени или списки классов — запрет обхода «${tag}» не собран (Б-960)` };
    }
    const sib = h.out.map((_, i) => i).filter((i) => !bi.includes(i));
    if (sib.length === 0) return { refused: `узел «${h.id}»: кроме обхода «${tag}» пути нет — запрещать некуда (регламентного ребра нет в модели)` };
    // ревью U3-П4 (H1/H2): веса — из СНИМКА узла до переноса, запасной вес — как у движка (`tagW ?? clsW ?? prob`)
    const orig = structuredClone(h.out);
    const clsKeys = [...new Set(orig.flatMap((e) => Object.keys(e.probByClass ?? {})))];
    const tagKeys = [...new Set(orig.flatMap((e) => Object.keys(e.probByTag ?? {})))];
    // вес по метке у ребра без записи — доля КЛАССА заявки; перенос по парам (метка, класс) и порядок «первой метки»
    // у заявки с двумя метками не собраны — честный отказ (Б-960)
    if (tagKeys.length > 0 && (clsKeys.length > 0 || tagKeys.length > 1)) {
      return { refused: `узел «${h.id}»: веса по меткам пути вместе с долями классов или по нескольким меткам — запрет обхода «${tag}» не собран (Б-960)` };
    }
    // перенос веса одной «оси» (общая доля, доля класса k, доля метки t)
    const shift = (get: (e: SandboxEdge) => number, set: (e: SandboxEdge, v: number) => void, what: string): string | null => {
      const vals = orig.map((e) => get(e));
      const moved = bi.reduce((a, i) => a + vals[i]! * (1 - leak), 0);
      if (!(moved > 0)) return null;
      const base = sib.reduce((a, i) => a + vals[i]!, 0);
      if (!(base > 0)) return `узел «${h.id}»: у регламентных рёбер вес 0 (${what}) — запрещать некуда`;
      for (const i of bi) set(h.out[i]!, vals[i]! * leak);
      for (const i of sib) set(h.out[i]!, vals[i]! + moved * (vals[i]! / base));
      return null;
    };
    const e1 = shift((e) => e.prob, (e, v) => { e.prob = v; }, 'общая доля');
    if (e1 !== null) return { refused: e1 };
    for (const k of clsKeys) {
      // явная запись класса у каждого ребра узла: то, что движок взял бы для класса (своя доля или исходная общая)
      const e2 = shift((e) => (e.probByClass !== undefined && Object.hasOwn(e.probByClass, k) ? e.probByClass[k]! : e.prob),
        (e, v) => { e.probByClass = { ...(e.probByClass ?? {}), [k]: v }; }, `класс «${k}»`);
      if (e2 !== null) return { refused: e2 };
    }
    for (const k of tagKeys) {
      // одна метка, классов на узле нет: вес у ребра без записи — исходная общая доля
      const e3 = shift((e) => (e.probByTag !== undefined && Object.hasOwn(e.probByTag, k) ? e.probByTag[k]! : e.prob),
        (e, v) => { e.probByTag = { ...(e.probByTag ?? {}), [k]: v }; }, `метка «${k}»`);
      if (e3 !== null) return { refused: e3 };
    }
  }
  if (found === 0) return { refused: `метки «${tag}» нет ни на одном ребре модели — обхода в модели нет` };
  return next;
}

export interface BypassRiskLine { label: string; p: NumOrRange; cost: NumOrRange; perWeek: Band; perWeekRange: { lo: number; hi: number } }

export interface BypassVariant {
  leak: number;
  /** парная разница «запрет − отслеживание» (те же сиды), 95% ДИ */
  dLeadMean: Band;
  dLeadP95: Band;
  dThroughputPerWeek: Band;
  dLostPerWeek: Band;
  /** деньги находок (ожидание, потери, метки) — если в модели есть цены; разница в неделю */
  dFindingsMoney?: Band;
  /** риск обходов, оставшихся вне системы, в неделю (их не видно) */
  hiddenRiskPerWeek: Band;
  /** шаги, чья занятость (дел в работе в среднем) выросла сильнее всего */
  loadUp: Array<{ id: string; from: number; to: number }>;
}

export interface BypassLine {
  tag: string;
  label: string;
  /** доля ушедших заявок, прошедших обходом */
  share: Band;
  perWeekCount: Band;
  /** время прохода прошедших обходом и всех ушедших */
  leadBypass: Band;
  leadAll: Band;
  risks: BypassRiskLine[];
  /** риск обхода в неделю: ДИ по репликациям на середине вилок; края — с краями вилок */
  riskPerWeek: Band;
  riskRange: { lo: number; hi: number };
  /** вероятность хотя бы одного случая риска за неделю (середина вилок, среднее число обходов) */
  incidentWeekProb?: number;
  ban?: BypassVariant[];
  banRefused?: string;
  leakAssumed: boolean;
  text: string[];
}

const fmt = (x: number, d = 1): string => (Number.isFinite(x) ? x.toLocaleString('ru-RU', { maximumFractionDigits: d, minimumFractionDigits: 0 }) : '—');
const fmtBand = (b: Band, d = 1, u = ''): string => `${fmt(b.mean, d)}${u}${Number.isFinite(b.lo) ? ` [${fmt(b.lo, d)}; ${fmt(b.hi, d)}]` : ' [разброс неизвестен — 1 повтор]'}`;

/** Парная разница по репликациям (общие сиды) — ДИ разницы, а не разница ДИ. */
const paired = (a: readonly number[], b: readonly number[]): Band => band(a.map((x, i) => b[i]! - x));

function riskPerDeparture(risks: readonly { p: NumOrRange; cost: NumOrRange }[], at: 'lo' | 'mid' | 'hi'): number {
  return risks.reduce((acc, r) => acc + rangeOf(r.p)[at] * rangeOf(r.cost)[at], 0);
}

export function bypassReport(net: SandboxNet, cfg: LayerRunCfg, base: readonly RunResult[], runBan: (n: SandboxNet) => RunResult[] | { refused: string }): { lines: BypassLine[]; notes: string[] } {
  const c = net.costs ?? {};
  const spec = c.bypass ?? {};
  const W = cfg.horizon - cfg.warmup;
  const perWeek = c.unitsPerWeek ?? 168;
  const wk = (n: number): number => (n / W) * perWeek;
  const notes: string[] = [];
  const lines: BypassLine[] = [];
  for (const [tag, s] of Object.entries(spec)) {
    const tg = (r: RunResult): { departed: number; leadMean: number } | undefined => r.tagged?.find((t) => t.tag === tag);
    if (base[0]?.tagged?.find((t) => t.tag === tag) === undefined) { notes.push(`обход «${tag}»: метки нет на рёбрах модели — не посчитан (опечатка или маршрут обхода не нарисован)`); continue; }
    const risks = [...(s.risks ?? [])];
    // цена метки из прежнего `perTag` — тот же смысл (цена каждой заявки с меткой), риск p = 1; не дублируем молча
    if (c.perTag?.[tag] !== undefined) { risks.push({ label: 'цена метки (costs.perTag)', p: 1, cost: c.perTag[tag]! }); notes.push(`обход «${tag}»: цена метки из costs.perTag включена в риск как «всегда» (p = 1)`); }
    const nWk = base.map((r) => wk(tg(r)?.departed ?? 0));
    const riskLines: BypassRiskLine[] = risks.map((r) => ({
      label: r.label, p: r.p, cost: r.cost,
      perWeek: band(nWk.map((n) => n * rangeOf(r.p).mid * rangeOf(r.cost).mid), true),
      perWeekRange: { lo: 0, hi: 0 },
    }));
    for (const [i, r] of risks.entries()) {
      const lo = band(nWk.map((n) => n * rangeOf(r.p).lo * rangeOf(r.cost).lo), true);
      const hi = band(nWk.map((n) => n * rangeOf(r.p).hi * rangeOf(r.cost).hi), true);
      riskLines[i]!.perWeekRange = { lo: Number.isFinite(lo.lo) ? lo.lo : lo.mean, hi: Number.isFinite(hi.hi) ? hi.hi : hi.mean };
    }
    const riskPerWeek = band(nWk.map((n) => n * riskPerDeparture(risks, 'mid')), true);
    const rLo = band(nWk.map((n) => n * riskPerDeparture(risks, 'lo')), true);
    const rHi = band(nWk.map((n) => n * riskPerDeparture(risks, 'hi')), true);
    const riskRange = { lo: Number.isFinite(rLo.lo) ? rLo.lo : rLo.mean, hi: Number.isFinite(rHi.hi) ? rHi.hi : rHi.mean };
    const meanNWk = nWk.reduce((a, b) => a + b, 0) / nWk.length;
    const incidentWeekProb = risks.length > 0 && s.risks !== undefined
      ? 1 - (s.risks.reduce((acc, r) => acc * (1 - rangeOf(r.p).mid), 1)) ** meanNWk : undefined;
    const share = band(base.map((r) => (r.departures > 0 ? (tg(r)?.departed ?? 0) / r.departures : 0)));
    const leadBypass = band(base.map((r) => tg(r)?.leadMean ?? NaN).filter(Number.isFinite));
    const leadAll = band(base.map((r) => r.leadMean));
    const label = s.label ?? tag;
    const line: BypassLine = {
      tag, label, share, perWeekCount: band(nWk), leadBypass, leadAll, risks: riskLines, riskPerWeek, riskRange,
      ...(incidentWeekProb !== undefined ? { incidentWeekProb } : {}), leakAssumed: s.banLeak === undefined, text: [],
    };
    // запрет: прогон(ы) движка на тех же сидах; вилка утечки — два прогона (края)
    const leakR = rangeOf(s.banLeak ?? 0);
    const leaks = leakR.lo === leakR.hi ? [leakR.lo] : [leakR.lo, leakR.hi];
    const variants: BypassVariant[] = [];
    for (const leak of leaks) {
      const bn = banBypassNet(net, tag, leak);
      if ('refused' in bn) { line.banRefused = bn.refused; break; }
      const ban = runBan(bn);
      if ('refused' in ban) { line.banRefused = ban.refused; break; }
      const W1 = (r: RunResult): number => wk(lostCount(r, 'all'));
      const m0 = moneyOfFindings(net, base, W) !== undefined ? base.map((r) => moneyOfFindings(net, [r], W)!.total.perWeek) : undefined;
      const m1 = m0 !== undefined ? ban.map((r) => moneyOfFindings(bn, [r], W)!.total.perWeek) : undefined;
      // при запрете метка осталась только у ушедших вне системы — её «цену находок» (perTag) убираем из сравнения:
      // она учтена в скрытом риске ниже
      const tagMoney = (r: RunResult): number => (c.perTag?.[tag] !== undefined ? c.perTag[tag]! * wk(tg(r)?.departed ?? 0) : 0);
      // занятость шага — среднее число дел в работе за окно (ряд движка, один бакет на окно): есть и у шагов пула,
      // где ρ станции не определена
      const ut = (rs: readonly RunResult[], id: string): number => rs.reduce((a, r) => a + (r.series ?? []).filter((p) => p.node === id).reduce((b, p) => b + p.busy * p.dt, 0) / W, 0) / rs.length;
      const loadUp = net.stations.map((st) => ({ id: st.id, from: ut(base, st.id), to: ut(ban, st.id) }))
        .filter((x) => Number.isFinite(x.from) && Number.isFinite(x.to) && x.to - x.from > 0.005)
        .sort((a, b) => (b.to - b.from) - (a.to - a.from)).slice(0, 3);
      variants.push({
        leak,
        dLeadMean: paired(base.map((r) => r.leadMean), ban.map((r) => r.leadMean)),
        dLeadP95: paired(base.map((r) => r.leadP95), ban.map((r) => r.leadP95)),
        dThroughputPerWeek: paired(base.map((r) => wk(r.departures)), ban.map((r) => wk(r.departures))),
        dLostPerWeek: paired(base.map(W1), ban.map(W1)),
        ...(m0 !== undefined && m1 !== undefined ? { dFindingsMoney: paired(m0.map((x, i) => x - tagMoney(base[i]!)), m1.map((x, i) => x - tagMoney(ban[i]!))) } : {}),
        hiddenRiskPerWeek: band(ban.map((r) => wk(tg(r)?.departed ?? 0) * riskPerDeparture(risks, 'mid')), true),
        loadUp,
      });
    }
    if (variants.length > 0) line.ban = variants;
    line.text = bypassText(line, c.currency ?? '');
    lines.push(line);
  }
  return { lines, notes };
}

function bypassText(l: BypassLine, cur: string): string[] {
  const T: string[] = [];
  T.push(`Обход «${l.label}» (метка «${l.tag}»): ${fmtBand({ mean: l.share.mean * 100, lo: l.share.lo * 100, hi: l.share.hi * 100 }, 1, ' %')} ушедших заявок, ${fmtBand(l.perWeekCount, 1)} в неделю (движок).`);
  T.push(`  время прохода обходом ${fmtBand(l.leadBypass, 2)}, все заявки ${fmtBand(l.leadAll, 2)} (движок).`);
  if (l.risks.length === 0) T.push('  цена риска не задана (costs.bypass.<метка>.risks) — во что обходится обход, в деньгах не сказать.');
  else {
    T.push(`  Отслеживать (по ушедшим обходом — нижняя граница: потерянные после обхода, незавершённые и повторный обход той же заявки не считаются): риск обходится в ${fmtBand(l.riskPerWeek, 0)} ${cur}/нед; с краями вилок вероятности и цены — ${fmt(l.riskRange.lo, 0)}…${fmt(l.riskRange.hi, 0)} ${cur}/нед (вероятности и цены — вход человека, не замер).`);
    for (const r of l.risks) T.push(`    · ${r.label}: p ${typeof r.p === 'number' ? fmt(r.p, 3) : `${fmt(r.p[0], 3)}…${fmt(r.p[1], 3)}`} × ${typeof r.cost === 'number' ? fmt(r.cost, 0) : `${fmt(r.cost[0], 0)}…${fmt(r.cost[1], 0)}`} ${cur} → ${fmtBand(r.perWeek, 0)} ${cur}/нед`);
    if (l.incidentWeekProb !== undefined) T.push(`  хотя бы один случай за неделю — с вероятностью ${fmt(l.incidentWeekProb * 100, 0)} % (середина вилок, независимые случаи — допущение).`);
  }
  if (l.banRefused !== undefined) T.push(`  Запретить: не посчитано — ${l.banRefused}.`);
  for (const v of l.ban ?? []) {
    T.push(`  Запретить (вне системы останется ${fmt(v.leak * 100, 0)} %${l.leakAssumed ? ' — допущение «все подчинились», лучший случай для запрета; задайте costs.bypass.<метка>.banLeak' : ''}): работа ложится на регламентный путь —`);
    T.push(`    время прохода ${fmtBand(v.dLeadMean, 2, '')} (среднее), p95 ${fmtBand(v.dLeadP95, 2)}; поток ${fmtBand(v.dThroughputPerWeek, 1)}/нед; потери ${fmtBand(v.dLostPerWeek, 1)}/нед (разница с отслеживанием, те же сиды).`);
    if (v.loadUp.length > 0) T.push(`    занятость растёт (дел в работе в среднем): ${v.loadUp.map((x) => `${x.id} ${fmt(x.from, 2)} → ${fmt(x.to, 2)}`).join(', ')}.`);
    if (v.dFindingsMoney !== undefined) T.push(`    деньги ожидания и потерь: ${fmtBand(v.dFindingsMoney, 0)} ${cur}/нед.`);
    if (v.leak > 0) T.push(`    риск ушедших вне системы ${fmtBand(v.hiddenRiskPerWeek, 0)} ${cur}/нед — остаётся, но в данных его больше не видно.`);
  }
  return T;
}

/* ─────────────────────── 2. ДЕНЬГИ ПО КЛАССАМ, ABC ─────────────────────── */

export type AbcGroup = 'A' | 'B' | 'C';
export interface AbcRow { id: string; value: Band; share: number; group: AbcGroup; /** доля повторов, где класс в той же группе */ stable: number }
export interface AbcAxis { axis: 'revenue' | 'margin' | 'load'; unit: string; rows: AbcRow[]; refused?: string }

export interface ClassMoney {
  id: string;
  perWeekCount: Band;
  revenue?: Band;
  labour?: Band;
  direct?: Band;
  margin?: Band;
  /** нагрузка: время работы шагов на заявки класса в неделю (единицы модели) */
  load?: Band;
}

/** ABC-границы: накопленная доля до 80 % — A, до 95 % — B, остальное — C (класс, переходящий границу, — в старшую) */
export const ABC_BOUNDS = { A: 0.8, B: 0.95 } as const;

export function abcGroups(values: readonly number[]): AbcGroup[] {
  const total = values.reduce((a, b) => a + Math.max(0, b), 0);
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v || a.i - b.i);
  const out: AbcGroup[] = new Array(values.length).fill('C');
  let before = 0;
  for (const { v, i } of order) {
    const share = total > 0 ? before / total : 1;
    out[i] = share < ABC_BOUNDS.A ? 'A' : share < ABC_BOUNDS.B ? 'B' : 'C';
    before += Math.max(0, v);
  }
  return out;
}

const pick = <T>(m: Record<string, T> | undefined, k: string): T | undefined => (m === undefined ? undefined : Object.hasOwn(m, k) ? m[k] : Object.hasOwn(m, '*') ? m['*'] : undefined);

/**
 * ревью U3-П4 (M2): доля выручки, которая не придёт, — неоплата бывает только у НЕпредоплаченной части:
 * (1 − предоплата) × неоплата (середина вилки; края — в строке неоплаты цикла денег). Одна формула для маржи и цикла.
 */
export function unpaidShare(net: SandboxNet, cls: string | null, at: 'lo' | 'mid' | 'hi' = 'mid'): number {
  const t = pick(net.costs?.payment, cls ?? '*');
  return (1 - (t?.prepay ?? 0)) * rangeOf(t?.badDebt ?? 0)[at];
}

/** выручка одной ушедшей заявки сочетания (класс, метки); undefined — цены нет */
export function revenueOf(net: SandboxNet, cls: string | null, tags: readonly string[]): number | undefined {
  const c = net.costs ?? {};
  for (const [tag, v] of Object.entries(c.revenueByTag ?? {})) {
    if (!tags.includes(tag)) continue;
    if (typeof v === 'number') return v;
    const x = pick(v, cls ?? '*');
    if (x !== undefined) return x;
  }
  return pick(c.revenueByClass, cls ?? '*') ?? c.revenuePerUnit;
}

/** ставка шага за единицу времени: своя у шага; у шага пула — средняя ставка умеющих (допущение) */
function stationRate(net: SandboxNet, id: string): number | undefined {
  const st = net.stations.find((s) => s.id === id);
  if (st === undefined) return undefined;
  if (st.staffedBy !== 'pool') return st.rate;
  const rs = (net.resources ?? []).filter((r) => Object.hasOwn(r.skills, id) && r.rate !== undefined).map((r) => r.rate!);
  return rs.length > 0 ? rs.reduce((a, b) => a + b, 0) / rs.length : undefined;
}

export interface ClassEconomics {
  classes: ClassMoney[];
  abc: AbcAxis[];
  /** ABC по маршрутам (класс × метки) — по выручке и числу (нагрузку по маршруту движок не делит) */
  routes: Array<{ cls: string | null; tags: string[]; perWeekCount: Band; revenue?: Band; group?: AbcGroup }>;
  cash: CashLine[];
  notes: string[];
  text: string[];
}

export interface CashLine {
  id: string;
  terms: { prepay: number; delay: NumOrRange; badDebt: NumOrRange; assumed: boolean };
  /** время прохода класса (движок), единицы модели */
  lead: Band;
  /** цикл денег: от затрат (приём) до оплаты = (1 − предоплата) × (проход + задержка) */
  cycle: Band;
  cycleRange: { lo: number; hi: number };
  /** деньги в обороте (среднее, по Литтлу): незавершёнка по затратам + дебиторка − предоплаты */
  tied?: Band;
  tiedRange?: { lo: number; hi: number };
  receivables?: Band;
  badDebtPerWeek?: Band;
  /** с краями вилки неоплаты */
  badDebtRange?: { lo: number; hi: number };
}

export function classEconomics(net: SandboxNet, cfg: LayerRunCfg, reps: readonly RunResult[]): ClassEconomics {
  const c = net.costs ?? {};
  const W = cfg.horizon - cfg.warmup;
  const perWeek = c.unitsPerWeek ?? 168;
  const wk = (x: number): number => (x / W) * perWeek;
  const notes: string[] = [];
  const hasCls = (net.source.classes?.length ?? 0) > 0;
  const ids: Array<string | null> = hasCls ? net.source.classes!.map((k) => k.id) : [null];
  const name = (id: string | null): string => id ?? 'весь поток';
  const mixOf = (r: RunResult): NonNullable<RunResult['departedMix']> => r.departedMix ?? [];
  // нагрузка и труд по классу: занятость шагов по классам (движок) × длительность бакета (× ставка шага)
  const noRate = new Set<string>();
  const loadLab = (r: RunResult, k: number): { load: number; labour: number } => {
    let load = 0; let labour = 0;
    for (const p of r.series ?? []) {
      if (!net.stations.some((s) => s.id === p.node)) continue;
      const busy = hasCls ? (p.busyByClass?.[k] ?? 0) : p.busy;
      const t = busy * p.dt;
      load += t;
      const rate = stationRate(net, p.node);
      if (rate === undefined) { if (t > 0) noRate.add(p.node); } else labour += t * rate;
    }
    return { load, labour };
  };
  // индекс класса в движке (порядок приоритета) — по leadByClass
  const engIdx = (r: RunResult, id: string | null): number => (id === null ? 0 : (r.leadByClass ?? []).findIndex((x) => x.id === id));
  let revMissing = false;
  /** по классу и повтору: ушедших, выручка, затраты (труд + прямые) за окно — для цикла денег */
  const repData: Array<Array<{ n: number; rev: number; cost: number; L: number }>> = [];
  const classes: ClassMoney[] = ids.map((id) => {
    const cnt = reps.map((r) => mixOf(r).filter((m) => m.cls === id).reduce((a, m) => a + m.n, 0));
    const rev = reps.map((r) => {
      let s = 0;
      for (const m of mixOf(r).filter((x) => x.cls === id)) {
        const v = revenueOf(net, m.cls, m.tags);
        if (v === undefined) { if (m.n > 0) revMissing = true; return NaN; }
        s += v * m.n;
      }
      return s;
    });
    const ll = reps.map((r) => loadLab(r, engIdx(r, id)));
    const dir = pick(c.directByClass, id ?? '*');
    const bd = unpaidShare(net, id);
    repData.push(reps.map((r, i) => {
      const ms = mixOf(r).filter((m) => m.cls === id);
      const n = cnt[i]!;
      return { n, rev: rev[i]!, cost: ll[i]!.labour + (dir ?? 0) * n, L: n > 0 ? ms.reduce((a, m) => a + m.leadSum, 0) / n : NaN };
    }));
    const row: ClassMoney = { id: name(id), perWeekCount: band(cnt.map(wk)), load: band(ll.map((x) => wk(x.load))) };
    const anyRate = ll.some((x) => x.labour > 0);
    if (anyRate) row.labour = band(ll.map((x) => wk(x.labour)));
    if (dir !== undefined) row.direct = band(cnt.map((n) => wk(n * dir)));
    if (rev.every(Number.isFinite)) {
      row.revenue = band(rev.map(wk));
      row.margin = band(rev.map((v, i) => wk(v * (1 - bd) - ll[i]!.labour - (dir ?? 0) * cnt[i]!)));
    }
    return row;
  });
  if (revMissing) notes.push('выручка не задана для части ушедших (нет revenueByTag / revenueByClass / revenuePerUnit) — выручка и маржа этих классов не посчитаны');
  if (noRate.size > 0) notes.push(`нет ставки на шагах ${[...noRate].join(', ')} — их труд не вычтен из маржи (нагрузка посчитана)`);
  if (net.stations.some((s) => s.staffedBy === 'pool')) notes.push('у шагов пула ставка — средняя по умеющим (допущение: кто именно делал, деньги не различают)');
  if (classes.some((x) => x.labour !== undefined)) notes.push('труд = занятость шага заявками класса × ставка; у многозадачных шагов занятость считает дела, а не людей — труд завышен');
  notes.push('нагрузка включает работу по заявкам, не дошедшим до выдачи (ушли, в работе на конце окна) — это нагрузка без выручки');

  // ABC по осям; устойчивость — доля повторов с той же группой
  const abc: AbcAxis[] = [];
  const axes: Array<{ axis: AbcAxis['axis']; unit: string; get: (x: ClassMoney) => Band | undefined; perRep: (r: RunResult, id: string | null) => number }> = [
    { axis: 'revenue', unit: c.currency ?? '', get: (x) => x.revenue, perRep: (r, id) => mixOf(r).filter((m) => m.cls === id).reduce((a, m) => a + (revenueOf(net, m.cls, m.tags) ?? NaN) * m.n, 0) },
    { axis: 'margin', unit: c.currency ?? '', get: (x) => x.margin, perRep: (r, id) => {
      const dir = pick(c.directByClass, id ?? '*') ?? 0;
      const bd = unpaidShare(net, id);
      const ms = mixOf(r).filter((m) => m.cls === id);
      const rev = ms.reduce((a, m) => a + (revenueOf(net, m.cls, m.tags) ?? NaN) * m.n, 0);
      return rev * (1 - bd) - loadLab(r, engIdx(r, id)).labour - dir * ms.reduce((a, m) => a + m.n, 0);
    } },
    { axis: 'load', unit: 'ед. времени работы', get: (x) => x.load, perRep: (r, id) => loadLab(r, engIdx(r, id)).load },
  ];
  for (const ax of axes) {
    if (!hasCls) { abc.push({ axis: ax.axis, unit: ax.unit, rows: [], refused: 'в модели нет классов заявок — ABC по одному классу смысла не имеет (см. ABC по маршрутам)' }); continue; }
    const vals = classes.map(ax.get);
    if (vals.some((v) => v === undefined)) { abc.push({ axis: ax.axis, unit: ax.unit, rows: [], refused: ax.axis === 'load' ? 'нагрузка не посчитана' : 'нет выручки для всех классов — ось не построена' }); continue; }
    if (ax.axis === 'margin' && vals.some((v) => v!.mean < 0)) notes.push('у части классов маржа отрицательна — в ABC по марже они в C, а в жизни это кандидаты на пересмотр цены');
    const means = vals.map((v) => v!.mean);
    const g = abcGroups(means);
    const total = means.reduce((a, b) => a + Math.max(0, b), 0);
    const repG = reps.map((r) => abcGroups(ids.map((id) => ax.perRep(r, id))));
    abc.push({
      axis: ax.axis, unit: ax.unit,
      rows: classes.map((x, i) => ({ id: x.id, value: vals[i]!, share: total > 0 ? Math.max(0, means[i]!) / total : 0, group: g[i]!, stable: repG.filter((rg) => rg[i] === g[i]).length / reps.length }))
        .sort((a, b) => b.value.mean - a.value.mean),
    });
  }

  // маршруты (класс × метки): число и выручка
  const keys = new Map<string, { cls: string | null; tags: string[] }>();
  for (const r of reps) for (const m of mixOf(r)) keys.set(JSON.stringify([m.cls, m.tags]), { cls: m.cls, tags: m.tags });
  const routes = [...keys.values()].map((k) => {
    const n = reps.map((r) => mixOf(r).find((m) => m.cls === k.cls && JSON.stringify(m.tags) === JSON.stringify(k.tags))?.n ?? 0);
    const v = revenueOf(net, k.cls, k.tags);
    return { cls: k.cls, tags: k.tags, perWeekCount: band(n.map(wk)), ...(v !== undefined ? { revenue: band(n.map((x) => wk(x * v))) } : {}) };
  });
  if (routes.every((r) => r.revenue !== undefined)) {
    const g = abcGroups(routes.map((r) => r.revenue!.mean));
    routes.forEach((r, i) => Object.assign(r, { group: g[i] }));
  }
  routes.sort((a, b) => (b.revenue?.mean ?? b.perWeekCount.mean) - (a.revenue?.mean ?? a.perWeekCount.mean));

  const cash = cashCycle(net, cfg, repData, classes, ids, notes);
  const ce: ClassEconomics = { classes, abc, routes, cash, notes, text: [] };
  ce.text = economicsText(ce, c.currency ?? '', perWeek);
  return ce;
}

/* ─────────────────────────── 3. ЦИКЛ ДЕНЕГ ─────────────────────────── */

function cashCycle(net: SandboxNet, cfg: LayerRunCfg, repData: ReadonlyArray<ReadonlyArray<{ n: number; rev: number; cost: number; L: number }>>, classes: readonly ClassMoney[], ids: ReadonlyArray<string | null>, notes: string[]): CashLine[] {
  const c = net.costs ?? {};
  const W = cfg.horizon - cfg.warmup;
  const perWeek = c.unitsPerWeek ?? 168;
  let assumedAny = false;
  const edge = (lo: Band, hi: Band): { lo: number; hi: number } => ({ lo: Number.isFinite(lo.lo) ? lo.lo : lo.mean, hi: Number.isFinite(hi.hi) ? hi.hi : hi.mean });
  const out = ids.map((id, i): CashLine => {
    const t: PaymentTerms | undefined = pick(c.payment, id ?? '*');
    const assumed = t === undefined;
    if (assumed) assumedAny = true;
    const q = t?.prepay ?? 0;
    const D = rangeOf(t?.delay ?? 0);
    const B = t?.badDebt ?? 0;
    const rd = repData[i]!.filter((x) => Number.isFinite(x.L));
    const cyc = (d: number): number[] => rd.map((x) => (1 - q) * (x.L + d));
    const line: CashLine = {
      id: id ?? 'весь поток', terms: { prepay: q, delay: t?.delay ?? 0, badDebt: B, assumed }, lead: band(rd.map((x) => x.L)), cycle: band(cyc(D.mid)),
      cycleRange: edge(band(cyc(D.lo)), band(cyc(D.hi))),
    };
    if (classes[i]!.revenue !== undefined) {
      // Литтл по повтору: (поток затрат × проход) + (поток выручки × (1 − q) × задержка) − (поток выручки × q × проход);
      // затраты — с момента приёма (верхняя оценка срока), поток — за окно наблюдения
      const tied = (d: number): number[] => rd.map((x) => (x.cost / W) * x.L + (x.rev / W) * (1 - q) * d - (x.rev / W) * q * x.L);
      line.tied = band(tied(D.mid));
      line.tiedRange = edge(band(tied(D.lo)), band(tied(D.hi)));
      line.receivables = band(rd.map((x) => (x.rev / W) * (1 - q) * D.mid));
      if (B !== 0) {
        const bdw = (at: 'lo' | 'mid' | 'hi'): Band => band(rd.map((x) => (x.rev / W) * perWeek * unpaidShare(net, id, at)), true);
        line.badDebtPerWeek = bdw('mid');
        line.badDebtRange = edge(bdw('lo'), bdw('hi'));
      }
    }
    return line;
  });
  if (assumedAny) notes.push('условия оплаты не заданы для части классов (costs.payment) — принято «оплата при выдаче, без предоплаты» (допущение)');
  notes.push('цикл денег считает затраты с момента приёма заявки — верхняя оценка срока (труд идёт по ходу прохода)');
  return out;
}

function economicsText(ce: ClassEconomics, cur: string, perWeek: number): string[] {
  const T: string[] = [];
  const u = perWeek === 168 ? 'ч' : 'ед.';
  T.push('Деньги по классам в неделю (среднее [95% ДИ], движок × цены модели):');
  for (const x of ce.classes) {
    const parts = [`${fmtBand(x.perWeekCount, 1)} заявок`];
    if (x.revenue) parts.push(`выручка ${fmtBand(x.revenue, 0)} ${cur}`);
    if (x.margin) parts.push(`маржа ${fmtBand(x.margin, 0)} ${cur}`);
    if (x.load) parts.push(`нагрузка ${fmtBand(x.load, 1)} ${u} работы`);
    T.push(`  ${x.id}: ${parts.join(', ')}`);
  }
  for (const ax of ce.abc) {
    const nm = ax.axis === 'revenue' ? 'по выручке' : ax.axis === 'margin' ? 'по марже' : 'по нагрузке';
    if (ax.refused !== undefined) { T.push(`ABC ${nm}: не построено — ${ax.refused}.`); continue; }
    T.push(`ABC ${nm}: ${ax.rows.map((r) => `${r.id} — ${r.group} (${fmt(r.share * 100, 0)} %, устойчиво в ${fmt(r.stable * 100, 0)} % повторов)`).join('; ')}.`);
  }
  const rt = ce.routes.filter((r) => r.revenue !== undefined).slice(0, 6);
  if (rt.length > 0) T.push(`Маршруты по выручке: ${rt.map((r) => `${r.cls ?? 'все'}${r.tags.length > 0 ? ` [${r.tags.join(', ')}]` : ''} — ${fmtBand(r.revenue!, 0)} ${cur}${r.group ? ` (${r.group})` : ''}`).join('; ')}.`);
  T.push('Цикл денег (от затрат до оплаты):');
  for (const x of ce.cash) {
    const d = typeof x.terms.delay === 'number' ? fmt(x.terms.delay, 1) : `${fmt(x.terms.delay[0], 1)}…${fmt(x.terms.delay[1], 1)}`;
    T.push(`  ${x.id}: проход ${fmtBand(x.lead, 1)} ${u} (движок) + оплата через ${d} ${u}${x.terms.prepay > 0 ? `, предоплата ${fmt(x.terms.prepay * 100, 0)} %` : ''}${x.terms.assumed ? ' (условия — допущение)' : ''} → цикл ${fmtBand(x.cycle, 1)} ${u}${x.cycleRange.lo !== x.cycle.lo || x.cycleRange.hi !== x.cycle.hi ? `, с краями вилки ${fmt(x.cycleRange.lo, 1)}…${fmt(x.cycleRange.hi, 1)}` : ''}`);
    if (x.tied) T.push(`    в обороте ${fmtBand(x.tied, 0)} ${cur} (незавершёнка + дебиторка − предоплаты, по Литтлу)${x.tiedRange ? `, с краями вилки ${fmt(x.tiedRange.lo, 0)}…${fmt(x.tiedRange.hi, 0)}` : ''}; дебиторка ${fmtBand(x.receivables!, 0)} ${cur}`);
    if (x.badDebtPerWeek) T.push(`    неоплата ${fmtBand(x.badDebtPerWeek, 0)} ${cur}/нед${x.badDebtRange ? `, с краями вилки ${fmt(x.badDebtRange.lo, 0)}…${fmt(x.badDebtRange.hi, 0)}` : ''} (в марже — середина вилки)`);
  }
  for (const n of ce.notes) T.push(`⚠ ${n}`);
  return T;
}

/* ─────────────────────────── СБОРКА ─────────────────────────── */

export interface MoneyLayersReport {
  seed: number; R: number; warmup: number; horizon: number;
  bypass: BypassLine[];
  economics: ClassEconomics;
  notes: string[];
  text: string[];
}

export function moneyLayers(net: SandboxNet, cfg: LayerRunCfg): MoneyLayersReport | { refused: string } {
  if (!(cfg.R >= 2)) return { refused: 'нужно ≥ 2 повторов — иначе разброс неизвестен' };
  const base = runLayerReps(net, cfg);
  if ('refused' in base) return base;
  const bp = bypassReport(net, cfg, base, (n) => runLayerReps(n, cfg));
  const economics = classEconomics(net, cfg, base);
  const text: string[] = [];
  if (bp.lines.length === 0) text.push('Обходов не задано (costs.bypass) — неформальные маршруты не оценены.');
  for (const l of bp.lines) text.push(...l.text);
  for (const n of bp.notes) text.push(`⚠ ${n}`);
  text.push(...economics.text);
  return { ...cfg, bypass: bp.lines, economics, notes: bp.notes, text };
}
