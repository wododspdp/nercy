/**
 * ЗАМКИ ПО ФИНАЛЬНОМУ АУДИТУ СТЫКОВ (24.09): восемь веток слиты в одну, и
 * каждая была зелёной сама по себе. Дефекты ниже живут на СТЫКАХ: режим
 * получателя одной ветки и тексты другой, печать одной и кнопка другой, «до
 * $X» приговора и годовая сумма рамки роста.
 *
 * Все замки — по экрану или по сетке пресетов (625 раскладов × 3 валюты), не
 * по форме кода. Боевые конфиги контакта и статей пусты, поэтому здесь они
 * подменены: иначе сообщение команде и блок статьи не рисовались бы вовсе, и
 * замок на них был бы слеп.
 *
 * Файл `.test.ts`, а не `.tsx`: корневой vitest собирает только `.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../config/copy.js', async (orig) => {
  const real = await orig<typeof import('../config/copy.js')>();
  return { ...real, COPY: { ...real.COPY, cta: { ...real.COPY.cta, telegram: 'ops_team' } } };
});
vi.mock('../config/articles.js', async (orig) => {
  const real = await orig<typeof import('../config/articles.js')>();
  const { SYMPTOMS } = await import('../config/symptoms.js');
  const all = Object.fromEntries(SYMPTOMS.map((s) => [s.id, { title: `Разбор: ${s.title}`, url: `https://example.com/a/${s.id}` }]));
  return { ...real, ARTICLES: all };
});

const { COPY, plural } = await import('../config/copy.js');
const { SCALE_QUESTIONS } = await import('../config/scale.js');
const { SYMPTOMS } = await import('../config/symptoms.js');
const { SYMPTOM_TO_NODE } = await import('../config/symptom-to-node.js');
const { buildContactMessage } = await import('../logic/contact.js');
const { estimate } = await import('../logic/estimate.js');
const { formatHoursRange, formatMoney, formatMoneyRange, roundRange, scaleRange } = await import('../logic/format.js');
const { refineChoices } = await import('../logic/result-link.js');
const { answersText, buildScale, showsGap } = await import('../logic/scale-answers.js');
const { moneyRangeText, verdictMoney, yearRange } = await import('../logic/verdict-money.js');
const { Breakdown } = await import('./Breakdown.js');
const { ReceivedNote } = await import('./ReceivedNote.js');
const { ResultScreen } = await import('./ResultScreen.js');

type PresetChoice = import('../logic/scale-answers.js').PresetChoice;
type ScaleAnswers = import('../logic/estimate.js').ScaleAnswers;
type Refinements = import('../logic/estimate.js').Refinements;

const here = dirname(fileURLToPath(import.meta.url));
const THREE = ['chat-leads', 'owner-decides-all', 'manual-report'];
const ALL = SYMPTOMS.map((s) => s.id);
const SINGLES = SYMPTOM_TO_NODE.map((m) => [m.symptomId]);
const CODES = ['USD', 'GEL', 'RUB'] as const;

function grid(): PresetChoice[] {
  const ids = (q: string): string[] => SCALE_QUESTIONS.find((x) => x.id === q)!.presets.map((p) => p.id);
  const out: PresetChoice[] = [];
  for (const employees of ids('employees'))
    for (const leads of ids('leads'))
      for (const check of ids('check'))
        for (const margin of ids('margin')) out.push({ employees, leads, check, margin });
  return out;
}
const GRID = grid();

function screen(
  scale: ScaleAnswers,
  symptomIds: readonly string[],
  received: PresetChoice | null,
  refinements: Refinements = {},
): string {
  return renderToStaticMarkup(
    createElement(ResultScreen, {
      symptomIds,
      scale,
      onRestart: () => {},
      onBackToScale: () => {},
      refinements,
      onRefinements: () => {},
      received,
      onStartOwn: () => {},
    }),
  );
}

const text = (html: string): string =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ');

/** Вырезать элементы, у которых в `class` есть слово `cls`, со всем содержимым (с учётом вложенности). */
function cut(html: string, cls: string): string {
  let out = html;
  for (;;) {
    const m = new RegExp(`<(\\w+)\\b[^>]*class="[^"]*(?<![\\w-])${cls}(?![\\w-])[^"]*"[^>]*>`).exec(out);
    if (m === null) return out;
    const tag = m[1]!;
    const re = new RegExp(`<${tag}\\b[^>]*>|</${tag}>`, 'g');
    re.lastIndex = m.index + m[0].length;
    let depth = 1;
    let stop = out.length;
    for (let t = re.exec(out); t !== null; t = re.exec(out)) {
      depth += t[0].startsWith('</') ? -1 : 1;
      if (depth === 0) {
        stop = t.index + t[0].length;
        break;
      }
    }
    out = out.slice(0, m.index) + out.slice(stop);
  }
}

