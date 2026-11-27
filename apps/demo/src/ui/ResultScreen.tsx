/**
 * ЭКРАН РЕЗУЛЬТАТА — ядро продукта и кадр для роликов.
 *
 * Приговор открывает экран ФРАЗОЙ с числом внутри, а не карточкой-метрикой:
 * «Ваш хаос стоит $3,3–12k каждый месяц» читается как утверждение, плашка с
 * подписью — как виджет. Дальше порядок задан тем, как человек проверяет
 * услышанное: из чего это сложилось → где именно болит → что тянет за собой →
 * как выглядит связная система → с чего начинают.
 *
 * Обрыв намеренный: зоны, связи первого порядка и направление первых шагов.
 * Ни методологии, ни полного дерева, ни плана внедрения.
 */
import { useEffect, useMemo, useState } from 'react';
import { COPY } from '../config/copy.js';
import { MOTION } from '../config/motion.js';
import { diagnose } from '../logic/diagnose.js';
import { CAPACITY } from '../config/estimates.js';
import { buildCtaTarget, ctaAddress } from '../logic/contact.js';
import { track } from '../logic/track.js';
import {
  consistencyOf,
  type Consistency,
  estimate,
  pickSteps,
  type Refinements,
  type ScaleAnswers,
} from '../logic/estimate.js';
import { formatMoney } from '../logic/format.js';
import { answersText, gapCulpritText, showsGap, type PresetChoice } from '../logic/scale-answers.js';
import { moneyRangeText, verdictHours, verdictMoney, yearRange } from '../logic/verdict-money.js';
import { ReceivedNote } from './ReceivedNote.js';
import { ArticleLink } from './ArticleLink.js';
import { Breakdown } from './Breakdown.js';
import { HoneycombTree, NodeLegend, type MapMode } from './HoneycombTree.js';
import { NodeSheet } from './NodeSheet.js';
import { OfferLine, PdfButton, PrintSource } from './OfferBlock.js';
import { ShareResult } from './ShareResult.js';

export interface ResultScreenProps {
  symptomIds: readonly string[];
  scale: ScaleAnswers;
  onRestart: () => void;
  /** вернуться к вопросам масштаба — выход «поправить ответы» из блока расхождения */
  onBackToScale: () => void;
  /** вернуться к галочкам, не теряя ответов про масштаб */
  onBackToSymptoms?: () => void;
  /**
   * Уточнённые коэффициенты. ЖИВУТ СНАРУЖИ: этот экран размонтируется при
   * каждом возврате к вопросам, и своё состояние он унёс бы с собой — а вместе
   * с ним и число, которое человек только что сделал своим.
   */
  refinements: Refinements;
  onRefinements: (next: Refinements) => void;
  /**
   * Ответы отправителя, если результат открыт по пересланной ссылке и человек
   * ещё ничего не поправил сам (решает `Diagnostic`). Не `null` — над
   * приговором плашка получателя, а приговор говорит «по этим», не «по вашим».
   */
  received?: PresetChoice | null;
  /** «Пройти самому» из плашки получателя */
  onStartOwn?: () => void;
}

/**
 * БЛОК РАСХОЖДЕНИЯ — под числом, а не вместо него. Человек уже увидел свой
 * диагноз; разрыв «заявки не окупают команду» подаётся как вопрос с выходом
 * «поправить», а не как стена.
 *
 * 🔴 КОМПАКТНЫЙ, КАК ПРИМЕЧАНИЕ (UX-аудит 24.09). Прежний блок занимал 568 px —
 * две трети экрана телефона — и оттеснял рамку роста: читался как главная
 * находка страницы, то есть как приговор ответам. Теперь это три строки мелким
 * кеглем и ссылка-кнопка; суммы на месте, чтобы вопрос был проверяемым.
 *
 * Отдельный компонент БЕЗ ХУКОВ намеренно: в репо нет DOM для тестов, а так
 * замок вызывает его как функцию и проверяет, куда ведёт кнопка и какая сумма
 * стоит на каком месте, — не только наличие класса в разметке.
 */
export interface GapFindingProps {
  consistency: Consistency;
  scale: ScaleAnswers;
  onFix: () => void;
  /** открыт по пересланной ссылке: «по этим ответам», а не «по вашим» */
  received?: boolean;
}

