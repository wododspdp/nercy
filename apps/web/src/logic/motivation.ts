/**
 * MOTIVATION / ROLE INCOME on top of "Departments".
 *
 * The reference case (anonymized): a branch senior must always be in the office and is taken off handover, where a
 * manager sells insurance (up to +40 % of the salary), while the senior role pays +15 % — the role is poorer than the one
 * it is drawn from; nobody wants it, presence is low, and waiting at the senior is the main bottleneck.
 *
 * Motivation is NOT physics: the engine knows nothing about it and it does not enter the scenario hash. Everything is
 * computed from the "Departments" section (`DepartmentsResult`: jobs taken by step, presence, waiting at the entry), not guessed. Two modes:
 *  1) income is set (`departments[].income` and/or `resources[].income`) → every person's monthly income from the record,
 *     the check "the needed role is poorer than its source role" (L041_ROLE_POORER), the price of waiting at the role, levers with numbers;
 *  2) no income → a HYPOTHESIS from symptoms (the role's steps are done by people of other departments / low presence / the
 *     longest waiting is at the role — ≥ 2 of 3 are needed): "check the role income against the source role" (L042_ROLE_INCOME_HYPOTHESIS).
 * Empty = empty: no data — the number is `null` with a stated reason, never invented.
 */
import type { SandboxNet, RoleIncome, DepartmentDef } from './sandbox.js';
import { departmentsSeries, ciOf, ciOfNonNeg, type DepartmentsResult, type DepartmentRow, type Ci } from './departments.js';
import { cmpCode } from './cmp.js';

/** weeks in a month — a month is counted as 52/12 weeks (the default) */
export const WEEKS_PER_MONTH = 52 / 12;
/** the "low presence" threshold when the role has not set its own `requires.presence` (the default) */
export const LOW_PRESENCE = 0.5;

export type Symptom = 'noAssignment' | 'lowPresence' | 'longestWait';

export interface IncomePersonRow {
  id: string;
  label: string;
  role: string | null;
  /** salary × (1 + bonus) per month */
  fixed: number;
  /** the piece-rate part per month; null — cannot be converted to a month (no `costs.unitsPerWeek`) */
  piece: number | null;
  total: number | null;
  pieceBySteps: Array<{ step: string; served: number; perMonth: number | null }>;
  /** whose income is used: the person's own or the role's */
  from: 'person' | 'role';
  /** 95 % CI of monthly income over replications; null — fewer than 2 replications or the income cannot be computed */
  totalCi?: Ci | null;
}

export interface RoleMotivationRow {
  role: string;
  title: string;
  source: string | null;
  sourceTitle: string | null;
  /** the source role is inferred from the record (whose people do the role's steps), not set by `drawnFrom` */
  sourceInferred: boolean;
  /** mean monthly income of a person of the role / of the source; null — not set or cannot be computed */
  roleIncome: number | null;
  sourceIncome: number | null;
  /** the role income by formula (the role has no people) */
  roleFromFormula: boolean;
  /** (role − source) / source */
  gapShare: number | null;
  /** the monthly piece-rate part of a source person on the steps the role is taken off (`requires.offSteps`) */
  lostSales: number | null;
  /** which role bonus (percent of the salary) would level the role income with the source; the current one is `bonusNowPct` */
  bonusNeededPct: number | null;
  bonusNowPct: number | null;
  presence: number | null;
  presenceRequired: number | null;
  /** waiting at the role: per pass (model units) and the share of lead time — from the "Departments" section */
  waitPerPass: number;
  waitShare: number;
  /** mean waiting at the entry of handoffs into the role from other departments (model units); null — no handoffs into the role */
  entryWait: number | null;
  /** waiting at the role entry (handoffs into it): job-units per week; null — no `costs.unitsPerWeek` (then `entryLossPerUnit`) */
  entryLossPerWeek: number | null;
  entryLossPerUnit: number;
  /**
   * the money of this waiting per week: × `costs.waitPerHour["*"]`; with per-class prices — Σ over handoffs into the role
   * (the job's waiting × the price of its class, otherwise "*"); null — no price
   */
  waitMoneyPerWeek: number | null;
  /** classes without a price of an hour of waiting (their waiting did not enter the money); the field exists only with per-class prices */
  waitMoneyUnpriced?: string[];
  /** 95 % CI of the monthly role / source income and of the paired difference "role − source" over replications; null — cannot be computed */
  roleIncomeCi?: Ci | null;
  sourceIncomeCi?: Ci | null;
  gapCi?: Ci | null;
  /** the difference "role − source" exceeds the replication noise (the CI of the difference does not cover 0); null — cannot be checked */
  gapSure?: boolean | null;
  /** the role took jobs of steps it is taken off (the removal is not carried out in the model — the skill is there) */
  offStepsServed: number;
  symptoms: Symptom[];
  /**
   * symptoms present by the mean but within the replication noise — not counted (they are not in `symptoms`).
   * Field absent — there are none (or it cannot be checked: fewer than 2 replications, or the section was assembled by hand — then the symptom is by the mean)
   */
  noisySymptoms?: Symptom[];
  /**
   * 'indistinct' — by the mean the role is poorer, but the difference "role − source" is within the replication noise
   * (`gapSure = false`): "poorer" is not claimed, there is no L041 and no levers — more replications are needed.
   * "Not poorer" by the mean within the noise is 'indistinct' too (except a difference identical in all replications)
   */
  verdict: 'poorer' | 'indistinct' | 'ok' | 'unknown' | 'hypothesis';
  /** why the verdict is "cannot be computed" */
  reason: string | null;
  levers: string[];
}

export interface MotivationResult {
  mode: 'income' | 'hypothesis';
  currency: string | null;
  /** model time unit (h, min…) — the label of waiting times */
  unitShort: string;
  people: IncomePersonRow[];
  roles: RoleMotivationRow[];
  /**
   * without income — the declared roles (`requires` / `drawnFrom`) checked by symptoms for which there is no hypothesis
   * (fewer than 2 counted). Such roles used to be silent — "checked, clean" could not be told from "not checked".
   */
  cleared?: Array<{ role: string; title: string; symptoms: Symptom[]; noisySymptoms: Symptom[] }>;
  method: string[];
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const mean = (xs: number[]): number | null => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);

/** Income is set in the model for at least one role or person (mode 1). */
export const hasIncome = (net: SandboxNet): boolean =>
  (net.departments ?? []).some((d) => d.income !== undefined) || (net.resources ?? []).some((r) => r.income !== undefined);

/** The model touches motivation: income, role requirements or a source role. */
const usesMotivation = (net: SandboxNet): boolean =>
  hasIncome(net) || (net.departments ?? []).some((d) => d.requires !== undefined || d.drawnFrom !== undefined);

