/**
 * The model package linter — machine output with codes.
 *
 * Every finding: `{code, level, path (JSON Pointer in the package), paramId?, text, hint}`. An agent fixes the package by code and
 * path without parsing prose. Codes L001–L011 are exact; the other constructor checks (`validateSandbox`, ~150 rules)
 * carry a path but go under the common code L100 / L190 — their texts do not change (locks on visible strings stand on them).
 *
 * Owner decisions: a gap = warning L012 (not an error); the number in the model and in the mark coincide (L013);
 * load ρ ≥ 1 = error L006, 0.95 ≤ ρ < 1 = a warning.
 *
 * Known limitation: on routes by class / time / tag there is nothing to compute the load (L005/L006) honestly
 * with — the linter says so with warning L014 rather than staying silent. The arrival profile (with repeat or
 * hold), roads, forks and joins are computed (`lint-load.ts`); arrival AT a step by hours for L004 —
 * `lint-arrival.ts`.
 */
import { capacityIntegral } from '@ops/core';
import {
  validateSandbox, importSandbox, exportSandbox, classMixtureAt, hasClassRoutes, hasTimeRoutes, hasTagRoutes, usesResourcePool,
  shiftShare, SANDBOX_SRC, MANY_SERVERS, type SandboxNet, type SandboxStation, type SandboxIssue,
} from '../logic/sandbox.js';
import { paramValue } from '../logic/param-marks.js';
import { leverProblems, weekHoursHint, type Lever } from '../logic/optimize.js';
import { expandAgents, poolAgentCore } from '../logic/agent.js';
import { timeUnit } from '../logic/system-headline.js';
import { checkPackageShape } from './validate.js';
import { departmentProblems } from '../logic/departments.js';
import { incomeProblems } from '../logic/motivation.js';
import { bufferProblems } from '../logic/buffer-cycle.js';
import { engineProbe } from '../logic/engine-probe.js';
import { BLOCK_HINT, expandBlocks } from './blocks.js';
import { unmigrate, meaningOf, timeUnitOfWeek, fnv, type ModelPackage, type TimeUnit } from './migrate.js';
import { flowVisits, type Flow } from './lint-load.js';
import { arrivalWindows, arrivingWithTail, poolCycle, gaps, intersect, type ArrivalWindows, type Iv } from './lint-arrival.js';

export type LintCode =
  | 'L000_SHAPE' | 'L001_UNREACHABLE' | 'L002_DEAD_END' | 'L003_SHARES_NOT_ONE' | 'L004_NO_STAFF_AT_ARRIVAL'
  | 'L005_SHIFTS_DONT_COVER' | 'L006_OVERLOAD' | 'L007_PARAM_NO_SOURCE' | 'L008_BAD_DISTRIBUTION'
  | 'L009_SKILL_NOBODY_HAS' | 'L010_RETURN_LOOP_NO_EXIT' | 'L011_MONEY_NO_TIME_UNIT' | 'L012_PARAM_GAP'
  | 'L013_PARAM_MISMATCH' | 'L014_LOAD_NOT_CHECKED' | 'L015_LEGACY_MISMATCH' | 'L016_TIME_UNIT_MISMATCH'
  | 'L017_HASH_STALE' | 'L018_BLOCK_UNKNOWN' | 'L019_BLOCK_BROKEN' | 'L020_BLOCK_ID_CLASH' | 'L021_MANY_SERVERS' | 'L022_LEVER_BROKEN'
  | 'L023_SUBTASKS_NOT_ONE' | 'L024_AGENT_BROKEN' | 'L025_POOL_AGENT_BROKEN' | 'L026_DEPARTMENT'
  | 'L040_INCOME' | 'L041_ROLE_POORER' | 'L042_ROLE_INCOME_HYPOTHESIS' | 'L043_LEVER_WEEK_HOURS' | 'L044_INFORMAL_UNDECIDED'
  | 'L030_ZERO_BUFFER_CYCLE' | 'L031_POOL_ZERO_BUFFER_SHARED' | 'L032_FORK_ZERO_BUFFER_HANDS' | 'L100_MODEL_ERROR' | 'L190_MODEL_WARN';

export interface LintIssue {
  code: LintCode;
  level: 'error' | 'warn';
  /** JSON Pointer in the package: `/model/stations/2`, `/parameters/S1.serviceMean` */
  path: string;
  /** the parameter path (also its stable id), if the finding is about a parameter */
  paramId?: string;
  text: string;
  hint: string;
}

export interface LintReport { ok: boolean; errors: number; warnings: number; issues: LintIssue[] }

