# -*- coding: utf-8 -*-
"""
An INDEPENDENT implementation of the same model on SimPy 4.

What is independent of packages/core here:
  * the event scheduler and event queue — SimPy (simpy.core.Environment, heapq by (time, priority, eid));
  * the discipline of waiting for a server and for admission slots — simpy.Resource (FIFO by request queue);
  * the RNG — Mersenne Twister from random.Random (TS uses mulberry32 + an FNV-like hashSeed);
  * normal variate generation — ratio-of-uniforms from random.normalvariate (TS uses Box–Muller);
  * metric accounting — summing clipped INTERVALS per entity
    (TS integrates counters over events). Mathematically ∫count·dt = Σ interval lengths,
    but the arithmetic and the summation order differ.

What is deliberately THE SAME (otherwise we would compare different systems, not different implementations):
  * admission to a node ⟺ busy+blocked+queue < servers+inputCap;
  * blocking-after-service: the server holds the finished entity; it does not count as busy, it counts as blocked;
  * self-loop (rework) — the entity immediately re-occupies its own server (wait=0) and does not join the queue;
  * observation window [warmup, horizon], Wq by service STARTS inside the window;
  * the first arrival is at t = sample(interarrival).

Fork/join. The barrier is implemented COMPLETELY differently from TS: there — "synchronisation groups"
with a manual counter of arrived branches; here — a separate SimPy process per branch and the
parent waiting on a `simpy.Event`. A different mechanism, the same problem statement:
  * the fork is instantaneous, k branches start at the same moment;
  * the parent is SUSPENDED and stays in the system → Lsystem and Little's law are computed
    OVER PARENTS; branches are not part of Lsystem;
  * the barrier releases the parent when `require` branches have arrived (all by default);
  * late branches still RUN TO COMPLETION (occupy servers) but do not delay the parent;
  * `assemblyMean` = mean of (t_release − t_fork); `Lbarrier` = ∫(branches at the barrier)dt / window.
The scope of the check is deliberately limited: branch stations must have infinite capacity.
A fork into a FULL branch buffer is about admission atomicity, and there the two implementations would
model different systems (SimPy reserves the slot through the request queue, TS re-checks atomically).
Silently mixing that with the barrier check would yield an "engine discrepancy" where it is the
problem statement that differs. Capacity on a branch ⇒ a loud refusal, not a silent model substitution.
"""
from __future__ import annotations

import math
import random
from typing import Any, Callable

import simpy

INF_CAP = 10**9  # simpy.Resource needs a finite capacity; orders of magnitude above any conceivable WIP


# ─────────────────────────── distributions ───────────────────────────

def make_sampler(d: dict, rng: random.Random) -> Callable[[], float]:
    """The same three distributions as in packages/core/src/dist.ts, with the same parametrisation
    (mean, cv). The generation algorithms are Python's own, not ported."""
    kind = d["kind"]
    if kind == "deterministic":
        m = float(d["mean"])
        return lambda: m
    if kind == "exponential":
        m = float(d["mean"])
        return lambda: rng.expovariate(1.0 / m)
    if kind == "lognormal":
        cv = float(d["cv"])
        m = float(d["mean"])
        if cv <= 0:
            return lambda: m
        s2 = math.log(1.0 + cv * cv)
        mu = math.log(m) - s2 / 2.0
        sigma = math.sqrt(s2)
        return lambda: rng.lognormvariate(mu, sigma)
    raise ValueError(f"simpy_engine: неизвестное распределение {d!r}")


def quantile_sorted(xs: list[float], q: float) -> float:
    """Literally the same interpolation as in sim.ts::quantileSorted — otherwise p95 would differ
    by the quantile definition, not by the physics."""
    n = len(xs)
    if n == 0:
        return float("nan")
    if n == 1:
        return xs[0]
    pos = (n - 1) * q
    lo = math.floor(pos)
    hi = math.ceil(pos)
    frac = pos - lo
    return xs[lo] * (1 - frac) + xs[hi] * frac


# ─────────────────────────── nodes ───────────────────────────

# ─────────────────────────── mutants (for mutation_check.py only) ───────────────────────────
# A green cross-validation verdict is worth nothing if the scheme cannot catch a real
# discrepancy. `mutate` deliberately breaks ONE rule of the problem statement at a time;
# mutation_check.py checks that the harness reports a DISCREPANCY on each mutant. In a normal run mutate=None.
MUTANTS = ("service+2%", "lifo", "rework_requeue", "no_blocking", "join_any", "fork_serial",
           "ignore_priority")


