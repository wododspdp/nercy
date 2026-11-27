/**
 * "Zero buffer in a cycle" — detected statically, from the network structure, without a run. This is a linter
 * hint; the core physics is unchanged.
 *
 * Blocking (core): a step with a finite buffer (`inputCap: k`, most often 0) whose buffer is full accepts a request
 * only onto a free executor. If there is none, whoever finished the request keeps it (the source step's own
 * servers, or a pool person) and waits. Who waits for whom:
 *  • the target is a station with its own servers: its servers are waited for (they themselves may hold finished
 *    work — this is how a cycle closes). A shift does not break the cycle: scheduled servers never exceed the
 *    staff, and all of them can hold finished work (the core behaves the same);
 *  • the target is a pool step: everyone with the skill for it is waited for. A holder who has the skill carries
 *    on themselves — they wait for nobody (a busy room does not count here: the core breaks that cycle itself).
 * A deadlock = a set of holders each of which can only wait for holders from the same set. It is found the same
 * way as the core's `stuckBlocked` detector — as a greatest fixed point, but over the structure rather than the
 * state: a holder stays while it has a wait whose every addressee also stays. A cycle in the remainder is L030.
 * Treated as non-blocking (as in the core): a target without a buffer limit, networks with rules (`rules` change
 * server counts), a pool step with "wait for the owner" dispatch (`dispatch: owner`), a buffer ≥ 1 with patience
 * (a reneging request frees a place), a transit / barrier / sink.
 *
 * This is a NECESSARY condition for a deadlock, not a sufficient one: a run stalls only if everyone in the cycle
 * holds finished work at once. Hence a warning; it does not block the run. Measured on a corpus of 900 networks
 * (seeds 1–10, window 20,000 h): L030 fires on 30 networks; all 9 deadlocks the core detector found on a 1,500 h
 * window are among them; on the long window 12 of the 30 stalled, and on the other 18 no deadlock occurred within
 * that window. The lever, as measured: removing the buffer limit on ANY one step of the cycle — no deadlock on any
 * of the 30; buffer +1 on every step of the cycle — the deadlock remained on 11 of the 12 that stalled (three of
 * them on 10 seeds out of 10).
 *
 * L031: a pool step without a buffer, fed by a pool step that has a holder without the skill for the target, while
 * the person with the skill for the target is shared with the source. The holder's finished request waits for that
 * person behind the whole queue of the source (shared queue ordered by age); with a shift, a queue builds up
 * during off-shift time and the flow barely recovers. Not a deadlock: it is the physics of a zero buffer.
 * Reference network (a bot + person h with a 9–18 shift): buffer of B 0 → 1 → 2 → unlimited — bot.served 2578 →
 * 4488 → 5497 → 6086, wait at A 7.26 → 3.54 → 1.68 → 0.03 (without a shift for h: 5403 → 5468, wait 0.02 → 0.005).
 * Reported only when the shared person has a shift — without one the effect is almost zero (see the figures
 * above) and the finding was noise.
 */
import { poolAgentCore } from './agent.js';
import type { SandboxNet, SandboxStation, SandboxEdge } from './sandbox.js';

export interface BufferProblem {
  code: 'L030_ZERO_BUFFER_CYCLE' | 'L031_POOL_ZERO_BUFFER_SHARED' | 'L032_FORK_ZERO_BUFFER_HANDS';
  /** JSON Pointer into the package — `inputCap` of the first step of the cycle (L030), of the target step (L031) or of the first branch without a buffer (L032) */
  path: string;
  text: string;
  /** steps with a finite buffer where the lever is (L030 — any one of them without a limit; L031 — the target) */
  steps: string[];
}

/** the edge can carry a request: share > 0 for at least someone (overall, by class, by tag) */
const live = (e: SandboxEdge): boolean =>
  e.prob > 0 || Object.values(e.probByClass ?? {}).some((p) => p > 0) || Object.values(e.probByTag ?? {}).some((p) => p > 0);

