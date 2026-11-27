/**
 * U2-П3 — «поставить агента на шаг X»: вариант модели, где шаг X делает ИИ-агент (бот, автоматизация), а люди шага
 * берут только то, что агент им передал. Сборка — чистая (без прогона, без LLM); считает потом `ops compare`.
 *
 * Как строится вариант (база не меняется):
 *   • шаг X становится шагом агента (`station.agent`, режим replace — развёртка П3а): время людей шага ÷ `speed`;
 *     СВОЯ форма времени агента — `cv` (и `shape`), без них — как у людей шага; параллельность агента — `parallel`
 *     (сколько заявок ведёт одновременно; без неё — столько, сколько было людей на шаге); агент работает без смен
 *     (смены, доработка очереди, темп по часам, люди пула и правило раздачи с шага снимаются — это люди, не агент);
 *     слот агента в ФОТ — `slotRate` (подписка) или 0;
 *   • эскалация `escalateShare` (доля проходов) → новый шаг людей «X — люди» (копия прежнего шага: те же люди, смены,
 *     ставки, выходы), время человека на эскалированной заявке = прежнее время шага + `handoff` (передача: прочитать,
 *     что сделал агент, войти в заявку). Своих людей на нём — `people` (по умолчанию все прежние);
 *   • переделка `reworkShare` — ошибка агента, пойманная проверкой → агент делает заново (петля на шаг, П3а);
 *   • цена `costPerCall` — за проход (с переделками) — в прибыль (`agentCost`, существующая модель денег).
 * Люди пула, у которых шаг X был единственной работой и эскалаций нет, уходят из модели — их ФОТ снят; это названо.
 *
 * Числа агента — ДОПУЩЕНИЯ, пока не сказано обратное (`measured`): в вариант они едут с меткой «условно» (и вилкой,
 * если задана) — отчёт, готовность и список допущений варианта их видят.
 * Отказ — словами (шаг не найден, уже агент, согласование/планёрка, физический ресурс, неверные доли).
 */
import { validateSandbox, type DistShape, type SandboxNet, type SandboxResource, type SandboxStation } from './sandbox.js';
import { quantilePointsMoments } from '@ops/core'; // U3-П13 (Б-745)
import { isPoolAgent } from './agent.js';
import type { ParamMark } from './param-marks.js';
import type { MaterialVerdict } from './scenarios.js';

/** числа агента, у которых бывает метка и вилка */
export type AgentNumKey = 'speed' | 'cv' | 'parallel' | 'escalateShare' | 'handoff' | 'reworkShare' | 'costPerCall' | 'escalatedHarder'; // U3-П13: escalatedHarder
export const AGENT_NUM_KEYS: readonly AgentNumKey[] = ['speed', 'cv', 'parallel', 'escalateShare', 'handoff', 'reworkShare', 'costPerCall', 'escalatedHarder'];
export const AGENT_NUM_LABEL: Record<AgentNumKey, string> = {
  speed: 'скорость агента (во сколько раз быстрее людей шага)',
  cv: 'разброс времени агента (cv)',
  parallel: 'параллельность агента (заявок одновременно)',
  escalateShare: 'доля проходов, переданных людям (эскалация)',
  handoff: 'время человека на передачу эскалированной заявки',
  reworkShare: 'доля проходов с ошибкой агента → переделка',
  costPerCall: 'цена одного вызова агента',
  escalatedHarder: 'во сколько раз переданная агентом заявка дольше средней у людей', // U3-П13 (Б-742)
};

export interface AgentStepSpec {
  step: string;
  /** во сколько раз агент быстрее людей шага, > 0 */
  speed: number;
  /** разброс времени агента (cv ≥ 0); нет — как у шага */
  cv?: number;
  shape?: DistShape;
  /** заявок одновременно, целое ≥ 1; нет — сколько было людей на шаге */
  parallel?: number;
  /** доля проходов → людям, [0; 1) */
  escalateShare?: number;
  /** доп. время человека на эскалированную заявку (ед. модели), ≥ 0 */
  handoff?: number;
  /** доля проходов с пойманной ошибкой → переделка агентом, [0; 1) */
  reworkShare?: number;
  costPerCall?: number;
  /** ставка слота агента за ед. времени (подписка); нет — 0 */
  slotRate?: number;
  /** людей на шаге эскалаций (только шаг со своими людьми), целое ≥ 1 */
  people?: number;
  /**
   * U3-П13 (Б-742): переданная агентом заявка сложнее средней — время человека на ней = k × время шага (+ передача).
   * Нет — как средняя (k = 1, прежнее поведение бит-в-бит). k > 0 (k < 1 — агент отдаёт людям простые).
   */
  escalatedHarder?: number;
  /**
   * U3-П13 (Б-743): часы работы агента. Нет — без смен (круглосуточно, прежнее). `[с, до)` — по суткам (период 24 ед.
   * модели); `'step'` — в те же часы, что люди шага (по сменам шага: где людей > 0 — агент с параллельностью, иначе 0).
   */
  agentHours?: [number, number] | 'step';
  /**
   * U3-П13 (Б-740): СМЕШАННАЯ раздача — агент встаёт РЯДОМ с людьми шага пула (исполнитель пула со своей скоростью и
   * своим разбросом), а не вместо них. Нет — замена шага агентом (прежнее).
   */
  mixed?: boolean;
  /** какие числа агента ИЗМЕРЕНЫ (пилот) — остальные «допущение» */
  measured?: AgentNumKey[];
  /** вилки чисел агента [мин, макс] — для «держится ли вердикт» */
  ranges?: Partial<Record<AgentNumKey, [number, number]>>;
}

