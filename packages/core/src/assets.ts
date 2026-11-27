/**
 * SHARED ASSETS: a room, a machine, a vehicle, a lift.
 *
 * Without assets a step occupies exactly one performer — its own server (`servers`) or a person from
 * the pool. In a clinic an appointment needs BOTH a doctor AND a room; in a car workshop a repair needs
 * BOTH a mechanic AND a lift. If there are fewer rooms than doctors, the queue builds up on rooms, and
 * the "one step — one performer" model does not see that at all.
 *
 * This module is the pure part: the asset description and configuration checks. The mechanics of
 * seizing live in `sim.ts`.
 *
 * Design decision: the set is seized AT ONCE and as a whole — an item starts work only when both its
 * performer and one unit of EVERY asset in `needs` are free; it holds them until it leaves the node
 * (together with the performer, including while it stands blocked at the exit) and releases them all
 * at once too. "Hold one, wait for another" never happens — hence there is no seize deadlock either.
 *
 * ⚠ There is no randomness in this module: seizing is deterministic, an asset creates no new RNG streams.
 */
import { validateStaffing, expandBreaks, serversAt, type TimeWindows } from './staffing.js';
import { timeDistProblem, type Dist } from './dist.js';
import type { NetworkCfg, StaffingSchedule, StationCfg } from './sim.js';

export class AssetError extends Error {}

/**
 * A shared asset: a room / machine / vehicle / lift. A unit of capacity is one "place": a room of
 * capacity 2 takes two items at once (two chairs); three lifts are `capacity: 3`.
 */
export interface AssetCfg {
  id: string;
  /** how many items the asset holds at once (integer ≥ 1) */
  capacity: number;
  /**
   * The asset's own schedule: steps as in station shifts, `servers` is how many units are AVAILABLE
   * until `until` (0 — the room is closed). After the last step — 0, as with shifts. Work already
   * started when capacity shrinks is FINISHED (the same law as for shifts: labour does not vanish at
   * 18:00). Without the field — `capacity` around the clock.
   */
  schedule?: StaffingSchedule;
  /**
   * FAILURES. `up` is the time between failures (MTBF is its mean), `down` is the repair time (MTTR).
   * The clock is calendar time: an idle asset fails too (availability A = MTBF/(MTBF+MTTR) does not
   * depend on load). While the asset is down it takes no new work (all units at once), and work IN
   * PROGRESS freezes and is COMPLETED after the repair from where it stopped (preemptive-resume: work
   * done is not lost, the item keeps both the performer and the place). An item that is already done
   * and stands blocked at the exit does not notice the failure — no work remains on it. Each asset has
   * its own RNG stream.
   */
  failure?: { up: Dist; down: Dist };
  /**
   * PLANNED MAINTENANCE — windows over the cycle `period` (`[from, to)`; across the end of the cycle —
   * from > to). Within a window the asset takes no new work; work in progress is FINISHED (maintenance
   * starts once the current work is done — the same law as for shifts). The failure clock keeps running
   * inside a window as usual.
   */
  maintenance?: TimeWindows;
}

/** Asset totals over the observation window. */
export interface AssetMetrics {
  id: string;
  capacity: number;
  /** mean number of units in use (∫used dt / window) */
  usedMean: number;
  /** utilization relative to capacity: usedMean / capacity */
  utilization: number;
  /** MAXIMUM units in use at any moment of the window — the invariant "never above capacity" is checked with it */
  usedMax: number;
  /** mean number of AVAILABLE units (with schedule, failures and maintenance; without them — exactly capacity) */
  availableMean: number;
  /** share of the window when the asset is UP (A); only with `failure` */
  availability?: number;
  /** failures within the window; only with `failure` */
  failures?: number;
  /** share of the window in planned maintenance; only with `maintenance` */
  maintenanceShare?: number;
}

// Weibull and quantile shapes — the same checks as for a step's time (single place: `timeDistProblem`)
const okDist = (d: unknown): boolean => timeDistProblem(d) === undefined;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * Validation of assets and of station references to them. Loud and at start: a station waiting for a
 * non-existent room does not crash — it silently serves no items at all, and that reads as a
 * conclusion about the business.
 */
