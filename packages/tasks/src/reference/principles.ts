import type { RefPrinciple } from './types.js';

/**
 * Principles and laws (section 4 of the corpus docs/reference/corpus.md).
 * Data comes STRICTLY from the corpus; quotes are verbatim (English is not translated).
 * Entries without a source in the corpus → sources: [] + verify: true.
 */
export const REF_PRINCIPLES: RefPrinciple[] = [
  // ── 4.1 Factory Physics laws (Hopp & Spearman) ────────────────────────────
  {
    id: 'p-littles-law',
    en: "Little's Law",
    ru: 'Закон Литтла',
    group: 'factory-physics',
    author: 'Hopp & Spearman (закон — J. D. C. Little)',
    year: 1961,
    statement: 'WIP = TH × CT.',
    meaning: 'Незавершёнка равна произведению выпуска на время цикла: связывает запас, поток и время без допущений о распределениях.',
    application: 'Зная любые две из трёх величин (WIP, TH, CT), вычисляй третью; лимит WIP напрямую управляет временем цикла.',
    related: ['little', 'wip', 'f-little'],
    sources: ['factory-physics', 'little-1961'],
  },
  {
    id: 'p-law-of-variability',
    en: 'Law of Variability',
    ru: 'Закон вариабельности',
    group: 'factory-physics',
    author: 'Hopp & Spearman',
    statement: 'Увеличение вариабельности всегда ухудшает производительность системы.',
    meaning: 'Любой рост вариабельности (входа или обслуживания) бьёт по показателям потока — очередям, времени цикла, выпуску.',
    related: ['cv', 'p-variability-buffering-law'],
    sources: ['factory-physics'],
  },
  {
    id: 'p-variability-buffering-law',
    en: 'Law (Variability Buffering)',
    ru: 'Закон буферизации вариабельности',
    group: 'factory-physics',
    author: 'Hopp & Spearman',
    /*
     * The content of the law matches the book COMPLETELY; only the name was fixed.
     * In Factory Physics every law is given as `Law (X)`; "Variability Buffering
     * Law" is the reversed word order from retellings, not the heading of the
     * primary source.
     */
    statement: 'Вариабельность буферизуется комбинацией инвентаря, мощности и времени.',
    meaning: 'От вариабельности нельзя избавиться бесплатно: она обязательно оплачивается запасом, резервом мощности или ожиданием.',
    application: 'Выбирай осознанно, каким буфером платить (запас / мощность / время), вместо того чтобы позволить системе платить худшим.',
    related: ['p-law-of-variability'],
    sources: ['factory-physics'],
  },
  {
    id: 'p-law-of-utilization',
    en: 'Law (Utilization)',
    ru: 'Закон загрузки (утилизации)',
    group: 'factory-physics',
    author: 'Hopp & Spearman',
    /*
     * The statement used to say that cycle time grows nonlinearly as utilization
     * approaches 100%. That lost THREE things at once, and the first makes the
     * claim simply wrong: (1) the ceteris paribus clause — a station that raised
     * utilization and SIMULTANEOUSLY reduced variability does not inflate cycle
     * time; (2) WIP — the canon speaks of "WIP and cycle time"; (3) the subject —
     * a station, not "a resource in general". The canon has no "towards 100%"
     * condition.
     */
    statement: '«If a station increases utilization without making any other changes, average WIP and cycle time will increase in a highly nonlinear fashion» — при росте загрузки станции БЕЗ ДРУГИХ ИЗМЕНЕНИЙ и WIP, и время цикла растут резко нелинейно.',
    meaning: 'Гнать загрузку станции вверх, ничего больше не меняя, — значит взрывообразно раздувать и очередь, и время цикла. Оговорка «без других изменений» обязательна: одновременное снижение вариабельности вывод отменяет.',
    related: ['utilization', 'kingman', 'p-kingman-insight', 'f-kingman-vut'],
    sources: ['factory-physics'],
  },
  {
    id: 'p-law-of-capacity',
    en: 'Law (Capacity)',
    ru: 'Закон мощности',
    group: 'factory-physics',
    author: 'Hopp & Spearman',
    /*
     * The canon is "all plants will RELEASE WORK at an average rate that is
     * strictly less than the average capacity". The statement used to say "average
     * OUTPUT" — a substitution of meaning, not of style: the trainer separates
     * release from output (p-subordination-buys-inventory-not-output,
     * f-rope-release), and a rule about release read as a rule about output leads
     * to the opposite conclusions.
     */
    statement: 'В устойчивом состоянии средний темп ЗАПУСКА работы в систему строго меньше средней мощности («all plants will release work at an average rate that is strictly less than the average capacity»).',
    meaning: 'Запускать работу в темпе, равном мощности, нельзя: устойчивая система всегда запускает медленнее, чем способна обработать. Речь именно о запуске (release), а не о выпуске.',
    related: ['p-law-of-utilization', 'throughput'],
    sources: ['factory-physics'],
  },
  {
    id: 'p-law-of-conservation-of-material',
    en: 'Law (Conservation of Material)',
    ru: 'Закон сохранения материала',
    group: 'factory-physics',
    author: 'Hopp & Spearman',
    /*
     * CORRECTED after the attribution audit. The statement used to be "in a stable
     * system input = output + accumulation" — that is the general material balance
     * equation, NOT a Hopp & Spearman law. The canon: "In a stable system, over
     * the long run, the rate out of a system will equal the rate in, less any yield
     * loss, plus any parts production within the system". The difference is
     * fundamental: the law asserts EQUALITY of rates, while accumulation is a sign
     * of an UNSTABLE system — the former wording wrote into the law exactly what
     * the law excludes. Both corrections (yield loss and internal production) were
     * lost as well.
     */
    statement: '«In a stable system, over the long run, the rate out of a system will equal the rate in, less any yield loss, plus any parts production within the system» — в стабильной системе темп выхода равен темпу входа за вычетом потерь выхода и плюс то, что произведено внутри.',
    meaning: 'Стабильность означает РАВЕНСТВО темпов входа и выхода с двумя поправками: брак/потери выхода вычитаются, внутреннее производство прибавляется. Накопление WIP — не член этого закона, а признак того, что система НЕ стабильна.',
    application: 'Сводя баланс участка, сначала закрой потери выхода и внутреннее производство: без них «вход не сходится с выходом» списывают на накопление, которого в стабильной системе быть не должно.',
    related: ['wip'],
    sources: ['factory-physics'],
  },
  {
    id: 'p-law-of-bottlenecks',
    en: 'Accumulation of inventory is not necessarily an indication of a bottleneck',
    ru: 'Гора запасов ещё не доказывает узкое место',
    group: 'factory-physics',
    /*
     * ATTRIBUTION REMOVED after the attribution audit. No "Law of Bottlenecks" was
     * found in Hopp & Spearman: the consolidated list of Factory Physics laws (two
     * full-text copies checked, 2nd and 3rd ed.) contains Little's Law, Best-Case /
     * Worst-Case Performance, Labor Capacity, CONWIP, Variability, Variability
     * Buffering, Capacity, Utilization, Process/Move Batching, Assembly Operations,
     * Rework, Lead Time, CONWIP Efficiency/Robustness, Self-Interest, Individuality,
     * Advocacy, Burnout, Responsibility, Conservation of Material + corollaries —
     * Bottlenecks is NOT there. The only carrier of the wording on the web is a
     * 2010 blog post (aleanjourney.com), which also invents a "Law of Corollary"
     * and a "Law of Inventory".
     *
     * WHY THE ENTRY IS RE-ATTRIBUTED RATHER THAN DELETED. The observation itself is
     * true, useful and backed by the engine: in the trainer a pile of WIP in front
     * of a resource regularly appears somewhere other than at the constraint (see
     * f-utilization-law, s-inventory-piles-up). Deleting it would remove a working
     * card and three live links to it (symptoms.ts, hints.ts, formulas.ts) because
     * of someone else's labelling mistake. So: the law name is removed, the author
     * is "ToC / Factory Physics practice", sources is empty, verify: true (the debt
     * is named, not hidden). The honest boundary: strictly this is "not found in
     * two full-text sources", not "absence proven" — the full name index of the
     * 3rd ed. could not be read.
     */
    author: 'Практика ToC / Factory Physics (именованного закона у Hopp & Spearman НЕ найдено)',
    statement: 'Накопление инвентаря — не всегда признак узкого места.',
    meaning: 'Кучи запасов перед ресурсом ещё не доказывают, что он — ограничение; ищи узкое место по мощности против спроса, а не по горе WIP. ⚠ Это ЭВРИСТИКА практики, а не «Law of Bottlenecks»: закона с таким именем в Factory Physics нет, формулировку держит один блог-пост 2010 г.',
    related: ['constraint', 'p-five-focusing-steps'],
    sources: [],
    verify: true,
  },

  // ── 4.2 Goldratt / ToC ────────────────────────────────────────────────────
  {
    id: 'p-five-focusing-steps',
    en: 'Five Focusing Steps (POOGI)',
    ru: '5 фокусирующих шагов (POOGI)',
    group: 'goldratt',
    /*
     * The dating is DISPUTED and the sources disagree with each other, so both are
     * named. The publisher (North River Press) publishes the numbered steps as
     * ©1990 "What Is This Thing Called the Theory of Constraints"; Mabin et al.
     * (1999): "Goldratt (1990b…) introduced a method called the five focusing
     * steps". Against: Watson et al. (2007): "The Goal outlines the Five Focusing
     * Steps". The former version (year 1984 + only goldratt-goal) contradicted its
     * own goldratt-goal.verifiedClaim, which says the numbered five steps come
     * from the 1990 editions. The author is formally Goldratt & Cox.
     */
    author: 'Goldratt & Cox',
    year: 1990,
    statement: '1) Identify — найти ограничение; 2) Exploit — выжать максимум; 3) Subordinate — подчинить остальное решению по ограничению; 4) Elevate — расширить ограничение; 5) Repeat — вернуться к шагу 1, беречься инерции.',
    meaning: 'Цикл непрерывного улучшения ToC: система улучшается только через своё ограничение. ⚠ Датировка спорна: сюжетно шаги проходят в «The Goal» (1984), нумерованной процедурой изданы в 1990 — указывать оба, а не одно.',
    application: 'Прежде чем инвестировать в расширение (Elevate), выжми существующее ограничение (Exploit) и подчини ему остальные ресурсы (Subordinate).',
    related: ['five-steps', 'constraint', 'p-drum-buffer-rope'],
    sources: ['goldratt-toc-1990', 'goldratt-goal'],
  },
  {
    id: 'p-drum-buffer-rope',
    en: 'Drum-Buffer-Rope (DBR)',
    ru: 'Барабан-буфер-верёвка',
    group: 'goldratt',
    /*
     * CORRECTED after the attribution audit. It used to be: year 1984, sources
     * ['goldratt-goal']. Watson, Blackstone & Gardiner, J. Oper. Management 25
     * (2007), verbatim: "drum-buffer-rope (DBR). This technique, which derives its
     * name from metaphors developed in The Goal and spelled out in The Race, has
     * been well defined in the literature (Goldratt and Fox, 1986…)". So The Goal
     * gives the METAPHOR, while the named method comes from "The Race" (Goldratt &
     * Fox, North River Press, 1986).
     */
    author: 'Goldratt & Fox',
    year: 1986,
    statement: 'Барабан = ограничение задаёт ритм; буфер защищает ограничение от вариаций; верёвка = правило релиза работы в темпе барабана.',
    meaning: 'Управление потоком по ограничению: вся система синхронизируется с темпом узкого места. ⚠ Метафора барабана/буфера/верёвки идёт из «The Goal» (1984), но именованный метод расписан в «The Race» (1986).',
    application: 'Запускай работу в систему только в темпе ограничения (верёвка) и держи перед ним защитный буфер времени.',
    related: ['dbr', 'constraint', 'p-five-focusing-steps'],
    sources: ['goldratt-fox-race-1986', 'goldratt-goal'],
  },
  {
    id: 'p-throughput-accounting',
    en: 'Throughput Accounting',
    ru: 'Учёт по проходу',
    group: 'goldratt',
    /*
     * The attribution is split into three parts; it all used to hang on
     * Goldratt/1984/The Goal. (1) The T/I/OE measures are indeed "The Goal" 1984
     * (Watson et al. 2007: "Goldratt and Cox (1984) introduce three plant level
     * performance measurements: throughput (T), inventory (I), and operating expense
     * (OE)"). (2) The formal accounting system — "The Haystack Syndrome" (1990).
     * (3) The TERM "Throughput Accounting" is not Goldratt's at all: Galloway &
     * Waldron, Management Accounting (CIMA), 1988–89.
     */
    author: 'Меры T/I/OE — Goldratt & Cox (1984); термин «Throughput Accounting» — Galloway & Waldron (1988–89)',
    year: 1984,
    statement: 'T (Throughput = выручка − truly variable costs), I (Inventory = деньги в закупленном для продажи), OE (Operating Expense = деньги на превращение I в T). Приоритет: рост T важнее снижения I и OE.',
    meaning: 'Решения оцениваются по влиянию на проход всей системы, а не по локальной себестоимости. ⚠ Три разных авторства в одной карточке: меры — «The Goal» (1984), формальная система учёта — «The Haystack Syndrome» (1990), сам термин — Galloway & Waldron в Management Accounting (CIMA), 1988–89.',
    application: 'Сначала спрашивай «как это увеличит T?», и только потом — «как снизить I и OE?».',
    related: ['throughput-accounting', 'constraint'],
    sources: ['goldratt-goal', 'goldratt-haystack-1990', 'corbett-1998'],
  },

  // ── 4.3 Reinertsen — 8 groups of the 175 principles (the author's numbering) ──
  {
    id: 'p-reinertsen-e',
    en: 'Reinertsen Group E — Economics',
    ru: 'Группа E — экономика решений',
    group: 'reinertsen',
    author: 'Reinertsen',
    year: 2009,
    statement: 'E3 «If you only quantify one thing, quantify the cost of delay»; E6 U-Curve — важные компромиссы имеют U-оптимум; E17 Sunk Cost — не учитывай уже потраченное; E20 Newsboy — высокая вероятность провала ≠ плохая экономика.',
    meaning: 'Все решения о потоке разработки переводи в экономику; главный переводчик — стоимость задержки (CoD).',
    application: 'Квантифицируй CoD в деньгах в единицу времени и принимай компромиссы по U-кривым, игнорируя невозвратные затраты.',
    related: ['cod', 'cd3-wsjf', 'newsvendor'],
    sources: ['reinertsen-flow', 'lpd2'],
  },
  {
    id: 'p-reinertsen-q',
    en: 'Reinertsen Group Q — Queues',
    ru: 'Группа Q — очереди',
    group: 'reinertsen',
    author: 'Reinertsen',
    year: 2009,
    statement: "Q3 «Capacity utilization increases queues exponentially»; Q11 используй CFD для мониторинга очередей; Q12 Little's Formula; Q13 контролируй размер очереди, а не загрузку.",
    meaning: 'Очереди — главный невидимый источник экономического ущерба в разработке; управляй ими напрямую.',
    application: 'Смотри на размер очереди (CFD), а не на занятость людей; загрузка — плохой ориентир.',
    related: ['p-law-of-utilization', 'little', 'kingman'],
    sources: ['reinertsen-flow', 'lpd2'],
  },
  {
    id: 'p-reinertsen-v',
    en: 'Reinertsen Group V — Variability',
    ru: 'Группа V — вариабельность',
    group: 'reinertsen',
    author: 'Reinertsen',
    year: 2009,
    statement: 'V3 вариабельность не минимизируют и не максимизируют; V5 pooling снижает вариацию; V15 скорость итераций важнее defect rate.',
    meaning: 'В продуктовой разработке вариабельность несёт и ценность (информация), и цену — оптимизируй, а не истребляй.',
    related: ['pooling', 'cv'],
    sources: ['reinertsen-flow', 'lpd2'],
  },
  {
    id: 'p-reinertsen-b',
    en: 'Reinertsen Group B — Batch Size',
    ru: 'Группа B — размер батча',
    group: 'reinertsen',
    author: 'Reinertsen',
    year: 2009,
    statement: 'B1 малые батчи сокращают cycle time; B11 экономичный размер батча = U-кривая; B12 снижай transaction cost на батч.',
    meaning: 'Уменьшение размера партии — самый доступный рычаг сокращения времени цикла и ускорения обратной связи.',
    application: 'Снижай транзакционные издержки на батч — тогда экономичный размер батча падает сам.',
    related: ['batch-ucurve'],
    sources: ['reinertsen-flow', 'lpd2'],
  },
  {
    id: 'p-reinertsen-w',
    en: 'Reinertsen Group W — WIP Constraints',
    ru: 'Группа W — ограничения WIP',
    group: 'reinertsen',
    author: 'Reinertsen',
    year: 2009,
    statement: 'W1 ограничивай WIP; W2 WIP-ограничения форсируют rate-matching; W23 делай WIP видимым.',
    meaning: 'Лимиты незавершёнки — дешёвый механизм управления очередями, работающий даже без точных прогнозов.',
    related: ['wip', 'kanban', 'p-littles-law'],
    sources: ['reinertsen-flow', 'lpd2'],
  },
  {
    id: 'p-reinertsen-f',
    en: 'Reinertsen Group F — Flow (Cadence & Synchronization)',
    ru: 'Группа F — поток: ритм и синхронизация',
    group: 'reinertsen',
    author: 'Reinertsen',
    year: 2009,
    statement: 'F5 регулярный ритм ограничивает накопление вариации; F15 SJF (Shortest Job First); F17 WSJF.',
    meaning: 'Каденция и правильная последовательность работ (SJF/WSJF) уменьшают ущерб от очередей.',
    related: ['cd3-wsjf'],
    sources: ['reinertsen-flow', 'lpd2'],
  },
  {
    id: 'p-reinertsen-ff',
    en: 'Reinertsen Group FF — Fast Feedback',
    ru: 'Группа FF — быстрая обратная связь',
    group: 'reinertsen',
    author: 'Reinertsen',
    year: 2009,
    statement: 'FF7 быстрый feedback уменьшает очереди; FF12 «To detect a smaller signal, reduce the noise».',
    meaning: 'Скорость обратной связи — экономический актив: она уменьшает очереди и цену ошибок.',
    related: ['p-wheeler-detection-rules'],
    sources: ['reinertsen-flow', 'lpd2'],
  },
  {
    id: 'p-reinertsen-d',
    en: 'Reinertsen Group D — Decentralization',
    ru: 'Группа D — децентрализация',
    group: 'reinertsen',
    author: 'Reinertsen',
    year: 2009,
    statement: 'D1 децентрализуй быстро «портящиеся» решения; D7 «There is more value created with overall alignment than local excellence».',
    meaning: 'Скоропортящиеся решения отдавай на места, но удерживай общее выравнивание — оно ценнее локального совершенства.',
    sources: ['reinertsen-flow', 'lpd2'],
  },

  // ── 4.4 Deming ────────────────────────────────────────────────────────────
  {
    id: 'p-sopk',
    en: 'System of Profound Knowledge (SoPK)',
    ru: 'Система глубинных знаний',
    group: 'deming',
    author: 'Deming',
    year: 1993,
    statement: '4 компонента: 1) Appreciation for a system; 2) Knowledge about variation; 3) Theory of knowledge; 4) Psychology.',
    meaning: 'Менеджмент требует одновременно системного взгляда, понимания вариации, теории познания и психологии людей.',
    related: ['p-deming-14-points', 'p-red-bead-experiment'],
    sources: ['deming-new-economics'],
  },
  {
    id: 'p-deming-14-points',
    en: '14 Points for Management',
    ru: '14 пунктов Деминга',
    group: 'deming',
    author: 'Deming',
    year: 1986,
    /*
     * 1986 (Out of the Crisis, pp. 23–24) is correct, but it is NOT the first
     * publication — the same 14 points already appeared in Deming, "Quality,
     * Productivity, and Competitive Position", MIT CAES, 1982. The predecessor is
     * named in meaning so that the card does not read as "the 14 points appeared
     * in 1986".
     */
    statement: 'Кратко: постоянство цели; новая философия; отказ от массового контроля качества; не выбирать поставщика только по цене; постоянное улучшение системы; обучение на рабочем месте; лидерство; изгнание страха; разрушение межведомственных барьеров; отказ от лозунгов и призывов; отказ от числовых квот; право на гордость мастерством; программа образования и самосовершенствования; действие высшего руководства.',
    meaning: 'Программа трансформации менеджмента: качество строится в системе, а не выбивается из людей квотами и страхом. ⚠ «Out of the Crisis» (1986, pp. 23–24) — не первая публикация: те же 14 пунктов уже были в Deming, «Quality, Productivity, and Competitive Position» (MIT CAES, 1982).',
    related: ['p-sopk'],
    sources: ['deming-crisis'],
  },
  {
    id: 'p-red-bead-experiment',
    en: 'Red Bead Experiment',
    ru: 'Эксперимент с красными бусинами',
    group: 'deming',
    author: 'Deming',
    /*
     * The card used to have `sources: []` as "no source in the corpus" — but a
     * source EXISTS: The New Economics, ch. 7 "The Red Beads". The page range in
     * Out of the Crisis could not be confirmed (the scan is lending-only), so the
     * locator is given by The New Economics and verify is removed: the source is
     * now named.
     */
    statement: 'Вариация принадлежит системе; винить и ранжировать рабочих за неё бессмысленно.',
    meaning: 'Результаты работников в стабильной системе определяются системой — рейтинги и наказания за системную вариацию бессмысленны. Локатор: The New Economics, гл. 7 «The Red Beads».',
    related: ['p-sopk', 'p-funnel-experiment'],
    sources: ['deming-new-economics'],
  },
  {
    id: 'p-funnel-experiment',
    en: 'Funnel Experiment',
    ru: 'Эксперимент с воронкой',
    group: 'deming',
    author: 'Deming',
    /*
     * As with the red beads, `sources: []` meant not "no source" but "nobody
     * looked for one". Locator: The New Economics, ch. 9 "The Funnel". For Out of
     * the Crisis secondary sources give pp. 327–332, but with a caveat about the
     * 1982 QPCP edition — so only the reliable locator went into the card.
     */
    statement: 'Tampering (вмешательство в стабильную систему) ухудшает результат — иллюстрация реакции на общие причины как на особые.',
    meaning: 'Подстройка процесса после каждого отклонения (реакция на шум как на сигнал) увеличивает разброс, а не уменьшает его. Локатор: The New Economics, гл. 9 «The Funnel».',
    application: 'Прежде чем «крутить ручки», проверь по контрольной карте: сигнал это или обычная вариация.',
    related: ['p-wheeler-detection-rules', 'p-red-bead-experiment'],
    sources: ['deming-new-economics'],
  },

  // ── 4.5 Western Electric signal detection rules ───────────────────────────
  {
    id: 'p-wheeler-detection-rules',
    en: 'Western Electric Signal Detection Rules (run-tests)',
    ru: 'Правила детекции сигналов (XmR / Western Electric)',
    group: 'wheeler',
    /*
     * CORRECTED after the attribution audit. It used to be: author 'Wheeler', year
     * 2000, sources ['wheeler-uv']. The rules are Western Electric, 1956; Wheeler
     * himself calls them someone else's: "It was not until 1956 and the publication
     * of the Western Electric Statistical Quality Control Handbook that we finally
     * obtained a coherent set of run-tests… These are the Western Electric Zone
     * Tests" and "Detection Rules Two, Three, and Four are the Western Electric
     * run-tests"
     * (spcpress.com/pdf/DJW322.Oct.17.Using Extra Detection Rules.pdf,
     * spcpress.com/pdf/DJW255.pdf).
     *
     * In addition the `wheeler-uv` locator is not confirmed: the official table of
     * contents of the 2nd ed. of "Understanding Variation" has neither a chapter
     * nor an appendix on detection rules
     * (spcpress.com/book__data/toc_understanding_variation.pdf). The right source,
     * `western-electric-1956`, was ALREADY in the corpus — the card just did not
     * reference it. `wheeler-uv` is kept as the second one: Wheeler is the channel
     * through which the rules reached the project, not their author.
     *
     * The TEXT of rule 2 ("two of three", not "three of four") is locked by
     * principles.test.ts; the corpus distortion is also fixed in corpus.md §4.5,
     * and corpus↔code divergence is guarded by corpus-sync.test.ts.
     */
    author: 'Western Electric Co. (излагает Wheeler)',
    year: 1956,
    statement: '1) Точка вне 3-сигма пределов. 2) Две из трёх подряд по одну сторону и дальше 2 сигма от центральной линии. 3) Четыре из пяти подряд по одну сторону и дальше 1 сигма от центральной линии. 4) Восемь точек подряд по одну сторону от центральной линии (run).',
    meaning: 'Формальные правила отличить сигнал (особую причину) от шума (общей вариации) на контрольной карте XmR. ⚠ Правила ввёл Western Electric (Handbook, 1956) — Уилер их излагает и сам называет чужими; ходовое «8 правил Western Electric» — это набор Нельсона (1984), там же run считается по девяти точкам, а не по восьми.',
    application: 'Реагируй на процесс только при срабатывании правила детекции; остальное — шум, вмешательство в который есть tampering.',
    related: ['p-funnel-experiment', 'f-xmr-limits'],
    sources: ['western-electric-1956', 'wheeler-uv'],
  },

  // ── 4.6 Ashby ─────────────────────────────────────────────────────────────
  {
    id: 'p-requisite-variety',
    en: 'Law of Requisite Variety',
    ru: 'Закон необходимого разнообразия',
    group: 'ashby',
    author: 'Ashby',
    year: 1956,
    /*
     * CORRECTED from the primary source. It used to be "Only variety can absorb
     * variety" — Ashby has NO such phrase. Checked against the open PDF
     * (pespmc1.vub.ac.be/books/IntroCyb.pdf), §11/7 p. 206: "This is the law of
     * Requisite Variety. To put it more picturesquely: only variety in R can force
     * down the variety due to D; variety can destroy variety". The word absorb does
     * not occur in the book in this sense — "absorb variety" came from management
     * retellings. The finding was confirmed independently: "absorb" occurs in the
     * book three times, all as "absorbing state".
     *
     * corpus.md §4.6 carries the corrected wording as well. The page is refined
     * too: §11/7 starts at the end of p. 206, the quote itself is on p. 207.
     */
    statement: '«only variety in R can force down the variety due to D; variety can destroy variety» (§11/7, с. 207) — разнообразие регулятора должно быть не меньше разнообразия возмущений: V(R) ≥ V(D).',
    meaning: 'Управляющая система должна располагать не меньшим репертуаром реакций, чем разнообразие возмущений среды. Ходовой пересказ «only variety can absorb variety» — НЕ цитата Эшби.',
    related: ['p-conant-ashby'],
    sources: ['ashby-1956'],
  },
  {
    id: 'p-conant-ashby',
    en: 'Conant–Ashby (Good Regulator) Theorem',
    ru: 'Теорема Конанта–Эшби о хорошем регуляторе',
    group: 'ashby',
    author: 'Conant & Ashby',
    year: 1970,
    /*
     * The quote is verbatim, but it is the TITLE of the paper, not the statement of
     * the theorem. In the body: "Theorem: The simplest optimal regulator R of a
     * reguland S produces events R which are related to the events S by a mapping
     * h: S→R". The publication data 1(2):89–97 is confirmed.
     */
    statement: '«Every good regulator of a system must be a model of that system» (НАЗВАНИЕ статьи). Сама теорема в тексте: «The simplest optimal regulator R of a reguland S produces events R which are related to the events S by a mapping h: S→R».',
    meaning: 'Хорошо управлять системой можно, только имея (явную или неявную) модель этой системы. ⚠ Ходовая формула — заголовок статьи; формальная теорема сказана иначе и слабее.',
    related: ['p-requisite-variety'],
    sources: ['conant-ashby-1970'],
  },

  // ── 4.7 Goodhart / Campbell ───────────────────────────────────────────────
  {
    id: 'p-goodhart',
    en: "Goodhart's Law (original)",
    ru: 'Закон Гудхарта (оригинал 1975)',
    group: 'goodhart-campbell',
    author: 'Goodhart',
    year: 1975,
    /*
     * The year and the title are correct, but the VERBATIM wording is confirmed
     * only from the 1984 reprint (Monetary Theory and Practice, p. 96). A second
     * version circulates in the literature — "…will tend to break down when
     * pressure is applied to it for control purposes" — and it is claimed that
     * there were TWO publications in 1975. The 1975 primary source could not be
     * opened.
     */
    statement: '«Any observed statistical regularity will tend to collapse once pressure is placed upon it for control purposes» (критика монетарной политики).',
    meaning: 'Статистическая закономерность разрушается, как только на неё начинают давить в целях управления. ⚠ Дословность сверена по переизданию 1984 (Monetary Theory and Practice, с. 96); в литературе ходит вторая редакция — «will tend to break down when pressure is applied to it».',
    related: ['p-strathern', 'p-campbell'],
    sources: ['goodhart-1975'],
  },
  {
    id: 'p-strathern',
    en: 'Strathern Formulation',
    ru: 'Формулировка Стратерн (популярный «закон Гудхарта»)',
    group: 'goodhart-campbell',
    author: 'Strathern',
    year: 1997,
    statement: '«When a measure becomes a target, it ceases to be a good measure».',
    meaning: 'Метрика, превращённая в цель, перестаёт быть хорошей метрикой.',
    related: ['p-goodhart', 'p-campbell'],
    sources: ['strathern-1997'],
  },
  {
    id: 'p-campbell',
    en: "Campbell's Law",
    ru: 'Закон Кэмпбелла',
    group: 'goodhart-campbell',
    author: 'Campbell (датировка корпуса: 1976/1979)', // the dating follows the corpus
    year: 1976,
    statement: '«The more any quantitative social indicator is used for social decision-making, the more subject it will be to corruption pressures and the more apt it will be to distort and corrupt the social processes it is intended to monitor».',
    meaning: 'Чем сильнее количественный индикатор используется для принятия решений, тем сильнее он подвержен искажениям и тем сильнее коррумпирует наблюдаемый процесс.',
    related: ['p-goodhart', 'p-strathern'],
    sources: ['campbell-1976'],
  },

  // ── 4.8 Conway ────────────────────────────────────────────────────────────
  {
    id: 'p-conway',
    en: "Conway's Law",
    ru: 'Закон Конвея',
    group: 'conway',
    author: 'Melvin E. Conway',
    year: 1968,
    statement: "«Organizations which design systems... are constrained to produce designs which are copies of the communication structures of these organizations». Популярная форма: «Any organization that designs a system will produce a design whose structure is a copy of the organization's communication structure».",
    meaning: 'Архитектура системы копирует структуру коммуникаций проектирующей её организации.',
    related: ['p-reverse-conway', 'p-team-topologies-teams'],
    sources: ['conway-1968'],
  },
  {
    id: 'p-reverse-conway',
    en: 'Inverse (Reverse) Conway Maneuver',
    ru: 'Обратный манёвр Конвея',
    group: 'conway',
    /*
     * "Not attributed in the corpus" turned out to be a wrong description of
     * reality — an attribution EXISTS, nobody had looked for it. The term was
     * introduced by Jonny LeRoy and Matt Simons, "Dealing with creaky legacy
     * platforms", Cutter IT Journal, December 2010: "In what could be termed an
     * 'inverse Conway maneuver'…". It was popularized by the ThoughtWorks
     * Technology Radar (the "Inverse Conway Maneuver" entry, 2014-07-08).
     * Skelton & Pais are NOT the authors of the term.
     */
    author: 'Jonny LeRoy & Matt Simons',
    year: 2010,
    statement: 'Намеренно менять структуру команд и коммуникаций, чтобы получить желаемую архитектуру системы («In what could be termed an "inverse Conway maneuver"…»).',
    meaning: 'Раз архитектура копирует коммуникации — проектируй сначала структуру команд под целевую архитектуру. ⚠ Автор термина — LeRoy & Simons (Cutter IT Journal, 2010), популяризатор — ThoughtWorks Technology Radar (2014); Skelton & Pais термин не вводили.',
    related: ['p-conway', 'p-team-topologies-teams'],
    sources: ['leroy-simons-2010'],
  },

  // ── 4.9 Team Topologies (Skelton & Pais, 2019) ────────────────────────────
  {
    id: 'p-team-topologies-teams',
    en: 'Team Topologies: Four Team Types',
    ru: 'Team Topologies: 4 типа команд',
    group: 'team-topologies',
    author: 'Skelton & Pais',
    year: 2019,
    statement: 'Stream-aligned (на поток ценности), platform (внутренняя платформа как продукт), enabling (усиление/апскилл), complicated-subsystem (сложная специализированная подсистема).',
    meaning: 'Четыре достаточных типа команд; опирается на закон Конвея и управление когнитивной нагрузкой.',
    related: ['p-team-topologies-interactions', 'p-conway'],
    sources: ['team-topologies-2019'],
  },
  {
    id: 'p-team-topologies-interactions',
    en: 'Team Topologies: Three Interaction Modes',
    ru: 'Team Topologies: 3 режима взаимодействия',
    group: 'team-topologies',
    author: 'Skelton & Pais',
    year: 2019,
    statement: 'Collaboration (совместная работа на время открытия), X-as-a-Service (сервис с чёткими границами), facilitating (менторство/устранение препятствий).',
    meaning: 'Три режима взаимодействия команд; выбор режима — осознанное архитектурное решение, а не стихия.',
    related: ['p-team-topologies-teams', 'p-reverse-conway'],
    sources: ['team-topologies-2019'],
  },

  // ── 4.10 Meadows — 12 leverage points ─────────────────────────────────────
  {
    id: 'p-meadows-leverage-points',
    en: 'Leverage Points: Places to Intervene in a System',
    ru: '12 точек воздействия на систему',
    group: 'meadows',
    author: 'Meadows',
    year: 1999,
    statement: 'По возрастанию эффективности: 12) Константы, параметры, числа (субсидии, налоги, стандарты). 11) Размеры буферов и стабилизирующих запасов относительно потоков. 10) Структура запасов и потоков. 9) Длительность задержек относительно скорости изменений. 8) Сила отрицательных обратных связей. 7) Усиление положительных обратных связей. 6) Структура информационных потоков (у кого есть доступ). 5) Правила системы (стимулы, наказания, ограничения). 4) Власть добавлять/менять/самоорганизовывать структуру. 3) Цели системы. 2) Парадигма/менталитет, из которого система возникает. 1) Власть выходить за пределы парадигм.',
    meaning: 'Иерархия рычагов вмешательства в систему: крутить параметры — слабейший рычаг, менять цели и парадигму — сильнейший.',
    application: 'Прежде чем менять «числа» (точка 12), проверь, нет ли рычага выше: информационные потоки, правила, цели.',
    sources: ['meadows-1999', 'donellameadows-org'],
  },

  // ── 4.11 Other laws ───────────────────────────────────────────────────────
  {
    id: 'p-brooks',
    en: "Brooks's Law",
    ru: 'Закон Брукса',
    group: 'misc',
    author: 'Brooks',
    year: 1975,
    // The year and the primary source used to be missing entirely. The Mythical Man-Month
    // (1975), verbatim: "Adding manpower to a late software project makes it later".
    statement: '«Adding manpower to a late software project makes it later» — добавление людей в опаздывающий программный проект задерживает его ещё сильнее.',
    meaning: 'Новые люди в горящем проекте увеличивают коммуникационную нагрузку и время на онбординг быстрее, чем добавляют мощности. Первоисточник: Brooks, The Mythical Man-Month (1975).',
    sources: ['brooks-1975'],
  },
  {
    id: 'p-parkinson',
    en: "Parkinson's Law",
    ru: 'Закон Паркинсона',
    group: 'misc',
    author: 'Parkinson',
    year: 1955,
    /*
     * Neither year nor source used to be given. The first publication is an essay
     * in The Economist, 19 November 1955 (verbatim: "Work expands so as to fill the
     * time available for its completion"); the book — John Murray, 1958. The year
     * of the card is the year of the FIRST publication, not of the book.
     */
    statement: '«Work expands so as to fill the time available for its completion» — работа заполняет всё отведённое на неё время.',
    meaning: 'Щедрые сроки не создают запас — работа растягивается на весь выделенный срок. Первая публикация — эссе в The Economist (ноябрь 1955); книга — John Murray, 1958.',
    sources: ['parkinson-1955'],
  },
  {
    id: 'p-kingman-insight',
    en: "Kingman's formula (heavy-traffic approximation)",
    ru: 'Формула Кингмана (обоснование VUT)',
    group: 'misc',
    author: 'Kingman (нотацию VUT ввели Hopp & Spearman)',
    year: 1961,
    /*
     * "Kingman's Insight" is a name that does not exist in the literature (the
     * established ones are Kingman's formula / Kingman's approximation). The year
     * 1961 is correct, but the V×U×T presentation ITSELF belongs to Hopp &
     * Spearman: Kingman's paper has no such notation. The attribution is split so
     * that the card does not credit Kingman with someone else's notation.
     */
    statement: 'При ρ→1 задержка растёт нелинейно (обоснование VUT).',
    meaning: 'Математическое ядро закона загрузки: ожидание пропорционально вариабельности × загрузке × времени и взрывается при ρ→1. ⚠ Разложение в виде V × U × T — подача Hopp & Spearman; в работе Кингмана (1961) такой нотации нет, как нет и названия «Kingman\'s Insight» — в литературе принято «Kingman\'s formula».',
    related: ['kingman', 'f-kingman-vut', 'p-law-of-utilization'],
    sources: ['kingman-1961', 'factory-physics'],
  },
  {
    id: 'p-bezos-doors',
    en: 'Bezos Type 1 / Type 2 Decisions',
    ru: 'Решения типа 1 и 2 (одно- и двусторонние двери)',
    group: 'misc',
    author: 'Bezos',
    year: 2015,
    statement: "«Some decisions are consequential and irreversible or nearly irreversible – one-way doors – and these decisions must be made methodically, carefully, slowly, with great deliberation and consultation. If you walk through and don't like what you see on the other side, you can't get back to where you were before. We can call these Type 1 decisions. But most decisions aren't like that – they are changeable, reversible – they're two-way doors».",
    meaning: 'Необратимые решения («односторонняя дверь», Type 1) принимай медленно и методично; обратимые (Type 2, «двусторонняя дверь») — быстро.',
    application: 'Сначала классифицируй решение: обратимое → решай быстро; необратимое → замедлись и консультируйся.',
    sources: ['bezos-2015'],
  },
  {
    id: 'p-muda',
    en: '7/8 Types of Muda (Lean)',
    ru: '7/8 видов муда (потерь)',
    group: 'misc',
    /*
     * There used to be no attribution at all, and the 8th waste stood in the same
     * line as if from the same source. The SEVEN wastes are Taiichi Ohno, Toyota
     * Production System (Japanese 1978 / English 1988). The EIGHTH is NOT Ohno's:
     * "This is not part of Ohno's original framework", it was added by Western
     * practitioners and has no single author. So the author is split, and the 8th
     * is moved out of the list into a caveat.
     */
    author: 'Семь потерь — Taiichi Ohno (1978/1988); 8-я — добавка западных практиков, автора нет',
    year: 1978,
    statement: 'Перепроизводство, ожидание, транспортировка, лишняя обработка, запасы, лишние движения, дефекты. ⚠ Восьмая потеря (нереализованный человеческий потенциал) в исходную рамку Оно НЕ входит — добавлена позже западными практиками.',
    meaning: 'Классификация потерь Lean: всё, что не добавляет ценности клиенту, — кандидат на устранение. Первоисточник семи потерь — Ohno, Toyota Production System (яп. 1978, англ. 1988); восьмая потеря автора не имеет.',
    sources: ['ohno-tps'],
  },

  /* ═══════════════════════════════════════════════════════════════════════
   * Corpus section 6.
   *
   * Provenance here is twofold and marked explicitly:
   *  • entries with a literature source are the authors' formulations;
   *  • entries with the `ops-analytic` source are properties of SPECIFIC
   *    project models, confirmed by measurements of the computation core. They
   *    are not laws of nature and must not be presented as such; their author
   *    is stated honestly.
   * No `statement` carries a computed number — numeric anchors are in
   * corpus.md §6 and in tests (otherwise the reference solves the problem for
   * the player).
   * ═══════════════════════════════════════════════════════════════════════ */

  // ── SPC: capability, ARL, tampering ───────────────────────────────────
  {
    id: 'p-capability-requires-stability',
    en: 'Capability indices require a stable process',
    ru: 'Индексы способности имеют смысл только на стабильном процессе',
    group: 'wheeler',
    author: 'Wheeler; Montgomery',
    /*
     * External confirmation was NOT obtained — neither source has a locator (no
     * page, no section), and no check was done. The claim itself is generally
     * accepted, but "well known" ≠ "verified": the debt is marked verify: true so
     * that the card carries the [verify] badge in the UI instead of staying silent.
     */
    statement: 'Индекс способности, посчитанный на статистически неуправляемом процессе, описывает прошлое и ничего не обещает о будущем.',
    meaning: 'Cpk — прогноз доли годного, а прогноз возможен только там, где процесс предсказуем. Сначала стабильность по карте, потом способность. ⚠ Локатор ни у Уилера, ни у Монтгомери не назван — атрибуция не сверена (аудит Ф52 п.7).',
    application: 'Перед тем как называть Cpk, проверь ряд на сигналы особых причин; при их наличии сообщай не индекс, а факт нестабильности.',
    related: ['f-capability-indices', 'p-wheeler-detection-rules', 't-process-stability', 'm-cp-cpk'],
    sources: ['wheeler-uv', 'montgomery-sqc'],
    verify: true,
  },
  {
    id: 'p-short-vs-long-sigma',
    en: 'Short-term sigma hides drift between subgroups',
    ru: 'Короткая сигма не видит дрейф между подгруппами',
    group: 'wheeler',
    author: 'Montgomery',
    // montgomery-sqc and aiag-spc-2005 have no locators and no check was done
    // (the same SPC batch as p-capability-requires-stability).
    // The debt is marked verify: true rather than left silent.
    statement: 'Разрыв между способностью (по внутригрупповой сигме) и пригодностью (по общей) есть мера дрейфа процесса, а не расхождение методик.',
    meaning: 'Оценка сигмы по размахам смотрит только на соседние точки, поэтому медленное смещение среднего в неё не попадает — и способность выходит красивее пригодности. ⚠ Атрибуция к Монтгомери локатором не подтверждена (аудит Ф52 п.7).',
    application: 'Отчитывайся обоими индексами. Если они заметно расходятся — ищи не ошибку расчёта, а причину дрейфа.',
    related: ['f-capability-indices', 'f-sigma-from-range', 'm-pp-ppk', 't-capability-vs-performance'],
    sources: ['aiag-spc-2005', 'montgomery-sqc', 'ops-analytic'],
    verify: true,
  },
  {
    id: 'p-arl-sensitivity-tradeoff',
    en: 'Sensitivity and false alarms trade off',
    ru: 'Чувствительность карты покупается ложными тревогами',
    group: 'wheeler',
    author: 'Champ & Woodall',
    year: 1987,
    statement: 'Каждое добавленное правило серий сокращает время до обнаружения реального сдвига и одновременно сокращает среднюю длину серии до ЛОЖНОЙ тревоги.',
    meaning: 'Набор правил — не «настройка качества», а выбор точки на компромиссе: больше правил означает и более быстрый отклик, и более частые пустые остановки.',
    application: 'Выбирай набор правил под цену остановки: там, где остановка дорога, лишняя чувствительность разоряет.',
    related: ['f-arl-shewhart', 'p-wheeler-detection-rules', 'm-arl', 'm-false-alarm-rate'],
    sources: ['champ-woodall-1987', 'western-electric-1956', 'nelson-1984', 'ops-analytic'],
  },
  {
    id: 'p-funnel-rules-variance',
    en: 'Deming funnel: compensation inflates variance',
    ru: 'Воронка Деминга: компенсация раздувает дисперсию',
    group: 'deming',
    author: 'Deming',
    /*
     * The former wording — aiming WITH COMPENSATION of the last deviation doubles
     * the variance — read equally as rule 2 and as rule 3, while rule 3 gives NOT a
     * doubling but diverging oscillations. The rules are now named by number and
     * reference point: rule 2 — shift by −z from the LAST POSITION OF THE FUNNEL
     * (variance ×2); rule 3 — shift from the TARGET (explosive oscillations);
     * rule 4 — the funnel over the last HIT (random walk).
     */
    statement: 'Правило 2 (сдвиг воронки на −z от её ПОСЛЕДНЕГО ПОЛОЖЕНИЯ) удваивает дисперсию; правило 3 (сдвиг на −z от МИШЕНИ) даёт расходящиеся колебания; правило 4 (воронка над последним ПОПАДАНИЕМ) превращает процесс в случайное блуждание, у которого разброс растёт без предела.',
    meaning: 'Формальная цена tampering: реакция на шум не просто бесполезна, она ухудшает результат тем сильнее, чем дольше её применяют. ⚠ Три правила подстройки дают ТРИ разных исхода — путать их нельзя: удвоение дисперсии (правило 2) ≠ расходящиеся колебания (правило 3) ≠ случайное блуждание (правило 4).',
    application: 'Если правило подстройки «компенсируем прошлый промах» — это правило воронки, и оно объясняет рост разброса без всяких внешних причин. Сначала выясни точку отсчёта компенсации (последнее положение воронки или мишень) — от неё зависит, какой из трёх исходов вы наблюдаете.',
    related: ['p-funnel-experiment', 'f-funnel-variance', 't-tampering'],
    sources: ['deming-crisis', 'deming-new-economics', 'ops-analytic'],
  },

  // ── Inventory ──────────────────────────────────────────────────────────
  {
    id: 'p-service-level-is-ambiguous',
    en: 'Service level is ambiguous until you name which one',
    ru: 'Уровень сервиса неопределён, пока не сказано какой',
    group: 'misc',
    author: 'Silver, Pyke & Thomas (учебная традиция)',
    statement: 'Цикловой уровень сервиса и доля спроса из наличия — разные величины, и одно и то же требование по ним даёт разные страховые запасы.',
    meaning: 'Первый отвечает на вопрос «как часто мы уйдём в минус», второй — «какую долю спроса мы не отгрузим». Клиент обычно имеет в виду второй, а формулы по умолчанию считают первый.',
    application: 'Прежде чем считать страховой запас, добейся от заказчика ответа, какой именно сервис он требует; иначе ответ будет верным на неверный вопрос.',
    related: ['f-service-levels', 'm-cycle-service-level', 'm-fill-rate', 't-fill-rate-term'],
    sources: ['goetschalckx-lsd', 'silver-pyke-thomas', 'ops-analytic'],
  },
  {
    id: 'p-lead-time-variability-dominates',
    en: 'Lead time variability multiplies mean demand',
    ru: 'Разброс срока поставки умножается на средний спрос',
    group: 'misc',
    /*
     * The attribution used to hang on Silver, Pyke & Thomas, but the formula could
     * not be checked against the SPT text (the preview stops at the table of
     * contents; the topic is there — §6.10 "Variability in the Replenishment Lead
     * Time Itself"). The VERIFIED locator is Goetschalckx, ch. 5, eq. (5.58)–(5.59):
     * SI = k·√(LT·CVd² + VarLT)·d, the Harvey Foods example √(0.5·35.4² + 200²·0.125²) =
     * 35.4. The confirmed source comes first in author and in sources.
     */
    author: 'Goetschalckx (конспект курса, гл. 5); тема — также Silver, Pyke & Thomas',
    statement: 'В разбросе спроса за срок поставки нестабильность срока входит помноженной на СРЕДНИЙ спрос, а нестабильность спроса — только на корень из среднего срока.',
    meaning: 'Поэтому ненадёжный поставщик обычно дороже капризного спроса: у первого множитель — весь объём бизнеса, у второго — лишь его колебание. Проверенный локатор — Goetschalckx, гл. 5, ур. (5.58)–(5.59); по тексту Silver, Pyke & Thomas формулу сверить не удалось.',
    application: 'При выборе, куда вкладываться, сначала посчитай вклад срока и вклад спроса раздельно — порядок обычно оказывается не тем, что подсказывает интуиция.',
    related: ['f-sigma-ddlt', 'f-safety-stock', 'm-sigma-ddlt', 't-lead-time-demand'],
    sources: ['goetschalckx-lsd', 'silver-pyke-thomas', 'ops-analytic'],
  },

  // ── LP and duality ─────────────────────────────────────────────────────
  {
    id: 'p-lp-duality',
    en: 'Every allocation problem has a valuation twin',
    ru: 'У каждой задачи распределения есть задача оценки',
    group: 'lp-duality',
    /*
     * CORRECTED after the attribution audit. It used to be: author 'Dantzig (LP
     * theory)'. Dantzig is the author of the SIMPLEX METHOD (1947); duality is not
     * his: "George B. Dantzig, who devised the simplex method in 1947, and John
     * von Neumann, who established the theory of duality that same year"; "The
     * theory of linear programming duality is attributed to Von Neumann [vN63] and
     * Gale, Kuhn and Tucker [GKT51]". Von Neumann presented duality orally (autumn
     * 1947), published in the Collected Works (1963); the first published proof is
     * Gale, Kuhn & Tucker, "Linear programming and the theory of games", in:
     * Koopmans (ed.), Activity Analysis…, Cowles Commission Monograph 13, 1951 —
     * THE SAME volume from which the repo already cites Dantzig's chapter
     * (pp. 339–347); GKT is there too, pp. 317–329.
     * The GKT pages differ between sources (317–329 and 317–335) — the source
     * label names both; it cannot be settled without the printed volume.
     */
    author: 'von Neumann (1947); Gale, Kuhn & Tucker (1951)',
    year: 1951,
    statement: 'Каждой задаче распределения ограниченных ресурсов отвечает двойственная задача их оценки, и в оптимуме значения обеих совпадают.',
    meaning: 'План и цены ресурсов — две стороны одного решения. Решив «что делать», вы автоматически получаете «сколько стоит каждый ресурс», и наоборот. ⚠ Дантциг — автор симплекс-метода, а не теории двойственности: её приписывают фон Нейману (1947, устно) и Гейлу–Куну–Такеру (1951, первая публикация доказательства).',
    application: 'Не заказывай отдельное исследование «во сколько нам обходится нехватка X» — эта величина уже посчитана вместе с планом.',
    related: ['f-lp-duality', 'f-complementary-slackness', 't-duality', 'm-shadow-price'],
    sources: ['gale-kuhn-tucker-1951', 'mit-15053', 'dantzig-lp', 'hillier-lieberman'],
  },
  {
    id: 'p-shadow-price-is-local',
    en: 'A shadow price is a derivative, not a valuation',
    ru: 'Теневая цена — производная, а не оценка ресурса',
    group: 'lp-duality',
    author: 'Теория ЛП (учебная традиция)',
    /*
     * The locator via hillier-lieberman "ch. 3" was FALSE. In the 11th ed.
     * (McGraw-Hill, ©2021) ch. 3 is "Introduction to LP" (the Wyndor Glass anchor,
     * §3.1); duality is ch. 6 "Duality Theory", shadow prices and sensitivity —
     * ch. 7. The claim itself is confirmed verbatim from MIT 15.053 Lecture 6.
     */
    statement: 'Теневая цена показывает прирост оптимума на единицу ресурса и действует только внутри диапазона, где базис не меняется; за его границей ставка становится другой, часто нулевой.',
    meaning: 'Цена локальна. «Ресурс стоит столько-то» верно про следующую единицу, а не про любую следующую партию.',
    application: 'Перед покупкой мощности спрашивай не только цену, но и допустимый прирост: сверх него деньги уходят в выброшенную мощность.',
    related: ['f-rhs-range', 'f-lp-duality', 'm-allowable-range', 't-allowable-range'],
    sources: ['mit-15053', 'hillier-lieberman', 'ops-analytic'],
  },
  {
    id: 'p-complementary-slackness',
    en: 'Slack or price, never both',
    ru: 'Либо запас, либо цена — но не оба сразу',
    group: 'lp-duality',
    /*
     * The author used to be an address-less "LP theory (optimality conditions)".
     * The specific address: Gale, Kuhn & Tucker (1951) — there it is the
     * "equilibrium theorem"; the general (nonlinear) case — Karush (1939) /
     * Kuhn–Tucker (1951) → KKT. The GKT 1951 text itself was not found for free;
     * the link comes from secondary surveys, so gale-kuhn-tucker-1951 has
     * `verified: 'secondary'`. The Hillier & Lieberman locator is fixed: duality —
     * ch. 6, sensitivity — ch. 7 (not 3).
     */
    author: 'Gale, Kuhn & Tucker (1951) — «equilibrium theorem»; общий случай — Karush (1939) / Kuhn–Tucker (1951)',
    year: 1951,
    statement: 'В оптимуме у каждого ограничения произведение его неизрасходованного запаса на его цену равно нулю, и у каждой переменной произведение её значения на её приведённую стоимость тоже.',
    meaning: 'Ресурс, который не израсходован полностью, ничего не стоит; за ресурс, у которого есть цена, вы платите ровно тем, что он кончился.',
    application: 'Это машинная проверка ответа: обе величины ненулевые у одного ограничения — значит, где-то ошибка, а не редкий случай.',
    related: ['f-complementary-slackness', 'f-reduced-cost', 't-complementary-slackness', 't-binding-constraint'],
    sources: ['gale-kuhn-tucker-1951', 'dantzig-lp', 'hillier-lieberman'],
  },
  {
    id: 'p-cheap-lever-beats-big-constraint',
    en: 'Prices, not sizes, rank the interventions',
    ru: 'Ранг интервенций задают цены, а не размеры ограничений',
    group: 'lp-duality',
    author: 'Замер проекта (ops-architect, Ф32/Ф41)',
    statement: 'Порядок «что расширять» определяется отношением теневой цены ресурса к цене его расширения, а не величиной ограничения и не коэффициентами целевой функции.',
    meaning: 'Дешёвый рычаг регулярно обходит «главное узкое место». Это арифметика отношения, а не парадокс, и она объясняет, почему интуитивный выбор «расшиваем самое узкое» проигрывает.',
    application: 'Считай отдачу на вложенный рубль по каждому ресурсу, а не выбирай ресурс по тому, насколько он «главный».',
    related: ['f-lp-duality', 'f-rhs-range', 'm-shadow-price', 'p-five-focusing-steps'],
    sources: ['ops-analytic'],
  },

  // ── ToC as a procedure ─────────────────────────────────────────────────
  {
    id: 'p-toc-product-mix-ranking',
    en: 'Rank the mix by throughput per constraint unit',
    ru: 'Продуктовый микс ранжируют по проходу на единицу ограничения',
    group: 'goldratt',
    author: 'Goldratt',
    year: 1990,
    statement: 'Продукты набирают по убыванию прохода на единицу времени ОГРАНИЧЕНИЯ, а не по марже единицы продукта.',
    meaning: 'Прибыльный на штуку продукт может быть убыточным на минуту узкого места; именно минуты ограничения, а не штуки, являются дефицитным ресурсом.',
    application: 'Считай проход на минуту ограничения для каждого продукта и набирай план сверху вниз, пока хватает ограничения и спроса.',
    related: ['f-throughput-per-constraint-minute', 'f-throughput-accounting', 'm-throughput-per-constraint-minute', 't-product-mix'],
    sources: ['goldratt-toc-1990', 'goldratt-haystack-1990', 'ops-analytic'],
  },
  {
    id: 'p-toc-heuristic-equals-lp-when-single',
    en: 'The ToC mix heuristic is optimal only with one binding resource',
    ru: 'Эвристика ToC оптимальна только при ОДНОМ перегруженном ресурсе',
    group: 'goldratt',
    author: 'Plenert; замер проекта (ops-architect, Ф33)',
    year: 1993,
    statement: 'Ранжирование по проходу на единицу ограничения совпадает с оптимумом ровно тогда, когда ограничивающий ресурс один; при нескольких одновременно перегруженных ресурсах оно систематически проигрывает линейному программированию.',
    meaning: 'Правило ToC — не приближение с малой ошибкой, а точный метод в узком классе задач. Вне класса ошибка не мала, а значима. ⚠ Luebbe & Finch стоят здесь как источник ЭКВИВАЛЕНТНОСТИ при одном ограничении («In their examples LP and the $ return/constraint unit analysis give identical results» — цит. по Balakrishnan & Cheng, 2000), а НЕ как источник субоптимальности; за расхождение при нескольких ограничениях отвечает Plenert (1993).',
    application: 'Сначала посчитай загрузку всех ресурсов при полном спросе. Один перегружен — считай по ToC; два и больше — нужен ЛП.',
    related: ['f-throughput-per-constraint-minute', 'f-lp-canonical', 'm-lp-heuristic-gap', 'p-toc-product-mix-ranking'],
    sources: ['plenert-1993', 'luebbe-finch-1992', 'ops-analytic'],
  },
  {
    id: 'p-elevation-hits-migration',
    en: 'Elevation pays only up to constraint migration',
    ru: 'Расширение окупается только до переезда ограничения',
    group: 'goldratt',
    author: 'Goldratt; замер проекта (ops-architect, Ф33)',
    statement: 'Прирост пропускной способности при расширении ограничения линеен ровно до момента, когда ограничением становится следующий кандидат; купленная сверх этого мощность прохода не приносит.',
    meaning: 'Это тот же излом, что и граница действия теневой цены, только выраженный в мощности. Линейная экстраполяция «расширил вдвое — получил вдвое» переоценивает эффект. ⚠ Замером проекта (Ф33) утверждение подтверждено, а привязка к книге Голдратта 1990 — НЕТ: локатор не найден, «constraint migration» в полном тексте Watson et al. 2007 — ноль вхождений (аудит Ф52 п.7).',
    application: 'Перед покупкой узнай, где стоит следующий предел (второй ресурс или рынок), и не покупай мощности больше, чем до него.',
    related: ['f-migration-factor', 'f-toc-capacity', 'f-rhs-range', 't-constraint-migration'],
    sources: ['goldratt-toc-1990', 'ops-analytic'],
    verify: true,
  },
  {
    id: 'p-subordination-buys-inventory-not-output',
    en: 'Subordination buys inventory reduction, not throughput',
    ru: 'Подчинение покупает не выпуск, а снижение запасов',
    group: 'goldratt',
    author: 'Goldratt; замер проекта (ops-architect, Ф33)',
    statement: 'Запуск в темпе ограничения даёт тот же выпуск, что и запуск по спросу, потому что выпуск задаёт ограничение; вся разница приходится на незавершённое производство.',
    meaning: 'Обещать от подчинения рост выпуска — ошибка. Оно окупается запасами, сроком и предсказуемостью, а не проходом. ⚠ Утверждение держится на замере проекта (Ф33); локатор в книге Голдратта 1990 не найден (аудит Ф52 п.7).',
    application: 'Формулируй ожидаемый эффект внедрения вытягивания в единицах запаса и срока, а не в единицах выпуска — иначе проект будет объявлен провальным на верных числах.',
    related: ['f-rope-release', 'p-drum-buffer-rope', 'p-law-of-conservation-of-material', 't-subordinate'],
    sources: ['goldratt-toc-1990', 'ops-analytic'],
    verify: true,
  },
  {
    id: 'p-buffer-needs-protective-capacity',
    en: 'A buffer without protective capacity is single-use',
    ru: 'Буфер без защитной мощности — одноразовый',
    group: 'goldratt',
    author: 'Goldratt; замер проекта (ops-architect, Ф33)',
    statement: 'Буфер восстанавливается только за счёт избытка мощности выше по потоку; если подчинение срезало эту мощность ровно до темпа ограничения, потраченный буфер не восстанавливается никогда.',
    meaning: 'Защитная мощность — не «жирок», а условие работоспособности буфера. Оптимизация загрузки соседей ограничения до сотни процентов ломает защиту, ничего не давая взамен. ⚠ Понятие «protective capacity» подтверждается отдельно (Louw, Stellenbosch: «protective capacity: extra capacity at non-constraints above the system constraint\'s capacity»), но НЕ по книге Голдратта 1990: в полном тексте Watson et al. 2007 термин не встречается ни разу (аудит Ф52 п.7).',
    application: 'Проверяй не только размер буфера, но и время его восстановления; бесконечное время восстановления — отказ конструкции, а не мелкий недостаток.',
    related: ['f-buffer-protection', 'p-drum-buffer-rope', 'p-variability-buffering-law', 't-protective-capacity'],
    sources: ['goldratt-toc-1990', 'ops-analytic'],
    verify: true,
  },

  // ── Cost accounting (ABC / TDABC) ──────────────────────────────────────
  {
    id: 'p-rate-on-practical-capacity',
    en: 'Charge the rate on practical capacity',
    ru: 'Ставку считают на практическую мощность',
    group: 'kaplan',
    author: 'Kaplan & Anderson',
    year: 2004,
    statement: 'Ставка стоимости ресурса считается делением его затрат на практическую мощность, а не на фактически потреблённое время.',
    meaning: 'Иначе ставка растёт при падении загрузки, и продукт «дорожает» ровно оттого, что его стали меньше делать. Практическая мощность оценивается как доля теоретической — и эта доля есть эвристика цеха, которую надо называть числом.',
    application: 'Считай ставку от практической мощности; долю практической мощности фиксируй явно и обосновывай, а не бери по умолчанию.',
    related: ['f-tdabc-rate', 'm-capacity-cost-rate', 't-practical-capacity'],
    sources: ['kaplan-anderson-wp2004'],
  },
  {
    id: 'p-idle-cost-not-smeared',
    en: 'Show idle capacity as a separate line',
    ru: 'Простой показывают отдельной строкой',
    group: 'kaplan',
    author: 'Kaplan & Anderson',
    year: 2004,
    statement: 'Стоимость неиспользованной мощности выделяется отдельной строкой и не распределяется по продуктам.',
    meaning: 'Распределение простоя по выпуску прячет управленческое решение (сколько мощности мы содержим) внутри себестоимости продукта и превращает его в аргумент за повышение цены.',
    application: 'Требуй в отчёте о себестоимости строку «стоимость простоя»; её отсутствие означает, что она уже сидит в цене продуктов.',
    related: ['f-tdabc-rate', 'm-unused-capacity-cost', 't-absorption-costing', 't-cost-of-unused-capacity'],
    sources: ['kaplan-anderson-wp2004', 'ops-analytic'],
  },
  {
    id: 'p-absorption-vs-throughput-choice',
    en: 'Full cost and throughput can rank products oppositely',
    ru: 'Полная себестоимость и проход ранжируют продукты по-разному',
    group: 'kaplan',
    author: 'Замер проекта (ops-architect, Ф36–38)',
    statement: 'Ранжирование продуктов по марже над полной себестоимостью и по проходу на единицу ограничения может дать противоположный порядок, и цена ошибки считается деньгами.',
    meaning: 'Полная себестоимость несёт в себе разнесённые постоянные расходы, которые от решения «делать или не делать» не меняются; на коротком горизонте они не релевантны.',
    application: 'На горизонте, где мощность фиксирована, решай по проходу; на горизонте, где мощность покупается, — по полным затратам с явной ценой мощности.',
    related: ['f-throughput-accounting', 'f-tdabc-rate', 'm-net-profit-ta', 't-absorption-costing'],
    sources: ['ops-analytic'],
  },

  // ── Investment appraisal ───────────────────────────────────────────────
  {
    id: 'p-irr-multiple-roots',
    en: 'The IRR rule requires a unique root',
    ru: 'Правило IRR требует единственного корня',
    group: 'corporate-finance',
    author: 'Корпоративные финансы (учебная традиция)',
    statement: 'У денежного потока с несколькими сменами знака внутренних норм доходности может быть несколько или ни одной, и тогда правило «принять, если доходность выше барьера» неприменимо.',
    /*
     * The thesis itself is in BMA verbatim ("Multiple rates of return… several
     * IRRs or no IRR at all", "Pitfall 2—Multiple Rates of Return"), but the
     * JUSTIFICATION by Descartes' rule of signs is ABSENT from BMA chapters 5–6 —
     * it is the project's addition. This is separated out in meaning so that the
     * textbook is not credited with someone else's argument.
     */
    meaning: 'Число корней ограничено числом смен знака (правило знаков Декарта — ⚠ это добавка проекта, в главах 5–6 Brealey–Myers–Allen такого обоснования НЕТ; у них ловушка названа «Pitfall 2—Multiple Rates of Return»). Один знакоперемен — правило работает; больше — «доходность проекта» перестаёт быть определённой величиной.',
    application: 'Перед применением правила IRR посчитай смены знака в потоке; при нескольких — переходи к приведённой стоимости.',
    related: ['f-irr', 'f-npv', 'm-irr'],
    sources: ['brealey-myers-allen', 'ops-analytic'],
  },
  {
    id: 'p-npv-over-irr-on-scale',
    en: 'Compare mutually exclusive projects by NPV or by the incremental flow',
    ru: 'Взаимоисключающие проекты сравнивают по приведённой стоимости или по приростному потоку',
    group: 'corporate-finance',
    author: 'Корпоративные финансы (учебная традиция)',
    statement: 'При разном масштабе вложений ранжирование по внутренней норме доходности расходится с ранжированием по приведённой стоимости; корректный ответ даёт приведённая стоимость либо доходность ПРИРОСТНОГО потока.',
    meaning: 'Высокая доходность на маленькой сумме проигрывает умеренной доходности на большой. Процент — это отношение, а тратим и получаем мы деньги.',
    application: 'Столкнулись два критерия — построй разностный поток «дороже минус дешевле» и проверь, окупается ли доплата.',
    related: ['f-irr', 'f-npv', 'm-irr', 'p-irr-multiple-roots'],
    sources: ['brealey-myers-allen', 'ops-analytic'],
  },
  {
    id: 'p-eac-for-unequal-lives',
    en: 'Unequal lives require equivalent annual cost',
    ru: 'Разные сроки службы сравнивают через равноценный годовой платёж',
    group: 'corporate-finance',
    author: 'Корпоративные финансы (учебная традиция)',
    statement: 'Сравнение вариантов с разными сроками службы по приведённой стоимости затрат систематически предпочитает короткоживущий вариант, потому что он платит меньше периодов.',
    meaning: 'Приведённая стоимость отвечает на вопрос «сколько всего заплатим», а сравнивать надо «сколько платим в год за одну и ту же услугу». Знак вывода при переходе к годовому платежу меняется регулярно.',
    application: 'Купить против арендовать, свой прибор против облака, ремонт против замены — только через равноценный годовой платёж.',
    related: ['f-annuity-eac', 'm-eac', 't-equivalent-annual-cost', 't-capex-opex'],
    sources: ['brealey-myers-allen', 'ops-analytic'],
  },
  {
    id: 'p-payback-ignores-later-flows',
    en: 'Payback is blind to everything after payback',
    ru: 'Срок окупаемости слеп ко всему, что после него',
    group: 'corporate-finance',
    author: 'Корпоративные финансы (учебная традиция)',
    statement: 'Срок окупаемости не учитывает денежные потоки после момента возврата вложений и потому систематически предпочитает короткие бедные проекты длинным богатым.',
    meaning: 'Как ограничение риска метрика полезна, как критерий выбора — нет. Дисконтирование лечит только вторую её болезнь (игнорирование стоимости денег), но не первую.',
    application: 'Используй окупаемость как фильтр риска рядом с приведённой стоимостью, но не как основание выбора.',
    related: ['f-payback', 'f-npv', 'm-payback-period'],
    sources: ['brealey-myers-allen', 'ops-analytic'],
  },

  // ── Cross-discipline joints (project measurements) ─────────────────────
  {
    id: 'p-variability-ratio-load-independent',
    en: 'The wait ratio is load-independent, the money is not',
    ru: 'Отношение ожиданий от загрузки не зависит, а деньги зависят',
    group: 'crossdisc',
    author: 'Замер проекта (ops-architect, Ф44)',
    statement: 'Во сколько раз вырастет ожидание при росте вариабельности, не зависит от загрузки; а во сколько это обойдётся — зависит, и разница между слабо и сильно загруженным участком измеряется десятками раз.',
    meaning: 'Поэтому инженерное правило вида «рост ожидания больше чем в полтора раза — вмешиваемся» одинаково для всех участков и потому неверно: один и тот же сигнал стоит копейки в одном месте и разорителен в другом.',
    application: 'Порог вмешательства задавай в деньгах для конкретного участка, а не в кратности роста ожидания.',
    related: ['f-variability-wait-ratio', 'f-kingman-vut', 'p-law-of-utilization', 't-cost-of-one-lens'],
    sources: ['ops-analytic'],
  },
  {
    id: 'p-buffer-converts-loss-into-wait',
    en: 'A buffer converts losses into waiting, it does not remove overload',
    ru: 'Буфер превращает потери в ожидание, а не снимает перегрузку',
    group: 'crossdisc',
    author: 'Замер проекта (ops-architect, Ф44)',
    statement: 'Увеличение буфера перед перегруженным узлом не увеличивает пропускную способность, а переводит отказы в ожидание; выгоден такой обмен или нет, решают цены отказа и ожидания, а не физика системы.',
    meaning: 'Оптика очередей («буфер, чтобы потери были ниже порога») молчит о цене ожидания и потому систематически завышает размер буфера там, где ожидание дорого.',
    application: 'Перед выбором размера буфера назови цену отказа и цену ожидания; без них задача недоопределена, а любой ответ выглядит обоснованным.',
    related: ['f-mmc-erlang-c', 'p-variability-buffering-law', 't-capacity-vs-inventory', 't-cost-of-one-lens'],
    sources: ['ops-analytic'],
  },
  {
    id: 'p-bias-and-noise-need-different-cures',
    en: 'Bias and noise need different cures',
    ru: 'Смещение и шум лечатся разным',
    group: 'crossdisc',
    author: 'Замер проекта (ops-architect, Ф44)',
    statement: 'Шум прогноза лечится страховым запасом, а смещение запасом не лечится: цена компенсации смещения растёт линейно по сроку поставки, тогда как цена компенсации шума — как корень из него.',
    meaning: 'Фиксированный запас против систематического промаха просто проедается за конечное число периодов, после чего дефицит копится линейно. Лечение смещения — калибровка прогноза, а не склад.',
    application: 'Разложи ошибку прогноза на смещение и разброс ДО того, как считать запас: это два разных проекта с разными исполнителями.',
    related: ['f-sigma-ddlt', 'f-service-levels', 'm-bias-mpe', 't-bias-vs-noise'],
    sources: ['ops-analytic'],
  },
  {
    id: 'p-forecast-horizon-equals-lead-time',
    en: 'The forecast horizon must equal the actual lead time',
    ru: 'Горизонт прогноза обязан равняться фактическому сроку поставки',
    group: 'crossdisc',
    author: 'Замер проекта (ops-architect, Ф44)',
    statement: 'Промах горизонта прогноза входит в точку перезаказа умноженным на весь спрос, а не на его разброс, и потому обходится дороже любой ошибки в оценке разброса.',
    meaning: 'Фактический срок поставки включает ожидание в очереди у узла пополнения и потому длиннее номинального. Прогноз «на удобный период» систематически недооценивает потребность.',
    application: 'Считай фактический срок поставки вместе с очередью и прогнозируй ровно на него, а не на календарный месяц.',
    related: ['f-sigma-ddlt', 'f-kingman-vut', 't-forecast-horizon', 't-lead-time-demand'],
    sources: ['ops-analytic'],
  },
  {
    id: 'p-capacity-releases-capital',
    en: 'Faster flow releases capital invisible to throughput and duality',
    ru: 'Ускорение потока высвобождает капитал, невидимый ни проходу, ни двойственности',
    group: 'crossdisc',
    author: 'Замер проекта (ops-architect, Ф44)',
    statement: 'Расширение узкого места сокращает время в системе и по закону Литтла высвобождает связанный в потоке капитал; этот денежный поток не виден ни учёту прохода, ни двойственности линейной модели и продолжает расти там, где маржинальный проход уже равен нулю.',
    meaning: 'Обе «правильные» оптики не знают о времени: модель микса им не оперирует. Поэтому обе недооценивают выгоду от ускорения — и это единственный эффект, который живёт за границей диапазона теневой цены.',
    application: 'В обоснование расширения включай высвобождение оборотного капитала отдельной строкой; без неё сравнение вариантов смещено.',
    related: ['f-frozen-capital', 'f-rhs-range', 'p-littles-law', 'm-working-capital'],
    sources: ['ops-analytic'],
  },

  // ── Corpus section 7 ─────────────────────────────────────────────────
  {
    id: 'p-priority-creates-no-capacity',
    en: 'Priority does not create capacity',
    ru: 'Приоритет не создаёт мощность',
    group: 'misc',
    author: 'Kleinrock (закон сохранения); замер проекта ops-architect, Ф50-Б6',
    statement: 'Взвешенная сумма ожиданий по классам зафиксирована загрузкой и остаточной работой и не зависит от невытесняющей дисциплины: любая перестановка очереди перекладывает ожидание между классами, а сумму не меняет.',
    meaning: 'Ускорение важного класса ВСЕГДА оплачено замедлением остальных. «Поднимем приоритет и всем станет лучше» на одном сервере физически невозможно — это перераспределение, а не выигрыш.',
    application: 'Обсуждая приоритеты, называй, КТО платит и сколько. Если платить некому — задача не про дисциплину, а про мощность или вариабельность.',
    related: ['f-priority-conservation', 'f-cobham-priority-wq', 't-priority-discipline', 't-class-starvation', 't-job-class'],
    sources: ['kleinrock-vol2', 'ops-analytic'],
  },
  {
    id: 'p-retries-are-load',
    en: 'Retries are load, not free insurance',
    ru: 'Повторы — это нагрузка, а не бесплатная страховка',
    group: 'misc',
    author: 'Brooker (backoff и джиттер); замер проекта ops-architect, Ф29',
    statement: 'Фактический вход в узел равен номинальному, умноженному на среднее число попыток; поэтому расчёт мощности по номинальной интенсивности систематически занижает загрузку, а лимит попыток и мёртвая очередь — это предохранитель от лавины, а не потеря данных.',
    meaning: 'Повтор бьёт по тому же серверу, который только что не справился. Без выдержки и джиттера отказавшие одновременно клиенты возвращаются одновременно и добивают узел — так «мелкий сбой» превращается в отказ системы.',
    application: 'Считай загрузку по фактической интенсивности с учётом повторов; лимит попыток ставь достаточным, чтобы в мёртвую очередь уезжало НЕ то, что починилось бы повтором.',
    related: ['f-retry-attempts-dlq', 't-retry-load', 't-dead-letter-queue', 't-backoff-jitter', 't-max-receive-count'],
    sources: ['aws-sqs-dlq', 'brooker-backoff-2015', 'ops-analytic'],
  },
  {
    id: 'p-barrier-waits-for-the-slowest',
    en: 'A barrier waits for the slowest branch, not the average one',
    ru: 'Барьер ждёт самую медленную ветвь, а не среднюю',
    group: 'misc',
    author: 'Замер проекта (ops-architect, Ф27)',
    statement: 'Время сборки разветвлённой заявки не меньше максимума по ветвям, а математическое ожидание максимума растёт с числом ветвей как гармоническое число — то есть медленно, но неограниченно и всегда вверх.',
    meaning: 'Параллелизм ускоряет не даром: чем больше ветвей, тем вероятнее, что хотя бы одна попадёт в хвост распределения, и барьер оплачивает именно хвост. Планировать сборку по среднему времени ветви — значит систематически обещать срок, который не наступает.',
    application: 'Оценивая параллельную схему, считай максимум, а не среднее; сокращай ХВОСТ самой медленной ветви, а не среднее по всем. Частичный барьер даёт время, но платит выброшенной работой осиротевших ветвей.',
    related: ['f-expected-max-exponential', 'f-forkjoin-bounds', 't-fork-join', 't-join-barrier', 't-orphan-branch'],
    sources: ['ops-analytic'],
  },
  {
    id: 'p-a-road-creates-no-queue',
    en: 'A road creates no queue: a delay node is not a station',
    ru: 'Дорога не создаёт очереди: узел-задержка — это не станция',
    group: 'misc',
    author: 'Takács (M/G/∞); замер проекта ops-architect, Ф53',
    statement: 'Участок, на котором приборов столько, сколько нужно, сдвигает время прохода ровно на среднее время в пути и НЕ создаёт ни очереди, ни узкого места: ожидание на нём тождественно ноль, а загрузка не определена — делить занятость на число приборов нельзя. Это верно для дороги без партии-рейса и без вместимости места: рейс добавляет ожидание отправления, а полное место отказывает входу и блокирует станцию перед собой.',
    meaning: 'Перевозка, пересылка, выдержка, дозревание — всё это задержки, а не обслуживание. Смоделировать их станцией значит приписать им очередь и предел мощности, которых в реальности нет, и получить неверное время цикла по причине, которой не существует.',
    application: 'Ставь узел-задержку там, где ожидание физически невозможно (заявки едут параллельно и друг другу не мешают), а станцию — там, где за прибор конкурируют. У задержки смотри число в пути и время в пути; загрузку не показывай вовсе, а не подставляй ноль. Ожидание перед полным буфером следующего узла считай ОТДЕЛЬНО: это уже разгрузка, а не дорога.',
    related: ['f-mginf-in-transit', 'f-batch-trip-wait', 'f-little', 't-delay-node', 't-in-transit', 't-infinite-server', 't-utilization', 't-blocking', 't-trip-batch'],
    sources: ['takacs-1962', 'ops-analytic'],
  },
  {
    id: 'p-spread-in-transit-is-not-waiting',
    en: 'Spread in transit time does not add waiting',
    ru: 'Разброс времени в пути не увеличивает ожидание',
    group: 'misc',
    author: 'Takács (нечувствительность M/G/∞); замер проекта ops-architect, Ф53',
    statement: 'У узла-задержки среднее число в пути зависит ТОЛЬКО от среднего времени и не зависит от формы его распределения: разброс не превращается в ожидание, потому что ожидания не существует вовсе. Это ровно противоположно станции, где квадрат коэффициента вариации входит в ожидание первым множителем.',
    meaning: 'Ожидание у станции рождается конкуренцией за ОДИН прибор: пока обслуживается длинная заявка, пришедшие за ней стоят. На дороге такой конкуренции нет — прибор для короткой найдётся всегда, и длинная ей не мешает. Разброс остаётся виден в разбросе числа в пути и в разбросе времени прохода, но в очередь не переходит.',
    application: 'Не «выравнивай» время в пути ради очередей — очередей там нет (без рейса и без вместимости места; ожидание рейса от разброса времени в пути тоже не зависит); выравнивание окупается только там, где разброс кормит ожидание, то есть на станциях. Дорога, где половина едет быстро, а половина медленно, и дорога с тем же средним, но без разброса, дают одно и то же число в пути — и это проверяемо прямым сравнением двух прогонов.',
    related: ['f-mginf-in-transit', 'f-kingman-vut', 'f-cv-scv', 't-insensitivity', 't-variability', 't-delay-node'],
    sources: ['takacs-1962', 'ops-analytic'],
  },
  // ── Corpus section 10: work principles / problem solving ──────────────────
  // The attributions were checked ONLY against secondary web sources → every card
  // has verify: true and `secondary` sources. statement is a PARAPHRASE, not a
  // quote: the primary sources were not opened. Pitfalls are in meaning, marked
  // with a warning sign.
  {
    id: 'p-triz-contradictions',
    en: 'TRIZ: administrative, technical and physical contradictions',
    ru: 'ТРИЗ: противоречия (административное, техническое, физическое)',
    group: 'problem-solving',
    author: 'Альтшуллер Г. С. (ТРИЗ): техническое противоречие — 1956; физическое и административное — позже',
    statement: 'Пересказ: административное противоречие — «надо, а как — неизвестно»; техническое — улучшение одного параметра системы недопустимо ухудшает другой; физическое — к одному элементу предъявлены взаимоисключающие требования. Задачу ведут от административного к техническому, затем к физическому на одном элементе — и разрешают его, а не ищут середину.',
    meaning: '⚠ Каверза: в ТРИЗ техническое противоречие УСТРАНЯЮТ, а не взвешивают — поиск «золотой середины» (trade-off) и есть тот компромисс, от которого метод уводит. ⚠ Каверза: четыре принципа разделения (во времени, в пространстве, по условию, в системе / подсистеме) как канонический набор — НЕ ПОДТВЕРЖДЕНО по первоисточнику. АРИЗ (редакция АРИЗ-85-В, 1985) — пошаговая программа того же перехода: от противоречия через модель задачи и ИКР к решению.',
    application: 'Компромисс «больше партия ⇒ меньше переналадок, но больше WIP и время прохода» запиши парой «улучшаемый / ухудшаемый», сведи к физическому противоречию на ОДНОМ узле («партия должна быть большой для переналадки и малой для потока») и ищи разделение: во времени — окна времени связи, смены, рейсы по расписанию. Каждое найденное разделение — «Вариант N» (как может быть).',
    related: ['p-evaporating-cloud', 'p-triz-ifr', 'p-triz-resources', 'p-triz-40-principles'],
    sources: ['altshuller-shapiro-1956', 'petrov-triz-timeline-2008'],
    verify: true,
  },
  {
    id: 'p-triz-ifr',
    en: 'TRIZ: Ideal Final Result and ideality',
    ru: 'ТРИЗ: идеальный конечный результат (ИКР) и идеальность',
    group: 'problem-solving',
    author: 'Альтшуллер Г. С. (ТРИЗ)',
    statement: 'Пересказ: идеальный конечный результат — «системы нет, а функция выполняется»; решение строят от него, а не от улучшения существующего устройства. Идеальность в поздних изложениях — дробь «полезные функции / (затраты + вред)».',
    meaning: '⚠ Каверза: дробь идеальности — поздняя формализация (Mann и др.); у Альтшуллера в такой форме дословно — НЕ ПОДТВЕРЖДЕНО. ИКР задаёт направление поиска, а не измеримую цель.',
    application: 'Для каждого узла схемы «как есть» спроси: «что если этого узла нет, а его функция выполнена?» Ответ — «Вариант N» (как может быть): узел убран, функция передана соседнему узлу, клиенту или данным. Сравни варианты по времени прохода и причинам ожидания.',
    related: ['p-triz-contradictions', 'p-triz-resources', 'p-muda'],
    sources: ['triz-ideality-secondary'],
    verify: true,
  },
  {
    id: 'p-triz-resources',
    en: 'TRIZ: use the resources already in the system',
    ru: 'ТРИЗ: ресурсы — решение из того, что уже есть',
    group: 'problem-solving',
    author: 'Альтшуллер Г. С. (ТРИЗ)',
    statement: 'Пересказ: сильное решение строится из ресурсов, которые в системе и вокруг неё уже есть и простаивают, а не из добавленных извне.',
    meaning: 'В операциях такие ресурсы — простаивающая мощность НЕ-узких мест, время ожидания в очереди (его можно занять подготовкой), данные, которые у клиента уже есть. ⚠ Каверза: термин «вещественно-полевые ресурсы» дословно — НЕ ПОДТВЕРЖДЕНО.',
    application: 'Прежде чем добавить людей или узел, найди на схеме простаивающее: загрузку не-узких мест (её избыток и есть ресурс — см. «подчинение покупает запас, а не выход»), время ожидания в очереди, которое можно занять подготовкой заявки, данные клиента, которые можно получить на входе. Вариант «как может быть» перекладывает работу на этот ресурс.',
    related: ['p-subordination-buys-inventory-not-output', 'p-triz-ifr', 'p-triz-contradictions'],
    sources: ['triz-ideality-secondary'],
    verify: true,
  },
  {
    id: 'p-triz-40-principles',
    en: 'TRIZ: 40 inventive principles and the contradiction matrix',
    ru: 'ТРИЗ: 40 приёмов и матрица противоречий',
    group: 'problem-solving',
    author: 'Альтшуллер Г. С. (ТРИЗ); бизнес-адаптация — Mann D.',
    year: 1971,
    statement: 'Пересказ: сорок типовых приёмов устранения технических противоречий; матрица по паре «улучшаемый / ухудшаемый параметр» подсказывает приёмы, которые чаще всего эту пару разрешали.',
    meaning: 'Номера и названия приёмов — по таблице курса METU; перенос на бизнес — Mann, «Hands-On Systematic Innovation for Business and Management» (2004). ⚠ Каверза: число изученных патентов в пересказах разнится — в справочник оно не вписано.',
    application: 'Двенадцать приёмов, переносимых на операции: 1 Дробление → малые партии, разбиение потока по классам; 2 Вынесение → вынести операцию с узкого места в отдельный узел; 10 Предварительное действие → подготовка заранее (SMED); 11 Заранее подложенная подушка → буфер перед узким местом (DBR, «буфер превращает потерю в ожидание»); 13 Наоборот → pull вместо push, проверка в начале; 15 Динамичность → плавающие роли, кросс-обучение; 16 Частичное или избыточное действие → частичная отгрузка; 19 Периодическое действие → окна, слоты, рейсы по расписанию (разделение во времени); 20 Непрерывность полезного действия → узкое место не простаивает (шаг Exploit пяти шагов); 24 Посредник → диспетчер, консолидатор; 25 Самообслуживание → клиент вводит данные сам, poka-yoke; 27 Дешёвая недолговечность → ручной процесс как MVP до автоматизации.',
    related: ['p-triz-contradictions', 't-smed', 'p-drum-buffer-rope', 'p-buffer-converts-loss-into-wait', 'p-five-focusing-steps', 't-poka-yoke', 't-kanban'],
    sources: ['petrov-triz-timeline-2008', 'metu-40-principles', 'mann-2004'],
    verify: true,
  },
  {
    id: 'p-triz-evolution',
    en: 'TRIZ: S-curve and laws of technical systems evolution',
    ru: 'ТРИЗ: S-кривая и законы развития систем',
    group: 'problem-solving',
    author: 'Альтшуллер Г. С. (ТРИЗ)',
    year: 1979,
    statement: 'Пересказ: система проходит рождение, рост и насыщение (S-кривая); общее направление развития — рост идеальности. Законы развития технических систем сформулированы в 1977 и изложены в «Творчество как точная наука» (1979).',
    meaning: '⚠ Каверза: S-кривая на вершине иерархии законов — поздняя доработка, а не исходная схема. ⚠ Каверза: число законов по разным источникам 8 или 9 — точное число не фиксируем.',
    application: 'Убывающая отдача рычагов узла — каждая следующая настройка (ещё человек, ещё сокращение времени обслуживания) даёт всё меньше — признак плато S-кривой. Тогда меняй ПРИНЦИП работы узла (другой «Вариант N» (как может быть)), а не тюнь параметры.',
    related: ['p-triz-ifr', 'p-triz-40-principles'],
    sources: ['altshuller-1979'],
    verify: true,
  },
  {
    id: 'p-evaporating-cloud',
    en: 'Evaporating Cloud',
    ru: '«Грозовая туча» (Evaporating Cloud)',
    group: 'problem-solving',
    author: 'Goldratt E. M.',
    year: 1994,
    statement: 'Пересказ: A — общая цель; B и C — потребности, необходимые для A; D и D′ — противоположные действия, которыми обеспечиваются B и C. Конфликт «испаряется», когда найдено ложное допущение на одной из стрелок, — решение без компромисса.',
    meaning: 'Прямой аналог физического противоречия ТРИЗ: обе стороны конфликта законны, а разрешение ищут в допущениях, а не в середине между D и D′. Популярно изложено в «It\'s Not Luck» (1994); дата появления метода около 1990 — НЕ ПОДТВЕРЖДЕНО.',
    application: 'Варианты «как есть / как может быть» — это D и D′. Выпиши, ради какой потребности держится каждый, и допущения на стрелках («партия должна быть большой, потому что переналадка дорогая» — а дорогая ли после SMED?). Допущения — кандидаты в рычаги оптимизации.',
    related: ['p-triz-contradictions', 'p-five-focusing-steps'],
    sources: ['goldratt-its-not-luck-1994'],
    verify: true,
  },
  {
    id: 'p-pdsa',
    en: 'PDSA / PDCA cycle',
    ru: 'Цикл PDSA / PDCA',
    group: 'deming',
    author: 'Shewhart (1939) → Deming (PDSA)',
    year: 1939,
    statement: 'Пересказ: улучшение ведётся циклом «спланировать (с предсказанием) → сделать → изучить результат против предсказания → действовать». Исток — три шага Шухарта (1939), замкнутые в цикл.',
    meaning: '⚠ Каверза: «Деминг придумал PDCA» — неверно. Исток — Shewhart (1939); в Японии в 1950 Deming излагал цикл как design / production / sales / research; PDCA кодифицировали японские менеджеры (по Imai, 1986); сам Deming в 1986 вернул «цикл Шухарта», а PDSA складывался с 1986 по 1993 и называл PDCA искажением. ⚠ Каверза: Study ≠ Check — Study сверяет результат с ПРЕДСКАЗАНИЕМ, сделанным на шаге Plan, а не проверяет «сделано ли».',
    application: 'Рычаг — гипотеза с предсказанным числом из модели (Plan: «время прохода упадёт до такого-то»); после внедрения факт сверяется с предсказанием (Study). Та же логика — проверка модели на прошлом (`pnpm ops backtest`, пока только из командной строки): модель, не предсказавшая прошлое, не годится для решения о будущем.',
    related: ['p-sopk', 'p-a3', 'p-funnel-experiment'],
    sources: ['shewhart-1939', 'moen-norman-2010', 'deming-new-economics'],
    verify: true,
  },
  {
    id: 'p-five-whys',
    en: '5 Whys',
    ru: '«5 почему»',
    group: 'problem-solving',
    author: 'Ohno T. (Toyota)',
    year: 1978,
    statement: 'Пересказ: спрашивать «почему?» к каждому ответу, пока не дойдёшь до причины, устранение которой снимает симптом.',
    meaning: '⚠ Каверза: авторство Сакити Тоёды — НЕ ПОДТВЕРЖДЕНО. Источник ohno-tps сверялся по муда; глава о «пяти почему» по тексту книги НЕ сверялась — только по каталогу (вторично). ⚠ Каверза: «пять» — условность, а не правило; линейная цепочка теряет параллельные причины — для ширины нужна диаграмма Исикавы.',
    application: 'Иди от симптома вверх по схеме: «почему ждут здесь?» → «нет в смене» → «почему?» → расписание смен не совпадает с пиком прихода → … Каждый ответ проверяй числом на схеме (причина ожидания, загрузка), а не рассуждением.',
    related: ['p-ishikawa', 'p-kepner-tregoe', 'p-muda'],
    sources: ['ohno-tps'],
    verify: true,
  },
  {
    id: 'p-ishikawa',
    en: 'Ishikawa (cause-and-effect) diagram',
    ru: 'Диаграмма Исикавы («рыбья кость»)',
    group: 'problem-solving',
    author: 'Ishikawa K.',
    year: 1968,
    statement: 'Пересказ: причины следствия раскладываются по ветвям-категориям, чтобы рассмотреть их все сразу, а не одну цепочку.',
    meaning: 'Исикава даёт ШИРИНУ (все категории причин сразу), «5 почему» — ГЛУБИНУ (одна цепочка). ⚠ Каверза: дата первого применения «1943, Kawasaki» — НЕ ПОДТВЕРЖДЕНО.',
    application: 'Ветви — факторы узла схемы: поступление (поток и его разброс), обслуживание (время и разброс), люди (смены, число), правила (дисциплина очереди, приоритеты, закрепление), данные (что приходит с заявкой). Каждую ветвь проверь по причинам ожидания узла.',
    related: ['p-five-whys', 'p-pareto'],
    sources: ['ishikawa-1968'],
    verify: true,
  },
  {
    id: 'p-pareto',
    en: 'Pareto principle (vital few)',
    ru: 'Принцип Парето («немногие существенные»)',
    group: 'problem-solving',
    author: 'Juran J. M.',
    year: 1951,
    statement: 'Пересказ: немногие причины дают основную долю потерь («vital few»), остальные многие — малую (позже Juran назвал их «useful many» вместо «trivial many»).',
    meaning: '⚠ Каверза: сам Парето о дефектах не писал — перенос на качество сделал Juran. ⚠ Каверза: 80/20 — не закон природы, а типичная форма концентрации; доли в конкретной системе надо мерить.',
    application: 'Ранжируй причины ожидания и потерь по вкладу в время прохода (нет в смене / все заняты / заблокировано по узлам) и начинай с верхних. Если вклад ровный — Парето не работает, и это само по себе находка.',
    related: ['p-ishikawa', 'p-five-whys'],
    sources: ['juran-1951'],
    verify: true,
  },
  {
    id: 'p-cynefin',
    en: 'Cynefin framework',
    ru: 'Cynefin (рамка выбора способа решения)',
    group: 'problem-solving',
    author: 'Snowden D. J. & Boone M. E.',
    year: 2007,
    statement: 'Пересказ: способ решения зависит от типа ситуации: ясная (simple, позже clear) — применяй известное; сложная (complicated) — анализируй, экспертизой и моделью; запутанная (complex) — пробуй, наблюдай, усиливай работающее; хаотичная — сначала действуй.',
    meaning: 'Рамка существовала у Snowden раньше статьи 2007. ⚠ Каверза: Cynefin — не матрица 2×2; домены не делят плоскость поровну.',
    application: 'Если поведение схемы считается моделью (complicated) — считай: варианты «как есть / как может быть», рычаги. Если исход зависит от реакции людей и рынка, которую модель не держит (complex), — не оптимизируй, а ставь безопасные пробы с малым откатом.',
    related: ['p-ooda', 'p-galls-law'],
    sources: ['snowden-boone-2007'],
    verify: true,
  },
  {
    id: 'p-a3',
    en: 'A3 report',
    ru: 'A3-отчёт',
    group: 'problem-solving',
    author: 'Toyota; Shook J.; Sobek D. & Smalley A.',
    year: 2008,
    statement: 'Пересказ: проблема, текущее состояние, анализ причин, целевое состояние, контрмеры и план проверки — на одном листе формата A3.',
    meaning: 'A3 — оболочка цикла PDCA: лист заставляет пройти все шаги и не перепрыгнуть от симптома к решению. ⚠ Каверза: дата появления A3 в Toyota — НЕ ПОДТВЕРЖДЕНО; изложения — Shook (2008) и Sobek & Smalley (2008).',
    application: 'Сценарий «как есть → как может быть» на один лист: схема «как есть» и её причины ожидания, «Вариант N» (как может быть), предсказанное число и способ проверки после внедрения.',
    related: ['p-pdsa', 'p-five-whys'],
    sources: ['shook-2008', 'sobek-smalley-2008'],
    verify: true,
  },
  {
    id: 'p-ooda',
    en: 'OODA loop',
    ru: 'Петля OODA',
    group: 'problem-solving',
    author: 'Boyd J. R.',
    year: 1976,
    statement: 'Пересказ: наблюдай → ориентируйся → решай → действуй; выигрывает тот, кто быстрее и точнее перестраивает ориентацию под меняющуюся обстановку.',
    meaning: '⚠ Каверза: OODA — не простой цикл из четырёх шагов: в центре Orient (ориентация), от которой идут обратные связи ко всем шагам. Тексты: «Destruction and Creation» (1976), «Patterns of Conflict» (1986), рисунок петли — «The Essence of Winning and Losing» (1995/1996).',
    application: 'Ориентация — это модель: если схема «как есть» не совпадает с наблюдаемым (журнал, факт), сначала чини модель, а не решение. Разнообразие ответов управляющего должно покрывать разнообразие возмущений (закон необходимого разнообразия).',
    related: ['p-requisite-variety', 'p-cynefin'],
    sources: ['boyd-discourse'],
    verify: true,
  },
  {
    id: 'p-galls-law',
    en: "Gall's law",
    ru: 'Закон Галла',
    group: 'problem-solving',
    author: 'Gall J.',
    year: 1975,
    statement: 'Пересказ: работающая сложная система вырастает из работающей простой; сложная система, спроектированная с нуля, не работает и не налаживается.',
    meaning: 'В «Systemantics» (1975) «законом» не названо — имя дали позже. Дословно цитировать только по книге; здесь пересказ.',
    application: 'Осторожно с вариантом «как может быть», меняющим много узлов разом: вводи изменения по одному, каждое — с проверкой (PDSA). Ручной процесс до автоматизации — та же идея.',
    related: ['p-pdsa', 'p-cynefin'],
    sources: ['gall-1975'],
    verify: true,
  },
  {
    id: 'p-premortem',
    en: 'Project premortem',
    ru: 'Премортем',
    group: 'problem-solving',
    author: 'Klein G.',
    year: 2007,
    statement: 'Пересказ: до старта команда представляет, что проект уже провалился, и называет причины провала.',
    meaning: 'Снимает запрет на сомнение: искать причины провала становится задачей, а не нелояльностью. ⚠ Каверза: ходовая цифра прироста точности предсказания — НЕ ПОДТВЕРЖДЕНО.',
    application: 'Перед принятием рычага спроси: «прошло полгода, не сработало — почему?» Типичный ответ на схеме — ограничение мигрировало на соседний узел; проверь «Вариант N» (как может быть) на новое узкое место до внедрения.',
    related: ['p-elevation-hits-migration', 'p-pdsa'],
    sources: ['klein-2007'],
    verify: true,
  },
  {
    id: 'p-kepner-tregoe',
    en: 'Kepner–Tregoe is / is not analysis',
    ru: 'Анализ «есть / нет» Кепнера–Трего',
    group: 'problem-solving',
    author: 'Kepner C. H. & Tregoe B. B.',
    year: 1965,
    statement: 'Пересказ: опиши, где проблема ЕСТЬ и где она могла бы быть, но её НЕТ; найди, чем эти места отличаются и что в отличии изменилось, — там причина.',
    meaning: 'Причина обязана объяснять и «есть», и «нет»: версия, которая объясняет только присутствие симптома, отбрасывается.',
    application: 'Сравни узлы, классы заявок или периоды с проблемой и без: ожидание растёт только в вечернюю смену — что в ней иначе (число людей, приход, правила)? Отличие проверь на схеме изменением одного параметра.',
    related: ['p-five-whys', 'p-ishikawa'],
    sources: ['kepner-tregoe-1965'],
    verify: true,
  },
  // ── Tool mechanisms — corpus section 9. Every principle is a conclusion from an engine
  //    SCENE (packages/solver/src/reference-c2.test.ts), not from the literature: the author is the project.
  {
    id: 'p-speed-does-not-cure-staffing-gap',
    en: 'Speed does not cure a staffing gap',
    ru: 'Скорость не лечит дыру в смене',
    group: 'tool-mechanisms',
    author: 'замер проекта ops-architect (С2, У3–У4)',
    statement: 'Если главная причина ожидания — «нет в смене», заявки ждут не руки, а часы: они пришли, когда никого нет, и ждут начала смены. Ускорение работы этого ожидания не трогает — скорость не лечит дыру в смене; лечат часы.',
    meaning: 'Сцена движка: один человек, смена 8 ч из 24 — большая часть ожидания «нет в смене». Работник вдвое быстрее почти не сдвигает p95 времени прохода, а вдвое более длинная смена при прежней скорости режет его примерно вдвое. «Мало людей» и «не те часы» — разные диагнозы с разными лекарствами.',
    application: 'Перед ускорением шага или наймом посмотри причину ожидания узла в окне «Схема». Главная — «нет в смене»: двигай окна смен под приход заявок, добавь дежурство «по звонку» или перенеси приём на часы смены. Главная — «все заняты»: тогда уже мощность (люди, скорость). Сравни варианты «как есть / как может быть» по p95, а не по загрузке.',
    related: ['t-wait-cause', 't-staffing-schedule', 't-on-call', 't-percentile', 'p-average-capacity-hides-the-gap'],
    sources: ['ops-engine'],
  },
  {
    id: 'p-average-capacity-hides-the-gap',
    en: 'Average capacity hides the gap',
    ru: 'Средняя мощность прячет провал',
    group: 'tool-mechanisms',
    author: 'замер проекта ops-architect (Ф50-Б2, averagingTrap)',
    statement: 'Очередь копится в часы, когда людей меньше, а среднее число людей за сутки этого провала не видит. Модель «средняя мощность круглосуточно» обещает очередь в разы меньше, чем расчёт по ступеням смен и замер, — когда ступени длиннее нескольких обслуживаний (смены в часы и сутки).',
    meaning: 'Сцена: полсуток 1 человек, полсуток 3 — в среднем 2. Модель «двое круглосуточно» даёт очередь в десять с лишним раз меньше, чем расчёт по ступеням (PSA); симуляция по расписанию больше наивной модели при длинных ступенях (втрое при суточных сменах, вдесятеро при очень длинных) и к PSA подходит только при длинных ступенях. При ступенях в одно-два обслуживания замер, наоборот, НИЖЕ наивной модели: начатая работа дорабатывается за концом ступени, и фактическая мощность выше расписания. Усреднять мощность нельзя по той же причине, что и спрос: среднее прячет провал.',
    application: 'Задай людям расписание смен, а не «штат». Пик считай по ступеням (PSA) — при длинных ступенях и без перегрузки на каждой; при суточных сменах и высокой загрузке PSA — граница сверху, а если хоть на одной ступени ρ ≥ 1 — верь только замеру симуляции. Ищи узел, где причина ожидания — «нет в смене», хотя в среднем людей хватает.',
    related: ['f-psa', 'f-mmc-erlang-c', 't-staffing-schedule', 't-wait-cause'],
    sources: ['ops-analytic', 'ops-engine'],
  },
  {
    id: 'p-quantiles-dont-add',
    en: 'Quantiles do not add up and do not average',
    ru: 'Квантили не складываются и не усредняются',
    group: 'tool-mechanisms',
    author: 'замер проекта ops-architect (С2); свойство квантилей суммы и смеси',
    statement: 'Сумма p95 шагов — не p95 времени прохода, а среднее p95 групп — не p95 общего потока. Худшие случаи шагов редко совпадают у одной заявки, а хвост смеси определяет самая медленная группа.',
    meaning: 'Сцена движка: два независимых шага со случайным временем — сумма их p95 заметно больше настоящего p95 прохода (точный квантиль суммы и движок совпадают). Смесь быстрой и медленной групп поровну имеет p95 больше среднего их p95. Квантиль надо считать по заявкам целиком. Оговорка: среднее p95 РЕПЛИКАЦИЙ одной схемы — оценка одного и того же квантиля, это не нарушение.',
    application: 'Обещание клиенту («95 из ста — за N часов») сверяй с p95 времени прохода из прогона, а не со суммой p95 шагов (переобещаешь срок) и не со средним p95 по классам (недооценишь хвост медленного класса). Для классов смотри p95 каждого класса отдельно.',
    related: ['t-percentile', 't-lead-time', 't-variability'],
    sources: ['ops-engine'],
  },
  {
    id: 'p-connected-absence-waits-longer',
    en: 'Absence in a row costs more than scattered absence',
    ru: 'Отсутствие подряд стоит дороже мелкого',
    group: 'tool-mechanisms',
    author: 'замер проекта ops-architect (У6, связность присутствия после анализа кейса проката v3)',
    statement: 'При той же средней доле «на месте» отсутствие подряд («не вышел сегодня») даёт ожидание в разы больше, чем отсутствие, разыгранное заново на каждой ступени смены. Розыгрыш на каждой ступени — оптимистичная оценка ожидания.',
    meaning: 'При коротких ступенях провалы короткие, и очередь успевает рассосаться; по суткам она копится целый день. Сцена движка (часовые ступени): доля «на месте» одна и та же, а ожидание при сутках подряд — больше чем втрое; общего доказательства «всегда» нет — это замер сцен. Модель с «мигающим» присутствием обещает ожидание лучше, чем в жизни.',
    application: 'Если модель ждёт меньше, чем журнал, а люди часто отсутствуют целыми днями — задай связность присутствия (блок — сутки), а не только вероятность «на месте». Сравни ожидание с блоком и без: разница — цена того, что отсутствие идёт подряд; лечится подменой (второй человек с навыком), а не скоростью.',
    related: ['t-presence-block', 't-presence-probability', 't-staffing-schedule'],
    sources: ['ops-engine'],
  },
  {
    id: 'p-ownership-unpools-the-queue',
    en: 'Ownership un-pools the queue',
    ru: 'Закрепление разъединяет очередь',
    group: 'tool-mechanisms',
    author: 'замер проекта ops-architect (У7, раздача «ждать своего»)',
    statement: 'Закрепить клиента за исполнителем — обратный пулинг: одна общая очередь на всех распадается на отдельные, и заявка ждёт своего человека, даже когда другие свободны. При тех же людях и той же загрузке ожидание растёт.',
    meaning: 'Сцена движка: двое людей, «ждать своего» поровну — это две независимые очереди M/M/1, «любой свободный» — одна M/M/2; ожидание при закреплении в разы больше. Закрепление покупает знание клиента ценой очереди, и цену видно числом.',
    application: 'Перед закреплением сравни варианты раздачи: «любой свободный», «по списку» (один порядок людей на весь шаг: «старший берёт, только если линия занята») и «ждать своего». Компромисс «свой первым, остальные — если он занят» движок не моделирует: его цена — между двумя замерами. В причине ожидания закрепление видно как «все заняты» и «нет в смене» у своего человека при свободных соседях — при низкой средней загрузке людей это знак закрепления, а не нехватки людей.',
    related: ['t-dedicated-assignment', 't-pooling', 'f-mmc-erlang-c', 't-wait-cause'],
    sources: ['ops-engine', 'ops-analytic'],
  },
  {
    id: 'p-backtest-before-calibration',
    en: 'Backtest before calibration',
    ru: 'Сначала проверка на прошлом, потом калибровка',
    group: 'tool-mechanisms',
    author: 'правило проекта ops-architect (У11, П1)',
    statement: 'Калибровка подгонит пару чисел и к неверной схеме, поэтому сначала проверка на прошлом — похожа ли схема на бизнес вообще; потом подгонка только допущений и только внутри вилки. Нет совпадения в вилке — это ответ, а не повод расширить вилку.',
    meaning: 'Проверка на прошлом сверяет модель с журналом по многим показателям сразу (время прохода, ожидание и работа по шагам, поток) и ловит неверную СТРУКТУРУ — по ожиданию и времени прохода. Строка «работа на шаге» сверяет журнал с ЗАДАННЫМ параметром: снят с того же журнала — совпадёт сама собой и о схеме не говорит. Калибровка двигает только числа с меткой «условно»/«интервью», замер не трогает. Совпадение на прошлом не доказывает прогноз изменений — только что модель воспроизводит то, что уже было.',
    application: 'Порядок: (1) проверка на прошлом по журналу — «похоже / частично / не похоже» (или «нечего сверять»); «не похоже» — чини схему (шаги, связи, смены, связность присутствия), а не числа; (2) калибровка допущений в вилках; допущение упёрлось в край — это находка, иди за замером. Пока обе — из командной строки (pnpm ops backtest, pnpm ops calibrate).',
    related: ['t-backtest', 't-calibration', 'p-connected-absence-waits-longer'],
    sources: ['ops-tool'],
  },
  // Corpus section 11: conclusions from process mechanics, verified by core tests.
  {
    id: 'p-closed-day-drops-not-shifts',
    en: 'A holiday in the model removes demand, it does not move it',
    ru: 'Праздник в модели убирает спрос, а не переносит его',
    group: 'process-mechanisms',
    author: 'замер проекта ops-architect (П2, календарь)',
    statement: 'В закрытый день приходов нет и людей нет; заявки, которые пришли бы в праздник, выброшены, а не перенесены на следующий день. Праздник в модели убирает спрос, а не переносит его.',
    meaning: 'Для пуассоновского потока это ровно «спроса в эти часы нет». В жизни часть клиентов приходит назавтра — и именно этот перенос делает завал после праздника. Модель, где праздник просто вырезан, этот завал недооценит.',
    application: 'Если клиенты переносят визит, опиши перенос профилем прихода (следующий день сильнее), а календарём закрой только людей и часы. Сверяй с журналом первый день после праздника отдельно от обычных дней.',
    related: ['t-closed-calendar', 't-staffing-schedule', 'p-finish-queue-is-overtime'],
    sources: ['ops-engine'],
  },
  {
    id: 'p-finish-queue-is-overtime',
    en: 'Finishing the queue trades a night of waiting for overtime',
    ru: 'Доработка очереди меняет ночь ожидания на сверхурочные',
    group: 'process-mechanisms',
    author: 'замер проекта ops-architect (П2, доработка очереди)',
    statement: 'Если люди дорабатывают очередь после конца смены, хвост ожидания становится часами, а не ночью, — но мощность за окно растёт ровно на сверхурочные. Это не бесплатная мощность, а перенос ожидания клиента в рабочее время людей.',
    meaning: 'Без доработки заявка, пришедшая к концу смены, ждёт утра. С доработкой её разбирают вечером, а разобрав очередь, люди уходят — круглосуточной смены не появляется. Загрузка честная: сверхурочные в её знаменателе.',
    application: 'Сравни варианты «без доработки / с доработкой» по p95 времени прохода и по часам людей. Денег сверхурочных модель пока не считает (бэклог) — их цену добавь вручную по ставке, прежде чем выбирать.',
    related: ['t-finish-queue', 't-staffing-schedule', 't-percentile', 'p-closed-day-drops-not-shifts'],
    sources: ['ops-engine'],
  },
  {
    id: 'p-repeat-costs-more-than-resume',
    en: 'Restarting an interrupted job costs more than resuming it',
    ru: 'Перезапуск дороже дозавершения',
    group: 'process-mechanisms',
    author: 'замер проекта ops-architect (П2, вытеснение)',
    statement: 'Когда срочные прерывают плановых, перезапуск работы с нуля всегда дороже дозавершения: младший класс ждёт не меньше, а прибор тратит лишнее на выброшенные попытки. Переналадка за каждый возврат добавляет потерю ещё и к дозавершению.',
    meaning: 'Высшему классу всё равно, как доделывают младших, — его ожидание то же. Платит младший класс и мощность: выброшенная работа и переналадки идут в загрузку. Чем длиннее работа младших и чаще срочные, тем больше разница.',
    application: 'Если прерванную работу приходится начинать заново (машину снимают с подъёмника, приём начинают сначала), меряй цену прерывания: потерю времени в загрузке и ожидание плановых. Часто дешевле не прерывать вовсе (срочная ждёт) или выделить срочным отдельный прибор.',
    related: ['t-preemptive-repeat', 't-preemption-setup', 'f-preemptive-repeat-work', 'f-preemptive-resume-wq'],
    sources: ['ops-engine'],
  },
  {
    id: 'p-narrowest-in-set-limits',
    en: 'A step needing a set is limited by the narrowest member',
    ru: 'Шаг с набором ресурсов упирается в самый узкий',
    group: 'process-mechanisms',
    author: 'замер проекта ops-architect (П2, совместные ресурсы)',
    statement: 'Если шаг требует набор — исполнителя и кабинет (станок, подъёмник), — его мощность задаёт самый узкий член набора. Лишние люди без мест простаивают: десять врачей при двух кабинетах работают как два врача.',
    meaning: 'Затор идёт по кабинету, а не по людям: причина ожидания — «ресурс», люди свободны. Найм в такой системе ничего не даёт, а второй кабинет даёт сразу. Если один кабинет нужен двум шагам, они делят его мощность.',
    application: 'Перед наймом посмотри причину ожидания шага: «ресурс» — добавляй места (кабинет, подъёмник) или разводи шаги по разным местам; «все заняты» — тогда людей. Сравни варианты по ожиданию, а не по загрузке людей.',
    related: ['t-shared-asset', 't-atomic-seizure', 't-wait-cause', 't-bottleneck'],
    sources: ['ops-engine'],
  },
];
