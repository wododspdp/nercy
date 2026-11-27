---
title: "Erlang B (loss, M/M/c/c) / Erlang B (потери, M/M/c/c)"
type: formula
tags:
  - ops/formulas
  - type/formula
aliases:
  - "Erlang B (loss, M/M/c/c)"
  - "Erlang B (потери, M/M/c/c)"
---

# Erlang B (loss, M/M/c/c) / Erlang B (потери, M/M/c/c)

**Формула:** `B(c, a) = (aᶜ/c!) / Σ_{k=0}^{c} (aᵏ/k!), a = λ/μ`
**Переменные:**
- `c` — число серверов (мест)
- `a` — предложенная нагрузка a = λ/μ
- `B(c, a)` — вероятность блокировки (потери вызова)
**Условия:** Система с потерями: прибывший при занятых c серверах теряется (без очереди).
**Источники:** [[cachon-terwiesch]], [[projectproduction]]
> [verify] — запись не сверена с первоисточником корпуса.