export interface AgentNumber { key: AgentNumKey; label: string; value: number; status: 'measured' | 'assumed'; range?: [number, number]; given: boolean }

export interface AgentStepVariant {
  variant: SandboxNet;
  /** id шага людей для эскалаций (нет эскалации — null) */
  peopleStep: string | null;
  /** люди пула, ушедшие из модели (их работой был только шаг X) */
  removedPeople: string[];
  /** сколько людей было на шаге (свои — servers, пул — людей с навыком) */
  humansBefore: number;
  numbers: AgentNumber[];
  /** допущения устройства варианта — словами */
  assumptions: string[];
  /** на одну заявку, дошедшую до шага, — по формуле из долей (не прогон) */
  perRequest: AgentPerRequest;
}

export interface AgentPerRequest {
  /** проходов агента на заявку: 1 / (1 − q) */
  passes: number;
  /** доля заявок, которые агент решает сам: (1 − q − p) / (1 − q) */
  selfShare: number;
  /** доля заявок, переданных людям: p / (1 − q) */
  escalatedShare: number;
  /** время агента на заявку: проходы × время людей ÷ скорость */
  agentTime: number;
  /** время людей на заявку: было — время шага; стало — доля переданных × (время шага + передача) */
  humanTimeBefore: number;
  humanTimeAfter: number;
  /** цена вызовов на заявку: c × проходов; нет цены — null */
  callCost: number | null;
  text: string;
}

const isInt = (x: number): boolean => Number.isInteger(x) && x >= 1;

/** сколько людей на шаге: свои — максимум по сменам (или servers), пул — люди (не агенты) с навыком */
export function humansOnStep(net: SandboxNet, st: SandboxStation): number {
  if (st.staffedBy === 'pool') return (net.resources ?? []).filter((r) => !isPoolAgent(r) && r.skills[st.id] !== undefined).length;
  const steps = st.staffing?.steps ?? [];
  return steps.length > 0 ? Math.max(st.servers, ...steps.map((s) => s.servers)) : st.servers;
}

/** Проверки спецификации словами (пусто — годна). */
export function agentStepProblems(net: SandboxNet, s: AgentStepSpec): string[] {
  const out: string[] = [];
  const st = net.stations.find((x) => x.id === s.step);
  if (st === undefined) return [`шаг «${s.step}» не найден`];
  if (st.agent !== undefined) out.push(`на шаге «${s.step}» агент уже стоит — сравните файлы ops compare`);
  if (st.approval !== undefined || st.meeting !== undefined) out.push(`у шага «${s.step}» согласование или планёрка — агент вместе с ними не поддержан; вынесите согласование на следующий шаг`);
  if ((st.needs ?? []).length > 0) out.push(`шагу «${s.step}» нужен физический ресурс (${st.needs!.join(', ')}) — агент его не заменит; ставьте агента на шаг без кабинета/станка`);
  if (st.staffedBy === 'pool' && (net.resources ?? []).some((r) => isPoolAgent(r) && r.skills[s.step] !== undefined)) out.push(`на шаге «${s.step}» уже работает агент пула — направления сравнивает ops directions`);
  if (!(Number.isFinite(s.speed) && s.speed > 0)) out.push('скорость агента — число > 0');
  if (s.cv !== undefined && !(Number.isFinite(s.cv) && s.cv >= 0)) out.push('разброс агента (cv) — число ≥ 0');
  if (s.parallel !== undefined && !isInt(s.parallel)) out.push('параллельность агента — целое ≥ 1');
  const p = s.escalateShare ?? 0;
  const q = s.reworkShare ?? 0;
  if (!(Number.isFinite(p) && p >= 0 && p < 1)) out.push('доля эскалации — от 0 до 1 (не включая 1)');
  if (!(Number.isFinite(q) && q >= 0 && q < 1)) out.push('доля переделки — от 0 до 1 (не включая 1)');
  if (p + q >= 1) out.push('эскалация + переделка ≥ 100% — агент не решает ни одной заявки');
  if (s.handoff !== undefined && !(Number.isFinite(s.handoff) && s.handoff >= 0)) out.push('время передачи — число ≥ 0');
  if (s.handoff !== undefined && s.handoff > 0 && !(p > 0)) out.push('время передачи без эскалации — передавать нечего (задайте долю эскалации)');
  if (s.costPerCall !== undefined && !(Number.isFinite(s.costPerCall) && s.costPerCall >= 0)) out.push('цена вызова — число ≥ 0');
  if (s.slotRate !== undefined && !(Number.isFinite(s.slotRate) && s.slotRate >= 0)) out.push('ставка слота агента — число ≥ 0');
  if (s.people !== undefined) {
    if (!isInt(s.people)) out.push('людей на эскалациях — целое ≥ 1');
    else if (st.staffedBy === 'pool') out.push('людей на эскалациях задают только у шага со своими людьми; у шага пула эскалации берут те же люди пула');
    else if (!(p > 0)) out.push('людей на эскалациях без эскалации — им нечего делать');
  }
  // U3-П13 (Б-742, Б-743)
  if (s.escalatedHarder !== undefined) {
    if (!(Number.isFinite(s.escalatedHarder) && s.escalatedHarder > 0)) out.push('сложность переданных агентом (×) — число > 0');
    else if (!(p > 0)) out.push('сложность переданных без эскалации — передавать нечего (задайте долю эскалации)');
  }
  if (s.agentHours === 'step') {
    if (st.staffedBy === 'pool') out.push('часы агента «как у людей шага» у шага пула не определить (смены у каждого человека свои) — задайте часы числами: --agent-hours 9..18');
    else if (st.staffing === undefined || st.staffing.steps.length === 0) out.push(`у шага «${s.step}» нет смен — «как у людей шага» значит круглосуточно; уберите --agent-hours или задайте часы числами`);
  } else if (s.agentHours !== undefined) {
    const [a, b] = s.agentHours;
    if (!(Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b <= 24 && a < b)) out.push('часы агента — с..до в пределах суток, 0 ≤ с < до ≤ 24');
  }
  if (s.shape === 'quantiles') out.push('форма агента «по квантилям» не задаётся — точки журнала людей к агенту не относятся; lognormal | gamma | weibull');
  for (const [k, r] of Object.entries(s.ranges ?? {}) as Array<[AgentNumKey, [number, number]]>) {
    if (!(Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && r[0] <= r[1])) out.push(`вилка «${k}»: мин..макс, мин ≤ макс`);
  }
  return out;
}

