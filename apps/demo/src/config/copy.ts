/**
 * ALL INTERFACE TEXTS. Edited by the site owner.
 *
 * No human-visible string should remain in the components: text changes more
 * often than code, and editing a wording must not require editing React.
 * There is exactly one exception — the DIAGNOSIS text: it is assembled from
 * the `meaning` of the selected symptoms (`symptoms.ts`), because it has to
 * sound in the person's own words.
 */

export const COPY = {
  app: {
    title: 'Диагност операционного хаоса',
    tagline: 'Четырнадцать пунктов и четыре вопроса о масштабе. На выходе — оценка потерь в деньгах и часах с полной раскладкой расчёта.',
  },

  symptoms: {
    title: 'Что из этого про вас?',
    /**
     * 🔴 THE PROMISE IS PLACED ABOVE THE LIST. Measured on a 390×844 phone: the
     * line promising the result sat in the footer at y=1446px with a screen
     * height of 844 — below all fourteen items and below the button. On the first
     * screen the person saw a bare checklist and not what they get for it.
     *
     * It also answers the sceptic's main question — where the coefficients come
     * from. They look for it in the first ten seconds, and silence reads as an answer.
     */
    /**
     * 🔴 ONE NUMBER OF MINUTES ON ALL SCREENS. It used to be "two" here and
     * "three" in the social description. Fourteen items at 5–8 seconds each to
     * read, four questions and the currency make 2–2.5 minutes to the result,
     * not counting reading the result itself. "Three" is more honest: a promise
     * that is kept with a margin.
     */
    lede: 'Четырнадцать галочек и четыре вопроса. Три минуты.',
    promise:
      'На выходе — сколько беспорядок стоит вам в месяц: в деньгах и в часах, с раскладкой на множители. Каждую строку можно перемножить и проверить, а любой коэффициент — заменить своим.',
    /**
     * 🔴 THE PROMISE DEPENDS ON THE METRICS MODE (`config/analytics.ts`). Off —
     * `hint`. On — `hintCounted`: "nothing is sent" becomes untrue the moment a
     * single event leaves, so the text says exactly what leaves: the view, the
     * start, the estimate and button presses (`FUNNEL_EVENTS` in
     * `logic/track.ts`) — without answers and without cookies. An earlier wording
     * "we only see how many reached the end" kept silent about the view and the
     * clicks. The choice is made in `SymptomsScreen`; the lock (every event is
     * named in the text) is in `promise-mode.test.ts`.
     */
    hint: 'Отметьте то, что узнаёте. Регистрации нет, ничего не отправляется и не сохраняется — считает ваш браузер.',
    hintCounted:
      'Отметьте то, что узнаёте. Регистрации нет, ответы не отправляются и не сохраняются — считает ваш браузер. Мы видим только шаги: сколько людей открыли страницу, смотрели пересланный расчёт, начали, дошли до расчёта и нажали кнопки, — без ответов и без cookie.',
    counter: (n: number): string => (n === 0 ? 'ничего не отмечено' : `отмечено: ${n}`),
    next: 'Дальше',
    needOne: 'Отметьте хотя бы один пункт',
    /**
     * Return to an already computed result. Shown only to those who have seen the
     * estimate: a person who came to fix one tick should not have to go through
     * the scale questions again for that.
     */
    backToResult: 'К расчёту',
  },

  scale: {
    title: 'Теперь масштаб',
    hint: 'Примерно — точность здесь не нужна.',
    currency: 'Валюта',
    next: 'Показать диагноз',
    back: 'Назад',
    /**
     * A hint, not a verdict. It does not forbid anything and does not cover the button.
     *
     * 🔴 APPEARS ONLY WHEN ALL FOUR QUESTIONS ARE ANSWERED. Otherwise the very
     * first click on "6–15 people", with the other answers at their defaults,
     * triggered "the answers disagree" — about answers the person had not given
     * yet. The wording is a hypothesis with a specific place to check, not "you
     * made a mistake".
     *
     * 🔴 TWO LINES, NO AMOUNTS. An earlier paragraph with two amounts and a list
     * of reasons took five lines; after the last click only 54 px of it were
     * visible — the bottom panel covered the rest. The amounts stay in the block
     * on the result screen; here — only the point and one place to check.
     */
    gapNote: (culprit: string | null): string =>
      `Похоже, доход идёт не только из заявок — тогда всё верно. Если нет, проверьте ${culprit ?? 'ответы о масштабе'}.`,
    /**
     * The answers agree after an edit. One calm line in place of the hint, not a
     * pop-up notification: the person should see that the edit worked without
     * being distracted by a flash.
     */
    gapFixed: 'Теперь сходится.',
    /** How to name the question in the "worth checking …" hint. Russian accusative case. */
    culprit: {
      leads: 'число заявок',
      check: 'средний чек',
      margin: 'маржу',
      employees: 'число людей',
    } as Record<'employees' | 'leads' | 'check' | 'margin', string>,
  },

  result: {
    /**
     * The verdict is a SENTENCE with the number inside it, not a metric card with
     * a caption. The person should read a sentence and understand what the amount
     * means, not decode a tile.
     */
    /**
     * 🔴 A STATEMENT, NOT AN ACCUSATION. It used to be «Ваш хаос стоит $X» — a
     * wording that points a finger and puts the reader in the position of the
     * guilty one; that is how pages selling courses write. An expert speaks more
     * calmly: here is the estimate, here is what it is made of, the decision is yours.
     */
    verdictLead: 'По вашим ответам процесс не доносит',
    verdictTail: 'прибыли в месяц',
    /**
     * 🔴 "OF PROFIT", NOT JUST "LOSES". The main counter-argument of an
     * experienced owner: the page counted missed REVENUE and called it losses.
     * They convert it into profit instantly — "so really about five thousand, and
     * you write thirty" — and stop reading. Now both the model and the word on
     * screen say the same thing.
     */
    /**
     * The phrase is split in two because the range must stay UNBREAKABLE.
     * Measured on a phone: «и забирает 25–» went on one line and «44 рабочих
     * часов» on the next — the browser breaks after the en dash, and the number
     * read as "25".
     */
    hoursLead: 'и занимает',
    /**
     * 🔴 AGREEMENT WITH THE UPPER BOUND. It used to be «12–22 рабочих часов» —
     * which reads like a typo. Now «12–22 рабочих часа», «8–21 рабочий час»,
     * «25–45 рабочих часов». It takes the same range that is shown on screen, so
     * the number and the word cannot diverge.
     */
    hoursTail: (range: string): string => hoursWord(range),
    /**
     * 🔴 TWO NUMBERS, NOT ONE. It used to be «Оценка по 10 вашим ответам» with
     * seven ticked boxes: seven symptoms plus three scale questions. The
     * arithmetic is right but explained nowhere — and it reads as padding exactly
     * where the page asks for trust.
     */
    disclaimer: (symptoms: number, questions: number): string =>
      `Считаем по ${symptoms} ${plural(symptoms, 'отмеченному пункту', 'отмеченным пунктам', 'отмеченным пунктам')} и ${questions} ${plural(questions, 'ответу', 'ответам', 'ответам')} о масштабе. Всё, что ниже, разложено на множители — их можно перемножить и проверить.`,
    /**
     * Shown when the sum of the symptoms hit the size of the company itself.
     * Staying silent is not an option: a capped estimate is a different statement
     * from "this is what was computed", and the person has the right to see that
     * the top is limited.
     */
    cappedNote: 'Сумма упёрлась в размер вашей компании: больше рабочего времени и больше собственной прибыли потерять нельзя. Предел стоит отдельным множителем в каждой строке — видно, насколько срезано.',
    /**
     * A MISMATCH IN THE ANSWERS IS A FINDING, NOT A REFUSAL.
     *
     * 🔴 THERE USED TO BE A "REFUSE TO COMPUTE" SCREEN, AND IT DROVE PEOPLE AWAY.
     * Measured over the whole preset grid: 310 combinations out of 625 got the
     * refusal, and 99 out of 125 for "more than 40 people". A person spent three
     * minutes on the questions and saw "the answers do not add up" instead of a
     * diagnosis — and would leave without finishing.
     *
     * Now the number is always shown, and the mismatch stands next to it as a
     * separate block. It is not a form error: a founder's team that costs more
     * than the leads bring in is a common truth (investment, income outside leads).
     *
     * 🔴 A HYPOTHESIS, NOT A FACT. The profit here is our inference from the
     * presets and OUR typical conversion; the person answered about leads, not
     * orders. Stating "the team costs more" as a fact about someone else's
     * finances is not acceptable — so the assumption is named and honest
     * explanations of the gap are listed.
     *
     * 🔴 A QUESTION, NOT A VERDICT. The block was seen by 310 combinations out of
     * 625 (99 of 125 for "more than 40"), took 568 px and sounded like "you made
     * a mistake". The title is now a question, the body first names the normal
     * explanation ("then everything is fine, and the estimate above is right"),
     * and only then what to check if the explanation does not fit. A solo
     * founder does not see the block at all (`showsGap` in logic/scale-answers.ts).
     */
    gapTitle: 'Команду кормят не только новые заявки?',
    gapBody: gapBodyBy('вашим'),
    /** `culprit` — ONE question (`gapCulprit`) in words; `null` — no single change fixes it */
    gapHint: (culprit: string | null): string =>
      `Если почти весь доход — из новых заявок, проверьте ${culprit ?? 'ответы о масштабе'}.`,
    /** line for the message to the team: the gap must not get lost on the way */
    gapContact: (profit: string, payroll: string): string =>
      ` По ответам заявки дают до ${profit} в месяц при команде от ${payroll} — хочу понять, где разрыв.`,
    gapBack: 'Поправить ответы',
    /**
     * THE GROWTH FRAME — the reason a founder reads to the end at all.
     *
     * "You lose $2k a month" is a weak argument for a founder: they think in
     * growth, not savings, and find operations boring for exactly that reason.
     * What works is showing that the mess scales TOGETHER with turnover — i.e. it
     * eats exactly the growth everything is being done for.
     *
     * The doubling figure is not claimed but COMPUTED by the same estimate with a
     * doubled flow — it can be checked by going back and picking another leads preset.
     */
    growthTitle: 'Что будет, когда вырастете',
    growthYear: (year: string): string => `За двенадцать месяцев — ${year}.`,
    growthDouble: (value: string): string =>
      `Если поток заявок удвоится, потери станут ${value} в месяц. Потерянные заявки и ручная работа растут вместе с оборотом: рост не рассасывает беспорядок, а умножает его.`,
    growthHire: (fte: string): string =>
      `Ручные часы — это ${fte} на полной занятости. Столько вы сейчас платите за то, чтобы система оставалась несобранной.`,    /** When the computed value is smaller than the currency step: saying "less than" is more honest than rounding up. */
    belowStep: (step: string): string => `меньше ${step}`,
    /**
     * The lower bound rounded to zero. 🔴 «$0–200» IN THE VERDICT read both as
     * "maybe nothing at all" and as a calculator glitch. A zero at the bottom of
     * the range says nothing — only the top is named.
     */
    upTo: (high: string): string => `до ${high}`,
    refineReset: 'вернуть типовое',
    /**
     * The precision line.
     *
     * 🔴 IT NO LONGER PROMISES A NARROWER RANGE. An earlier text claimed "the more
     * you refine, the narrower the spread", and a measurement on the live code
     * refuted it: refining all fourteen rows changed the spread from ×2.27 to
     * ×2.11 — seven percent — and in some combinations the range became WIDER.
     * The reason is structural: the person replaces one factor out of four, while
     * the widest ones — conversion and the hourly rate — remain ours.
     *
     * The promise is replaced by one that holds: the number becomes THEIRS. While
     * the coefficient is ours, people argue with us; once it is theirs — with
     * their own memory, and that is a very different conversation.
     */
    /*
     * 🔴 THE NUMBER OF ROWS IS DECLINED: it used to read «Все 2 строк посчитаны».
     */
    precision: (refined: number, total: number, spread: string): string =>
      refined === 0
        ? `Пока все коэффициенты типовые, разброс ${spread}.`
        : refined < total
          ? `Ваши цифры в ${refined} из ${total} ${plural(total, 'строки', 'строк', 'строк')}, разброс ${spread}. Каждая замена делает расчёт вашим, а не нашим.`
          : `${allLines(total)} по вашим цифрам, разброс ${spread}. Это уже не наша прикидка, а ваш расчёт — с нашей стороны здесь остались только конверсия и ставка часа.`,
    /**
     * 🔴 "TAP…" HINTS ARE SEPARATE LINES, NOT THE TAIL OF A MEANINGFUL SENTENCE.
     * Measured in print: on paper "tap a row" addresses a sheet that cannot be
     * tapped. On-screen calls to action live in their own lines and leave the
     * printout through the `no-print` class, while the meaningful part (the
     * spread, "recompute it yourself") stays both on screen and on paper.
     */
    precisionTap: 'Нажмите любую строку — там видно, откуда взят коэффициент, и можно поставить своё число вместо нашего.',
    breakdownTitle: 'Откуда это число',
    breakdownHint: 'Каждая строка раскладывается на множители — можно пересчитать самому.',
    breakdownTap: 'Нажмите на строку, чтобы увидеть основание.',
    absorbed: 'этот участок уже посчитан выше — второй раз в сумму не идёт',
    mapTitle: 'Что затронуто',
    mapHint: 'Что задето напрямую и что тянется следом.',
    mapTap: 'Нажмите на участок — карта покажет его связи в обе стороны: от чего он зависит и на что влияет. Повторное нажатие снимает выделение.',
    /** back to the answers straight from the estimate: the figure is corrected, not redone from scratch */
    editSymptoms: 'Изменить симптомы',
    editScale: 'Изменить масштаб',
    compareSick: 'Как есть',
    compareHealthy: 'Как может быть',
    /**
     * 🔴 THE MODE MUST SHOW A CONTRAST, NOT EMPTINESS. Feedback on the live page:
     * "as it could be" was unclear, as if it removed everything. A measurement
     * confirmed it: all eighteen nodes got the "calm" glyph, the zone counters
     * went to zero, the chips were replaced by a single phrase — the screen read
     * as "the map was switched off", not as "here is what changes".
     *
     * The absence of problems is unreadable in principle: the eye needs something
     * to compare with. So THE SAME numbers as in the page header are named here —
     * not a new promise but a carry-over of what is already computed: the cost of
     * these nodes not being in order now. There is no promise "you will get this
     * much back" here, and there cannot be.
     */
    healthyNote: (affected: number, total: number, worth: string | null): string =>
      worth === null
        ? `Эти ${affected} участков из ${total} перестают терять. Остальные и сейчас спокойны — на них ничего не меняется.`
        : `Эти ${affected} участков из ${total} перестают терять. ${worth} — это и есть цена того, что они сейчас не соединены между собой.`,
    /** on-screen call to action for the caption above — a separate line so that it leaves the printout */
    healthyTap: 'Нажмите участок: там сказано, как он выглядит собранным.',
    /**
     * The numbers for the line above are built from the same values as in the header.
     *
     * 🔴 THE UNIT IS ATTACHED HERE, NOT BY THE CALLER. The first version took a
     * ready hours string — and on the live page produced «38–65 в месяц»: the
     * words «рабочих часов» live in a separate header fragment and did not get
     * into the caption. As long as hours arrive as a bare range and this function
     * adds the unit, a number without a unit cannot be built.
     */
    healthyWorth: (money: string | null, hoursRange: string | null): string | null => {
      const hours = hoursRange === null ? null : `${hoursRange} ${hoursWord(hoursRange)}`;
      return money && hours ? `${money} и ${hours} в месяц` : money ? `${money} в месяц` : hours ? `${hours} в месяц` : null;
    },
    /** Level label on the map in the "as it could be" mode: not "calm" but "will become calm". */
    nodeMendLabel: 'станет спокойно',
    stepsTitle: 'С чего обычно начинают',
    stepsHint: 'Направление первых шагов по самым дорогим зонам. Порядок и детали внедрения зависят от того, как устроен именно ваш процесс.',
    restart: 'Пройти заново',
    nodeHealthyTitle: 'Здесь спокойно',
    nodeCascadeTitle: 'Тянется следом',
    cascadeReason: (from: string): string => `тянется из участка «${from}»`,
  },

  cta: {
    /**
     * 🔴 THE TITLE OF THE FREE BLOCK NAMES WHAT IS IN IT. An earlier title
     * «Полная карта строится под ваш бизнес» stood above the free conversation,
     * and one line below came «Полная карта процессов — $900»: the free block
     * read as an ad for the paid one. The title now names the conversation
     * itself, and the paid map appears only in the `offer.line` line.
     * «Бесплатно» ("free") is a condition here, not a cliché: the only place
     * where the tone lock lets the word through (`consistency.test.ts`).
     */
    title: 'Разбор на 30 минут — бесплатно',
    /**
     * Tone: what we do and how it differs from the page, not "leave a request
     * right now". No promises of results, deadlines or percentages — those are
     * exactly what turns an expert page into an ad for an online course.
     * The full map is deliberately not described here: that lives in
     * `offer.line`, and two descriptions in a row read as a repeat.
     */
    text: 'Эта страница считает по типовым коэффициентам — они одинаковые для всех. На разговоре разбираем три-четыре самых дорогих участка по этой оценке уже на ваших цифрах, и я говорю, что из них правится своими силами, а что нет. Если правится своими — так и скажу.',
    button: 'Написать в Telegram',
    /**
     * 🔴 WHERE THE BUTTON LEADS IS THE OWNER'S DECISION.
     *
     * It used to be `https://example.com`. Loading it revealed the worst defect
     * of the page: an unrelated English-language SaaS. Zero matches for "process
     * / process map / automation", no form, no input fields. A person who had
     * read the estimate to the end was guaranteed to be lost: the conversion was
     * not "low" but zero, and this one address devalued all the other work.
     *
     * ⚠ THE HANDLE IS FILLED IN BY THE OWNER. While it is empty, the button is
     * NOT RENDERED at all — a link to nowhere is worse than no button, and
     * substituting someone else's contact at random is not acceptable. This is
     * the only place where the address lives.
     *
     * It currently points to a direct chat with the owner: the "discuss the task"
     * button used to lead to the team page before its landing was ready. The
     * estimate is already in the input field (the person sees it and can erase it).
     */
    telegram: 'example_handle',
    /**
     * 🔴 THE SECOND ADDRESS — THE TEAM PAGE.
     *
     * The earlier decision "no handle — no button" was right for its time:
     * `example.com` then served an unrelated SaaS, and sending a person there
     * was worse than sending them nowhere. Since then the domain hosts our own
     * page: a "discuss the task" section with a form (name / contact method /
     * task) that posts to `/api/lead` — the route is live, GET answers 405.
     *
     * So an empty handle no longer means a dead end: the conversation simply
     * starts with a form instead of a messenger. The messenger stays first when
     * it is set — the conversation is shorter there.
     *
     * ⚠ The `#contact` anchor is mandatory: without it the person lands at the
     * top of a long page and has to look for the form. An empty string here again
     * means "no button at all" — silence is more honest than a link to nowhere.
     */
    siteUrl: 'https://example.com/#contact',
    /** Label of the button that leads to the page: the same word as the section on it. */
    siteButton: 'Обсудить задачу',
    /**
     * The text that is already in the input field when the chat opens.
     *
     * The point: spare the person the retelling. They have just spent time
     * working through their own figures — making them state it all again means
     * losing half of those who pressed the button. Besides, the conversation
     * starts with facts, not with "hello, tell us about yourself".
     */
    /*
     * 🔴 Earlier defects: «…12–22 часов» without grammatical agreement; «0–1
     * часов» when the verdict shows no hours at all; «Прошёл диагност» ("I took
     * the diagnostic") for a recipient who took nothing. Now the hours agree with
     * the upper bound and disappear together with the verdict hours (`null` —
     * the same `verdictHours`), and a recipient writes «Посмотрел расчёт диагноста».
     */
    telegramText: (сумма: string, часы: string | null, симптомы: readonly string[], людей: number, получатель = false): string =>
      `${получатель ? 'Посмотрел расчёт диагноста' : 'Прошёл диагност'}. Вышло ${сумма} в месяц${часы === null ? '' : ` и ${часы} ${hourWord(часы)} ручной работы`}. Отмечено: ${симптомы.join('; ')}. В компании ${людей} ${plural(людей, 'человек', 'человека', 'человек')}. Хочу разобрать карту процессов.`,
    /** Shown instead of the button while NEITHER the messenger NOR the page address is set. */
    noContact: 'Контакт для разбора появится здесь.',
  },

  /**
   * The "read about the main issue" block below the conversation button. The
   * tone is calm: not "learn how to stop losing money" but "there is a write-up
   * about this". The block appears only when `articles.ts` has an article for
   * at least one of the computed symptoms.
   */
  article: {
    title: 'Почитать про главное',
    /** the article is about the most expensive symptom */
    leadMain: (симптом: string): string => `Дороже всего в вашем расчёте — «${симптом}». Про это есть разбор:`,
    /** there is no article about the most expensive one — the next most expensive is taken */
    leadNext: (симптом: string): string => `Одно из самых дорогих мест в вашем расчёте — «${симптом}». Про это есть разбор:`,
  },

  /**
   * THE PAID TIER AND THE PDF. The price and the address live in
   * `config/offer.ts`; only the words are here.
   */
  offer: {
    /**
     * 🔴 ONE CALM LINE, NOT A SECOND CALL TO ACTION. Below the free review button
     * a second red block would compete with it for attention, and the page would
     * turn into a "free first, then buy" funnel. The price is named directly,
     * without "only", "from" or crossed-out amounts: an expert names a price
     * rather than talking you into it. No deadlines, no promises of results.
     */
    /**
     * «Дальше, если нужно» ("next, if needed") is a step after the conversation,
     * not an alternative to it. There is no separate "what is included" phrase
     * any more: it retold `cta.text`, and «по вашим данным» ("on your data")
     * already distinguishes the map from the page.
     */
    line: (price: string): string => `Дальше, если нужно: полная карта процессов по вашим данным — ${price}.`,
    link: 'Что входит в карту',
  },

  pdf: {
    /**
     * 🔴 THE LABEL PROMISES A FILE — THE HINT HONESTLY SAYS HOW IT IS PRODUCED.
     * The PDF is made by the browser's print dialog ("Save as PDF"), not by a
     * server: the first screen promises "nothing is sent", and a backend
     * generator would break that promise. Without the hint, a press that opened
     * the print dialog would read as "the button is broken".
     */
    button: 'Сохранить в PDF',
    hint: 'Откроется окно печати — выберите «Сохранить как PDF». Файл собирает ваш браузер, никуда ничего не отправляется.',
    /**
     * Caption at the bottom of the printed sheet: where the estimate comes from
     * and what it rests on. It is not shown on screen.
     *
     * 🔴 IT SAYS ONLY WHAT IS ON THE SHEET. An earlier version promised "the
     * basis of each row is visible in the breakdown above", but on paper the rows
     * are collapsed: the multipliers are visible, the bases of the coefficients
     * are not.
     */
    source: (site: string): string =>
      `Диагност операционного хаоса · ${site}. Расчёт по типовым коэффициентам, собран в браузере: каждая строка разбора — произведение множителей под ней, её можно пересчитать вручную. Откуда взят каждый коэффициент — в разборе на странице.`,
    /**
     * Where to take the sheet: on paper there is no review button (print hides
     * everything clickable), and without this line a PDF forwarded to a partner
     * led nowhere. The address comes from the same target as the button
     * (`ctaAddress` in `logic/contact.ts`).
     */
    contact: (address: string): string => `Записаться на разбор: ${address}`,
    /**
     * Print header: the date and the answers the estimate rests on. Without them
     * the sheet cannot be checked — a week later nobody remembers for how many
     * people and leads it was computed. The date comes from the browser at print
     * time; no network, no storage.
     */
    /*
     * 🔴 THE DESCRIPTION OF THE ANSWERS IS THE SAME AS ON THE RECIPIENT NOTE. One
     * sheet used to carry two descriptions of the same answers: the header in
     * values ("60 people · 12 leads · margin 10%") and the note in preset labels
     * ("staff over 40, leads up to 20") without the margin. Both lines are now
     * built by `answersText` (logic/scale-answers.ts) — from labels, with the margin.
     */
    head: (date: string, answers: string): string => `Расчёт от ${date} · ${answers}`,
  },

  /**
   * The scale answers in words — ONE line for the print header and the
   * recipient note. The labels are the same as on the buttons of the questions
   * screen: the person recognises their choice, not a number recomputed from it.
   */
  answers: {
    line: (people: string, leads: string, check: string, margin: string): string =>
      `штат ${people}, заявок ${leads} в месяц, чек ≈${check}, маржа ${margin}`,
  },

  /**
   * FORWARD THE RESULT. The person sends the link themselves — through their
   * messenger or email; we send nothing anywhere. The link holds only the
   * ticked items and the selected answer options, without amounts: the number
   * is recomputed on the recipient's side. So the text for the system "Share"
   * sheet has no figures either.
   */
  share: {
    /** block name for screen readers and the copy field; there is no visible title — it repeated the button */
    title: 'Переслать результат',
    hint: 'Ссылка откроет этот же расчёт — например, у партнёра или директора. В ней только отмеченные пункты и выбранные варианты, без сумм. Отправляете её вы сами.',
    button: 'Переслать результат',
    /** title and text for the system "Share" sheet — without numbers */
    shareTitle: 'Диагност операционного хаоса',
    shareText: 'Посмотри расчёт: где процесс теряет деньги и часы.',
    copied: 'Ссылка скопирована — вставьте её в письмо или мессенджер.',
    manual: 'Скопировать автоматически не получилось. Вот ссылка:',
  },

  /**
   * RECIPIENT MODE: the result was opened from a forwarded link, not produced
   * in this tab. 🔴 A recipient saw «По ВАШИМ ответам…» ("by YOUR answers"),
   * did not realise the estimate was someone else's and took the sender's
   * number for their own. So above the verdict there is a note with the
   * sender's answers, and in the verdict itself «вашим» ("your") is replaced
   * by «этим» ("these").
   *
   * Staff is given as «штат 3–5», not «3–5 человек»: preset labels are ranges
   * («1–2», «больше 40»), and declining «человек» for each is one more way to
   * get it wrong («1–2 человек»).
   */
  received: {
    /** `answers` — `COPY.answers.line`, the same line as in the print header */
    note: (answers: string): string => `Это расчёт, который вам переслали: ${answers}.`,
    /** invitation tail: on screen only — on paper there is no button next to it */
    tail: 'Пройти со своими цифрами — три минуты.',
    button: 'Пройти самому',
    label: 'Пересланный расчёт',
    verdictLead: 'По этим ответам процесс не доносит',
    /*
     * 🔴 THE MODE REACHES THE VERDICT'S NEIGHBOURS. Under «По этим ответам…»
     * there used to be «по вашим ответам», «вы сейчас платите», «ваш расчёт»,
     * «вашей компании», «в вашем расчёте» — the recipient again read someone
     * else's figures as their own. Here are the same phrases about THIS
     * estimate; `ResultScreen` (and `GapFinding`, `ArticleLink`) picks them by
     * the recipient flag.
     */
    gapBody: gapBodyBy('этим'),
    growthTitle: 'Что будет при росте',
    growthHire: (fte: string): string =>
      `Ручные часы — это ${fte} на полной занятости. Столько компания по этим ответам платит за то, чтобы система оставалась несобранной.`,
    /** the refinements came in the link (`ref=`) — they are the sender's figures, not the reader's */
    precision: (refined: number, total: number, spread: string): string =>
      refined === 0
        ? `Пока все коэффициенты типовые, разброс ${spread}.`
        : refined < total
          ? `Цифры отправителя в ${refined} из ${total} ${plural(total, 'строки', 'строк', 'строк')}, разброс ${spread}. Остальные коэффициенты — типовые.`
          : `${allLines(total)} по цифрам отправителя, разброс ${spread}. С нашей стороны здесь остались только конверсия и ставка часа.`,
    cappedNote: 'Сумма упёрлась в размер этой компании: больше рабочего времени и больше собственной прибыли потерять нельзя. Предел стоит отдельным множителем в каждой строке — видно, насколько срезано.',
    stepsHint: 'Направление первых шагов по самым дорогим зонам. Порядок и детали внедрения зависят от того, как устроен процесс в этой компании.',
    articleLeadMain: (симптом: string): string => `Дороже всего в этом расчёте — «${симптом}». Про это есть разбор:`,
    articleLeadNext: (симптом: string): string => `Одно из самых дорогих мест в этом расчёте — «${симптом}». Про это есть разбор:`,
    /**
     * Labels of the breakdown factors that speak about "your" company
     * (`logic/estimate.ts`) speak about "this" one for a recipient. The key is
     * the label as is; whatever is missing from the table is shown unchanged (the
     * lock on the recipient screen will catch an omission).
     */
    factor: {
      'на ваш поток заказов': 'на этот поток заказов',
      'предел вашей прибыли': 'предел прибыли этой компании',
    },
  },

  /**
   * SECONDARY LINK BELOW THE ESTIMATE — THE AUTHOR'S CHANNEL.
   *
   * For those not yet ready for a conversation: instead of losing the person
   * altogether, give them something to read. So it is quiet and placed AFTER
   * the main button — two equally loud actions in a row split attention in
   * half, and the conversation loses.
   *
   * 🔴 THE ADDRESS IS A NAMED INVITE LINK to the channel @example_channel,
   * issued for the diagnostic: through it the owner sees how many people came
   * FROM HERE. The public `t.me/example_channel` is wrong here — the visits
   * would merge with all the others. No parameters are appended to the
   * address: no tags, and certainly not the estimate — the first screen
   * promises "nothing is sent", and the source is already built into the link.
   */
  channel: {
    lead: 'Разборы воронок и процессов — в моём Telegram-канале.',
    button: 'Читать канал',
    url: 'https://t.me/+INVITE_CODE',
  },

  /** Meta for sharing the result screen. The image is built by `tools/make-og.mjs`. */
  og: {
    title: 'Диагност операционного хаоса',
    description: 'Оценка потерь по типовым коэффициентам и карта затронутых процессов. Три минуты, без регистрации, данные не сохраняются.',
    /** ⚠ an absolute URL is required: social networks do not understand relative paths */
    siteUrl: 'https://diagnost.example.com',
    imagePath: '/og.png',
  },
} as const;

