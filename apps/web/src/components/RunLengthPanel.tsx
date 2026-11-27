/**
 * Ф51-Б2 — панель «Выход на режим и длина прогона».
 *
 * До неё `warmup` и число репликаций были числами, которые никто не проверял:
 * прогрев вообще зашит константой 1000, а R человек крутит на глаз. Модель при
 * этом молчала о двух вещах — вышла ли она на режим и хватило ли точности, — то
 * есть намерить мусор было можно, а узнать об этом неоткуда.
 *
 * Панель отвечает на оба вопроса СЛОВАМИ и ЧИСЛОМ:
 *
 *  1. «Прогрева не хватает — нужно ≈2 850, задано 1 000, это в 2.9 раза больше»
 *     (замер на тандеме ρ=0.95, `run-length.test.ts`), либо «хватает, запас 8×»
 *     на лёгкой сети — диагностика не кричит всегда.
 *  2. «Точность достигнута на R=8» либо ЧЕСТНЫЙ ОТКАЗ «не достигнута за R=25,
 *     нужно ≈245 285 репликаций» — вместо молчаливого среднего.
 *
 * Кнопка «применить прогрев» ЕСТЬ (долг закрыт): раньше её не было потому, что
 * у стора Конструктора не существовало сеттера окна, и диагноз «нужно 2 850»
 * человек мог только прочитать. Диагноз, который нечем исполнить, — половина
 * работы, поэтому сеттер `setRunWindow` дописан, а кнопка НАЗЫВАЕТ ЦЕНУ на
 * себе: прогрев съедает окно наблюдения, и горизонт двигается вместе с ним.
 *
 * Панель при этом осталась самодостаточной: собственные оценки она по-прежнему
 * гоняет с РЕКОМЕНДОВАННЫМ прогревом, не дожидаясь, применит ли его человек.
 */
import { useState } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import { toNetworkCfg } from '../logic/sandbox.js';
import {
  diagnoseWarmupSandbox, sequentialRunLength, batchMeansRunLength,
  METRIC_DENOMINATOR,
  type WarmupDiagnosis, type SequentialRunReport, type BatchMeansRunReport, type RunLengthMetric,
} from '../logic/run-length.js';
import { planWarmupApply, warmupApplyLabel, type WarmupApplyPlan } from '../logic/warmup-apply.js';
import { Panel } from './Panel.js';
import { Estimate } from './Interval.js';

const METRICS: ReadonlyArray<{ id: RunLengthMetric; label: string }> = [
  { id: 'leadMean', label: 'среднее время прохода' },
  { id: 'leadP95', label: 'p95 времени прохода' },
  { id: 'throughput', label: 'пропускная способность' },
  { id: 'Lsystem', label: 'среднее число в системе' },
];

/** Вердикт словом + значком. Цветом ОДНИМ никогда: WCAG 1.4.1. */
const VERDICT_VIEW: Record<WarmupDiagnosis['verdict'], { icon: string; label: string; cls: string }> = {
  'steady-from-start': { icon: '✅', label: 'разгона не видно', cls: 't-good' },
  'warmup-found': { icon: '🌡', label: 'разгон найден', cls: 't-warn' },
  'not-reached': { icon: '⛔', label: 'НА РЕЖИМ НЕ ВЫШЛА', cls: 't-crit' },
  'too-short': { icon: '❓', label: 'мало данных для диагноза', cls: 'muted' },
};

const fmt = (x: number, d = 0): string => (Number.isFinite(x) ? x.toFixed(d) : '—');

function NumField({
  label, value, onChange, width = 90, title,
}: {
  label: string; value: number; onChange: (n: number) => void; width?: number; title?: string;
}): JSX.Element {
  return (
    <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }} title={title}>
      {label}
      <input
        type="number"
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(n);
        }}
        style={{ width, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
      />
    </label>
  );
}

