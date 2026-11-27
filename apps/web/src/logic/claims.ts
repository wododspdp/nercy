/**
 * Input in the moment (a live feed): a CLAIM is a raw record of what someone said or saw:
 * a phrase + which step it concerns (and, if named, which number and the number itself) + who (source kind and
 * role) + when.
 *
 * A claim is not the model. A number in the model changes only when a person "accepts" the claim (`acceptClaim`
 * → `enterNumber`: mark, source, confidence). So claims do not touch the engine or the scenario hash, and
 * contradicting claims can live side by side (`claimSpreads` turns them into a range and shows the conflict).
 *
 * Raw input is never lost: if the step is deleted, the claim stays in the feed with a "step is gone" note.
 */
import type { SandboxNet } from './sandbox.js';
import type { SourceKind, SourceTag } from './vars/types.js';
import { edgePathOf, handSourceProblem, markStale, paramValue, setMark, valueProblem, type ParamMark } from './param-marks.js';
import { sourcesDisagree } from './vars/values.js';
import { enterNumber, sourceEnterFields, stationEnterFields, type EnterResult } from './enter-number.js';

export const CLAIM_TEXT_MAX = 200;
/** more records in a file — the tail is refused with a warning (the feed is not a warehouse) */
export const CLAIMS_MAX = 5000;
/** record time — ISO with date and time (the feed is sorted by string comparison) */
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
/** shape of a number path for a step / the entry (without a network — for a file) */
const pathShape = (about: string, path: string): boolean => (about === 'source'
  ? /^source\.(lambda|cv)$/.test(path)
  : path.startsWith(`${about}.`) && /^(serviceMean|serviceCv|servers|to\.[^.]+)$/.test(path.slice(about.length + 1)));

export interface Claim {
  /** "c1", "c2"… — order of recording */
  id: string;
  /** the phrase as said, e.g. "приёмка занимает минут двадцать, если без повреждений" */
  text: string;
  /** what it concerns: a step id or "source" (the entry) */
  about: string;
  /** which number (mark path, "S1.serviceMean", "S1.to.S2", "source.lambda"); absent — a phrase without a number */
  path?: string;
  /** the number from the phrase; only together with `path` */
  value?: number;
  kind: SourceKind;
  role?: string;
  /** when it was said (YYYY-MM-DD); absent — not stated */
  date?: string;
  /** when it was recorded (ISO) — the feed order */
  at: string;
}

export interface ClaimInput {
  text: string;
  about: string;
  path?: string | undefined;
  value?: number | undefined;
  kind: SourceKind;
  role?: string | undefined;
  date?: string | undefined;
}

/** Whether the thing the claim concerns (a step or the entry) exists in the network. */
export function claimAboutLive(net: SandboxNet, about: string): boolean {
  return about === 'source' || net.stations.some((s) => s.id === about);
}

/** The claim's source in mark format (for confidence and for accepting into the model). */
export function claimSource(c: Pick<Claim, 'kind' | 'role' | 'date' | 'text'>): SourceTag {
  return { kind: c.kind, note: c.text, ...(c.role !== undefined ? { role: c.role } : {}), ...(c.date !== undefined ? { date: c.date } : {}) };
}

/**
 * Why the claim cannot be recorded (null — it can). The checks are those of a number's source (kind, role or note,
 * date, key-like text) plus: the phrase contains a letter, the path is a number of this step, the number is valid
 * for the path.
 */
export function claimProblem(net: SandboxNet | null, c: ClaimInput): string | null {
  const text = c.text.trim();
  if (!/\p{L}/u.test(text)) return 'впиши фразу — что сказали или увидели';
  // length (200), key-like text and "hand-written log" — the source rules apply: the phrase goes into it as a note
  const why = handSourceProblem({ kind: c.kind, note: text, ...(c.role?.trim() ? { role: c.role.trim() } : {}), ...(c.date ? { date: c.date } : {}) });
  if (why !== null) return why;
  if (c.about.trim() === '') return 'к какому шагу относится — не названо';
  if (c.value !== undefined && c.path === undefined) return 'число без «к какому числу» — выбери, о чём оно';
  if (c.path !== undefined) {
    const owner = c.about === 'source' ? 'source.' : `${c.about}.`;
    if (!c.path.startsWith(owner)) return `число «${c.path}» не этого ${c.about === 'source' ? 'входа' : 'шага'}`;
    // in a file — only number paths (time, spread, people, share; for the entry — λ and cv)
    if (!pathShape(c.about, c.path)) return `«${c.path}» — не число шага (время, разброс, люди, доля) и не λ/cv входа`;
    if (c.value !== undefined) {
      if (!Number.isFinite(c.value)) return 'число — не число';
      const bad = valueProblem(c.path, c.value);
      if (bad !== null) return bad;
    }
  }
  // when recording by hand (net is given) the step must exist; in a file (null) a claim about a deleted step is kept
  if (net !== null) {
    if (!claimAboutLive(net, c.about)) return `шага «${c.about}» нет`;
    if (c.path !== undefined && paramValue(net, c.path) === undefined) return `числа «${c.path}» в модели нет`;
    // a number the model does not read or will not let you accept (single exit, pool, profile) —
    // same rule as the input form: a claim about it is recorded without the number
    if (c.path !== undefined && !(c.about === 'source' ? sourceEnterFields(net) : stationEnterFields(net, c.about)).some((f) => f.path === c.path)) {
      return `это число здесь не вводится (единственный выход, люди из пула или поток по профилю) — запиши фразу без числа`;
    }
    // a double click used to write the same record twice — a duplicate is not written, and we say why
    const same = (x: Claim): boolean => x.text === text && x.about === c.about && x.path === c.path && x.value === c.value
      && x.kind === c.kind && (x.role ?? '') === (c.role?.trim() ?? '') && (x.date ?? '') === (c.date ?? '');
    if ((net.claims ?? []).some(same)) return 'такое утверждение уже записано';
  }
  return null;
}