export function GapFinding({ consistency, scale, onFix, received = false }: GapFindingProps): JSX.Element {
  const body = received ? COPY.received.gapBody : COPY.result.gapBody;
  return (
    <section className="gap" aria-labelledby="gap-title">
      <h2 className="gap-title" id="gap-title">{COPY.result.gapTitle}</h2>
      <p>
        {body(
          formatMoney(consistency.profitHigh, scale.currency),
          formatMoney(consistency.payroll, scale.currency),
          scale.employees,
        )}
      </p>
      <p>
        {COPY.result.gapHint(gapCulpritText(scale))}{' '}
        <button type="button" className="gap-fix" onClick={onFix}>
          {COPY.result.gapBack}
        </button>
      </p>
    </section>
  );
}

/**
 * ПЕЧАТНАЯ ШАПКА — дата и ответы, на которых стоит расчёт (только на бумаге).
 *
 * Без хуков, как `GapFinding`: замок вызывает её как функцию. Дата передаётся
 * снаружи — сама шапка не читает часы, и тест не зависит от сегодняшнего дня.
 */
export interface PrintHeadProps {
  scale: ScaleAnswers;
  date: Date;
}

export function PrintHead({ scale, date }: PrintHeadProps): JSX.Element {
  const day = date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  // ответы — той же строкой, что на плашке получателя (`answersText`): на
  // одном листе не может стоять два разных описания одних ответов
  return <p className="print-only print-head">{COPY.pdf.head(day, answersText(scale))}</p>;
}

/**
 * Дата для печатной шапки: момент рендера, обновляется перед печатью —
 * страница могла простоять открытой до утра. Только часы браузера: ни сети,
 * ни хранения.
 */
function usePrintDate(): Date {
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const refresh = (): void => setDate(new Date());
    window.addEventListener('beforeprint', refresh);
    return () => window.removeEventListener('beforeprint', refresh);
  }, []);
  return date;
}

