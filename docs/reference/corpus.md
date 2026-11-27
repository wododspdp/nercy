# Справочный корпус по операционному менеджменту (источник истины для packages/tasks/src/reference/)

> ПРАВИЛО: данные справочника наполняются ТОЛЬКО из этого корпуса. Всё, чего здесь нет,
> НЕ выдумывается из памяти LLM. Сомнение → поле `verify: true`. Корпус сверен по
> первоисточникам (Little 1961, Kingman 1961 / Factory Physics 3rd ed. p.288,
> Pollaczek–Khinchine, Wheeler XmR E2=2.660 D4=3.268, Hyndman & Koehler 2006,
> Google SRE, oee.com/Vorne, MoreSteam/iSixSigma). Бенчмарки дрейфуют — фиксируй год.

## Раздел 1. КАТАЛОГ KPI И МЕТРИК

### 1.1 Потоковые метрики (Flow)
- **Throughput / Пропускная способность (TH)** — units/time. Число единиц на выходе в единицу времени. Ловушка: локальный throughput ≠ системный (его задаёт узкое место). Источник: Hopp & Spearman.
- **WIP (Work in Process) / Незавершённое производство** — units. Работа между стартом и финишем маршрута. Связь: WIP = TH × CT (Little). Goodhart-риск: снижение WIP любой ценой ломает поток.
- **Cycle Time / Время цикла (CT)** — time. Время прохождения единицы через процесс.
- **Lead Time / Время выполнения (LT)** — time. От заказа до поставки клиенту. LT ≥ CT.
- **Takt Time / Такт** — time/unit. Takt = доступное время / спрос клиента. Ритм спроса.
- **Flow Time / Время потока** — time. Синоним времени в системе (W у Little).
- **Flow Efficiency / Эффективность потока** — %. = value-add time / total lead time. Обычно очень низкая (часто <10%; бенчмарк контекстно-зависим).
- **Process Cycle Efficiency (PCE) / Эффективность цикла процесса** — %. = value-add time / total cycle time. Lean-версия flow efficiency.
- **Utilization / Загрузка (ρ, u)** — %. Доля времени занятости ресурса. Ловушка: при >85–90% очереди растут нелинейно (Kingman).
- **OEE (Overall Equipment Effectiveness) / Общая эффективность оборудования** — %. = Availability × Performance × Quality. «Мировой класс» ≈ 85% (Availability 90% × Performance 95% × Quality 99% = 84.6%). Источник: oee.com (Vorne): «It is often thought that a World-Class OEE score is 85%», компоненты — из alt-текста картинки той же страницы: «…based on having 90% Availability, 95% Performance, and 99% Quality». 🔴 Прежние «Quality ~99.9% = 85.4%» источником ОПРОВЕРГНУТЫ (аудит Ф52 п.7, 2026-08-10); концепцию OEE ввёл Seiichi Nakajima в рамках TPM. Бенчмарк применим к дискретному производству, не к process industries.
- **TEEP (Total Effective Equipment Performance) / Полная эффективность оборудования** — %. = OEE × Utilization (Loading) = Availability × Performance × Quality × Utilization. Измеряет продуктивность относительно ВСЕГО календарного времени (8 760 ч/год). Utilization = Planned Production Time / All Calendar Time. Источник: oee.com.
- **Capacity / Мощность** — units/time. Максимальная устойчивая скорость.

### 1.2 Метрики очередей (Queueing)
- **Queue Length (Lq) / Длина очереди** — units. Среднее число ждущих.
- **Wait Time (Wq) / Время ожидания** — time. Среднее время в очереди.
- **Server Utilization (ρ)** — %. ρ = λ/(c·μ).
- **Coefficient of Variation (CV, c) / Коэффициент вариации** — безразмерный. c = σ/μ; c² — squared CV. Мера вариабельности.

### 1.3 Метрики качества (Quality)
- **First Pass Yield (FPY) / Выход с первого прохода** — %. Доля годных без переделки на одной операции.
- **Rolled Throughput Yield (RTY) / Сквозной выход** — %. = произведение FPY всех шагов. Ловушка: скрытая фабрика (hidden factory).
- **DPMO (Defects Per Million Opportunities) / Дефектов на миллион возможностей** — ppm. = (дефекты × 1 000 000)/(единицы × возможности).
- **Sigma Level / Уровень сигма** — σ. С учётом сдвига 1.5σ: 6σ = 3.4 DPMO, 5σ = 233, 4σ ≈ 6 210, 3σ ≈ 66 807. Источник: MoreSteam, iSixSigma.
- **Defect Rate / Уровень дефектов** — %/ppm.
- **Rework Rate / Уровень переделок** — %.
- **Cp / Cpk (Process Capability) / Индексы воспроизводимости** — Cp = (USL−LSL)/6σ; Cpk = min[(USL−μ),(μ−LSL)]/3σ.
- **Scrap Rate / Уровень брака** — %.

### 1.4 Надёжность / SRE
- **SLI (Service Level Indicator) / Индикатор уровня сервиса** — %. Измеримый показатель (напр. доля успешных запросов = (total − 5xx)/total). Источник: Google SRE.
- **SLO (Service Level Objective) / Целевой уровень сервиса** — %. Целевое значение SLI за окно.
- **SLA (Service Level Agreement) / Соглашение об уровне сервиса** — контракт с последствиями.
- **Error Budget / Бюджет ошибок** — %. = 1 − SLO. При 99.9% ≈ 43 мин/мес.
- **Availability / Доступность (nines)** — %. Базис 30 дней (43 200 мин): 99.9% = 43.2 мин/мес; 99.95% = 21.6; 99.99% = **4.32**; 99.999% = 25.9 с. ⚠ Ходовое «4.4 мин» получается при базисе 30.44 дня — смешение базисов в одной таблице и есть источник ошибки, поэтому базис указан явно (Google SRE, Appendix A).
- **MTTR (Mean Time To Repair/Restore)** — time.
- **MTBF (Mean Time Between Failures)** — time.
- **MTTF (Mean Time To Failure)** — time (неремонтируемые системы).
- **MTTA (Mean Time To Acknowledge)** — time.
- **Incident Rate / Частота инцидентов** — count/time.
- **Toil / Рутина** — %. Ручная, повторяющаяся, автоматизируемая работа без долгосрочной ценности. Google SRE: «We cap the amount of time SREs spend on purely operational work at 50%; at minimum, 50% of an SRE's time should be allocated to engineering projects». Средний toil в опросах Google ≈ 33%.

### 1.5 Логистика / цепочки поставок / инвентарь
- **Inventory Turns / Оборачиваемость запасов** — раз/год. = COGS / средний запас.
- **Days of Supply / Days Sales of Inventory (DSI) / Дни запаса** — дни. = 365 / inventory turns.
- **Fill Rate / Уровень удовлетворения спроса** — %. Доля спроса, закрытая из наличия без бэкордеров.
- **OTIF (On-Time In-Full) / Вовремя и в полном объёме** — %. = on-time × in-full (Gartner: «calculated by multiplying fill rate by on time»). Walmart ввёл OTIF в 2017; с сентября 2020 порог был 98%; с 1 февраля 2024 Walmart снизил цели до 90% on-time и 95% in-full (Forbes, Steve Banker, 01.02.2024). Фиксировать год. 🔴 Атрибуция разведена (аудит Ф52 п.7): «штраф 3% COGS» и слово «prepaid» статье Forbes НЕ принадлежат — в ней стоит «Walmart suppliers are currently paying 0.16% of the cost of goods sold in fines»; 3% COGS идёт из отраслевых материалов 2020 г., разбивка prepaid/collect — из SPS Commerce.
- **Perfect Order Rate / Уровень идеального заказа** — %. OTIF + без повреждений + верные документы + верный счёт.
- **Order Cycle Time / Время цикла заказа** — time.
- **Backorder Rate / Уровень недопоставок** — %.
- **Stockout Rate / Уровень дефицита** — %.
- **Safety Stock Coverage / Покрытие страховым запасом** — дни/units.
- **Cash-to-Cash Cycle / Денежный цикл** — дни. = DSI + DSO − DPO.

### 1.6 Прогнозирование (Forecasting)
- **MAPE** — %. = mean(|(y−ŷ)/y|). Ловушка: взрывается около нуля, асимметрично штрафует.
- **sMAPE** — %. = mean(200·|y−ŷ|/(y+ŷ)). Может быть отрицательной; Hyndman & Koehler не рекомендуют.
- **MASE** — безразмерный. = MAE / MAE наивного (in-sample) прогноза. Рекомендован Hyndman & Koehler (2006).
- **Bias / MPE** — %. Средняя ошибка со знаком.
- **Forecast Accuracy / Точность прогноза** — %. = 1 − ошибка.
- **Tracking Signal / Следящий сигнал** — = сумма ошибок / MAD.
- **Pinball Loss / Quantile Loss** — для квантильных (вероятностных) прогнозов.

### 1.7 Экономические / юнит-экономика
- **Contribution Margin / Маржинальная прибыль** — цена − переменные затраты.
- **Gross Margin / Валовая маржа** — %.
- **CAC (Customer Acquisition Cost) / Стоимость привлечения клиента** — $.
- **LTV (Lifetime Value) / Пожизненная ценность** — $.
- **LTV/CAC** — отношение (часто целятся ≥3; бенчмарк контекстно-зависим).
- **Cost of Delay (CoD) / Стоимость задержки** — $/time. Источник: Reinertsen.
- **CD3 (Cost of Delay Divided by Duration)** — = CoD/duration.
- **WSJF (Weighted Shortest Job First)** — = CoD / job size (длительность работы).
- **Cost per Transaction/Order / Стоимость транзакции/заказа** — $.
- **Revenue per Employee / Выручка на сотрудника** — $.
- **ROIC / Рентабельность инвестированного капитала** — %.

### 1.8 Клиентские / сервисные
- **NPS (Net Promoter Score)** — −100..+100. = %промоутеров − %детракторов.
- **CSAT / Удовлетворённость клиента** — %.
- **Service Level (call center) / Уровень сервиса** — %. Обычно «% answered in X sec» (напр. 80/20 — 80% за 20 сек).
- **Abandonment Rate / Уровень отказов** — %.
- **AHT (Average Handle Time) / Среднее время обработки** — time.
- **FCR (First Contact Resolution) / Решение с первого контакта** — %.

### 1.9 Process mining
- **Fitness / Соответствие (replay fitness)** — [0,1]. Насколько модель воспроизводит лог.
- **Precision / Точность** — [0,1]. Штрафует лишнее поведение модели, отсутствующее в логе.
- **Generalization / Обобщение** — [0,1]. Поддержка невиданных, но валидных трейсов.
- **Simplicity / Простота** — сложность модели (принцип Оккама).
- Источник четырёх измерений: Buijs, van Dongen, van der Aalst, «Quality dimensions in process discovery» (2014).
- **Rework Rate из логов** — %. **Case Duration / Длительность кейса** — time.

### 1.10 DORA (software delivery)
- **Deployment Frequency / Частота развёртывания** — deploys/time. Elite: on-demand (много раз в день).
- **Lead Time for Changes / Время выполнения изменений** — time. Elite: <1 дня.
- **Change Failure Rate / Доля неудачных изменений** — %. Elite: ~5% (top 15% <4%).
- **Failed Deployment Recovery Time (ex-MTTR) / Время восстановления** — time. Elite: <1 часа.
- Источник: DORA State of DevOps 2024 (>39 000 респондентов). Кластеры 2024: Elite 19%, High 22%, Medium 35%, Low 25% (High сократился с 31% в 2023 до 22%). Фиксировать год отчёта.

## Раздел 2. ФОРМУЛЬНЫЙ ЛИСТ

### 2.1 Закон Литтла (Little's Law)
**L = λW** — L: среднее число единиц в системе; λ: средняя интенсивность прибытия; W: среднее время в системе. Источник: John D. C. Little (1961), «A Proof for the Queuing Formula: L = λW», *Operations Research* 9(3):383–387. Производственная форма: **WIP = TH × CT**. Условия: стационарность процессов, конечные средние. Не зависит от распределений и дисциплины обслуживания.

### 2.2 Формула Кингмана / VUT (G/G/1)
**Wq ≈ ((Ca² + Cs²)/2) × (ρ/(1−ρ)) × tₑ**
- Ca² — квадрат CV межприбытий (flow variability); Cs² (Ce²) — квадрат CV эффективного времени обслуживания (process variability); ρ — загрузка; tₑ — среднее эффективное время обслуживания.
- Мнемоника **V × U × T** (Variability × Utilization × Time). Источник: Factory Physics, 3rd ed., p.288; Kingman J. F. C. (1961), «The single server queue in heavy traffic», *Math. Proc. Cambridge Philos. Soc.* 57(4):902–904, DOI 10.1017/S0305004100036094. ⚠ Разложение V × U × T — подача **Hopp & Spearman**; в статье Кингмана этой нотации нет.
- Приближение; точнее у насыщения. При ρ→1 задержка растёт нелинейно (→∞) — **формула Кингмана** (Kingman's formula / approximation). ⚠ Названия «Kingman's insight» в литературе нет.

### 2.3 M/M/1
ρ = λ/μ; P0 = 1−ρ; Pn = (1−ρ)ρⁿ; L = ρ/(1−ρ); Lq = ρ²/(1−ρ); W = 1/(μ−λ); Wq = ρ/(μ−λ). Условие устойчивости: ρ < 1.

### 2.4 M/M/c и Erlang C
ρ = λ/(c·μ). Erlang C (вероятность ожидания):
C(c, a) = [aᶜ/(c!(1−ρ))] / [Σ_{k=0}^{c−1} aᵏ/k! + aᶜ/(c!(1−ρ))], где a = λ/μ. Затем Lq = ρ·C/(1−ρ); Wq = Lq/λ.

### 2.5 Erlang B (потери, M/M/c/c)
B(c, a) = (aᶜ/c!) / Σ_{k=0}^{c} (aᵏ/k!), a = λ/μ. Вероятность блокировки (потери вызова).

### 2.6 Pollaczek–Khinchine (M/G/1)
**Wq = (λ·E[S²]) / (2(1−ρ)) = (ρ/(1−ρ)) · ((1 + Cs²)/2) · E[S]**
- E[S] — среднее время обслуживания; E[S²] — второй момент; Cs² = Var(S)/E[S]²; ρ = λ·E[S].
- L = ρ + ρ²(1 + σ²μ²)/(2(1−ρ)); P0 = 1−ρ. Смысл: ожидание зависит от дисперсии обслуживания, не только от среднего. Источник: iadan.win.tue.nl.

### 2.7 Вариабельность
CV: c = σ/μ. Squared CV: c² = σ²/μ². Propagation (departure CV, единичная станция):
**Cd² ≈ 1 + (1 − ρ²)·(Ca² − 1) + (ρ²/√c)·(Cs² − 1)**. Источник: Factory Physics.
🔴 Аудит 15.09.2026: это ПРИБЛИЖЕНИЕ декомпозиции, а не тождество; точно только для M/M/1 (теорема Бёрка: Cd²=1). При c=1 сводится к знакомой форме Cd² = (1−ρ²)·Ca² + ρ²·Cs², но при многих приборах одноприборная форма завышает: c=4, ρ=0.8, Cs²=4 → 2.92 против 1.96 (+49 %), c=6 → +89 %. Движок (`queues.departureScv`) всегда считал форму с числом приборов.

### 2.8 Utilization law
**ρ = λ/(c·μ) = TH·tₑ/m** (m — число параллельных машин). Условие устойчивости ρ < 1.

### 2.9 Best / Worst / Practical Worst Case (Factory Physics)
Критический WIP: **W0 = rb·T0** (rb — bottleneck rate, T0 — raw process time). Best case: CT = T0 при WIP ≤ W0. Practical Worst Case: CT = T0 + (WIP−1)/rb; TH = WIP/(W0 + WIP − 1)·rb.

### 2.10 Инвентарь
- **EOQ (формула Уилсона)**: Q* = √(2DS/H) — D: годовой спрос; S: стоимость заказа; H: стоимость хранения единицы/год.
- **Reorder Point**: ROP = d·L + SS — d: средний спрос/период; L: lead time.
- **Safety Stock**: SS = z·σ_LT (σ_LT — СКО спроса за lead time). При переменных спросе и LT: SS = z·√(L·σd² + d²·σL²).
- **Newsvendor critical fractile**: Q* = F⁻¹(cu/(cu+co)) — cu: cost of underage (недозаказ); co: cost of overage (перезаказ). При cu=co критическое отношение = 0.5 (медиана). Источник: Cachon & Terwiesch.

### 2.11 Прогнозы
- MAPE = (100/n)·Σ|y−ŷ|/|y|.
- sMAPE = (100/n)·Σ 2|y−ŷ|/(|y|+|ŷ|).
- MASE = mean_тест(|y−ŷ|) / [(1/(T−1))·Σ|yt − yt−1|]; сезонный ряд — делитель (1/(T−m))·Σ|yt − yt−m|.
  🔴 Аудит 15.09.2026: числитель считается по ТЕСТУ (горизонт h), знаменатель — по ОБУЧАЮЩЕЙ выборке (T наблюдений). Одно «n» на оба делало формулу неоднозначной. Источник: Hyndman & Koehler 2006; fpp3 §5.8.
- Простое экспоненциальное сглаживание: ŷ_{t+1} = α·yt + (1−α)·ŷt, 0 < α < 1.

### 2.12 SPC / XmR
- Individuals chart (X): **UCL/LCL = X̄ ± 2.66·mR̄** (E2 = 2.660 = 3/d2, d2 = 1.128 при n=2).
- Moving Range chart: **UCL = 3.268·mR̄** (D4 = 3.268), LCL = 0.
- Источник: Wheeler (*Understanding Variation*); Montgomery. Условие: пределы вычисляют на стабильном (in-control) процессе и не пересчитывают под каждую новую точку.

### 2.13 Six Sigma
**DPMO = (дефекты × 1 000 000)/(единицы × возможности на единицу)**. Sigma level с 1.5σ сдвигом (MoreSteam Six Sigma Conversion Table): 6σ = 3.4 DPMO (99.99966% yield); 5σ = 233 (99.977%); 4σ ≈ 6 210 (99.38%); 3σ ≈ 66 807 (93.32%). Сдвиг 1.5σ введён Bill Smith и Mikel Harry (Motorola) для учёта долгосрочного дрейфа; это эмпирическая конвенция, а не математический закон — статистически «чистые» 6σ дают ≈ 0.002 DPMO, а не 3.4 (Coskun & Ialongo, *Biochemia Medica* 2020, DOI 10.11613/BM.2020.010901).

### 2.14 Экономика решений
- CoD — $/единица времени. CD3 = CoD/duration. WSJF = CoD/job size.
- NPV = Σ CFt/(1+r)ᵗ.
- U-curve оптимального батча: total cost = (D/Q)·S + H·Q/2; оптимум Q* = √(2DS/H) — это и есть EOQ. Источник: Reinertsen B11, E6.
  🔴 Аудит 15.09.2026: в первом члене обязателен СПРОС D за период. Без него это стоимость одного батча, а не периода, и оптимум уезжает: при D=10000, S=50, H=2 форма без D даёт Q*=7.07 вместо 707.11 — в 100 раз.

### 2.15 SRE
Error budget = 1 − SLO. Availability = MTBF/(MTBF + MTTR).

### 2.16 Статистика для оценок
- SE среднего = σ/√n. CI = x̄ ± z·(σ/√n).
- Размер выборки для среднего: n = (z·σ/E)². Для доли: n = z²·p(1−p)/E².
- SE оценки CV ≈ CV·√(1/(2(n−1)) + CV²/n) (приближение при нормальности) — пометить [verify] при переносе в справочник.
  🔴 Аудит 15.09.2026: короткая форма CV/√(2n) держит только первый член и занижает разброс тем сильнее, чем больше CV: при CV=1, n=100 даёт 0.0707 против 0.1227. Движок (`stats.seCv`, `packages/analytic/src/stats.ts`) всегда считал полную форму.

## Раздел 3. ГЛОССАРИЙ EN↔RU (150+)

**Физика потока (Flow):**
- Bottleneck | Узкое место | Ресурс с наименьшей мощностью, определяющий throughput.
- Constraint | Ограничение | То, что лимитирует систему (ToC).
- WIP (Work in Process) | Незавершённое производство | Работа в процессе.
- Throughput | Пропускная способность | Скорость выхода.
- Cycle time | Время цикла | Время на единицу через процесс.
- Lead time | Время выполнения | От запроса до поставки.
- Takt time | Такт | Ритм спроса.
- Flow efficiency | Эффективность потока | Доля времени добавления ценности.
- Utilization | Загрузка | Доля занятости ресурса.
- Variability | Вариабельность | Отклонение от предсказуемого.
- Buffer | Буфер | Запас времени/мощности/инвентаря против вариабельности.
- Starvation | Голодание | Простой из-за отсутствия работы.
- Blocking | Блокировка | Простой из-за занятости следующей станции.
- Batching | Партионность | Обработка группами.
- Setup time / Changeover | Время переналадки | Время смены задачи/продукта.
- Pooling | Объединение | Слияние очередей/ресурсов для снижения вариации.
- Little's Law | Закон Литтла | WIP = throughput × cycle time.

**Кибернетика / управление:**
- Feedback loop | Контур обратной связи | Замкнутая петля управления.
- Common cause | Общая причина | Системная (шумовая) вариация.
- Special cause | Особая причина | Присваиваемая (сигнальная) вариация.
- Tampering | Вмешательство | Реакция на шум как на сигнал (funnel experiment).
- Signal vs noise | Сигнал vs шум | Значимое изменение vs случайность.
- Requisite variety | Необходимое разнообразие | Разнообразие регулятора ≥ разнообразия возмущений.
- Control chart | Контрольная карта | Инструмент SPC.
- Control limits | Контрольные пределы | Естественные границы процесса (не спецификации).
- Steady state | Стационарное состояние | Установившийся режим.

**Экономика решений:**
- Cost of delay | Стоимость задержки | Экономические потери от задержки.
- Reversibility | Обратимость | Возможность откатить решение.
- One-way door | Однонаправленная дверь | Необратимое решение (Type 1).
- Two-way door | Двунаправленная дверь | Обратимое решение (Type 2).
- Unit economics | Юнит-экономика | Экономика на единицу.
- Sunk cost | Невозвратные затраты | Уже потраченное — игнорируется в решении.
- U-curve | U-кривая | Оптимум компромисса двух затрат.
- Marginal cost/value | Предельные затраты/ценность | Прирост на единицу.

**Люди и стимулы:**
- Goodhart's law | Закон Гудхарта | Мера-цель перестаёт быть хорошей мерой.
- Campbell's law | Закон Кэмпбелла | Индикатор для решений подвержен коррупции.
- Principal–agent | Принципал–агент | Конфликт интересов заказчика и исполнителя.
- Information asymmetry | Информационная асимметрия | Неравный доступ к информации.
- Moral hazard | Моральный риск | Рисковое поведение при защите от последствий.
- Cognitive load | Когнитивная нагрузка | Умственная нагрузка команды.

**Структура организации:**
- Conway's law | Закон Конвея | Дизайн копирует структуру коммуникаций.
- Reverse Conway maneuver | Обратный манёвр Конвея | Менять команды ради архитектуры.
- Stream-aligned team | Поток-ориентированная команда | Команда на поток ценности.
- Enabling team | Команда усиления | Помогает другим осваивать навыки.
- Platform team | Платформенная команда | Внутренний продукт-платформа.
- Complicated-subsystem team | Команда сложной подсистемы | Специалисты по сложному компоненту.
- Collaboration | Сотрудничество | Режим взаимодействия (совместная работа).
- X-as-a-Service | X-как-сервис | Потребление/предоставление сервиса.
- Facilitating | Фасилитация | Помощь/менторство другой команде.
- Handoff | Передача | Переход работы между исполнителями.

**Языки описания процессов:**
- SIPOC | СИПОК | Supplier–Input–Process–Output–Customer.
- VSM (Value Stream Map) | Карта потока создания ценности | Lean-карта потока.
- BPMN 2.0 | БПМН 2.0 | Стандарт нотации бизнес-процессов (OMG).
- Swimlane | Дорожка | Зона ответственности на диаграмме.
- Pool / Lane | Пул / Дорожка | Участник / роль в BPMN.
- Token | Токен | Метка выполнения, движущаяся по BPMN-диаграмме.
- Gateway | Шлюз | Точка ветвления: exclusive (XOR), parallel (AND), inclusive (OR), event-based.
- Event | Событие | Start / intermediate / end в BPMN.
- Activity/Task | Активность/Задача | Единица работы в BPMN.

**Измерение:**
- Metric tree | Дерево метрик | Иерархическая декомпозиция KPI.
- Leading indicator | Опережающий индикатор | Предсказывает будущее поведение.
- Lagging indicator | Запаздывающий индикатор | Фиксирует результат.
- SLI / SLO / SLA | см. раздел 1.4.

**Process mining:**
- Event log | Журнал событий | Данные о выполнении процесса.
- Case | Кейс | Экземпляр процесса.
- Trace | Трейс | Последовательность событий одного кейса.
- Variant | Вариант | Уникальный путь (последовательность активностей) в журнале событий. Не путать с вариантом схемы в Проектировщике («Как есть» / «Вариант N») — это копия сети с правками.
- Conformance checking | Проверка соответствия | Сравнение модели и лога.
- Token replay | Воспроизведение токенов | Метод оценки fitness.
- Alpha miner | Альфа-майнер | Базовый алгоритм discovery.
- Inductive miner | Индуктивный майнер | Discovery с гарантией корректной модели.
- Process discovery | Извлечение процесса | Построение модели из лога.

**Симуляция / статистика:**
- DES (Discrete-Event Simulation) | Дискретно-событийное моделирование.
- Warm-up period | Период разогрева | Начальный переходный интервал (отбрасывается).
- Replication | Репликация | Независимый повтор прогона.
- Jackson network | Сеть Джексона | Сеть взаимосвязанных очередей.
- Coefficient of variation | Коэффициент вариации | σ/μ.

**Lean / TPS:**
- Kanban | Канбан | Сигнальная система вытягивания (pull).
- CONWIP (Constant WIP) | Постоянный WIP | Система с фиксированным общим WIP.
- Drum-Buffer-Rope | Барабан-буфер-верёвка | ToC-планирование по ограничению.
- Gemba | Гемба | Место создания ценности (иди и смотри).
- Andon | Андон | Визуальный сигнал остановки/проблемы.
- Poka-yoke | Пока-ёкэ | Защита от ошибок (mistake-proofing).
- Jidoka | Дзидока | Автономизация: остановка при дефекте.
- SMED | СМЕД | Single-Minute Exchange of Dies — быстрая переналадка.
- 5S | 5С | Sort/Set/Shine/Standardize/Sustain — организация рабочего места.
- Heijunka | Хейдзунка | Выравнивание объёма и номенклатуры.
- Muda | Муда | Потери.
- Mura | Мура | Неравномерность.
- Muri | Мури | Перегрузка.
- Hoshin kanri | Хосин канри | Развёртывание стратегии/политики.
- Value stream | Поток создания ценности | Все шаги от сырья до клиента.

**Надёжность / прочее:**
- Nines | Девятки | Разряды доступности (99.9% = «три девятки»).
- Error budget | Бюджет ошибок | 1 − SLO.
- Toil | Рутина | Ручная повторяющаяся работа без долгосрочной ценности.

## Раздел 4. КАТАЛОГ ПРИНЦИПОВ И ЗАКОНОВ

### 4.1 Законы Factory Physics (Hopp & Spearman)
- **Little's Law**: WIP = TH × CT.
- **Law of Variability**: увеличение вариабельности всегда ухудшает производительность системы.
- **Variability Buffering Law**: вариабельность буферизуется комбинацией инвентаря, мощности и времени.
- **Law of Utilization**: «If a station increases utilization *without making any other changes*, average WIP and cycle time will increase in a highly nonlinear fashion». ⚠ Оговорка ceteris paribus обязательна (без неё закон неверен: одновременное снижение вариабельности рушит вывод); субъект — **станция**, растут **и WIP, и время цикла**; условия «к 100%» в каноне нет.
- **Law of Capacity**: «all plants will *release work* at an average rate that is strictly less than the average capacity». ⚠ Канон — про темп **запуска** работы, а не выпуска. В тренажёре запуск и выпуск разведены (`p-subordination-buys-inventory-not-output`, `f-rope-release`), поэтому подмена «выпуск» смысловая, а не стилистическая.
- **Law (Conservation of Material)**: «In a stable system, over the long run, the rate out of a system will equal the rate in, *less any yield loss, plus any parts production within the system*». ⚠ Члена «накопление» в законе НЕТ — закон утверждает РАВЕНСТВО темпов; накопление есть признак НЕстабильной системы. «Вход = выход + накопление» — общее уравнение материального баланса, а не закон Hopp & Spearman (исправлено 2026-08-10, аудит Ф52 п.7).
- 🔴 **«Law of Bottlenecks» — закона с таким именем у Hopp & Spearman НЕ НАЙДЕНО** (аудит Ф52 п.7: два полнотекстовых экземпляра 2-го и 3-го изданий, сводный перечень законов книги его не содержит; единственный носитель формулировки «Accumulation of inventory is not necessarily an indication of a bottleneck» в сети — блог-пост 2010 г. aleanjourney.com, который заодно выдумывает «Law of Corollary» и «Law of Inventory»). Само наблюдение верно и полезно, но это **эвристика практики, а не именованный закон Factory Physics** — атрибуция снята.
- Источник: Hopp & Spearman, *Factory Physics* (3-е изд., McGraw-Hill, 2008; переиздание Waveland Press, 2011).
- ⚠ Имена законов в книге даны формой `Law (X)` — «Variability Buffering **Law**» и подобные обратные порядки слов есть пересказ, а не заголовок первоисточника.

### 4.2 Goldratt / ToC
- **5 фокусирующих шагов (POOGI)**: 1) Identify — найти ограничение; 2) Exploit — выжать максимум; 3) Subordinate — подчинить остальное решению по ограничению; 4) Elevate — расширить ограничение; 5) Repeat — вернуться к шагу 1, беречься инерции.
- **Drum-Buffer-Rope**: барабан = ограничение задаёт ритм; буфер защищает ограничение от вариаций; верёвка = правило релиза работы в темпе барабана. Источник: **Goldratt & Fox, *The Race*, North River Press, 1986**. ⚠ Не «The Goal» (1984): «drum-buffer-rope (DBR). This technique, *which derives its name from metaphors developed in The Goal and spelled out in The Race*, has been well defined in the literature (Goldratt and Fox, 1986…)» — Watson, Blackstone & Gardiner, *J. Oper. Management* 25 (2007). Из «Цели» — метафора, именованный метод — из «The Race».
- **Throughput Accounting**: T (Throughput = выручка − truly variable costs), I (Inventory = деньги в закупленном для продажи), OE (Operating Expense = деньги на превращение I в T). Приоритет: рост T важнее снижения I и OE. Источник: сами МЕРЫ T/I/OE — *The Goal* (1984); формальная система учёта — *The Haystack Syndrome* (1990). ⚠ Сам ТЕРМИН «Throughput Accounting» — не Голдратта: его ввели **Galloway & Waldron, *Management Accounting* (CIMA), 1988–89**.
- **5 фокусирующих шагов — датировка спорна.** Издатель (North River Press) публикует нумерованные шаги как ©1990 («What Is This Thing Called the Theory of Constraints and How Should It Be Implemented?»), Mabin et al. 1999: «Goldratt (1990b…) *introduced* a method called the five focusing steps»; Watson et al. 2007 при этом пишет «The Goal outlines the Five Focusing Steps». Источники расходятся — указывать оба, автор формально **Goldratt & Cox**.