/** Problems in the description of income and role requirements — in plain Russian text (L040_INCOME); the path is in the package's terms. */
export function incomeProblems(net: SandboxNet): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  if (!usesMotivation(net)) return out;
  const defs = net.departments ?? [];
  const steps = new Set(net.stations.map((s) => s.id));
  const known = new Set(defs.map((d) => d.id));
  const stepName = (id: string): string => `«${net.stations.find((s) => s.id === id)?.label ?? id}»`;
  if (defs.length === 0) out.push({ path: '/model/resources', text: 'доход задан, но отделов (ролей) нет — роли не сравнить: доход считается только в разделе «Отделы»' });
  const income = (inc: unknown, path: string, who: string): void => {
    if (inc === null || typeof inc !== 'object' || Array.isArray(inc)) { out.push({ path, text: `${who}: доход — объект {base, roleBonusPct, piece}` }); return; }
    const o = inc as RoleIncome & Record<string, unknown>;
    if (o.base !== undefined && !(isNum(o.base) && o.base >= 0)) out.push({ path: `${path}/base`, text: `${who}: оклад — число ≥ 0` });
    if (o.base === undefined) out.push({ path: `${path}/base`, text: `${who}: оклад не задан — считается 0` });
    if (o.roleBonusPct !== undefined) {
      if (!(isNum(o.roleBonusPct) && o.roleBonusPct >= 0)) out.push({ path: `${path}/roleBonusPct`, text: `${who}: надбавка за роль — проценты ≥ 0` });
      else if (o.roleBonusPct > 0 && o.roleBonusPct < 1) out.push({ path: `${path}/roleBonusPct`, text: `${who}: надбавка ${o.roleBonusPct} — похоже на долю; это проценты (15 — «+15 %»)` });
    }
    if (o.piece !== undefined && !Array.isArray(o.piece)) { out.push({ path: `${path}/piece`, text: `${who}: сдельная часть — список [{step, perItem | pctOfValue + value}]` }); return; }
    (o.piece ?? []).forEach((p, k) => {
      const pp = `${path}/piece/${k}`;
      if (p === null || typeof p !== 'object') { out.push({ path: pp, text: `${who}: сдельная часть №${k + 1} — объект` }); return; }
      if (typeof p.step !== 'string' || !steps.has(p.step)) out.push({ path: `${pp}/step`, text: `${who}: сдельная часть №${k + 1} — шага «${String(p.step)}» нет в модели` });
      const per = p.perItem !== undefined;
      const pct = p.pctOfValue !== undefined;
      if (per === pct) out.push({ path: pp, text: `${who}: сдельная часть №${k + 1} — ровно одно из perItem (деньги за заявку) или pctOfValue (процент от продажи)` });
      if (per && !(isNum(p.perItem) && p.perItem >= 0)) out.push({ path: `${pp}/perItem`, text: `${who}: perItem — число ≥ 0` });
      if (pct && !(isNum(p.pctOfValue) && p.pctOfValue >= 0)) out.push({ path: `${pp}/pctOfValue`, text: `${who}: pctOfValue — проценты ≥ 0` });
      if (pct && !(isNum(p.value) && p.value >= 0)) out.push({ path: `${pp}/value`, text: `${who}: процент от продажи без стоимости продажи (value) — сдельную часть не посчитать` });
      if (p.share !== undefined && !(isNum(p.share) && p.share > 0 && p.share <= 1)) out.push({ path: `${pp}/share`, text: `${who}: share — доля заявок шага с продажей, (0; 1]` });
    });
    if ((o.piece ?? []).length > 0 && net.costs?.unitsPerWeek === undefined) out.push({ path: `${path}/piece`, text: `${who}: сдельную часть не перевести в месяц — не задано costs.unitsPerWeek` });
  };
  defs.forEach((d, i) => {
    const who = `роль «${d.title ?? d.id}»`;
    if (d.income !== undefined) income(d.income, `/model/departments/${i}/income`, who);
    if (d.drawnFrom !== undefined) {
      if (typeof d.drawnFrom !== 'string' || !known.has(d.drawnFrom)) out.push({ path: `/model/departments/${i}/drawnFrom`, text: `${who}: роль-источник «${String(d.drawnFrom)}» — нет такого отдела` });
      else if (d.drawnFrom === d.id) out.push({ path: `/model/departments/${i}/drawnFrom`, text: `${who}: роль-источник — она сама` });
    }
    const r = d.requires as unknown;
    if (r !== undefined) {
      if (r === null || typeof r !== 'object' || Array.isArray(r)) { out.push({ path: `/model/departments/${i}/requires`, text: `${who}: требования — объект {presence, offSteps}` }); return; }
      const q = r as { presence?: unknown; offSteps?: unknown };
      if (q.presence !== undefined && !(isNum(q.presence) && q.presence > 0 && q.presence <= 1)) out.push({ path: `/model/departments/${i}/requires/presence`, text: `${who}: присутствие — доля окна прогона (0; 1]` });
      if (q.offSteps !== undefined) {
        if (!Array.isArray(q.offSteps)) out.push({ path: `/model/departments/${i}/requires/offSteps`, text: `${who}: offSteps — список шагов` });
        else q.offSteps.forEach((s, k) => { if (typeof s !== 'string' || !steps.has(s)) out.push({ path: `/model/departments/${i}/requires/offSteps/${k}`, text: `${who}: шага «${String(s)}» нет в модели` }); });
      }
      const off = Array.isArray(q.offSteps) ? (q.offSteps as unknown[]).filter((s): s is string => typeof s === 'string') : [];
      if (off.length > 0) {
        const can = (net.resources ?? []).filter((p) => p.department === d.id && off.some((s) => (p.skills[s] ?? 0) > 0));
        for (const p of can) out.push({ path: `/model/departments/${i}/requires/offSteps`, text: `${who} снята с шагов ${off.filter((s) => (p.skills[s] ?? 0) > 0).map(stepName).join(', ')}, но у «${p.label ?? p.id}» навык на них есть — в прогоне он их берёт` });
      }
    }
  });
  (net.resources ?? []).forEach((p, i) => { if (p.income !== undefined) income(p.income, `/model/resources/${i}/income`, `человек «${p.label ?? p.id}»`); });
  return out;
}

/** the piece-rate part of one job of a step */
function perOne(p: NonNullable<RoleIncome['piece']>[number]): number | null {
  const each = p.perItem !== undefined ? p.perItem : p.pctOfValue !== undefined && isNum(p.value) ? p.value * p.pctOfValue / 100 : undefined;
  if (!isNum(each)) return null;
  return each * (isNum(p.share) ? p.share : 1);
}

const servedOn = (bySteps: DepartmentsResult['people'][number]['bySteps'], step: string): number =>
  bySteps.filter((x) => x.step === step || x.step.startsWith(`${step}~`)).reduce((a, x) => a + x.served, 0);

/**
 * The price of waiting at a role — waiting at the entry of handoffs into the role (job-units per unit of time and per week) and its money per week:
 * × `costs.waitPerHour["*"]`; with per-class prices — Σ of the money of handoffs into the role. One formula for the role line
 * of "Motivation" and for the price of the presence shortfall.
 */
