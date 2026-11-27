/**
 * Ф26 — сравнение сценариев бок о бок.
 *
 * Инструмент, которым нельзя сравнить два решения, — не инструмент: до этой
 * панели сеть можно было смотреть только по одной, и чтобы сравнить вариант,
 * приходилось переделать сеть и потерять предыдущую.
 *
 * Три правила подачи, каждое следует из замера фазы:
 *
 * 1. **Метрика выбирается ДО прогона, а не переключается после.** Поправка на
 *    множественность считается по числу СЦЕНАРИЕВ; если дать переключать метрику
 *    на готовом отчёте, вернётся подглядывание — смотри все пять метрик и найдёшь
 *    «значимую». Поэтому смена метрики сбрасывает отчёт (§10 плана фазы).
 * 2. **Вердикт несёт РАЗМЕР разницы, а не только метку.** При сильной
 *    синхронизации значимость почти бесплатна: замер показал рост эффекта в
 *    7.9 раза при движении t всего с 11.5 до 16.2.
 * 3. **«Различить нельзя» — это ответ, а не отказ.** Средние всегда различны, и
 *    наивный порядок существует; вместо него показывается, сколько репликаций
 *    нужно, чтобы порядок появился.
 * 4. **Все метрики сразу — только вместе с поправкой на все метрики.** Правило 1
 *    запрещает переключать ось на готовом отчёте, потому что это подглядывание.
 *    Но человеку нужно знать не «изменилось ли p95», а «стало ли лучше», а это
 *    минимум пять осей. Разрешено ровно одно: показать ВСЕ пять одновременно,
 *    подняв порог по размеру всей семьи `(вариантов)×(метрик)`. Тогда «хоть
 *    где-то значимо» перестаёт быть бесплатным: замер на 80 A/A-наборах даёт
 *    17.5% наборов с ложной находкой без поправки против 3.8% с ней.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * Ф52 п.1 — ПРОВОДКА. Панель разделена на ЧИСТУЮ `ScenarioCompareView` (данные
 * внутрь, разметка наружу, ни одного обращения к стору) и проводку стор→View.
 * Причина в замере: `throw new Error('МУТАНТ')` в теле этого компонента пережил
 * весь набор из 3325 тестов — то, что живёт в JSX, не проверялось ничем.
 * Решения экрана вынесены в `logic/scenario-screen.ts` и заперты рендером.
 */
import { Fragment, useEffect, useRef, useState } from 'react';
import { useSandboxStore, currentRepExecutor } from '../sandbox-store.js';
import { autoCompare, compareTarget, type ComparePrecision } from '../logic/compare-auto.js';
import { stableNum, displayHw } from '../logic/precision.js';
import {
  scenarioMetric, metricInCurrency, COMPARE_METRICS,
  type CompareMetricId, type ScenarioReport, type ScenarioSpec,
  type MultiMetricReport,
} from '../logic/scenarios.js';
import {
  ownWindowLine, driftNotes, reportScenarioIds, multiScenarioIds,
  VERDICT_LABEL, METRIC_VERDICT_LABEL, verdictClass, fmt, fmtBudget, neededLabel,
  reportIsOrphan, moneyNotes,
} from '../logic/scenario-screen.js';
import type { RunWindow } from '../logic/window-freshness.js';
import type { SandboxNet } from '../logic/sandbox.js';
import { Why } from './Why.js';
import { compareHeadline } from '../logic/compare-headline.js';
import { Panel } from './Panel.js';
import { paybackCell, type Range } from '../logic/rollout.js';

interface Slot {
  id: string;
  label: string;
  net: SandboxNet;
}

/**
 * Расхождения «живая подпись против снимка» — всегда ПЕРЕД числами, не после.
 *
 * Проверки `notes.length === 0` тут намеренно НЕТ: пустой список и так не даёт
 * разметки, а мёртвая строка — это строка, которую нельзя убить мутацией.
 */
/**
 * Ревью c788f80 №1: полуширина, по которой «Сводка» печатает эту величину, — только если «Сводка» посчитана на тех
 * же окне, сиде и повторах, что колонка значений сравнения. Для метрик, которых в «Сводке» нет, — undefined.
 */
