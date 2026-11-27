/**
 * Ф51-Б6 — ЖУРНАЛ ЭКСПЕРИМЕНТОВ И ПЛАН ПРОГОНОВ (экран Конструктора).
 *
 * До блока каждый прогон жил сам по себе: посчитал — посмотрел — забыл. Сравнить
 * можно было ровно два сценария рядом, а серию из десяти — только в голове.
 *
 * Здесь: план по 2–3 параметрам ОДНИМ запуском, поверхность отклика МАЛЫМИ
 * КРАТНЫМИ (а не спагетти из десяти линий в одних осях), проба поверхности с
 * ЧЕСТНОЙ ПОДПИСЬЮ (узел / интерполяция / ЭКСТРАПОЛЯЦИЯ) и журнал по хэшам.
 *
 * ⚠ Числа считает `logic/experiment.ts` поверх `@ops/core`. Панель только
 * раскладывает их по экрану — второго числового стека в фазе нет.
 *
 * ⚠ Состояние — ЛОКАЛЬНОЕ (useState), а не в `sandbox-store`: план это
 * инструмент, а не свойство сети, и держать его в глобальном сторе значило бы
 * инвалидировать его на каждой правке узла.
 */
import { useMemo, useState, useSyncExternalStore } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import { fmtMetric, type SandboxNet } from '../logic/sandbox.js';
import { listSensitivityParams, SENS_METRICS, type SensMetricId } from '../logic/sensitivity.js';
import {
  planGrid, planLhs, planCostText, runPlan, probeSurface,
  surfaceCaption, surfaceDenominatorNote, smallMultiples, journalRows, lhsStratification,
  pctStrictlyBelow100, EXPERIMENT_MAX_FACTORS,
  type ExpFactor, type ExpPlanCfg, type ExpSurface, type PlanKind, type SurfaceProbe,
} from '../logic/experiment.js';
import {
  subscribeExperimentJournal, getExperimentJournalSnapshot, notifyExperimentJournalChanged,
} from '../experiment-journal-store.js';
import { putExperiments, trimExperiments } from '../db.js';
import { staleWindowNote, type RunWindow } from '../logic/window-freshness.js';
import { Panel } from './Panel.js';

interface FactorDraft {
  paramId: string;
  lo: string;
  hi: string;
  levels: string;
}

const numOr = (s: string, fallback: number): number => {
  const v = parseFloat(s);
  return Number.isFinite(v) ? v : fallback;
};

const draftToFactor = (d: FactorDraft): ExpFactor => ({
  paramId: d.paramId,
  lo: numOr(d.lo, 0),
  hi: numOr(d.hi, 1),
  levels: Math.max(2, Math.round(numOr(d.levels, 3))),
});

/** Заготовка оси вокруг текущего значения рычага: ±30 %, 3 уровня. */
function draftFor(net: SandboxNet, paramId: string): FactorDraft {
  const p = listSensitivityParams(net).find((x) => x.id === paramId);
  const v = p?.value ?? 1;
  const finite = Number.isFinite(v) && v !== 0 ? v : 1;
  return {
    paramId,
    lo: String(Number((finite * 0.7).toPrecision(4))),
    hi: String(Number((finite * 1.3).toPrecision(4))),
    levels: '3',
  };
}

/* ── малые кратные ── */