function nextId(claims: readonly Claim[]): string {
  let n = 0;
  for (const c of claims) { const m = /^c(\d+)$/.exec(c.id); if (m) n = Math.max(n, Number(m[1])); }
  return `c${n + 1}`;
}

/** Records a claim in the feed. Refusal — an Error with the reason; the network is unchanged. */
export function addClaim(net: SandboxNet, input: ClaimInput, now: Date = new Date()): SandboxNet {
  const why = claimProblem(net, input);
  if (why !== null) throw new Error(why);
  const claims = net.claims ?? [];
  const role = input.role?.trim();
  const claim: Claim = {
    id: nextId(claims),
    text: input.text.trim(),
    about: input.about,
    ...(input.path !== undefined ? { path: input.path } : {}),
    ...(input.value !== undefined ? { value: input.value } : {}),
    kind: input.kind,
    ...(role ? { role } : {}),
    ...(input.date ? { date: input.date } : {}),
    at: now.toISOString(),
  };
  return { ...net, claims: [...claims, claim] };
}

/** Removes a claim (recorded by mistake). No such claim — the same network. */
export function removeClaim(net: SandboxNet, id: string): SandboxNet {
  const claims = (net.claims ?? []).filter((c) => c.id !== id);
  if (claims.length === (net.claims ?? []).length) return net;
  const { claims: _c, ...rest } = net;
  return claims.length > 0 ? { ...rest, claims } : rest;
}

/**
 * Accepts a claim into the model: its number becomes the model's number with this source (`enterNumber` — the mark
 * derives from the kind; if the number is the same, the source is added). The claim stays in the feed. Without a
 * number there is nothing to accept.
 */
export function acceptClaim(net: SandboxNet, id: string): EnterResult {
  const c = (net.claims ?? []).find((x) => x.id === id);
  if (c === undefined) throw new Error(`утверждения ${id} нет`);
  if (c.path === undefined || c.value === undefined) throw new Error('в утверждении нет числа — принимать нечего');
  try {
    return enterNumber(net, c.path, { value: c.value, kind: c.kind, role: c.role, date: c.date, note: c.text });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    // a claim has no range fields — tell the user where to fix the range
    if (/вне вилки/.test(why)) throw new Error(`${why.replace(/ \(часть вилки.*\)$/, '')} — поправь вилку в «Происхождении чисел» или введи число с новой вилкой в «Ввести число»`);
    throw e;
  }
}

/**
 * Divergence threshold — claims about one number differ by more than 20 % of the larger (the `sourcesDisagree`
 * rule of the variable passport). A tool assumption, visible in the UI.
 */
export const CLAIM_CONFLICT_SHARE = 0.2;
/**
 * For shares (0…1) a relative spread near zero is meaningless (0 and 0.1 would be "100 %") — so for shares the
 * threshold is absolute: they differ by more than 10 percentage points.
 */
export const CLAIM_CONFLICT_SHARE_PP = 0.1;

export interface ClaimSpread {
  path: string;
  about: string;
  /** claims with a number about this path (in recording order) */
  claims: Claim[];
  min: number;
  max: number;
  /** (max − min) / max(|max|, |min|) */
  spread: number;
  /** the divergence exceeds the threshold and at least two people spoke — a conflict */
  conflict: boolean;
  /** a transition share — the threshold is absolute (p.p.), otherwise relative */
  share: boolean;
  /** number of distinct speakers (role normalised for case/ё/spaces; without a role — each counts separately) */
  speakers: number;
  /** the model's current number */
  model: number;
}

/**
 * Range from claims — for every number with two or more numeric claims (the step and the number exist in the
 * model). A divergence above the threshold is a conflict: one of the speakers is wrong or they talk about
 * different cases.
 */