export function validateAssets(net: NetworkCfg): void {
  const list = net.assets;
  if (list !== undefined && !Array.isArray(list)) throw new AssetError('совместные ресурсы: ожидался массив');
  const nodeIds = new Set(net.nodes.map((n) => n.id));
  const people = new Set((net.resources ?? []).map((r) => r?.id));
  const ids = new Set<string>();
  for (const [i, a] of (list ?? []).entries()) {
    const where = `ресурс-место ${i + 1}${isObj(a) && typeof a['id'] === 'string' && a['id'] !== '' ? ` («${a['id']}»)` : ''}`;
    if (!isObj(a)) throw new AssetError(`${where}: не объект`);
    const c = a as unknown as AssetCfg;
    if (typeof c.id !== 'string' || c.id.trim() === '') throw new AssetError(`${where}: пустой id`);
    if (ids.has(c.id)) throw new AssetError(`${where}: id повторяется`);
    if (nodeIds.has(c.id)) throw new AssetError(`${where}: id совпадает с id узла сети — кабинет это не шаг`);
    if (people.has(c.id)) throw new AssetError(`${where}: id совпадает с id человека из пула`);
    ids.add(c.id);
    if (!Number.isInteger(c.capacity) || c.capacity < 1) throw new AssetError(`${where}: ёмкость ${String(c.capacity)} — нужно целое ≥ 1`);
    if (c.schedule !== undefined) {
      validateStaffing(c.schedule);
      // steps AFTER break expansion (breaks[].servers must not exceed capacity either)
      for (const [k, s] of expandBreaks(c.schedule).steps.entries()) {
        if (s.servers > c.capacity) {
          throw new AssetError(`${where}: расписание, ступень ${k + 1}: доступно ${s.servers} больше ёмкости ${c.capacity}`);
        }
        if (s.presence !== undefined || s.onCall !== undefined) {
          throw new AssetError(`${where}: «на месте» и «по звонку» — свойства человека, не кабинета`);
        }
      }
    }
  }
  for (const a of list ?? []) {
    const where = `ресурс-место «${a.id}»`;
    if (a.failure !== undefined) {
      if (!isObj(a.failure) || !okDist(a.failure.up) || !okDist(a.failure.down)) {
        throw new AssetError(`${where}: поломки — { up: распределение (между поломками), down: распределение (ремонт) } со средним > 0`);
      }
    }
    const m = a.maintenance;
    if (m !== undefined) {
      if (!isObj(m) || !(typeof m.period === 'number' && Number.isFinite(m.period) && m.period > 0) || !Array.isArray(m.windows) || m.windows.length === 0) {
        throw new AssetError(`${where}: обслуживание — { period > 0, windows: [[от, до], …] }`);
      }
      for (const w of m.windows) {
        const ok = Array.isArray(w) && w.length === 2 && w.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= m.period);
        if (!ok || w[0] === w[1]) throw new AssetError(`${where}: окно обслуживания ${JSON.stringify(w)} — пара [от, до] внутри [0, ${m.period}], от ≠ до`);
      }
    }
  }
  const used = new Set<string>();
  for (const n of net.nodes) {
    if (n.kind !== 'station') continue;
    const st = n as StationCfg;
    const needs = st.needs;
    if (needs === undefined) continue;
    if (!Array.isArray(needs)) throw new AssetError(`станция «${st.id}»: needs — список id ресурсов`);
    const seen = new Set<string>();
    for (const id of needs) {
      if (typeof id !== 'string' || !ids.has(id)) throw new AssetError(`станция «${st.id}»: нужен несуществующий ресурс «${String(id)}»`);
      if (seen.has(id)) throw new AssetError(`станция «${st.id}»: ресурс «${id}» указан дважды — по единице каждого`);
      seen.add(id);
      used.add(id);
    }
    // preemption takes the server away from work in progress; what to do with the interrupted item's room is separate physics
    if (st.preemption !== undefined) {
      throw new AssetError(`станция «${st.id}»: совместные ресурсы вместе с вытеснением (preemption) не поддержаны`);
    }
  }
  for (const id of ids) {
    if (!used.has(id)) throw new AssetError(`ресурс-место «${id}»: ни одна станция его не требует (needs) — он был бы молча проигнорирован`);
  }
  const span = heldSpanProblem(net);
  if (span !== null) throw new AssetError(span);
}