export function ResultScreen({
  symptomIds,
  scale,
  onRestart,
  onBackToScale,
  onBackToSymptoms,
  refinements,
  onRefinements,
  received = null,
  onStartOwn,
}: ResultScreenProps): JSX.Element {
  const est = useMemo(() => estimate(symptomIds, scale, refinements), [symptomIds, scale, refinements]);
  const diag = useMemo(() => diagnose(symptomIds), [symptomIds]);

  const [mode, setMode] = useState<MapMode>('sick');
  const [selected, setSelected] = useState<string | null>(null);
  const [openLine, setOpenLine] = useState<string | null>(null);
  /**
   * Ключ перезапуска каскада. Без него возврат на «как есть» показывал бы карту
   * уже зажжённой: CSS-анимация не играет повторно, пока узел не пересоздан.
   */
  const [runKey, setRunKey] = useState(0);

  // выбор шагов живёт в logic и заперт тестом — в компоненте его не проверить
  const steps = useMemo(() => pickSteps(est), [est]);

  /**
   * 🔴 ПОКАЗЫВАЮТСЯ ВСЕ СТРОКИ. Раньше мелкие прятались порогом, но в сумму
   * входили — и столбик у человека не сходился с числом в шапке. Замер ревью:
   * бывали расклады, где скрыты ВСЕ строки, и под заголовком «Откуда это число»
   * оставалась пустая таблица при непустом числе. Для страницы, которая
   * обещает «пересчитайте сами», это худший из возможных дефектов.
   */
  const shownLines = est.lines;

  /**
   * Сходятся ли ответы между собой. 🔴 НЕ ГЕЙТ, А НАХОДКА: раньше здесь был
   * ранний выход на экран отказа считать — его получала половина сетки
   * пресетов (310 из 625), и человек уходил, не увидев диагноза. Теперь число
   * показывается всегда, а расхождение стоит отдельным блоком под ним.
   */
  const consistency = useMemo(() => consistencyOf(scale), [scale]);

  /**
   * РАМКА РОСТА. Число удвоения не заявляется, а считается тем же расчётом с
   * удвоенным потоком заявок — читатель может вернуться, выбрать следующий
   * пресет заявок и получить примерно то же. Проверяемость здесь важнее
   * красоты: ровно на этом абзаце основатель либо признаёт задачу, либо нет.
   */
  const growth = useMemo(() => {
    const doubled = estimate(symptomIds, { ...scale, leads: scale.leads * 2 }, refinements);
    return {
      /* год — с тем же «до», что месяц: см. `yearRange` */
      year: yearRange(est),
      doubled: doubled.moneyRounded,
      /** ручные часы в пересчёте на людей на полной занятости */
      fte: est.hours.high / CAPACITY.hoursPerEmployeeMonth,
    };
  }, [symptomIds, scale, refinements, est]);

  /**
   * 🔴 ЧИСЛА ШАПКИ — ОДИН ИСТОЧНИК НА ВЕСЬ ЭКРАН. Подпись под картой в режиме
   * «как может быть» называет ровно те же деньги и часы, что стоят в приговоре.
   * Собрать их там заново означало бы завести второй маршрут к тому же числу —
   * и первое же расхождение форматирования читалось бы как ошибка расчёта.
   */
  /* «до $200», а не «$0–200» — тем же маршрутом, что в сообщении команде */
  const heroMoney = verdictMoney(est);
  const heroHours = verdictHours(est);
  /**
   * 🔴 УДВОЕНИЕ, КОТОРОЕ НИЧЕГО НЕ МЕНЯЕТ, НЕ ПОКАЗЫВАЕТСЯ (аудит стыков: 20
   * раскладов из 1875). Когда сумма упёрлась в размер компании, удвоенный поток
   * даёт то же округлённое число, и строка «потери станут $X» при приговоре $X
   * опровергала собственный тезис «рост умножает беспорядок».
   */
  const doubledMoney = moneyRangeText(growth.doubled, est.currency);
  const doublingShown = doubledMoney !== heroMoney;
  /** открыт по пересланной ссылке и ещё не тронут: соседи приговора говорят «этот расчёт» */
  const isReceived = received !== null;
  /* часы уходят голым диапазоном: единицу измерения дописывает сама подпись —
     иначе на экран выходит «38–65 в месяц» (замер на живой странице) */
  const healthyWorth = COPY.result.healthyWorth(est.money.high > 0 ? heroMoney : null, heroHours);

  /**
   * Куда ведёт кнопка и что на ней написано — решает `buildCtaTarget`, а не
   * разметка: мессенджер, если handle задан, иначе страница команды. В
   * мессенджер уходит первое сообщение с числами (человек видит его до
   * отправки), в адрес страницы расчёт НЕ кладётся. `null` — не задано ни
   * одного адреса, кнопки нет вовсе (см. `copy.ts`).
   */
  const cta = useMemo(
    () => buildCtaTarget(est, scale, undefined, undefined, isReceived),
    [est, scale, isReceived],
  );
  const printDate = usePrintDate();

  /**
   * Выбор участка. Пустая строка приходит с карты и с легенды как «снять
   * выделение» — повторный тап по тому же узлу обязан выпускать из фокус-режима,
   * иначе с карты нет выхода.
   */
  function pick(nodeId: string): void {
    setSelected(nodeId === '' ? null : nodeId);
  }

  function switchMode(next: MapMode): void {
    if (next === mode) return;
    setMode(next);
    if (next === 'sick') setRunKey((k) => k + 1);
  }

  return (
    <>
      <PrintHead scale={scale} date={printDate} />
      {/* чужой расчёт подписан как чужой — до числа, а не после (см. `ReceivedNote`) */}
      {isReceived && <ReceivedNote scale={scale} onStartOwn={onStartOwn ?? onRestart} />}
      <section className="verdict">
        <p className="verdict-line">
          {isReceived ? COPY.received.verdictLead : COPY.result.verdictLead}
          <span className="amount" style={{ ['--rise' as string]: `${MOTION.heroReveal}ms` }}>
            {/* мельче шага валюты — говорим «меньше X», а не выдумываем сумму */}
            {heroMoney}
          </span>
          {COPY.result.verdictTail}
          {heroHours !== null && (
            <>
              {' '}
              <span className="hours">
                {COPY.result.hoursLead} <span className="nb">{heroHours}</span> {COPY.result.hoursTail(heroHours)}
              </span>
            </>
          )}
        </p>
        <p className="fineprint">
          {COPY.result.disclaimer(est.symptomsUsed, est.answersUsed - est.symptomsUsed)}
          {(est.capped.time || est.capped.money) && (
            <>
              {' '}
              {isReceived ? COPY.received.cappedNote : COPY.result.cappedNote}
            </>
          )}
        </p>
      </section>

      {/* расхождение в ответах — под числом, а не вместо него (см. `GapFinding`);
          одиночке не показывается — решение и причина в `showsGap` */}
      {showsGap(scale) && <GapFinding consistency={consistency} scale={scale} onFix={onBackToScale} received={isReceived} />}

      {/*
        РАМКА РОСТА. Стоит сразу под приговором и до разбивки: основателю нужно
        не «сколько теряете», а «что это делает с ростом» — иначе он читает
        страницу как предложение экономить, а экономия ему неинтересна.
      */}
      {/*
        🔴 РАМКА РОСТА ВЕРНУЛАСЬ И ПРИ РАСХОЖДЕНИИ. Её прятали, потому что она
        спорила с удалённым абзацем «главный вопрос крупнее потерь выше». Новый
        блок говорит обратное — «тогда всё в порядке, и расчёт выше верен», — и
        рамка роста этому расчёту не противоречит, а продолжает его.
      */}
      {!est.belowStep && est.money.high > 0 && (
        <section className="growth">
          <h2 className="btitle">{isReceived ? COPY.received.growthTitle : COPY.result.growthTitle}</h2>
          <p>{COPY.result.growthYear(moneyRangeText(growth.year, est.currency))}</p>
          {doublingShown && <p>{COPY.result.growthDouble(doubledMoney)}</p>}
          {est.hours.high >= 40 && (
            <p>
              {(isReceived ? COPY.received.growthHire : COPY.result.growthHire)(
                `${growth.fte.toFixed(1).replace('.', ',')} человека`,
              )}
            </p>
          )}
        </section>
      )}

      {/* на десктопе разбор и карта встают рядом: число и схема, которую оно
          описывает, должны быть перед глазами одновременно */}
      <div className="result-grid">
      <section className="block">
        {/* `bhead` — заголовок с вводными строками одним куском: на печати он
            не остаётся внизу листа, пока таблица уехала на следующий (замер
            PDF: «Откуда это число» стоял последней строкой стр. 1) */}
        <div className="bhead">
        <h2 className="btitle">{COPY.result.breakdownTitle}</h2>
        {/* призывы «Нажмите…» — отдельными строками с `no-print`: на бумаге
            нажимать нечего, а смысловая часть подсказки остаётся (см. `copy.ts`) */}
        <p className="note">
          {COPY.result.breakdownHint} <span className="no-print">{COPY.result.breakdownTap}</span>
        </p>
        <p className="precision">
          {(isReceived ? COPY.received.precision : COPY.result.precision)(
            est.precision.refined,
            est.precision.total,
            `×${est.precision.spread.toFixed(1).replace('.', ',')}`,
          )}
          {est.precision.refined === 0 && (
            <>
              {' '}
              <span className="no-print">{COPY.result.precisionTap}</span>
            </>
          )}
        </p>
        </div>
        <Breakdown
          lines={shownLines}
          currency={est.currency}
          received={isReceived}
          openId={openLine}
          onToggle={(id) => setOpenLine((cur) => (cur === id ? null : id))}
          refinements={refinements}
          onRefine={(id, value) => {
            const next = { ...refinements };
            if (value === null) delete next[id];
            else next[id] = value;
            onRefinements(next);
          }}
        />
      </section>

      <section className="block map-col">
        <h2 className="btitle">{COPY.result.mapTitle}</h2>
        <p className="note">
          {COPY.result.mapHint} <span className="no-print">{COPY.result.mapTap}</span>
        </p>

        <div className="switch" role="group" aria-label={`${COPY.result.compareSick} / ${COPY.result.compareHealthy}`}>
          <button type="button" className={mode === 'sick' ? 'on' : ''} aria-pressed={mode === 'sick'} onClick={() => switchMode('sick')}>
            {COPY.result.compareSick}
          </button>
          <button
            type="button"
            className={mode === 'healthy' ? 'on' : ''}
            aria-pressed={mode === 'healthy'}
            onClick={() => switchMode('healthy')}
          >
            {COPY.result.compareHealthy}
          </button>
        </div>

        <HoneycombTree diagnosis={diag} mode={mode} selected={selected} onSelect={pick} runKey={runKey} />

        {/*
          🔴 РАЗБОР УЧАСТКА СТОИТ СРАЗУ ПОД КАРТОЙ, а не под легендой. Замер: на
          телефоне панель уезжала ниже списка чипов, тап по соте не давал
          видимого отклика в кадре — и это читалось как «карта не отвечает».
        */}
        {selected !== null && <NodeSheet nodeId={selected} diagnosis={diag} mode={mode} />}

        {mode === 'healthy' && (
          <p className="note muted" style={{ marginTop: 'var(--sp-3)' }}>
            {COPY.result.healthyNote(diag.affected, diag.total, healthyWorth)}{' '}
            <span className="no-print">{COPY.result.healthyTap}</span>
          </p>
        )}
        <NodeLegend diagnosis={diag} selected={selected} onSelect={pick} mode={mode} />
      </section>
      </div>

      <section className="block">
        <div className="bhead">
          <h2 className="btitle">{COPY.result.stepsTitle}</h2>
          <p className="note">{isReceived ? COPY.received.stepsHint : COPY.result.stepsHint}</p>
        </div>
        <ol className="steps">
          {steps.map((s, i) => (
            <li key={s.zone}>
              <span className="sn" aria-hidden="true">
                {String(i + 1).padStart(2, '0')}
              </span>
              <span>
                <b>{s.title}</b>
                <span>{s.outcome}</span>
                {/*
                  ПЕРВОЕ ДЕЙСТВИЕ ОТДАЁТСЯ. Ревью: «свести обращения в одно
                  окно» владельцу с пятнадцатью годами в деле не сообщает
                  ничего — он это знает, он не знает КАК. Ничего не отдав, вы не
                  создаёте долга. Одно измеримое действие безопасно: ни
                  инструментов, ни архитектуры в нём по-прежнему нет.
                */}
                <span className="smove">{s.firstMove}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section className="close">
        <h2 className="btitle">{COPY.cta.title}</h2>
        <p>{COPY.cta.text}</p>
        {/*
          🔴 БЕЗ КОНТАКТА КНОПКИ НЕТ. Ссылка в никуда хуже отсутствия ссылки:
          прежний адрес вёл на англоязычный SaaS про билеты, и человек,
          дочитавший расчёт, терялся гарантированно. Заглушка показывается
          только когда не задан НИ мессенджер, НИ страница команды.

          Подпись берётся из цели, а не зашита: кнопка «Написать в Telegram»,
          открывающая форму на странице, обманывает ровно так же, как адрес в
          никуда, — человек нажимает, ожидая мессенджер.
        */}
        {cta === null ? (
          <p className="note muted">{COPY.cta.noContact}</p>
        ) : (
          <>
            <a className="cta" href={cta.href} target="_blank" rel="noopener noreferrer" onClick={() => track('contact')}>
              {cta.label}
            </a>
            {/* 🔴 НА БУМАГЕ КНОПКИ НЕТ — ЕСТЬ АДРЕС. Без этой строки лист,
                пересланный партнёру, не вёл никуда (UX-аудит 2026-09-24).
                Адрес из той же цели, что у кнопки. */}
            <p className="print-only print-contact">{COPY.pdf.contact(ctaAddress(cta))}</p>
          </>
        )}
        {/* платная ступень — одной строкой под бесплатной; пустой `config/offer.ts` = строки нет */}
        <OfferLine />
      </section>

      {/* статья по главному симптому — ПОСЛЕ кнопки разговора, чтобы не уводить
          с неё; нет статьи — нет блока (см. `ArticleLink`, `logic/articles.ts`) */}
      <ArticleLink est={est} received={isReceived} />

      {/*
        ХВОСТ ЭКРАНА — ДВЕ ВТОРИЧНЫЕ КНОПКИ В ОДИН РЯД: «Сохранить в PDF» (окно
        печати браузера, см. `OfferBlock.tsx`) и «Переслать» (ссылка
        восстанавливает этот же расчёт, `logic/result-link`). Прежде PDF стоял
        по центру, «Переслать» — слева под своим заголовком: разнобой.
        На печати ряд уходит целиком.
      */}
      <div className="tail no-print">
        <PdfButton />
        <ShareResult />
      </div>
      <PrintSource />

      {/*
        КАНАЛ АВТОРА — ВТОРИЧНОЕ ДЕЙСТВИЕ. Стоит вне финального блока и под ним:
        внутри блока на десктопе живёт сетка «текст | кнопка», и третий элемент
        встал бы рядом с основной кнопкой на равных. Рисуется всегда, даже без
        контакта — адрес канала задан в коде, а не владельцем позже.
      */}
      <p className="channel">
        <span>{COPY.channel.lead}</span>
        <a className="channel-link" href={COPY.channel.url} target="_blank" rel="noopener noreferrer">
          {COPY.channel.button}
        </a>
      </p>

      {/*
        ПРАВКА ОТВЕТОВ, А НЕ ТОЛЬКО «ПРОЙТИ ЗАНОВО». Расчёт держится на четырёх
        ответах про масштаб и четырнадцати галочках; «не сходится — начните
        сначала» здесь означает пройти всё ради одного пресета. Ответы живут в
        памяти страницы, поэтому возврат ничего не теряет и пересчёт мгновенный.
      */}
      <div className="edit-row">
        {onBackToSymptoms && (
          <button type="button" className="restart" onClick={onBackToSymptoms}>
            {COPY.result.editSymptoms}
          </button>
        )}
        <button type="button" className="restart" onClick={onBackToScale}>
          {COPY.result.editScale}
        </button>
        <button type="button" className="restart" onClick={onRestart}>
          {COPY.result.restart}
        </button>
      </div>
    </>
  );
}