### 4.3 Reinertsen — 8 групп из 175 принципов (нумерация автора)
- **E (Economics)**: E3 «If you only quantify one thing, quantify the cost of delay»; E6 U-Curve — важные компромиссы имеют U-оптимум; E17 Sunk Cost — не учитывай уже потраченное; E20 Newsboy — высокая вероятность провала ≠ плохая экономика.
- **Q (Queues)**: Q3 «Capacity utilization increases queues exponentially»; Q11 используй CFD для мониторинга очередей; Q12 Little's Formula; Q13 контролируй размер очереди, а не загрузку.
- **V (Variability)**: V3 вариабельность не минимизируют и не максимизируют; V5 pooling снижает вариацию; V15 скорость итераций важнее defect rate.
- **B (Batch Size)**: B1 малые батчи сокращают cycle time; B11 экономичный размер батча = U-кривая; B12 снижай transaction cost на батч.
- **W (WIP Constraints)**: W1 ограничивай WIP; W2 WIP-ограничения форсируют rate-matching; W23 делай WIP видимым.
- **F (Flow / Cadence & Synchronization)**: F5 регулярный ритм ограничивает накопление вариации; F15 SJF (Shortest Job First); F17 WSJF.
- **FF (Fast Feedback)**: FF7 быстрый feedback уменьшает очереди; FF12 «To detect a smaller signal, reduce the noise».
- **D (Decentralization)**: D1 децентрализуй быстро «портящиеся» решения; D7 «There is more value created with overall alignment than local excellence».
- Источник: lpd2.com (официальный список принципов) + *The Principles of Product Development Flow* (2009).

### 4.4 Deming
- **System of Profound Knowledge (4 компонента)**: 1) Appreciation for a system; 2) Knowledge about variation; 3) Theory of knowledge; 4) Psychology. Источник: *The New Economics* (1993).
- **14 points** (кратко) — ⚠ те же 14 пунктов опубликованы уже в Deming, «Quality, Productivity, and Competitive Position», MIT CAES, **1982**; *Out of the Crisis* (1986) — не первая публикация: постоянство цели; новая философия; отказ от массового контроля качества; не выбирать поставщика только по цене; постоянное улучшение системы; обучение на рабочем месте; лидерство; изгнание страха; разрушение межведомственных барьеров; отказ от лозунгов и призывов; отказ от числовых квот; право на гордость мастерством; программа образования и самосовершенствования; действие высшего руководства. Источник: *Out of the Crisis*.
- **Red Bead Experiment**: вариация принадлежит системе; винить и ранжировать рабочих за неё бессмысленно. Источник: *The New Economics*, **гл. 7 «The Red Beads»** (диапазон страниц в *Out of the Crisis* подтвердить не удалось — скан под lending).
- **Funnel Experiment**: tampering (вмешательство в стабильную систему) ухудшает результат — иллюстрация реакции на общие причины как на особые. Источник: *The New Economics*, **гл. 9 «The Funnel»**; для *Out of the Crisis* вторичка даёт pp. 327–332 (⚠ с оговоркой, что речь про издание 1982 QPCP).

### 4.5 Правила детекции сигналов Western Electric (XmR; излагает Wheeler)
1) Точка вне 3-сигма пределов. 2) Две из трёх подряд по одну сторону и дальше 2 сигма от центральной линии. 3) Четыре из пяти подряд по одну сторону и дальше 1 сигма от центральной линии. 4) Восемь точек подряд по одну сторону от центральной линии (run). Источник: Western Electric Co., *Statistical Quality Control Handbook* (1956), Section I, Part B «Tests for Unnatural Patterns».
🔴 **Баг корпуса, закрытый ЗДЕСЬ 2026-08-10** (аудит Ф52 п.7): правило 2 стояло как «ТРИ из четырёх подряд ближе к пределу, чем на 2 сигма» — такого правила у Western Electric нет. (Прописное «ТРИ» — конвенция репозитория: так снятую ошибку НАЗЫВАЮТ, не утверждая; стражи в тестах ловят её утвердительную форму, которой в живом тексте быть не должно.) Канон — «ДВЕ из трёх за 2 сигма». Починка Ф46 приземлилась только в `principles.ts`, а корпус — объявленный источник истины — нёс искажение ещё один цикл; регенерация корпус→код воскресила бы его.
⚠ **Атрибуция: правила НЕ уилеровские.** Уилер их только излагает и сам называет чужими: «Detection Rules Two, Three, and Four are the Western Electric run-tests» (Wheeler & Stauffer, «When Should We Use Extra Detection Rules?», 2017, spcpress.com/pdf/DJW322.Oct.17.Using%20Extra%20Detection%20Rules.pdf). В оглавлении 2-го изд. *Understanding Variation* правил детекции нет — ссылаться туда как на локатор нельзя.
⚠ **Run — восемь точек, а не девять.** Восемь — Western Electric / Wheeler / Montgomery; девять («Nine points in a row in Zone C or beyond») — Test 2 набора Нельсона (JQT 16(4), 1984).

### 4.6 Ashby
- **Law of Requisite Variety**: разнообразие регулятора должно быть не меньше разнообразия возмущений: V(R) ≥ V(D). Дословно у Эшби (§11/7, с. 206–207; сам §11/7 начинается в конце с. 206, цитата — на **с. 207**): «only variety in R can force down the variety due to D; **variety can destroy variety**». ⚠ Ходовое «Only variety can absorb variety» — управленческий пересказ, а НЕ цитата: слова *absorb* в книге нет. Сверено 2026-07-30 по тексту. Источник: Ashby, *An Introduction to Cybernetics* (1956).
- **Conant–Ashby (Good Regulator) theorem**: «Every good regulator of a system must be a model of that system». ⚠ Это **НАЗВАНИЕ статьи**, а не формулировка теоремы. В теле работы теорема звучит иначе: «Theorem: The simplest optimal regulator R of a reguland S produces events R which are related to the events S by a mapping h: S→R». Источник: Conant & Ashby (1970), *Int. J. Systems Science* 1(2):89–97.

### 4.7 Goodhart / Campbell
- **Goodhart (оригинал 1975)**: «Any observed statistical regularity will tend to collapse once pressure is placed upon it for control purposes» (критика монетарной политики). Источник: Goodhart, «Problems of Monetary Management: the U.K. Experience».
- **Strathern (1997, популярная формулировка)**: «When a measure becomes a target, it ceases to be a good measure».
- **Campbell's law (1976/1979)**: «The more any quantitative social indicator is used for social decision-making, the more subject it will be to corruption pressures and the more apt it will be to distort and corrupt the social processes it is intended to monitor».

### 4.8 Conway
- **Conway's law (1968)**: «Organizations which design systems... are constrained to produce designs which are copies of the communication structures of these organizations». Популярная форма: «Any organization that designs a system will produce a design whose structure is a copy of the organization's communication structure». Источник: Melvin E. Conway, «How Do Committees Invent?», *Datamation*, апрель 1968.
- **Reverse (Inverse) Conway Maneuver**: намеренно менять структуру команд и коммуникаций, чтобы получить желаемую архитектуру системы. Атрибуция (ранее в корпусе отсутствовала): термин ввели **Jonny LeRoy и Matt Simons**, «Dealing with creaky legacy platforms», *Cutter IT Journal*, декабрь 2010 («In what could be termed an 'inverse Conway maneuver'…»); популяризирован ThoughtWorks Technology Radar (запись «Inverse Conway Maneuver», 08.07.2014). ⚠ Skelton & Pais — **не авторы** термина.

### 4.9 Team Topologies (Skelton & Pais, 2019)
- **4 типа команд**: stream-aligned (на поток ценности), platform (внутренняя платформа как продукт), enabling (усиление/апскилл), complicated-subsystem (сложная специализированная подсистема).
- **3 режима взаимодействия**: collaboration (совместная работа на время открытия), X-as-a-Service (сервис с чёткими границами), facilitating (менторство/устранение препятствий).
- Опирается на закон Конвея и управление когнитивной нагрузкой.

### 4.10 Meadows — 12 точек воздействия (по возрастанию эффективности)
12) Константы, параметры, числа (субсидии, налоги, стандарты). 11) Размеры буферов и стабилизирующих запасов относительно потоков. 10) Структура запасов и потоков. 9) Длительность задержек относительно скорости изменений. 8) Сила отрицательных обратных связей. 7) Усиление положительных обратных связей. 6) Структура информационных потоков (у кого есть доступ). 5) Правила системы (стимулы, наказания, ограничения). 4) Власть добавлять/менять/самоорганизовывать структуру. 3) Цели системы. 2) Парадигма/менталитет, из которого система возникает. 1) Власть выходить за пределы парадигм. Источник: Meadows, «Leverage Points: Places to Intervene in a System» (1999).

