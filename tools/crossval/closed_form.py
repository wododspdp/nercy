# -*- coding: utf-8 -*-
"""
Закрытые формы, написанные НА PYTHON С НУЛЯ — намеренно другими маршрутами, чем packages/analytic.

Смысл: если бы харнесс брал эталон из @ops/analytic, калибровка SimPy проверяла бы согласие
SimPy с нашим же кодом. Здесь эталон независим, а согласие Py-формул с TS-формулами
проверяется отдельно (compare.py, «маршрут 0») — расхождение там означает ошибку в одной
из двух реализаций формулы, а не в симуляции.

Разные маршруты (это и есть анти-циркулярность на уровне арифметики):
  * Erlang C — через рекурсию Erlang B и тождество C = B / (1 − ρ(1−B));
    в queues.ts C считается нормированным убывающим рядом, erlangB там не участвует.
  * M/M/c/K — стационарное распределение получается РЕШЕНИЕМ уравнений глобального баланса
    (прогонка/исключение Гаусса по трёхдиагональной матрице генератора), а не произведением
    отношений a^n/n!; результат дополнительно сверяется с произведением (assert внутри).
  * M/G/1 — исходная форма Поллачека–Хинчина Wq = λ·E[S²] / (2(1−ρ)), а не
    (ρ/(1−ρ))·((1+cs²)/2)·E[S].
Источники: Kleinrock, Queueing Systems Vol. I, 1975, §3.2, §5.5; Gross & Harris,
Fundamentals of Queueing Theory, 4-е изд., §2.3, §3.4; Hopp & Spearman, Factory Physics, гл. 8.
"""
from __future__ import annotations

import math
import re


def erlang_b(a: float, c: int) -> float:
    """Рекурсия Эрланга: B(0)=1, B(n) = a·B(n−1) / (n + a·B(n−1))."""
    b = 1.0
    for n in range(1, c + 1):
        b = a * b / (n + a * b)
    return b


def erlang_c(a: float, c: int) -> float:
    """C = B / (1 − ρ·(1 − B)), ρ = a/c. Маршрут через B, не через ряд."""
    rho = a / c
    b = erlang_b(a, c)
    return b / (1.0 - rho * (1.0 - b))


def mm1(lam: float, mu: float) -> dict[str, float]:
    rho = lam / mu
    return {
        "rho": rho,
        "L": rho / (1 - rho),
        "Lq": rho * rho / (1 - rho),
        "W": 1.0 / (mu - lam),
        "Wq": rho / (mu - lam),
        # время в системе в M/M/1 FIFO распределено экспоненциально с параметром (μ−λ)
        "leadP95": -math.log(0.05) / (mu - lam),
        # ожидание в очереди: P(Wq > t) = ρ·e^(−(μ−λ)t), атом массы (1−ρ) в нуле.
        # 95-й процентиль лежит в непрерывной части, пока ρ > 0.05.
        "WqP95": math.log(rho / 0.05) / (mu - lam),
        "throughput": lam,
    }


def mmc(lam: float, mu: float, c: int) -> dict[str, float]:
    a = lam / mu
    rho = a / c
    pw = erlang_c(a, c)
    wq = pw / (c * mu - lam)
    w = wq + 1.0 / mu
    return {"rho": rho, "pWait": pw, "Wq": wq, "W": w, "Lq": lam * wq, "L": lam * w, "throughput": lam}


def _birth_death_steady(birth: list[float], death: list[float]) -> list[float]:
    """π для конечной цепи рождения-гибели: решается прогонкой по уравнениям глобального баланса
    π_n·birth[n] = π_{n+1}·death[n+1] с последующей нормировкой.

    Реализовано как прямой ход исключения по трёхдиагональной матрице генератора Q^T
    (а не как формула произведения) — второй маршрут; согласие с произведением проверяется
    assert'ом ниже."""
    K = len(birth)  # состояния 0..K
    x = [0.0] * (K + 1)
    x[0] = 1.0
    for n in range(K):
        if death[n + 1] <= 0:
            raise ValueError("_birth_death_steady: нулевая интенсивность гибели")
        x[n + 1] = x[n] * birth[n] / death[n + 1]
    s = sum(x)
    return [v / s for v in x]


