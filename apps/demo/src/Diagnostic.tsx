/**
 * Корень демо. Состояние — ТОЛЬКО В ПАМЯТИ: ни хранилищ, ни куки, ни запроса на
 * сервер. Перезагрузка страницы = чистый лист, и это требование владельца, а не
 * упрощение: публичная страница не хранит про человека ничего.
 *
 * Отсюда же следует, что бэкенда у демо нет вовсе — собранная статика работает
 * с любого хостинга.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import './tokens.css';
import './app.css';
import './print.css';
import { DEFAULT_CURRENCY } from './config/estimates.js';
import { locationFor, startFromLocation } from './logic/result-link.js';
import { SCALE_QUESTIONS } from './config/scale.js';
import { buildScale, currencyByCode, gapCulpritText, INITIAL_CHOICE, showsGap, type PresetChoice } from './logic/scale-answers.js';
import type { Refinements } from './logic/estimate.js';
import { track, trackPageview } from './logic/track.js';
import { ResultScreen } from './ui/ResultScreen.js';
import { ScaleScreen } from './ui/ScaleScreen.js';
import { SymptomsScreen } from './ui/SymptomsScreen.js';

type Step = 'symptoms' | 'scale' | 'result';
const STEPS: readonly Step[] = ['symptoms', 'scale', 'result'];

/**
 * Марка бренда: красный круг и инерционные дуги-трейл (движение слева направо).
 * Круг всегда красный, дуги берут цвет чернил — так марка работает и на тёмном,
 * и на светлом, если демо когда-нибудь встанет роутом в светлый лендинг.
 */
function Mark(): JSX.Element {
  return (
    <span className="mark">
      {/*
        🔴 viewBox С ЗАПАСОМ. Дуги рисуются штрихом шириной 1,6 и скруглёнными
        концами, то есть выходят за геометрию пути на ~0,8 в каждую сторону.
        При viewBox впритык левая дуга обрезалась краем — марка выглядела
        сломанной. Высота тоже увеличена: дуга поднимается выше центра.
      */}
      <svg width="38" height="16" viewBox="-1 -2 38 16" aria-hidden="true">
        <path d="M2 8a5 5 0 0 1 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.4" />
        <path d="M10 8a5 5 0 0 1 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
        <path d="M18 8a5 5 0 0 1 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="31" cy="7" r="4.2" fill="var(--accent)" />
      </svg>
      {/* страница обязана быть подписана: анонимный калькулятор, который
          спрашивает про оборот, читается как лид-магнит из инфобиза */}
      <b>NERCY</b> · Диагност
    </span>
  );
}

