/**
 * CLIENT LAB: a self-contained page where the business owner moves 3–5 knobs ("how many technicians", "until what
 * hour we work", "client flow", "share of appointments", "places at the station") and sees how the outcome changes.
 *
 * The methodology cannot be extracted: the page contains NO model, formulas, parameters, simulator or internal ids.
 * The analyst runs the engine IN ADVANCE over a grid of knob values (`labGrid`, common seed — the difference between
 * cells comes from the knobs, not from noise), and the page holds only a table of ready-made texts per grid cell and
 * ~30 lines of display code. There is NO interpolation between knob values: a queue is nonlinear (near the capacity
 * limit time jumps), and a linear fill between two grid points would invent a number the engine never computed. A
 * knob is a slider over computed values only.
 *
 * Every number comes with 95 % limits over replications (`estText`, as on the owner page); a cell with an overload or
 * with a knob away from "as now" (the knob's assumption) is flagged. All texts pass anonymization and the owner-page
 * leak filter (`roleAnonymizer`, `ownerLeaks`): a line with an id, a name or a methodology term is removed (and named
 * to the analyst in the envelope) rather than printed.
 */
import type { SandboxNet } from './sandbox.js';
import { totalArrivalRate, validateSandbox } from './sandbox.js';
import { applyLever, leverOpProblem, type Lever } from './optimize.js';
import { paramValue, withParam } from './param-marks.js';
import { markablePaths, unreadNumber } from './assumptions.js';
import { sourceOf } from './robustness.js';
import { runScenarioSetAllMetrics, type ScenarioSpec } from './scenarios.js';
import { edgeLoadErrors } from '../contract/lint.js';
import { durationH, estOf, estText, leakContext, num, ownerLeaks, pathOwner, roleAliases, roleAnonymizer, type Leak, type LeakCtx } from './owner-page.js';

/* ── knobs ────────────────────────────────────────────────────────────── */

export const LAB_KINDS = ['people', 'hours', 'flow', 'share', 'servers'] as const;
export type LabKind = typeof LAB_KINDS[number];

/** A knob as specified by the analyst: kind, target (department/person, class, step), levels, label. */
export interface KnobSpec { kind: LabKind; target?: string; values: number[]; label?: string }

/** A knob bound to the model: levels (including "as now"), level labels, index of "as now". */
export interface LabKnob {
  kind: LabKind;
  target?: string;
  label: string;
  values: number[];
  levels: string[];
  now: number;
  /** the assumption behind cells where this knob is not "as now" (above the current value) */
  assumption: string;
  /** the same below the current value (if different: "removed people" is not "added people") */
  assumptionDown?: string;
  /** people of the knob (people/hours) — fixed at binding time from the source model, not recomputed per cell */
  ids?: string[];
}

/** Grid limits: 1–5 knobs, 2–7 levels each, at most `LAB_MAX_CELLS` cells. */
export const LAB_MAX_KNOBS = 5;
export const LAB_MAX_LEVELS = 7;
export const LAB_MAX_CELLS = 500;
/** Default computation budget — client arrivals over all grid runs (the same cap as the owner page: ≈ 3 min). */
export const LAB_BUDGET = 20_000_000;

/** "people:shop=2,3,4|Механики" → spec; an error is returned as text. */
export function parseKnob(s: string): KnobSpec | string {
  const bar = s.indexOf('|');
  const body = bar >= 0 ? s.slice(0, bar) : s;
  const label = bar >= 0 ? s.slice(bar + 1).trim() : undefined;
  const eq = body.indexOf('=');
  if (eq <= 0) return `ручка «${s}»: ожидалось вид[:цель]=значения[|Подпись], например people:shop=2,3,4|Механики`;
  const head = body.slice(0, eq).trim();
  const colon = head.indexOf(':');
  const kind = (colon >= 0 ? head.slice(0, colon) : head).trim();
  const target = colon >= 0 ? head.slice(colon + 1).trim() : undefined;
  if (!(LAB_KINDS as readonly string[]).includes(kind)) return `ручка «${s}»: вид — ${LAB_KINDS.join(' | ')}, получено «${kind}»`;
  const needTarget = kind !== 'flow';
  if (needTarget && (target === undefined || target === '')) return `ручка «${s}»: у вида ${kind} нужна цель (${kind}:<${kind === 'share' ? 'тип обращений' : kind === 'servers' ? 'шаг' : 'отдел или человек'}>=…)`;
  if (!needTarget && target !== undefined) return `ручка «${s}»: у вида flow цели нет (flow=0.8,1,1.2)`;
  const raw = body.slice(eq + 1).split(',').map((x) => x.trim()).filter((x) => x !== '');
  if (raw.length === 0) return `ручка «${s}»: нет значений`;
  const values: number[] = [];
  for (const r of raw) {
    const v = Number(r.replace(/^\+/, ''));
    if (r === '' || !Number.isFinite(v)) return `ручка «${s}»: «${r}» — не число`;
    if ((kind === 'people' || kind === 'servers') && !(Number.isInteger(v) && v >= 1)) return `ручка «${s}»: людей/мест — целое ≥ 1, получено «${r}»`;
    if (kind === 'flow' && !(v > 0 && v <= 10)) return `ручка «${s}»: поток — множитель больше 0 и до 10 (1 — как сейчас), получено «${r}»`;
    if (kind === 'share' && !(v > 0 && v < 1)) return `ручка «${s}»: доля — число между 0 и 1, получено «${r}»`;
    if (kind === 'hours' && !(Math.abs(v) <= 12 && Math.round(v * 4) === v * 4)) return `ручка «${s}»: сдвиг конца дня — часы от −12 до 12, шаг 0,25, получено «${r}»`;
    values.push(v);
  }
  if (label === '') return `ручка «${s}»: пустая подпись после «|»`;
  return { kind: kind as LabKind, ...(target !== undefined ? { target } : {}), values, ...(label !== undefined ? { label } : {}) };
}

