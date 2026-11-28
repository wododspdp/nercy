---
title: "OEE (Overall Equipment Effectiveness) / Общая эффективность оборудования"
type: metric
tags:
  - ops/flow
  - type/metric
aliases:
  - "OEE (Overall Equipment Effectiveness)"
  - "Общая эффективность оборудования"
---

# OEE (Overall Equipment Effectiveness) / Общая эффективность оборудования

**Определение:** Интегральная эффективность оборудования; концепцию OEE ввёл Seiichi Nakajima в рамках TPM.
**Единица:** %
**Формула:** `OEE = Availability × Performance × Quality`
**Бенчмарк:** ≈85% (world-class, дискретное производство): Availability 90% × Performance 95% × Quality 99% = 84.6% ([[oee-vorne]]) — контекстно-зависим
**Ловушка:** Бенчмарк 85% и компоненты (90/95/99) — из вторичных индустриальных источников (oee.com/Vorne: «It is often thought that a World-Class OEE score is 85%»), не из оригинальных книг Nakajima; применим к дискретному производству, не к process industries. ⚠ Ходовые «Quality 99.9%» и «85.4%» источником опровергнуты: произведение даёт 84.6%, а «мирового класса 85%» — отдельное округлённое утверждение страницы, а не результат перемножения.
**Категория:** Поток
**Связано:** [[core-oee]], [[m-teep]], [[m-utilization]]
**Источники:** [[oee-vorne]]