const HINT: Record<LintCode, string> = {
  ...BLOCK_HINT,
  L000_SHAPE: 'приведи пакет к схеме contract/package.schema.json (путь и правило — в тексте)',
  L001_UNREACHABLE: 'проведи к узлу ребро от входа или удали узел',
  L002_DEAD_END: 'добавь выход к следующему шагу или в SINK',
  L003_SHARES_NOT_ONE: 'поправь доли выходов, чтобы сумма была 1 (каждая доля от 0 до 1)',
  L004_NO_STAFF_AT_ARRIVAL: 'в эти часы поток идёт, а людей 0: добавь смену или сдвинь окно приёма (или подтверди, что очередь до утра — норма)',
  L005_SHIFTS_DONT_COVER: 'средней мощности смен не хватает на поток: добавь людей в смену или продли её',
  L006_OVERLOAD: 'добавь исполнителя, сократи время шага или снизь поток — при ρ ≥ 1 очередь растёт без предела',
  L007_PARAM_NO_SOURCE: 'поставь метку числа: замер, журнал, интервью, документ, оценка эксперта или «условно»',
  L008_BAD_DISTRIBUTION: 'время > 0, разброс ≥ 0, поток > 0, форма — lognormal, gamma, weibull или quantiles (только у шага, с точками serviceQuantiles)',
  L009_SKILL_NOBODY_HAS: 'дай навык этого шага хотя бы одному человеку пула или переведи шаг на своих исполнителей',
  L010_RETURN_LOOP_NO_EXIT: 'у цикла возвратов нет выхода: оставь долю выхода > 0 или ограничь число возвратов',
  L011_MONEY_NO_TIME_UNIT: 'задай costs.unitsPerWeek (168 — часы, 10080 — минуты), иначе ставки в час не привязать к модели',
  L012_PARAM_GAP: 'число не задано — спроси того, кто знает (поля question / askWhom), или поставь «условно» с причиной',
  L013_PARAM_MISMATCH: 'число в model и в parameters должно совпадать — поправь одно из двух',
  L014_LOAD_NOT_CHECKED: 'по причине из текста аналитическая ρ не держится — загрузку покажет только прогон (ops run)',
  L015_LEGACY_MISMATCH: 'служебное legacy0x расходится со смыслом метки: убери legacy0x (метка переведётся по source/status) или поправь смысл',
  L016_TIME_UNIT_MISMATCH: 'model.timeUnit и costs.unitsPerWeek говорят о разных единицах — приведи к одной',
  L021_MANY_SERVERS: 'при сотнях исполнителей разброс между прогонами велик — подними число прогонов (--R) и смотри интервал, а не точку',
  L022_LEVER_BROKEN: 'рычаг model.levers не сработал бы: поправь путь числа (пути этой сети — в тексте), человека или образец найма; форма правки — { set, value } | { scale, by } | { hire } | { resource, hours, mode } (contract/recipes.md «Рычаги»)',
  L023_SUBTASKS_NOT_ONE: 'доли времени подзадач шага (subtasks[].timeShare) в сумме должны давать 1 — поправь доли или добавь подзадачу «прочее»',
  L024_AGENT_BROKEN: 'поправь агента шага по тексту: скорость > 0, доли переделки и эскалации от 0 до 1 (в сумме < 1), шаг эскалации — шаг людей этой сети (contract/recipes.md «ИИ-агент на шаге»)',
  L025_POOL_AGENT_BROKEN: 'поправь исполнителя-агента пула по тексту: executorType "agent", доли переделки и эскалации от 0 до 1 (в сумме < 1), шаг эскалации — шаг этой сети, где агента нет (contract/recipes.md «Агент в пуле рядом с людьми»)',
  L026_DEPARTMENT: 'поправь разметку отделов: отдел шага и человека — id из списка departments, у каждого человека — домашний отдел, пустой отдел удали или дай ему шаги/людей (contract/recipes.md «Отделы»)',
  L040_INCOME: 'поправь доход роли/человека по тексту: base — оклад за месяц, roleBonusPct — проценты, piece — [{step, perItem | pctOfValue + value, share}], requires — {presence (доля окна прогона), offSteps}, drawnFrom — id отдела (contract/recipes.md «Мотивация ролей»)',
  L041_ROLE_POORER: 'нужная роль беднее роли-источника — её не будут хотеть: дай роли долю от продаж источника, надбавку не меньше потерянных продаж или оставь ей часть продающего шага (contract/recipes.md «Мотивация ролей»)',
  L042_ROLE_INCOME_HYPOTHESIS: 'это гипотеза по симптомам, не расчёт: задай доход ролей (departments[].income) и роль-источник (drawnFrom) — тогда будет сравнение с числами (contract/recipes.md «Мотивация ролей»)',
  L043_LEVER_WEEK_HOURS: 'часы рычага (hours) — часы НЕДЕЛИ 0–168 с понедельника 00:00; «каждый день с 9 до 18» — { "hours": [[9, 18]], "daily": true } (contract/recipes.md «Рычаги»)',
  L044_INFORMAL_UNDECIDED: 'решение по неформальному пути не принято: спроси основателя — оформить (formalize), отрезать (cut) или принять риск (risk); до тех пор путь виден, но не решён (contract/dictionary.md «Informal path»)',
  L030_ZERO_BUFFER_CYCLE: 'круг шагов с конечным буфером: у ОДНОГО шага круга снимите предел буфера (inputCap пусто — готовое есть куда положить), и круг исчезнет; буфер +1 тупик не исключает (замер корпуса Б-189: остался на 11 из 12 вставших сетей) (contract/recipes.md «Буфер 0 в круге»)',
  L031_POOL_ZERO_BUFFER_SHARED: 'шаг пула без буфера ждёт человека, который ведёт и шаг-источник: поставьте шагу-цели буфер (inputCap ≥ 1, лучше пусто) или дайте держащему навык на цель (contract/recipes.md «Буфер 0 в круге»)',
  L032_FORK_ZERO_BUFFER_HANDS: 'fork без буфера у ветвей: людей, умеющих ветви без буфера, меньше, чем таких ветвей — поставьте буфер ветви (inputCap ≥ 1, лучше пусто) или добавьте человека с навыком на ветвь (contract/recipes.md «Буфер 0 в круге»)',
  L017_HASH_STALE:'хэш части пакета не сходится с содержимым — пересчитай манифест (часть правили после сборки)',
  L100_MODEL_ERROR: 'исправь по тексту (код уточнится в следующих версиях линтера)',
  L190_MODEL_WARN: 'проверь по тексту; прогон это не блокирует',
};

/** the hint by code — for findings the linter itself does not collect (a lever dropped by the 0.x import) */
export const lintHint = (code: LintCode): string => HINT[code];

