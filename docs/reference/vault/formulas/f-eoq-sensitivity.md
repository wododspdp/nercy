---
title: "EOQ cost sensitivity (flatness of the total cost curve) / Чувствительность затрат EOQ (плоскость кривой)"
type: formula
tags:
  - ops/formulas
  - type/formula
aliases:
  - "EOQ cost sensitivity (flatness of the total cost curve)"
  - "Чувствительность затрат EOQ (плоскость кривой)"
---

# EOQ cost sensitivity (flatness of the total cost curve) / Чувствительность затрат EOQ (плоскость кривой)

**Формула:** `TC(Q)/TC(Q*) = ½·(Q/Q* + Q*/Q)`
**Переменные:**
- `Q` — фактический размер заказа
- `Q*` — оптимальный размер заказа (см. f-eoq)
- `TC` — сумма затрат на заказ и на хранение
**Условия:** Отношение симметрично: ошибка «в k раз» стоит одинаково в обе стороны. Не зависит ни от D, ни от S, ни от H.
**При нарушении предпосылок:** Практический вывод обратен интуиции: кривая около оптимума очень плоская, поэтому торг за «точный Q*» почти никогда не окупается — раньше окупится снижение стоимости заказа S.
**Связано:** [[f-eoq]], [[f-batch-ucurve]], [[t-u-curve]]
**Источники:** [[silver-pyke-thomas]], [[ops-analytic]]
