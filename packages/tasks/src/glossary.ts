/**
 * Reference glossary (terms, KPIs, formulas, principles). Pure data (no deps).
 * Formulas are checked against packages/analytic. Sources are real; for editions
 * marked ⚠ the year/edition should be confirmed from the cover. Filters:
 * approach, business type, search.
 */

export const APPROACHES = [
  'queueing', 'toc', 'flow-economics', 'inventory', 'forecasting', 'simulation', 'stochastics', 'lean-kpi',
] as const;
export type Approach = (typeof APPROACHES)[number];
export const APPROACH_LABEL: Record<Approach, string> = {
  queueing: 'Очереди и вариабельность',
  toc: 'Теория ограничений (ToC)',
  'flow-economics': 'Экономика потока / Cost of Delay',
  inventory: 'Запасы: newsvendor / EOQ',
  forecasting: 'Прогнозирование',
  simulation: 'Симуляция / output analysis',
  stochastics: 'Стохастика / цепи Маркова',
  'lean-kpi': 'Lean и операционные KPI',
};

/** Business types (the Hayes-Wheelwright product-process matrix) — the "what to read" filter. */
export const BUSINESS_TYPES = ['project', 'batch', 'flow', 'service', 'continuous'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];
export const BUSINESS_LABEL: Record<BusinessType, string> = {
  project: 'Проектный / one-off (job shop)',
  batch: 'Серийный / batch',
  flow: 'Поточный / repetitive (линия)',
  service: 'Сервисный / on-demand',
  continuous: 'Непрерывный (process industry)',
};
/** What to read for a business type (mapping based on Hayes-Wheelwright). */
export const BUSINESS_GUIDE: Record<BusinessType, string> = {
  project: 'ToC / Critical Chain, Cost of Delay (CD3), очереди на узкое место, симуляция планирования. KPI: lead time, on-time, загрузка ограничения.',
  batch: 'Экономика размера партии (U-curve), EOQ / newsvendor, уменьшение партий (SMED), очереди при переналадках. KPI: WIP, setup time, оборачиваемость.',
  flow: 'Lean-ядро: takt / OEE / WIP / Kanban, Factory Physics VUT для балансировки, Cpk/SPC. DBR на bottleneck. KPI: takt adherence, OEE, cycle time, Cpk.',
  service: 'Очереди M/M/c, Erlang C для персонала, прогноз спроса (сезонность, MASE, квантили), newsvendor для скоропорта/мест, симуляция нагрузки. KPI: ρ, service level, abandonment.',
  continuous: 'SPC/Cpk и надёжность (OEE), стационарные/марковские модели отказов; меньше про партии/очереди. KPI: OEE, yield, Cpk, uptime.',
};

export interface Source { id: string; label: string; url?: string; note?: string; }
export const SOURCES: Record<string, Source> = {
  'factory-physics': { id: 'factory-physics', label: 'Hopp & Spearman, Factory Physics, 3rd ed. (Waveland Press)', url: 'https://www.waveland.com/browse.php?t=587', note: 'Little/Kingman ↔ WIP-CT-TH' },
  'little-1961': { id: 'little-1961', label: 'Little, "A Proof for the Queuing Formula L=λW", Operations Research 9(3):383–387, 1961', url: 'https://pubsonline.informs.org/doi/10.1287/opre.9.3.383' },
  'queueing-gh': { id: 'queueing-gh', label: 'Gross, Shortle, Thompson, Harris, Fundamentals of Queueing Theory, Wiley (5th ed. ⚠2018)' },
  'goldratt-goal': { id: 'goldratt-goal', label: 'Goldratt & Cox, The Goal (North River Press)', note: 'ToC, 5 focusing steps, DBR' },
  'reinertsen-flow': { id: 'reinertsen-flow', label: 'Reinertsen, The Principles of Product Development Flow, Celeritas, 2009', note: 'CoD / CD3 / U-curve' },
  'cachon-terwiesch': { id: 'cachon-terwiesch', label: 'Cachon & Terwiesch, Matching Supply with Demand, McGraw-Hill (3rd ed. ⚠~2013)', url: 'http://cachon-terwiesch.net/3e/' },
  'fpp3': { id: 'fpp3', label: 'Hyndman & Athanasopoulos, Forecasting: Principles and Practice, 3rd ed. (FPP3), OTexts, 2021 — бесплатно онлайн', url: 'https://otexts.com/fpp3/' },
  'law-sim': { id: 'law-sim', label: 'Law, Simulation Modeling and Analysis, 5th ed., McGraw-Hill, 2015' },
  'mit-6041': { id: 'mit-6041', label: 'Bertsekas & Tsitsiklis, Introduction to Probability (MIT 6.041)', url: 'https://ocw.mit.edu/courses/6-041-probabilistic-systems-analysis-and-applied-probability-fall-2010/' },
  'lean-lexicon': { id: 'lean-lexicon', label: 'Lean Enterprise Institute — Lexicon', url: 'https://www.lean.org/lexicon-terms/takt-time/' },
  'oee-vorne': { id: 'oee-vorne', label: 'Vorne / leanproduction.com — OEE', url: 'https://www.leanproduction.com/oee/' },
  'montgomery-sqc': { id: 'montgomery-sqc', label: 'Montgomery, Introduction to Statistical Quality Control, Wiley', note: 'SPC, Cp/Cpk, capability' },
  'hayes-wheelwright': { id: 'hayes-wheelwright', label: 'Hayes & Wheelwright, Product-Process Matrix, HBR 1979', url: 'https://en.wikipedia.org/wiki/Hayes-Wheelwright_matrix' },
};

