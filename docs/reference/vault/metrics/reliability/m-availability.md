---
title: "Availability (nines) / Доступность («девятки»)"
type: metric
tags:
  - ops/reliability
  - type/metric
aliases:
  - "Availability (nines)"
  - "Доступность («девятки»)"
---

# Availability (nines) / Доступность («девятки»)

**Определение:** Доля времени доступности (окно 30 дней = 43 200 мин): 99.9% = 43 мин/мес; 99.95% = 21.6 мин/мес; 99.99% = 4.32 мин/мес; 99.999% = 26 сек/мес недоступности.
**Единица:** %
**Формула:** `Availability = MTBF/(MTBF + MTTR)`
**Категория:** Надёжность / SRE
**Связано:** [[m-mtbf]], [[m-mttr]], [[m-error-budget]]
**Источники:** [[google-sre]]