export function roleEntryLoss(net: SandboxNet, dep: DepartmentsResult, role: string): Pick<RoleMotivationRow, 'entryLossPerUnit' | 'entryLossPerWeek' | 'waitMoneyPerWeek' | 'waitMoneyUnpriced'> {
  const upw = dep.unitsPerWeek;
  const price = net.costs?.waitPerHour?.['*'];
  // per-class prices — the money of waiting at the role comes from the money of handoffs (the job's class); "*" only — the single-price formula
  const byClass = Object.keys(net.costs?.waitPerHour ?? {}).some((k) => k !== '*');
  const into = dep.handoffs.filter((h) => h.to === role);
  const entryLossPerUnit = into.reduce((a, h) => a + h.entryWait * h.perUnit, 0);
  const entryLossPerWeek = upw === null ? null : entryLossPerUnit * upw;
  const classMoney = !byClass || upw === null || into.some((h) => h.money === undefined) ? null : into.reduce((a, h) => a + h.money!.perUnit * upw, 0);
  const waitMoneyPerWeek = byClass ? classMoney : entryLossPerWeek !== null && isNum(price) ? entryLossPerWeek * price : null;
  const waitMoneyUnpriced = byClass ? [...new Set(into.flatMap((h) => h.money?.unpriced ?? []))].sort() : undefined;
  return { entryLossPerUnit, entryLossPerWeek, waitMoneyPerWeek, waitMoneyUnpriced };
}

/**
 * A pure computation from a ready "Departments" section. null — there is nothing to say (mode 2 without symptoms).
 * Called only for a model with departments: without them the output is bit-for-bit unchanged.
 */
