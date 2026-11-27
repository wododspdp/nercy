# -*- coding: utf-8 -*-
"""
МУТАЦИОННЫЙ ПРУФ схемы сравнения.

«TS и SimPy сошлись» — утверждение без цены, пока не показано, что схема способна НЕ сойтись.
Здесь в SimPy-модель по одному вносятся дефекты постановки, и проверяется, что сравнение
с TS-движком переходит в «РАСХОЖДЕНИЕ» — на тех метриках, на которых обязано.

Мутанты (каждый ломает РОВНО ОДИН конъюнкт постановки):
  service+2%      — среднее время обслуживания завышено на 2% (параметрическая ошибка);
  lifo            — дисциплина LIFO вместо FIFO (число в системе от дисциплины не зависит,
                    а ожидания и хвост — зависят: мутант проверяет, что метрики ловят именно то,
                    что должны, а не всё подряд);
  rework_requeue  — повторно обрабатываемая заявка встаёт в ХВОСТ очереди вместо немедленного
                    возврата на свой сервер (ровно та тонкость sim.ts, из-за которой можно было
                    промоделировать «не ту» систему и списать разницу на движок);
  no_blocking     — при полном узле-приёмнике заявка выбрасывается вместо блокировки апстрима;
  join_any        — барьер выпускает родителя по ПЕРВОЙ пришедшей ветви, а не по всем;
  fork_serial     — ветви обходятся последовательно, а не параллельно;
  ignore_priority — классы уравнены в приоритете, дисциплина вырождается в чистый FIFO
                    (агрегаты обязаны остаться на месте — закон сохранения Клейнрока).

Запуск: tools/crossval/.venv/Scripts/python.exe tools/crossval/mutation_check.py [--R N]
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

# мутант -> (сценарий, метрики, которые ОБЯЗАНЫ поймать дефект, метрики, которых он НЕ должен трогать)
#
# Разделение сделано ПО ФИЗИКЕ, а не подогнано под результат. Ключ — закон Литтла:
# при work-conserving-дисциплине число в системе L(t) не зависит от порядка обслуживания,
# поэтому L, Lq, ρ, throughput, а с ними (через L = λ·W) и СРЕДНИЕ W, Wq к перестановке
# порядка слепы по построению. Дефект дисциплины виден только в ХВОСТАХ (p50/p95).
# Ожидание «lifo сдвинет средний Wq» было бы ошибкой автора, а не свойством схемы.
PLAN = [
    # параметрическая ошибка: сдвигает всё, что зависит от загрузки
    ("service+2%", "C1_mm1",
     ["A.rho", "A.Lq", "A.Wq", "leadMean"], []),
    # перестановка порядка: только хвосты
    ("lifo", "C1_mm1",
     ["A.WqP95", "leadP95"],
     ["A.rho", "A.Lq", "A.Wq", "Lsystem", "leadMean", "throughput"]),
    # та самая тонкость sim.ts: повтор идёт в хвост очереди вместо своего сервера.
    # Средние к ней слепы (тот же закон Литтла) — ловится распределением ожиданий.
    ("rework_requeue", "N2_rework_lognormal",
     ["A.WqP50", "A.WqP95"],
     ["A.rho", "A.Lq", "A.Wq", "Lsystem", "leadMean", "throughput"]),
    # правило блокировки: меняет саму физику, видно везде
    ("no_blocking", "N1_tandem_blocking",
     ["throughput", "A.blockedShare", "A.Lq", "leadMean"], []),
    # Ф27, правило барьера: максимум подменён минимумом (ждём ПЕРВУЮ ветвь, а не все).
    # Загрузка станций к этому слепа — работа-то делается вся; ловится ровно тем, что
    # описывает сборку. Без этого мутанта зелёный вердикт по F* ничего не стоил бы.
    ("join_any", "F1_forkjoin_asym",
     ["J.assemblyMean", "leadMean", "leadP95", "Lsystem", "J.Lbarrier"],
     ["A.rho", "B.rho", "A.Wq", "B.Wq", "throughput",
      "J.branchSojournMean[0]", "J.branchSojournMean[1]"]),
    # Ф27, самая правдоподобная ошибка модели: ветви идут последовательно, а не параллельно.
    # Суммарная работа та же, ρ та же — расходится только время сборки (Σ вместо max).
    ("fork_serial", "F2_forkjoin_k2_homog",
     ["J.assemblyMean", "leadMean", "leadP95", "Lsystem"],
     ["A.rho", "throughput"]),
    # Ф50-Б6, правило приоритета: классы уравнены, дисциплина вырождается в чистый FIFO.
    #
    # Разделение снова по ФИЗИКЕ, и здесь оно особенно жёсткое — ЗАКОН СОХРАНЕНИЯ
    # КЛЕЙНРОКА. В P1 у классов ОДИНАКОВОЕ обслуживание, поэтому при любой
    # невытесняющей work-conserving дисциплине агрегатные Wq, Lq, Lsystem, ρ и
    # throughput ОБЯЗАНЫ остаться прежними — приоритет не создаёт мощности, он
    # только перераспределяет ожидание между классами. Значит:
    #   • поймать дефект обязаны ТОЛЬКО метрики классов (VIP ускоряется, STD тормозит);
    #   • агрегаты обязаны НЕ шелохнуться.
    # Мутант, который сдвинул бы агрегатное Wq, означал бы ошибку в модели, а не
    # в дисциплине. Это и есть проверка, что замок смотрит на приоритет, а не «на всё».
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