/** id без столкновения */
function freeId(net: SandboxNet, want: string): string {
  const used = new Set([...net.stations.map((s) => s.id), ...(net.transits ?? []).map((t) => t.id)]);
  if (!used.has(want)) return want;
  for (let i = 2; ; i++) if (!used.has(`${want}${i}`)) return `${want}${i}`;
}

const fmt = (x: number): string => (+x.toPrecision(4)).toLocaleString('ru-RU');

/**
 * U3-П13 (Б-742, Б-745): время человека на переданной агентом заявке = k × t + h (t — время шага).
 * Параметрическая форма: среднее k·m + h, cv прежний (прежнее поведение при k = 1). Форма по квантилям: точки задают
 * ФОРМУ, а `serviceMean` — масштаб (время = x · m ÷ среднее точек) — поэтому «m + h» растягивал бы весь хвост.
 * Сдвиг на константу: точки x' = x + (h ÷ k) · M ÷ m (M — среднее точек), среднее m' = k·m + h ⇒ время = k·t + h
 * точно; cv шага — по новым точкам (его читают формулы). k = 1, h = 0 — шаг как был.
 */
export function escalatedTime(st: SandboxStation, k: number, h: number): Pick<SandboxStation, 'serviceMean'> & Partial<Pick<SandboxStation, 'serviceQuantiles' | 'serviceCv'>> {
  const m = st.serviceMean;
  const mean = m * k + h;
  if (st.shape !== 'quantiles' || st.serviceQuantiles === undefined || !(h > 0) || !(m > 0)) return { serviceMean: mean };
  const M = quantilePointsMoments(st.serviceQuantiles).mean;
  const d = (h / k) * M / m;
  const pts = st.serviceQuantiles.map(([q, x]) => [q, x + d] as [number, number]);
  return { serviceMean: mean, serviceQuantiles: pts, serviceCv: +quantilePointsMoments(pts).cv.toPrecision(6) };
}

/** U3-П13 (Б-743): смены станции агента по часам работы; undefined — без смен (круглосуточно). */
export function agentHoursStaffing(hours: AgentStepSpec['agentHours'], stepStaffing: SandboxStation['staffing'], parallel: number): { staffing: NonNullable<SandboxStation['staffing']>; text: string } | undefined {
  if (hours === undefined) return undefined;
  if (hours === 'step') {
    const st = stepStaffing!;
    return {
      staffing: { ...(st.period !== undefined ? { period: st.period } : {}), steps: st.steps.map((x) => ({ until: x.until, servers: x.servers > 0 ? parallel : 0 })) },
      text: `агент работает в часы людей шага (по сменам шага: где людей > 0 — ${parallel} параллельно; перерывы людей к агенту не применены)`,
    };
  }
  const [a, b] = hours;
  const steps = [...(a > 0 ? [{ until: a, servers: 0 }] : []), { until: b, servers: parallel }, ...(b < 24 ? [{ until: 24, servers: 0 }] : [])];
  return { staffing: { period: 24, steps }, text: `агент работает с ${fmt(a)} до ${fmt(b)} по суткам (период 24 ед. модели — модель в часах)` };
}

/** Цифры на заявку по формуле — условие: q + p < 1 (проверено в `agentStepProblems`). */
export function agentPerRequest(stepMean: number, s: AgentStepSpec): AgentPerRequest {
  const q = s.reworkShare ?? 0;
  const p = s.escalateShare ?? 0;
  const passes = 1 / (1 - q);
  const selfShare = (1 - q - p) / (1 - q);
  const escalatedShare = p / (1 - q);
  const agentTime = passes * stepMean / s.speed;
  const humanTimeAfter = escalatedShare * (stepMean * (s.escalatedHarder ?? 1) + (s.handoff ?? 0)); // U3-П13 (Б-742)
  const callCost = s.costPerCall === undefined ? null : s.costPerCall * passes;
  const text = `на одну заявку шага (по формуле из долей, не прогон): агент решает сам ${fmt(selfShare * 100)} %, людям уходит ${fmt(escalatedShare * 100)} %; `
    + `проходов агента ${fmt(passes)}; время людей ${fmt(stepMean)} → ${fmt(humanTimeAfter)} ед.`
    + `${callCost === null ? '' : `; вызовы агента ${fmt(callCost)} за заявку`}`;
  return { passes, selfShare, escalatedShare, agentTime, humanTimeBefore: stepMean, humanTimeAfter, callCost, text };
}