export function motivationFromDepartments(net: SandboxNet, dep: DepartmentsResult): MotivationResult | null {
  const defs = net.departments ?? [];
  const def = (id: string | null): DepartmentDef | undefined => (id === null ? undefined : defs.find((d) => d.id === id));
  const title = (id: string): string => def(id)?.title ?? id;
  const stepLabel = (id: string): string => `«${net.stations.find((s) => s.id === id)?.label ?? id}»`;
  const res = net.resources ?? [];
  const upw = dep.unitsPerWeek;
  /** jobs over the window → per month */
  const toMonth = upw === null ? null : (n: number): number => n / dep.window * upw * WEEKS_PER_MONTH;
  const mode: MotivationResult['mode'] = hasIncome(net) ? 'income' : 'hypothesis';

  // ── people's income (mode 1) ──
  const incomeOf = (spec: RoleIncome, bySteps: DepartmentsResult['people'][number]['bySteps']): Omit<IncomePersonRow, 'id' | 'label' | 'role' | 'from'> => {
    const base = isNum(spec.base) ? spec.base : 0;
    const fixed = base * (1 + (isNum(spec.roleBonusPct) ? spec.roleBonusPct : 0) / 100);
    const rows = (spec.piece ?? []).map((p) => {
      const served = servedOn(bySteps, p.step);
      const one = perOne(p);
      return { step: p.step, served, perMonth: toMonth === null || one === null ? null : toMonth(served) * one };
    });
    const piece = rows.some((x) => x.perMonth === null) ? null : rows.reduce((a, x) => a + x.perMonth!, 0);
    return { fixed, piece, total: piece === null ? null : fixed + piece, pieceBySteps: rows };
  };
  const people: IncomePersonRow[] = mode === 'hypothesis' ? [] : dep.people.flatMap((p) => {
    const r = res.find((x) => x.id === p.id);
    const spec = r?.income ?? def(p.home)?.income;
    if (spec === undefined) return [];
    return [{ id: p.id, label: p.label, role: p.home, from: r?.income !== undefined ? 'person' as const : 'role' as const, ...incomeOf(spec, p.bySteps) }];
  });
  const incomeById = new Map(people.map((p) => [p.id, p]));
  // income over replications — the same formula on what was taken in EACH replication (series from the "Departments" section)
  const series = departmentsSeries(dep);
  const R = series === undefined ? 0 : dep.replications;
  const specOf = (pid: string): RoleIncome | undefined => res.find((x) => x.id === pid)?.income ?? def(dep.people.find((x) => x.id === pid)?.home ?? null)?.income;
  const incomeReps = (pid: string): number[] | null => {
    const spec = specOf(pid);
    const rows = series?.served.get(pid);
    if (spec === undefined || rows === undefined || rows.length !== R || R < 2) return null;
    const xs = rows.map((bs) => incomeOf(spec, bs.map((b) => ({ step: b.step, department: null, served: b.served, timeShare: 0 }))).total);
    return xs.some((x) => x === null) ? null : xs as number[];
  };
  for (const p of people) {
    const xs = incomeReps(p.id);
    p.totalCi = xs === null ? null : ciOfNonNeg(xs);
  }

  // ── role symptoms ──
  const rows = dep.departments.filter((d): d is DepartmentRow & { id: string } => d.id !== null);
  const maxWait = Math.max(...rows.map((d) => (Number.isFinite(d.waitPerPass) ? d.waitPerPass : -Infinity)));
  /** whose people (by home department) take the jobs of the role's steps — other than the role's own people */
  const othersOnSteps = (d: DepartmentRow & { id: string }): Map<string, number> => {
    const by = new Map<string, number>();
    for (const p of dep.people) {
      if (p.home === d.id || p.home === null) continue;
      const n = d.steps.reduce((a, s) => a + servedOn(p.bySteps, s), 0);
      if (n > 0) by.set(p.home, (by.get(p.home) ?? 0) + n);
    }
    return by;
  };
  const presenceOf = (id: string): number | null => mean(dep.people.filter((p) => p.home === id && p.availableShare !== null).map((p) => p.availableShare!));
  /** the upper 95 % CI bound of the role's presence over replications; null — cannot be checked (fewer than 2 replications, or the section was assembled by hand) */
  const presenceHi = (id: string): number | null => {
    if (series === undefined) return null; // fewer than 2 replications — ciOf would give null
    const xs = dep.people.filter((p) => p.home === id && p.availableShare !== null).map((p) => series.avail.get(p.id));
    if (xs.length === 0 || xs.some((x) => x === undefined || x.length !== R)) return null;
    return ciOf(Array.from({ length: R }, (_, k) => xs.reduce((a, x) => a + x![k]!, 0) / xs.length))?.hi ?? null;
  };
  /**
   * "the longest waiting" beyond the noise — the paired difference over replications with the department next by waiting
   * length (as with the rank of a handoff in the top list; if there is no next one — against zero): the CI is above zero. null — cannot be checked
   */
  const waitAhead = (d: DepartmentRow & { id: string }): boolean | null => {
    const xa = series?.wait.get(d.id);
    if (xa === undefined || xa.length !== R) return null; // fewer than 2 replications — ciOf would give null
    const next = rows.filter((x) => x !== d && Number.isFinite(x.waitPerPass)).sort((a, b) => b.waitPerPass - a.waitPerPass)[0];
    const xb = next === undefined ? xa.map(() => 0) : series!.wait.get(next.id);
    if (xb === undefined || xb.length !== R) return null;
    const ci = ciOf(xa.map((v, k) => v - xb[k]!));
    return ci === null ? null : ci.lo > 0;
  };
  /**
   * the role's waiting also shows at the entry of handoffs into it (from other departments). In the reference
   * case the senior's waiting per pass is 0.003 h, while handoffs to the senior wait 4.48 h at the entry: the symptom is not
   * visible per pass. The mean over handoffs, weighted by handoffs per unit of time; null — no handoffs into the role.
   */
  const entryOf = (d: DepartmentRow & { id: string }): number | null => {
    const into = dep.handoffs.filter((h) => h.to === d.id && h.from !== d.id && Number.isFinite(h.entryWait));
    const n = into.reduce((a, h) => a + h.perUnit, 0);
    return n > 0 ? into.reduce((a, h) => a + h.entryWait * h.perUnit, 0) / n : null;
  };
  /**
   * for comparing departments — one measure for all: waiting at the entry into the department (an arrival or a handoff from
   * another department, series of the "Departments" section). If the section was assembled by hand (no series) we do not
   * compare: a department without handoffs into it has no entry by handoffs, so the measure would be unequal (the symptom is then per pass only)
   */
  const cmpEntry = (d: DepartmentRow & { id: string }): number | null => series?.entryMean.get(d.id) ?? null;
  const maxEntry = Math.max(...rows.map((d) => cmpEntry(d) ?? -Infinity));
  /** like `waitAhead`, for waiting at the entry: the paired difference with the next by length (none — against zero) */
  const entryAhead = (d: DepartmentRow & { id: string }): boolean | null => {
    const xa = series?.entry.get(d.id);
    if (xa === undefined || xa.length !== R || xa.some((x) => !Number.isFinite(x))) return null;
    const next = rows.filter((x) => x !== d && cmpEntry(x) !== null).sort((a, b) => cmpEntry(b)! - cmpEntry(a)!)[0];
    const xb = next === undefined ? xa.map(() => 0) : series!.entry.get(next.id);
    if (xb === undefined || xb.length !== R || xb.some((x) => !Number.isFinite(x))) return null;
    const ci = ciOf(xa.map((v, k) => v - xb[k]!));
    return ci === null ? null : ci.lo > 0;
  };
  /** role symptoms: counted ones and those within the noise — present by the mean, not beyond the noise */
  const symptomCheck = (d: DepartmentRow & { id: string }): { s: Symptom[]; noisy: Symptom[] } => {
    const s: Symptom[] = [];
    const noisy: Symptom[] = [];
    if (d.people.length === 0 && d.steps.length > 0 && othersOnSteps(d).size > 0) s.push('noAssignment');
    const pr = presenceOf(d.id);
    const need = def(d.id)?.requires?.presence;
    const thr = isNum(need) ? need : LOW_PRESENCE;
    if (pr !== null && pr < thr - 1e-9) {
      const hi = presenceHi(d.id);
      (hi === null || hi < thr - 1e-9 ? s : noisy).push('lowPresence');
    }
    // the longest waiting — per pass or at the entry of handoffs into the role; counted if at least one is beyond the noise
    const byPass = Number.isFinite(d.waitPerPass) && d.waitPerPass > 0 && d.waitPerPass >= maxWait - 1e-12 ? waitAhead(d) !== false : null;
    const ent = cmpEntry(d);
    const byEntry = ent !== null && ent > 0 && ent >= maxEntry - 1e-12 ? entryAhead(d) !== false : null;
    if (byPass === true || byEntry === true) s.push('longestWait');
    else if (byPass === false || byEntry === false) noisy.push('longestWait');
    return { s, noisy };
  };
  const symptomsOf = (d: DepartmentRow & { id: string }): Symptom[] => symptomCheck(d).s;

  // which departments are roles under check: the declared ones (`requires` / `drawnFrom`); none — those with ≥ 2 symptoms
  const explicit = rows.filter((d) => def(d.id)?.requires !== undefined || def(d.id)?.drawnFrom !== undefined);
  const symptomatic = rows.filter((d) => symptomsOf(d).length >= 2);
  const checked = mode === 'income' && explicit.length > 0 ? explicit : symptomatic;

  const byClass = Object.keys(net.costs?.waitPerHour ?? {}).some((k) => k !== '*');
  const roles: RoleMotivationRow[] = checked.map((d) => {
    const dd = def(d.id)!;
    const { s: symptoms, noisy } = symptomCheck(d);
    const others = othersOnSteps(d);
    const inferred = [...others.entries()].sort((a, b) => b[1] - a[1] || cmpCode(a[0], b[0]))[0]?.[0] ?? null;
    const source = typeof dd.drawnFrom === 'string' && dd.drawnFrom !== d.id && defs.some((x) => x.id === dd.drawnFrom) ? dd.drawnFrom : inferred;
    const sourceInferred = source !== null && source !== dd.drawnFrom;
    const { entryLossPerUnit, entryLossPerWeek, waitMoneyPerWeek, waitMoneyUnpriced } = roleEntryLoss(net, dep, d.id);
    const offSteps = Array.isArray(dd.requires?.offSteps) ? dd.requires!.offSteps.filter((s) => typeof s === 'string') : [];
    const offStepsServed = dep.people.filter((p) => p.home === d.id).reduce((a, p) => a + offSteps.reduce((b, s) => b + servedOn(p.bySteps, s), 0), 0);
    const presenceRequired = isNum(dd.requires?.presence) ? dd.requires!.presence : null;
    const base: Omit<RoleMotivationRow, 'roleIncome' | 'sourceIncome' | 'roleFromFormula' | 'gapShare' | 'lostSales' | 'bonusNeededPct' | 'bonusNowPct' | 'verdict' | 'reason' | 'levers'> = {
      role: d.id, title: title(d.id), source, sourceTitle: source === null ? null : title(source), sourceInferred,
      presence: presenceOf(d.id), presenceRequired, waitPerPass: d.waitPerPass, entryWait: entryOf(d), waitShare: d.waitPerPass / (d.leadShare > 0 ? d.timePerPass / d.leadShare : NaN),
      entryLossPerWeek, entryLossPerUnit, waitMoneyPerWeek, ...(waitMoneyUnpriced !== undefined ? { waitMoneyUnpriced } : {}), offStepsServed, symptoms,
      ...(noisy.length > 0 ? { noisySymptoms: noisy } : {}),
    };
    const src = source === null ? '«роли-источника»' : `«${title(source)}»`;
    const sellSteps = (): string[] => {
      const spec = source === null ? undefined : def(source)?.income;
      const st = offSteps.length > 0 ? offSteps : (spec?.piece ?? []).map((p) => p.step);
      return [...new Set(st)];
    };
    if (mode === 'hypothesis') {
      const sell = offSteps.length > 0 ? offSteps.map(stepLabel).join(', ') : 'продающих шагов';
      return {
        ...base, roleIncome: null, sourceIncome: null, roleFromFormula: false, gapShare: null, lostSales: null, bonusNeededPct: null, bonusNowPct: null,
        verdict: 'hypothesis', reason: 'доход ролей в модели не задан (departments[].income) — это гипотеза по симптомам, не расчёт',
        levers: [
          `доля «${title(d.id)}» от продаж ${src}: процент со всех продаж отдела — роль выигрывает, когда продаёт отдел`,
          `надбавка за роль не меньше потерянных продаж (сколько — задайте доход ролей, тогда будет число)`,
          `часть ${sell} за «${title(d.id)}»: продажа остаётся у роли, присутствие — между ними`,
        ],
      };
    }
    // mode 1: the income of the role and of the source is the mean over people; no people — by the role formula (without the piece-rate part)
    const avg = (id: string): { v: number | null; formula: boolean; why: string | null } => {
      const ps = dep.people.filter((p) => p.home === id);
      if (ps.length > 0) {
        const xs = ps.map((p) => incomeById.get(p.id)?.total ?? null);
        if (xs.some((x) => x === null)) return { v: null, formula: false, why: ps.some((p) => !incomeById.has(p.id)) ? `у людей «${title(id)}» доход не задан` : 'сдельную часть не перевести в месяц — не задано costs.unitsPerWeek (или стандартная единица времени)' };
        return { v: mean(xs as number[]), formula: false, why: null };
      }
      const spec = def(id)?.income;
      if (spec === undefined) return { v: null, formula: false, why: `доход «${title(id)}» не задан` };
      return { v: incomeOf(spec, []).fixed, formula: true, why: null };
    };
    const ri = avg(d.id);
    const si = source === null ? { v: null, formula: false, why: 'роль-источник не задана (drawnFrom) и по журналу не видна' } : avg(source);
    /** mean income of a department's people over replications; no people — the formula (the same in every replication) */
    const avgReps = (id: string, v: { v: number | null; formula: boolean }): number[] | null => {
      if (v.v === null || R < 2) return null;
      if (v.formula) return Array.from({ length: R }, () => v.v!);
      const xs = dep.people.filter((p) => p.home === id).map((p) => incomeReps(p.id));
      if (xs.length === 0 || xs.some((x) => x === null)) return null;
      return Array.from({ length: R }, (_, k) => xs.reduce((a, x) => a + x![k]!, 0) / xs.length);
    };
    const rr = avgReps(d.id, ri);
    const sr = source === null ? null : avgReps(source, si);
    const gapCi = rr === null || sr === null ? null : ciOf(rr.map((x, k) => x - sr[k]!));
    const lost = source === null || offSteps.length === 0 ? null : (() => {
      const ps = people.filter((p) => p.role === source);
      const xs = ps.map((p) => p.pieceBySteps.filter((x) => offSteps.includes(x.step)).reduce<number | null>((a, x) => (a === null || x.perMonth === null ? null : a + x.perMonth), 0));
      if (xs.length === 0) {
        // the source has no people — by the formula there is nothing to lose (the piece-rate part comes from jobs)
        return null;
      }
      return xs.some((x) => x === null) ? null : mean(xs as number[]);
    })();
    // the bonus at which the role would level with the source: base × (1 + X/100) + the role's piece-rate part = the source income
    const rp = dep.people.filter((p) => p.home === d.id).map((p) => incomeById.get(p.id));
    const roleSpec = dd.income ?? res.find((r) => r.department === d.id && r.income !== undefined)?.income;
    const roleBase = rp.length > 0 && rp.every((x) => x !== undefined)
      ? mean(rp.map((x) => { const r = res.find((y) => y.id === x!.id); const sp = r?.income ?? dd.income; return isNum(sp?.base) ? sp!.base : 0; }))
      : isNum(roleSpec?.base) ? roleSpec!.base : null;
    const rolePiece = rp.length > 0 ? mean(rp.map((x) => x?.piece ?? NaN)) : 0;
    const bonusNowPct = isNum(roleSpec?.roleBonusPct) ? roleSpec!.roleBonusPct : roleSpec !== undefined ? 0 : null;
    const bonusNeededPct = si.v !== null && roleBase !== null && roleBase > 0 && rolePiece !== null && Number.isFinite(rolePiece)
      ? Math.max(0, ((si.v - rolePiece) / roleBase - 1) * 100) : null;
    const gapSure = gapCi === null ? null : gapCi.lo > 0 || gapCi.hi < 0;
    // "poorer" by the mean while the difference is within the replication noise — "indistinct" (no L041 and no levers).
    // "Not poorer" by the mean within the noise is "indistinct" too; a difference identical in all replications
    // (a zero-width CI, e.g. the incomes are equal in every replication) is not noise and stays "not poorer".
    const gapFlat = gapCi !== null && !(gapCi.hi - gapCi.lo > 1e-9);
    const verdict: RoleMotivationRow['verdict'] = ri.v === null || si.v === null ? 'unknown' : ri.v < si.v - 1e-9 ? (gapSure === false ? 'indistinct' : 'poorer') : gapSure === false && !gapFlat ? 'indistinct' : 'ok';
    const sell = sellSteps();
    const sellWords = sell.length > 0 ? sell.map(stepLabel).join(', ') : 'продающих шагов';
    const levers = verdict !== 'poorer' ? [] : [
      `доля «${title(d.id)}» от продаж ${src}: процент со всех продаж на ${sellWords} — роль выигрывает, когда продаёт отдел`,
      `надбавка за роль не меньше потерянных продаж: ≥ ${bonusNeededPct === null ? '—' : `${Math.ceil(bonusNeededPct - 1e-9)} %`} оклада (сейчас ${bonusNowPct === null ? '—' : `${bonusNowPct} %`})${lost !== null ? `; продажи, которых роль лишается, ≈ ${Math.round(lost).toLocaleString('ru-RU')}${net.costs?.currency !== undefined ? ` ${net.costs.currency}` : ''} в месяц` : ''}`,
      `часть ${sellWords} за «${title(d.id)}»: продажа остаётся у роли, присутствие — между ними`,
    ];
    return {
      ...base, roleIncome: ri.v, sourceIncome: si.v, roleFromFormula: ri.formula,
      gapShare: ri.v !== null && si.v !== null && si.v > 0 ? (ri.v - si.v) / si.v : null,
      lostSales: lost, bonusNeededPct, bonusNowPct, verdict, reason: ri.why ?? si.why, levers,
      roleIncomeCi: rr === null ? null : ciOfNonNeg(rr), sourceIncomeCi: sr === null ? null : ciOfNonNeg(sr), gapCi,
      gapSure,
    };
  });

  // without income, the declared roles without a hypothesis are reported as "checked — no hypothesis" instead of silence. With
  // income all declared roles are under check (`checked` = `explicit`) — the list is empty by itself, no separate mode check is needed
  const cleared = explicit.filter((d) => !checked.includes(d)).map((d) => {
    const { s, noisy } = symptomCheck(d);
    return { role: d.id, title: title(d.id), symptoms: s, noisySymptoms: noisy };
  });
  if (mode === 'hypothesis' && roles.length === 0 && cleared.length === 0) return null;
  const method = [
    'мотивация — не физика: числа прогона те же; доход и гипотезы — из раздела «Отделы» (взято заявок по шагам, присутствие, ожидание на входе)',
    `доход за месяц = оклад × (1 + надбавка %) + Σ взято заявок на шаге × (perItem | value × pctOfValue %) × share; месяц = ${(52 / 12).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} недели (умолчание, подтвердить владельцу)`,
    'доход роли и источника — среднее по их людям; людей роли нет — по формуле роли (оклад с надбавкой, без сдельной части)',
    `симптомы роли: её шаги делают люди других отделов; присутствие ниже требования роли (или ${Math.round(LOW_PRESENCE * 100)} %); самое долгое ожидание среди отделов — на проход или на входе в отдел (приход или передача из другого отдела — одна мера у всех отделов; в строке роли — среднее по передачам в неё). Без дохода — гипотеза при ≥ 2 симптомах; заданная роль (requires/drawnFrom) с меньшим числом — «проверено — гипотезы нет»${R >= 2 ? '; симптом засчитан только сверх шума повторов (присутствие — верх 95 % ДИ ниже порога, ожидание — парная разница со следующим по длине выше нуля)' : ''}`,
    byClass
      ? 'цена ожидания у роли — ожидание на входе передач в роль × передач в неделю (заявко-часы); в деньгах — ожидание каждой заявки × цена часа её класса (costs.waitPerHour, иначе «*»)'
      : 'цена ожидания у роли — ожидание на входе передач в роль × передач в неделю (заявко-часы); в деньгах — × costs.waitPerHour["*"]',
  ];
  if (R >= 2) method.push('ДИ дохода — 95 % t-интервал по повторам (та же формула на взятом в каждом повторе); «беднее» проверено парной разницей роль − источник по тем же повторам: в пределах шума — «не различимо»');
  return { mode, currency: net.costs?.currency ?? null, unitShort: dep.unitShort, people, roles, ...(cleared.length > 0 ? { cleared } : {}), method };
}