/** RFC 6901: `~` → `~0`, `/` → `~1`. */
const ptr = (seg: string): string => seg.replace(/~/g, '~0').replace(/\//g, '~1');

function nodePath(net: SandboxNet, id: string | undefined): string {
  if (id === undefined) return '/model';
  if (id === SANDBOX_SRC) return '/model/source';
  const lists: Array<[string, Array<{ id: string }> | undefined]> = [
    ['stations', net.stations], ['transits', net.transits], ['forks', net.forks], ['joins', net.joins], ['resources', net.resources],
  ];
  for (const [name, arr] of lists) {
    const i = (arr ?? []).findIndex((x) => x.id === id);
    if (i >= 0) return `/model/${name}/${i}`;
  }
  return '/model';
}

/** The code of an existing constructor check by its (unchanging) text; null — the check is replaced by the linter's own. */
function classify(i: SandboxIssue): LintCode | null {
  const t = i.text;
  if (/аналитическая ρ=|по СРЕДНЕЙ мощности смен|загрузка ПУЛА/.test(t)) return null; // own L005/L006
  if (t === 'из станции недостижим SINK') return null; // own L002/L010
  if (t === 'станция недостижима от источника') return 'L001_UNREACHABLE';
  if (t === 'нет исходящих рёбер') return 'L002_DEAD_END';
  if (/Σprob = .* ≠ 1|^prob ребра .* вне \[0,1\]/.test(t)) return 'L003_SHARES_NOT_ONE';
  if (/serviceMean\) должно быть > 0|serviceCv\) должен быть ≥ 0|^λ источника должна быть > 0|^CV источника должен быть ≥ 0|^форма разброса|^форма Вейбулл|^приход, форма Вейбулл|^форма «по квантилям»/.test(t)) return 'L008_BAD_DISTRIBUTION';
  if (/никто не умеет на ней работать/.test(t)) return 'L009_SKILL_NOBODY_HAS';
  // the texts of `agentProblems` (agent.ts)
  if (/^подзадачи: Σ timeShare/.test(t)) return 'L023_SUBTASKS_NOT_ONE';
  if (/^агент|^подзадача «|^пригодность для агента/.test(t)) return 'L024_AGENT_BROKEN';
  // the texts of `poolAgentProblems` (agent.ts)
  if (/^исполнитель-агент «/.test(t)) return 'L025_POOL_AGENT_BROKEN';
  return i.severity === 'error' ? 'L100_MODEL_ERROR' : 'L190_MODEL_WARN';
}

/** The node lies on a cycle (reachable from itself) — over all edges. */
function onCycle(net: SandboxNet, id: string): boolean {
  const adj = new Map<string, string[]>();
  for (const s of net.stations) adj.set(s.id, s.out.map((e) => e.to));
  for (const t of net.transits ?? []) adj.set(t.id, t.out.map((e) => e.to));
  for (const f of net.forks ?? []) adj.set(f.id, [...f.branches]);
  for (const j of net.joins ?? []) adj.set(j.id, j.out.map((e) => e.to));
  const seen = new Set<string>();
  const stack = [...(adj.get(id) ?? [])];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === id) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    stack.push(...(adj.get(cur) ?? []));
  }
  return false;
}

/** λ(t) of the entry: without a profile — constant; piecewise — by steps (with `after`); a sinusoid — we assume there is flow. */
function arrivalAt(net: SandboxNet, t: number): number {
  const p = net.source.profile;
  if (p === undefined) return net.source.lambda;
  if (p.kind !== 'piecewise') return Math.max(net.source.lambda, 1e-9);
  const last = p.steps[p.steps.length - 1]?.until ?? 0;
  let x = t;
  if (x >= last) {
    if (p.after === 'repeat' && last > 0) x = x % last;
    else if (p.after === 'hold') return p.steps[p.steps.length - 1]?.rate ?? 0;
    else return 0;
  }
  return p.steps.find((s) => x < s.until)?.rate ?? 0;
}

/**
 * Where the analytic ρ = λ·τ/c does not describe the physics, L005/L006 lied both ways —
 * demo networks with patience were blocked (DES is stable), while an overload after a road or under an arrival profile was let through
 * (Lq 165 → 422). The linter honestly calls such networks "load not checked" (L014) and does not invent ρ.
 * A road and a profile by themselves are no longer a reason — the flow through them is computed by `flowVisits` (the mean λ of the profile,
 * flow equations over all nodes); the reason remains where that does not hold either (the reason text comes from it).
 */
export function loadUncertainty(net: SandboxNet): string[] {
  const why: string[] = [];
  if (hasClassRoutes(net) || hasTimeRoutes(net) || hasTagRoutes(net)) why.push('маршруты по классам / времени / меткам');
  // roads, forks and the arrival profile — the flow is computed (`flowVisits`); the L014 reason — only where it does not hold
  const flow = flowVisits(net);
  if ('why' in flow) why.push(flow.why);
  // and the step's own patience
  if (net.source.patienceMean !== undefined || (net.source.classes ?? []).some((c) => (c as { patienceMean?: unknown }).patienceMean !== undefined) || net.stations.some((s) => (s.patienceMean ?? 0) > 0)) why.push('терпение (уходящие разгружают очередь)');
  if (net.stations.some((s) => s.inputCap !== undefined)) why.push('конечный буфер (отказы разгружают очередь)');
  if (net.stations.some((s) => (s.staffing?.steps ?? []).some((x) => x.servers > s.servers))) why.push('смены больше штата');
  const people = net.resources ?? [];
  if (usesResourcePool(net) && people.length > 0) {
    const pooled = net.stations.filter((s) => s.staffedBy === 'pool').map((s) => s.id);
    if (people.some((r) => pooled.some((id) => r.skills[id] === undefined))) why.push('в пуле навыки неоднородны (перегруз одного навыка общий итог не видит)');
    // the outcome by performer — the share of escalations and rework depends on how much the agent took (a run will show)
    if (people.some((r) => poolAgentCore(r) !== undefined)) why.push('агент пула с эскалацией или переделкой (поток зависит от того, кто обслужил)');
  }
  return why;
}

/**
 * The L014 hint follows the actual reason. Earlier there was one for everything ("on routes by class / time / tag"),
 * while there are more reasons (a profile without repeat, road capacity, a branch past the join, patience, buffer…). The common part is
 * "only a run will show"; where the model can be corrected so that the load becomes computable — what to correct.
 */
const L014_FIX: Array<[RegExp, string]> = [
  [/^приход по профилю без повтора/, 'у профиля прихода задай after: "repeat" (цикл) или "hold" (последняя ступень навсегда)'],
  [/^смены больше штата/, 'servers шага — полный штат: подними до самой большой смены'],
  [/^вместимость дороги/, 'если дорога не переполняется, убери у неё capacity'],
];
export function l014Hint(why: string[]): string {
  const fixes = why.flatMap((w) => L014_FIX.filter(([re]) => re.test(w)).map(([, fix]) => fix));
  const base = `аналитикой загрузку здесь не посчитать (${why.length > 1 ? 'причины' : 'причина'} — в тексте): её покажет только прогон (ops run)`;
  return fixes.length === 0 ? base : `${base}; чтобы линтер посчитал её сам: ${fixes.join('; ')}`;
}