/**
 * HOLDING ACROSS A PATH SEGMENT (a step's `keep` / `release`) — checked before the run. null — valid.
 *
 * Shape: `keep` is a subset of the step's own `needs` (only what is seized here can be kept); `release` lists assets
 * that at least one step keeps (otherwise the release would silently do nothing).
 *
 * Deadlock. A step's set is seized atomically, so without holding, "hold one — wait for another" never happens. With
 * holding it can: an item holds a chair and joins the queue of a step that needs a room — while the room is held by
 * an item waiting for the chair. The rule that excludes this entirely: while an item MAY be holding something (graph
 * traversal: at a step's entry — the union over all paths), a step seizes nothing (`needs` is empty). Whatever is
 * needed along the segment is taken at once at the seizing step. Two more bans of the same nature: forking while the
 * item holds something (the parent is suspended with the asset in hand, the branches are new items), and a step with
 * a finite buffer that requires the just-released asset right after the release (the item would stand blocked while
 * holding what the target is waiting for).
 */
export function heldSpanProblem(net: NetworkCfg): string | null {
  const stations = new Map<string, StationCfg>();
  for (const n of net.nodes) if (n.kind === 'station') stations.set(n.id, n as StationCfg);
  const kept = new Set<string>();
  for (const st of stations.values()) {
    if (st.keep === undefined && st.release === undefined) continue;
    if (st.keep !== undefined) {
      if (!Array.isArray(st.keep) || st.keep.some((x) => typeof x !== 'string')) return `станция «${st.id}»: keep — список id ресурсов`;
      for (const id of st.keep) {
        if (!(st.needs ?? []).includes(id)) return `станция «${st.id}»: держать (keep) «${id}» можно только то, что шаг берёт (needs) — добавьте «${id}» в needs`;
        // keeping and releasing on the same step is pointless and breaks handing the place over together with the item
        if ((st.release ?? []).includes(id)) return `станция «${st.id}»: «${id}» и держится (keep), и отдаётся (release) на одном шаге — уберите оба (без них место и так уходит с заявкой)`;
        kept.add(id);
      }
    }
  }
  for (const st of stations.values()) {
    if (st.release === undefined) continue;
    if (!Array.isArray(st.release) || st.release.some((x) => typeof x !== 'string')) return `станция «${st.id}»: release — список id ресурсов`;
    for (const id of st.release) {
      if (!kept.has(id)) return `станция «${st.id}»: отдать (release) «${id}» — ни один шаг его не держит (keep); отдача ничего бы не сделала`;
    }
  }
  if (kept.size === 0) return null;
  // a pool agent moves an item past `out` — rework (to the same step) and escalation (to `escalateTo`); without
  // these edges the traversal would miss a re-seize of a held asset and "hold one — wait for another" at the escalation step
  const agentEdges = new Map<string, string[]>();
  for (const r of net.resources ?? []) {
    const ag = r.agent;
    if (ag === undefined) continue;
    for (const s of Object.keys(r.skills ?? {})) {
      const list = agentEdges.get(s) ?? [];
      if ((ag.reworkShare ?? 0) > 0) list.push(s);
      if ((ag.escalateShare ?? 0) > 0 && ag.escalateTo !== undefined) list.push(ag.escalateTo);
      agentEdges.set(s, list);
    }
  }
  // traversal: what an item MAY hold at a node's entry (union over paths); a node is revisited only if the set grew
  const succ = (id: string): Array<{ to: string; fresh: boolean }> => {
    const n = net.nodes.find((x) => x.id === id);
    if (n === undefined) return [];
    if (n.kind === 'station') return [...n.out.map((e) => e.to), ...(agentEdges.get(id) ?? [])].map((to) => ({ to, fresh: false }));
    if (n.kind === 'transit') return n.out.map((e) => ({ to: e.to, fresh: false }));
    if (n.kind === 'join') return n.out.map((e) => ({ to: e.to, fresh: true })); // the parent: whether it held anything — see the ban at fork
    if (n.kind === 'fork') return n.branches.map((b) => ({ to: b, fresh: true })); // branches are new items
    return [];
  };
  const holdIn = new Map<string, Map<string, string>>(); // node → asset → step where it was seized (for the message text)
  const work: string[] = [];
  const reach = (to: string, held: Map<string, string>): void => {
    let cur = holdIn.get(to);
    let grew = cur === undefined;
    if (cur === undefined) { cur = new Map(); holdIn.set(to, cur); }
    for (const [a, from] of held) if (!cur.has(a)) { cur.set(a, from); grew = true; }
    if (grew) work.push(to);
  };
  for (const n of net.nodes) if (n.kind === 'source') reach(n.route, new Map());
  while (work.length > 0) {
    const id = work.pop()!;
    const held = holdIn.get(id)!;
    const n = net.nodes.find((x) => x.id === id);
    if (n === undefined) continue;
    const words = (): string => [...held].map(([a, from]) => `«${a}» (взят на «${from}»)`).join(', ');
    if (n.kind === 'fork' && held.size > 0) {
      return `расщепление «${id}»: заявка может держать ${words()} — расщеплять, держа ресурс, пока нельзя; отдайте его до расщепления (release) или держите внутри ветви`;
    }
    // a batch waits for `size` items — those holding all the places would wait for a third that cannot get a place
    if (n.kind === 'transit' && held.size > 0 && n.batch !== undefined && n.batch.timeout === undefined && n.batch.period === undefined) {
      return `дорога «${id}» собирает партию (batch) без таймаута и расписания, а заявка может держать ${words()} — `
        + 'держащие все места ждали бы партию, которую не собрать; задайте batch.timeout или period, или отдайте место до дороги';
    }
    let out = held;
    if (n.kind === 'station') {
      const st = n as StationCfg;
      if (held.size > 0 && (st.needs?.length ?? 0) > 0) {
        return `станция «${id}» берёт ${st.needs!.map((x) => `«${x}»`).join(', ')}, а заявка уже может держать ${words()} — «держу одно, жду другое» может встать тупиком; `
          + 'берите всё нужное на отрезке сразу на шаге захвата (needs + keep там) или отдайте удержание раньше (release)';
      }
      out = new Map(held);
      for (const a of st.keep ?? []) out.set(a, id);
      for (const a of st.release ?? []) out.delete(a);
      // right after the release comes a finite-buffer step that needs the released asset: the item would stand there holding what that step waits for
      for (const a of st.release ?? []) {
        if (!held.has(a)) continue;
        // nearest steps — also through transits and forks (a fork accepts only if all its branches accept)
        const seen = new Set<string>();
        const front = st.out.map((e) => e.to);
        while (front.length > 0) {
          const to = front.pop()!;
          if (seen.has(to)) continue;
          seen.add(to);
          const nx = stations.get(to);
          if (nx !== undefined) {
            if (nx.inputCap !== undefined && (nx.needs ?? []).includes(a)) {
              return `станция «${to}» (буфер ${nx.inputCap}) сразу после отдачи «${a}» на «${id}» снова требует «${a}» — заявка встала бы, держа то, чего ждёт шаг; `
                + `держите «${a}» до «${to}» (release там) или снимите предел буфера`;
            }
            continue;
          }
          const m = net.nodes.find((x) => x.id === to);
          if (m?.kind === 'transit') front.push(...m.out.map((e) => e.to));
          else if (m?.kind === 'fork') front.push(...m.branches);
        }
      }
    }
    for (const { to, fresh } of succ(id)) reach(to, fresh ? new Map() : out);
  }
  return null;
}

/** The nearest window boundary (opening or closing) strictly after `t`. */
export function nextWindowEdge(w: TimeWindows, t: number): number {
  let x = t % w.period;
  if (x < 0) x += w.period;
  const base = t - x;
  let best = Infinity;
  let first = Infinity;
  for (const pair of w.windows) {
    for (const e of pair) {
      const c = e % w.period;
      if (c > x && c < best) best = c;
      if (c < first) first = c;
    }
  }
  return Number.isFinite(best) ? base + best : base + w.period + first;
}

/** Asset units per schedule at time `t` (without a schedule — the capacity). */
export function assetUnitsAt(a: AssetCfg, t: number): number {
  return a.schedule === undefined ? a.capacity : serversAt(a.schedule, t);
}
