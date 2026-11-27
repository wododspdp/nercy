#!/usr/bin/env node
/**
 * МУТАЦИОННЫЙ ХАРНЕСС: проверяет, что тесты — ЗАМКИ, а не описание кода.
 *
 * Каждая мутация ломает ровно один инвариант и обязана покраснить ИМЕННО свой
 * тест. Мутация, пережившая прогон, означает, что инвариант не защищён ничем.
 *
 * Уроки, вшитые конструкцией (все трижды стоили времени):
 *  - **ТРИ счётчика**: killed / survived / SKIPPED. Ненайденный шаблон (CRLF,
 *    переформатирование, переименование) обязан считаться пропуском, а не
 *    победой: харнесс, который пишет «убита» там, где ничего не заменил, врёт
 *    убедительнее сломанного кода.
 *  - **База внутри цикла**: сперва прогон без правок. Красная база означает
 *    сломанный харнесс, а не «все мутации убиты».
 *  - **Тот же запускатель**, что у обычного прогона: pnpm + vitest, иначе
 *    краснеет окружение, а не инвариант.
 *  - **Восстановление из .bak**, не через git: незакоммиченное `git checkout`
 *    сносит без спроса.
 *  - **Упал ли СВОЙ замок — ПО ТОЧНОМУ ИМЕНИ ТЕСТА.** Прежде вердикт строился
 *    только по «тесты покраснели», а подпись `expect` ни с чем не сверялась:
 *    мутация, роняющая соседний тест, попадала в killed и раздувала счёт.
 *
 *    🔴 ПЕРВАЯ ПОПЫТКА ПОЧИНКИ БЫЛА ХУЖЕ БОЛЕЗНИ и снята ревью: похожесть
 *    подписи и заголовка считалась по основам слов с порогом 0.5. Подпись
 *    «текст закодирован» состоит из двух основ, и падение ЛЮБОГО теста внутри
 *    `describe('тексты')` давало ей 0.50 — «свой замок». Обратно: подпись,
 *    дословно совпадающая со своим тестом, получала 0.40 и клеймо NOT-OWN.
 *    Мера меряла похожесть формулировок, а не принадлежность замка, — то есть
 *    ровно та фикция, против которой заводилась.
 *
 *    Теперь у мутации есть поле `test` — ТОЧНОЕ имя `it(...)`, которое она
 *    обязана уронить. Сверка — совпадение, без догадок. Мутации без `test`
 *    считаются убитыми, но идут отдельным счётчиком БЕЗ-ПРИВЯЗКИ: это долг,
 *    а не подтверждение. NOT-OWN (привязка есть, а упал не он) — валит прогон.
 *
 * Запуск: node tools/mutate.mjs
 */
