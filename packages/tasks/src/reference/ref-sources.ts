import type { RefSource } from './types.js';

/**
 * Bibliography (section 5 of the corpus docs/reference/corpus.md + the primary
 * sources of sections 2 and 4). Data comes STRICTLY from the corpus; url — only
 * those the corpus gives explicitly (domains are not invented).
 */
export const REF_SOURCES: Record<string, RefSource> = {
  // ── Canon (section 5) ───────────────────────────────────────────────
  'factory-physics': {
    id: 'factory-physics',
    verified: 'secondary',
    verifiedClaim:
      'Ф52-аудит (2026-08-10) сверил ВЫХОДНЫЕ ДАННЫЕ и формулировки законов по полнотекстовому экземпляру — бумага не открывалась. Выправлено: издатель 3-го изд. (McGraw-Hill 2008, Waveland — переиздание 2011), дословные редакции законов Utilization / Capacity / Conservation of Material, форма имён `Law (X)`. 🔴 Там же установлено, что «Law of Bottlenecks» в перечне законов книги ОТСУТСТВУЕТ (см. p-law-of-bottlenecks). Числа формул по-прежнему подтверждены движком, а не книгой.',
    label: 'Hopp & Spearman, Factory Physics (3-е изд., McGraw-Hill, 2008; переиздание Waveland Press, 2011)',
    note: 'Законы производства, VUT/Kingman, вариабельность, WIP. Русского перевода нет. ⚠ «Waveland Press, 2008» неверно: 3-е изд. — McGraw-Hill (ISBN 978-0-07-282403-2), Waveland — переиздание 2011 (ISBN 9781478609049, ©2008). ⚠ Все законы в книге озаглавлены формой `Law (X)`; «Variability Buffering Law» и подобное — пересказ. 🔴 Закона «Law of Bottlenecks» у Hopp & Spearman НЕТ.',
    access: 'paid',
  },
  'reinertsen-flow': {
    id: 'reinertsen-flow',
    verified: 'secondary',
    verifiedClaim:
      '«175 принципов в 8 группах» сверено по открытому списку lpd2.com, не по книге; номера отдельных принципов по бумаге не проверялись.',
    label: 'Reinertsen, The Principles of Product Development Flow (2009)',
    note: '175 принципов потока в 8 группах. Полный список принципов открыт на lpd2.com.',
    access: 'paid',
  },
  'goldratt-goal': {
    id: 'goldratt-goal',
    verified: 'secondary',
    verifiedClaim:
      'Разделение первоисточников (меры T/I/OE — «The Goal» 1984, нумерованные пять шагов — издания 1990) установлено аудитом атрибуций 2026-07-29 по вторичным источникам; страницы не сверялись.',
    label: 'Goldratt & Cox, The Goal (1984)',
    note: 'ToC в форме романа. Есть русский перевод («Цель»). ⚠ Автор формально Goldratt & Cox. Разделение первоисточников: меры T/I/OE — отсюда; ИМЕНОВАННЫЙ Drum-Buffer-Rope — «The Race» (1986, см. goldratt-fox-race-1986); формальный учёт прохода и нумерованные пять шагов — издания 1990; сам термин «Throughput Accounting» — Galloway & Waldron (1988–89). ⚠ По пяти шагам источники расходятся (Watson et al. 2007 против Mabin et al. 1999) — карточка p-five-focusing-steps называет оба.',
    access: 'paid',
  },
  'deming-crisis': {
    id: 'deming-crisis',
    verified: 'unverified',
    verifiedClaim:
      '14 points по изданию не сверялись; аудит 2026-07-29 отметил, что нумерация главы у Deming РАСХОДИТСЯ между изданиями — противоречие не разрешено.',
    label: 'Deming, Out of the Crisis (1986)',
    note: '14 points. Есть русский перевод.',
    access: 'paid',
  },
  'deming-new-economics': {
    id: 'deming-new-economics',
    verified: 'unverified',
    verifiedClaim:
      'SoPK взят как общеизвестное; ни одна цитата и ни один номер страницы не сверялись.',
    label: 'Deming, The New Economics (1993)',
    note: 'System of Profound Knowledge (SoPK). Есть русский перевод.',
    access: 'paid',
  },
  'wheeler-uv': {
    id: 'wheeler-uv',
    verified: 'unverified',
    verifiedClaim:
      '🔴 Ф52-аудит: локатор правил детекции в этой книге НЕ ВОСПРОИЗВОДИТСЯ. Официальное оглавление 2-го издания (spcpress.com/book__data/toc_understanding_variation.pdf) не содержит ни главы, ни приложения о правилах детекции — ссылаться сюда за правилами нельзя. Сами правила принадлежат Western Electric (1956), см. western-electric-1956; Уилер называет их чужими дословно: «Detection Rules Two, Three, and Four are the Western Electric run-tests» (spcpress.com/pdf/DJW322.Oct.17.Using Extra Detection Rules.pdf). Множители XmR сверялись только через движок (xmrLimits); константа 2.66 — по первоисточнику Western Electric, а не по Wheeler.',
    label: 'Wheeler, Understanding Variation (1-е изд. 1993, 2-е изд. 2000)',
    note: 'XmR, сигнал/шум. ⚠ Как ЛОКАТОР правил детекции не годится: в оглавлении 2-го изд. их нет. Уилеровский локус правил — Understanding Statistical Process Control (Wheeler & Chambers) либо открытые PDF spcpress.com/pdf/DJW255.pdf и DJW322; автор правил — Western Electric (1956).',
    access: 'paid',
  },
  'cachon-terwiesch': {
    id: 'cachon-terwiesch',
    verified: 'unverified',
    verifiedClaim:
      'Ни одно утверждение по книге не сверялось. Ф52-аудит выправил только ВЫХОДНЫЕ ДАННЫЕ по предисловию издателя (info.mheducation.com … Preface_Cachon_Matching_Supply_with_Demand_5e.pdf): полное название и линейка изданий 2006/2009/2013/2019/2024.',
    label: 'Cachon & Terwiesch, Matching Supply with Demand: An Introduction to Operations Management (издания 2006 / 2009 / 2013 / 2019 / 2024)',
    note: 'Newsvendor, очереди, инвентарь. Учебник. ⚠ Метка без издания указывает в никуда — при цитировании фиксировать издание (актуальное 5-е, 2024).',
    access: 'paid',
  },
  'dumas-bpm-2018': {
    id: 'dumas-bpm-2018',
    verified: 'unverified',
    verifiedClaim:
      'Выходные данные не проверялись; утверждения о BPMN взяты из вторичных изложений.',
    label: 'Dumas, La Rosa, Mendling, Reijers, Fundamentals of Business Process Management (Springer, 2nd ed. 2018)',
    note: 'BPMN, жизненный цикл BPM.',
    access: 'paid',
  },
  'vdaalst-pm-2016': {
    id: 'vdaalst-pm-2016',
    verified: 'unverified',
    verifiedClaim:
      'Выходные данные не проверялись; определения discovery/conformance взяты из вторичных изложений.',
    label: 'van der Aalst, Process Mining: Data Science in Action (Springer, 2nd ed. 2016)',
    note: 'Discovery, conformance, enhancement.',
    access: 'paid',
  },
  'meadows-2008': {
    id: 'meadows-2008',
    verified: 'unverified',
    verifiedClaim:
      'Книга не открывалась; открытая статья «Leverage Points» ведётся отдельным источником meadows-1999. Ф52-аудит добавил выходные данные по странице издателя (chelseagreen.com/product/thinking-in-systems/): Chelsea Green Publishing, 2008, 240 с., ISBN 978-1-60358-055-7, посмертное издание, редактор Diana Wright.',
    label: 'Meadows, Thinking in Systems: A Primer (Chelsea Green Publishing, 2008; ред. Diana Wright)',
    note: 'Системное мышление. Статья «Leverage Points» открыта на donellameadows.org. ⚠ Издание ПОСМЕРТНОЕ (Медоуз умерла в 2001): текст собран и отредактирован Diana Wright — это важно при цитировании «Медоуз пишет».',
    access: 'paid',
  },
  'team-topologies-2019': {
    id: 'team-topologies-2019',
    verified: 'unverified',
    verifiedClaim:
      '4 типа команд и 3 режима взаимодействия взяты в пересказе; ни страница книги, ни страница сайта не сверялись. Ф52-аудит сверил по странице издателя (itrevolution.com/product/team-topologies-second-edition/): 1-е изд. — IT Revolution Press, 07.09.2019, ISBN 978-1-942788-81-2; вышло 2-е изд. (ISBN 9781966280002), где режимы названы «team interaction patterns», а третий — «Facilitation». Метка привязана к 1-му изданию.',
    label: 'Skelton & Pais, Team Topologies (1-е изд., IT Revolution Press, 2019)',
    url: 'https://teamtopologies.com',
    note: '4 типа команд, 3 режима взаимодействия. Книга платная; ключевые концепции открыты на teamtopologies.com. ⚠ Во 2-м издании терминология изменилась («team interaction patterns», третий режим — «Facilitation») — привязывать формулировку к изданию. ⚠ Skelton & Pais НЕ вводили термин «inverse Conway maneuver» (см. leroy-simons-2010).',
    access: 'paid',
  },
  'google-sre': {
    id: 'google-sre',
    verified: 'primary',
    verifiedClaim:
      'Сверено 2026-07-30 по открытому тексту книги: Appendix A. Availability Table (sre.google/sre-book/availability-table) — 99.9% = 43.2 мин/30 дней, 99.99% = 4.32 мин, 99.999% = 25.9 с. Цитата про cap 50% toil (гл. 5) НЕ сверялась.',
    label: 'Google SRE books (sre.google/books)',
    url: 'https://sre.google/books',
    note: 'SLI/SLO/error budget, toil. Онлайн бесплатно.',
    access: 'open',
  },

  // ── Additionally found and checked (section 5) ──────────────────────
  'ascm-dictionary': {
    id: 'ascm-dictionary',
    verified: 'unverified',
    verifiedClaim:
      'Словарь не открывался; опирающиеся на него определения взяты из вторичных глоссариев. Ф52-аудит выправил издание по странице ASCM (ascm.org/learning-development/certifications-credentials/dictionary/): «16-е изд.» — это 2019, 17-е вышло в 2022, актуально 19-е; бренд сменился с «APICS Dictionary» на «ASCM Supply Chain Dictionary».',
    label: 'ASCM Supply Chain Dictionary (19-е изд.; ранее APICS Dictionary)',
    note: 'Стандартный словарь supply chain / operations. ⚠ «APICS Dictionary, 16-е изд.» — редакция 2019 года; ссылаться на неё как на актуальную нельзя, определения между изданиями меняются.',
    access: 'paid',
  },
  'bpmn-omg': {
    id: 'bpmn-omg',
    verified: 'unverified',
    verifiedClaim:
      'Спецификация не открывалась; утверждения о нотации взяты из учебников. Ф52-аудит проверил только версию и живость URL: актуальная формальная версия — BPMN 2.0.2 (январь 2014), omg.org/spec/BPMN отвечает 301 → www.omg.org/spec/BPMN.',
    label: 'Спецификация BPMN 2.0.2 (OMG, январь 2014)',
    url: 'https://omg.org/spec/BPMN',
    note: 'Официальный стандарт нотации. Открытый доступ (PDF).',
    access: 'open',
  },
  'asq-sixsigma': {
    id: 'asq-sixsigma',
    verified: 'unverified',
    verifiedClaim:
      'Свод знаний не открывался. Ф52-аудит поправил только уровень доступа: BoK Map свободно скачивается PDF-ом (asq.org/cert/resource/pdf/certification/2022-SSGB-BoK-Map.pdf), значит `partial` было ЗАНИЖЕНО — препятствия открыть его нет, просто никто не открывал.',
    label: 'ASQ Six Sigma Body of Knowledge (BoK Map, 2022)',
    url: 'https://asq.org/cert/resource/pdf/certification/2022-SSGB-BoK-Map.pdf',
    note: 'Свод знаний для сертификаций (CSSGB/CSSBB). BoK Map — свободный PDF.',
    access: 'open',
  },
  'iso-9001': {
    id: 'iso-9001',
    verified: 'unverified',
    verifiedClaim:
      'Текст стандарта не открывался (платный); ссылка носит контекстный характер. Ф52-аудит сверил статус редакции по iso.org/standard/88431.html и tuv.com: ISO 9001:2015 действует, но с поправкой Amd 1:2024 (climate action), и идёт пересмотр — ISO 9001:2026 на стадии FDIS.',
    label: 'ISO 9001:2015 (+ Amd 1:2024)',
    note: 'Требования к СМК; метрики процессов задаёт косвенно (мониторинг, измерение). ⚠ Редакция живая, но не «замороженная»: действует поправка Amd 1:2024, готовится ISO 9001:2026 (FDIS) — ссылку датировать.',
    access: 'paid',
  },
  'law-kelton': {
    id: 'law-kelton',
    verified: 'unverified',
    verifiedClaim:
      'Утверждения о warm-up и репликациях по книге не сверялись. Ф52-аудит выправил АВТОРСТВО по странице издателя (mheducation.com/highered/product/simulation-modeling-and-analysis-law.html): 5-е изд. (2015, McGraw-Hill) — Averill M. Law ЕДИНОЛИЧНО; Kelton был соавтором изданий 1–4. Метка «Law & Kelton» без издания указывала на снятую с печати редакцию.',
    label: 'Law A. M., Simulation Modeling and Analysis (5-е изд., McGraw-Hill, 2015)',
    note: 'DES, warm-up, репликации, стационарность. ⚠ «Law & Kelton» — это издания 1–4; начиная с 5-го автор один (Averill M. Law).',
    access: 'paid',
  },
  'montgomery-sqc': {
    id: 'montgomery-sqc',
    verified: 'secondary',
    verifiedClaim:
      '✅ Ф52-аудит РАЗРЕШИЛ давний спор проекта. По открытому тексту гл. 5 (just.edu.jo/~doraid/qc/ch5.pdf) найдено дословно: «using a Shewhart control chart with the Western Electric rules results in an in-control ARL of 91.25, in contrast to 370» — §5.3.6, с. 198. Значит утверждение внутреннего аудита 2026-07-29 «числа 91.25 нет ни в одном источнике» ОПРОВЕРГНУТО. Бумажная книга по-прежнему не открывалась (потому secondary, а не primary); актуальное издание — 8-е (Wiley, 2020). Там же сверены формулировки четырёх правил детекции (гл. 5, с. 196).',
    label: 'Montgomery, Introduction to Statistical Quality Control (актуальное 8-е изд., Wiley, 2020)',
    note: 'Контрольные карты, Cp/Cpk, константы. Локатор совокупного ARL 91.25 — гл. 5 §5.3.6, с. 198 (сверено по открытому PDF главы). ⚠ Второе опубликованное значение — 91.75 у NIST; указывать, чьё число (см. champ-woodall-1987).',
    access: 'paid',
  },
  'silver-pyke-thomas': {
    id: 'silver-pyke-thomas',
    verified: 'unverified',
    verifiedClaim:
      'Ни одно утверждение по книге не сверено: превью (api.pageplace.de … 9781466558625) обрывается на оглавлении. Ф52-аудит зафиксировал по нему только ВЫХОДНЫЕ ДАННЫЕ (4-е изд., Taylor & Francis / CRC, 2016/2017, ISBN 9781466558618, «Revised edition of Inventory management and production planning and scheduling»; состав соавторов верен, предшественник с Peterson — 3-е изд., Wiley, 1998) и наличие темы §6.10 «Variability in the Replenishment Lead Time Itself». Формулу вклада вариабельности срока по тексту сверить НЕ удалось — проверенный локатор у Goetschalckx (см. goetschalckx-lsd).',
    label: 'Silver, Pyke & Thomas, Inventory and Production Management in Supply Chains (4-е изд., Taylor & Francis / CRC, 2016/2017)',
    note: 'EOQ, safety stock, (s,S). Не путать с Bruce Silver, BPMN Method and Style (другой автор). ⚠ Формулы по тексту не сверены (превью до оглавления); тема вариабельности срока — §6.10.',
    access: 'paid',
  },
  fpp3: {
    id: 'fpp3',
    verified: 'unverified',
    verifiedClaim:
      'Книга открыта в сети, но в проекте не открывалась: утверждения про MASE и сглаживание не сверялись. Ф52-аудит поправил только АДРЕС: корень otexts.com ведёт в каталог издательства, книга живёт на otexts.com/fpp3/ (3-е изд., OTexts / Monash, печатная версия 2021).',
    label: 'Hyndman & Athanasopoulos, Forecasting: Principles and Practice (3-е изд., fpp3, OTexts/Monash; печатная версия 2021)',
    url: 'https://otexts.com/fpp3/',
    note: 'Экспоненциальное сглаживание, MASE, оценка точности. Полностью открытый доступ. ⚠ Корень otexts.com — каталог, а не книга: ссылку давать на /fpp3/.',
    access: 'open',
  },
  'pm-handbook-2022': {
    id: 'pm-handbook-2022',
    verified: 'unverified',
    verifiedClaim:
      'Open access, но в проекте не читался.',
    label: 'Process Mining Handbook (Springer, LNBIP 448, 2022)',
    note: 'Обзор дисциплины. Open access.',
    access: 'open',
  },
  scor: {
    id: 'scor',
    verified: 'unverified',
    verifiedClaim:
      'Метрики SCOR не сверялись. Ф52-аудит поправил версию и доступ по документу ASCM (ascm.org/globalassets/ascm_website_assets/docs/scor/intro-and-front-matter-scor-digital-standard-2025.pdf): актуальна SCOR Digital Standard версии 14.0 (первый релиз 09.2022, переиздание 2025), лицензия CC BY-NC-ND — доступ СВОБОДНЫЙ, а не «по регистрации».',
    label: 'SCOR Digital Standard, версия 14.0 (ASCM; релиз 09.2022, переиздание 2025)',
    url: 'https://www.ascm.org/globalassets/ascm_website_assets/docs/scor/intro-and-front-matter-scor-digital-standard-2025.pdf',
    note: 'Эталонная модель и метрики цепей поставок (reliability, responsiveness, agility, cost, asset). Лицензия CC BY-NC-ND, свободный доступ. ⚠ Версию указывать: метрики между версиями меняются.',
    access: 'open',
  },
  'lean-lexicon': {
    id: 'lean-lexicon',
    verified: 'unverified',
    verifiedClaim:
      'Глоссарий не открывался. Ф52-аудит зафиксировал издание по магазину LEI (lean.org/store/book/lean-lexicon-6th-edition/): актуально 6-е издание (2026, 207 терминов); URL 5-го издания отдаёт 301.',
    label: 'Lean Lexicon (Lean Enterprise Institute, 6-е изд., 2026)',
    url: 'https://www.lean.org/store/book/lean-lexicon-6th-edition/',
    note: 'Глоссарий Lean/TPS (207 терминов в 6-м изд.). Платно; часть терминов открыта на lean.org. ⚠ Метка без издания устаревает: состав терминов растёт от издания к изданию.',
    access: 'partial',
  },
  isixsigma: {
    id: 'isixsigma',
    verified: 'unverified',
    verifiedClaim:
      'Открытый глоссарий не открывался; служит вторичной подпоркой таблицы DPMO.',
    label: 'iSixSigma (открытый глоссарий)',
    access: 'open',
  },
  moresteam: {
    id: 'moresteam',
    verified: 'secondary',
    verifiedClaim:
      'Таблица DPMO↔σ (6σ = 3.4, 5σ = 233, 4σ ≈ 6 210) воспроизведена движком dpmoFromSigma() со сдвигом 1.5σ — независимый маршрут, а не пересказ. Ф52-аудит открыл саму страницу (moresteam.com/toolbox/six-sigma-conversion-table.cfm) и подтвердил значения и сноску про сдвиг 1.5σ, с одной поправкой: для 3σ на странице стоит «about 66,800», а 66 807 — уже результат пересчёта движка; так это и надо подписывать.',
    label: 'MoreSteam (таблица конверсии DPMO↔σ, Six Sigma Conversion Table)',
    url: 'https://www.moresteam.com/toolbox/six-sigma-conversion-table.cfm',
    note: '⚠ На странице для 3σ стоит округлённое «about 66,800»; 66 807 — число ПРОЕКТА (пересчёт dpmoFromSigma), а не цитата источника.',
    access: 'open',
  },
  'oee-vorne': {
    id: 'oee-vorne',
    verified: 'primary',
    verifiedClaim:
      'Сверено 2026-07-30 на oee.com/world-class-oee: дословно «It is often thought that a World-Class OEE score is 85%». 🔴 Ф52-аудит достал КОМПОНЕНТЫ из alt-текста картинки (oee.com/static/…/world-class-oee-image.png): «…based on having 90% Availability, 95% Performance, and 99% Quality», то есть 0.90 × 0.95 × 0.99 = 84.6%. Прежние «Quality ~99.9%» и «= 85.4%» на источнике ОТСУТСТВУЮТ — это не «не подтверждено», а опровергнуто; карточка m-oee исправлена 2026-08-10.',
    label: 'oee.com (Vorne) — OEE/TEEP',
    url: 'https://www.oee.com/world-class-oee/',
    note: 'Бенчмарк «мирового класса» OEE ≈ 85%; вторичный индустриальный источник (не оригинальные книги Nakajima). Компоненты по источнику: Availability 90% · Performance 95% · Quality 99% → 84.6%. ⚠ Ходовые «99.9%» и «85.4%» источником НЕ подтверждаются.',
    access: 'open',
  },
  projectproduction: {
    id: 'projectproduction',
    verified: 'unverified',
    verifiedClaim:
      'Материалы сайта не открывались.',
    label: 'projectproduction.org — VUT / queueing',
    url: 'https://projectproduction.org',
    access: 'open',
  },
  'donellameadows-org': {
    id: 'donellameadows-org',
    verified: 'unverified',
    verifiedClaim:
      'Сайт не открывался; открытость статьи взята из вторичных упоминаний.',
    label: 'donellameadows.org (Donella Meadows Project)',
    url: 'https://donellameadows.org',
    note: 'Открытая публикация статьи «Leverage Points» и материалов Meadows.',
    access: 'open',
  },

  // ── Primary sources of sections 2 and 4 ────────────────────────────
  'little-1961': {
    id: 'little-1961',
    verified: 'secondary',
    verifiedClaim:
      'Выходные данные (Operations Research 9(3):383–387) сверены веб-аудитом атрибуций 2026-07-29; статья не читалась. Само равенство L = λW подтверждено движком little().',
    label: 'John D. C. Little (1961), «A Proof for the Queuing Formula: L = λW», Operations Research 9(3):383–387',
  },
  'kingman-1961': {
    id: 'kingman-1961',
    verified: 'unverified',
    verifiedClaim:
      'Работа не открывалась. Формула подтверждена движком kingmanWq(), атрибуция — нет. Порога «85–90%» из m-utilization в этой работе никто не искал. Ф52-аудит добавил выходные данные по Crossref (DOI 10.1017/S0305004100036094) и отдельно установил: нотация VUT — подача Hopp & Spearman, в статье Кингмана её НЕТ, а названия «Kingman\'s Insight» в литературе не существует (принято «Kingman\'s formula / approximation»).',
    label: 'Kingman J. F. C. (1961), «The single server queue in heavy traffic», Math. Proc. Cambridge Philos. Soc. 57(4):902–904, DOI 10.1017/S0305004100036094',
    note: '⚠ Разложение V × U × T — форма Hopp & Spearman, а не Кингмана; в литературе работа известна как «Kingman\'s formula», названия «Kingman\'s Insight» нет.',
  },
  'pk-mg1': {
    id: 'pk-mg1',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным академическим PDF, не по печатным первоисточникам. Численно формула сверена с mm1() при Cs² = 1. Ф52-аудит поправил АДРЕС: корень iadan.win.tue.nl отдаёт заглушку TU/e «This website does not have a home page», живой документ — iadan.win.tue.nl/queueing.pdf (Adan & Resing, «Queueing Systems», TU/e, 26.03.2015), P–K там в гл. 7, ф-лы (7.6)/(7.7). ⚠ В этом PDF P–K дана в ТРАНСФОРМНОЙ форме; классическую Wq = λE(B²)/(2(1−ρ)) на стр. 60–66 аудитор не нашёл — локатор ещё требует уточнения.',
    label: 'Pollaczek–Khinchine (M/G/1) — Adan & Resing, «Queueing Systems» (TU/e, 2015), гл. 7',
    url: 'https://iadan.win.tue.nl/queueing.pdf',
    note: 'Сверено по вторичным академическим PDF; при финальной канонизации желательна сверка по печатным первоисточникам. ⚠ Корень домена — заглушка, ссылаться только на /queueing.pdf. ⚠ В источнике P–K дана в трансформной форме, а не в привычной Wq-записи.',
    access: 'open',
  },
  'ashby-1956': {
    id: 'ashby-1956',
    verified: 'primary',
    verifiedClaim:
      'Сверено 2026-07-30 по открытому PDF (pespmc1.vub.ac.be/books/IntroCyb.pdf), §11/7, с. 206–207 (⚠ Ф52: §11/7 НАЧИНАЕТСЯ в конце с. 206, сама цитата — на с. 207; прежнее «с. 206» указывало на начало раздела, а не на фразу), дословно: «This is the law of Requisite Variety. To put it more picturesquely: only variety in R can force down the variety due to D; variety can destroy variety». 🔴 Ходовой формулировки «Only variety can absorb variety» в книге НЕТ — корпус нёс её как цитату Эшби; исправлено в p-requisite-variety.',
    label: 'Ashby, An Introduction to Cybernetics (1956)',
    note: 'Law of Requisite Variety, §11/7, с. 207 (раздел начинается на с. 206): «only variety in R can force down the variety due to D; variety can destroy variety». ⚠ Ходовое «Only variety can absorb variety» — управленческий пересказ, а НЕ цитата Эшби: слово «absorb» встречается в книге трижды, и все три раза — в «absorbing state» (сверено по тексту книги, подтверждено повторно Ф52).',
  },
  'conant-ashby-1970': {
    id: 'conant-ashby-1970',
    verified: 'secondary',
    verifiedClaim:
      'Ф52-аудит прочитал открытый PDF статьи (theisticscience.com/papers/tree/BioRegulation/Conant-IJSS1970.pdf): выходные данные 1(2):89–97 подтверждены, и подтверждено главное — ходовая фраза есть НАЗВАНИЕ статьи, а не формулировка теоремы. В теле дословно: «Theorem: The simplest optimal regulator R of a reguland S produces events R which are related to the events S by a mapping h: S→R». Бумажный оттиск не открывался.',
    label: 'Conant & Ashby (1970), «Every good regulator of a system must be a model of that system», Int. J. Systems Science 1(2):89–97',
    note: 'Good Regulator theorem. ⚠ «Every good regulator of a system must be a model of that system» — ЗАГОЛОВОК статьи; сама теорема в тексте формулируется слабее и через отображение h: S→R.',
  },
  'goodhart-1975': {
    id: 'goodhart-1975',
    verified: 'unverified',
    verifiedClaim:
      'Первоисточник 1975 года открыть НЕ удалось. Ф52-аудит подтвердил дословность только по ПЕРЕИЗДАНИЮ 1984 (Monetary Theory and Practice, с. 96) и добавил венью: Papers in Monetary Economics, Vol. I, Reserve Bank of Australia, 1975 (конференция, июль 1975). ⚠ В литературе ходит вторая редакция — «…will tend to break down when pressure is applied to it for control purposes», и утверждается, что публикаций 1975 г. было ДВЕ; какая из редакций первична — не установлено.',
    label: 'Goodhart (1975), «Problems of Monetary Management: the U.K. Experience», в: Papers in Monetary Economics, Vol. I, Reserve Bank of Australia',
    note: 'Оригинальная формулировка закона Гудхарта (критика монетарной политики). ⚠ Дословность сверена по переизданию 1984 (Monetary Theory and Practice, с. 96), не по публикации 1975; в обращении есть вторая редакция фразы («break down when pressure is applied»).',
  },
  'strathern-1997': {
    id: 'strathern-1997',
    verified: 'unverified',
    verifiedClaim:
      'Цитата «When a measure becomes a target…» широко тиражируется, но по публикации 1997 года в проекте не сверялась.',
    label: 'Strathern (1997) — популярная формулировка закона Гудхарта',
    note: '«When a measure becomes a target, it ceases to be a good measure».',
  },
  'campbell-1976': {
    id: 'campbell-1976',
    verified: 'unverified',
    verifiedClaim:
      'Год колеблется (1976/1979), выходные данные не зафиксированы, формулировка не сверялась.',
    label: "Campbell's law (1976/1979)",
  },
  'conway-1968': {
    id: 'conway-1968',
    verified: 'secondary',
    verifiedClaim:
      'Разделение «дословная фраза статьи» и «популярная форма» проведено аудитом атрибуций; сам номер Datamation не открывался, но Ф52-аудит сверил текст по авторской публикации melconway.com/Home/Committees_Paper.html: цитата дословна, многоточие закрывает «(in the broad sense used here)». Добавлены полные выходные данные: Datamation 14(5):28–31.',
    label: 'Melvin E. Conway, «How Do Committees Invent?», Datamation 14(5):28–31, апрель 1968',
    url: 'https://www.melconway.com/Home/Committees_Paper.html',
    note: 'Авторская публикация текста статьи открыта. ⚠ Многоточие в цитате закрывает оговорку «(in the broad sense used here)» — при сокращении её не терять.',
  },
  'meadows-1999': {
    id: 'meadows-1999',
    verified: 'unverified',
    verifiedClaim:
      'Статья открыта на donellameadows.org, но в проекте не открывалась; порядок 12 точек взят из пересказов.',
    label: 'Meadows, «Leverage Points: Places to Intervene in a System» (1999)',
    url: 'https://donellameadows.org',
    note: 'Статья открыта на donellameadows.org.',
    access: 'open',
  },
  'hyndman-koehler-2006': {
    id: 'hyndman-koehler-2006',
    verified: 'secondary',
    verifiedClaim:
      'Утверждение «рекомендуют MASE, sMAPE не рекомендуют» взято из вторичных изложений; сама статья не читалась. Ф52-аудит добавил выходные данные по странице автора (robjhyndman.com/publications/another-look-at-measures-of-forecast-accuracy/): Int. J. Forecasting 22(4):679–688 (2006), DOI 10.1016/j.ijforecast.2006.03.001.',
    label: 'Hyndman & Koehler, «Another look at measures of forecast accuracy», Int. J. Forecasting 22(4):679–688 (2006), DOI 10.1016/j.ijforecast.2006.03.001',
    note: 'sMAPE может быть отрицательной; Hyndman & Koehler не рекомендуют. Рекомендуемая мера — MASE.',
  },
  'dora-2024': {
    id: 'dora-2024',
    verified: 'secondary',
    verifiedClaim:
      '🔴 Ф52-аудит СКАЧАЛ и разобрал PDF (services.google.com/fh/files/misc/2024_final_dora_report.pdf, разбор pypdf) и опроверг метку: «>39 000 респондентов» — это НАКОПИТЕЛЬНО ЗА ДЕСЯТЬ ЛЕТ, а не выборка 2024-го. Дословно с. 3: «This is our tenth DORA report. We have heard from more than 39,000 professionals … along this journey»; с. 91: «We\'ve heard from roughly 39,000 professionals … over a decade. This year, nearly 3,000 working professionals … shared their experiences». Там же (с. 13, таблица «Performance levels») порог Elite по change failure rate — ровно 5%; полнотекстовый поиск по всем 120 страницам по «top 15», «15% of», «\\b4%\\b» дал НОЛЬ совпадений, поэтому «top 15% <4%» снято из m-change-failure-rate. Доли кластеров (Elite 19 / High 22 / Medium 35 / Low 25) в проекте по-прежнему не сверялись.',
    label: 'DORA State of DevOps 2024 (выборка ~3 000 респондентов; 39 000 — накопительно за 10 лет)',
    url: 'https://services.google.com/fh/files/misc/2024_final_dora_report.pdf',
    note: 'Кластеры 2024: Elite 19%, High 22%, Medium 35%, Low 25%. Кластеры меняются год к году — фиксировать год отчёта. ⚠ «Более 39 000 респондентов» — НЕ выборка отчёта: это сумма за десять лет, в 2024 опрошено около 3 000. ⚠ В отчёте 2024 метрика называется «Change lead time», а кластеры по change failure rate немонотонны (Medium 10% ниже High 20%).',
  },
  'forbes-otif-2024': {
    id: 'forbes-otif-2024',
    verified: 'secondary',
    verifiedClaim:
      '🔴 Ф52-аудит ОТКРЫЛ статью (forbes.com/sites/stevebanker/2024/02/01/walmart-lowers-its-shipping-requirements-but-suppliers-still-struggle/). Подтверждено: «98% с сентября 2020» и «с сегодняшнего дня 90% on-time / 95% in-full». ОПРОВЕРГНУТО: «штрафа 3% COGS» в статье НЕТ — там другое число, дословно «Walmart suppliers are currently paying 0.16% of the cost of goods sold in fines»; слова «prepaid» в статье тоже НЕТ. Штраф 3% COGS — из отраслевых материалов 2020 г. (ziplinelogistics.com/blog/walmart-otif-98-percent/), разбивка prepaid/collect — из SPS Commerce. Обе приписки сняты с Forbes в m-otif 2026-08-10.',
    label: 'Forbes, Steve Banker (01.02.2024) — изменение целей OTIF Walmart',
    url: 'https://www.forbes.com/sites/stevebanker/2024/02/01/walmart-lowers-its-shipping-requirements-but-suppliers-still-struggle/',
    note: 'С 1 февраля 2024 Walmart снизил цели до 90% on-time / 95% in-full; порог 98% действовал с сентября 2020. ⚠ Статья НЕ является источником ни «штрафа 3% COGS» (в ней 0.16% COGS), ни слова «prepaid». ⚠ Универсальные 98% в 2020 как раз ЗАМЕНИЛИ деление prepaid/collect, которое вернулось только в 2024 — «prepaid» в контексте 2020 читается задом наперёд.',
  },
  'gartner-otif': {
    id: 'gartner-otif',
    verified: 'unverified',
    verifiedClaim:
      '❓ Ф52-аудит подтвердить НЕ смог: URL страницы глоссария найден в поисковом индексе (gartner.com/en/information-technology/glossary/time-full-otif), но gartner.com отдаёт 403 и на WebFetch, и на curl с полным набором браузерных заголовков. Формулировка «fill rate × on time» встречается только во вторичных пересказах — первоисточник закрыт.',
    label: 'Gartner — определение OTIF (страница глоссария; доступ закрыт, HTTP 403)',
    note: '«Calculated by multiplying fill rate by on time». ⚠ Цитата НЕ сверена: страница глоссария Gartner отдаёт 403 любому автоматическому запросу, формулировка известна только по пересказам.',
  },
  'buijs-2014': {
    id: 'buijs-2014',
    verified: 'secondary',
    verifiedClaim:
      'Четыре измерения качества (fitness, precision, generalization, simplicity) подтверждаются вторичными обзорами дисциплины; сама статья не читалась.',
    label: 'Buijs, van Dongen, van der Aalst, «Quality Dimensions in Process Discovery: The Importance of Fitness, Precision, Generalization and Simplicity», Int. J. Cooperative Information Systems 23(1), art. 1440001 (2014), DOI 10.1142/S0218843014400012',
    note: 'Четыре измерения качества: fitness, precision, generalization, simplicity. ⚠ Прежняя метка несла УСЕЧЁННОЕ название (выходные данные добавлены по Crossref в Ф52).',
  },
  'coskun-2020': {
    id: 'coskun-2020',
    verified: 'secondary',
    verifiedClaim:
      'DOI указан, статья не открывалась; ЧИСЛО утверждения проверено независимо: dpmoFromSigma(6, 0) ≈ 0.002 против 3.4 со сдвигом 1.5σ.',
    label: 'Coskun & Ialongo, «Six Sigma revisited: We need evidence to include a 1.5 SD shift in the extraanalytical phase of the total testing process», Biochemia Medica 30(1) (2020), DOI 10.11613/BM.2020.010901',
    note: 'Сдвиг 1.5σ — эмпирическая конвенция, не математический закон: «чистые» 6σ ≈ 0.002 DPMO, а не 3.4.',
  },
  'bezos-2015': {
    id: 'bezos-2015',
    verified: 'secondary',
    verifiedClaim:
      'Ф52-аудит открыл официальный PDF (s2.q4cdn.com/299287126/files/doc_financials/annual/2015-Letter-to-Shareholders.PDF): цитата про one-way / two-way doors ДОСЛОВНА, и год 2015 ВЕРЕН — письмо за 2015 год, опубликовано в 2016 (частая путаница «письмо 2016 года»). Бумажный оригинал, разумеется, не при чём; статус secondary — потому что чтение шло не в этом прогоне.',
    label: 'Bezos, 2015 shareholder letter — Type 1 / Type 2 decisions',
    url: 'https://s2.q4cdn.com/299287126/files/doc_financials/annual/2015-Letter-to-Shareholders.PDF',
    note: '«One-way doors» vs «two-way doors». ⚠ Год письма — 2015 (опубликовано в 2016): датировать по отчётному году, а не по дате публикации.',
  },
  lpd2: {
    id: 'lpd2',
    verified: 'secondary',
    verifiedClaim:
      'Ф52-аудит открыл страницу и сверил ПОБУКВЕННО: все 24 использованных проектом номера принципов Райнертсена совпали, четыре дословные цитаты (E3, Q3, FF12, D7) совпали побуквенно, буквы групп E/Q/V/B/W/F/FF/D подтверждены, «175 принципов в 8 группах» сходится посчётно (21+16+16+22+23+30+24+23 = 175), копирайт «Copyright 2009, Donald G. Reinertsen». ⚠ Найдено и расхождение: в русских пересказах проекта потеряны хеджи — E6 без «likely to», V5 без «uncorrelated», V15 без «usually», W23 без «continuously», W1 без «to control cycle time and flow». 🔴 HTTPS у домена СЛОМАН (самоподписанный/просроченный сертификат, SEC_E_UNTRUSTED_ROOT) — работает только http-адрес.',
    label: 'lpd2.com — официальный список 175 принципов Reinertsen',
    url: 'http://lpd2.com/sample-page/the-principles-of-flow/',
    note: '⚠ HTTPS у lpd2.com не работает (ошибка сертификата); живой адрес — http://lpd2.com/sample-page/the-principles-of-flow/. Корень домена по https ссылать нельзя.',
    access: 'open',
  },

  // ── Primary sources of corpus section 6 (SPC / inventory / LP / ToC / finance) ──
  'champ-woodall-1987': {
    id: 'champ-woodall-1987',
    verified: 'secondary',
    verifiedClaim:
      'Ф52: значение 91.25 (Montgomery) ТЕПЕРЬ ПОДТВЕРЖДЕНО — см. montgomery-sqc. Ранее: сверено 2026-07-30 ПЕРВОЙ РУКОЙ по NIST/SEMATECH e-Handbook §6.3.2 (itl.nist.gov/div898/handbook/pmc/section3/pmc32.htm), дословно: «you will have «false alarms» every 371 points on the average … Adding the WECO rules increases the frequency of false alarms to about once in every 91.75 points, on the average (see Champ and Woodall, 1987)». Значение 91.75 подтверждено. Сама статья Technometrics не открывалась — поэтому ПРИЧИНА расхождения 91.25/91.75 остаётся ❓.',
    label: 'Champ C. W., Woodall W. H., «Exact Results for Shewhart Control Charts With Supplementary Runs Rules», Technometrics 29(4):393–399 (ноябрь 1987), DOI 10.1080/00401706.1987.10488266',
    note: 'Точные ARL карт Шухарта с дополнительными правилами серий. ✅ Спор проекта РАЗРЕШЁН (Ф52-аудит): ОБА числа реальны и опубликованы — 91.25 у Montgomery (ISQC §5.3.6 с. 198, дословно найдено в открытом PDF главы) и 91.75 у NIST/SEMATECH (§6.3.2, дословно). Правильная формулировка долга: не «одно из чисел выдумано», а «два опубликованных значения, указывать чьё»; утверждение аудита 2026-07-29 «числа 91.25 нет ни в одном источнике» опровергнуто. ❓ Остаётся открытой ТОЛЬКО причина расхождения (какой набор правил и трактовка правила 4) — она разрешается лишь самой статьёй, а Technometrics платный и не открывался. В движке стоит собственный замер 91.5.',
    access: 'paid',
  },
  'western-electric-1956': {
    id: 'western-electric-1956',
    verified: 'primary',
    verifiedClaim:
      'Сверено 2026-07-30 по PDF справочника (Section 1, Part B): дословно «At Western Electric three such tests are used in addition to Criterion I» (с. 25) — тестов ЧЕТЫРЕ с Criterion I, а не восемь; «Note that Zone A is always next to the control limit, and Zone C is nearest to the centerline»; там же «Control limits = X ± 2.66 MR» — первоисточник константы 2.66. ⚠ Ф52-аудит: статус ЗАВЫШЕН в части ЛОКАТОРА — «§B-6, pp. 23–27» извне не воспроизводится (единственная независимая постраничная ссылка даёт pp. 25–28, обозначения «B-6» не нашлось нигде, полнотекстовый скан на archive.org под lending). Локатор в метке приведён к тому, что реально подпирает цитата (Section I, Part B, с. 25; диапазон 23–28); `primary` сохранён именно за счёт дословной цитаты со страницей, а не за счёт нумерации раздела. Издание 1956 и 2-е изд. 1958 подтверждены (OpenLibrary OL22790793M: «2d ed.», xii+328 p.).',
    label: 'Western Electric Co., Statistical Quality Control Handbook (1956; 2-е изд. 1958), Section I, Part B «Tests for Unnatural Patterns», pp. 23–28',
    note: 'ПЕРВОИСТОЧНИК правил детекции из §4.5 корпуса — не Wheeler (см. p-wheeler-detection-rules). Тестов ЧЕТЫРЕ, а не восемь: «At Western Electric three such tests are used in addition to Criterion I» (с. 25). Зоны A/B/C по 1σ: «Zone A is always next to the control limit, and Zone C is nearest to the centerline». Ходовое «8 правил Western Electric» — это набор Нельсона. ⚠ Ф52: обозначение «§B-6» ни одним внешним источником не воспроизводится, а единственная независимая постраничная ссылка даёт pp. 25–28 — из метки убрано выдуманное «§B-6», диапазон расширен до 23–28; сам скан на archive.org под lending (403).',
    access: 'partial',
  },
  'nelson-1984': {
    id: 'nelson-1984',
    verified: 'secondary',
    verifiedClaim:
      'Восемь правил и оценки ложных срабатываний («five in a thousand», «about one in a hundred») приведены как цитаты, но открытие статьи в проекте не задокументировано.',
    label: 'Nelson L. S., «The Shewhart Control Chart—Tests for Special Causes», Journal of Quality Technology 16(4):237–239 (1984)',
    note: 'ВОСЕМЬ правил детекции особых причин. Каждый тест по отдельности даёт ложный сигнал реже чем «five in a thousand»; тесты 1–4 вместе — «about one in a hundred».',
    access: 'paid',
  },
  'aiag-spc-2005': {
    id: 'aiag-spc-2005',
    verified: 'secondary',
    verifiedClaim:
      'Разделение capability/performance по σ_within и σ_overall, а также предупреждение о переименовании в Cw/Cwk взяты из вторичных источников; сам мануал (платный) не открывался. Ф52-аудит по aiag.org/training-and-resources/manuals/details/SPC-3 подтвердил год 2005 и «2nd Edition» (ANSI/AIAG SPC-3:2005), но МЕСЯЦ («июль») НЕ подтверждается — убран из метки. Там же: новое издание запланировано на июль 2026.',
    label: 'AIAG, Statistical Process Control (SPC) Reference Manual, 2-е изд., 2005 (ANSI/AIAG SPC-3:2005)',
    note: 'Источник разделения «capability по ВНУТРИГРУППОВОЙ сигме (R̄/d₂) / performance по ОБЩЕЙ (s)». ⚠ Это соглашение издания, а не вечное определение: в объявленном AIAG & VDA SPC (июль 2026) Cpk считается по общей сигме, а внутригрупповой индекс переименован в Cw/Cwk. Всегда привязывать формулировку к изданию.',
    access: 'paid',
  },
  'mit-15053': {
    id: 'mit-15053',
    verified: 'secondary',
    verifiedClaim:
      'Две дословные формулировки про shadow price и диапазон RHS с указанием лекции 6; сама лекция в проекте не открывалась. Содержание подтверждено независимо: rhsRange() и пересчёт задачи с b_i + δ.',
    label: 'MIT OpenCourseWare 15.053 «Optimization Methods in Management Science», Lecture 6 (2013)',
    url: 'https://ocw.mit.edu',
    note: 'Дословно: «The shadow price of a constraint of a linear program is the increase in the optimal objective value per unit increase in the RHS of the constraint» и «VERY IMPORTANT: The Shadow Price of the i-th constraint is ONLY valid within the RHS range of the i-th constraint».',
    access: 'open',
  },
  'goetschalckx-lsd': {
    id: 'goetschalckx-lsd',
    verified: 'secondary',
    verifiedClaim:
      'Формулы подтверждены движком независимо (stdNormalLoss, fillRate). Ф52-аудит ОТКРЫЛ PDF (www2.isye.gatech.edu/~mgoetsch/cali/logistics_systems_design/inventory_systems/inventory_systems.pdf): ур. (5.42) и (5.52) на месте, гл. 5 «Inventory Systems», ©1997–2003; там же ур. (5.58)–(5.59) — вклад вариабельности срока, SI = k·√(LT·CVd² + VarLT)·d, пример Harvey Foods √(0.5·35.4² + 200²·0.125²) = 35.4. Подозрение на подмену книгой «Supply Chain Engineering» СНЯТО. ⚠ Это КОНСПЕКТ КУРСА (course notes), а не изданная книга — метка исправлена, чтобы не читалась как монография.',
    label: 'Goetschalckx M., Logistics Systems Design — конспект курса (course notes), Georgia Tech, ©1997–2003, гл. 5 «Inventory Systems» (открытый PDF)',
    url: 'https://www2.isye.gatech.edu/~mgoetsch/cali/logistics_systems_design/inventory_systems/inventory_systems.pdf',
    note: 'Функция потерь L(z), ожидаемая нехватка n(R) = σ_DDLT·L(z), fill rate = 1 − n(R)/Q (ур. 5.42 и 5.52); вклад вариабельности срока — ур. (5.58)–(5.59). ⚠ Делитель — ожидаемый спрос за ЦИКЛ пополнения; он равен Q только для политик (Q,R)/(s,Q). ⚠ Это конспект курса, а не изданная книга.',
    access: 'open',
  },
  'brealey-myers-allen': {
    id: 'brealey-myers-allen',
    verified: 'secondary',
    verifiedClaim:
      'Терминология («equivalent annual cash flow», «Pitfall 2—Multiple Rates of Return») выправлена аудитом атрибуций; в note прямо сказано, что издание по бумажному экземпляру не сверялось и страницы указывать нельзя.',
    label: 'Brealey, Myers & Allen, Principles of Corporate Finance (13-е изд., 2020), гл. 5–6',
    note: '⚠ Терминология: базовый термин у авторов — «equivalent annual cash flow», «equivalent annual cost» — его частный случай для потоков затрат; термина «equivalent annual annuity» у них НЕТ вовсе. Ловушка кратных IRR названа «Pitfall 2—Multiple Rates of Return»: при нескольких сменах знака корней может быть несколько ИЛИ НИ ОДНОГО. ⚠ Ф52: обоснования «правилом знаков Декарта» в главах 5–6 НЕТ — это добавка проекта, разводить с учебником. ⚠ В выдаче встречается «Brealey/Myers/Allen/Edmans 2023» — похоже, у 14-го изд. четвёртый соавтор; первой рукой не подтверждено. Страницы не указывать: бумажный экземпляр не сверялся.',
    access: 'paid',
  },
  'erlenkotter-1990': {
    id: 'erlenkotter-1990',
    verified: 'secondary',
    verifiedClaim:
      'Дословная фраза про Уилсона приведена в note; статья (платная) в проекте не открывалась.',
    label: 'Erlenkotter D., «Ford Whitman Harris and the Economic Order Quantity Model», Operations Research 38(6):937–946 (1990)',
    note: 'Разбор атрибуции EOQ. Дословно про Уилсона: «Wilson followed the tradition of not citing earlier work». То есть «формула Уилсона» названа НЕ по популяризатору чужого результата — имя прилипло из-за отсутствия ссылок на предшественников.',
    access: 'paid',
  },
  'goldratt-haystack-1990': {
    id: 'goldratt-haystack-1990',
    verified: 'secondary',
    verifiedClaim:
      'Разделение первоисточников (меры в «The Goal», формальная система и нумерованные пять шагов в изданиях 1990) — результат аудита атрибуций; книга не открывалась.',
    label: 'Goldratt E. M., The Haystack Syndrome: Sifting Information Out of the Data Ocean (North River Press, 1990)',
    note: 'Формальная система учёта прохода; там же пять шагов названы «five focusing steps». ⚠ Разделение первоисточников: сами меры T/I/OE введены в «The Goal» (1984), а формальная система и нумерованные пять шагов — в изданиях 1990 года.',
    access: 'paid',
  },
  'hillier-lieberman': {
    id: 'hillier-lieberman',
    verified: 'secondary',
    verifiedClaim:
      '🔴 Ф52-аудит: ЛОКАТОР «гл. 3» БЫЛ ЛОЖНЫМ для двух из трёх опиравшихся на него принципов. По предисловию 11-го изд. (info.mheducation.com … Preface_Hillier_Intro_Operations_Research_11e.pdf, McGraw-Hill, ©2021): гл. 3 — «Introduction to LP» (Wyndor Glass, §3.1), ДВОЙСТВЕННОСТЬ — гл. 6 «Duality Theory», ТЕНЕВЫЕ ЦЕНЫ и чувствительность — гл. 7. На «гл. 3» ссылались p-lp-duality, p-shadow-price-is-local, p-complementary-slackness. Числа учебного якоря Wyndor Glass подтверждены независимо движком: simplexMax(), перебор вершин, равенство двойственной цели.',
    label: 'Hillier & Lieberman, Introduction to Operations Research (11-е изд., McGraw-Hill, ©2021)',
    note: 'Учебный якорь Wyndor Glass — гл. 3 «Introduction to LP» (§3.1). ⚠ Двойственность — гл. 6 «Duality Theory», теневые цены и анализ чувствительности — гл. 7: ссылаться на гл. 3 за ними НЕЛЬЗЯ.',
    access: 'paid',
  },
  'goldratt-toc-1990': {
    id: 'goldratt-toc-1990',
    verified: 'secondary',
    verifiedClaim:
      'Пять фокусирующих шагов как процедура: разделение с «The Goal» установлено аудитом атрибуций; книга не открывалась.',
    label: 'Goldratt, What Is This Thing Called Theory of Constraints and How Should It Be Implemented? (North River Press, 1990)',
    note: 'Пять фокусирующих шагов как ПРОЦЕДУРА (в «Цели» 1984 они поданы сюжетом). Атрибуция процедуры на «The Goal» — распространённая неточность; издатель публикует нумерованные шаги как ©1990, Mabin et al. (1999): «Goldratt (1990b…) introduced a method called the five focusing steps». ⚠ Есть и обратное свидетельство — Watson et al. (2007): «The Goal outlines the Five Focusing Steps»; источники расходятся, называть оба. ⚠ Полное название включает «…and How Should It Be Implemented?» (прежняя метка его теряла). ❓ Локаторы для p-elevation-hits-migration, p-subordination-buys-inventory-not-output и p-buffer-needs-protective-capacity в этой книге НЕ найдены — карточки помечены verify.',
    access: 'paid',
  },
  'corbett-1998': {
    id: 'corbett-1998',
    verified: 'unverified',
    verifiedClaim:
      'Книга не открывалась. Формулы NP = T − OE и ROI = (T − OE)/I подтверждены движком, атрибуция — нет; аудит отметил, что «формулы TA в ≥3 источниках» без выходных данных непроверяемы.',
    label: 'Corbett, Throughput Accounting (1998)',
    note: 'T / I / OE как учётная система, NP = T − OE, ROI = (T − OE)/I.',
    access: 'paid',
  },
  'luebbe-finch-1992': {
    id: 'luebbe-finch-1992',
    verified: 'secondary',
    verifiedClaim:
      'Ключевое исправление внесено аудитом 2026-07-29: работа доказывает ЭКВИВАЛЕНТНОСТЬ ToC и ЛП (ссылаться на неё как на источник субоптимальности нельзя), страницы 1471–1478. Сама статья не открывалась. Ф52-аудит подтвердил ВЫХОДНЫЕ ДАННЫЕ по Crossref (DOI 10.1080/00207549208942967) — точно до страницы, выпуск именно 6 — и независимо подтвердил вывод по Balakrishnan & Cheng (2000): «In their examples LP and the $ return/constraint unit analysis give identical results».',
    label: 'Luebbe & Finch, International Journal of Production Research 30(6):1471–1478 (1992), DOI 10.1080/00207549208942967',
    note: 'ToC и ЛП на продуктовом миксе. ⚠ Они доказывают ЭКВИВАЛЕНТНОСТЬ, а не субоптимальность ToC — ссылаться на них как на источник субоптимальности НЕЛЬЗЯ (аудит атрибуций опроверг это утверждение; заодно исправлены страницы: 1478, а не 1480). ⚠ Номер выпуска — 6, НЕ 8: «30(8)» жило в четырёх документах репозитория до 2026-08-10. Развитие спора: Balakrishnan & Cheng, IJPR 38(6) (2000); ответ Finch & Luebbe, IJPR 38(6):1465–1466 (2000).',
    access: 'paid',
  },
  'plenert-1993': {
    id: 'plenert-1993',
    verified: 'unverified',
    verifiedClaim:
      'Статья не открывалась; расхождение эвристики ToC и ЛП при нескольких ограничениях подтверждено замером проекта (tocHeuristicMix против simplexMax), но не источником.',
    label: 'Plenert, European Journal of Operational Research 70(1):126–133 (1993)',
    note: 'Расхождение эвристики ToC и ЛП при НЕСКОЛЬКИХ одновременно ограничивающих ресурсах.',
    access: 'paid',
  },
  'kaplan-anderson-wp2004': {
    id: 'kaplan-anderson-wp2004',
    verified: 'primary',
    verifiedClaim:
      'Первоисточник ПРОЧИТАН (HBS WP 04-045, pp. 4, 6–9): ставка $0.80/мин = $560 000 / 700 000 мин, времена 40/220/250 мин, «practical capacity … say 80% or 85% of theoretical». 🔴 700 000 мин и 83% — ОКРУГЛЕНИЯ (точнее 709 632 и 82.657%), арифметикой из данных не выводятся. Ранее корпус нёс 8/44/50 мин — опровергнуто.',
    label: 'Kaplan & Anderson, «Time-Driven Activity-Based Costing», HBS Working Paper 04-045 (датирована ноябрём 2003; серия/копирайт 2004)',
    note: 'Прочитаны pp. 4, 6–9: ставка $0.80/мин ($560 000 / 700 000 мин), времена операций 40/220/250 мин, утилизация 83%, классический ABC 70/10/20 → $40/$200/$224, формулировка «practical capacity … say 80% or 85% of theoretical». ⚠ 700 000 мин и 83% — ОКРУГЛЕНИЯ (точнее 709 632 и 82.657%), выводить их арифметикой нельзя. ⚠ Ф52: номер WP 04-045 верен, но САМА БУМАГА датирована ноябрём 2003 (с. 2 PDF); «2004» — год серии/копирайта. Отдельно существует статья HBR 82(11):131–138 (ноябрь 2004) — их регулярно путают.',
    access: 'open',
  },
  'richards-laughlin-1980': {
    id: 'richards-laughlin-1980',
    verified: 'secondary',
    verifiedClaim:
      'Выходные данные (Financial Management 9(1):32–38) сверены веб-аудитом атрибуций; статья не читалась. Формула CCC = DIO + DSO − DPO подтверждена движком.',
    label: 'Richards & Laughlin, «A Cash Conversion Cycle Approach to Liquidity Analysis», Financial Management 9(1):32–38 (1980)',
    note: 'Первоисточник денежного цикла CCC = DIO + DSO − DPO.',
    access: 'paid',
  },
  'harris-1913': {
    id: 'harris-1913',
    verified: 'secondary',
    verifiedClaim:
      'Выходные данные и данные репринта (OR 38(6):947–950) сверены веб-аудитом атрибуций; сам номер журнала 1913 года не открывался.',
    label: 'Harris F. W., «How Many Parts to Make at Once», Factory, The Magazine of Management 10(2):135–136, 152 (1913)',
    note: 'Первоисточник EOQ; репринт — Operations Research 38(6):947–950 (1990). Работа Уилсона: Wilson R. H., «A Scientific Routine for Stock Control», Harvard Business Review 13:116–128 (1934). Об атрибуции см. erlenkotter-1990.',
    access: 'open',
  },
  'dantzig-lp': {
    id: 'dantzig-lp',
    verified: 'secondary',
    verifiedClaim:
      'Аудит атрибуций отверг ходовую ссылку на «RAND-отчёт 1948» и установил первую публикацию (гл. XXI в Koopmans, Cowles Commission Monograph 13, 1951, pp. 339–347) по вторичным источникам; сами издания не открывались.',
    label: 'Dantzig G. B., Linear Programming and Extensions (Princeton University Press, 1963)',
    note: 'Метод предложен в 1947 (по словам самого автора). Первая ПУБЛИКАЦИЯ — гл. XXI «Maximization of a Linear Function of Variables Subject to Linear Inequalities» в: Koopmans (ed.), Activity Analysis of Production and Allocation, Cowles Commission Monograph 13, Wiley, 1951, pp. 339–347. ⚠ Ходовая ссылка на «RAND-отчёт 1948» не подтверждается: в 1948 был доклад, а не отчёт. 🔴 Ф52: Дантциг — автор СИМПЛЕКС-МЕТОДА, но НЕ теории двойственности. Двойственность приписывают фон Нейману (изложил устно осенью 1947, публикация — Collected Works, 1963) и Gale, Kuhn & Tucker (первая публикация доказательства — тот же том Koopmans 1951, pp. 317–329) — см. gale-kuhn-tucker-1951.',
    access: 'paid',
  },
  'ops-analytic': {
    id: 'ops-analytic',
    verified: 'primary',
    verifiedClaim:
      'ВНУТРЕННИЙ источник: код packages/analytic/*. Сверка здесь — не чтение литературы, а вызов функций в тестах (packages/solver/src/reference-formulas.test.ts): локатор — имя функции, артефакт — зелёный тест с НЕЗАВИСИМЫМ пересчётом.',
    label: 'ops-architect, packages/analytic/* — счётное ядро проекта (эталон)',
    note: 'ВНУТРЕННИЙ источник, а не литература. Числа и формулы раздела 6 корпуса сверены с реализацией и закреплены тестами (packages/solver/src/reference-formulas.test.ts). Смысл ссылки: карточка обязана совпадать с движком, иначе игрок читает одно, а тренажёр проверяет другое. Замеры фаз — docs/plans/phase30-*, phase32-lp.md, phase33-toc.md, phase36-38-finance.md, phase44-*.md.',
    access: 'open',
  },
  // The engine as a source — for cards whose formula is checked by SIMULATION, not by analytic.
  'ops-engine': {
    id: 'ops-engine',
    verified: 'primary',
    verifiedClaim:
      'ВНУТРЕННИЙ источник: код packages/core/src/sim.ts (дискретно-событийный движок). Сверка — тест ядра, где число из формулы сравнивается с замером симуляции независимым маршрутом (например, ожидание рейса: время прохода минус время в пути — packages/core/src/batch.test.ts).',
    label: 'ops-architect, packages/core/src/sim.ts — дискретно-событийный движок проекта',
    note: 'ВНУТРЕННИЙ источник, а не литература: карточка совпадает с тем, что считает движок, и это закреплено тестом ядра.',
    access: 'open',
  },
  // The tool as a source — for rules held by the window and command-line code, not by the engine.
  'ops-tool': {
    id: 'ops-tool',
    verified: 'primary',
    verifiedClaim:
      'ВНУТРЕННИЙ источник: код apps/web/src/logic/calibration.ts (calibrate, freeParams — подгонка только допущений с вилкой, поиск внутри [мин; макс]) и apps/web/src/logic/backtest.ts (backtest — сверка модели с журналом по показателям). Сверка — тесты apps/web/src/logic/calibration.test.ts («вилка не дотягивает — расхождение, τ упёрся в край и НЕ вышел за него», «замер не подгоняется») и apps/web/src/logic/backtest.test.ts.',
    label: 'ops-architect, apps/web/src/logic/* — инструмент (калибровка, проверка на прошлом)',
    note: 'ВНУТРЕННИЙ источник, а не литература: карточка совпадает с тем, что делает инструмент, и это закреплено тестами логики приложения.',
    access: 'open',
  },
  // A source checked FIRST-HAND.
  'nist-ehandbook': {
    id: 'nist-ehandbook',
    label: 'NIST/SEMATECH e-Handbook of Statistical Methods, гл. 6 «Process or Product Monitoring and Control»',
    url: 'https://www.itl.nist.gov/div898/handbook/pmc/section3/pmc32.htm',
    note: 'Открытый справочник NIST. Даёт: ARL одного правила «вне 3σ» ≈ 371 точка и ARL набора WECO ≈ 91.75 точки (§6.3.2, со ссылкой на Champ & Woodall 1987); «1.128 is the value of d2 for n = 2» (§6.3.2.1); табличное D4 = 3.267 для n = 2. ⚠ Проект и Wheeler используют D4 = 3.268 — расхождение в третьем знаке, см. docs/validation-discrepancies.md §4.',
    access: 'open',
    verified: 'primary',
    verifiedClaim:
      'Сверено 2026-07-30 по живой странице itl.nist.gov/div898/handbook/pmc/section3/pmc32.htm: дословно «false alarms» every 371 points on the average и «about once in every 91.75 points, on the average (see Champ and Woodall, 1987)». По локальной копии главы 6 сверено также «Note that 1.128 is the value of d2 for n = 2» и табличное значение D4 = 3.267 (n = 2).',
  },

  // ── Sources that were missing (attribution audit) ───────────────────
  // Each one was added because a SPECIFIC card pointed to the wrong place or
  // nowhere. None is marked `primary`: the printed source was not opened, the
  // check went through secondary channels named one by one in verifiedClaim.
  'goldratt-fox-race-1986': {
    id: 'goldratt-fox-race-1986',
    verified: 'secondary',
    verifiedClaim:
      'Заведён по находке аудита Ф52 п.7: DBR приписывался «The Goal» (1984). Дословно у Watson, Blackstone & Gardiner, J. Oper. Management 25 (2007): «drum-buffer-rope (DBR). This technique, which derives its name from metaphors developed in The Goal and spelled out in The Race, has been well defined in the literature (Goldratt and Fox, 1986…)». Сама книга «The Race» не открывалась — атрибуция взята из этой обзорной статьи и Wikipedia «Theory of constraints».',
    label: 'Goldratt E. M., Fox R. E., The Race (North River Press, 1986)',
    note: 'Первоисточник ИМЕНОВАННОГО метода Drum-Buffer-Rope. ⚠ Из «The Goal» (1984) идёт только метафора барабана/буфера/верёвки; расписан метод в «The Race».',
    access: 'paid',
  },
  'gale-kuhn-tucker-1951': {
    id: 'gale-kuhn-tucker-1951',
    verified: 'secondary',
    verifiedClaim:
      'Заведён по находке аудита Ф52 п.7: двойственность ЛП приписывалась Дантцигу. Связка «двойственность — фон Нейман (1947, устно) + Gale–Kuhn–Tucker (1951, первая публикация доказательства)» взята из двух вторичных обзоров (cs.nyu.edu/~overton/g22_lp/encyc/article_web.html; лекции Grenoble-INP OptApprox). Сам текст GKT 1951 бесплатно не найден. ⚠ Страницы расходятся между источниками: встречаются и 317–329, и 317–335 — канонизировать без бумаги нельзя.',
    label: 'Gale D., Kuhn H. W., Tucker A. W., «Linear programming and the theory of games», в: Koopmans T. C. (ed.), Activity Analysis of Production and Allocation (Cowles Commission Monograph 13), Wiley, 1951, pp. 317–329',
    note: 'Первая ПУБЛИКАЦИЯ доказательства двойственности ЛП и «equilibrium theorem» (условия дополняющей нежёсткости). Тот же том, где напечатана глава XXI Дантцига о симплекс-методе (pp. 339–347) — см. dantzig-lp. ⚠ Дантциг — автор симплекс-метода, а НЕ теории двойственности; её приписывают фон Нейману (1947) и GKT (1951).',
    access: 'paid',
  },
  'leroy-simons-2010': {
    id: 'leroy-simons-2010',
    verified: 'secondary',
    verifiedClaim:
      'Заведён по находке аудита Ф52 п.7: обратный манёвр Конвея стоял вовсе без атрибуции («в корпусе не атрибутирован»). Дословная фраза «In what could be termed an "inverse Conway maneuver"…» подтверждена по авторскому перепосту jonnyleroy.com/2011/02/03/dealing-with-creaky-legacy-platforms/ и записи ThoughtWorks Technology Radar от 08.07.2014; сам номер Cutter IT Journal не открывался.',
    label: 'LeRoy J., Simons M., «Dealing with creaky legacy platforms», Cutter IT Journal, декабрь 2010',
    url: 'https://www.thoughtworks.com/radar/techniques/inverse-conway-maneuver',
    note: 'Первоисточник термина «inverse Conway maneuver». Популяризирован ThoughtWorks Technology Radar (08.07.2014). ⚠ Skelton & Pais (Team Topologies) — НЕ авторы термина, вопреки ходовой атрибуции.',
    access: 'partial',
  },
  'brooks-1975': {
    id: 'brooks-1975',
    verified: 'secondary',
    verifiedClaim:
      'Заведён по находке аудита Ф52 п.7: у p-brooks не было ни года, ни источника. Дословная формулировка «Adding manpower to a late software project makes it later» и выходные данные (The Mythical Man-Month, 1975) сверены по вторичной сводке; книга не открывалась.',
    label: 'Brooks F. P., The Mythical Man-Month: Essays on Software Engineering (Addison-Wesley, 1975)',
    note: 'Закон Брукса, дословно: «Adding manpower to a late software project makes it later».',
    access: 'paid',
  },
  'parkinson-1955': {
    id: 'parkinson-1955',
    verified: 'secondary',
    verifiedClaim:
      'Заведён по находке аудита Ф52 п.7: у p-parkinson не было ни года, ни источника. Первая публикация — эссе в The Economist от 19.11.1955, дословно «Work expands so as to fill the time available for its completion»; книга — John Murray, 1958. Сверено по вторичной сводке, номер журнала 1955 года не открывался.',
    label: 'Parkinson C. N., «Parkinson\'s Law», The Economist, 19 ноября 1955 (книга — John Murray, 1958)',
    note: 'Дословно: «Work expands so as to fill the time available for its completion». ⚠ Год закона — 1955 (эссе), а не 1958 (книга).',
    access: 'partial',
  },
  'ohno-tps': {
    id: 'ohno-tps',
    verified: 'secondary',
    verifiedClaim:
      'Заведён по находке аудита Ф52 п.7: у p-muda источника не было, а 8-я потеря стояла в одном перечислении с семью, будто из того же места. Разделение подтверждено вторичным источником artoflean.com/reference/seven-wastes/: семь потерь — Оно, про восьмую дословно «This is not part of Ohno\'s original framework». Книга не открывалась.',
    label: 'Ohno T., Toyota Production System: Beyond Large-Scale Production (яп. 1978; англ. Productivity Press, 1988)',
    note: 'Первоисточник СЕМИ видов муда. ⚠ Восьмая потеря (нереализованный человеческий потенциал) — НЕ Оно: добавлена западными практиками, единого автора нет.',
    access: 'paid',
  },

  // ── Corpus section 7 ────────────────────────────────────────────────
  // The trust boundary is stated for EACH: exactly one is primary here (the page
  // was opened and quoted verbatim), the rest are secondary, because the formula
  // was confirmed by an independent engine recomputation while the primary source
  // was NOT read.
  'aws-sqs-dlq': {
    id: 'aws-sqs-dlq',
    label: 'Amazon SQS Developer Guide, «Using dead-letter queues in Amazon SQS»',
    url: 'https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html',
    note: 'Открытая документация AWS. Даёт определение DLQ и роль maxReceiveCount (внешний аналог RetryPolicy.maxAttempts движка).',
    access: 'open',
    verified: 'primary',
    verifiedClaim:
      'Сверено 2026-08-10 по живой странице docs.aws.amazon.com/.../sqs-dead-letter-queues.html, раздел «Using policies for dead-letter queues»: дословно «Amazon SQS supports dead-letter queues (DLQs), which source queues can target for messages that are not processed successfully» и «The maxReceiveCount is the number of times a consumer can receive a message from a source queue before it is moved to a dead-letter queue».',
  },
  'cobham-1954': {
    id: 'cobham-1954',
    label: 'Cobham A., «Priority Assignment in Waiting Line Problems», Journal of the Operations Research Society of America 2(1):70–76 (1954)',
    url: 'https://pubsonline.informs.org/doi/10.1287/opre.2.1.70',
    note: 'Первоисточник формулы Wq невытесняющего приоритета в M/G/1. Есть авторская поправка «Priority Assignment — A Correction» (1955).',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'НЕ ЧИТАЛОСЬ: полный текст платный (INFORMS). Сверена только библиографическая запись (автор, название, том 2(1), с. 70–76, 1954, DOI 10.1287/opre.2.1.70) по каталогу издателя и Semantic Scholar. САМА ФОРМУЛА подтверждена независимым пересчётом: вызов cobhamWq() в packages/analytic/src/priority.ts:183 и его тесты, а не текст статьи.',
  },
  'kleinrock-vol2': {
    id: 'kleinrock-vol2',
    label: 'Kleinrock L., Queueing Systems, Vol. 2: Computer Applications (Wiley, 1976)',
    note: 'Каноническая ссылка на закон сохранения работы: Σ ρ_k·Wq_k не зависит от невытесняющей дисциплины.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'НЕ ЧИТАЛОСЬ: книга платная, страница/уравнение НЕ сверялись. Тождество Σ ρ_k·Wq_k = ρ·R/(1−ρ) подтверждено независимым пересчётом в движке (conservationCheck() в packages/analytic/src/priority.ts:301). Там же записана НАЙДЕННАЯ РЕВЬЮ граница: при вытесняющей дисциплине тождество НЕ выполняется — это уточнение проекта, а не цитата Клейнрока.',
  },
  'nelson-tantawi-1988': {
    id: 'nelson-tantawi-1988',
    label: 'Nelson R. & Tantawi A. N., «Approximate Analysis of Fork/Join Synchronization in Parallel Queues», IEEE Transactions on Computers 37(6):739–743 (1988)',
    note: 'Приближение для fork-join и изложение точного решения Flatto–Hahn для k = 2 однородных M/M/1. Замкнутого решения при k > 2 не существует.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'НЕ ЧИТАЛОСЬ: IEEE Xplore платный. Сверена библиографическая запись (авторы, название, IEEE Trans. Computers 37(6):739–743, июнь 1988) по каталогу OSTI и обзору ACM Computing Surveys. Границы max_i W_i ≤ W_join ≤ Σ_i W_i и forkJoinK2MM1 подтверждены вызовами packages/analytic/src/forkjoin.ts:81 и :188, а не текстом статьи.',
  },
  'brooker-backoff-2015': {
    id: 'brooker-backoff-2015',
    label: 'Brooker M., «Exponential Backoff And Jitter», AWS Architecture Blog (04.03.2015)',
    url: 'https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/',
    note: 'Канон «full jitter»: разброс задержки повтора, чтобы отказавшие одновременно клиенты не вернулись одновременно. Именно эта терминология стоит в движке (Backoff.jitter).',
    access: 'open',
    verified: 'secondary',
    verifiedClaim:
      'ЧАСТИЧНО: страница открыта 2026-08-10, сверены автор («Marc Brooker») и дата («04 MAR 2015»), а также существование раздела про добавление джиттера. ПСЕВДОКОД НЕ СВЕРЕН — формулы на странице даны картинками (Figure 3 и Figure 6) и в текст не извлекаются. Форма delay_k = min(cap, base·factor^(k−1)) взята из реализации движка (backoffDelay() в packages/core/src/sim.ts:2938), а не с этой страницы.',
  },
  'takacs-1962': {
    id: 'takacs-1962',
    label: 'Takács L., Introduction to the Theory of Queues (Oxford University Press, 1962; серия «University texts in the mathematical sciences»)',
    note: 'Каноническая ссылка на M/G/∞: при пуассоновском входе число занятых приборов распределено пуассоновски со средним λ·E[S], и распределение НЕ зависит от формы распределения времени обслуживания (нечувствительность) — только от его среднего.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'НЕ ЧИТАЛОСЬ: книга бумажная, страница/уравнение НЕ сверялись. Сверена только БИБЛИОГРАФИЧЕСКАЯ ЗАПИСЬ (автор, название, Oxford University Press, 1962, серия, 268 с.) по каталогу Google Books 2026-08-11; существование издания подтверждено рецензией Rupert G. Miller Jr., Annals of Mathematical Statistics 35(1):450–453 (1964), DOI 10.1214/aoms/1177703777 (страница projecteuclid открыта). ⚠ ISBN 0313233578 в каталоге относится к позднейшему репринту, не к изданию 1962 г. САМИ утверждения подтверждены двумя независимыми маршрутами в проекте: вызовом mgInfinity() в packages/analytic/src/queues.ts и кросс-проверкой симуляцией в packages/core/src/transit.test.ts (первый момент — среднее число в пути, второй — дисперсия).',
  },

  // ── Corpus section 10: TRIZ and problem-solving methods ────────────────────
  // url is set ONLY where the link leads to the source itself; if the check went
  // through a secondary page (Wikipedia), its address is in verifiedClaim, not in
  // url: a "Shewhart 1939" link to Wikipedia would pass a secondary source off as
  // the primary one.
  // ALL entries below are `secondary`: the attributions were checked against
  // secondary web sources, no primary source was opened. Marking `primary` from
  // a web summary would certify a reading that never happened.
  'altshuller-shapiro-1956': {
    id: 'altshuller-shapiro-1956',
    label: 'Альтшуллер Г. С., Шапиро Р. Б., «О психологии изобретательского творчества», Вопросы психологии, 1956, №6',
    url: 'https://www.altshuller.ru/triz/triz0.asp',
    note: 'Первая публикация идеи ТРИЗ: изобретательство можно вести по методу, а не перебором вариантов. Страницы 37–49 — по altshuller.ru.',
    access: 'open',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: https://www.altshuller.ru/triz/triz0.asp (авторы, журнал, год, номер, страницы 37–49); первоисточник (журнал) не открывался.',
  },
  'petrov-triz-timeline-2008': {
    id: 'petrov-triz-timeline-2008',
    label: 'Петров В., «Timeline of the Development of TRIZ and Genrich Altshuller», The TRIZ Journal (2008)',
    url: 'https://the-trizjournal.com/timeline-of-the-development-of-triz-and-genrich-altshuller/',
    note: 'Хронология ТРИЗ: «Алгоритм изобретения» 1969 (2-е изд. 1973), 40 приёмов и матрица 1971, АРИЗ-85-В 1985, «Найти идею» 1986. Издательства «Алгоритма изобретения» и «Найти идею» — НЕ ПОДТВЕРЖДЕНО.',
    access: 'open',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: https://the-trizjournal.com/timeline-of-the-development-of-triz-and-genrich-altshuller/ (годы изданий и редакций АРИЗ); первоисточники (книги Альтшуллера) не открывались.',
  },
  'altshuller-1979': {
    id: 'altshuller-1979',
    label: 'Альтшуллер Г. С., «Творчество как точная наука» (М.: Советское радио, 1979)',
    note: 'Законы развития технических систем (сформулированы в 1977). Число законов по разным источникам 8 или 9; S-кривая на вершине иерархии — поздняя доработка.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: https://en.wikipedia.org/wiki/Laws_of_technical_systems_evolution (издание 1979, год формулировки законов 1977); первоисточник не открывался.',
  },
  'triz-ideality-secondary': {
    id: 'triz-ideality-secondary',
    label: 'ТРИЗ: ИКР и идеальность — вторичные изложения (Wikipedia «TRIZ»; курс MIT ESD.33)',
    url: 'https://en.wikipedia.org/wiki/TRIZ',
    note: 'ИКР — «системы нет, а функция выполняется». Дробь идеальности «полезные функции / (затраты + вред)» — поздняя формализация (Mann и др.); у Альтшуллера дословно НЕ ПОДТВЕРЖДЕНО.',
    access: 'open',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: https://en.wikipedia.org/wiki/TRIZ и материалы курса MIT ESD.33 (URL курса в ресёрче не зафиксирован); первоисточник не открывался.',
  },
  'metu-40-principles': {
    id: 'metu-40-principles',
    label: 'METU OpenCourseWare, «40 Inventive Principles» (таблица приёмов ТРИЗ)',
    url: 'https://ocw.metu.edu.tr/file.php/62/home/lecture/triz/40_inventive_principles.htm',
    note: 'Номера и названия 40 приёмов. Число изученных патентов в пересказах гуляет — в справочник не пишем.',
    access: 'open',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: https://ocw.metu.edu.tr/file.php/62/home/lecture/triz/40_inventive_principles.htm (номера и названия приёмов 1, 2, 10, 11, 13, 15, 16, 19, 20, 24, 25, 27); первоисточник (Альтшуллер) не открывался.',
  },
  'mann-2004': {
    id: 'mann-2004',
    label: 'Mann D., Hands-On Systematic Innovation for Business and Management (2004)',
    note: 'Перенос 40 приёмов и матрицы противоречий на бизнес и менеджмент.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: веб-сводки ресёрча 06.11 (автор, название, год); URL сводки не зафиксирован, издательство НЕ ПОДТВЕРЖДЕНО; первоисточник не открывался.',
  },
  'goldratt-its-not-luck-1994': {
    id: 'goldratt-its-not-luck-1994',
    label: 'Goldratt E. M., It\'s Not Luck (North River Press, 1994)',
    note: 'Популярное изложение «грозовой тучи» (Evaporating Cloud). Дата появления метода около 1990 — НЕ ПОДТВЕРЖДЕНО.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: https://en.wikipedia.org/wiki/Evaporating_cloud (книга, издательство, год, структура A–B–C–D–D′); первоисточник не открывался. Ревью С3: издательство (North River Press) на этой странице не указано — НЕ сверено.',
  },
  'shewhart-1939': {
    id: 'shewhart-1939',
    label: 'Shewhart W. A., Statistical Method from the Viewpoint of Quality Control (1939)',
    note: 'Исток цикла PDSA/PDCA: три шага, замкнутые в цикл. PDCA — кодификация японских менеджеров (по Imai, 1986); Deming продвигал PDSA (1986, 1993) и называл PDCA искажением.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: Moen R., «Foundation and History of the PDSA Cycle» (2009), https://businesswales.gov.wales/sites/main/files/documents/Foundation%20and%20the%20history%20of%20the%20PDSA%20cycle.pdf — Shewhart 1939 (три шага, замкнутые в цикл), Deming в Японии 1950, кодификация PDCA японскими менеджерами; первоисточник не открывался. Ревью С3: прежний след «по Wikipedia PDCA» был неверен — этих сведений там нет.',
  },
  'moen-norman-2010': {
    id: 'moen-norman-2010',
    label: 'Moen R. & Norman C., «Circling Back», Quality Progress (ноябрь 2010)',
    note: 'История цикла от Шухарта до PDSA; именно здесь разведены PDCA и PDSA.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: копия статьи «Circling Back» (Quality Progress, ноябрь 2010) — https://qi.elft.nhs.uk/resource/circling-back-article: письмо Деминга 1990 (PDSA, а не «искажённый» PDCA), PDSA складывался с 1986 по 1993; оригинал журнала не открывался. Ревью С3: прежний след «по Wikipedia PDCA» был неверен.',
  },
  'ishikawa-1968': {
    id: 'ishikawa-1968',
    label: 'Ishikawa K., Guide to Quality Control (JUSE, 1968)',
    note: 'Диаграмма «рыбья кость» (причина → следствие). Первое применение «1943, Kawasaki» — НЕ ПОДТВЕРЖДЕНО.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: https://en.wikipedia.org/wiki/Ishikawa_diagram (книга, издатель JUSE, год); первоисточник не открывался. Ревью С3: «1943, Kawasaki» эта страница не подтверждает — НЕ сверено.',
  },
  'juran-1951': {
    id: 'juran-1951',
    label: 'Juran J. M., Quality Control Handbook (McGraw-Hill, 1951)',
    note: 'Принцип Парето в качестве («vital few»; позже «useful many» вместо «trivial many»). Сам Парето о дефектах не писал.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: https://en.wikipedia.org/wiki/Joseph_M._Juran (справочник, издатель, год, переименование «useful many»); первоисточник не открывался. Ревью С3: издательство (McGraw-Hill) на этой странице не указано — НЕ сверено.',
  },
  'snowden-boone-2007': {
    id: 'snowden-boone-2007',
    label: 'Snowden D. J. & Boone M. E., «A Leader\'s Framework for Decision Making», Harvard Business Review (ноябрь 2007)',
    url: 'https://store.hbr.org/product/leader-s-framework-for-decision-making/R0711C',
    note: 'Cynefin: домены simple (позже clear), complicated, complex, chaotic. Рамка у Snowden существовала раньше 2007; это не матрица 2×2.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: https://store.hbr.org/product/leader-s-framework-for-decision-making/R0711C (карточка статьи в магазине HBR: авторы, название, номер R0711C); текст статьи не открывался.',
  },
  'shook-2008': {
    id: 'shook-2008',
    label: 'Shook J., Managing to Learn (Lean Enterprise Institute, 2008)',
    note: 'A3-отчёт Toyota как оболочка цикла PDCA. Дата появления A3 в Toyota — НЕ ПОДТВЕРЖДЕНО.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: веб-сводки ресёрча 06.11 (автор, название, LEI, год); URL сводки не зафиксирован; первоисточник не открывался.',
  },
  'sobek-smalley-2008': {
    id: 'sobek-smalley-2008',
    label: 'Sobek D. K. & Smalley A., Understanding A3 Thinking (2008)',
    note: 'A3-мышление: проблема, анализ, контрмеры и проверка на одном листе.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: веб-сводки ресёрча 06.11 (авторы, название, год); URL сводки не зафиксирован, издательство НЕ ПОДТВЕРЖДЕНО; первоисточник не открывался.',
  },
  'boyd-discourse': {
    id: 'boyd-discourse',
    label: 'Boyd J. R., A Discourse on Winning and Losing (Air University Press; брифинги 1976–1996)',
    url: 'https://www.airuniversity.af.edu/Portals/10/AUPress/Books/B_0151_Boyd_Discourse_Winning_Losing.pdf',
    note: '«Destruction and Creation» (1976), «Patterns of Conflict» (1986), рисунок петли OODA — «The Essence of Winning and Losing» (1995/1996). В центре петли — Orient; это не простой цикл.',
    access: 'open',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: ресёрч 06.11 со ссылкой на https://www.airuniversity.af.edu/Portals/10/AUPress/Books/B_0151_Boyd_Discourse_Winning_Losing.pdf (названия и годы брифингов); сам PDF этим прогоном не открывался.',
  },
  'gall-1975': {
    id: 'gall-1975',
    label: 'Gall J., Systemantics: How Systems Work and Especially How They Fail (1975)',
    note: 'Работающая сложная система вырастает из работающей простой. В оригинале «законом» не названо; дословно цитировать только по книге.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: веб-сводки ресёрча 06.11 (автор, название, год); URL сводки не зафиксирован; книга не открывалась — в карточке пересказ, не цитата.',
  },
  'klein-2007': {
    id: 'klein-2007',
    label: 'Klein G., «Performing a Project Premortem», Harvard Business Review 85(9) (сентябрь 2007)',
    note: 'Премортем: «проект провалился — почему?» до старта. Ходовой прирост точности в процентах — НЕ ПОДТВЕРЖДЕНО.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: веб-сводки ресёрча 06.11 (автор, название, HBR том 85 №9, сентябрь 2007); URL сводки не зафиксирован; статья не открывалась.',
  },
  'kepner-tregoe-1965': {
    id: 'kepner-tregoe-1965',
    label: 'Kepner C. H. & Tregoe B. B., The Rational Manager (McGraw-Hill, 1965)',
    note: 'Анализ проблемы «есть / нет»: где симптом есть и где мог бы быть, но его нет → отличие → изменение → причина.',
    access: 'paid',
    verified: 'secondary',
    verifiedClaim:
      'Сверено по вторичным: материалы PMI (ресёрч 06.11; URL не зафиксирован) — авторы, название, издатель, год; первоисточник не открывался.',
  },
};