const money = (x: number | null, cur: string | null): string => (x === null || !Number.isFinite(x) ? '—' : `${Math.round(x).toLocaleString('ru-RU')}${cur !== null ? ` ${cur}` : ''}`);
const pct = (x: number | null): string => (x !== null && Number.isFinite(x) ? `${Math.round(x * 100)} %`.replace(/^-/, '−') : '—');
const num = (x: number, d = 1): string => (Number.isFinite(x) ? x.toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : d }) : '—');

/** symptom wording — shared with the report (the "Departments" tab takes it from here) */
export const SYMPTOM: Record<Symptom, string> = {
  noAssignment: 'шаги роли делают люди других отделов (официально роль никому не назначена)',
  lowPresence: 'присутствие роли ниже нужного',
  longestWait: 'у роли самое долгое ожидание среди отделов (на проход или на входе передачи в роль)',
};

/** the " [95% CI a–b]" suffix — only when the interval exists and is not of zero width */
const ciM = (ci: Ci | null | undefined, cur: string | null): string => (ci == null || !(ci.hi - ci.lo > 1e-9) ? '' : ` [95% ДИ ${money(ci.lo, null)}–${money(ci.hi, cur)}]`);

/** symptoms within the noise — say that they were not counted */
const noisySym = (r: RoleMotivationRow): string => ((r.noisySymptoms ?? []).length > 0 ? `; в пределах шума повторов (не засчитано): ${r.noisySymptoms!.map((s) => SYMPTOM[s]).join('; ')}` : '');

