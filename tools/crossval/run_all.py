# -*- coding: utf-8 -*-
"""
The whole cross-validation harness in ONE command.

    tools/crossval/.venv/Scripts/python.exe tools/crossval/run_all.py

The order of steps is not arbitrary — each next step makes sense only if the previous one passed:
  1. statistics self-test         — Welch/TOST against published Student quantiles;
  2. interpreter self-test        — the generic SimPy interpreter against a canonical M/M/1;
  3. TS engine run                — packages/core/src/sim.ts as is;
  4. SimPy run;
  5. comparison + calibration     — out/report.md;
  6. mutation proof               — evidence that the green verdict of step 5 is not blindness;
  7. anchor build                 — crossval-anchors.json, the committed artifact.

Step 7 was MISSING here for a long time, and that silently broke the whole scheme. The project rule
says "anchors are updated only by a deliberate re-run of run_all.py" — but run_all.py did not
write anchors. A scenario was added to scenarios.json, the run went green, and no anchor
appeared for it; the TS lock iterates over ANCHORS, so the new scenario was NOT LOCKED —
and it looked like "all green". That is how F1–F4 drifted apart (12 scenarios in the spec, 8 in
the anchors). Hence the `--check-anchors` guard: a mismatch in the set is now loud.

Exit codes: 0 — everything agreed; 1 — there is a failure (see the output of the step).
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
PY = HERE / ".venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")

NODE_TS = ["node", "--experimental-strip-types", "--import", "./tools/crossval/ts_register.mjs",
           "tools/crossval/run_ts.ts"]


def step(name: str, cmd: list[str], allow_fail: bool = False) -> bool:
    print(f"\n{'=' * 72}\n▶ {name}\n{'=' * 72}", flush=True)
    t = time.time()
    r = subprocess.run(cmd, cwd=ROOT)
    ok = r.returncode == 0
    print(f"— {name}: {'OK' if ok else 'ПРОВАЛ (код ' + str(r.returncode) + ')'}, "
          f"{time.time() - t:.0f} c", flush=True)
    return ok or allow_fail


def check_anchor_coverage() -> bool:
    """Set guard: EVERY scenario of the spec must have an anchor.

    The TS lock (`packages/core/src/crossval.test.ts`) iterates over anchors, not the spec.
    So a scenario that got into `scenarios.json` but not into the anchors is simply NOT
    CHECKED — and stays silently green. Exactly that happened with F1–F4. The set check
    lives here and not in vitest because vitest does not build anchors and does not
    know the spec exists.
    """
    import json
    spec = json.loads((HERE / "scenarios.json").read_text(encoding="utf-8"))
    anchors = json.loads((HERE / "crossval-anchors.json").read_text(encoding="utf-8"))
    want = {s["id"] for s in spec["scenarios"]}
    got = {s["id"] for s in anchors["scenarios"]}
    missing = sorted(want - got)
    extra = sorted(got - want)
    empty = sorted(s["id"] for s in anchors["scenarios"] if not s.get("metrics"))
    if not (missing or extra or empty):
        print(f"\n✓ гард состава: все {len(want)} сценариев спека залочены якорями")
        return True
    print("\n❌ гард состава якорей:")
    if missing:
        print(f"   НЕТ ЯКОРЯ (сценарий не проверяется замком): {', '.join(missing)}")
    if extra:
        print(f"   якорь без сценария в спеке: {', '.join(extra)}")
    if empty:
        print(f"   якорь без единой замковой метрики: {', '.join(empty)}")
    return False


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=5)
    ap.add_argument("--skip-mutation", action="store_true")
    a = ap.parse_args()

    if not PY.exists():
        print(f"нет venv: {PY}\nсоздать:  python -m venv tools/crossval/.venv && "
              f"tools/crossval/.venv/Scripts/python.exe -m pip install simpy")
        return 2

    p = str(PY)
    steps = [
        ("1/6 самопроверка статистики", [p, "tools/crossval/stats_util.py"]),
        ("2/6 самопроверка SimPy-интерпретатора", [p, "tools/crossval/selftest_canonical.py"]),
        ("3/6 прогон TS-движка", NODE_TS),
        ("4/6 прогон SimPy", [p, "tools/crossval/run_simpy.py", "--workers", str(a.workers)]),
        ("5/6 сравнение и калибровка", [p, "tools/crossval/compare.py"]),
    ]
    if not a.skip_mutation:
        steps.append(("6/7 мутационный пруф схемы",
                      [p, "tools/crossval/mutation_check.py", "--R", "100", "--workers", str(a.workers)]))
    steps.append(("7/7 сборка якорей (crossval-anchors.json)", [p, "tools/crossval/make_anchors.py"]))

    for name, cmd in steps:
        if not step(name, cmd):
            print(f"\n❌ ОСТАНОВ на шаге «{name}» — дальнейшие шаги без него бессмысленны.")
            return 1

    if not check_anchor_coverage():
        return 1

    print(f"\n{'=' * 72}\n✓ ВСЁ ПРОШЛО. Отчёты:")
    for f in ("report.md", "mutation.md", "verdict.json"):
        print(f"   tools/crossval/out/{f}")
    print("   tools/crossval/crossval-anchors.json  ← коммитить")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
