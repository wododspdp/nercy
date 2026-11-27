---
title: "Western Electric Signal Detection Rules (run-tests) / Правила детекции сигналов (XmR / Western Electric)"
type: principle
tags:
  - ops/variation
  - type/principle
aliases:
  - "Western Electric Signal Detection Rules (run-tests)"
  - "Правила детекции сигналов (XmR / Western Electric)"
---

# Western Electric Signal Detection Rules (run-tests) / Правила детекции сигналов (XmR / Western Electric)

**Автор:** Western Electric Co. (излагает Wheeler) (1956)
**Формулировка:** 1) Точка вне 3-сигма пределов. 2) Две из трёх подряд по одну сторону и дальше 2 сигма от центральной линии. 3) Четыре из пяти подряд по одну сторону и дальше 1 сигма от центральной линии. 4) Восемь точек подряд по одну сторону от центральной линии (run).
**Смысл:** Формальные правила отличить сигнал (особую причину) от шума (общей вариации) на контрольной карте XmR. ⚠ Правила ввёл Western Electric (Handbook, 1956) — Уилер их излагает и сам называет чужими; ходовое «8 правил Western Electric» — это набор Нельсона (1984), там же run считается по девяти точкам, а не по восьми.
**Применение:** Реагируй на процесс только при срабатывании правила детекции; остальное — шум, вмешательство в который есть tampering.
**Группа:** Wheeler (SPC/XmR)
**Связано:** [[p-funnel-experiment]], [[f-xmr-limits]]
**Источники:** [[western-electric-1956]], [[wheeler-uv]]
