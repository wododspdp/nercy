/**
 * LOCK ON THE CONFIGS. Everything editable lives in separate files — so an
 * edit in one file can silently desynchronise another: a symptom without a
 * node, a node without a link, a zone without a first step. None of these
 * mismatches fails the build or shows on screen: the symptom simply stops
 * being counted.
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
   * 🔴 An earlier version of this lock REQUIRED every diagnosis to open with
   * «Вы отметили…» — which produced fourteen identical openings in a row that
   * read like an answering machine. The requirement is now reversed: mechanical
   * repetition is forbidden, and the diagnosis must talk about the consequence.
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
   * "Where the number comes from" must explain the ORIGIN of the coefficient,
   * not retell the multipliers already visible one line above. The sign of a
   * retelling is a multiplication sign inside the explanation.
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
   * The button must lead somewhere. A `#` anchor is a button that does nothing:
   * on a lead magnet such a mistake costs exactly all the leads while the page
   * still looks like it works.
   */
  /**
   * 🔴 An earlier lock only required "the address is absolute" — and
   * `https://example.com` passed it although it led to an unrelated
   * English-language SaaS: not a word about processes, no form. Formally the
   * button worked; in practice it lost every single visitor. What must be
   * checked is not the shape of the address but that the contact is SET
   * deliberately, and that with no contact there is no button at all.
   */
  /**
   * ⚠ A TEST WITHOUT A SINGLE ASSERTION IS NOT A TEST. An earlier version
   * checked nothing when the handle was empty and still counted as green. Now
   * there is an assertion in both branches — either the handle is meaningful,
   * or the channel is closed DELIBERATELY and the person has somewhere else
   * to go.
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
   * The fallback text lives in the "no address is set at all" branch. While at
   * least one is set, the branch is unreachable and the string is not protected
   * by anything: it could be blanked without any test turning red. So it is
   * checked always, not only in its own branch. That it is also RENDERED on
   * screen is guarded by `ui/result-cta-empty.test.ts`.
   */
  it('заглушка на случай, когда не останется ни одного адреса, не пуста', () => {
    expect(COPY.cta.noContact.trim().length, 'строка-заглушка пуста').toBeGreaterThan(10);
  });

  /**
   * 🔴 LOCK ON THE PAGE ADDRESS. Checking the shape of the address is not
   * enough — that is exactly how an earlier `https://example.com`, an unrelated
   * SaaS, made it to production. Here the DESTINATION is checked, as far as it
   * can be without a network: the address leads to our domain over https and
   * carries an anchor — i.e. to a specific section with a form, not to the top
   * of a long page.
   *
   * ⚠ What this lock does NOT prove: that the section is in place and the form
   * accepts input. That is checked by loading the page before a deploy, not by
   * a unit test.
   */
  it('адрес страницы ведёт на наш домен и в конкретный раздел', () => {
    const site = COPY.cta.siteUrl.trim();
    if (site === '') return;
    const url = new URL(site);
    expect(url.protocol, 'только https: по http браузер ругается на смешанное содержимое').toBe('https:');
    // 🔴 A SUFFIX CHECK IS NOT ENOUGH: `endsWith('example.com')` lets through
    // `evilexample.com` — a foreign domain anyone can register.
    const свой = url.hostname === 'example.com' || url.hostname.endsWith('.example.com');
    expect(свой, `чужой домен в кнопке: ${url.hostname}`).toBe(true);
    // 🔴 THE ANCHOR LENGTH GUARDS NOTHING: `#zzz` passed a length check while the
    // person still landed at the top of a long page. The section is named explicitly.
    // ⚠ That the section exists is checked by loading the page before a deploy —
    // a unit test without a network cannot prove it.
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
   * 🔴 BOTH NUMBERS ARE NAMED UNDER THE TOTAL. Seen on the live screen: a
   * person ticked seven boxes and read «Оценка по 10 вашим ответам» — seven
   * symptoms plus three scale questions. The sum is right but unexplained, and
   * it reads as padding exactly where the page asks for trust.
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
   * The phrase about hours must stay split in two: if it is glued back into a
   * single string with the range inside, the line break «25–» / «44» returns on
   * a phone.
   */
  it('фраза про часы состоит из двух частей — диапазон между ними неразрывен', () => {
    expect(COPY.result.hoursLead.length).toBeGreaterThan(3);
    expect(COPY.result.hoursTail('25–44').length).toBeGreaterThan(3);
    for (const part of [COPY.result.hoursLead, COPY.result.hoursTail('25–44')]) {
      expect(part, 'часть фразы не должна содержать сам диапазон').not.toMatch(/\d/);
    }
  });

  /** «12–22 рабочих часов» read like a typo: the word agrees with the upper bound */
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
   * LOCK ON THE TONE. The page must sound like an analysis from people who do
   * this for a living, not like an ad for a course: no promises of results, no
   * urgency, no exclamation marks. The check is crude (a list of clichés), but
   * it catches exactly the drift that got the first version of the texts
   * rejected.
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
         * The only exception is «бесплатно» ("free") in the title of the review
         * block: there it is a condition, not bait, and without it the free
         * conversation was confused with the paid map one line below. All other
         * clichés apply to the title, and the word applies to everything else.
         */
        if (текст === COPY.cta.title && штамп.source === 'бесплатн') continue;
        expect(текст, `«${текст}» звучит как реклама, а не как разбор`).not.toMatch(штамп);
      }
    }
  });

  /**
   * THE FREE BLOCK DOES NOT SELL THE PAID ONE. An earlier title «Полная карта
   * строится под ваш бизнес» stood above the free conversation, and one line
   * below came «Полная карта процессов — $900»: the person read the free block
   * as an ad for the paid one, and the map description was repeated twice.
   */
  it('заголовок и текст бесплатного блока — про разговор, а не про платную карту', () => {
    expect(COPY.cta.title).toMatch(/бесплатно/i);
    expect(COPY.cta.title, 'заголовок бесплатного блока снова называет карту').not.toMatch(/карт/i);
    expect(COPY.cta.text, 'текст бесплатного блока описывает платную карту').not.toMatch(/карт[аыу]? (строится|процессов)/i);
    expect(COPY.offer.line('$900')).toMatch(/карт/i);
    expect(COPY.offer.line('$900')).toContain('$900');
    // «30 минут» in the title and «тридцать минут» in the text would be a repeat; the duration is stated once
    expect(COPY.cta.text).not.toMatch(/тридцать минут|30 минут/i);
  });

  /**
   * LOCK ON THE LANGUAGE. The owner of a car service does not have to know
   * graph theory or marketing vocabulary; an unfamiliar word reads as showing
   * off, not as expertise. The list is exactly the terms a tone review found.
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
 * 🔴 LOCK ON MODEL FLEXIBILITY: every zone of the tree must have its own icon.
 * The icon is looked up by zone id, and an unknown zone gets a fallback dot —
 * so a zone added by the owner would appear on the map mute, and that could
 * only be noticed by eye on the finished page.
 */
describe('значки зон', () => {
  /**
   * 🔴 ASK THE FUNCTION, NOT THE TABLE. An earlier lock read `ZONE_ICONS`
   * directly while the map calls `zoneIcon()`: the mutation "the function always
   * returns the fallback dot" survived the run — all six zones went mute and
   * the test stayed green. The lock must ask through the same entry point as
   * the screen.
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
   * Numbers are collected together with relative arc offsets (where a minus
   * sign is legitimate), so the bounds are taken by the grid size in absolute
   * value: the lock catches an icon drawn in a foreign coordinate system (a
   * grid of 100 instead of 24) rather than arguing with path syntax.
   */
  it('значки нарисованы в своей сетке 24×24 и не уезжают за неё', () => {
    // ABSOLUTE points are checked (`M`/`L`/`V`/`H`): in relative segments and in
    // arc flags ("a3 3 0 100-6") the numbers are not coordinates, and parsing them
    // with a regex would mean arguing with path syntax instead of checking the invariant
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
