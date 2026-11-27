# -*- coding: utf-8 -*-
"""
Минимальная статистика без scipy: распределение Стьюдента через регуляризованную неполную
бета-функцию (Numerical Recipes in C, 2-е изд., §6.4), тест Уэлча, TOST, мощность.

Самопроверка (`python stats_util.py`) сверяет t_cdf с ОПУБЛИКОВАННЫМИ табличными квантилями —
это независимый маршрут для самой статистики, иначе тест на разность средних проверялся бы
собственной реализацией.
"""
from __future__ import annotations

import math

Z_975 = 1.959963984540054   # Φ⁻¹(0.975)
Z_80 = 0.8416212335729143   # Φ⁻¹(0.80)  — мощность 80%
POWER_K = Z_975 + Z_80      # 2.801585…


def _betacf(a: float, b: float, x: float) -> float:
    MAXIT, EPS, FPMIN = 300, 3e-16, 1e-300
    qab, qap, qam = a + b, a + 1.0, a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < FPMIN:
        d = FPMIN
    d = 1.0 / d
    h = d
    for m in range(1, MAXIT + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < FPMIN:
            d = FPMIN
        c = 1.0 + aa / c
        if abs(c) < FPMIN:
            c = FPMIN
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < FPMIN:
            d = FPMIN
        c = 1.0 + aa / c
        if abs(c) < FPMIN:
            c = FPMIN
        d = 1.0 / d
        de = d * c
        h *= de
        if abs(de - 1.0) < EPS:
            break
    return h


def betai(a: float, b: float, x: float) -> float:
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    bt = math.exp(
        math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log1p(-x)
    )
    if x < (a + 1.0) / (a + b + 2.0):
        return bt * _betacf(a, b, x) / a
    return 1.0 - bt * _betacf(b, a, 1.0 - x) / b


def t_cdf(t: float, df: float) -> float:
    """P(T ≤ t) для распределения Стьюдента с df степенями свободы."""
    x = df / (df + t * t)
    ib = betai(df / 2.0, 0.5, x)          # = 2·P(T > |t|)
    return 1.0 - 0.5 * ib if t > 0 else 0.5 * ib


def t_ppf(p: float, df: float) -> float:
    """Квантиль Стьюдента бисекцией по t_cdf (монотонна)."""
    lo, hi = -1e3, 1e3
    for _ in range(200):
        mid = (lo + hi) / 2.0
        if t_cdf(mid, df) < p:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


def mean_sd(xs: list[float]) -> tuple[float, float]:
    n = len(xs)
    m = sum(xs) / n
    if n < 2:
        return m, 0.0
    v = sum((x - m) ** 2 for x in xs) / (n - 1)
    return m, math.sqrt(v)


class Welch:
    """Тест Уэлча на разность средних двух независимых выборок + TOST + мощность."""

    def __init__(self, xs: list[float], ys: list[float], rel_margin: float = 0.10):
        self.nx, self.ny = len(xs), len(ys)
        self.mx, self.sx = mean_sd(xs)
        self.my, self.sy = mean_sd(ys)
        vx, vy = self.sx ** 2 / self.nx, self.sy ** 2 / self.ny
        self.se = math.sqrt(vx + vy)
        self.diff = self.mx - self.my
        self.pooled = (self.mx + self.my) / 2.0
        denom = (vx ** 2 / (self.nx - 1) + vy ** 2 / (self.ny - 1))
        self.df = (vx + vy) ** 2 / denom if denom > 0 else float(self.nx + self.ny - 2)

        if self.se > 0:
            self.t = self.diff / self.se
            self.p = 2.0 * (1.0 - t_cdf(abs(self.t), self.df))
            tc = t_ppf(0.975, self.df)
            self.ci = (self.diff - tc * self.se, self.diff + tc * self.se)
        else:
            self.t = 0.0
            self.p = 1.0
            self.ci = (0.0, 0.0)

        # граница эквивалентности — допуск проекта (Прил. E, analytic ±10%)
        self.delta = rel_margin * abs(self.pooled)
        if self.se > 0 and self.delta > 0:
            p1 = 1.0 - t_cdf((self.diff + self.delta) / self.se, self.df)   # H01: diff ≤ −δ
            p2 = t_cdf((self.diff - self.delta) / self.se, self.df)         # H02: diff ≥ +δ
            self.p_tost = max(p1, p2)
        else:
            self.p_tost = 1.0

        # минимальное расхождение, которое схема ловит при α=0.05 и мощности 80%
        self.mde = POWER_K * self.se
        self.mde_rel = self.mde / abs(self.pooled) if self.pooled else float("nan")
        self.rel = self.diff / self.pooled if self.pooled else float("nan")

        # Вырожденный случай: ОБЕ выборки — одна и та же константа (нулевая дисперсия,
        # нулевая разность). Статистика тут бессильна (относительная граница ±10% от нуля
        # есть ноль), но утверждение сильнее любого TOST: значения совпали ТОЧНО.
        # Пример — Wq станции с нулевым буфером: заявка входит только на свободный сервер,
        # поэтому ожидание тождественно 0 в обеих реализациях.
        self.exact = (self.se == 0.0 and self.diff == 0.0)

    def verdict(self) -> str:
        if self.exact:
            return "ТОЖДЕСТВО"
        equiv = self.p_tost < 0.05
        signif = self.p < 0.05
        if equiv and not signif:
            return "СОШЛОСЬ"
        if equiv and signif:
            return "СОШЛОСЬ*"      # сдвиг статистически значим, но внутри допуска
        if signif:
            return "РАСХОЖДЕНИЕ"
        return "НЕ РАЗРЕШЕНО"      # мощности не хватает даже на ±10%


def _selftest() -> int:
    """Против опубликованных квантилей Стьюдента (любой стат. справочник, таблица t)."""
    cases = [
        (0.975, 1, 12.706), (0.975, 5, 2.571), (0.975, 10, 2.228),
        (0.975, 30, 2.042), (0.975, 120, 1.980), (0.95, 10, 1.812),
        (0.99, 20, 2.528), (0.975, 1_000_000, 1.960),
    ]
    bad = 0
    for p, df, want in cases:
        got = t_ppf(p, df)
        ok = abs(got - want) < 0.0015
        print(f"  t_ppf({p}, df={df}) = {got:.4f}  таблица {want}  {'ok' if ok else 'ПРОВАЛ'}")
        if not ok:
            bad += 1
    # мутация: заведомо неверное df обязано провалить сверку — иначе тест ничего не проверяет
    mutant = t_ppf(0.975, 5 + 1)
    assert abs(mutant - 2.571) > 0.0015, "мутационная проверка: t_ppf нечувствительна к df"
    print(f"  мутация df=5→6: {mutant:.4f} ≠ 2.571 ✓")
    return bad


if __name__ == "__main__":
    raise SystemExit(1 if _selftest() else 0)
