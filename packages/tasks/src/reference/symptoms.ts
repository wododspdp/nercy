import type { RefSymptom } from './types.js';

/**
 * The "symptom → theory" index — the final block of docs/reference/corpus.md.
 * refs are ids following the collection conventions: p-* principles, f-* formulas,
 * m-* metrics, t-* terms, plus ids of the old glossary (packages/tasks/src/glossary.ts).
 * Broken refs are caught by integrity.test.ts.
 */
export const REF_SYMPTOMS: RefSymptom[] = [
  {
    id: 's-queue-growing',
    symptom: 'Очередь/бэклог растёт',
    refs: ['f-kingman-vut', 'f-little', 'p-littles-law', 'p-law-of-utilization', 'kingman', 'little'],
    hint: 'Kingman/VUT + Little + Law of Utilization: ожидание = вариабельность × утилизация × время; Литтл связывает WIP, поток и время.',
  },
  {
    id: 's-utilization-100',
    symptom: 'Загрузка ~100%, всё встало',
    refs: ['p-law-of-utilization', 'p-reinertsen-q', 'f-kingman-vut', 'utilization'],
    hint: 'Law of Utilization + Q3 Reinertsen: при ρ→100% очереди растут экспоненциально — контролируй размер очереди, а не загрузку.',
  },
  {
    id: 's-metric-gamed',
    symptom: 'Метрику начали таргетить/гнать',
    refs: ['p-goodhart', 'p-campbell', 'p-strathern'],
    hint: 'Goodhart + Campbell + Strathern: метрика, ставшая целью, перестаёт быть хорошей метрикой — жди искажений.',
  },
  {
    id: 's-teams-duplicate',
    symptom: 'Команды дублируют работу / архитектура кривая',
    refs: ['p-conway', 'p-reverse-conway', 'p-team-topologies-teams', 'p-team-topologies-interactions'],
    hint: 'Conway + Team Topologies: архитектура копирует структуру коммуникаций — меняй структуру команд (Reverse Conway).',
  },
  {
    id: 's-forecast-fails-near-zero',
    symptom: 'Прогноз врёт у нуля',
    refs: ['f-mase', 'm-mase', 'm-mape', 'mase'],
    hint: 'MASE вместо MAPE: MAPE взрывается около нуля и штрафует асимметрично.',
  },
  {
    id: 's-slow-releases',
    symptom: 'Релизы медленные',
    refs: ['m-deployment-frequency', 'm-lead-time-for-changes', 'm-change-failure-rate', 'm-failed-deployment-recovery-time', 'p-reinertsen-b'],
    hint: 'DORA-метрики + малые батчи (B1): меряй четвёрку DORA и режь размер батча — малые батчи сокращают cycle time.',
  },
  {
    id: 's-manager-tampering',
    symptom: 'Начальник дёргает процесс после каждой точки',
    refs: ['t-tampering', 'p-funnel-experiment', 'p-wheeler-detection-rules', 'f-xmr-limits'],
    hint: 'Tampering / Funnel experiment + XmR: вмешательство в стабильную систему ухудшает результат — отличай сигнал от шума по правилам детекции.',
  },
  {
    id: 's-inventory-piles-no-throughput',
    symptom: 'Запасы копятся, а прохода нет',
    refs: ['p-law-of-bottlenecks', 'p-five-focusing-steps', 'constraint', 'five-steps'],
    hint: 'Law of Bottlenecks + ToC 5 шагов: накопление инвентаря — не всегда признак узкого места; пройди Identify→Exploit→Subordinate→Elevate→Repeat.',
  },
  {
    id: 's-service-overloaded-peak',
    symptom: 'Сервис захлёбывается в пике',
    // used to point only at stationary Erlang C/pooling — but the peak is often the hours with fewer people
    refs: ['f-mmc-erlang-c', 't-pooling', 'pooling', 'mmc-erlangc', 'f-psa', 'p-average-capacity-hides-the-gap', 't-staffing-schedule', 't-wait-cause'],
    hint: 'Erlang C + пулинг + запас мощности — если пик держится дольше, чем рассасывается очередь, и людей в пик столько же. Если пик — это часы, когда людей меньше, считай по ступеням смен (PSA: очередь каждой ступени с весом её длительности; только при ρ(t) < 1 на каждой ступени и длинных ступенях, иначе — замер симуляции), а не по средней мощности: среднее прячет провал. Причина ожидания «нет в смене» — лечи часы, а не людей.',
  },
  {
    id: 's-defects-reach-customer',
    symptom: 'Дефекты всплывают у клиента',
    refs: ['m-rty', 't-poka-yoke', 't-jidoka'],
    hint: 'RTY/hidden factory + poka-yoke + jidoka: считай сквозной выход (скрытая фабрика), встраивай защиту от ошибок и остановку при дефекте.',
  },

  /* ═══════════════════════════════════════════════════════════════════════
   * Symptoms for the subjects of corpus section 6 (corpus.md §6.9).
   * A symptom is the fastest way into the reference: the player comes with a
   * complaint, not with the name of a theory. The hint gives a DIRECTION and a
   * discriminating question, but no ready answer and no number.
   * ═══════════════════════════════════════════════════════════════════════ */

  // ── SPC ────────────────────────────────────────────────────────────────
  {
    id: 's-chart-screams-process-fine',
    symptom: 'Карта кричит, а процесс в порядке',
    refs: ['f-arl-shewhart', 'm-arl', 'm-false-alarm-rate', 't-multiplicity', 'p-arl-sensitivity-tradeoff', 'p-funnel-experiment'],
    hint: 'ARL₀ + множественность проверок: карта обязана ошибаться с известной частотой, и на длинном ряду хотя бы одна ложная тревога почти неизбежна. Сначала посчитай, сколько ложных тревог ОЖИДАЕТСЯ на вашей длине ряда, и только потом ищи причину.',
  },
  {
    id: 's-chart-silent-customer-complains',
    symptom: 'Карта молчит, а клиент жалуется',
    refs: ['t-control-limits', 't-specification-limits', 'f-capability-indices', 'm-cp-cpk'],
    hint: 'Контрольные пределы — голос ПРОЦЕССА, границы допуска — голос КЛИЕНТА; они не связаны. Стабильный процесс может стабильно не попадать в допуск: это вопрос способности, а не управляемости.',
  },
  {
    id: 's-cpk-good-defects-flow',
    symptom: 'Cpk хороший, а брак идёт',
    refs: ['f-capability-indices', 'm-pp-ppk', 't-capability-vs-performance', 'p-short-vs-long-sigma', 'p-capability-requires-stability'],
    hint: 'Сравни способность (по короткой сигме) с пригодностью (по длинной): разрыв между ними и есть дрейф между подгруппами. И проверь стабильность — на неуправляемом процессе индекс описывает прошлое, а не будущее.',
  },
  {
    id: 's-tuning-makes-it-worse',
    symptom: 'Чем чаще подстраиваем, тем хуже',
    refs: ['f-funnel-variance', 'p-funnel-rules-variance', 'p-funnel-experiment', 't-tampering', 't-false-alarm'],
    hint: 'Воронка Деминга: компенсация последнего отклонения удваивает дисперсию, а прицеливание по последнему попаданию превращает процесс в случайное блуждание. Сначала определи, был ли сигнал, и только потом трогай ручки.',
  },

  // ── Inventory ──────────────────────────────────────────────────────────
  {
    id: 's-stock-high-shortage-too',
    symptom: 'Запасов много, а дефицит есть',
    refs: ['f-service-levels', 'f-sigma-ddlt', 'm-cycle-service-level', 'm-fill-rate', 'p-service-level-is-ambiguous'],
    hint: 'Проверь две вещи. Первая: какой именно сервис вы держите — цикловой или долю спроса из наличия; это разные требования с разными запасами. Вторая: учтён ли разброс СРОКА поставки — он входит в расчёт умноженным на средний спрос.',
  },
  {
    id: 's-service-95-but-complaints',
    symptom: 'Сервис 95%, а претензии по отгрузкам идут',
    refs: ['f-service-levels', 'm-cycle-service-level', 'm-fill-rate', 't-fill-rate-term', 'p-service-level-is-ambiguous'],
    hint: 'Требование «сервис 95%» недоопределено: клиент обычно имеет в виду долю спроса из наличия, а формулы по умолчанию считают вероятность не уйти в минус за цикл. Уточни, какой именно, — ответы расходятся не на проценты.',
  },
  {
    id: 's-supplier-unreliable',
    symptom: 'Поставщик срывает сроки — а сколько это стоит запасом, непонятно',
    refs: ['f-sigma-ddlt', 'm-sigma-ddlt', 'p-lead-time-variability-dominates', 't-lead-time-demand'],
    hint: 'Разложи разброс спроса за срок поставки на два вклада: от спроса и от срока. Разброс срока умножается на СРЕДНИЙ спрос, поэтому его вклад обычно доминирует — и это считается, а не обсуждается.',
  },
  {
    id: 's-haggling-over-order-size',
    symptom: 'Спорим о точном размере заказа',
    refs: ['f-eoq-sensitivity', 'f-eoq', 'm-eoq-cost-ratio', 't-u-curve'],
    hint: 'Посчитай надбавку за отклонение от оптимума: кривая суммарных затрат около него очень плоская, и цена ошибки обычно меньше, чем цена спора. Рычаг лежит в стоимости заказа, а не в точности партии.',
  },

  // ── LP / ToC ───────────────────────────────────────────────────────────
  {
    id: 's-elevated-bottleneck-no-change',
    symptom: 'Расширили горлышко — ничего не изменилось',
    refs: ['f-migration-factor', 'f-toc-capacity', 'p-elevation-hits-migration', 't-constraint-migration', 't-inertia'],
    hint: 'Три подозреваемых, проверять по порядку: ограничение ПЕРЕЕХАЛО на следующий предел; ограничением был рынок, а не станция; верёвку не перевязали и старый темп запуска душит новую мощность.',
  },
  {
    id: 's-bought-capacity-no-throughput',
    symptom: 'Купили мощность, а прохода не прибавилось',
    refs: ['f-rhs-range', 'm-allowable-range', 'm-shadow-price', 'p-shadow-price-is-local'],
    hint: 'Теневая цена действует только внутри диапазона правой части. Совет «покупай, пока цена положительна» переплачивает: за границей диапазона ставка другая, часто нулевая. Спрашивай не только цену, но и допустимый прирост.',
  },
  {
    id: 's-widened-wrong-place',
    symptom: 'Расшивали не то место',
    refs: ['f-lp-duality', 'm-shadow-price', 'p-cheap-lever-beats-big-constraint', 't-shadow-price'],
    hint: 'Ранг «что расширять» задаёт отношение теневой цены к цене расширения, а не размер ограничения и не «главность» ресурса. Дешёвый рычаг регулярно обходит главное узкое место — это арифметика, а не парадокс.',
  },
  {
    id: 's-profitable-product-eats-plant',
    symptom: 'Самый прибыльный продукт съедает завод',
    refs: ['f-throughput-per-constraint-minute', 'm-throughput-per-constraint-minute', 'p-toc-product-mix-ranking', 't-product-mix'],
    hint: 'Дефицитен не продукт, а МИНУТА ограничения. Ранжируй по проходу на единицу времени узкого места; по марже единицы порядок получается другой и хуже по проходу.',
  },
  {
    id: 's-toc-rule-stopped-working',
    symptom: 'Правило «считай по узкому месту» перестало давать лучший план',
    refs: ['p-toc-heuristic-equals-lp-when-single', 'f-lp-canonical', 'm-lp-heuristic-gap', 't-lp-relaxation'],
    hint: 'Посчитай загрузку ВСЕХ ресурсов при полном спросе. Перегружен один — правило точно; перегружено два и больше — оно систематически проигрывает, и нужна линейная модель.',
  },
  {
    id: 's-buffer-never-refills',
    symptom: 'Буфер перед узким местом опустел и не восстанавливается',
    refs: ['f-buffer-protection', 'm-protective-capacity', 'm-buffer-hours', 'p-buffer-needs-protective-capacity'],
    hint: 'Восстановление идёт только за счёт избытка мощности выше по потоку. Если соседей «оптимизировали» ровно до темпа ограничения, защитная мощность равна нулю и время восстановления бесконечно. И меряй буфер во времени работы ограничения, а не в штуках.',
  },
  {
    id: 's-pull-gave-no-output',
    symptom: 'Внедрили вытягивание, а выпуск не вырос — проект считают провальным',
    refs: ['f-rope-release', 'p-subordination-buys-inventory-not-output', 'p-law-of-conservation-of-material', 't-subordinate'],
    hint: 'Так и должно быть: выпуск задаёт ограничение, а подчинение окупается запасами, сроком и предсказуемостью. Эффект надо было обещать в единицах запаса, а не выпуска — числа верные, ожидание было неверным.',
  },

  // ── Operations finance ─────────────────────────────────────────────────
  {
    id: 's-cheaper-on-paper-costlier-in-life',
    symptom: 'На бумаге дешевле, а платим больше',
    refs: ['f-annuity-eac', 'm-eac', 'p-eac-for-unequal-lives', 't-capex-opex'],
    hint: 'Сравниваете варианты с разными сроками службы по общей сумме затрат? Такое сравнение хвалит короткоживущий вариант просто за то, что он платит меньше периодов. Переведи оба в равноценный годовой платёж.',
  },
  {
    id: 's-fast-payback-poor-project',
    symptom: 'Проект окупается быстро, но денег не приносит',
    refs: ['f-payback', 'm-payback-period', 'p-payback-ignores-later-flows', 'f-npv'],
    hint: 'Срок окупаемости слеп ко всему, что происходит после возврата вложений. Как фильтр риска он полезен, как критерий выбора — нет; решай по приведённой стоимости.',
  },
  {
    id: 's-criteria-disagree-on-projects',
    symptom: 'Два инвестпроекта, и критерии спорят между собой',
    refs: ['f-irr', 'f-npv', 'm-irr', 'p-npv-over-irr-on-scale', 'p-irr-multiple-roots'],
    hint: 'Сначала проверь смены знака в потоке: при нескольких доходность вообще не определена однозначно. Если масштабы разные — построй разностный поток «дороже минус дешевле» и посмотри, окупается ли доплата.',
  },
  {
    id: 's-low-load-high-unit-cost',
    symptom: 'Загрузка упала, а себестоимость единицы выросла',
    refs: ['f-tdabc-rate', 'm-capacity-cost-rate', 'm-unused-capacity-cost', 'p-rate-on-practical-capacity', 'p-idle-cost-not-smeared'],
    hint: 'Классический признак ставки, посчитанной на потреблённое время: продукт «дорожает» оттого, что его стали меньше делать. Считай ставку на практическую мощность, а стоимость простоя показывай отдельной строкой.',
  },
  {
    id: 's-profit-but-no-cash',
    symptom: 'Прибыль есть, а денег нет',
    refs: ['f-ccc', 'f-frozen-capital', 'm-cash-to-cash', 'm-working-capital', 'p-capacity-releases-capital'],
    hint: 'Смотри денежный цикл и капитал, замороженный в потоке: прибыль признаётся отгрузкой, а деньги связаны в запасах и дебиторке. Сокращение времени в системе высвобождает их — и этот эффект не виден ни учёту прохода, ни линейной модели.',
  },

  // ── Cross-discipline joints ────────────────────────────────────────────
  {
    id: 's-forecast-better-stock-same',
    symptom: 'Прогноз улучшили, а запас не упал',
    refs: ['p-bias-and-noise-need-different-cures', 'p-forecast-horizon-equals-lead-time', 'f-sigma-ddlt', 't-bias-vs-noise', 't-forecast-horizon'],
    hint: 'Проверь три вещи: считаете ли запас от разброса ОШИБКИ прогноза, а не спроса; лечите ли смещение калибровкой, а не запасом; равен ли горизонт прогноза ФАКТИЧЕСКОМУ сроку поставки вместе с очередью.',
  },
  {
    id: 's-added-buffer-got-worse',
    symptom: 'Добавили буфер, а стало хуже',
    refs: ['p-buffer-converts-loss-into-wait', 'f-mmc-erlang-c', 't-capacity-vs-inventory', 't-cost-of-one-lens'],
    hint: 'Буфер не снимает перегрузку, он превращает отказы в ожидание. Выгоден обмен или нет, решают цена отказа и цена ожидания; без обеих цен задача недоопределена, и любой размер буфера выглядит обоснованным.',
  },

  // ── Corpus section 7 ─────────────────────────────────────────────────
  {
    id: 's-vip-still-waits',
    symptom: 'Подняли приоритет важным, а они всё равно ждут',
    refs: ['f-cobham-priority-wq', 'f-priority-conservation', 'p-priority-creates-no-capacity', 't-class-starvation'],
    hint: 'Приоритет перекладывает ожидание, а не создаёт мощность: взвешенная сумма ожиданий по классам фиксирована. Смотри знаменатель Кобхэма — он обнуляется по суммарной загрузке СТАРШИХ классов, а не по загрузке системы.',
  },
  {
    id: 's-low-class-starves',
    symptom: 'Мелкие заявки лежат неделями, хотя система не перегружена',
    refs: ['f-cobham-priority-wq', 't-class-starvation', 't-priority-discipline', 'p-priority-creates-no-capacity'],
    hint: 'Голодание класса наступает по σ старших классов, а не по общей загрузке. Сигнал «система не перегружена» здесь ничего не значит — считай ожидание ПО КЛАССАМ.',
  },
  {
    id: 's-retry-storm',
    symptom: 'Мелкий сбой перерос в отказ всей системы',
    refs: ['f-retry-attempts-dlq', 'p-retries-are-load', 't-retry-load', 't-backoff-jitter'],
    hint: 'Повторы — это нагрузка: фактический вход равен номинальному на среднее число попыток. Без выдержки и джиттера все отказавшие вернулись одновременно и добили узел.',
  },
  {
    id: 's-dlq-filling-up',
    symptom: 'Сообщения копятся в мёртвой очереди',
    refs: ['f-retry-attempts-dlq', 't-dead-letter-queue', 't-max-receive-count', 'p-retries-are-load'],
    hint: 'Доля ухода в DLQ равна вероятности отказа в степени лимита попыток. Разбирайся, что выросло: вероятность отказа или лимит попыток занижен и туда уезжает чинимое повтором.',
  },
  {
    id: 's-parallel-no-speedup',
    symptom: 'Распараллелили, а быстрее не стало',
    refs: ['f-expected-max-exponential', 'f-forkjoin-bounds', 'p-barrier-waits-for-the-slowest', 't-join-barrier'],
    hint: 'Сборка ждёт САМУЮ МЕДЛЕННУЮ ветвь: ожидание максимума растёт как гармоническое число. Сокращай хвост худшей ветви, а не среднее по всем.',
  },
  {
    id: 's-queue-full-rejects',
    symptom: 'Очередь упирается в потолок, заявки отбиваются',
    refs: ['f-mm1k-blocking', 't-loss-system', 't-loss-vs-wait', 't-blocking', 'p-buffer-converts-loss-into-wait'],
    hint: 'Это система с потерями, а не «нерешаемая» M/M/1: она стабильна и когда приход больше мощности. Увеличение ёмкости меняет отказы на ожидание, но выход выше мощности не поднимает.',
  },

  // ── Corpus section 8 ─────────────────────────────────────────────────
  {
    id: 's-road-blamed-for-the-queue',
    symptom: 'Добавили перевозку — время выросло, ищем узкое место на дороге',
    refs: ['f-mginf-in-transit', 'p-a-road-creates-no-queue', 't-delay-node', 't-in-transit', 'm-in-transit', 'f-batch-trip-wait', 't-trip-batch'],
    hint: 'Если на дороге стоит рейс (отправка партиями) — время выросло на ожидание отправления: по размеру партии N это в среднем (N − 1)/(2λ), при малом потоке больше самого пути. Если рейса и вместимости места нет — у дороги нет предела мощности и нет очереди: она сдвигает время прохода ровно на время в пути и загрузку станций не трогает. Загрузка у неё не определена вовсе — если экран печатает там ноль или единицу, он врёт. Ищи узкое место среди СТАНЦИЙ, а рост времени сверх времени в пути — на разгрузке за транзитом.',
  },
  {
    id: 's-transit-spread-mistaken-for-queue',
    symptom: 'Время в пути сильно скачет — значит, копится очередь',
    refs: ['f-mginf-in-transit', 'p-spread-in-transit-is-not-waiting', 't-insensitivity', 't-variability'],
    hint: 'Не значит. У узла-задержки без рейса и без вместимости места ожидание тождественно ноль при любом распределении времени, а среднее число в пути зависит только от СРЕДНЕГО времени. Разброс виден в разбросе числа в пути, но в очередь не превращается — выравнивать его имеет смысл там, где за прибор конкурируют, то есть на станциях.',
  },
  // ── Corpus section 10 (§10.8): problem-solving methods ───────────────────
  {
    id: 's-compromise-nobody-likes',
    symptom: 'Компромисс, который не устраивает никого',
    refs: ['p-triz-contradictions', 'p-evaporating-cloud', 'p-triz-ifr'],
    hint: 'Компромисс — признак неразрешённого противоречия. Запиши пару «что улучшаем / что ухудшается», сведи её к требованию к ОДНОМУ узлу и ищи разделение (во времени — окна, смены, рейсы) или ложное допущение, на котором держится конфликт. Середина между двумя вариантами — не решение, а отказ от него.',
  },
  {
    id: 's-change-made-no-idea-if-it-worked',
    symptom: 'Внедрили улучшение — не знаем, сработало ли',
    refs: ['p-pdsa', 'p-a3'],
    hint: 'Не было предсказания — нечем сверять факт. Перед внедрением запиши число, которое предсказывает модель (Plan), после — сверь с ним факт (Study, а не «проверили, что сделали»).',
  },
  {
    id: 's-problem-keeps-coming-back',
    symptom: 'Проблема возвращается после каждого «исправления»',
    refs: ['p-five-whys', 'p-ishikawa', 'p-kepner-tregoe', 'p-pareto'],
    hint: 'Чинили симптом, а не причину. Пройди цепочку «почему» вверх по схеме, разложи факторы узла по ветвям (поступление, обслуживание, люди, правила, данные), сравни, где проблема есть и где её нет, и начни с причин с наибольшим вкладом в ожидание.',
  },
  {
    id: 's-tuning-returns-shrink',
    symptom: 'Подкручиваем узел, а отдача всё меньше',
    refs: ['p-triz-evolution', 'p-triz-40-principles', 'p-triz-resources'],
    hint: 'Это плато: настройка параметров исчерпана. Меняй принцип работы узла — дробление потока, вынесение операции с узкого места, подготовка заранее, периодическое действие — и ищи ресурс, который уже простаивает (мощность не-узких мест, время в очереди).',
  },
  {
    id: 's-redesign-everything-at-once',
    symptom: 'Перестраиваем всё сразу и не понимаем, считать или пробовать',
    refs: ['p-galls-law', 'p-premortem', 'p-cynefin', 'p-ooda'],
    hint: 'Если поведение схемы считается моделью — считай варианты; если исход зависит от реакции людей, которую модель не держит, — делай малые безопасные пробы. Меняй по одному узлу, а перед принятием рычага спроси: «не сработало — почему?» (часто ограничение переехало на соседа).',
  },
  // ── Corpus section 9 (§9.10): tool mechanisms.
  {
    id: 's-idle-people-waiting-clients',
    symptom: 'Люди недогружены, а клиенты ждут',
    refs: ['t-wait-cause', 't-staffing-schedule', 'p-average-capacity-hides-the-gap', 'f-psa', 't-dedicated-assignment', 'p-ownership-unpools-the-queue', 't-presence-block'],
    hint: 'Средняя загрузка низкая, а очередь есть — смотри причину ожидания. «Нет в смене»: заявки приходят, когда людей нет, — средняя мощность прячет провал, считай по ступеням смен. «Все заняты» при низкой средней загрузке и закреплении: заявка ждёт своего занятого человека, хотя соседи свободны. Ещё причина — отсутствие подряд (не вышел на день).',
  },
  {
    id: 's-faster-step-no-gain',
    symptom: 'Ускорили шаг, а время не сократилось',
    refs: ['p-speed-does-not-cure-staffing-gap', 't-wait-cause', 't-staffing-schedule', 't-percentile'],
    hint: 'Если главная причина ожидания шага — «нет в смене», заявки ждут часов, а не рук: скорость не лечит дыру в смене. Двигай окна смен, дежурство «по звонку» или приём заявок; сравнивай по p95 времени прохода.',
  },
  {
    id: 's-customers-abandon',
    symptom: 'Клиенты уходят, не дождавшись',
    refs: ['t-patience', 'f-erlang-a', 'm-abandonment-rate', 't-loss-vs-wait'],
    hint: 'Это терпение: перегрузку система платит потерей заявок, а не бесконечной очередью (Erlang A, доля ушедших = θ·Lq/λ). Если уходят по времени ожидания, буфер не поможет — лечит мощность в часы прихода (смены, «по звонку»). Если отказ — из-за полного входа, это потеря по месту: там поможет и буфер. В сети терпение — общий запас на все очереди: уходят и со второго шага.',
  },
  {
    id: 's-dedicated-queue-grew',
    symptom: 'Закрепили клиентов за менеджерами — очередь выросла',
    refs: ['p-ownership-unpools-the-queue', 't-dedicated-assignment', 't-pooling'],
    hint: 'Закрепление разъединяет очередь — обратный пулинг: заявка ждёт своего, даже когда сосед свободен. Сравни раздачу «ждать своего», «по списку» (один порядок людей на шаг) и «любой свободный». Признак в причине ожидания — «все заняты» / «нет в смене» у своего человека при низкой средней загрузке.',
  },
  {
    id: 's-model-unlike-reality',
    symptom: 'Модель не похожа на жизнь',
    refs: ['p-backtest-before-calibration', 't-backtest', 't-calibration', 'p-connected-absence-waits-longer', 't-presence-block'],
    hint: 'Сначала проверка на прошлом по журналу: «не похоже» — чини схему (шаги, связи, смены, связность присутствия), а не подгоняй числа. Потом калибровка — только допущений и только внутри вилки. Ожидание в модели меньше, чем в жизни, при частых отсутствиях целыми днями — задай связность присутствия.',
  },
  {
    id: 's-step-p95-sum-overstates',
    symptom: 'Сложили p95 шагов — вышло больше, чем время прохода',
    refs: ['p-quantiles-dont-add', 't-percentile'],
    hint: 'Квантили не складываются и не усредняются: худшие случаи шагов редко совпадают у одной заявки. p95 считают по заявкам целиком — бери p95 времени прохода из прогона.',
  },
  {
    id: 's-multitasking-slow',
    symptom: 'Ведут много дел сразу — всё движется медленно',
    refs: ['t-processor-sharing', 'f-ps-sojourn'],
    hint: 'Деление внимания не создаёт мощности: время в системе τ/(1−ρ) растёт с загрузкой так же круто, только ожидание размазано по всем делам; цена переключения добавляет нагрузку. Смотри загрузку и цену подхвата, а не число дел в руках.',
  },
  // Corpus §11.6: process mechanics.
  {
    id: 's-evening-slower',
    symptom: 'К вечеру шаг идёт медленнее, хотя людей столько же',
    refs: ['t-service-pace', 'f-service-pace-mix', 't-staffing-schedule'],
    hint: 'Это темп, а не нехватка людей: множитель длительности по времени суток поднимает загрузку вечером. Средняя длительность — смесь по НАЧАЛАМ работ, а не по часам. Сравни вариант «вечерние часы короче или люди свежие» с добавлением людей.',
  },
  {
    id: 's-backlog-after-holiday',
    symptom: 'После праздника и к концу смены — завал',
    refs: ['t-closed-calendar', 't-shift-break', 't-finish-queue', 'p-closed-day-drops-not-shifts', 'p-finish-queue-is-overtime'],
    hint: 'В модели праздник убирает спрос, а не переносит его — перенос клиентов опиши профилем прихода. Хвост к концу смены режет доработка очереди, но ценой сверхурочных; обед — одной записью в смене.',
  },
  {
    id: 's-urgent-interrupts-routine',
    symptom: 'Срочные прерывают плановых — плановые ждут всё дольше',
    refs: ['t-preemption', 't-preemptive-repeat', 't-preemption-setup', 'f-preemptive-resume-wq', 'f-preemptive-repeat-work', 'p-repeat-costs-more-than-resume'],
    hint: 'Высший класс младших не видит, платят плановые. Перезапуск с нуля дороже дозавершения, переналадка за каждый возврат добавляет потерю к обоим. Сравни «срочная ждёт» / «прерывает и дозавершает» / «прерывает и начинает заново».',
  },
  {
    id: 's-staff-free-no-room',
    symptom: 'Люди свободны, а заявки ждут — нет кабинета или подъёмника',
    refs: ['t-shared-asset', 't-atomic-seizure', 'p-narrowest-in-set-limits', 't-wait-cause'],
    hint: 'Шаг требует набор — человека и место, — и мощность задаёт самый узкий член набора. Причина ожидания «ресурс»: добавляй места, а не людей.',
  },
  {
    id: 's-equipment-breaks-down',
    symptom: 'Оборудование ломается — очередь больше, чем по загрузке',
    refs: ['t-asset-failure', 't-planned-maintenance', 'f-availability-mtbf', 'f-effective-rho-availability'],
    hint: 'Работа растягивается на ремонты: считай загрузку как ρ/A, где A = MTBF/(MTBF+MTTR). Устойчивость требует ρ/A < 1, а не ρ < 1. Плановое ТО — окна, в которые новую работу не берут.',
  },
];
