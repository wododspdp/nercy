/**
 * П1 шаг 1.3: линтер «Пакета модели» — машинный вывод с кодами.
 *
 * Каждая находка: `{code, level, path (JSON Pointer в пакете), paramId?, text, hint}`. Агент чинит пакет по коду и
 * пути, не разбирая прозу. Коды П1 (L001–L011) — точные; прочие проверки конструктора (`validateSandbox`, ~150 правил)
 * едут с путём, но под общим кодом L100 / L190 — их тексты не меняются (на них стоят замки видимых строк).
 *
 * Решения владельца: Р1 — пробел = предупреждение L012 (не ошибка); Р3 — число в модели и в метке совпадают (L013);
 * Р4 — загрузка ρ ≥ 1 = ошибка L006, 0,95 ≤ ρ < 1 = предупреждение.
 *
 * Известное ограничение (бэклог Б-10): на маршрутах по классам / времени / меткам загрузку (L005/L006) честно
 * посчитать нечем — линтер говорит об этом предупреждением L014, а не молчит. Профиль прихода (с повтором или
 * удержанием), дороги, развилки и сборки — считаются (Б-14, `lint-load.ts`); приход НА шаг по часам для L004 —
 * `lint-arrival.ts` (Б-291, Б-290, Б-11).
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
// U2-П7 (Б-821)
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
  | 'L040_INCOME' | 'L041_ROLE_POORER' | 'L042_ROLE_INCOME_HYPOTHESIS' | 'L043_LEVER_WEEK_HOURS'
  | 'L030_ZERO_BUFFER_CYCLE' | 'L031_POOL_ZERO_BUFFER_SHARED' | 'L032_FORK_ZERO_BUFFER_HANDS' | 'L100_MODEL_ERROR' | 'L190_MODEL_WARN';

export interface LintIssue {
  code: LintCode;
  level: 'error' | 'warn';
  /** JSON Pointer в пакете: `/model/stations/2`, `/parameters/S1.serviceMean` */
  path: string;
  /** путь параметра (он же его стабильный id), если находка про параметр */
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
  L030_ZERO_BUFFER_CYCLE: 'круг шагов с конечным буфером: у ОДНОГО шага круга снимите предел буфера (inputCap пусто — готовое есть куда положить), и круг исчезнет; буфер +1 тупик не исключает (замер корпуса Б-189: остался на 11 из 12 вставших сетей) (contract/recipes.md «Буфер 0 в круге»)',
  L031_POOL_ZERO_BUFFER_SHARED: 'шаг пула без буфера ждёт человека, который ведёт и шаг-источник: поставьте шагу-цели буфер (inputCap ≥ 1, лучше пусто) или дайте держащему навык на цель (contract/recipes.md «Буфер 0 в круге»)',
  L032_FORK_ZERO_BUFFER_HANDS: 'fork без буфера у ветвей: людей, умеющих ветви без буфера, меньше, чем таких ветвей — поставьте буфер ветви (inputCap ≥ 1, лучше пусто) или добавьте человека с навыком на ветвь (contract/recipes.md «Буфер 0 в круге»)',
  L017_HASH_STALE:'хэш части пакета не сходится с содержимым — пересчитай манифест (часть правили после сборки)',
  L100_MODEL_ERROR: 'исправь по тексту (код уточнится в следующих версиях линтера)',
  L190_MODEL_WARN: 'проверь по тексту; прогон это не блокирует',
};

/** подсказка по коду — для находок, которые собирает не сам линтер (Б-24: рычаг, отброшенный импортом 0.x) */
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

