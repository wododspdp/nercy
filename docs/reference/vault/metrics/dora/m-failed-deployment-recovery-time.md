---
title: "Failed Deployment Recovery Time (ex-MTTR) / Время восстановления после неудачного деплоя"
type: metric
tags:
  - ops/dora
  - type/metric
aliases:
  - "Failed Deployment Recovery Time (ex-MTTR)"
  - "Время восстановления после неудачного деплоя"
---

# Failed Deployment Recovery Time (ex-MTTR) / Время восстановления после неудачного деплоя

**Определение:** Время восстановления сервиса после неудачного развёртывания (ранее — MTTR).
**Единица:** time
**Бенчмарк:** Elite: <1 часа (2024, [[dora-2024]])
**Ловушка:** Кластеры DORA меняются год к году (High сократился с 31% в 2023 до 22% в 2024) — фиксировать год отчёта.
**Категория:** DORA (software delivery)
**Связано:** [[m-change-failure-rate]], [[m-mttr]]
**Источники:** [[dora-2024]]
> [verify] — запись не сверена с первоисточником корпуса.