export interface GlossaryEntry {
  id: string;
  term: string;
  definition: string;
  formula?: string;
  principle: string;
  approach: Approach;
  businessTypes: BusinessType[];
  sources: string[]; // ids from SOURCES
}

const ALL: BusinessType[] = ['project', 'batch', 'flow', 'service', 'continuous'];

export const GLOSSARY: GlossaryEntry[] = [
  // ── queues / variability ──────────────────────────────────────────────
  { id: 'little', term: 'Закон Литтла', definition: 'Среднее число в системе = интенсивность потока × среднее время в системе.', formula: 'L = λ·W (в цехе: WIP = TH·CT)', principle: 'Связывает поток, время и запас БЕЗ допущений о распределениях — работает везде.', approach: 'queueing', businessTypes: ALL, sources: ['little-1961', 'factory-physics'] },
  { id: 'utilization', term: 'Утилизация ρ', definition: 'Доля занятости сервера(ов).', formula: 'ρ = λ/μ (c серверов: ρ = λ/(c·μ))', principle: 'При ρ→1 очередь и время цикла взрываются нелинейно — не гони загрузку к 100%.', approach: 'queueing', businessTypes: ['flow', 'service', 'batch'], sources: ['factory-physics'] },
  { id: 'cv', term: 'Коэффициент вариации CV', definition: 'Нормированная вариабельность величины.', formula: 'CV = σ/среднее; c² = CV² (SCV)', principle: 'Вариабельность — вторая (после утилизации) причина очередей.', approach: 'queueing', businessTypes: ALL, sources: ['factory-physics'] },
  { id: 'kingman', term: 'Кингман / VUT', definition: 'Приближение времени ожидания для G/G/1.', formula: 'Wq ≈ ((Ca²+Cs²)/2)·(ρ/(1−ρ))·τ; CTq = V·U·T', principle: 'Ожидание = Вариабельность × Утилизация × Время. Три рычага, чтобы срезать очередь.', approach: 'queueing', businessTypes: ['flow', 'service', 'batch'], sources: ['factory-physics'] },
  { id: 'mm1', term: 'M/M/1', definition: 'Одна очередь, один сервер, пуассоновский вход, экспон. сервис.', formula: 'Wq = ρ/(μ−λ); L = ρ/(1−ρ); W = 1/(μ−λ)', principle: 'Базовая модель; ρ<1 обязательно (иначе нестационарно).', approach: 'queueing', businessTypes: ['service', 'flow'], sources: ['queueing-gh', 'factory-physics'] },
  { id: 'mmc-erlangc', term: 'M/M/c (Erlang C)', definition: 'c параллельных серверов на общую очередь.', formula: 'P(ожид.) = Erlang C(c, λ/μ); Wq = P/(c·μ−λ)', principle: 'Пул серверов режет ожидание против c раздельных очередей (экономия дисперсии).', approach: 'queueing', businessTypes: ['service'], sources: ['queueing-gh'] },
  { id: 'pooling', term: 'Пулинг очередей', definition: 'Объединение раздельных потоков в одну общую очередь.', formula: 'Wq(M/M/c) < Wq(c×M/M/1) при равной ρ', principle: 'Выгоден при ОДНОРОДНЫХ требованиях; при разной специализации может вредить.', approach: 'queueing', businessTypes: ['service'], sources: ['cachon-terwiesch'] },
  // ── ToC ───────────────────────────────────────────────────────────────
  { id: 'constraint', term: 'Ограничение (bottleneck)', definition: 'Ресурс, чья мощность ≤ спроса; задаёт проход всей системы.', principle: 'Улучшай ТОЛЬКО ограничение; локальная оптимизация не-горлышка не поднимает throughput.', approach: 'toc', businessTypes: ['project', 'batch', 'flow', 'continuous'], sources: ['goldratt-goal'] },
  { id: 'five-steps', term: '5 фокусирующих шагов (POOGI)', definition: 'Цикл непрерывного улучшения по ToC.', formula: 'Identify → Exploit → Subordinate → Elevate → Repeat', principle: 'Найти ограничение → выжать → подчинить остальное → расширить → повторить (не дать инерции).', approach: 'toc', businessTypes: ['project', 'batch', 'flow'], sources: ['goldratt-goal'] },
  { id: 'dbr', term: 'Drum-Buffer-Rope', definition: 'Управление потоком по ограничению.', principle: 'Барабан=ограничение задаёт ритм; буфер=запас времени перед ним; верёвка=запуск материала по темпу барабана.', approach: 'toc', businessTypes: ['batch', 'flow'], sources: ['goldratt-goal'] },
  { id: 'throughput-accounting', term: 'Throughput Accounting', definition: 'Учёт по проходу: T (проход), I (запасы), OE (операц. расходы).', formula: 'T = Выручка − TVC; Прибыль = T − OE; ROI = (T−OE)/I', principle: 'Решения — по влиянию на проход, не по локальной себестоимости.', approach: 'toc', businessTypes: ['project', 'batch', 'flow'], sources: ['goldratt-goal'] },
  // ── flow economics / CoD ───────────────────────────────────────────────
  { id: 'cod', term: 'Cost of Delay (CoD)', definition: 'Потеря ценности за единицу времени задержки.', formula: 'CoD = ценность/время (напр. $/неделя)', principle: 'Квантифицируй задержку в деньгах — иначе «важно» без числа не приоритизируется.', approach: 'flow-economics', businessTypes: ['project', 'service'], sources: ['reinertsen-flow'] },
  { id: 'cd3-wsjf', term: 'CD3 / WSJF', definition: 'Приоритезация по стоимости задержки на длительность.', formula: 'CD3 = CoD/длительность; WSJF = CoD/размер', principle: 'Бери первым макс. CD3/WSJF — экономически оптимальная последовательность при разнородных работах.', approach: 'flow-economics', businessTypes: ['project'], sources: ['reinertsen-flow'] },
  { id: 'batch-ucurve', term: 'Размер партии (U-curve)', definition: 'Суммарная стоимость (заказ+хранение) от размера партии — U-образна.', formula: 'мин(transaction + holding); оптимум плоский (±20% → ~+1.5-2.5%)', principle: 'Меньшие партии = короче очередь и обратная связь; оптимум пологий — не переоптимизируй.', approach: 'flow-economics', businessTypes: ['batch', 'flow'], sources: ['reinertsen-flow'] },
  // ── inventory ───────────────────────────────────────────────────────────
  { id: 'newsvendor', term: 'Newsvendor (газетчик)', definition: 'Единичный заказ при стохастическом спросе.', formula: 'Q* = μ + z·σ, z = Φ⁻¹(CR)', principle: 'Асимметрия издержек недо-/переизбытка двигает заказ от среднего.', approach: 'inventory', businessTypes: ['batch', 'service'], sources: ['cachon-terwiesch'] },
  { id: 'critical-fractile', term: 'Критический фрактиль (CR)', definition: 'Целевой уровень сервиса для newsvendor.', formula: 'CR = Cu/(Cu+Co)', principle: 'Cu=цена дефицита, Co=цена излишка; заказывай на перцентиль CR спроса.', approach: 'inventory', businessTypes: ['batch', 'service'], sources: ['cachon-terwiesch'] },
  { id: 'eoq', term: 'EOQ (экономичный размер заказа)', definition: 'Минимум суммы затрат заказа и хранения.', formula: 'EOQ = √(2·D·S/H)', principle: 'В оптимуме издержки заказа = издержки хранения; кривая пологая.', approach: 'inventory', businessTypes: ['batch', 'continuous'], sources: ['cachon-terwiesch'] },
  { id: 'safety-stock', term: 'Страховой запас (safety stock)', definition: 'Буфер под вариабельность. Простая форма — только спрос при постоянном сроке; полная — учитывает и вариабельность срока σ_L.', formula: 'SS = z·σ_D·√L (пост. срок); полная: z·√(L·σ_D² + d̄²·σ_L²); ROP = d̄·L + SS', principle: 'Выше сервис → выше z → нелинейно больше запаса. Варьируется срок — бери полную форму.', approach: 'inventory', businessTypes: ['batch', 'service', 'continuous'], sources: ['cachon-terwiesch'] },
  // ── forecasting ─────────────────────────────────────────────────────────
  { id: 'seasonal-naive', term: 'Сезонный наивный', definition: 'Базовый прогноз: значение из того же сезона период назад.', formula: 'ŷ_{t+h} = y_{t+h−m} (m — период)', principle: 'Честный эталон — любой метод обязан его побить, иначе бесполезен.', approach: 'forecasting', businessTypes: ['service', 'batch'], sources: ['fpp3'] },
  { id: 'mase', term: 'MASE', definition: 'MAE, масштабированный на in-sample MAE наивного метода на ОБУЧАЮЩЕЙ выборке (Hyndman-Koehler).', formula: 'MASE = mean|e_t| / [ (1/(n−m))·Σ|y_t − y_{t−m}| ]; <1 = лучше наива', principle: 'Масштаб — по обучению (не по тесту); <1 значит навык есть. Не путать с RelMAE к наиву на том же периоде.', approach: 'forecasting', businessTypes: ['service', 'batch'], sources: ['fpp3'] },
  { id: 'pinball', term: 'Pinball / quantile loss', definition: 'Оценка квантильного прогноза уровня τ.', formula: 'L_τ = (y−ŷ)·τ если y≥ŷ, иначе (ŷ−y)·(1−τ)', principle: 'Штрафует и точку, и ширину интервала; среднее по τ ≈ CRPS.', approach: 'forecasting', businessTypes: ['service'], sources: ['fpp3'] },
  // ── simulation ──────────────────────────────────────────────────────────
  { id: 'replications-ci', term: 'Репликации для CI', definition: 'Число независимых прогонов для нужной точности.', formula: 'X̄ ± t·(S/√n); полуширина ∝ 1/√n; n ≈ (z·σ/E)²', principle: 'Вчетверо у́же CI → вчетверо больше прогонов. Разные независимые сиды.', approach: 'simulation', businessTypes: ['service', 'flow'], sources: ['law-sim'] },
  { id: 'warmup', term: 'Warmup / transient', definition: 'Отбрасывание начального переходного периода в стационарной модели.', principle: 'Режь по выходу метрики на плато (Welch), не по фикс. числу — иначе смещение.', approach: 'simulation', businessTypes: ['service', 'flow'], sources: ['law-sim'] },
  { id: 'batch-means', term: 'Batch means / CRN', definition: 'Метод CI из одного длинного прогона; общие СЧ для сравнения.', principle: 'Батчи ≈ i.i.d. при достаточной длине; CRN снижает дисперсию разности сценариев.', approach: 'simulation', businessTypes: ['service', 'flow'], sources: ['law-sim'] },
  // ── stochastics ─────────────────────────────────────────────────────────
  { id: 'markov-property', term: 'Марковское свойство', definition: 'Будущее зависит только от текущего состояния, не от истории.', formula: 'P(Xₙ₊₁|Xₙ,…) = P(Xₙ₊₁|Xₙ)', principle: 'Основа цепей Маркова — «память» только в текущем состоянии.', approach: 'stochastics', businessTypes: ['continuous', 'service'], sources: ['mit-6041'] },
  { id: 'stationary', term: 'Стационарное распределение π', definition: 'Распределение, не меняющееся со временем.', formula: 'π = πP, Σπ = 1', principle: 'Долгосрочные доли времени в состояниях; не зависят от старта (эргодичность).', approach: 'stochastics', businessTypes: ['continuous', 'service'], sources: ['mit-6041'] },
  { id: 'birth-death', term: 'Birth-death процесс', definition: 'Переходы только на ±1 (рождение λ / смерть μ).', formula: 'πₙλₙ = πₙ₊₁μₙ₊₁ ⇒ M/M/1: πₙ = ρⁿ(1−ρ)', principle: 'Балансное условие даёт стационар; M/M/1, M/M/c — частные случаи.', approach: 'stochastics', businessTypes: ['service'], sources: ['mit-6041'] },
  // ── Lean / KPI ──────────────────────────────────────────────────────────
  { id: 'takt', term: 'Takt time', definition: 'Ритм спроса — целевой темп линии.', formula: 'Takt = Доступное время / Спрос клиента', principle: 'Синхронизируй темп производства со спросом, не с максимумом мощности.', approach: 'lean-kpi', businessTypes: ['flow'], sources: ['lean-lexicon'] },
  { id: 'cycle-vs-lead', term: 'Cycle time vs Lead time', definition: 'Время на операцию vs полное время от заказа до поставки.', formula: 'Lead ≥ Σ Cycle (разница = очереди/ожидание)', principle: 'Разрыв lead−cycle = вся невидимая очередь; сокращай ожидание, не только работу.', approach: 'lean-kpi', businessTypes: ['flow', 'batch', 'project'], sources: ['lean-lexicon', 'factory-physics'] },
  { id: 'oee', term: 'OEE', definition: 'Overall Equipment Effectiveness — общая эффективность оборудования.', formula: 'OEE = Availability × Performance × Quality (≈85% world-class)', principle: 'Три потери (простой/скорость/брак) в одном числе; раскладывай, чтобы найти корень.', approach: 'lean-kpi', businessTypes: ['flow', 'continuous'], sources: ['oee-vorne'] },
  { id: 'wip', term: 'WIP (незавершёнка)', definition: 'Работа в процессе, находящаяся в системе.', formula: 'WIP = TH × CT (Литтл); ограничивается Kanban', principle: 'Меньше WIP → короче lead time и быстрее видны проблемы (вытягивание).', approach: 'lean-kpi', businessTypes: ['flow', 'batch'], sources: ['factory-physics', 'lean-lexicon'] },
  { id: 'throughput', term: 'Throughput (TH)', definition: 'Выход годных единиц в единицу времени.', principle: 'Определяется узким местом, не приходом; лишний вход копит WIP/потери.', approach: 'lean-kpi', businessTypes: ['flow', 'continuous', 'batch'], sources: ['factory-physics'] },
  { id: 'cpk', term: 'Cp / Cpk (способность процесса)', definition: 'Способность процесса уложиться в допуск.', formula: 'Cp = (USL−LSL)/6σ; Cpk = min[(USL−μ)/3σ,(μ−LSL)/3σ]', principle: 'Cpk≤Cp (равны при центровке); отраслевой минимум Cpk≥1.33.', approach: 'lean-kpi', businessTypes: ['flow', 'continuous'], sources: ['montgomery-sqc'] },
  { id: 'kanban', term: 'Kanban / WIP-лимиты', definition: 'Вытягивающий сигнал пополнения с лимитом WIP на этапе.', principle: 'Лимит WIP → короче lead time (Литтл), быстрее обнаружение узких мест.', approach: 'lean-kpi', businessTypes: ['flow', 'batch'], sources: ['lean-lexicon'] },
  { id: 'process-matrix', term: 'Матрица продукт-процесс', definition: 'Классификация процессов по объёму/разнообразию (Hayes-Wheelwright).', formula: 'job shop → batch → line → continuous (диагональ)', principle: 'Тип процесса должен соответствовать объёму/разнообразию продукта — вот фильтр «что читать».', approach: 'lean-kpi', businessTypes: ALL, sources: ['hayes-wheelwright'] },
];