/** Код существующей проверки конструктора по её (неизменному) тексту; null — проверку заменяет своя. */
function classify(i: SandboxIssue): LintCode | null {
  const t = i.text;
  if (/аналитическая ρ=|по СРЕДНЕЙ мощности смен|загрузка ПУЛА/.test(t)) return null; // своя L005/L006
  if (t === 'из станции недостижим SINK') return null; // своя L002/L010
  if (t === 'станция недостижима от источника') return 'L001_UNREACHABLE';
  if (t === 'нет исходящих рёбер') return 'L002_DEAD_END';
  if (/Σprob = .* ≠ 1|^prob ребра .* вне \[0,1\]/.test(t)) return 'L003_SHARES_NOT_ONE';
  if (/serviceMean\) должно быть > 0|serviceCv\) должен быть ≥ 0|^λ источника должна быть > 0|^CV источника должен быть ≥ 0|^форма разброса|^форма Вейбулл|^приход, форма Вейбулл|^форма «по квантилям»/.test(t)) return 'L008_BAD_DISTRIBUTION';
  if (/никто не умеет на ней работать/.test(t)) return 'L009_SKILL_NOBODY_HAS';
  // П3а: тексты `agentProblems` (agent.ts)
  if (/^подзадачи: Σ timeShare/.test(t)) return 'L023_SUBTASKS_NOT_ONE';
  if (/^агент|^подзадача «|^пригодность для агента/.test(t)) return 'L024_AGENT_BROKEN';
  // П3б: тексты `poolAgentProblems` (agent.ts)
  if (/^исполнитель-агент «/.test(t)) return 'L025_POOL_AGENT_BROKEN';
  return i.severity === 'error' ? 'L100_MODEL_ERROR' : 'L190_MODEL_WARN';
}

/** Узел лежит на цикле (достижим из самого себя) — по всем рёбрам. */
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

/** λ(t) входа: без профиля — постоянная; piecewise — по ступеням (с `after`); синусоида — считаем, что поток есть. */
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
 * Ревью 8a9e9b3 (HIGH-1…4, MED-11): где аналитическая ρ = λ·τ/c не описывает физику, L005/L006 лгали в обе стороны —
 * демо-сети с терпением блокировались (DES стабилен), а перегруз после дороги или при профиле прихода пропускался
 * (Lq 165 → 422). Такие сети линтер честно называет «загрузка не проверена» (L014) и ρ не выдумывает.
 * Б-14: дорога и профиль сами по себе больше не причина — поток через них считает `flowVisits` (средняя λ профиля,
 * уравнения потока по всем узлам); причина остаётся там, где и он не держится (текст причины — от него).
 */
export function loadUncertainty(net: SandboxNet): string[] {
  const why: string[] = [];
  if (hasClassRoutes(net) || hasTimeRoutes(net) || hasTagRoutes(net)) why.push('маршруты по классам / времени / меткам');
  // Б-14: дороги, развилки и профиль прихода — поток считается (`flowVisits`); причина L014 — только где не держится
  const flow = flowVisits(net);
  if ('why' in flow) why.push(flow.why);
  // U2-П9 (Б-861): и своё терпение шага
  if (net.source.patienceMean !== undefined || (net.source.classes ?? []).some((c) => (c as { patienceMean?: unknown }).patienceMean !== undefined) || net.stations.some((s) => (s.patienceMean ?? 0) > 0)) why.push('терпение (уходящие разгружают очередь)');
  if (net.stations.some((s) => s.inputCap !== undefined)) why.push('конечный буфер (отказы разгружают очередь)');
  if (net.stations.some((s) => (s.staffing?.steps ?? []).some((x) => x.servers > s.servers))) why.push('смены больше штата');
  const people = net.resources ?? [];
  if (usesResourcePool(net) && people.length > 0) {
    const pooled = net.stations.filter((s) => s.staffedBy === 'pool').map((s) => s.id);
    if (people.some((r) => pooled.some((id) => r.skills[id] === undefined))) why.push('в пуле навыки неоднородны (перегруз одного навыка общий итог не видит)');
    // П3б: исход по исполнителю — доля эскалаций и переделок зависит от того, сколько взял агент (покажет прогон)
    if (people.some((r) => poolAgentCore(r) !== undefined)) why.push('агент пула с эскалацией или переделкой (поток зависит от того, кто обслужил)');
  }
  return why;
}