/** The line "price of waiting at the role". */
function waitPrice(r: RoleMotivationRow, u: string, cur: string | null): string {
  const share = Number.isFinite(r.waitShare) ? ` (${pct(r.waitShare)} времени прохода)` : '';
  const loss = r.entryLossPerWeek !== null ? `${num(r.entryLossPerWeek)} заявко-${u} ожидания на входе в неделю` : `${num(r.entryLossPerUnit, 3)} заявко-${u} ожидания на входе за ${u}`;
  const un = (r.waitMoneyUnpriced ?? []).length > 0 ? ` (без цены у классов ${r.waitMoneyUnpriced!.join(', ')} — их ожидание не посчитано)` : '';
  const m = r.waitMoneyPerWeek !== null ? ` ≈ ${money(r.waitMoneyPerWeek, cur)} в неделю${un}` : r.waitMoneyUnpriced !== undefined ? ' (в деньгах — не перевести в неделю: costs.unitsPerWeek)' : ' (в деньгах — нужна costs.waitPerHour["*"])';
  const entry = r.entryWait !== null ? `, на входе передачи в роль ${num(r.entryWait, 2)} ${u}` : '';
  return `Ожидание у роли ${num(r.waitPerPass, 2)} ${u} на проход${share}${entry}; ${loss}${m}`;
}