const trim = (s: string | undefined): string => (s ?? '').trim();
const skillsKey = (r: { skills?: Record<string, number> }): string => JSON.stringify(Object.keys(r.skills ?? {}).sort());

/**
 * The knob's group of people: the target is a person (people of their department with the same skills) or a
 * department (id or title; people of the department with the most common skill set — shop mechanics without the shop
 * foreman). AI assistants and contractors are not part of the group.
 */
export function peopleGroup(net: SandboxNet, target: string): { ids: string[]; dept: string | null; whole: boolean } | string {
  const people = (net.resources ?? []).filter((p) => p.executorType !== 'agent' && p.agent === undefined && p.external === undefined);
  const deptTitle = (id: string | undefined): string | null => {
    const d = (net.departments ?? []).find((x) => x.id === id);
    return d === undefined || trim(d.title) === '' ? null : trim(d.title);
  };
  const person = people.find((p) => p.id === target);
  if (person !== undefined) {
    const k = skillsKey(person);
    const ids = people.filter((p) => p.department === person.department && skillsKey(p) === k).map((p) => p.id);
    return { ids, dept: deptTitle(person.department), whole: ids.length === people.filter((p) => p.department === person.department).length };
  }
  const d = (net.departments ?? []).find((x) => x.id === target || trim(x.title) === target);
  if (d === undefined) return `«${target}» — ни человека, ни отдела с таким id или названием нет (отделы: ${(net.departments ?? []).map((x) => x.id).join(', ') || '—'})`;
  const inDept = people.filter((p) => p.department === d.id);
  if (inDept.length === 0) return `в отделе «${d.id}» нет своих людей`;
  const count = new Map<string, number>();
  for (const p of inDept) count.set(skillsKey(p), (count.get(skillsKey(p)) ?? 0) + 1);
  const best = [...count].sort((a, b) => b[1] - a[1])[0]![0];
  const ids = inDept.filter((p) => skillsKey(p) === best).map((p) => p.id);
  return { ids, dept: deptTitle(d.id), whole: ids.length === inDept.length };
}

type Steps = Array<{ until: number; servers: number; presence?: number; onCall?: unknown }>;
type Breaks = Array<{ from: number; to: number; servers?: number }>;

/**
 * Shifts the end of the working day of a daily shift by `d` time units: the last "on site" step ends later or earlier
 * (not later than the end of the day); breaks after the new end are removed. If the shift is not daily or vanishes,
 * a reason is returned.
 */
export function shiftDayEnd(staffing: { steps: Steps; period?: number; breaks?: Breaks } | undefined, d: number, day: number): { steps: Steps; period: number; breaks?: Breaks } | string {
  if (staffing === undefined) return 'нет расписания смены (на месте всегда) — конец дня двигать не у чего';
  const period = staffing.period ?? Infinity;
  if (Math.abs(period - day) > 1e-9) return 'расписание не суточное — ручка «конец дня» работает только с ежедневной сменой';
  const steps = staffing.steps.map((s) => ({ ...s }));
  let j = -1;
  for (let i = 0; i < steps.length; i++) if (steps[i]!.servers > 0) j = i;
  if (j < 0) return 'в смене нет часов на месте';
  const start = j > 0 ? steps[j - 1]!.until : 0;
  const end = steps[j]!.until;
  const newEnd = end + d;
  // there is nowhere to shift beyond the end of the day — a level equal to "as now" would be a false cell
  if (newEnd > day + 1e-9) return `смена кончается в ${num(end * 24 / day)} ч — позже конца суток не сдвинуть`;
  if (newEnd <= start + 1e-9) return 'при таком сдвиге смена исчезает';
  const rest = steps.slice(j + 1);
  // removed hours become "not on site", not the next step (which could be an "on call" duty)
  const out: Steps = d >= 0
    ? [...steps.slice(0, j), { ...steps[j]!, until: newEnd }, ...rest.filter((s) => s.until > newEnd + 1e-9)]
    : [...steps.slice(0, j), { ...steps[j]!, until: newEnd }, { until: end, servers: 0 }, ...rest];
  const breaks = staffing.breaks?.filter((b) => b.to <= newEnd + 1e-9);
  return { steps: out, period: day, ...(breaks !== undefined && breaks.length > 0 ? { breaks } : {}) };
}

