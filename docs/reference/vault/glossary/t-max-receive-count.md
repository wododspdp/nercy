---
title: "Max receive count / max attempts / Лимит попыток"
type: term
tags:
  - ops/distributed-systems
  - type/term
aliases:
  - "Max receive count / max attempts"
  - "Лимит попыток"
---

# Max receive count / max attempts / Лимит попыток

**Определение:** Сколько раз сообщение может быть получено на обработку до ухода в мёртвую очередь. Слишком низкий лимит отправляет туда то, что починилось бы повтором.
**Группа:** Распределённые системы: повторы и сообщения
**Связано:** [[t-dead-letter-queue]], [[t-retry-load]]