/**
 * Б-355: подсказка L014 — по фактической причине. Раньше одна на всё («при маршрутах по классам / времени / меткам»),
 * а причин больше (профиль без повтора, вместимость дороги, ветка мимо сборки, терпение, буфер…). Общая часть —
 * «покажет только прогон»; где модель можно поправить так, что загрузка посчитается, — что поправить.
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
 * Б-250: L004 — не про загрузку: смена с 0 людей в часы прихода видна и без ρ. Раньше выход по L014 (профиль прихода,
 * дороги, терпение…) глушил и его — а ночные нули людей при дневном профиле ровно там, где L004 нужнее всего.
 * Шаг достижим (недостижимый — ошибка L001, до загрузки не доходим); доли маршрута (`visitRatios`) здесь не
 * спрашиваем: у ветвей fork они дают 0, и L004 там молчал бы. Приход во времени — `arrivalAt` (по профилю).
 * Б-290: маршрут по времени суток решает, КУДА идёт заявка в этот час, — поэтому приход на шаг берём из окон
 * рёбер в шаг (`arrivalWindows`: ребро с `when` пропускает только в свои окна). Окна не посчитались — с маршрутами
 * по времени L004 молчит, как раньше («заявки приходят» по приходу в систему там могло бы солгать).
 */
function staffGapsWithoutLoad(net: SandboxNet, w: ArrivalWindows | null, out: LintIssue[], week: number | undefined): void {
  if (w === null && hasTimeRoutes(net)) return;
  // шаг пула со своим расписанием — ошибка валидатора (смена у человека), сюда не доходит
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
  const flow = flowVisits(net) as Exclude<Flow, { why: string }>; // причина отказа — уже L014 выше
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
       * Б-14: пик профиля. В среднем справляемся, но в пиковые часы поток на шаг (вход — без очереди выше по пути)
       * больше мощности полного штата: очередь копится в пик и рассасывается после. Предупреждение, не ошибка.
       */
      // без профиля пик = средней, и сюда (ρ < 0,95) он не дотянет; смены больше штата — L014, полный штат = servers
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
 * Б-13: проверка загрузки (L005/L006 и прочее из `loadIssues`) для сети на краю вилки `--sweep`. Только ОШИБКИ:
 * край с перегрузом отдаёт число, но это число про неустойчивую очередь, а не «ok». Сеть, которую валидатор не
 * пропускает, или сеть, где загрузку аналитикой не проверить (L014), — пусто: прогон и так скажет своё.
 */
export function edgeLoadErrors(net: SandboxNet): LintCode[] {
  if (validateSandbox(net).some((i) => i.severity === 'error')) return [];
  const out: LintIssue[] = [];
  loadIssues(expandAgents(net), out, weekOf(net, undefined)); // только ошибки — запись часов L004 не важна
  return [...new Set(out.filter((i) => i.level === 'error').map((i) => i.code))].sort();
}

/** момент для текста: без хвоста округления (8.000000001 → 8) */
const fmtT = (x: number): string => String(+x.toFixed(2));

/** Окна смен с 0 приборов, в которые идёт поток (на шаг он приходит, λ шага > 0). */
/**
 * Б-354 (решение владельца «а», 24.11): у шага с ПРИНЯТЫМ ДОПУЩЕНИЕМ «очередь до смены — норма» (`queueUntilShift`)
 * L004 не исчезает молча — находка остаётся (часы те же), но говорит, что это принятое допущение, и почему.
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
   * Б-291: приход НА ШАГ, а не в систему (`arrivalWindows`: смены вышестоящих шагов, дороги, развилки). Окно, где
   * на шаг не приходит ничего, — молчим; приходит лишь в часть окна — называем эту часть («заявки приходят с 8 до 9»).
   * Окна не посчитались — как раньше, по приходу в систему.
   */
  const period = st.staffing.period;
  const arriving = (a: number, b: number, per: number | undefined): Iv | null => {
    if (w !== null) return arrivingWithTail(w, st.id, a, b, per);
    const probes = [a + (b - a) * 1e-6, (a + b) / 2, b - (b - a) * 1e-6];
    return probes.some((t) => arrivalAt(net, t) > 0) ? [[a, b]] : [];
  };
  // Б-436: цикл смен шага = неделя — часы по суткам («ср с 10 до 19»), а не часы недели («с 58 до 67»)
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
   * Б-11: хвост расписания. Движок (`serversAt`) после последней ступени даёт 0: с `period` — до конца цикла
   * (ступени до 18, период 24 → с 18 до 24 людей 0), без `period` — до конца прогона, навсегда. Линтер этот хвост
   * не смотрел и молчал. Пробы — как у ступеней: начало, середина, конец хвоста (без периода — до трёх длин
   * расписания вперёд: профиль прихода с повтором туда доходит).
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
 * Б-11: шаг ОБЩЕГО ПУЛА — смены не у шага, а у людей. Часы, когда ни у кого из людей с навыком этого шага нет смены
 * («по звонку» — есть), а заявки на шаг приходят (`arrivalWindows`), — L004 одной находкой на шаг, с перечнем часов
 * прихода в эти «пустые» часы (в координатах цикла смен этих людей). У кого-то смена без периода — цикла нет:
 * часы на оси прогона, хвост «до конца прогона». Окна не посчитались — молчим (приход на шаг пула не знаем).
 */
function noPoolStaffAtArrival(net: SandboxNet, st: SandboxStation, i: number, lamSt: number, w: ArrivalWindows | null, out: LintIssue[], week: number | undefined): void {
  if (w === null || !(lamSt > 0)) return;
  const crew = w.crew[st.id] ?? [];
  const cyc = poolCycle(net, st.id); // 0 — у всех с навыком смен нет (работают всегда): пустых часов не будет
  const span = cyc !== undefined ? (cyc > 0 ? cyc : w.H) : w.H;
  const hit: Iv = [];
  for (const [a, b] of gaps(crew, 0, span)) hit.push(...arrivingWithTail(w, st.id, a, b, cyc));
  if (hit.length === 0) return;
  const tail = cyc === undefined && Math.abs(hit[hit.length - 1]![1] - w.H) < 1e-6;
  const shown = (tail ? hit.slice(0, -1) : hit);
  // Б-352: цикл смен = неделя — по суткам («пн–пт с 0 до 10 и с 19 до 24; сб, вс весь день»), а не простыня часов недели
  const byDay = cyc !== undefined && isWeek(cyc, week) ? weekByDays(shown, week!) : null;
  const list = byDay ?? shown.slice(0, 6).map(([x, y]) => `с ${fmtT(x)} до ${fmtT(y)}`).join(', ') + (shown.length > 6 ? ` и ещё ${shown.length - 6}` : '');
  const when = [list, tail ? `после ${fmtT(hit[hit.length - 1]![0])} до конца прогона` : ''].filter((x) => x !== '').join(', ');
  const per = cyc !== undefined && cyc !== 24 && byDay === null ? ` (цикл смен ${fmtT(cyc)})` : '';
  out.push(l004(st, `/model/stations/${i}`, `«${st.id}»: ни у кого из людей пула с навыком шага нет смены ${when}${per}, а заявки приходят`));
}

const WEEKDAYS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'] as const;

/**
 * Б-436: сколько единиц модели в неделе — для записи часов L004 по суткам. `costs.unitsPerWeek`, а без него — по
 * `model.timeUnit` пакета (часы — 168, минуты — 10080). Раньше без `unitsPerWeek` брали 168 всегда — в минутной
 * модели цикл 168 мин свернулся бы «по суткам» ложно. Единица неизвестна (или сутки / недели — часов в сутках не
 * записать) — `undefined`: прежний перечень.
 */
function weekOf(net: SandboxNet, unit: TimeUnit | undefined): number | undefined {
  const week = net.costs?.unitsPerWeek ?? (unit === 'hour' ? 168 : unit === 'minute' ? 10080 : undefined);
  // ревью В3: по суткам сворачиваем только часы — в минутах «ср с 600 до 1140» (минуты без подписи) хуже перечня
  return week === HOURS_PER_WEEK ? week : undefined;
}
const HOURS_PER_WEEK = 168;
const isWeek = (cycle: number, week: number | undefined): boolean => week !== undefined && Math.abs(cycle - week) < 1e-9;

/**
 * Б-352: отрезки недельного цикла [0; week) (с понедельника 00:00, как часы рычагов L043) — по суткам: дни с
 * одинаковыми часами вместе. Подряд идущие дни — диапазоном («пн–пт»), прочие — через запятую. Одинаковые часы все
 * 7 дней — «каждый день»; тогда и ночь через полночь одним отрезком («с 19 до 10»: у всех дней одинаково, понятно).
 */
function weekByDays(xs: Iv, week: number): string {
  const day = week / 7;
  const pat: Iv[] = WEEKDAYS.map((_, d) => intersect(xs, [[d * day, (d + 1) * day]]).map(([a, b]): [number, number] => [a - d * day, b - d * day]));
  const key = (p: Iv): string => p.map(([a, b]) => `${fmtT(a)}-${fmtT(b)}`).join(',');
  const hours = (p: Iv, all: boolean): string => {
    if (p.length === 1 && p[0]![0] < 1e-6 && p[0]![1] > day - 1e-6) return 'весь день';
    let q = p;
    // каждый день: хвост «до 24» и начало «с 0» — одна ночь через полночь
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

/** Пути чисел модели, которым нужна метка (П1: «параметр без источника»). */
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

/** Линтер пакета. Порядок находок детерминирован: форма → модель → загрузка → параметры. */
export function lintPackage(pkg: unknown): LintReport {
  const shape = checkPackageShape(pkg);
  if (!shape.ok) {
    const issues = shape.errors.map((e): LintIssue => ({
      code: 'L000_SHAPE', level: 'error', path: e.path, text: `${e.keyword}${e.field !== undefined ? ` «${e.field}»` : ''}: ${e.text}`, hint: HINT.L000_SHAPE,
    }));
    return { ok: false, errors: issues.length, warnings: 0, issues };
  }
  // П1.7: составные блоки раскрываются ДО проверок — дальше те же проверки, что у ручной сборки
  const blocks = expandBlocks(pkg as ModelPackage);
  if (blocks.issues.length > 0) return { ok: false, errors: blocks.issues.length, warnings: 0, issues: blocks.issues };
  const p = blocks.pkg;
  // Б-28: часть модели, которую схема не описывает (профиль, смены…), могла уронить обратную миграцию исключением —
  // validate падал «внутренней ошибкой» вместо находки
  let back: ReturnType<typeof unmigrate>;
  try { back = unmigrate(p); } catch (e) {
    const issue: LintIssue = { code: 'L000_SHAPE', level: 'error', path: '/model', text: `модель не разобрана: ${e instanceof Error ? e.message : String(e)}`, hint: HINT.L000_SHAPE };
    return { ok: false, errors: 1, warnings: 0, issues: [issue] };
  }
  const net = back.net;
  // Б-28: форма, которую отклоняет импорт прогона (`ops run`), — отказ и здесь: схема и импорт не расходятся молча
  // (смысловой отказ импорта «сеть невалидна» — это `validateSandbox` ниже, с кодами L0xx; здесь — только структура)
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
    // ревью 8a9e9b3 (LOW-14): у узла без исходящих рёбер «недостижим SINK» — следствие, второй L002 не нужен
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
  // П3а: загрузка шага с агентом — по развёрнутой сети (тот же порядок шагов: пути находок верны)
  if (!base.some((i) => i.severity === 'error')) loadIssues(expandAgents(net), out, weekOf(net, p.model.timeUnit));
  // U2-П7 (Б-821): validate ⊇ отказы run — сам движок на коротком окне (logic/engine-probe.ts): что `ops run` отклонит
  // на старте прогона, то здесь ошибка с текстом движка. Только когда остальные проверки сеть пропустили (иначе — их текст)
  if (!base.some((i) => i.severity === 'error')) {
    const probe = engineProbe(net);
    if (probe !== null && 'error' in probe) out.push({ code: 'L100_MODEL_ERROR', level: 'error', path: '/model', text: `движок отклонит прогон: ${probe.error}`, hint: HINT.L100_MODEL_ERROR });
    // проба не уложилась в предел (зависание, огромный поток) — не отказ модели: предупреждение, проверено не всё
    if (probe !== null && 'limit' in probe) out.push({ code: 'L190_MODEL_WARN', level: 'warn', path: '/model', text: `${probe.limit}: проверки движка до первого события пройдены, по ходу прогона проба не досмотрела`, hint: HINT.L190_MODEL_WARN });
    // упал по ходу короткого прогона на сиде 1 — зависит от сида: не отказ, предупреждение с текстом движка
    if (probe !== null && 'late' in probe) out.push({ code: 'L190_MODEL_WARN', level: 'warn', path: '/model', text: `движок упал по ходу пробы (окно [0, 1], сид 1): ${probe.late} — на другом сиде прогон может пройти или упасть так же`, hint: HINT.L190_MODEL_WARN });
  }
  // П2.1: потолок 16 снят (до 1000); выше MANY_SERVERS статистика, а не код, требует больше прогонов
  net.stations.forEach((st, i) => {
    const c = Math.max(st.servers, ...(st.staffing?.steps ?? []).map((x) => x.servers));
    if (c > MANY_SERVERS) out.push({ code: 'L021_MANY_SERVERS', level: 'warn', path: `/model/stations/${i}/servers`, text: `шаг «${st.id}»: ${c} исполнителей (> ${MANY_SERVERS})`, hint: HINT.L021_MANY_SERVERS });
  });

  // П10: отделы — описание, не физика: только предупреждения (прогон не запирают)
  for (const d of departmentProblems(net)) out.push({ code: 'L026_DEPARTMENT', level: 'warn', path: d.path, text: d.text, hint: HINT.L026_DEPARTMENT });
  // Б-175: доход и требования роли — описание, не физика: только предупреждения; L041/L042 — по прогону (explain/report)
  for (const d of incomeProblems(net)) out.push({ code: 'L040_INCOME', level: 'warn', path: d.path, text: d.text, hint: HINT.L040_INCOME });

  // Б-189 / Б-171: буфер 0 в круге и ребро пул → пул без буфера — по структуре, без прогона; подсказка, не отказ
  for (const b of bufferProblems(net)) out.push({ code: b.code, level: 'warn', path: b.path, text: b.text, hint: HINT[b.code] });

  // Б-24: рычаг, который `ops variant` / `ops optimize` отклонили бы (или молча не применили), — ошибка до прогона
  const levers = (p.model['levers'] ?? []) as Lever[];
  const seenLever = new Set<string>();
  levers.forEach((lv, i) => {
    if (seenLever.has(lv.id)) out.push({ code: 'L022_LEVER_BROKEN', level: 'error', path: `/model/levers/${i}/id`, text: `рычаг «${lv.id}» повторяется`, hint: HINT.L022_LEVER_BROKEN });
    seenLever.add(lv.id);
    for (const b of leverProblems(net, lv)) {
      out.push({ code: 'L022_LEVER_BROKEN', level: 'error', path: `/model/levers/${i}/ops/${b.op}`, text: `рычаг «${lv.id}», правка ${b.op + 1}: ${b.text}`, hint: HINT.L022_LEVER_BROKEN });
    }
    // Б2 (сквозная 24.11): [[9, 18]] без daily — только понедельник; подсказка, не отказ (смысл недели законен)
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
  // ревью 71fcdcb: сырьё 0.x не смеет перекрывать смысл (пакет «условно», а legacy0x говорит «замер · решено»)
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
