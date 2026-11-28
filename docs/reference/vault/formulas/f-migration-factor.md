---
title: "Constraint migration factor (limit of elevation) / Коэффициент переезда ограничения (предел расширения)"
type: formula
tags:
  - ops/formulas
  - type/formula
aliases:
  - "Constraint migration factor (limit of elevation)"
  - "Коэффициент переезда ограничения (предел расширения)"
---

# Constraint migration factor (limit of elevation) / Коэффициент переезда ограничения (предел расширения)

**Формула:** `migrationFactor = nextLimit/cap; wastedCapacity = cap·(factor − migrationFactor) при factor > migrationFactor`
**Переменные:**
- `cap` — мощность текущего ограничения
- `nextLimit` — следующий предел системы: мощность второго кандидата или спрос
- `factor` — во сколько раз расширяем ограничение
- `wastedCapacity` — купленная мощность, которая не даёт прохода
**Условия:** Прирост пропускной способности линеен ровно до migrationFactor; дальше ограничение ПЕРЕЕЗЖАЕТ, и прирост обрывается.
**При нарушении предпосылок:** Линейная экстраполяция «расширил вдвое — получил вдвое» переоценивает эффект тем сильнее, чем ближе второй кандидат. Это тот же излом, что и граница диапазона теневой цены (f-rhs-range), только выраженный в мощности.
**Связано:** [[p-five-focusing-steps]], [[f-toc-capacity]], [[f-rhs-range]], [[t-elevate]]
**Источники:** [[goldratt-toc-1990]], [[ops-analytic]]
