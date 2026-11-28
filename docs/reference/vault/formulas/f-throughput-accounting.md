---
title: "Throughput accounting (T, I, OE) / Учёт прохода (T, I, OE)"
type: formula
tags:
  - ops/formulas
  - type/formula
aliases:
  - "Throughput accounting (T, I, OE)"
  - "Учёт прохода (T, I, OE)"
---

# Throughput accounting (T, I, OE) / Учёт прохода (T, I, OE)

**Формула:** `T = выручка − TVC; NP = T − OE; ROI = (T − OE)/I; решение выгодно, если ΔT − ΔOE > 0`
**Переменные:**
- `T` — проход (throughput) — деньги, которые система зарабатывает через продажи
- `TVC` — полностью переменные затраты (truly variable costs)
- `I` — деньги, связанные в системе (инвестиции/запасы)
- `OE` — операционные расходы — деньги на превращение I в T
- `NP` — чистая прибыль
**Условия:** Приоритет ToC: рост T важнее снижения I и OE, потому что T не ограничен сверху, а I и OE ограничены нулём.
**При нарушении предпосылок:** Проход — НЕ прибыль: операционные расходы в T не вычтены. Поэтому сравнение планов «по проходу» и «по прибыли» может дать разные знаки, если OE близок к T.
**Связано:** [[p-throughput-accounting]], [[f-throughput-per-constraint-minute]], [[m-operating-expense]], [[m-throughput-money]]
**Источники:** [[goldratt-toc-1990]], [[goldratt-haystack-1990]], [[corbett-1998]], [[ops-analytic]]