/** Lines of the report section "Role motivation". `who` — the person's name (an alias in an anonymized report). */
export function motivationLines(m: MotivationResult, dep: DepartmentsResult, who: (id: string) => string): string[] {
  const u = dep.unitShort;
  const L: string[] = [];
  if (m.mode === 'income') {
    for (const p of m.people) {
      const pc = p.pieceBySteps.length === 0 ? '' : p.piece === null ? ' + сдельная — не перевести в месяц' : ` + сдельная ${money(p.piece, m.currency)}`;
      L.push(`${who(p.id)}${p.role !== null ? ` («${dep.departments.find((d) => d.id === p.role)?.title ?? p.role}»)` : ''}: доход ${money(p.total, m.currency)}${ciM(p.totalCi, m.currency)} в месяц = оклад с надбавкой ${money(p.fixed, m.currency)}${pc}`);
    }
  }
  for (const r of m.roles) {
    const sym = `${r.symptoms.length > 0 ? `; симптомы: ${r.symptoms.map((s) => SYMPTOM[s]).join('; ')}` : ''}${noisySym(r)}`;
    const pres = r.presence !== null ? `; присутствие ${pct(r.presence)}${r.presenceRequired !== null ? ` при нужном ${pct(r.presenceRequired)}` : ''}` : '';
    if (r.verdict === 'hypothesis') {
      const against = r.sourceTitle === null ? 'роли-источника (она не определена — задайте drawnFrom)' : `«${r.sourceTitle}»${r.sourceInferred ? ' (по журналу: её люди делают шаги роли)' : ''}`;
      L.push(`ГИПОТЕЗА: «${r.title}» — проверьте доход роли против ${against}: возможно, роль беднее той, из которой её берут. Симптомы: ${r.symptoms.map((s) => SYMPTOM[s]).join('; ')}${noisySym(r)}. ${waitPrice(r, u, m.currency)}${pres}`);
    } else if (r.verdict === 'poorer') {
      L.push(`⚠ «${r.title}» беднее «${r.sourceTitle}»: ${money(r.roleIncome, m.currency)}${ciM(r.roleIncomeCi, m.currency)} против ${money(r.sourceIncome, m.currency)}${ciM(r.sourceIncomeCi, m.currency)} в месяц (${pct(r.gapShare)})${r.roleFromFormula ? ', доход роли — по формуле (людей роли нет)' : ''}${r.lostSales !== null ? `; теряет продажи ≈ ${money(r.lostSales, m.currency)} в месяц` : ''}. ${waitPrice(r, u, m.currency)}${pres}${sym}`);
    } else if (r.verdict === 'indistinct') {
      L.push(`«${r.title}» и «${r.sourceTitle}»: по доходу не различимы — ${money(r.roleIncome, m.currency)}${ciM(r.roleIncomeCi, m.currency)} против ${money(r.sourceIncome, m.currency)}${ciM(r.sourceIncomeCi, m.currency)} в месяц (${pct(r.gapShare)} по среднему); разница в пределах шума повторов — «${r.roleIncome !== null && r.sourceIncome !== null && r.roleIncome < r.sourceIncome - 1e-9 ? 'беднее' : 'не беднее'}» не доказано, нужно больше повторов${r.roleFromFormula ? ', доход роли — по формуле (людей роли нет)' : ''}. ${waitPrice(r, u, m.currency)}${pres}${sym}`);
    } else if (r.verdict === 'ok') {
      L.push(`«${r.title}» не беднее «${r.sourceTitle}»: ${money(r.roleIncome, m.currency)}${ciM(r.roleIncomeCi, m.currency)} против ${money(r.sourceIncome, m.currency)}${ciM(r.sourceIncomeCi, m.currency)} в месяц. ${waitPrice(r, u, m.currency)}${pres}${noisySym(r)}`);
    } else {
      L.push(`«${r.title}»: доход роли против источника не сравнить — ${r.reason}. ${waitPrice(r, u, m.currency)}${pres}${sym}`);
    }
    if (r.offStepsServed > 0) L.push(`  «${r.title}» снята с продающих шагов, но в прогоне брала их заявки (${num(r.offStepsServed)} за окно) — навык на них остался`);
    if (r.levers.length > 0) L.push(`  Рычаги «${r.title}»: ${r.levers.join('; ')}`);
  }
  for (const c of m.cleared ?? []) {
    const named = c.symptoms.length > 0 ? ` (${c.symptoms.map((s) => SYMPTOM[s]).join('; ')})` : '';
    const noisy = c.noisySymptoms.length > 0 ? `; в пределах шума повторов (не засчитано): ${c.noisySymptoms.map((s) => SYMPTOM[s]).join('; ')}` : '';
    L.push(`«${c.title}»: проверено — гипотезы нет: симптомов ${c.symptoms.length} из ${Object.keys(SYMPTOM).length}${named}${noisy}; для гипотезы нужно ≥ 2`);
  }
  L.push(`Метод: ${m.method.join('; ')}.`);
  return L;
}

/** Envelope warnings (linter codes): the role is poorer than its source (L041) and the hypothesis (L042). */
export function motivationWarnings(m: MotivationResult): Array<{ code: 'L041_ROLE_POORER' | 'L042_ROLE_INCOME_HYPOTHESIS'; path: string; text: string }> {
  const out: Array<{ code: 'L041_ROLE_POORER' | 'L042_ROLE_INCOME_HYPOTHESIS'; path: string; text: string }> = [];
  for (const r of m.roles) {
    if (r.verdict === 'poorer') out.push({ code: 'L041_ROLE_POORER', path: `/model/departments/${r.role}/income`, text: `роль «${r.title}» беднее роли-источника «${r.sourceTitle}»: ${money(r.roleIncome, m.currency)} против ${money(r.sourceIncome, m.currency)} в месяц — роль не будут хотеть; ожидание у роли ${num(r.waitPerPass, 2)} ${m.unitShort} на проход` });
    if (r.verdict === 'hypothesis') out.push({ code: 'L042_ROLE_INCOME_HYPOTHESIS', path: `/model/departments/${r.role}`, text: `ГИПОТЕЗА: проверьте доход роли «${r.title}» против ${r.sourceTitle === null ? 'роли-источника' : `«${r.sourceTitle}»`} (симптомы: ${r.symptoms.map((s) => SYMPTOM[s]).join('; ')})` });
  }
  return out;
}

/* ── the price of a role's presence shortfall (a second run, only on a flag) ── */

export interface PresenceGapPerson {
  id: string;
  /** share of the window on site in the main run (like the role's presence — `availableShare`); null — not measured */
  presence: number | null;
  /** mean "on site" probability during shift hours by the schedule (`person.<id>.presence`); null — the schedule has none */
  scheduled: number | null;
  /** the probability in the second run; null — the person was not moved (nothing to move) */
  target: number | null;
  /** the required presence is unreachable within shift hours: the probability hit 1 */
  capped: boolean;
}

export interface PresenceGapRow {
  role: string;
  title: string;
  /** the role's presence (the mean over its people) in the main run and the required one (`requires.presence`) */
  presence: number;
  required: number;
  people: PresenceGapPerson[];
  /** not estimated — why (there is no second run); null — estimated */
  reason: string | null;
  /** the role's presence in the second run; null — there was no run */
  presenceAfter: number | null;
  /** waiting at the entry of handoffs into the role: job-units per unit of time before / after, per week (null — no `costs.unitsPerWeek`) */
  lossPerUnitBefore: number;
  lossPerUnitAfter: number | null;
  lossPerWeekBefore: number | null;
  lossPerWeekAfter: number | null;
  /** the price of the shortfall: (money of waiting at the entry before − after) per week; null — no price of an hour of waiting / no week / no run */
  moneyPerWeek: number | null;
  /** why it is not estimated in money (null — estimated, or not estimated at all, see `reason`) */
  moneyReason: string | null;
  /** classes without a price of an hour of waiting (their waiting did not enter the money) */
  unpriced?: string[];
}

export interface PresenceGapResult {
  roles: PresenceGapRow[];
  /** roles with a presence requirement that have no shortfall (or whose presence was not measured) */
  noGap: Array<{ role: string; title: string; presence: number | null; required: number; reason: string | null }>;
  currency: string | null;
  unitShort: string;
  method: string[];
}

/** The plan of a role's second run: which "on site" probability to substitute for each of its people. */
export interface PresenceGapPlan {
  role: string;
  title: string;
  presence: number | null;
  required: number;
  people: PresenceGapPerson[];
  /** paths and values for `withParam` (only people who can be raised and have room to be raised) */
  moves: Array<{ path: string; value: number }>;
  /** there is a shortfall but there will be no second run — why; null — there will be one (or there is no shortfall: `gap` is false) */
  reason: string | null;
  /** presence is measured and below the required one */
  gap: boolean;
}

/**
 * Roles with `requires.presence` and their shortfall. The role's presence is the same measure as in "Motivation" (the mean over
 * the role's people of the share of the window on site). For every person of the role the "on site" probability during shift hours
 * is raised by (required ÷ their presence) times — not above 1: shift hours are not touched. `scheduledOf` — the mean probability by the schedule (`presenceMean`).
 */
