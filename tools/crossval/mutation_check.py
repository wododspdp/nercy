# -*- coding: utf-8 -*-
"""
MUTATION PROOF of the comparison scheme.

"TS and SimPy agree" is a worthless claim until it is shown that the scheme is able to DISAGREE.
Here defects of the problem statement are injected into the SimPy model one at a time, and we check
that the comparison with the TS engine turns into "РАСХОЖДЕНИЕ" (discrepancy) — on the metrics where it must.

Mutants (each breaks EXACTLY ONE conjunct of the problem statement):
  service+2%      — the mean service time is overstated by 2% (a parametric error);
  lifo            — LIFO discipline instead of FIFO (the number in system does not depend on the
                    discipline, while waits and the tail do: the mutant checks that the metrics catch
                    exactly what they should, not everything at once);
  rework_requeue  — a reworked request joins the TAIL of the queue instead of returning to its own
                    server immediately (exactly the sim.ts subtlety that could lead to modelling
                    "the wrong" system and blaming the difference on the engine);
  no_blocking     — when the receiving node is full, the request is dropped instead of blocking upstream;
  join_any        — the barrier releases the parent on the FIRST arrived branch, not on all of them;
  fork_serial     — branches are traversed sequentially, not in parallel;
  ignore_priority — classes are equalised in priority, the discipline degenerates to pure FIFO
                    (the aggregates must stay in place — Kleinrock's conservation law).

Run: tools/crossval/.venv/Scripts/python.exe tools/crossval/mutation_check.py [--R N]
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from simpy_engine import run_once  # noqa: E402
from stats_util import Welch  # noqa: E402

TOL = 0.10

# mutant -> (scenario, metrics that MUST catch the defect, metrics it must NOT touch)
#
# The split is made BY PHYSICS, not fitted to the result. The key is Little's law:
# under a work-conserving discipline the number in system L(t) does not depend on the service
# order, so L, Lq, ρ, throughput, and with them (via L = λ·W) the MEAN W and Wq are blind to a
# reordering by construction. A discipline defect is visible only in the TAILS (p50/p95).
# Expecting "lifo shifts the mean Wq" would be the author's mistake, not a property of the scheme.
PLAN = [
    # a parametric error: shifts everything that depends on the load
    ("service+2%", "C1_mm1",
     ["A.rho", "A.Lq", "A.Wq", "leadMean"], []),
    # reordering: tails only
    ("lifo", "C1_mm1",
     ["A.WqP95", "leadP95"],
     ["A.rho", "A.Lq", "A.Wq", "Lsystem", "leadMean", "throughput"]),
    # the sim.ts subtlety: the repeat goes to the tail of the queue instead of its own server.
    # The means are blind to it (the same Little's law) — it is caught by the distribution of waits.
    ("rework_requeue", "N2_rework_lognormal",
     ["A.WqP50", "A.WqP95"],
     ["A.rho", "A.Lq", "A.Wq", "Lsystem", "leadMean", "throughput"]),
    # the blocking rule: changes the physics itself, visible everywhere
    ("no_blocking", "N1_tandem_blocking",
     ["throughput", "A.blockedShare", "A.Lq", "leadMean"], []),
    # the barrier rule: maximum replaced by minimum (wait for the FIRST branch, not all).
    # Station utilisation is blind to this — all the work is still done; it is caught exactly by
    # what describes the assembly. Without this mutant a green verdict on F* would be worth nothing.
    ("join_any", "F1_forkjoin_asym",
     ["J.assemblyMean", "leadMean", "leadP95", "Lsystem", "J.Lbarrier"],
     ["A.rho", "B.rho", "A.Wq", "B.Wq", "throughput",
      "J.branchSojournMean[0]", "J.branchSojournMean[1]"]),
    # the most plausible modelling error: branches run sequentially, not in parallel.
    # Total work is the same, ρ is the same — only the assembly time differs (Σ instead of max).
    ("fork_serial", "F2_forkjoin_k2_homog",
     ["J.assemblyMean", "leadMean", "leadP95", "Lsystem"],
     ["A.rho", "throughput"]),
    # the priority rule: classes are equalised, the discipline degenerates to pure FIFO.
    #
    # The split is again by PHYSICS, and here it is especially strict — KLEINROCK'S
    # CONSERVATION LAW. In P1 the classes have THE SAME service, so under any
    # non-preemptive work-conserving discipline the aggregate Wq, Lq, Lsystem, ρ and
    # throughput MUST stay the same — priority creates no capacity, it only
    # redistributes waiting between classes. Hence:
    #   • ONLY the class metrics must catch the defect (VIP speeds up, STD slows down);
    #   • the aggregates must NOT move.
    # A mutant that shifted the aggregate Wq would mean an error in the model, not
    # in the discipline. This checks that the lock looks at priority, not "at everything".
    ("ignore_priority", "P1_priority_equal_service",
     ["A.cls[VIP].Wq", "A.cls[STD].Wq"],
     ["A.rho", "A.Lq", "A.Wq", "Lsystem", "leadMean", "throughput"]),
]


def _rep(args):
    sc_id, net, warmup, horizon, rep, metrics, mutate = args
    r = run_once(net, warmup, horizon, f"mut|{mutate}|{sc_id}|{rep}", mutate)
    return [float(r[m]) for m in metrics]


def run_mutant(pool, sc, R, mutate, metrics):
    jobs = [(sc["id"], sc["net"], sc["warmup"], sc["horizon"], r, metrics, mutate) for r in range(R)]
    rows = list(pool.map(_rep, jobs, chunksize=4))
    return {m: [row[i] for row in rows] for i, m in enumerate(metrics)}


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--R", type=int, default=100)
    ap.add_argument("--workers", type=int, default=5)
    a = ap.parse_args()

    spec = json.loads((HERE / "scenarios.json").read_text(encoding="utf-8"))
    ts = json.loads((HERE / "out" / "ts_results.json").read_text(encoding="utf-8"))
    by_id = {s["id"]: s for s in spec["scenarios"]}

    lines: list[str] = []
    lines.append("# Мутационный пруф схемы сравнения")
    lines.append("")
    lines.append(f"Мутант прогоняется в SimPy при R = {a.R}, сравнивается с эталонным прогоном "
                 f"TS-движка (R = {ts['R']}) тем же тестом Уэлча, что и основная сверка. "
                 "Критерий «поймал» — статистическая значимость (p < 0.05), а не выход за ±10%: "
                 "дефект в 2% обязан быть ЗАМЕЧЕН, даже оставаясь внутри допуска проекта.")
    lines.append("")
    lines.append("| мутант | сценарий | метрика | роль | TS | мутант | Δ, % | p | вне ±10% | итог |")
    lines.append("|---|---|---|---|---|---|---|---|---|---|")

    bad = 0
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=a.workers) as pool:
        for mutate, sc_id, must_catch, must_not in PLAN:
            sc = by_id[sc_id]
            metrics = list(dict.fromkeys(must_catch + must_not))
            missing = [m for m in metrics if m not in sc["metrics"]]
            assert not missing, f"мутант {mutate}: метрик {missing} нет в сценарии {sc_id}"
            cols = run_mutant(pool, sc, a.R, mutate, metrics)
            for m in metrics:
                w = Welch(ts["results"][sc_id][m], cols[m], TOL)
                detected = w.p < 0.05
                expect_catch = m in must_catch
                ok = detected if expect_catch else not detected
                want = "поймать" if expect_catch else "не тронуть"
                if not ok:
                    bad += 1
                lines.append(
                    f"| `{mutate}` | {sc_id} | {m} | {want} | {w.mx:.5g} | {w.my:.5g} | "
                    f"{w.rel * 100:+.2f} | {w.p:.2e} | {'да' if w.p_tost >= 0.05 else 'нет'} | "
                    f"{'✓' if ok else '❌'} |"
                )
            print(f"  мутант {mutate}: {time.time() - t0:.0f} c", flush=True)

    lines.append("")
    if bad:
        lines.append(f"**❌ {bad} проверок мутации не сработали — схема сравнения не доказана.**")
    else:
        lines.append("**✓ Каждый мутант пойман ровно теми метриками, которыми должен, "
                     "и не задел метрики, инвариантные к дефекту. "
                     "Значит зелёный вердикт основной сверки — не следствие слепоты схемы.**")

    out = HERE / "out"
    out.mkdir(exist_ok=True)
    (out / "mutation.md").write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines))
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
