---
title: "M/M/c and Erlang C / M/M/c и Erlang C"
type: formula
tags:
  - ops/formulas
  - type/formula
aliases:
  - "M/M/c and Erlang C"
  - "M/M/c и Erlang C"
---

# M/M/c and Erlang C / M/M/c и Erlang C

**Формула:** `ρ = λ/(c·μ); C(c, a) = [aᶜ/(c!(1−ρ))] / [Σ_{k=0}^{c−1} aᵏ/k! + aᶜ/(c!(1−ρ))]; Lq = ρ·C/(1−ρ); Wq = Lq/λ`
**Переменные:**
- `c` — число серверов
- `a` — предложенная нагрузка a = λ/μ
- `ρ` — загрузка λ/(c·μ)
- `C(c, a)` — вероятность ожидания (Erlang C)
**Условия:** Устойчивость ρ < 1 (здесь ρ = λ/(c·μ)). Пуассоновский поток, экспоненциальное обслуживание, c ОДИНАКОВЫХ приборов, ОБЩАЯ очередь, никто не уходит не дождавшись.
**Источники:** [[cachon-terwiesch]], [[projectproduction]]
> [verify] — запись не сверена с первоисточником корпуса.