const classOf = (net: SandboxNet, target: string) => (net.source.classes ?? []).find((x) => x.id === target || trim((x as { label?: string }).label) === target);
const stationOf = (net: SandboxNet, target: string) => net.stations.find((s) => s.id === target || trim(s.label) === target);

/** Binds a knob to the model: "as now" is added to the levels, labels are in the owner's words. An error is returned as text. */
export function bindKnob(net: SandboxNet, k: KnobSpec, unitsPerWeek: number | null): LabKnob | string {
  const name = `${k.kind}${k.target !== undefined ? `:${k.target}` : ''}`;
  const nowMark = (s: string, isNow: boolean): string => (isNow ? `${s} (сейчас)` : s);
  let now: number;
  let label: string;
  let level: (v: number, isNow: boolean) => string;
  let assumption: string;
  let assumptionDown: string | undefined;
  let ids: string[] | undefined;
  switch (k.kind) {
    case 'people': {
      const g = peopleGroup(net, k.target!);
      if (typeof g === 'string') return `ручка ${name}: ${g}`;
      now = g.ids.length;
      ids = g.ids;
      // the group is not the whole department (the others have different skills): the label says "основной специальности" (of the main trade)
      label = `${g.dept !== null ? `«${g.dept}»: с` : 'С'}колько людей${g.whole ? '' : ' основной специальности'}`;
      level = (v, n) => nowMark(num(v), n);
      assumption = 'добавленные люди работают как нынешние — с той же скоростью и в те же часы (допущение, не замер)';
      assumptionDown = 'оставшиеся работают как сейчас — работу ушедших никто сверх смены не доделывает (допущение)';
      break;
    }
    case 'hours': {
      const g = peopleGroup(net, k.target!);
      if (typeof g === 'string') return `ручка ${name}: ${g}`;
      if (unitsPerWeek === null) return `ручка ${name}: в модели не сказано, в чём измеряется время (costs.unitsPerWeek) — часы не перевести`;
      // the extreme levels are checked for every person of the group right away, not "silently clipped" in a cell
      const day = unitsPerWeek / 7;
      for (const id of g.ids) {
        for (const v of [0, Math.min(...k.values), Math.max(...k.values)]) {
          const t = shiftDayEnd(net.resources!.find((x) => x.id === id)!.staffing as never, v * (day / 24), day);
          if (typeof t === 'string') return `ручка ${name}: у «${id}» ${v === 0 ? '' : `при сдвиге ${v > 0 ? '+' : ''}${v} ч `}${t}`;
        }
      }
      ids = g.ids;
      now = 0;
      label = `${g.dept !== null ? `«${g.dept}»: к` : 'К'}онец рабочего дня${g.whole ? '' : ' (основная специальность)'}`;
      level = (v) => (v === 0 ? 'как сейчас' : v > 0 ? `на ${num(v)} ч позже` : `на ${num(-v)} ч раньше`);
      assumption = 'клиенты приходят в те же часы, что сейчас: более длинный день сам по себе новых клиентов не приводит (допущение)';
      break;
    }
    case 'flow':
      now = 1;
      label = 'Поток клиентов';
      level = (v) => (v === 1 ? 'как сейчас' : `${v > 1 ? '+' : '−'}${num(Math.round(Math.abs(v - 1) * 1000) / 10)}%`);
      assumption = 'при другом потоке состав обращений и их распределение по часам — как сейчас (допущение)';
      break;
    case 'share': {
      const cls = net.source.classes ?? [];
      const c = classOf(net, k.target!);
      if (c === undefined) return `ручка ${name}: такого типа обращений нет (типы: ${cls.map((x) => x.id).join(', ') || '—'})`;
      if (cls.length < 2) return `ручка ${name}: тип обращений один — его доля всегда 100 %`;
      if (cls.some((x) => x.profile !== undefined)) return `ручка ${name}: у типов свои профили потока — доля задаётся ими, ручке двигать нечего`;
      // share in the engine is a weight (normalized by the sum): share = weight / Σ
      const total = cls.reduce((a, x) => a + x.share, 0);
      if (!(total > 0)) return `ручка ${name}: веса типов обращений в сумме не больше нуля`;
      now = Math.round((c.share / total) * 1e9) / 1e9;
      // without a label the internal class id would end up on the page — a label is mandatory
      const cl = trim((c as { label?: string }).label);
      if (cl === '' && k.label === undefined) return `ручка ${name}: у типа обращений нет подписи — задайте её: --knob 'share:${k.target}=…|Доля …'`;
      label = `Доля «${cl}»`;
      level = (v, n) => nowMark(`${num(v * 100)}%`, n);
      assumption = 'остальные типы обращений делят оставшееся в нынешней пропорции (допущение)';
      break;
    }
    case 'servers': {
      const st = stationOf(net, k.target!);
      if (st === undefined) return `ручка ${name}: такого шага нет`;
      const why = leverOpProblem(net, { set: `${st.id}.servers`, value: st.servers });
      if (why !== null) return `ручка ${name}: ${why}`;
      now = st.servers;
      label = trim(st.label) !== '' ? `«${trim(st.label)}»: сколько мест` : 'Сколько мест';
      level = (v, n) => nowMark(num(v), n);
      assumption = 'новое место работает так же, как нынешние (допущение)';
      assumptionDown = 'остальные места работают как сейчас (допущение)';
      break;
    }
  }
  const vals = [...new Set([...k.values, now])].sort((a, b) => a - b);
  if (vals.length < 2) return `ручка ${name}: нужно хотя бы одно значение, отличное от нынешнего (${now})`;
  if (vals.length > LAB_MAX_LEVELS) return `ручка ${name}: уровней ${vals.length} (с нынешним) — больше ${LAB_MAX_LEVELS}`;
  const nowIdx = vals.indexOf(now);
  return { kind: k.kind, ...(k.target !== undefined ? { target: k.target } : {}), label: k.label ?? label, values: vals, levels: vals.map((v, i) => level(v, i === nowIdx)), now: nowIdx, assumption, ...(assumptionDown !== undefined ? { assumptionDown } : {}), ...(ids !== undefined ? { ids } : {}) };
}