export function summaryHwFor(
  result: { replications: number; meta: { seed: number; warmup: number; horizon: number }; precision?: { met: boolean; byKey: Record<string, import('../logic/precision.js').MetricPrecision> } } | null,
  run: { seed: number; warmup: number; horizon: number },
  metric: CompareMetricId,
  precision: ComparePrecision | null,
): number | undefined {
  const key = metric === 'leadP95' ? 'leadP95' : metric === 'throughput' ? 'throughput' : null;
  if (key === null || result === null || result.precision === undefined || precision === null) return undefined;
  if (result.meta.seed !== run.seed || result.meta.warmup !== run.warmup || result.meta.horizon !== run.horizon) return undefined;
  if (result.replications !== precision.display.R) return undefined;
  return displayHw(result.precision.byKey[key], result.precision.met, key);
}

/** пауза перед автосравнением: кадр с «считаю…» успевает отрисоваться до синхронного счёта */
export const AUTO_RUN_DELAY_MS = 30;

function IntroWrap({ compact, children }: { compact: boolean; children: JSX.Element }): JSX.Element {
  return compact ? <details className="sc-intro"><summary className="note muted">Как считается сравнение</summary>{children}</details> : children;
}

function DriftNotes({ notes }: { notes: string[] }): JSX.Element {
  return (
    <>
      {notes.map((n) => (
        <div key={n} className="note t-warn" data-testid="sc-drift" style={{ marginTop: 6, fontWeight: 600 }}>
          ⚠ {n}
        </div>
      ))}
    </>
  );
}