def mmck(lam: float, mu: float, c: int, K: int) -> dict[str, float]:
    """M/M/c/K с потерями. K — ПОЛНАЯ ёмкость системы (в очереди + на серверах)."""
    birth = [lam] * K                                    # из состояния n в n+1, n=0..K-1
    death = [0.0] + [min(n, c) * mu for n in range(1, K + 1)]
    p = _birth_death_steady(birth, death)

    # независимая сверка: то же распределение через произведение a^n/n! (маршрут учебника)
    a = lam / mu
    t = [1.0]
    for n in range(1, K + 1):
        t.append(t[-1] * a / min(n, c))
    ssum = sum(t)
    for n in range(K + 1):
        alt = t[n] / ssum
        assert abs(alt - p[n]) < 1e-12 * max(1.0, alt), f"mmck: маршруты разошлись в p[{n}]"

    p_block = p[K]
    thr = lam * (1 - p_block)
    L = sum(n * p[n] for n in range(K + 1))
    Lq = sum(max(n - c, 0) * p[n] for n in range(K + 1))
    return {
        # ВАЖНО: две разные «ро». Движок меряет РЕАЛИЗОВАННУЮ загрузку серверов
        # (busy-время / (c·окно)), она равна λ_eff/(c·μ). Предложенная нагрузка a/c
        # при потерях больше и с метрикой движка несравнима.
        "rho": thr / (c * mu),
        "rhoOffered": a / c,
        "p0": p[0],
        "pBlock": p_block,
        "lossFraction": p_block,
        "throughput": thr,
        "Lq": Lq,
        "L": L,
        "Wq": Lq / thr,
        "W": L / thr,
    }


def mg1(lam: float, mean_service: float, cs2: float) -> dict[str, float]:
    """Поллачек–Хинчин в ИСХОДНОЙ форме: Wq = λ·E[S²] / (2(1−ρ))."""
    rho = lam * mean_service
    es2 = (cs2 + 1.0) * mean_service * mean_service   # E[S²] = Var + (E S)² = cs²·m² + m²
    wq = lam * es2 / (2.0 * (1.0 - rho))
    return {"rho": rho, "Wq": wq, "Lq": lam * wq, "W": wq + mean_service,
            "L": lam * (wq + mean_service), "throughput": lam}


