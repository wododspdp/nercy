---
title: "Best / Worst / Practical Worst Case / Best / Worst / Practical Worst Case (Factory Physics)"
type: formula
tags:
  - ops/formulas
  - type/formula
aliases:
  - "Best / Worst / Practical Worst Case"
  - "Best / Worst / Practical Worst Case (Factory Physics)"
---

# Best / Worst / Practical Worst Case / Best / Worst / Practical Worst Case (Factory Physics)

**Формула:** `W0 = rb·T0; Best case: CT = T0 при WIP ≤ W0; PWC: CT = T0 + (WIP−1)/rb; TH = WIP/(W0 + WIP − 1)·rb`
**Переменные:**
- `W0` — критический WIP
- `rb` — bottleneck rate (темп узкого места)
- `T0` — raw process time (чистое время процесса)
- `WIP` — незавершённое производство
- `CT` — время цикла
- `TH` — пропускная способность
**Условия:** Три опорных случая для ОДНОЙ линии при заданном WIP. Best case — идеальная синхронность без вариабельности; PWC (practical worst case) — максимальная случайность при СБАЛАНСИРОВАННОЙ линии (станции равной мощности, экспоненциальные времена). Все три связаны законом Литтла: TH·CT = WIP.
**При нарушении предпосылок:** Worst case здесь не выписан: это линия, где вся работа собрана в одну партию. Best case дан только до критического WIP; дальше время цикла растёт линейно, а пропускная способность упирается в горлышко. На НЕсбалансированной линии PWC перестаёт быть «практическим худшим» и занижает реальное время цикла — сперва проверь, что мощности станций близки.
**Источники:** [[factory-physics]]
