# -*- coding: utf-8 -*-
"""
Compares the TS engine with SimPy and calibrates both against closed forms. Writes out/report.md
and out/verdict.json; returns a non-zero exit code on failure.

Three routes are brought together here:
  route 0     — @ops/analytic formulas VERSUS the independent formulas of closed_form.py (exact equality);
  calibration — SimPy and TS, each separately, VERSUS closed forms (tolerance ±10%);
  cross-val   — TS VERSUS SimPy over replications (Welch + TOST), where no closed forms exist.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import closed_form  # noqa: E402
from stats_util import POWER_K, Welch, mean_sd, t_ppf  # noqa: E402

TOL_ANALYTIC = 0.10          # tolerance of the check against analytics
ROUTE0_TOL = 1e-9            # the formulas must match numerically, not "approximately"

# FINDING: in @ops/analytic `mmck().rho` is the OFFERED load per server a/c (with
# losses it can be ≥ 1), while `StationMetrics.rho` from the engine is the REALISED
# utilisation busy/(c·window) = λ_eff/(cμ). One name, two quantities: on scenario C3
# they differ by a factor of 1.36. What must be compared is the same quantity by
# MEANING, hence an explicit alias here instead of a silent name match.
ROUTE0_ALIAS = {"mmck": {"rho": "rhoOffered"},
                # `cobhamWq` calls the residual work residual, closed_form.py calls it W0
                "priority_np": {"residual": "W0"}}


def fmt(x: float, d: int = 4) -> str:
    if x != x:
        return "—"
    return f"{x:.{d}f}"


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    spec = json.loads((HERE / "scenarios.json").read_text(encoding="utf-8"))
    ts = json.loads((HERE / "out" / "ts_results.json").read_text(encoding="utf-8"))
    py = json.loads((HERE / "out" / "simpy_results.json").read_text(encoding="utf-8"))
    R = spec["R"]
    assert ts["R"] == R and py["R"] == R, "R в результатах не совпадает со спеком"

    L: list[str] = []
    verdict: dict = {"route0": [], "calibration": [], "crossval": [], "power": {}}
    failures: list[str] = []
    unresolved: list[str] = []

    L.append("# Ф35 — кросс-валидация движка с SimPy: машинный отчёт")
    L.append("")
    L.append(f"- движок A: `{ts['engine']}`, сид {ts['seed']}")
    L.append(f"- движок B: `{py['engine']}` на Python {py['python']}, сид {py['seed']}")
    L.append(f"- репликаций на сценарий на движок: **R = {R}**")
    L.append(f"- граница эквивалентности TOST: **±{TOL_ANALYTIC:.0%}** (допуск Прил. E)")
    L.append("")
    L.append("Сиды у двух реализаций РАЗНЫЕ и совпадения чисел бит-в-бит не ожидается: "
             "сравниваются распределения оценок по репликациям, а не отдельные прогоны.")
    L.append("")

    # ───────────────── route 0: formulas versus formulas ─────────────────
    L.append("## 0. Формулы @ops/analytic против независимых формул на Python")
    L.append("")
    L.append("Если бы эталон брался из `@ops/analytic`, калибровка проверяла бы SimPy нашим же кодом. "
             "Формулы в `closed_form.py` написаны другими маршрутами (Erlang C через рекурсию B; "
             "M/M/c/K через уравнения баланса; P–K в исходной форме через E[S²]).")
    L.append("")
    L.append("| сценарий | величина | @ops/analytic | Python | отн. расхождение |")
    L.append("|---|---|---|---|---|")
    r0_bad = 0
    for sc in spec["scenarios"]:
        if not sc["closed_form"]:
            continue
        cf = closed_form.evaluate(sc["closed_form"])
        alias = ROUTE0_ALIAS.get(sc["closed_form"]["type"], {})
        a_ts = ts["analytic_ts"][sc["id"]]
        for k, v_ts in sorted(a_ts.items()):
            pk = alias.get(k, k)
            if pk not in cf:
                continue
            v_py = cf[pk]
            rel = abs(v_ts - v_py) / max(abs(v_py), 1e-15)
            ok = rel <= ROUTE0_TOL
            if not ok:
                r0_bad += 1
            label = k if pk == k else f"{k} ↔ `{pk}`"
            L.append(f"| {sc['id']} | {label} | {v_ts:.10g} | {v_py:.10g} | "
                     f"{rel:.2e} {'✓' if ok else '❌'} |")
            verdict["route0"].append({"scenario": sc["id"], "key": k, "py_key": pk,
                                      "ts": v_ts, "py": v_py, "rel": rel, "ok": ok})
    L.append("")
    if r0_bad:
        failures.append(f"маршрут 0: {r0_bad} формул разошлись между @ops/analytic и Python")
        L.append(f"**❌ {r0_bad} расхождений — эталон не единый, дальше идти нельзя.**")
    else:
        L.append(f"**✓ все {len(verdict['route0'])} величин совпали до {ROUTE0_TOL:g} — "
                 "закрытая форма у обоих маршрутов одна и та же.**")
    L.append("")

    # ───────────────── harness calibration ─────────────────
    L.append("## 1. Калибровка: обе реализации против закрытых форм")
    L.append("")
    L.append("Смысл шага: если SimPy разойдётся с Erlang-C / P–K, сломан харнесс, а не наш движок. "
             "Только пройдя этот шаг, имеет смысл сравнивать движки там, где формул нет.")
    L.append("")
    L.append("| сценарий | метрика | теория | SimPy (сред. ± 95% ДИ) | откл. | TS (сред. ± 95% ДИ) | откл. |")
    L.append("|---|---|---|---|---|---|---|")
    cal_bad = 0
    cal_n = 0
    for sc in spec["scenarios"]:
        if not sc["closed_form"]:
            continue
        cf = closed_form.evaluate(sc["closed_form"])
        for m in sc["metrics"]:
            key = closed_form.METRIC_TO_CF.get(m)
            if key is None or key not in cf:
                continue
            th = cf[key]
            row = [sc["id"], m, f"{th:.5g}"]
            devs = {}
            for tag, src in (("simpy", py), ("ts", ts)):
                xs = src["results"][sc["id"]][m]
                mu, sd = mean_sd(xs)
                hw = t_ppf(0.975, R - 1) * sd / math.sqrt(R)
                rel = (mu - th) / th if th else float("nan")
                devs[tag] = rel
                ok = abs(rel) <= TOL_ANALYTIC
                cal_n += 1
                if not ok:
                    cal_bad += 1
                row.append(f"{mu:.5g} ± {hw:.3g}")
                row.append(f"{rel:+.2%} {'✓' if ok else '❌'}")
            L.append("| " + " | ".join(row) + " |")
            verdict["calibration"].append(
                {"scenario": sc["id"], "metric": m, "theory": th,
                 "simpy_rel": devs["simpy"], "ts_rel": devs["ts"]}
            )
    L.append("")
    if cal_bad:
        failures.append(f"калибровка: {cal_bad} из {cal_n} сверок вне ±{TOL_ANALYTIC:.0%}")
        L.append(f"**❌ {cal_bad} из {cal_n} сверок вне допуска ±{TOL_ANALYTIC:.0%}.**")
    else:
        L.append(f"**✓ все {cal_n} сверок в допуске ±{TOL_ANALYTIC:.0%} — харнесс откалиброван.**")
    L.append("")

    # ───────────────── cross-validation ─────────────────
    L.append("## 2. Кросс-валидация: TS-движок против SimPy")
    L.append("")
    L.append("`Δ` — разность средних (TS − SimPy) в долях от среднего; `p` — двусторонний тест Уэлча; "
             "`p_TOST` < 0.05 означает доказанную эквивалентность в пределах ±10%; "
             "`MDE` — минимальное расхождение, которое схема поймала бы с вероятностью 80% при α=0.05.")
    L.append("")
    all_mde: list[float] = []
    for sc in spec["scenarios"]:
        L.append(f"### {sc['id']} — {sc['title']}"
                 + ("  _(есть закрытая форма)_" if sc["closed_form"] else "  _(закрытой формы нет)_"))
        L.append("")
        L.append("| метрика | TS | SimPy | Δ, % | 95% ДИ разности | p | p_TOST | MDE, % | вердикт |")
        L.append("|---|---|---|---|---|---|---|---|---|")
        for m in sc["metrics"]:
            w = Welch(ts["results"][sc["id"]][m], py["results"][sc["id"]][m], TOL_ANALYTIC)
            v = w.verdict()
            # РАСХОЖДЕНИЕ (discrepancy) is a failure. НЕ РАЗРЕШЕНО (unresolved) is neither a failure nor
            # a success: the scheme lacks resolution on this metric (MDE > the equivalence bound). It is a
            # LIMITATION, printed as a separate block with a number instead of dissolving in "everything matched".
            if v == "РАСХОЖДЕНИЕ":
                failures.append(f"{sc['id']}/{m}: РАСХОЖДЕНИЕ (Δ={w.rel:+.2%}, p={w.p:.3g})")
            elif v == "НЕ РАЗРЕШЕНО":
                unresolved.append(f"{sc['id']}/{m}: Δ={w.rel:+.2%}, p={w.p:.3g}, "
                                  f"MDE={w.mde_rel:.1%} > границы ±{TOL_ANALYTIC:.0%}")
            if w.mde_rel == w.mde_rel:
                all_mde.append(w.mde_rel)
            L.append(
                f"| {m} | {w.mx:.5g} | {w.my:.5g} | {w.rel * 100:+.2f} | "
                f"[{w.ci[0]:+.4g}, {w.ci[1]:+.4g}] | {w.p:.3f} | {w.p_tost:.2e} | "
                f"{w.mde_rel * 100:.2f} | {v} |"
            )
            verdict["crossval"].append({
                "scenario": sc["id"], "metric": m, "ts_mean": w.mx, "simpy_mean": w.my,
                "rel_diff": w.rel, "ci": list(w.ci), "p": w.p, "p_tost": w.p_tost,
                "mde_rel": w.mde_rel, "verdict": v,
            })
        L.append("")

    # ───────────────── power ─────────────────
    all_mde.sort()
    med = all_mde[len(all_mde) // 2]
    verdict["power"] = {"R": R, "k": POWER_K, "mde_rel_min": all_mde[0],
                        "mde_rel_median": med, "mde_rel_max": all_mde[-1]}
    L.append("## 3. Мощность проверки")
    L.append("")
    L.append(f"При R = {R} репликациях на движок, α = 0.05 и мощности 80% схема ловит расхождение "
             f"не меньше `MDE = {POWER_K:.3f}·SE`. По {len(all_mde)} метрикам:")
    L.append("")
    L.append(f"- лучшая метрика: **{all_mde[0] * 100:.2f}%**")
    L.append(f"- медиана: **{med * 100:.2f}%**")
    L.append(f"- худшая метрика: **{all_mde[-1] * 100:.2f}%**")
    L.append("")
    L.append("То есть систематическая ошибка движка размером с медианную MDE была бы обнаружена "
             "с вероятностью 80%; всё, что мельче, эта схема не отличает от шума — и это надо "
             "говорить вслух, а не выдавать «p>0.05» за доказательство совпадения "
             "(для доказательства служит TOST).")
    L.append("")

    # ───────────────── summary ─────────────────
    L.append("## 4. Итог")
    L.append("")
    if failures:
        L.append(f"**❌ ПРОВАЛ — {len(failures)} пунктов:**")
        for f in failures:
            L.append(f"- {f}")
    else:
        L.append(f"**✓ РАСХОЖДЕНИЙ НЕТ.** Ни на одной из {len(verdict['crossval'])} метрик "
                 "разность средних не признана значимой при выходе за ±10%.")
    L.append("")
    if unresolved:
        L.append(f"**⚠ НЕ РАЗРЕШЕНО схемой — {len(unresolved)} метрик** (не согласие и не расхождение: "
                 "MDE больше границы эквивалентности, вопрос требует большего R — см. `deep_check.py`):")
        for u in unresolved:
            L.append(f"- {u}")
        L.append("")
    verdict["unresolved"] = unresolved

    out = HERE / "out"
    out.mkdir(exist_ok=True)
    (out / "report.md").write_text("\n".join(L), encoding="utf-8")
    (out / "verdict.json").write_text(json.dumps(verdict, ensure_ascii=False, indent=1), encoding="utf-8")

    print("\n".join(L))
    print(f"\nотчёт: {out / 'report.md'}")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
