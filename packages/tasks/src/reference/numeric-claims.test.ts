import { describe, it, expect } from 'vitest';
import {
  REF_NUMERIC_CLAIMS, scanNumericTokens, claimKey, isNumericToken,
} from './numeric-claims.js';
import { REF_SOURCES } from './ref-sources.js';
import { REF_FORMULAS } from './formulas.js';
import { REF_METRICS } from './metrics.js';
import { REF_PRINCIPLES } from './principles.js';
import { REF_TERMS } from './terms.js';
import { REF_SYMPTOMS } from './symptoms.js';
import { CLAIM_ROUTES } from './types.js';

/**
 * Ф46-долг: ЗАМОК на непроверенные числа справочника.
 *
 * Мотив прямой: аудит атрибуций проекта проверил 43 утверждения и ОПРОВЕРГ 5,
 * а пример TDABC оказался неверен впятеро. Пока «источник указан» считалось
 * равным «источник проверен», непроверенное копилось МОЛЧА.
 *
 * Замок работает так: сканер сам находит все конкретные числа в карточках, и
 * КАЖДАЯ находка обязана иметь запись в реестре с маршрутом подтверждения.
 * Новое число в карточке без записи → красный тест. Маршрут `unverified`
 * разрешён, но их число зафиксировано ЗАМЕРОМ: тихо вырасти долг не может.
 */

// ── Доступ к карточкам и полям ────────────────────────────────────────────

const CARDS = new Map<string, unknown>();
for (const coll of [REF_FORMULAS, REF_METRICS, REF_PRINCIPLES, REF_TERMS, REF_SYMPTOMS]) {
  for (const card of coll) CARDS.set(card.id, card);
}

/** Читает поле по пути вида `benchmark.value` / `variables[2].meaning`. */
function readField(card: unknown, path: string): unknown {
  let cur: unknown = card;
  for (const part of path.split('.')) {
    const m = /^([A-Za-z]+)((?:\[\d+\])*)$/.exec(part);
    if (!m) return undefined;
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[m[1]!];
    for (const idx of m[2]!.match(/\d+/g) ?? []) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[Number(idx)];
    }
  }
  return cur;
}

/** Ключ без пробелов — чтобы разряды «66 807» нельзя было списать на невидимый пробел. */
const normKey = (k: string): string => k.replace(/[\s\u00A0]/g, '');  // U+00A0 задан ESCAPE, а не литералом: невидимый символ в регулярке стирается при правках

const scanned = scanNumericTokens();
const scannedKeys = new Set(scanned.map(claimKey));
const registryKeys = REF_NUMERIC_CLAIMS.map(claimKey);

// ── Замок 1: реестр покрывает КАЖДОЕ число и не содержит мусора ───────────

describe('Ф46 замок: каждое число карточки есть в реестре', () => {
  it('ни одного числа БЕЗ записи в реестре (иначе непроверенное копится молча)', () => {
    const known = new Set(registryKeys);
    const missing = scanned.filter((h) => !known.has(claimKey(h)))
      .map((h) => `${claimKey(h)}  ← «${h.context}»`);
    expect(
      missing,
      `числа в карточках без записи в REF_NUMERIC_CLAIMS (${missing.length}):\n${missing.join('\n')}`,
    ).toEqual([]);
  });

  it('в реестре нет записей на числа, которых в карточках уже нет', () => {
    const stale = registryKeys.filter((k) => !scannedKeys.has(k));
    expect(stale, `протухшие записи реестра: ${stale.join(', ')}`).toEqual([]);
  });

  it('ключи реестра уникальны', () => {
    expect(new Set(registryKeys).size).toBe(registryKeys.length);
  });

  it('токен КАЖДОЙ записи реально стоит в этом поле карточки (без веры сканеру)', () => {
    for (const c of REF_NUMERIC_CLAIMS) {
      const card = CARDS.get(c.cardId);
      expect(card, `${c.cardId}: карточки нет`).toBeTruthy();
      const value = readField(card, c.field);
      expect(typeof value, `${claimKey(c)}: поле ${c.field} не строка`).toBe('string');
      expect(
        (value as string).includes(c.token),
        `${claimKey(c)}: токена «${c.token}» нет в поле ${c.field}`,
      ).toBe(true);
      // и сам токен обязан быть тем, что ловит сканер, а не произвольной подстрокой.
      // Оракул ОБЩИЙ со сканером (isNumericToken): проверять здесь только
      // NUMERIC_TOKEN_RE значило бы стеречь одну из двух форм записи, и запись про
      // «≥3» пришлось бы либо выкинуть, либо переписать под регэксп — то есть
      // подогнать долг под замок вместо того, чтобы замок его признал.
      expect(
        isNumericToken(c.token),
        `${claimKey(c)}: «${c.token}» не распознаётся как число`,
      ).toBe(true);
    }
  });
});