/**
 * L004 is not about load: a shift with 0 people in arrival hours is visible without ρ. Earlier the L014 exit (arrival profile,
 * roads, patience…) muted it too — while night zeros of people under a day profile are exactly where L004 is needed most.
 * The step is reachable (an unreachable one is error L001, the load check is not reached); route shares (`visitRatios`) are not
 * asked here: for fork branches they give 0, and L004 would be silent there. Arrival in time — `arrivalAt` (by the profile).
 * A time-of-day route decides WHERE an item goes at this hour — so the arrival at a step is taken from the windows of
 * the edges into the step (`arrivalWindows`: an edge with `when` passes only in its windows). The windows were not computed — with time
 * routes L004 is silent, as before ("items arrive" by the arrival into the system could lie there).
 */
function staffGapsWithoutLoad(net: SandboxNet, w: ArrivalWindows | null, out: LintIssue[], week: number | undefined): void {
  if (w === null && hasTimeRoutes(net)) return;
  // a pool step with its own schedule is a validator error (the shift belongs to the person), it does not get here
  for (const [i, st] of net.stations.entries()) {
    if (st.staffedBy === 'pool') noPoolStaffAtArrival(net, st, i, 1, w, out, week);
    else noStaffAtArrival(net, st, i, 1, w, out, week);
  }
}

function loadIssues(net: SandboxNet, out: LintIssue[], week: number | undefined): void {
  const why = loadUncertainty(net);
  const w = arrivalWindows(net);
  if (why.length > 0) {
    staffGapsWithoutLoad(net, w, out, week);
    out.push({ code: 'L014_LOAD_NOT_CHECKED', level: 'warn', path: '/model', text: `загрузка не проверена: ${why.join('; ')} — аналитическая ρ здесь неверна`, hint: l014Hint(why) });
    return;
  }
  const flow = flowVisits(net) as Exclude<Flow, { why: string }>; // the refusal reason is already L014 above
  const lam: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const st of net.stations) lam[st.id] = flow.lamMean * (flow.v[st.id] ?? 0);
  for (const [i, st] of net.stations.entries()) {
    if (st.staffedBy === 'pool') { noPoolStaffAtArrival(net, st, i, lam[st.id] ?? 0, w, out, week); continue; }
    const path = `/model/stations/${i}`;
    const work = (lam[st.id] ?? 0) * (classMixtureAt(net, st)?.mean ?? st.serviceMean);
    const rhoStaff = work / st.servers;
    let rhoMean = rhoStaff;
    if (st.staffing !== undefined) {
      const period = st.staffing.period ?? (st.staffing.steps[st.staffing.steps.length - 1]?.until ?? 0);
      const meanCap = period > 0 ? capacityIntegral(st.staffing, 0, period) / period : 0;
      rhoMean = meanCap > 0 ? work / meanCap : Number.POSITIVE_INFINITY;
      noStaffAtArrival(net, st, i, lam[st.id] ?? 0, w, out, week);
    }
    if (rhoStaff >= 1) out.push({ code: 'L006_OVERLOAD', level: 'error', path, text: `«${st.id}»: загрузка ρ = ${rhoStaff.toFixed(2)} ≥ 1`, hint: HINT.L006_OVERLOAD });
    else if (rhoMean >= 1) out.push({ code: 'L005_SHIFTS_DONT_COVER', level: 'error', path: `${path}/staffing`, text: `«${st.id}»: по средней мощности смен ρ = ${Number.isFinite(rhoMean) ? rhoMean.toFixed(2) : '∞'} ≥ 1 (при полном штате ${rhoStaff.toFixed(2)})`, hint: HINT.L005_SHIFTS_DONT_COVER });
    else if (Math.max(rhoStaff, rhoMean) >= 0.95) out.push({ code: 'L006_OVERLOAD', level: 'warn', path, text: `«${st.id}»: загрузка ρ = ${Math.max(rhoStaff, rhoMean).toFixed(2)} — на грани насыщения`, hint: HINT.L006_OVERLOAD });
    else if (flow.direct.has(st.id)) {
      /*
       * The profile peak. On average we cope, but in peak hours the flow onto the step (the entry — no queue upstream)
       * exceeds the capacity of the full staff: the queue builds up at the peak and drains afterwards. A warning, not an error.
       */
      // without a profile the peak = the mean and does not reach here (ρ < 0.95); shifts above the staff — L014, full staff = servers
      const rhoPeak = (flow.lamPeak * (flow.v[st.id] ?? 0) * (classMixtureAt(net, st)?.mean ?? st.serviceMean)) / st.servers;
      if (rhoPeak >= 1) out.push({ code: 'L006_OVERLOAD', level: 'warn', path, text: `«${st.id}»: в пик прихода (λ = ${+flow.lamPeak.toFixed(3)}) ρ = ${rhoPeak.toFixed(2)} ≥ 1 при среднем ${Math.max(rhoStaff, rhoMean).toFixed(2)} — очередь копится в пик и рассасывается после`, hint: HINT.L006_OVERLOAD });
    }
  }
  const people = net.resources ?? [];
  if (usesResourcePool(net) && people.length > 0) {
    let demand = 0;
    for (const st of net.stations) {
      if (st.staffedBy !== 'pool') continue;
      const speeds = people.filter((r) => r.skills[st.id] !== undefined).map((r) => r.skills[st.id]!);
      if (speeds.length === 0) continue;
      demand += ((lam[st.id] ?? 0) * st.serviceMean) / (speeds.reduce((a, b) => a + b, 0) / speeds.length);
    }
    const capacity = people.reduce((acc, r) => acc + shiftShare(r.staffing), 0);
    const rho = capacity > 0 ? demand / capacity : Number.POSITIVE_INFINITY;
    if (rho >= 1) out.push({ code: 'L006_OVERLOAD', level: 'error', path: '/model/resources', text: `загрузка пула ρ ≈ ${Number.isFinite(rho) ? rho.toFixed(2) : '∞'} ≥ 1`, hint: HINT.L006_OVERLOAD });
    else if (rho >= 0.95) out.push({ code: 'L006_OVERLOAD', level: 'warn', path: '/model/resources', text: `загрузка пула ρ ≈ ${rho.toFixed(2)} — на грани`, hint: HINT.L006_OVERLOAD });
  }
}

