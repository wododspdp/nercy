---
title: "WIP (Work in Process) / Незавершённое производство"
type: metric
tags:
  - ops/flow
  - type/metric
aliases:
  - "WIP (Work in Process)"
  - "Незавершённое производство"
---

# WIP (Work in Process) / Незавершённое производство

**Определение:** Работа между стартом и финишем маршрута.
**Единица:** units
**Формула:** `WIP = TH × CT (Little)`
**Ловушка:** Goodhart-риск: снижение WIP любой ценой ломает поток.
**Категория:** Поток
**Связано:** [[core-wip]], [[core-little]], [[m-throughput]], [[m-cycle-time]]
**Источники:** [[little-1961]]