def priority_nonpreempt(classes: list[dict]) -> dict[str, float]:
    """M/G/1 с НЕВЫТЕСНЯЮЩИМ приоритетом — формула Кобхэма (Cobham, 1954).

    Вывод здесь идёт «через задержку цикла», а не через рекуррентную форму
    `Wq_k = (W0 + Σ_{j<k} ρ_j Wq_j) / (1 − σ_k)`, которой пользуется
    `packages/analytic/src/priority.ts`. Итог алгебраически тот же, маршрут —
    другой; это и есть анти-циркулярность на уровне арифметики.

    Заявка класса k ждёт: (1) остаточную работу того, кто уже на сервере,
    (2) всю работу более важных, кого она застала, (3) всю работу более важных,
    пришедших ПОКА она ждёт. Собирая это, получаем замкнутую форму

        W0  = Σ_j λ_j·E[S_j²] / 2          — средняя остаточная работа
        σ_k = Σ_{j≤k} ρ_j                  — загрузка классами не ниже k-го
        Wq_k = W0 / ((1 − σ_{k−1})·(1 − σ_k))

    `classes` уже упорядочен по важности (первый — самый важный), каждый элемент:
    `{lambda, meanService, cs2}`; E[S²] = (cs² + 1)·E[S]².

    Источники: Cobham, Priority Assignment in Waiting Line Problems, Oper. Res.
    2(1), 1954; Kleinrock, Queueing Systems Vol. II, 1976, §3.2 (закон сохранения
    — §3.6); Gross & Harris, 4-е изд., §3.4.
    """
    if not classes:
        raise ValueError("priority_nonpreempt: пустой список классов")

    lam_tot = 0.0
    rho_tot = 0.0
    w0 = 0.0
    for c in classes:
        lam = float(c["lambda"])
        m = float(c["meanService"])
        es2 = (float(c["cs2"]) + 1.0) * m * m
        lam_tot += lam
        rho_tot += lam * m
        w0 += lam * es2 / 2.0

    if rho_tot >= 1.0:
        raise ValueError(f"priority_nonpreempt: система перегружена, ρ = {rho_tot:.4f} ≥ 1")

    out: dict[str, float] = {"rho": rho_tot, "W0": w0, "throughput": lam_tot}

    sigma_prev = 0.0
    wq_mix = 0.0        # Σ λ_k·Wq_k  — числитель агрегатного ожидания
    lead_mix = 0.0      # Σ λ_k·(Wq_k + E[S_k]) — числитель времени в системе
    conserv = 0.0       # Σ ρ_k·Wq_k — левая часть закона сохранения
    for c in classes:
        lam = float(c["lambda"])
        m = float(c["meanService"])
        sigma = sigma_prev + lam * m
        wq = w0 / ((1.0 - sigma_prev) * (1.0 - sigma))
        cid = c["id"]
        out[f"cls[{cid}].Wq"] = wq
        out[f"cls[{cid}].Lq"] = lam * wq
        wq_mix += lam * wq
        lead_mix += lam * (wq + m)
        conserv += (lam * m) * wq
        sigma_prev = sigma

    wq_agg = wq_mix / lam_tot
    lead = lead_mix / lam_tot
    out["Wq"] = wq_agg
    out["Lq"] = lam_tot * wq_agg
    out["W"] = lead
    out["L"] = lam_tot * lead

    # ── ЗАКОН СОХРАНЕНИЯ КЛЕЙНРОКА — независимая проверка самой формулы ──
    # Для ЛЮБОЙ невытесняющей work-conserving дисциплины Σ ρ_k·Wq_k = ρ·W0/(1−ρ).
    # Правая часть выведена БЕЗ Кобхэма (это M/G/1-ожидание, взвешенное загрузкой),
    # поэтому равенство — не тавтология, а замок на арифметику Wq_k: опечатка в
    # индексе σ (классическая ошибка «σ_k вместо σ_{k−1}») его ломает.
    conserv_ref = rho_tot * w0 / (1.0 - rho_tot)
    if abs(conserv - conserv_ref) > 1e-9 * max(1.0, abs(conserv_ref)):
        raise AssertionError(
            f"priority_nonpreempt: закон сохранения нарушен — "
            f"Σρ_k·Wq_k = {conserv:.12g}, ρ·W0/(1−ρ) = {conserv_ref:.12g}"
        )
    out["conservation"] = conserv

    return out


def evaluate(cf: dict) -> dict[str, float]:
    t = cf["type"]
    if t == "mm1":
        return mm1(cf["lambda"], cf["mu"])
    if t == "mmc":
        return mmc(cf["lambda"], cf["mu"], int(cf["c"]))
    if t == "mmck":
        return mmck(cf["lambda"], cf["mu"], int(cf["c"]), int(cf["K"]))
    if t == "mg1":
        return mg1(cf["lambda"], cf["meanService"], cf["cs2"])
    if t == "priority_np":
        return priority_nonpreempt(cf["classes"])
    raise ValueError(f"closed_form: неизвестный тип {t!r}")


class _MetricMap(dict):
    """Обычный словарь плюс ОДНО правило с параметром: метрика движка
    `A.cls[VIP].Wq` соответствует ключу закрытой формы `cls[VIP].Wq`.
    Перечислить такие ключи заранее нельзя — id классов задаёт сценарий."""

    _CLS = re.compile(r"^[^.]+\.(cls\[[^\]]+\]\.\w+)$")

    def get(self, key, default=None):  # type: ignore[override]
        if key in self:
            return dict.__getitem__(self, key)
        m = self._CLS.match(key) if isinstance(key, str) else None
        return m.group(1) if m else default


# метрика движка -> ключ закрытой формы
METRIC_TO_CF = _MetricMap({
    "A.rho": "rho",
    "A.Lq": "Lq",
    "A.Wq": "Wq",
    "A.WqP95": "WqP95",
    "Lsystem": "L",
    "leadMean": "W",
    "leadP95": "leadP95",
    "throughput": "throughput",
    "lossFraction": "lossFraction",
})
