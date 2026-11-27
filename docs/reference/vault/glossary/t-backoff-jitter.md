---
title: "Exponential backoff and jitter / Экспоненциальная выдержка и джиттер"
type: term
tags:
  - ops/distributed-systems
  - type/term
aliases:
  - "Exponential backoff and jitter"
  - "Экспоненциальная выдержка и джиттер"
---

# Exponential backoff and jitter / Экспоненциальная выдержка и джиттер

**Определение:** Пауза перед повтором растёт геометрически и размывается случайно, чтобы клиенты, отказавшие одновременно, не вернулись одновременно.
**Группа:** Распределённые системы: повторы и сообщения
**Связано:** [[t-retry-load]], [[t-variability]]
