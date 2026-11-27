/**
 * ЗАМОК НА КОНФИГИ. Всё редактируемое лежит отдельными файлами — значит правка
 * одного файла способна тихо рассогласовать другой: симптом без узла, узел без
 * связи, зона без первого шага. Ни одно из этих расхождений не роняет сборку и
 * не видно на экране: симптом просто перестаёт считаться.
 */
import { describe, expect, it } from 'vitest';
import { COPY, plural } from './copy.js';
import { CURRENCIES, DEFAULT_CURRENCY, LEAK_SHARE, MANUAL_HOURS_PER_WEEK, RISK_EVENT_SHARE, RISK_PROBABILITY } from './estimates.js';
import { SCALE_DEFAULTS, SCALE_QUESTIONS } from './scale.js';
import { FIRST_STEPS, MAX_STEPS } from './steps.js';
import { SYMPTOM_TO_NODE } from './symptom-to-node.js';
import { SYMPTOMS } from './symptoms.js';
import { nodeById, TREE_CORE, TREE_NODES, TREE_ZONES } from './template-tree.js';
import { ZONE_ICONS, zoneIcon } from './zone-icons.js';

describe('симптомы', () => {
  it('их 12–15: меньше не диагноз, больше не проходится за три минуты', () => {
    expect(SYMPTOMS.length).toBeGreaterThanOrEqual(12);
    expect(SYMPTOMS.length).toBeLessThanOrEqual(15);
  });

  it('идентификаторы уникальны', () => {
    expect(new Set(SYMPTOMS.map((s) => s.id)).size).toBe(SYMPTOMS.length);
  });

  it('у каждого есть маппинг на существующий узел', () => {
    for (const s of SYMPTOMS) {
      const m = SYMPTOM_TO_NODE.find((x) => x.symptomId === s.id);
      expect(m, `симптом «${s.id}» не замаплен — он не будет считаться вовсе`).toBeDefined();
      expect(nodeById(m!.nodeId), `узел «${m!.nodeId}» не существует`).toBeDefined();
    }
  });

  it('маппинг не ссылается на несуществующие симптомы', () => {
    for (const m of SYMPTOM_TO_NODE) {
      expect(SYMPTOMS.find((s) => s.id === m.symptomId), `маппинг ссылается на «${m.symptomId}»`).toBeDefined();
    }
  });

  /**
   * 🔴 ЗАМОК ПЕРЕПИСАН. Раньше он ТРЕБОВАЛ зачина «Вы отметили…» в каждом
   * диагнозе — и получилось четырнадцать одинаковых начал подряд, которые
   * читаются как автоответчик. Требование развернулось: теперь запрещено
   * механическое повторение, а разбор обязан говорить о следствии.
   */
  it('диагнозы не начинаются одинаково — иначе это автоответчик, а не разбор', () => {
    const зачины = SYMPTOMS.map((s) => s.meaning.split(' ').slice(0, 2).join(' ').toLowerCase());
    const счёт = new Map<string, number>();
    for (const z of зачины) счёт.set(z, (счёт.get(z) ?? 0) + 1);
    for (const [зачин, n] of счёт) {
      expect(n, `«${зачин}» повторяется ${n} раз — текст выглядит сгенерированным`).toBeLessThanOrEqual(2);
    }
  });

  it('каждый диагноз содержателен и говорит о следствии', () => {
    for (const s of SYMPTOMS) {
      expect(s.meaning.length, `«${s.id}»: диагноз слишком короткий`).toBeGreaterThan(60);
      expect(s.meaning, `«${s.id}»: остался шаблонный зачин`).not.toMatch(/^Вы отметили/);
    }
  });

  /**
   * «Откуда число» обязано объяснять ПРОИСХОЖДЕНИЕ коэффициента, а не
   * пересказывать множители, которые и так видны строкой выше. Признак
   * пересказа — знак умножения внутри объяснения.
   */
  it('«откуда число» объясняет коэффициент, а не повторяет формулу', () => {
    for (const s of SYMPTOMS) {
      expect(s.evidence.length, `«${s.id}»: объяснение слишком короткое`).toBeGreaterThan(60);
      expect(s.evidence, `«${s.id}»: это пересказ формулы, а не основание`).not.toContain('×');
      expect(s.evidence, `«${s.id}»: это пересказ формулы, а не основание`).not.toMatch(/4[.,]33/);
    }
  });

  it('три формулировки владельца не помечены черновиком', () => {
    for (const id of ['chat-leads', 'manual-report', 'bus-factor']) {
      expect(SYMPTOMS.find((s) => s.id === id)?.draft).toBeUndefined();
    }
  });

  it('симптомы разложены минимум по четырём зонам — иначе карта не карта', () => {
    const zones = new Set(SYMPTOM_TO_NODE.map((m) => nodeById(m.nodeId)!.zone));
    expect(zones.size).toBeGreaterThanOrEqual(4);
  });

  it('используются все три канала потерь', () => {
    expect(new Set(SYMPTOM_TO_NODE.map((m) => m.channel))).toEqual(new Set(['leak', 'time', 'risk']));
  });
});

