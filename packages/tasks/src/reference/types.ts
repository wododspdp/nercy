/**
 * Типы расширенного справочника (Ф17). Данные наполняются СТРОГО из
 * docs/reference/corpus.md — НЕ из памяти LLM. Несверенное → verify: true.
 * Бенчмарк: либо {year + sourceId}, либо contextDependent — это проверяется тестом.
 */

/** Категории метрик (раздел 1 корпуса). */
export const METRIC_CATEGORIES = [
  'flow', 'queue', 'quality', 'reliability', 'supply-chain',
  'forecasting', 'economics', 'customer', 'process-mining', 'dora',
  // Ф46: предметы, вошедшие в продукт в Ф30–Ф44 (раздел 6 корпуса).
  'toc', 'optimization',
] as const;
export type MetricCategory = (typeof METRIC_CATEGORIES)[number];

export const METRIC_CATEGORY_LABEL: Record<MetricCategory, string> = {
  flow: 'Поток',
  queue: 'Очереди',
  quality: 'Качество',
  reliability: 'Надёжность / SRE',
  'supply-chain': 'Логистика / запасы',
  forecasting: 'Прогнозирование',
  economics: 'Экономика / юнит-экономика',
  customer: 'Клиентские / сервисные',
  'process-mining': 'Process mining',
  dora: 'DORA (software delivery)',
  toc: 'ToC / учёт прохода',
  optimization: 'Оптимизация / ЛП',
};

/** Группы терминов EN↔RU (раздел 3 корпуса). */
export const TERM_GROUPS = [
  'flow', 'cybernetics', 'decision-economics', 'people', 'org',
  'process-language', 'measurement', 'process-mining', 'simulation', 'lean', 'reliability',
  // Ф46 (раздел 6 корпуса). Новые группы заведены ОТДЕЛЬНО, а не подмешаны в старые:
  // терминология §3 запинена дословными тестами и распределением по группам, и
  // дописывание в существующие группы ломало бы этот замок без пользы для игрока.
  'spc', 'inventory', 'optimization', 'toc', 'finance', 'crossdisc',
  // Ф52 (раздел 7 корпуса): механики, чья физика в движке ЕСТЬ, а карточек не было
  // вовсе (замер: приоритеты 0, DLQ/повторы 0, fork-join 0, Маркова 0). Группы
  // заведены ОТДЕЛЬНО по той же причине, что и в Ф46: распределение §3 и §6 по
  // группам запинено тестами, и дописывание в них ломало бы замок «старое не тронуто».
  'discipline', 'distsys', 'stochastic',
  // Ф53 (раздел 8 корпуса): узел-задержка. Замер 2026-08-11 грепом по этой папке —
  // 0 терминов, 0 метрик, 0 формул, 0 принципов, 0 симптомов, при том что физика
  // (`TransitCfg`/`TransitMetrics` в core, `mgInfinity` в analytic) уже в движке.
  // Группа заведена ОТДЕЛЬНО по той же причине, что в Ф46 и Ф52: распределение
  // §3/§6/§7 по группам запинено тестами, и дописывание в них ломало бы замок
  // «старое не тронуто» без пользы для игрока.
  'delay',
  // С2 (06.11, раздел 9 корпуса): механизмы инструмента — причина ожидания, смены, присутствие,
  // раздача, многозадачность, терпение, p95, калибровка. Группа ОТДЕЛЬНО по той же причине, что в Ф46/Ф52/Ф53.
  'mechanisms',
  // П2 (22.11, раздел 11 корпуса): механики процесса П2 — темп, календарь, перезапуск и переналадка,
  // совместные ресурсы, поломки. Группа ОТДЕЛЬНО по той же причине, что в Ф46/Ф52/Ф53/С2.
  'process',
] as const;
export type TermGroup = (typeof TERM_GROUPS)[number];

