# -*- coding: utf-8 -*-
"""
Self-test of the INTERPRETER (simpy_engine.py) against a separate, canonical SimPy M/M/1 model
written in textbook style (`with resource.request() as req`), without admission and blocking layers.

Why: the interpreter is generic, so it can itself contain an error in the problem statement.
The canonical model is a third code route: if the interpreter disagrees with it on M/M/1,
the interpreter is broken, and the engines are not compared at all.

Run:  .venv/Scripts/python.exe tools/crossval/selftest_canonical.py
"""
from __future__ import annotations

import json
import math
import random
import statistics
import sys
from pathlib import Path

import simpy

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from simpy_engine import run_once  # noqa: E402

LAM, MU = 0.8, 1.0
WARMUP, HORIZON = 2000.0, 22000.0
R = 40


def canonical_mm1(seed: int) -> dict[str, float]:
    """Textbook SimPy M/M/1: one Resource(capacity=1), FIFO, `with request()`."""
    env = simpy.Environment()
    server = simpy.Resource(env, capacity=1)
    rng_a = random.Random(f"canon|{seed}|arr")
    rng_s = random.Random(f"canon|{seed}|svc")
    acc = {"q": 0.0, "b": 0.0, "sys": 0.0, "wsum": 0.0, "n": 0, "dep": 0, "lead": 0.0}

    def clip(a: float, b: float) -> float:
        lo = max(a, WARMUP)
        hi = min(b, HORIZON)
        return hi - lo if hi > lo else 0.0

    def customer(arrive: float):
        with server.request() as req:
            yield req
            start = env.now
            acc["q"] += clip(arrive, start)
            if WARMUP <= start <= HORIZON:
                acc["wsum"] += start - arrive
                acc["n"] += 1
            yield env.timeout(rng_s.expovariate(MU))
            end = env.now
            acc["b"] += clip(start, end)
            acc["sys"] += clip(arrive, end)
            if WARMUP <= end <= HORIZON:
                acc["dep"] += 1
                acc["lead"] += end - arrive

    def source():
        while True:
            yield env.timeout(rng_a.expovariate(LAM))
            env.process(customer(env.now))

    env.process(source())
    env.run(until=HORIZON)
    w = HORIZON - WARMUP
    return {
        "rho": acc["b"] / w,
        "Lq": acc["q"] / w,
        "Wq": acc["wsum"] / acc["n"],
        "Lsystem": acc["sys"] / w,
        "leadMean": acc["lead"] / acc["dep"],
        "throughput": acc["dep"] / w,
    }


def main() -> int:
    spec = json.loads((HERE / "scenarios.json").read_text(encoding="utf-8"))
    sc = next(s for s in spec["scenarios"] if s["id"] == "C1_mm1")

    keys = ["rho", "Lq", "Wq", "Lsystem", "leadMean", "throughput"]
    canon: dict[str, list[float]] = {k: [] for k in keys}
    interp: dict[str, list[float]] = {k: [] for k in keys}
    for r in range(R):
        c = canonical_mm1(r)
        i = run_once(sc["net"], sc["warmup"], sc["horizon"], f"selftest|{r}")
        for k in keys:
            canon[k].append(c[k])
            interp[k].append(i[k] if k in i else i[f"A.{k}"])

    theory = {
        "rho": LAM / MU,
        "Lq": (LAM / MU) ** 2 / (1 - LAM / MU),
        "Wq": (LAM / MU) / (MU - LAM),
        "Lsystem": (LAM / MU) / (1 - LAM / MU),
        "leadMean": 1.0 / (MU - LAM),
        "throughput": LAM,
    }

    print(f"Самопроверка интерпретатора против каноничной SimPy-модели, M/M/1 ρ=0.8, R={R}\n")
    print(f"{'метрика':<12}{'канон':>10}{'интерпр.':>11}{'теория':>10}{'Δ канон-интерп':>16}{'t-стат':>9}")
    bad = 0
    for k in keys:
        mc, mi = statistics.fmean(canon[k]), statistics.fmean(interp[k])
        sc_, si = statistics.stdev(canon[k]), statistics.stdev(interp[k])
        se = math.sqrt(sc_ * sc_ / R + si * si / R)
        t = (mc - mi) / se if se > 0 else 0.0
        rel = (mc - mi) / theory[k] * 100
        print(f"{k:<12}{mc:>10.4f}{mi:>11.4f}{theory[k]:>10.4f}{rel:>15.2f}%{t:>9.2f}")
        if abs(t) > 3.5:
            bad += 1
    print()
    if bad:
        print(f"ПРОВАЛ: {bad} метрик разошлись между интерпретатором и каноничной моделью (|t|>3.5)")
        return 1
    print("OK: интерпретатор и каноничная SimPy-модель статистически неразличимы")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