function SmallMultiplesChart({ surface }: { surface: ExpSurface }): JSX.Element | null {
  const view = useMemo(() => smallMultiples(surface), [surface]);
  if (view.panels.length === 0) return null;

  const W = 150;
  const H = 104;
  const PAD = { l: 30, r: 8, t: 8, b: 20 };
  const [y0, y1] = view.yDomain;
  const [x0, x1] = view.xDomain;
  const sx = (v: number): number => (x1 === x0 ? PAD.l : PAD.l + ((v - x0) / (x1 - x0)) * (W - PAD.l - PAD.r));
  const sy = (v: number): number => (y1 === y0 ? H - PAD.b : H - PAD.b - ((v - y0) / (y1 - y0)) * (H - PAD.t - PAD.b));

  return (
    <div data-testid="exp-small-multiples">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {view.panels.map((p, i) => (
          <div key={p.title} data-testid={`exp-panel-${i}`} style={{ border: '1px solid var(--line)', borderRadius: 6, padding: 3 }}>
            <div className="muted" style={{ fontSize: 'var(--t-note)', whiteSpace: 'nowrap' }}>{p.title}</div>
            <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
              <line x1={PAD.l} y1={H - PAD.b} x2={W - PAD.r} y2={H - PAD.b} stroke="var(--line-strong)" />
              <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={H - PAD.b} stroke="var(--line-strong)" />
              {/*
                🔴 ЛОМАНОЙ НЕТ У ЛГК. Отрезок между точками читается как срез
                поверхности по оси X — а в гиперкубе соседние точки панели
                отличаются ещё и остальными осями. Живой замер до починки: 12
                панелей по ОДНОЙ точке, `path` из одного `M118.9,69.9` без
                единого `L`, и подпись под ними обещала «отрезки — интерполяция».
              */}
              {view.connect && p.series.length > 1 && (
                <path
                  d={p.series.map((s, k) => `${k === 0 ? 'M' : 'L'}${sx(s.x).toFixed(1)},${sy(s.y).toFixed(1)}`).join(' ')}
                  fill="none"
                  stroke="var(--s1)"
                  strokeWidth={1.6}
                />
              )}
              {p.series.map((s) => (
                <circle key={s.index} cx={sx(s.x)} cy={sy(s.y)} r={2.4} fill="var(--s3)" />
              ))}
              {/* подписи ОБЩЕЙ шкалы печатаются на каждой панели: иначе глаз
                  достраивает «своя шкала» и сравнение положения ломается */}
              <text x={2} y={PAD.t + 6} fontSize={9} fill="var(--ink-3)">{fmtMetric(y1, 2)}</text>
              <text x={2} y={H - PAD.b} fontSize={9} fill="var(--ink-3)">{fmtMetric(y0, 2)}</text>
              <text x={PAD.l} y={H - 5} fontSize={9} fill="var(--ink-3)">{fmtMetric(x0, 2)}</text>
              <text x={W - PAD.r} y={H - 5} fontSize={9} fill="var(--ink-3)" textAnchor="end">{fmtMetric(x1, 2)}</text>
            </svg>
          </div>
        ))}
      </div>
      <div
        className="muted"
        style={{ fontSize: 'var(--t-note)', marginTop: 2 }}
        data-testid="exp-sm-note"
        data-connect={view.connect ? '1' : '0'}
        data-bins={view.bins}
      >
        По X — {view.xLabel}, по Y — {view.yLabel}. {view.note}
        {' '}Малые кратные вместо спагетти: десять линий одного цвета в одних осях читаются только как «линий много»,
        а разложенные по панелям с ОБЩЕЙ шкалой сравниваются положением, без легенды.
      </div>
    </div>
  );
}

/* ── проба поверхности ── */

function ProbeBadge({ probe }: { probe: SurfaceProbe }): JSX.Element {
  const style: Record<string, { bg: string; line: string; text: string }> = {
    node: { bg: 'var(--good-wash)', line: 'var(--good-line)', text: 'УЗЕЛ — прямой прогон' },
    interpolated: { bg: 'var(--surface-sunken)', line: 'var(--line)', text: 'ИНТЕРПОЛЯЦИЯ' },
    extrapolated: { bg: 'var(--warn-wash)', line: 'var(--warn-line)', text: '🔴 ЭКСТРАПОЛЯЦИЯ' },
  };
  const s = style[probe.kind] ?? style.interpolated!;
  return (
    <div
      data-testid="exp-probe"
      data-kind={probe.kind}
      style={{ fontSize: 'var(--t-note)', padding: '5px 7px', borderRadius: 6, background: s.bg, border: `1px solid ${s.line}` }}
    >
      <b data-testid="exp-probe-kind">{s.text}</b>{' · '}
      значение <b data-testid="exp-probe-y">{fmtMetric(probe.y, 3)}</b>
      <div className="muted" style={{ marginTop: 2 }} data-testid="exp-probe-label">{probe.label}</div>
    </div>
  );
}

/* ── панель ── */

/**
 * `defaultOpen` нужен ЗАМКУ ПРОВОДКИ: панель свёрнута по умолчанию, а `Panel`
 * не рендерит детей закрытой — без этого рендер-тест смотрел бы на одну шапку.
 * ⚠ Параметр БЕЗ значения по умолчанию у самого объекта пропсов: иначе TS видит
 * компонент как `(props?)` и `createElement(ExperimentPanel, {defaultOpen})` в
 * тесте не типизируется.
 */