class Station:
    __slots__ = (
        "sid", "c", "cap", "K", "admission", "servers", "svc", "out",
        "queue_int", "busy_int", "blocked_int", "waits", "wait_sum", "served",
        "svc_cls", "waits_cls", "wait_sum_cls", "served_cls",
    )

    def __init__(self, env: simpy.Environment, cfg: dict, rng_svc: random.Random,
                 mutate: str | None = None, class_order: list[dict] | None = None,
                 seed_key: str = ""):
        self.sid: str = cfg["id"]
        self.c: int = int(cfg["servers"])
        cap = cfg.get("inputCap")
        self.cap = math.inf if cap is None else int(cap)
        self.K = INF_CAP if self.cap is math.inf else self.c + int(self.cap)
        self.admission = simpy.Resource(env, capacity=self.K)
        # PriorityResource is needed by two modes at once:
        #  * the LIFO mutant (priority = −now → "last in, first served");
        #  * request classes (priority = class rank → non-preemptive Cobham).
        # Both use ONE SimPy mechanism, but never at the same time (see Sim.__init__).
        self.servers = (
            simpy.PriorityResource(env, capacity=self.c)
            if (mutate == "lifo" or class_order) else simpy.Resource(env, capacity=self.c)
        )
        base = make_sampler(cfg["service"], rng_svc)
        self.svc = (lambda: base() * 1.02) if mutate == "service+2%" else base
        # a class may have ITS OWN service distribution; without one — the station's
        self.svc_cls: list[Callable[[], float]] = []
        if class_order:
            for k, c in enumerate(class_order):
                if c.get("service") is None:
                    self.svc_cls.append(self.svc)
                    continue
                s = make_sampler(c["service"], random.Random(f"{seed_key}|{self.sid}|svc|{c['id']}"))
                self.svc_cls.append((lambda s=s: s() * 1.02) if mutate == "service+2%" else s)
        self.out: list[dict] = cfg["out"]
        self.queue_int = 0.0
        self.busy_int = 0.0
        self.blocked_int = 0.0
        self.waits: list[float] = []
        self.wait_sum = 0.0
        self.served = 0
        n = len(class_order) if class_order else 0
        self.waits_cls: list[list[float]] = [[] for _ in range(n)]
        self.wait_sum_cls: list[float] = [0.0] * n
        self.served_cls: list[int] = [0] * n

    def accepting(self) -> bool:
        """busy+blocked+queue < servers+inputCap. In simpy.Resource terms this is exactly
        "an admission slot is free and nobody is claiming it"."""
        return self.admission.count < self.admission.capacity and not self.admission.queue


class JoinAcc:
    """Accumulators of one barrier. Times are collected as INTERVALS (like everything in this
    harness), not by integrating a counter over events — that is the different arithmetic."""
    __slots__ = ("jid", "require", "assembled", "absorbed", "late",
                 "assembly_sum", "sojourn_sum", "sojourn_n", "waiting_int")

    def __init__(self, cfg: dict):
        self.jid: str = cfg["id"]
        self.require = cfg.get("require")
        self.assembled = 0
        self.absorbed = 0
        self.late = 0
        self.assembly_sum = 0.0
        self.sojourn_sum: dict[int, float] = {}
        self.sojourn_n: dict[int, int] = {}
        self.waiting_int = 0.0


