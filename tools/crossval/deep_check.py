# -*- coding: utf-8 -*-
"""
In-depth check of ONE scenario: a large R + an INDEPENDENT pair of seeds.

Why a separate step. With 60 metrics and α=0.05 a few "significant" differences will appear
by multiplicity alone, and a metric with a large relative variance (for example, the median
of a quantity with a probability atom at zero) is not resolved at R=200 at all.
The only way to tell "found a shift" from "caught noise" is to repeat on other seeds:
a real shift reproduces with the same sign, noise does not.

Run:
  tools/crossval/.venv/Scripts/python.exe tools/crossval/deep_check.py N2_rework_lognormal --R 4000
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))
from simpy_engine import run_once  # noqa: E402
from stats_util import Welch  # noqa: E402

SEED_PAIRS = [(20260729, 987654321), (777333, 424242)]   # run 1 and the independent run 2


def _rep(args):
    sc_id, net, warmup, horizon, seed, rep, metrics = args
    r = run_once(net, warmup, horizon, f"{seed}|{sc_id}|{rep}")
    return [float(r[m]) for m in metrics]


def ts_run(sc_id: str, R: int, seed: int, out: str) -> dict:
    cmd = ["node", "--experimental-strip-types", "--import", "./tools/crossval/ts_register.mjs",
           "tools/crossval/run_ts.ts", "--R", str(R), "--only", sc_id, "--seed", str(seed), "--out", out]
    subprocess.run(cmd, cwd=ROOT, check=True, capture_output=True)
    return json.loads((HERE / "out" / out).read_text(encoding="utf-8"))["results"][sc_id]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("scenario")
    ap.add_argument("--R", type=int, default=4000)
    ap.add_argument("--workers", type=int, default=5)
    a = ap.parse_args()

    spec = json.loads((HERE / "scenarios.json").read_text(encoding="utf-8"))
    sc = next(s for s in spec["scenarios"] if s["id"] == a.scenario)
    metrics = sc["metrics"]

    runs = []
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=a.workers) as pool:
        for i, (s_ts, s_py) in enumerate(SEED_PAIRS, 1):
            tsr = ts_run(sc["id"], a.R, s_ts, f"ts_{sc['id']}_deep{i}.json")
            jobs = [(sc["id"], sc["net"], sc["warmup"], sc["horizon"], s_py, r, metrics)
                    for r in range(a.R)]
            rows = list(pool.map(_rep, jobs, chunksize=8))
            pyr = {m: [row[j] for row in rows] for j, m in enumerate(metrics)}
            runs.append((tsr, pyr))
            print(f"  прогон {i} (сиды {s_ts}/{s_py}) готов, {time.time() - t0:.0f} c", flush=True)

    lines = [f"# Углублённая проверка: {sc['id']} — {sc['title']}", "",
             f"R = {a.R} на движок, два НЕЗАВИСИМЫХ прогона: сиды "
             f"{SEED_PAIRS[0][0]}/{SEED_PAIRS[0][1]} и {SEED_PAIRS[1][0]}/{SEED_PAIRS[1][1]}.", "",
             "Настоящий систематический сдвиг обязан воспроизвестись с тем же знаком в обоих "
             "прогонах. Значимость только в одном — множественность/шум.", "",
             "| метрика | Δ₁, % | p₁ | Δ₂, % | p₂ | MDE, % | вывод |",
             "|---|---|---|---|---|---|---|"]
    reproduced = []
    for m in metrics:
        w1 = Welch(runs[0][0][m], runs[0][1][m], 0.10)
        w2 = Welch(runs[1][0][m], runs[1][1][m], 0.10)
        s1, s2 = w1.p < 0.05, w2.p < 0.05
        if s1 and s2 and (w1.rel > 0) == (w2.rel > 0):
            note = "**ВОСПРОИЗВЁЛСЯ — реальный сдвиг**"
            reproduced.append(m)
        elif s1 or s2:
            note = "не воспроизвёлся (шум/множественность)"
        else:
            note = "эффекта нет ни в одном"
        lines.append(f"| {m} | {w1.rel * 100:+.2f} | {w1.p:.3f} | {w2.rel * 100:+.2f} | "
                     f"{w2.p:.3f} | {max(w1.mde_rel, w2.mde_rel) * 100:.2f} | {note} |")
    lines.append("")
    lines.append(f"**Итог: воспроизводимых расхождений — {len(reproduced)}"
                 + (f" ({', '.join(reproduced)})" if reproduced else "") + ".**")

    (HERE / "out" / f"deep_{sc['id']}.md").write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines))
    return 1 if reproduced else 0


if __name__ == "__main__":
    raise SystemExit(main())