describe('дерево', () => {
  it('зоны уникальны и занимают шесть разных мест на круге', () => {
    expect(new Set(TREE_ZONES.map((z) => z.id)).size).toBe(TREE_ZONES.length);
    expect(new Set(TREE_ZONES.map((z) => z.slot)).size).toBe(TREE_ZONES.length);
  });

  it('узлы уникальны и принадлежат существующим зонам', () => {
    expect(new Set(TREE_NODES.map((n) => n.id)).size).toBe(TREE_NODES.length);
    for (const n of TREE_NODES) {
      expect(TREE_ZONES.find((z) => z.id === n.zone), `зона «${n.zone}» не объявлена`).toBeDefined();
    }
  });

  it('связи ведут на существующие узлы и не замыкаются на себя', () => {
    for (const n of TREE_NODES) {
      expect(n.pulls.length).toBeGreaterThan(0);
      for (const p of n.pulls) {
        expect(nodeById(p), `узел «${n.id}» тянет несуществующий «${p}»`).toBeDefined();
        expect(p).not.toBe(n.id);
      }
      expect(new Set(n.pulls).size).toBe(n.pulls.length);
    }
  });

  it('у каждого узла есть роль и описание здорового состояния', () => {
    for (const n of TREE_NODES) {
      expect(n.role.length).toBeGreaterThan(10);
      expect(n.healthy.length).toBeGreaterThan(10);
    }
  });

  it('у каждой зоны есть первый шаг, и шаги не дублируются', () => {
    for (const z of TREE_ZONES) {
      expect(FIRST_STEPS.find((s) => s.zone === z.id), `зоне «${z.id}» нечего предложить`).toBeDefined();
    }
    expect(new Set(FIRST_STEPS.map((s) => s.zone)).size).toBe(FIRST_STEPS.length);
    expect(MAX_STEPS).toBeLessThanOrEqual(3);
  });
});

describe('коэффициенты', () => {
  it('каждая ступень задана вилкой, а не числом', () => {
    for (const table of [LEAK_SHARE, MANUAL_HOURS_PER_WEEK, RISK_PROBABILITY, RISK_EVENT_SHARE]) {
      for (const key of [1, 2, 3] as const) {
        expect(table[key].low, `ступень ${key}`).toBeLessThan(table[key].high);
        expect(table[key].low).toBeGreaterThan(0);
      }
    }
  });

  it('ступени монотонны: тяжелее симптом — дороже последствия', () => {
    for (const table of [LEAK_SHARE, MANUAL_HOURS_PER_WEEK, RISK_PROBABILITY, RISK_EVENT_SHARE]) {
      expect(table[1].high).toBeLessThanOrEqual(table[2].high);
      expect(table[2].high).toBeLessThanOrEqual(table[3].high);
    }
  });

  it('доли остаются долями, а не процентами по недосмотру', () => {
    for (const table of [LEAK_SHARE, RISK_PROBABILITY, RISK_EVENT_SHARE]) {
      for (const key of [1, 2, 3] as const) expect(table[key].high).toBeLessThanOrEqual(1);
    }
  });

  it('валюта по умолчанию существует, у каждой задан шаг округления', () => {
    expect(CURRENCIES.find((c) => c.code === DEFAULT_CURRENCY)).toBeDefined();
    for (const c of CURRENCIES) {
      expect(c.step).toBeGreaterThan(0);
      expect(c.perBase).toBeGreaterThan(0);
    }
  });
});

