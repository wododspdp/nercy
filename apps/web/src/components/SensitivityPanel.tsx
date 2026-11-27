/**
 * Ф51-Б3 — «🌪 Откуда неопределённость»: экран для трёх РАЗНЫХ вопросов, которые
 * до сих пор сливались в один.
 *
 * ЗАЧЕМ ПАНЕЛЬ СУЩЕСТВУЕТ. `logic/sensitivity.ts` (торнадо-эластичности,
 * разложение дисперсии, разделение «шум прогона ↔ неопределённость параметров»)
 * лежал в репозитории с единственным потребителем — собственным тестом. По
 * правилу проекта «код без входа для человека не существует» блок на master
 * фактически отсутствовал: посчитать, ЧТО двигает результат, было нечем.
 *
 * Панель отвечает на три вопроса и НЕ ДАЁТ ИХ ПЕРЕПУТАТЬ — в этом весь блок:
 *
 *  1. ГДЕ ДОЛГО — узел с максимумом `delayContribution` (вопрос про УРОВЕНЬ).
 *  2. КТО ИСТОЧНИК РАЗБРОСА — узел с максимальной долей дисперсии итога
 *     (вопрос про ВТОРОЙ МОМЕНТ).
 *  3. ЧТО ДВИГАЕТ РЕЗУЛЬТАТ — верх торнадо (вопрос про ПРОИЗВОДНУЮ).
 *
 * Максимум производной не обязан стоять там же, где максимум уровня; на
 * эталонной сцене блока это три РАЗНЫХ узла на 12 сидах из 12.
 *
 * ⚠ ВСЕ ЧИСЛА И ВЕСЬ ТЕКСТ — в `logic/sensitivity.ts`. Здесь только разметка.
 *
 * 🔴 Ф52 п.1 — ПРОВОДКА ЗАПЕРТА. Прежняя приписка гласила: «компонентных тестов
 * в проекте нет, поэтому замок на JSX был бы декорацией; значит панель обязана
 * печатать тексты ДОСЛОВНО». Обязана — и не было ничего, что бы это проверяло:
 * `throw new Error('МУТАНТ')` в теле этой панели пережил ВЕСЬ набор (158 файлов
 * / 3325 тестов), потому что компонент не исполнялся ни одним тестом. Решения
 * «что показать, каким числом» вынесены в чистый `logic/sensitivity-view.ts`,
 * разметка — в чистую `SensitivityView`, которой всё передают параметром; и то,
 * и другое рендерит `sensitivity-panel.test.ts` (`renderToStaticMarkup`,
 * окружение `node`) — тот же приём, что у `WarmupDiagnosisView` и `BalanceView`.
 *
 * ⚠ Панель СВЁРНУТА по умолчанию и считает ТОЛЬКО по кнопке. Торнадо — это
 * R·(2P+1) прогонов движка (на эталонной сцене 270), и открывать вкладку в
 * счёт на десяток секунд нельзя. Цена названа ЧИСЛОМ до запуска, а не после.
 */
import { useEffect, useMemo, useState } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import {
  planTornado, runTornado, decomposeVariance, splitUncertainty,
  tornadoCaption, divergenceVerdict,
  SENS_METRICS, TORNADO_DEFAULT_SHIFT,
  type SensMetricId, type SensRunCfg, type TornadoPlan, type TornadoReport,
  type VarianceDecomposition, type UncertaintySplit,
} from '../logic/sensitivity.js';
import {
  costLine, runWindowLine, reportStaleNote, blockedNote, droppedNote,
  tornadoBars, varianceView, uncertaintyView, metricFooter,
  type TornadoBar, type VarianceView, type UncertaintyView,
} from '../logic/sensitivity-view.js';
import { type RunWindow } from '../logic/window-freshness.js';
import { Panel } from './Panel.js';
import { robustTornadoCfg, sensRobustness, tornadoRobustness } from '../logic/report-sections.js';
import { useReportStore, ensureReportSaved, reportCalcFor } from '../report-store.js';
import type { Robustness } from '../logic/robustness.js';
import { RobustnessBlock } from './RobustnessView.js';

function NumField({
  label, value, onChange, width = 74, title,
}: {
  label: string; value: number; onChange: (n: number) => void; width?: number; title?: string;
}): JSX.Element {
  return (
    <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 5 }} title={title}>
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

/* ── торнадо ── */

/**
 * Классическая диаграмма: полосы по обе стороны от нуля, отсортированные по
 * модулю. Знак — это НАПРАВЛЕНИЕ (вправо «параметр вверх — итог вверх»), и он
 * обязан читаться геометрией, а не только цифрой в подписи.
 *
 * ⚠ Значимость печатается СЛОВАМИ в строке под полосой (`tornadoRowText`), а не
 * только заливкой: цвет один информацию не несёт (WCAG 1.4.1).
 */