export function Diagnostic(): JSX.Element {
  /*
    🔴 ССЫЛКА ВОССТАНАВЛИВАЕТ РЕЗУЛЬТАТ, А НЕ ТОЛЬКО ГАЛОЧКИ. Решение владельца
    24.09: расчёт пересылают партнёру или директору, и у получателя обязано
    открыться то же число. Галочки, выборы масштаба, валюта и уточнения — во
    фрагменте `#...`, который браузер не отправляет на сервер (подробно —
    `logic/result-link`); `?pain=` с лендинга только читается и сразу
    переезжает во фрагмент. Полный валидный набор открывает сразу экран
    результата; битое молча становится пресетом по умолчанию.

    Читается ОДИН раз, при монтировании: дальше адрес только пишется.
  */
  const [start] = useState(() =>
    startFromLocation(
      typeof window === 'undefined' ? '' : window.location.search,
      typeof window === 'undefined' ? '' : window.location.hash,
      DEFAULT_CURRENCY,
    ),
  );
  const [step, setStep] = useState<Step>(start.openResult ? 'result' : 'symptoms');
  /*
    🔴 БОЛЬ ИЗ ССЫЛКИ ОТМЕЧЕНА СРАЗУ. Человек приходит сюда с лендинга или прямо
    из видео по адресу вида `?pain=chat-leads` — и обязан увидеть свою боль уже
    отмеченной, иначе первый экран выглядит так, будто по ссылке ничего не
    произошло. Разбор общий с лендингом (`logic/deep-link`), slug один на оба
    продукта: переводить нечего, а значит нечему и разъезжаться.

    Чужой или устаревший slug молча отбрасывается — страница открывается
    обычной, пустой.
  */
  const [selected, setSelected] = useState<string[]>(start.pains);
  const [choice, setChoice] = useState<PresetChoice>(start.choice);
  /**
   * на какие вопросы масштаба человек ответил сам — стартовые пресеты не его
   * ответы; пришедшие в ссылке — ответы отправителя, то есть отвеченные
   */
  const [touched, setTouched] = useState<ReadonlySet<string>>(start.touched);
  const [currencyCode, setCurrencyCode] = useState<string>(start.currency);

  /*
    🔴 РЕЖИМ ПОЛУЧАТЕЛЯ. Аудит 24.09: человек открывал пересланную ссылку, читал
    «По ВАШИМ ответам…» и принимал чужое число за своё. Пока результат открыт
    по ссылке — над приговором плашка «это расчёт, который вам переслали» и
    приговор «по этим ответам».

    Режим снимается ПЕРВОЙ СОБСТВЕННОЙ ПРАВКОЙ ответа — галочка, пресет
    масштаба, валюта, уточнение (`ownEdit` ниже, у каждого из четырёх
    обработчиков). Не переходом между экранами: вернуться посмотреть вопросы
    и ничего не поменять — это всё ещё цифры отправителя. И не «сравнением с
    пришедшим»: поправив хоть что-то, человек уже считает своё, и плашка
    «вам переслали» над его собственной правкой была бы неправдой.
  */
  const [fromLink, setFromLink] = useState(start.openResult);
  /*
    Собственная правка — это и есть «начал» (событие 'start'): у получателя
    ссылки она бывает первым действием вообще, минуя галочки первого экрана.
    Без этого получатель, поправивший пресет и открывший расчёт, давал
    'finish' без 'start' — дошедших больше, чем начавших.
  */
  const ownEdit = useCallback(() => {
    track('start');
    setFromLink(false);
  }, []);

  const scale = useMemo(() => buildScale(choice, currencyCode), [choice, currencyCode]);

  // смена экрана возвращает к началу: на телефоне иначе человек попадает в
  // середину нового экрана и не понимает, что произошло
  useEffect(() => {
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'auto' });
  }, [step]);

  /*
    МЕТРИКИ ВОРОНКИ (`logic/track.ts`): только имена шагов, без ответов; при
    пустом `config/analytics.ts` всё это — no-op. Каждое событие уходит не
    чаще раза за жизнь страницы — дедупликация внутри `track`.

    🔴 ПОЛУЧАТЕЛЬ — СВОЁ СОБЫТИЕ, НЕ 'finish' (аудит стыков). Прежде 'finish'
    уходил на любом показе расчёта, включая открытие пересланной ссылки: у
    получателя выходило «открыл → дошёл до конца» без «начал», дошедших больше
    начавших, а его СОБСТВЕННЫЙ проход после «Пройти самому» съедала
    дедупликация. Теперь открытие по ссылке — 'received', а 'finish' — только
    переход «вопросы масштаба → расчёт» по своим ответам.
  */
  useEffect(() => {
    trackPageview();
    if (start.openResult) track('received');
  }, [start]);

  // 'start' — первое действие человека: галочка (через `ownEdit`) или «Дальше»
  // (при боли, пришедшей отмеченной из ссылки, галочку можно и не трогать)
  const toggle = useCallback((id: string) => {
    ownEdit();
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }, [ownEdit]);

  /*
    🔴 ВЫБОР ПИШЕТСЯ В АДРЕС — ИНАЧЕ ОН ОДНОРАЗОВЫЙ. Ревью замерило: диагност
    читал `?pain=`, но не писал; снятая галочка воскресала на F5, а свой набор
    нельзя было ни скопировать, ни прислать — асимметрия с лендингом, где круг
    двусторонний. Пишем через `replaceState`: «назад» должно уводить со
    страницы, а не отматывать чужие галочки.

    Всё остальное в адресе (метки источника, язык) остаётся нетронутым, кроме
    `?pain=`: он переезжает во фрагмент, чтобы F5 не слал беды на сервер.
    Сама запись — ниже, рядом с уточнениями: адрес зависит и от них.
  */

  /**
   * Был ли расчёт показан. От этого зависит только одно: короткий путь назад.
   * Человек, увидевший число и вернувшийся поправить галочку, не должен ради
   * этого заново проходить вопросы масштаба — ответы никуда не делись, они всё
   * это время лежат здесь, в памяти страницы.
   */
  // открытие по ссылке сразу на результате — расчёт уже показан
  const [seenResult, setSeenResult] = useState(start.openResult);
  useEffect(() => {
    if (step === 'result') setSeenResult(true);
  }, [step]);

  /*
    'finish' — ровно переход «вопросы масштаба → расчёт», и только по СВОИМ
    ответам. Возврат к уже посчитанному («К расчёту» с первого экрана) — не
    новый проход; ответы отправителя, пролистанные без правки, — не свой.
  */
  const showResult = useCallback(() => {
    if (!fromLink) track('finish');
    setStep('result');
  }, [fromLink]);

  /**
   * 🔴 УТОЧНЕНИЯ ЖИВУТ ЗДЕСЬ, А НЕ В ЭКРАНЕ РЕЗУЛЬТАТА. Ревью поймало на слове:
   * рядом с кнопками возврата стояло «ответы живут в памяти страницы, поэтому
   * возврат ничего не теряет», а `refinements` лежали в состоянии
   * `ResultScreen`, который при смене шага размонтируется. Замер: расчёт с
   * двумя своими коэффициентами $900–2,1k («уточнено 2 из 3») после возврата к
   * галочкам и обратно превращался в $300–1k, «уточнено 0 из 3» — число падало
   * втрое молча. Пресеты масштаба и валюта переживали, потому что жили здесь;
   * теперь здесь же живут и уточнения.
   */
  const [refinements, setRefinements] = useState<Refinements>(start.refinements);

  /*
    Запись адреса: галочки — всегда, выборы для результата — только когда
    расчёт уже был показан (`seenResult`). Иначе ссылка с первого экрана
    открывала бы у получателя результат на пресетах, которых никто не выбирал.
  */
  useEffect(() => {
    if (typeof window === 'undefined' || !window.history?.replaceState) return;
    const next = locationFor(window.location, {
      pains: selected,
      choice,
      currency: currencyCode,
      refinements,
      withResult: seenResult,
    });
    try {
      window.history.replaceState(null, '', next);
    } catch {
      /*
        Второй рубеж к `safePathname`: адрес, который браузер отказался
        записать, — не повод ронять экран с расчётом в белый лист. Адрес
        останется прежним, страница — рабочей.
      */
    }
  }, [selected, choice, currencyCode, refinements, seenResult]);

  const restart = useCallback(() => {
    setFromLink(false);
    setSelected([]);
    setChoice(INITIAL_CHOICE);
    setCurrencyCode(DEFAULT_CURRENCY);
    setRefinements({});
    setSeenResult(false);
    setTouched(new Set());
    setStep('symptoms');
  }, []);

  const stepIndex = STEPS.indexOf(step);

  return (
    <div className="opsdx">
      <div className="grain" aria-hidden="true" />

      <header className="topbar">
        <Mark />
        {/*
          role="progressbar" вместо голого span с aria-label: у элемента без роли
          aria-label запрещён спецификацией, и проверка доступности справедливо
          на это ругалась. Роль заодно сообщает вспомогательным технологиям не
          только подпись, но и позицию в потоке.
        */}
        <span
          className="progress"
          role="progressbar"
          aria-label={`Шаг ${stepIndex + 1} из ${STEPS.length}`}
          aria-valuemin={1}
          aria-valuemax={STEPS.length}
          aria-valuenow={stepIndex + 1}
        >
          {STEPS.map((s, i) => (
            <i key={s} className={i <= stepIndex ? 'done' : ''} />
          ))}
        </span>
      </header>

      <main className="stage">
        {step === 'symptoms' && (
          <SymptomsScreen
            selected={selected}
            onToggle={toggle}
            onNext={() => {
              track('start');
              setStep('scale');
            }}
            onResume={seenResult ? () => setStep('result') : null}
          />
        )}

        {step === 'scale' && (
          <ScaleScreen
            choice={choice}
            currency={currencyByCode(currencyCode)}
            gap={showsGap(scale)}
            culprit={gapCulpritText(scale)}
            notePlacement={seenResult ? 'top' : touched.size === SCALE_QUESTIONS.length ? 'bottom' : null}
            onChoose={(q, presetId) => {
              ownEdit();
              setChoice((cur) => ({ ...cur, [q]: presetId }));
              setTouched((cur) => new Set(cur).add(q));
            }}
            onCurrency={(code) => {
              ownEdit();
              setCurrencyCode(code);
            }}
            onBack={() => setStep('symptoms')}
            onNext={showResult}
          />
        )}

        {step === 'result' && (
          <ResultScreen
            symptomIds={selected}
            scale={scale}
            onRestart={restart}
            onBackToScale={() => setStep('scale')}
            onBackToSymptoms={() => setStep('symptoms')}
            refinements={refinements}
            onRefinements={(next) => {
              ownEdit();
              setRefinements(next);
            }}
            received={fromLink ? choice : null}
            onStartOwn={restart}
          />
        )}
      </main>

      {/*
        🔴 ДУБЛЬ ОБЕЩАНИЯ УБРАН. Раньше строка «что вы получите» жила ТОЛЬКО
        здесь, в подвале первого экрана — на телефоне это y=1446px при высоте
        экрана 844. Теперь она стоит над списком (`SymptomsScreen`), и повторять
        её внизу значит занимать место у последних пунктов чек-листа.
      */}
    </div>
  );
}
