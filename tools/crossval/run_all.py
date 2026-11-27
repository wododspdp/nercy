# -*- coding: utf-8 -*-
"""
Ф35 — весь харнесс кросс-валидации ОДНОЙ командой.

    tools/crossval/.venv/Scripts/python.exe tools/crossval/run_all.py

Порядок шагов не произвольный — каждый следующий имеет смысл только если предыдущий прошёл:
  1. самопроверка статистики      — тест Уэлча/TOST против опубликованных квантилей Стьюдента;
  2. самопроверка интерпретатора  — универсальный SimPy-интерпретатор против каноничной M/M/1;
  3. прогон TS-движка             — packages/core/src/sim.ts как есть;
  4. прогон SimPy;
  5. сравнение + калибровка       — out/report.md;
  6. мутационный пруф             — доказательство, что зелёный вердикт шага 5 не слепота;
  7. сборка якорей                — crossval-anchors.json, тот самый коммитимый артефакт.

🔴 Шага 7 здесь ДОЛГО НЕ БЫЛО, и это молча ломало всю схему. Правило проекта гласит:
«якоря обновляют только осознанным перепрогоном run_all.py» — но run_all.py якорей не
писал. Сценарий добавляли в scenarios.json, прогон зеленел, а якорь для него не
появлялся; TS-замок перебирает ЯКОРЯ, поэтому новый сценарий оказывался НЕ ЗАЛОЧЕН —
и это выглядело как «всё зелено». Так разъехались F1–F4 (в спеке 12 сценариев, в
якорях 8). Отсюда же гард `--check-anchors`: расхождение состава теперь громкое.

Коды возврата: 0 — всё сошлось; 1 — есть провал (см. вывод шага).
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
    """Гард состава: КАЖДЫЙ сценарий спека обязан иметь якорь.

    TS-замок (`packages/core/src/crossval.test.ts`) перебирает якоря, а не спек.
    Поэтому сценарий, попавший в `scenarios.json`, но не в якоря, просто НЕ
    ПРОВЕРЯЕТСЯ — и молчит зелёным. Ровно это и случилось с F1–F4. Проверка
    состава стоит здесь, а не в vitest, потому что vitest якорей не строит и о
    существовании спека не знает.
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