/** People of the knob in a cell's network: those fixed at binding time (not yet removed) + those hired after their pattern (`<id>-labN`). */
function groupNow(net: SandboxNet, k: LabKnob): string[] {
  const base = k.ids ?? [];
  const all = (net.resources ?? []).map((r) => r.id);
  const clones = all.filter((id) => base.some((b) => id.startsWith(`${b}-lab`) && /^\d+$/.test(id.slice(b.length + 4))));
  return [...base.filter((id) => all.includes(id)), ...clones];
}

/** Network with the knob at value `v` (a copy; a knob at "as now" gives the same network). An error is an exception with a reason. */
export function applyKnob(net: SandboxNet, k: LabKnob, v: number, unitsPerWeek: number | null): SandboxNet {
  if (v === k.values[k.now]) return net;
  switch (k.kind) {
    case 'people': {
      const group = groupNow(net, k);
      const c = group.length;
      if (v < c) {
        // remove first those nobody refers to (approver, rules), and never the knob's target itself
        const refs = JSON.stringify({ ...net, resources: undefined, params: undefined });
        const referenced = (id: string): boolean => refs.includes(JSON.stringify(id));
        const order = [...group].reverse().sort((a, b) => Number(a === k.target) - Number(b === k.target) || Number(referenced(a)) - Number(referenced(b)));
        const drop = new Set(order.slice(0, c - v));
        return { ...net, resources: net.resources!.filter((r) => !drop.has(r.id)) };
      }
      const like = group[group.length - 1]!;
      const taken = new Set((net.resources ?? []).map((r) => r.id));
      const ops: unknown[] = [];
      for (let i = 1; ops.length < v - c; i++) { const id = `${like}-lab${i}`; if (!taken.has(id)) ops.push({ hire: { id, like } }); }
      return applyLever(net, { id: 'lab', cost: 0, ops } as unknown as Lever);
    }
    case 'hours': {
      const day = unitsPerWeek! / 7;
      const ids = new Set(groupNow(net, k));
      const d = v * (day / 24);
      return {
        ...net,
        resources: net.resources!.map((r) => {
          if (!ids.has(r.id)) return r;
          const t = shiftDayEnd(r.staffing as never, d, day);
          if (typeof t === 'string') throw new Error(t);
          return { ...r, staffing: t as never };
        }),
      };
    }
    case 'flow': {
      // for classes with their own profile the flow is set by the profile — scale it too (otherwise the knob silently does nothing)
      let n = withParam(net, 'source.lambda', net.source.lambda * v);
      for (const c of net.source.classes ?? []) {
        if (c.profile === undefined) continue;
        const path = `class.${c.id}.lambda`;
        n = withParam(n, path, paramValue(net, path)! * v);
      }
      return n;
    }
    case 'share': {
      const cls = net.source.classes!;
      const c = classOf(net, k.target!)!;
      const total = cls.reduce((a, x) => a + x.share, 0);
      const restOld = total - c.share;
      if (!(restOld > 0)) throw new Error('у остальных типов обращений веса нулевые — отдать остаток некому');
      // shares: this one is v, the others split 1 − v in their previous proportion (Σ = 1)
      return { ...net, source: { ...net.source, classes: cls.map((x) => (x.id === c.id ? { ...x, share: v } : { ...x, share: (x.share / restOld) * (1 - v) })) } };
    }
    case 'servers': return withParam(net, `${stationOf(net, k.target!)!.id}.servers`, v);
  }
}