import { readFileSync, writeFileSync, existsSync, unlinkSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..');
const repo = join(app, '..', '..');

/** Каждая мутация: файл, что ломаем, и какой тест обязан это поймать. */
const MUTATIONS = [
  {
    id: 'dedupe-off',
    file: 'src/logic/estimate.ts',
    from: 'if (seenNodes.has(line.nodeId)) line.absorbed = true;',
    to: 'if (false) line.absorbed = true;',
    expect: 'дедупликация max-per-node',
  },
  {
    id: 'zero-becomes-step',
    file: 'src/logic/estimate.ts',
    from: 'moneyRounded: money.high > 0 ? roundRange(money, scale.currency.step) : { low: 0, high: 0 },',
    to: 'moneyRounded: roundRange(money, scale.currency.step),',
    expect: 'пустой выбор даёт ноль',
  },
  {
    id: 'staff-cap-off',
    file: 'src/logic/estimate.ts',
    from: 'return Math.min(STAFF_SCALING.cap, 1 + above * STAFF_SCALING.perPersonAboveBaseline);',
    to: 'return 1 + above * STAFF_SCALING.perPersonAboveBaseline;',
    expect: 'множитель штата упирается в потолок',
  },
  {
    id: 'leak-ignores-conversion',
    file: 'src/logic/estimate.ts',
    from: "    { label: 'доходит до сделки', value: formatPercentRange(CONVERSION), mul: CONVERSION },",
    to: "    { label: 'доходит до сделки', value: formatPercentRange(CONVERSION), mul: { low: 1, high: 1 } },",
    expect: 'произведение сомножителей строки leak',
  },
  {
    id: 'range-narrows',
    file: 'src/logic/format.ts',
    from: '  const low = Math.floor(range.low / s) * s;',
    to: '  const low = Math.ceil(range.low / s) * s;',
    expect: 'округление РАСШИРЯЕТ вилку',
  },
  {
    // 🔴 ОСИРОТЕЛА И ПЕРЕПИСАНА: целилась в `bothThousands`, снятую при заводе
    // ступени миллионов. Шаблон перестал находиться — харнесс честно считал её
    // SKIPPED, но инвариант при этом не стерёг никто. Тот же смысл на новом
    // коде: суффикс верхней границы принимается за общий.
    id: 'suffix-judged-by-high-only',
    file: 'src/logic/format.ts',
    from: "  const общийСуффикс = suffixOf(low) !== '' && suffixOf(low) === suffixOf(high);",
    to: "  const общийСуффикс = suffixOf(high) !== '';",
    test: 'суффикс тысяч схлопывается только когда он общий',
    expect: 'суффикс тысяч схлопывается только когда общий',
  },
  {
    id: 'significant-digits-off',
    file: 'src/logic/format.ts',
    from: 'const magnitude = Math.floor(Math.log10(Math.abs(value))) - (digits - 1);',
    to: 'const magnitude = Math.floor(Math.log10(Math.abs(value))) - (digits + 3);',
    expect: 'значащие цифры срезают ложную точность',
  },
  {
    id: 'decay-to-zero',
    file: 'src/logic/diagnose.ts',
    from: 'return Math.max(1, pain - 1) as Pain;',
    to: 'return Math.max(0, pain - 1) as Pain;',
    expect: 'затухание не опускает боль до нуля',
  },
  {
    id: 'cascade-overwrites-own',
    file: 'src/logic/diagnose.ts',
    from: 'if (!pulled || byId.has(pulledId)) continue;',
    to: 'if (!pulled) continue;',
    expect: 'свой симптом сильнее чужой тени',
  },
  {
    id: 'cascade-deeper',
    file: 'src/config/template-tree.ts',
    from: 'export const CASCADE_DEPTH = 2;',
    to: 'export const CASCADE_DEPTH = 4;',
    expect: 'глубина ограничена CASCADE_DEPTH',
  },
  {
    id: 'pain-max-becomes-first',
    file: 'src/logic/diagnose.ts',
    from: 'existing.pain = Math.max(existing.pain, mapping.severity) as Pain;',
    to: 'existing.pain = mapping.severity as Pain;',
    expect: 'боль по самому сильному симптому',
  },
  {
    id: 'edges-straight',
    file: 'src/logic/honeycomb.ts',
    from: 'export const EDGE_BOW = 0.16;',
    to: 'export const EDGE_BOW = 0;',
    expect: 'связь — дуга, середина уходит ОТ центра',
  },
  {
    /* прежняя цель (ZONE_RADIUS_FACTOR) исчезла: радиус круга зон теперь
       ВЫВОДИТСЯ из числа зон и размера кластеров. Бьём в итог функции: правка
       одного из двух слагаемых мутацией не является — второе условие держит
       расстояние само (замер: при выключенном зазоре кластеры расходятся на
       58 единиц при пороге 44, и «ослабление зазора» проходило бы мимо). */
    id: 'zones-collide',
    file: 'src/logic/honeycomb.ts',
    from: '  return Math.max(bySpacing, byCore);',
    to: '  return Math.min(bySpacing, byCore) * 0.8;',
    expect: 'соты разных зон не накладываются',
  },
  {
    /* прежняя цель (CLUSTER_ANGLES_DEG) исчезла вместе с тремя фиксированными
       углами: радиус кластера считается из условия смежности сот. */
    id: 'cluster-not-adjacent',
    file: 'src/logic/honeycomb.ts',
    from: 'return (NEIGHBOR_F * HEX_R) / (2 * Math.sin(Math.PI / count));',
    to: 'return (NEIGHBOR_F * HEX_R) / (2.4 * Math.sin(Math.PI / count));',
    expect: 'соты внутри зоны смежные (√3·R)',
  },
  {
    /* подложки зон — свой запас, независимый от зазора между кластерами:
       слипшиеся подложки читаются как один участок вместо двух */
    id: 'zone-pads-merge',
    file: 'src/logic/honeycomb.ts',
    from: 'export const ZONE_PAD_F = 0.62;',
    to: 'export const ZONE_PAD_F = 0.9;',
    expect: 'подложки зон не перекрываются ни на одной форме дерева',
  },
  {
    /* гибкость модели: возврат к трём фиксированным углам кластера — ровно то,
       из-за чего четвёртый узел зоны ложился на первый */
    id: 'cluster-angles-fixed-at-three',
    file: 'src/logic/honeycomb.ts',
    from: 'const angle = 90 + (i * 360) / Math.max(1, members.length);',
    to: 'const angle = 90 + i * 120;',
    expect: 'любая форма дерева раскладывается без наложений',
  },
  {
    /* подпись зоны читаема на самом узком экране */
    id: 'zone-caption-tiny',
    file: 'src/app.css',
    from: 'font-size: 14px;',
    to: 'font-size: 8px;',
    expect: 'подпись зоны помещается и остаётся читаемой',
  },
  {
    /* ветка узла обязана идти в ОБЕ стороны: «на что влияет» без «от чего
       зависит» — это половина ответа, и на карте она выглядит как полная */
    id: 'branch-one-way',
    file: 'src/logic/branch.ts',
    from: '  const lit = new Set<string>([focus, ...downstream, ...upstream]);',
    to: '  const lit = new Set<string>([focus, ...downstream]);',
    expect: 'ветка идёт в обе стороны',
  },
  {
    /* строка разбора нажимается целиком: поля живут на кнопке, не на контейнере */
    id: 'ledger-hit-area-shrinks',
    file: 'src/app.css',
    from: '.opsdx .lrow-head {',
    to: '.opsdx .lrow-head-disabled {',
    expect: 'строка разбора нажимается целиком',
  },
  {
    id: 'guard-without-strip-comments',
    file: 'src/guard.test.ts',
    from: "      const text = stripComments(readFileSync(file, 'utf8')).toLowerCase();",
    to: "      const text = readFileSync(file, 'utf8').toLowerCase();",
    /**
     * Раньше эта мутация была ловушкой с `expectSurvive`. После расширения
     * скана на `tools/` она стала настоящей: сам гард по долгу службы цитирует
     * стоп-слова в комментариях, и без их среза проверка краснеет на исправном
     * коде. Замок держит рабочий режим: комментарии срезаются, код — нет.
     */
    expect: 'скан смотрит на код без комментариев',
  },
  {
    id: 'time-ceiling-off',
    file: 'src/logic/estimate.ts',
    from: "    for (const line of raw) if (line.hours) applyFactor(line, 'предел рабочего времени', kTime, true);",
    to: "    for (const line of raw) if (line.hours) applyFactor(line, 'предел рабочего времени', 1, true);",
    expect: 'нельзя терять больше времени, чем есть у компании',
  },
  {
    id: 'money-ceiling-off',
    file: 'src/logic/estimate.ts',
    from: '  const kMoney = profitHigh > profitCeiling && profitHigh > 0 ? profitCeiling / profitHigh : 1;',
    to: '  const kMoney = 1;',
    expect: 'нельзя терять больше денег, чем компания зарабатывает',
  },
  {
    id: 'ceiling-flag-silent',
    file: 'src/logic/estimate.ts',
    from: '  const capped = { time: kTime < 1, money: kMoney < 1 || kTotal < 1 };',
    to: '  const capped = { time: false, money: false };',
    expect: 'потолок сообщается флагом, а не срабатывает молча',
  },
  {
    id: 'hours-phrase-merged',
    file: 'src/config/copy.ts',
    from: "    hoursLead: 'и занимает',",
    to: "    hoursLead: 'и занимает 25–44',",
    expect: 'фраза про часы не содержит сам диапазон',
  },
  /*
   * 🔴 ОБЩИЙ СРЕЗ ВОЗВРАЩЁН 24.09 — и с ним мутации `total-*`. Утром их удалили
   * вместе со срезом как «декоративным»: на пресетах он не связывал, мутация
   * «снять его» выживала. Аудит опроверг: инвариант держался дискретностью
   * сетки (0,792 при пороге 0,8), вне сетки было 0,8025, а правка ставки ₽ или
   * `PAYROLL_COVERAGE` давала тысячи превышений при зелёных тестах. Выжившая
   * мутация значила «замок смотрит только на пресеты», а не «гард лишний».
   * Замки теперь — сцена вне сетки, где срез связывает, и «на пресетах срез не
   * связывает» (ловит дрейф конфига: `config-rub-rate-up`, `config-payroll-coverage-down`).
   */
  {
    id: 'total-ceiling-off',
    file: 'src/logic/estimate.ts',
    from: '  const kTotal = totalHigh > totalCeiling && totalHigh > 0 ? totalCeiling / totalHigh : 1;',
    to: '  const kTotal = 1;',
    expect: 'вне сетки итог не выше 0,8 основы',
    test: 'вне сетки срез связывает: итог ровно на пороге, множитель виден в КАЖДОЙ строке, флаг поднят',
  },
  {
    /** развёрнута: возврат сжатия часов общим срезом обязан краснеть */
    id: 'total-ceiling-eats-hours',
    file: 'src/logic/estimate.ts',
    from: '    for (const line of raw) applyFactor(line, label, kTotal, false);',
    to: '    for (const line of raw) applyFactor(line, label, kTotal, true);',
    expect: 'срез не трогает часы',
    test: 'вне сетки срез не трогает часы — только деньги',
  },
  {
    /** срез только по строкам потока — строки труда без видимого множителя */
    id: 'total-ceiling-skips-time',
    file: 'src/logic/estimate.ts',
    from: '    for (const line of raw) applyFactor(line, label, kTotal, false);',
    to: "    for (const line of raw) if (line.channel !== 'time') applyFactor(line, label, kTotal, false);",
    expect: 'срез общий, виден в каждой строке',
    test: 'вне сетки срез связывает: итог ровно на пороге, множитель виден в КАЖДОЙ строке, флаг поднят',
  },
  {
    /** срез связал, а подпись «сумма упёрлась в размер компании» молчит */
    id: 'total-flag-silent',
    file: 'src/logic/estimate.ts',
    from: '  const capped = { time: kTime < 1, money: kMoney < 1 || kTotal < 1 };',
    to: '  const capped = { time: kTime < 1, money: kMoney < 1 };',
    expect: 'флаг поднят и когда связал только общий срез',
    test: 'подпись среза: «предел вашей прибыли» на согласованных, «предел размера компании» на расходящихся',
  },
  {
    id: 'total-label-swapped',
    file: 'src/logic/estimate.ts',
    from: "    const label = consistencyOf(scale).ok ? 'предел вашей прибыли' : 'предел размера компании';",
    to: "    const label = consistencyOf(scale).ok ? 'предел размера компании' : 'предел вашей прибыли';",
    expect: 'подпись по режиму ответов',
    test: 'подпись среза: «предел вашей прибыли» на согласованных, «предел размера компании» на расходящихся',
  },
  {
    /** срез по одной прибыли на расходящихся — снова «267 часов дешевле $100» */
    id: 'total-base-profit',
    file: 'src/logic/estimate.ts',
    from: '  const totalCeiling = moneyBase(scale) * CAPACITY.maxTotalShareOfMargin;',
    to: '  const totalCeiling = monthlyProfit(scale).high * CAPACITY.maxTotalShareOfMargin;',
    expect: 'основа среза — moneyBase',
    test: 'подпись среза: «предел вашей прибыли» на согласованных, «предел размера компании» на расходящихся',
  },
  {
    /** аудит: ставка ₽ до 5 человек 600–900 → 600–1000 давала 2 010 превышений при зелёных тестах */
    id: 'config-rub-rate-up',
    file: 'src/config/estimates.ts',
    from: '  { upTo: 5, rate: { low: 600, high: 900 } },',
    to: '  { upTo: 5, rate: { low: 600, high: 1000 } },',
    expect: 'дрейф конфига подводит пресеты к срезу',
    test: 'на пресетах общий срез не связывает — он аварийный',
  },
  {
    /** аудит: PAYROLL_COVERAGE 0,5 → 0,35 давал 36 115 превышений при зелёных тестах */
    id: 'config-payroll-coverage-down',
    file: 'src/config/estimates.ts',
    from: 'export const PAYROLL_COVERAGE = 0.5;',
    to: 'export const PAYROLL_COVERAGE = 0.35;',
    expect: 'дрейф конфига подводит пресеты к срезу',
    test: 'на пресетах общий срез не связывает — он аварийный',
  },
  {
    id: 'overlap-off',
    file: 'src/logic/estimate.ts',
    from: '    if (lines.length < 2) continue;',
    to: '    if (lines.length < 999) continue;',
    expect: 'перекрытие потерь: три симптома про поток не складываются наивно',
  },
  {
    id: 'overlap-cascade-flat',
    file: 'src/logic/estimate.ts',
    from: '        остаток *= Math.max(0, 1 - Math.min(1, line.shareHigh));',
    to: '        остаток *= 1;',
    expect: 'каскад по остатку, а не повтор полной доли',
  },
  {
    id: 'time-overlap-full',
    file: 'src/config/estimates.ts',
    from: '  timeOverlapFactor: 0.55,',
    to: '  timeOverlapFactor: 1,',
    expect: 'часы группы «разбросанные данные» не складываются наивно',
  },
  // ── мутации, добавленные после adversarial-ревью: все они ВЫЖИВАЛИ ──────
  {
    id: 'weeks-per-month-ignored',
    file: 'src/config/estimates.ts',
    from: 'export const WEEKS_PER_MONTH = 4.33;',
    to: 'export const WEEKS_PER_MONTH = 1;',
    expect: 'недель в месяце — 52/12',
  },
  {
    id: 'steps-list-empty',
    file: 'src/config/steps.ts',
    from: 'export const MAX_STEPS = 3;',
    to: 'export const MAX_STEPS = 0;',
    expect: 'первые шаги: не больше трёх, но и не ноль',
  },
  {
    id: 'step-for-zone-first',
    file: 'src/config/steps.ts',
    from: '  return FIRST_STEPS.find((s) => s.zone === zone);',
    to: '  return FIRST_STEPS[0];',
    expect: 'шаг соответствует своей зоне',
  },
  {
    id: 'answers-used-counts-unknown',
    file: 'src/logic/estimate.ts',
    from: '    answersUsed: new Set(raw.map((l) => l.symptomId)).size + SCALE_QUESTION_COUNT,',
    to: '    answersUsed: symptomIds.length + SCALE_QUESTION_COUNT,',
    expect: 'число ответов считает только посчитанные симптомы',
  },
  {
    id: 'delay-by-order',
    file: 'src/logic/diagnose.ts',
    from: '  return motion.cascadeStart + node.level * motion.cascadeStep + indexInLevel * spread;',
    to: '  return motion.cascadeStart + node.order * motion.cascadeStep + indexInLevel * spread;',
    expect: 'задержка каскада считается от УРОВНЯ, не от порядкового номера',
  },
  {
    id: 'zonetotals-counts-absorbed',
    file: 'src/logic/estimate.ts',
    from: '    if (line.absorbed) continue;\n    const prev = byZone.get(line.zone)',
    to: '    const prev = byZone.get(line.zone)',
    expect: 'зоны считаются без поглощённых строк',
  },
  {
    id: 'guard-scans-only-ts',
    file: 'src/guard.test.ts',
    from: 'const SKIP_EXT = /\\.(map|log)$/;',
    to: 'const SKIP_EXT = /\\.(map|log|svg|json|txt)$/;',
    expect: 'скан утечки покрывает ассеты, а не только код',
  },
  {
    id: 'ceiling-not-applied-to-lines',
    file: 'src/logic/estimate.ts',
    from: "      applyFactor(line, 'предел вашей прибыли', kMoney, false);",
    to: '      void kMoney;',
    expect: 'потолок сжимает сами строки — итог сходится с разбивкой',
  },
  /**
   * ── НОВЫЕ ЗАМКИ МОДЕЛИ (после двух независимых ревью) ──────────────────
   */
  {
    /** сумма строки обязана ВЫВОДИТЬСЯ из множителей, а не жить рядом с ними */
    id: 'amount-detached-from-factors',
    file: 'src/logic/estimate.ts',
    /**
     * 🔴 МУТАЦИЯ ПЕРЕПИСАНА: прежняя была ЭКВИВАЛЕНТНОЙ. Она заменяла
     * `productOf(factors)` на `amount × k` — но `amount` и так уже равнялся
     * произведению, а `k` — ровно тот множитель, который только что добавлен.
     * Мутант считал то же самое и выживал заслуженно; замок тут ни при чём.
     * Теперь сумма отвязывается от ПОСЛЕДНЕГО множителя — это и есть дефект,
     * который ревью поймало на живом экране.
     */
    from: '  line.amount = productOf(line.factors);',
    to: '  line.amount = productOf(line.factors.slice(0, -1));',
    expect: 'строка равна произведению своих множителей',
  },
  {
    /** невидимое масштабирование: множитель не попадает в подписи */
    id: 'factor-hidden-from-screen',
    file: 'src/logic/estimate.ts',
    from: '  line.factors.push({ label, value: fmtMul(k), mul: scalar(k), hourly });',
    to: '  line.factors.push({ label, value: fmtMul(k), mul: scalar(1), hourly });',
    expect: 'строка равна произведению своих множителей',
  },
  {
    /** потери снова считаются выручкой, а не прибылью */
    id: 'leak-counts-revenue',
    file: 'src/logic/estimate.ts',
    from: '  const profitPerDeal = scale.check * scale.margin;',
    to: '  const profitPerDeal = scale.check;',
    expect: 'в строке leak стоит прибыль с заказа, а не выручка',
  },
  {
    /** часы снова превращаются в деньги целиком — «это же зарплата» */
    id: 'recovery-full',
    file: 'src/config/estimates.ts',
    from: 'export const RECOVERY: Range = { low: 0.3, high: 0.45 };',
    to: 'export const RECOVERY: Range = { low: 1, high: 1 };',
    expect: 'деньги за час равны ставке × доля реализуемости',
  },
  {
    /** обрезка вероятности снова стоит ДО размытия вилки → «118%» на экране */
    id: 'probability-clamp-before-blur',
    file: 'src/logic/estimate.ts',
    from: '      ? clampRange(around(refined.timesPerYear / 12), 0, 1)',
    to: '      ? around(Math.min(1, refined.timesPerYear / 12))',
    expect: 'вероятность не больше 100%',
  },
  {
    /** гард противоречивых ответов снят — страница снова считает что угодно */
    id: 'consistency-guard-off',
    file: 'src/logic/estimate.ts',
    from: '  return { ok: profitHigh >= PAYROLL_COVERAGE * payroll, profitHigh, payroll };',
    to: '  return { ok: true, profitHigh, payroll };',
    expect: 'гард ловит расклад, где прибыль не покрывает фонда оплаты',
  },
  {
    /** ручной труд снова не замечает объём заказов */
    id: 'volume-factor-flat',
    file: 'src/logic/estimate.ts',
    from: '  const volume = volumeSensitive ? volumeFactor(scale.leads) : 1;',
    to: '  const volume = 1;',
    expect: 'документы по заказу растут с потоком',
  },
  {
    /** кнопка снова рисуется при незаданном контакте — ссылка-обманка */
    id: 'cta-shown-without-contact',
    test: 'без заданного контакта адреса нет вовсе — ссылка в никуда хуже её отсутствия',
    file: 'src/logic/contact.ts',
    from: "  if (handle === '') return null;",
    to: "  if (handle === 'НИКОГДА') return null;",
    expect: 'без заданного контакта адреса нет вовсе',
  },
  {
    /** текст сообщения перестаёт кодироваться — ссылка рвётся тихо */
    id: 'cta-text-not-encoded',
    test: 'текст закодирован, и в адресе не остаётся сырых пробелов и решёток',
    file: 'src/logic/contact.ts',
    from: '?text=${encodeURIComponent(text)}`;',
    to: '?text=${text}`;',
    expect: 'текст закодирован',
  },
  {
    /** в первое сообщение уходят все строки, включая поглощённые */
    id: 'cta-sends-every-line',
    test: 'список пунктов ограничен',
    file: 'src/logic/contact.ts',
    from: '    .slice(0, CONTACT_SYMPTOMS_LIMIT)',
    to: '    .slice(0, 99)',
    expect: 'список пунктов ограничен',
  },
  {
    /** проба ревью P8: расклад расходится с картой — всё в одну ступень */
    id: 'landing-mix-all-self',
    file: 'src/logic/fix-mix.ts',
    test: 'числа в раскладе совпадают с тем, что нарисовано на карте',
    from: '    mix[node.fix]++;',
    to: '    mix.self++;',
    expect: 'расклад совпадает с картой',
  },
  {
    /** проба ревью P9: «задето участков» печатает не то число */
    id: 'landing-affected-wrong-number',
    file: 'src/landing/render.ts',
    test: 'строка «задето участков» называет ВСЕ задетые, а не одну ступень',
    from: 'esc(copy.affected(mix.total, layoutTree().nodes.length))',
    to: 'esc(copy.affected(mix.self, layoutTree().nodes.length))',
    expect: 'названы все задетые участки',
  },
  {
    /** проба ревью P12: полоски долей всегда во всю ширину */
    id: 'landing-share-always-full',
    file: 'src/landing/render.ts',
    test: 'полоска доли отражает расчёт, а не рисуется на всю ширину',
    from: '    const доля = fixShare(mix, kind);',
    to: '    const доля = 100;',
    expect: 'полоска доли отражает расчёт',
  },
  {
    /* 🔴 ПЕРЕПИСАНА: список пунктов сведён к четырём болям страницы, прежний
       шаблон целился в снятый `unknown-margin` и перестал находиться. */
    id: 'landing-symptoms-count-drift',
    file: 'src/landing/copy-landing.ts',
    test: 'пунктов ровно четыре — секция не заменяет полный диагност',
    from: "  'bus-factor',\n];",
    to: '];',
    expect: 'пунктов ровно четыре, и это те же боли, что на странице',
  },
  {
    /** проба ревью P14: английская подпись состояния всегда «calm» */
    id: 'landing-pain-label-flat',
    file: 'src/landing/copy-landing.ts',
    test: 'английская подпись участка называет его настоящее состояние',
    from: "  if (lang === 'en') return PAIN_EN[pain] ?? PAIN_EN[0]!;",
    to: "  if (lang === 'en') return PAIN_EN[0]!;",
    expect: 'подпись следует за состоянием',
  },
  {
    /** проба ревью P10: разговор начинается с «нужна разработка» */
    id: 'landing-fix-order-reversed',
    file: 'src/logic/fix-mix.ts',
    test: 'порядок ступеней ведёт от «сами» к «нужна разработка», а не наоборот',
    from: "export const FIX_ORDER: readonly FixKind[] = ['self', 'setup', 'build'];",
    to: "export const FIX_ORDER: readonly FixKind[] = ['build', 'setup', 'self'];",
    expect: 'порядок ступеней от «сами» к «разработке»',
  },
  {
    /** проба ревью P3-P7: английская строка подменена русской */
    id: 'landing-en-hint-russian',
    file: 'src/landing/copy-landing.ts',
    test: 'в английской разметке нет кириллицы — включая саму карту',
    from: "    hint: 'Nothing is sent: your browser does the maths.',",
    to: "    hint: 'Ничего не отправляется: считает ваш браузер.',",
    expect: 'английские строки панелей переведены',
  },
  {
    /** участки снова без имён: легенда исчезает */
    id: 'landing-legend-gone',
    file: 'src/landing/render.ts',
    test: 'каждый задетый участок назван в легенде словами',
    from: '  if (diagnosis.nodes.length === 0) return \'\';',
    to: '  return \'\';',
    expect: 'участки названы в легенде',
  },
  {
    /* 🔴 ОСИРОТЕЛА И ПЕРЕПИСАНА: целилась в подпись участка НА КАРТЕ, а та
       переехала строкой под карту — подписи ложились на соседние соты
       (снимки владельца). Шаблон перестал находиться, харнесс честно писал
       SKIPPED, но инвариант «выбранный участок назван» никто не стерёг. */
    id: 'picked-line-gone',
    file: 'src/landing/render.ts',
    from: "  if (!state.focus) return '';",
    to: "  if (state.focus) return '';",
    test: 'выбранный участок назван строкой под картой',
    expect: 'выбранный участок назван строкой под картой',
  },
  {
    /* строка под картой теряет роль участка: остаётся голое имя без объяснения.
       🔴 ПЕРЕПИСАНА: роль теперь берётся из переводов (`nodeRole`), а не из
       русского конфига напрямую — прежний шаблон перестал находиться. */
    id: 'picked-line-without-role',
    file: 'src/landing/render.ts',
    from: '  const роль = nodeRole(state.focus, state.lang);',
    to: "  const роль = '';",
    test: 'выбранный участок назван строкой под картой',
    expect: 'строка под картой объясняет, что делает участок',
  },
  {
    /* 🔴 ПЕРЕПИСАНА ВСЛЕД ЗА КНОПКОЙ: адрес диагноста теперь собирается с
       пробросом выбора и проходит через конструктор URL, который кодирует
       кавычку сам. Экранирование осталось единственной защитой на ДРУГОМ
       пути — у запасной дороги, туда и целимся. */
    id: 'landing-actions-unescaped',
    file: 'src/landing/render.ts',
    test: 'якорь запасной дороги экранируется',
    from: '`<a class="om-cta om-cta-quiet" href="${esc(contactHref)}">',
    to: '`<a class="om-cta om-cta-quiet" href="${contactHref}">',
    expect: 'якорь запасной дороги экранирован',
  },
  {
    /** карта снова выдаёт себя за одну картинку и прячет участки от диктора */
    id: 'landing-map-role-img',
    file: 'src/landing/render.ts',
    test: 'карта не выдаёт себя за одну картинку, скрывая участки',
    from: "`role=\"group\" aria-label=",
    to: "`role=\"img\" aria-label=",
    expect: 'карта не выдаёт себя за одну картинку',
  },
  {
    /** подписи зон снова берутся из русского конфига — английская страница врёт */
    id: 'landing-zone-title-ru-only',
    file: 'src/landing/copy-landing.ts',
    test: 'в английской разметке нет кириллицы — включая саму карту',
    from: "  if (lang === 'en') return ZONES_EN[id] ?? id;",
    to: '',
    expect: 'подписи зон переводятся',
  },
  {
    /** названия участков перестают переводиться */
    id: 'landing-node-title-ru-only',
    file: 'src/landing/copy-landing.ts',
    test: 'в английской разметке нет кириллицы — включая саму карту',
    from: "  if (lang === 'en') return NODES_EN[id] ?? id;",
    to: '',
    expect: 'названия участков переводятся',
  },
  {
    /** связи рисуются всегда — карта превращается в паутину */
    id: 'landing-edges-always-on',
    file: 'src/landing/render.ts',
    test: 'без выбранного участка связи не рисуются — иначе паутина',
    from: '  const связи = ветка\n    ? layout.edges',
    to: '  const связи = true\n    ? layout.edges',
    expect: 'связи только у выбранного участка',
  },
  {
    /** карта рисует только задетые узлы — остальной бизнес исчезает */
    id: 'landing-map-drops-calm-nodes',
    file: 'src/landing/render.ts',
    test: 'рисует все узлы дерева, а не подмножество',
    from: '  const соты = layout.nodes',
    to: '  const соты = layout.nodes.filter((n) => задето.has(n.id))',
    expect: 'на карте все узлы дерева',
  },
  {
    /** расклад считает не все задетые узлы — сумма перестаёт сходиться с картой */
    id: 'fixmix-counts-only-source',
    file: 'src/logic/fix-mix.ts',
    test: 'сумма ступеней равна числу задетых узлов — «прочих» не бывает',
    from: '  for (const n of diagnosis.nodes) {',
    to: '  for (const n of diagnosis.nodes.filter((x) => x.level === 0)) {',
    expect: 'расклад сходится с числом задетых узлов',
  },
  {
    /** узел посчитан в ступени, но не в итоге — доли поедут молча */
    id: 'fixmix-total-not-counted',
    file: 'src/logic/fix-mix.ts',
    from: '    mix[node.fix]++;\n    mix.total++;',
    to: '    mix[node.fix]++;',
    test: 'сумма ступеней равна числу задетых узлов — «прочих» не бывает',
    expect: 'итог считается вместе со ступенями',
  },
  {
    /** деление на ноль при пустом выборе — на экран уходит NaN% */
    id: 'fixshare-nan-on-empty',
    file: 'src/logic/fix-mix.ts',
    test: 'пустой выбор молчит, а не печатает NaN',
    from: '  if (mix.total === 0) return 0;',
    to: '',
    expect: 'пустой выбор не печатает NaN',
  },
  {
    /** подпись кнопки снова зашита мессенджерной, хотя открывается страница */
    id: 'cta-label-hardcoded',
    test: 'подпись не подменяется зашитой строкой',
    file: 'src/ui/ResultScreen.tsx',
    from: '            {cta.label}',
    to: '            {COPY.cta.button}',
    expect: 'подпись в разметке — та, что назвала цель, а не зашитая',
  },
  {
    /** в разметку уходит голый адрес вместо собранного логикой */
    id: 'cta-href-hardcoded',
    test: 'ветка «страница»: адрес и подпись взяты у цели',
    file: 'src/ui/ResultScreen.tsx',
    // 🔴 ОСИРОТЕЛА ПРИ СЛИЯНИИ (SKIPPED): в тег встал `onClick` воронки
    from: '<a className="cta" href={cta.href} target="_blank" rel="noopener noreferrer" onClick={() => track(\'contact\')}>',
    to: '<a className="cta" href={COPY.cta.siteUrl} target="_blank" rel="noopener noreferrer" onClick={() => track(\'contact\')}>',
    expect: 'в разметку уходит именно тот адрес, что собрала логика',
  },
  {
    /** снят noreferrer — адрес диагноста утекает принимающей стороне */
    id: 'cta-referrer-leaks',
    test: 'открывается в новой вкладке, без доступа к открывшей странице и без Referer',
    file: 'src/ui/ResultScreen.tsx',
    // шаблон привязан к основной кнопке: у ссылки на канал тот же `rel`, и
    // голый `rel="..."` стал неуникальным — харнесс честно дал бы SKIPPED
    from: 'href={cta.href} target="_blank" rel="noopener noreferrer"',
    to: 'href={cta.href} target="_blank" rel="noopener"',
    expect: 'открывается в новой вкладке, без доступа к открывшей странице и без Referer',
  },
  {
    /** заглушка перестала выводиться — под расчётом просто пусто */
    id: 'cta-nocontact-not-rendered',
    test: 'вместо кнопки человек видит объяснение, а не пустое место',
    file: 'src/ui/ResultScreen.tsx',
    from: '<p className="note muted">{COPY.cta.noContact}</p>',
    to: '<p className="note muted" />',
    expect: 'вместо кнопки человек видит объяснение, а не пустое место',
  },
  {
    /** переход в том же окне — расчёт человека стирается без возврата */
    id: 'cta-same-tab',
    test: 'открывается в новой вкладке, без доступа к открывшей странице и без Referer',
    file: 'src/ui/ResultScreen.tsx',
    // 🔴 ОСИРОТЕЛА ПРИ СЛИЯНИИ (SKIPPED): в тег встал `onClick` воронки
    from: '<a className="cta" href={cta.href} target="_blank" rel="noopener noreferrer" onClick={() => track(\'contact\')}>',
    to: '<a className="cta" href={cta.href} onClick={() => track(\'contact\')}>',
    expect: 'открывается в новой вкладке',
  },
  {
    /** расчёт снова уезжает в адресную строку, вопреки обещанию первого экрана */
    id: 'cta-calc-leaks-to-url',
    test: 'в адрес страницы не уезжает ни сумма, ни часы, ни список проблем',
    file: 'src/logic/contact.ts',
    from: "  url.searchParams.set('from', 'diagnost');",
    to: "  url.searchParams.set('from', 'diagnost');\n  url.searchParams.set('task', buildContactMessage(est, scale));",
    expect: 'в адрес страницы не уезжает ни сумма, ни список проблем',
  },
  {
    /** битый адрес снова роняет экран результата целиком */
    id: 'cta-url-unguarded',
    test: 'битый или чужой по схеме адрес гасит кнопку, а не роняет экран',
    file: 'src/logic/contact.ts',
    from: '  let url: URL;\n  try {\n    url = new URL(site);\n  } catch {\n    return null;\n  }',
    to: '  const url = new URL(site);',
    expect: 'битый или чужой по схеме адрес гасит кнопку, а не роняет экран',
  },
  {
    /** исполняемая схема в адресе кнопки */
    id: 'cta-scheme-unchecked',
    test: 'битый или чужой по схеме адрес гасит кнопку, а не роняет экран',
    file: 'src/logic/contact.ts',
    from: "  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;",
    to: '',
    expect: 'битый или чужой по схеме адрес гасит кнопку, а не роняет экран',
  },
  {
    /** чужой домен с нашим суффиксом: evilexample.com */
    id: 'cta-lookalike-domain',
    test: 'адрес страницы ведёт на наш домен и в конкретный раздел',
    file: 'src/config/copy.ts',
    from: "    siteUrl: 'https://example.com/#contact',",
    to: "    siteUrl: 'https://evilexample.com/#contact',",
    expect: 'адрес страницы ведёт на наш домен и в конкретный раздел',
  },
  {
    /** якорь есть, но ведёт не в раздел с формой */
    id: 'cta-anchor-anywhere',
    test: 'адрес страницы ведёт на наш домен и в конкретный раздел',
    file: 'src/config/copy.ts',
    from: "    siteUrl: 'https://example.com/#contact',",
    to: "    siteUrl: 'https://example.com/#zzz',",
    expect: 'адрес страницы ведёт на наш домен и в конкретный раздел',
  },
  {
    /** страница как канал отключена — под расчётом снова тупик */
    id: 'cta-site-channel-off',
    test: 'без мессенджера ведёт на страницу команды, а не в пустоту',
    file: 'src/logic/contact.ts',
    from: "  const site = rawSite.trim();\n  if (site === '') return null;",
    to: "  const site = rawSite.trim();\n  if (site !== '') return null;",
    expect: 'без мессенджера ведёт на страницу команды',
  },
  {
    /** заглушка на случай отсутствия обоих адресов стёрта в пустую */
    id: 'cta-nocontact-empty',
    test: 'заглушка на случай, когда не останется ни одного адреса, не пуста',
    file: 'src/config/copy.ts',
    from: "    noContact: 'Контакт для разбора появится здесь.',",
    to: "    noContact: '',",
    expect: 'заглушка на случай, когда не останется ни одного адреса, не пуста',
  },
  {
    /** ставка часа снова одна на любой размер компании */
    id: 'hourly-rate-flat',
    file: 'src/config/estimates.ts',
    from: '  { upTo: 40, rate: { low: 15, high: 20 } },',
    to: '  { upTo: 40, rate: { low: 10, high: 13 } },',
    expect: 'ставка часа растёт с размером компании',
  },
  {
    id: 'salesy-tone',
    file: 'src/config/copy.ts',
    from: "    button: 'Написать в Telegram',",
    to: "    button: 'Получить карту бесплатно прямо сейчас!',",
    expect: 'в текстах нет продающих штампов',
  },
  {
    id: 'robots-closed',
    file: 'public/robots.txt',
    from: 'Allow: /',
    to: 'Disallow: /',
    expect: 'robots не закрывает лид-магнит от индексации',
  },
  {
    id: 'progress-role-off',
    file: 'src/Diagnostic.tsx',
    // шаблон включает соседнюю строку: голое `role="progressbar"` встречается
    // ещё и в комментарии рядом, и мутация уходила туда
    from: 'className="progress"\n          role="progressbar"',
    to: 'className="progress"',
    expect: 'индикатор шага объявляет роль',
  },
  {
    id: 'packer-names-public',
    file: 'tools/pack-deploy.mjs',
    from: "const INCLUDE_DIRS = ['src', 'public'];",
    to: "const INCLUDE_DIRS = ['src'];",
    expect: 'деплой-бандл берёт public каталогом',
  },
  {
    id: 'persistence-guard-off',
    file: 'src/guard.test.ts',
    from: "['localStorage', /\\blocalStorage\\s*[.[]/],",
    to: "['localStorage', /НИКОГДАНЕВСТРЕТИТСЯ/],",
    expect: 'замок на хранилища видит реальные вызовы',
  },
  /*
   * СТАВКА ЧАСА ПО РЫНКУ, А НЕ ПО КУРСУ. Каждая мутация возвращает свой кусок
   * прежнего поведения — «курс переводит и уровень оплаты труда тоже».
   */
  {
    id: 'market-rate-ignored',
    file: 'src/config/estimates.ts',
    from: '  const own = currency.hourly;\n  if (own) {',
    to: '  const own = undefined;\n  if (own) {',
    expect: 'ставка рынка берётся из своей таблицы, а не курсом',
  },
  {
    id: 'market-rate-doubled-by-fx',
    file: 'src/config/estimates.ts',
    from: '    return (own.find((t) => employees <= t.upTo) ?? own[own.length - 1]!).rate;',
    to: '    const r = (own.find((t) => employees <= t.upTo) ?? own[own.length - 1]!).rate;\n    return { low: r.low * currency.perBase, high: r.high * currency.perBase };',
    expect: 'к собственной ставке рынка курс НЕ применяется',
  },
  {
    id: 'payroll-uses-base-rate',
    file: 'src/logic/estimate.ts',
    from: '  return scale.employees * CAPACITY.hoursPerEmployeeMonth * hourlyCostIn(scale.employees, scale.currency).low;',
    to: '  return scale.employees * CAPACITY.hoursPerEmployeeMonth * hourlyCostIn(scale.employees, scale.currency).low * scale.currency.perBase;',
    expect: 'гард согласованности судит по той же ставке, что печатается в строках',
  },
  /*
   * ВТОРОЙ КАДР КАРТЫ. Дефект, ради которого эти замки заведены, был чисто
   * экранным: тесты зеленели, разметка валидна, а «как может быть» читался как
   * выключенная карта. Каждая мутация ниже возвращает свою часть той пустоты.
   */
  {
    id: 'mend-not-marked',
    file: 'src/ui/HoneycombTree.tsx',
    from: "              mend ? 'mend' : '',",
    to: "              '',",
    expect: 'меняющиеся участки выделены во втором кадре',
  },
  {
    id: 'mend-mark-same-as-calm',
    file: 'src/ui/HoneycombTree.tsx',
    from: "export const MEND_MARK = '✓';",
    to: "export const MEND_MARK = '·';",
    expect: 'знак «станет спокойно» отличается от знака покоя',
  },
  {
    id: 'mend-label-plain-calm',
    file: 'src/ui/HoneycombTree.tsx',
    from: "sick && hit ? style.label : mend ? COPY.result.nodeMendLabel : 'спокойно'",
    to: "sick && hit ? style.label : 'спокойно'",
    expect: 'ступень во втором кадре названа «станет спокойно»',
  },
  /*
   * Счётчик зоны считается В ДВУХ местах — на подложке карты и в списке под ней
   * (на узком экране виден только список). Одна мутация на оба места лгала бы:
   * пока цел второй, замок краснеет и «защита» выглядит доказанной.
   */
  {
    id: 'zone-counters-map-zeroed',
    file: 'src/ui/HoneycombTree.tsx',
    from: '            const hits = sick || mending ? zoneHits.get(z.id) ?? 0 : 0;\n            const active = namedNode?.zone === z.id;',
    to: '            const hits = sick ? zoneHits.get(z.id) ?? 0 : 0;\n            const active = namedNode?.zone === z.id;',
    expect: 'подложки зон на карте помечены и во втором кадре',
  },
  {
    id: 'zone-counters-legend-zeroed',
    file: 'src/ui/HoneycombTree.tsx',
    from: '          const hits = sick || mending ? zoneHits.get(z.id) ?? 0 : 0;\n          return (',
    to: '          const hits = sick ? zoneHits.get(z.id) ?? 0 : 0;\n          return (',
    expect: 'список зон под картой не обнуляется во втором кадре',
  },
  {
    id: 'mending-without-symptoms',
    file: 'src/ui/HoneycombTree.tsx',
    from: '  const mending = !sick && diagnosis.nodes.length > 0;',
    to: '  const mending = !sick;',
    expect: 'без симптомов второго кадра нет — выделять нечего',
  },
  {
    id: 'legend-lies-in-healthy',
    file: 'src/ui/HoneycombTree.tsx',
    from: '  const mend = mode === \'healthy\';',
    to: '  const mend = false;',
    expect: 'перечень второго кадра не называет участки теряющими',
  },
  {
    id: 'healthy-worth-invents-number',
    file: 'src/config/copy.ts',
    from: "      return money && hours ? `${money} и ${hours} в месяц` : money ? `${money} в месяц` : hours ? `${hours} в месяц` : null;",
    to: "      return money && hours ? `${money} и ${hours} в месяц` : money ? `${money} в месяц` : hours ? `${hours} в месяц` : '0 в месяц';",
    expect: 'нечего назвать — строка молчит, а не печатает пустое число',
  },
  {
    id: 'hours-without-unit',
    file: 'src/config/copy.ts',
    from: '      const hours = hoursRange === null ? null : `${hoursRange} ${hoursWord(hoursRange)}`;',
    to: '      const hours = hoursRange;',
    expect: 'часы выходят на экран с единицей измерения, а не голым диапазоном',
  },
  {
    /* подписи зон возвращаются НА карту — то самое наслоение, которое владелец
       показал скриншотом, а замок на кегль 9 не видел.
       🔴 ПЕРЕПИСАНА: подписи убраны с карты совсем, целимся в это свойство. */
    id: 'zone-labels-back-on-map',
    file: 'src/landing/render.ts',
    from: "    .map((z) => `<circle class=\"om-zone${z.id === зонаАктивного ? ' on' : ''}\" ` +",
    to: "    .map((z) => `<text class=\"om-zone-title\" x=\"0\" y=\"0\">${esc(zoneTitle(z.id, state.lang))}</text>` + `<circle class=\"om-zone${z.id === зонаАктивного ? ' on' : ''}\" ` +",
    test: 'на карте нет подписей — только знаки состояния внутри сот',
    expect: 'на карте нет подписей зон',
  },
  {
    /* список под картой показывает только задетые зоны — остальные теряют имена.
       🔴 ПЕРЕПИСАНА: имя зоны стало кнопкой (связь «пятно ↔ имя»), прежний
       шаблон целился в старую разметку строки. */
    id: 'zone-list-only-touched',
    file: 'src/landing/render.ts',
    from: "        `<li class=\"om-zone-item${горит > 0 ? ' touched' : ''}${активна ? ' on' : ''}\">` +",
    to: "        (горит === 0 ? '' : `<li class=\"om-zone-item touched${активна ? ' on' : ''}\">`) +",
    test: 'список зон под картой называет ВСЕ зоны, а не только задетые',
    expect: 'список зон не прячет незадетые',
  },
  {
    // счётчик в списке считает ВСЕ узлы зоны, а не задетые: список и карта
    // начинают рассказывать разное
    id: 'zone-count-counts-all',
    file: 'src/landing/render.ts',
    from: '      const горит = свои.filter((n) => задето.has(n.id)).length;',
    to: '      const горит = свои.length;',
    test: 'счётчик зоны в списке сходится с горящими сотами на карте',
    expect: 'счётчик зоны считает задетое, а не всё подряд',
  },
  {
    // разбор адреса перестаёт отличать свой slug от чужого: ссылка из старого
    // ролика начинает отмечать несуществующую боль
    id: 'link-takes-any-slug',
    file: 'src/logic/deep-link.ts',
    from: '    if (знаетБоль(id) && !pains.includes(id)) pains.push(id);',
    to: '    if (!pains.includes(id)) pains.push(id);',
    test: 'молча отбрасывает неизвестное и не роняет остальное',
    expect: 'чужой slug не отмечает несуществующую боль',
  },
  {
    // дубликат в адресе снова отмечает дважды
    id: 'link-keeps-duplicates',
    file: 'src/logic/deep-link.ts',
    from: '    if (знаетБоль(id) && !pains.includes(id)) pains.push(id);',
    to: '    if (знаетБоль(id)) pains.push(id);',
    test: 'дубликат в адресе не отмечает дважды',
    expect: 'дубликат в адресе схлопывается',
  },
  {
    // схема адреса больше не проверяется: `javascript:` доезжает до href
    id: 'link-any-scheme',
    file: 'src/logic/deep-link.ts',
    from: "  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';",
    to: "  if (url.protocol === 'nonexistent:') return '';",
    test: 'чужая схема отбрасывается целиком',
    expect: 'кнопка ведёт только по http(s)',
  },
  {
    // пустой выбор снова тащит хвост в адрес
    id: 'link-empty-tail',
    file: 'src/logic/deep-link.ts',
    from: "  if (годные.length > 0) params.set('pain', годные.join(SEP));",
    to: "  params.set('pain', годные.join(SEP));",
    test: 'пустой выбор даёт пустую строку, а не хвост без значения',
    expect: 'пустой выбор не оставляет хвоста',
  },
  {
    // счёт зон считается по списку выбранных болей, а не по задетым участкам —
    // строка начинает расходиться с картой
    id: 'summary-zones-off',
    file: 'src/landing/render.ts',
    from: '    const зона = nodeById(n.nodeId)?.zone;\n    if (зона) зоны.add(зона);',
    to: '    зоны.add(n.nodeId);',
    test: 'одна боль: её слова и охват — числа сходятся с картой',
    expect: 'охват в строке сходится с картой',
  },
  {
    // кнопка не замечает выбора и всегда зовёт на «полную диагностику»
    id: 'cta-never-changes',
    file: 'src/landing/render.ts',
    from: '  const надпись =\n    state.picked.length >= 2 ? copy.ctaMap : state.picked.length === 1 ? copy.ctaDeep : copy.ctaFull;',
    to: '  const надпись = copy.ctaFull;',
    test: 'две и больше — человек собрал картину, ему предлагают её забрать',
    expect: 'кнопка меняется вместе с выбором',
  },
  {
    // склонение отключено: «задето 9 участок»
    id: 'plural-single-form',
    file: 'src/landing/copy-landing.ts',
    from: '  if (десять === 1) return formsRu[0];',
    to: '  if (десять === 1 && n === 0) return formsRu[0];',
    test: 'русские формы согласованы с числом',
    expect: 'формы согласованы с числом',
  },
  {
    // ступени крупных чисел нет: всё, что больше тысячи, снова уезжает в «k»
    id: 'compact-thousands-only',
    file: 'src/logic/format.ts',
    from: "    if (показ < 1000) return `${String(показ).replace('.', ',')}${суффикс}`;",
    to: "    if (true) return `${String(показ).replace('.', ',')}${суффикс}`;",
    test: 'перед суффиксом никогда не стоит число в тысячу и больше',
    expect: 'перед суффиксом никогда не стоит число в тысячу и больше',
  },
  {
    // ступени миллионов нет по имени: крупное число зовётся тысячами
    id: 'million-called-thousand',
    file: 'src/logic/format.ts',
    from: "    [1e6, 'M'],",
    to: "    [1e6, 'k'],",
    test: 'миллионы пишутся миллионами, а не тысячами тысяч',
    expect: 'миллионы пишутся миллионами, а не тысячами тысяч',
  },
  {
    // суффикс схлопывается всегда: «425k–1M» превращается в ложное «425–1M»
    id: 'suffix-collapse-always',
    file: 'src/logic/format.ts',
    from: "  const общийСуффикс = suffixOf(low) !== '' && suffixOf(low) === suffixOf(high);",
    to: '  const общийСуффикс = true;',
    test: 'суффикс тысяч схлопывается только когда он общий',
    expect: 'суффикс тысяч схлопывается только когда он общий',
  },  {
    // приглашение подменено публичным адресом канала — атрибуция «diagnost» слепнет
    id: 'channel-url-public',
    file: 'src/config/copy.ts',
    from: "    url: 'https://t.me/+INVITE_CODE',",
    to: "    url: 'https://t.me/example_channel',",
    test: 'адрес канала — ровно именная ссылка-приглашение',
    expect: 'адрес канала — ровно именная ссылка-приглашение',
  },
  {
    // к адресу канала дописана метка: обещание «ничего не отправляется» нарушено
    id: 'channel-url-query',
    file: 'src/ui/ResultScreen.tsx',
    from: '<a className="channel-link" href={COPY.channel.url} target="_blank"',
    to: '<a className="channel-link" href={`${COPY.channel.url}?from=diagnost`} target="_blank"',
    test: 'в адресе канала нет ни параметров, ни якоря',
    expect: 'в адресе канала нет ни параметров, ни якоря',
  },
  {
    // подпись ссылки пропала — ссылки на канал на экране нет
    id: 'channel-not-rendered',
    file: 'src/ui/ResultScreen.tsx',
    from: '          {COPY.channel.button}\n',
    to: '',
    test: 'ссылка на канал есть на экране результата, с подписью и пояснением',
    expect: 'ссылка на канал есть на экране результата',
  },
  {
    // пояснение к ссылке пропало: голая кнопка «Читать канал» без контекста
    id: 'channel-lead-dropped',
    file: 'src/ui/ResultScreen.tsx',
    from: '        <span>{COPY.channel.lead}</span>\n',
    to: '',
    test: 'ссылка на канал есть на экране результата, с подписью и пояснением',
    expect: 'пояснение к ссылке на канал на месте',
  },
  {
    // переход в том же окне стирает расчёт
    id: 'channel-same-tab',
    file: 'src/ui/ResultScreen.tsx',
    from: 'href={COPY.channel.url} target="_blank" rel="noopener noreferrer"',
    to: 'href={COPY.channel.url} rel="noopener noreferrer"',
    test: 'открывается в новой вкладке и без доступа к открывшей странице',
    expect: 'канал открывается в новой вкладке',
  },
  {
    // без noopener открытая вкладка получает доступ к этой
    id: 'channel-no-noopener',
    file: 'src/ui/ResultScreen.tsx',
    from: 'href={COPY.channel.url} target="_blank" rel="noopener noreferrer"',
    to: 'href={COPY.channel.url} target="_blank" rel="noreferrer"',
    test: 'открывается в новой вкладке и без доступа к открывшей странице',
    expect: 'канал открывается без доступа к открывшей странице',
  },
  {
    // без noreferrer в t.me уходит Referer со страницы расчёта
    id: 'channel-referrer-leaks',
    file: 'src/ui/ResultScreen.tsx',
    from: 'href={COPY.channel.url} target="_blank" rel="noopener noreferrer"',
    to: 'href={COPY.channel.url} target="_blank" rel="noopener"',
    test: 'открывается в новой вкладке и без доступа к открывшей странице',
    expect: 'канал открывается без Referer',
  },
  {
    // ссылка на канал оделась основной кнопкой и спорит с ней
    id: 'channel-dressed-as-cta',
    file: 'src/ui/ResultScreen.tsx',
    from: '<a className="channel-link" href',
    to: '<a className="cta channel-link" href',
    test: 'ссылка вторична: не несёт класса основной кнопки и стоит после неё',
    expect: 'ссылка на канал вторична',
  },
  /*
   * РАСХОЖДЕНИЕ В ОТВЕТАХ — НАХОДКА, А НЕ СТЕНА (24.09). Жалоба владельца: экран
   * отказа считать получали 310 раскладов из 625. Каждая точка применения —
   * своим замком. Мутации M1–M7 — те, что пережили первую редакцию замка на
   * аудите: они здесь, чтобы слепота не вернулась.
   */
  {
    // 🔴 ОСИРОТЕЛА ПРИ СЛИЯНИИ (SKIPPED): между `<>` и приговором встала
    // печатная шапка. Якорь — на шапке, первой строке экрана.
    id: 'gap-wall-back',
    file: 'src/ui/ResultScreen.tsx',
    from: '  return (\n    <>\n      <PrintHead scale={scale} date={printDate} />',
    to: '  if (!consistency.ok) return <></>;\n  return (\n    <>\n      <PrintHead scale={scale} date={printDate} />',
    expect: 'на любом раскладе есть число и карта',
    test: 'на КАЖДОМ раскладе сетки экран показывает число и карту',
  },
  {
    id: 'gap-block-off',
    file: 'src/ui/ResultScreen.tsx',
    from: '{showsGap(scale) && <GapFinding',
    to: '{false && <GapFinding',
    expect: 'блок расхождения там, где ответы не сходятся',
    test: 'блок расхождения стоит ровно там, где ответы не сходятся, — в трёх валютах, с верными суммами по местам',
  },
  {
    /** M1 аудита: «поправить» ведёт на рестарт */
    id: 'gap-fix-restarts',
    file: 'src/ui/ResultScreen.tsx',
    from: 'onFix={onBackToScale}',
    to: 'onFix={onRestart}',
    expect: 'экран передаёт onBackToScale',
    test: 'экран передаёт в блок onBackToScale, а не рестарт',
  },
  {
    /** M1 аудита, вторая точка: кнопка внутри блока не зовёт onFix */
    id: 'gap-button-noop',
    file: 'src/ui/ResultScreen.tsx',
    from: '<button type="button" className="gap-fix" onClick={onFix}>',
    to: '<button type="button" className="gap-fix" onClick={() => {}}>',
    expect: 'кнопка ведёт на масштаб',
    test: 'кнопка «Поправить ответы» ведёт на масштаб, а не на рестарт',
  },
  {
    /** M2 аудита: главное число пустое при расхождении */
    id: 'gap-hero-empty',
    file: 'src/ui/ResultScreen.tsx',
    from: '            {heroMoney}\n',
    to: "            {consistency.ok ? heroMoney : ''}\n",
    expect: 'число на месте',
    test: 'на КАЖДОМ раскладе сетки экран показывает число и карту',
  },
  {
    /** M3 аудита: прибыль и фонд переставлены местами */
    id: 'gap-sums-swapped',
    file: 'src/ui/ResultScreen.tsx',
    from: '          formatMoney(consistency.profitHigh, scale.currency),\n          formatMoney(consistency.payroll, scale.currency),',
    to: '          formatMoney(consistency.payroll, scale.currency),\n          formatMoney(consistency.profitHigh, scale.currency),',
    expect: 'суммы по местам',
    test: 'блок расхождения стоит ровно там, где ответы не сходятся, — в трёх валютах, с верными суммами по местам',
  },
  {
    /** M4 аудита: блок в разметке, но спрятан */
    id: 'gap-hidden',
    file: 'src/ui/ResultScreen.tsx',
    from: '<section className="gap" aria-labelledby="gap-title">',
    to: '<section className="gap" aria-labelledby="gap-title" hidden>',
    expect: 'ничего не спрятано',
    test: 'на КАЖДОМ раскладе сетки экран показывает число и карту',
  },
  /*
   * M5 «подсказка всегда в долларах» и M6 «пропало объяснение разрыва» СНЯТЫ
   * 24.09 вместе с тем, что они стерегли: подсказка на экране масштаба больше
   * не несёт сумм (две строки, UX-аудит), а абзац `gapMeaning` удалён — он
   * спорил с рамкой роста и звучал приговором. Мутировать нечего; суммы блока
   * на экране результата по-прежнему стережёт `gap-sums-swapped`.
   */
  {
    /** M7 аудита: панель кнопок спрятана стилем */
    id: 'scale-dock-hidden',
    file: 'src/ui/ScaleScreen.tsx',
    from: '      <div className="dock">',
    to: '      <div className="dock" style={gap ? { display: \'none\' } : undefined}>',
    expect: 'кнопка дальше видна',
    test: 'появляется только при расхождении и только когда разрешено местом; кнопка дальше открыта всегда',
  },
  {
    id: 'scale-next-blocked',
    file: 'src/ui/ScaleScreen.tsx',
    from: '<button type="button" className="go" onClick={onNext}>',
    to: '<button type="button" className="go" onClick={onNext} disabled={gap}>',
    expect: 'кнопка дальше открыта всегда',
    test: 'появляется только при расхождении и только когда разрешено местом; кнопка дальше открыта всегда',
  },
  {
    id: 'scale-note-off',
    file: 'src/ui/ScaleScreen.tsx',
    from: "    kind === 'gap' ? (",
    to: '    false ? (',
    expect: 'подсказка при расхождении',
    test: 'появляется только при расхождении и только когда разрешено местом; кнопка дальше открыта всегда',
  },
  {
    /** развёрнута 24.09: рамку роста снова прячут при расхождении */
    id: 'gap-growth-hidden',
    file: 'src/ui/ResultScreen.tsx',
    from: '{!est.belowStep && est.money.high > 0 && (',
    to: '{consistency.ok && !est.belowStep && est.money.high > 0 && (',
    expect: 'рамка роста на месте и при расхождении',
    test: 'при расхождении рамка роста на месте — блок ей больше не противоречит',
  },
  {
    /** главный дефект первой редакции: потолок снова по одной прибыли → «267 часов дешевле $100» */
    id: 'money-base-profit-only',
    file: 'src/logic/estimate.ts',
    from: '  return c.ok ? c.profitHigh : Math.max(c.profitHigh, c.payroll);',
    to: '  return c.profitHigh;',
    expect: 'нет среза глубже, чем на согласованных',
    test: 'нет «0–…» в числе и нет среза «предел» глубже, чем на согласованных',
  },
  {
    /** потолок снят совсем на расходящихся → «829% денег компании» у микро */
    id: 'money-base-unbounded',
    file: 'src/logic/estimate.ts',
    from: '  return c.ok ? c.profitHigh : Math.max(c.profitHigh, c.payroll);',
    to: '  return c.ok ? c.profitHigh : Infinity;',
    /* на текущем конфиге срез на расходящихся недостижим (итог там ≤ ~0,4
       фонда) — поэтому ловит замок подписи, где порог опущен правкой конфига */
    expect: 'основа среза конечна и на расходящихся',
    test: 'подпись среза: «предел вашей прибыли» на согласованных, «предел размера компании» на расходящихся',
  },
  {
    /** виновник называется без проверки, что его смена что-то чинит */
    id: 'culprit-everyone',
    file: 'src/logic/scale-answers.ts',
    from: '    return neighbours.some((p) => p !== undefined && consistencyOf({ ...scale, [id]: valueOf(p) }).ok);',
    to: '    return neighbours.some((p) => p !== undefined);',
    expect: 'назван только тот, кто чинит',
    test: 'назван первый вопрос, смена которого на СОСЕДНИЙ пресет снимает расхождение; нет такого — null',
  },
  {
    /** разрыв теряется по дороге к команде */
    id: 'contact-drops-gap',
    file: 'src/logic/contact.ts',
    from: "  const разрыв = !showsGap(scale) ? '' :",
    to: "  const разрыв = true ? '' :",
    expect: 'сообщение несёт разрыв',
    test: 'несёт разрыв, когда он показан на экране, и молчит о нём иначе',
  },
  // ── UX-аудит 24.09: одиночка, один виновник, «до $X», подсказка, часы ──────
  {
    /** одиночке снова показывают «команда стоит $3,4k» */
    id: 'solo-gap-shown',
    file: 'src/logic/scale-answers.ts',
    from: '  return !consistencyOf(scale).ok && scale.employees > SOLO_EMPLOYEES;',
    to: '  return !consistencyOf(scale).ok;',
    expect: 'одиночке разрыв не показывается',
    test: 'одиночке разрыв не показывается нигде, хотя ответы расходятся',
  },
  {
    /** порог одиночки съехал на «3–5» — блок пропал у тех, кому он нужен */
    id: 'solo-threshold-wide',
    file: 'src/logic/scale-answers.ts',
    from: "const SOLO_EMPLOYEES = SCALE_QUESTIONS.find((q) => q.id === 'employees')!.presets[0]!.value;",
    to: "const SOLO_EMPLOYEES = SCALE_QUESTIONS.find((q) => q.id === 'employees')!.presets[1]!.value;",
    expect: 'одиночка — только «1–2»',
    test: 'блок расхождения стоит ровно там, где ответы не сходятся, — в трёх валютах, с верными суммами по местам',
  },
  {
    /** виновник выбирается с конца порядка — «проверьте число людей» первым */
    id: 'culprit-order-reversed',
    file: 'src/logic/scale-answers.ts',
    from: '  return CULPRIT_ORDER.find(fixes) ?? null;',
    to: '  return [...CULPRIT_ORDER].reverse().find(fixes) ?? null;',
    expect: 'один виновник по порядку',
    test: 'назван первый вопрос, смена которого на СОСЕДНИЙ пресет снимает расхождение; нет такого — null',
  },
  {
    /** без виновника подсказка обрывается на «проверьте .» */
    id: 'gap-hint-no-fallback',
    file: 'src/config/copy.ts',
    from: "из новых заявок, проверьте ${culprit ?? 'ответы о масштабе'}.",
    to: "из новых заявок, проверьте ${culprit ?? ''}.",
    expect: 'без виновника — «ответы о масштабе»',
    test: 'блок расхождения стоит ровно там, где ответы не сходятся, — в трёх валютах, с верными суммами по местам',
  },
  {
    id: 'gap-note-no-fallback',
    file: 'src/config/copy.ts',
    from: "Если нет, проверьте ${culprit ?? 'ответы о масштабе'}.",
    to: "Если нет, проверьте ${culprit ?? ''}.",
    expect: 'без виновника — «ответы о масштабе»',
    test: 'подсказка короткая: без сумм, одно место для проверки',
  },
  {
    /** «команда из 21 человек» */
    id: 'gap-body-case',
    file: 'src/config/copy.ts',
    from: "команда из ${employees} ${plural(employees, 'человека', 'человек', 'человек')}",
    to: 'команда из ${employees} человек',
    expect: '«из N человек» по падежу',
    test: '«из N человек» — в родительном падеже при любом N',
  },
  {
    /** «$0–200» возвращается в приговор */
    id: 'verdict-zero-back',
    file: 'src/logic/verdict-money.ts',
    from: '  if (range.low <= 0 && range.high > 0) return COPY.result.upTo(formatMoney(range.high, currency));',
    to: '  if (false) return COPY.result.upTo(formatMoney(range.high, currency));',
    expect: '«до X» вместо «0–X»',
    test: 'нижний ноль не выходит на экран и в сообщение: «до X», одинаково в обоих местах',
  },
  {
    /** сообщение команде считает сумму своим маршрутом — расходится с экраном */
    id: 'contact-own-money',
    file: 'src/logic/contact.ts',
    from: '  const сумма = verdictMoney(est);',
    to: '  const сумма = `${est.currency.symbol}${est.moneyRounded.low}–${est.moneyRounded.high}`;',
    expect: 'экран и сообщение говорят одно',
    test: 'нижний ноль не выходит на экран и в сообщение: «до X», одинаково в обоих местах',
  },
  {
    /** шапка экрана снова своим маршрутом */
    id: 'hero-own-money',
    file: 'src/ui/ResultScreen.tsx',
    from: '  const heroMoney = verdictMoney(est);',
    to: '  const heroMoney = est.belowStep ? verdictMoney(est) : `${est.currency.symbol}${est.moneyRounded.low}–${est.moneyRounded.high}`;',
    expect: 'шапка — «до X»',
    test: 'экран результата показывает «до X» там, где низ округлился в ноль',
  },
  {
    /** «12–22 рабочих часов» */
    id: 'hours-word-fixed',
    file: 'src/config/copy.ts',
    from: "  return plural(high, 'рабочий час', 'рабочих часа', 'рабочих часов');",
    to: "  return 'рабочих часов';",
    expect: 'слово часа по верхней границе',
    test: '«час» согласован с верхней границей диапазона',
  },
  {
    /** подсказка остаётся под нижней панелью */
    id: 'note-reveal-never',
    file: 'src/ui/ScaleScreen.tsx',
    from: '  return noteBottom > limit ? noteBottom - limit : 0;',
    to: '  return 0;',
    expect: 'подсказка подводится над панелью',
    test: 'подсказка подводится над нижней панелью ровно настолько, насколько её закрывает',
  },
  {
    /** после правки строка «Теперь сходится» не появляется */
    id: 'note-fixed-never',
    file: 'src/ui/ScaleScreen.tsx',
    from: "  return hadGap ? 'fixed' : null;",
    to: '  return null;',
    expect: '«Теперь сходится» после правки',
    test: 'после правки — одна строка «Теперь сходится», и только если расхождение было',
  },
  // ── платная ступень и PDF (решение владельца 2026-09-24) ──────────────────
  {
    /** пустая цена больше не гасит строку → «Полная карта процессов — .» */
    id: 'offer-empty-price-draws',
    file: 'src/ui/OfferBlock.tsx',
    from: "  if (price === '') return null;",
    to: "  if (false) return null;",
    expect: 'пустая цена — строки нет',
    test: 'пустая цена — строки нет в компоненте',
  },
  {
    /** компонент перестал рисовать строку даже с ценой */
    id: 'offer-line-never',
    file: 'src/ui/OfferBlock.tsx',
    from: '  if (offer === null) return null;',
    to: '  if (true) return null;',
    expect: 'с ценой строка есть',
    test: 'с ценой строка есть: цена, и без адреса — без ссылки',
  },
  {
    /** любая схема становится ссылкой — `javascript:` в href */
    id: 'offer-any-scheme',
    file: 'src/ui/OfferBlock.tsx',
    from: "      if (url.protocol === 'https:' || url.protocol === 'http:') href = url.toString();",
    to: '      href = url.toString();',
    expect: 'ссылка только на http(s)',
    test: 'ссылка рисуется только на http(s)-адрес и ведёт ровно туда',
  },
  {
    /** второй конъюнкт схемы: http-адрес молча теряет ссылку */
    id: 'offer-https-only',
    file: 'src/ui/OfferBlock.tsx',
    from: "      if (url.protocol === 'https:' || url.protocol === 'http:') href = url.toString();",
    to: "      if (url.protocol === 'https:') href = url.toString();",
    expect: 'http тоже ссылка',
    test: 'ссылка рисуется только на http(s)-адрес и ведёт ровно туда',
  },
  {
    /** пробелы вместо цены считаются ценой */
    id: 'offer-price-untrimmed',
    file: 'src/ui/OfferBlock.tsx',
    from: '  const price = config.price.trim();',
    to: '  const price = config.price;',
    expect: 'пробелы — не цена',
    test: 'пустая цена — строки нет в компоненте',
  },
  /*
   * ⚠ ЭКВИВАЛЕНТНЫЙ МУТАНТ, в набор не внесён: `if (raw !== '')` → `if (true)`.
   * `new URL('')` бросает, `catch` даёт тот же `href = null` — поведение не
   * меняется, и подгонять под него тест значило бы стеречь написание, а не смысл.
   */
  {
    /** строку забыли вставить в экран */
    id: 'offer-not-on-screen',
    file: 'src/ui/ResultScreen.tsx',
    from: '        <OfferLine />',
    to: '',
    expect: 'строка стоит в блоке разбора',
    test: 'с заданной ценой стоит в блоке разбора, под его кнопкой',
  },
  {
    /** кнопка PDF ничего не делает */
    id: 'pdf-click-noop',
    file: 'src/ui/OfferBlock.tsx',
    from: 'onClick={() => onPrint()}',
    to: 'onClick={() => {}}',
    expect: 'кнопка зовёт печать',
    test: 'кнопка зовёт печать, переданную снаружи',
  },
  {
    /** по умолчанию кнопка не открывает окно печати */
    id: 'pdf-default-noop',
    file: 'src/ui/OfferBlock.tsx',
    from: "typeof window.print === 'function') window.print();",
    to: "typeof window.print === 'function') void 0;",
    expect: 'без подмены зовёт окно печати',
    test: 'без подмены кнопка зовёт окно печати браузера',
  },
  {
    /** кнопку PDF забыли вставить в экран */
    id: 'pdf-not-on-screen',
    file: 'src/ui/ResultScreen.tsx',
    from: '      <PdfButton />',
    to: '',
    expect: 'кнопка PDF на экране',
    test: 'кнопка и печатная подпись стоят на экране результата',
  },
  {
    /** нижняя панель уезжает на бумагу */
    id: 'print-dock-shown',
    file: 'src/print.css',
    from: '  .opsdx .dock,\n  .opsdx .grain,',
    to: '  .opsdx .grain,',
    expect: 'печать прячет .dock',
    test: 'на печати спрятаны нижняя панель, кнопки и сама кнопка PDF',
  },
  {
    /** карта режется между листами */
    id: 'print-map-splits',
    file: 'src/print.css',
    from: '  .opsdx .map,\n  .opsdx .verdict,',
    to: '  .opsdx .verdict,',
    expect: 'карта не режется поперёк страницы',
    test: 'карта и шаги не режутся поперёк страницы',
  },
  {
    /** стили печати не подключены к странице */
    id: 'print-css-unplugged',
    file: 'src/Diagnostic.tsx',
    from: "import './print.css';",
    to: '',
    expect: 'print.css подключён',
    test: 'стили печати подключены к странице',
  },
  {
    /** недоигранный каскад печатается бледным */
    id: 'print-cascade-pale',
    file: 'src/print.css',
    from: '  .opsdx .hx-in.cascade,\n  .opsdx .hx-in.cascade.lit,',
    to: '  .opsdx .hx-in.cascade.lit,',
    expect: 'каскад на печати в конечном кадре',
    test: 'недоигранный каскад не печатается бледным',
  },
  // ── UX-аудит хвоста экрана и печатного листа (2026-09-24) ─────────────────
  {
    /** выжившая мутация аудита: строка оффера теряет noreferrer */
    id: 'ux-offer-noreferrer',
    file: 'src/ui/OfferBlock.tsx',
    from: `rel="noopener noreferrer" onClick={() => track('offer')}`,
    to: `rel="noopener" onClick={() => track('offer')}`,
    expect: 'у строки оффера noreferrer',
    test: 'открывается в новой вкладке, без доступа к странице и без Referer',
  },
  {
    /** на бумаге снова нет адреса разбора */
    id: 'ux-print-contact-gone',
    file: 'src/ui/ResultScreen.tsx',
    from: '<p className="print-only print-contact">{COPY.pdf.contact(ctaAddress(cta))}</p>',
    to: '',
    expect: 'адрес разбора на бумаге',
    test: 'на экране результата стоит печатная строка с адресом, и она видна на бумаге',
  },
  {
    /** строка адреса есть, но уходит с печати */
    id: 'ux-print-contact-hidden',
    file: 'src/ui/ResultScreen.tsx',
    from: '<p className="print-only print-contact">',
    to: '<p className="no-print print-contact">',
    expect: 'адрес разбора виден на бумаге',
    test: 'на экране результата стоит печатная строка с адресом, и она видна на бумаге',
  },
  {
    /** в адрес на бумаге протекает метка ?from=diagnost */
    id: 'ux-address-keeps-query',
    file: 'src/logic/contact.ts',
    from: '  return `${url.host}${url.pathname}${url.hash}`;',
    to: '  return `${url.host}${url.pathname}${url.search}${url.hash}`;',
    expect: 'адрес на бумаге без метки и без текста сообщения',
    test: 'адрес на бумаге — короткая форма той же цели, что у кнопки',
  },
  {
    /** адрес на бумаге теряет якорь формы */
    id: 'ux-address-drops-hash',
    file: 'src/logic/contact.ts',
    from: '  return `${url.host}${url.pathname}${url.hash}`;',
    to: '  return `${url.host}${url.pathname}`;',
    expect: 'якорь #contact на бумаге',
    test: 'адрес на бумаге — короткая форма той же цели, что у кнопки',
  },
  {
    /** у ссылки оффера на печати нет адреса */
    id: 'ux-print-offer-href',
    file: 'src/print.css',
    from: '  .opsdx .offer a[href]::after,\n  .opsdx .article-link[href]::after {',
    to: '  .opsdx .article-link[href]::after {',
    expect: 'адрес ссылки оффера на бумаге',
    test: 'у ссылок статьи и оффера на печати виден адрес',
  },
  {
    /** у ссылки статьи на печати нет адреса */
    id: 'ux-print-article-href',
    file: 'src/print.css',
    from: '  .opsdx .offer a[href]::after,\n  .opsdx .article-link[href]::after {',
    to: '  .opsdx .offer a[href]::after {',
    expect: 'адрес ссылки статьи на бумаге',
    test: 'у ссылок статьи и оффера на печати виден адрес',
  },
  {
    id: 'ux-tap-breakdown-prints',
    file: 'src/ui/ResultScreen.tsx',
    from: '<span className="no-print">{COPY.result.breakdownTap}</span>',
    to: '<span>{COPY.result.breakdownTap}</span>',
    expect: '«Нажмите на строку» не печатается',
    test: 'ни одного призыва «Нажмите…» на листе, хотя на экране они есть',
  },
  {
    id: 'ux-tap-map-prints',
    file: 'src/ui/ResultScreen.tsx',
    from: '<span className="no-print">{COPY.result.mapTap}</span>',
    to: '<span>{COPY.result.mapTap}</span>',
    expect: '«Нажмите на участок» не печатается',
    test: 'ни одного призыва «Нажмите…» на листе, хотя на экране они есть',
  },
  {
    id: 'ux-tap-precision-prints',
    file: 'src/ui/ResultScreen.tsx',
    from: '<span className="no-print">{COPY.result.precisionTap}</span>',
    to: '<span>{COPY.result.precisionTap}</span>',
    expect: '«Нажмите любую строку» не печатается',
    test: 'ни одного призыва «Нажмите…» на листе, хотя на экране они есть',
  },
  {
    /** печатная подпись снова обещает основания, которых на листе нет */
    id: 'ux-source-overpromise',
    file: 'src/config/copy.ts',
    from: 'Откуда взят каждый коэффициент — в разборе на странице.`',
    to: 'Основание каждой строки видно в разборе выше.`',
    expect: 'подпись не обещает невидимого',
    test: 'подпись источника не обещает оснований, которых на листе нет',
  },
  {
    /** «Переслать» уезжает на бумагу */
    id: 'ux-print-share-shown',
    file: 'src/print.css',
    from: '  .opsdx .pdf,\n  .opsdx .share,\n',
    to: '  .opsdx .pdf,\n',
    expect: 'печать прячет «Переслать»',
    test: 'кнопки PDF и «Переслать» с подсказками на лист не попадают',
  },
  {
    /** после заголовка с вводными разрешён разрыв листа */
    id: 'ux-bhead-break-after',
    file: 'src/print.css',
    from: '    page-break-inside: avoid;\n    break-after: avoid;\n    page-break-after: avoid;\n  }',
    to: '    page-break-inside: avoid;\n  }',
    expect: 'заголовок не отрывается от таблицы',
    test: 'заголовок блока и вводные строки не остаются внизу листа без таблицы',
  },
  {
    /** заголовок с вводными режется между листами */
    id: 'ux-bhead-break-inside',
    file: 'src/print.css',
    from: '  .opsdx .bhead {\n    break-inside: avoid;\n    page-break-inside: avoid;\n',
    to: '  .opsdx .bhead {\n',
    expect: 'заголовок с вводными одним куском',
    test: 'заголовок блока и вводные строки не остаются внизу листа без таблицы',
  },
  {
    /** заголовок разбора выпал из обёртки */
    id: 'ux-bhead-unwrapped',
    file: 'src/ui/ResultScreen.tsx',
    from: '        <div className="bhead">\n        <h2 className="btitle">{COPY.result.breakdownTitle}</h2>',
    to: '        <div>\n        <h2 className="btitle">{COPY.result.breakdownTitle}</h2>',
    expect: 'заголовок разбора в обёртке',
    test: 'заголовок блока и вводные строки не остаются внизу листа без таблицы',
  },
  {
    id: 'ux-head-gone',
    file: 'src/ui/ResultScreen.tsx',
    from: '      <PrintHead scale={scale} date={printDate} />',
    to: '',
    expect: 'печатная шапка на экране результата',
    test: 'стоит на экране результата первой строкой и видна только на бумаге',
  },
  {
    // перепривязана (аудит стыков): шапка описывает ответы `answersText`
    // подписями пресетов; мутация — маржа снова значением, а не подписью
    id: 'ux-head-margin-raw',
    file: 'src/logic/scale-answers.ts',
    from: "    label('margin', `${Math.round(scale.margin * 100)}%`),",
    to: '    `${Math.round(scale.margin * 100)}%`,',
    expect: 'маржа подписью пресета',
    test: 'дата и все четыре ответа, на которых стоит расчёт — подписями, как на кнопках',
  },
  {
    id: 'ux-head-leads-for-people',
    file: 'src/logic/scale-answers.ts',
    from: "    label('employees', String(scale.employees)),\n    label('leads', String(scale.leads)),",
    to: "    label('leads', String(scale.leads)),\n    label('leads', String(scale.leads)),",
    expect: 'шапка берёт людей из ответов',
    test: 'берёт ответы из расчёта, а не из примера',
  },
  {
    id: 'ux-scheme-dark',
    file: 'src/tokens.css',
    from: '  color-scheme: light;',
    to: '  color-scheme: dark;',
    expect: 'светлая схема',
    test: 'корень страницы объявляет светлую схему, а не тёмную',
  },
  {
    id: 'ux-article-browser-color',
    file: 'src/print.css',
    from: '.opsdx .article-link {\n  color: var(--ink);\n',
    to: '.opsdx .article-link {\n',
    expect: 'у ссылки статьи свой цвет',
    test: 'у ссылки статьи свой цвет — не браузерный',
  },
  {
    id: 'ux-cta-title-sells-map',
    file: 'src/config/copy.ts',
    from: "    title: 'Разбор на 30 минут — бесплатно',",
    to: "    title: 'Полная карта строится под ваш бизнес',",
    expect: 'бесплатный блок не продаёт платное',
    test: 'заголовок и текст бесплатного блока — про разговор, а не про платную карту',
  },
  {
    id: 'ux-share-title-back',
    file: 'src/ui/ShareResult.tsx',
    from: '<section className="share no-print" aria-label={COPY.share.title}>',
    to: '<section className="share no-print" aria-label={COPY.share.title}><h2 className="btitle">{COPY.share.title}</h2>',
    expect: 'у «Переслать» нет дубль-заголовка',
    test: 'у «Переслать» нет видимого заголовка, повторяющего кнопку',
  },
  {
    /** PDF уезжает из общего ряда */
    id: 'ux-tail-split',
    file: 'src/ui/ResultScreen.tsx',
    from: '        <PdfButton />\n        <ShareResult />\n      </div>',
    to: '        <ShareResult />\n      </div>\n      <PdfButton />',
    expect: 'PDF и «Переслать» в одном ряду',
    test: 'PDF и «Переслать» стоят в одном ряду',
  },
  /*
   * ПРИВАТНОСТЬ: вариант скрипта метрик, честность обещания, шрифты со своего
   * хоста. Прогон: `node tools/mutate.mjs privacy-`.
   */
  {
    /** возврат прежней регулярки «содержит .manual» — пропускает outbound-links */
    id: 'privacy-script-regex-back',
    file: 'src/config/analytics.ts',
    from: 'if (file !== MANUAL_SCRIPT_FILE) {',
    to: 'if (!/\\/script(\\.[a-z-]+)*\\.manual(\\.[a-z-]+)*\\.js$/.test(url.pathname)) {',
    expect: 'расширение outbound-links не проходит',
    test: 'файл «script.manual.outbound-links.js» роняет сборку — разрешено ровно script.manual.js',
  },
  {
    /** сравнение по суффиксу вместо целого имени — lookalike `xscript.manual.js` */
    id: 'privacy-script-suffix',
    file: 'src/config/analytics.ts',
    from: 'if (file !== MANUAL_SCRIPT_FILE) {',
    to: 'if (!url.pathname.endsWith(MANUAL_SCRIPT_FILE)) {',
    expect: 'имя файла сравнивается целиком',
    test: 'файл «xscript.manual.js» роняет сборку — разрешено ровно script.manual.js',
  },
  {
    /** имя берётся не последним сегментом, а от первого слэша */
    id: 'privacy-script-not-last-segment',
    file: 'src/config/analytics.ts',
    from: "url.pathname.slice(url.pathname.lastIndexOf('/') + 1)",
    to: "url.pathname.slice(url.pathname.indexOf('/') + 1)",
    expect: 'сверяется последний сегмент пути',
    test: 'ровно script.manual.js разрешён на любом https-хосте и пути',
  },
  {
    /** сверка только разобранного URL — нормализация прячет `..` и `\\` */
    id: 'privacy-href-not-compared',
    file: 'src/config/analytics.ts',
    from: "if (url.href !== src || url.username !== ''",
    to: "if (false || url.username !== ''",
    expect: 'адрес сверяется целиком, без нормализации',
    test: 'адрес сверяется ЦЕЛИКОМ: нормализация URL не прячет чужой файл',
  },
  {
    id: 'privacy-username-allowed',
    file: 'src/config/analytics.ts',
    from: "url.username !== '' ||",
    to: 'false ||',
    expect: 'логин в адресе скрипта запрещён',
    test: 'адрес сверяется ЦЕЛИКОМ: нормализация URL не прячет чужой файл',
  },
  {
    id: 'privacy-password-allowed',
    file: 'src/config/analytics.ts',
    from: "|| url.password !== ''",
    to: '|| false',
    expect: 'пароль в адресе скрипта запрещён',
    test: 'адрес сверяется ЦЕЛИКОМ: нормализация URL не прячет чужой файл',
  },
  {
    /** обещание умалчивает о кликах */
    id: 'privacy-promise-no-clicks',
    file: 'src/config/copy.ts',
    from: ' и нажали кнопки,',
    to: ',',
    expect: 'обещание называет клики',
    test: 'обещание называет каждое событие, которое уходит',
  },
  {
    /** обещание умалчивает о просмотре */
    id: 'privacy-promise-no-pageview',
    file: 'src/config/copy.ts',
    from: 'открыли страницу, ',
    to: '',
    expect: 'обещание называет просмотр',
    test: 'обещание называет каждое событие, которое уходит',
  },
  {
    /** новое событие без фразы в обещании */
    id: 'privacy-event-unmapped',
    file: 'src/logic/track.ts',
    from: "'share', 'offer'] as const;",
    to: "'share', 'offer', 'scroll'] as const;",
    expect: 'каждое событие описано в обещании',
    test: 'обещание называет каждое событие, которое уходит',
  },
  {
    /** вернули ссылку на Google Fonts */
    id: 'privacy-google-fonts-back',
    file: 'index.html',
    from: '<meta name="theme-color" content="#0a0a0a" />',
    to: '<meta name="theme-color" content="#0a0a0a" />\n    <link href="https://fonts.googleapis.com/css2?family=Inter&display=swap" rel="stylesheet" />',
    expect: 'index.html без Google Fonts',
    test: 'index.html не ссылается на Google Fonts и не тянет внешних стилей/скриптов',
  },
  {
    /** @font-face отключены от страницы — тихий системный стек */
    id: 'privacy-fonts-unplugged',
    file: 'src/tokens.css',
    from: "@import './fonts.css';",
    to: '',
    expect: 'fonts.css подключён',
    test: 'fonts.css подключён к странице через tokens.css, а tokens.css — в Diagnostic',
  },
  {
    /** файл шрифта снова с чужого хоста */
    id: 'privacy-font-url-external',
    file: 'src/fonts.css',
    from: "src: url('./assets/fonts/inter-latin.woff2')",
    to: "src: url('https://fonts.gstatic.com/s/inter/v20/x.woff2')",
    expect: 'в стилях нет внешних url()',
    test: 'ни в одном стиле нет внешних url() и @import',
  },
  {
    /** ссылка на файл, которого нет, — шрифт молча не загрузится */
    id: 'privacy-font-file-missing',
    file: 'src/fonts.css',
    from: "src: url('./assets/fonts/inter-cyrillic.woff2')",
    to: "src: url('./assets/fonts/inter-cyrillic-v2.woff2')",
    expect: 'файл шрифта лежит на диске',
    test: 'каждое семейство из токенов объявлено @font-face с локальным файлом, который есть на диске',
  },
  {
    /** block вместо swap — текст невидим, пока грузится файл */
    id: 'privacy-font-display-block',
    file: 'src/fonts.css',
    from: "font-display: swap;\n  src: url('./assets/fonts/inter-latin-ext.woff2')",
    to: "font-display: block;\n  src: url('./assets/fonts/inter-latin-ext.woff2')",
    expect: 'font-display: swap у каждой грани',
    test: 'каждое семейство из токенов объявлено @font-face с локальным файлом, который есть на диске',
  },
  {
    /** грань Space Grotesk диапазоном — запрос 600 посветлел бы */
    id: 'privacy-sg-weight-range',
    file: 'src/fonts.css',
    from: "font-weight: 500;\n  font-display: swap;\n  src: url('./assets/fonts/space-grotesk-latin-ext.woff2')",
    to: "font-weight: 500 700;\n  font-display: swap;\n  src: url('./assets/fonts/space-grotesk-latin-ext.woff2')",
    expect: 'Space Grotesk — грани 500 и 700',
    test: 'кириллица текста — своим файлом Inter; начертания — как в прежней ссылке Google',
  },
  {
    /** обещание молчит о событии получателя */
    id: 'privacy-promise-no-received',
    file: 'src/config/copy.ts',
    from: 'смотрели пересланный расчёт, ',
    to: '',
    expect: 'событие получателя названо в обещании',
    test: 'обещание называет каждое событие, которое уходит',
  },

  // ── АУДИТ СТЫКОВ 24.09 (после слияния восьми веток) ──────────────────────
  // 1. ВОРОНКА — поведенческие замки `ui/funnel-root.test.ts`
  {
    /** прежний дефект: 'finish' на любом показе расчёта, в том числе по ссылке */
    id: 'funnel-finish-on-mount',
    file: 'src/Diagnostic.tsx',
    from: "    if (step === 'result') setSeenResult(true);",
    to: "    if (step === 'result') {\n      setSeenResult(true);\n      track('finish');\n    }",
    expect: 'получатель не шлёт finish при открытии',
    test: "открыл ссылку — 'received', без 'start' и без 'finish'",
  },
  {
    /** 'finish' за пролистанные чужие ответы */
    id: 'funnel-finish-for-received',
    file: 'src/Diagnostic.tsx',
    from: "    if (!fromLink) track('finish');",
    to: "    track('finish');",
    expect: 'finish только по своим ответам',
    test: "пролистал вопросы и вернулся к расчёту без правки — это не его проход: 'finish' нет",
  },
  {
    id: 'funnel-finish-never',
    file: 'src/Diagnostic.tsx',
    from: "    if (!fromLink) track('finish');",
    to: '',
    expect: 'свой проход шлёт finish',
    test: 'галочка → «Дальше» → «Показать диагноз»: pageview, start, finish — и finish только на последнем шаге',
  },
  {
    id: 'funnel-received-off',
    file: 'src/Diagnostic.tsx',
    from: "    if (start.openResult) track('received');",
    to: '',
    expect: 'открытие по ссылке шлёт received',
    test: "открыл ссылку — 'received', без 'start' и без 'finish'",
  },
  {
    id: 'funnel-received-always',
    file: 'src/Diagnostic.tsx',
    from: "    if (start.openResult) track('received');",
    to: "    track('received');",
    expect: 'received только у получателя',
    test: 'галочка → «Дальше» → «Показать диагноз»: pageview, start, finish — и finish только на последнем шаге',
  },
  {
    /** правка получателя не считается началом — finish без start */
    id: 'funnel-start-own-edit-off',
    file: 'src/Diagnostic.tsx',
    from: "  const ownEdit = useCallback(() => {\n    track('start');\n    setFromLink(false);",
    to: '  const ownEdit = useCallback(() => {\n    setFromLink(false);',
    expect: 'своя правка — это start',
    test: "поправил пресет и открыл расчёт — его 'start' уходит раньше 'finish'",
  },
  {
    id: 'funnel-start-next-off',
    file: 'src/Diagnostic.tsx',
    from: "              track('start');\n              setStep('scale');",
    to: "              setStep('scale');",
    expect: '«Дальше» с первого экрана — start',
    test: "боль пришла отмеченной с лендинга: 'start' уходит на «Дальше», без галочки",
  },
  {
    id: 'funnel-pageview-off',
    file: 'src/Diagnostic.tsx',
    from: '    trackPageview();\n',
    to: '',
    expect: 'просмотр страницы уходит',
    test: 'галочка → «Дальше» → «Показать диагноз»: pageview, start, finish — и finish только на последнем шаге',
  },
  {
    id: 'funnel-contact-off',
    file: 'src/ui/ResultScreen.tsx',
    from: "onClick={() => track('contact')}",
    to: 'onClick={() => {}}',
    expect: 'кнопка разговора шлёт contact',
    test: "нажатие кнопки под расчётом шлёт 'contact'",
  },

  // 2. РЕЖИМ ПОЛУЧАТЕЛЯ: снятие флага, «Пройти самому», соседи приговора
  {
    /** своя правка не снимает режим получателя */
    id: 'received-flag-sticks',
    file: 'src/Diagnostic.tsx',
    from: "    track('start');\n    setFromLink(false);\n  }, []);",
    to: "    track('start');\n  }, []);",
    expect: 'своя правка снимает режим',
    test: 'своё уточнение снимает режим',
  },
  {
    id: 'received-restart-keeps-flag',
    file: 'src/Diagnostic.tsx',
    from: '    setFromLink(false);\n    setSelected([]);',
    to: '    setSelected([]);',
    expect: '«Пройти самому» снимает режим',
    test: '«Пройти самому»: первый экран, пустой выбор, чистый адрес',
  },
  {
    /** «Пройти самому» оставляет в адресе расчёт отправителя */
    id: 'received-restart-dirty-url',
    file: 'src/Diagnostic.tsx',
    from: '    setSeenResult(false);\n',
    to: '',
    expect: '«Пройти самому» чистит адрес',
    test: '«Пройти самому»: первый экран, пустой выбор, чистый адрес',
  },
  {
    id: 'received-restart-keeps-pains',
    file: 'src/Diagnostic.tsx',
    from: '    setSelected([]);\n    setChoice(INITIAL_CHOICE);',
    to: '    setChoice(INITIAL_CHOICE);',
    expect: '«Пройти самому» снимает чужие галочки',
    test: '«Пройти самому»: первый экран, пустой выбор, чистый адрес',
  },
  {
    id: 'received-mode-off',
    file: 'src/Diagnostic.tsx',
    from: 'received={fromLink ? choice : null}',
    to: 'received={null}',
    expect: 'по ссылке — режим получателя',
    test: 'открыт по ссылке — ResultScreen получает ответы отправителя',
  },
  {
    id: 'received-gapbody-own',
    file: 'src/ui/ResultScreen.tsx',
    from: '  const body = received ? COPY.received.gapBody : COPY.result.gapBody;',
    to: '  const body = COPY.result.gapBody;',
    expect: 'разрыв у получателя — «по этим ответам»',
    test: 'по сетке — с разрывом и без, со своими коэффициентами отправителя и без',
  },
  {
    id: 'received-gap-flag-dropped',
    file: 'src/ui/ResultScreen.tsx',
    from: 'onFix={onBackToScale} received={isReceived} />',
    to: 'onFix={onBackToScale} />',
    expect: 'флаг получателя доходит до блока разрыва',
    test: 'по сетке — с разрывом и без, со своими коэффициентами отправителя и без',
  },
  {
    id: 'received-hire-own',
    file: 'src/ui/ResultScreen.tsx',
    from: '(isReceived ? COPY.received.growthHire : COPY.result.growthHire)(',
    to: 'COPY.result.growthHire(',
    expect: 'рамка роста у получателя — не «вы сейчас платите»',
    test: 'по сетке — с разрывом и без, со своими коэффициентами отправителя и без',
  },
  {
    id: 'received-precision-own',
    file: 'src/ui/ResultScreen.tsx',
    from: '(isReceived ? COPY.received.precision : COPY.result.precision)(',
    to: 'COPY.result.precision(',
    expect: 'точность у получателя — «цифры отправителя»',
    test: 'по сетке — с разрывом и без, со своими коэффициентами отправителя и без',
  },
  {
    id: 'received-capped-own',
    file: 'src/ui/ResultScreen.tsx',
    from: '{isReceived ? COPY.received.cappedNote : COPY.result.cappedNote}',
    to: '{COPY.result.cappedNote}',
    expect: 'срез у получателя — «этой компании»',
    test: 'по сетке — с разрывом и без, со своими коэффициентами отправителя и без',
  },
  {
    id: 'received-steps-own',
    file: 'src/ui/ResultScreen.tsx',
    from: '{isReceived ? COPY.received.stepsHint : COPY.result.stepsHint}',
    to: '{COPY.result.stepsHint}',
    expect: 'подводка шагов у получателя — «в этой компании»',
    test: 'по сетке — с разрывом и без, со своими коэффициентами отправителя и без',
  },
  {
    id: 'received-article-flag-dropped',
    file: 'src/ui/ResultScreen.tsx',
    from: '<ArticleLink est={est} received={isReceived} />',
    to: '<ArticleLink est={est} />',
    expect: 'статья у получателя — «в этом расчёте»',
    test: 'по сетке — с разрывом и без, со своими коэффициентами отправителя и без',
  },
  {
    id: 'received-article-own',
    file: 'src/ui/ArticleLink.tsx',
    from: '{received\n          ? picked.isMain',
    to: '{false\n          ? picked.isMain',
    expect: 'статья у получателя — «в этом расчёте»',
    test: 'по сетке — с разрывом и без, со своими коэффициентами отправителя и без',
  },
  {
    id: 'received-factor-flag-dropped',
    file: 'src/ui/ResultScreen.tsx',
    from: '          received={isReceived}\n          openId={openLine}',
    to: '          openId={openLine}',
    expect: 'множители разбора у получателя — не «вашей прибыли»',
    test: 'по сетке — с разрывом и без, со своими коэффициентами отправителя и без',
  },
  {
    id: 'received-factor-own',
    file: 'src/ui/Breakdown.tsx',
    from: '  if (!received) return label;',
    to: '  return label;',
    expect: 'множители разбора у получателя — не «вашей прибыли»',
    test: 'по сетке — с разрывом и без, со своими коэффициентами отправителя и без',
  },
  {
    id: 'received-growth-title-own',
    file: 'src/ui/ResultScreen.tsx',
    from: '{isReceived ? COPY.received.growthTitle : COPY.result.growthTitle}',
    to: '{COPY.result.growthTitle}',
    expect: 'заголовок роста у получателя — не «когда вырастете»',
    test: 'заголовок рамки роста у получателя — не «когда вырастете»',
  },
  {
    id: 'received-contact-flag-dropped',
    file: 'src/ui/ResultScreen.tsx',
    from: '() => buildCtaTarget(est, scale, undefined, undefined, isReceived),',
    to: '() => buildCtaTarget(est, scale),',
    expect: 'сообщение получателя — «посмотрел расчёт»',
    test: 'сообщение команде у получателя — «посмотрел расчёт», и это то, что уходит с кнопки экрана',
  },
  {
    id: 'received-contact-href-flag-lost',
    file: 'src/logic/contact.ts',
    from: '  const text = buildContactMessage(est, scale, received);',
    to: '  const text = buildContactMessage(est, scale);',
    expect: 'флаг получателя доходит до текста сообщения',
    test: 'сообщение команде у получателя — «посмотрел расчёт», и это то, что уходит с кнопки экрана',
  },
  {
    id: 'received-contact-lead',
    file: 'src/config/copy.ts',
    from: "${получатель ? 'Посмотрел расчёт диагноста' : 'Прошёл диагност'}",
    to: 'Прошёл диагност',
    expect: 'получатель пишет «посмотрел расчёт»',
    test: 'сообщение команде у получателя — «посмотрел расчёт», и это то, что уходит с кнопки экрана',
  },

  // 6. ПЛАШКА ПОЛУЧАТЕЛЯ — свой вид
  {
    id: 'received-plaque-gap-class',
    file: 'src/ui/ReceivedNote.tsx',
    from: '<section className="received"',
    to: '<section className="gap received"',
    expect: 'плашка — не блок расхождения',
    test: 'свой класс — не блок расхождения, кнопка — ссылкой в строке текста',
  },
  {
    id: 'received-plaque-restart',
    file: 'src/ui/ReceivedNote.tsx',
    from: 'className="received-go no-print"',
    to: 'className="restart no-print"',
    expect: 'кнопка плашки — не .restart',
    test: 'свой класс — не блок расхождения, кнопка — ссылкой в строке текста',
  },
  {
    /** кнопка уехала отдельной строкой под текст */
    id: 'received-plaque-own-row',
    file: 'src/ui/ReceivedNote.tsx',
    from: "<span className=\"no-print\">{COPY.received.tail}</span>{' '}\n",
    to: '<span className="no-print">{COPY.received.tail}</span>\n      </p>\n      <p>\n',
    expect: 'кнопка — в строке текста',
    test: 'свой класс — не блок расхождения, кнопка — ссылкой в строке текста',
  },
  {
    id: 'received-css-background',
    file: 'src/app.css',
    from: '.opsdx .received {\n  margin-top: var(--sp-5);',
    to: '.opsdx .received {\n  background: var(--layer-2);\n  margin-top: var(--sp-5);',
    expect: 'плашка без подложки',
    test: 'вид: линия слева без подложки, кнопка — строчная ссылка',
  },
  {
    id: 'received-css-no-line',
    file: 'src/app.css',
    from: '  border-left: 2px solid var(--accent);\n  font-size: var(--t-note);\n  line-height: 1.5;\n  color: var(--ink-2);\n  max-width: 62ch;',
    to: '  font-size: var(--t-note);\n  line-height: 1.5;\n  color: var(--ink-2);\n  max-width: 62ch;',
    expect: 'у плашки акцентная линия',
    test: 'вид: линия слева без подложки, кнопка — строчная ссылка',
  },
  {
    id: 'received-css-block-button',
    file: 'src/app.css',
    from: '.opsdx .received .received-go {\n  display: inline;',
    to: '.opsdx .received .received-go {\n  display: block;',
    expect: 'кнопка плашки — строчная',
    test: 'вид: линия слева без подложки, кнопка — строчная ссылка',
  },

  // 3. ПЕЧАТЬ
  {
    id: 'print-gap-fix-shown',
    file: 'src/print.css',
    from: '  .opsdx .gap-fix,\n',
    to: '',
    expect: '«Поправить ответы» не печатается',
    test: 'на листе нет «Поправить ответы», хотя на экране она есть; вопрос остаётся',
  },
  {
    id: 'print-received-tail',
    file: 'src/ui/ReceivedNote.tsx',
    from: '<span className="no-print">{COPY.received.tail}</span>',
    to: '<span>{COPY.received.tail}</span>',
    expect: 'хвост-приглашение не печатается',
    test: 'на бумаге — только факт: без хвоста-приглашения и без кнопки',
  },
  {
    id: 'print-received-button',
    file: 'src/ui/ReceivedNote.tsx',
    from: 'className="received-go no-print"',
    to: 'className="received-go"',
    expect: 'кнопка плашки не печатается',
    test: 'на бумаге — только факт: без хвоста-приглашения и без кнопки',
  },

  // 4. ОДНО ОПИСАНИЕ ОТВЕТОВ
  {
    id: 'ux-head-own-description',
    file: 'src/ui/ResultScreen.tsx',
    from: '{COPY.pdf.head(day, answersText(scale))}',
    to: '{COPY.pdf.head(day, `штат ${scale.employees}, заявок ${scale.leads}`)}',
    expect: 'шапка — той же строкой, что плашка',
    test: 'по сетке в трёх валютах: одна и та же строка, с маржой, подписями пресетов',
  },
  {
    id: 'ux-plaque-own-description',
    file: 'src/ui/ReceivedNote.tsx',
    from: '  return COPY.received.note(answersText(scale));',
    to: '  return COPY.received.note(`штат ${scale.employees}`);',
    expect: 'плашка — той же строкой, что шапка',
    test: 'по сетке в трёх валютах: одна и та же строка, с маржой, подписями пресетов',
  },
  {
    id: 'ux-answers-no-margin',
    file: 'src/config/copy.ts',
    from: '`штат ${people}, заявок ${leads} в месяц, чек ≈${check}, маржа ${margin}`',
    to: '`штат ${people}, заявок ${leads} в месяц, чек ≈${check}`',
    expect: 'маржа названа',
    test: 'по сетке в трёх валютах: одна и та же строка, с маржой, подписями пресетов',
  },

  // 5. «ТЕПЕРЬ СХОДИТСЯ» У КНОПОК
  {
    id: 'scale-dock-echo-off',
    file: 'src/ui/ScaleScreen.tsx',
    from: "  return kind === 'fixed' && notePlacement === 'top';",
    to: '  return false;',
    expect: 'отклик у кнопок при подсказке сверху',
    test: 'подсказка сверху: после правки «Теперь сходится» стоит и в нижней панели',
  },
  {
    id: 'scale-dock-echo-bottom',
    file: 'src/ui/ScaleScreen.tsx',
    from: "  return kind === 'fixed' && notePlacement === 'top';",
    to: "  return kind === 'fixed';",
    expect: 'снизу второй строки нет',
    test: 'подсказка снизу: она и так у кнопок — второй строки в панели нет',
  },
  {
    id: 'scale-dock-echo-while-gap',
    file: 'src/ui/ScaleScreen.tsx',
    from: "  return kind === 'fixed' && notePlacement === 'top';",
    to: "  return notePlacement === 'top';",
    expect: '«сходится» только после правки',
    test: 'подсказка сверху: после правки «Теперь сходится» стоит и в нижней панели',
  },
  {
    id: 'scale-dock-echo-unrendered',
    file: 'src/ui/ScaleScreen.tsx',
    from: '{dockEcho(kind, notePlacement) && (',
    to: '{false && (',
    expect: 'отклик у кнопок нарисован',
    test: 'подсказка сверху: после правки «Теперь сходится» стоит и в нижней панели',
  },

  // 7–9. ДЕНЬГИ: строки разбора, год, удвоение
  {
    id: 'money-line-below-one-off',
    file: 'src/logic/verdict-money.ts',
    from: '  if (range.high < 1) return COPY.result.belowStep(formatMoney(1, currency));\n',
    to: '',
    expect: 'строка мельче единицы — «меньше 1»',
    test: 'по сетке × 3 валюты × наборы: ни одного нуля на границе, «до X» и «меньше 1» там, где им место',
  },
  {
    id: 'money-line-zero-low-back',
    file: 'src/logic/verdict-money.ts',
    from: '  return moneyRangeText({ low, high: Math.max(Math.ceil(range.high), low + 1) }, currency);',
    to: '  return formatMoneyRange({ low, high: Math.max(Math.ceil(range.high), low + 1) }, currency);',
    expect: 'строка без «$0–»',
    test: 'по сетке × 3 валюты × наборы: ни одного нуля на границе, «до X» и «меньше 1» там, где им место',
  },
  {
    id: 'money-line-low-rounds-up',
    file: 'src/logic/verdict-money.ts',
    from: '  const low = Math.floor(range.low);',
    to: '  const low = Math.ceil(range.low);',
    expect: 'низ строки округляется вниз',
    test: 'по сетке × 3 валюты × наборы: ни одного нуля на границе, «до X» и «меньше 1» там, где им место',
  },
  {
    id: 'money-line-call-site',
    file: 'src/ui/Breakdown.tsx',
    from: '{lineMoneyText(line.amount, currency)}',
    to: '{lineMoneyText({ low: 0, high: line.amount.high }, currency)}',
    expect: 'разбор показывает сумму строки целиком',
    test: 'по сетке × 3 валюты × наборы: ни одного нуля на границе, «до X» и «меньше 1» там, где им место',
  },
  {
    id: 'money-year-own-rounding',
    file: 'src/logic/verdict-money.ts',
    from: '  return est.moneyRounded.low <= 0 ? { low: 0, high: year.high } : year;',
    to: '  return year;',
    expect: 'год наследует «до» месяца',
    test: '«до» в приговоре ⇔ «до» в годовой сумме — по сетке × 3 валюты × наборы',
  },
  {
    id: 'money-year-call-site',
    file: 'src/ui/ResultScreen.tsx',
    from: '      year: yearRange(est),',
    to: '      year: { low: est.money.low * 12, high: yearRange(est).high },',
    expect: 'экран берёт год из yearRange',
    test: '«до» в приговоре ⇔ «до» в годовой сумме — по сетке × 3 валюты × наборы',
  },
  {
    id: 'money-doubling-always',
    file: 'src/ui/ResultScreen.tsx',
    from: '  const doublingShown = doubledMoney !== heroMoney;',
    to: '  const doublingShown = true;',
    expect: 'удвоение без изменения не показывается',
    test: 'стоит ⇔ удвоенный поток меняет число',
  },
  {
    id: 'money-doubling-never',
    file: 'src/ui/ResultScreen.tsx',
    from: '  const doublingShown = doubledMoney !== heroMoney;',
    to: '  const doublingShown = false;',
    expect: 'удвоение с изменением показывается',
    test: 'стоит ⇔ удвоенный поток меняет число',
  },

  // 10. СКЛОНЕНИЯ
  {
    id: 'money-precision-all-plural',
    file: 'src/config/copy.ts',
    from: "  return total === 1 ? 'Единственная строка посчитана' : `Все ${total} ${plural(total, 'строка', 'строки', 'строк')} посчитаны`;",
    to: "  return `Все ${total} строк посчитаны`;",
    expect: '«Все 2 строки»',
    test: 'строка точности: «Все 2 строки», «Все 5 строк», «из 2 строк», одна строка — без «все»',
  },
  {
    id: 'money-precision-part-plural',
    file: 'src/config/copy.ts',
    from: "? `Ваши цифры в ${refined} из ${total} ${plural(total, 'строки', 'строк', 'строк')}, разброс",
    to: '? `Ваши цифры в ${refined} из ${total} строки, разброс',
    expect: '«из 2 строк»',
    test: 'строка точности: «Все 2 строки», «Все 5 строк», «из 2 строк», одна строка — без «все»',
  },
  {
    id: 'money-hours-word-fixed',
    file: 'src/config/copy.ts',
    from: '${часы} ${hourWord(часы)} ручной работы',
    to: '${часы} часов ручной работы',
    expect: 'часы в сообщении согласованы',
    test: 'сообщение команде: часы согласованы по верху, а нет часов в приговоре — нет и в сообщении',
  },
  {
    id: 'money-hours-zero-shown',
    file: 'src/logic/contact.ts',
    from: 'COPY.cta.telegramText(сумма, verdictHours(est), симптомы',
    to: 'COPY.cta.telegramText(сумма, verdictHours({ ...est, hours: { low: est.hours.low, high: Math.max(1, est.hours.high) } }), симптомы',
    expect: 'нет часов в приговоре — нет в сообщении',
    test: 'сообщение команде: часы согласованы по верху, а нет часов в приговоре — нет и в сообщении',
  },

  // 11. ВИНОВНИК — только соседний пресет
  {
    id: 'culprit-any-preset',
    file: 'src/logic/scale-answers.ts',
    from: '    const neighbours = at < 0 ? [] : [presets[at - 1], presets[at + 1]];',
    to: '    const neighbours = presets.filter((_, i) => i !== at);',
    expect: 'чинит только соседний пресет',
    test: 'назван первый вопрос, смена которого на СОСЕДНИЙ пресет снимает расхождение; нет такого — null',
  },
  {
    id: 'culprit-only-up',
    file: 'src/logic/scale-answers.ts',
    from: '    const neighbours = at < 0 ? [] : [presets[at - 1], presets[at + 1]];',
    to: '    const neighbours = at < 0 ? [] : [presets[at + 1]];',
    expect: 'сосед снизу тоже считается',
    test: 'назван первый вопрос, смена которого на СОСЕДНИЙ пресет снимает расхождение; нет такого — null',
  },
  {
    id: 'culprit-only-down',
    file: 'src/logic/scale-answers.ts',
    from: '    const neighbours = at < 0 ? [] : [presets[at - 1], presets[at + 1]];',
    to: '    const neighbours = at < 0 ? [] : [presets[at - 1]];',
    expect: 'сосед сверху тоже считается',
    test: 'назван первый вопрос, смена которого на СОСЕДНИЙ пресет снимает расхождение; нет такого — null',
  },

  /* ── карта: находки владельца со скриншотов iPhone (24.09) ─────────────
     Браузерная сторона тех же замков — tools/demo-map-check.mjs в корне репо (прямоугольники
     в Chromium с тач-эмуляцией); здесь — то, что ловится на каждом прогоне. */
  {
    /* тап даёт соте фокус — и браузер рисует outline: auto прямоугольником */
    id: 'mapfix-outline-back',
    file: 'src/app.css',
    from: '.opsdx .hx,\n.opsdx .hx:focus,\n.opsdx .hx:focus-visible {\n  outline: none;',
    to: '.opsdx .hx {\n  outline: none;',
    expect: 'у соты снова штатная рамка фокуса',
    test: 'у соты нет прямоугольной рамки фокуса — ни от тапа, ни с клавиатуры',
  },
  {
    id: 'mapfix-outline-kbd-back',
    file: 'src/app.css',
    from: '.opsdx .hx,\n.opsdx .hx:focus,\n.opsdx .hx:focus-visible {\n  outline: none;',
    to: '.opsdx .hx,\n.opsdx .hx:focus {\n  outline: none;',
    expect: 'с клавиатуры снова прямоугольник общего правила',
    test: 'у соты нет прямоугольной рамки фокуса — ни от тапа, ни с клавиатуры',
  },
  {
    id: 'mapfix-ring-unlit',
    file: 'src/app.css',
    from: '.opsdx .hx:focus-visible .hx-focus { stroke: var(--ink); }',
    to: '.opsdx .hx:focus-visible .hx-focus { stroke: none; }',
    expect: 'фокус с клавиатуры не виден',
    test: 'фокус с клавиатуры виден контуром по форме соты, и только на :focus-visible',
  },
  {
    id: 'mapfix-ring-on-tap',
    file: 'src/app.css',
    from: '.opsdx .hx:focus-visible .hx-focus { stroke: var(--ink); }',
    to: '.opsdx .hx:focus .hx-focus { stroke: var(--ink); }',
    expect: 'контур зажигается от тапа',
    test: 'фокус с клавиатуры виден контуром по форме соты, и только на :focus-visible',
  },
  {
    id: 'mapfix-ring-always',
    file: 'src/app.css',
    from: '  fill: none;\n  stroke: none;\n  stroke-width: 2.5;',
    to: '  fill: none;\n  stroke: var(--ink);\n  stroke-width: 2.5;',
    expect: 'контур горит без фокуса',
    test: 'фокус с клавиатуры виден контуром по форме соты, и только на :focus-visible',
  },
  {
    id: 'mapfix-ring-removed',
    file: 'src/ui/HoneycombTree.tsx',
    from: '<polygon className="hx-focus" points={hexPoints(at.x, at.y, HEX_R * 1.04)} aria-hidden="true" />',
    to: '',
    expect: 'нечем показать фокус с клавиатуры',
    test: 'фокус с клавиатуры виден контуром по форме соты, и только на :focus-visible',
  },
  {
    /* имя выбранного участка возвращается строкой на карту */
    id: 'mapfix-name-back',
    file: 'src/ui/HoneycombTree.tsx',
    from: '          })}\n        </g>\n      </svg>',
    to: '          })}\n        </g>\n        {namedNode && <text className="hx-name">{namedNode.title}</text>}\n      </svg>',
    expect: 'имя участка снова закрывает соседей',
    test: 'имя выбранного участка не рисуется на карте ни в одном режиме',
  },
  {
    id: 'mapfix-cap-centered',
    file: 'src/ui/HoneycombTree.tsx',
    from: 'textAnchor={z.labelAnchor}',
    to: 'textAnchor="middle"',
    expect: 'подпись по центру точки у края — половина за краем',
    test: 'подпись активной зоны прижата к краю со стороны своей зоны',
  },
  {
    /* прежняя раскладка: подпись у своего кластера, а не в свободной полосе */
    id: 'mapfix-label-by-cluster',
    file: 'src/logic/honeycomb.ts',
    from: '    zone.labelY = zone.y < 0 ? topBand : bottomBand;',
    to: '    zone.labelY = zone.y + (zone.y < 0 ? -1 : 1) * (zone.r + HEX_R * 0.42);',
    expect: 'подпись ложится на соты',
    test: 'прямоугольник подписи зоны не пересекает ни одной соты ни на одной форме дерева',
  },
  {
    id: 'mapfix-band-on-cells',
    file: 'src/logic/honeycomb.ts',
    from: '  const topBand = (-extent + cellTop) / 2 + LABEL_BASELINE_SHIFT;',
    to: '  const topBand = cellTop + LABEL_BASELINE_SHIFT;',
    expect: 'верхняя полоса съехала на соты',
    test: 'прямоугольник подписи зоны не пересекает ни одной соты ни на одной форме дерева',
  },
  {
    id: 'mapfix-bottom-band-on-cells',
    file: 'src/logic/honeycomb.ts',
    from: '  const bottomBand = (cellBottom + extent) / 2 + LABEL_BASELINE_SHIFT;',
    to: '  const bottomBand = cellBottom - LABEL_BASELINE_SHIFT;',
    expect: 'нижняя полоса съехала на соты',
    test: 'прямоугольник подписи зоны не пересекает ни одной соты ни на одной форме дерева',
  },
  {
    id: 'mapfix-edge-pad-zero',
    file: 'src/logic/honeycomb.ts',
    from: 'export const LABEL_EDGE_F = 0.3;',
    to: 'export const LABEL_EDGE_F = 0;',
    expect: 'первая буква ложится на рамку карты',
    test: 'подпись боковой зоны прижата к краю своей стороны и уходит внутрь карты',
  },
  {
    id: 'mapfix-anchor-flipped',
    file: 'src/logic/honeycomb.ts',
    from: "    zone.labelAnchor = side === 0 ? 'middle' : side < 0 ? 'start' : 'end';",
    to: "    zone.labelAnchor = side === 0 ? 'middle' : side < 0 ? 'end' : 'start';",
    expect: 'строка уходит от края наружу — за карту',
    test: 'подпись боковой зоны прижата к краю своей стороны и уходит внутрь карты',
  },
  {
    id: 'mapfix-no-middle',
    file: 'src/logic/honeycomb.ts',
    from: '    const side = Math.abs(zone.x) < HEX_R * 0.5 ? 0 : Math.sign(zone.x);',
    to: '    const side = Math.sign(zone.x) || 1;',
    expect: 'верхняя и нижняя зоны прижаты к краю, а не стоят над своим кластером',
    test: 'подпись боковой зоны прижата к краю своей стороны и уходит внутрь карты',
  },
  {
    id: 'print-channel-shown',
    file: 'src/print.css',
    from: '  .opsdx .share,\n  .opsdx .channel,\n',
    to: '  .opsdx .share,\n',
    expect: 'кнопка «Читать канал» уходит на бумагу',
    test: 'строка канала автора с кнопкой на лист не попадает',
  },
];

/**
 * ВЫБОРОЧНЫЙ ПРОГОН: `node tools/mutate.mjs offer- pdf-` гоняет только мутации,
 * чей id начинается с одного из префиксов. Полный набор идёт больше часа, а
 * новый замок проверяется своими мутациями сразу. Без аргументов — все.
 */
const onlyPrefixes = process.argv.slice(2);
if (onlyPrefixes.length > 0) {
  const keep = MUTATIONS.filter((m) => onlyPrefixes.some((p) => m.id.startsWith(p)));
  MUTATIONS.splice(0, MUTATIONS.length, ...keep);
  console.log(`выборочно: ${keep.length} мутаций по префиксам ${onlyPrefixes.join(', ')}`);
}

function runTests() {
  const res = spawnSync('pnpm', ['vitest', 'run', 'apps/demo'], {
    cwd: repo,
    encoding: 'utf8',
    shell: true,
  });
  const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  return { ok: res.status === 0, out, failed: failedTitles(out) };
}

/**
 * Заголовки упавших тестов из вывода vitest: строки вида
 * `× путь/файл.test.ts > группа > название теста 12ms`.
 *
 * 🔴 БЕРУТСЯ ТОЛЬКО СТРОКИ РЕПОРТЁРА. Прежняя редакция ловила `×` в любой
 * строке — включая текст ассершена («вырос лишь в 3× — пункты ни на что не
 * влияют» в derivable.test.ts), и в список имён попадал мусор, дававший ещё
 * один канал ложного совпадения. Признак строки репортёра: она начинается со
 * значка, содержит путь к `.test.ts` и разделитель ` > `.
 */
function failedTitles(out) {
  const titles = new Set();
  for (const raw of out.split('\n')) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, '').trim();
    // блок разбора падения: несёт путь к файлу и полное имя теста
    const fail = /^FAIL\s+(\S+\.test\.ts\s+>\s+.+)$/.exec(line);
    if (fail) titles.add(fail[1].trim());
    // компактный список: значок, группа, имя и время в хвосте — пути тут нет
    const tick = /^[×✗]\s+(.+)$/.exec(line);
    if (tick && tick[1].includes(' > ')) {
      titles.add(tick[1].replace(/\s*\d+\s*ms$/, '').trim());
    }
  }
  return [...titles];
}