### 4.11 Прочие законы
- **Brooks's law**: добавление людей в опаздывающий программный проект задерживает его ещё сильнее.
- **Parkinson's law**: работа заполняет всё отведённое на неё время.
- **Формула Кингмана (Kingman's formula, 1961)**: при ρ→1 задержка растёт нелинейно (обоснование VUT). ⚠ Устоявшегося названия «Kingman's insight» в литературе нет; сама нотация V × U × T — подача Hopp & Spearman, а не Кингмана.
- **Bezos Type 1 / Type 2 (2015 shareholder letter, дословно)**: «Some decisions are consequential and irreversible or nearly irreversible – one-way doors – and these decisions must be made methodically, carefully, slowly, with great deliberation and consultation. If you walk through and don't like what you see on the other side, you can't get back to where you were before. We can call these Type 1 decisions. But most decisions aren't like that – they are changeable, reversible – they're two-way doors».
- **7/8 видов muda (Lean)**: перепроизводство, ожидание, транспортировка, лишняя обработка, запасы, лишние движения, дефекты (+ 8-е: нереализованный человеческий потенциал).

## Раздел 5. АННОТИРОВАННАЯ БИБЛИОГРАФИЯ

**Канон:**
- **Hopp & Spearman, *Factory Physics* (3-е изд., McGraw-Hill, 2008; переиздание Waveland Press, 2011)** — законы производства, VUT/Kingman, вариабельность, WIP. Платно; русского перевода нет. ⚠ «Waveland Press, 2008» неверно: 3-е изд. вышло у McGraw-Hill (ISBN 978-0-07-282403-2), Waveland — переиздание 2011 (ISBN 9781478609049, ©2008).
- **Reinertsen, *The Principles of Product Development Flow* (2009)** — 175 принципов потока в 8 группах. Платно; полный список принципов открыт на lpd2.com (⚠ HTTPS у lpd2.com сломан — самоподписанный/просроченный сертификат; живой адрес `http://lpd2.com/sample-page/the-principles-of-flow/`).
- **Goldratt, *The Goal* (1984)** — ToC в форме романа. Платно; есть русский перевод («Цель»). Спутники: **Goldratt & Fox, *The Race* (North River Press, 1986)** — именованный DBR; **Goldratt, *The Haystack Syndrome* (1990)** — формальный учёт прохода.
- **Deming, *Out of the Crisis* (1986); *The New Economics* (1993)** — 14 points, SoPK. Платно; есть русские переводы. ⚠ Предшественник 14 пунктов — Deming, «Quality, Productivity, and Competitive Position», MIT CAES, 1982.
- **Wheeler, *Understanding Variation* (1-е изд. 1993, 2-е изд. 2000)** — XmR, сигнал/шум. Платно. ⚠ Правила детекции по оглавлению 2-го изд. в книге НЕ локализуются — как локатор правил не годится (см. §4.5); каноничный уилеровский локус — *Understanding Statistical Process Control* (Wheeler & Chambers) либо открытые PDF spcpress.com/pdf/DJW255.pdf и DJW322.
- **Cachon & Terwiesch, *Matching Supply with Demand: An Introduction to Operations Management*** — newsvendor, очереди, инвентарь. Платно; учебник. Издания 2006 / 2009 / 2013 / 2019 / 2024 (5-е).
- **Dumas, La Rosa, Mendling, Reijers, *Fundamentals of Business Process Management* (Springer, 2nd ed. 2018)** — BPMN, жизненный цикл BPM. Платно.
- **van der Aalst, *Process Mining: Data Science in Action* (Springer, 2nd ed. 2016)** — discovery, conformance, enhancement. Платно.
- **Meadows, *Thinking in Systems: A Primer* (Chelsea Green Publishing, 2008, 240 с., ISBN 978-1-60358-055-7; посмертное издание, редактор Diana Wright)** — системное мышление. Платно; статья «Leverage Points» открыта на donellameadows.org.
- **Skelton & Pais, *Team Topologies* (1-е изд., IT Revolution Press, 07.09.2019, ISBN 978-1-942788-81-2)** — 4 типа команд, 3 режима. Платно; ключевые концепции открыты на teamtopologies.com. ⚠ Вышло 2-е издание (ISBN 9781966280002), где режимы названы «team interaction **patterns**», а третий — «Facilitation»: терминологию привязывать к изданию.
- **Google SRE books (sre.google/books)** — SLI/SLO/error budget, toil. Открытый доступ (онлайн бесплатно).

**Дополнительно найдено и проверено:**
- **ASCM Supply Chain Dictionary (19-е изд.)** — стандартный словарь supply chain / operations. Платно. ⚠ «APICS Dictionary, 16-е изд.» — это **2019**; бренд сменился на ASCM, 17-е изд. вышло в 2022, актуально 19-е.
- **Спецификация BPMN 2.0.2 (OMG, omg.org/spec/BPMN, январь 2014)** — официальный стандарт нотации. Открытый доступ (PDF). ⚠ Актуальная формальная версия — 2.0.2, а не «2.0».
- **ASQ Six Sigma Body of Knowledge (asq.org)** — свод знаний для сертификаций (CSSGB/CSSBB). BoK Map свободно скачивается PDF-ом (asq.org/cert/resource/pdf/certification/2022-SSGB-BoK-Map.pdf) — доступ **открытый**, а не частичный.
- **ISO 9001:2015** — требования к СМК; метрики процессов задаёт косвенно (мониторинг, измерение). Стандарт платный. ⚠ Действует с поправкой **ISO 9001:2015/Amd 1:2024** (climate action); идёт пересмотр — ISO 9001:2026 на стадии FDIS.
- **Law A. M., *Simulation Modeling and Analysis* (5-е изд., McGraw-Hill, 2015)** — DES, warm-up, репликации, стационарность. Платно. ⚠ 5-е изд. — **Averill M. Law единолично**; Kelton — соавтор изданий 1–4, метка «Law & Kelton» без издания указывает на снятую с печати редакцию.
- **Montgomery, *Introduction to Statistical Quality Control* (актуальное 8-е изд., Wiley, 2020)** — контрольные карты, Cp/Cpk, константы. Платно. Локатор совокупного ARL 91.25 — гл. 5 §5.3.6, с. 198.
- **Silver, Pyke & Thomas, *Inventory and Production Management in Supply Chains* (4-е изд., Taylor & Francis / CRC, 2016/2017, ISBN 9781466558618)** — EOQ, safety stock, (s,S). Платно; предшественник с Peterson — 3-е изд., Wiley, 1998. (Не путать с **Bruce Silver, *BPMN Method and Style*** — практика BPMN, другой автор.)
- **Hyndman & Athanasopoulos, *Forecasting: Principles and Practice* (3-е изд., fpp3, otexts.com/fpp3/, печатная версия 2021)** — экспоненциальное сглаживание, MASE, оценка точности. Полностью открытый доступ. Отдельно: **Hyndman & Koehler, «Another look at measures of forecast accuracy», *Int. J. Forecasting* 22(4):679–688 (2006), DOI 10.1016/j.ijforecast.2006.03.001**.
- **Process Mining Handbook (Springer, LNBIP 448, 2022)** — обзор дисциплины. Открытый доступ (open access).
- **SCOR Digital Standard, версия 14.0 (ASCM; первый релиз 09.2022, переиздание 2025)** — эталонная модель и метрики цепей поставок (reliability, responsiveness, agility, cost, asset). ⚠ Лицензия CC BY-NC-ND, доступ **свободный**, а не «по регистрации».
- **Lean Lexicon (Lean Enterprise Institute, 6-е изд., 2026, 207 терминов)** — глоссарий Lean/TPS. Платно; часть терминов открыта на lean.org (URL 5-го изд. отдаёт 301).
- **Открытые глоссарии/справочники**: iSixSigma, MoreSteam (таблица DPMO↔σ), oee.com (Vorne) по OEE/TEEP, projectproduction.org (VUT/queueing), donellameadows.org.

## Каверзы (Caveats — переносить в записи как trap/verify)
- **OEE 85% и компоненты (90 / 95 / 99)** — из вторичных индустриальных источников (oee.com/Vorne), не из оригинальных книг Nakajima; бенчмарк для дискретного производства, не для process industries. 🔴 Исправлено 2026-08-10 (аудит Ф52 п.7): корпус нёс «Quality ~99.9% = 85.4%». На источнике (oee.com/world-class-oee, alt-текст картинки) стоит «90% Availability, 95% Performance, and 99% Quality», то есть 0.90 × 0.95 × 0.99 = **84.6%**. Ни «99.9%», ни «85.4%» на источнике НЕТ — это не «не подтверждено», а опровергнуто.
- **Сдвиг 1.5σ в Six Sigma** — эмпирическая конвенция (Motorola, Smith/Harry), не математический закон: без сдвига «чистые» 6σ ≈ 0.002 DPMO, а не 3.4 (Coskun & Ialongo, 2020).
- **OTIF-пороги Walmart** менялись: 98% (с сент. 2020) → с 1 февраля 2024 цели 90% on-time / 95% in-full. Всегда фиксируй год и ритейлера; универсального определения OTIF нет. 🔴 Разведение атрибуций (аудит Ф52 п.7): статья Forbes (Steve Banker, 01.02.2024) подтверждает ТОЛЬКО «98% с сентября 2020» и «90/95 с сегодняшнего дня». **«Штрафа 3% COGS» в ней нет** — там другое число: «Walmart suppliers are currently paying **0.16%** of the cost of goods sold in fines». Слова **«prepaid» в статье тоже нет**: 3% COGS — из отраслевых материалов 2020 г. (ziplinelogistics.com), разбивка prepaid/collect — из SPS Commerce. Обратная неточность: универсальные 98% в 2020 как раз ЗАМЕНИЛИ деление prepaid/collect, которое вернулось только в 2024.
- **DORA-кластеры** меняются год к году (High упал с 31% в 2023 до 22% в 2024). Указывай год отчёта. ⚠ Выборка отчёта 2024 — **≈3 000 респондентов**; «более 39 000» — накопительно за десять лет: «We've heard from roughly 39,000 professionals … over a decade. **This year, nearly 3,000 working professionals** …» (с. 91). Порог Elite по change failure rate в таблице «Performance levels» (с. 13) — ровно **5%**, без «~» и без подкластера «top 15% <4%» (полнотекстовый поиск по 120 страницам PDF: ноль совпадений). ⚠ В отчёте 2024 метрика называется **Change lead time**, а кластеры по change failure rate немонотонны (Medium 10% ниже High 20%).
- **SE оценки CV ≈ CV·√(1/(2(n−1)) + CV²/n)** — приближение при нормальности; в справочнике `verify: true`.
- Некоторые формулы (M/M/c Erlang C, P–K, propagation of variability) сверены по вторичным академическим PDF — при финальной канонизации желательна сверка по печатным первоисточникам.

## Индекс «симптом → теория» (заготовка для symptoms.ts)
- «очередь/бэклог растёт» → Kingman/VUT + Little + Law of Utilization
- «загрузка ~100%, всё встало» → Law of Utilization + Q3 Reinertsen
- «метрику начали таргетить/гнать» → Goodhart + Campbell + Strathern
- «команды дублируют работу / архитектура кривая» → Conway + Team Topologies
- «прогноз врёт у нуля» → MASE вместо MAPE
- «релизы медленные» → DORA-метрики + малые батчи (B1)
- «начальник дёргает процесс после каждой точки» → Tampering / Funnel experiment + XmR
- «запасы копятся, а прохода нет» → эвристика «гора WIP ≠ узкое место» (⚠ не «Law of Bottlenecks»: см. §4.1) + ToC 5 шагов
- «сервис захлёбывается в пике» → Erlang C + пулинг + safety capacity
- «дефекты всплывают у клиента» → RTY/hidden factory + poka-yoke + jidoka

---

# Раздел 6. НОВЫЕ ПРЕДМЕТЫ (Ф30–Ф44): SPC, запасы, ЛП, ToC-процедура, финансы операций, стыки

> **ПРОВЕНАНС ЭТОГО РАЗДЕЛА ОТЛИЧАЕТСЯ ОТ РАЗДЕЛОВ 1–5.** Разделы 1–5 собраны из
> литературы. Раздел 6 собран из ДВУХ источников, и они помечены раздельно:
>
> - **[движок]** — формула/число сверено с реализацией в `packages/analytic/*` и
>   закреплено тестом. Это не «книжная истина», это ЭТАЛОН ПРОЕКТА: справочник
>   обязан описывать ровно то, что считает движок, иначе игрок читает одно, а
>   тренажёр проверяет другое. Такие записи получают источник `ops-analytic`.
> - **[лит.]** — атрибуция на литературу, с автором/годом/страницей там, где
>   страница реально прочитана.
>
> **Каверза, из-за которой это разделение введено.** Аудит атрибуций 2026-07-29
> проверил 43 числа и ОПРОВЕРГ 5. Числа, которые НЕЛЬЗЯ вносить в корпус:
> пример TDABC с временами 8/44/50 мин (в первоисточнике 40/220/250);
> «Luebbe & Finch 1992 доказали субоптимальность ToC» (они доказывали ОБРАТНОЕ —
> эквивалентность); «маршрут `1+3·d₃/d₂` подтверждает D4 = 3.268» (он даёт 3.267
> и, значит, ОПРОВЕРГАЕТ округление).
>
> 🔴 **А вот одно «опровержение» того же аудита само оказалось неверным, и это
> зафиксировано здесь как урок.** Аудит записал: «совокупный ARL правил Western
> Electric = 91.25 — такого числа нет ни в одном источнике». Веб-сверка Ф46 нашла
> ОБА числа у разных авторов:
> - **Montgomery, *Introduction to Statistical Quality Control*, 6-е изд., §5.3.6,
>   с. 198**: «results in an in-control ARL of **91.25**, in contrast to 370» — со
>   ссылкой на Champ & Woodall (1987);
> - **NIST/SEMATECH e-Handbook, §6.3.2**: «Adding the WECO rules increases the
>   frequency of false alarms to about once in every **91.75** points».
>
> То есть верный вывод — не «91.25 не существует», а «указывай, ЧЬЁ число».
> Урок общего вида: отрицательное утверждение «такого числа нет ни в одном
> источнике» требует ровно того же уровня пруфа, что и положительное, и почти
> никогда его не получает — искали в одном источнике, а вывод сделали обо всех.
>
> Там же уточнено про ARL₀ одного правила: **370.4** — это точное `1/(2·Φ(−3))`
> = 370.398, а ходовое **370.37** — это `1/0.0027`, то есть та же величина после
> округления вероятности. Обе записи корректны, но выводить одну из другой
> знаком равенства нельзя. В e-Handbook NIST строки «370.4» нет вовсе; Montgomery
> округляет до 370.

## 6.1 SPC: способность, ARL, правила серий, воронка Деминга

### 6.1.1 Две сигмы: Cp/Cpk против Pp/Ppk [движок]
Различие индексов — НЕ в формуле, формула у всех четырёх одна:
**C = (USL−LSL)/(6σ); Ck = min[(USL−μ), (μ−LSL)]/(3σ)**.
Различие в том, КАКАЯ σ подставлена:
- **Cp / Cpk** — внутригрупповая (short-term) сигма: **σ_within = mR̄/d₂**, d₂ = 1.128 при n = 2.
- **Pp / Ppk** — общая (long-term) сигма: **σ_overall = √(Σ(xᵢ−x̄)²/(n−1))**, обычное выборочное СКО.

[лит.] Разделение зафиксировано в **AIAG, *Statistical Process Control (SPC)
Reference Manual*, 2-е изд., июль 2005**: «Process Capability — the 6σ̂ range of
**inherent** process variation… σ̂ usually estimated by R̄/d₂»; «Process Performance —
the 6σ̂ range of **total** process variation… σ̂ usually estimated by **s**, the total
process standard deviation».
🔴 **Это соглашение конкретного стандарта, а не вечная истина, и оно меняется:**
AIAG объявил новое издание (AIAG & VDA SPC, июль 2026), в котором Cpk считается по
ОБЩЕЙ сигме, а внутригрупповой индекс переименован в Cw/Cwk. Поэтому формулировку
«Cp/Cpk — по короткой сигме» в справочнике всегда привязывать к изданию, а не
подавать как определение. (Также: NIST/SEMATECH e-Handbook §6.1.6 для этого пункта
не годится — Pp/Ppk он не упоминает вовсе.)

Смысл разрыва: σ_within видит только соседние точки и потому НЕ ловит дрейф между
подгруппами; σ_overall ловит всё. Поэтому **Cpk > Ppk означает, что процесс гуляет
между подгруппами**, а не что «две методики разошлись». Реализация: `capability()`
в `packages/analytic/src/spc.ts`. Числовой якорь (`problem-bank.ts`): ряд
20, 22, 21, 23, 22, 28, 29, 27 при LSL = 15, USL = 35 даёт **Cpk = 1.58 против Ppk = 0.87**
при отраслевом пороге 1.33 — то есть по одному индексу процесс годен, по другому нет.

**Каверза (сильнее самих индексов):** на статистически НЕуправляемом процессе Cpk не
имеет предсказательной силы — он описывает прошлое, а обещать будущее может только
стабильный процесс. Движок отказывается трактовать Cpk без проверки стабильности.

### 6.1.2 Оценка сигмы по скользящему размаху [движок]
**σ̂ = R̄/d₂**; при n = 2 (XmR) d₂ = 1.128, откуда **E2 = 3/d₂ = 2.66** из §2.12.
Таблица d₂, реализованная в движке: n=2 → 1.128; 3 → 1.693; 4 → 2.059; 5 → 2.326;
6 → 2.534; 7 → 2.704; 8 → 2.847; 9 → 2.970; 10 → 3.078.

**Каверза [движок + сверка]:** константа D4 = 3.268 из §2.12 — округление традиции
Уилера. Независимый вывод `D4 = 1 + 3·d₃/d₂` при точных d₂ = 1.128379 и d₃ = 0.852502
даёт **3.266525 → 3.267**. Разница 0.03%, на положение UCL не влияет; в движке
оставлено 3.268, но маршрут «формула подтверждает 3.268» — неверен, он её опровергает.
(Зафиксировано в `docs/validation-discrepancies.md` §4.)

### 6.1.3 ARL — средняя длина серии до сигнала [движок + лит.]
**ARL = 1 / P(сигнал на одной точке)**. Для карты Шухарта с единственным правилом
«точка вне 3σ» при сдвиге среднего на δ сигм:
**ARL(δ) = 1 / [1 − Φ(3−δ) + Φ(−3−δ)]**.
Отсюда **ARL₀ = 370.4** (стабильный процесс, δ = 0) — то есть карта врёт примерно
раз в 370 точек, даже когда всё в порядке.

Значения, закреплённые тестами движка: δ=0 → 370.4; δ=1 → 155.2; δ=2 → 43.9;
δ=3 → 6.30; δ=4 → 2.00.

**Компромисс числом.** Добавление зонных правил повышает чувствительность и РОНЯЕТ
ARL₀. Опубликованные значения для набора Western Electric (обе цифры реальны,
у разных авторов — см. предупреждение в шапке раздела):
**91.25** [лит.: Montgomery, ISQC 6-е изд., §5.3.6, с. 198, со ссылкой на Champ &
Woodall 1987] и **91.75** [лит.: NIST/SEMATECH e-Handbook §6.3.2]. Собственный
замер движка на стабильном нормальном потоке — **91.5**, то есть он лежит между
двумя опубликованными и не противоречит ни одному. Полный набор из восьми правил
Нельсона даёт **ARL₀ ≈ 38**.

**Каверза, из-за которой ломался порог стабильности [движок]:** сумма маргинальных
вероятностей правил ≠ 1/ARL. Правила перекрываются, поэтому сумма ЗАВЫШАЕТ частоту
тревог — замер даёт завышение в **1.73×** (53.0 против 91.5) для четырёх правил
и **1.67×** (46.2 против 77.2) для пяти.

**Множественность как отдельная ловушка [движок]:** одно правило «вне 3σ» с
α = 0.0027 на ряду из 300 точек даёт хотя бы одну ложную тревогу с вероятностью
1 − (1−0.0027)³⁰⁰ ≈ **55%**. «Точка вышла за предел» на длинном ряду — почти
ожидаемое событие, а не новость.

### 6.1.4 Правила серий (run rules) — точные условия [движок + лит.]
**Сколько правил у кого — типовая путаница, разобранная сверкой Ф46 по сканам.**
- **Western Electric, *Statistical Quality Control Handbook* (1956; 2-е изд. 1958),
  Section I, Part B, §B-6 «Tests for Unnatural Patterns», pp. 23–27 — ЧЕТЫРЕ теста**,
  дословно: «At Western Electric three such tests are used in addition to Criterion I».
  Test 1 — точка вне 3σ (за зоной A); Test 2 — две из трёх подряд в зоне A или дальше;
  Test 3 — четыре из пяти подряд в зоне B или дальше; Test 4 — восемь подряд в зоне C
  или дальше (популярная форма — «восемь подряд по одну сторону от центральной
  линии»). Зоны: «Zone A is always next to the control limit, and Zone C is nearest
  to the centerline», каждая шириной 1σ. Требование «по одну сторону» вынесено в общий
  текст параграфа, а не в формулировки самих тестов.
- **ВОСЕМЬ правил — это набор Нельсона**, а не Western Electric: Nelson L. S.,
  «The Shewhart Control Chart—Tests for Special Causes», *Journal of Quality
  Technology* 16(4):237–239 (1984). Ходовое «8 правил Western Electric» — смешение
  двух наборов.

Движок реализует пять правил; сигнал приписывается ТОЙ точке, на которой он сработал,
и сигнальная точка обязана сама быть за порогом (иначе правило срабатывало бы задним
числом на соседях):
1. **beyond3sigma** — |z| > 3.
2. **run8** — восемь подряд по одну сторону от центральной линии.
3. **trend6** — шесть подряд строго монотонно (плато рвёт тренд). Это правило
   Нельсона, а не Western Electric.
4. **twoOfThree2sigma** — текущая точка за 2σ И две из трёх последних за 2σ по ТУ ЖЕ сторону.
5. **fourOfFive1sigma** — текущая точка за 1σ И четыре из пяти последних за 1σ по ту же сторону.

🔴 Исторический баг корпуса: правило было записано как «ТРИ из четырёх ближе к
пределу, чем на 2 сигма». Канон — «ДВЕ из трёх за 2σ». В §4.5 баг прожил дольше, чем
здесь было написано: Ф46 починила только `principles.ts`, а сам §4.5 нёс искажение до
2026-08-10 — эта строка полтора цикла утверждала «уже закрыт», не будучи сверенной с
§4.5. Замок на расхождение корпус↔код: `packages/tasks/src/reference/corpus-sync.test.ts`.

**Каверза [движок]:** правило run8 на константном ряду (все точки равны среднему)
не должно срабатывать вовсе — z = 0 не «по одну сторону». Замер: ряд из 20
одинаковых точек давал 13 срабатываний.

### 6.1.5 Воронка Деминга (funnel experiment) [движок + лит.]
Эксперимент показывает, что вмешательство в стабильный процесс (tampering) ухудшает
результат. Правила прицеливания и их дисперсия (σ² — дисперсия одного броска):
- **Правило 1** «не трогать, целиться всегда в центр» → дисперсия **σ²** (эталон).
- **Правило 2** «компенсировать последнее отклонение», X_k = ε_k − ε_(k−1) → **2σ²**.
- **Правило 4** «целиться туда, куда попал в прошлый раз» → случайное блуждание,
  дисперсия **n·σ²** после n шагов, то есть растёт без предела.
- Правило 3 (компенсировать от исходной цели с обратным знаком) в движке не
  реализовано — в справочнике оно описывается, но числа для него движок не даёт.

**Практическая формулировка для игрока:** правило 2 удваивает ДИСПЕРСИЮ, значит
разброс (СКО) растёт в **√2 ≈ 1.41 раза**, а не в 2 раза; правило 4 растит СКО как
**√n**. Путаница «дисперсия vs СКО» здесь — самая частая ошибка.

## 6.2 Запасы: функция потерь, CSL против fill rate, случайный срок поставки

### 6.2.1 Функция потерь стандартной нормали L(z) [движок]
**L(z) = φ(z) − z·(1 − Φ(z))**, где φ — плотность, Φ — функция распределения
стандартной нормали. Смысл: ожидаемая нехватка в единицах σ при страховом запасе z·σ.

Значения, закреплённые тестами: L(0) = 0.398942 (= 1/√(2π)); L(0.5) = 0.197797;
L(1) = 0.083315; L(1.5) = 0.029307; L(2) = 0.008491; L(2.5) = 0.002004; L(3) = 0.000382.

Три независимых маршрута сверки (анти-циркулярность): тождество **L(−z) = L(z) + z**;
производная **dL/dz = −(1 − Φ(z))**; закрытая форма **L(0) = 1/√(2π)**.

**Каверза [движок]:** прямая форма при больших z теряет значимость и уходит в
отрицательные значения (замер: L(8) = −2.77·10⁻¹⁶), из-за чего fill rate вылезал
выше единицы. Движок переключается на асимптотику **L(z) ≈ φ(z)·(1/z² − 3/z⁴ + 15/z⁶ − 105/z⁸)**
при z ≥ 6.

### 6.2.2 Три разных «уровня сервиса» — и они не совпадают [движок]
- **Цикловой уровень сервиса CSL = Φ(z)** — вероятность НЕ уйти в дефицит за один
  цикл пополнения. От размера партии Q не зависит вообще.
- **Ожидаемая нехватка за цикл ESC = σ_DDLT · L(z)** — в штуках.
- **Fill rate = 1 − σ_DDLT·L(z)/Q** — доля спроса, отгруженная из наличия. Зависит
  от Q.

[лит.] Формулы подтверждены по открытым академическим источникам:
Goetschalckx, *Logistics Systems Design*, гл. 5, ур. (5.42) и (5.52): «L(z) = ∫_z^∞
(t − z) φ(t) dt; n(R) = s_dlt · L(z)» и «fr = 1 − n(R)/Q»; Columbia IEOR 4000
(Gallego): «E(D − Q*)⁺ = σ[φ(z_β) − (1 − β)z_β]». Независимая численная сверка:
формулой `fr = 1 − σ·L(z)/Q` воспроизведена Table 2 из Chopra, Reinhardt & Dada
(2004), *Decision Sciences* 35(1) — совпали все 11 строк.
⚠ **Уточнение, без которого формула неверна:** делитель — это ОЖИДАЕМЫЙ СПРОС ЗА
ЦИКЛ ПОПОЛНЕНИЯ. В политике (Q,R)/(s,Q) он равен Q, поэтому формулу и пишут через Q;
в newsvendor-постановке делитель — E[D], а не Q.

Числовой якорь [движок]: спрос 2500/период, σ_D = 500, L̄ = 2, σ_L = 0, Q = 10 000,
SS = 1000 → σ_DDLT = 707.107, z = 1.41421, **CSL = 92.135%, а fill rate = 99.749%**.
Разрыв **7.61 п.п.** на одних и тех же данных. При Q = 2000 fill rate падает до
98.744%, при Q = 50 000 растёт до 99.950% — а CSL не меняется ни на цифру.

🔴 **Опровергнутое собственное утверждение проекта.** «Fill rate всегда выше CSL» —
НЕ закон, а следствие крупной партии. Точное условие:
**fill ≥ CSL ⟺ Q ≥ σ_DDLT·L(z)/(1 − Φ(z))**. При мелкой партии дефицит нечем
размазывать, и fill проваливается НИЖЕ CSL.

**Следствие для практики:** «обеспечить сервис 95%» — двузначное требование. Под CSL
95% нужен SS ≈ 1163; под fill rate 95% при том же Q страховой запас получается
ОТРИЦАТЕЛЬНЫМ. Разница между двумя ответами больше 1000 штук.

### 6.2.3 σ_DDLT — разброс спроса за СЛУЧАЙНЫЙ срок поставки [движок]
**σ_DDLT = √(L̄·σ_D² + D̄²·σ_L²)**, где L̄ — средний срок, σ_D — СКО спроса за период,
D̄ — средний спрос за период, σ_L — СКО срока.

**Каверза, которую эта формула делает видимой:** σ_L умножается на СРЕДНИЙ спрос, а не
на его разброс. Поэтому нестабильность СРОКА обычно дороже нестабильности СПРОСА.
Якорь [движок]: D̄ = 100, σ_D = 20, L̄ = 9, σ_L = 3 → игнорируя σ_L получаем 60,
с учётом σ_L — **305.94**, то есть занижение в **5.10 раза**; страховой запас под
95% при этом 503.2 против 98.7. Вклад срока против вклада спроса = **25:1**.

### 6.2.4 Плоскость кривой затрат EOQ [движок]
**TC(Q)/TC(Q*) = ½·(Q/Q* + Q*/Q)** — во сколько раз дороже партия Q против
оптимальной Q*. Ошибка ВДВОЕ (в любую сторону) стоит всего **25%** надбавки; ошибка
на 20% — **1.7%**. Практический вывод обратный интуиции: точность EOQ почти никогда
не бывает узким местом, и торг за «точный Q*» обычно не окупается.

### 6.2.5 Чего в движке НЕТ (и потому нет числовых карточек)
Периодический обзор (R,S) и (s,S); base-stock; EOQ с дефицитом и со скидками за
объём; EPQ; bullwhip; multi-echelon; ненормальный спрос. `ROP = d·L + SS` из §2.10
верен для НЕПРЕРЫВНОГО обзора (Q,R); для периодического горизонт риска равен R + L,
и формула другая — это ограничение записывается в карточку как условие.

## 6.3 Линейное программирование: симплекс, двойственность, диапазоны

### 6.3.1 Канонический класс и симплекс [движок + лит.]
Движок решает **max cᵀx при Ax ≤ b, x ≥ 0, b ≥ 0** табличным примальным симплексом.
В этом классе нулевая точка допустима сразу, начальный базис — слабые переменные,
фаза I не нужна. Поэтому **статуса «infeasible» здесь не существует**: недопустимость
исключена постановкой, а b < 0 отвергается на входе как ошибка модели.
Правило поворота — **правило Бланда** (наименьший индекс): медленнее правила Данцига,
но гарантирует завершение при вырожденности. Патологии: `unbounded` (в столбце
входящей переменной нет положительных элементов) и `cycled` (сработал потолок
итераций — признак ошибки реализации, а не свойства задачи).
[лит.] Симплекс: Dantzig. Учебный якорь Wyndor Glass: Hillier & Lieberman, гл. 3.

### 6.3.2 Двойственность и теневые цены [движок]
- **Теневая цена (dual) y = c_B B⁻¹** — читается из строки цели под столбцами СЛАБЫХ
  переменных. Смысл: **прирост Z* на единицу правой части**, dZ*/db_i.
- **Сильная двойственность: cᵀx* = bᵀy***.
- **Приведённая стоимость (reduced cost) для максимизации: rc = c − Aᵀy, покомпонентно rc_j = c_j − Σ_i a_ij·y_i**;
  🔴 Аудит 15.09.2026: запись `rc_j = c_j − Aᵀy` смешивает размерности — слева компонента, справа вектор. Вторая половина той же строки была записана верно и опровергала первую.
  у небазисных переменных rc_j ≤ 0. Смысл: на сколько нужно поднять коэффициент цели
  переменной, чтобы её стало выгодно ввести в план.
- **Комплементарная нежёсткость: s_i·y_i = 0 и x_j·rc_j = 0.** Читается так: у
  ограничения либо есть запас, либо есть цена — но не оба сразу.

Якорь Wyndor Glass [движок + лит.]: c = (3, 5), A = [[1,0],[0,2],[3,2]], b = (4, 12, 18).
x* = (2, 6), **Z* = 36**, теневые цены **y* = (0, 1.5, 1)**, двойственная цель
4·0 + 12·1.5 + 18·1 = **36**. Первое ограничение не упирается — его цена ноль.

Якорь reduced cost [движок]: max 5x₁+4x₂+3x₃ при A = [[2,3,1],[4,1,2],[3,4,2]],
b = (5, 11, 8) → дуали (1, 0, 1), **rc(x₂) = 4 − (3·1 + 1·0 + 4·1) = −3**.

### 6.3.3 Теневая цена ЛОКАЛЬНА: диапазон правой части [движок]
**ΔZ* = y_i·δ действует ТОЛЬКО пока базис не сменился**, то есть внутри
[b_i − allowableDecrease, b_i + allowableIncrease]. За верхней границей действует уже
другая ставка `rateAbove` (часто ноль), за нижней — `rateBelow`.

Якорь [движок]: Wyndor, ограничение b₂ = 12, y = 1.5, allowableIncrease = 6,
allowableDecrease = 6, диапазон [6, 18], rateAbove = **0**, rateBelow = 2.5.
Внутри диапазона δ = 0.5 / 1 / 3 / 5.9 / 6 дают ровно 1.5·δ. А δ = **8** даёт
**+9, а не 1.5·8 = 12**. Для неактивного ограничения b₀ = 4: y = 0,
allowableIncrease = ∞, allowableDecrease = 2, rateBelow = 3.

**Почему это главная ловушка ЛП.** Совет «покупай мощность, пока теневая цена
положительна» — неверен: цена положительна ровно до границы диапазона, а за ней
купленная мощность не приносит ни копейки. Замер стыка (§6.6): куплено Δ = 1200 при
обещанном приросте 2400, получено 1200 — **shortfall 50%**, из них 600 единиц
мощности выброшены. На вырожденной вершине цена положительна, а
allowableIncrease < 10⁻³ — **shortfall 100%**.

### 6.3.4 ЛП-релаксация как граница [движок]
Дробное решение ЛП даёт **верхнюю границу** целочисленного оптимума, и округление
вниз её НЕ достигает. Якорь-рюкзак: веса 10/20/30, ценности 60/100/120, вместимость
50 → ЛП-релаксация **240**, округление вниз **160**, целочисленный оптимум **220**.
То есть обе наивные оценки неверны, и с разных сторон.

## 6.4 ToC как процедура: пять шагов, DBR, продуктовый микс, учёт прохода

### 6.4.1 Мощность цепи и где ограничение [движок]
Мощность станции: **cap_j = (c_j · μ_j · A_j)/v_j**, где c — приборы, μ — темп,
A — готовность, v — число заходов единицы на станцию. С учётом брака ниже по потоку:
**cap_j^эфф = cap_j · Π_{k ≥ j} y_k**. Пропускная способность системы:
**TH = min(спрос, min_j cap_j^эфф)**.

**Три ловушки, которые эта формула снимает [движок]:**
- Наименьший μ — НЕ признак горлышка: при v = 3 станция с μ = 20 даёт 6.67 и
  становится ограничением раньше станции с μ = 10.
- Годность СЛЕДУЮЩИХ станций уменьшает эффективную мощность ПРЕДЫДУЩИХ: якорь
  20/0.9, 10/0.8, 15(v=2)/0.95 даёт caps = (13.68, 7.6, 7.125) — ограничение
  переезжает на третью станцию.
- Ограничением может быть РЫНОК (kind = 'market'). Тогда расширение любой станции
  даёт прирост ровно ноль, а вложенная мощность выбрасывается.

### 6.4.2 Пять фокусирующих шагов — что означает каждый ЧИСЛОМ [движок]
1. **Identify** — argmin эффективных мощностей; отчёт даёт разрыв между первым и
   вторым по загрузке (gap) и «кто следующий».
2. **Exploit** — улучшение A и y НА ограничении. Тот же выжим на не-ограничении даёт
   gain = **0** (якорь: A 0.8 → 1.0 на горлышке даёт 8 → 10, gain = 2; на соседях — 0).
3. **Subordinate** — темп запуска по барабану: **rope = TH/Πy** против
   push = спрос/Πy. Выпуск при этом ОДИНАКОВ (10 и 10 за час), а разница — в запасах:
   wipPenalty = 20, inProcessPenalty = 2. Подчинение не добавляет прохода, оно убирает
   запас. Тождество, закреплённое тестом: **WIP = запуск − выпуск**.
4. **Elevate** — прирост обрывается на **migrationFactor = nextLimit/cap**. Якорь:
   цепь 12/10/20, спрос 30, расширение горлышка ×1.5 даёт не 15, а **12**
   (migrationFactor = 12/10 = 1.2), gain = 2, а **wasted = cap·(factor − migrationFactor) = 3**
   единицы мощности куплены впустую.
5. **Repeat / инерция** — если верёвку не перевязать после расширения, старый барабан
   душит новую мощность: **loss = 2 из gain = 2, lossShare = 1.0** — весь прирост
   съеден инерцией.

### 6.4.3 DBR: буфер во времени и защитная мощность [движок]
- **bufferHours = bufferUnits / drumRate** — сколько часов барабан продержится.
- **starvationHours = max(0, disruptionHours − bufferHours)**.
- **lostOutput = drumRate · starvationHours**.
- **minBufferUnits = drumRate · disruptionHours** — минимум для полной защиты.
- **protectiveCapacity = upstreamCapacity − drumRate** — избыток мощности выше по
  потоку, БЕЗ которого буфер не восстанавливается.
- **refillHours = consumedUnits / protectiveCapacity**.

Якорь: drum = 10, buffer = 20, upstream = 12, сбой 3 ч → bufferHours = 2,
starvation = 1 ч, потеряно 10 единиц, minBuffer = 30, refill = 10 ч.
**Каверза:** «буфер 20 ≥ сбой 3 значит защищены» — ложь, единицы разные (штуки против
часов). И вторая: если подчинение срезало мощность выше по потоку ровно до барабана
(upstream = drum), то protectiveCapacity = 0 и **refillHours = ∞** — буфер, потратившись
однажды, не восстановится никогда.

Зон буфера (красная/жёлтая/зелёная) и «rope length в часах» движок НЕ считает —
карточек с числами по ним нет.

### 6.4.4 Продуктовый микс: ранг задаёт проход на минуту ограничения [движок]
**T/CU = T_j / a_ij** — проход продукта на единицу времени ОГРАНИЧЕНИЯ. Ранжировать
надо по T/CU, а не по марже продукта.

Якорь P&Q [движок; задача приписывается Goldratt]: P (T = $45, 15 мин, спрос 100) и
Q (T = $60, 30 мин, спрос 50), ресурс B = 2400 мин, OE = $6000.
T/CU: **P = 3, Q = 2** → порядок (P, Q) → x = (100, 30), проход **6300**, прибыль **+300**.
Ранжирование по МАРЖЕ (Q $60 > P $45) даёт проход **5700** и прибыль **−300**.
Разница **600** — ровно цена неправильного признака.

**Где эвристика ToC ломается [движок].** При ОДНОМ перегруженном ресурсе она совпадает
с ЛП: замер 369 конфигураций — 0 расхождений. При ДВУХ и более — замер 1800
конфигураций дал **466 расхождений**, максимум **gap = 1600 (40%)**. Якорь X/Y:
ресурсы 120/120, ЛП даёт x = y = 40 и проход 4400, а эвристика по одному горлышку —
3000 или 3600. Обе теневые цены положительны (70/3 и 40/3), расширять надо ОБА
ресурса — вывод, которого одноресурсная логика дать не может.
[лит.] Об эквивалентности ToC и ЛП: Luebbe & Finch, IJPR 30(6):1471–1478, 1992 —
🔴 внимание, они доказывали ЭКВИВАЛЕНТНОСТЬ, а не субоптимальность; о расхождениях —
Plenert, EJOR 70(1):126–133, 1993.

### 6.4.5 Учёт прохода (throughput accounting) [лит. + движок]
- **T (Throughput) = выручка − полностью переменные затраты (TVC)**.
- **I (Inventory/Investment)** — деньги, связанные в системе.
- **OE (Operating Expense)** — деньги на превращение I в T.
- **Чистая прибыль NP = T − OE**; **ROI = (T − OE)/I**.
- Решение выгодно, если **ΔT − ΔOE > 0**.

Движок считает T и NP (`pureMixProfit`), но НЕ считает I, ROI и оборачиваемость —
карточки по ним идут без числовых якорей.
[лит.] Goldratt, «What Is This Thing Called Theory of Constraints?» (1990);
Corbett, «Throughput Accounting» (1998).

**Каверза [движок]:** проход ≠ прибыль. `MixPlan.throughput` операционные расходы не
вычитает; в якоре P&Q проход 6300 при OE 6000 даёт прибыль всего 300, и та же ошибка
ранжирования, которая стоит 600 прохода, переворачивает прибыль в минус.

## 6.5 Финансы операций: TDABC, NPV/IRR/EAC/payback, денежный цикл

### 6.5.1 TDABC — ставка на ПРАКТИЧЕСКУЮ мощность [лит. + движок]
- **Ставка мощности = затраты на ресурс / практическая мощность** (в минутах), а НЕ
  на потреблённое время. Это единственное отличие TDABC от классического ABC, и оно
  же — весь его смысл.
- **Стоимость операции = t_единицы × количество × ставка.**
- **Неиспользованная мощность = (практическая − потреблённая) × ставка** — она
  ПОКАЗЫВАЕТСЯ отдельной строкой, а не размазывается по продуктам.

Якорь первоисточника [лит.: Kaplan & Anderson, HBS Working Paper 04-045, pp. 4, 6–9]:
$560 000 за квартал ÷ 700 000 минут = **$0.80/мин**; операции 40 / 220 / 250 минут при
объёмах 9800 / 280 / 500 дают ставки $32 / $176 / $200, потреблено **578 600 минут =
$462 880**, утилизация **83%**, простой 121 400 мин = $97 120. Классический ABC на тех
же данных с долями 70/10/20 даёт ставки **$40 / $200 / $224** — простой размазан
по продуктам и не виден.

🔴 **Два числа этого якоря — ОКРУГЛЕНИЯ, и их нельзя выводить арифметикой.**
(а) 578 600/700 000 = 82.657%, а не ровно 83%; (б) 28 сотрудников × 31 680 мин × 0.8 =
**709 632**, а не 700 000 — расхождение 1.4%. Пинить 700 000 как произведение нельзя.
🔴 **Числа 8/44/50 минут и объёмы 49 000/1400/2500, ходившие по внутренним документам
проекта, в первоисточнике ОТСУТСТВУЮТ** — верны 40/220/250 и 9800/280/500.
Реконструкция «произведение сходится» их не подтверждает: сходилось произведение, а
сомножители были другими.

**Практическая мощность.** Дословная формулировка первоисточника (WP 04-045, p. 6):
«Often practical capacity is estimated as a percentage, say 80% or 85%, of theoretical
capacity». Это ЭВРИСТИКА, а не закон; движок берёт 0.8 по умолчанию для расчёта
мощности и 0.85 для разбора станции.

**Переделка как множитель [движок]:** при доле возвратов p ожидаемое число проходов
**1/(1−p)**, надбавка за переделку **= t·ставка·p/(1−p)**. p = 0.2 → ×1.25;
p = 0.5 → ×2.0; p = 0.9 → **×10.0**.

### 6.5.2 NPV, IRR, payback, EAC [движок + лит.]
- **NPV = Σ_{t=0} CF_t/(1+r)ᵗ.** Соглашение движка: **t начинается с НУЛЯ, CF₀ не
  дисконтируется.** Требуется r > −1.
- **IRR — ставка, при которой NPV = 0.** По правилу знаков Декарта у потока с k
  сменами знака может быть до k корней. Якорь: поток (−100, 230, −132) имеет **ДВА**
  IRR: 10% и 20%, и NPV при 5% отрицателен, при 15% положителен, при 30% снова
  отрицателен. Движок возвращает не число, а вердикт: `unique` / `multiple` / `none`
  — «правило IRR применимо» само по себе есть отдельный вопрос.
- **Payback** — период, когда накопленный поток пересекает ноль, с линейной
  интерполяцией дробной части. Дисконтированный payback — то же по приведённым
  потокам. Якорь: (−2000, 500, 500, 5000) → **2.2 периода**.
- **Аннуитетный фактор AF(r,n) = (1 − (1+r)⁻ⁿ)/r** (при r = 0 равен n).
  **EAC = PV затрат / AF(r,n)**, где PV = capex + opex·AF − salvage·(1+r)⁻ⁿ.

**Три ловушки ранжирования [движок].**
- **Payback против NPV:** якорь C/D — payback выбирает D, NPV выбирает C. Payback
  слеп к потокам ПОСЛЕ окупаемости.
- **IRR против NPV при разном МАСШТАБЕ:** E (−10 000 → +20 000, IRR 100%) против
  F (−20 000 → +35 000, IRR 75%) при ставке 10%: NPV 8181.8 против **11 818.2**.
  IRR выбирает E, NPV выбирает F; прав NPV. Проверка приростным потоком
  (−10 000, +15 000) даёт IRR 50% > 10% — то есть доплата окупается.
- **Голый PV против EAC при разных СРОКАХ:** A (capex 100 000, opex 10 000, срок 3)
  против B (capex 140 000, opex 8000, срок 5) при 10%: PV затрат **124 868.5** против
  **170 326.3** — по PV «дешевле» A. Но EAC: **50 211.5** против **44 931.7** — дешевле B.
  Голое сравнение PV наказывает долгоживущий вариант просто за то, что он платит
  больше периодов.

### 6.5.3 Денежный цикл и замороженный капитал [движок + лит.]
**CCC = DIO + DSO − DPO**, где **DIO = Запасы/COGS × дней**, **DSO = Дебиторка/Выручка × дней**,
**DPO = Кредиторка/COGS × дней**. Знаменатели РАЗНЫЕ — запасы и кредиторка мерятся
себестоимостью, дебиторка выручкой. Якорь: запасы 200, COGS 1460, дебиторка 150,
выручка 3650, кредиторка 100 → DIO 50, DSO 15, DPO 25, **CCC = 40 дней**. Если по
ошибке считать DIO от выручки, получится 20 вместо 50. При кредиторке 400
CCC = **−35** — отрицательный денежный цикл законен (поставщики финансируют оборот).
[лит.] Richards & Laughlin, «A Cash Conversion Cycle Approach to Liquidity Analysis»,
Financial Management 9(1):32–38, 1980.

**Мост «время → деньги» [движок]:** по закону Литтла **WIP = λ·W**, значит замороженный
в потоке капитал **= v·λ·W**, а сокращение времени в системе высвобождает
**v·λ·(W_до − W_после)** единовременно и **holdingRate × это** каждый период.
Якорь: v = 120, λ = 50, W = 40 → WIP 2000, заморожено **240 000**; сокращение W до 20
высвобождает **120 000** разово. Тот же ответ даёт оборотный капитал через CCC:
v · throughput_в_день · CCC.

### 6.5.4 Чего движок НЕ считает
WACC/CAPM (ставка всегда вход, а не результат); реальные опционы; MIRR (сознательно —
он маскирует урок кратных IRR); корни IRR чётной кратности; индекс доходности;
мультидрайверные time equations TDABC вида t = β₀ + β₁X₁ + …; налоги, амортизацию,
инфляцию.

## 6.6 Стыки дисциплин (Ф44): где одна оптика измеримо хуже

> Все числа здесь — **[движок]**, замеры зафиксированы в `docs/plans/phase44-*.md`
> и `phase45-handoff.md`. Литературных источников у этих утверждений нет и быть не
> может: это свойства КОНКРЕТНЫХ моделей проекта, а не законы природы.

### 6.6.1 Буфер: очереди × запасы × деньги
Один вопрос — сколько мест держать перед узлом — даёт три разных ответа.
При λ = 0.9, μ = 1, c = 1, пороге потерь 1% и сервисе 95%: оптика «очереди» говорит
**23** места, «запасы» — **4**, «деньги» — **3**; прибыли соответственно
−12.318 / 0.807 / 1.094. Цена инженерной оптики — **1225%** упущенной прибыли,
складской — 26.2%.
**Урок:** буфер не спасает от перегрузки, он ПРЕВРАЩАЕТ ПОТЕРИ В ОЖИДАНИЕ. Выгодно
это или нет, решают ЦЕНЫ, а не физика: при дешёвом содержании оптимум уезжает на
K = 30, цена оптики очередей падает до **1.29%**, а складская, наоборот, проваливается
на **105%**. Ранг оптик задаётся ценами и переворачивается вместе с ними.

### 6.6.2 Вариабельность: SPC × Кингман × деньги
Карта дала сигнал: cv обслуживания вырос с 1.0 до 1.5 (SCV 1 → 2.25). Кингман говорит,
на сколько стало хуже: множитель (ca²+cs²)/2 растёт с 1 до 1.625 — ожидание выросло
**ровно в 1.625 раза**. И это отношение **не зависит от загрузки**: 1.625 и при
ρ = 0.5, и при ρ = 0.95.
**А деньги зависят.** Тот же сигнал стоит **625** на ρ = 0.5 и **22 562.5** на
ρ = 0.95 — разброс **36.1×**, и он идёт от загрузки и λ, а не от карты.
**Второй урок:** «вмешиваться на каждый сигнал» проигрывает не из-за цены остановки,
а из-за того, что сигнал часто ложный (ARL₀) — а вмешательство в стабильный процесс
само добавляет разброс (воронка Деминга, правило 2). При производной цене ложной
остановки граница ложится не на цену остановки, а на ЧАСТОТУ настоящих особых причин:
пороговая частота **1.3044%** при цене стопа 500 и **0.9715%** при бесплатном стопе.
При редких причинах (P(причина|сигнал) = 0.0437) деньги говорят «терпеть», а переплата
SPC-оптики составляет **3002.51**.

### 6.6.3 Расширять или арендовать: ToC × двойственность × EAC
Совет ToC «расширяй ограничение» в вычислимом виде звучит «покупай, пока теневая цена
> 0» — и в таком виде он НЕВЕРЕН (§6.3.3). Три оптики на якоре P&Q: ToC берёт **4 лота**,
поправка по диапазону теневой цены — **2 лота**, финансовая оптика — аренду на 2 лота.
На кассе: наивный план даёт **−301.963**, ограниченный диапазоном — **+449.018**.
**Четвёртый эффект, невидимый обеим первым оптикам:** расширение сокращает W, значит
по Литтлу сокращает L = λ·W и высвобождает капитал v·L. Этот поток продолжает расти
ЗА границей диапазона теневой цены, где маржинальный проход уже равен нулю, и способен
перевернуть выбор: игнорирование капитала стоит **48.382** за период при выборе
варианта и **107.601** при выборе объёма.
**И обратное:** поправка по теневой цене бывает ХУЖЕ ToC — есть конфигурация, где она
даёт 0 лотов и теряет 100%, а ToC ошибается «всего» на 410.936. Ни одна из трёх оптик
не выигрывает всегда.

### 6.6.4 Ошибка прогноза становится очередью: прогноз × запасы × очереди
Причинно-следственный мост: ошибка прогноза → горизонт планирования = ФАКТИЧЕСКИЙ
лид-тайм → лид-тайм = база + ожидание в очереди (Кингман) → σ_DDLT → страховой запас →
сервис → деньги.
Четыре вещи, которые ломаются при взгляде одной дисциплиной:
1. **Страховой запас считается от разброса ОШИБКИ ПРОГНОЗА, а не от разброса спроса.**
   Подмена одного другим на якоре меняет σ_DDLT с 61.25 на 87.75.
2. **Смещение и шум лечатся РАЗНЫМ.** Шум лечится запасом (z·σ_e·√L); смещение запасом
   не лечится: компенсация стоит L·|b| и растёт ЛИНЕЙНО по лид-тайму, тогда как
   компенсация шума — как √L. Отношение цен лечения = **√L/z** и растёт без предела.
   Фиксированный запас просто проедается за SS/|b| периодов: на якоре смещение
   **19.287/день** съедает запас целиком, и CSL падает с 0.95 до **0.826**.
3. **Запас против мощности — не эквивалентны.** Увеличение числа приборов с 1 до 2
   (ρ 0.5 → 0.25) срезает σ_DDLT с 257.06 до 61.25, а страховой запас с **422.83 до
   100.75 — в 4.2 раза, одной лишь мощностью**, без единой правки прогноза.
4. **Горизонт прогноза обязан равняться лид-тайму.** Промах горизонта входит в точку
   перезаказа членом (H − L)·D̄, то есть умноженным на ВЕСЬ спрос, а не на его разброс.
   На якоре H = 3 при факте 5.223 роняет CSL до **0.0198** и добавляет **246%** затрат;
   H = 5 (промах на 0.223) — CSL 0.8985; H = 10 — плюс 47.2%.

## 6.7 Дополнение к библиографии (раздел 5)

**Первоисточники, прочитанные в рамках Ф30–Ф44:**
- **Kaplan R. S., Anderson S. R., «Time-Driven Activity-Based Costing», HBS Working
  Paper 04-045 (2004)** — pp. 4, 6–9 прочитаны; отсюда $0.80/мин, 40/220/250 минут,
  утилизация 83% и формулировка «practical capacity … say 80% or 85% of theoretical».
- **Richards V. D., Laughlin E. J., «A Cash Conversion Cycle Approach to Liquidity
  Analysis», Financial Management 9(1):32–38 (1980)** — CCC.
- **Champ C. W., Woodall W. H., «Exact Results for Shewhart Control Charts With
  Supplementary Runs Rules», *Technometrics* 29(4):393–399, ноябрь 1987**, DOI
  10.1080/00401706.1987.10488266 — точные ARL карт Шухарта с дополнительными правилами
  серий; отсюда ARL₀ = 91.75 для четырёх зонных правил.
  ✅ **Спор проекта 91.25 / 91.75 РАЗРЕШЁН (аудит Ф52 п.7): оба числа реальны и
  опубликованы.** 91.25 — Montgomery, ISQC §5.3.6 с. 198, дословно: «using a Shewhart
  control chart with the Western Electric rules results in an in-control ARL of 91.25,
  in contrast to 370»; 91.75 — NIST/SEMATECH, дословно: «Adding the WECO rules increases
  the frequency of false alarms to about once in every 91.75 points, on the average (see
  Champ and Woodall, 1987)». 🔴 Утверждение внутреннего аудита 2026-07-29 «числа 91.25
  нет ни в одном источнике» ОПРОВЕРГНУТО. Правильная формулировка долга: два
  опубликованных значения, указывать чьё. ❓ Открытым остаётся ТОЛЬКО причина расхождения
  (какой набор правил и трактовка правила 4) — она разрешается лишь самой статьёй
  Technometrics, а та платная и не открывалась.
- **Luebbe R., Finch B., International Journal of Production Research 30(6):1471–1478
  (1992)** — ToC и ЛП; 🔴 доказывают ЭКВИВАЛЕНТНОСТЬ, ссылаться на них как на источник
  субоптимальности ToC — ошибка. ⚠ Номер выпуска — **6**, а НЕ 8 (Crossref,
  DOI 10.1080/00207549208942967); ошибочный восьмой номер жил в четырёх документах
  репозитория до 2026-08-10. Развитие спора: Balakrishnan & Cheng, IJPR 38(6) (2000); ответ
  Finch & Luebbe, IJPR 38(6):1465–1466 (2000).
- **Plenert G., European Journal of Operational Research 70(1):126–133 (1993)** —
  расхождение ToC-эвристики и ЛП при нескольких ограничениях.
- **Hillier F. S., Lieberman G. J., «Introduction to Operations Research» (11-е изд.,
  McGraw-Hill, ©2021)** — учебный якорь Wyndor Glass: **гл. 3 «Introduction to LP»
  (§3.1)**. 🔴 Локатор «гл. 3» для двойственности и теневых цен ЛОЖНЫЙ: **двойственность
  — гл. 6 «Duality Theory»**, **теневые цены и чувствительность — гл. 7** (аудит Ф52 п.7;
  на «гл. 3» ссылались `p-lp-duality`, `p-shadow-price-is-local`,
  `p-complementary-slackness`).
- **Goldratt E. M., «What Is This Thing Called Theory of Constraints and How Should It
  Be Implemented?» (1990)** — пять фокусирующих шагов как процедура. ⚠ Полное название
  включает вторую половину («and How Should It Be Implemented?»).
- **Corbett T., «Throughput Accounting» (1998)** — T/I/OE как учётная система.
- **Harris F. W., «How Many Parts to Make at Once», *Factory, The Magazine of
  Management* 10(2):135–136, 152 (1913)** — первоисточник EOQ; репринт
  *Operations Research* 38(6):947–950 (1990).
  🔴 **Ходовое объяснение «формула Уилсона — по имени популяризатора» опровергнуто
  первоисточником об этой атрибуции.** Erlenkotter D., «Ford Whitman Harris and the
  Economic Order Quantity Model», *Operations Research* 38(6):937–946 (1990),
  дословно: «Wilson **followed the tradition of not citing earlier work**, and no one
  seemed to notice that this type of formula had been used in student projects at the
  Harvard Business School for more than ten years». То есть имя прилипло не потому,
  что Уилсон популяризировал чужое, а потому, что он не сослался на предшественников.
  Работа Уилсона: Wilson R. H., «A Scientific Routine for Stock Control», *Harvard
  Business Review* 13:116–128 (1934).
- **Dantzig G. B.** — симплекс-метод. Метод предложен в 1947 (по словам самого
  автора); первая ПУБЛИКАЦИЯ — Dantzig G. B., «Maximization of a Linear Function of
  Variables Subject to Linear Inequalities», гл. XXI в: Koopmans T. C. (ed.),
  *Activity Analysis of Production and Allocation* (Cowles Commission Monograph 13),
  Wiley, 1951, pp. 339–347. Каноничная книга — *Linear Programming and Extensions*,
  Princeton University Press, 1963. ⚠ Ходовая ссылка на «RAND-отчёт 1948» не
  подтверждается: в 1948 был доклад, а не отчёт.
- **Western Electric Co., *Statistical Quality Control Handbook*, 1956 (2-е изд.
  1958)** — четыре теста на неестественные картины, зоны A/B/C; Section I, Part B
  «Tests for Unnatural Patterns», pp. 23–28. ⚠ Обозначение «§B-6» независимыми
  источниками НЕ воспроизводится, единственная внешняя постраничная ссылка даёт
  **pp. 25–28**; дословная цитата проекта («At Western Electric three such tests are
  used in addition to Criterion I») стоит на **с. 25**. Это и есть первоисточник
  правил детекции из §4.5 — не Wheeler.
- **Nelson L. S., *Journal of Quality Technology* 16(4):237–239 (1984)** — восемь
  правил детекции особых причин (тот самый набор, который часто ошибочно называют
  «правилами Western Electric»).
- **AIAG, *Statistical Process Control (SPC) Reference Manual*, 2-е изд., июль 2005** —
  разделение «capability по внутригрупповой сигме / performance по общей».
  ⚠ Соглашение меняется в издании AIAG & VDA 2026 (Cw/Cwk).
- **MIT OpenCourseWare 15.053, Lecture 6 (2013)** — определение теневой цены и
  дословное предупреждение о её локальности: «The Shadow Price of the i-th constraint
  is ONLY valid within the RHS range of the i-th constraint». Открытый доступ.
- **Goetschalckx M., *Logistics Systems Design* — конспект курса (course notes),
  Georgia Tech, ©1997–2003, гл. 5 «Inventory Systems»** — L(z), ожидаемая нехватка
  n(R) = σ·L(z), fill rate = 1 − n(R)/Q (ур. 5.42 и 5.52). Открытый PDF. ⚠ Это
  КОНСПЕКТ, а не изданная книга — метку писать так, чтобы не читалось как монография;
  подозрение на подмену книгой «Supply Chain Engineering» снято. Там же — вклад
  вариабельности срока в страховой запас: ур. (5.58)–(5.59),
  `SI = k·√(LT·CVd² + VarLT)·d`.
- **Brealey, Myers & Allen, *Principles of Corporate Finance*, гл. 5–6** — правило
  приведённой стоимости, ловушка кратных IRR, равноценный годовой платёж.
  ⚠ Термина «equivalent annual annuity» у них НЕТ; базовый термин — «equivalent
  annual cash flow», а «equivalent annual cost» — его частный случай для затрат.
- **Goldratt E. M., *The Haystack Syndrome* (1990)** — формальная система учёта
  прохода; там же пять фокусирующих шагов названы «five focusing steps».
- **Deming W. E., *Out of the Crisis*, гл. 11, «Monte Carlo experiments with a
  funnel», pp. 327–332** — четыре правила воронки и вывод про удвоение дисперсии
  (правило 2) СОБСТВЕННЫМИ словами Деминга, а не по вторичному пересказу. В *The New
  Economics* воронке отведена отдельная глава 9 «The Funnel».

**Внутренний эталон проекта:**
- **`packages/analytic/*` (ops-architect)** — реализация с тестами. Для раздела 6 это
  ИСТОЧНИК ИСТИНЫ по числам: карточка справочника обязана совпадать с движком, иначе
  игрок читает одно, а тренажёр проверяет другое. Замеры фаз — в `docs/plans/phase30-*`,
  `phase32-lp.md`, `phase33-toc.md`, `phase36-38-finance.md`, `phase44-*.md`.

## 6.8 Каверзы раздела 6 (переносить как trap / verify / onViolation)
- **У совокупного ARL правил WE ДВА опубликованных значения** — 91.25 (Montgomery)
  и 91.75 (NIST); указывать, чьё. Замер движка 91.5. Полный набор Нельсона ≈ 38.
- **«Правил Western Electric восемь» — неверно, их четыре;** восемь — у Нельсона.
- **Отрицательное утверждение «такого числа нет ни в одном источнике» требует такого
  же пруфа, как положительное** — и обычно его не имеет (проверили один источник,
  вывод сделали обо всех). Этой ошибкой болел собственный аудит проекта.
- **«Cp/Cpk — по короткой сигме» есть соглашение издания стандарта, а не определение**
  (AIAG SPC 2005; в AIAG & VDA 2026 меняется на Cw/Cwk).
- **«Формула Уилсона» названа не по популяризатору:** Уилсон не сослался на
  предшественников (Erlenkotter 1990).
- **Делитель в fill rate — ожидаемый спрос за цикл;** равен Q только для (Q,R)/(s,Q).
- **Сумма маргинальных вероятностей правил ≠ 1/ARL** — завышает в 1.73×.
- **D4 = 3.268 — округление;** формула 1 + 3·d₃/d₂ даёт 3.267.
- **Cpk на нестабильном процессе бессмыслен** — он описывает прошлое.
- **«Fill rate всегда выше CSL» — не закон;** условие fill ≥ CSL ⟺ Q ≥ σ·L(z)/(1−Φ(z)).
- **«Сервис 95%» двузначен** — CSL и fill rate дают запасы, различающиеся на порядок.
- **σ_L умножается на СРЕДНИЙ спрос** — игнорирование σ_L занижает σ_DDLT в разы (5.1×
  на якоре).
- **Теневая цена локальна** — «покупай, пока цена > 0» переплачивает; на вырожденной
  вершине shortfall 100%.
- **ЛП-релаксация — верхняя граница,** округление вниз её не достигает.
- **Эвристика ToC = ЛП только при ОДНОМ перегруженном ресурсе.**
- **Расширение горлышка обрывается на migrationFactor** — сверх него мощность выброшена.
- **Проход ≠ прибыль** (OE не вычтен).
- **700 000 минут и 83% у Kaplan & Anderson — округления;** времена 8/44/50 — не из
  первоисточника.
- **«80–85% практической мощности» — эвристика, не закон.**
- **IRR может иметь несколько корней** (или ни одного); при разном масштабе и разных
  сроках ранжировать по IRR/PV нельзя — нужны приростной поток и EAC.
- **DIO/DPO мерятся себестоимостью, DSO — выручкой.**
- **Отношение ожиданий по Кингману не зависит от загрузки, а деньги зависят** (36.1×).
- **Смещение прогноза запасом не лечится** — цена лечения растёт как L, а не как √L.

## 6.9 Индекс «симптом → теория» (дополнение)
- «карта кричит, а процесс в порядке» → ARL₀ + множественность проверок + воронка Деминга
- «карта молчит, а клиент жалуется» → контрольные пределы ≠ границы допуска; Cpk/Ppk
- «Cpk хороший, а брак идёт» → Cpk против Ppk (σ_within против σ_overall); стабильность
- «запасов много, а дефицит есть» → CSL против fill rate; σ_DDLT со случайным сроком
- «сервис 95%, а претензии по отгрузкам» → «95%» двузначен: CSL или fill rate
- «поставщик срывает сроки» → σ_L входит через СРЕДНИЙ спрос, не через его разброс
- «торгуемся за точный размер заказа» → плоскость кривой EOQ: ошибка вдвое стоит 25%
- «расширили горлышко — ничего не изменилось» → migrationFactor; инерция верёвки; рынок как ограничение
- «расшивали не то место» → теневые цены: ранг задают цены, а не размер ограничения
- «купили мощность, а прохода не прибавилось» → диапазон правой части (RHS ranging)
- «прибыльный продукт съедает завод» → T/CU против маржи; продуктовый микс
- «сняли одно узкое место — вылезло другое» → пять шагов, шаг 5 (Repeat) и инерция
- «на бумаге дешевле, а платим больше» → EAC против голого PV при разных сроках
- «проект окупается быстро, но бедный» → payback слеп к потокам после окупаемости
- «два инвестпроекта, критерии спорят» → IRR против NPV: масштаб, приростной поток
- «загрузка низкая, а себестоимость высокая» → TDABC: ставка на практическую мощность,
  простой отдельной строкой
- «прибыль есть, а денег нет» → денежный цикл CCC и замороженный в потоке капитал
- «прогноз улучшили, а запас не упал» → горизонт прогноза = лид-тайм; смещение vs шум
- «буфер поставили, а стало хуже» → буфер превращает потери в ожидание; решают цены

---

# Раздел 7. МЕХАНИКИ ДВИЖКА БЕЗ КОРПУСА (Ф52): приоритеты, повторы/DLQ, барьер, Маркова, конечный буфер

> ЗАЧЕМ ЭТОТ РАЗДЕЛ. Замер Ф52 (`grep` по `packages/tasks/src/reference/*.ts`):
> по классам заявок и приоритетам — **0 карточек**, по DLQ/повторам — **0**,
> по fork-join — **0**, по цепям Маркова — **0**, по конечной ёмкости (M/M/1/K) —
> два термина (`t-buffer`, `t-blocking`) и **0 формул**. При этом физика всего
> перечисленного в движке РЕАЛИЗОВАНА (якоря — ниже у каждой темы). Игрок решал
> задачи, для которых справочник молчал; `HINT_GAPS` честно печатал «раздела в
> corpus.md нет». Раздел закрывает именно это.
>
> ГРАНИЦА ДОВЕРИЯ ЭТОГО РАЗДЕЛА — читать до использования.
> Формулы здесь подтверждены **вызовом функций `packages/analytic`** (внутренний
> маршрут `ops-analytic`), а НЕ чтением первоисточников. Первоисточники названы
> там, где известна библиографическая запись, и помечены статусом:
> - `aws-sqs-dlq` — **прочитан первой рукой** (страница открыта 2026-08-10, цитаты дословные);
> - `cobham-1954`, `nelson-tantawi-1988`, `kleinrock-vol2` — **НЕ читались** (платный
>   доступ). Библиографическая запись сверена по каталогу; сама формула — по движку.
> - `brooker-backoff-2015` — страница открыта, но **формулы на ней картинками**:
>   сверены автор и дата, псевдокод НЕ сверен.
>
> Ничего в этом разделе не взято «по памяти LLM» без одного из маршрутов выше.

## 7.1 Классы заявок и приоритеты [движок: `packages/core/src/sim.ts:29` `ClassCfg`, `:269` `preemption`, `:2103` `shiftByPriority`, `:2196` `preemptLower`; `packages/analytic/src/priority.ts`]

### 7.1.1 Формула Кобхэма — невытесняющий приоритет в M/G/1

**Wq_k = R / ((1 − σ_{k−1}) · (1 − σ_k))**, где **R = Σ_i λ_i · E[S_i²] / 2** —
средняя остаточная работа (residual work), σ_k = Σ_{i≤k} ρ_i — суммарная загрузка
классов не ниже k-го по приоритету, σ_0 = 0.

- Переменные: k — индекс класса (единица — высший приоритет); λ_i — интенсивность класса i;
  E[S_i²] — второй момент времени обслуживания класса i; ρ_i = λ_i·E[S_i] — загрузка класса i.
- Условия: один сервер, пуассоновский вход по каждому классу, дисциплина
  НЕВЫТЕСНЯЮЩАЯ (заявка в обслуживании дорабатывается), FIFO внутри класса, σ_n < 1.
- При нарушении: если σ_k стремится к единице, знаменатель обнуляется и Wq класса уходит
  в бесконечность — низший класс ГОЛОДАЕТ задолго до того, как перегружена система в целом.
- Источник: Cobham A., «Priority Assignment in Waiting Line Problems», Journal of the
  Operations Research Society of America 2(1):70–76 (1954); поправка автора — 1955.
  Статья платная и НЕ читалась; форма формулы сверена вызовом `cobhamWq()`.
- Движок: `packages/analytic/src/priority.ts:183` `cobhamWq`, `:159` `residualWork`.

### 7.1.2 Закон сохранения: приоритет не создаёт мощность [движок: `priority.ts:301` `conservationCheck`]

**Σ_k ρ_k · Wq_k = ρ · R / (1 − ρ)** — взвешенная сумма ожиданий по классам НЕ
зависит от дисциплины. Любая перестановка очереди перекладывает ожидание между
классами, а сумма остаётся прежней.

- Условия: work-conserving И **НЕВЫТЕСНЯЮЩАЯ** дисциплина. Это уточнение —
  находка ревью Ф50-Б6, записанная в `packages/analytic/src/priority.ts`: при
  вытеснении у прерванной заявки остаточная работа меньше полной S_k, разложение
  E[V_k] = ρ_k·Wq_k + λ_k·E[S_k²]/2 ломается, и тождество перестаёт выполняться.
  ⚠ Уцелевает оно ровно тогда, когда обслуживание БЕЗ ПАМЯТИ (экспоненциальное у
  каждого класса) — равенство средних тут ни при чём: при детерминированном
  обслуживании с одинаковыми средними тождество ломается, при экспоненциальном с
  разными средними держится в пределах шума.
- При нарушении: ускорение важного класса ВСЕГДА оплачено замедлением остальных;
  «поднимем приоритет и всем станет лучше» физически невозможно на одном сервере.
- Атрибуция: закон сохранения Клейнрока (Kleinrock, Queueing Systems, Vol. 2:
  Computer Applications, Wiley, 1976). Книга НЕ читалась; тождество подтверждено
  независимым пересчётом в движке (`conservationCheck`).

### 7.1.3 Вытеснение с продолжением (preemptive-resume) [движок: `priority.ts:224` `preemptiveResumeWq`, `sim.ts:2196`]

Дисциплина, при которой приход более приоритетной заявки прерывает обслуживание
менее приоритетной, а та потом ДОРАБАТЫВАЕТ остаток (остаток не пересэмплируется —
`sim.ts:939`, `:2333`). Отличается от невытесняющей тем, что высший класс не ждёт
дообслуживания текущей заявки вовсе.

## 7.2 Повторы, экспоненциальная выдержка и мёртвая очередь [движок: `sim.ts:112` `RetryPolicy`, `:278` `DlqCfg`, `:2938` `backoffDelay`, `:2950` `sendToDlq`; `packages/analytic/src/retry.ts`]

### 7.2.1 Среднее число попыток и доля в DLQ

Модель: попытка неуспешна с вероятностью p независимо от предыдущих, попыток не
более m; после исчерпания сущность уходит в DLQ.

- **E[N] = (1 − p^m) / (1 − p)** — среднее число попыток на сущность.
- **P(DLQ) = p^m** — доля сущностей, исчерпавших попытки.
- **ρ_эфф = λ · E[N] / (c · μ)** — фактическая загрузка. Наивный расчёт по номинальной λ
  систематически ЗАНИЖАЕТ загрузку, и это ровно та причина, по которой система
  «падает на ровном месте»: повторы — это нагрузка, а не бесплатная страховка.
- Условия: независимость отказов; p не растёт от перегрузки. При коррелированных
  отказах (отказал общий узел) реальный E[N] выше, а формула — нижняя граница.
- Движок: `retry.ts:24` `expectedAttempts`, `:41` `dlqShare`, `:60` `effectiveRho`.

### 7.2.2 Мёртвая очередь (DLQ) — определение по первоисточнику

Дословно, Amazon SQS Developer Guide, «Using dead-letter queues in Amazon SQS»
(прочитано 2026-08-10):

> «Amazon SQS supports dead-letter queues (DLQs), which source queues can target for
> messages that are not processed successfully.»

> «The `maxReceiveCount` is the number of times a consumer can receive a message from a
> source queue before it is moved to a dead-letter queue.»

> «To ensure that your system is resilient against errors, set the `maxReceiveCount` high
> enough to allow for sufficient retries.»

То есть `maxReceiveCount` внешнего мира — это ровно `maxAttempts` движка
(`RetryPolicy.maxAttempts`), а DLQ — не «мусорка», а изолятор для разбора.

### 7.2.3 Экспоненциальная выдержка и джиттер [движок: `sim.ts:101` `Backoff`, `:2938` `backoffDelay`]

Задержка перед k-й повторной попыткой растёт геометрически: **delay_k = min(cap,
base · factor^(k−1))**, а джиттер размывает её случайно, чтобы клиенты, отказавшие
одновременно, не пришли снова одновременно (эффект «стада»). Движок поддерживает
`jitter: 'none' | 'full'`; при `full` фактическая задержка равна U(0, delay_k),
поэтому её среднее вдвое меньше номинала (`retry.ts:78` `meanBackoffOfAttempt`).

- Атрибуция: Marc Brooker, «Exponential Backoff And Jitter», AWS Architecture Blog,
  04 MAR 2015. Страница открыта, автор и дата сверены; **псевдокод на странице
  дан картинками и НЕ сверен** — форма выше взята из реализации движка.

## 7.3 Fork-join: разветвление и барьер сборки [движок: `sim.ts:296` `ForkCfg`, `:319` `JoinCfg`, `:3075` `enterFork`, `:3138` `arriveAtJoin`; `packages/analytic/src/forkjoin.ts`]

### 7.3.1 Границы времени сборки — верны ВСЕГДА

**max_i W_i ≤ W_join ≤ Σ_i W_i**

Барьер не может отпустить заявку раньше самой медленной ветви и не может быть
медленнее последовательного выполнения всех ветвей. Границы не требуют никаких
предположений о распределениях — только неотрицательности времён.

ГЛАВНОЕ ОГРАНИЧЕНИЕ, записанное в `forkjoin.ts`: **замкнутого решения для
fork-join сети очередей при k больше двух НЕ СУЩЕСТВУЕТ.** Поэтому по барьеру справочник
даёт границы и вырожденные режимы, а не «точную формулу».

- Движок: `forkjoin.ts:81` `forkJoinBounds`.
- Атрибуция точного решения для k = 2 однородных M/M/1: Flatto–Hahn, выписано в
  Nelson R. & Tantawi A. N., «Approximate Analysis of Fork/Join Synchronization in
  Parallel Queues», IEEE Transactions on Computers 37(6):739–743 (1988).
  Статья платная и НЕ читалась; библиографическая запись сверена по каталогу OSTI.

### 7.3.2 Барьер ждёт самую медленную ветвь: E[max] = H_k/μ

Для k НЕЗАВИСИМЫХ экспоненциальных ветвей с одним средним τ = 1/μ и БЕЗ очередей:
**E[max] = τ · H_k**, где **H_k = Σ_{j=1..k} 1/j** — гармоническое число.

- Вывод: максимум независимых Exp — сумма k независимых Exp с интенсивностями
  kμ, (k−1)μ, …, μ (свойство порядковых статистик), откуда E = (1/μ)·(1/k + … + 1).
- Смысл для практики: H_k растёт как ln k. Удвоение числа параллельных ветвей
  добавляет к времени сборки не «ещё столько же», а примерно τ·ln 2 — но добавляет
  ВСЕГДА. Параллелизм не бесплатен: барьер платит за хвост распределения.
- Это НЕ время отклика fork-join сети под нагрузкой: там сверху добавляется ожидание
  в очередях ветвей, и формула становится нижней границей.
- Движок: `forkjoin.ts:30` `harmonicNumber`, `:63` `expectedMaxExponential`.

### 7.3.3 Частичный барьер и осиротевшая ветвь [движок: `sim.ts:319` `JoinCfg.require`, `:3046` `abortBranch`]

Барьер «m из k» отпускает заявку, как только собрано m ветвей из k; остальные
становятся ОСИРОТЕВШИМИ — их работа уже потрачена, а результат не нужен.
Метрики движка: `JoinMetrics.orphanBranches`, `JoinMetrics.lateBranches`
(`sim.ts:745`). Частичный барьер обменивает время сборки на выброшенную работу.

## 7.4 Цепи Маркова: стационарное распределение [движок: `packages/analytic/src/markov.ts:33` `stationaryDistribution`]

**πP = π, Σ_i π_i = 1**

- Переменные: P — строчно-стохастическая матрица переходов (P_ij — вероятность
  перехода i→j, Σ_j P_ij = 1); π — вектор-строка стационарных вероятностей состояний.
- Условия: конечная НЕПРИВОДИМАЯ цепь — тогда π существует, единственно и не зависит
  от начального состояния. Апериодичность нужна ДОПОЛНИТЕЛЬНО и только для сходимости
  степеней матрицы к π, а не для существования и единственности самого π.
- При нарушении: у приводимой цепи распределений несколько, когда замкнутых классов ДВА
  и более — по одному на класс; при единственном замкнутом классе решение единственно,
  даже если есть транзиентные состояния. У периодической цепи уравнение πP = π даёт
  верные доли времени — не существует лишь предел степеней матрицы, потому что он
  колеблется. Численный гард движка ловит только нестохастическую
  матрицу (строка с суммой не единица или P_ij вне отрезка от нуля до единицы) — на
  приводимость он НЕ проверяет, и это названная граница, а не забытая.
- Частный случай процесса рождения-гибели: `markov.ts:72` `birthDeathMM1` даёт
  **π_n = (1 − ρ) · ρ^n** — то же, что M/M/1.

## 7.5 Конечная ёмкость и блокировка [движок: `sim.ts:233` `StationCfg.inputCap`, `:2859` `canAcceptNode`, `:2870` `tryRelease`; `packages/analytic/src/queues.ts:124` `mm1k`]

### 7.5.1 M/M/1/K — система с потерями

**π_n = (1 − ρ) · ρ^n / (1 − ρ^(K+1))** для n от нуля до K, при ρ не равном единице;
**TH = λ · (1 − π_K)** — фактический выход; **π_K** — доля отказов на входе.

- Переменные: K — максимальное число заявок в системе (буфер плюс обслуживаемая);
  ρ = λ/μ; π_K — вероятность полной системы.
- Условия: пуассоновский вход, экспоненциальное обслуживание, один сервер.
  В отличие от M/M/1, задача РЕШАЕМА и при **ρ не меньше единицы**: система не
  «взрывается», а теряет заявки. Ровно поэтому карточку `f-mm1` к таким задачам
  подключать нельзя — она толкает к ложному выводу «нерешаемо».
- При нарушении: при ρ = 1 формула вырождается, предел даёт π_n = 1/(K+1).
- Смысл: конечный буфер ПРЕВРАЩАЕТ неограниченный рост очереди в потери. Это обмен,
  а не лечение: пропускная способность выше не становится.
- Движок: `queues.ts:124` `mm1k`, `:75` `erlangB` (чистая система с потерями M/M/c/c).

### 7.5.2 Блокировка выхода (blocking) [движок: `sim.ts:1101` `blocked`, `:472` `StationMetrics.blocked`]

Когда следующая станция полна, сервер УЖЕ закончивший работу не может её отдать и
остаётся занят. Это отличается от голодания (`t-starvation`, простой из-за отсутствия
работы) тем, что мощность теряется у станции, у которой работа есть. В движке доля
такого времени — `blockedShare` (`sim.ts:524`).

## 7.6 Каверзы раздела 7 (переносить как trap / onViolation)

- **Приоритет не создаёт мощность.** Сумма Σ ρ_k·Wq_k фиксирована; выигрыш класса —
  чей-то проигрыш. И только при НЕВЫТЕСНЯЮЩЕЙ дисциплине это ещё и точное тождество.
- **Низший класс голодает раньше, чем перегружена система.** Знаменатель Кобхэма
  обнуляется по σ_k, а не по ρ системы.
- **Повторы — это нагрузка.** λ_эфф = λ·E[N]; расчёт мощности по номинальной λ занижает
  загрузку и объясняет отказы «на ровном месте».
- **DLQ — не мусорка.** Это изолятор для разбора; по SQS-руководству `maxReceiveCount`
  надо ставить достаточно высоким, иначе в DLQ уедет то, что починилось бы повтором.
- **Барьер платит за хвост.** Ждёт самую медленную ветвь: E[max] = τ·H_k, а не τ.
- **Частичный барьер «m из k» покупает время выброшенной работой** (осиротевшие ветви).
- **Конечный буфер меняет очередь на потери, а не на пропускную способность.**
- **M/M/1/K решаема при ρ не меньше единицы** — вывод «нерешаемо» здесь неверен.

## 7.7 Чего в разделе 7 НЕТ (и почему)

- **Rate limit / token bucket / дроссель.** Замер Ф52: в справочнике ноль записей — и
  роадмап здесь прав. Но физики в движке тоже НЕТ (`grep tokenBucket|rateLimit|throttl`
  по `packages/**` и `apps/web/src/**` — ноль совпадений); ближайшее — верёвка CONWIP
  (`sim.ts:354` `TriggerThen.hold`), которая держит по ПОРОГУ очереди, а не по скорости.
  Карточка без физики стала бы справкой к несуществующей задаче — тема заведена в Ф54.
- **Партии и переналадка.** В справочнике покрыто (`t-batching`, `t-setup-time-changeover`,
  `f-eoq`, `f-batch-ucurve`, `f-eoq-sensitivity`) — дыры нет. Дыра ОБРАТНАЯ: физики
  ПЕРЕНАЛАДКИ в движке нет между видами работ (`grep setupTime|changeover` — ноль), это Ф55;
  переналадка за ВОЗВРАТ прерванной заявки (П2.4 `preemptionSetup`) — другая механика, §11.3. Поправка
  06.11: партия-РЕЙС на дороге в движке ЕСТЬ с Фазы 8 (`TransitCfg.batch`, `BatchCfg`) —
  см. §8.8; раньше здесь стояло «физики партий нет», и замок искал не то имя.
- **Отказы оборудования (MTBF/MTTR).** До П2 формула была (`analytic/sre.ts`), а физики в движке
  не было. С П2.6 физика ЕСТЬ (`assets.ts` `AssetCfg.failure`, `maintenance`) — карточки в §11.5.
- **Точная формула fork-join при k больше двух.** Её не существует; см. §7.3.1.

---

# Раздел 8. УЗЕЛ-ЗАДЕРЖКА (ТРАНЗИТ): дорога, у которой нет очереди (без рейса и без вместимости места — §8.8)

> ЗАЧЕМ ЭТОТ РАЗДЕЛ. Замер 2026-08-11 (`grep -i "transit|M/G/∞|в пути|узел-задержк"`
> по `packages/tasks/src/reference/*.ts`): по узлу-задержке — **0 терминов,
> 0 метрик, 0 формул, 0 принципов, 0 симптомов**. Все совпадения грепа оказались
> чужими: «стоимость задержки» (cost of delay) и «матрица переходов» (transition
> matrix). При этом в Ф53 физика узла-задержки в движке ПОЯВИЛАСЬ: `TransitCfg`
> с `kind: 'transit'` и метрики `TransitMetrics` в `packages/core/src/sim.ts`,
> замер `mgInfinity` в `packages/analytic/src/queues.ts`, блокирующие замки в
> `packages/core/src/transit.test.ts`. Конструктор умеет дорогу — справочник о ней
> молчал.
>
> ГРАНИЦА ДОВЕРИЯ ЭТОГО РАЗДЕЛА. Формулы подтверждены ДВУМЯ независимыми
> маршрутами: вызовом `mgInfinity()` (внутренний маршрут `ops-analytic`) и
> кросс-проверкой симуляцией в `transit.test.ts` — первый момент (среднее число в
> пути) и второй (дисперсия) сверяются отдельно, и подогнать оба одной ошибкой
> нельзя. Первоисточник `takacs-1962` **НЕ читался** (бумага); сверена только
> библиографическая запись. Ничего в разделе не взято «по памяти LLM».

## 8.1 Узел-задержка и модель M/G/∞ [движок: `sim.ts` `TransitCfg`, `TransitMetrics`; `analytic/queues.ts` `mgInfinity`]

**Узел-задержка** — узел, где заявка проводит время, но приборов ровно столько,
сколько нужно: вошедшая заявка начинает «обслуживаться» немедленно. Очереди в нём
не существует. Каноническая модель — **M/G/∞**: пуассоновский вход, произвольное
распределение времени, бесконечное число приборов.

**L = λ·E[S]**, **N ~ Пуассон(λ·E[S])**, **Var[N] = E[N] = λ·E[S]**, **W = E[S]**, **Wq ≡ 0**.

> Ожидание записано знаком ТОЖДЕСТВА, а не равенства, намеренно: у станции
> «Wq = число» есть результат расчёта для конкретных λ, μ, cv; здесь ноль не
> вычисляется ни из чего и держится при любых параметрах. Так это и типизировано
> в движке — `Wq: 0` литеральным типом в `MGInfinityResult`.
>
> ⚠ Условие (06.11): всё сказанное о M/G/∞ — для дороги **без партии-рейса и без вместимости места**.
> С Фазы 8 у узла-дороги в движке есть оба поля (`batch`, `capacity`), и тогда ожидание
> появляется: заявка ждёт рейса, а полное место отказывает входу и блокирует станцию перед
> собой. См. §8.8.

- Переменные: λ — интенсивность входа; E[S] — среднее время в пути; L — среднее
  число заявок, одновременно находящихся в пути; N — случайное число в пути;
  W — время в системе узла; Wq — ожидание в очереди.
- Первое равенство — это закон Литтла, применённый к узлу с бесконечным числом
  приборов: ждать нечего, поэтому время в системе равно самому времени в пути.
- Второе — теорема о том, что при пуассоновском входе число занятых приборов в
  M/G/∞ распределено ПУАССОНОВСКИ; отсюда дисперсия равна среднему. Источник:
  Takács L., *Introduction to the Theory of Queues* (Oxford University Press, 1962).
- Условия: пуассоновский вход; приборов столько, сколько нужно; стационарный режим.

### 8.1.1 Нечувствительность: ответ зависит ТОЛЬКО от среднего

Главное свойство M/G/∞: результат **не зависит от формы распределения времени** —
только от его среднего. Дорога, где половина машин едет час, а половина три, и
дорога, где все едут ровно два часа, дают ОДНО И ТО ЖЕ среднее число в пути.
Это свойство называется нечувствительностью (insensitivity).

Замок движка проверяет его прямым сравнением: детерминированное время и
лог-нормальное с cv=2 при одном среднем дают одинаковое `inTransitMean`
(`transit.test.ts`, «ФОРМА времени на среднее число в пути НЕ влияет»).

## 8.2 Чем узел-задержка ОТЛИЧАЕТСЯ от станции

Различие не косметическое — у двух узлов разные наблюдаемые величины. Таблица — для
дороги без рейса и без вместимости места; с ними см. §8.8.

| | Станция (M/M/1, M/M/c) | Узел-задержка (M/G/∞) |
|---|---|---|
| приборы | конечное число `c` | столько, сколько нужно |
| очередь | есть, Lq растёт при ρ→1 | НЕТ вовсе |
| загрузка ρ | ρ = λ/(c·μ), ключевая величина | НЕ ОПРЕДЕЛЕНА |
| разброс времени | входит в Wq первым множителем (Кингман) | на ответ не влияет |
| узкое место | может им стать | не может: мощности нет предела (место с вместимостью — может, §8.8) |
| что показывать | Lq, Wq, ρ | число в пути, время в пути |

**Загрузка у узла-задержки не определена.** Делить занятость на число приборов
нельзя: приборов бесконечно много. Печатать там ρ = 0 или ρ = 1 одинаково неверно —
величины просто нет, и экран обязан это сказать, а не показывать пустую колонку.

## 8.3 Почему разброс времени в пути НЕ увеличивает ожидание

У станции разброс времени обслуживания увеличивает ожидание: в формуле Кингмана
множитель (Ca² + Cs²)/2 стоит первым, и рост cv² поднимает Wq пропорционально.
Причина — в конкуренции за ОДИН прибор: пока длинная заявка обслуживается,
пришедшие за ней стоят.

У узла-задержки этой конкуренции нет: длинная заявка не мешает короткой, потому
что прибор для короткой найдётся всегда. Разброс перестаёт быть источником
ожидания, потому что **ожидания не существует вовсе** — Wq тождественно ноль при
любом распределении времени. Разброс остаётся виден в РАЗБРОСЕ числа в пути
(Var[N] = λ·E[S]) и в разбросе времени прохода, но в очередь не превращается.

Отсюда практический вывод, ради которого раздел и написан: **дорога без рейса и без
вместимости места не создаёт очереди**. Добавление участка-задержки сдвигает время прохода ровно на время в
пути и НЕ трогает загрузку станций. Моделировать перевозку станцией — значит
приписать ей очередь и узкое место, которых в реальности нет, и получить неверное
время цикла по причине, которой не существует.

## 8.4 Что за транзитом — уже НЕ дорога

Если следующий узел имеет конечный буфер, доехавшая заявка может стоять на входе
в него. Это ожидание на разгрузке, а не время в пути, и мешать их нельзя: иначе
конечный буфер за транзитом молча приписывал бы дороге очередь, которой в ней нет.
Движок ведёт это ОТДЕЛЬНОЙ величиной (`TransitMetrics.blockedMean`).

## 8.5 Каверзы раздела 8 (переносить как trap / onViolation)

- **Загрузка узла-задержки не определена** — не ноль и не единица.
- **Разброс времени в пути не создаёт ожидания**, потому что ожидания нет вовсе;
  ровно противоположно станции, где cv² входит в Wq первым множителем.
- **Дорога не может стать узким местом**: у неё нет предела мощности — если у места
  нет вместимости. Место с вместимостью (`capacity`) при заполнении отказывает входу
  и блокирует станцию перед собой (§8.8).
- **Число в пути — не очередь.** Это WIP на участке, и растёт он линейно по λ,
  а не взрывообразно при ρ→1 — пока у места нет вместимости (с ней рост упирается в
  потолок, а лишнее уходит в отказы и блокировку станции перед местом, §8.8).
- **M/G/∞ применима только при бесконечных приборах.** Конечный парк машин — это
  уже M/G/c: появляется очередь, и нечувствительность пропадает.
- **Хвост распределения времени в пути виден в разбросе числа в пути**, а не в
  ожидании; лечить его буфером бессмысленно.

## 8.6 Индекс «симптом → теория» (дополнение)

- «добавили перевозку — ищем узкое место на дороге» → у дороги нет предела
  мощности и нет очереди; смотри загрузку СТАНЦИЙ (без рейса и вместимости места; с рейсом —
  время выросло на ожидание отправления, §8.8)
- «время в пути скачет — значит, копится очередь» → у M/G/∞ Wq тождественно ноль;
  разброс виден в числе в пути, а не в ожидании

## 8.7 Чего в разделе 8 НЕТ (и почему)

- **Конечный парк транспортных средств (M/G/c на дороге).** Физики в движке нет:
  у `TransitCfg` нет поля «число приборов» — приборов всегда столько, сколько
  нужно. Карточка стала бы справкой к несуществующей задаче.
- **Разрезы по классу заявки и исполнителю на транзите.** Названы границей прямо
  в движке: людей у дороги нет, класс физику ожидания не меняет — делить нечего.

## 8.8 Рейс и место: когда у дороги появляется ожидание [движок: `sim.ts` `TransitCfg.batch`, `BatchCfg`, `TransitCfg.capacity`; метрики `batches`, `meanBatch`, `heldMean`, `refusedIn`]

> ЗАЧЕМ (06.11). Аудит полноты справочника: §8.1 и карточки дороги утверждали «ожидание
> ≡ 0 при любых параметрах», а движок с Фазы 8 умеет рейс и вместимость места. Справочник
> учил неверному ровно в тех задачах, где пользователь моделирует вывоз партиями.

**Рейс (партия на дороге).** Заявки копятся у дороги, пока не наберётся `size`, не пройдёт
`timeout` от первой в партии или не наступит отправление по расписанию (`period`,
`offset`); партия уходит целиком, дальше у каждой обычное время в пути. Ожидание рейса —
настоящее ожидание. В движке `heldMean` — среднее ЧИСЛО ждущих рейса (по времени), а не время.

**Ожидание рейса при выпуске по размеру:** при пуассоновском входе λ и выпуске по N
заявка с номером k в партии ждёт ещё N−k прибытий; в среднем по партии
**W_рейса = (N − 1) / (2λ)**, а среднее число ждущих по Литтлу **L_ждут = (N − 1) / 2** — от λ НЕ
зависит. Обе величины проверены движком независимо (тест ядра `batch.test.ts`: время — из
времени прохода минус время в пути, число — `heldMean`), а не взяты на слово.

**Место с вместимостью.** `capacity` — сколько единиц помещается одновременно (в пути,
в ожидании рейса и в ожидании разгрузки). Полное место не принимает: станция перед ним
блокируется, источник получает отказ (`refusedIn`). Такая дорога МОЖЕТ стать узким местом.

- Каверза: «поставили рейс — время в пути не изменилось, значит рейс бесплатный» →
  ожидание рейса растёт линейно по N и обратно по λ; при малом потоке оно доминирует.
- Каверза: «у дороги нет очереди» — верно только без партии-рейса и без вместимости места.

# Раздел 9. МЕХАНИЗМЫ ИНСТРУМЕНТА (У1–У12, П1–П3)

> ЗАЧЕМ ЭТОТ РАЗДЕЛ (С2, 06.11). Аудит полноты справочника прогрепал 496 записей: по механизмам,
> которые инструмент уже умеет (причина ожидания, смены, вероятность «на месте», раздача работы,
> многозадачность, терпение, p95, калибровка и проверка на прошлом), — **0 записей**. Экран «Схема»
> показывает «нет в смене», а справочник не объяснял, что это и что с этим делать.
>
> ГРАНИЦА ДОВЕРИЯ. Источники раздела — ВНУТРЕННИЕ: `ops-engine` (движок `packages/core/src/sim.ts`,
> сверка — сцена симуляции) и `ops-analytic` (`packages/analytic/src/*`, сверка — вызов функции).
> Каждое число раздела снято прогоном теста `packages/solver/src/reference-c2.test.ts`, а не взято из
> памяти. Литература НЕ сверялась (веб-сверка 06.11 недоступна): имена «Erlang A», «PSA», «processor
> sharing» — названия моделей, а не атрибуция; в коде `nonstationary.ts` метод PSA отнесён к Green,
> Kolesar & Whitt (POM 2007) — эта ссылка карточкой не атрибутирована, потому что не открывалась.

## 9.1 Причина ожидания [движок: `sim.ts` `WaitCause`, `waitState`; экран `mechanisms-ui.tsx` `CAUSE`, `layers/lens.ts` `WAIT_CAUSE_LABEL`] — карточка `t-wait-cause`

Площадь очереди шага (число ждущих × время) делится по причине в каждый момент:

- **нет в смене** — ни одного человека с навыком этого шага сейчас нет в смене (у станции со своими
  приборами — приборов по расписанию ноль);
- **все заняты** — в смене кто-то есть, но свободных рук нет;
- **заблокировано** — только у станции со СВОИМИ приборами: готовое некуда отдать, и вместе с
  занятыми это все приборы; у шага общего пула людей этой причины нет;
- **прочее** — руки свободны, а заявка ждёт (редко: миг раздачи).

Доли в сумме дают 1, если очередь была; не было — все нули («ждали ноль», а не NaN). При раздаче
«ждать своего» причина считается по КАЖДОЙ заявке — по её хозяину: хозяин вне смены = «нет в смене»,
занят = «все заняты» — даже если кто-то другой свободен. Поэтому закрепление видно не как «прочее», а как
«все заняты» / «нет в смене» при низкой средней загрузке людей (ревью С2: «ждать своего» 50/50 — «все заняты» = 1, «прочее» = 0).

### 9.1.1 Скорость не лечит дыру в смене — карточка `p-speed-does-not-cure-staffing-gap`

Если главная причина ожидания — «нет в смене», заявки ждут не руки, а ЧАСЫ: они пришли, когда
никого нет, и ждут начала смены. Ускорение работы этого ожидания не трогает — **скорость не лечит
дыру в смене**; лечат часы (окна смен, дежурство, перенос приёма), а не скорость.

Замер (сцена теста: один человек, смена 8 ч из 24, приход раз в 3 ч, работа 0,5 ч): 82% площади
очереди — «нет в смене»; работник вдвое быстрее — p95 времени прохода 15,83 → 15,13 ч (−4%);
смена вдвое длиннее при прежней скорости — 15,83 → 7,64 ч (−52%). На кейсе проката v1 (план,
итог У4): у старшего 96% ожидания — «нет в смене», «вдвое быстрее» дало p95 10,18 → 10,06.

## 9.2 Расписание смен [движок: `sim.ts` `StaffingSchedule` (`steps[].until`, `steps[].servers`, `period`); `staffing.ts` `validateStaffing`] — карточка `t-staffing-schedule`

Кусочно-постоянное число людей c(t): ступень действует ДО момента `until`, с `period` расписание
повторяется (сутки, неделя), без него последняя ступень — до конца прогона, а после неё людей нет
никогда. У станции — число приборов; у человека из пула `servers` читается как «в смене» (0 или 1).
Начатая работа при конце смены ДОРАБАТЫВАЕТСЯ (иначе труд «исчезал бы в 18:00»), поэтому занятых
может временно быть больше, чем c(t).

## 9.3 Поточечно-стационарное приближение (PSA) и ловушка усреднения [аналитика: `analytic/staffing-psa.ts` `psaSchedule`, `averagingTrap`; `analytic/nonstationary.ts` `psaWindow`; экран: `logic/peak-load.ts`] — карточки `f-psa`, `p-average-capacity-hides-the-gap`

**Lq_PSA = Σ Lq_M/M/c(λ, μ, c_i) · d_i / T** — на каждой ступени стационарная очередь так, будто
эта мощность держится вечно, и среднее с весом ДЛИТЕЛЬНОСТИ ступени d_i (короткая ночь не весит
столько, сколько рабочий день); T — период.

Условия применимости — их движок проверяет и при нарушении число НЕ выдаёт: **у расписания есть
период; каждая ступень длиннее 10 средних обслуживаний (d_i·μ ≥ 10); ни на одной ступени нет
перегрузки (ρ_i = λ/(c_i·μ) < 1)**. PSA не знает переноса очереди между ступенями: на перегруженной
ступени она даёт бесконечность, хотя в жизни ночную очередь разбирают утром, — тогда верь замеру
симуляции. Для волны спроса λ(t) замер Ф25 показал, что общего порога «длинная ступень» нет
(`PSA_BOUNDARY_MEASUREMENTS`: от 400 до 2200 средних обслуживаний на 10% ошибки, а если пик достаёт до 1 — никогда).

**Ловушка усреднения — средняя мощность прячет провал.** Сцена теста: полпериода 1 человек, полпериода 3
(в среднем 2), λ = 0,8, μ = 1. Модель «2 круглосуточно» (M/M/2) даёт Lq = 0,152, PSA — 1,609
(в 10,6 раза больше). Замер симуляции зависит от длины ступеней:

| период (ступень) | симуляция Lq | наивная M/M/2 | PSA |
|---|---|---|---|
| 2400 (по 1200 обслуживаний) | ≈ 1,6 | занижает в 10 раз | совпадает |
| 240 (по 120) | ≈ 1,28 | занижает в 8 раз | завышает на четверть |
| 24 (по 12 — сутки) | ≈ 0,54 | занижает в 3,6 раза | завышает втрое |
| 6 (по 3) | ≈ 0,25 | занижает в 1,6 раза | отказ: ступень < 10 обслуживаний |
| 2 (по 1) | ≈ 0,12 | ЗАВЫШАЕТ: замер ниже | отказ |
| 1 (по ½) | ≈ 0,08 | ЗАВЫШАЕТ почти вдвое | отказ |

Вывод для ступеней длиннее нескольких обслуживаний (смены в часы и сутки): средняя мощность прячет провал —
наивная модель оптимистичнее замера. При ступенях в одно-два обслуживания замер, наоборот, НИЖЕ наивной
модели: начатая работа дорабатывается за концом ступени, и фактическая мощность выше расписания (ревью С2
опровергло прежнее «при любой длине»). А порог «каждая ступень длиннее 10 средних обслуживаний» — условие
НЕОБХОДИМОЕ, а не достаточное: при высокой загрузке ступени очередь за 12 обслуживаний не успевает
вырасти до равновесия, и PSA (формально применимая) завышает её втрое. Число PSA — граница сверху
для длинных смен; для суточных смен при высокой загрузке верь симуляции. Наивной модели дана фора:
дробное среднее округляется вверх.

## 9.4 Перцентиль p95 времени прохода [движок: `sim.ts` `leadP95`, `leadByClass` (p50/p95 по классам); экран: `logic/p95-interval.ts` `p95Estimate`] — карточки `t-percentile`, `p-quantiles-dont-add`

p95 — время, которое НЕ превышают 95 заявок из 100. Это граница хвоста, а не мера «типичного».

**Квантили не складываются и не усредняются.** Сумма p95 шагов — не p95 времени прохода: худшие
случаи шагов редко совпадают у одной заявки. Сцена теста: два независимых шага, у каждого время
~ Exp(1); p95 шага = ln 20 ≈ 3,00, сумма p95 = 5,99, а p95 времени прохода — 4,74 (точный квантиль
суммы, Эрланг-2), движок даёт 4,70. Среднее p95 двух групп — не p95 общего потока: смесь Exp(1) и
Exp(3) поровну имеет p95 ≈ 6,9, а среднее их p95 — 5,99. Считать p95 надо по заявкам целиком, а
не из p95 частей.

Оговорка: экран усредняет p95 РЕПЛИКАЦИЙ одной и той же схемы — это оценка одного и того же
квантиля (с интервалом по репликациям и смещением короткого прогона, см. `p95-interval.ts`), а не
усреднение квантилей разных потоков.

## 9.5 Терпение и уход из очереди; Erlang A [движок: `sim.ts` `SourceCfg.patience`, метрика `abandoned`; аналитика: `analytic/erlang-a.ts` `erlangA`] — карточки `t-patience`, `f-erlang-a`

**Терпение** — сколько заявка готова ждать НАЧАЛА работы; не дождалась — ушла (`abandoned`).
Терпение — БЮДЖЕТ ожидания на всю жизнь заявки в сети: тратится в очередях всех шагов, в блокировке на
выходе и в паузе перед повтором; не тратится, пока запуск держит правило (Ф50-Б5). Пока заявку
обслуживают, она не уходит; пережжённый бюджет вскрывается на ближайшей очереди — заявка уходит, даже
если первый шаг уже прошла. Формула ниже — для одного шага.

**P(уход) = θ · Lq / λ** — Erlang A (M/M/c+M): пуассоновский вход λ, экспоненциальная работа μ, c
приборов, терпение ~ Exp(θ) (среднее терпение 1/θ). Это тождество потока, а не приближение: каждый
ждущий уходит с интенсивностью θ, поток уходов θ·Lq. Обслуженных — λ·(1 − P(уход)). Цепь
эргодична при ЛЮБОЙ загрузке, включая ρ ≥ 1: перегрузку система платит не бесконечной очередью, а
потерей заявок. Сцена теста: λ = 12, μ = 1, c = 10, θ = 0,5 — уходит 19,6%. Метрика — `m-abandonment-rate`.

- Каверза: «добавим буфер/зал ожидания» при уходах не помогает — клиент уходит по времени, а не по месту.
- Каверза: формула точна только для экспоненциального терпения; движок умеет любое распределение
  терпения — при другом его виде верь замеру.

## 9.6 Вероятность «на месте», дежурство «по звонку», связность присутствия [движок: `sim.ts` `steps[].presence`, `steps[].onCall`, `ResourceCfg.presenceBlock`; редактор: `logic/mechanisms-edit.ts`] — карточки `t-presence-probability`, `t-on-call`, `t-presence-block`, `p-connected-absence-waits-longer`

- **Вероятность «на месте»** (`presence`, доля в (0; 1]) — на каждой ступени смены разыгрывается,
  вышел ли человек (болеет, отпросился, на выезде).
- **«По звонку»** (`onCall`, только вне смены, `servers: 0`) — человек берёт работу с задержкой
  отклика; пока работа идёт подряд, новые задержки не платит; освободился — следующий вызов снова с откликом.
- **Связность присутствия** (`presenceBlock`) — одно случайное число на блок (сутки — 24 ч): отсутствие
  идёт ПОДРЯД («не вышел сегодня»), а не разыгрывается заново на каждой ступени смены (при часовых ступенях —
  «мигает» каждый час). Средняя доля «на месте» та же.

**Отсутствие подряд стоит дороже мелкого** — карточка `p-connected-absence-waits-longer`. При той же
средней доле «на месте» розыгрыш на каждой ступени (без блока; при часовых ступенях — по часу) — ОПТИМИСТИЧНАЯ
оценка ожидания (по сценам движка; общего доказательства нет): короткие провалы — и очередь
успевает рассосаться, по суткам — копится целый день. Замок движка (`availability.test.ts`): доля
«на месте» 0,5 в обоих случаях, а ожидание при блоке 24 ч — больше чем втрое. На кейсе проката v3 задержка
старшего при розыгрыше по часу не воспроизводилась.

## 9.7 Раздача работы: любой свободный / по списку / «ждать своего» [движок: `sim.ts` `StationCfg.dispatch` (`any`, `priority`, `owner`)] — карточки `t-dedicated-assignment`, `p-ownership-unpools-the-queue`

- **любой свободный** (`any`, по умолчанию) — заявку берёт любой свободный с навыком, быстрые первыми;
- **по списку** (`priority`) — сначала люди из списка по порядку («старший берёт, только если линия занята»);
- **«ждать своего»** (`owner`) — заявка при приходе получает своего человека по долям и ждёт именно
  его, даже если другие свободны («клиент закреплён за менеджером»).

**Закрепление разъединяет очередь** — обратный пулинг (`t-pooling`): одна общая очередь на двоих
превращается в две отдельные. Сцена теста (`dispatch.test.ts`, λ = 1, работа 1,2): «ждать своего»
50/50 = две M/M/1, Wq ≈ 1,8; «любой свободный» = M/M/2, Wq ≈ 0,675 — ожидание в 2,7 раза больше
при тех же людях. Закрепление покупает знание клиента ценой очереди, и цену видно числом. «По списку» —
один порядок людей на весь шаг; компромисс «свой первым, остальные — если он занят» движок не моделирует.

## 9.8 Многозадачность (processor sharing) и цена переключения [движок: `sim.ts` `ResourceCfg.concurrency`, `switchCost`; аналитика: `analytic/ps.ts` `mg1ps`, `switchBreakEven`] — карточки `t-processor-sharing`, `f-ps-sojourn`

`concurrency: k` — человек ведёт до k дел сразу и ДЕЛИТ между ними скорость. Предел k → ∞ без цены
переключения — M/G/1-PS:

**W = τ / (1 − ρ); L = ρ / (1 − ρ)** — время в системе зависит только от загрузки ρ = λτ и средней
работы τ, форма распределения работы не важна (нечувствительность). Сцена теста: при k = 64 и
разбросе работы cv = 2 движок даёт W в пределах 5% от τ/(1 − ρ).

- Многозадачность НЕ создаёт мощности: ρ ≥ 1 — очередь растёт так же, только «размазана» по всем делам.
- **Цена переключения** (`switchCost`) платится за подхват дела в ЗАНЯТЫЕ руки. `switchBreakEven` даёт
  ОЦЕНКУ СВЕРХУ загрузки (штраф вменён каждому взятию) и цену, при которой ρ доходит до 1:
  α* = 1/λ − τ; точное значение — замер.

## 9.9 Калибровка и проверка на прошлом [`apps/web/src/logic/calibration.ts` `calibrate`, `freeParams`; `logic/backtest.ts` `backtest`; CLI `pnpm ops calibrate` / `pnpm ops backtest`] — карточки `t-backtest`, `t-calibration`, `p-backtest-before-calibration`

- **Проверка на прошлом** (`backtest`) — журнал за период даёт наблюдённое, модель на том же окне —
  предсказанное; по каждому показателю (p50/p95 времени прохода, ожидание и работа по шагам, поток)
  вердикт «совпало», в конце доля совпавших: «похоже / частично / не похоже» (≥ 0,8 / ≥ 0,5 / ниже; ни одной строки в счёт — «нечего сверять»). Совпадение — |модель −
  журнал| ≤ max(допуск × |журнал|, ½ ширины ДИ модели), допуск 15%. Строка, где в журнале меньше 20
  наблюдений, показана, но в счёт не идёт. «Работа на шаге» сверяет журнал с ЗАДАННЫМ параметром модели:
  если параметр снят с того же журнала, строка совпадёт сама собой — неверную схему ловят ожидание и время прохода.
- **Калибровка** (`calibrate`) — подгонка ТОЛЬКО допущений: чисел с меткой «условно»/«интервью» и
  вилкой; замер не трогается; поиск не выходит из вилки. Нет совпадения в вилке — это ответ
  («осталось расхождение», допущение упёрлось в край), а не повод молча расширить вилку.

**Сначала проверка на прошлом, потом калибровка** — карточка `p-backtest-before-calibration`.
Калибровка подгонит пару чисел и к неверной схеме; проверка на прошлом отвечает раньше — «похожа ли
схема на этот бизнес вообще». Подгонка — только допущений внутри вилки. Совпадение на прошлом не
доказывает прогноз изменений — только что модель воспроизводит то, что уже было. Пока обе — из
командной строки (в окне «Схема» есть только цели калибровки).

## 9.9а Деньги на находках [`apps/web/src/logic/findings-money.ts`] — карточка `t-findings-money` (С4)

Цена того, что нашёл прогон, в неделю — по ценам человека (`net.costs`): ожидание = цена часа ×
среднее число ждущих Lq (Литтл), разбитое по причинам ожидания (разбивка той же суммы, не новая
находка); потери = цена потери × (отброшенные + DLQ + ушедшие не дождавшись); пропуски = цена метки ×
ушедших с меткой. Сумма — в каждой репликации, отсюда вилка (95% ДИ; при одной репликации вилки нет). Это цена находок при заданных
ценах, а не прибыль бизнеса.

## 9.9б B2B-воронка [`apps/web/src/logic/b2b-funnel.ts`, `ops funnel`] (П7)

Воронка собирается как сеть движка: этап = шаг продавцов (или дорога, если продавцы не ограничены),
ожидание клиента = дорога (продавца не занимает), конверсия = развилка с выходом «отказ», тип лида =
класс со своими конверсиями и ценой сделки, выигрыш = метка пути `won:<тип>`. Формулы рядом с прогоном:
поток выигранных λ·Σ s_c·Π p_c (точно в среднем при устойчивой системе); время цикла выигранной сделки
при неограниченных продавцах — Σ (работа + ожидание клиента); лидов в работе — по Литтлу; загрузка
продавцов этапа λ_i·w_i / n_i, общего пула Σ λ_i·w_i / N. Ожидание продавца по Эрлангу C — только когда
сеть Джексона точна (поток лидов пуассоновский, работа экспоненциальная, продавцы свои у этапа); иначе
формулы нет, ожидание даёт движок. Загрузка ≥ 1 — отказ `E_OVERLOAD`, а не ответ.

**Ограничения.** Конверсия не зависит от времени ожидания (лид не «остывает»), повторных касаний и
терпения лида нет; тип лида не меняет время работы продавца; продавцы пула одинаковы и делят все этапы.

## 9.9в Люди в динамике [`apps/web/src/logic/staff-dynamics.ts`, `ops staff-dynamics`] (П7)

Должность — чередующийся процесс восстановления: человек работает X ~ Exp(μ), уходит, должность пустует
срок найма D (любое распределение со средним D), приходит новичок с производительностью r(τ) от r0 до 1 за
T (линейно или ступенькой). Точно (теорема восстановления с вознаграждением, от формы D не зависит): доля
вакантных μD/(1+μD), наймов N·μ/(1+μD), выработка за стаж ∫r(τ)e^{−μτ}dτ (линейно:
r0/μ + (1−r0)(1−e^{−μT})/(μ²T)), эффективная численность N·μ·∫r e^{−μτ}/(1+μD)·(1−a)(1+o), где a — доля
отпусков и больничных, o — переработки. Разложение «штат − вакансии − разгон − отсутствие + переработки»
сходится в эффективную. Траектория во времени — Монте-Карло по должностям (свой сид), ступени
`staffing` для шага — округлённая эффективная численность (round или floor).

**Ограничения.** Уход не зависит от стажа и нагрузки (Exp(μ)); отсутствие и переработки — средние
множители, а не розыгрыш «кто не вышел» (тот — `presence` у человека пула); в старте все на местах и
разогнаны; ступени не переносятся в пакет модели автоматически.

## 9.10 Индекс «симптом → теория» (дополнение)

- «люди недогружены, а клиенты ждут» → причина ожидания «нет в смене» / «ждать своего»; средняя мощность прячет провал (PSA по ступеням)
- «ускорили шаг, а время не сократилось» → скорость не лечит дыру в смене
- «клиенты уходят, не дождавшись» → терпение, Erlang A
- «закрепили клиентов за менеджерами — очередь выросла» → закрепление разъединяет очередь
- «модель не похожа на жизнь» → сначала проверка на прошлом, потом калибровка; связность присутствия
- «сложили p95 шагов — вышло больше времени прохода» → квантили не складываются
- «ведут много дел сразу — всё движется медленно» → processor sharing, цена переключения
- «сервис захлёбывается в пике» → кроме Erlang C и пулинга — PSA по ступеням и ловушка усреднения

## 9.11 Каверзы раздела 9 (переносить как trap / onViolation)

- «Мало людей» и «не те часы» — разные диагнозы: смотри причину ожидания до найма и до ускорения.
- PSA на перегруженной ступени или на коротких ступенях — не число, а отказ; среднее по суткам — ловушка.
- PSA «применима» по порогу 10 обслуживаний — ещё не значит «точна»: при высокой загрузке ступени и сменах
  по суткам она завышает очередь в разы (замер §9.3).
- p95 частей не складывать и не усреднять.
- Уходы по времени ожидания не лечатся буфером (отказы из-за полного входа — лечатся).
- Вероятность «на месте» без связности (розыгрыш на каждой ступени) — оптимистичная оценка ожидания.
- `switchBreakEven` — оценка сверху, не прогноз.
- Калибровка без проверки на прошлом подгоняет числа к неверной схеме.

## 9.12 Чего в разделе 9 НЕТ (и почему)

- **«Заблокировано» у шага общего пула людей.** `waitState` для пула возвращает только «нет в смене /
  все заняты / прочее»: блокировка у пула не выделяется отдельной причиной.
- **Точной формулы для очереди при сменах.** Для M/M/c(t) в общем случае закрытого решения нет; PSA —
  приближение с проверенной областью применимости, вне неё — только симуляция.
- **Формулы ожидания при «ждать своего» с неравными долями и сменами.** Только частный случай
  (равные доли, без смен = независимые M/M/1); в общем — замер.
- **Формулы для связного присутствия.** Только замер движка; аналитического маршрута нет.
- **Раздачи «свой первым, остальные — если он занят».** «По списку» — один порядок людей на весь шаг.
- **Калибровки и проверки на прошлом в окне «Схема».** Пока только командная строка.
- **Простоя в деньгах отдельной строкой** (TDABC) — механизма нет (план, «Позже»).

# Раздел 10. ПРИНЦИПЫ РАБОТЫ / РЕШЕНИЕ ЗАДАЧ: ТРИЗ и родственные методы (С3, 06.11)

> ЗАЧЕМ ЭТОТ РАЗДЕЛ. Разделы 1–8 отвечают на вопрос «ЧТО происходит в потоке» (законы,
> формулы, механика движка). Им не хватает ответа на вопрос «КАК ДУМАТЬ, когда рычаги
> найдены, а решение упирается в компромисс». Пользователь инструмента строит схему
> «как есть», ищет причины ожидания и рычаги оптимизации и сравнивает варианты «как
> есть / как может быть» — это и есть постановка изобретательской задачи. Раздел даёт
> методы ПОСТАНОВКИ и ПРОВЕРКИ решений, а не новые числа: движок их не считает.
>
> ГРАНИЦА ДОВЕРИЯ ЭТОГО РАЗДЕЛА. Атрибуции (авторы, годы, названия) сверены ТОЛЬКО по
> ВТОРИЧНЫМ веб-источникам (ресёрч 06.11, URL названы у каждого пункта). Ни один
> первоисточник не открывался. Поэтому все источники раздела — `verified: 'secondary'`,
> все карточки — `verify: true`. Формулировки — ПЕРЕСКАЗ, не цитаты: дословных цитат
> в разделе нет, и в карточки их переносить нельзя. Что не удалось подтвердить даже по
> вторичным — помечено «НЕ ПОДТВЕРЖДЕНО» прямо в тексте. Группа карточек —
> `problem-solving` («Решение задач: ТРИЗ и методы»), кроме PDSA — она в группе Deming.

## 10.1 ТРИЗ: хронология [вторичные: altshuller.ru, хронология Петрова]

- **1956** — Альтшуллер Г.С., Шапиро Р.Б., «О психологии изобретательского творчества»,
  «Вопросы психологии» №6 (стр. 37–49 по altshuller.ru;
  https://www.altshuller.ru/triz/triz0.asp). Первая публикация идеи: изобретательство
  можно вести по методу, а не перебором вариантов. В статье 1956 года есть только ТЕХНИЧЕСКОЕ
  противоречие (12 упоминаний; физического и административного — ни одного, ревью С3 по полному
  тексту); физическое и административное появились в ТРИЗ позже.
- **1969** — «Алгоритм изобретения»; 2-е изд. **1973** (по хронологии Петрова, TRIZ
  Journal, 2008: https://the-trizjournal.com/timeline-of-the-development-of-triz-and-genrich-altshuller/).
  Издательство — НЕ ПОДТВЕРЖДЕНО.
- **1971** — 40 приёмов устранения технических противоречий и матрица (таблица)
  противоречий — по хронологии Петрова.
- **1979** — «Творчество как точная наука», М.: Советское радио — законы развития
  технических систем (сформулированы в 1977; https://en.wikipedia.org/wiki/Laws_of_technical_systems_evolution).
- **1985** — АРИЗ-85-В (по хронологии Петрова).
- **1986** — «Найти идею. Введение в ТРИЗ». Издательство — НЕ ПОДТВЕРЖДЕНО.

## 10.2 ТРИЗ: противоречия [карточка `p-triz-contradictions`]

Три уровня противоречия:
- **административное** — «надо что-то сделать, а как — неизвестно»; это ещё не задача;
- **техническое** — улучшение одного параметра системы известным способом недопустимо
  ухудшает другой параметр;
- **физическое** — к ОДНОМУ элементу предъявлены взаимоисключающие требования (должен
  быть и большим, и малым; и присутствовать, и отсутствовать).

Ход мысли ТРИЗ: административное → техническое (пара «улучшаемый / ухудшаемый
параметр») → физическое на одном элементе → разрешение. Для разрешения физического
противоречия в литературе приводятся принципы разделения (во времени, в пространстве,
по условию, в системе / подсистеме); как именно такой набор из четырёх у Альтшуллера —
НЕ ПОДТВЕРЖДЕНО по первоисточнику.

**В инструменте.** Компромисс «больше партия ⇒ меньше переналадок, но больше WIP и
время прохода» записать парой «улучшаемый / ухудшаемый», свести к физическому
противоречию на ОДНОМ узле («партия должна быть большой для переналадки и малой для
потока») и искать разделение: во времени — окна времени связи, смены, рейсы по расписанию.

**АРИЗ** (алгоритм решения изобретательских задач; редакция АРИЗ-85-В, 1985) — пошаговая
программа перехода от административного противоречия через модель задачи, ИКР и
физическое противоречие к решению. Отдельной карточки нет: в инструменте его роль
играет связка `p-triz-contradictions` + `p-triz-ifr` + `p-triz-resources`.

- Каверза: в ТРИЗ техническое противоречие УСТРАНЯЮТ, а не взвешивают. Поиск «золотой
  середины» (trade-off) — это ровно тот компромисс, от которого метод уводит.
- Каверза: «четыре принципа разделения» как канонический набор — НЕ ПОДТВЕРЖДЕНО.

## 10.3 ТРИЗ: ИКР и идеальность [карточка `p-triz-ifr`]

**Идеальный конечный результат (ИКР)** — «системы нет, а функция выполняется»: к нему
ведут решение, а не к улучшению существующего узла. **Идеальность** в поздних
пересказах — дробь «полезные функции / (затраты + вред)».

- Каверза: дробь идеальности — поздняя формализация (Mann и др.); у Альтшуллера
  дословно — НЕ ПОДТВЕРЖДЕНО (вторичные: https://en.wikipedia.org/wiki/TRIZ ; курс MIT ESD.33).

**В инструменте.** Для узла схемы «как есть» спросить: «что если этого узла нет, а его
функция выполнена?» — ответ становится вариантом «как может быть» (узел убран,
функция передана соседу, клиенту или данным).

## 10.4 ТРИЗ: ресурсы [карточка `p-triz-resources`]

Решение строится из того, что в системе уже есть и простаивает: простаивающая мощность
НЕ-узких мест, время ожидания в очереди (его можно занять подготовкой), данные клиента,
уже имеющиеся у него. Связь: `p-subordination-buys-inventory-not-output` — избыточная
мощность не-узких мест и есть такой ресурс.

- Каверза: термин «вещественно-полевые ресурсы» дословно — НЕ ПОДТВЕРЖДЕНО.

## 10.5 ТРИЗ: 40 приёмов и матрица противоречий [карточка `p-triz-40-principles`]

Номера и названия приёмов — по таблице курса METU
(https://ocw.metu.edu.tr/file.php/62/home/lecture/triz/40_inventive_principles.htm).
Матрица связывает пару «улучшаемый / ухудшаемый параметр» с приёмами, которые чаще
всего её разрешали. Бизнес-адаптация — Mann D., «Hands-On Systematic Innovation for
Business and Management», 2004.

- Каверза: число изученных патентов в пересказах разнится — в справочник его не пишем.

Двенадцать приёмов, переносимых на операции, и их аналог в инструменте:

| № | Приём | В операциях / в инструменте |
|---|---|---|
| 1 | Дробление | малые партии; разбиение потока по классам заявок |
| 2 | Вынесение | вынести операцию с узкого места в отдельный узел |
| 10 | Предварительное действие | подготовка заранее (SMED, `t-smed`) |
| 11 | Заранее подложенная подушка | буфер перед узким местом (`p-drum-buffer-rope`, `p-buffer-converts-loss-into-wait`) |
| 13 | Наоборот | pull вместо push; проверка в начале, а не в конце |
| 15 | Динамичность | плавающие роли, кросс-обучение |
| 16 | Частичное или избыточное действие | частичная отгрузка |
| 19 | Периодическое действие | окна, слоты, рейсы по расписанию (разделение во времени) |
| 20 | Непрерывность полезного действия | узкое место не простаивает (шаг Exploit, `p-five-focusing-steps`) |
| 24 | Посредник | диспетчер, консолидатор |
| 25 | Самообслуживание | клиент вводит данные сам; poka-yoke |
| 27 | Дешёвая недолговечность вместо дорогой долговечности | ручной процесс как MVP до автоматизации |

## 10.6 ТРИЗ: S-кривая и законы развития систем [карточка `p-triz-evolution`]

Система проходит рождение → рост → насыщение (S-кривая); общее направление развития —
рост идеальности. Законы развития технических систем сформулированы в 1977 и изложены
в «Творчество как точная наука» (1979).

- Каверза: S-кривая на вершине иерархии законов — поздняя доработка, не исходная схема.
- Каверза: число законов по разным источникам 8 или 9.

**В инструменте.** Убывающая отдача рычагов узла (каждая следующая настройка даёт меньше)
— признак плато S-кривой: менять ПРИНЦИП работы узла, а не тюнить параметры.

## 10.7 Родственные методы

### 10.7.1 «Грозовая туча» (Evaporating Cloud) — Goldratt [карточка `p-evaporating-cloud`]
Популярно изложена в «It's Not Luck», North River Press, 1994
(https://en.wikipedia.org/wiki/Evaporating_cloud); дата появления метода около 1990 —
НЕ ПОДТВЕРЖДЕНО. Схема: A — общая цель; B и C — потребности, необходимые для A; D и D′ —
противоположные действия, которыми обеспечиваются B и C. Конфликт «испаряется», когда
найдено ложное допущение на одной из стрелок, — решение без компромисса. Прямой аналог
физического противоречия ТРИЗ. В инструменте: варианты «как есть / как может быть» = D и
D′, допущения на стрелках — кандидаты в рычаги. Связь: `p-five-focusing-steps`,
`p-triz-contradictions`.

### 10.7.2 Цикл PDSA / PDCA [карточка `p-pdsa`, группа Deming]
Shewhart, 1939 («Statistical Method from the Viewpoint of Quality Control») — три шага,
замкнутые в цикл. Deming в Японии в 1950
излагал его как design / production / sales / research. Вариант PDCA кодифицировали
японские менеджеры (по Imai, 1986). Deming в 1986 вернул «цикл Шухарта», а PDSA складывался
с 1986 по 1993; PDCA он называл искажением (письмо 1990). Вторичные: Moen R., «Foundation and History of the PDSA Cycle» (2009); Moen R. & Norman C.,
«Circling Back», Quality Progress, ноябрь 2010.

- Каверза: «Деминг придумал PDCA» — неверно: исток у Шухарта, PDCA — японская
  кодификация, сам Деминг продвигал PDSA.
- Каверза: Study ≠ Check. Study — сверка результата с ПРЕДСКАЗАНИЕМ, сделанным на шаге
  Plan, а не проверка «сделано ли».

В инструменте: рычаг — гипотеза с предсказанным числом из модели (Plan); после внедрения
факт сверяется с предсказанием (Study) — это та же логика, что проверка на прошлом.

### 10.7.3 «5 почему» [карточка `p-five-whys`]
Ohno, «Toyota Production System: Beyond Large-Scale Production» (яп. 1978, англ. 1988).
- Каверза: авторство Сакити Тоёды — НЕ ПОДТВЕРЖДЕНО.
- Каверза: «пять» — условность, а не правило; линейная цепочка теряет параллельные причины.
В инструменте: от симптома вверх по схеме — узел за узлом к причине ожидания.

### 10.7.4 Диаграмма Исикавы [карточка `p-ishikawa`]
Ishikawa K., «Guide to Quality Control», JUSE, 1968 (https://en.wikipedia.org/wiki/Ishikawa_diagram).
Дата первого применения «1943, Kawasaki» — НЕ ПОДТВЕРЖДЕНО. Ветви — категории факторов;
в инструменте: поступление, обслуживание, люди, правила, данные узла. Исикава даёт
ШИРИНУ (все ветви сразу), «5 почему» — ГЛУБИНУ (одна цепочка).

### 10.7.5 Принцип Парето («vital few») [карточка `p-pareto`]
Juran, «Quality Control Handbook», McGraw-Hill, 1951 (https://en.wikipedia.org/wiki/Joseph_M._Juran);
позже Juran переименовал «trivial many» в «useful many».
- Каверза: сам Парето о дефектах не писал — перенос на качество сделал Juran.
- Каверза: 80/20 — не закон природы, а типичная форма концентрации.
В инструменте: ранжирование причин ожидания и потерь по вкладу.

### 10.7.6 Cynefin [карточка `p-cynefin`]
Snowden D. & Boone M., «A Leader's Framework for Decision Making», HBR, ноябрь 2007
(https://store.hbr.org/product/leader-s-framework-for-decision-making/R0711C). Рамка у
Snowden существовала раньше 2007; домен simple позже переименован в clear.
- Каверза: Cynefin — не матрица 2×2.
В инструменте: complicated — считай моделью; complex — безопасные пробы, а не оптимизация.

### 10.7.7 A3-отчёт [карточка `p-a3`]
Toyota; Shook J., «Managing to Learn» (LEI, 2008); Sobek D. & Smalley A., «Understanding
A3 Thinking» (2008). Дата появления в Toyota — НЕ ПОДТВЕРЖДЕНО. A3 — оболочка цикла PDCA
на одном листе. В инструменте: сценарий «как есть → как может быть» на один лист.

### 10.7.8 Петля OODA [карточка `p-ooda`]
Boyd J.: «Destruction and Creation» (1976), «Patterns of Conflict» (1986), рисунок петли —
«The Essence of Winning and Losing» (1995/1996)
(https://www.airuniversity.af.edu/Portals/10/AUPress/Books/B_0151_Boyd_Discourse_Winning_Losing.pdf).
- Каверза: OODA — не простой цикл из четырёх шагов; в центре Orient (ориентация),
  от которой идут обратные связи.
Связь: `p-requisite-variety`.

### 10.7.9 Закон Галла [карточка `p-galls-law`]
Gall J., «Systemantics», 1975 — пересказ: работающая сложная система вырастает из
работающей простой; спроектированная с нуля сложная система не работает и не
налаживается. В оригинале «законом» не назван; цитировать только по книге (здесь —
пересказ). В инструменте: осторожно с вариантом «как может быть», меняющим много узлов разом.

### 10.7.10 Премортем [карточка `p-premortem`]
Klein G., «Performing a Project Premortem», HBR 85(9), сентябрь 2007.
- Каверза: ходовое «премортем повышает точность предсказания отказов на 30%» — НЕ ПОДТВЕРЖДЕНО.
В инструменте: перед принятием рычага спросить «прошло полгода, не сработало — почему?»;
типичный ответ — ограничение мигрировало (`p-elevation-hits-migration`).

### 10.7.11 Анализ «есть / нет» Кепнера–Трего [карточка `p-kepner-tregoe`]
Kepner C. & Tregoe B., «The Rational Manager», McGraw-Hill, 1965 (сверено по PMI).
Где симптом ЕСТЬ и где он мог бы быть, но его НЕТ → чем отличаются → что изменилось →
причина. В инструменте: сравнить узлы, классы заявок или периоды с проблемой и без.

## 10.8 Индекс «симптом → теория» (дополнение)

- «компромисс, который не устраивает никого» → противоречие ТРИЗ, «грозовая туча», ИКР
- «внедрили улучшение — не знаем, сработало ли» → PDSA (сверка с предсказанием), A3
- «проблема возвращается после каждого исправления» → 5 почему, Исикава, Кепнер–Трего, Парето
- «подкручиваем узел, а отдача всё меньше» → S-кривая ТРИЗ, 40 приёмов, ресурсы
- «перестраиваем всё сразу / не понимаем, считать или пробовать» → закон Галла, премортем, Cynefin, OODA

## 10.9 Чего в разделе 10 НЕТ (и почему)

- **Чисел.** Методы раздела не считают — движок их не проверяет; маршрута подтверждения
  для чисел нет, поэтому чисел в карточках нет (кроме годов и номеров приёмов).
- **Полной таблицы 40 приёмов и матрицы.** В справочник взяты 12 приёмов с аналогом в
  инструменте; остальные без такого аналога стали бы справкой к несуществующей задаче.
- **Дословных цитат.** Первоисточники не открывались.

## 9.1 Запасы: симулятор (s,S) и (R,Q) в дискретном времени (П7) [модуль: `apps/web/src/logic/inventory-sim.ts`; эталоны `packages/analytic/src/inventory-exact.ts`; CLI `ops inventory`]

- **Что моделирует.** Один товар, период = день/неделя. Порядок в периоде: приход → списание по сроку → спрос с полки (FIFO) →
  пересмотр позиции IP = на руках + в пути − отложено → заказ. Заказ в конце t со сроком L приходит в начале t+1+L (L=0 — к
  следующему периоду). (s,S): IP ≤ s → до S. (R,Q): IP ≤ R → k·Q, минимальное k с IP + kQ > R. Нехватка ждёт или потеряна.
- **Сверено точно:** (R,Q) при постоянном спросе — пила EOQ (середина Q/2 + ss, конец ss + (Q−d)/2, заказов d/Q), потеря
  d·L − R за цикл, fill Q/(Q + d·L − R) или 1 − (d·L − R)/Q при ожидании; EOQ √(2Kd/h) — минимум стоимости симулятора;
  (s,S) Пуассон, L=0 — стационарная цепь Маркова; base-stock со случайным сроком — точная свёртка «спрос + в пути».
- **Ловушка (поймал тест).** При случайном сроке «в пути» — НЕ Пуассон(λ(E[L]+1)): заказ едет целиком, это не разреживание
  по штукам. Пуассон верен только при постоянном сроке; со случайным разброс больше и сервис ниже (на 3–7 п.п. в тесте).
- **Ограничения.** Один товар; без бюджета и общих складов; «середина периода» для хранения точна при равномерном спросе
  внутри периода; отложенное, накопленное в разгоне, штрафуется после разгона; эталон (R,Q) с потерей и дефицитом —
  только при R < Q (иначе в пути несколько заказов, закрытой формы нет); CSL в смысле «доля циклов» не считается — есть доля периодов без нехватки и fill rate. В DES-сеть не встроен (Б-101).

## 9.2 Проекты: CPM, PERT, Монте-Карло и загрузка людей (П7) [модуль: `apps/web/src/logic/project-sim.ts`; CLI `ops project`]

- **Что моделирует.** Портфель проектов, задачи с зависимостями финиш→старт и длительностями const / uniform / triangular /
  pert (бета-PERT, λ=4). Расписание раннее (ASAP). «Готово к дате с вероятностью p» — квантиль ближайшего ранга ⌈p·n⌉ МК.
  Загрузка роли — по окнам ширины bucket: доля перекрытия задачи с окном × units; перегруз — строго больше численности.
- **Сверено точно:** постоянные длительности — МК = CPM в каждом повторе (ES/EF/LS/LF/резерв); цепочка PERT — среднее
  Σ(a+4m+b)/6 и дисперсия Σ(μ−a)(b−μ)/7; две параллельные U(0,1) — P(≤t) = t²; цепочка двух U(0,1) — t²/2.
- **Ловушка.** PERT (σ по одному критическому пути: у pert ((b−a)/6)², у прочих — точная дисперсия) оптимистичен при слиянии путей: максимум
  нескольких путей сдвигает срок вправо (закон Йенсена) — в тесте с четырьмя параллельными путями P(≤ срок) по PERT выше
  МК больше чем на 20 п.п. Поэтому вывод — МК, PERT — для сверки.
- **Ограничения.** Без выравнивания ресурсов: перегруз показывается, задачи не сдвигаются (Б-100); зависимости только
  финиш→старт без лагов; между проектами зависимостей нет. Перегруз — по СРЕДНЕЙ занятости окна: короткое
  перекрытие внутри окна (меньше его доли) мгновенного перегруза не покажет — окно bucket выбирать мельче задач.
# Раздел 11. МЕХАНИКИ ПРОЦЕССА П2: темп, календарь, перезапуск и переналадка, совместные ресурсы, поломки

> ЗАЧЕМ ЭТОТ РАЗДЕЛ (П2 шаг 2.8, 22.11). Пакет П2 добавил в движок пять механик (шаги 2.2–2.6), и
> замок `engine-coverage.test.ts` покраснел ровно так, как задуман: в `sim.ts` появилось слово
> «переналадка», а тема `changeover` числилась «физики нет». Поломки ресурса жили в `core/assets.ts`,
> который замок не читал, — тема `breakdowns` оставалась «физики нет» при живой физике.
>
> ГРАНИЦА ДОВЕРИЯ. Источники раздела — ВНУТРЕННИЕ: `ops-engine` (движок, сверка — тест ядра по
> известному ответу) и `ops-analytic` (формула, сверка — вызов функции). Литература не открывалась.
> Чисел в карточках нет: каждое число раздела живёт в тесте ядра, который назван рядом.

## 11.1 Темп шага по времени суток [движок: `sim.ts` `StationCfg.servicePace`; `staffing.ts` `ServicePace`, `paceAt`] — карточки `t-service-pace`, `f-service-pace-mix`

Множитель длительности работы по ступеням времени суток («к вечеру приём дольше»). Множитель берётся
по моменту НАЧАЛА работы; за последней ступенью — обычный темп (а не ноль, как у смен). Вытесненная и
продолженная заявка второй раз не умножается; перезапущенная (`repeat`) — умножается заново, по новому
началу. Переналадка темпом не умножается.

Средняя длительность за окно — СМЕСЬ: E[S_eff] = E[S] · Σ w_i · f_i, где f_i — множитель ступени i,
w_i — доля работ, НАЧАТЫХ на ступени i. Вес — по началам работ, а не по часам: при почти пустой
системе и пуассоновском приходе это доля времени ступени; под загрузкой начала копятся там, где стоит
очередь, и вес по часам уже неверен — тогда только замер. Сверка: `apps/web/src/logic/service-pace.test.ts`
(ступени по полсуток при почти пустой системе — известная смесь), `core/service-pace.test.ts`
(темп при вытеснении).

## 11.2 Календарь, обед, доработка очереди [движок: `sim.ts` `NetworkCfg.calendar`, `StaffingSchedule.breaks`, `StationCfg.finishQueue`; `staffing.ts` `calendarClosed`, `expandBreaks`] — карточки `t-closed-calendar`, `t-shift-break`, `t-finish-queue`, `p-closed-day-drops-not-shifts`, `p-finish-queue-is-overtime`

- **Праздник / закрытый день.** В закрытое время приходов нет и людей нет ни на одном шаге и ни у кого
  из пула; начатая работа доигрывается. Точки потока, попавшие в праздник, ВЫБРАСЫВАЮТСЯ, а не
  переносятся: для пуассоновского потока это ровно λ = 0 в эти часы. Отсюда каверза: праздник в
  модели — это «спроса нет», а не «спрос пришёл на следующий день». Если клиенты переносят визит,
  это описывают профилем прихода, иначе модель недооценит завал после праздника.
- **Обед одной записью.** Перерыв `[from, to)` внутри смены строго равен ручному дроблению ступеней
  (замок бит-в-бит, `core/calendar.test.ts`).
- **Доработать очередь.** Когда смена кончается, а очередь есть, уходящие остаются и разбирают её;
  разобрав, уходят. Хвост ожидания становится часами, а не ночью; мощность за окно растёт ровно на
  сверхурочные (они в знаменателе загрузки). Деньги сверхурочных в ФОТ пока не считаются (Б-2.3/1).
  Только у шага со своими людьми и сменами или календарём; у шага из пула и с «+люди» — громкий отказ.

## 11.3 Вытеснение: дозавершение, перезапуск и переналадка [движок: `sim.ts` `StationCfg.preemption` (`resume` / `repeat`), `preemptionSetup`; аналитика: `priority.ts` `preemptiveResumeWq`] — карточки `t-preemptive-repeat`, `t-preemption-setup`, `f-preemptive-resume-wq`, `f-preemptive-repeat-work`, `p-repeat-costs-more-than-resume`

- **Дозавершение (resume).** W_k = E[S_k]/(1 − σ_{k−1}) + R_k / ((1 − σ_{k−1})(1 − σ_k)),
  R_k = Σ_{i ≤ k} λ_i·E[S_i²]/2 — время в системе класса k при вытесняющем приоритете M/G/1. Высший
  класс младших не видит вовсе. Сверка: `core/preemption.test.ts`, `core/preemption-repeat.test.ts`
  (высший класс — по формуле).
- **Перезапуск (repeat).** Прерванная заявка начинает ЗАНОВО ту же работу (preemptive-repeat-identical:
  объём принадлежит заявке, а не попытке). Время, которое прибор тратит на заявку младшего класса с
  работой S при пуассоновских прерываниях с интенсивностью λ_H (без самих прерываний):
  E[(e^{λ_H·S} − 1)/λ_H]; при экспоненциальной S со средним m это m/(1 − λ_H·m). Сверка — загрузка и
  потеря на перезапусках, `core/preemption-repeat.test.ts`.
- **Переналадка за возврат.** `preemptionSetup` — время, которое прерванная заявка платит при КАЖДОМ
  возврате на прибор (и при `resume`, и при `repeat`). Потеря = переналадка × число прерываний.
- Запреты: вытеснение без классов, на шаге из пула, вместе с совместными ресурсами; переналадка без
  вытеснения — громкий отказ на старте.

Это НЕ переналадка между видами работ (партия, смена продукта): той физики в движке по-прежнему нет
(§7.7); карточка `t-setup-time-changeover` остаётся справкой к рецепту, а не к механике.

## 11.4 Совместные ресурсы и атомарный захват [движок: `sim.ts` `StationCfg.needs`; `assets.ts` `AssetCfg`, `validateAssets`] — карточки `t-shared-asset`, `t-atomic-seizure`, `p-narrowest-in-set-limits`

Шаг требует набор: исполнителя и по единице каждого ресурса из списка (кабинет, станок, подъёмник,
машина). Захват атомарный (решение Р2-2): работа начинается, только когда свободно ВСЁ; набор держится
до ухода с узла и отдаётся разом. «Держу одно, жду другое» не бывает — значит, нет и дедлока захвата.
Один кабинет может требоваться двум шагам («консультация → процедура в том же кабинете»).

Затор — по самому узкому члену набора: десять врачей и два кабинета ведут себя как два врача; два
врача и один кабинет — как M/M/1 по кабинету (`core/assets.test.ts`). Причина ожидания у такого шага —
«ресурс»: люди свободны, места нет.

## 11.5 Поломки и плановое обслуживание ресурса [движок: `assets.ts` `AssetCfg.failure`, `maintenance`; `sim.ts` поток ГСЧ `asset-fail`; аналитика: `sre.ts` `availabilityFromMtbf`] — карточки `t-asset-failure`, `t-planned-maintenance`, `f-availability-mtbf`, `f-effective-rho-availability`

- **Поломка.** `up` — время работы между поломками (MTBF — его среднее), `down` — ремонт (MTTR). Часы
  календарные: ломается и простаивающий ресурс. Сломанный ресурс новую работу не берёт; начатая
  замирает и ДОЗАВЕРШАЕТСЯ после ремонта с места остановки (исполнитель и место заняты весь ремонт).
- **Доступность и эффективная загрузка.** A = MTBF/(MTBF + MTTR); ρ_eff = ρ/A — загрузка с учётом
  ремонтов, которые приходятся на начатую работу. Сверка на M/M/1 с поломками: `core/asset-failure.test.ts`.
  Каверза: ρ < 1 по паспорту не значит, что система устойчива — нужно ρ/A < 1, и очередь растёт по
  ρ_eff, а не по ρ.
- **Плановое обслуживание.** Окна по циклу: в окне ресурс новую работу не берёт, начатую доделывает
  (тот же закон, что у конца смены).
- Запрет: поломки ресурса вместе с многозадачностью людей пула — громкий отказ.

## 11.6 Индекс «симптом → теория» (дополнение)

- «к вечеру шаг идёт медленнее, хотя людей столько же» → темп по времени суток, смесь по началам работ
- «после праздника и к концу смены — завал» → календарь (спрос в праздник не переносится), обед, доработка очереди
- «срочные прерывают плановых — плановые ждут всё дольше» → вытеснение: дозавершение, перезапуск, переналадка
- «люди свободны, а заявки ждут — нет кабинета или подъёмника» → совместный ресурс, затор по самому узкому
- «оборудование ломается — очередь больше, чем по загрузке» → доступность A, ρ_eff = ρ/A, плановое ТО

## 11.7 Чего в разделе 11 НЕТ (и почему)

- **Переналадки между видами работ** (партия, смена продукта, `setupTime`) — физики нет (§7.7).
- **Утомления к концу смены** — темп по часам суток есть, по отработанным часам человека нет (бэклог).
- **Формулы поломок под очередью при общем распределении ремонта** — сверка только на M/M/1 с
  экспоненциальными поломками; в общем случае — замер.
- **Захвата набора «по очереди»** (держит первый, ждёт второй) — по решению Р2-2 только атомарный.
- **Сверхурочных в деньгах** — Б-2.3/1.