/* ── grid ─────────────────────────────────────────────────────────────── */

/** A grid cell is the level indices (per knob) in a mixed-radix system: the last knob is the least significant digit. */
export function cellIndex(pos: readonly number[], knobs: readonly LabKnob[]): number {
  let i = 0;
  for (let j = 0; j < knobs.length; j++) i = i * knobs[j]!.values.length + pos[j]!;
  return i;
}
export function cellPos(i: number, knobs: readonly LabKnob[]): number[] {
  const pos = new Array<number>(knobs.length).fill(0);
  for (let j = knobs.length - 1; j >= 0; j--) { const n = knobs[j]!.values.length; pos[j] = i % n; i = Math.floor(i / n); }
  return pos;
}
export const cellCount = (knobs: readonly LabKnob[]): number => knobs.reduce((p, k) => p * k.values.length, 1);

/** Upper bound of the grid's computation volume — client arrivals over all runs (deterministic, not wall-clock). */
export function labCost(net: SandboxNet, knobs: readonly LabKnob[], R: number, warmup: number, horizon: number): number {
  const flowMax = Math.max(1, ...knobs.filter((k) => k.kind === 'flow').flatMap((k) => k.values));
  // the flow the engine actually generates (common source + class profiles)
  const lam = totalArrivalRate(net);
  return cellCount(knobs) * Math.max(1, R) * Math.max(lam, 0) * flowMax * (warmup + horizon);
}

export interface LabCellRaw {
  pos: number[];
  /** the cell's network could not be built / failed validation — the reason (for the analyst, not for the page) */
  refused?: string;
  p95?: number[]; mean?: number[]; loss?: number[]; thr?: number[];
  overload: boolean;
}

export interface LabGrid { knobs: LabKnob[]; cells: LabCellRaw[]; R: number; base: number; nets: SandboxNet[] }

const KIND_ORDER: readonly LabKind[] = ['people', 'hours', 'flow', 'share', 'servers'];

/** A cell's network: knob kinds in a fixed order — people first, then their hours (hired people get the same shift), then flow and shares. */
export function cellNet(net: SandboxNet, knobs: readonly LabKnob[], pos: readonly number[], unitsPerWeek: number | null): SandboxNet {
  let n = net;
  for (const kind of KIND_ORDER) knobs.forEach((k, j) => { if (k.kind === kind) n = applyKnob(n, k, k.values[pos[j]!]!, unitsPerWeek); });
  return n;
}

/** Runs the whole grid on a common seed (CRN): per cell — metric values for every replication. */
export function labGrid(net: SandboxNet, knobs: LabKnob[], cfg: { seed: number; R: number; warmup: number; horizon: number }, unitsPerWeek: number | null): LabGrid {
  const cells: LabCellRaw[] = [];
  const nets: SandboxNet[] = [];
  for (let i = 0; i < cellCount(knobs); i++) {
    const pos = cellPos(i, knobs);
    let n: SandboxNet;
    try { n = cellNet(net, knobs, pos, unitsPerWeek); } catch (e) { cells.push({ pos, refused: e instanceof Error ? e.message : String(e), overload: false }); continue; }
    nets.push(n);
    const errs = validateSandbox(n).filter((x) => x.severity === 'error');
    if (errs.length > 0) { cells.push({ pos, refused: errs.map((e) => e.text).join('; '), overload: false }); continue; }
    const spec: ScenarioSpec = { id: 'cell', label: 'cell', net: n, baseline: true };
    const run = runScenarioSetAllMetrics([spec], { seed: cfg.seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon, metric: 'leadP95' });
    const sc = (m: 'leadP95' | 'leadMean' | 'throughput' | 'lossShare') => run.byMetric[m].scenarios[0]!;
    if (sc('leadP95').issues.length > 0) { cells.push({ pos, refused: sc('leadP95').issues.join('; '), overload: false }); continue; }
    // not a single number (nobody reached the end) — the cell is not computed, rather than the command crashing
    if (estOf(sc('leadP95').perRep) === null || estOf(sc('leadMean').perRep) === null || estOf(sc('lossShare').perRep) === null) { cells.push({ pos, refused: 'за окно расчёта ни один клиент не прошёл путь до конца', overload: false }); continue; }
    cells.push({ pos, overload: edgeLoadErrors(n).length > 0, p95: sc('leadP95').perRep, mean: sc('leadMean').perRep, thr: sc('throughput').perRep, loss: sc('lossShare').perRep });
  }
  return { knobs, cells, R: cfg.R, base: cellIndex(knobs.map((k) => k.now), knobs), nets };
}