export function claimSpreads(net: SandboxNet, about?: string): ClaimSpread[] {
  const by = new Map<string, Claim[]>();
  for (const c of net.claims ?? []) {
    if (c.path === undefined || c.value === undefined) continue;
    if (about !== undefined && c.about !== about) continue;
    if (!claimAboutLive(net, c.about) || paramValue(net, c.path) === undefined) continue;
    by.set(c.path, [...(by.get(c.path) ?? []), c]);
  }
  const out: ClaimSpread[] = [];
  for (const [path, cs] of by) {
    if (cs.length < 2) continue;
    const d = sourcesDisagree(cs.map((c) => ({ source: claimSource(c), value: { kind: 'number' as const, value: c.value! } })), CLAIM_CONFLICT_SHARE);
    const share = edgePathOf(path) !== null;
    // one person stating two numbers is not "somebody is wrong": there is a range but no conflict
    const norm = (r: string | undefined): string | null => { const x = r?.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' '); return x ? x : null; };
    const speakers = new Set(cs.map((c, i) => norm(c.role) ?? `#${i}`)).size;
    const wide = share ? d.max - d.min > CLAIM_CONFLICT_SHARE_PP + 1e-12 : d.disagree;
    out.push({ path, about: cs[0]!.about, claims: cs, min: d.min, max: d.max, spread: share ? d.max - d.min : d.spread, conflict: wide && speakers >= 2, share, speakers, model: paramValue(net, path)! });
  }
  return out;
}

/**
 * Takes the range from claims into the number's mark (min–max = the extreme claims). Nothing else in the mark
 * changes; if there was no mark, we do not invent "from interview": the mark is "assumed" (the range is a
 * spread of words, not a measurement). If the model's number is outside this range — refusal: accept one of the
 * claims first (otherwise the range is not about the model's number).
 */
export function takeClaimRange(net: SandboxNet, path: string): SandboxNet {
  const sp = claimSpreads(net).find((x) => x.path === path);
  if (sp === undefined) throw new Error('вилку дают два и больше утверждения с числом об этом числе');
  if (sp.model < sp.min || sp.model > sp.max) {
    throw new Error(`число модели ${sp.model} вне вилки утверждений ${sp.min}–${sp.max} — сначала прими одно из утверждений («в модель»)`);
  }
  // the claims agree on one number — there is no range (otherwise the previous uncertainty would vanish silently)
  if (sp.min === sp.max) throw new Error(`утверждения сходятся в одно число ${sp.min} — вилки нет; прими его «в модель»`);
  const old: ParamMark | undefined = net.params?.[path];
  // a measurement's range comes from measurements; words do not replace it (otherwise words would stand under "measured")
  if (old?.tag === 'measured' && !markStale(net, path, old)) {
    throw new Error('у числа метка «замер» — вилку замера словами не заменяю; если замер устарел, смени метку в «Происхождении чисел»');
  }
  // a stale mark (the number was edited after the measurement) describes the old number: not a basis (as in enterNumber)
  const base: ParamMark = old !== undefined && old.tag !== 'gap' && !markStale(net, path, old) ? old : { tag: 'assumed' };
  return setMark(net, path, { ...base, lo: sp.min, hi: sp.max });
}

/** The feed: newest first. With `about` — only this step's claims. */
export function claimFeed(net: SandboxNet, about?: string): Claim[] {
  const xs = (net.claims ?? []).filter((c) => about === undefined || c.about === about);
  return [...xs].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.id.localeCompare(a.id, 'en', { numeric: true })));
}

/** Claims from a file: valid ones are kept (including those about a deleted step), broken ones are named and dropped. */
export function parseClaims(raw: unknown, warnings: string[]): Claim[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) { warnings.push('net.claims: ожидался список утверждений — отброшено'); return undefined; }
  const out: Claim[] = [];
  const ids = new Set<string>();
  if (raw.length > CLAIMS_MAX) warnings.push(`net.claims: ${raw.length} записей — загружены первые ${CLAIMS_MAX}`);
  raw.slice(0, CLAIMS_MAX).forEach((r, i) => {
    const o = (typeof r === 'object' && r !== null && !Array.isArray(r) ? r : {}) as Record<string, unknown>;
    const s = (k: string): string | undefined => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
    const id = s('id');
    const at = s('at');
    const input: ClaimInput = {
      text: s('text') ?? '',
      about: s('about') ?? '',
      path: s('path'),
      value: typeof o['value'] === 'number' ? o['value'] : o['value'] === undefined ? undefined : Number.NaN,
      kind: (s('kind') ?? '') as SourceKind,
      role: s('role'),
      date: s('date'),
    };
    const why = id === undefined || !/^c\d+$/.test(id) ? 'id «cN» нет'
      : ids.has(id) ? `id ${id} повторяется`
        : at === undefined || !AT.test(at) || Number.isNaN(Date.parse(at)) ? 'время записи (at) — не ГГГГ-ММ-ДДTчч:мм…'
          : o['role'] !== undefined && typeof o['role'] !== 'string' ? 'роль — не текст'
            : o['date'] !== undefined && typeof o['date'] !== 'string' ? 'дата — не текст'
          : claimProblem(null, input);
    if (why !== null) { warnings.push(`net.claims[${i}]: ${why} — отброшено`); return; }
    ids.add(id!);
    const role = input.role?.trim();
    out.push({
      id: id!, text: input.text.trim(), about: input.about,
      ...(input.path !== undefined ? { path: input.path } : {}),
      ...(input.value !== undefined ? { value: input.value } : {}),
      kind: input.kind, ...(role ? { role } : {}), ...(input.date ? { date: input.date } : {}), at: at!,
    });
  });
  return out.length > 0 ? out : undefined;
}
