---
title: "Error Budget / Бюджет ошибок"
type: metric
tags:
  - ops/reliability
  - type/metric
aliases:
  - "Error Budget"
  - "Бюджет ошибок"
---

# Error Budget / Бюджет ошибок

**Определение:** Допустимый объём ненадёжности за окно. При SLO 99.9% ≈ 43 мин/мес.
**Единица:** %
**Формула:** `Error budget = 1 − SLO`
**Категория:** Надёжность / SRE
**Связано:** [[m-slo]], [[m-availability]]
**Источники:** [[google-sre]]