/**
 * A job title, not a name: a capitalized word followed by a number in the labels of two or more people («Механик 1»,
 * «Механик 2» → «Механик»). Namesakes («Анна Петрова», «Анна Сидорова») have no number: they remain names.
 */
export function roleWords(net: SandboxNet): string[] {
  const seen = new Map<string, number>();
  for (const p of net.resources ?? []) {
    for (const w of new Set([...trim(p.label).matchAll(/(?<![\p{L}-])(\p{Lu}[\p{L}-]{2,})\s+\d+(?![\p{L}\d])/gu)].map((m) => m[1]!))) seen.set(w, (seen.get(w) ?? 0) + 1);
  }
  return [...seen].filter(([, n]) => n >= 2).map(([w]) => w);
}

/* ── page ─────────────────────────────────────────────────────────────── */

export interface LabPageCell { h: string; l: string[]; n: number[] }
export interface LabPageData { knobs: Array<{ label: string; levels: string[]; now: number }>; cells: LabPageCell[]; notes: string[] }
export interface LabPage { title: string; html: string; data: LabPageData; dropped: Array<{ where: string; line: string; leaks: Leak[] }> }

const pct = (x: number): string => `${num(x * 100)}%`;
const signed = (x: number, f: (v: number) => string): string => (x > 0 ? `+${f(x)}` : x < 0 ? `−${f(-x)}` : f(0));
export const LAB_HIDDEN = 'Сведение скрыто: в нём были служебные обозначения или имена.';
export const LAB_FOOT = 'Числа — из заранее посчитанной таблицы по вашему процессу: каждое сочетание значений ручек посчитано отдельно, между значениями ничего не дорисовано. В скобках — пределы, в которых число держится с вероятностью 95 %. Это оценки, а не гарантия; люди названы ролями, без имён.';

/** Code points that must not appear on the page (they break the inline script). */
export const LAB_INVISIBLE = [0x2028, 0x2029, 0x200b, 0xfeff, 0x00a0, 0x202f] as const;
const cls = (codes: readonly number[]): RegExp => new RegExp(`[${codes.map((c) => String.fromCharCode(c)).join('')}]`, 'g');
const SPACE_LIKE = cls([0x00a0, 0x202f, 0x2007, 0x2009, 0x2028, 0x2029]);
const ZERO_WIDTH = cls([0x200b, 0xfeff]);

/** Narrow and non-breaking spaces (`toLocaleString('ru-RU')`) → a regular space; zero-width ones are removed. */
export function plainSpaces(s: string): string {
  return s.replace(SPACE_LIKE, ' ').replace(ZERO_WIDTH, '');
}

const htmlEsc = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Page display code — only picks the cell by slider positions and prints ready-made lines (not a single computation). */
export const LAB_SCRIPT = `(function () {
  var D = JSON.parse(document.getElementById('d').textContent);
  var K = D.knobs, pos = K.map(function (k) { return k.now; }), last = 0;
  function at(p) { var i = 0; for (var j = 0; j < K.length; j++) i = i * K[j].levels.length + p[j]; return D.cells[i]; }
  function fill(id, xs) {
    var u = document.getElementById(id); u.textContent = '';
    xs.forEach(function (t) { var e = document.createElement('li'); e.textContent = t; u.appendChild(e); });
  }
  function show() {
    var c = at(pos);
    K.forEach(function (k, j) { document.getElementById('v' + j).textContent = k.levels[pos[j]]; });
    fill('res', c.l);
    fill('notes', c.n.map(function (i) { return D.notes[i]; }));
    document.getElementById('one-title').textContent = 'Если менять только «' + K[last].label + '», остальное — как выбрано:';
    fill('one', K[last].levels.map(function (lv, i) { var p = pos.slice(); p[last] = i; return (i === pos[last] ? '▶ ' : '') + lv + ': ' + at(p).h; }));
  }
  K.forEach(function (k, j) {
    var s = document.getElementById('k' + j);
    s.value = String(k.now);
    s.addEventListener('input', function () { pos[j] = Number(s.value); last = j; show(); });
  });
  show();
})();`;

