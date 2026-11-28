---
title: "Pinball / quantile loss"
type: core
tags:
  - ops/core
  - type/core
aliases:
  - "Pinball / quantile loss"
---

# Pinball / quantile loss

**Определение:** Оценка квантильного прогноза уровня τ.
**Формула:** `L_τ = (y−ŷ)·τ если y≥ŷ, иначе (ŷ−y)·(1−τ)`
**Принцип:** Штрафует и точку, и ширину интервала; среднее по τ ≈ CRPS.
**Подход:** Прогнозирование
**Типы бизнеса:** Сервисный / on-demand
**Источники:** [[fpp3]]