/** Вариант «агент на шаг X»; отказ — строка (все проблемы через «; »). */
export function agentStepVariant(net: SandboxNet, s: AgentStepSpec): AgentStepVariant | string {
  const problems = agentStepProblems(net, s);
  if (problems.length > 0) return problems.join('; ');
  if (s.mixed === true) return agentMixedVariant(net, s); // U3-П13 (Б-740)
  const st = net.stations.find((x) => x.id === s.step)!;
  const p = s.escalateShare ?? 0;
  const q = s.reworkShare ?? 0;
  const humansBefore = humansOnStep(net, st);
  const parallel = s.parallel ?? Math.max(1, humansBefore);
  const peopleStep = p > 0 ? freeId(net, `${st.id}_people`) : null;
  const label = st.label?.trim() || st.id;
  const assumptions: string[] = [];

  // шаг агента: снимаем то, что принадлежит людям (смены, пул, раздача, темп усталости, ставка людей)
  const {
    staffing, finishQueue: _fq, staffedBy, dispatch: _d, servicePace, rate: _rate, queueUntilShift: _qs,
    shape: stShape, serviceQuantiles, serviceCv, subtasks: _sub, agentFit: _fit, ...keep
  } = st;
  const shape: DistShape | undefined = s.shape ?? (s.cv !== undefined && stShape === 'quantiles' ? undefined : stShape);
  const agentSt: SandboxStation = {
    ...keep,
    label: `${label} (агент)`,
    serviceCv: s.cv ?? serviceCv,
    ...(shape !== undefined ? { shape } : {}),
    ...(shape === 'quantiles' && serviceQuantiles !== undefined ? { serviceQuantiles: serviceQuantiles.map(([a, b]) => [a, b] as [number, number]) } : {}),
    servers: parallel,
    ...(s.slotRate !== undefined ? { rate: s.slotRate } : {}),
    agent: {
      mode: 'replace',
      speed: s.speed,
      ...(q > 0 ? { reworkShare: q } : {}),
      ...(p > 0 ? { escalateShare: p, escalateTo: peopleStep! } : {}),
      ...(s.costPerCall !== undefined ? { costPerCall: s.costPerCall } : {}),
    },
    out: st.out.map((e) => structuredClone(e)),
  };
  // U3-П13 (Б-743): агент в рабочие часы — смены у станции агента (servers = параллельность в часы работы)
  const hours = agentHoursStaffing(s.agentHours, staffing, parallel);
  if (hours !== undefined) {
    agentSt.staffing = hours.staffing;
    assumptions.push(`${hours.text}; пришедшие вне часов ждут начала работы агента`);
  } else if (staffing !== undefined && staffing.steps.length > 0) assumptions.push(`агент работает без смен (круглосуточно); смены шага «${label}» остались у людей`);
  else assumptions.push('агент работает без смен (круглосуточно)');
  if (servicePace !== undefined) assumptions.push(`темп по часам суток шага «${label}» (усталость людей) к агенту не применён`);
  if (s.cv === undefined) assumptions.push(`форма времени агента — как у людей шага (cv ${fmt(serviceCv)}); своя — --cv`);
  if (s.parallel === undefined) assumptions.push(`параллельность агента = людей на шаге (${parallel}); у реального агента это лимит провайдера/лицензии — --parallel`);
  if (s.slotRate === undefined) assumptions.push('подписки/фикс. платы за агента нет (ставка слота 0); есть — --slot-rate');
  if (s.costPerCall === undefined) assumptions.push('цена вызова агента не задана — в деньгах агент бесплатный (--cost)');
  if (!(q > 0)) assumptions.push('агент не ошибается (доля переделки 0) — это тоже допущение');
  assumptions.push('все ошибки агента ловит проверка (переделка); непойманные ошибки, уходящие дальше, не моделируются (Б-93)');

  const stations: SandboxStation[] = [];
  for (const x of net.stations) {
    if (x.id !== st.id) { stations.push(x); continue; }
    stations.push(agentSt);
    if (peopleStep !== null) {
      const people: SandboxStation = {
        ...structuredClone(st),
        id: peopleStep,
        label: `${label} — люди (эскалации агента)`,
        ...escalatedTime(st, s.escalatedHarder ?? 1, s.handoff ?? 0), // U3-П13 (Б-742, Б-745)
        ...(s.people !== undefined ? { servers: s.people } : {}),
      };
      // U3-П13 (Б-743): людей на эскалациях у шага со сменами — не больше n в каждой смене (смены прежние)
      if (s.people !== undefined && people.staffing !== undefined && people.staffing.steps.length > 0) {
        people.staffing = { ...people.staffing, steps: people.staffing.steps.map((x) => ({ ...x, servers: Math.min(x.servers, s.people!) })) };
        assumptions.push(`на эскалациях — не больше ${s.people} человек одновременно в каждой смене (часы смен прежние)`);
      }
      delete people.subtasks;
      delete people.agentFit;
      stations.push(people);
      const k = s.escalatedHarder ?? 1;
      const h = s.handoff ?? 0;
      const kWord = k !== 1 ? `${fmt(k)} × среднее время шага (${fmt(st.serviceMean)} ед.): переданные агентом ${k > 1 ? 'сложнее' : 'проще'} средней` : `как средняя заявка шага (${fmt(st.serviceMean)} ед.)`;
      assumptions.push(`эскалированная заявка у людей — ${kWord}${h > 0 ? ` + передача ${fmt(h)} ед.` : ', передача без потери времени (--handoff)'}`
        + `${k === 1 ? '; если переданные сложнее — --harder k' : ''}`
        + `${st.shape === 'quantiles' && (h > 0 || k !== 1) ? '; форма по квантилям: передача — сдвиг на константу (хвост не растягивается), сложность — масштаб' : ''}`);
    }
  }

  // люди пула: навык X уходит к шагу эскалаций (или снимается); без навыков — из модели
  let resources: SandboxResource[] | undefined = net.resources;
  const removedPeople: string[] = [];
  if (staffedBy === 'pool' && net.resources !== undefined) {
    resources = [];
    for (const r of net.resources) {
      const sp = r.skills[st.id];
      if (isPoolAgent(r) || sp === undefined) { resources.push(r); continue; }
      const { [st.id]: _x, ...other } = r.skills;
      const skills = peopleStep !== null ? { ...other, [peopleStep]: sp } : other;
      if (Object.keys(skills).length === 0) { removedPeople.push(r.id); continue; }
      resources.push({ ...r, skills });
    }
    if (removedPeople.length > 0) assumptions.push(`из модели уходят люди, чьей работой был только этот шаг: ${removedPeople.join(', ')} — их ФОТ снят (если остаются в штате — прибыль варианта завышена)`);
  } else if (peopleStep === null) {
    assumptions.push(`людей шага «${label}» (${humansBefore}) в варианте нет — их ФОТ снят (если остаются в штате — прибыль варианта завышена)`);
  } else if (s.people !== undefined && s.people < humansBefore) {
    assumptions.push(`на эскалациях остаётся ${s.people} из ${humansBefore} человек; ФОТ остальных снят`);
  } else {
    assumptions.push(`на эскалациях остаются все ${humansBefore} человек шага — ФОТ людей прежний (сократить — --people)`);
  }
  // раздача других шагов и согласования ссылаются на ушедших — так нельзя
  for (const x of stations) {
    const d = x.dispatch;
    if (d === undefined || removedPeople.length === 0) continue;
    const ids = d.mode === 'priority' ? d.order : d.mode === 'owner' ? Object.keys(d.shares) : d.mode === 'weighted' ? [...Object.keys(d.weights), ...(d.order ?? [])] : [];
    if (ids.some((id) => removedPeople.includes(id))) return `правило раздачи шага «${x.id}» называет людей, уходящих из модели (${removedPeople.join(', ')})`;
  }

  // метки: числа агента — «условно» (или «замер» по --measured), с вилкой; метки людей шага X едут и к шагу эскалаций
  const params: Record<string, ParamMark> = { ...(net.params ?? {}) };
  if (peopleStep !== null) {
    // U3-П13 (ревью, к Б-741/742/745): число шага людей сдвинуто (k·m + h; cv точек после сдвига) — вилка базы не про него:
    // метка едет без lo/hi (иначе край вилки выбросил бы --harder/--handoff)
    const kH = s.escalatedHarder ?? 1; const hH = s.handoff ?? 0;
    const moved = (tail: string): boolean => (tail === '.serviceMean' && (kH !== 1 || hH > 0)) || (tail === '.serviceCv' && st.shape === 'quantiles' && hH > 0);
    for (const [k, m] of Object.entries(net.params ?? {})) {
      if (!k.startsWith(`${st.id}.`) || k.startsWith(`${st.id}.agent.`)) continue;
      const tail = k.slice(st.id.length);
      const c = structuredClone(m);
      if (moved(tail)) { delete c.lo; delete c.hi; }
      params[`${peopleStep}${tail}`] = c;
    }
  }
  const measured = new Set(s.measured ?? []);
  const value: Record<AgentNumKey, number | undefined> = {
    speed: s.speed, cv: s.cv, parallel: s.parallel, escalateShare: p > 0 ? p : s.escalateShare,
    handoff: s.handoff, reworkShare: s.reworkShare, costPerCall: s.costPerCall, escalatedHarder: s.escalatedHarder,
  };
  const pathOf: Record<AgentNumKey, string | null> = {
    speed: `${st.id}.agent.speed`, cv: `${st.id}.serviceCv`, parallel: `${st.id}.servers`,
    escalateShare: p > 0 ? `${st.id}.agent.escalateShare` : null, handoff: null,
    reworkShare: `${st.id}.agent.reworkShare`, costPerCall: s.costPerCall !== undefined ? `${st.id}.agent.costPerCall` : null,
    escalatedHarder: null,
  };
  const numbers: AgentNumber[] = [];
  for (const k of AGENT_NUM_KEYS) {
    const given = value[k] !== undefined;
    const v = value[k] ?? (k === 'reworkShare' || k === 'escalateShare' || k === 'handoff' ? 0 : k === 'parallel' ? parallel : k === 'cv' ? serviceCv : undefined);
    if (v === undefined) continue;
    if (k === 'handoff' && !(p > 0)) continue;
    if (k === 'costPerCall' && !given) continue;
    if (k === 'escalatedHarder' && !given) continue; // U3-П13: нет флага — числа нет (список прежний)
    const status = measured.has(k) ? 'measured' as const : 'assumed' as const;
    const range = s.ranges?.[k];
    numbers.push({ key: k, label: AGENT_NUM_LABEL[k], value: v, status, given, ...(range !== undefined ? { range: [range[0], range[1]] } : {}) });
    const path = pathOf[k];
    if (path !== null) {
      params[path] = {
        tag: status,
        source: status === 'measured' ? 'ops agent-step: замер (указан --measured)' : 'ops agent-step: число агента — допущение, не измерено',
        ...(range !== undefined ? { lo: range[0], hi: range[1] } : {}),
      };
    }
  }

  // ревью u2p3 п.2: вилка — вокруг заданного числа; число вне вилки или вилка у числа, которого нет, — отказ входа
  for (const [k, r] of Object.entries(s.ranges ?? {}) as Array<[AgentNumKey, [number, number]]>) {
    const n = numbers.find((x) => x.key === k);
    if (n === undefined) return `вилка «${k}» у числа, которого в варианте нет (${k === 'handoff' ? 'передача без эскалации' : k === 'escalatedHarder' ? 'сложность переданных не задана --harder' : 'цена вызова не задана --cost'})`;
    if (n.value < r[0] || n.value > r[1]) return `вилка «${k}» ${r[0]}..${r[1]} не содержит заданного значения ${n.value} — число должно лежать внутри своей вилки`;
  }
  const variant: SandboxNet = { ...net, stations, ...(resources !== undefined ? { resources } : {}), params };
  const errs = validateSandbox(variant).filter((i) => i.severity === 'error');
  if (errs.length > 0) return `вариант не собирается: ${errs.map((i) => `${i.where !== undefined ? `${i.where}: ` : ''}${i.text}`).join('; ')}`;
  return { variant, peopleStep, removedPeople, humansBefore, numbers, assumptions, perRequest: agentPerRequest(st.serviceMean, s) };
}