/**
 * 🔴 РЕВЬЮ-2 (LOW-12): РАЗМЕТКА ВЫНЕСЕНА, ЧТОБЫ ЕЁ МОЖНО БЫЛО ЗАПЕРЕТЬ.
 *
 * Ревьюер вставил `throw` в тела трёх панелей — набор из 3260 тестов не
 * заметил: компоненты не исполняются ничем. Решение кнопки уже жило в чистом
 * `warmup-apply.ts` и заперто мутациями, но ПРОВОДКА (что панель зовёт этот
 * модуль и печатает его числа) не проверялась. Тот же приём, что у `BalanceView`
 * и `DistributionView`: чистый компонент, которому всё передают параметром, —
 * его и рендерит замок (`renderToStaticMarkup`, окружение `node`).
 */
export function WarmupDiagnosisView({ diag, warmup, plan, planLabel, running, onApply }: {
  diag: WarmupDiagnosis;
  warmup: number;
  plan: WarmupApplyPlan;
  planLabel: string;
  running: boolean;
  onApply: () => void;
}): JSX.Element | null {
  const v = VERDICT_VIEW[diag.verdict];
  return (<div style={{ marginTop: 8 }}>
          <div className={`note ${v.cls}`} style={{ fontWeight: 700 }}>
            {v.icon} {v.label}
            {diag.refusal === undefined && Number.isFinite(diag.recommendedWarmup) && (
              <>
                {/*
                  🔴 РЕВЬЮ: ЭКРАН СПОРИЛ САМ С СОБОЙ. «Задано» бралось из снимка
                  диагностики, сделанного ДО применения, и после клика панель
                  одновременно утверждала «задано 1000» и «180 уже стоит».
                  Число берётся из стора — живое; отношение пересчитывается по
                  нему же, иначе «0.2×» пережило бы применение.
                */}
                {' · нужно ≈'}<span className="num">{fmt(diag.recommendedWarmup)}</span>
                {', задано '}<span className="num">{fmt(warmup)}</span>
                {' — '}
                <span className="num">
                  {warmup > 0 && Number.isFinite(diag.recommendedWarmup)
                    ? `${(diag.recommendedWarmup / warmup).toFixed(1)}×`
                    : '∞'}
                </span>
              </>
            )}
          </div>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 6 }}>
            <tbody>
              <tr>
                <td className="muted">MSER-5 (минимум дисперсии среднего)</td>
                <td className="num" style={{ textAlign: 'right' }}>{fmt(diag.mserTime)}</td>
                <td className="muted" style={{ paddingLeft: 8 }}>{diag.mser.verdict}</td>
              </tr>
              <tr>
                <td className="muted">Уэлч (вход в шумовую полосу)</td>
                <td className="num" style={{ textAlign: 'right' }}>{fmt(diag.welchTime)}</td>
                <td className="muted" style={{ paddingLeft: 8 }}>{diag.welch.verdict}</td>
              </tr>
            </tbody>
          </table>
          <div className={`note ${diag.agree ? 'muted' : 't-warn'}`} style={{ marginTop: 4 }}>
            {diag.agree
              ? 'два независимых метода согласны — ответу можно верить'
              : '⚠ методы расходятся: берём БОЛЬШИЙ. Недорезанный разгон даёт смещение, '
                + 'а перерезанный — только потерю данных; цена ошибок несимметрична'}
          </div>
          <ul className="note" style={{ marginTop: 6, paddingLeft: 18 }}>
            {diag.lines.map((l, i) => <li key={i} style={{ marginBottom: 3 }}>{l}</li>)}
          </ul>
          {/*
            ПРИМЕНИТЬ РЕКОМЕНДАЦИЮ (долг Ф51-Б2 закрыт здесь).
            Кнопка НАЗЫВАЕТ ЦЕНУ на себе: прогрев съедает окно наблюдения, и
            «применить» молча — значит обменять честный старт на потерю точности
            без ведома человека. Поэтому горизонт двигается вместе с прогревом,
            и оба числа написаны до нажатия.
          */}
          {plan.offered ? (
            <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <button
                // 🔴 РЕВЬЮ (HIGH-3): без `running` кнопка стреляла посреди
                // чанкованного прогона, и результат чужого окна воскресал под
                // зелёной галочкой. Стор такой вызов теперь отвергает — кнопка
                // не должна выглядеть работающей, когда она не сработает.
                disabled={plan.already || running}
                title="прогрев и горизонт прогона Конструктора; посчитанный результат сбрасывается"
                onClick={onApply}
              >
                ⤴ Применить прогрев {plan.warmup}
              </button>
              <span className="note muted">{planLabel}</span>
            </div>
          ) : plan.refusal !== undefined && (
            // отказ НАЗЫВАЕТ причину: «кнопки нет» без объяснения читается как поломка
            <div className="note t-warn" style={{ marginTop: 8 }}>⚠ {plan.refusal}</div>
          )}
        </div>);
}