export function presenceGapPlans(net: SandboxNet, dep: DepartmentsResult, scheduledOf: (personId: string) => number | undefined): PresenceGapPlan[] {
  const out: PresenceGapPlan[] = [];
  for (const d of net.departments ?? []) {
    const required = d.requires?.presence;
    if (!isNum(required)) continue;
    const ps = dep.people.filter((p) => p.home === d.id);
    const presence = mean(ps.filter((p) => p.availableShare !== null).map((p) => p.availableShare!));
    const base = { role: d.id, title: d.title ?? d.id, presence, required };
    if (presence === null) {
      out.push({ ...base, people: [], moves: [], gap: false, reason: ps.length === 0 ? 'у роли нет людей — присутствие не измерено' : 'у людей роли нет смен (на месте всегда) — присутствие не измерено' });
      continue;
    }
    if (!(presence < required - 1e-9)) { out.push({ ...base, people: [], moves: [], gap: false, reason: null }); continue; }
    const people: PresenceGapPerson[] = ps.map((p) => {
      const sch = scheduledOf(p.id);
      const a = p.availableShare;
      if (sch === undefined || a === null || !(a > 0)) return { id: p.id, presence: a, scheduled: sch ?? null, target: null, capped: false };
      const want = sch * required / a;
      return { id: p.id, presence: a, scheduled: sch, target: Math.min(1, want), capped: want > 1 + 1e-9 };
    });
    const moves = people.filter((p) => p.target !== null && p.target > p.scheduled! + 1e-12).map((p) => ({ path: `person.${p.id}.presence`, value: p.target! }));
    const reason = moves.length > 0 ? null
      : people.every((p) => p.scheduled === null)
        ? 'в расписании людей роли нет вероятности «на месте» (staffing.steps[].presence) — поднять присутствие можно только часами смены, второй прогон не делали'
        : 'в часах смены люди роли и так на месте всегда (вероятность 100 %) — недобор от часов смены, второй прогон его не меняет';
    out.push({ ...base, people, moves, gap: true, reason });
  }
  return out;
}

/** The result for a plan and the second run (`after` — the "Departments" section of the role's second run; null — there was no run). */
export function presenceGapRow(net: SandboxNet, dep: DepartmentsResult, plan: PresenceGapPlan, after: DepartmentsResult | null): PresenceGapRow {
  const b = roleEntryLoss(net, dep, plan.role);
  const a = after === null ? null : roleEntryLoss(net, after, plan.role);
  const ps = after === null ? [] : after.people.filter((p) => p.home === plan.role && p.availableShare !== null).map((p) => p.availableShare!);
  const priced = Object.keys(net.costs?.waitPerHour ?? {}).length > 0;
  const moneyPerWeek = a === null || b.waitMoneyPerWeek === null || a.waitMoneyPerWeek === null ? null : b.waitMoneyPerWeek - a.waitMoneyPerWeek;
  const moneyReason = a === null ? null
    : !priced ? 'в модели нет цены часа ожидания (costs.waitPerHour) — цена ожидания не выдумывается'
      : dep.unitsPerWeek === null ? 'не перевести в неделю — не задано costs.unitsPerWeek' : moneyPerWeek === null ? 'у части передач нет цены ожидания' : null;
  const unpriced = [...new Set([...(b.waitMoneyUnpriced ?? []), ...(a?.waitMoneyUnpriced ?? [])])].sort();
  return {
    role: plan.role, title: plan.title, presence: plan.presence!, required: plan.required, people: plan.people, reason: plan.reason,
    presenceAfter: ps.length === 0 ? null : mean(ps),
    lossPerUnitBefore: b.entryLossPerUnit, lossPerUnitAfter: a?.entryLossPerUnit ?? null,
    lossPerWeekBefore: b.entryLossPerWeek, lossPerWeekAfter: a?.entryLossPerWeek ?? null,
    moneyPerWeek, moneyReason, ...(unpriced.length > 0 ? { unpriced } : {}),
  };
}

/** The method and assumptions of the shortfall price — as lines (for the report and the JSON). */
export const PRESENCE_GAP_METHOD: readonly string[] = [
  'второй прогон на каждую роль с недобором: те же сид, повторы и окно (общие случайные числа), у каждого человека роли вероятность «на месте» в часах смены поднята в (нужное ÷ его присутствие) раз, не выше 100 % (форма по часам та же, часы смены не меняются)',
  'цена = (ожидание на входе передач в роль до − после) в заявко-часах в неделю × costs.waitPerHour (цены по классам — по классу заявки); это НОВОЕ число: остальные числа и деньги отчёта — из основного прогона, не меняются',
  'допущения: считается только ожидание на входе в роль (что изменится в других отделах и во времени прохода целиком — не входит); разница по среднему повторов, без ДИ; вероятность упёрлась в 100 % — нужного не достичь без часов смены, цена — до достигнутого (нижняя граница)',
];

/** Lines of the section "Price of the presence shortfall". `who` — the person's name (an alias in an anonymized report). */
export function presenceGapLines(r: PresenceGapResult, who: (id: string) => string): string[] {
  const u = r.unitShort;
  const L: string[] = [];
  const loss = (x: number | null, perUnit: number | null): string => (x !== null ? `${num(x)} заявко-${u} в неделю` : perUnit !== null ? `${num(perUnit, 3)} заявко-${u} за ${u}` : '—');
  for (const g of r.roles) {
    const head = `«${g.title}»: на месте ${pct(g.presence)} при нужном ${pct(g.required)}`;
    if (g.reason !== null) { L.push(`${head} — цена недобора не оценена: ${g.reason}`); continue; }
    const m = g.moneyPerWeek !== null ? `недобор стоит ≈ ${money(g.moneyPerWeek, r.currency)} в неделю` : `в деньгах не оценено: ${g.moneyReason ?? '—'}`;
    const un = (g.unpriced ?? []).length > 0 ? ` (без цены у классов ${g.unpriced!.join(', ')} — их ожидание не посчитано)` : '';
    L.push(`${head} — ${m}${un}. Ожидание на входе передач в роль: ${loss(g.lossPerWeekBefore, g.lossPerUnitBefore)} → ${loss(g.lossPerWeekAfter, g.lossPerUnitAfter)} при присутствии роли ${pct(g.presenceAfter)} во втором прогоне`);
    const capped = g.people.filter((p) => p.capped);
    if (capped.length > 0) L.push(`  нужного не достичь в часах смены: ${capped.map((p) => who(p.id)).join(', ')} — на месте всё время смены (100 %), а роль всё равно ниже нужного; цена — до достигнутого (нижняя граница), остальное — часами смены`);
    const still = g.people.filter((p) => p.target === null);
    if (still.length > 0) L.push(`  не двигали (в расписании нет вероятности «на месте»): ${still.map((p) => who(p.id)).join(', ')}`);
  }
  for (const n of r.noGap) L.push(`«${n.title}»: ${n.presence === null ? `присутствие не измерено (${n.reason ?? '—'})` : `на месте ${pct(n.presence)} при нужном ${pct(n.required)} — недобора нет`}`);
  if (r.roles.length === 0 && r.noGap.length === 0) L.push('Нет данных: требований присутствия ролей в модели нет (departments[].requires.presence) — считать нечего');
  L.push(`Метод: ${r.method.join('; ')}.`);
  return L;
}