class Sim:
    def __init__(self, net: dict, warmup: float, horizon: float, seed_key: str, mutate: str | None = None):
        if mutate is not None and mutate not in MUTANTS:
            raise ValueError(f"simpy_engine: неизвестный мутант {mutate!r}")
        self.mutate = mutate
        self.env = simpy.Environment()
        self.warmup = float(warmup)
        self.horizon = float(horizon)
        self.window = self.horizon - self.warmup
        self.stations: dict[str, Station] = {}
        self.sinks: set[str] = set()
        self.sources: list[dict] = []
        self.route_rng: dict[str, random.Random] = {}
        self.arr_sampler: dict[str, Callable[[], float]] = {}
        self.forks: dict[str, dict] = {}
        self.joins: dict[str, JoinAcc] = {}

        # ── REQUEST CLASSES ───────────────────────────────────────────────
        # Problem statement (not a port of the code): the input is split into classes by shares;
        # the discipline is NON-PREEMPTIVE priority (Cobham): between classes by
        # importance (lower `priority` = more important), FIFO WITHIN a class, and
        # service once started is never interrupted.
        src_cls = [n for n in net["nodes"] if n["kind"] == "source" and n.get("classes")]
        if len(src_cls) > 1:
            raise ValueError("simpy_engine: классы более чем у одного источника — вне области сверки")
        self.class_order: list[dict] = []
        self.class_cum: list[float] = []
        if src_cls:
            if mutate == "lifo":
                raise ValueError("simpy_engine: мутант lifo несовместим с классами (обе роли — приоритет ресурса)")
            # order of IMPORTANCE; ties — by declaration order (stable sort)
            self.class_order = sorted(src_cls[0]["classes"], key=lambda c: c["priority"])
            tot = sum(float(c["share"]) for c in self.class_order)
            if tot <= 0:
                raise ValueError("simpy_engine: сумма долей классов не положительна")
            acc = 0.0
            for c in self.class_order:
                acc += float(c["share"]) / tot
                self.class_cum.append(acc)
            self.class_cum[-1] = 1.0        # guard against accumulated rounding error
        # A SEPARATE RNG stream for class selection — not mixed with arrivals
        self.class_rng = random.Random(f"{seed_key}|{src_cls[0]['id'] if src_cls else '-'}|class")

        for node in net["nodes"]:
            k = node["kind"]
            if k == "station":
                self.stations[node["id"]] = Station(
                    self.env, node, random.Random(f"{seed_key}|{node['id']}|service"), mutate,
                    self.class_order, seed_key
                )
                self.route_rng[node["id"]] = random.Random(f"{seed_key}|{node['id']}|route")
            elif k == "sink":
                self.sinks.add(node["id"])
            elif k == "fork":
                self.forks[node["id"]] = node
            elif k == "join":
                self.joins[node["id"]] = JoinAcc(node)
            elif k == "source":
                self.sources.append(node)
                self.arr_sampler[node["id"]] = make_sampler(
                    node["interarrival"], random.Random(f"{seed_key}|{node['id']}|arr")
                )
            else:
                raise ValueError(f"simpy_engine: узел kind={k!r} в кросс-валидации не поддержан")

        self.join_cfg = {n["id"]: n for n in net["nodes"] if n["kind"] == "join"}
        for fid, f in self.forks.items():
            for b in f["branches"]:
                if b not in self.stations:
                    raise ValueError(f"simpy_engine: ветвь fork'а {fid!r} → {b!r}: нужна станция")
                if self.stations[b].cap is not math.inf:
                    raise ValueError(
                        f"simpy_engine: у ветви {b!r} задана inputCap — вне области сверки Ф27 "
                        f"(см. шапку модуля: атомарность приёма в fork две реализации моделируют "
                        f"по-разному, и это была бы разница постановок, а не движков)"
                    )

        # aggregates
        self.departures = 0
        self.lead_times: list[float] = []
        self.arrivals = 0
        self.dropped = 0
        self.in_system_int = 0.0
        self.live_entry: dict[int, float] = {}   # entities that have not left yet
        # OPEN intervals at the horizon: eid -> (station, kind, start).
        # Without them an entity stuck in a queue/service/blocking at the horizon would not
        # contribute to Lq/rho/blockedShare, while sim.ts integrates counters UP TO the horizon.
        # That would be a systematic underestimate by the harness, not an engine discrepancy.
        self.open_iv: dict[int, tuple[Station, str, float]] = {}
        self._next_id = 1
        # barriers that still have unresolved branches at the horizon
        self._open_barriers: list[tuple[JoinAcc, dict]] = []

    # ── clip an interval to the observation window ──
    def clip(self, a: float, b: float) -> float:
        lo = a if a > self.warmup else self.warmup
        hi = b if b < self.horizon else self.horizon
        return hi - lo if hi > lo else 0.0

    def in_window(self, t: float) -> bool:
        return self.warmup <= t <= self.horizon

    # ── routing: a single edge — no RNG call (as in sim.ts::routeFrom) ──
    def route_from(self, st: Station) -> dict:
        out = st.out
        if len(out) == 1:
            return out[0]
        u = self.route_rng[st.sid].random()
        acc = 0.0
        for o in out:
            acc += o["prob"]
            if u < acc:
                return o
        return out[-1]

    # ── source process ──
    def source_proc(self, src: dict):
        env = self.env
        smp = self.arr_sampler[src["id"]]
        limit = src.get("limit")
        made = 0
        to_fork = src["route"] in self.forks
        target = None if to_fork else self.stations[src["route"]]
        while True:
            yield env.timeout(smp())
            if limit is not None and made >= limit:
                continue
            made += 1
            t = env.now
            if self.in_window(t):
                self.arrivals += 1
            if to_fork:
                # the fork is instantaneous and (within the checked scope) always admits
                eid = self._next_id
                self._next_id += 1
                self.live_entry[eid] = t
                env.process(self.fj_parent_proc(eid, t, self.forks[src["route"]]))
                continue
            req = target.admission.request()
            if not req.triggered:
                # the node does not admit — a loss at the input (the source is NOT blocked)
                req.cancel()
                if self.in_window(t):
                    self.dropped += 1
                continue
            eid = self._next_id
            self._next_id += 1
            self.live_entry[eid] = t
            env.process(self.entity_proc(eid, t, target, req, self.draw_class()))

    def draw_class(self) -> int | None:
        """Draws a class by cumulative shares. `None` — the network has no classes."""
        if not self.class_order:
            return None
        u = self.class_rng.random()
        for k, cum in enumerate(self.class_cum):
            if u < cum:
                return k
        return len(self.class_order) - 1

    # ── barrier ──────────────────────────────────────────────────────────
    def resolve_join(self, start: str) -> str:
        """Which barrier collects the branch that starts at node `start`. Walks forward to the
        first join — the same rule as the static check of the TS engine."""
        seen: set[str] = set()
        stack = [start]
        while stack:
            cur = stack.pop()
            if cur in seen:
                continue
            seen.add(cur)
            if cur in self.joins:
                return cur
            if cur in self.stations:
                for e in self.stations[cur].out:
                    stack.append(e["to"])
                continue
            raise ValueError(f"simpy_engine: ветвь {start!r} уходит в {cur!r} мимо барьера")
        raise ValueError(f"simpy_engine: у ветви {start!r} нет барьера")

    def fj_parent_proc(self, eid: int, entry_t: float, fork: dict):
        """Parent: splits, waits for `require` branches at the barrier, leaves to the sink.
        The parent itself occupies NEITHER a server NOR an admission slot — it is suspended."""
        env = self.env
        branches = fork["branches"]
        k = len(branches)
        jid = self.resolve_join(branches[0])
        for b in branches[1:]:
            if self.resolve_join(b) != jid:
                raise ValueError(f"simpy_engine: ветви fork'а {fork['id']!r} ведут на разные барьеры")
        acc = self.joins[jid]
        req = k if acc.require is None else min(int(acc.require), k)
        if self.mutate == "join_any":
            req = 1  # mutant: the barrier releases on the FIRST branch (maximum replaced by minimum)
        t_fork = env.now
        gate = env.event()
        state = {"arrived": 0, "released": False, "parked": []}

        def on_branch_arrive(index: int) -> None:
            t = env.now
            acc.absorbed += 1
            if self.in_window(t):
                acc.sojourn_sum[index] = acc.sojourn_sum.get(index, 0.0) + (t - t_fork)
                acc.sojourn_n[index] = acc.sojourn_n.get(index, 0) + 1
            if state["released"]:
                if self.in_window(t):
                    acc.late += 1
                return
            state["arrived"] += 1
            state["parked"].append(t)
            if state["arrived"] >= req:
                state["released"] = True
                # ∫(branches at the barrier)dt = Σ lengths of the intervals "arrived … parent released"
                for at in state["parked"]:
                    acc.waiting_int += self.clip(at, t)
                state["parked"].clear()
                if self.in_window(t):
                    acc.assembled += 1
                    acc.assembly_sum += t - t_fork
                gate.succeed()

        # register BEFORE waiting: if the parent never assembled by the horizon, the
        # branches standing at the barrier must contribute to Lbarrier — otherwise the harness
        # would systematically understate the barrier WIP against TS, which integrates a counter
        self._open_barriers.append((acc, state))
        if self.mutate == "fork_serial":
            # mutant: branches run SEQUENTIALLY, not in parallel. The most plausible
            # modelling error: total work is the same, station ρ is the same, but assembly
            # time becomes Σ instead of max. The scheme MUST catch this.
            for i, b in enumerate(branches):
                yield env.process(self.fj_branch_proc(b, jid, i, on_branch_arrive))
        else:
            for i, b in enumerate(branches):
                env.process(self.fj_branch_proc(b, jid, i, on_branch_arrive))
        yield gate
        t_end = env.now
        self.in_system_int += self.clip(entry_t, t_end)
        del self.live_entry[eid]
        if self.in_window(t_end):
            self.departures += 1
            self.lead_times.append(t_end - entry_t)

    def fj_branch_proc(self, node_id: str, jid: str, index: int, on_arrive):
        """Branch: a normal pass through stations (including the rework self-loop) up to the barrier.
        Branches have no capacity by definition, so blocking cannot happen here."""
        env = self.env
        st = self.stations[node_id]
        while True:
            t_arrive = env.now
            sreq = st.servers.request()
            if not sreq.triggered:
                yield sreq
            t_start = env.now
            if t_start > t_arrive:
                st.queue_int += self.clip(t_arrive, t_start)
            if self.in_window(t_start):
                w = t_start - t_arrive
                st.waits.append(w)
                st.wait_sum += w
                st.served += 1
            while True:
                yield env.timeout(st.svc())
                t_end = env.now
                st.busy_int += self.clip(t_start, t_end)
                edge = self.route_from(st)
                if edge["to"] != st.sid:
                    break
                if self.in_window(t_end):
                    st.waits.append(0.0)
                    st.served += 1
                t_start = t_end
            st.servers.release(sreq)
            nxt = edge["to"]
            if nxt == jid:
                on_arrive(index)
                return
            if nxt in self.stations:
                st = self.stations[nxt]
                continue
            raise ValueError(f"simpy_engine: ветвь ушла из {st.sid!r} в {nxt!r} — не станция и не барьер {jid!r}")

    # ── entity process ──
    def entity_proc(self, eid: int, entry_t: float, st: Station, adm_req, cls: int | None = None):
        env = self.env
        cur_adm = adm_req
        while True:
            t_arrive = env.now
            self.open_iv[eid] = (st, "queue", t_arrive)
            if self.mutate == "lifo":
                sreq = st.servers.request(priority=-env.now)
            elif cls is not None:
                # NON-PREEMPTIVE priority: the SimPy request key is (priority, time),
                # i.e. between classes by importance, and within a class by time = FIFO.
                # The ignore_priority mutant equalises the classes → pure FIFO.
                sreq = st.servers.request(priority=0 if self.mutate == "ignore_priority" else cls)
            else:
                sreq = st.servers.request()
            if not sreq.triggered:
                yield sreq
            t_start = env.now
            if t_start > t_arrive:
                st.queue_int += self.clip(t_arrive, t_start)
            if self.in_window(t_start):
                w = t_start - t_arrive
                st.waits.append(w)
                st.wait_sum += w
                st.served += 1
                if cls is not None:
                    st.waits_cls[cls].append(w)
                    st.wait_sum_cls[cls] += w
                    st.served_cls[cls] += 1

            sampler = st.svc_cls[cls] if (cls is not None and st.svc_cls) else st.svc

            # service (+ immediate repeats on a self-loop; the server is not released)
            while True:
                self.open_iv[eid] = (st, "busy", t_start)
                yield env.timeout(sampler())
                t_end = env.now
                st.busy_int += self.clip(t_start, t_end)
                edge = self.route_from(st)
                if edge["to"] != st.sid:
                    break
                if self.mutate == "rework_requeue":
                    break                       # mutant: goes to the TAIL of the queue, not to its own server
                # rework onto itself: the same server, zero wait (sim.ts behaviour)
                if self.in_window(t_end):
                    st.waits.append(0.0)
                    st.served += 1
                    if cls is not None:
                        st.waits_cls[cls].append(0.0)
                        st.served_cls[cls] += 1
                t_start = t_end

            nxt = edge["to"]
            if nxt == st.sid:                   # reachable only under the rework_requeue mutant
                st.servers.release(sreq)
                continue
            if nxt in self.sinks:
                st.servers.release(sreq)
                st.admission.release(cur_adm)
                self.in_system_int += self.clip(entry_t, t_end)
                del self.live_entry[eid]
                self.open_iv.pop(eid, None)
                if self.in_window(t_end):
                    self.departures += 1
                    self.lead_times.append(t_end - entry_t)
                return

            nst = self.stations[nxt]
            nadm = nst.admission.request()
            if not nadm.triggered and self.mutate == "no_blocking":
                # mutant: the request is dropped instead of blocking upstream
                nadm.cancel()
                st.servers.release(sreq)
                st.admission.release(cur_adm)
                self.in_system_int += self.clip(entry_t, t_end)
                del self.live_entry[eid]
                self.open_iv.pop(eid, None)
                return
            if not nadm.triggered:
                self.open_iv[eid] = (st, "blocked", t_end)
                yield nadm                              # the server st is BLOCKED all this time
                st.blocked_int += self.clip(t_end, env.now)
            st.servers.release(sreq)
            st.admission.release(cur_adm)
            cur_adm = nadm
            st = nst

    # ── run ──
    def run(self) -> dict[str, Any]:
        for s in self.sources:
            self.env.process(self.source_proc(s))
        self.env.run(until=self.horizon)

        # entities still in the system at the horizon also contribute to L (as in sim.ts)
        for entry_t in self.live_entry.values():
            self.in_system_int += self.clip(entry_t, self.horizon)
        # ...and so do their open waiting/service/blocking intervals
        for eid, (st, kind, t0) in self.open_iv.items():
            if eid not in self.live_entry:
                continue
            d = self.clip(t0, self.horizon)
            if d <= 0.0:
                continue
            if kind == "queue":
                st.queue_int += d
            elif kind == "busy":
                st.busy_int += d
            else:
                st.blocked_int += d

        # branches stuck at the barrier at the horizon
        for acc, state in self._open_barriers:
            if state["released"]:
                continue
            for at in state["parked"]:
                acc.waiting_int += self.clip(at, self.horizon)

        lead_sorted = sorted(self.lead_times)
        out: dict[str, Any] = {
            "throughput": self.departures / self.window,
            "departures": self.departures,
            "leadMean": (sum(self.lead_times) / len(self.lead_times)) if self.lead_times else 0.0,
            "leadP50": quantile_sorted(lead_sorted, 0.5),
            "leadP95": quantile_sorted(lead_sorted, 0.95),
            "Lsystem": self.in_system_int / self.window,
            "arrivals": self.arrivals,
            "dropped": self.dropped,
            "lossFraction": (self.dropped / self.arrivals) if self.arrivals else 0.0,
        }
        for sid, st in self.stations.items():
            ws = sorted(st.waits)
            out[f"{sid}.rho"] = st.busy_int / (st.c * self.window)
            out[f"{sid}.Lq"] = st.queue_int / self.window
            out[f"{sid}.Wq"] = (st.wait_sum / len(st.waits)) if st.waits else 0.0
            out[f"{sid}.WqP50"] = quantile_sorted(ws, 0.5)
            out[f"{sid}.WqP95"] = quantile_sorted(ws, 0.95)
            out[f"{sid}.blockedShare"] = st.blocked_int / (st.c * self.window)
            out[f"{sid}.delayContribution"] = st.wait_sum
            out[f"{sid}.served"] = st.served
            # PER-CLASS metrics — the same keys as in the TS runner
            for k, c in enumerate(self.class_order):
                ws_c = sorted(st.waits_cls[k])
                n_c = len(ws_c)
                out[f"{sid}.cls[{c['id']}].Wq"] = (st.wait_sum_cls[k] / n_c) if n_c else float("nan")
                out[f"{sid}.cls[{c['id']}].WqP95"] = quantile_sorted(ws_c, 0.95)
                out[f"{sid}.cls[{c['id']}].served"] = st.served_cls[k]
        # barrier metrics — the same keys as in the TS runner
        for jid, acc in self.joins.items():
            out[f"{jid}.assembled"] = acc.assembled
            out[f"{jid}.branchesAbsorbed"] = acc.absorbed
            out[f"{jid}.lateBranches"] = acc.late
            out[f"{jid}.assemblyMean"] = (acc.assembly_sum / acc.assembled) if acc.assembled else 0.0
            out[f"{jid}.Lbarrier"] = acc.waiting_int / self.window
            for i in sorted(acc.sojourn_n):
                out[f"{jid}.branchSojournMean[{i}]"] = acc.sojourn_sum[i] / acc.sojourn_n[i]
        return out


def run_once(net: dict, warmup: float, horizon: float, seed_key: str,
             mutate: str | None = None) -> dict[str, Any]:
    return Sim(net, warmup, horizon, seed_key, mutate).run()