describe('масштаб', () => {
  it('четыре вопроса, у каждого уникальные пресеты по возрастанию', () => {
    expect(SCALE_QUESTIONS).toHaveLength(4);
    for (const q of SCALE_QUESTIONS) {
      expect(new Set(q.presets.map((p) => p.id)).size).toBe(q.presets.length);
      for (let i = 1; i < q.presets.length; i++) {
        expect(q.presets[i]!.value).toBeGreaterThan(q.presets[i - 1]!.value);
      }
    }
  });

  it('значения по умолчанию существуют среди пресетов', () => {
    for (const q of SCALE_QUESTIONS) {
      expect(q.presets.find((p) => p.id === SCALE_DEFAULTS[q.id]), `нет пресета по умолчанию для «${q.id}»`).toBeDefined();
    }
  });
});

describe('тексты', () => {
  /**
   * Кнопка обязана куда-то вести. Якорь `#` — это кнопка, которая ничего не
   * делает: на лид-магните такая ошибка стоит ровно всех лидов и при этом
   * выглядит как рабочая страница.
   */
  /**
   * 🔴 ЗАМОК ПЕРЕПИСАН ПО РЕВЬЮ. Прежний требовал лишь «адрес абсолютный» — и
   * `https://example.com` его проходил, хотя вёл на англоязычный SaaS про продажу
   * билетов: ни слова «процесс», ни формы. Формально кнопка работала, фактически
   * теряла всех до одного. Проверять надо не форму адреса, а то, что контакт
   * ЗАДАН осознанно, и что при незаданном кнопки нет вовсе.
   */
  /**
   * ⚠ ТЕСТ БЕЗ ЕДИНОГО АССЕРШЕНА — ЭТО НЕ ТЕСТ. Прежняя редакция при пустом
   * handle не проверяла ничего и всё равно считалась зелёной, попадая в общий
   * счёт: ревью назвало это декорацией. Теперь утверждение есть в обеих
   * ветках — либо handle осмыслен, либо канал закрыт СОЗНАТЕЛЬНО и человеку
   * есть куда идти помимо него.
   */
  it('контакт либо задан осознанно, либо канал закрыт и есть чем его заменить', () => {
    const handle = COPY.cta.telegram.trim();
    if (handle === '') {
      expect(
        COPY.cta.siteUrl.trim() !== '' || COPY.cta.noContact.trim().length > 10,
        'мессенджер не задан, и заменить его нечем — под расчётом будет пусто',
      ).toBe(true);
      return;
    }
    expect(handle, 'handle не должен содержать протокол или домен').not.toMatch(/[/:]/);
    expect(handle.replace(/^@/, '').length).toBeGreaterThan(3);
  });

  /**
   * Заглушка живёт в ветке «не задано ни одного адреса». Пока хоть один задан,
   * ветка недостижима и строка ничем не защищена: ревью стёрло её в пустую и
   * ни один тест не покраснел. Проверяется всегда, а не только в своей ветке.
   * Что она ещё и ВЫВОДИТСЯ на экран — стережёт `ui/result-cta-empty.test.ts`.
   */
  it('заглушка на случай, когда не останется ни одного адреса, не пуста', () => {
    expect(COPY.cta.noContact.trim().length, 'строка-заглушка пуста').toBeGreaterThan(10);
  });

  /**
   * 🔴 ЗАМОК НА АДРЕС СТРАНИЦЫ. Проверять форму адреса мало — ровно так прежний
   * `https://example.com` и проехал в бой, будучи чужим SaaS про билеты. Здесь
   * проверяется НАЗНАЧЕНИЕ, насколько его вообще можно проверить без сети:
   * адрес ведёт на наш домен по https и несёт якорь — то есть на конкретный
   * раздел с формой, а не в начало длинной страницы.
   *
   * ⚠ Чего этот замок НЕ доказывает: что раздел на месте и форма принимает.
   * Это проверяется загрузкой страницы перед выкладкой, а не юнит-тестом.
   */
  it('адрес страницы ведёт на наш домен и в конкретный раздел', () => {
    const site = COPY.cta.siteUrl.trim();
    if (site === '') return;
    const url = new URL(site);
    expect(url.protocol, 'только https: по http браузер ругается на смешанное содержимое').toBe('https:');
    // 🔴 СУФФИКС НЕ ГОДИТСЯ: `endsWith('example.com')` пропускает `evilexample.com` —
    // регистрируемый чужой домен. Ревью убило прежний замок ровно этим.
    const свой = url.hostname === 'example.com' || url.hostname.endsWith('.example.com');
    expect(свой, `чужой домен в кнопке: ${url.hostname}`).toBe(true);
    // 🔴 ДЛИНА ЯКОРЯ НИЧЕГО НЕ СТЕРЕЖЁТ: `#zzz` её проходил, а человек всё равно
    // приземлялся в начало длинной страницы. Раздел называется поимённо.
    // ⚠ Что раздел существует, проверяется загрузкой страницы перед выкладкой —
    // юнит-тест без сети этого доказать не может.
    expect(url.hash, 'якорь обязан называть раздел с формой').toBe('#contact');
    expect(COPY.cta.siteButton.trim().length, 'кнопка без подписи').toBeGreaterThan(3);
  });

  it('первое сообщение несёт цифры расчёта, а не «здравствуйте»', () => {
    const текст = COPY.cta.telegramText('$600–1,7k', '46–77', ['Заявки живут в личных чатах', 'Отчёт руками'], 4);
    expect(текст).toContain('$600–1,7k');
    expect(текст).toContain('46–77');
    expect(текст).toContain('Заявки живут в личных чатах');
    expect(текст).toContain('4 человека');
  });

  /**
   * 🔴 ПОД ИТОГОМ НАЗЫВАЮТСЯ ОБА ЧИСЛА. Ревью поймало на живом экране: человек
   * отметил семь галочек и прочитал «Оценка по 10 вашим ответам» — семь
   * симптомов плюс три вопроса масштаба. Сложение верное, но необъяснённое, и
   * читается как накрутка ровно там, где страница просит доверия.
   */
  it('под итогом называются и отмеченные пункты, и ответы о масштабе', () => {
    const line = COPY.result.disclaimer(7, 4);
    expect(line).toContain('7');
    expect(line).toContain('4');
    expect(line, 'слитое число снова превратит подпись в накрутку').not.toContain('11');
    expect(line).toContain('множител');
  });

  it('множественное число русское, а не «7 ответа»', () => {
    expect(plural(1, 'ответ', 'ответа', 'ответов')).toBe('ответ');
    expect(plural(3, 'ответ', 'ответа', 'ответов')).toBe('ответа');
    expect(plural(7, 'ответ', 'ответа', 'ответов')).toBe('ответов');
    expect(plural(11, 'ответ', 'ответа', 'ответов')).toBe('ответов');
    expect(plural(21, 'ответ', 'ответа', 'ответов')).toBe('ответ');
  });

  /**
   * Фраза про часы обязана оставаться разрезанной: если её снова слепят в одну
   * строку с диапазоном внутри, на телефоне вернётся перенос «25–» / «44».
   */
  it('фраза про часы состоит из двух частей — диапазон между ними неразрывен', () => {
    expect(COPY.result.hoursLead.length).toBeGreaterThan(3);
    expect(COPY.result.hoursTail('25–44').length).toBeGreaterThan(3);
    for (const part of [COPY.result.hoursLead, COPY.result.hoursTail('25–44')]) {
      expect(part, 'часть фразы не должна содержать сам диапазон').not.toMatch(/\d/);
    }
  });

  /** «12–22 рабочих часов» читалось как опечатка: слово согласуется с верхней границей */
  it('«час» согласован с верхней границей диапазона', () => {
    const ждём: Array<[string, string]> = [
      ['0–1', 'рабочий час'],
      ['8–21', 'рабочий час'],
      ['12–22', 'рабочих часа'],
      ['1–4', 'рабочих часа'],
      ['25–44', 'рабочих часа'],
      ['25–45', 'рабочих часов'],
      ['5–11', 'рабочих часов'],
      ['100–112', 'рабочих часов'],
      ['90–101', 'рабочий час'],
    ];
    for (const [range, word] of ждём) {
      expect(COPY.result.hoursTail(range), range).toBe(word);
      expect(COPY.result.healthyWorth(null, range), range).toBe(`${range} ${word} в месяц`);
    }
  });

  /**
   * ЗАМОК НА ТОН. Страница должна звучать как разбор от людей, которые этим
   * занимаются, а не как реклама курса: без обещаний результата, срочности и
   * восклицаний. Проверка грубая (список штампов), но она ловит именно тот
   * дрейф, из-за которого владелец забраковал первую редакцию текстов.
   */
  it('в текстах нет продающих штампов и обещаний результата', () => {
    const тексты = [
      COPY.app.tagline,
      COPY.symptoms.title,
      COPY.symptoms.hint,
      COPY.symptoms.hintCounted,
      COPY.scale.title,
      COPY.scale.hint,
      COPY.result.verdictLead,
      COPY.result.verdictTail,
      COPY.result.breakdownHint,
      COPY.result.mapTitle,
      COPY.result.mapHint,
      COPY.result.stepsTitle,
      COPY.result.stepsHint,
      COPY.cta.title,
      COPY.cta.text,
      COPY.cta.button,
      COPY.og.description,
    ];
    const штампы = [
      /гарантир/i,
      /всего за \d/i,
      /прямо сейчас/i,
      /успей/i,
      /бесплатн/i,
      /секрет/i,
      /взорв/i,
      /в \d+ раз/i,
      /!\s*$/,
    ];
    for (const текст of тексты) {
      for (const штамп of штампы) {
        /*
         * Единственное исключение — «бесплатно» в заголовке блока разбора
         * (UX-аудит 2026-09-24): там это условие, а не приманка, и без него
         * бесплатный разговор путался с платной картой строкой ниже. Все
         * остальные штампы к заголовку применяются, а слово — ко всем прочим.
         */
        if (текст === COPY.cta.title && штамп.source === 'бесплатн') continue;
        expect(текст, `«${текст}» звучит как реклама, а не как разбор`).not.toMatch(штамп);
      }
    }
  });

  /**
   * БЕСПЛАТНЫЙ БЛОК НЕ ПРОДАЁТ ПЛАТНОЕ. Прежний заголовок «Полная карта
   * строится под ваш бизнес» стоял над бесплатным разговором, а строкой ниже
   * шла «Полная карта процессов — $900»: человек читал бесплатный блок как
   * рекламу платного, а описание карты повторялось дважды.
   */
  it('заголовок и текст бесплатного блока — про разговор, а не про платную карту', () => {
    expect(COPY.cta.title).toMatch(/бесплатно/i);
    expect(COPY.cta.title, 'заголовок бесплатного блока снова называет карту').not.toMatch(/карт/i);
    expect(COPY.cta.text, 'текст бесплатного блока описывает платную карту').not.toMatch(/карт[аыу]? (строится|процессов)/i);
    expect(COPY.offer.line('$900')).toMatch(/карт/i);
    expect(COPY.offer.line('$900')).toContain('$900');
    // «30 минут» в заголовке и «тридцать минут» в тексте — повтор; длительность одна
    expect(COPY.cta.text).not.toMatch(/тридцать минут|30 минут/i);
  });

  /**
   * ЗАМОК НА ЯЗЫК. Владелец автосервиса не обязан знать теорию графов и
   * маркетинговый словарь; непонятное слово он читает как понты, а не как
   * экспертизу. Список — ровно те термины, которые нашло ревью тона.
   */
  it('на экране нет профессионального жаргона', () => {
    const тексты = [
      ...Object.values(COPY.result).filter((v) => typeof v === 'string'),
      ...Object.values(COPY.symptoms).filter((v) => typeof v === 'string'),
      ...FIRST_STEPS.flatMap((s) => [s.title, s.outcome]),
      ...TREE_NODES.flatMap((n) => [n.title, n.role, n.healthy]),
      TREE_CORE.healthy,
    ] as string[];
    const жаргон = [/\bузл[ауеы]/i, /связ[ин]ый/i, /источник правды/i, /тапн/i, /первого порядка/i, /дотир/i];
    for (const текст of тексты) {
      for (const слово of жаргон) {
        expect(текст, `«${текст}» написано не на языке читателя`).not.toMatch(слово);
      }
    }
  });

  it('обещания результата не даются: ни процентов роста, ни сроков окупаемости', () => {
    const всё = [COPY.cta.title, COPY.cta.text, COPY.result.stepsHint].join(' ');
    expect(всё).not.toMatch(/окуп/i);
    expect(всё).not.toMatch(/\+\s*\d+\s*%/);
    expect(всё).not.toMatch(/за \d+ (дн|недел|месяц)/i);
  });

  it('мета для расшара заполнена абсолютным адресом', () => {
    expect(COPY.og.siteUrl.startsWith('https://')).toBe(true);
    expect(COPY.og.imagePath.startsWith('/')).toBe(true);
    expect(COPY.og.title.length).toBeGreaterThan(10);
    expect(COPY.og.description.length).toBeGreaterThan(40);
  });
});