// ── Замок 2: маршрут подтверждения обязан быть настоящим ─────────────────

describe('Ф46 замок: маршрут подтверждения не декоративен', () => {
  it('route из CLAIM_ROUTES, evidence непустая', () => {
    for (const c of REF_NUMERIC_CLAIMS) {
      expect(CLAIM_ROUTES, `${claimKey(c)}: неизвестный маршрут`).toContain(c.route);
      expect(c.evidence.trim().length, `${claimKey(c)}: пустая evidence`).toBeGreaterThan(20);
    }
  });

  it('route primary: источник существует, помечен primary и указан в sources карточки', () => {
    for (const c of REF_NUMERIC_CLAIMS.filter((x) => x.route === 'primary')) {
      const s = c.sourceId ? REF_SOURCES[c.sourceId] : undefined;
      expect(s, `${claimKey(c)}: primary без резолвящегося sourceId`).toBeTruthy();
      expect(s!.verified, `${claimKey(c)}: источник ${c.sourceId} не помечен primary`).toBe('primary');
      const cardSources = (readField(CARDS.get(c.cardId), 'sources') ?? []) as string[];
      expect(
        cardSources.includes(c.sourceId!),
        `${claimKey(c)}: ${c.sourceId} не указан в sources карточки — атрибуция висит в воздухе`,
      ).toBe(true);
    }
  });

  it('route secondary: источник существует и указан в sources карточки', () => {
    for (const c of REF_NUMERIC_CLAIMS.filter((x) => x.route === 'secondary')) {
      expect(c.sourceId && REF_SOURCES[c.sourceId], `${claimKey(c)}: secondary без источника`).toBeTruthy();
      const cardSources = (readField(CARDS.get(c.cardId), 'sources') ?? []) as string[];
      expect(
        cardSources.includes(c.sourceId!),
        `${claimKey(c)}: ${c.sourceId} не указан в sources карточки`,
      ).toBe(true);
    }
  });

  it('route engine/arithmetic/definition: без sourceId (иначе маршрут перепутан)', () => {
    for (const c of REF_NUMERIC_CLAIMS) {
      if (c.route === 'engine' || c.route === 'arithmetic' || c.route === 'definition') {
        expect(c.sourceId, `${claimKey(c)}: у маршрута ${c.route} не должно быть sourceId`).toBeUndefined();
      }
    }
  });

  it('route engine: evidence называет функцию движка (скобки вызова)', () => {
    for (const c of REF_NUMERIC_CLAIMS.filter((x) => x.route === 'engine')) {
      expect(
        /[A-Za-z][A-Za-z0-9]*\(/.test(c.evidence),
        `${claimKey(c)}: engine-маршрут без имени функции в evidence`,
      ).toBe(true);
    }
  });

  it('route unverified: evidence объясняет, ЧТО именно не удалось подтвердить', () => {
    for (const c of REF_NUMERIC_CLAIMS.filter((x) => x.route === 'unverified')) {
      expect(
        /не подтвер|не удалось|не сверя|не зафиксирован|нет|БЕЗ источника|без источника|не открыва/i.test(c.evidence),
        `${claimKey(c)}: unverified без объяснения`,
      ).toBe(true);
    }
  });
});

// ── Замок 3: арифметические маршруты пересчитываются ЗДЕСЬ ────────────────

/**
 * Чекеры для route `arithmetic`: число обязано получаться пересчётом, а не
 * «выглядеть правдоподобно». Ключи нормализованы (без пробелов), чтобы разряды
 * «43 200» нельзя было списать на невидимый пробел.
 */
const ARITHMETIC_CHECKS: Record<string, () => void> = {
  'f-xmr-limits|variables[2].meaning|2.660': () => {
    // E2 = 3/d₂, d₂(n=2) = 1.128 → 2.65957…, что и округляется до 2.660
    expect(3 / 1.128).toBeCloseTo(2.6595744680851, 10);
    expect(Number((3 / 1.128).toFixed(3))).toBe(2.66);
  },
  /*
   * 🔴 Ф52-аудит п.7: чекер ПЕРЕПИСАН вслед за находкой. Он пересчитывал
   * 0.9 × 0.95 × 0.999 = 85.4% — то есть добросовестно подтверждал внутреннюю
   * согласованность строки, у которой ОДИН из сомножителей (Quality 99.9%)
   * источником не подтверждался. Ровно та ловушка, что «реконструкция ≠
   * подтверждение»: произведение сходится и у неверных сомножителей. На
   * oee.com/world-class-oee (alt-текст картинки) стоит 90 / 95 / 99 → 84.6%.
   */
  'm-oee|benchmark.value|84.6%': () => {
    expect(0.9 * 0.95 * 0.99 * 100).toBeCloseTo(84.6, 1);
    expect(Number((0.9 * 0.95 * 0.99 * 100).toFixed(1))).toBe(84.6);
    // и страж на возврат прежнего: с Quality 99.9% выходит другое число
    expect(Number((0.9 * 0.95 * 0.999 * 100).toFixed(1))).not.toBe(84.6);
  },
  'm-oee|trap|84.6%': () => {
    expect(Number((0.9 * 0.95 * 0.99 * 100).toFixed(1))).toBe(84.6);
  },
  /*
   * Коэффициент четвёртого члена асимптотики функции потерь. Проверяется НЕ
   * перепечаткой, а тем, ради чего он существует: ряд с ним воспроизводит
   * точное значение L(z) на хвосте, а без него — заметно хуже. Эталон взят из
   * независимого источника (erfc стандартной библиотеки), а не из нашего кода.
   */
  'f-loss-function|onViolation|105': () => {
    const phi = (z: number): number => Math.exp(-(z * z) / 2) / Math.sqrt(2 * Math.PI);
    const series = (z: number, withTerm: boolean): number => {
      const i2 = 1 / (z * z);
      return phi(z) * (i2 - 3 * i2 ** 2 + 15 * i2 ** 3 - (withTerm ? 105 * i2 ** 4 : 0));
    };
    // erfc-эталон L(6) = 1.563570e−10 (посчитан вне проекта)
    const exact = 1.563570e-10;
    const withTerm = Math.abs(series(6, true) / exact - 1);
    const without = Math.abs(series(6, false) / exact - 1);
    expect(withTerm).toBeLessThan(1e-3);
    // и он не декоративен: без него ошибка минимум вчетверо больше
    expect(without / withTerm).toBeGreaterThan(4);
  },
  'm-teep|definition|8760': () => { expect(365 * 24).toBe(8760); },
  'm-availability|definition|43200': () => { expect(30 * 24 * 60).toBe(43_200); },
  'm-availability|definition|99.95%': () => { expect(0.0005 * 43_200).toBeCloseTo(21.6, 9); },
  'm-availability|definition|21.6': () => {
    expect(0.0005 * 43_200).toBeCloseTo(21.6, 9);
    // соседние клетки той же таблицы — тем же базисом (это и вскрыло ошибку «4.4»)
    expect(0.001 * 43_200).toBeCloseTo(43.2, 9);
    expect(0.0001 * 43_200).toBeCloseTo(4.32, 9);
    expect(0.00001 * 43_200 * 60).toBeCloseTo(25.92, 6);
  },
};

describe('Ф46 замок: арифметические числа пересчитаны, а не переписаны', () => {
  it('у каждого arithmetic-утверждения есть чекер, и он проходит', () => {
    const arith = REF_NUMERIC_CLAIMS.filter((c) => c.route === 'arithmetic');
    const noCheck = arith.filter((c) => !ARITHMETIC_CHECKS[normKey(claimKey(c))]);
    expect(
      noCheck.map(claimKey),
      `arithmetic без пересчёта в тесте: ${noCheck.map(claimKey).join(', ')}`,
    ).toEqual([]);
    for (const c of arith) ARITHMETIC_CHECKS[normKey(claimKey(c))]!();
  });

  it('в наборе чекеров нет лишних ключей', () => {
    const arithKeys = new Set(
      REF_NUMERIC_CLAIMS.filter((c) => c.route === 'arithmetic').map((c) => normKey(claimKey(c))),
    );
    const extra = Object.keys(ARITHMETIC_CHECKS).filter((k) => !arithKeys.has(k));
    expect(extra, `лишние чекеры: ${extra.join(', ')}`).toEqual([]);
  });
});

// ── Замер: распределение по маршрутам ─────────────────────────────────────

/**
 * Числа — ЗАМЕР, а не план (в этом проекте DoD восемь раз оказывался неверным
 * именно потому, что его писали планом). Любое изменение состава чисел в корпусе
 * роняет этот тест и требует ОСОЗНАННОГО решения, чем число подтверждено.
 *
 * ПЕРЕЗАМЕР 2026-08-10 (Ф52 п.7, применение аудита атрибуций). Было 94 / 22-6-12-14-21-19.
 * Стало 99 / 22-7-10-18-26-16. Что сдвинулось и почему — по каждому маршруту:
 *   • definition 12 → 10: из p-law-of-utilization ушло само число «100%» (условия
 *     «к 100%» в каноне закона нет — это добавка пересказа), обе записи удалены;
 *   • primary 14 → 18: компоненты OEE (90 / 95 / 99) перестали быть «не подтверждены»
 *     — Ф52-аудит достал их из alt-текста картинки oee.com/world-class-oee; плюс
 *     страница цитаты Эшби (с. 207);
 *   • arithmetic 6 → 7: 85.4% заменено на 84.6% в двух полях (benchmark + trap);
 *   • secondary 21 → 26: пороги OTIF (98 / 90 / 95) и Elite CFR (5%) подтверждены по
 *     реально открытым статье Forbes и PDF DORA; добавлены 0.16% COGS и два номера
 *     уравнений Goetschalckx;
 *   • unverified 19 → 16: часть долга закрыта, но три числа ОСТАЛИСЬ и остаться
 *     обязаны — «99.9%», «85.4%», «3%», «15%», «4%» живут теперь в поле trap как
 *     НАЗВАННЫЕ чужие цифры. Их нельзя было просто удалить: карточка предупреждает
 *     о них, и молчание вернуло бы их в оборот.
 */
describe('Ф46 замер: сколько числовых утверждений и как подтверждены', () => {
  const count = (route: string) => REF_NUMERIC_CLAIMS.filter((c) => c.route === route).length;

  /*
   * ПЕРЕЗАМЕР 2026-08-11 (Ф53). Было 99 / 29 карточек, стало 100 / 30.
   * Единственная прибавка — `m-ltv-cac|benchmark.value|≥3`, и она НЕ «ещё одно
   * число»: до Ф53 оно проваливалось сквозь ОБА замка сразу (бенчмарк пропускал
   * его по contextDependent, сканер не видел токена вовсе). Долг вырос честно —
   * unverified 16 → 17, — потому что был НАЙДЕН, а не создан.
   */
  it('всего 105 числовых утверждений в 33 карточках', () => {
    // +2 (аудит 15.09): границы [0, 200 %] и [0, 100 %] в карточке sMAPE — они
    // и есть предмет утверждения «какой диапазон у какой записи формулы».
    expect(REF_NUMERIC_CLAIMS.length).toBe(105); // С4 (06.11): +95% вилки денег на находках (движок)
    // 29-я карточка — p-requisite-variety: страница цитаты Эшби уточнена с 206 на 207,
    // и номер страницы сам стал числовым утверждением под реестром.
    // 30-я — m-ltv-cac (Ф53, найденная слепая зона сканера).
    expect(new Set(REF_NUMERIC_CLAIMS.map((c) => c.cardId)).size).toBe(33) /* С4 (06.11): 33-я — t-findings-money */;
  });

  it('распределение по маршрутам: 23 движок / 8 арифметика / 13 определение / 18 первоисточник / 26 вторичный / 17 неподтверждено', () => {
    expect({
      engine: count('engine'),
      arithmetic: count('arithmetic'),
      definition: count('definition'),
      primary: count('primary'),
      secondary: count('secondary'),
      unverified: count('unverified'),
    }).toEqual({
      engine: 23, arithmetic: 8, definition: 13, primary: 18, secondary: 26, unverified: 17,
    });
  });

  /**
   * 🔴 Ф53 ЗАМОК НА САМ СКАНЕР. Замер, ради которого он написан: строка
   * «часто целятся ≥3» отдавала регэкспу ПУСТОЙ список — и реестр не требовал
   * записи о числе, которое карточка выдаёт за отраслевой ориентир. Проверка
   * бьёт прямо в сканер, а не в реестр: вернёшь старое поведение — красное.
   */
  it('🔴 сканер видит голую отраслевую цифру в бенчмарке («≥3»), а не только проценты', () => {
    const inBenchmarks = scanned.filter((h) => /benchmark\.value$/.test(h.field));
    expect(
      inBenchmarks.some((h) => h.cardId === 'm-ltv-cac' && h.token === '≥3'),
      'сканер снова слеп к бенчмарку без знака процента и без единицы',
    ).toBe(true);
  });

  it('добавка узкая: структура выражений («ρ < 1», «x ≥ 0») в реестр НЕ попала', () => {
    /*
     * Обратная сторона того же замка. Широкий вариант правила давал 21 совпадение,
     * из которых 20 — структура формул; их учёт утопил бы реестр в шуме. Поэтому
     * правило действует только в benchmark.value, и вот пруф, что оно там и осталось.
     */
    for (const id of ['f-mm1', 'f-lp-canonical', 'f-ses', 'f-reduced-cost', 'f-payback']) {
      const bad = REF_NUMERIC_CLAIMS.filter((c) => c.cardId === id && /^[<>≥≤]/.test(c.token));
      expect(bad.map(claimKey), `${id}: в реестр протекла структура выражения`).toEqual([]);
    }
    // и сам сканер их не отдаёт
    expect(scanned.filter((h) => /^[<>≥≤]/.test(h.token)).map(claimKey)).toEqual(['m-ltv-cac|benchmark.value|≥3']);
  });

  it('подтверждено 62 из 105 (движок + арифметика + определение + первоисточник)', () => {
    const confirmed = REF_NUMERIC_CLAIMS.filter(
      (c) => c.route === 'engine' || c.route === 'arithmetic' || c.route === 'definition' || c.route === 'primary',
    );
    expect(confirmed.length).toBe(62);
  });
});
