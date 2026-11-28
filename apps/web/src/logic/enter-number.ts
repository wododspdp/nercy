/**
 * Entering a number on the spot, in one action: value, range, source (kind, role, date, note) and "decided".
 * The mark is derived from the source kind (measured / from interview / assumed), the confidence — by the
 * `confidenceOf` rule through `originOf`. The user does not pick the mark separately: they say "who and where
 * from", the rest follows.
 *
 * Rules:
 *   • the number equals the one in the model → the source is ADDED to the existing mark (a second kind from
 *     another role — "confirmed");
 *   • the number differs → the old mark is about the old number: it is replaced by a new one (sources, "decided",
 *     the measurement count are dropped);
 *   • "not set" is always removed: the number has been named;
 *   • nothing is silently substituted: people are whole (no rounding), λ with a profile — refusal (the profile sets
 *     the flow), a number outside its own range — refusal.
 */
import type { SandboxNet } from './sandbox.js';
import type { SourceKind } from './vars/types.js';
import {
  addSource, edgePath, FIELD_LABEL, markStale, shareMoveProblem, paramValue, sameMarkedNumber, setMark, valueProblem, withParam,
  type ParamMark, type ParamTag,
} from './param-marks.js';

export interface EnterInput {
  value: number;
  lo?: number | undefined;
  hi?: number | undefined;
  kind: SourceKind;
  role?: string | undefined;
  date?: string | undefined;
  note?: string | undefined;
  decided?: boolean | undefined;
}

/** Mark from the source kind: timed it oneself or a system export — measured; from someone's words — interview; a policy or a calculation — assumed. */
export const TAG_BY_KIND: Record<SourceKind, ParamTag> = {
  observation: 'measured', system: 'measured', log: 'measured',
  interview: 'interview',
  document: 'assumed', analytics: 'assumed',
};

/** Mark strength: a measurement is stronger than words, words are stronger than an assumption. A new source does not lower the mark. */
const RANK: Record<ParamTag, number> = { gap: 0, assumed: 1, interview: 2, measured: 3 };

export interface EnterResult {
  net: SandboxNet;
  /** the number in the model changed (the run and the decision card are about the previous network) */
  changed: boolean;
}

/** Write a number with its source. Refusal — an Error with the reason in words; the network is not changed. */
export function enterNumber(net: SandboxNet, path: string, input: EnterInput): EnterResult {
  const v = input.value;
  if (!Number.isFinite(v)) throw new Error('впиши число');
  if (path === 'source.lambda' && net.source.profile !== undefined) {
    throw new Error('поток задан профилем по часам — правь профиль; поле λ здесь только ориентир');
  }
  // numbers the engine does not read are not written (otherwise it says "written" while the model is the same)
  if (path === 'source.cv' && net.source.profile !== undefined) {
    throw new Error('при профиле по часам разброс прихода задаёт сам профиль — это число модель не читает');
  }
  const owner = net.stations.find((s) => `${s.id}.servers` === path);
  if (owner?.staffedBy === 'pool') throw new Error('люди шага берутся из пула — число шага модель не читает; правь пул');
  const before = paramValue(net, path);
  // the rate, a type's own time and the time unit can be set by the input for the FIRST time (their absence means
  // "not set"); for other numbers absence means "no owner" — refusal
  const firstTime = /^(?!person\.|class\.)[^.]+\.rate$|^person\.[^.]+\.rate$|^class\.[^.]+\.serviceMean$|^costs\.unitsPerWeek$/.test(path);
  if (before === undefined && !firstTime) throw new Error(`числа «${path}» в модели нет`);
  // the model does not read a pool step's rate — pool people are the ones paid
  const rateOwner = /^(?!person\.)([^.]+)\.rate$/.exec(path);
  if (rateOwner !== null && net.stations.find((s) => s.id === rateOwner[1])?.staffedBy === 'pool') {
    throw new Error('шаг ведут люди пула — его ставку модель не читает; ставка — у людей пула');
  }
  if (before === undefined && rateOwner !== null && !net.stations.some((s) => `${s.id}.rate` === path)) {
    throw new Error(`числа «${path}» в модели нет: такого шага нет`);
  }
  const bad = valueProblem(path, v);
  if (bad !== null) throw new Error(bad);

  const same = before !== undefined && sameMarkedNumber(path, before, v);
  const old = net.params?.[path];
  // the old mark is valid only for the same number; "not set" is a placeholder — only its range survives.
  // A stale mark (the number was edited after the measurement) is also about the old number
  const base: ParamMark | undefined = same && old !== undefined && old.tag !== 'gap' && !markStale(net, path, old) ? old : undefined;
  const derived = TAG_BY_KIND[input.kind];
  const tag: ParamTag = base !== undefined && RANK[base.tag] >= RANK[derived] ? base.tag : derived;
  const lo = input.lo ?? base?.lo ?? (old?.tag === 'gap' ? old.lo : undefined);
  const hi = input.hi ?? base?.hi ?? (old?.tag === 'gap' ? old.hi : undefined);
  // an inherited range (from the old mark or a placeholder) is also this number's range
  if (lo !== undefined && hi !== undefined && lo > hi) throw new Error(`вилка: мин ${lo} больше макс ${hi}`);
  if ((lo !== undefined && v < lo) || (hi !== undefined && v > hi)) {
    throw new Error(`число ${v} вне вилки ${lo ?? '…'}–${hi ?? '…'}${input.lo === undefined || input.hi === undefined ? ' (часть вилки — от прежней метки; задай мин и макс заново)' : ''}`);
  }
  const { lo: _l, hi: _h, decided: _d, tag: _t, ...rest } = base ?? { tag };
  const draft: ParamMark = {
    ...rest,
    tag,
    ...(lo !== undefined ? { lo } : {}),
    ...(hi !== undefined ? { hi } : {}),
    ...(input.decided === true || base?.decided === true ? { decided: true as const } : {}),
  };
  // the source is checked before any write (kind, role or note, date, anything that looks like a key)
  const mark = addSource(draft, { kind: input.kind, role: input.role ?? '', date: input.date ?? '', note: input.note ?? '' });
  const moved = same ? net : withParam(net, path, v);
  // validity of the range bounds (λ > 0, a share within 0…1) is checked by setMark
  return { net: setMark(moved, path, mark), changed: !same };
}