function TornadoChart({ bars }: { bars: TornadoBar[] }): JSX.Element | null {
  if (bars.length === 0) return null;

  return (
    <div data-testid="sens-tornado" style={{ display: 'grid', gap: 3, marginTop: 6 }}>
      {bars.map((b, i) => (
        <div key={b.paramId} data-testid={`sens-row-${i}`} data-param={b.paramId}>
          <div className="row" style={{ margin: 0, gap: 6, alignItems: 'center' }}>
            <span
              className="muted"
              style={{ fontSize: 'var(--t-note)', width: 132, flex: '0 0 132px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              title={b.label}
            >{b.label}</span>
            {/* ось нуля посередине: слева «итог падает», справа «итог растёт» */}
            <span style={{ position: 'relative', flex: 1, height: 13, background: 'var(--surface-sunken)', borderRadius: 3 }}>
              <span style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 1, background: 'var(--line-strong)' }} />
              <span
                data-testid={`sens-bar-${i}`}
                style={{
                  position: 'absolute', top: 2, bottom: 2,
                  ...(b.negative ? { right: '50%' } : { left: '50%' }),
                  width: b.widthPct,
                  background: b.significant ? 'var(--s1)' : 'var(--line-strong)',
                  borderRadius: 2,
                }}
              />
            </span>
            <span className="num" style={{ fontSize: 'var(--t-note)', width: 62, textAlign: 'right' }}>
              {b.value}
            </span>
          </div>
          <div className="muted" style={{ fontSize: 'var(--t-note)', paddingLeft: 138 }}>
            {b.rowText}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ── разложение дисперсии ── */

function VarianceTable({ view }: { view: VarianceView }): JSX.Element {
  if (view.note !== null) {
    return <div className="note t-warn" data-testid="sens-var-note">⚠ {view.note}</div>;
  }
  return (
    <>
      <table data-testid="sens-var-table" style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 4 }}>
        <thead>
          <tr className="muted">
            <th style={{ textAlign: 'left' }}>узел</th>
            <th style={{ textAlign: 'right' }}>доля дисперсии</th>
            <th style={{ textAlign: 'right' }}>Σ ожидания</th>
            <th style={{ textAlign: 'right' }}>на заявку</th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={r.nodeId} data-testid={`sens-var-${r.nodeId}`} className={r.residual ? 'muted' : undefined}>
              <td>
                {r.nodeId}
                {r.marks.map((m) => <b key={m.text} className={m.warn ? 't-warn' : undefined}> {m.text}</b>)}
              </td>
              <td className="num" style={{ textAlign: 'right' }}>{r.share}</td>
              <td className="num" style={{ textAlign: 'right' }}>{r.delay}</td>
              <td className="num" style={{ textAlign: 'right' }}>{r.level}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
        Доли складываются в 1 РОВНО — это тождество Var(y) = Σ Cov(y, xₖ) + Cov(y, остаток), а не эвристика.
        Отрицательная доля — узел, который итог СТАБИЛИЗИРУЕТ, и она не обрезается: обрезка сломала бы сумму.
        {' '}{view.footer}
      </div>
    </>
  );
}

/* ── два источника неопределённости ── */

function UncertaintyBlock({ view }: { view: UncertaintyView }): JSX.Element {
  return (
    <div style={{ marginTop: 8 }}>
      <div className="note" data-testid="sens-uncertainty" style={{ fontWeight: 600 }}>{view.verdict}</div>

      {view.terms.length > 0 && (
        <table data-testid="sens-terms" style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 4 }}>
          <thead>
            <tr className="muted">
              <th style={{ textAlign: 'left' }}>рычаг (замер или вилка)</th>
              <th style={{ textAlign: 'right' }}>E</th>
              <th style={{ textAlign: 'right' }}>неточность</th>
              <th style={{ textAlign: 'right' }}>вклад |E·SE/θ|</th>
            </tr>
          </thead>
          <tbody>
            {view.terms.map((t) => (
              <tr key={t.paramId} data-testid={`sens-term-${t.paramId}`}>
                <td>{t.label}</td>
                <td className="num" style={{ textAlign: 'right' }}>{t.elasticity}</td>
                <td className="num" style={{ textAlign: 'right' }}>{t.relSe}</td>
                <td className="num" style={{ textAlign: 'right' }}>{t.contribution}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/*
        🔴 ОТСЕЧЁННОЕ — НА ЭКРАН, а не в тишину. Рычаг, точность которого лог
        знает, но эластичности нет, делает ±X НИЖНЕЙ ГРАНИЦЕЙ. Без этого списка
        «на параметры приходится 92 %» читается как полный ответ (ревью H-3).
      */}
      {view.omitted !== null && (
        <div
          data-testid="sens-omitted"
          style={{ fontSize: 'var(--t-note)', marginTop: 4, padding: '5px 7px', borderRadius: 6, background: 'var(--warn-wash)', border: '1px solid var(--warn-line)' }}
        >
          <b>{view.omitted.header}</b>
          <ul style={{ margin: '3px 0 0', paddingLeft: 18 }}>
            {view.omitted.items.map((o) => (
              <li key={o.paramId} data-testid={`sens-omit-${o.paramId}`}>{o.text}</li>
            ))}
          </ul>
        </div>
      )}
      {view.gaps !== null && (
        <div
          data-testid="sens-gaps"
          style={{ fontSize: 'var(--t-note)', marginTop: 4, padding: '5px 7px', borderRadius: 6, background: 'var(--warn-wash)', border: '1px solid var(--warn-line)' }}
        >
          <b>{view.gaps.header}</b>
          <ul style={{ margin: '3px 0 0', paddingLeft: 18 }}>
            {view.gaps.items.map((o) => (
              <li key={o.paramId} data-testid={`sens-gap-${o.paramId}`}>{o.text}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ── Б-280: на чём держится вывод / что измерить — по этому же торнадо (блок — общий, `RobustnessView`) ── */

/** Вход «держится» вкладки — словами под блоком. */
export const SENS_ROBUST_BASIS = 'По этому торнадо (метрика и сдвиг — выше). Разброс итога при всех вилках сразу — в «Отчёте» (Выгрузка → ∑ Посчитать).';

/* ── разметка панели: ЧИСТАЯ, всё приходит параметром ── */

/**
 * 🔴 Ф52 п.1: РАЗМЕТКА ВЫНЕСЕНА, ЧТОБЫ ЕЁ МОЖНО БЫЛО ЗАПЕРЕТЬ.
 *
 * Стор сюда не ходит: на серверном рендере он отдаёт начальное состояние, и
 * замок через панель проверял бы пустой экран (тот же зонд, что в
 * `distribution-panel.test.ts`). Всё, о чём панель утверждает числами,
 * приходит параметром — и потому проверяемо.
 */
export function SensitivityView({
  plan, staleNote, seed, warmup, horizon, metric, shiftPct, R, busy, msg, rep, vd, split, robust = null, robustBasis = SENS_ROBUST_BASIS,
  onMetric, onShiftPct, onR, onRun,
}: {
  plan: TornadoPlan;
  /** плашка «отчёт посчитан на ДРУГОМ окне»; null — расхождения нет */
  staleNote: string | null;
  seed: number; warmup: number; horizon: number;
  metric: SensMetricId; shiftPct: number; R: number;
  busy: boolean; msg: string;
  rep: TornadoReport | null;
  vd: VarianceDecomposition | null;
  split: UncertaintySplit | null;
  /** Б-280: «держится / измерить» по этому торнадо (`tornadoRobustness`); null — не посчитано или торнадо отказано */
  robust?: Robustness | null;
  /** Б-301: на каком входе посчитано «держится» (и совпал ли он с «Отчётом») */
  robustBasis?: string;
  onMetric: (m: SensMetricId) => void;
  onShiftPct: (v: number) => void;
  onR: (v: number) => void;
  onRun: () => void;
}): JSX.Element {
  const cost = costLine(plan);
  const blocked = blockedNote(plan);
  const dropped = droppedNote(plan);

  return (
    <>
      <div className="note muted" data-testid="sens-intro">
        Таблица итогов отвечает только на вопрос <b>ГДЕ ДОЛГО</b>. Здесь ещё два, и ответы у них
        РАЗНЫЕ: <b>ЧТО ДВИГАЕТ РЕЗУЛЬТАТ</b> (производная — торнадо) и <b>КТО ИСТОЧНИК РАЗБРОСА</b>
        {' '}(второй момент — разложение дисперсии). Чинить узкое место и гасить разброс — разные
        работы на разных узлах, и путать их дорого.
      </div>

      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
        <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          метрика
          <select data-testid="sens-metric" value={metric} onChange={(e) => onMetric(e.target.value as SensMetricId)}>
            {SENS_METRICS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <NumField
          label="сдвиг ±%"
          value={shiftPct}
          onChange={onShiftPct}
          title="один и тот же ОТНОСИТЕЛЬНЫЙ сдвиг у всех рычагов — только так сравнимы параметры разной размерности"
        />
        <NumField label="R" value={R} onChange={onR} width={62} />
        <span className="note muted" data-testid="sens-window">{runWindowLine(seed, warmup, horizon)}</span>
      </div>

      {/*
        🔴 РЕВЬЮ (MED-7): шапка выше — ЖИВАЯ, а отчёт ниже мог быть посчитан на
        другом окне. Молчать об этом нельзя: числа под живой подписью читаются
        как посчитанные по ней.
      */}
      {staleNote !== null && (
        <div className="note t-warn" data-testid="sens-stale" style={{ marginTop: 6, fontWeight: 600 }}>⚠ {staleNote}</div>
      )}

      <div
        data-testid="sens-cost"
        data-state={cost.refused ? 'refused' : 'ok'}
        style={{
          fontSize: 'var(--t-note)', marginTop: 6, padding: '5px 7px', borderRadius: 6,
          background: cost.refused ? 'var(--crit-wash)' : 'var(--surface-sunken)',
          border: `1px solid ${cost.refused ? 'var(--warn-line)' : 'var(--line)'}`,
        }}
      >
        <b>{cost.head}</b> {cost.text}
        {cost.secondsText !== '' && <> <b>{cost.secondsText}</b>.</>}
      </div>

      <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 6 }}>
        <button
          className="primary"
          data-testid="sens-run"
          disabled={busy || cost.refused}
          onClick={onRun}
        >{busy ? '…считаю' : '🌪 Построить торнадо'}</button>
        {msg !== '' && <span className="muted" data-testid="sens-msg" style={{ fontSize: 'var(--t-note)' }}>{msg}</span>}
      </div>

      {/*
        Заблокированные рычаги показываются ВСЕГДА, ещё до запуска. Пустое место
        в торнадо читается как «параметр не важен», а на деле он может быть
        просто несдвигаемым — это другой ответ.
      */}
      {blocked !== null && (
        <div className="muted" data-testid="sens-blocked" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
          <b>{blocked.header}</b> {blocked.text}
        </div>
      )}
      {dropped !== null && (
        <div
          data-testid="sens-dropped"
          style={{ fontSize: 'var(--t-note)', marginTop: 4, padding: '5px 7px', borderRadius: 6, background: 'var(--warn-wash)', border: '1px solid var(--warn-line)' }}
        >
          <b>{dropped.header}</b> {dropped.text}. Их в торнадо НЕТ — и в параметрической
          неопределённости ниже тоже.
        </div>
      )}

      {rep !== null && rep.refusal === undefined && (
        <div style={{ marginTop: 10 }}>
          <div className="note muted" data-testid="sens-caption">{tornadoCaption(rep)}</div>
          <TornadoChart bars={tornadoBars(rep)} />

          {vd !== null && (
            <>
              <div className="note" data-testid="sens-divergence" style={{ marginTop: 10, fontWeight: 600 }}>
                {divergenceVerdict(vd, rep)}
              </div>
              <VarianceTable view={varianceView(vd)} />
            </>
          )}

          {split !== null && <UncertaintyBlock view={uncertaintyView(split)} />}

          {robust !== null && <RobustnessBlock robust={robust} basis={robustBasis} />}
        </div>
      )}

      {rep !== null && rep.refusal !== undefined && (
        <div className="note t-crit" data-testid="sens-refusal" style={{ marginTop: 8 }}>{tornadoCaption(rep)}</div>
      )}

      <div className="note muted" data-testid="sens-metric-footer" style={{ marginTop: 8 }}>
        {metricFooter(rep)} Ранг рычагов зависит от РАЗМЕРА сдвига —
        при другом ±% порядок может измениться, поэтому он всегда напечатан в подписи.
      </div>
    </>
  );
}

/* ── панель: проводка стор → View ── */

export function SensitivityPanel(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const seed = useSandboxStore((s) => s.seed);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  const replications = useSandboxStore((s) => s.replications);

  const [metric, setMetric] = useState<SensMetricId>('leadMean');
  const [shiftPct, setShiftPct] = useState(TORNADO_DEFAULT_SHIFT * 100);
  const [R, setR] = useState(Math.max(2, replications));
  const [rep, setRep] = useState<TornadoReport | null>(null);
  /**
   * 🔴 РЕВЬЮ (MED-7): ОТЧЁТ ПЕРЕЖИВАЛ СМЕНУ ОКНА. Шапка панели печатает прогрев
   * и горизонт ЖИВЬЁМ из стора, а торнадо, разложение дисперсии и разделение
   * неопределённости остаются посчитанными на прежнем окне — до Ф51 это было
   * невозможно (окно не менялось), теперь возможно. Снимок окна хранится рядом
   * с отчётом, и расхождение объявляется вслух.
   */
  const [repWindow, setRepWindow] = useState<RunWindow | null>(null);
  const staleNote = reportStaleNote(rep, repWindow, { warmup, horizon });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  // этап 1 (аудит 07.11): вилки из меток чисел — плечи до краёв вилки; П1.5: те же настройки у `ops explain`
  // Б-301: тот же вход торнадо, что у «держится» Отчёта (`robustTornadoCfg`: вилки меток, слабые метки первыми)
  const cfg: SensRunCfg = robustTornadoCfg({ seed, R, warmup, horizon }, metric, shiftPct);

  /*
   * Ревью Ф51 (та же находка, что чинили у соседей): план считался бы на КАЖДЫЙ
   * рендер — а это полный обход рычагов сети и оценка событий на каждое нажатие
   * клавиши в поле «R». Зависимости точные: сеть и ровно те поля прогона, из
   * которых план и состоит.
   */
  const plan = useMemo(
    () => planTornado(net, cfg),
    [net, seed, warmup, horizon, metric, cfg.R],
  );

  /*
   * Разложение и разделение — производные от УЖЕ посчитанного отчёта, лишних
   * прогонов не стоят, но обход реплик × узлов на каждый рендер стоят. Ключ —
   * сам отчёт: он заменяется целиком, а не мутируется.
   */
  const vd = useMemo(() => (rep === null ? null : decomposeVariance(rep.baseReps)), [rep]);
  const split = useMemo(() => (rep === null ? null : splitUncertainty(net, rep)), [net, rep]);
  // Б-280: тот же modelRobustness, что в Отчёте, — по этому торнадо (без второго расчёта)
  const own = useMemo(() => (rep === null ? null : tornadoRobustness(net, rep)), [net, rep]);
  // Б-301: вход совпал с «Отчётом» и он посчитан (для этих модели и прогона) — его вывод дословно; иначе свой с подписью входа
  const result = useSandboxStore((s) => s.result);
  const repLive = useReportStore((s) => s.live);
  const repSaved = useReportStore((s) => s.saved);
  useEffect(ensureReportSaved, []);
  const reportGot = reportCalcFor({ live: repLive, saved: repSaved }, net, { seed, warmup, horizon, replications }, result);
  const reportFor = reportGot.data !== null && (reportGot.state === 'fresh' || reportGot.state === 'saved') ? { robust: reportGot.data.robust, R: Math.max(2, Math.round(replications)) } : null;
  const shown = rep === null ? null : sensRobustness(own, { metric, shiftPct, R: cfg.R }, reportFor);

  const go = async (): Promise<void> => {
    if (plan.refusal !== undefined) return;
    const netAtStart = net;
    setBusy(true);
    setRep(null);
    setMsg(`${plan.runs} прогонов движка — считаю, вкладка замрёт…`);
    // макротик, чтобы «считаю» успело нарисоваться: сам торнадо синхронный,
    // и живой полосы прогресса тут не будет — обещать её было бы враньём
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    try {
      const r = runTornado(netAtStart, cfg);
      if (useSandboxStore.getState().net !== netAtStart) {
        setMsg('⚠ Сеть изменилась во время счёта — результат отброшен, запусти заново.');
        return;
      }
      setRep(r);
      // окно, на котором отчёт посчитан, — рядом с ним: шапка печатает живое,
      // и без снимка расхождение было бы необнаружимо
      setRepWindow({ warmup: cfg.warmup, horizon: cfg.horizon });
      setMsg(r.refusal !== undefined ? '' : `Готово: ${r.runs} прогонов.`);
    } catch (e) {
      setMsg(`Ошибка: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="🌪 Откуда неопределённость: что двигает результат и чем это лечится" collapsible defaultOpen={false}>
      <SensitivityView
        plan={plan}
        staleNote={staleNote}
        seed={seed}
        warmup={warmup}
        horizon={horizon}
        metric={metric}
        shiftPct={shiftPct}
        R={R}
        busy={busy}
        msg={msg}
        rep={rep}
        vd={vd}
        split={split}
        robust={shown?.robust ?? null}
        robustBasis={shown?.basis ?? SENS_ROBUST_BASIS}
        onMetric={(m) => { setMetric(m); setRep(null); }}
        onShiftPct={(v) => { setShiftPct(v); setRep(null); }}
        onR={(v) => { setR(v); setRep(null); }}
        onRun={() => { void go(); }}
      />
    </Panel>
  );
}