/**
 * The load check (L005/L006 and the rest of `loadIssues`) for a network at the edge of a `--sweep` range. ERRORS only:
 * an overloaded edge returns a number, but that number is about an unstable queue, not "ok". A network the validator does not
 * pass, or one whose load cannot be checked analytically (L014) — empty: the run will say its own anyway.
 */
export function edgeLoadErrors(net: SandboxNet): LintCode[] {
  if (validateSandbox(net).some((i) => i.severity === 'error')) return [];
  const out: LintIssue[] = [];
  loadIssues(expandAgents(net), out, weekOf(net, undefined)); // errors only — the notation of L004 hours does not matter
  return [...new Set(out.filter((i) => i.level === 'error').map((i) => i.code))].sort();
}

/** a moment for the text: without the rounding tail (8.000000001 → 8) */
const fmtT = (x: number): string => String(+x.toFixed(2));

/** Shift windows with 0 servers during which flow arrives (it reaches the step, the step's λ > 0). */
/**
 * For a step with the ACCEPTED ASSUMPTION "a queue until the shift is normal" (`queueUntilShift`)
 * L004 does not vanish silently — the finding stays (the same hours) but says it is an accepted assumption, and why.
 */
export const L004_ACCEPTED_MARK = 'принятое допущение модели: очередь до смены — норма';
const L004_ACCEPTED_HINT = 'допущение записано в модели (stations[].queueUntilShift) — сними его, если очередь до смены уже не норма';
function l004(st: SandboxStation, path: string, text: string): LintIssue {
  const ok = st.queueUntilShift?.trim();
  if (ok === undefined || ok === '') return { code: 'L004_NO_STAFF_AT_ARRIVAL', level: 'warn', path, text, hint: HINT.L004_NO_STAFF_AT_ARRIVAL };
  return { code: 'L004_NO_STAFF_AT_ARRIVAL', level: 'warn', path, text: `${text} — ${L004_ACCEPTED_MARK} («${ok}»)`, hint: L004_ACCEPTED_HINT };
}

function noStaffAtArrival(net: SandboxNet, st: SandboxStation, i: number, lamSt: number, w: ArrivalWindows | null, out: LintIssue[], week: number | undefined): void {
  if (st.staffing === undefined || !(lamSt > 0)) return;
  /*
   * Arrival AT THE STEP, not into the system (`arrivalWindows`: shifts of upstream steps, roads, forks). A window where
   * nothing arrives at the step — silent; arrival only in part of the window — that part is named ("items arrive from 8 to 9").
   * The windows were not computed — as before, by the arrival into the system.
   */
  const period = st.staffing.period;
  const arriving = (a: number, b: number, per: number | undefined): Iv | null => {
    if (w !== null) return arrivingWithTail(w, st.id, a, b, per);
    const probes = [a + (b - a) * 1e-6, (a + b) / 2, b - (b - a) * 1e-6];
    return probes.some((t) => arrivalAt(net, t) > 0) ? [[a, b]] : [];
  };
  // the step's shift cycle = a week — hours by day ("Wed from 10 to 19"), not week hours ("from 58 to 67")
  const byDay = period !== undefined && isWeek(period, week);
  const part = (xs: Iv | null, a: number, b: number): string => (
    xs === null || (xs.length === 1 && Math.abs(xs[0]![0] - a) < 1e-6 && Math.abs(xs[0]![1] - b) < 1e-6) ? ''
      : byDay ? ` ${weekByDays(xs, week!)}`
        : ` с ${xs.map(([x, y]) => `${fmtT(x)} до ${fmtT(y)}`).join(' и с ')}`
  );
  let from = 0;
  for (const [k, step] of st.staffing.steps.entries()) {
    const to = step.until;
    if (step.servers === 0 && to > from) {
      const xs = arriving(from, to, period);
      if (xs !== null && xs.length > 0) {
        const span = byDay ? weekByDays([[from, to]], week!) : `с ${from} до ${to}`;
        out.push(l004(st, `/model/stations/${i}/staffing/steps/${k}`, `«${st.id}»: ${span} людей 0, а заявки приходят${part(xs, from, to)}`));
      }
    }
    from = to;
  }
  /*
   * The schedule tail. After the last step the engine (`serversAt`) gives 0: with `period` — until the end of the cycle
   * (steps until 18, period 24 → 0 people from 18 to 24), without `period` — until the end of the run, forever. The linter did not
   * look at this tail and was silent. Probes — as for the steps: the start, middle and end of the tail (without a period — up to three
   * schedule lengths ahead: an arrival profile with repeat gets there).
   */
  const end = period !== undefined ? period : w !== null ? Math.max(w.H, from) : from + Math.max(from, 1) * 3;
  if (end > from) {
    const xs = arriving(from, end, period);
    if (xs !== null && xs.length > 0) {
      const text = period !== undefined
        ? `«${st.id}»: с ${from} до конца периода ${period} ступеней нет — людей 0${byDay ? ` (${weekByDays([[from, end]], week!)})` : ''}, а заявки приходят${part(xs, from, end)}`
        : `«${st.id}»: после ${from} ступеней нет и периода нет — людей 0 до конца прогона, а заявки приходят`;
      out.push(l004(st, `/model/stations/${i}/staffing`, text));
    }
  }
}