/** No `value` — the number is not set yet (rate, a type's own time, the unit): the input sets it for the first time. */
export interface EnterFieldSpec { path: string; label: string; value?: number }

/**
 * Which numbers of a step can be entered through the form: time, spread, people (unless a pool) and transition
 * shares — one per target (for a target with two edges the share's path is ambiguous — such a share is not offered).
 */
export function stationEnterFields(net: SandboxNet, id: string): EnterFieldSpec[] {
  const st = net.stations.find((s) => s.id === id);
  if (st === undefined) return [];
  const name = (to: string): string => (to === 'SINK' ? 'выход' : net.stations.find((s) => s.id === to)?.label?.trim() || to);
  const out: EnterFieldSpec[] = [
    { path: `${id}.serviceMean`, label: FIELD_LABEL.serviceMean, value: st.serviceMean },
    { path: `${id}.serviceCv`, label: FIELD_LABEL.serviceCv, value: st.serviceCv },
  ];
  // pool people — the engine does not take the step's number; entering it would silently change nothing
  if (st.staffedBy !== 'pool') out.push({ path: `${id}.servers`, label: FIELD_LABEL.servers, value: st.servers });
  // the rate of the step's own people (for a pool step the pool people are paid — their rates are in the "model numbers")
  if (st.staffedBy !== 'pool') out.push({ path: `${id}.rate`, label: 'ставка', value: st.rate });
  const targets = st.out.map((e) => e.to);
  for (const to of new Set(targets)) {
    if (targets.filter((t) => t === to).length !== 1) continue;
    // a share that cannot be moved (the only exit, per-class shares) is not offered
    if (st.out.length < 2 || shareMoveProblem(net, edgePath(id, to)) !== null) continue;
    out.push({ path: edgePath(id, to), label: `доля → ${name(to)}`, value: st.out.find((e) => e.to === to)!.prob });
  }
  return out;
}

/** Entry numbers for the form: λ and cv; with a λ(t) profile — none (the profile sets the flow and the spread). */
export function sourceEnterFields(net: SandboxNet): EnterFieldSpec[] {
  if (net.source.profile !== undefined) return [];
  return [
    { path: 'source.lambda', label: FIELD_LABEL.lambda, value: net.source.lambda },
    { path: 'source.cv', label: FIELD_LABEL.cv, value: net.source.cv },
  ];
}

/**
 * Model numbers outside steps — pool people's rates, shares and times of request types, the time unit. No value
 * (the rate is not set) — the field is empty: the input sets the number together with its source.
 */
export function modelEnterFields(net: SandboxNet): EnterFieldSpec[] {
  const out: EnterFieldSpec[] = [];
  for (const r of net.resources ?? []) out.push({ path: `person.${r.id}.rate`, label: `ставка: ${r.label?.trim() || r.id}`, value: r.rate });
  for (const c of net.source.classes ?? []) {
    out.push({ path: `class.${c.id}.share`, label: `вес типа «${c.id}» (доли нормируются)`, value: c.share });
    out.push({ path: `class.${c.id}.serviceMean`, label: `время типа «${c.id}»`, value: c.serviceMean });
  }
  out.push({ path: 'costs.unitsPerWeek', label: 'единица времени (ед. в неделе: 168 — часы)', value: net.costs?.unitsPerWeek });
  return out;
}
