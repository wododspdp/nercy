---
title: "Net profit and ROI in throughput accounting / Прибыль и отдача в учёте прохода"
type: metric
tags:
  - ops/toc
  - type/metric
aliases:
  - "Net profit and ROI in throughput accounting"
  - "Прибыль и отдача в учёте прохода"
---

# Net profit and ROI in throughput accounting / Прибыль и отдача в учёте прохода

**Определение:** Прибыль как проход за вычетом операционных расходов и отдача как отношение этой прибыли к связанным средствам.
**Единица:** $ / %
**Формула:** `NP = T − OE; ROI = (T − OE)/I`
**Ловушка:** Приоритет ToC — рост T, а не снижение I и OE: последние ограничены нулём снизу, а проход сверху не ограничен. Решение оценивают по ΔT − ΔOE, а не по экономии.
**Категория:** ToC / учёт прохода
**Связано:** [[m-throughput-money]], [[m-operating-expense]], [[m-inventory-investment]], [[m-roic]]
**Источники:** [[goldratt-toc-1990]], [[corbett-1998]]
