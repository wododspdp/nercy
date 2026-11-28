---
title: "sMAPE / Симметричная MAPE"
type: metric
tags:
  - ops/forecasting
  - type/metric
aliases:
  - "sMAPE"
  - "Симметричная MAPE"
---

# sMAPE / Симметричная MAPE

**Определение:** Симметризованный вариант MAPE.
**Единица:** %
**Формула:** `= mean(200·|y−ŷ|/(y+ŷ))`
**Ловушка:** Может быть отрицательной; Hyndman & Koehler не рекомендуют.
**Категория:** Прогнозирование
**Связано:** [[m-mape]], [[m-mase]]
**Источники:** [[hyndman-koehler-2006]]