console.log('база: прогон без правок…');
const base = runTests();
if (!base.ok) {
  console.error('✗ БАЗА КРАСНАЯ — харнесс сломан, мутации гонять бессмысленно');
  console.error(base.out.split('\n').slice(-25).join('\n'));
  process.exit(1);
}
console.log('✓ база зелёная\n');

let killed = 0;
let survived = 0;
let skipped = 0;
let notOwn = 0;
let unbound = 0;
/**
 * 🔴 ОТДЕЛЬНЫЙ СЧЁТЧИК ДЛЯ ОЖИДАЕМЫХ ВЫЖИВАНИЙ. Раньше мутация с
 * `expectSurvive` инкрементировала `killed`, и итог «killed=24» был завышен на
 * единицу: 23 настоящих убийства плюс одно запланированное выживание. Цифра, на
 * которой держится вся уверенность в наборе, обязана считать только убийства.
 */
let expectedSurvivals = 0;
const report = [];

for (const m of MUTATIONS) {
  const path = join(app, m.file);
  const bak = `${path}.bak`;
  const original = readFileSync(path, 'utf8');

  /*
   * 🔴 ПЕРЕВОДЫ СТРОК НЕ ДОЛЖНЫ ОТМЕНЯТЬ МУТАЦИЮ. Файл, переписанный любым
   * инструментом на Windows, приезжает с CRLF, и многострочный шаблон
   * перестаёт находиться — харнесс честно пишет SKIPPED, а замок в этот прогон
   * никто не проверил. Замер: `progress-role-off` осиротел ровно так, хотя ни
   * шаблон, ни код не менялись. Ищем и заменяем в том стиле, в каком файл лежит
   * на диске.
   */
  const crlf = original.includes(String.fromCharCode(13) + String.fromCharCode(10));
  const nl = crlf ? String.fromCharCode(13) + String.fromCharCode(10) : String.fromCharCode(10);
  const norm = (t) => t.split(String.fromCharCode(13) + String.fromCharCode(10)).join(String.fromCharCode(10)).split(String.fromCharCode(10)).join(nl);
  const from = norm(m.from);
  const to = norm(m.to);

  if (!original.includes(from)) {
    // шаблон не найден: CRLF, переформатирование или переименование. Это
    // ПРОПУСК, а не убийство — иначе харнесс отчитается о защите, которой нет
    skipped++;
    report.push(`SKIPPED  ${m.id.padEnd(24)} шаблон не найден в ${m.file}`);
    continue;
  }

  /**
   * 🔴 ШАБЛОН ОБЯЗАН БЫТЬ УНИКАЛЬНЫМ. `String.replace` меняет ПЕРВОЕ вхождение,
   * и при двух совпадениях мутация уходила в комментарий, а код оставался цел:
   * тесты честно зеленели, а отчёт писал «SURVIVED» — то есть обвинял исправный
   * замок. Замер: `role="progressbar"` встречалось и в JSX-комментарии, и в
   * разметке, с одинаковым отступом.
   */
  const occurrences = original.split(from).length - 1;
  if (occurrences > 1) {
    skipped++;
    report.push(`SKIPPED  ${m.id.padEnd(24)} шаблон встречается ${occurrences} раза — сделай его уникальным`);
    continue;
  }

  copyFileSync(path, bak);
  try {
    writeFileSync(path, original.replace(from, to), 'utf8');
    const after = runTests();
    const expectedSurvive = m.expectSurvive === true;

    if (after.ok && !expectedSurvive) {
      survived++;
      report.push(`SURVIVED ${m.id.padEnd(24)} НЕ ПОЙМАНО: «${m.expect}»`);
    } else if (!after.ok && expectedSurvive) {
      survived++;
      report.push(`UNEXPECT ${m.id.padEnd(24)} ожидалось выживание, а тесты упали`);
    } else if (expectedSurvive) {
      expectedSurvivals++;
      report.push(`OK-SURV ${m.id.padEnd(24)} ${m.expect}`);
    } else if (typeof m.test !== 'string') {
      // привязки нет — мутация убита, но ЧТО именно её убило, не проверено
      killed++;
      unbound++;
      report.push(`KILLED? ${m.id.padEnd(24)} без привязки к тесту: ${m.expect}`);
    } else if (after.failed.length === 0) {
      // ни одного имени: мутация сломала сборку или collect, а не замок
      notOwn++;
      report.push(`NOT-OWN ${m.id.padEnd(24)} тесты упали без имён — похоже, сломана сборка, а не замок «${m.test}»`);
    } else if (after.failed.some((t) => t.endsWith(m.test))) {
      killed++;
      report.push(`KILLED  ${m.id.padEnd(24)} ${m.test}`);
    } else {
      notOwn++;
      report.push(
        `NOT-OWN ${m.id.padEnd(24)} упал не «${m.test}», а: ${after.failed.slice(0, 2).join(' | ')}`,
      );
    }
  } finally {
    copyFileSync(bak, path);
    if (existsSync(bak)) unlinkSync(bak);
  }
}

console.log(report.join('\n'));
console.log(
  `\nkilled=${killed} (из них без привязки к тесту: ${unbound})  survived=${survived}  SKIPPED=${skipped}  NOT-OWN=${notOwn}  ожидаемых-выживаний=${expectedSurvivals}  (всего ${MUTATIONS.length})`,
);

const final = runTests();
console.log(final.ok ? '✓ после восстановления база снова зелёная' : '✗ ДЕРЕВО НЕ ВОССТАНОВЛЕНО — проверь .bak');
if (unbound > 0) {
  console.log(
    `⚠ без привязки: ${unbound} мутаций не называют свой тест (поле test) — «убита» у них значит лишь «что-то покраснело». Долг на разметку, не подтверждение.`,
  );
}
process.exit(survived > 0 || skipped > 0 || notOwn > 0 || !final.ok ? 1 : 0);
