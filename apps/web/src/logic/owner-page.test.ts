/**
 * The owner page (the pure part): roles instead of names, a filter against leaks of internal jargon, four questions
 * (what hurts / what we propose / what it rests on / what we will check), Markdown and HTML on one page.
 * The input from a REAL run and over all cases is in cli/ops-onepager.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import {
  estOf, estText, durationH, num, roleAliases, roleAnonymizer, leakContext, ownerLeaks, OWNER_STOP, ownerSections, ownerPage, HIDDEN_LINE,
  htmlVisibleText, pathOwner, placeName, metricOwner, type OwnerData,
} from './owner-page.js';

// the ru-RU thousands separator is a non-breaking space; expectations use an ordinary one (the character by code, not as a literal)
const NBSP = String.fromCharCode(160);
const sp = (s: string): string => s.split(NBSP).join(' ');
const spl = (xs: readonly string[]): string[] => xs.map(sp);

const NET: SandboxNet = {
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'RECV', label: 'Приёмка', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'FIX', prob: 1 }], approval: { share: 0.3, by: 'boss', mean: 0.2 } },
    { id: 'FIX', label: 'Ремонт', serviceMean: 2, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'WASH', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [
    { id: 'anna', label: 'Анна Петрова', skills: { RECV: 1 }, department: 'front' },
    { id: 'm1', label: 'Борис', skills: { FIX: 1 }, department: 'shop' },
    { id: 'm2', label: 'Виктор', skills: { FIX: 1 }, department: 'shop' },
    { id: 'boss', label: 'Анна', skills: { RECV: 1 } },
    { id: 'bot', label: 'Робот', skills: { RECV: 1 }, executorType: 'agent' },
    { id: 'ext', label: 'Иван Подрядов', skills: { FIX: 1 }, external: { party: 'ООО Ромашка' } },
  ],
  departments: [{ id: 'front', title: 'Приёмка и выдача' }, { id: 'shop', title: 'Цех' }],
  costs: { unitsPerWeek: 168, currency: 'RUB' },
} as SandboxNet;

const est = (mean: number, lo = mean * 0.9, hi = mean * 1.1) => ({ mean, lo, hi });
const DATA: OwnerData = {
  title: 'Автосервис «Анна Петрова»', date: '26.11.2026', hoursPerUnit: 1, unitsPerWeek: 168, currency: 'RUB',
  arrivalsPerWeek: est(100),
  lost: { share: est(0.08, 0.06, 0.1), perWeek: est(8, 6, 10), abandoned: est(0.05, 0.04, 0.06), rejected: est(0.03, 0.02, 0.04), failed: null },
  lead: { p50: est(3), p95: est(9) },
  waits: [{ where: 'Ремонт', wait: est(0.5, 0.4, 0.6), cause: 'busy' }, { where: 'согласовании после «Приёмка» (согласует Сотрудник 1)', wait: est(2), cause: 'offShift' }],
  mainCause: 'busy', busiest: 'Ремонт',
  lossMoney: { perWeek: est(12000, 10000, 14000), waitShare: est(0.4, 0.35, 0.45), perWindow: false },
  options: null, robustness: null, forecasts: [],
  window: { departures: est(92), lost: est(8), p95: est(9), perWeek: true },
  windowLen: 336,
};

describe('U2-П6: роли вместо имён', () => {
  it('роль — отдел, номер внутри отдела; ИИ-агент и подрядчик — своими словами; без отдела — «Сотрудник N»', () => {
    const a = roleAliases(NET);
    expect(a.get('anna')).toBe('сотрудник «Приёмка и выдача»');
    expect(a.get('m1')).toBe('сотрудник 1 («Цех»)');
    expect(a.get('m2')).toBe('сотрудник 2 («Цех»)');
    expect(a.get('boss')).toBe('Сотрудник 1');
    expect(a.get('bot')).toBe('ИИ-помощник');
    expect(a.get('ext')).toBe('Подрядчик');
  });
  it('название отдела с именем человека — не роль (иначе имя утечёт через роль)', () => {
    const net: SandboxNet = { ...NET, departments: [{ id: 'front', title: 'Отдел Борис' }, { id: 'shop', title: 'Цех' }] };
    expect(roleAliases(net).get('anna')).toBe('Сотрудник 1');
  });
  it('обезличивание: длинное имя раньше короткого, id — целым словом, имя = название шага не трогается', () => {
    const A = roleAnonymizer(NET);
    expect(A('Анна Петрова и Анна; Борис, m1, m10')).toBe('сотрудник «Приёмка и выдача» и Сотрудник 1; сотрудник 1 («Цех»), сотрудник 1 («Цех»), m10');
    // the short name is FIRST in the list of people — the order of replacements must not depend on the order in the model
    const rev: SandboxNet = { ...NET, resources: [...(NET.resources ?? [])].reverse() };
    expect(roleAnonymizer(rev)('Анна Петрова и Анна')).not.toMatch(/Петрова/);
    const net: SandboxNet = { ...NET, resources: [{ id: 'r', label: 'Ремонт', skills: {} }] };
    expect(roleAnonymizer(net)('Дольше всего ждут на «Ремонт»')).toBe('Дольше всего ждут на «Ремонт»');
  });
});

describe('U2-П6: фильтр утечек', () => {
  const ctx = leakContext([NET]);
  it('контекст: имена людей и внешних исполнителей; id, видимые в названиях, — не утечка', () => {
    expect(ctx.names).toEqual(expect.arrayContaining(['Анна Петрова', 'Анна', 'Борис', 'Виктор', 'Робот', 'Иван Подрядов', 'ООО Ромашка']));
    expect(ctx.ids).toEqual(expect.arrayContaining(['RECV', 'FIX', 'WASH', 'anna', 'm1', 'boss', 'front', 'shop']));
    const shown = leakContext([{ ...NET, stations: [{ ...NET.stations[0]!, id: 'Ремонт' }, ...NET.stations.slice(1)] }]);
    expect(shown.ids).not.toContain('Ремонт');
  });
  // each stop-list category catches its own (filter mutations are killed by these rows)
  const HITS: Array<[string, string]> = [
    ['сид', 'расчёт на сиде 42'], ['повторы прогона', 'по 30 репликациям'], ['повторы прогона', 'повторов прогона мало'],
    ['окно прогона', 'горизонт 8000'], ['окно прогона', 'прогрев 1000'], ['методика', 'по торнадо'], ['методика', 'VOI высокий'],
    ['методика', 'имитационная схема'], ['распределение', 'логнормальное время'], ['распределение', 'p95 времени'],
    ['распределение', 'Эрланг-C'], ['статистика', 'ДИ разности'], ['статистика', 'cv 1'], ['формула', 'ρ 0,9'], ['формула', 'x = 2'],
    ['модель', 'по модели'], ['модель', 'хэш файла'], ['код', 'находка L022'], ['код', 'E_COMPARE'], ['код', 'см. Б-40'],
    ['путь числа', 'S1.serviceMean'], ['путь числа', 'net.json'], ['идентификатор', 'waitPerHour'], ['идентификатор', 'hire_mech'], ['файл', 'Журнал заявок.json'],
  ];
  it.each(HITS)('термин «%s» ловится: %s', (what, text) => {
    expect(ownerLeaks(text, { names: [], ids: [] }).map((l) => l.what)).toContain(what);
  });
  it('язык собственника — чистый (ни одной утечки)', () => {
    const clean = [
      'Теряете ≈ 8% обращений (от 6% до 10%) — это ≈ 8 клиентов в неделю.',
      'Весь путь клиента: обычно ≈ 3 ч (от 2,7 до 3,3 ч); 95 клиентов из 100 — не дольше ≈ 9 ч.',
      'Сравнивали с тем, как сейчас; существенной считаем разницу от 5% от нынешнего значения.',
      'Звонок SDR, КП, продажи EU — разница в пределах случайного разброса.',
      'Распределение заказов, подписание контракта, разбор резюме кандидата.',
      'Сверим с вашим журналом за следующую неделю: если факт выйдет за эти пределы — расчёт пересматриваем.',
    ];
    for (const t of clean) expect(ownerLeaks(t, ctx), t).toEqual([]);
  });
  it('id и имена ловятся целым словом; часть слова — не утечка', () => {
    expect(ownerLeaks('ждут на FIX', ctx).map((l) => l.kind)).toEqual(['id']);
    expect(ownerLeaks('согласует Борис', ctx).map((l) => l.kind)).toEqual(['name']);
    expect(ownerLeaks('FIXED и Борисоглебск', ctx)).toEqual([]);
  });
  it('у каждой категории стоп-листа есть пример', () => {
    expect(new Set(OWNER_STOP.map(([w]) => w))).toEqual(new Set(HITS.map(([w]) => w)));
  });
});

describe('U2-П6: четыре вопроса', () => {
  it('порядок разделов и числа с пределами', () => {
    const S = ownerSections(DATA);
    expect(S.map((s) => s.title)).toEqual(['Что болит', 'Что предлагаем', 'На чём держится', 'Что проверим']);
    const pain = sp(S[0]!.lines.join('\n'));
    expect(pain).toContain('Теряете ≈ 8% (от 6% до 10%) обращений');
    expect(pain).toContain('— это ≈ 8 (от 6 до 10) клиентов в неделю: уходят, не дождавшись, — ≈ 5% (от 4% до 6%); не принимаются — ≈ 3% (от 2% до 4%).');
    expect(pain).toContain('Потери в деньгах — ≈ 12 000 RUB (от 10 000 RUB до 14 000 RUB) в неделю: ожидание клиентов — ≈ 40% (от 35% до 45%), остальное — потерянные клиенты; посчитано по вашим ценам');
    expect(pain).toContain('Дальше — на «согласовании после «Приёмка» (согласует Сотрудник 1)»: ≈ 2 ч');
    expect(pain).toContain('Дольше всего ждут на «Ремонт»: ≈ 30 мин (от 24 мин до 36 мин) — все заняты');
    expect(pain).toContain('95 клиентов из 100 — не дольше ≈ 9 ч (от 8,1 ч до 9,9 ч)');
    expect(S[3]!.lines[0]).toBe('Прогноз в неделю: обслужим ≈ 92 (от 83 до 101) клиентов; потеряем ≈ 8 (от 7,2 до 8,8); 95 клиентов из 100 пройдут не дольше чем за ≈ 9 ч (от 8,1 ч до 9,9 ч).');
  });
  it('без вариантов — честно «не сравнивались» и гипотеза по главной причине ожидания', () => {
    const offer = ownerSections(DATA)[1]!.lines;
    expect(offer[0]).toBe('Варианты изменений не сравнивались — оценённых предложений пока нет.');
    expect(offer[1]).toBe('С чего начать проверку (гипотеза, ещё не оценена): добавить рук на «Ремонт».');
    expect(ownerSections({ ...DATA, mainCause: 'offShift' })[1]!.lines[1]).toContain('сдвинуть смены');
  });
  it('варианты: вердикт «различимо/существенно» словами, пределы разницы, деньги и цена изменения', () => {
    const d: OwnerData = {
      ...DATA,
      options: {
        metric: 'leadP95', minEffectPct: 5, base: 'как сейчас', precisionMet: false, rows: [
          { name: 'Четвёртый механик', verdict: 'better', base: 9, diff: { mean: -2, lo: -2.5, hi: -1.5 }, money: { mean: 3360, lo: 1680, hi: 5040 }, costPerWeek: 25000, now: est(9, 8, 10), after: est(7, 6.5, 7.5) },
          { name: 'Поздняя смена', verdict: 'immaterial', base: 9, diff: { mean: -0.2, lo: -0.3, hi: -0.1 }, money: null, moneyWhy: 'не оценены — заданы не все цены' },
          { name: 'Вариант 3', verdict: 'indistinguishable', base: 9, diff: { mean: 0.1, lo: -0.4, hi: 0.6 }, money: null },
        ],
      },
    };
    const o = spl(ownerSections(d)[1]!.lines);
    expect(o[0]).toBe('Сравнивали с тем, как сейчас, по показателю «время, за которое проходят 95 клиентов из 100»; существенной считаем разницу от 5% от нынешнего значения.');
    // window 336 h = 2 weeks: profit over the window 3 360 → 1 680 per week
    expect(o[1]).toBe('«Четвёртый механик» — лучше, чем сейчас: разница различима и существенна. Сейчас ≈ 9 ч (от 8 ч до 10 ч), с изменением ≈ 7 ч (от 6,5 ч до 7,5 ч): разница −2 ч (от −2,5 ч до −1,5 ч). Деньги: +1 680 RUB в неделю (от +840 RUB в неделю до +2 520 RUB в неделю) к прибыли. Цена изменения — 25 000 RUB в неделю (ваша оценка). За вычетом цены: −23 320 RUB в неделю (от −24 160 RUB в неделю до −22 480 RUB в неделю) — не окупается в этих пределах; цена изменения — ваша оценка без пределов, это допущение.'); // 1 680 − 25 000; limits 840/2 520 − 25 000
    expect(o[2]).toContain('разница различима, но несущественна');
    // without per-replication values — only the difference with limits (a number without an interval is not printed)
    expect(o[2]).toMatch(/несущественна\. Разница −/u);
    expect(o[2]).not.toMatch(/Сейчас/u);
    expect(o[2]).toContain('Деньги: не оценены — заданы не все цены.');
    expect(o[3]).toContain('неотличимо от того, что есть сейчас');
    expect(o[4]).toBe('Оценка грубая: для уверенного вывода нужен расчёт на большем объёме.');
    // the salary of added people is already in the variant's money — not subtracted a second time
    const inModel: OwnerData = { ...d, options: { ...d.options!, rows: [{ ...d.options!.rows[0]!, costInModel: true }] } };
    const o1 = spl(ownerSections(inModel)[1]!.lines)[1]!;
    expect(o1).toContain('Цена изменения — 25 000 RUB в неделю (ваша оценка). Зарплата добавленных людей уже учтена в деньгах выше — цену второй раз не вычитаем.');
    expect(o1).not.toContain('За вычетом цены');
    // pays off: money 60 000 over the window (30 000 per week, limits 25 000…35 000) − 25 000
    const pays: OwnerData = { ...d, options: { ...d.options!, rows: [{ ...d.options!.rows[0]!, money: { mean: 60000, lo: 50000, hi: 70000 } }] } };
    expect(spl(ownerSections(pays)[1]!.lines)[1]).toContain('За вычетом цены: +5 000 RUB в неделю (от 0 RUB в неделю до +10 000 RUB в неделю) — может не окупиться: пределы захватывают ноль;');
    const pays2: OwnerData = { ...d, options: { ...d.options!, rows: [{ ...d.options!.rows[0]!, money: { mean: 60000, lo: 52000, hi: 70000 } }] } };
    expect(spl(ownerSections(pays2)[1]!.lines)[1]).toContain('— окупается в этих пределах;');
  });
  it('на чём держится: «замерить первым», источник словами, переворот вывода', () => {
    const d: OwnerData = { ...DATA, robustness: { holds: false, about: 'options', unchecked: 4, items: [
      { what: 'сколько длится работа на «Ремонт»', range: '1,5 ч до 3 ч', source: 'interview', flips: true },
      { what: 'сколько обращений приходит', range: null, source: 'assumed', flips: false },
    ] } };
    expect(ownerSections(d)[2]!.lines).toEqual([
      'Вывод о вариантах зависит от допущений: часть из них в своих пределах может его изменить.',
      'Замерить первым: сколько длится работа на «Ремонт».',
      '1. сколько длится работа на «Ремонт» — сейчас от 1,5 ч до 3 ч; источник: со слов сотрудников; может изменить вывод.',
      '2. сколько обращений приходит; источник: допущение.',
      'Ещё 4 чисел взяты без пределов — их стоит подтвердить данными.',
    ]);
    expect(ownerSections({ ...d, robustness: { ...d.robustness!, holds: true, about: 'pains' } })[2]!.lines[0]).toBe('Картина потерь и ожидания не меняется, даже если допущения окажутся на краях названных пределов.');
    expect(ownerSections(DATA)[2]!.lines).toEqual(['Устойчивость вывода не проверена: для проверки не хватило данных о пределах чисел.']);
    // there is a value of information — "what to measure" only by decision, the order by span is not printed
    const withVoi = ownerSections({ ...d, voi: { decision: 'как сейчас', stop: 'nothing-changes', caution: null, items: [] } })[2]!.lines;
    expect(withVoi).toEqual([
      'Вывод о вариантах зависит от допущений: часть из них в своих пределах может его изменить.',
      'При нынешних числах выгоднее оставить как есть.',
      'Дальше мерить не окупается: ни одно из неуверенных чисел в своих пределах этот выбор не меняет.',
      'Ещё 4 чисел взяты без пределов — их стоит подтвердить данными.',
    ]);
  });
  it('нет цен, нет единицы времени, нет потерь — сказано словами, а не пустотой', () => {
    const p = ownerSections({ ...DATA, lossMoney: null, hoursPerUnit: null, lost: { ...DATA.lost!, share: est(0) } })[0]!.lines;
    expect(p).toContain('В деньгах потери не оценены: цены часа ожидания и потерянного клиента не заданы.');
    expect(p).toContain('Длительности не переведены в часы: в исходных данных не сказано, в чём измеряется время.');
    expect(p).toContain('Клиенты не теряются: в расчёте все обращения дошли до конца.');
  });
  it('записанные прогнозы — в «Что проверим» со сроком сверки', () => {
    const c = ownerSections({ ...DATA, forecasts: [{ what: 'Доля клиентов на «Приёмка», ждавших дольше 30 мин', expect: '≈ 12% (от 9% до 15%)', until: '03.12.2026' }] })[3]!.lines;
    expect(c).toContain('Доля клиентов на «Приёмка», ждавших дольше 30 мин: ожидаем ≈ 12% (от 9% до 15%); сверка после 03.12.2026.');
  });
});

describe('U2-П6: страница', () => {
  it('имена → роли, строка с утечкой снята и названа; Markdown и HTML — без имён и кухни', () => {
    const d: OwnerData = { ...DATA, waits: [...DATA.waits, { where: 'FIX.serviceMean', wait: est(1), cause: null }] };
    const ctx = leakContext([NET]);
    const page = ownerPage(d, NET, ctx);
    expect(page.title).toBe('Автосервис «сотрудник «Приёмка и выдача»»');
    expect(page.dropped).toHaveLength(1);
    expect(page.dropped[0]!.leaks.map((l) => l.what)).toContain('путь числа');
    // what was removed is not removed silently: a note in the section, the section is not empty
    const pain = page.sections.find((x) => x.title === 'Что болит')!.lines;
    expect(pain[pain.length - 1]).toBe(HIDDEN_LINE);
    expect(page.sections.filter((x) => x.title !== 'Что болит').every((x) => !x.lines.includes(HIDDEN_LINE))).toBe(true);
    const all = ownerPage({ ...DATA, robustness: null }, NET, { ...ctx, ids: [...ctx.ids, 'Устойчивость'] }).sections.find((x) => x.title === 'На чём держится')!.lines;
    expect(all).toEqual([HIDDEN_LINE]);
    for (const out of [page.markdown, htmlVisibleText(page.html)]) {
      expect(ownerLeaks(out.replace(/[\\_#]/g, ' '), ctx)).toEqual([]);
      expect(out).not.toContain('serviceMean');
      expect(out).not.toContain('Анна');
    }
  });
  it('заголовок с утечкой заменён нейтральным', () => {
    const page = ownerPage({ ...DATA, title: 'Модель net.json' }, NET, leakContext([NET]));
    expect(page.title).toBe('Процесс: что болит и что предлагаем');
    expect(page.dropped[0]!.section).toBe('заголовок');
  });
  it('HTML: одна страница A4, без скриптов и внешних ссылок, экранирование; без невидимых символов', () => {
    const page = ownerPage({ ...DATA, title: '<b>Цех</b> & "Ко"' }, NET, leakContext([NET]));
    expect(page.html).toContain('@page { size: A4');
    expect(page.html).not.toMatch(/<script|https?:\/\/|<link/i);
    expect(page.html).toContain('&lt;b&gt;Цех&lt;/b&gt; &amp; &quot;Ко&quot;');
    const invisible = [0x2028, 0x2029, 0x200b, 0xfeff, 0x202f].map((c) => String.fromCharCode(c));
    for (const ch of invisible) expect(page.html.includes(ch)).toBe(false);
    expect(page.markdown.split('\n').filter((l) => l.startsWith('## '))).toEqual(['## Что болит', '## Что предлагаем', '## На чём держится', '## Что проверим']);
  });
});

describe('U2-П6: слова и числа', () => {
  it('оценка с пределами: t-интервал; один повтор — «точность не оценена»; пусто — null', () => {
    const e = estOf([1, 2, 3])!;
    expect(e.mean).toBe(2);
    expect(e.lo).toBeLessThan(2); expect(e.hi).toBeGreaterThan(2);
    expect(estText(estOf([5])!, num)).toBe('≈ 5 (точность не оценена)');
    expect(estOf([NaN])).toBeNull();
    expect(estText({ mean: 5, lo: 5.001, hi: 4.999 }, num)).toBe('≈ 5 (разброс меньше точности округления)');
    // all replications are equal — "exactly", not "≈" without limits
    expect(estText(estOf([0, 0, 0])!, num)).toBe('точно 0');
  });
  it('длительность: минуты, часы, дни', () => {
    expect(durationH(0.25)).toBe('15 мин');
    expect(durationH(3.25)).toBe('3,3 ч');
    expect(durationH(72)).toBe('3 дн');
  });
  it('числа модели словами собственника; без подписи шага — номер, а не id', () => {
    const a = roleAliases(NET);
    expect(pathOwner(NET, 'FIX.serviceMean', a, 1, 168).what).toBe('сколько длится работа на «Ремонт»');
    expect(pathOwner(NET, 'WASH.servers', a, 1, 168).what).toBe('сколько людей или мест на участке №3');
    expect(pathOwner(NET, 'RECV.to.FIX', a, 1, 168).what).toBe('какая доля с «Приёмка» идёт на «Ремонт»');
    expect(pathOwner(NET, 'person.m1.presence', a, 1, 168).what).toBe('как часто сотрудник 1 («Цех») выходит на смену');
    expect(pathOwner(NET, 'source.lambda', a, 1, 168).f!(0.5)).toBe('84 в неделю');
    expect(placeName(NET, 'RECV~согласование~0', a)).toBe('согласовании после «Приёмка» (согласует Сотрудник 1)');
    expect(placeName(NET, 'SOMETHING', a)).toBeNull();
  });
  it('метрика сравнения словами; прибыль — в неделю', () => {
    expect(sp(metricOwner('profit', DATA, 2).f(2000))).toBe('1 000 RUB в неделю');
    expect(metricOwner('throughput', DATA, 2).f(0.5)).toBe('84 в неделю');
    expect(metricOwner('lossShare', DATA, 2).diffF(-0.03)).toBe('−3 п. п.');
  });
});