export function RunLengthPanel(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const seed = useSandboxStore((s) => s.seed);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  const setRunWindow = useSandboxStore((s) => s.setRunWindow);
  const running = useSandboxStore((s) => s.running);

  const [pilotR, setPilotR] = useState(16);
  const [pilotH, setPilotH] = useState(Math.max(20_000, horizon * 3));
  const [diag, setDiag] = useState<WarmupDiagnosis | null>(null);

  const [metric, setMetric] = useState<RunLengthMetric>('leadMean');
  const [targetPct, setTargetPct] = useState(5);
  const [maxR, setMaxR] = useState(60);
  const [seq, setSeq] = useState<SequentialRunReport | null>(null);

  const [batch, setBatch] = useState<BatchMeansRunReport | null>(null);

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  /** Прогрев, с которым считать итог: рекомендованный, если он есть. */
  const effectiveWarmup = diag !== null && Number.isFinite(diag.recommendedWarmup)
    ? Math.round(diag.recommendedWarmup)
    : warmup;
  /**
   * Решение кнопки считает чистый модуль: в JSX его проверить нечем — четыре
   * мутации разметки пережили весь набор (ревью).
   */
  const plan = planWarmupApply(diag, { warmup, horizon });

  const guard = (fn: () => void): void => {
    setErr(null);
    setBusy(true);
    try {
      fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runDiag = (): void => guard(() => {
    setSeq(null);
    setBatch(null);
    setDiag(diagnoseWarmupSandbox(net, {
      seed, R: Math.max(2, Math.round(pilotR)), horizon: pilotH, configuredWarmup: warmup,
    }));
  });

  const runSeq = (): void => guard(() => {
    setSeq(sequentialRunLength(toNetworkCfg(net), {
      seed,
      warmup: effectiveWarmup,
      horizon: Math.max(effectiveWarmup + 1, horizon + effectiveWarmup),
      metric,
      targetRelative: Math.max(0.001, targetPct / 100),
      maxR: Math.max(5, Math.round(maxR)),
    }));
  });

  const runBatch = (): void => guard(() => {
    setBatch(batchMeansRunLength(toNetworkCfg(net), {
      seed,
      warmup: effectiveWarmup,
      // мелкий бакет НУЖЕН: на крупном соседи почти независимы, и поправка
      // батч-средних честно оказывается ≈1 — тогда панель показывает пустое место
      // вместо ответа «наивная формула тут не врёт»
      horizon: Math.max(effectiveWarmup + 1, horizon * 4 + effectiveWarmup),
      points: 2_000,
    }));
  });


  return (
    <Panel title="🌡 Выход на режим и длина прогона" collapsible defaultOpen={false}>
      <div className="note muted">
        Прогрев и число репликаций сейчас задаются на глаз. Здесь модель сама говорит,
        <b> вышла ли она на режим</b> и <b>хватило ли точности</b>. Диагностика идёт по
        ВРЕМЕННО́МУ СРЕДНЕМУ числа в системе — она считает и тех, кто ещё стоит, а не только
        дошедших: метрика «по дождавшимся» делает теряющую заявки сеть «быстрее».
      </div>

      {/* ── 1. прогрев ─────────────────────────────────────────────────── */}
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
        <NumField
          label="горизонт пилота"
          value={pilotH}
          onChange={setPilotH}
          width={110}
          title="пилот всегда идёт БЕЗ прогрева: разгон и есть то, что меряется"
        />
        <NumField label="R пилота" value={pilotR} onChange={setPilotR} width={70} />
        <button className="primary" disabled={busy} onClick={runDiag}>
          {busy ? 'считаю…' : '🌡 Диагностировать прогрев'}
        </button>
      </div>

      {err !== null && <div className="note t-crit" style={{ marginTop: 6 }}>⛔ {err}</div>}

      {diag !== null && (
        <WarmupDiagnosisView
          diag={diag}
          warmup={warmup}
          plan={plan}
          planLabel={warmupApplyLabel(plan, { horizon })}
          running={running}
          onApply={() => setRunWindow(plan.warmup, plan.horizon)}
        />
      )}

      {/* ── 2. последовательная остановка ───────────────────────────────── */}
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
        <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          метрика
          <select value={metric} onChange={(e) => setMetric(e.target.value as RunLengthMetric)}>
            {METRICS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <NumField label="точность, % от среднего" value={targetPct} onChange={setTargetPct} width={70} />
        <NumField label="потолок R" value={maxR} onChange={setMaxR} width={70} />
        <button disabled={busy} onClick={runSeq}>
          {busy ? 'считаю…' : '🎯 Гнать до точности'}
        </button>
      </div>
      <div className="note muted">
        прогрев для итога: <span className="num">{effectiveWarmup}</span>
        {diag !== null ? ' (рекомендованный диагностикой)' : ' (заданный в прогоне — диагностика не запускалась)'}
        {' · знаменатель метрики: '}{METRIC_DENOMINATOR[metric]}
      </div>

      {seq !== null && (
        <div style={{ marginTop: 6 }}>
          {seq.achieved ? (
            <>
              <div className="note t-good" style={{ fontWeight: 700 }}>
                ✅ точность достигнута на R={seq.R} из {seq.runs} прогонов
              </div>
              <Estimate value={seq.mean} lo={seq.ci.lo} hi={seq.ci.hi} n={seq.R} digits={3} />
            </>
          ) : (
            <>
              <div className="note t-crit" style={{ fontWeight: 700 }}>⛔ {seq.refusal}</div>
              {/* ЖИВОЙ ЗАМЕР: отказ обещает словами «Среднее показано, но решение по
                  нему принимать нельзя», а на экране числа НЕ БЫЛО — рисовался один
                  текст. Обещание и экран обязаны совпадать: печатаем оценку вместе с
                  интервалом (он тут заведомо шире цели, и `Estimate` это штрихует). */}
              {Number.isFinite(seq.mean) && (
                <Estimate value={seq.mean} lo={seq.ci.lo} hi={seq.ci.hi} n={seq.R} digits={3} />
              )}
            </>
          )}
          <ul className="note" style={{ marginTop: 4, paddingLeft: 18 }}>
            {seq.lines.map((l, i) => <li key={i} style={{ marginBottom: 3 }}>{l}</li>)}
          </ul>
        </div>
      )}

      {/* ── 3. батч-средние ─────────────────────────────────────────────── */}
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
        <button disabled={busy} onClick={runBatch}>
          {busy ? 'считаю…' : '📏 Батч-средние на ОДНОМ длинном прогоне'}
        </button>
        <span className="note muted">
          R коротких репликаций платят за разгон R раз, один длинный — один раз
        </span>
      </div>

      {batch !== null && (
        <div style={{ marginTop: 6 }}>
          {batch.batch.batches === 0 ? (
            <div className="note t-crit">⛔ {batch.batch.warning ?? batch.refusal}</div>
          ) : (
            <>
              <Estimate
                value={batch.batch.mean}
                lo={batch.batch.ci.lo}
                hi={batch.batch.ci.hi}
                n={batch.batch.batches}
                digits={3}
              />
              <div className={`note ${batch.batch.independent ? 'muted' : 't-warn'}`}>
                наивная формула s/√n дала бы ±{fmt(batch.batch.naiveHalfWidth, 3)} — в{' '}
                <span className="num">{fmt(batch.batch.inflation, 2)}</span> раза у́же настоящего
              </div>
            </>
          )}
          <ul className="note" style={{ marginTop: 4, paddingLeft: 18 }}>
            {batch.lines.map((l, i) => <li key={i} style={{ marginBottom: 3 }}>{l}</li>)}
          </ul>
        </div>
      )}
    </Panel>
  );
}