export function ExperimentPanel({ defaultOpen = false }: { defaultOpen?: boolean }): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const seed = useSandboxStore((s) => s.seed);
  const replications = useSandboxStore((s) => s.replications);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);

  const movable = useMemo(() => listSensitivityParams(net).filter((p) => p.blocked === undefined), [net]);
  const blocked = useMemo(() => listSensitivityParams(net).filter((p) => p.blocked !== undefined), [net]);

  const [kind, setKind] = useState<PlanKind>('grid');
  const [lhsN, setLhsN] = useState('12');
  const [metric, setMetric] = useState<SensMetricId>('leadP95');
  const [drafts, setDrafts] = useState<FactorDraft[]>([]);
  const [surface, setSurface] = useState<ExpSurface | null>(null);
  /**
   * 🔴 РЕВЬЮ (MED-7): поверхность отклика переживала смену окна прогона, а цена
   * плана рядом печатает горизонт ЖИВЬЁМ — числа под живой подписью читаются как
   * посчитанные по ней. До Ф51 расхождения быть не могло: окно не менялось.
   */
  const [surfaceWindow, setSurfaceWindow] = useState<RunWindow | null>(null);
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState('');
  const [probeAt, setProbeAt] = useState<Record<string, string>>({});
  /**
   * 🔴 ЖУРНАЛ ЖИВЁТ ВНЕ ПАНЕЛИ И ПОДНИМАЕТСЯ С ДИСКА.
   *
   * Было `useRef(new ExperimentJournal())` — пустой журнал на каждый монтаж, и
   * `listExperiments()` не звалась ниоткуда: после F5 таблица исчезала, хотя в
   * IndexedDB лежали строки. Само чтение снимка взводит гидратацию (см.
   * `experiment-journal-store.ts`), поэтому «забыть позвать загрузку» больше
   * нечем — она висит на том же вызове, что и данные для отрисовки.
   */
  const jstate = useSyncExternalStore(
    subscribeExperimentJournal,
    getExperimentJournalSnapshot,
    getExperimentJournalSnapshot,
  );
  const journal = jstate.journal;

  const factors = useMemo(() => drafts.map(draftToFactor), [drafts]);
  const cfg: ExpPlanCfg = useMemo(
    () => ({ seed, R: replications, warmup, horizon, metric }),
    [seed, replications, warmup, horizon, metric],
  );
  const plan = useMemo(
    () => (kind === 'grid' ? planGrid(net, factors, cfg) : planLhs(net, factors, Math.max(2, Math.round(numOr(lhsN, 12))), cfg)),
    [net, factors, cfg, kind, lhsN],
  );

  const probe = useMemo(() => {
    if (surface === null || surface.kind !== 'grid') return null;
    const at: Record<string, number> = {};
    for (const f of surface.factors) {
      const raw = probeAt[f.paramId];
      if (raw === undefined || raw.trim() === '') return null;
      const v = parseFloat(raw);
      if (!Number.isFinite(v)) return null;
      at[f.paramId] = v;
    }
    return probeSurface(surface, at);
  }, [surface, probeAt]);

  // `jstate.version` — единственный вход, по которому таблица пересобирается:
  // и после прогона, и после того как гидратация доехала с диска
  const rows = useMemo(
    () => journalRows(journal.list(), metric).slice(0, 40),
    [journal, jstate.version, metric],
  );

  const addFactor = (): void => {
    const used = new Set(drafts.map((d) => d.paramId));
    const next = movable.find((p) => !used.has(p.id));
    if (!next) return;
    setDrafts([...drafts, draftFor(net, next.id)]);
    setSurface(null);
  };

  const patch = (i: number, p: Partial<FactorDraft>): void => {
    setDrafts(drafts.map((d, k) => (k === i ? { ...d, ...p } : d)));
    setSurface(null);
  };

  const go = async (): Promise<void> => {
    if (plan.refusal !== undefined) return;
    const netAtStart = net;
    setRunning(true);
    setSurface(null);
    setMsg(`План: ${planCostText(plan)} — считаю…`);
    try {
      const s = await runPlan(netAtStart, plan, {
        journal,
        // макротик между точками: без него вкладка встаёт на весь план
        tick: () => new Promise((resolve) => { setTimeout(resolve, 0); }),
        onProgress: (done, total, label) => setMsg(`Точка ${done}/${total} — ${label}`),
        // тот же гард, что у кривой и артефакта: сеть могли править во время счёта
        aborted: () => useSandboxStore.getState().net !== netAtStart,
      });
      if (useSandboxStore.getState().net !== netAtStart) {
        setMsg('⚠ Сеть изменилась во время плана — результат отброшен, запусти заново.');
        return;
      }
      setSurface(s);
      setSurfaceWindow({ warmup, horizon });
      // runPlan пишет в журнал напрямую (он не знает про React) — разбудить подписчиков
      notifyExperimentJournalChanged();
      setMsg(`Готово: ${s.points.length} точек, ${s.simulated} прогонов движка`
        + (s.reused > 0 ? `, ${s.reused} взято из журнала` : '')
        + (s.failed.length > 0 ? `, ${s.failed.length} не удалось` : ''));
      // персист журнала — после показа результата: запись в IndexedDB не должна
      // задерживать отрисовку, а её отказ не должен терять уже посчитанное
      try {
        await putExperiments(s.points.map((p) => p.record));
        await trimExperiments();
      } catch (e) {
        setMsg((m) => `${m} · ⚠ журнал не сохранён: ${e instanceof Error ? e.message : String(e)}`);
      }
    } catch (e) {
      setMsg(`Ошибка плана: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRunning(false);
    }
  };

  const denomNote = surface !== null ? surfaceDenominatorNote(surface) : null;
  const strat = surface !== null && surface.kind === 'lhs' ? lhsStratification(plan) : [];

  return (
    <Panel title="🧪 Журнал экспериментов и план прогонов" collapsible defaultOpen={defaultOpen}>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
        Прогон по одному отвечает «сколько получилось здесь». План отвечает «как отклик зависит от рычагов» —
        и делает это ОДНИМ запуском, а не десятью нажатиями, о которых через полчаса не вспомнить.
      </div>

      {/* ── факторы ── */}
      <div style={{ display: 'grid', gap: 4, marginTop: 6 }}>
        {drafts.map((d, i) => (
          <div className="row" key={`${d.paramId}-${i}`} style={{ flexWrap: 'wrap', gap: 4 }}>
            <select
              data-testid={`exp-factor-${i}`}
              value={d.paramId}
              style={{ font: 'inherit', maxWidth: 170 }}
              onChange={(ev) => patch(i, draftFor(net, ev.target.value))}
            >
              {movable.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <span className="muted">от</span>
            <input
              data-testid={`exp-lo-${i}`}
              value={d.lo}
              style={{ width: 62, font: 'inherit' }}
              onChange={(ev) => patch(i, { lo: ev.target.value })}
            />
            <span className="muted">до</span>
            <input
              data-testid={`exp-hi-${i}`}
              value={d.hi}
              style={{ width: 62, font: 'inherit' }}
              onChange={(ev) => patch(i, { hi: ev.target.value })}
            />
            {kind === 'grid' && (
              <>
                <span className="muted">уровней</span>
                <input
                  data-testid={`exp-levels-${i}`}
                  value={d.levels}
                  style={{ width: 42, font: 'inherit' }}
                  onChange={(ev) => patch(i, { levels: ev.target.value })}
                />
              </>
            )}
            <button
              data-testid={`exp-drop-${i}`}
              onClick={() => { setDrafts(drafts.filter((_, k) => k !== i)); setSurface(null); }}
            >−</button>
          </div>
        ))}
        <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
          <button
            data-testid="exp-add-factor"
            disabled={drafts.length >= EXPERIMENT_MAX_FACTORS || movable.length === 0}
            onClick={addFactor}
          >+ фактор</button>
          <select
            data-testid="exp-kind"
            value={kind}
            style={{ font: 'inherit' }}
            onChange={(ev) => { setKind(ev.target.value as PlanKind); setSurface(null); }}
          >
            <option value="grid">сетка (полный перебор уровней)</option>
            <option value="lhs">латинский гиперкуб</option>
          </select>
          {kind === 'lhs' && (
            <>
              <span className="muted">точек</span>
              <input
                data-testid="exp-lhs-n"
                value={lhsN}
                style={{ width: 46, font: 'inherit' }}
                onChange={(ev) => { setLhsN(ev.target.value); setSurface(null); }}
              />
            </>
          )}
          <select
            data-testid="exp-metric"
            value={metric}
            style={{ font: 'inherit' }}
            onChange={(ev) => { setMetric(ev.target.value as SensMetricId); setSurface(null); }}
          >
            {SENS_METRICS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </div>
      </div>

      {/* ── ЦЕНА ПЛАНА: названа числом ДО старта ── */}
      <div
        data-testid="exp-cost"
        data-state={drafts.length === 0 ? 'empty' : plan.refusal !== undefined ? 'refused' : 'ok'}
        style={{
          fontSize: 'var(--t-note)', marginTop: 6, padding: '5px 7px', borderRadius: 6,
          background: drafts.length === 0 ? 'var(--surface-sunken)'
            : plan.refusal !== undefined ? 'var(--crit-wash)' : 'var(--surface-sunken)',
          border: `1px solid ${drafts.length > 0 && plan.refusal !== undefined ? 'var(--warn-line)' : 'var(--line)'}`,
        }}
      >
        {drafts.length === 0
          // пустой план — не «ошибка»: человек ещё ничего не выбрал, и красная
          // плашка на первом открытии панели обесценивает настоящие отказы
          ? <>Добавь 1–{EXPERIMENT_MAX_FACTORS} фактора — цена плана появится здесь ЧИСЛОМ до запуска.</>
          : plan.refusal !== undefined
            ? <><b>⛔ План не запускается.</b> {plan.refusal}</>
            : <><b>Цена плана:</b> {planCostText(plan)}. Считает тот же движок, что и ▶ Прогон (seed={seed}, R={replications}, horizon={horizon}).</>}
      </div>

      <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 6 }}>
        <button
          className="primary"
          data-testid="exp-run"
          disabled={running || plan.refusal !== undefined}
          onClick={() => { void go(); }}
        >{running ? '…считаю' : '▶ Прогнать план'}</button>
        {msg !== '' && <span className="muted" data-testid="exp-msg" style={{ fontSize: 'var(--t-note)' }}>{msg}</span>}
      </div>

      {blocked.length > 0 && (
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
          Не двигаются ({blocked.length}): {blocked.slice(0, 3).map((p) => `${p.label} — ${p.blocked}`).join('; ')}
          {blocked.length > 3 ? ' …' : ''}
        </div>
      )}

      {/* ── поверхность ── */}
      {surface !== null && staleWindowNote(surfaceWindow, { warmup, horizon }) !== null && (
        <div className="note t-warn" style={{ marginTop: 6, fontWeight: 600 }}>
          ⚠ {staleWindowNote(surfaceWindow, { warmup, horizon })}
        </div>
      )}
      {surface !== null && (
        <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
          <div className="muted" data-testid="exp-caption" style={{ fontSize: 'var(--t-note)' }}>
            {surfaceCaption(surface)}
          </div>
          {denomNote !== null && (
            <div
              data-testid="exp-denominator"
              style={{
                fontSize: 'var(--t-note)', padding: '5px 7px', borderRadius: 6,
                background: 'var(--warn-wash)', border: '1px solid var(--warn-line)',
              }}
            >{denomNote}</div>
          )}
          <SmallMultiplesChart surface={surface} />

          {surface.kind === 'grid' && (
            <div style={{ display: 'grid', gap: 4 }}>
              <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
                <span className="muted" style={{ fontSize: 'var(--t-note)' }}>проба поверхности:</span>
                {surface.factors.map((f, i) => (
                  <span key={f.paramId} className="row" style={{ gap: 3 }}>
                    <span className="muted" style={{ fontSize: 'var(--t-note)' }}>{f.paramId}</span>
                    <input
                      data-testid={`exp-probe-in-${i}`}
                      value={probeAt[f.paramId] ?? ''}
                      placeholder={String(Number(((f.lo + f.hi) / 2).toPrecision(4)))}
                      style={{ width: 62, font: 'inherit' }}
                      onChange={(ev) => setProbeAt({ ...probeAt, [f.paramId]: ev.target.value })}
                    />
                  </span>
                ))}
                <button
                  data-testid="exp-probe-node"
                  title="подставить ПЕРВЫЙ узел сетки — там поверхность обязана совпасть с прямым прогоном"
                  onClick={() => {
                    const at: Record<string, string> = {};
                    for (const f of surface.factors) at[f.paramId] = String(f.lo);
                    setProbeAt(at);
                  }}
                >в узел</button>
                <button
                  data-testid="exp-probe-outside"
                  title="выйти за сетку — ответ обязан прийти с пометкой ЭКСТРАПОЛЯЦИЯ"
                  onClick={() => {
                    const at: Record<string, string> = {};
                    for (const f of surface.factors) at[f.paramId] = String(Number((f.hi + (f.hi - f.lo) * 0.3).toPrecision(6)));
                    setProbeAt(at);
                  }}
                >за сетку</button>
              </div>
              {probe !== null && <ProbeBadge probe={probe} />}
            </div>
          )}

          {surface.kind === 'lhs' && strat.length > 0 && (
            <div className="muted" data-testid="exp-strat" style={{ fontSize: 'var(--t-note)' }}>
              Стратификация: {strat.map((s) => `${s.paramId} — ${s.ok ? 'по одной точке в каждом слое ✓' : `слоёв пусто ${s.missing.length}, задвоено ${s.duplicated.length}`}`).join('; ')}.
              Это проверяемое свойство плана, а не обещание генератора: слой считается ИЗ значения точки.
            </div>
          )}

          {surface.failed.length > 0 && (
            <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
              Не посчитано {surface.failed.length}: {surface.failed.slice(0, 2).map((f) => f.reason).join('; ')}
            </div>
          )}
        </div>
      )}

      {/* ── журнал ── */}
      {jstate.error !== null && (
        <div
          data-testid="exp-journal-error"
          style={{
            fontSize: 'var(--t-note)', marginTop: 8, padding: '5px 7px', borderRadius: 6,
            background: 'var(--warn-wash)', border: '1px solid var(--warn-line)',
          }}
        >
          ⚠ Журнал с диска поднять не удалось: {jstate.error}. Прогоны этой вкладки считаются и показываются,
          но прошлые записи недоступны — это НЕ «журнал пуст».
        </div>
      )}
      {rows.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
            Журнал: <b data-testid="exp-journal-count">{journal.size}</b> записей
            {jstate.hydrated && <> (<b data-testid="exp-journal-restored">{jstate.restored}</b> поднято с прошлых сессий)</>}.
            Ключ = версия движка + хэш прогона (сеть ВМЕСТЕ с seed/warmup/horizon), тот же хэш стоит в шапке выгрузки.
          </div>
          <table data-testid="exp-journal" style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
            <thead>
              <tr className="muted">
                <th style={{ textAlign: 'left' }}>хэш</th>
                <th style={{ textAlign: 'left' }}>точка</th>
                <th style={{ textAlign: 'right' }}>seed</th>
                <th style={{ textAlign: 'right' }}>R</th>
                <th style={{ textAlign: 'right' }}>отклик</th>
                <th style={{ textAlign: 'right' }} title="доля дошедших = 1 − потери/вошло; больше 100 % не бывает по построению">дошло</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} data-testid={`exp-row-${r.short}`}>
                  <td style={{ fontFamily: 'monospace' }}>{r.short}{r.stale ? ' ⚠' : ''}</td>
                  <td>{r.label}</td>
                  <td style={{ textAlign: 'right' }}>{r.seed}</td>
                  <td style={{ textAlign: 'right' }}>{r.R}</td>
                  <td style={{ textAlign: 'right', fontWeight: 650 }}>{fmtMetric(r.y, 3)}</td>
                  {/*
                    Та же честная форма, что в примечании: 99.9856 % не имеет
                    права печататься как «100.0 %» — иначе колонка «дошло»
                    противоречит предупреждению над таблицей.

                    🔴 Само число теперь считается ОТ ПОТЕРЬ (`completionShareOf`),
                    а не как `ушло/вошло`: та форма делила уходы за окно на приходы
                    за окно — разные когорты — и печатала «дошло 100.1 %» на сети,
                    где не потерялось ни одной заявки. «Росла» — накопление
                    очереди: заявки не потеряны, но и не вышли, в отклик не попали.
                  */}
                  <td style={{ textAlign: 'right' }} title={`потеряно ${r.lost} из ${r.arrived} вошедших`}>
                    {pctStrictlyBelow100(r.completionShare)}{r.backlogged ? ' ↑росла' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
            «⚠» у хэша — строка посчитана ДРУГОЙ версией движка: её числа несравнимы с сегодняшними,
            и складывать их в один график нельзя.
          </div>
        </div>
      )}
    </Panel>
  );
}
