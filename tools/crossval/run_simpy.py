# -*- coding: utf-8 -*-
"""
Runs the SimPy implementation on the shared spec scenarios.json.

Run:     tools/crossval/.venv/Scripts/python.exe tools/crossval/run_simpy.py [--workers N] [--R N]
Output:  tools/crossval/out/simpy_results.json  (per metric, an array of R numbers)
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


def _rep(args):
    sc_id, net, warmup, horizon, seed_py, rep, metrics = args
    r = run_once(net, warmup, horizon, f"{seed_py}|{sc_id}|{rep}")
    return [float(r[m]) for m in metrics]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=5)
    ap.add_argument("--R", type=int, default=None)
    ap.add_argument("--only", default=None, help="прогнать только один сценарий по id")
    ap.add_argument("--out", default="simpy_results.json")
    ap.add_argument("--seed", type=int, default=None)
    a = ap.parse_args()

    spec = json.loads((HERE / "scenarios.json").read_text(encoding="utf-8"))
    if a.only:
        spec["scenarios"] = [s for s in spec["scenarios"] if s["id"] == a.only]
    R = a.R or spec["R"]
    seed_py = a.seed or spec["seed_py"]
    results: dict[str, dict[str, list[float]]] = {}

    t0 = time.time()
    with ProcessPoolExecutor(max_workers=a.workers) as pool:
        for sc in spec["scenarios"]:
            jobs = [
                (sc["id"], sc["net"], sc["warmup"], sc["horizon"], seed_py, r, sc["metrics"])
                for r in range(R)
            ]
            rows = list(pool.map(_rep, jobs, chunksize=4))
            cols = {m: [row[i] for row in rows] for i, m in enumerate(sc["metrics"])}
            results[sc["id"]] = cols
            print(f"  simpy {sc['id']}: R={R} ok  ({time.time() - t0:.0f} c)", flush=True)

    out = HERE / "out"
    out.mkdir(exist_ok=True)
    import simpy

    (out / a.out).write_text(
        json.dumps(
            {"engine": f"simpy {simpy.__version__}", "python": sys.version.split()[0],
             "R": R, "seed": seed_py, "results": results},
            ensure_ascii=False, indent=1,
        ),
        encoding="utf-8",
    )
    print(f"simpy: готово за {time.time() - t0:.0f} с")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
