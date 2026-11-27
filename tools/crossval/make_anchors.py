# -*- coding: utf-8 -*-
"""
Сборка `crossval-anchors.json` — того самого артефакта из §2.1 дополнения v5:
результат SimPy-прогона (mean, SD, R, сид, версия) фиксируется в JSON и коммитится,
а обычный vitest потом сверяет с ним TS-движок в допуске max(±10%, 2·SD).
Python в CI при этом не появляется.

Запуск: tools/crossval/.venv/Scripts/python.exe tools/crossval/make_anchors.py
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))

import closed_form  # noqa: E402
from stats_util import mean_sd, t_ppf  # noqa: E402


"""Метрика КЛАССА (`A.cls[VIP].Wq`). Такие ключи кладутся в `offlineMetrics`, а не в
`metrics`, по одной причине: резолвер `pick()` в `packages/core/src/crossval.test.ts`
их пока не разбирает и вернул бы `undefined`, а замок обязан считать ненайденную
метрику ПРОВАЛОМ (и правильно делает). Тихо уронить vitest ради красивого якоря —
ровно тот дефект, против которого написан весь харнесс.

Числа при этом НЕ теряются: они лежат в файле якорей, сверены с формулой Кобхэма в
`out/report.md` и ждут, когда `pick()` научат ключу `cls[<id>].<field>` — после этого
их достаточно перенести в `metrics` (см. docs/plans/phase35-crossval.md, §«Что не залочено»).
"""
_CLASS_METRIC = re.compile(r"^[^.]+\.cls\[[^\]]+\]\.\w+$")


def engine_version() -> str:
    src = (ROOT / "packages" / "core" / "src" / "version.ts").read_text(encoding="utf-8")
    m = re.search(r"ENGINE_VERSION\s*=\s*'([^']+)'", src)
    return m.group(1) if m else "unknown"


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    spec = json.loads((HERE / "scenarios.json").read_text(encoding="utf-8"))
    py = json.loads((HERE / "out" / "simpy_results.json").read_text(encoding="utf-8"))
    R = py["R"]

    anchors = {
        "_": ("Якоря кросс-валидации (Ф35). Значения получены НЕЗАВИСИМОЙ реализацией на SimPy, "
              "а не этим движком. Обновлять ТОЛЬКО прогоном tools/crossval/run_all.py и только "
              "осознанно: расхождение TS с якорем — сигнал о движке, а не повод подвинуть якорь."),
        "generatedBy": "tools/crossval/make_anchors.py",
        "referenceEngine": py["engine"],
        "referencePython": py["python"],
        "referenceSeed": py["seed"],
        "R": R,
        "tsEngineVersionAtCapture": engine_version(),
        "toleranceRule": "max(отн. 10%, 2·SD между репликациями) — Прил. E, допуск SIM",
        "scenarios": [],
    }

    for sc in spec["scenarios"]:
        cols = py["results"][sc["id"]]
        cf = closed_form.evaluate(sc["closed_form"]) if sc["closed_form"] else None
        metrics = {}
        offline = {}
        for m in sc["metrics"]:
            mu, sd = mean_sd(cols[m])
            hw = t_ppf(0.975, R - 1) * sd / (R ** 0.5)
            entry = {"mean": mu, "sd": sd, "ci95HalfWidth": hw,
                     "tol": max(abs(mu) * 0.10, 2 * sd)}
            key = closed_form.METRIC_TO_CF.get(m)
            if cf and key in (cf or {}):
                entry["closedForm"] = cf[key]
            (offline if _CLASS_METRIC.match(m) else metrics)[m] = entry
        entry_sc = {
            "id": sc["id"], "group": sc["group"], "title": sc["title"],
            "warmup": sc["warmup"], "horizon": sc["horizon"],
            "net": sc["net"], "metrics": metrics,
        }
        if offline:
            entry_sc["offlineMetrics"] = offline
        anchors["scenarios"].append(entry_sc)

    p = HERE / "crossval-anchors.json"
    p.write_text(json.dumps(anchors, ensure_ascii=False, indent=1), encoding="utf-8")
    n = sum(len(s["metrics"]) for s in anchors["scenarios"])
    print(f"записано {p} — {len(anchors['scenarios'])} сценариев, {n} якорных метрик")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