/**
 * U3-П13 (Б-740): СМЕШАННАЯ раздача — агент и люди на одном шаге пула. Агент — исполнитель пула (`executorType:
 * 'agent'`, `parallel` слотов = столько исполнителей-агентов по одному делу), его скорость — `skills[шаг]`, СВОЯ форма
 * времени — `skillCv[шаг]` (ядро: время по исполнителю, U2-П2 `serviceAt`; форма — шага, cv — агента). Люди шага
 * остаются; кто берёт заявку — правило выбора шага (`dispatch`, по умолчанию «быстрые первыми»). Эскалация — на
 * шаг людей «X — люди» (копия шага: те же люди пула, время k·t + h); переделка — агент делает заново; цена — за проход.
 * Только у шага пула (у шага со своими людьми исполнителей по одному нет — сначала apply-fit --to-pool).
 */
function agentMixedVariant(net: SandboxNet, s: AgentStepSpec): AgentStepVariant | string {
  const st = net.stations.find((x) => x.id === s.step)!;
  if (st.staffedBy !== 'pool') return `смешанная раздача (--mixed) — только у шага из пула людей; у «${s.step}» свои люди (servers ${st.servers}) — сначала переведите шаг на пул (ops apply-fit … --to-pool) или ставьте агента вместо людей (без --mixed)`;
  if (s.shape !== undefined) return 'при --mixed форма времени агента — форма шага, своим у агента задаётся только разброс (--cv); --shape уберите';
  if (s.cv !== undefined && st.shape === 'quantiles') return 'при --mixed у шага с формой по квантилям свой разброс агента не задать (разброс задают точки шага) — уберите --cv';
  if (s.cv !== undefined && (net.source.classes ?? []).some((c) => c.serviceMean !== undefined || c.serviceCv !== undefined)) return 'при --mixed свой разброс агента вместе со своим временем типов заявок не поддержан — уберите --cv';
  const p = s.escalateShare ?? 0;
  const q = s.reworkShare ?? 0;
  const humansBefore = humansOnStep(net, st);
  const parallel = s.parallel ?? 1;
  const peopleStep = p > 0 ? freeId(net, `${st.id}_people`) : null;
  const label = st.label?.trim() || st.id;
  const assumptions: string[] = [];
  const used = new Set([...(net.resources ?? []).map((r) => r.id), ...net.stations.map((x) => x.id)]);
  const agentIds: string[] = [];
  for (let i = 1; agentIds.length < parallel; i++) { const id = `AG_${st.id}_${i}`; if (!used.has(id)) agentIds.push(id); }
  const hours = s.agentHours !== undefined && s.agentHours !== 'step' ? agentHoursStaffing(s.agentHours, undefined, 1) : undefined;
  const agents: SandboxResource[] = agentIds.map((id) => ({
    id, label: `агент на «${label}»`, executorType: 'agent' as const,
    skills: { [st.id]: s.speed },
    ...(s.cv !== undefined ? { skillCv: { [st.id]: s.cv } } : {}),
    ...(hours !== undefined ? { staffing: hours.staffing } : {}),
    ...(s.slotRate !== undefined ? { rate: s.slotRate } : {}),
    ...(q > 0 || p > 0 || s.costPerCall !== undefined
      ? { agent: { ...(q > 0 ? { reworkShare: q } : {}), ...(p > 0 ? { escalateShare: p, escalateTo: peopleStep! } : {}), ...(s.costPerCall !== undefined ? { costPerCall: s.costPerCall } : {}) } }
      : {}),
  }));
  const stations: SandboxStation[] = [];
  for (const x of net.stations) {
    stations.push(x);
    if (x.id !== st.id || peopleStep === null) continue;
    const ppl: SandboxStation = { ...structuredClone(st), id: peopleStep, label: `${label} — люди (эскалации агента)`, ...escalatedTime(st, s.escalatedHarder ?? 1, s.handoff ?? 0) };
    delete ppl.subtasks;
    delete ppl.agentFit;
    stations.push(ppl);
    const k = s.escalatedHarder ?? 1;
    assumptions.push(`эскалированная заявка у людей — ${k !== 1 ? `${fmt(k)} × среднее время шага` : 'как средняя заявка шага'} (${fmt(st.serviceMean)} ед.)${(s.handoff ?? 0) > 0 ? ` + передача ${fmt(s.handoff!)} ед.` : ', передача без потери времени (--handoff)'}`);
  }
  const resources = [
    ...(net.resources ?? []).map((r) => (peopleStep !== null && !isPoolAgent(r) && r.skills[st.id] !== undefined
      ? { ...r, skills: { ...r.skills, [peopleStep]: r.skills[st.id]! }, ...(r.skillCv?.[st.id] !== undefined ? { skillCv: { ...r.skillCv, [peopleStep]: r.skillCv[st.id]! } } : {}) }
      : r)),
    ...agents,
  ];
  assumptions.push(`агент и люди на одном шаге: ${parallel} слот(а) агента рядом с ${humansBefore} чел.; кто берёт заявку — правило выбора шага (${st.dispatch === undefined || st.dispatch.mode === 'any' ? 'быстрые первыми — агент, если быстрее, берёт первым' : st.dispatch.mode}); доля заявок агента — по прогону, не по формуле`);
  assumptions.push(s.cv !== undefined ? `своя форма времени агента: форма шага, cv ${fmt(s.cv)}` : `разброс времени агента — как у шага (cv ${fmt(st.serviceCv)}); свой — --cv`);
  if (hours !== undefined) assumptions.push(hours.text.replace(` (период 24 ед. модели — модель в часах)`, '') + ' (смена слота агента, период 24 ед. модели)');
  else assumptions.push('агент работает без смен (круглосуточно)');
  if (s.slotRate === undefined) assumptions.push('подписки/фикс. платы за агента нет (ставка слота 0); есть — --slot-rate');
  if (s.costPerCall === undefined) assumptions.push('цена вызова агента не задана — в деньгах агент бесплатный (--cost)');
  if (!(q > 0)) assumptions.push('агент не ошибается (доля переделки 0) — это тоже допущение');
  assumptions.push(`люди шага остаются (${humansBefore} чел.) — ФОТ людей прежний`);

  const params: Record<string, ParamMark> = { ...(net.params ?? {}) };
  const measured = new Set(s.measured ?? []);
  const a0 = agentIds[0]!;
  const value: Record<AgentNumKey, number | undefined> = {
    speed: s.speed, cv: s.cv, parallel: s.parallel, escalateShare: p > 0 ? p : s.escalateShare,
    handoff: s.handoff, reworkShare: s.reworkShare, costPerCall: s.costPerCall, escalatedHarder: s.escalatedHarder,
  };
  const pathOf: Record<AgentNumKey, string | null> = {
    speed: `person.${a0}.skill.${st.id}`, cv: null, parallel: null,
    escalateShare: p > 0 ? `person.${a0}.agent.escalateShare` : null, handoff: null,
    reworkShare: q > 0 ? `person.${a0}.agent.reworkShare` : null, costPerCall: s.costPerCall !== undefined ? `person.${a0}.agent.costPerCall` : null,
    escalatedHarder: null,
  };
  const numbers: AgentNumber[] = [];
  for (const k of AGENT_NUM_KEYS) {
    const given = value[k] !== undefined;
    const v = value[k] ?? (k === 'reworkShare' || k === 'escalateShare' || k === 'handoff' ? 0 : k === 'parallel' ? parallel : k === 'cv' ? st.serviceCv : undefined);
    if (v === undefined) continue;
    if (k === 'handoff' && !(p > 0)) continue;
    if ((k === 'costPerCall' || k === 'escalatedHarder') && !given) continue;
    const status = measured.has(k) ? 'measured' as const : 'assumed' as const;
    const range = s.ranges?.[k];
    numbers.push({ key: k, label: AGENT_NUM_LABEL[k], value: v, status, given, ...(range !== undefined ? { range: [range[0], range[1]] } : {}) });
    const path = pathOf[k];
    if (path !== null && parallel === 1) {
      params[path] = { tag: status, source: status === 'measured' ? 'ops agent-step: замер (указан --measured)' : 'ops agent-step: число агента — допущение, не измерено', ...(range !== undefined ? { lo: range[0], hi: range[1] } : {}) };
    }
  }
  for (const [k, r] of Object.entries(s.ranges ?? {}) as Array<[AgentNumKey, [number, number]]>) {
    const n = numbers.find((x) => x.key === k);
    if (n === undefined) return `вилка «${k}» у числа, которого в варианте нет`;
    if (n.value < r[0] || n.value > r[1]) return `вилка «${k}» ${r[0]}..${r[1]} не содержит заданного значения ${n.value} — число должно лежать внутри своей вилки`;
  }
  const variant: SandboxNet = { ...net, stations, resources, params };
  const errs = validateSandbox(variant).filter((i) => i.severity === 'error');
  if (errs.length > 0) return `вариант не собирается: ${errs.map((i) => `${i.where !== undefined ? `${i.where}: ` : ''}${i.text}`).join('; ')}`;
  const pr = agentPerRequest(st.serviceMean, s);
  const perRequest = { ...pr, text: `${pr.text} — у агента, на ЕГО заявках; сколько заявок возьмёт агент, а сколько люди, — по прогону (смешанная раздача)` };
  return { variant, peopleStep, removedPeople: [], humansBefore, numbers, assumptions, perRequest };
}

