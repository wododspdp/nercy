---
title: "Buffer protection and protective capacity (DBR) / Защита буфером и защитная мощность (DBR)"
type: formula
tags:
  - ops/formulas
  - type/formula
aliases:
  - "Buffer protection and protective capacity (DBR)"
  - "Защита буфером и защитная мощность (DBR)"
---

# Buffer protection and protective capacity (DBR) / Защита буфером и защитная мощность (DBR)

**Формула:** `bufferHours = bufferUnits/drumRate; starvationHours = max(0, disruptionHours − bufferHours); minBufferUnits = drumRate·disruptionHours; refillHours = consumedUnits/(upstreamCapacity − drumRate)`
**Переменные:**
- `drumRate` — темп барабана — темп ограничения
- `bufferUnits` — размер буфера перед ограничением, в штуках
- `disruptionHours` — длительность сбоя выше по потоку
- `upstreamCapacity` — мощность участка выше по потоку
- `protectiveCapacity` — избыток мощности выше по потоку: upstreamCapacity − drumRate
**Условия:** Буфер меряется во ВРЕМЕНИ работы ограничения, а не в штуках: сравнивать штуки с часами нельзя.
**При нарушении предпосылок:** Если подчинение срезало мощность выше по потоку ровно до барабана, защитная мощность обращается в ноль и буфер, потратившись однажды, не восстанавливается НИКОГДА — время пополнения уходит в бесконечность.
**Связано:** [[p-drum-buffer-rope]], [[f-rope-release]], [[t-buffer]], [[t-protective-capacity]], [[t-buffer-hours]]
**Источники:** [[goldratt-toc-1990]], [[ops-analytic]]