/** a holder's wait: edge from step `from` → target `to` (finite buffer); `need` — the holders that block it when ALL of them are busy */
interface Wait { from: string; to: string; need: string[] }

const own = (id: string): string => `st:${id}`;
const person = (id: string): string => `r:${id}`;

export function bufferProblems(net: SandboxNet): BufferProblem[] {
  const byId = new Map(net.stations.map((s, i) => [s.id, { s, i }]));
  const people = net.resources ?? [];
  const rules = (net.rules ?? []).length > 0;
  const patience = net.source.patienceMean !== undefined || (net.source.classes ?? []).some((c) => (c as { patienceMean?: unknown }).patienceMean !== undefined)
    || net.stations.some((s) => (s.patienceMean ?? 0) > 0);
  const skilled = (t: string): string[] => people.filter((r) => r.skills[t] !== undefined).map((r) => r.id);
  // texts use the person's label, as in motivation.ts; the id only when there is no label (this text can end up in
  // an anonymised report, and `anonymizeDeep` replaces both)
  const nameOf = (id: string): string => { const r = people.find((q) => q.id === id); return r?.label?.trim() || id; };

  /** who a request from step `from` waits for at target `to`; undefined — it never waits forever (non-blocking) */
  const needOf = (to: string, holderSkills: Record<string, number> | undefined): string[] | undefined => {
    const t = byId.get(to)?.s;
    if (t === undefined || t.inputCap === undefined) return undefined;
    // a reneging request frees a place in a buffer ≥ 1 (not in a zero buffer), as in the core
    if (patience && t.inputCap > 0) return undefined;
    if (t.staffedBy === 'pool') {
      if (t.dispatch?.mode === 'owner') return undefined;
      if (holderSkills !== undefined && holderSkills[to] !== undefined) return undefined; // will carry on themselves
      // nobody has the skill for the target — the wait is forever (this is also error L009); an empty wait adds no edges to a cycle
      return skilled(to).map(person);
    }
    if (rules) return undefined;
    return [own(to)];
  };
  /** where a request goes from a step: edges + the step agent's escalation (a pool agent's escalation is handled below, for its requests only) */
  const targets = (s: SandboxStation): string[] => {
    const out = s.out.filter(live).map((e) => e.to);
    const a = s.agent;
    if (a?.escalateTo !== undefined && (a.escalateShare ?? 0) > 0) out.push(a.escalateTo);
    return out;
  };

  const waits = new Map<string, Wait[]>();
  const add = (h: string, w: Wait): void => { const l = waits.get(h); if (l === undefined) waits.set(h, [w]); else l.push(w); };
  for (const s of net.stations) {
    if (s.staffedBy === 'pool') continue;
    for (const to of targets(s)) {
      // a return to itself (rework) is taken by the server itself — the core does not block here
      if (to === s.id) continue;
      const need = needOf(to, undefined);
      if (need !== undefined) add(own(s.id), { from: s.id, to, need });
    }
  }
  for (const r of people) {
    for (const sid of Object.keys(r.skills)) {
      const s = byId.get(sid)?.s;
      if (s === undefined || s.staffedBy !== 'pool') continue;
      const tos = targets(s);
      const esc = poolAgentCore(r)?.escalateTo;
      if (esc !== undefined) tos.push(esc);
      for (const to of tos) { const need = needOf(to, r.skills); if (need !== undefined) add(person(r.id), { from: sid, to, need }); }
    }
  }

  // greatest fixed point: a holder stays while it has a wait whose every addressee stays
  const alive = new Set(waits.keys());
  const ok = (w: Wait): boolean => w.need.every((n) => alive.has(n));
  for (let changed = true; changed;) {
    changed = false;
    for (const h of [...alive]) if (!(waits.get(h) ?? []).some(ok)) { alive.delete(h); changed = true; }
  }

  const out: BufferProblem[] = [];
  // cycles: strongly connected components of the remainder (holder → its addressees over valid waits); holders that
  // merely feed a cycle are not a cycle
  const adj = (h: string): string[] => [...new Set((waits.get(h) ?? []).filter(ok).flatMap((w) => w.need))];
  const order = [...alive].sort();
  const reach = (from: string): Set<string> => {
    const seen = new Set<string>(); const st = [...adj(from)];
    while (st.length > 0) { const c = st.pop()!; if (seen.has(c)) continue; seen.add(c); st.push(...adj(c)); }
    return seen;
  };
  const R = new Map(order.map((h) => [h, reach(h)]));
  const done = new Set<string>();
  for (const h of order) {
    if (done.has(h) || !R.get(h)!.has(h)) continue;
    const comp = order.filter((x) => R.get(h)!.has(x) && R.get(x)!.has(h));
    for (const x of comp) done.add(x);
    const inComp = new Set(comp);
    const ws = comp.flatMap((x) => (waits.get(x) ?? []).filter((w) => ok(w) && w.need.every((n) => inComp.has(n))).map((w) => ({ x, w })));
    const steps = [...new Set(ws.map(({ w }) => w.to))].sort((a, b) => byId.get(a)!.i - byId.get(b)!.i);
    const who = comp.map((x) => {
      if (x.startsWith('r:')) return `человек «${nameOf(x.slice(2))}»`;
      const st = byId.get(x.slice(3))!.s;
      return `приборы «${st.id}» (${st.servers})`;
    });
    const links = [...new Set(ws.map(({ x, w }) => `${x.startsWith('r:') ? `«${nameOf(x.slice(2))}» с «${w.from}»` : `«${w.from}»`} → «${w.to}»`))];
    const label = (id: string): string => {
      const st = byId.get(id)!.s;
      const who = st.staffedBy === 'pool' ? `шаг пула: ${skilled(id).map((p) => `«${nameOf(p)}»`).join(', ')}` : `свои ×${st.servers}`;
      return `«${id}» (${who}, буфер ${st.inputCap})`;
    };
    out.push({
      code: 'L030_ZERO_BUFFER_CYCLE',
      path: `/model/stations/${byId.get(steps[0]!)!.i}/inputCap`,
      steps,
      text: `круг без места для готового: ${who.join(' и ')} держат готовое и ждут друг друга — ${links.join('; ')}; буфер конечен у ${steps.map(label).join(', ')}. ` +
        `Когда все в круге разом держат готовое, поток встаёт навсегда (тупик; прогон покажет его в предупреждениях). ` +
        `Рычаг: снимите предел буфера у одного из шагов ${steps.map((x) => `«${x}»`).join(' / ')}`,
    });
  }

  // L031: a pool → pool edge without a buffer, with a shared person
  for (const s of net.stations) {
    if (s.staffedBy !== 'pool') continue;
    const viaOut = s.out.filter(live).map((e) => e.to);
    const tos = new Map<string, string[]>(); // target → holders without the skill for it
    for (const r of people) {
      if (r.skills[s.id] === undefined) continue;
      const esc = poolAgentCore(r)?.escalateTo;
      for (const to of [...viaOut, ...(esc !== undefined ? [esc] : [])]) {
        const t = byId.get(to)?.s;
        if (t === undefined || t.staffedBy !== 'pool' || t.inputCap !== 0 || t.dispatch?.mode === 'owner' || r.skills[to] !== undefined) continue;
        const l = tos.get(to); if (l === undefined) tos.set(to, [r.id]); else if (!l.includes(r.id)) l.push(r.id);
      }
    }
    for (const [to, holders] of tos) {
      const shared = people.filter((r) => r.skills[s.id] !== undefined && r.skills[to] !== undefined);
      if (shared.length === 0) continue;
      // only when the shared person has a shift (`staffing`) — without a shift the buffer effect is almost zero
      // (reference network without a shift: wait at A 0.02 → 0.005) and the finding is noise
      const shift = shared.filter((r) => r.staffing !== undefined).map((r) => `«${nameOf(r.id)}»`);
      if (shift.length === 0) continue;
      out.push({
        code: 'L031_POOL_ZERO_BUFFER_SHARED',
        path: `/model/stations/${byId.get(to)!.i}/inputCap`,
        steps: [to],
        text: `«${s.id}» → «${to}» (шаг пула без буфера): ${holders.map((h) => `«${nameOf(h)}»`).join(', ')} держит готовое к «${to}» и ждёт ${shared.map((r) => `«${nameOf(r.id)}»`).join(', ')}, ` +
          `а он(и) же ведёт «${s.id}» — готовое стоит за всей очередью «${s.id}»; ` +
          `у ${shift.join(', ')} смена — за время вне смены очередь копится, и поток почти не лечится`,
      });
    }
  }

  // L032: a fork that will never split. The core splits only if every branch without a buffer (`inputCap: 0`)
  // immediately finds an executor: a pool step — its own person (a hand, under multitasking), a station with its own
  // servers — its own server. If the people (hands) able to do at least one of a set of such branches are fewer
  // than the branches in the set (Hall's condition), or a station receives more branch entries than it has
  // scheduled servers, no assignment ever exists. Same calculation as the core's `forkNeverSplits` (the deadlock
  // detector) — from the structure, without a run.
  const forkById = new Map((net.forks ?? []).map((f) => [f.id, f] as const));
  for (const f of net.forks ?? []) {
    const leaves: SandboxStation[] = [];
    const walk = (id: string, seen: Set<string>): void => {
      const sub = forkById.get(id);
      if (sub !== undefined) { if (!seen.has(id)) { seen.add(id); for (const b of sub.branches) walk(b, seen); } return; }
      const st = byId.get(id)?.s;
      if (st !== undefined) leaves.push(st);
    };
    const seen = new Set([f.id]);
    for (const b of f.branches) walk(b, seen);
    const zero = leaves.filter((st) => st.inputCap === 0); // "wait for the owner" with a finite buffer is forbidden by the core
    const zp = zero.filter((st) => st.staffedBy === 'pool');
    let why: string | null = null;
    let first: SandboxStation | undefined;
    if (zp.length > 0 && zp.length <= 12) {
      for (let mask = 1; mask < 1 << zp.length && why === null; mask++) {
        const sub = zp.filter((_, i) => (mask & (1 << i)) !== 0);
        const ppl = people.filter((r) => sub.some((st) => r.skills[st.id] !== undefined));
        const hands = ppl.reduce((a, r) => a + (r.concurrency ?? 1), 0);
        if (hands < sub.length) {
          const names = [...new Set(sub.map((st) => `«${st.id}»`))].join(', ');
          why = `у ветвей без буфера ${names} людей, умеющих их, ${hands}${ppl.length > 0 ? ` (${ppl.map((r) => `«${nameOf(r.id)}»`).join(', ')})` : ''} — меньше, чем ветвей (${sub.length})`;
          first = sub[0];
        }
      }
    }
    if (why === null && !rules) {
      const cnt = new Map<SandboxStation, number>();
      for (const st of zero) if (st.staffedBy !== 'pool') cnt.set(st, (cnt.get(st) ?? 0) + 1);
      for (const [st, c] of cnt) {
        const mx = Math.max(st.staffing === undefined ? st.servers : 0, ...(st.staffing?.steps ?? []).map((x) => x.servers),
          ...(st.staffing?.breaks ?? []).map((b) => (b as { servers?: number }).servers ?? 0));
        if (c > mx) { why = `у своей станции «${st.id}» без буфера входов ветвей ${c}, а приборов не бывает больше ${mx}`; first = st; break; }
      }
    }
    if (why === null || first === undefined) continue;
    out.push({
      code: 'L032_FORK_ZERO_BUFFER_HANDS',
      path: `/model/stations/${byId.get(first.id)!.i}/inputCap`,
      steps: [...new Set(zero.map((st) => st.id))],
      text: `fork «${f.id}» не расщепит никогда: ${why}. Каждая ветвь без буфера должна начаться в миг расщепления — ` +
        `заявки перед fork встанут навсегда (или источник отбросит все), поток через fork — ноль`,
    });
  }
  return out;
}