export const TERM_GROUP_LABEL: Record<TermGroup, string> = {
  flow: 'Физика потока',
  cybernetics: 'Кибернетика / управление',
  'decision-economics': 'Экономика решений',
  people: 'Люди и стимулы',
  org: 'Структура организации',
  'process-language': 'Языки описания процессов',
  measurement: 'Измерение',
  'process-mining': 'Process mining',
  simulation: 'Симуляция / статистика',
  lean: 'Lean / TPS',
  reliability: 'Надёжность / прочее',
  spc: 'SPC / способность процесса',
  inventory: 'Запасы и пополнение',
  optimization: 'Оптимизация / ЛП',
  toc: 'Теория ограничений (процедура)',
  finance: 'Финансы операций',
  crossdisc: 'Стыки дисциплин',
  discipline: 'Дисциплина очереди и синхронизация',
  distsys: 'Распределённые системы: повторы и сообщения',
  stochastic: 'Случайные процессы',
  delay: 'Узлы-задержки и транзит',
  mechanisms: 'Механизмы инструмента',
  process: 'Механики процесса (П2)',
};

/** Авторские группы принципов (раздел 4 корпуса). */
export const PRINCIPLE_GROUPS = [
  'factory-physics', 'goldratt', 'reinertsen', 'deming', 'wheeler',
  'ashby', 'goodhart-campbell', 'conway', 'team-topologies', 'meadows', 'misc',
  // Ф46 (раздел 6 корпуса).
  'lp-duality', 'kaplan', 'corporate-finance', 'crossdisc',
  // С3 (06.11) — раздел 10 корпуса: ТРИЗ и методы решения задач.
  'problem-solving',
  // С2 (06.11) — раздел 9 корпуса: выводы из механизмов инструмента, проверенные сценой движка.
  'tool-mechanisms',
  // П2 (22.11) — раздел 11 корпуса: выводы из механик процесса П2, проверенные тестами ядра.
  'process-mechanisms',
] as const;
export type PrincipleGroup = (typeof PRINCIPLE_GROUPS)[number];

export const PRINCIPLE_GROUP_LABEL: Record<PrincipleGroup, string> = {
  'factory-physics': 'Factory Physics (Hopp & Spearman)',
  goldratt: 'Goldratt / ToC',
  reinertsen: 'Reinertsen (Flow)',
  deming: 'Deming',
  wheeler: 'Wheeler (SPC/XmR)',
  ashby: 'Ashby (кибернетика)',
  'goodhart-campbell': 'Goodhart / Campbell',
  conway: 'Conway',
  'team-topologies': 'Team Topologies',
  meadows: 'Meadows (leverage points)',
  misc: 'Прочие законы',
  'lp-duality': 'ЛП и двойственность',
  kaplan: 'Учёт затрат (ABC / TDABC)',
  'corporate-finance': 'Оценка инвестиций',
  crossdisc: 'Стыки дисциплин (замеры проекта)',
  'problem-solving': 'Решение задач: ТРИЗ и методы',
  'tool-mechanisms': 'Механизмы инструмента (замеры проекта)',
  'process-mechanisms': 'Механики процесса П2 (замеры проекта)',
};

/**
 * Ф46-долг: статус ПРОВЕРКИ источника. «Источник указан» и «источник проверен» —
 * РАЗНЫЕ вещи. Веб-сверка атрибуций 2026-07-29 проверила 43 утверждения и
 * ОПРОВЕРГЛА 5, а пример TDABC оказался неверен впятеро; сверка первоисточника в
 * Ф46 показала, что «утилизация 83%» — округление от 82.657%. Поэтому статус
 * ведётся явным полем, а не подразумевается наличием метки.
 *
 * - `primary`   — первоисточник (или его открытая публикация) ОТКРЫТ и прочитан:
 *                 есть локатор (страница/раздел/уравнение) И сверено конкретное
 *                 утверждение. Артефакт сверки записан в `verifiedClaim`.
 * - `secondary` — утверждение взято из вторичного канала (учебник, справочник,
 *                 индустриальный сайт, веб-сводка) либо подтверждено независимым
 *                 пересчётом, но сам первоисточник не читался.
 * - `unverified`— метка есть, сверки не было. Это ДОЛГ, а не «наверное верно».
 */
export type SourceVerification = 'primary' | 'secondary' | 'unverified';

/** Источник (раздел 5 корпуса). */
export interface RefSource {
  id: string;
  /** «Автор, Название (изд., год)» */
  label: string;
  url?: string;
  note?: string;
  /** open — открытый доступ; paid — платный */
  access?: 'open' | 'paid' | 'partial';
  /** Ф46: статус проверки (см. SourceVerification). Обязателен — «забыть» его нельзя. */
  verified: SourceVerification;
  /**
   * ЧТО именно сверено: утверждение/число + локатор + маршрут сверки.
   * При `unverified` — что именно НЕ сверялось (чтобы долг был назван, а не скрыт).
   * Тест требует непустую строку у КАЖДОГО источника.
   */
  verifiedClaim: string;
}