/**
 * A SHARED POOL step — the shifts belong to people, not to the step. Hours when none of the people with this step's skill has a shift
 * ("on call" counts as having one) while items arrive at the step (`arrivalWindows`) — L004 as one finding per step, listing the arrival
 * hours within these "empty" hours (in the coordinates of these people's shift cycle). Someone has a shift without a period — no cycle:
 * hours on the run axis, the tail "until the end of the run". The windows were not computed — silent (arrival at a pool step is unknown).
 */
function noPoolStaffAtArrival(net: SandboxNet, st: SandboxStation, i: number, lamSt: number, w: ArrivalWindows | null, out: LintIssue[], week: number | undefined): void {
  if (w === null || !(lamSt > 0)) return;
  const crew = w.crew[st.id] ?? [];
  const cyc = poolCycle(net, st.id); // 0 — nobody with the skill has shifts (they always work): there will be no empty hours
  const span = cyc !== undefined ? (cyc > 0 ? cyc : w.H) : w.H;
  const hit: Iv = [];
  for (const [a, b] of gaps(crew, 0, span)) hit.push(...arrivingWithTail(w, st.id, a, b, cyc));
  if (hit.length === 0) return;
  const tail = cyc === undefined && Math.abs(hit[hit.length - 1]![1] - w.H) < 1e-6;
  const shown = (tail ? hit.slice(0, -1) : hit);
  // the shift cycle = a week — by day ("Mon–Fri from 0 to 10 and from 19 to 24; Sat, Sun all day"), not a long list of week hours
  const byDay = cyc !== undefined && isWeek(cyc, week) ? weekByDays(shown, week!) : null;
  const list = byDay ?? shown.slice(0, 6).map(([x, y]) => `с ${fmtT(x)} до ${fmtT(y)}`).join(', ') + (shown.length > 6 ? ` и ещё ${shown.length - 6}` : '');
  const when = [list, tail ? `после ${fmtT(hit[hit.length - 1]![0])} до конца прогона` : ''].filter((x) => x !== '').join(', ');
  const per = cyc !== undefined && cyc !== 24 && byDay === null ? ` (цикл смен ${fmtT(cyc)})` : '';
  out.push(l004(st, `/model/stations/${i}`, `«${st.id}»: ни у кого из людей пула с навыком шага нет смены ${when}${per}, а заявки приходят`));
}

const WEEKDAYS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'] as const;

/**
 * How many model units a week has — to write L004 hours by day. `costs.unitsPerWeek`, and without it — by
 * the package's `model.timeUnit` (hours — 168, minutes — 10080). Earlier 168 was always taken without `unitsPerWeek` — in a minute
 * model a 168-minute cycle would be folded "by day" falsely. The unit is unknown (or days / weeks — hours within a day cannot
 * be written) — `undefined`: the earlier listing.
 */
function weekOf(net: SandboxNet, unit: TimeUnit | undefined): number | undefined {
  const week = net.costs?.unitsPerWeek ?? (unit === 'hour' ? 168 : unit === 'minute' ? 10080 : undefined);
  // only hours are folded by day — in minutes "Wed from 600 to 1140" (minutes without a label) is worse than the listing
  return week === HOURS_PER_WEEK ? week : undefined;
}
const HOURS_PER_WEEK = 168;
const isWeek = (cycle: number, week: number | undefined): boolean => week !== undefined && Math.abs(cycle - week) < 1e-9;

/**
 * Intervals of the weekly cycle [0; week) (from Monday 00:00, like the hours of L043 levers) — by day: days with
 * the same hours together. Consecutive days — as a range ("Mon–Fri"), others — comma-separated. The same hours on all
 * 7 days — "every day"; then the night across midnight is one interval too ("from 19 to 10": the same for all days, clear).
 */
function weekByDays(xs: Iv, week: number): string {
  const day = week / 7;
  const pat: Iv[] = WEEKDAYS.map((_, d) => intersect(xs, [[d * day, (d + 1) * day]]).map(([a, b]): [number, number] => [a - d * day, b - d * day]));
  const key = (p: Iv): string => p.map(([a, b]) => `${fmtT(a)}-${fmtT(b)}`).join(',');
  const hours = (p: Iv, all: boolean): string => {
    if (p.length === 1 && p[0]![0] < 1e-6 && p[0]![1] > day - 1e-6) return 'весь день';
    let q = p;
    // every day: the tail "to 24" and the start "from 0" are one night across midnight
    if (all && q.length >= 2 && q[0]![0] < 1e-6 && q[q.length - 1]![1] > day - 1e-6) q = [[q[q.length - 1]![0], q[0]![1]], ...q.slice(1, -1)];
    return q.map(([a, b]) => `с ${fmtT(a)} до ${fmtT(b)}`).join(' и ');
  };
  const groups = new Map<string, number[]>();
  pat.forEach((p, d) => { if (p.length > 0) groups.set(key(p), [...(groups.get(key(p)) ?? []), d]); });
  const parts: string[] = [];
  for (const days of groups.values()) {
    const p = pat[days[0]!]!;
    if (days.length === 7) { parts.push(`каждый день ${hours(p, true)}`); continue; }
    const runs: string[] = [];
    for (let k = 0; k < days.length;) {
      let e = k;
      while (e + 1 < days.length && days[e + 1] === days[e]! + 1) e++;
      runs.push(e - k >= 2 ? `${WEEKDAYS[days[k]!]}–${WEEKDAYS[days[e]!]}` : days.slice(k, e + 1).map((d) => WEEKDAYS[d]).join(', '));
      k = e + 1;
    }
    parts.push(`${runs.join(', ')} ${hours(p, false)}`);
  }
  return parts.join('; ');
}

/** Paths of model numbers that need a mark ("a parameter without a source"). */
function markablePaths(net: SandboxNet): string[] {
  const p = ['source.lambda', 'source.cv'];
  for (const s of net.stations) {
    p.push(`${s.id}.serviceMean`, `${s.id}.serviceCv`);
    if (s.staffedBy !== 'pool') p.push(`${s.id}.servers`);
    if (s.out.length > 1) for (const e of s.out) p.push(`${s.id}.to.${e.to}`);
  }
  return p;
}

