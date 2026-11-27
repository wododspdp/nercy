import type { RefTerm } from './types.js';

/**
 * EN↔RU glossary — section 3 of the corpus docs/reference/corpus.md (the source of truth).
 * Every term is carried over VERBATIM (en | ru | definition = the three columns of a corpus row).
 * §3 of the corpus lists exactly 95 terms — nothing is added from LLM memory.
 * Special cases:
 *  - the "SLI / SLO / SLA | see section 1.4" row → one term 't-sli-slo-sla' (a link to §1.4);
 *  - the DES row has only two columns in the corpus, so definition repeats the
 *    second column (not invented).
 */
export const REF_TERMS: RefTerm[] = [
  // ── Flow physics (Flow) ──────────────────────────────────────────────
  {
    id: 't-bottleneck', en: 'Bottleneck', ru: 'Узкое место',
    definition: 'Ресурс с наименьшей мощностью, определяющий throughput.',
    group: 'flow',
  },
  {
    id: 't-constraint', en: 'Constraint', ru: 'Ограничение',
    definition: 'То, что лимитирует систему (ToC).',
    group: 'flow',
  },
  {
    id: 't-wip', en: 'WIP (Work in Process)', ru: 'Незавершённое производство',
    definition: 'Работа в процессе.',
    group: 'flow',
  },
  {
    id: 't-throughput', en: 'Throughput', ru: 'Пропускная способность',
    definition: 'Скорость выхода.',
    group: 'flow',
  },
  {
    id: 't-cycle-time', en: 'Cycle time', ru: 'Время цикла',
    definition: 'Время на единицу через процесс.',
    group: 'flow',
  },
  {
    id: 't-lead-time', en: 'Lead time', ru: 'Время выполнения',
    definition: 'От запроса до поставки.',
    group: 'flow',
  },
  {
    id: 't-takt-time', en: 'Takt time', ru: 'Такт',
    definition: 'Ритм спроса.',
    group: 'flow',
  },
  {
    id: 't-flow-efficiency', en: 'Flow efficiency', ru: 'Эффективность потока',
    definition: 'Доля времени добавления ценности.',
    group: 'flow',
  },
  {
    id: 't-utilization', en: 'Utilization', ru: 'Загрузка',
    definition: 'Доля занятости ресурса.',
    group: 'flow',
  },
  {
    id: 't-variability', en: 'Variability', ru: 'Вариабельность',
    definition: 'Отклонение от предсказуемого.',
    group: 'flow',
  },
  {
    id: 't-buffer', en: 'Buffer', ru: 'Буфер',
    definition: 'Запас времени/мощности/инвентаря против вариабельности.',
    group: 'flow',
  },
  {
    id: 't-starvation', en: 'Starvation', ru: 'Голодание',
    definition: 'Простой из-за отсутствия работы.',
    group: 'flow', related: ['t-blocking'],
  },
  {
    id: 't-blocking', en: 'Blocking', ru: 'Блокировка',
    definition: 'Простой из-за занятости следующей станции.',
    group: 'flow', related: ['t-starvation'],
  },
  {
    id: 't-batching', en: 'Batching', ru: 'Партионность',
    definition: 'Обработка группами.',
    group: 'flow',
  },
  {
    id: 't-setup-time-changeover', en: 'Setup time / Changeover', ru: 'Время переналадки',
    definition: 'Время смены задачи/продукта.',
    group: 'flow',
  },
  {
    id: 't-pooling', en: 'Pooling', ru: 'Объединение',
    definition: 'Слияние очередей/ресурсов для снижения вариации.',
    group: 'flow',
  },
  {
    id: 't-littles-law', en: "Little's Law", ru: 'Закон Литтла',
    definition: 'WIP = throughput × cycle time.',
    group: 'flow', related: ['t-wip', 't-throughput', 't-cycle-time'],
  },

  // ── Cybernetics / control ────────────────────────────────────────────
  {
    id: 't-feedback-loop', en: 'Feedback loop', ru: 'Контур обратной связи',
    definition: 'Замкнутая петля управления.',
    group: 'cybernetics',
  },
  {
    id: 't-common-cause', en: 'Common cause', ru: 'Общая причина',
    definition: 'Системная (шумовая) вариация.',
    group: 'cybernetics', related: ['t-special-cause'],
  },
  {
    id: 't-special-cause', en: 'Special cause', ru: 'Особая причина',
    definition: 'Присваиваемая (сигнальная) вариация.',
    group: 'cybernetics', related: ['t-common-cause'],
  },
  {
    id: 't-tampering', en: 'Tampering', ru: 'Вмешательство',
    definition: 'Реакция на шум как на сигнал (funnel experiment).',
    group: 'cybernetics', related: ['t-signal-vs-noise'],
  },
  {
    id: 't-signal-vs-noise', en: 'Signal vs noise', ru: 'Сигнал vs шум',
    definition: 'Значимое изменение vs случайность.',
    group: 'cybernetics',
  },
  {
    id: 't-requisite-variety', en: 'Requisite variety', ru: 'Необходимое разнообразие',
    definition: 'Разнообразие регулятора ≥ разнообразия возмущений.',
    group: 'cybernetics',
  },
  {
    id: 't-control-chart', en: 'Control chart', ru: 'Контрольная карта',
    definition: 'Инструмент SPC.',
    group: 'cybernetics', related: ['t-control-limits'],
  },
  {
    id: 't-control-limits', en: 'Control limits', ru: 'Контрольные пределы',
    definition: 'Естественные границы процесса (не спецификации).',
    group: 'cybernetics', related: ['t-control-chart'],
  },
  {
    id: 't-steady-state', en: 'Steady state', ru: 'Стационарное состояние',
    definition: 'Установившийся режим.',
    group: 'cybernetics',
  },

  // ── Decision economics ───────────────────────────────────────────────
  {
    id: 't-cost-of-delay', en: 'Cost of delay', ru: 'Стоимость задержки',
    definition: 'Экономические потери от задержки.',
    group: 'decision-economics',
  },
  {
    id: 't-reversibility', en: 'Reversibility', ru: 'Обратимость',
    definition: 'Возможность откатить решение.',
    group: 'decision-economics', related: ['t-one-way-door', 't-two-way-door'],
  },
  {
    id: 't-one-way-door', en: 'One-way door', ru: 'Однонаправленная дверь',
    definition: 'Необратимое решение (Type 1).',
    group: 'decision-economics', related: ['t-two-way-door', 't-reversibility'],
  },
  {
    id: 't-two-way-door', en: 'Two-way door', ru: 'Двунаправленная дверь',
    definition: 'Обратимое решение (Type 2).',
    group: 'decision-economics', related: ['t-one-way-door', 't-reversibility'],
  },
  {
    id: 't-unit-economics', en: 'Unit economics', ru: 'Юнит-экономика',
    definition: 'Экономика на единицу.',
    group: 'decision-economics',
  },
  {
    id: 't-sunk-cost', en: 'Sunk cost', ru: 'Невозвратные затраты',
    definition: 'Уже потраченное — игнорируется в решении.',
    group: 'decision-economics',
  },
  {
    id: 't-u-curve', en: 'U-curve', ru: 'U-кривая',
    definition: 'Оптимум компромисса двух затрат.',
    group: 'decision-economics',
  },
  {
    id: 't-marginal-cost-value', en: 'Marginal cost/value', ru: 'Предельные затраты/ценность',
    definition: 'Прирост на единицу.',
    group: 'decision-economics',
  },

  // ── People and incentives ────────────────────────────────────────────
  {
    id: 't-goodharts-law', en: "Goodhart's law", ru: 'Закон Гудхарта',
    definition: 'Мера-цель перестаёт быть хорошей мерой.',
    group: 'people', related: ['t-campbells-law'],
  },
  {
    id: 't-campbells-law', en: "Campbell's law", ru: 'Закон Кэмпбелла',
    definition: 'Индикатор для решений подвержен коррупции.',
    group: 'people', related: ['t-goodharts-law'],
  },
  {
    id: 't-principal-agent', en: 'Principal–agent', ru: 'Принципал–агент',
    definition: 'Конфликт интересов заказчика и исполнителя.',
    group: 'people',
  },
  {
    id: 't-information-asymmetry', en: 'Information asymmetry', ru: 'Информационная асимметрия',
    definition: 'Неравный доступ к информации.',
    group: 'people',
  },
  {
    id: 't-moral-hazard', en: 'Moral hazard', ru: 'Моральный риск',
    definition: 'Рисковое поведение при защите от последствий.',
    group: 'people',
  },
  {
    id: 't-cognitive-load', en: 'Cognitive load', ru: 'Когнитивная нагрузка',
    definition: 'Умственная нагрузка команды.',
    group: 'people',
  },

  // ── Organization structure ───────────────────────────────────────────
  {
    id: 't-conways-law', en: "Conway's law", ru: 'Закон Конвея',
    definition: 'Дизайн копирует структуру коммуникаций.',
    group: 'org', related: ['t-reverse-conway-maneuver'],
  },
  {
    id: 't-reverse-conway-maneuver', en: 'Reverse Conway maneuver', ru: 'Обратный манёвр Конвея',
    definition: 'Менять команды ради архитектуры.',
    group: 'org', related: ['t-conways-law'],
  },
  {
    id: 't-stream-aligned-team', en: 'Stream-aligned team', ru: 'Поток-ориентированная команда',
    definition: 'Команда на поток ценности.',
    group: 'org',
  },
  {
    id: 't-enabling-team', en: 'Enabling team', ru: 'Команда усиления',
    definition: 'Помогает другим осваивать навыки.',
    group: 'org',
  },
  {
    id: 't-platform-team', en: 'Platform team', ru: 'Платформенная команда',
    definition: 'Внутренний продукт-платформа.',
    group: 'org',
  },
  {
    id: 't-complicated-subsystem-team', en: 'Complicated-subsystem team', ru: 'Команда сложной подсистемы',
    definition: 'Специалисты по сложному компоненту.',
    group: 'org',
  },
  {
    id: 't-collaboration', en: 'Collaboration', ru: 'Сотрудничество',
    definition: 'Режим взаимодействия (совместная работа).',
    group: 'org',
  },
  {
    id: 't-x-as-a-service', en: 'X-as-a-Service', ru: 'X-как-сервис',
    definition: 'Потребление/предоставление сервиса.',
    group: 'org',
  },
  {
    id: 't-facilitating', en: 'Facilitating', ru: 'Фасилитация',
    definition: 'Помощь/менторство другой команде.',
    group: 'org',
  },
  {
    id: 't-handoff', en: 'Handoff', ru: 'Передача',
    definition: 'Переход работы между исполнителями.',
    group: 'org',
  },

  // ── Process description languages ────────────────────────────────────
  {
    id: 't-sipoc', en: 'SIPOC', ru: 'СИПОК',
    definition: 'Supplier–Input–Process–Output–Customer.',
    group: 'process-language',
  },
  {
    id: 't-vsm', en: 'VSM (Value Stream Map)', ru: 'Карта потока создания ценности',
    definition: 'Lean-карта потока.',
    group: 'process-language',
  },
  {
    id: 't-bpmn-2-0', en: 'BPMN 2.0', ru: 'БПМН 2.0',
    definition: 'Стандарт нотации бизнес-процессов (OMG).',
    group: 'process-language',
  },
  {
    id: 't-swimlane', en: 'Swimlane', ru: 'Дорожка',
    definition: 'Зона ответственности на диаграмме.',
    group: 'process-language',
  },
  {
    id: 't-pool-lane', en: 'Pool / Lane', ru: 'Пул / Дорожка',
    definition: 'Участник / роль в BPMN.',
    group: 'process-language', related: ['t-bpmn-2-0'],
  },
  {
    id: 't-token', en: 'Token', ru: 'Токен',
    definition: 'Метка выполнения, движущаяся по BPMN-диаграмме.',
    group: 'process-language', related: ['t-bpmn-2-0'],
  },
  {
    id: 't-gateway', en: 'Gateway', ru: 'Шлюз',
    definition: 'Точка ветвления: exclusive (XOR), parallel (AND), inclusive (OR), event-based.',
    group: 'process-language',
  },
  {
    id: 't-event', en: 'Event', ru: 'Событие',
    definition: 'Start / intermediate / end в BPMN.',
    group: 'process-language', related: ['t-bpmn-2-0'],
  },
  {
    id: 't-activity-task', en: 'Activity/Task', ru: 'Активность/Задача',
    definition: 'Единица работы в BPMN.',
    group: 'process-language', related: ['t-bpmn-2-0'],
  },

  // ── Measurement ──────────────────────────────────────────────────────
  {
    id: 't-metric-tree', en: 'Metric tree', ru: 'Дерево метрик',
    definition: 'Иерархическая декомпозиция KPI.',
    group: 'measurement',
  },
  {
    id: 't-leading-indicator', en: 'Leading indicator', ru: 'Опережающий индикатор',
    definition: 'Предсказывает будущее поведение.',
    group: 'measurement', related: ['t-lagging-indicator'],
  },
  {
    id: 't-lagging-indicator', en: 'Lagging indicator', ru: 'Запаздывающий индикатор',
    definition: 'Фиксирует результат.',
    group: 'measurement', related: ['t-leading-indicator'],
  },
  {
    id: 't-sli-slo-sla', en: 'SLI / SLO / SLA', ru: 'SLI / SLO / SLA',
    definition: 'См. метрики надёжности/SRE (SLI/SLO/SLA)',
    group: 'measurement',
  },

  // ── Process mining ───────────────────────────────────────────────────
  {
    id: 't-event-log', en: 'Event log', ru: 'Журнал событий',
    definition: 'Данные о выполнении процесса.',
    group: 'process-mining',
  },
  {
    id: 't-case', en: 'Case', ru: 'Кейс',
    definition: 'Экземпляр процесса.',
    group: 'process-mining',
  },
  {
    id: 't-trace', en: 'Trace', ru: 'Трейс',
    definition: 'Последовательность событий одного кейса.',
    group: 'process-mining', related: ['t-case'],
  },
  {
    id: 't-variant', en: 'Variant', ru: 'Вариант',
    definition: 'Уникальный путь (последовательность активностей) в журнале событий. Не путать с вариантом схемы «как есть / как может быть» в Проектировщике — это копия сети с правками.',
    group: 'process-mining',
  },
  {
    id: 't-conformance-checking', en: 'Conformance checking', ru: 'Проверка соответствия',
    definition: 'Сравнение модели и лога.',
    group: 'process-mining',
  },
  {
    id: 't-token-replay', en: 'Token replay', ru: 'Воспроизведение токенов',
    definition: 'Метод оценки fitness.',
    group: 'process-mining',
  },
  {
    id: 't-alpha-miner', en: 'Alpha miner', ru: 'Альфа-майнер',
    definition: 'Базовый алгоритм discovery.',
    group: 'process-mining', related: ['t-process-discovery'],
  },
  {
    id: 't-inductive-miner', en: 'Inductive miner', ru: 'Индуктивный майнер',
    definition: 'Discovery с гарантией корректной модели.',
    group: 'process-mining', related: ['t-process-discovery'],
  },
  {
    id: 't-process-discovery', en: 'Process discovery', ru: 'Извлечение процесса',
    definition: 'Построение модели из лога.',
    group: 'process-mining',
  },

  // ── Simulation / statistics ──────────────────────────────────────────
  {
    id: 't-des', en: 'DES (Discrete-Event Simulation)', ru: 'Дискретно-событийное моделирование',
    // This row has only two columns in the corpus — definition repeats the RU column.
    definition: 'Дискретно-событийное моделирование.',
    group: 'simulation',
  },
  {
    id: 't-warm-up-period', en: 'Warm-up period', ru: 'Период разогрева',
    definition: 'Начальный переходный интервал (отбрасывается).',
    group: 'simulation',
  },
  {
    id: 't-replication', en: 'Replication', ru: 'Репликация',
    definition: 'Независимый повтор прогона.',
    group: 'simulation',
  },
  {
    id: 't-jackson-network', en: 'Jackson network', ru: 'Сеть Джексона',
    definition: 'Сеть взаимосвязанных очередей.',
    group: 'simulation',
  },
  {
    id: 't-coefficient-of-variation', en: 'Coefficient of variation', ru: 'Коэффициент вариации',
    definition: 'σ/μ.',
    group: 'simulation',
  },

  // ── Lean / TPS ───────────────────────────────────────────────────────
  {
    id: 't-kanban', en: 'Kanban', ru: 'Канбан',
    definition: 'Сигнальная система вытягивания (pull).',
    group: 'lean',
  },
  {
    id: 't-conwip', en: 'CONWIP (Constant WIP)', ru: 'Постоянный WIP',
    definition: 'Система с фиксированным общим WIP.',
    group: 'lean',
  },
  {
    id: 't-drum-buffer-rope', en: 'Drum-Buffer-Rope', ru: 'Барабан-буфер-верёвка',
    definition: 'ToC-планирование по ограничению.',
    group: 'lean',
  },
  {
    id: 't-gemba', en: 'Gemba', ru: 'Гемба',
    definition: 'Место создания ценности (иди и смотри).',
    group: 'lean',
  },
  {
    id: 't-andon', en: 'Andon', ru: 'Андон',
    definition: 'Визуальный сигнал остановки/проблемы.',
    group: 'lean',
  },
  {
    id: 't-poka-yoke', en: 'Poka-yoke', ru: 'Пока-ёкэ',
    definition: 'Защита от ошибок (mistake-proofing).',
    group: 'lean',
  },
  {
    id: 't-jidoka', en: 'Jidoka', ru: 'Дзидока',
    definition: 'Автономизация: остановка при дефекте.',
    group: 'lean',
  },
  {
    id: 't-smed', en: 'SMED', ru: 'СМЕД',
    definition: 'Single-Minute Exchange of Dies — быстрая переналадка.',
    group: 'lean',
  },
  {
    id: 't-5s', en: '5S', ru: '5С',
    definition: 'Sort/Set/Shine/Standardize/Sustain — организация рабочего места.',
    group: 'lean',
  },
  {
    id: 't-heijunka', en: 'Heijunka', ru: 'Хейдзунка',
    definition: 'Выравнивание объёма и номенклатуры.',
    group: 'lean',
  },
  {
    id: 't-muda', en: 'Muda', ru: 'Муда',
    definition: 'Потери.',
    group: 'lean', related: ['t-mura', 't-muri'],
  },
  {
    id: 't-mura', en: 'Mura', ru: 'Мура',
    definition: 'Неравномерность.',
    group: 'lean', related: ['t-muda', 't-muri'],
  },
  {
    id: 't-muri', en: 'Muri', ru: 'Мури',
    definition: 'Перегрузка.',
    group: 'lean', related: ['t-muda', 't-mura'],
  },
  {
    id: 't-hoshin-kanri', en: 'Hoshin kanri', ru: 'Хосин канри',
    definition: 'Развёртывание стратегии/политики.',
    group: 'lean',
  },
  {
    id: 't-value-stream', en: 'Value stream', ru: 'Поток создания ценности',
    definition: 'Все шаги от сырья до клиента.',
    group: 'lean',
  },

  // ── Reliability / other ──────────────────────────────────────────────
  {
    id: 't-nines', en: 'Nines', ru: 'Девятки',
    definition: 'Разряды доступности (99.9% = «три девятки»).',
    group: 'reliability',
  },
  {
    id: 't-error-budget', en: 'Error budget', ru: 'Бюджет ошибок',
    definition: '1 − SLO.',
    group: 'reliability', related: ['t-sli-slo-sla'],
  },
  {
    id: 't-toil', en: 'Toil', ru: 'Рутина',
    definition: 'Ручная повторяющаяся работа без долгосрочной ценности.',
    group: 'reliability',
  },

  /* ═══════════════════════════════════════════════════════════════════════
   * Corpus section 6. The new groups (spc / inventory / optimization /
   * toc / finance / crossdisc) are kept separate: the distribution of §3 terms
   * over the old groups is pinned verbatim by a test, and appending there would
   * break the lock for no benefit. Definitions carry NO computed numbers (the
   * guard "the reference does not solve the problem"); numeric anchors live in
   * corpus.md §6 and in tests.
   * ═══════════════════════════════════════════════════════════════════════ */

  // ── SPC / process capability ──────────────────────────────────────────
  {
    id: 't-specification-limits', en: 'Specification limits (USL/LSL)', ru: 'Границы допуска',
    definition: 'Требования клиента или конструктора к изделию. Задаются ИЗВНЕ процесса и не имеют отношения к его контрольным пределам.',
    group: 'spc', related: ['t-control-limits', 't-capability-vs-performance'],
  },
  {
    id: 't-within-subgroup-variation', en: 'Within-subgroup (short-term) variation', ru: 'Внутригрупповая («короткая») вариация',
    definition: 'Разброс, оценённый по соседним точкам (через размах). Не видит дрейф между подгруппами.',
    group: 'spc', related: ['t-overall-variation', 't-moving-range'],
  },
  {
    id: 't-overall-variation', en: 'Overall (long-term) variation', ru: 'Общая («длинная») вариация',
    definition: 'Разброс по всем точкам сразу (обычное выборочное СКО). Включает и внутригрупповой шум, и дрейф между подгруппами.',
    group: 'spc', related: ['t-within-subgroup-variation', 't-capability-vs-performance'],
  },
  {
    id: 't-capability-vs-performance', en: 'Capability (Cp/Cpk) vs performance (Pp/Ppk)', ru: 'Способность против пригодности',
    definition: 'Одна и та же формула по разным сигмам: способность — по короткой, пригодность — по длинной. Разрыв между ними есть мера дрейфа процесса.',
    group: 'spc', related: ['t-within-subgroup-variation', 't-overall-variation', 't-process-stability'],
  },
  {
    id: 't-process-stability', en: 'Statistical control (stability)', ru: 'Статистическая управляемость (стабильность)',
    definition: 'Состояние, в котором на карте нет сигналов особых причин. Только для такого процесса прошлые показатели что-то обещают о будущем.',
    group: 'spc', related: ['t-common-cause', 't-special-cause', 't-capability-vs-performance'],
  },
  {
    id: 't-moving-range', en: 'Moving range (mR)', ru: 'Скользящий размах',
    definition: 'Модуль разности соседних наблюдений. Основа оценки короткой сигмы там, где подгрупп нет и точки идут по одной.',
    group: 'spc', related: ['t-control-chart', 't-within-subgroup-variation'],
  },
  {
    id: 't-arl', en: 'ARL (Average Run Length)', ru: 'Средняя длина серии до сигнала',
    definition: 'Среднее число точек до срабатывания карты. На стабильном процессе (ARL₀) показывает, как часто карта врёт; при сдвиге (ARL₁) — как быстро ловит.',
    group: 'spc', related: ['t-false-alarm', 't-run-rule', 't-control-chart'],
  },
  {
    id: 't-run-rule', en: 'Run rule / zone test', ru: 'Правило серий (зонный тест)',
    definition: 'Дополнительное правило детекции по расположению точек относительно зон в 1, 2 и 3 сигмы, а не только по выходу за предел.',
    group: 'spc', related: ['t-arl', 't-control-limits', 't-false-alarm'],
  },
  {
    id: 't-false-alarm', en: 'False alarm', ru: 'Ложная тревога',
    definition: 'Сигнал карты на процессе, где особой причины нет. Чем чувствительнее набор правил, тем чаще она приходит.',
    group: 'spc', related: ['t-arl', 't-run-rule', 't-tampering'],
  },
  {
    id: 't-multiplicity', en: 'Multiplicity of tests', ru: 'Множественность проверок',
    definition: 'Накопление шанса ложного вывода при многократном применении критерия. На длинном ряду «точка вышла за предел» перестаёт быть новостью сама по себе.',
    group: 'spc', related: ['t-false-alarm', 't-signal-vs-noise'],
  },

  // ── Inventory and replenishment ───────────────────────────────────────
  {
    id: 't-lead-time-demand', en: 'Lead time demand (DDLT)', ru: 'Спрос за срок поставки',
    definition: 'Суммарный спрос, который придётся закрыть из запаса, пока едет пополнение. Именно его разброс, а не разброс спроса за период, определяет страховой запас.',
    group: 'inventory', related: ['t-safety-stock-term', 't-reorder-point-term'],
  },
  {
    id: 't-safety-stock-term', en: 'Safety stock', ru: 'Страховой запас',
    definition: 'Запас сверх среднего спроса за срок поставки, купленный против разброса. Его размер задаёт выбранный уровень сервиса, а не «здравый смысл».',
    group: 'inventory', related: ['t-lead-time-demand', 't-cycle-service-level-term', 't-fill-rate-term'],
  },
  {
    id: 't-reorder-point-term', en: 'Reorder point (ROP)', ru: 'Точка перезаказа',
    definition: 'Уровень запаса, при достижении которого запускается пополнение. Складывается из среднего спроса за срок поставки и страхового запаса.',
    group: 'inventory', related: ['t-lead-time-demand', 't-continuous-review'],
  },
  {
    id: 't-cycle-service-level-term', en: 'Cycle service level (CSL)', ru: 'Цикловой уровень сервиса',
    definition: 'Вероятность НЕ уйти в дефицит за один цикл пополнения. От размера партии не зависит.',
    group: 'inventory', related: ['t-fill-rate-term', 't-expected-shortage'],
  },
  {
    id: 't-fill-rate-term', en: 'Fill rate', ru: 'Доля спроса из наличия',
    definition: 'Какая часть спроса отгружена сразу. В отличие от циклового сервиса зависит от размера партии: крупная партия «размазывает» одну и ту же нехватку по большему объёму.',
    group: 'inventory', related: ['t-cycle-service-level-term', 't-expected-shortage'],
  },
  {
    id: 't-expected-shortage', en: 'Expected shortage per cycle (ESC)', ru: 'Ожидаемая нехватка за цикл',
    definition: 'Сколько штук в среднем не хватит за один цикл пополнения. Мост между цикловым сервисом и долей спроса из наличия.',
    group: 'inventory', related: ['t-loss-function', 't-fill-rate-term'],
  },
  {
    id: 't-loss-function', en: 'Unit normal loss function', ru: 'Функция потерь стандартной нормали',
    definition: 'Ожидаемая нехватка в единицах сигмы как функция страхового запаса в сигмах. Инструмент, которым нехватка переводится в штуки.',
    group: 'inventory', related: ['t-expected-shortage', 't-fill-rate-term'],
  },
  {
    id: 't-continuous-review', en: 'Continuous review (Q,R)', ru: 'Непрерывный обзор',
    definition: 'Политика, в которой запас отслеживается постоянно и заказ фиксированного размера уходит при пересечении точки перезаказа.',
    group: 'inventory', related: ['t-periodic-review', 't-reorder-point-term'],
  },
  {
    id: 't-periodic-review', en: 'Periodic review (R,S)', ru: 'Периодический обзор',
    definition: 'Политика, в которой запас проверяется через равные промежутки и пополняется до целевого уровня. Горизонт риска здесь длиннее: интервал обзора плюс срок поставки.',
    group: 'inventory', related: ['t-continuous-review', 't-order-up-to-level'],
  },
  {
    id: 't-order-up-to-level', en: 'Order-up-to level (base stock)', ru: 'Целевой уровень запаса',
    definition: 'Уровень, до которого пополняют при периодическом обзоре. Заказ переменный, целевой уровень постоянный — зеркало политики фиксированной партии.',
    group: 'inventory', related: ['t-periodic-review'],
  },
  {
    id: 't-eoq-term', en: 'Economic order quantity (EOQ)', ru: 'Экономичный размер заказа',
    definition: 'Размер партии, уравновешивающий затраты на заказ и на хранение. Кривая суммарных затрат около оптимума очень плоская.',
    group: 'inventory', related: ['t-u-curve', 't-batching'],
  },
  {
    id: 't-stockout', en: 'Stockout', ru: 'Дефицит (отсутствие на складе)',
    definition: 'Событие, когда спрос пришёл, а запаса нет. Считать его можно по циклам или по объёму — и это разные метрики с разными ответами.',
    group: 'inventory', related: ['t-cycle-service-level-term', 't-fill-rate-term'],
  },

  // ── Optimization / LP ─────────────────────────────────────────────────
  {
    id: 't-simplex', en: 'Simplex method', ru: 'Симплекс-метод',
    definition: 'Алгоритм перебора вершин допустимого многогранника с улучшением цели на каждом шаге.',
    group: 'optimization', related: ['t-vertex', 't-basis', 't-degeneracy'],
  },
  {
    id: 't-objective-function', en: 'Objective function', ru: 'Целевая функция',
    definition: 'Линейная комбинация переменных решения, которую максимизируют или минимизируют.',
    group: 'optimization', related: ['t-decision-variable', 't-feasible-region'],
  },
  {
    id: 't-decision-variable', en: 'Decision variable', ru: 'Переменная решения',
    definition: 'То, чем управляют: сколько чего производить, куда сколько везти. Всё остальное в модели — данные.',
    group: 'optimization', related: ['t-objective-function', 't-feasible-region'],
  },
  {
    id: 't-feasible-region', en: 'Feasible region', ru: 'Допустимая область',
    definition: 'Множество планов, удовлетворяющих всем ограничениям. У линейной задачи это выпуклый многогранник.',
    group: 'optimization', related: ['t-vertex', 't-decision-variable'],
  },
  {
    id: 't-vertex', en: 'Vertex (extreme point)', ru: 'Вершина допустимой области',
    definition: 'Угловая точка многогранника. Если у линейной задачи есть оптимум, он достигается в вершине.',
    group: 'optimization', related: ['t-feasible-region', 't-simplex'],
  },
  {
    id: 't-basis', en: 'Basis', ru: 'Базис',
    definition: 'Набор переменных, которым отвечает текущая вершина. Смена базиса — шаг симплекса и одновременно граница действия теневых цен.',
    group: 'optimization', related: ['t-simplex', 't-allowable-range', 't-degeneracy'],
  },
  {
    id: 't-slack-variable', en: 'Slack variable', ru: 'Слабая переменная',
    definition: 'Неиспользованный остаток ресурса, добавленный в модель, чтобы неравенство стало равенством.',
    group: 'optimization', related: ['t-binding-constraint', 't-basis'],
  },
  {
    id: 't-binding-constraint', en: 'Binding (active) constraint', ru: 'Активное (упирающееся) ограничение',
    definition: 'Ограничение, израсходованное полностью. Только у него теневая цена может быть ненулевой.',
    group: 'optimization', related: ['t-slack-variable', 't-shadow-price', 't-complementary-slackness'],
  },
  {
    id: 't-shadow-price', en: 'Shadow price (dual value)', ru: 'Теневая цена',
    definition: 'Прирост оптимума на единицу ресурса. Это производная, а не «важность»: она локальна и действует только внутри своего диапазона.',
    group: 'optimization', related: ['t-binding-constraint', 't-allowable-range', 't-duality'],
  },
  {
    id: 't-reduced-cost', en: 'Reduced cost', ru: 'Приведённая стоимость',
    definition: 'Вклад переменной за вычетом стоимости съеденных ею ресурсов в теневых ценах. Показывает, насколько переменная «не дотягивает» до включения в план.',
    group: 'optimization', related: ['t-shadow-price', 't-duality'],
  },
  {
    id: 't-duality', en: 'Duality', ru: 'Двойственность',
    definition: 'Каждой задаче распределения ресурсов отвечает задача их оценки; в оптимуме значения обеих совпадают.',
    group: 'optimization', related: ['t-shadow-price', 't-complementary-slackness'],
  },
  {
    id: 't-complementary-slackness', en: 'Complementary slackness', ru: 'Комплементарная нежёсткость',
    definition: 'У ограничения либо есть неизрасходованный запас, либо есть цена — но не то и другое сразу.',
    group: 'optimization', related: ['t-duality', 't-binding-constraint', 't-slack-variable'],
  },
  {
    id: 't-allowable-range', en: 'Allowable increase / decrease (RHS ranging)', ru: 'Диапазон правой части',
    definition: 'Интервал изменения доступного ресурса, на котором базис не меняется и теневая цена остаётся прежней.',
    group: 'optimization', related: ['t-shadow-price', 't-basis'],
  },
  {
    id: 't-degeneracy', en: 'Degeneracy', ru: 'Вырожденность',
    definition: 'Одна вершина отвечает нескольким базисам. Теневые цены перестают быть единственными, а диапазон их действия может схлопнуться в точку.',
    group: 'optimization', related: ['t-basis', 't-allowable-range', 't-simplex'],
  },
  {
    id: 't-unbounded', en: 'Unbounded problem', ru: 'Неограниченная задача',
    definition: 'Цель растёт без предела: в модели забыто ограничение. Диагноз модели, а не ответ на вопрос.',
    group: 'optimization', related: ['t-feasible-region', 't-infeasible'],
  },
  {
    id: 't-infeasible', en: 'Infeasible problem', ru: 'Несовместная задача',
    definition: 'Ограничения противоречат друг другу и допустимых планов нет. Тоже диагноз модели, а не свойство мира.',
    group: 'optimization', related: ['t-feasible-region', 't-unbounded'],
  },
  {
    id: 't-lp-relaxation', en: 'LP relaxation', ru: 'ЛП-релаксация',
    definition: 'Снятие требования целочисленности. Даёт границу для целочисленного оптимума, которую округление вниз не достигает.',
    group: 'optimization', related: ['t-feasible-region', 't-vertex'],
  },

  // ── Theory of Constraints (procedure) ─────────────────────────────────
  {
    id: 't-poogi', en: 'POOGI (process of ongoing improvement)', ru: 'Процесс непрерывного улучшения',
    definition: 'Пять фокусирующих шагов, замкнутых в цикл: найти ограничение, выжать, подчинить, расширить, вернуться к началу.',
    group: 'toc', related: ['t-exploit', 't-subordinate', 't-elevate', 't-inertia'],
  },
  {
    id: 't-ccr', en: 'Capacity-constrained resource (CCR)', ru: 'Ресурс, ограничивающий мощность',
    definition: 'Ресурс, чья эффективная мощность ниже спроса на неё. Определяется с учётом заходов, готовности и брака ниже по потоку, а не по самому медленному темпу.',
    group: 'toc', related: ['t-bottleneck', 't-constraint', 't-protective-capacity'],
  },
  {
    id: 't-exploit', en: 'Exploit the constraint', ru: 'Выжать ограничение',
    definition: 'Взять максимум с ограничения без вложений: убрать простои, брак и работу, которая ему не нужна. Тот же приём на не-ограничении прироста не даёт.',
    group: 'toc', related: ['t-poogi', 't-ccr'],
  },
  {
    id: 't-subordinate', en: 'Subordinate to the constraint', ru: 'Подчинить ограничению',
    definition: 'Заставить остальную систему работать в темпе ограничения. Прохода это не добавляет — оно убирает запасы и делает срок предсказуемым.',
    group: 'toc', related: ['t-poogi', 't-drum-buffer-rope', 't-conwip'],
  },
  {
    id: 't-elevate', en: 'Elevate the constraint', ru: 'Расширить ограничение',
    definition: 'Добавить ограничению мощности за деньги. Прирост линеен только до момента, когда ограничение переезжает на следующий предел.',
    group: 'toc', related: ['t-poogi', 't-constraint-migration'],
  },
  {
    id: 't-constraint-migration', en: 'Constraint migration', ru: 'Переезд ограничения',
    definition: 'Смена того, что лимитирует систему, после расширения прежнего ограничения. Мощность, купленная сверх точки переезда, прохода не приносит.',
    group: 'toc', related: ['t-elevate', 't-ccr'],
  },
  {
    id: 't-inertia', en: 'Inertia (step five warning)', ru: 'Инерция',
    definition: 'Правила, оставшиеся от прошлого ограничения. Верёвка, не перевязанная после расширения, душит новую мощность старым темпом.',
    group: 'toc', related: ['t-poogi', 't-elevate', 't-drum-buffer-rope'],
  },
  {
    id: 't-protective-capacity', en: 'Protective capacity', ru: 'Защитная мощность',
    definition: 'Избыток мощности на не-ограничениях, за счёт которого буфер восстанавливается после сбоя. Подчинение «под ноль» убивает её и делает буфер одноразовым.',
    group: 'toc', related: ['t-ccr', 't-buffer-hours', 't-buffer'],
  },
  {
    id: 't-buffer-hours', en: 'Time buffer', ru: 'Буфер во времени',
    definition: 'Размер буфера, выраженный в часах работы ограничения, а не в штуках. Сравнивать длительность сбоя со штуками нельзя.',
    group: 'toc', related: ['t-buffer', 't-protective-capacity', 't-drum-buffer-rope'],
  },
  {
    id: 't-product-mix', en: 'Product mix problem', ru: 'Задача продуктового микса',
    definition: 'Что и сколько выпускать при ограниченных ресурсах. Ранг задаёт проход на единицу ограничения, а не маржа продукта.',
    group: 'toc', related: ['t-ccr', 't-truly-variable-costs'],
  },
  {
    id: 't-truly-variable-costs', en: 'Truly variable costs (TVC)', ru: 'Полностью переменные затраты',
    definition: 'Затраты, растущие ровно с каждой проданной единицей (обычно материалы). Всё, что не растёт поштучно, в учёте прохода относится к операционным расходам.',
    group: 'toc', related: ['t-product-mix', 't-operating-expense-term'],
  },
  {
    id: 't-operating-expense-term', en: 'Operating expense (OE)', ru: 'Операционные расходы',
    definition: 'Деньги, которые система тратит, превращая связанные средства в проход. В учёте прохода не распределяются по продуктам.',
    group: 'toc', related: ['t-truly-variable-costs', 't-product-mix'],
  },

  // ── Operations finance ────────────────────────────────────────────────
  {
    id: 't-discounting', en: 'Discounting / time value of money', ru: 'Дисконтирование',
    definition: 'Приведение будущих денег к сегодняшним. Ставка отражает и альтернативу вложения, и риск.',
    group: 'finance', related: ['t-annuity', 't-equivalent-annual-cost'],
  },
  {
    id: 't-annuity', en: 'Annuity factor', ru: 'Аннуитетный фактор',
    definition: 'Приведённая стоимость единичного платежа, повторяющегося заданное число периодов. Переводит поток в сумму и обратно.',
    group: 'finance', related: ['t-discounting', 't-equivalent-annual-cost'],
  },
  {
    id: 't-equivalent-annual-cost', en: 'Equivalent annual cost (EAC)', ru: 'Эквивалентные годовые затраты',
    definition: 'Годовой платёж, равноценный всем затратам варианта. Единственный корректный способ сравнить варианты с РАЗНЫМИ сроками службы.',
    group: 'finance', related: ['t-annuity', 't-capex-opex'],
  },
  {
    id: 't-capex-opex', en: 'Capex vs opex', ru: 'Капитальные против операционных затрат',
    definition: 'Заплатить сразу за долгий срок или платить по мере пользования. Выбор между ними решается не бухгалтерией, а сравнением равноценных годовых платежей.',
    group: 'finance', related: ['t-equivalent-annual-cost', 't-discounting'],
  },
  {
    id: 't-payback-term', en: 'Payback period', ru: 'Срок окупаемости',
    definition: 'Момент, когда накопленный поток становится неотрицательным. Слеп ко всему, что происходит после него.',
    group: 'finance', related: ['t-discounting'],
  },
  {
    id: 't-practical-capacity', en: 'Practical capacity', ru: 'Практическая мощность',
    definition: 'Время, которое ресурс реально может отработать, за вычетом перерывов, обучения и обслуживания. Оценивается долей от теоретической — это цеховая эвристика, требующая обоснования.',
    group: 'finance', related: ['t-capacity-cost-rate', 't-cost-of-unused-capacity'],
  },
  {
    id: 't-capacity-cost-rate', en: 'Capacity cost rate', ru: 'Ставка стоимости мощности',
    definition: 'Стоимость единицы времени ресурса, посчитанная делением его затрат на ПРАКТИЧЕСКУЮ мощность, а не на фактически отработанное время.',
    group: 'finance', related: ['t-practical-capacity', 't-cost-of-unused-capacity', 't-absorption-costing'],
  },
  {
    id: 't-cost-of-unused-capacity', en: 'Cost of unused capacity', ru: 'Стоимость неиспользованной мощности',
    definition: 'Деньги за простой, показанные ОТДЕЛЬНОЙ строкой. Именно её классическое распределение затрат прячет внутри себестоимости продуктов.',
    group: 'finance', related: ['t-capacity-cost-rate', 't-absorption-costing'],
  },
  {
    id: 't-absorption-costing', en: 'Absorption costing', ru: 'Распределение накладных на продукт',
    definition: 'Подход, при котором все накладные разносятся по выпуску. Побочный эффект: при падении объёма себестоимость единицы растёт сама собой.',
    group: 'finance', related: ['t-cost-of-unused-capacity', 't-capacity-cost-rate'],
  },
  {
    id: 't-working-capital', en: 'Working capital', ru: 'Оборотный капитал',
    definition: 'Деньги, застрявшие в запасах и дебиторке за вычетом отсрочки поставщиков. Прямо пропорционален длине денежного цикла.',
    group: 'finance', related: ['t-dio-dso-dpo', 't-frozen-capital'],
  },
  {
    id: 't-dio-dso-dpo', en: 'DIO / DSO / DPO', ru: 'Дни запаса / дебиторки / кредиторки',
    definition: 'Три слагаемых денежного цикла. Считаются по РАЗНЫМ знаменателям: запасы и кредиторка — по себестоимости, дебиторка — по выручке.',
    group: 'finance', related: ['t-working-capital'],
  },
  {
    id: 't-frozen-capital', en: 'Capital frozen in flow', ru: 'Капитал, замороженный в потоке',
    definition: 'Стоимость незавершённой работы, вытекающая из закона Литтла. Сокращение времени в системе высвобождает её деньгами.',
    group: 'finance', related: ['t-working-capital', 't-littles-law', 't-wip'],
  },

  // ── Cross-discipline joints ───────────────────────────────────────────
  {
    id: 't-lens', en: 'Disciplinary lens', ru: 'Оптика дисциплины',
    definition: 'Набор правил одной дисциплины, применённый к вопросу целиком. Каждая оптика видит часть и молчит об остальном.',
    group: 'crossdisc', related: ['t-cost-of-one-lens'],
  },
  {
    id: 't-cost-of-one-lens', en: 'Cost of a single lens', ru: 'Цена одной оптики',
    definition: 'Насколько ответ, полученный одной дисциплиной, хуже экономически оптимального. Измеряется деньгами, а не спором.',
    group: 'crossdisc', related: ['t-lens'],
  },
  {
    id: 't-bias-vs-noise', en: 'Bias vs noise', ru: 'Смещение против шума',
    definition: 'Две разные болезни прогноза. Шум лечится запасом, смещение — калибровкой: запас против смещения просто проедается.',
    group: 'crossdisc', related: ['t-forecast-horizon'],
  },
  {
    id: 't-forecast-horizon', en: 'Forecast horizon', ru: 'Горизонт прогноза',
    definition: 'Срок, на который делается прогноз для пополнения. Обязан равняться фактическому сроку поставки, иначе промах умножается на весь спрос.',
    group: 'crossdisc', related: ['t-bias-vs-noise', 't-lead-time-demand'],
  },
  {
    id: 't-capacity-vs-inventory', en: 'Capacity vs inventory buffering', ru: 'Буферизация мощностью против запаса',
    definition: 'Одну и ту же неопределённость можно гасить запасом или мощностью. Мощность бьёт по сроку поставки, а срок входит в запас дважды — средним и разбросом.',
    group: 'crossdisc', related: ['t-buffer', 't-capacity-vs-inventory-price'],
  },
  {
    id: 't-capacity-vs-inventory-price', en: 'Prices decide the ranking', ru: 'Ранг решают цены',
    definition: 'Какая интервенция лучше, определяют не физика системы, а соотношение цен. Смена цен переворачивает порядок вариантов.',
    group: 'crossdisc', related: ['t-capacity-vs-inventory', 't-cost-of-one-lens'],
  },

  // ── Corpus section 7: queue discipline and synchronization ────────────
  {
    id: 't-job-class', en: 'Job class', ru: 'Класс заявок',
    definition: 'Подмножество заявок с общим приоритетом и, возможно, своим временем обслуживания. Классы делят один и тот же сервер, поэтому их загрузки складываются. Класс может идти и своим маршрутом: у связи бывает своя доля для типа заявки вместо общей (С4).',
    group: 'discipline', related: ['t-priority-discipline', 't-utilization'],
  },
  {
    id: 't-priority-discipline', en: 'Priority discipline', ru: 'Приоритетная дисциплина',
    definition: 'Правило выбора следующей заявки не по порядку прихода, а по классу. Меняет РАСПРЕДЕЛЕНИЕ ожидания между классами, но не суммарную работу сервера.',
    group: 'discipline', related: ['t-job-class', 't-preemption', 't-class-starvation'],
  },
  {
    id: 't-preemption', en: 'Preemption (preemptive-resume)', ru: 'Вытеснение с продолжением',
    definition: 'Приход более приоритетной заявки прерывает текущее обслуживание, а прерванная позже дорабатывает ОСТАТОК, а не начинает заново.',
    group: 'discipline', related: ['t-priority-discipline', 't-job-class'],
  },
  {
    id: 't-class-starvation', en: 'Class starvation', ru: 'Голодание класса',
    definition: 'Низший класс ждёт неограниченно долго, когда суммарная загрузка старших классов подходит к единице — даже если система в целом ещё не перегружена.',
    group: 'discipline', related: ['t-priority-discipline', 't-starvation', 't-utilization'],
  },
  {
    id: 't-fork-join', en: 'Fork-join', ru: 'Разветвление и сборка',
    definition: 'Заявка делится на параллельные ветви, а дальше идёт только когда ветви собраны обратно. Время сборки задаёт самая медленная ветвь, а не средняя.',
    group: 'discipline', related: ['t-join-barrier', 't-orphan-branch'],
  },
  {
    id: 't-join-barrier', en: 'Join barrier', ru: 'Барьер сборки',
    definition: 'Точка ожидания, где ветви разветвлённой заявки соединяются. Частичный барьер отпускает заявку, собрав m ветвей из k.',
    group: 'discipline', related: ['t-fork-join', 't-orphan-branch'],
  },
  {
    id: 't-orphan-branch', en: 'Orphan branch', ru: 'Осиротевшая ветвь',
    definition: 'Ветвь, пришедшая к уже пройденному частичному барьеру. Её работа потрачена, а результат не нужен — цена ускорения сборки.',
    group: 'discipline', related: ['t-join-barrier', 't-fork-join'],
  },
  {
    id: 't-loss-system', en: 'Loss system (finite capacity)', ru: 'Система с потерями',
    definition: 'Система с конечной ёмкостью: при полном буфере заявка не встаёт в очередь, а теряется. Остаётся стабильной и когда приход превышает мощность.',
    group: 'discipline', related: ['t-buffer', 't-blocking', 't-loss-vs-wait'],
  },
  {
    id: 't-loss-vs-wait', en: 'Loss versus waiting', ru: 'Потеря против ожидания',
    definition: 'Размер буфера обменивает отказы на ожидание и обратно. Пропускную способность этот обмен не меняет — её задаёт мощность.',
    group: 'discipline', related: ['t-loss-system', 't-buffer'],
  },

  // ── Distributed systems (retries and message queues) ──────────────────
  {
    id: 't-dead-letter-queue', en: 'Dead-letter queue (DLQ)', ru: 'Мёртвая очередь',
    definition: 'Отдельная очередь для сообщений, которые не удалось обработать за отведённое число попыток. Изолятор для разбора, а не мусорка.',
    group: 'distsys', related: ['t-retry-load', 't-max-receive-count'],
  },
  {
    id: 't-max-receive-count', en: 'Max receive count / max attempts', ru: 'Лимит попыток',
    definition: 'Сколько раз сообщение может быть получено на обработку до ухода в мёртвую очередь. Слишком низкий лимит отправляет туда то, что починилось бы повтором.',
    group: 'distsys', related: ['t-dead-letter-queue', 't-retry-load'],
  },
  {
    id: 't-retry-load', en: 'Retries are load', ru: 'Повторы как нагрузка',
    definition: 'Каждый повтор — ещё одно обращение к тому же серверу. Фактическая интенсивность равна номинальной, умноженной на среднее число попыток.',
    group: 'distsys', related: ['t-dead-letter-queue', 't-backoff-jitter', 't-utilization'],
  },
  {
    id: 't-backoff-jitter', en: 'Exponential backoff and jitter', ru: 'Экспоненциальная выдержка и джиттер',
    definition: 'Пауза перед повтором растёт геометрически и размывается случайно, чтобы клиенты, отказавшие одновременно, не вернулись одновременно.',
    group: 'distsys', related: ['t-retry-load', 't-variability'],
  },

  // ── Stochastic processes ─────────────────────────────────────────────
  {
    id: 't-markov-chain', en: 'Markov chain', ru: 'Цепь Маркова',
    definition: 'Процесс, у которого вероятность следующего состояния зависит только от текущего, а не от истории пути в него.',
    group: 'stochastic', related: ['t-transition-matrix', 't-stationary-distribution'],
  },
  {
    id: 't-transition-matrix', en: 'Transition matrix', ru: 'Матрица переходов',
    definition: 'Таблица вероятностей перехода из состояния в состояние. Каждая строка суммируется в единицу — иначе это не вероятности.',
    group: 'stochastic', related: ['t-markov-chain', 't-stationary-distribution'],
  },
  {
    id: 't-stationary-distribution', en: 'Stationary distribution', ru: 'Стационарное распределение',
    definition: 'Доли времени, которые цепь проводит в каждом состоянии в долгом прогоне. Существует и единственно у конечной НЕПРИВОДИМОЙ цепи; апериодичность нужна не для этого, а для сходимости степеней матрицы переходов к π.',
    group: 'stochastic', related: ['t-markov-chain', 't-transition-matrix', 't-steady-state'],
  },

  // ── Delay nodes and transit (corpus section 8) ───────────────────────
  {
    id: 't-delay-node', en: 'Delay node (transit)', ru: 'Узел-задержка (транзит)',
    definition: 'Узел, где заявка проводит время, но приборов ровно столько, сколько нужно: обслуживание начинается сразу. Очереди в нём нет, и загрузка не определена. Это верно без рейса и без вместимости места: с ними появляется ожидание отправления и отказы входу (см. «Рейс»).',
    group: 'delay', related: ['t-infinite-server', 't-in-transit', 't-utilization', 't-blocking'],
  },
  {
    id: 't-infinite-server', en: 'Infinite-server node (M/G/∞)', ru: 'Узел с бесконечным числом приборов (M/G/∞)',
    definition: 'Модель узла, где прибор находится для каждой вошедшей заявки. Среднее число в системе равно интенсивности входа на среднее время, ожидание тождественно ноль.',
    group: 'delay', related: ['t-delay-node', 't-insensitivity', 't-in-transit'],
  },
  {
    id: 't-in-transit', en: 'Number in transit', ru: 'Число в пути',
    definition: 'Сколько заявок одновременно находится на участке-задержке. Это WIP участка, а не очередь: растёт линейно по интенсивности входа, а не взрывообразно у предела мощности — пока у места нет вместимости (с ней рост упирается в потолок, лишнее — в отказы).',
    group: 'delay', related: ['t-delay-node', 't-wip', 't-littles-law', 't-infinite-server'],
  },
  {
    id: 't-insensitivity', en: 'Insensitivity to the service-time distribution', ru: 'Нечувствительность к форме распределения',
    definition: 'Свойство M/G/∞: ответ зависит ТОЛЬКО от среднего времени и не зависит от формы его распределения. Разброс здесь не создаёт ожидания, потому что ожидания нет вовсе.',
    group: 'delay', related: ['t-infinite-server', 't-variability', 't-delay-node'],
  },
  {
    id: 't-trip-batch', en: 'Trip (dispatch batch on a road)', ru: 'Рейс (партия на дороге)',
    definition: 'Заявки копятся у дороги, пока не наберётся партия, не выйдет срок от первой или не наступит отправление по расписанию; партия уходит целиком. Ожидание рейса — настоящее ожидание, которого у дороги без рейса нет.',
    group: 'delay', related: ['t-delay-node', 't-batching', 't-in-transit'],
  },
  // ── Tool mechanisms — corpus section 9. Every term is an engine mechanism
  //    (anchored in engine-coverage.test.ts), not a textbook retelling.
  {
    id: 't-wait-cause', en: 'Wait cause (off shift / all busy / blocked / asset / other)', ru: 'Причина ожидания',
    definition: 'Площадь очереди шага, разделённая по причине: «нет в смене» — никого с навыком сейчас нет в смене; «все заняты» — в смене есть, свободных рук нет; «заблокировано» — готовое некуда отдать (только у станции со своими приборами); «ждут место/прибор» — руки свободны, а совместного ресурса (кабинет, подъёмник, стол) нет (только у шага с needs: лекарство — ресурс, а не найм); «прочее» — руки свободны, а заявка ждёт (редко: миг раздачи). При «ждать своего» причина — по СВОЕМУ человеку: он вне смены — «нет в смене», занят — «все заняты», даже если соседи свободны. «Нет в смене» — это «не те часы», а не «мало людей».',
    group: 'mechanisms', related: ['t-staffing-schedule', 't-dedicated-assignment', 't-blocking', 't-utilization'],
  },
  {
    id: 't-staffing-schedule', en: 'Staffing schedule c(t)', ru: 'Расписание смен',
    definition: 'Число людей по ступеням времени: ступень действует до момента «до», с периодом (сутки, неделя) расписание повторяется, без периода после последней ступени людей нет никогда. Начатая работа в конце смены дорабатывается.',
    group: 'mechanisms', related: ['t-wait-cause', 't-presence-probability', 't-on-call', 't-presence-block'],
  },
  {
    id: 't-percentile', en: 'Percentile (p95 lead time)', ru: 'Перцентиль (p95 времени прохода)',
    definition: 'p95 — время, которое не превышают 95 заявок из ста: граница хвоста, а не «типичное» время. Считается по заявкам целиком; p95 отдельных шагов не складываются и не усредняются в p95 целого.',
    group: 'mechanisms', related: ['t-lead-time', 't-variability'],
  },
  {
    id: 't-patience', en: 'Patience (abandonment)', ru: 'Терпение (уход из очереди)',
    definition: 'Сколько заявка готова ждать — общий запас на всю её жизнь в сети: тратится в очередях всех шагов, в блокировке на выходе и в паузе перед повтором (не тратится, пока запуск держит правило). Запас кончился — заявка уходит из ближайшей очереди, даже если первый шаг уже прошла; пока её обслуживают, не уходит. Перегрузку такая система платит не бесконечной очередью, а потерей заявок.',
    group: 'mechanisms', related: ['t-loss-system', 't-loss-vs-wait'],
  },
  {
    id: 't-presence-probability', en: 'Presence probability', ru: 'Вероятность «на месте»',
    definition: 'Доля в (0; 1]: на каждой ступени смены разыгрывается, вышел ли человек (болеет, отпросился, на выезде). Ноль — это не «на месте с вероятностью 0», а «не в смене».',
    group: 'mechanisms', related: ['t-staffing-schedule', 't-presence-block', 't-on-call'],
  },
  {
    id: 't-on-call', en: 'On-call duty', ru: 'Дежурство «по звонку»',
    definition: 'Вне смены человек берёт работу с задержкой отклика (доехать, подключиться); пока работа идёт подряд, новые задержки не платит, освободился — следующий вызов снова с откликом. Отклик входит во время работы этой заявки.',
    group: 'mechanisms', related: ['t-staffing-schedule', 't-presence-probability'],
  },
  {
    id: 't-presence-block', en: 'Presence connectedness (absence in a row)', ru: 'Связность присутствия',
    definition: 'Одно случайное решение «вышел ли» на блок времени (сутки): отсутствие идёт подряд — «не вышел сегодня», а не разыгрывается заново на каждой ступени смены (при часовых ступенях — «мигает» каждый час). Средняя доля «на месте» та же, а ожидание больше: розыгрыш на каждой ступени — оптимистичная оценка ожидания.',
    group: 'mechanisms', related: ['t-presence-probability', 't-staffing-schedule'],
  },
  {
    id: 't-dedicated-assignment', en: 'Work dispatch: any free / by list / dedicated owner', ru: 'Раздача работы и закрепление за исполнителем',
    definition: 'Как работа шага делится между людьми: любой свободный (по умолчанию), по списку (сначала первые в списке) или «ждать своего» — заявка получает своего человека по долям и ждёт именно его, даже если другие свободны. Закрепление — обратный пулинг: общая очередь распадается на отдельные.',
    group: 'mechanisms', related: ['t-pooling', 't-wait-cause'],
  },
  {
    id: 't-processor-sharing', en: 'Processor sharing (multitasking)', ru: 'Многозадачность (деление внимания)',
    definition: 'Человек ведёт несколько дел сразу и делит между ними скорость: пять клиентов — каждому пятая часть внимания. Мощности не создаёт: меняет, кому достаётся ожидание. Подхват дела в занятые руки может стоить времени (цена переключения).',
    group: 'mechanisms', related: ['t-utilization', 't-wip'],
  },
  {
    id: 't-backtest', en: 'Backtest (check against the past)', ru: 'Проверка модели на прошлом',
    definition: 'Журнал за период даёт наблюдённое, модель на том же окне — предсказанное; по каждому показателю (время прохода p50/p95, ожидание и работа по шагам, поток) — «совпало» или нет, в конце доля совпавших: «похоже / частично / не похоже» (или «нечего сверять», если в счёт не идёт ни одна строка; строка, где в журнале меньше 20 наблюдений, показана, но в счёт не идёт). «Работа на шаге» сравнивает журнал с ЗАДАННЫМ параметром модели — снят с того же журнала, значит совпадёт сама собой; неверную схему ловят ожидание и время прохода. Совпадение на прошлом не доказывает прогноз изменений.',
    group: 'mechanisms', related: ['t-calibration'],
  },
  {
    id: 't-calibration', en: 'Calibration to measurement', ru: 'Калибровка по замеру',
    definition: 'Подгонка модели к замеру, где двигаются ТОЛЬКО допущения (числа с меткой «условно»/«интервью» и вилкой), и только внутри вилки; замер не трогается. Нет совпадения в вилке — это ответ («осталось расхождение»), а не повод расширить вилку.',
    group: 'mechanisms', related: ['t-backtest'],
  },
  // "Money on findings" used to lead to a single phrase in t-cost-of-delay — it has its own card based on findings-money.ts
  {
    id: 't-findings-money', en: 'Money on findings', ru: 'Деньги на находках',
    definition: 'Цена того, что нашёл прогон, в неделю — по ценам, которые задал человек: ожидание (цена часа ожидания × среднее число ждущих, с разбивкой той же суммы по причинам ожидания), потерянные заявки (отброшены, в DLQ, ушли не дождавшись) × цена потери, заявки с меткой пропуска × цена метки. Сумма считается в каждой репликации — отсюда вилка [от; до] (95% ДИ); при одной репликации разброс неизвестен, вилки нет. Это цена находок при заданных ценах, а не прибыль бизнеса.',
    group: 'mechanisms', related: ['t-cost-of-delay', 't-wait-cause', 't-loss-vs-wait'],
  },
  // Corpus section 11: process mechanics. A SEPARATE group for the same reason as the section 6–9 groups.
  {
    id: 't-service-pace', en: 'Service pace by time of day', ru: 'Темп шага по времени суток',
    definition: 'Множитель длительности работы по ступеням времени суток («к вечеру приём дольше»). Берётся по моменту НАЧАЛА работы; за последней ступенью темп обычный (а не ноль, как у смен). Продолженная после вытеснения заявка второй раз не умножается, перезапущенная — умножается заново.',
    group: 'process', related: ['t-staffing-schedule', 't-preemptive-repeat'],
  },
  {
    id: 't-closed-calendar', en: 'Calendar: closed days and holidays', ru: 'Календарь: праздник, закрытый день',
    definition: 'Закрытые дни и интервалы поверх недельного профиля: в закрытое время приходов нет и людей нет ни на одном шаге и ни у кого из пула; начатая работа доигрывается. Заявки, которые пришли бы в праздник, ВЫБРАСЫВАЮТСЯ, а не переносятся на следующий день.',
    group: 'process', related: ['t-staffing-schedule', 't-shift-break', 't-finish-queue'],
  },
  {
    id: 't-shift-break', en: 'Break within a shift (lunch)', ru: 'Перерыв в смене (обед)',
    definition: 'Перерыв [от, до) внутри смены одной записью: на это время в смене остаётся заданное число людей (по умолчанию никого). Строго то же, что ручное дробление ступеней смены, — без записи прогон тот же до бита.',
    group: 'process', related: ['t-staffing-schedule', 't-closed-calendar'],
  },
  {
    id: 't-finish-queue', en: 'Finish the queue after the shift', ru: 'Доработка очереди после смены',
    definition: 'Когда смена кончается, а очередь есть, уходящие остаются и разбирают её (в том числе пришедших, пока они на месте); разобрав, уходят. Их время входит в мощность — знаменатель загрузки. Только у шага со своими людьми и сменами или календарём.',
    group: 'process', related: ['t-staffing-schedule', 't-closed-calendar'],
  },
  {
    id: 't-preemptive-repeat', en: 'Preemptive-repeat (identical)', ru: 'Вытеснение с перезапуском',
    definition: 'Прерванная заявка начинает ту же работу ЗАНОВО: сделанная часть попытки выброшена, объём работы принадлежит заявке, а не попытке. В отличие от дозавершения, прибор тратит на прерываемую заявку больше своей работы — тем больше, чем длиннее работа и чаще прерывания.',
    group: 'process', related: ['t-preemption-setup', 't-service-pace'],
  },
  {
    id: 't-preemption-setup', en: 'Setup on return after preemption', ru: 'Переналадка за возврат на прибор',
    definition: 'Время, которое прерванная заявка платит при КАЖДОМ возврате на прибор — и при дозавершении, и при перезапуске («заново вникнуть», «снова поставить машину на подъёмник»). Это не переналадка между видами работ (партия, смена продукта) — той физики в движке нет.',
    group: 'process', related: ['t-preemptive-repeat', 't-setup-time-changeover'],
  },
  {
    id: 't-shared-asset', en: 'Shared asset (room, machine, lift)', ru: 'Совместный ресурс (кабинет, станок, подъёмник)',
    definition: 'Ресурс, который шаг требует ВМЕСТЕ с исполнителем: приём — врач и кабинет, ремонт — мастер и подъёмник. Ёмкость — сколько заявок ресурс держит сразу; один ресурс могут требовать несколько шагов. Если кабинетов меньше, чем врачей, очередь копится по кабинетам.',
    group: 'process', related: ['t-atomic-seizure', 't-asset-failure'],
  },
  {
    id: 't-atomic-seizure', en: 'Atomic seizure of a resource set', ru: 'Атомарный захват набора',
    definition: 'Работа начинается, только когда свободно ВСЁ: исполнитель и по единице каждого ресурса набора; набор держится до ухода с узла (и в блокировке выхода) и отдаётся разом. «Держу одно, жду другое» не бывает — значит, не бывает и дедлока захвата.',
    group: 'process', related: ['t-shared-asset'],
  },
  {
    id: 't-asset-failure', en: 'Asset breakdown (MTBF / MTTR)', ru: 'Поломка ресурса',
    definition: 'Ресурс ломается по своим часам (MTBF — среднее время работы между поломками) и чинится (MTTR — среднее время ремонта); ломается и простаивающий. Сломанный новую работу не берёт, начатая замирает и дозавершается после ремонта с места остановки — исполнитель и место заняты весь ремонт.',
    group: 'process', related: ['t-shared-asset', 't-planned-maintenance'],
  },
  {
    id: 't-planned-maintenance', en: 'Planned maintenance window', ru: 'Плановое обслуживание ресурса',
    definition: 'Окна по циклу, в которые ресурс новую работу не берёт; начатую доделывают, потом обслуживают (тот же закон, что у конца смены). Часы поломок в окне идут как обычно.',
    group: 'process', related: ['t-asset-failure', 't-shared-asset'],
  },
];
