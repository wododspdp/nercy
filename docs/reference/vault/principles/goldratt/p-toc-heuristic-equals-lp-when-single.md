---
title: "The ToC mix heuristic is optimal only with one binding resource / Эвристика ToC оптимальна только при ОДНОМ перегруженном ресурсе"
type: principle
tags:
  - ops/toc
  - type/principle
aliases:
  - "The ToC mix heuristic is optimal only with one binding resource"
  - "Эвристика ToC оптимальна только при ОДНОМ перегруженном ресурсе"
---

# The ToC mix heuristic is optimal only with one binding resource / Эвристика ToC оптимальна только при ОДНОМ перегруженном ресурсе

**Автор:** Plenert; замер проекта (ops-architect, Ф33) (1993)
**Формулировка:** Ранжирование по проходу на единицу ограничения совпадает с оптимумом ровно тогда, когда ограничивающий ресурс один; при нескольких одновременно перегруженных ресурсах оно систематически проигрывает линейному программированию.
**Смысл:** Правило ToC — не приближение с малой ошибкой, а точный метод в узком классе задач. Вне класса ошибка не мала, а значима. ⚠ Luebbe & Finch стоят здесь как источник ЭКВИВАЛЕНТНОСТИ при одном ограничении («In their examples LP and the $ return/constraint unit analysis give identical results» — цит. по Balakrishnan & Cheng, 2000), а НЕ как источник субоптимальности; за расхождение при нескольких ограничениях отвечает Plenert (1993).
**Применение:** Сначала посчитай загрузку всех ресурсов при полном спросе. Один перегружен — считай по ToC; два и больше — нужен ЛП.
**Группа:** Goldratt / ToC
**Связано:** [[f-throughput-per-constraint-minute]], [[f-lp-canonical]], [[m-lp-heuristic-gap]], [[p-toc-product-mix-ranking]]
**Источники:** [[plenert-1993]], [[luebbe-finch-1992]], [[ops-analytic]]
