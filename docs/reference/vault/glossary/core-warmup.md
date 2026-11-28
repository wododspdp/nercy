---
title: "Warmup / transient"
type: core
tags:
  - ops/core
  - type/core
aliases:
  - "Warmup / transient"
---

# Warmup / transient

**Определение:** Отбрасывание начального переходного периода в стационарной модели.
**Принцип:** Режь по выходу метрики на плато (Welch), не по фикс. числу — иначе смещение.
**Подход:** Симуляция / output analysis
**Типы бизнеса:** Сервисный / on-demand; Поточный / repetitive (линия)
**Источники:** [[law-sim]]
