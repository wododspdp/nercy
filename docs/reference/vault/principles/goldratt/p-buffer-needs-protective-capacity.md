---
title: "A buffer without protective capacity is single-use / Буфер без защитной мощности — одноразовый"
type: principle
tags:
  - ops/toc
  - type/principle
aliases:
  - "A buffer without protective capacity is single-use"
  - "Буфер без защитной мощности — одноразовый"
---

# A buffer without protective capacity is single-use / Буфер без защитной мощности — одноразовый

**Автор:** Goldratt; замер проекта (ops-architect, Ф33)
**Формулировка:** Буфер восстанавливается только за счёт избытка мощности выше по потоку; если подчинение срезало эту мощность ровно до темпа ограничения, потраченный буфер не восстанавливается никогда.
**Смысл:** Защитная мощность — не «жирок», а условие работоспособности буфера. Оптимизация загрузки соседей ограничения до сотни процентов ломает защиту, ничего не давая взамен. ⚠ Понятие «protective capacity» подтверждается отдельно (Louw, Stellenbosch: «protective capacity: extra capacity at non-constraints above the system constraint's capacity»), но НЕ по книге Голдратта 1990: в полном тексте Watson et al. 2007 термин не встречается ни разу (аудит Ф52 п.7).
**Применение:** Проверяй не только размер буфера, но и время его восстановления; бесконечное время восстановления — отказ конструкции, а не мелкий недостаток.
**Группа:** Goldratt / ToC
**Связано:** [[f-buffer-protection]], [[p-drum-buffer-rope]], [[p-variability-buffering-law]], [[t-protective-capacity]]
**Источники:** [[goldratt-toc-1990]], [[ops-analytic]]
> [verify] — запись не сверена с первоисточником корпуса.