/** Вариант с одним числом агента, сдвинутым на край вилки (остальное — как в спецификации). */
export function withAgentNumber(s: AgentStepSpec, key: AgentNumKey, v: number): AgentStepSpec {
  return { ...s, [key]: key === 'parallel' ? Math.max(1, Math.round(v)) : v };
}

/** вердикт строки сравнения с порогом существенности (`materialVerdict`) */
export type VerdictWord = MaterialVerdict;

/**
 * Честный вердикт «ставить ли агента»: время (метрика compare) и деньги (прибыль; null — денег в модели нет), плюс
 * пометка о допущениях. Числа сюда приходят из сравнения; функция только складывает слова.
 *
 * Ревью u2p3 п.1: «разницы нет» бывает двух видов, и это РАЗНЫЕ выводы:
 *   • `indistinguishable` — интервал разности накрывает 0: разница НЕ ВИДНА при этой точности — не доказано ни
 *     «лучше», ни «хуже» (подсказка: больше --horizon / --R);
 *   • `immaterial` — разница различима (значимо), но меньше порога существенности: эффект доказанно мал.
 * «Агент здесь не нужен» — только когда ВСЕ сравнённые метрики `immaterial` (доказанно малый эффект при значимом
 * сравнении). Узкое место в другом шаге этим не доказывается — функция видит только сравнение, поэтому его не называет.
 * `not-run` (сценарий не посчитан) — отдельный текст: вывода нет вовсе.
 */