/**
 * 🔴 ЗАМОК ГИБКОСТИ МОДЕЛИ: у каждой зоны дерева обязан быть свой значок.
 * Значок ищется по идентификатору зоны, а на неизвестной зоне стоит фолбэк-точка
 * — то есть добавленная владельцем зона выехала бы на карту немой, и заметить
 * это можно было бы только глазом на готовой странице.
 */
describe('значки зон', () => {
  /**
   * 🔴 СПРАШИВАЕМ ФУНКЦИЮ, А НЕ ТАБЛИЦУ. Прежний замок читал `ZONE_ICONS`
   * напрямую, а карта зовёт `zoneIcon()`: мутация «функция всегда возвращает
   * фолбэк-точку» переживала прогон — все шесть зон становились немыми, тест
   * оставался зелёным. Спрашивать надо тем же входом, что и экран.
   */
  it('каждая зона конфига названа своим значком, фолбэк не задействован', () => {
    const fallback = JSON.stringify(zoneIcon('нет-такой-зоны' as never));
    for (const zone of TREE_ZONES) {
      const paths = zoneIcon(zone.id);
      expect(paths, `нет значка у зоны ${zone.id}`).toBeDefined();
      expect(paths.length).toBeGreaterThan(0);
      expect(JSON.stringify(paths), `зона ${zone.id} рисуется фолбэком`).not.toBe(fallback);
      for (const d of paths) expect(d.length).toBeGreaterThanOrEqual(8);
    }
  });

  it('значки зон РАЗЛИЧАЮТСЯ: одинаковый рисунок не называет участок', () => {
    const seen = new Map<string, string>();
    for (const zone of TREE_ZONES) {
      const key = JSON.stringify(zoneIcon(zone.id));
      const twin = seen.get(key);
      expect(twin, `зоны ${twin} и ${zone.id} нарисованы одинаково`).toBeUndefined();
      seen.set(key, zone.id);
    }
  });

  /**
   * Числа считаются вместе с относительными смещениями дуг (в них знак минус
   * законен), поэтому границы берутся по модулю сетки: замок ловит значок,
   * нарисованный в чужой системе координат (сетка 100 вместо 24), а не спорит
   * с синтаксисом путей.
   */
  it('значки нарисованы в своей сетке 24×24 и не уезжают за неё', () => {
    // проверяются АБСОЛЮТНЫЕ точки (`M`/`L`/`V`/`H`): в относительных сегментах
    // и во флагах дуг («a3 3 0 100-6») числа не координаты, и разбирать их
    // регуляркой значит спорить с синтаксисом путей вместо проверки инварианта
    const абс = /[MLVH]\s*(-?\d+(?:\.\d+)?)(?:[ ,]+(-?\d+(?:\.\d+)?))?/g;
    for (const paths of Object.values(ZONE_ICONS)) {
      for (const d of paths) {
        let m: RegExpExecArray | null;
        let found = 0;
        while ((m = абс.exec(d)) !== null) {
          found += 1;
          for (const v of [Number(m[1]), m[2] === undefined ? 0 : Number(m[2])]) {
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(24);
          }
        }
        expect(found, `путь без абсолютных точек: ${d}`).toBeGreaterThan(0);
      }
    }
  });
});
