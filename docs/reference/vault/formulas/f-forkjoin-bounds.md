---
title: "Fork-join: universal bounds on assembly time / Fork-join: универсальные границы времени сборки"
type: formula
tags:
  - ops/formulas
  - type/formula
aliases:
  - "Fork-join: universal bounds on assembly time"
  - "Fork-join: универсальные границы времени сборки"
---

# Fork-join: universal bounds on assembly time / Fork-join: универсальные границы времени сборки

**Формула:** `max_i W_i ≤ W_join ≤ Σ_i W_i`
**Переменные:**
- `W_i` — время прохождения i-й ветви
- `W_join` — время от разветвления до сборки всех ветвей
**Условия:** Границы не требуют предположений о распределениях и независимости — только неотрицательности времён ветвей. Верны всегда, поэтому годятся как проверка любого расчёта барьера.
**При нарушении предпосылок:** Замкнутого решения для fork-join сети очередей при трёх и более ветвях НЕ СУЩЕСТВУЕТ — точное значение внутри этих границ даёт только прогон. Опубликованный точный результат есть лишь для двух однородных ветвей M/M/1.
**Связано:** [[f-expected-max-exponential]], [[t-fork-join]], [[t-join-barrier]], [[p-barrier-waits-for-the-slowest]]
**Источники:** [[nelson-tantawi-1988]], [[ops-analytic]]