export function agentStepVerdict(time: { verdict: VerdictWord; metric: string }, money: { verdict: VerdictWord } | null, assumed: readonly string[], noMoneyWhy?: string): string {
  // U3-П13 (Б-744): своя причина «без денег» (ставок людей нет); без неё — прежнее «в модели нет цен»
  const NOMONEY = noMoneyWhy ?? 'по деньгам не сравнивалось (в модели нет цен)';
  const t = time.verdict;
  // подпись метрики — в кавычках: «по «p95 времени прохода»» читается при любом падеже подписи
  const metric = `«${time.metric}»`;
  const m = money?.verdict;
  const good = (v: VerdictWord | undefined): boolean => v === 'better';
  const bad = (v: VerdictWord | undefined): boolean => v === 'worse';
  const MORE = 'увеличьте --horizon или --R';
  /** «по прибыли …» / «по «P95» …» для метрики без лучше/хуже (not-run сюда не доходит — выше «вывода нет») */
  const flat = (v: VerdictWord | undefined, what: string): string => (v === 'immaterial' ? `по ${what} разница несущественна (меньше порога --min-effect)`
    : `по ${what} разница не видна при этой точности (не доказана)`);
  let head0: string | undefined;
  if (t === 'not-run' || m === 'not-run') {
    const which = [t === 'not-run' ? metric : null, m === 'not-run' ? 'прибыли' : null].filter((x) => x !== null).join(' и ');
    head0 = `вывода нет: сравнение по ${which} не посчитано (сценарий отбракован — бюджет событий или прогон не сошёлся; см. warnings) — ${MORE} или упростите модель`;
  }
  let head: string;
  if (head0 !== undefined) head = head0;
  else if (money === null) {
    head = good(t) ? `агент на шаге лучше по ${metric}; ${NOMONEY}`
      : bad(t) ? `агент на шаге хуже по ${metric} — не ставить; ${NOMONEY}`
        : t === 'immaterial' ? `агент здесь не нужен: по ${metric} разница различима, но несущественна (меньше порога --min-effect); ${NOMONEY}`
          : `не доказано ни «лучше», ни «хуже»: по ${metric} разница не видна при этой точности — ${MORE}; ${NOMONEY}`;
  } else if (good(t) && good(m)) head = `ставить: агент лучше и по ${metric}, и по прибыли`;
  else if (bad(t) && bad(m)) head = `не ставить: агент хуже и по ${metric}, и по прибыли`;
  else if (good(t) && bad(m)) head = `размен: агент лучше по ${metric}, но прибыль ниже — решать ценой времени клиента`;
  else if (bad(t) && good(m)) head = `размен: прибыль выше, но по ${metric} хуже — экономия за счёт ожидания клиентов`;
  else if (good(t)) head = `агент лучше по ${metric}; ${flat(m, 'прибыли')}`;
  else if (good(m)) head = `агент выгоднее по прибыли; ${flat(t, metric)}`;
  else if (bad(t)) head = `не ставить: агент хуже по ${metric}; ${flat(m, 'прибыли')}`;
  else if (bad(m)) head = `не ставить: прибыль ниже; ${flat(t, metric)}`;
  else if (t === 'immaterial' && m === 'immaterial') head = `агент здесь не нужен: и по ${metric}, и по прибыли разница различима, но несущественна (меньше порога --min-effect)`;
  else head = `не доказано ни «лучше», ни «хуже»: ${flat(t, metric)}, ${flat(m, 'прибыли')} — ${MORE}`;
  if (assumed.length === 0) return `${head} (числа агента — замер)`;
  return `${head} — УСЛОВНО: числа агента не измерены (${assumed.join(', ')}); проверить пилотом`;
}
