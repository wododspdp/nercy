---
title: "Cycle service level, expected shortage, fill rate / Цикловой сервис, ожидаемая нехватка, fill rate"
type: formula
tags:
  - ops/formulas
  - type/formula
aliases:
  - "Cycle service level, expected shortage, fill rate"
  - "Цикловой сервис, ожидаемая нехватка, fill rate"
---

# Cycle service level, expected shortage, fill rate / Цикловой сервис, ожидаемая нехватка, fill rate

**Формула:** `CSL = Φ(z); ESC = σ_DDLT·L(z); fill rate = 1 − σ_DDLT·L(z)/Q`
**Переменные:**
- `CSL` — вероятность НЕ уйти в дефицит за один цикл пополнения
- `ESC` — ожидаемая нехватка за цикл, в штуках
- `fill rate` — доля спроса, отгруженная из наличия
- `σ_DDLT` — СКО спроса за срок поставки, см. f-sigma-ddlt
- `Q` — размер партии пополнения
- `z` — страховой запас в единицах σ_DDLT
**Условия:** CSL от размера партии Q не зависит вообще; fill rate зависит. Требование «обеспечить сервис 95%» ДВУЗНАЧНО: под CSL и под fill rate получаются разные страховые запасы, и разница бывает больше самого запаса. Делитель в fill rate — ожидаемый спрос за ЦИКЛ пополнения; он равен Q только для политик непрерывного обзора (Q,R)/(s,Q).
**При нарушении предпосылок:** «Fill rate всегда выше CSL» — НЕ закон, а следствие крупной партии. Точное условие: fill ≥ CSL ⟺ Q ≥ σ_DDLT·L(z)/(1 − Φ(z)). При мелкой партии дефицит нечем размазывать, и fill проваливается НИЖЕ CSL.
**Связано:** [[f-loss-function]], [[f-sigma-ddlt]], [[f-safety-stock]], [[m-fill-rate]], [[m-cycle-service-level]]
**Источники:** [[silver-pyke-thomas]], [[ops-analytic]]