/**
 * Cell texts (in the owner's words, with limits) → anonymization and the leak filter → page. Leaks are detected
 * against the base network and the cell networks (`leakContext`); knob and level labels and the title are the
 * analyst's own words (whitelist).
 */
export function labPage(net: SandboxNet, grid: LabGrid, o: { title: string; date: string; unitsPerWeek: number | null }): LabPage {
  const upw = o.unitsPerWeek;
  const hpu = upw === null ? null : 168 / upw;
  const dur = (x: number): string => (hpu === null ? `${num(x)} (в часах не выражено)` : durationH(x * hpu));
  const knobs = grid.knobs;
  // knob and level labels and the title are the analyst's own words: roles are not substituted for names inside them
  // (otherwise «Механики» turned into «сотрудник 2 («Цех»)»), and the name filter leaves alone words shared by the labels
  // of two or more people («Механик 1», «Механик 2» → «Механик» is a job title, not a name); a unique label word («Петрова») is a name
  const own = [o.title, ...knobs.flatMap((k) => [k.label, ...k.levels])].map(trim).filter((x) => x.length >= 2).sort((x, y) => y.length - x.length);
  const ctx0: LeakCtx = leakContext([net, ...grid.nets], own);
  const ctx: LeakCtx = { ...ctx0, common: [...(ctx0.common ?? []), ...roleWords(net)] };
  const A0 = roleAnonymizer(net);
  const A = (t: string): string => {
    for (const c of own) { const i = t.indexOf(c); if (i >= 0) return A(t.slice(0, i)) + c + A(t.slice(i + c.length)); }
    return A0(t);
  };
  const dropped: LabPage['dropped'] = [];
  const clean = (where: string, s: string): string => {
    const a = plainSpaces(A(s));
    const leaks = ownerLeaks(a, ctx);
    if (leaks.length > 0) { dropped.push({ where, line: a, leaks }); return LAB_HIDDEN; }
    return a;
  };
  const notes: string[] = [];
  const noteId = (t: string): number => { const c = clean('пометка', t); let i = notes.indexOf(c); if (i < 0) { notes.push(c); i = notes.length - 1; } return i; };
  const base = grid.cells[grid.base]!;
  const cells: LabPageCell[] = grid.cells.map((c, i) => {
    const where = knobs.map((k, j) => `${k.label}: ${k.levels[c.pos[j]!]}`).join('; ');
    if (c.refused !== undefined) return { h: 'не посчитано', l: ['На этих значениях ручек расчёт не сложился — это сочетание не оценено.'], n: [] };
    const p95 = estOf(c.p95!)!; const mean = estOf(c.mean!)!; const loss = estOf(c.loss!)!;
    const lines: string[] = [
      `95 клиентов из 100 проходят весь путь не дольше ${estText(p95, dur)}.`,
      `В среднем путь клиента — ${estText(mean, dur)}.`,
      loss.mean > 0 ? `Теряется ${estText(loss, pct)} обращений.` : 'Клиенты не теряются: все обращения дошли до конца.',
    ];
    if (upw !== null) lines.push(`Обслуживаем ${estText(estOf(c.thr!.map((x) => x * upw))!, num)} клиентов в неделю.`);
    if (i === grid.base) lines.push('Это нынешнее положение — от него считаются разницы.');
    else if (base.refused === undefined) {
      // all cells share the seed: the per-replication difference is paired (it comes from the knobs, not from noise)
      const d = estOf(c.p95!.map((x, r) => x - base.p95![r]!))!;
      const rng = Number.isFinite(d.lo) && Number.isFinite(d.hi);
      if (rng && d.lo <= 0 && d.hi >= 0) lines.push('По времени (95 из 100) неотличимо от нынешнего: разница в пределах случайного разброса.');
      else lines.push(`По времени (95 из 100) к нынешнему: ${signed(d.mean, dur)}${rng ? ` (от ${signed(d.lo, dur)} до ${signed(d.hi, dur)})` : ' (точность не оценена)'}.`);
    }
    const n: number[] = [];
    if (c.overload) n.push(noteId('На этих значениях работы приходит больше, чем успевают сделать: очередь растёт без предела, время не устоялось и зависит от длины расчёта. Число — нижняя граница, на деле будет хуже.'));
    knobs.forEach((k, j) => {
      if (c.pos[j] === k.now) return;
      const q = k.label.startsWith('«') ? k.label : `«${k.label}»`;
      n.push(noteId(`${q} не как сейчас: ${c.pos[j]! < k.now ? k.assumptionDown ?? k.assumption : k.assumption}.`));
    });
    if (grid.R < 2) n.push(noteId('Точность не оценена: расчёт сделан один раз.'));
    // the cell summary, too, shows limits for every number
    const h = `${estText(p95, dur)} (95 из 100); теряется ${loss.mean > 0 ? estText(loss, pct) : '0%'}${c.overload ? '; очередь растёт' : ''}`;
    return { h: clean(where, h), l: lines.map((l) => clean(where, l)), n };
  });
  // what all cells rest on: process numbers without a measurement (in the owner's words)
  const alias = roleAliases(net);
  const assumed = markablePaths(net).filter((p) => !unreadNumber(net, p) && (sourceOf(net, p) === 'assumed' || sourceOf(net, p) === 'unset'));
  const words = [...new Set(assumed.map((p) => pathOwner(net, p, alias, hpu, upw).what))].filter((w) => w !== 'одно из чисел процесса');
  const hold = assumed.length === 0
    ? ['Все числа процесса в расчёте — по замеру, журналу или документам.']
    : [`Все клетки держатся на числах процесса, взятых без замера: их ${num(assumed.length)}.${words.length > 0 ? ` Среди них: ${words.slice(0, 3).join('; ')}${words.length > 3 ? ' и другие' : ''} (порядок — не по важности: что замерить первым — отдельный расчёт).` : ''}`,
      'Если эти числа на деле другие — другими будут и все строки таблицы.'];
  const holdC = hold.map((l) => clean('на чём держится', l));
  const t0 = clean('заголовок', o.title);
  // the date goes through the leak filter as well (as on the owner page)
  const dateC = clean('дата', o.date);
  const title = t0 === LAB_HIDDEN ? 'Лаборатория: что будет, если…' : t0;
  const data: LabPageData = { knobs: knobs.map((k) => ({ label: clean('ручка', k.label), levels: k.levels.map((l) => clean('ручка', l)), now: k.now })), cells, notes };
  // JSON inside <script>: "<" is escaped so that the text cannot close the tag
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  const controls = data.knobs.map((k, j) => `<div class="knob"><label for="k${j}">${htmlEsc(k.label)}</label><input type="range" id="k${j}" min="0" max="${k.levels.length - 1}" step="1" value="${k.now}"><output id="v${j}">${htmlEsc(k.levels[k.now]!)}</output><div class="ends"><span>${htmlEsc(k.levels[0]!)}</span><span>${htmlEsc(k.levels[k.levels.length - 1]!)}</span></div></div>`).join('\n');
  const html = plainSpaces(`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${htmlEsc(title)}</title>
<style>
:root { --ink: #1b1b1b; --muted: #666; --line: #d9d4cc; --accent: #9a4a00; --bg: #fff; --panel: #faf8f5; }
* { box-sizing: border-box; }
body { font: 15px/1.45 system-ui, sans-serif; color: var(--ink); background: var(--bg); max-width: 1080px; margin: 0 auto; padding: 24px 16px; }
h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 0 0 8px; color: var(--accent); }
.date, .foot, .ends { color: var(--muted); font-size: 13px; }
.grid { display: grid; grid-template-columns: 340px 1fr; gap: 24px; margin-top: 16px; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 16px; }
.knob { margin-bottom: 18px; } .knob label { display: block; font-weight: 600; } .knob input { width: 100%; }
.knob output { display: block; font-size: 17px; color: var(--accent); } .ends { display: flex; justify-content: space-between; }
ul { margin: 0 0 12px; padding-left: 20px; } li { margin: 4px 0; } #notes li { color: var(--muted); }
#one li { font-size: 14px; } .hold { margin-top: 16px; }
</style></head><body><h1>${htmlEsc(title)}</h1><div class="date">${htmlEsc(dateC)}</div>
<div class="grid"><div class="panel"><h2>Ручки</h2>
${controls}
</div><div><div class="panel"><h2>Что получится</h2><ul id="res"></ul><ul id="notes"></ul></div>
<div class="panel hold"><h2 id="one-title"></h2><ul id="one"></ul></div>
<div class="panel hold"><h2>На чём держится</h2><ul>${holdC.map((l) => `<li>${htmlEsc(l)}</li>`).join('')}</ul></div></div></div>
<p class="foot">${htmlEsc(LAB_FOOT)}</p>
<script type="application/json" id="d">${json}</script>
<script>
${LAB_SCRIPT}
</script>
</body></html>
`);
  return { title, html, data, dropped };
}