const valueOf = (v: ModelPackage['parameters'][string]['value']): number | undefined =>
  v === null ? undefined : v.kind === 'point' ? v.value : v.likely;

/** The package linter. The order of findings is deterministic: shape → model → load → parameters. */
export function lintPackage(pkg: unknown): LintReport {
  const shape = checkPackageShape(pkg);
  if (!shape.ok) {
    const issues = shape.errors.map((e): LintIssue => ({
      code: 'L000_SHAPE', level: 'error', path: e.path, text: `${e.keyword}${e.field !== undefined ? ` «${e.field}»` : ''}: ${e.text}`, hint: HINT.L000_SHAPE,
    }));
    return { ok: false, errors: issues.length, warnings: 0, issues };
  }
  // composite blocks are expanded BEFORE the checks — after that the same checks as for a manual assembly
  const blocks = expandBlocks(pkg as ModelPackage);
  if (blocks.issues.length > 0) return { ok: false, errors: blocks.issues.length, warnings: 0, issues: blocks.issues };
  const p = blocks.pkg;
  // a part of the model the schema does not describe (profile, shifts…) could bring the reverse migration down with an exception —
  // validate failed with an "internal error" instead of a finding
  let back: ReturnType<typeof unmigrate>;
  try { back = unmigrate(p); } catch (e) {
    const issue: LintIssue = { code: 'L000_SHAPE', level: 'error', path: '/model', text: `модель не разобрана: ${e instanceof Error ? e.message : String(e)}`, hint: HINT.L000_SHAPE };
    return { ok: false, errors: 1, warnings: 0, issues: [issue] };
  }
  const net = back.net;
  // a shape the run import (`ops run`) rejects is a refusal here too: the schema and the import do not diverge silently
  // (the import's semantic refusal "the network is invalid" is `validateSandbox` below, with L0xx codes; here — structure only)
  try { importSandbox(exportSandbox(back.net, back.positions, back.people)); } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!msg.startsWith('сеть невалидна')) {
      const issue: LintIssue = { code: 'L000_SHAPE', level: 'error', path: '/model', text: `импорт прогона отклонил модель: ${msg}`, hint: HINT.L000_SHAPE };
      return { ok: false, errors: 1, warnings: 0, issues: [issue] };
    }
  }
  const out: LintIssue[] = [];
  const base = validateSandbox(net);
  for (const i of base) {
    // for a node without outgoing edges "SINK unreachable" is a consequence, a second L002 is not needed
    if (i.text === 'из станции недостижим SINK' && base.some((b) => b.where === i.where && b.text === 'нет исходящих рёбер')) continue;
    if (i.text === 'из станции недостижим SINK') {
      const code: LintCode = onCycle(net, i.where ?? '') ? 'L010_RETURN_LOOP_NO_EXIT' : 'L002_DEAD_END';
      out.push({ code, level: 'error', path: nodePath(net, i.where), text: `«${i.where}»: ${i.text}`, hint: HINT[code] });
      continue;
    }
    const code = classify(i);
    if (code === null) continue;
    out.push({ code, level: i.severity, path: nodePath(net, i.where), text: i.where !== undefined ? `«${i.where}»: ${i.text}` : i.text, hint: HINT[code] });
  }
  // the load of a step with an agent — on the expanded network (the same step order: finding paths are right)
  if (!base.some((i) => i.severity === 'error')) loadIssues(expandAgents(net), out, weekOf(net, p.model.timeUnit));
  // validate ⊇ run refusals — the engine itself on a short window (logic/engine-probe.ts): what `ops run` would reject
  // at the start of a run is an error here with the engine's text. Only when the other checks passed the network (otherwise — their text)
  if (!base.some((i) => i.severity === 'error')) {
    const probe = engineProbe(net);
    if (probe !== null && 'error' in probe) out.push({ code: 'L100_MODEL_ERROR', level: 'error', path: '/model', text: `движок отклонит прогон: ${probe.error}`, hint: HINT.L100_MODEL_ERROR });
    // the probe did not fit the limit (a hang, a huge flow) — not a model refusal: a warning, not everything was checked
    if (probe !== null && 'limit' in probe) out.push({ code: 'L190_MODEL_WARN', level: 'warn', path: '/model', text: `${probe.limit}: проверки движка до первого события пройдены, по ходу прогона проба не досмотрела`, hint: HINT.L190_MODEL_WARN });
    // failed in the course of the short run on seed 1 — depends on the seed: not a refusal, a warning with the engine's text
    if (probe !== null && 'late' in probe) out.push({ code: 'L190_MODEL_WARN', level: 'warn', path: '/model', text: `движок упал по ходу пробы (окно [0, 1], сид 1): ${probe.late} — на другом сиде прогон может пройти или упасть так же`, hint: HINT.L190_MODEL_WARN });
  }
  // the cap of 16 is lifted (up to 1000); above MANY_SERVERS it is statistics, not code, that needs more runs
  net.stations.forEach((st, i) => {
    const c = Math.max(st.servers, ...(st.staffing?.steps ?? []).map((x) => x.servers));
    if (c > MANY_SERVERS) out.push({ code: 'L021_MANY_SERVERS', level: 'warn', path: `/model/stations/${i}/servers`, text: `шаг «${st.id}»: ${c} исполнителей (> ${MANY_SERVERS})`, hint: HINT.L021_MANY_SERVERS });
  });

  // departments are a description, not physics: warnings only (they do not block a run)
  for (const d of departmentProblems(net)) out.push({ code: 'L026_DEPARTMENT', level: 'warn', path: d.path, text: d.text, hint: HINT.L026_DEPARTMENT });
  // a role's income and requirements are a description, not physics: warnings only; L041/L042 — by a run (explain/report)
  for (const d of incomeProblems(net)) out.push({ code: 'L040_INCOME', level: 'warn', path: d.path, text: d.text, hint: HINT.L040_INCOME });

  // buffer 0 in a loop and a pool → pool edge without a buffer — by structure, without a run; a hint, not a refusal
  for (const b of bufferProblems(net)) out.push({ code: b.code, level: 'warn', path: b.path, text: b.text, hint: HINT[b.code] });

  // a lever that `ops variant` / `ops optimize` would reject (or silently not apply) — an error before the run
  const levers = (p.model['levers'] ?? []) as Lever[];
  const seenLever = new Set<string>();
  levers.forEach((lv, i) => {
    if (seenLever.has(lv.id)) out.push({ code: 'L022_LEVER_BROKEN', level: 'error', path: `/model/levers/${i}/id`, text: `рычаг «${lv.id}» повторяется`, hint: HINT.L022_LEVER_BROKEN });
    seenLever.add(lv.id);
    for (const b of leverProblems(net, lv)) {
      out.push({ code: 'L022_LEVER_BROKEN', level: 'error', path: `/model/levers/${i}/ops/${b.op}`, text: `рычаг «${lv.id}», правка ${b.op + 1}: ${b.text}`, hint: HINT.L022_LEVER_BROKEN });
    }
    // [[9, 18]] without daily is Monday only; a hint, not a refusal (the week meaning is legitimate)
    (lv.ops ?? []).forEach((op, k) => {
      const o = op as { hours?: unknown; daily?: unknown; hire?: { hours?: unknown; daily?: unknown } };
      const w = o.hire !== undefined && typeof o.hire === 'object' && o.hire !== null ? weekHoursHint(o.hire.hours, o.hire.daily) : weekHoursHint(o.hours, o.daily);
      if (w !== null) out.push({ code: 'L043_LEVER_WEEK_HOURS', level: 'warn', path: `/model/levers/${i}/ops/${k}`, text: `рычаг «${lv.id}», правка ${k + 1}: ${w}`, hint: HINT.L043_LEVER_WEEK_HOURS });
    });
  });

  const money = net.costs !== undefined || net.stations.some((s) => s.rate !== undefined) || (net.resources ?? []).some((r) => r.rate !== undefined);
  if (money && !timeUnit(net.costs?.unitsPerWeek).known) {
    out.push({ code: 'L011_MONEY_NO_TIME_UNIT', level: 'warn', path: '/model/costs', text: 'деньги есть, а сколько единиц модельного времени в неделе — не сказано', hint: HINT.L011_MONEY_NO_TIME_UNIT });
  }
  for (const path of markablePaths(net)) {
    if (p.parameters[path] === undefined && paramValue(net, path) !== undefined) {
      out.push({ code: 'L007_PARAM_NO_SOURCE', level: 'warn', path: `/parameters/${ptr(path)}`, paramId: path, text: `у числа «${path}» нет метки источника`, hint: HINT.L007_PARAM_NO_SOURCE });
    }
  }
  for (const path of Object.keys(p.parameters).sort()) {
    const m = p.parameters[path]!;
    const at = `/parameters/${ptr(path)}`;
    if (m.status === 'gap') {
      out.push({ code: 'L012_PARAM_GAP', level: 'warn', path: at, paramId: path, text: `«${path}»: число не задано${m.question !== undefined ? ` — ${m.question}` : ''}`, hint: HINT.L012_PARAM_GAP });
      continue;
    }
    const want = valueOf(m.value);
    const have = paramValue(net, path);
    if (want !== undefined && have !== undefined && Math.abs(want - have) > 1e-12 * Math.max(1, Math.abs(have))) {
      out.push({ code: 'L013_PARAM_MISMATCH', level: 'error', path: `${at}/value`, paramId: path, text: `«${path}»: в метке ${want}, в модели ${have}`, hint: HINT.L013_PARAM_MISMATCH });
    }
  }
  // raw 0.x data must not override the meaning (the package says "conditional" while legacy0x says "measurement · decided")
  for (const path of Object.keys(p.parameters).sort()) {
    const m = p.parameters[path]!;
    if (m.legacy0x?.tag === undefined) continue;
    const want = meaningOf(net, path);
    const diff = (['source', 'status', 'confidence'] as const).filter((k) => want[k] !== m[k]);
    if (diff.length > 0) {
      out.push({ code: 'L015_LEGACY_MISMATCH', level: 'error', path: `/parameters/${ptr(path)}/legacy0x`, paramId: path,
        text: `«${path}»: по legacy0x ${diff.map((k) => `${k}=${want[k]}`).join(', ')}, в метке ${diff.map((k) => `${k}=${m[k]}`).join(', ')}`, hint: HINT.L015_LEGACY_MISMATCH });
    }
  }
  // an informal path whose decision the founder has not made is visible, not resolved: a warning, not an error
  const informal = (pkg as { informalPaths?: unknown }).informalPaths;
  if (Array.isArray(informal)) {
    informal.forEach((ip: { id?: unknown; decision?: unknown }, i) => {
      if (ip?.decision === 'undecided') out.push({ code: 'L044_INFORMAL_UNDECIDED', level: 'warn', path: `/informalPaths/${i}/decision`, text: `неформальный путь «${String(ip.id)}»: решение не принято`, hint: HINT.L044_INFORMAL_UNDECIDED });
    });
  }
  const unitWeek = timeUnitOfWeek(net.costs?.unitsPerWeek);
  if (unitWeek !== null && unitWeek !== p.model.timeUnit) {
    out.push({ code: 'L016_TIME_UNIT_MISMATCH', level: 'error', path: '/model/timeUnit', text: `timeUnit=${p.model.timeUnit}, а costs.unitsPerWeek=${net.costs!.unitsPerWeek} — это ${unitWeek}`, hint: HINT.L016_TIME_UNIT_MISMATCH });
  }
  for (const [part, val] of [['model', p.model], ['parameters', p.parameters]] as const) {
    const h = p.manifest.hashes[part];
    if (h.startsWith('fnv64:') && h !== fnv(val)) {
      out.push({ code: 'L017_HASH_STALE', level: 'warn', path: `/manifest/hashes/${part}`, text: `хэш «${part}» в манифесте ${h}, по содержимому ${fnv(val)}`, hint: HINT.L017_HASH_STALE });
    }
  }
  const errors = out.filter((i) => i.level === 'error').length;
  return { ok: errors === 0, errors, warnings: out.length - errors, issues: out };
}