/**
 * Маршрут подтверждения ЧИСЛА в карточке справочника (Ф46).
 *
 * - `engine`     — сверено вызовом функции `@ops/analytic` в тесте
 *                  (`packages/solver/src/reference-formulas.test.ts`);
 * - `arithmetic` — независимый пересчёт прямо в тесте (Math.*, без движка);
 * - `definition` — число есть часть определения единицы (100 в процентах,
 *                  365 дней в году, 1 000 000 в DPMO, 100% загрузки = ρ→1);
 * - `primary`    — число сверено по первоисточнику со статусом `verified: 'primary'`;
 * - `secondary`  — число атрибутировано источнику карточки, но первоисточник не читался;
 * - `unverified` — подтвердить НЕ удалось: числа нет в указанном источнике либо
 *                  источника у него нет вовсе. Держится под счётчиком-раттчетом.
 */
export const CLAIM_ROUTES = [
  'engine', 'arithmetic', 'definition', 'primary', 'secondary', 'unverified',
] as const;
export type ClaimRoute = (typeof CLAIM_ROUTES)[number];

/** Одно числовое утверждение карточки справочника (Ф46, реестр непроверенного). */
export interface RefNumericClaim {
  /** id карточки (m-/f-/p-/t-/s-) */
  cardId: string;
  /** путь поля внутри карточки — ровно как его печатает scanNumericTokens() */
  field: string;
  /** ДОСЛОВНЫЙ числовой токен из карточки (обязан в ней присутствовать) */
  token: string;
  route: ClaimRoute;
  /** чем подтверждено (функция движка/пересчёт/локатор) — либо что мешает подтвердить */
  evidence: string;
  /** для route primary/secondary — id из REF_SOURCES, обязан быть в sources карточки */
  sourceId?: string;
}

/** Бенчмарк метрики: с годом+источником ИЛИ явно контекстно-зависимый. */
export interface RefBenchmark {
  value: string;
  year?: number;
  sourceId?: string;
  contextDependent?: boolean;
}

export interface RefMetric {
  id: string;
  en: string;
  ru: string;
  category: MetricCategory;
  /** определение (RU, 1–2 строки) */
  definition: string;
  unit?: string;
  /** отображаемая формула (если есть в корпусе) */
  formula?: string;
  benchmark?: RefBenchmark;
  /** ловушка / Goodhart-риск */
  trap?: string;
  /** ids связанных записей (метрики/формулы/принципы/термины) */
  related?: string[];
  /** ids из REF_SOURCES */
  sources: string[];
  /** несверенное поле корпуса */
  verify?: boolean;
}

export interface RefFormula {
  id: string;
  en: string;
  ru: string;
  /** отображаемая строка формулы (сверяется тестом toContain + движком) */
  formula: string;
  /** переменные: символ → смысл */
  variables: Array<{ sym: string; meaning: string }>;
  /** условия применимости */
  conditions?: string;
  /** что происходит при нарушении предпосылок */
  onViolation?: string;
  related?: string[];
  sources: string[];
  verify?: boolean;
}

export interface RefTerm {
  id: string;
  en: string;
  ru: string;
  /** определение (1–2 строки) */
  definition: string;
  group: TermGroup;
  related?: string[];
}

export interface RefPrinciple {
  id: string;
  en: string;
  ru: string;
  group: PrincipleGroup;
  author: string;
  year?: number;
  /** формулировка из корпуса (точная цитата, где корпус её даёт) */
  statement: string;
  /** смысл по-русски */
  meaning: string;
  /** как применять */
  application?: string;
  related?: string[];
  sources: string[];
  verify?: boolean;
}

/** Вход индекса «симптом → теория» (главный рычаг pull-режима). */
export interface RefSymptom {
  id: string;
  /** формулировка симптома («очередь растёт») */
  symptom: string;
  /** ids записей справочника (любой коллекции, включая старый GLOSSARY) */
  refs: string[];
  /** короткая подсказка-направление */
  hint?: string;
}