/** Все элементы с классом `cls` — их внутренности (первый уровень совпадения). */
function inners(html: string, cls: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<(\\w+)\\b[^>]*class="[^"]*(?<![\\w-])${cls}(?![\\w-])[^"]*"[^>]*>`, 'g');
  for (let m = re.exec(html); m !== null; m = re.exec(html)) {
    const tag = m[1]!;
    const inner = new RegExp(`<${tag}\\b[^>]*>|</${tag}>`, 'g');
    inner.lastIndex = m.index + m[0].length;
    let depth = 1;
    for (let t = inner.exec(html); t !== null; t = inner.exec(html)) {
      depth += t[0].startsWith('</') ? -1 : 1;
      if (depth === 0) {
        out.push(html.slice(m.index + m[0].length, t.index));
        break;
      }
    }
  }
  return out;
}

/** Правила внутри `@media print`, без комментариев. */
function printHidden(): string[] {
  const css = readFileSync(join(here, '..', 'print.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const start = css.indexOf('@media print');
  const open = css.indexOf('{', start);
  let depth = 0;
  let end = open;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) {
      end = i;
      break;
    }
  }
  const classes: string[] = [];
  for (const m of css.slice(open + 1, end).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/display\s*:\s*none/.test(m[2]!)) continue;
    for (const sel of m[1]!.split(',')) {
      const one = /^\.opsdx \.([\w-]+)$/.exec(sel.trim().replace(/\s+/g, ' '));
      if (one) classes.push(one[1]!);
    }
  }
  return classes;
}

/** Что останется на бумаге: вырезано всё, что `@media print` прячет по классу. */
function paper(html: string): string {
  return printHidden().reduce((h, cls) => cut(h, cls), html);
}

/** Полные уточнения: по одному СВОЕМУ коэффициенту на каждую строку. */
function refineAll(ids: readonly string[]): Refinements {
  return Object.fromEntries(ids.map((id) => [id, refineChoices(id)[1]!]).filter(([, r]) => r !== undefined));
}

// ────────────────────────────────────────────────────────────────────────────

/**
 * 🔴 РЕЖИМ ПОЛУЧАТЕЛЯ ДОХОДИТ ДО СОСЕДЕЙ ПРИГОВОРА. Аудит: под «По этим
 * ответам…» стояли «по вашим ответам» (блок расхождения), «вы сейчас платите»
 * (рамка роста), «ваш расчёт» (строка точности при `ref=` в ссылке), «вашей
 * компании» (срез), «в вашем расчёте» (статья), «предел вашей прибыли»
 * (множитель разбора). Получатель снова читал чужие цифры как свои.
 *
 * Проверяется ЭКРАН ЦЕЛИКОМ, кроме мест, где «вы» — это сам читатель, а не
 * отправитель: плашка («вам переслали»), блок разговора («на ваших цифрах» —
 * приглашение ему самому), хвост с PDF («файл собирает ваш браузер»), карта
 * (шаблон процесса «Ваш бизнес») и список первых шагов (общий совет «выпишите…
 * ваша утечка»). Всё остальное — утверждения о ЧУЖОМ расчёте.
 */
describe('режим получателя: ни одного «ваш» о чужом расчёте', () => {
  const ВТОРОЕ_ЛИЦО = /(?<![а-яё])(ваш[а-яё]*|вы|вам|вас)(?![а-яё])/i;
  const claims = (html: string): string =>
    text(['received', 'close', 'tail', 'map-col', 'steps'].reduce((h, cls) => cut(h, cls), html));

  it('по сетке — с разрывом и без, со своими коэффициентами отправителя и без', () => {
    const видели = { gap: 0, hire: 0, partial: 0, full: 0, capped: 0, article: 0, factor: 0 };
    for (const code of CODES) {
      for (const c of GRID) {
        const scale = buildScale(c, code);
        for (const [ids, refinements] of [
          [THREE, {}],
          [ALL, {}],
          [THREE, { [THREE[0]!]: refineChoices(THREE[0]!)[1]! }],
          [THREE, refineAll(THREE)],
        ] as const) {
          // полная сетка — в долларах; в двух других валютах — каждый пятый расклад
          if (code !== 'USD' && GRID.indexOf(c) % 5 !== 0) continue;
          const html = screen(scale, ids, c, refinements);
          const t = claims(html);
          const hit = ВТОРОЕ_ЛИЦО.exec(t);
          expect(hit, `${code} ${JSON.stringify(c)} ${ids.length} уточнено ${Object.keys(refinements).length}: «…${hit ? t.slice(Math.max(0, hit.index - 60), hit.index + 30) : ''}…»`).toBeNull();
          const est = estimate(ids, scale, refinements);
          if (showsGap(scale)) видели.gap++;
          if (!est.belowStep && est.money.high > 0 && est.hours.high >= 40) видели.hire++;
          if (est.precision.refined > 0 && est.precision.refined < est.precision.total) видели.partial++;
          if (est.precision.refined > 0 && est.precision.refined === est.precision.total) видели.full++;
          if (est.capped.time || est.capped.money) видели.capped++;
          if (html.includes('class="block article"')) видели.article++;
          if (est.lines.some((l) => l.factors.some((f) => /ваш/.test(f.label)))) видели.factor++;
        }
      }
    }
    // каждая фраза, которую чинили, на сетке ВСТРЕЧАЕТСЯ — иначе замок слеп
    for (const [k, n] of Object.entries(видели)) expect(n, `на сетке ни разу не было «${k}» — замок слеп`).toBeGreaterThan(0);
  });

  it('позитивный контроль: тот же вырез у того, кто прошёл сам, находит «ваш» — регулярка не слепа', () => {
    const c = GRID.find((x) => showsGap(buildScale(x, 'USD')))!;
    const t = claims(screen(buildScale(c, 'USD'), THREE, null, refineAll(THREE)));
    expect(t).toMatch(ВТОРОЕ_ЛИЦО);
    expect(t).toContain('по вашим ответам');
  });

  it('заголовок рамки роста у получателя — не «когда вырастете»', () => {
    const c: PresetChoice = { employees: 'mid', leads: 'many', check: 'l', margin: 'high' };
    const own = screen(buildScale(c, 'USD'), THREE, null);
    const got = screen(buildScale(c, 'USD'), THREE, c);
    expect(own).toContain(COPY.result.growthTitle);
    expect(got).toContain(COPY.received.growthTitle);
    expect(got).not.toContain(COPY.result.growthTitle);
  });

  it('сообщение команде у получателя — «посмотрел расчёт», и это то, что уходит с кнопки экрана', () => {
    const c: PresetChoice = { employees: 'mid', leads: 'many', check: 'l', margin: 'high' };
    const scale = buildScale(c, 'USD');
    const msgOf = (html: string): string => {
      const href = /<a class="cta" href="([^"]+)"/.exec(html)![1]!.replace(/&amp;/g, '&');
      return decodeURIComponent(href.split('?text=')[1]!);
    };
    const got = msgOf(screen(scale, THREE, c));
    expect(got.startsWith('Посмотрел расчёт диагноста. ')).toBe(true);
    expect(got).not.toContain('Прошёл');
    expect(got).toBe(buildContactMessage(estimate(THREE, scale), scale, true));
    const own = msgOf(screen(scale, THREE, null));
    expect(own.startsWith('Прошёл диагност. ')).toBe(true);
  });
});

/**
 * ПЛАШКА ПОЛУЧАТЕЛЯ — СВОЙ ВИД. Аудит: на классе `.gap` она выглядела блоком
 * расхождения, «Пройти самому» унаследовал `.restart` и стоял по центру.
 */
describe('плашка получателя', () => {
  const scale = buildScale({ employees: 'xl', leads: 'few', check: 'xs', margin: 'thin' }, 'USD');
  const html = renderToStaticMarkup(ReceivedNote({ scale, onStartOwn: () => {} }));
  const app = readFileSync(join(here, '..', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');

  it('свой класс — не блок расхождения, кнопка — ссылкой в строке текста', () => {
    const section = /^<section class="([^"]*)"/.exec(html);
    expect(section, 'плашка не секция').not.toBeNull();
    expect(section![1]!.split(/\s+/)).toEqual(['received']);
    // тот самый абзац, где стоят ответы отправителя, — кнопка обязана быть В НЁМ
    const p = /<p>([\s\S]*?)<\/p>/.exec(html);
    expect(p, 'текста плашки нет').not.toBeNull();
    expect(text(p![1]!)).toContain(COPY.received.note(answersText(scale)));
    const button = /<button[^>]*class="([^"]*)"[^>]*>([^<]*)<\/button>/.exec(p![1]!);
    expect(button, 'кнопка «Пройти самому» стоит не в строке текста').not.toBeNull();
    expect(button![2]).toBe(COPY.received.button);
    expect(button![1]!.split(/\s+/)).not.toContain('restart');
  });

  it('вид: линия слева без подложки, кнопка — строчная ссылка', () => {
    const rule = /\.opsdx \.received \{([^}]*)\}/.exec(app);
    expect(rule, 'у плашки нет своего правила').not.toBeNull();
    expect(rule![1]).toMatch(/border-left\s*:\s*[12]px solid var\(--(accent|ink)\)/);
    expect(rule![1], 'подложка делает плашку блоком расхождения').not.toMatch(/background/);
    const go = /\.opsdx \.received \.received-go \{([^}]*)\}/.exec(app);
    expect(go, 'у кнопки нет своего правила').not.toBeNull();
    expect(go![1]).toMatch(/display\s*:\s*inline\s*;/);
    expect(go![1]).toMatch(/text-decoration\s*:\s*underline/);
  });

  it('на бумаге — только факт: без хвоста-приглашения и без кнопки', () => {
    const onScreen = text(html);
    expect(onScreen).toContain(COPY.received.tail);
    expect(onScreen).toContain(COPY.received.button);
    const onPaper = text(paper(html));
    expect(onPaper).toContain(COPY.received.note(answersText(scale)));
    expect(onPaper).not.toContain(COPY.received.tail);
    expect(onPaper).not.toContain(COPY.received.button);
  });
});

/**
 * 🔴 «ПОПРАВИТЬ ОТВЕТЫ» ПЕЧАТАЛОСЬ (аудит: 42% раскладов). Кнопка блока
 * расхождения носила свой класс, которого не было в списке `@media print`.
 */
describe('печать: кнопка блока расхождения', () => {
  it('на листе нет «Поправить ответы», хотя на экране она есть; вопрос остаётся', () => {
    let проверено = 0;
    for (const c of GRID) {
      const scale = buildScale(c, 'USD');
      if (!showsGap(scale)) continue;
      проверено++;
      const html = screen(scale, THREE, null);
      expect(html).toContain(COPY.result.gapBack);
      const p = text(paper(html));
      expect(p, JSON.stringify(c)).not.toContain(COPY.result.gapBack);
      expect(p).toContain(COPY.result.gapTitle);
    }
    expect(проверено).toBeGreaterThan(100);
  });
});

/**
 * ОДНО ОПИСАНИЕ ОТВЕТОВ НА ЛИСТЕ. Аудит: шапка «60 человек · 12 заявок · чек
 * ≈$60 · маржа 10%» (значения) и плашка «штат больше 40, заявок до 20, чек
 * ≈$60» (подписи, без маржи) — два разных описания одних ответов на одной
 * бумаге.
 */
describe('шапка и плашка описывают ответы одной строкой', () => {
  it('по сетке в трёх валютах: одна и та же строка, с маржой, подписями пресетов', () => {
    for (const code of CODES)
      for (const c of GRID) {
        if (code !== 'USD' && GRID.indexOf(c) % 7 !== 0) continue;
        const scale = buildScale(c, code);
        const html = screen(scale, ['chat-leads'], c);
        const head = text(inners(html, 'print-head')[0] ?? '').trim();
        const note = text(inners(html, 'received')[0] ?? '');
        const answers = / · (штат .+)$/.exec(head)?.[1];
        expect(answers, `${code} ${JSON.stringify(c)}: в шапке нет ответов`).toBeDefined();
        expect(note, `${code} ${JSON.stringify(c)}: плашка описывает ответы иначе, чем шапка`).toContain(`переслали: ${answers}.`);
        // подписи, как на кнопках, — и маржа названа
        const label = (q: string): string => SCALE_QUESTIONS.find((x) => x.id === q)!.presets.find((p) => p.id === c[q as keyof PresetChoice])!.label;
        expect(answers).toBe(
          `штат ${label('employees')}, заявок ${label('leads')} в месяц, чек ≈${formatMoney(scale.check, scale.currency)}, маржа ${label('margin')}`,
        );
      }
  });
});

/**
 * СТРОКИ РАЗБОРА БЕЗ «$0–…». Аудит: «$0–1» и «$0–0» в 160 раскладах из 1875
 * при приговоре «$200–700». Сумма строки собрана ЗДЕСЬ, независимо от кода.
 */
describe('суммы строк разбора', () => {
  function expected(range: { low: number; high: number }, currency: ScaleAnswers['currency']): string {
    if (range.high < 1) return `меньше ${currency.symbol}1`;
    const low = Math.floor(range.low);
    const high = Math.max(Math.ceil(range.high), low + 1);
    return low <= 0 ? `до ${formatMoney(high, currency)}` : formatMoneyRange({ low, high }, currency);
  }

  it('по сетке × 3 валюты × наборы: ни одного нуля на границе, «до X» и «меньше 1» там, где им место', () => {
    const видели = { upTo: 0, belowOne: 0 };
    for (const code of CODES)
      for (const c of GRID)
        for (const ids of [THREE, ALL, ...(GRID.indexOf(c) % 25 === 0 ? SINGLES : [])]) {
          const scale = buildScale(c, code);
          const est = estimate(ids, scale);
          const html = renderToStaticMarkup(
            createElement(Breakdown, {
              lines: est.lines,
              currency: est.currency,
              openId: null,
              onToggle: () => {},
              refinements: {},
              onRefine: () => {},
            }),
          );
          const sums = inners(html, 'lrow-sum').map((s) => text(s).trim());
          expect(sums).toHaveLength(est.lines.length);
          est.lines.forEach((line, i) => {
            const shown = sums[i]!;
            const where = `${code} ${JSON.stringify(c)} «${line.title}»`;
            expect(shown, where).toBe(expected(line.amount, est.currency));
            expect(shown, where).not.toMatch(/(^|[^\d,])0–|–0$/);
            if (shown.startsWith('до ')) видели.upTo++;
            if (shown.startsWith('меньше ')) видели.belowOne++;
          });
        }
    expect(видели.upTo, 'ни одной строки «до X» — замок слеп').toBeGreaterThan(0);
    expect(видели.belowOne, 'ни одной строки мельче единицы — замок слеп').toBeGreaterThan(0);
  });
});

/**
 * ГОД И МЕСЯЦ ГОВОРЯТ ОДНО. Аудит: «до ₽15k» в месяц над «₽50–150k» за год
 * (905 из 21 860). Решение и обоснование — у `yearRange`: год наследует «до»,
 * месяц низ не поднимает (округление только расширяет вилку).
 */
describe('рамка роста согласована с приговором', () => {
  it('«до» в приговоре ⇔ «до» в годовой сумме — по сетке × 3 валюты × наборы', () => {
    let спорных = 0;
    let сверено = 0;
    for (const code of CODES)
      for (const c of GRID)
        for (const ids of [THREE, ...SINGLES]) {
          const scale = buildScale(c, code);
          const est = estimate(ids, scale);
          if (est.belowStep || est.money.high <= 0) continue;
          const month = verdictMoney(est);
          const year = moneyRangeText(yearRange(est), est.currency);
          expect(year.startsWith('до '), `${code} ${JSON.stringify(c)} ${ids.join(',')}: ${month} / год ${year}`).toBe(month.startsWith('до '));
          // верх года — это верх месяца × 12, округлённый вверх: «до» не ужимает сумму
          expect(yearRange(est).high).toBeGreaterThanOrEqual(est.money.high * 12);
          // спорный случай прежней формулы: месяц «до», а год с ненулевым низом
          const прежний = roundRange(scaleRange(est.money, 12), est.currency.step * 10);
          if (month.startsWith('до ') && прежний.low > 0) {
            спорных++;
            if (сверено < 25) {
              сверено++;
              const html = screen(scale, ids, null);
              expect(text(inners(html, 'growth')[0] ?? ''), `${code} ${JSON.stringify(c)}: экран`).toContain(COPY.result.growthYear(year));
            }
          }
        }
    expect(спорных, 'на сетке нет спорных раскладов — замок слеп').toBeGreaterThan(0);
  });
});

/**
 * УДВОЕНИЕ, КОТОРОЕ НИЧЕГО НЕ МЕНЯЕТ. Аудит: «если поток удвоится, потери
 * станут $X» при приговоре $X (20 раскладов из 1875) — строка опровергала
 * собственный тезис. Удвоение посчитано ЗДЕСЬ тем же расчётом.
 */
describe('строка удвоения', () => {
  it('стоит ⇔ удвоенный поток меняет число', () => {
    const видели = { same: 0, diff: 0 };
    for (const code of CODES)
      for (const c of GRID)
        for (const ids of [THREE, ALL]) {
          const scale = buildScale(c, code);
          const est = estimate(ids, scale);
          if (est.belowStep || est.money.high <= 0) continue;
          const doubled = moneyRangeText(estimate(ids, { ...scale, leads: scale.leads * 2 }).moneyRounded, est.currency);
          const same = doubled === verdictMoney(est);
          if (same) видели.same++;
          else видели.diff++;
          // рендер — на всех одинаковых и на каждом десятом разном
          if (!same && (видели.diff % 10 !== 1)) continue;
          const growth = text(inners(screen(scale, ids, null), 'growth')[0] ?? '');
          expect(growth.includes('Если поток заявок удвоится'), `${code} ${JSON.stringify(c)} ${ids.length}: ${doubled}`).toBe(!same);
          if (!same) expect(growth).toContain(COPY.result.growthDouble(doubled));
        }
    expect(видели.same, 'на сетке нет раскладов без изменения — замок слеп').toBeGreaterThan(0);
    expect(видели.diff).toBeGreaterThan(0);
  });
});

/** СКЛОНЕНИЯ, которые аудит нашёл на экране и в сообщении команде. */
describe('склонения', () => {
  it('строка точности: «Все 2 строки», «Все 5 строк», «из 2 строк», одна строка — без «все»', () => {
    for (const f of [COPY.result.precision, COPY.received.precision]) {
      expect(f(2, 2, '×2')).toMatch(/^Все 2 строки посчитаны /);
      expect(f(3, 3, '×2')).toMatch(/^Все 3 строки посчитаны /);
      expect(f(5, 5, '×2')).toMatch(/^Все 5 строк посчитаны /);
      expect(f(11, 11, '×2')).toMatch(/^Все 11 строк посчитаны /);
      expect(f(1, 1, '×2')).toMatch(/^Единственная строка посчитана /);
      expect(f(1, 2, '×2')).toContain(' в 1 из 2 строк,');
      expect(f(1, 5, '×2')).toContain(' в 1 из 5 строк,');
    }
  });

  it('сообщение команде: часы согласованы по верху, а нет часов в приговоре — нет и в сообщении', () => {
    const видели = { none: 0, few: 0, many: 0 };
    for (const code of CODES)
      for (const c of GRID)
        for (const ids of [THREE, ...(GRID.indexOf(c) % 5 === 0 ? SINGLES : [])]) {
          const scale = buildScale(c, code);
          const est = estimate(ids, scale);
          const msg = buildContactMessage(est, scale);
          const where = `${code} ${JSON.stringify(c)} ${ids.join(',')}`;
          if (est.hours.high < 1) {
            видели.none++;
            expect(msg, where).not.toMatch(/час/);
            continue;
          }
          const range = formatHoursRange(est.hours);
          const high = Number(range.split('–')[1]);
          const word = plural(high, 'час', 'часа', 'часов');
          if (word === 'часа') видели.few++;
          else видели.many++;
          expect(msg, where).toContain(` и ${range} ${word} ручной работы.`);
        }
    for (const [k, n] of Object.entries(видели)) expect(n, `«${k}» ни разу — замок слеп`).toBeGreaterThan(0);
  });
});