/** Russian plural form: 1 ответ / 2 ответа / 5 ответов. */
export function plural(n: number, one: string, few: string, many: string): string {
  const mod100 = Math.abs(n) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 14) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

/** "a", "a or b", "a, b or c"; an empty list gives `null` so that the text picks the generic variant. */
/**
 * «рабочий час / рабочих часа / рабочих часов» by the UPPER bound of a range
 * like «12–22» (the last number in the string).
 */
export function hoursWord(range: string): string {
  const high = Number(/(\d+)\s*$/.exec(range)?.[1] ?? '0');
  return plural(high, 'рабочий час', 'рабочих часа', 'рабочих часов');
}

/** «час / часа / часов» by the upper bound — for the message to the team («12–22 часа ручной работы»). */
export function hourWord(range: string): string {
  const high = Number(/(\d+)\s*$/.exec(range)?.[1] ?? '0');
  return plural(high, 'час', 'часа', 'часов');
}

/** «Все 2 строки посчитаны» / «Все 5 строк посчитаны»; a single row — without «все». */
function allLines(total: number): string {
  return total === 1 ? 'Единственная строка посчитана' : `Все ${total} ${plural(total, 'строка', 'строки', 'строк')} посчитаны`;
}

/**
 * Body of the mismatch block. Whose answers is a parameter: «по вашим» for
 * the person who went through it themselves, «по этим» for a link recipient.
 * One phrase, so that the variants cannot drift apart when one is edited.
 */
function gapBodyBy(whose: string): (profit: string, payroll: string, employees: number) => string {
  return (profit, payroll, employees) =>
    `Новые заявки по ${whose} ответам дают до ${profit} в месяц, а команда из ${employees} ${plural(employees, 'человека', 'человек', 'человек')} обходится минимум в ${payroll} — с налогами и рабочим местом. Обычно разницу закрывают повторные клиенты, подписка или крупные заказы — тогда всё в порядке, и расчёт выше верен.`;
}

export function listOr(items: readonly string[]): string | null {
  if (items.length === 0) return null;
  if (items.length === 1) return items[0]!;
  return `${items.slice(0, -1).join(', ')} или ${items[items.length - 1]}`;
}
