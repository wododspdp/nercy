---
title: "Expected Shortage per Cycle (ESC) / Ожидаемая нехватка за цикл"
type: metric
tags:
  - ops/supply-chain
  - type/metric
aliases:
  - "Expected Shortage per Cycle (ESC)"
  - "Ожидаемая нехватка за цикл"
---

# Expected Shortage per Cycle (ESC) / Ожидаемая нехватка за цикл

**Определение:** Сколько единиц спроса в среднем не будет закрыто за один цикл пополнения. Мост между цикловым сервисом и долей спроса из наличия.
**Единица:** units
**Формула:** `ESC = σ_DDLT·L(z), где L — функция потерь стандартной нормали`
**Ловушка:** ESC считается на ЦИКЛ, а не на период: сравнивать её с месячным дефицитом напрямую нельзя, нужно домножить на число циклов.
**Категория:** Логистика / запасы
**Связано:** [[m-cycle-service-level]], [[m-fill-rate]], [[m-backorder-rate]]
**Источники:** [[goetschalckx-lsd]], [[silver-pyke-thomas]], [[ops-analytic]]