export function ScenarioCompareView({
  own, current, currentSeed, slots, metric, busy, err, report, multi,
  onAdd, onClear, onMetric, onRun, onRunAll, compactIntro = false, money = [], rollout, unitsPerWeek, precision = null, progress = '', summaryHw, currency,
}: {
  /** калькулятор 12.11: сколько повторов понадобилось и всё ли решено; null — без добора */
  precision?: ComparePrecision | null;
  /**
   * Ревью c788f80 №1: полуширина, по которой «Сводка» выбрала знаки этой величины (если прогон «Сводки» — те же
   * окно, сид и повторы). Тогда «как есть» печатается ТЕМИ ЖЕ знаками, что в «Сводке».
   */
  summaryHw?: number;
  /** что сейчас считается (добор идёт в фоне) */
  progress?: string;
  /** Д3: цена внедрения по варианту (вилка; null — не задана). Нет пропа — колонки окупаемости нет (Конструктор) */
  rollout?: Readonly<Record<string, Range | null>>;
  /** Д3: единица времени сцены — срок в неделях; без неё — в единицах модели */
  unitsPerWeek?: number;
  /** Д2: что в деньгах условно (учебные цены, ставки не заданы) — до чисел */
  money?: string[];
  /** Б-379: валюта модели (`costs.currency`) — подпись денег сравнения; нет — «$», числа те же */
  currency?: string;
  /** UX-аудит 07.11 (Проектировщик): абзац «как считается» свёрнут — над результатом его не читают */
  compactIntro?: boolean;
  /** окно, на котором панель считает (своё, шире дефолтного) */
  own: RunWindow;
  /** окно прогона в Конструкторе — живое */
  current: RunWindow;
  /** сид прогона — живой */
  currentSeed: number;
  slots: ReadonlyArray<{ id: string; label: string }>;
  metric: CompareMetricId;
  busy: boolean;
  err: string | null;
  report: ScenarioReport | null;
  multi: MultiMetricReport | null;
  onAdd: () => void;
  onClear: () => void;
  onMetric: (id: CompareMetricId) => void;
  onRun: () => void;
  onRunAll: () => void;
}): JSX.Element {
  const slotIds = slots.map((s) => s.id);
  /**
   * Подпись отчёта берётся ИЗ ОТЧЁТА: метрика, сид, окно и R — те, на которых
   * числа посчитаны, а не те, что стоят в сторе сейчас.
   */
  const def = report === null ? null : metricInCurrency(scenarioMetric(report.run.metric), currency);
  /** Д2: деньги — деньгами; «не измерено» остаётся подписью */
  const show = (x: number): string => (def?.format && Number.isFinite(x) ? def.format(x) : fmt(x));
  /**
   * Калькулятор 12.11: значение варианта — теми же устойчивыми знаками, что «Сводка» (база = то же число на обоих
   * экранах); разница и её интервал — точно (значимая разница бывает 0,01). Свой формат метрики (%, деньги) — как был.
   */
  const baseId = report?.comparison.baselineId;
  const baseShown = baseId !== undefined ? precision?.display.value[baseId] : undefined;
  // ревью c788f80 №1: значение — оценкой и повторами «Сводки»; знаки — как у «Сводки» (её полуширина), иначе — по цели
  const showRow = (id: string, x: number): string => {
    const v = precision?.display.value[id];
    if (v === undefined || def?.format !== undefined || !Number.isFinite(v)) return show(x);
    const hw = summaryHw ?? (precision?.met && baseShown !== undefined ? compareTarget(metric) * Math.abs(baseShown) : undefined);
    return hw !== undefined ? stableNum(v, hw) : show(v);
  };
  /** Д3: окупаемость — только у денег и только там, где у вариантов бывает цена внедрения */
  const showPayback = def?.id === 'profit' && rollout !== undefined;
  const window = report === null ? 0 : report.run.horizon - report.run.warmup;
  const showDiff = (x: number, d: number): string => (def?.format && Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${def.format(x)}` : x.toFixed(d));
  /**
   * Отчёт по снимкам, которых на экране уже нет, чисел не показывает: читать их
   * не по чему. Остаётся причина словами.
   */
  const reportOrphan = report !== null && reportIsOrphan(reportScenarioIds(report), slotIds);
  const multiOrphan = multi !== null && reportIsOrphan(multiScenarioIds(multi), slotIds);

  return (
    <Panel title="⚖ Сравнение сценариев" collapsible>
      <IntroWrap compact={compactIntro}>
      <div className="note muted">
        Снимите текущую сеть как сценарий, измените её, снимите ещё — и сравните.
        Разница считается парными разностями на общих случайных числах, поэтому
        она не тонет в шуме прогона.
        {' '}
        {/* окно тут СВОЁ — раз так, оба окна обязаны быть названы ЧИСЛАМИ */}
        <span data-testid="sc-window">{ownWindowLine(own, current)}</span>
        {/* условия СЛЕДУЮЩЕГО сравнения: сид тоже берётся из прогона, а не свой */}
        <span data-testid="sc-seed"> Сид прогона: {currentSeed}.</span>
        <Why label="почему числа совпадают со «Сводкой»">
          Окно и сид — как у прогона схемы, поэтому «как есть» здесь — то же число, что в «Сводке». Различить два
          сценария труднее, чем померить один: повторы добираются, пока каждая разница не решится — «лучше», «хуже»
          или «практически равны» (интервал уже ±1% от базы, у хвоста ±2%).
        </Why>
      </div>
      </IntroWrap>

      <div className="row" style={{ marginTop: 8, gap: 8, flexWrap: 'wrap' }}>
        <button onClick={onAdd}>＋ снять текущую сеть</button>
        <button disabled={slots.length === 0} onClick={onClear}>
          очистить
        </button>
        <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          метрика
          <select
            value={metric}
            onChange={(e) => { onMetric(e.target.value as CompareMetricId); }}
          >
            {COMPARE_METRICS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <button
          className="primary"
          disabled={slots.length < 2 || busy}
          onClick={onRun}
        >
          {busy ? 'считаю…' : `▶ сравнить (${slots.length})`}
        </button>
        <button
          disabled={slots.length < 2 || busy}
          onClick={onRunAll}
          title="вердикт по каждой из пяти метрик потока сразу, с поправкой на всю семью сравнений (прибыль — только одиночным сравнением)"
        >
          {busy ? 'считаю…' : '⚖ вердикт по ВСЕМ метрикам'}
        </button>
      </div>
      {/* калькулятор 12.11: что считается сейчас и чем кончился добор */}
      {busy && progress !== '' && <div className="note muted" data-testid="sc-progress">{progress}</div>}
      {!busy && precision !== null && (report !== null || multi !== null) && (
        <div className={precision.met ? 'note muted' : 'note warn'} data-testid="sc-precision">
          {precision.met
            ? `точность: каждая разница решена, база — с точностью «Сводки» (${precision.reps} повторов на вариант)`
            : `⚠ ${precision.note} (${precision.reps} повторов на вариант)`}
        </div>
      )}

      {slots.length > 0 && (
        <div className="note muted" style={{ marginTop: 6 }}>
          снято: {slots.map((s) => s.label).join(' · ')}
          {slots.length < 2 && ' — нужно хотя бы два'}
        </div>
      )}

      {err !== null && (
        <div className="callout callout--crit" style={{ marginTop: 8 }}>
          <b className="t-crit">⛔ {err}</b>
        </div>
      )}

      {report && def && (
        <>
          <DriftNotes notes={driftNotes(
            { window: report.run, seed: report.run.seed, ids: reportScenarioIds(report) },
            { own, seed: currentSeed, slotIds },
          )} />

          {!reportOrphan && (
          <>
          <div className="note muted" style={{ marginTop: 10 }} data-testid="sc-head">
            метрика: <b>{def.label}</b> ({def.lowerIsBetter ? 'меньше — лучше' : 'больше — лучше'}),
            R={report.run.R}, сид {report.run.seed}, окно: прогрев {report.run.warmup},
            горизонт {report.run.horizon}
            {/* знаменатель метрики — на виду: «метрика по выжившим» без него читается как по всем */}
            <div data-testid="sc-denominator">знаменатель: {def.denominator}</div>
          </div>

          {money.map((t) => (
            <div key={t} className="note t-warn" data-testid="sc-money-note" style={{ marginTop: 6 }}>⚠ {t}</div>
          ))}
          {/* UX-аудит 06.11: вывод одной фразой на вариант — до таблицы и статистики */}
          <div className="sc-headline" data-testid="sc-headline">
            {compareHeadline(report.rows, report.comparison.baselineId, def).map((h) => (
              <div key={h.id} className={`sc-headline__row sc-headline__row--${h.tone}`}>{h.tone === 'good' ? '✅ ' : h.tone === 'bad' ? '⚠ ' : '≈ '}{h.text}</div>
            ))}
          </div>

          <table className="data" style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>сценарий</th>
                <th className="n">{def.label}</th>
                <th className="n">разница с базой</th>
                <th className="n">интервал разницы</th>
                <th>вердикт</th>
                <th className="n">потери</th>
                {showPayback && <th>окупаемость</th>}
              </tr>
            </thead>
            <tbody>
              {report.rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.label}</td>
                  <td className="n">{showRow(r.id, r.mean)}</td>
                  <td className="n">
                    {r.id === report.comparison.baselineId ? '—'
                      : Number.isFinite(r.diff) ? showDiff(r.diff, 4) : '—'}
                  </td>
                  <td className="n">
                    {r.id === report.comparison.baselineId ? '—'
                      : Number.isFinite(r.ciLo) ? `${showDiff(r.ciLo, 3)} … ${showDiff(r.ciHi, 3)}` : '—'}
                  </td>
                  {/*
                    База сравнивается сама с собой, поэтому её разность тождественно
                    ноль и вердикт выходил «различить нельзя» — формально верно и
                    бессмысленно для читателя. Базу помечаем базой.
                  */}
                  {r.id === report.comparison.baselineId ? (
                    <td className="muted">база отсчёта</td>
                  ) : (
                    <td className={verdictClass(r.verdict)}>
                      {VERDICT_LABEL[r.verdict] ?? r.verdict}
                      {r.verdict === 'indistinguishable' && neededLabel(r.replicationsNeeded)}
                    </td>
                  )}
                  <td className={`n ${r.lossShare > 0.001 ? 't-warn' : 'muted'}`}>
                    {(r.lossShare * 100).toFixed(1)}%
                  </td>
                  {showPayback && (
                    <td data-testid="sc-payback">
                      {paybackCell(r, {
                        baselineId: report.comparison.baselineId,
                        intendedBaseId: slots[0]?.id,
                        pair: report.comparison.pairwise.find((p) => p.bId === r.id),
                      }, rollout?.[r.id] ?? null, unitsPerWeek, window)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          <div className={`callout ${report.ranking.strictOrder ? 'callout--good' : 'callout--warn'}`} style={{ marginTop: 8 }}>
            <b>{report.ranking.strictOrder ? '✅' : '⚠'} {report.ranking.verdict}</b>
          </div>

          {report.comparison.multiplicity && (
            <div className="note muted" style={{ marginTop: 6 }}>
              сравнений: {report.comparison.multiplicity.comparisons} · порог{' '}
              {report.comparison.multiplicity.criticalPlain.toFixed(3)} →{' '}
              <b>{report.comparison.multiplicity.criticalAdjusted.toFixed(3)}</b>·SE
              (×{report.comparison.multiplicity.thresholdFactor.toFixed(3)}) · без поправки хотя бы одна
              ложная находка случалась бы в{' '}
              {(report.comparison.multiplicity.fwerUncorrected * 100).toFixed(1)}% наборов —
              «лучший из нескольких» смещён вверх сам по себе
            </div>
          )}

          {report.crnSync.length > 0 && (
            <div className="note muted" style={{ marginTop: 6 }}>
              синхронность прогонов:{' '}
              {report.crnSync.map((c) => `${c.bId.slice(0, 6)} — ${c.strength}`).join(' · ')}
              {report.crnSync.some((c) => c.strength === 'weak')
                && ' · «weak» значит «выигрыш не обещаем», а не «его нет»'}
            </div>
          )}

          {report.warnings.length > 0 && (
            <div className="stack" style={{ marginTop: 8, gap: 6 }}>
              {report.warnings.map((w, i) => (
                <div key={i} className="note t-warn">⚠ {w.text}</div>
              ))}
            </div>
          )}
          </>
          )}
        </>
      )}

      {multi && (
        <>
          <DriftNotes notes={driftNotes(
            { window: multi.run, seed: multi.run.seed, ids: multiScenarioIds(multi) },
            { own, seed: currentSeed, slotIds },
          )} />

          {!multiOrphan && (
          <>
          <div
            className={`callout ${multi.multiplicity.findings > 0 ? 'callout--good' : 'callout--warn'}`}
            style={{ marginTop: 10 }}
          >
            <b>{multi.multiplicity.findings > 0 ? '✅' : '⚠'} {multi.headline}</b>
          </div>

          <div className="note muted" style={{ marginTop: 6 }} data-testid="sc-multi-head">
            база: <b>{multi.baselineLabel}</b> · R={multi.R} · сид {multi.run.seed} · окно: прогрев{' '}
            {multi.run.warmup}, горизонт {multi.run.horizon} ·
            {' '}полуширина интервала = {multi.multiplicity.criticalAdjusted.toFixed(3)}·SE парных разностей
            {' '}(при одном сравнении и большом R это ровно 2·SE)
          </div>

          {[...new Set(multi.verdicts.map((v) => v.bId))].map((bId) => {
            const rows = multi.verdicts.filter((v) => v.bId === bId);
            return (
              <div key={bId} style={{ marginTop: 10 }}>
                <div className="note"><b>{rows[0]!.label}</b> против базы</div>
                <table className="data" style={{ marginTop: 4 }}>
                  <thead>
                    <tr>
                      <th>метрика</th>
                      <th className="n">Δ ± полуширина</th>
                      <th>вердикт</th>
                      <th className="n">репликаций</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((v) => (
                      <Fragment key={v.metric}>
                        <tr>
                          <td>{v.metricLabel}<span className="muted">, {v.unit}</span></td>
                          <td className="n">
                            {Number.isFinite(v.diff) ? `${v.diff >= 0 ? '+' : '−'}${Math.abs(v.diff).toFixed(4)}` : 'не измерено'}
                            {' ± '}
                            {fmt(v.half)}
                          </td>
                          <td className={verdictClass(v.verdict)}>
                            {METRIC_VERDICT_LABEL[v.verdict] ?? v.verdict}
                          </td>
                          <td className="n">{fmtBudget(v)}</td>
                        </tr>
                        <tr>
                          {/* вывод СЛОВАМИ: размер, интервал, бюджет и знаменатель метрики */}
                          <td colSpan={4} className="note muted" style={{ paddingTop: 0 }}>{v.text}</td>
                        </tr>
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}

          <div className="note muted" style={{ marginTop: 8 }}>{multi.multiplicity.note}</div>
          <div className="note muted" style={{ marginTop: 4 }}>{multi.budget.text}</div>
          <div
            className={`note ${multi.agreement.conflicts.length > 0 ? 't-warn' : 'muted'}`}
            style={{ marginTop: 4 }}
          >
            {multi.agreement.text}
          </div>

          {multi.skipped.length > 0 && (
            <div className="note t-warn" style={{ marginTop: 4 }}>
              не прогнаны: {multi.skipped.map((s) => `${s.id} (${s.issues.join('; ')})`).join(' · ')}
            </div>
          )}

          {multi.warnings.length > 0 && (
            <div className="stack" style={{ marginTop: 8, gap: 6 }}>
              {multi.warnings.map((w, i) => (
                <div key={i} className="note t-warn">⚠ {w.text}</div>
              ))}
            </div>
          )}
          </>
          )}
        </>
      )}
    </Panel>
  );
}

/** ПРОВОДКА: стор → чистая View. Решений здесь нет — только состояние и вызовы. */
/** И7: `preset` — варианты Проектировщика («Как есть» первым = база сравнения); без него — слоты добавляются вручную. */
export function ScenarioCompare({ preset, autoRun = false, compactIntro = false, defaultMetric = 'leadP95', rollout, unitsPerWeek }: {
  rollout?: Readonly<Record<string, Range | null>>;
  unitsPerWeek?: number;
  preset?: ReadonlyArray<{ id: string; label: string; net: SandboxNet }>;
  /** Д2: Проектировщик сравнивает варианты деньгами — открывается на прибыли */
  defaultMetric?: CompareMetricId;
  /** UX-аудит 07.11 (Проектировщик): варианты уже есть — сравнить сразу, без второго клика «▶ сравнить» */
  autoRun?: boolean;
  compactIntro?: boolean;
}): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const seed = useSandboxStore((s) => s.seed);
  const replications = useSandboxStore((s) => s.replications);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  const economics = useSandboxStore((s) => s.economics);
  const summaryResult = useSandboxStore((s) => s.result);
  const [slots, setSlots] = useState<Slot[]>(() => (preset ?? []).map((p) => ({ id: p.id, label: p.label, net: structuredClone(p.net) })));
  const [metric, setMetric] = useState<CompareMetricId>(defaultMetric);
  const [report, setReport] = useState<ScenarioReport | null>(null);
  const [multi, setMulti] = useState<MultiMetricReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [precision, setPrecision] = useState<ComparePrecision | null>(null);
  const [progress, setProgress] = useState('');

  const addCurrent = (): void => {
    const n = slots.length + 1;
    setSlots((prev) => [...prev, {
      id: `s${n}-${Date.now().toString(36)}`,
      label: n === 1 ? 'база (текущая сеть)' : `вариант ${n - 1}`,
      // снимок: дальнейшая правка сети на холсте не должна менять сохранённый сценарий
      net: JSON.parse(JSON.stringify(net)) as SandboxNet,
    }]);
    setReport(null);
    setMulti(null);
  };

  const specsOf = (): ScenarioSpec[] => slots.map((s, i) => ({
    id: s.id, label: s.label, net: s.net, ...(i === 0 ? { baseline: true } : {}),
  }));

  /**
   * Калькулятор 12.11: окно и сид — как у «Сводки», повторы — в фоне через исполнитель прогона, с добором до решения.
   * Старт — сколько повторов понадобилось «Сводке» (база тогда сразу то же число); поле R задано явно — ровно оно.
   */
  // ревью c788f80 №2/№3: у каждого запуска свой номер — результат устаревшего (сменили метрику, нажали ещё раз,
  // очистили) отбрасывается, «занято» снимает только последний
  const runSeq = useRef(0);
  const runAuto = async (all: boolean): Promise<void> => {
    const my = ++runSeq.current;
    const live = (): boolean => my === runSeq.current;
    setErr(null);
    setBusy(true);
    setPrecision(null);
    const st = useSandboxStore.getState();
    try {
      if (all) setReport(null); else setMulti(null);
      const out = await autoCompare(specsOf(), {
        seed, warmup, horizon, metric, economics,
        startR: st.autoPrecision ? (st.result?.replications ?? replications) : replications,
        auto: st.autoPrecision,
      }, currentRepExecutor(), (t) => { if (live()) setProgress(t); }, all);
      if (!live()) return;
      if (all) setMulti(out.multi); else setReport(out.report);
      setPrecision(out.precision);
    } catch (e) {
      if (!live()) return;
      setReport(null);
      setMulti(null);
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      if (live()) { setProgress(''); setBusy(false); }
    }
  };
  const run = (): void => { void runAuto(false); };

  /**
   * Все метрики одним прогоном. Это НЕ обход правила 1: там запрещено
   * переключать ось на готовом отчёте (поправка осталась бы от одной метрики),
   * а здесь все оси считаются вместе и порог поднят по размеру всей семьи.
   */
  const runAllMetrics = (): void => {
    void runAuto(true);
  };

  // один раз при открытии, если вариантов хватает; дальше — как раньше, по кнопке
  const [autoDone, setAutoDone] = useState(false);
  // ревью 07.11: запуск — таймером с отменой. StrictMode вызывает эффект дважды с одним замыканием
  // (autoDone ещё false) — первый таймер снимается очисткой, счёт идёт один раз; «считаю…» успевает отрисоваться.
  useEffect(() => {
    if (!autoRun || autoDone || slots.length < 2) return;
    setBusy(true);
    // ревью c788f80 №2: счёт теперь асинхронный — очистка после старта не имеет права снимать «считаю…»
    let fired = false;
    const t = setTimeout(() => { fired = true; setAutoDone(true); run(); }, AUTO_RUN_DELAY_MS);
    return () => { clearTimeout(t); if (!fired) setBusy(false); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, autoDone, slots.length]);

  return (
    <ScenarioCompareView
      compactIntro={compactIntro}
      own={{ warmup, horizon }}
      precision={precision}
      {...(summaryHwFor(summaryResult, { seed, warmup, horizon }, metric, precision) !== undefined
        ? { summaryHw: summaryHwFor(summaryResult, { seed, warmup, horizon }, metric, precision)! } : {})}
      progress={progress}
      current={{ warmup, horizon }}
      currentSeed={seed}
      slots={slots}
      metric={metric}
      busy={busy}
      err={err}
      report={report}
      multi={multi}
      money={moneyNotes(report, slots, { warmup, horizon })}
      {...(net.costs?.currency !== undefined ? { currency: net.costs.currency } : {})}
      {...(rollout !== undefined ? { rollout } : {})}
      {...(unitsPerWeek !== undefined ? { unitsPerWeek } : {})}
      onAdd={addCurrent}
      // ⚠ сносятся ОБА отчёта: прежде «очистить» оставляло отчёт по всем
      // метрикам на экране, и он сравнивал снимки, которых уже нет
      onClear={() => { runSeq.current++; setBusy(false); setProgress(''); setPrecision(null); setSlots([]); setReport(null); setMulti(null); }}
      onMetric={(id) => {
        // ревью c788f80 №3: идущий прогон — про прежнюю метрику; его результат отбрасывается
        runSeq.current++; setBusy(false); setProgress(''); setPrecision(null);
        setMetric(id);
        // отчёты сбрасываются намеренно: см. правило 1 в шапке файла
        setReport(null);
        setMulti(null);
      }}
      onRun={run}
      onRunAll={runAllMetrics}
    />
  );
}
