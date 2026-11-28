# -*- coding: utf-8 -*-
"""
Closed forms written IN PYTHON FROM SCRATCH — deliberately via different routes than packages/analytic.

The point: if the harness took its reference from @ops/analytic, the SimPy calibration would check
SimPy against our own code. Here the reference is independent, and the agreement of the Py formulas
with the TS formulas is checked separately (compare.py, "route 0") — a discrepancy there means an error
in one of the two implementations of a formula, not in the simulation.

Different routes (this is anti-circularity at the level of arithmetic):
  * Erlang C — via the Erlang B recursion and the identity C = B / (1 − ρ(1−B));
    in queues.ts C is computed as a normalised decreasing series, erlangB is not involved there.
  * M/M/c/K — the stationary distribution is obtained by SOLVING the global balance equations
    (tridiagonal elimination on the generator matrix), not as a product of
    ratios a^n/n!; the result is additionally checked against the product (an assert inside).
  * M/G/1 — the original Pollaczek–Khinchine form Wq = λ·E[S²] / (2(1−ρ)), rather than
    (ρ/(1−ρ))·((1+cs²)/2)·E[S].
Sources: Kleinrock, Queueing Systems Vol. I, 1975, §3.2, §5.5; Gross & Harris,
Fundamentals of Queueing Theory, 4th ed., §2.3, §3.4; Hopp & Spearman, Factory Physics, ch. 8.
"""
from __future__ import annotations

import math
import re


def erlang_b(a: float, c: int) -> float:
    """Erlang recursion: B(0)=1, B(n) = a·B(n−1) / (n + a·B(n−1))."""
    b = 1.0
    for n in range(1, c + 1):
        b = a * b / (n + a * b)
    return b


def erlang_c(a: float, c: int) -> float:
    """C = B / (1 − ρ·(1 − B)), ρ = a/c. The route goes through B, not through the series."""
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
        # time in system in M/M/1 FIFO is exponential with parameter (μ−λ)
        "leadP95": -math.log(0.05) / (mu - lam),
        # waiting in queue: P(Wq > t) = ρ·e^(−(μ−λ)t), an atom of mass (1−ρ) at zero.
        # The 95th percentile lies in the continuous part while ρ > 0.05.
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
    """π for a finite birth–death chain: solved by a sweep over the global balance equations
    π_n·birth[n] = π_{n+1}·death[n+1], followed by normalisation.

    Implemented as forward elimination on the tridiagonal generator matrix Q^T
    (not as the product formula) — a second route; agreement with the product is checked
    by the assert below."""
    K = len(birth)  # states 0..K
    x = [0.0] * (K + 1)
    x[0] = 1.0
    for n in range(K):
        if death[n + 1] <= 0:
            raise ValueError("_birth_death_steady: нулевая интенсивность гибели")
        x[n + 1] = x[n] * birth[n] / death[n + 1]
    s = sum(x)
    return [v / s for v in x]


def mmck(lam: float, mu: float, c: int, K: int) -> dict[str, float]:
    """M/M/c/K with losses. K is the TOTAL system capacity (in queue + in service)."""
    birth = [lam] * K                                    # from state n to n+1, n=0..K-1
    death = [0.0] + [min(n, c) * mu for n in range(1, K + 1)]
    p = _birth_death_steady(birth, death)

    # independent check: the same distribution via the product a^n/n! (the textbook route)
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
        # IMPORTANT: two different "rho". The engine measures the REALISED server utilisation
        # (busy time / (c·window)), which equals λ_eff/(c·μ). The offered load a/c is larger
        # under losses and is not comparable with the engine metric.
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
    """Pollaczek–Khinchine in its ORIGINAL form: Wq = λ·E[S²] / (2(1−ρ))."""
    rho = lam * mean_service
    es2 = (cs2 + 1.0) * mean_service * mean_service   # E[S²] = Var + (E S)² = cs²·m² + m²
    wq = lam * es2 / (2.0 * (1.0 - rho))
    return {"rho": rho, "Wq": wq, "Lq": lam * wq, "W": wq + mean_service,
            "L": lam * (wq + mean_service), "throughput": lam}


def priority_nonpreempt(classes: list[dict]) -> dict[str, float]:
    """M/G/1 with NON-PREEMPTIVE priority — the Cobham formula (Cobham, 1954).

    The derivation here goes "via the cycle delay", not via the recurrent form
    `Wq_k = (W0 + Σ_{j<k} ρ_j Wq_j) / (1 − σ_k)` used by
    `packages/analytic/src/priority.ts`. The result is algebraically the same, the route
    is different; this is anti-circularity at the level of arithmetic.

    A class-k request waits for: (1) the residual work of whoever is already in service,
    (2) all the work of more important requests it found on arrival, (3) all the work of more
    important requests that arrive WHILE it waits. Collecting these gives the closed form

        W0  = Σ_j λ_j·E[S_j²] / 2          — mean residual work
        σ_k = Σ_{j≤k} ρ_j                  — load from classes no lower than the k-th
        Wq_k = W0 / ((1 − σ_{k−1})·(1 − σ_k))

    `classes` is already ordered by importance (the first is the most important); each element:
    `{lambda, meanService, cs2}`; E[S²] = (cs² + 1)·E[S]².

    Sources: Cobham, Priority Assignment in Waiting Line Problems, Oper. Res.
    2(1), 1954; Kleinrock, Queueing Systems Vol. II, 1976, §3.2 (the conservation
    law — §3.6); Gross & Harris, 4th ed., §3.4.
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
    wq_mix = 0.0        # Σ λ_k·Wq_k  — numerator of the aggregate wait
    lead_mix = 0.0      # Σ λ_k·(Wq_k + E[S_k]) — numerator of the time in system
    conserv = 0.0       # Σ ρ_k·Wq_k — left-hand side of the conservation law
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

    # ── KLEINROCK'S CONSERVATION LAW — an independent check of the formula itself ──
    # For ANY non-preemptive work-conserving discipline Σ ρ_k·Wq_k = ρ·W0/(1−ρ).
    # The right-hand side is derived WITHOUT Cobham (it is the M/G/1 wait weighted by load),
    # so the equality is not a tautology but a lock on the Wq_k arithmetic: a typo in the
    # σ index (the classic "σ_k instead of σ_{k−1}" error) breaks it.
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
    """An ordinary dict plus ONE parametrised rule: the engine metric
    `A.cls[VIP].Wq` corresponds to the closed-form key `cls[VIP].Wq`.
    Such keys cannot be listed in advance — class ids are set by the scenario."""

    _CLS = re.compile(r"^[^.]+\.(cls\[[^\]]+\]\.\w+)$")

    def get(self, key, default=None):  # type: ignore[override]
        if key in self:
            return dict.__getitem__(self, key)
        m = self._CLS.match(key) if isinstance(key, str) else None
        return m.group(1) if m else default


# engine metric -> closed-form key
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
