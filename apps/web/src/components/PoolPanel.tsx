import { useState, useMemo } from 'react';
import { useStore } from '../store.js';
import {
  generateSpot, gradeSpot, WS_STEPS, WS_LABEL, type WsStep, type SpotVerdict,
  generateCalibItems, gradeCalibration, type CalibAnswer, type CalibResult,
  generateForensics, forensicsView, gradeForensics, DASH_LABEL, type DashMetric, type ForensicsVerdict,
  generateSensitivity, gradeSensitivity, INTERVENTIONS, interventionLabel, type Intervention, type SensVerdict,
} from '../logic/pool.js';
import {
  generateChain, checkChain, CHAIN_STEPS, CHAIN_LABEL, CHAIN_HINT,
  type ChainStep, type ChainVerdict,
} from '../logic/chain.js';
import { generateFunnel, gradeFunnel, type FunnelRule, type FunnelVerdict } from '../logic/funnel-task.js';
import {
  generateSignalSet, gradeSignalSet, type SignalAnswer, type SignalSeries, type SignalVerdict,
} from '../logic/signal-task.js';
import {
  generateLpSet, gradeLpSet, type LpPrediction, type LpSetVerdict,
} from '../logic/lp-task.js';
import { generateModelTask, gradeModel, type ModelVerdict } from '../logic/lp-model-task.js';
import {
  generateOpticsSet, gradeOpticsSet, PASS_THRESHOLD,
  type Optic, type OpticsSetVerdict, type OpticsSituation,
} from '../logic/optics-task.js';
import {
  generateAbSet, gradeAbSet, decisionLabel, PASS_THRESHOLD as AB_PASS_THRESHOLD,
  type AbDecision, type AbSetVerdict, type AbSituation,
} from '../logic/abtest-task.js';
import {
  generateInventorySet, gradeInventorySet, generateTwoNumbers, gradeTwoNumbers,
  TWO_NUMBERS_TOLERANCE, type SetVerdict, type TwoNumbersVerdict,
} from '../logic/inventory-task.js';
import { BusinessTasksPanel } from './BusinessPanel.js';

type Mech = 'spot' | 'calibration' | 'forensics' | 'sensitivity' | 'chain' | 'funnel' | 'service' | 'twonum' | 'signal' | 'shadow' | 'model' | 'optics' | 'abtest' | 'business';
const MECH_LABEL: Record<Mech, string> = {
  spot: '🔎 Найди ошибку', calibration: '🎯 Калибровка', forensics: '🕵 Форензика', sensitivity: '📊 Чувствительность', chain: '🔗 Цепочка',
  // the first mechanics outside queueing — SPC and inventory
  funnel: '📉 Воронка Деминга', service: '📦 Два уровня сервиса', twonum: '🔢 Назови оба числа',
  signal: '📈 Сигнал или шум', shadow: '💎 Теневой детектив', model: '🧮 Формулировщик',
  // the only mechanic where DIFFERENT disciplines meet
  optics: '🔀 Цена одной оптики',
  abtest: '🧫 A/B-тестирование',
  /*
    The only mechanic whose numbers are NOT invented for the lesson but measured
    in this repository (the synthetic sales-department case). It lives here, not in
    a separate tab: tabs are declared in `App.tsx`.
   */
  business: '🏭 На данных бизнеса',
};

/**
 * Mechanics are grouped by SUBJECT and laid out as a vertical list.
 *
 * With eleven mechanics a row of buttons already wrapped onto two lines with no
 * logic to the wrap, and the right one could be found only by reading them all.
 * A vertical list with subheadings holds twenty; it also shows that the product
 * subject is wider than queues — which a flat row did not convey.
 */
const MECH_GROUPS: Array<{ title: string; items: Mech[] }> = [
  { title: 'Очереди и потоки', items: ['spot', 'forensics', 'sensitivity', 'chain'] },
  { title: 'Статистика и SPC', items: ['calibration', 'funnel', 'signal'] },
  { title: 'Запасы', items: ['service', 'twonum'] },
  { title: 'Оптимизация (ЛП)', items: ['shadow', 'model'] },
  { title: 'Стыки дисциплин', items: ['optics'] },
  { title: 'Эксперименты', items: ['abtest'] },
  { title: 'Свой бизнес (замеренные данные)', items: ['business'] },
];

export function PoolPanel(): JSX.Element {
  const [mech, setMech] = useState<Mech>('spot');
  /**
   * With seed=1 the first set was THE SAME for everyone and survived a page
   * reload — submit, peek at the answers, F5, type them in.
   * The initial seed is taken from the clock: the set stops being common knowledge,
   * and a reload gives another set, not a second attempt at the same one.
   */
  const [seed, setSeed] = useState(() => 1 + Math.floor(Date.now() % 100000));
  const next = () => setSeed((s) => s + 1);

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '244px minmax(0, 1fr)', gap: 'var(--sp-5)', height: '100%', padding: 'var(--sp-5)', overflow: 'hidden' }}>
      <nav style={{ overflowY: 'auto', paddingRight: 4 }} aria-label="Механики">
        <h2 style={{ fontSize: 'var(--t-lead)' }}>🎯 Пул механик</h2>
          <div className="note muted" style={{ marginBottom: 12 }}>
          Истину везде считает движок, не языковая модель. «Новая» — другой сценарий того же принципа.
        </div>
        {/*
          The seed is visible and editable. Two reasons: one's own mistake can be
          analysed only on THE SAME set, and the start seed is taken from the
          clock (otherwise the first set is the same for everyone and survives a reload).
        */}
        <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 16 }}>
          сид набора
          <input
            type="number"
            value={seed}
            style={{ width: 110 }}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isFinite(v)) setSeed(v);
            }}
          />
        </label>
        {MECH_GROUPS.map((g) => (
          <div key={g.title} style={{ marginBottom: 16 }}>
            <div className="sec-title">{g.title}</div>
            <div className="stack" style={{ gap: 4 }}>
              {g.items.map((m) => (
                <button
                  key={m}
                  className={m === mech ? 'sel' : ''}
                  aria-current={m === mech ? 'true' : undefined}
                  style={{ justifyContent: 'flex-start', textAlign: 'left', width: '100%' }}
                  onClick={() => setMech(m)}
                >
                  {MECH_LABEL[m]}
                </button>
              ))}
            </div>
          </div>
        ))}
      </nav>
      <div style={{ overflowY: 'auto', paddingRight: 4, minWidth: 0 }}>
        <div style={{ maxWidth: 880 }}>
      {mech === 'spot' && <Spot seed={seed} onNext={next} />}
      {mech === 'calibration' && <Calibration seed={seed} onNext={next} />}
      {mech === 'forensics' && <Forensics seed={seed} onNext={next} />}
      {mech === 'sensitivity' && <Sensitivity seed={seed} onNext={next} />}
      {mech === 'chain' && <Chain seed={seed} onNext={next} />}
      {mech === 'funnel' && <Funnel seed={seed} onNext={next} />}
      {mech === 'service' && <ServiceLevels seed={seed} onNext={next} />}
      {mech === 'twonum' && <TwoNumbers seed={seed} onNext={next} />}
      {mech === 'signal' && <SignalOrNoise seed={seed} onNext={next} />}
      {mech === 'shadow' && <ShadowDetective seed={seed} onNext={next} />}
      {mech === 'model' && <Formulator seed={seed} onNext={next} />}
      {mech === 'optics' && <Optics seed={seed} onNext={next} />}
      {mech === 'abtest' && <AbTest seed={seed} onNext={next} />}
      {/* the seed is deliberately not passed: the task numbers are MEASURED, generating
          a variant of them would mean they stop being business data */}
      {mech === 'business' && <BusinessTasksPanel />}
        </div>
      </div>
    </div>
  );
}

function NextBtn({ onNext }: { onNext: () => void }): JSX.Element {
  return <button onClick={onNext}>🔄 Новая</button>;
}

// ── 1. Spot-the-error ────────────────────────────────────────────────────────
function Spot({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const sc = useMemo(() => generateSpot(seed * 101 + 7), [seed]);
  const [picked, setPicked] = useState<WsStep | null>(null);
  const [v, setV] = useState<SpotVerdict | null>(null);
  const record = useStore((s) => s.recordPool);
  const submit = () => { if (!picked) return; const r = gradeSpot(sc, picked); setV(r); void record('spot', r.correct); };
  const reset = () => { setPicked(null); setV(null); onNext(); };

  return (
    <div>
      <div className="panel">
        Дана система: λ={sc.lambda.toFixed(2)}, μ={sc.mu.toFixed(2)}, c={sc.c}, CV={sc.cv.toFixed(2)}.
        Кто-то посчитал worksheet — <b>ровно один шаг сломан</b> (дальше ошибка «протекает» вниз).
        Найди <b>первый</b> враущий шаг.
      </div>
      <div className="panel">
        <table style={{ width: '100%', fontSize: 13 }}>
          <tbody>
            {WS_STEPS.map((st) => (
              <tr key={st}>
                <td style={{ width: 30 }}>
                  <input type="radio" name="spot" disabled={!!v} checked={picked === st} onChange={() => setPicked(st)} />
                </td>
                <td style={{ width: 200 }}>{WS_LABEL[st]}</td>
                <td style={{ fontFamily: 'monospace' }}>{sc.shown[st].toFixed(4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 8, gap: 6 }}>
          <button className="go" disabled={!picked || !!v} onClick={submit}>Проверить</button>
          {v && <NextBtn onNext={reset} />}
        </div>
      </div>
      {v && (
        <div className="panel" style={{ borderColor: v.correct ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: v.correct ? 'var(--good-text)' : 'var(--crit-text)' }}>{v.correct ? '✅ Верно' : '❌ Мимо'}</b>
          <div style={{ fontSize: 13, marginTop: 4 }}>Сломан шаг <b>{WS_LABEL[v.injected]}</b> — {v.hint}.</div>
        </div>
      )}
    </div>
  );
}

// ── 2. Calibration ───────────────────────────────────────────────────────────
function Calibration({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const items = useMemo(() => generateCalibItems(seed * 211 + 3, 10), [seed]);
  const [ans, setAns] = useState<Record<string, CalibAnswer>>({});
  const [r, setR] = useState<CalibResult | null>(null);
  const record = useStore((s) => s.recordPool);
  const set = (id: string, patch: Partial<CalibAnswer>) => setAns((a) => {
    const cur = a[id] ?? { lo: 0, hi: 0, confPct: 80 };
    return { ...a, [id]: { ...cur, ...patch } };
  });
  const submit = () => {
    const res = gradeCalibration(items, ans); setR(res);
    void record('calibration', res.pass, { confidenceIntervals: res.perItem });
  };
  const reset = () => { setAns({}); setR(null); onNext(); };

  return (
    <div>
      <div className="panel">
        Дай <b>80%-интервал</b> [low, high] к каждой величине и свою уверенность (%). Цель — попадать
        примерно в <b>80%</b> случаев (не уже, не шире). Движок ведёт покрытие и Brier.
      </div>
      {items.map((it) => {
        const a = ans[it.id]; const per = r?.perItem.find((p) => p.id === it.id);
        return (
          <div key={it.id} className="panel" style={{ borderColor: per ? (per.hit ? 'var(--good-text)' : 'var(--crit-text)') : 'var(--line)' }}>
            <div style={{ fontSize: 13 }}>{it.prompt}</div>
            <div className="row" style={{ gap: 6, marginTop: 4, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="muted">от</span>
              <input type="number" step="any" disabled={!!r} value={a?.lo ?? ''} onChange={(e) => set(it.id, { lo: parseFloat(e.target.value) || 0 })} style={{ width: 80 }} />
              <span className="muted">до</span>
              <input type="number" step="any" disabled={!!r} value={a?.hi ?? ''} onChange={(e) => set(it.id, { hi: parseFloat(e.target.value) || 0 })} style={{ width: 80 }} />
              <span className="muted">уверен %</span>
              <input type="number" step="any" disabled={!!r} value={a?.confPct ?? 80} onChange={(e) => set(it.id, { confPct: parseFloat(e.target.value) || 80 })} style={{ width: 60 }} />
              {per && <span>{per.hit ? '✅' : `❌ (истина ${per.truth.toFixed(3)})`}</span>}
            </div>
          </div>
        );
      })}
      <div className="row" style={{ gap: 6 }}>
        <button className="go" disabled={!!r} onClick={submit}>Сдать</button>
        {r && <NextBtn onNext={reset} />}
      </div>
      {r && (
        <div className="panel" style={{ borderColor: r.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: r.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>{r.pass ? '✅ Калиброван' : '❌ Не калиброван'}</b>
          <div style={{ fontSize: 13, marginTop: 4 }}>
            Покрытие {(r.cov.coverage * 100).toFixed(0)}% (цель 80%, CI [{(r.cov.ciLo * 100).toFixed(0)}–{(r.cov.ciHi * 100).toFixed(0)}%]) · Brier {r.brier.toFixed(3)}
          </div>
          <div className="muted" style={{ fontSize: 'var(--t-note)' }}>{r.cov.coverage < 0.7 ? 'переуверен — интервалы узкие' : r.cov.coverage > 0.95 ? 'слишком широкие интервалы' : 'ширина адекватна'}</div>
        </div>
      )}
    </div>
  );
}

// ── 3. Forensics ─────────────────────────────────────────────────────────────
function Forensics({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const sc = useMemo(() => generateForensics(seed * 307 + 5), [seed]);
  const view = useMemo(() => forensicsView(sc), [sc]);
  const [picked, setPicked] = useState<DashMetric | null>(null);
  const [v, setV] = useState<ForensicsVerdict | null>(null);
  const record = useStore((s) => s.recordPool);
  const submit = () => { if (!picked) return; const r = gradeForensics(sc, picked); setV(r); void record('forensics', r.correct); };
  const reset = () => { setPicked(null); setV(null); onNext(); };

  return (
    <div>
      <div className="panel">
        Дашборд метрик. Тождества должны сходиться (TH=λ, CT=W+τ, L=λ·CT, WIP=TH·CT; τ={sc.tau.toFixed(3)}).
        <b> Ровно одна метрика врёт.</b> Не сходятся: <b>{view.brokenIds.join(', ') || '—'}</b>. Назови врущую.
      </div>
      <div className="panel">
        <table style={{ width: '100%', fontSize: 13 }}>
          <tbody>
            {view.rows.map((row) => (
              <tr key={row.metric}>
                <td style={{ width: 30 }}><input type="radio" name="forensic" disabled={!!v} checked={picked === row.metric} onChange={() => setPicked(row.metric)} /></td>
                <td style={{ width: 200 }}>{DASH_LABEL[row.metric]}</td>
                <td style={{ fontFamily: 'monospace' }}>{row.value.toFixed(4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 8, gap: 6 }}>
          <button className="go" disabled={!picked || !!v} onClick={submit}>Обвинить</button>
          {v && <NextBtn onNext={reset} />}
        </div>
      </div>
      {v && (
        <div className="panel" style={{ borderColor: v.correct ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: v.correct ? 'var(--good-text)' : 'var(--crit-text)' }}>{v.correct ? '✅ Верно' : '❌ Мимо'}</b>
          <div style={{ fontSize: 13, marginTop: 4 }}>Врала метрика <b>{DASH_LABEL[v.injected]}</b>.</div>
        </div>
      )}
    </div>
  );
}

// ── 4. Sensitivity: rank improvement PROJECTS by p95 gain ──────────────────────
function Sensitivity({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const sc = useMemo(() => generateSensitivity(seed * 401 + 13), [seed]);
  const [rank, setRank] = useState<Record<Intervention, number>>({} as Record<Intervention, number>);
  const [v, setV] = useState<SensVerdict | null>(null);
  const record = useStore((s) => s.recordPool);
  const setPos = (iv: Intervention, pos: number) => setRank((r) => ({ ...r, [iv]: pos }));
  const submit = () => {
    const order = [...INTERVENTIONS].filter((iv) => rank[iv] >= 1).sort((a, b) => rank[a] - rank[b]);
    const r = gradeSensitivity(sc, order); setV(r); void record('sensitivity', r.pass, { rho: r.rho });
  };
  const reset = () => { setRank({} as Record<Intervention, number>); setV(null); onNext(); };
  const vals = INTERVENTIONS.map((iv) => rank[iv]);
  const allRanked = vals.every((r) => r >= 1 && r <= INTERVENTIONS.length) && new Set(vals).size === INTERVENTIONS.length;

  return (
    <div>
      <div className="panel">
        Система: λ={sc.lambda.toFixed(2)}, μ={sc.mu.toFixed(2)}, c={sc.c}, CV={sc.cv.toFixed(2)} (ρ={(sc.lambda / (sc.c * sc.mu)).toFixed(2)}).
        Ниже 4 <b>проекта улучшения</b> с разными масштабами. Проранжируй по <b>выигрышу p95</b>
        (1 = даёт больше всего). Порог сдачи — Спирмен ρ≥0.85 (нужен точный порядок).
      </div>
      <div className="panel">
        {INTERVENTIONS.map((iv) => (
          <div key={iv} className="row" style={{ gap: 8, marginTop: 4, alignItems: 'center' }}>
            <input type="number" min={1} max={INTERVENTIONS.length} disabled={!!v} value={rank[iv] ?? ''} onChange={(e) => setPos(iv, parseInt(e.target.value) || 0)} style={{ width: 48 }} />
            <span style={{ fontSize: 13 }}>{interventionLabel(sc, iv)}</span>
          </div>
        ))}
        <div className="row" style={{ marginTop: 8, gap: 6, alignItems: 'center' }}>
          <button className="go" disabled={!allRanked || !!v} onClick={submit}>Проверить ранжирование</button>
          {!allRanked && !v && <span className="muted" style={{ fontSize: 'var(--t-note)' }}>ранги 1..{INTERVENTIONS.length} без повторов</span>}
          {v && <NextBtn onNext={reset} />}
        </div>
      </div>
      {v && (
        <div className="panel" style={{ borderColor: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>{v.pass ? '✅ Ранжирование верное' : '❌ Порядок неверный'}</b>
          <div style={{ fontSize: 13, marginTop: 4 }}>Спирмен ρ = {v.rho.toFixed(2)} (порог 0.85)</div>
          <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
            Истинный порядок по выигрышу p95: {v.truthRank.map((iv, i) => `${i + 1}. ${interventionLabel(sc, iv)} (−${v.improvement[iv].toFixed(2)})`).join(' · ')}
          </div>
        </div>
      )}
    </div>
  );
}

// ── 5. Chain of consequences (cross-discipline) ──────────────────────────────
function Chain({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const sc = useMemo(() => generateChain(seed * 977 + 13), [seed]);
  const [ans, setAns] = useState<Partial<Record<ChainStep, number>>>({});
  const [v, setV] = useState<ChainVerdict | null>(null);
  const record = useStore((s) => s.recordPool);

  const submit = () => {
    const verdict = checkChain(sc, ans);
    setV(verdict);
    // A submission BURNS the scenario. The breakdown with references stays on
    // screen (local state), but the parent's seed has already moved — leaving for
    // another tab and coming back gives OTHER numbers, not the same ones with the
    // answers already shown.
    onNext();
    void record('chain', verdict.outcome.kind === 'pass', { root: verdict.outcome.kind === 'error' ? verdict.outcome.root : null });
  };
  const reset = () => { setAns({}); setV(null); };

  return (
    <div className="panel">
      <b>🔗 Цепочка последствий</b>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
        Четыре темы в одном расчёте: поток → загрузка → очередь → закон Литтла.
        Выход каждого шага — вход следующего. Ошибка наверху утащит всё, что ниже.
      </div>

      <div style={{ marginTop: 8, fontSize: 13 }}>
        Станция с <b>возвратом на доработку</b>: входной поток λ={sc.lambda}/ед.вр.,
        доля возврата на ту же станцию p={sc.p}, серверов c={sc.c},
        интенсивность обслуживания μ={sc.mu} (на сервер), вариабельность cv={sc.cv}.
      </div>

      <div style={{ marginTop: 8 }}>
        {CHAIN_STEPS.map((st, i) => {
          const row = v?.perStep.find((r) => r.step === st);
          const isRoot = v?.outcome.kind === 'error' && v.outcome.root === st;
          const isDragged = v?.outcome.kind === 'error' && v.outcome.propagatedTo.includes(st);
          return (
            <div key={st} className="row" style={{ gap: 8, alignItems: 'center', marginTop: 4 }}>
              <span style={{ width: 18, color: 'var(--ink-3)' }}>{i + 1}.</span>
              <input
                type="number" step="any" style={{ width: 110 }} disabled={!!v}
                value={ans[st] ?? ''}
                onChange={(e) => setAns({ ...ans, [st]: e.target.value === '' ? undefined : parseFloat(e.target.value) })}
              />
              <span style={{ fontSize: 13 }}>{CHAIN_LABEL[st]}</span>
              {row && (
                <span style={{ fontSize: 'var(--t-note)' }}>
                  {row.matchesTruth ? '✅' : ans[st] === undefined ? '— не заполнено' : isRoot ? '🎯 корень' : isDragged ? '🔗 утащено' : '❌'}
                  {!row.matchesTruth && ans[st] !== undefined && (
                    <span className="muted"> · эталон {sc.truth[st].toFixed(4)}</span>
                  )}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {!v && (
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
          Подсказка по смыслу шагов — без чисел: {CHAIN_HINT.lambdaEff}
          <div style={{ marginTop: 2 }}>
            ⓘ Шаги 1–2 точны; Wq — аппроксимация Кингмана (с симуляцией расходится до ~20% при высокой
            вариабельности). Допуск ответа ±10% считается от аналитики. Промежуточные значения не округляй.
          </div>
        </div>
      )}

      <div className="row" style={{ marginTop: 10 }}>
        <button className="go" disabled={!!v} onClick={submit}>Проверить цепочку</button>
        <button onClick={reset}>🔄 Новая</button>
      </div>

      {v && (
        <div style={{ marginTop: 8, fontSize: 13, borderTop: '1px solid var(--line)', paddingTop: 6 }}>
          {v.message}
        </div>
      )}
    </div>
  );
}

// ── 6. Deming's funnel ───────────────────────────────────────────────────────
function Funnel({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const sc = useMemo(() => generateFunnel(seed * 613 + 29), [seed]);
  const [ans, setAns] = useState<Partial<Record<FunnelRule, number>>>({});
  const [v, setV] = useState<FunnelVerdict | null>(null);
  const record = useStore((s) => s.recordPool);

  /**
   * The verdict prints the reference, and the state lives in THIS component.
   * Switching tabs unmounted it — the verdict vanished while the parent's `seed`
   * stayed the same, and the same instance with the answer already read accepted
   * a new attempt. So the instance is BURNT at submission: the parent issues the
   * next seed at once, and the verdict is drawn from a frozen copy of the scenario.
   */
  const [frozen, setFrozen] = useState<ReturnType<typeof generateFunnel> | null>(null);
  const shown = frozen ?? sc;

  const submit = (): void => {
    const r = gradeFunnel(sc, ans);
    setFrozen(sc);
    setV(r);
    void record('funnel', r.pass);
    onNext(); // burn: there is no way back to this same instance
  };
  const reset = (): void => { setAns({}); setV(null); setFrozen(null); };

  const RULE_TEXT: Record<FunnelRule, string> = {
    1: 'Не трогать: целимся в мишень всегда',
    2: 'Компенсировать последний промах: сместить прицел ровно на величину ошибки',
    4: `Целиться туда, куда попали в прошлый раз (${shown.steps} шагов)`,
  };

  return (
    <div>
      <div className="panel">
        <b>{shown.context}</b>
        <div style={{ fontSize: 13, marginTop: 4 }}>
          Процесс СТАБИЛЕН: разброс σ={shown.sigma}, особых причин нет. Ниже три правила наведения.
          Укажи <b>разброс (СКО) результата</b> при каждом — в тех же единицах, что σ.
        </div>
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
          Ответ зависит и от σ, и от числа шагов: ни одно число из условия не является ответом.
        </div>
      </div>
      <div className="panel">
        {shown.rules.map((rule) => (
          <div key={rule} className="row" style={{ gap: 8, marginTop: 6, alignItems: 'center' }}>
            <input
              type="number" step="0.01" min={0} disabled={!!v}
              value={ans[rule] ?? ''}
              onChange={(e) => setAns((a) => ({ ...a, [rule]: parseFloat(e.target.value) }))}
              style={{ width: 64 }}
            />
            <span style={{ fontSize: 13 }}><b>Правило {rule}.</b> {RULE_TEXT[rule]}</span>
          </div>
        ))}
        <div className="row" style={{ marginTop: 8, gap: 6 }}>
          <button className="go" disabled={!!v || shown.rules.some((r) => !Number.isFinite(ans[r] ?? NaN))} onClick={submit}>Проверить</button>
          {v && <NextBtn onNext={reset} />}
        </div>
      </div>
      {v && (
        <div className="panel" style={{ borderColor: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>{v.pass ? '✅ Верно' : '❌ Не сходится'}</b>
          <table style={{ width: '100%', fontSize: 13, marginTop: 6 }}>
            <tbody>
              <tr className="muted"><td>правило</td><td>твой ответ</td><td>эталон (алгебра)</td></tr>
              {v.perRule.map((r) => (
                <tr key={r.rule}>
                  <td>{r.rule}</td>
                  <td style={{ color: r.ok ? 'var(--good-text)' : 'var(--crit-text)' }}>{Number.isFinite(r.answer) ? r.answer.toFixed(2) : '—'}</td>
                  <td><b>{r.truth.toFixed(2)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 13, marginTop: 6 }}>{v.hint}</div>
        </div>
      )}
    </div>
  );
}

// ── 7. Two service levels: graded on a SET ───────────────────────────────────
/**
 * Why one task is not enough: on ~60% of seeds the binding constraint is CSL,
 * and the policy "I compute only CSL" passes them HONESTLY — there it is the
 * right answer. Understanding cannot be told from luck on one instance, so the
 * submission is a set of fixed composition (≥2 tasks where volume binds).
 * Measured: "CSL only" drops from 71% to 0%.
 */
function ServiceLevels({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const set = useMemo(() => generateInventorySet(seed * 769 + 41), [seed]);
  const [answers, setAnswers] = useState<string[]>(() => set.map(() => ''));
  const [idx, setIdx] = useState(0);
  const [v, setV] = useState<SetVerdict | null>(null);
  const record = useStore((s) => s.recordPool);

  const sc = set[idx]!;
  const filled = answers.every((a) => a.trim() !== '' && Number.isFinite(parseFloat(a)));

  const submit = (): void => {
    const r = gradeInventorySet(set, answers.map((a) => {
      const n = parseFloat(a);
      return Number.isFinite(n) ? n : 0;
    }));
    setV(r);
    void record('service', r.pass, { solved: r.solved, total: r.total });
    onNext(); // the set is burnt
  };
  const reset = (): void => { setAnswers(set.map(() => '')); setIdx(0); setV(null); };
  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

  return (
    <div>
      <div className="panel">
        <b>Склад: подобрать МИНИМАЛЬНЫЙ страховой запас</b>
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
          Набор из {set.length} задач. Зачёт — только за все сразу: в одиночной задаче
          «посчитал одно требование и угадал» неотличимо от понимания.
        </div>
        <div className="row" style={{ gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
          {set.map((_, i) => (
            <button key={i} className={i === idx ? 'primary' : ''} disabled={!!v} onClick={() => setIdx(i)}>
              {i + 1}{answers[i]!.trim() !== '' ? ' ✓' : ''}
            </button>
          ))}
        </div>
      </div>
      <div className="panel">
        <table style={{ fontSize: 13 }}>
          <tbody>
            <tr><td className="muted" style={{ paddingRight: 12 }}>спрос за период</td><td>{sc.demandMean.toFixed(0)} ± {sc.sigmaDemand.toFixed(0)}</td></tr>
            <tr><td className="muted">срок поставки</td><td>{sc.leadMean} {sc.sigmaLead > 0 ? `± ${sc.sigmaLead.toFixed(1)}` : '(без разброса)'}</td></tr>
            <tr><td className="muted">размер партии Q</td><td>{sc.orderQty}</td></tr>
            <tr><td className="muted">требуется</td><td><b>CSL ≥ {pct(sc.targetCsl)}</b> И <b>fill rate ≥ {pct(sc.targetFillRate)}</b></td></tr>
          </tbody>
        </table>
        <div className="row" style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
          <span style={{ fontSize: 13 }}>задача {idx + 1}, страховой запас:</span>
          <input
            type="number" step="1" disabled={!!v} value={answers[idx]}
            onChange={(e) => setAnswers((a) => a.map((x, i) => (i === idx ? e.target.value : x)))}
            style={{ width: 110 }}
          />
          <button disabled={!!v || idx >= set.length - 1} onClick={() => setIdx((i) => i + 1)}>далее →</button>
        </div>
        <div className="row" style={{ marginTop: 8, gap: 6 }}>
          <button className="go" disabled={!filled || !!v} onClick={submit}>Сдать набор</button>
          {!filled && !v && <span className="muted" style={{ fontSize: 'var(--t-note)' }}>заполни все {set.length}</span>}
          {v && <NextBtn onNext={reset} />}
        </div>
      </div>
      {v && (
        <div className="panel" style={{ borderColor: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
            {v.pass ? '✅ Набор сдан' : `❌ Решено ${v.solved} из ${v.total}`}
          </b>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', marginTop: 6 }}>
            <tbody>
              <tr className="muted"><td>№</td><td>CSL</td><td>fill rate</td><td>перерасход</td><td>минимум</td><td>связывало</td></tr>
              {v.perInstance.map((r, i) => (
                <tr key={i}>
                  <td>{i + 1} {r.pass ? '✅' : '❌'}</td>
                  <td style={{ color: r.cslOk ? 'var(--good-text)' : 'var(--crit-text)' }}>{pct(r.csl)}</td>
                  <td style={{ color: r.fillOk ? 'var(--good-text)' : 'var(--crit-text)' }}>{pct(r.fill)}</td>
                  <td style={{ color: r.overshootOk ? 'var(--good-text)' : 'var(--crit-text)' }}>{(r.overshoot * 100).toFixed(0)}%</td>
                  <td>{r.truth.ssMin.toFixed(0)}</td>
                  <td>{r.truth.binding === 'csl' ? 'циклы' : 'объём'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 13, marginTop: 6 }}>{v.hint}</div>
        </div>
      )}
    </div>
  );
}

// ── 8. Name both numbers: a direct check of telling the concepts apart ───────
function TwoNumbers({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const sc = useMemo(() => generateTwoNumbers(seed * 1213 + 7), [seed]);
  const [csl, setCsl] = useState('');
  const [fill, setFill] = useState('');
  const [v, setV] = useState<TwoNumbersVerdict | null>(null);
  const [frozen, setFrozen] = useState<ReturnType<typeof generateTwoNumbers> | null>(null);
  const record = useStore((s) => s.recordPool);
  const shown = frozen ?? sc;

  const submit = (): void => {
    const r = gradeTwoNumbers(sc, parseFloat(csl) / 100, parseFloat(fill) / 100);
    setFrozen(sc);
    setV(r);
    void record('service', r.pass, { kind: 'two-numbers' });
    onNext();
  };
  const reset = (): void => { setCsl(''); setFill(''); setV(null); setFrozen(null); };
  const ok = [csl, fill].every((x) => x.trim() !== '' && Number.isFinite(parseFloat(x)));

  return (
    <div>
      <div className="panel">
        <b>Одна политика — два «уровня сервиса»</b>
        <table style={{ fontSize: 13, marginTop: 6 }}>
          <tbody>
            <tr><td className="muted" style={{ paddingRight: 12 }}>спрос за период</td><td>{shown.policy.demandMean.toFixed(0)} ± {shown.policy.sigmaDemand.toFixed(0)}</td></tr>
            <tr><td className="muted">срок поставки</td><td>{shown.policy.leadMean} {shown.policy.sigmaLead > 0 ? `± ${shown.policy.sigmaLead.toFixed(1)}` : '(без разброса)'}</td></tr>
            <tr><td className="muted">размер партии Q</td><td>{shown.policy.orderQty}</td></tr>
            <tr><td className="muted">страховой запас</td><td>{shown.policy.safetyStock.toFixed(0)}</td></tr>
          </tbody>
        </table>
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
          Назови ОБА показателя в процентах. Допуск ±{(TWO_NUMBERS_TOLERANCE * 100).toFixed(0)} п.п.,
          зачёт только за оба сразу — одно число можно угадать, два расходящихся нельзя.
        </div>
      </div>
      <div className="panel">
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 13 }}>CSL, %</span>
          <input type="number" step="0.1" disabled={!!v} value={csl} onChange={(e) => setCsl(e.target.value)} style={{ width: 90 }} />
          <span style={{ fontSize: 13 }}>fill rate, %</span>
          <input type="number" step="0.1" disabled={!!v} value={fill} onChange={(e) => setFill(e.target.value)} style={{ width: 90 }} />
          <button className="go" disabled={!ok || !!v} onClick={submit}>Проверить</button>
          {v && <NextBtn onNext={reset} />}
        </div>
      </div>
      {v && (
        <div className="panel" style={{ borderColor: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>{v.pass ? '✅ Оба верно' : '❌ Не оба'}</b>
          <div style={{ fontSize: 13, marginTop: 4 }}>
            CSL: <b style={{ color: v.cslOk ? 'var(--good-text)' : 'var(--crit-text)' }}>{(v.truthCsl * 100).toFixed(1)}%</b> ·
            fill rate: <b style={{ color: v.fillOk ? 'var(--good-text)' : 'var(--crit-text)' }}>{(v.truthFill * 100).toFixed(1)}%</b> ·
            разрыв {(v.gap * 100).toFixed(1)} п.п.
          </div>
          <div style={{ fontSize: 13, marginTop: 6 }}>{v.hint}</div>
        </div>
      )}
    </div>
  );
}

// ── 9. Signal or noise ───────────────────────────────────────────────────────
/** Mini chart of a series with ±3σ limits: without a picture there is nothing to solve the task from. */
function SeriesChart({ s }: { s: SignalSeries }): JSX.Element {
  const W = 520;
  const H = 120;
  const PAD = { l: 38, r: 6, t: 8, b: 14 };
  const lo = s.center - 4 * s.sigma;
  const hi = s.center + 4 * s.sigma;
  const x = (i: number): number => PAD.l + (i / Math.max(1, s.values.length - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number): number => H - PAD.b - ((v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
  const path = s.values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const line = (v: number, color: string, dash?: string): JSX.Element => (
    <line x1={PAD.l} y1={y(v)} x2={W - PAD.r} y2={y(v)} stroke={color} strokeWidth={1} strokeDasharray={dash} />
  );
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto' }}>
      {line(s.center, 'var(--ink-3)')}
      {line(s.center + 3 * s.sigma, 'var(--crit-text)', '4 3')}
      {line(s.center - 3 * s.sigma, 'var(--crit-text)', '4 3')}
      <path d={path} fill="none" stroke="var(--accent)" strokeWidth={1.3} />
      {s.values.map((v, i) => (
        <circle key={i} cx={x(i)} cy={y(v)} r={1.6} fill={Math.abs(v - s.center) > 3 * s.sigma ? 'var(--crit-text)' : 'var(--accent)'} />
      ))}
      <text x={2} y={y(s.center + 3 * s.sigma) + 3} fontSize={9} fill="var(--crit-text)">+3σ</text>
      <text x={2} y={y(s.center) + 3} fontSize={9} fill="var(--ink-3)">{s.center.toFixed(0)}</text>
      <text x={2} y={y(s.center - 3 * s.sigma) + 3} fontSize={9} fill="var(--crit-text)">−3σ</text>
    </svg>
  );
}

/**
 * A set of six series: some stable, some with a shift. Both constant policies
 * ("never intervene" and "always intervene") fail by construction — the
 * composition of the set is guaranteed.
 */
function SignalOrNoise({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const set = useMemo(() => generateSignalSet(seed * 1553 + 19), [seed]);
  const [answers, setAnswers] = useState<SignalAnswer[]>(() => set.map(() => 'stable'));
  const [touched, setTouched] = useState<boolean[]>(() => set.map(() => false));
  const [idx, setIdx] = useState(0);
  const [v, setV] = useState<SignalVerdict | null>(null);
  const record = useStore((st) => st.recordPool);

  const sc = set[idx]!;
  const allTouched = touched.every(Boolean);

  const answer = (a: SignalAnswer): void => {
    setAnswers((prev) => prev.map((x, i) => (i === idx ? a : x)));
    setTouched((prev) => prev.map((x, i) => (i === idx ? true : x)));
  };
  const submit = (): void => {
    const r = gradeSignalSet(set, answers);
    setV(r);
    void record('funnel', r.pass, { kind: 'signal-or-noise', falseAlarms: r.falseAlarms, missed: r.missed });
    onNext();
  };
  const reset = (): void => { setAnswers(set.map(() => 'stable')); setTouched(set.map(() => false)); setIdx(0); setV(null); };

  const LABEL: Record<SignalAnswer, string> = { stable: 'стабилен', up: 'сдвиг ВВЕРХ', down: 'сдвиг ВНИЗ' };

  return (
    <div>
      <div className="panel">
        <b>Сигнал или шум: {set.length} рядов одного процесса</b>
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
          По каждому решите: процесс стабилен (тогда трогать нельзя — вмешательство увеличит разброс)
          или уровень сдвинулся (тогда есть особая причина, и её надо искать). Зачёт — за весь набор:
          и «никогда не трогать», и «трогать всегда» здесь проваливаются.
        </div>
        <div className="row" style={{ gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
          {set.map((_, i) => (
            <button key={i} className={i === idx ? 'primary' : ''} disabled={!!v} onClick={() => setIdx(i)}>
              {i + 1}{touched[i] ? ' ✓' : ''}
            </button>
          ))}
        </div>
      </div>
      <div className="panel">
        <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
          ряд {idx + 1}: изученный процесс, центр {sc.center.toFixed(0)}, σ={sc.sigma.toFixed(2)} (пунктир — пределы ±3σ)
        </div>
        <SeriesChart s={sc} />
        <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
          {(['stable', 'up', 'down'] as SignalAnswer[]).map((a) => (
            <button key={a} disabled={!!v} className={answers[idx] === a && touched[idx] ? 'primary' : ''} onClick={() => answer(a)}>
              {LABEL[a]}
            </button>
          ))}
          <button disabled={!!v || idx >= set.length - 1} onClick={() => setIdx((i) => i + 1)}>далее →</button>
        </div>
        <div className="row" style={{ marginTop: 8, gap: 6 }}>
          <button className="go" disabled={!allTouched || !!v} onClick={submit}>Сдать набор</button>
          {!allTouched && !v && <span className="muted" style={{ fontSize: 'var(--t-note)' }}>ответьте по всем {set.length}</span>}
          {v && <NextBtn onNext={reset} />}
        </div>
      </div>
      {v && (
        <div className="panel" style={{ borderColor: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
            {v.pass ? '✅ Набор сдан' : `❌ Ошибок: ложных тревог ${v.falseAlarms}, пропусков ${v.missed}`}
          </b>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', marginTop: 6 }}>
            <tbody>
              <tr className="muted"><td>ряд</td><td>ваш ответ</td><td>истина</td><td>сдвиг</td></tr>
              {v.perSeries.map((r, i) => (
                <tr key={i}>
                  <td>{i + 1} {r.ok ? '✅' : '❌'}</td>
                  <td>{LABEL[r.answer]}</td>
                  <td><b>{LABEL[r.truth]}</b></td>
                  <td>{r.deltaSigma !== undefined ? `${r.deltaSigma.toFixed(1)}σ` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 13, marginTop: 6 }}>{v.hint}</div>
        </div>
      )}
    </div>
  );
}

// ── 10. Shadow detective ─────────────────────────────────────────────────────
/**
 * The player predicts the STRUCTURE of the solution before running the simplex:
 * which resources will bind, which is the most expensive to expand, which product
 * will not enter. None of these questions can be answered by computing the objective.
 */
function ShadowDetective({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const set = useMemo(() => generateLpSet(seed * 2411 + 13), [seed]);
  const [preds, setPreds] = useState<LpPrediction[]>(() => set.map(() => ({ bottlenecks: [], dearest: 0, excluded: null })));
  const [idx, setIdx] = useState(0);
  const [v, setV] = useState<LpSetVerdict | null>(null);
  const record = useStore((st) => st.recordPool);

  const sc = set[idx]!;
  const cur = preds[idx]!;
  const answered = preds.every((p) => p.bottlenecks.length > 0);

  const patch = (p: Partial<LpPrediction>): void =>
    setPreds((prev) => prev.map((x, i) => (i === idx ? { ...x, ...p } : x)));
  const toggleBottleneck = (i: number): void =>
    patch({ bottlenecks: cur.bottlenecks.includes(i) ? cur.bottlenecks.filter((b) => b !== i) : [...cur.bottlenecks, i] });

  const submit = (): void => {
    const r = gradeLpSet(set, preds);
    setV(r);
    void record('service', r.pass, { kind: 'shadow-prices', solved: r.solved });
    onNext();
  };
  const reset = (): void => {
    setPreds(set.map(() => ({ bottlenecks: [], dearest: 0, excluded: null })));
    setIdx(0);
    setV(null);
  };

  return (
    <div>
      <div className="panel">
        <b>Теневой детектив: предскажи структуру плана ДО решателя</b>
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
          Набор из {set.length} задач. По каждой: какие ресурсы упрутся, какой дороже всего расширять
          и какой продукт не войдёт в план. Зачёт — за весь набор; «отметить все ресурсы» не проходит.
        </div>
        <div className="row" style={{ gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
          {set.map((_, i) => (
            <button key={i} className={i === idx ? 'primary' : ''} disabled={!!v} onClick={() => setIdx(i)}>
              {i + 1}{preds[i]!.bottlenecks.length > 0 ? ' ✓' : ''}
            </button>
          ))}
        </div>
      </div>

      <div className="panel">
        <div style={{ fontSize: 13 }}>{sc.context}</div>
        <table style={{ width: '100%', fontSize: 13, marginTop: 6, borderCollapse: 'collapse' }}>
          <tbody>
            <tr className="muted">
              <td>ресурс</td>
              {sc.products.map((pr) => <td key={pr} style={{ textAlign: 'right' }}>{pr}</td>)}
              <td style={{ textAlign: 'right' }}>запас</td>
            </tr>
            {sc.resources.map((res, i) => (
              <tr key={res}>
                <td>{res}</td>
                {sc.usage[i]!.map((u, j) => <td key={j} style={{ textAlign: 'right' }}>{u}</td>)}
                <td style={{ textAlign: 'right' }}><b>{sc.capacity[i]}</b></td>
              </tr>
            ))}
            <tr>
              <td className="muted">прибыль с единицы</td>
              {sc.profit.map((pf, j) => <td key={j} style={{ textAlign: 'right' }}><b>{pf}</b></td>)}
              <td />
            </tr>
          </tbody>
        </table>
      </div>

      <div className="panel">
        <div style={{ fontSize: 13 }}><b>1.</b> Какие ресурсы упрутся (израсходуются полностью)?</div>
        <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
          {sc.resources.map((res, i) => (
            <button key={res} disabled={!!v} className={cur.bottlenecks.includes(i) ? 'primary' : ''} onClick={() => toggleBottleneck(i)}>
              {res}
            </button>
          ))}
        </div>
        <div style={{ fontSize: 13, marginTop: 8 }}><b>2.</b> Какой ресурс дороже всего расширять?</div>
        <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
          {sc.resources.map((res, i) => (
            <button key={res} disabled={!!v} className={cur.dearest === i ? 'primary' : ''} onClick={() => patch({ dearest: i })}>
              {res}
            </button>
          ))}
        </div>
        <div style={{ fontSize: 13, marginTop: 8 }}><b>3.</b> Какой продукт НЕ войдёт в план?</div>
        <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
          {sc.products.map((pr, j) => (
            <button key={pr} disabled={!!v} className={cur.excluded === j ? 'primary' : ''} onClick={() => patch({ excluded: j })}>
              {pr}
            </button>
          ))}
          <button disabled={!!v} className={cur.excluded === null ? 'primary' : ''} onClick={() => patch({ excluded: null })}>
            войдут оба
          </button>
        </div>
        <div className="row" style={{ marginTop: 10, gap: 6 }}>
          <button className="go" disabled={!answered || !!v} onClick={submit}>Сдать набор</button>
          {!answered && !v && <span className="muted" style={{ fontSize: 'var(--t-note)' }}>отметьте узкие места во всех {set.length}</span>}
          {v && <NextBtn onNext={reset} />}
        </div>
      </div>

      {v && (
        <div className="panel" style={{ borderColor: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: v.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
            {v.pass ? '✅ Набор сдан' : `❌ Решено ${v.solved} из ${v.total}`}
          </b>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', marginTop: 6 }}>
            <tbody>
              <tr className="muted"><td>№</td><td>узкие</td><td>дороже всего</td><td>не вошёл</td><td>Z*</td></tr>
              {v.perTask.map((r, i) => (
                <tr key={i}>
                  <td>{i + 1} {r.pass ? '✅' : '❌'}</td>
                  <td style={{ color: r.bottlenecksOk ? 'var(--good-text)' : 'var(--crit-text)' }}>
                    {r.truth.bottlenecks.map((b) => set[i]!.resources[b]).join(', ')}
                  </td>
                  <td style={{ color: r.dearestOk ? 'var(--good-text)' : 'var(--crit-text)' }}>
                    {set[i]!.resources[r.truth.dearestResource]} ({r.truth.solution.dual[r.truth.dearestResource]!.toFixed(2)})
                  </td>
                  <td style={{ color: r.excludedOk ? 'var(--good-text)' : 'var(--crit-text)' }}>
                    {r.truth.excludedProduct === null ? 'оба вошли' : set[i]!.products[r.truth.excludedProduct]}
                  </td>
                  <td>{r.truth.solution.z.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 13, marginTop: 6 }}>{v.hint}</div>
          <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
            {v.perTask.find((r) => !r.pass)?.hint ?? ''}
          </div>
        </div>
      )}
    </div>
  );
}

// ── 11. Formulator ───────────────────────────────────────────────────────────
/**
 * The player assembles a model from a pool of constraints (correct ones mixed
 * with distractors). The verdict is by the model's BEHAVIOUR, not by list
 * match: the player's solution is substituted into the reference and vice versa.
 */
function Formulator({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const sc = useMemo(() => generateModelTask(seed * 3319 + 7), [seed]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [v, setV] = useState<ModelVerdict | null>(null);
  const [frozen, setFrozen] = useState<ReturnType<typeof generateModelTask> | null>(null);
  const record = useStore((st) => st.recordPool);
  const shown = frozen ?? sc;

  const toggle = (id: string): void =>
    setChosen((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const submit = (): void => {
    const r = gradeModel(sc, chosen);
    setFrozen(sc);
    setV(r);
    void record('service', r.pass, { kind: 'lp-formulation', verdict: r.kind });
    onNext();
  };
  const reset = (): void => { setChosen([]); setV(null); setFrozen(null); };

  const KIND_LABEL: Record<ModelVerdict['kind'], string> = {
    equivalent: '✅ Модель эквивалентна эталонной',
    'feasible-suboptimal': '⚠ Модель выполнима, но беднее возможного',
    infeasible: '❌ Модель разрешает невыполнимый план',
  };
  const KIND_COLOR: Record<ModelVerdict['kind'], string> = {
    equivalent: 'var(--good-text)', 'feasible-suboptimal': 'var(--warn-text)', infeasible: 'var(--crit-text)',
  };

  return (
    <div>
      <div className="panel">
        <b>Формулировщик: собрать модель из постановки</b>
        <div style={{ fontSize: 13, marginTop: 6 }}>{shown.context}</div>
        <div style={{ fontSize: 13, marginTop: 6 }}>
          Прибыль с единицы: {shown.products.map((pr, j) => `${pr} — ${shown.profit[j]}`).join(', ')}.
        </div>
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
          Отметьте ограничения, которые СЛЕДУЮТ из условия. Судится не список, а поведение модели:
          ваш план подставляется в эталон, а эталонный — в вашу модель.
        </div>
      </div>

      <div className="panel">
        {shown.pool.map((cst) => (
          <div key={cst.id} className="row" style={{ gap: 8, marginTop: 5, alignItems: 'flex-start' }}>
            <button
              disabled={!!v}
              className={chosen.includes(cst.id) ? 'primary' : ''}
              style={{ minWidth: 34 }}
              onClick={() => toggle(cst.id)}
            >
              {chosen.includes(cst.id) ? '✓' : '+'}
            </button>
            <span style={{ fontSize: 13, paddingTop: 4 }}>{cst.label}</span>
          </div>
        ))}
        <div className="row" style={{ marginTop: 10, gap: 6 }}>
          <button className="go" disabled={!!v} onClick={submit}>Проверить модель</button>
          {v && <NextBtn onNext={reset} />}
        </div>
      </div>

      {v && (
        <div className="panel" style={{ borderColor: KIND_COLOR[v.kind] }}>
          <b style={{ color: KIND_COLOR[v.kind] }}>{KIND_LABEL[v.kind]}</b>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', marginTop: 6 }}>
            <tbody>
              <tr><td className="muted">прибыль эталонного плана</td><td><b>{v.refZ.toFixed(1)}</b></td></tr>
              <tr><td className="muted">ваш план по правилам условия</td><td><b>{Number.isFinite(v.playerZunderRef) ? v.playerZunderRef.toFixed(1) : '∞'}</b></td></tr>
              <tr>
                <td className="muted">ваш план выполним?</td>
                <td style={{ color: v.playerFeasibleInRef ? 'var(--good-text)' : 'var(--crit-text)' }}>{v.playerFeasibleInRef ? 'да' : 'НЕТ'}</td>
              </tr>
              <tr>
                <td className="muted">эталонный план проходит в вашей модели?</td>
                <td style={{ color: v.refFeasibleInPlayer ? 'var(--good-text)' : 'var(--crit-text)' }}>{v.refFeasibleInPlayer ? 'да' : 'НЕТ'}</td>
              </tr>
            </tbody>
          </table>
          <div style={{ fontSize: 13, marginTop: 6 }}>{v.hint}</div>
          {v.missing.length > 0 && (
            <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>Не учтено: {v.missing.join(' · ')}</div>
          )}
          {v.extra.length > 0 && (
            <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>Лишнее: {v.extra.join(' · ')}</div>
          )}
        </div>
      )}
    </div>
  );
}

// ── 12. "The price of a single lens" — where disciplines meet ────────────────
/**
 * The question is not "give the optimum" (an economic calculation always gives
 * it, and the mechanic would not tell understanding from cramming) but WHICH
 * SIMPLEST DISCIPLINE IS ENOUGH HERE. The set is submitted as a whole: a single
 * situation hides luck.
 */
function Optics({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const set = useMemo(() => generateOpticsSet(seed * 1741 + 11, 6), [seed]);
  const [answers, setAnswers] = useState<Record<number, { optic?: Optic; value: string }>>({});
  const [v, setV] = useState<OpticsSetVerdict | null>(null);
  // the instance is BURNT at submission: otherwise the guard is bypassed by switching tabs
  const [frozen, setFrozen] = useState<OpticsSituation[] | null>(null);
  const record = useStore((s) => s.recordPool);
  const shown = frozen ?? set;

  const OPTIC_LABEL: Record<Optic, string> = {
    queueing: 'расчёт очередей',
    inventory: 'расчёт запасов',
    spc: 'правило карты',
    money: 'экономический расчёт',
  };

  const ready = set.every((_, i) => {
    const a = answers[i];
    return a?.optic !== undefined && a.value.trim() !== '' && Number.isFinite(parseFloat(a.value));
  });

  const submit = (): void => {
    const r = gradeOpticsSet(set, set.map((_, i) => ({
      optic: answers[i]!.optic!,
      value: parseFloat(answers[i]!.value),
    })));
    setFrozen(set);
    setV(r);
    void record('optics', r.passed, { kind: 'optics-set', score: r.score });
    onNext();
  };
  const reset = (): void => { setAnswers({}); setV(null); setFrozen(null); };

  return (
    <div>
      <div className="panel">
        <b>Цена одной оптики</b>
        <div className="note muted" style={{ marginTop: 4 }}>
          У каждой ситуации есть простое правило своей дисциплины и есть экономический расчёт.
          Простое правило <b>не всегда неверно</b> — оно неявно предполагает определённые цены.
          Реши, <b>какой самой простой дисциплины здесь достаточно</b>, и дай её ответ.
          Сдаётся весь набор сразу: {set.length} ситуаций, порог {Math.round(PASS_THRESHOLD * 100)}%.
        </div>
      </div>

      {shown.map((s, i) => {
        const a = answers[i] ?? { value: '' };
        const p = v?.perSituation[i];
        return (
          <div className="panel" key={i}>
            <div className="note muted">Ситуация {i + 1}</div>
            <div style={{ marginTop: 4 }}>{s.question}</div>
            <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <select
                disabled={!!v}
                value={a.optic ?? ''}
                onChange={(e) => setAnswers((prev) => ({
                  ...prev, [i]: { ...prev[i], value: prev[i]?.value ?? '', optic: e.target.value as Optic },
                }))}
              >
                <option value="">— чем решаешь? —</option>
                {(Object.keys(OPTIC_LABEL) as Optic[]).map((o) => (
                  <option key={o} value={o}>{OPTIC_LABEL[o]}</option>
                ))}
              </select>
              <input
                type="number"
                step="any"
                disabled={!!v}
                placeholder={s.kind === 'buffer' ? 'мест ёмкости' : '1 = стоп, 0 = терпеть'}
                value={a.value}
                style={{ width: 150 }}
                onChange={(e) => setAnswers((prev) => ({
                  ...prev, [i]: { ...prev[i], optic: prev[i]?.optic, value: e.target.value },
                }))}
              />
            </div>
            {p && (
              <div
                className={`callout ${p.correct ? 'callout--good' : 'callout--warn'}`}
                style={{ marginTop: 8 }}
              >
                <b>{p.correct ? '✅' : '⚠'} {p.reason}</b>
                <div className="note muted" style={{ marginTop: 4 }}>
                  нужна дисциплина: <b>{OPTIC_LABEL[s.minimalOptic]}</b> · верный ответ: <b>{s.optimum}</b>
                  {Number.isFinite(p.costPaidPct) && p.costPaidPct > 0 && (
                    <> · твой ответ дороже оптимума на <b>{p.costPaidPct.toFixed(1)}%</b></>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}

      <div className="panel">
        <div className="row" style={{ gap: 8 }}>
          <button className="go" disabled={!ready || !!v} onClick={submit}>Сдать набор</button>
          {v && <NextBtn onNext={reset} />}
        </div>
        {v && (
          <div className={`callout ${v.passed ? 'callout--good' : 'callout--crit'}`} style={{ marginTop: 8 }}>
            <b>{v.passed ? '✅ Набор сдан' : '❌ Набор не сдан'}</b>{' '}
            — верно {Math.round(v.score * 100)}% (дисциплина {Math.round(v.opticScore * 100)}%,
            число {Math.round(v.valueScore * 100)}%).
            {v.opticScore > v.valueScore && ' Дисциплину выбираешь верно, а считаешь мимо.'}
            {v.valueScore > v.opticScore && ' Считаешь верно, но берёшь не ту дисциплину — это тоже ошибка.'}
          </div>
        )}
      </div>
    </div>
  );
}

// ── 13. A/B testing ───────────────────────────────────────────────────────────
/**
 * A/B trainer: teaches not "compute the p-value" but where people go wrong — power,
 * peeking, multiple comparisons, tail versus mean, payback.
 *
 * As in the lens mechanic, the set is submitted AS A WHOLE: a single situation
 * hides luck. The explanation is shown only AFTER the answer — otherwise it is the answer.
 */
function AbTest({ seed, onNext }: { seed: number; onNext: () => void }): JSX.Element {
  const set = useMemo(() => generateAbSet(seed * 2311 + 5, 7), [seed]);
  const [answers, setAnswers] = useState<Record<number, { decision?: AbDecision; value: string }>>({});
  const [v, setV] = useState<AbSetVerdict | null>(null);
  const [frozen, setFrozen] = useState<AbSituation[] | null>(null);
  const record = useStore((s) => s.recordPool);
  const shown = frozen ?? set;

  const DECISIONS: AbDecision[] = ['ship', 'need-more-data', 'false-alarm', 'tail-not-mean', 'not-worth-it'];

  const ready = set.every((_, i) => {
    const a = answers[i];
    return a?.decision !== undefined && a.value.trim() !== '' && Number.isFinite(parseFloat(a.value));
  });

  const submit = (): void => {
    const r = gradeAbSet(set, set.map((_, i) => ({
      decision: answers[i]!.decision!,
      value: parseFloat(answers[i]!.value),
    })));
    setFrozen(set);
    setV(r);
    void record('abtest', r.passed, { kind: 'ab-set', score: r.score });
    onNext();
  };
  const reset = (): void => { setAnswers({}); setV(null); setFrozen(null); };

  /** Situation numbers as a list, so that the player computes from them instead of guessing. */
  const readoutRows = (s: AbSituation): Array<[string, string]> => {
    const r = s.readout as Record<string, unknown>;
    /*
     * Labels exist for ALL readout keys: a live pass showed that an uncovered key
     * (`actualPower`) leaked into the table under its technical name. The test
     * below guards the completeness of the dictionary, so that a new situation kind
     * does not silently do the same.
     */
    const LABEL: Record<string, string> = {
      nPerArm: 'наблюдений на группу', looks: 'проверок за период', stoppedAtLook: 'остановлено на проверке',
      conversionsControl: 'конверсий в контроле', conversionsTreatment: 'конверсий в варианте',
      rateControl: 'доля в контроле', rateTreatment: 'доля в варианте',
      pValue: 'p-value', businessMdeAbs: 'окупающийся прирост (абс.)',
      actualPower: 'фактическая мощность дизайна',
      metrics: 'метрик проверено', winnerPValue: 'p-value «выстрелившей»',
      bonferroniThreshold: 'порог Бонферрони α/m', survivesCorrection: 'выдержала поправку',
      meanControl: 'среднее в контроле', meanTreatment: 'среднее в варианте',
      medianControl: 'медиана в контроле', medianTreatment: 'медиана в варианте',
      meanPValue: 'p-value по среднему',
      liftPoint: 'прирост (точка)', liftLo: 'прирост, нижняя граница', liftHi: 'прирост, верхняя граница',
      npvPoint: 'NPV (точка)', npvLo: 'NPV, нижняя граница', npvHi: 'NPV, верхняя граница',
      p95Control: 'p95 в контроле', p95Treatment: 'p95 в варианте',
      p95RatioCiLo: 'отношение p95, нижняя граница', p95RatioCiHi: 'отношение p95, верхняя граница',
      visitorsPerPeriod: 'посетителей за период', revenuePerConversion: '₽ с конверсии',
      implementationCost: 'стоимость внедрения', costPerPeriod: 'издержки за период',
      horizonPeriods: 'горизонт, периодов', discountRate: 'ставка дисконтирования',
    };
    // the nested `econ` is unfolded: otherwise the economic conditions of the task
    // did not reach the screen (the filter dropped the object), and the task was
    // unsolvable from what was shown
    const flat: Array<[string, unknown]> = [];
    for (const [k, val] of Object.entries(r)) {
      if (val !== null && typeof val === 'object') {
        for (const [k2, v2] of Object.entries(val as Record<string, unknown>)) flat.push([k2, v2]);
      } else flat.push([k, val]);
    }
    return flat
      .filter(([, val]) => typeof val === 'number' || typeof val === 'boolean')
      .map(([k, val]) => [
        LABEL[k] ?? k,
        typeof val === 'boolean' ? (val ? 'да' : 'нет')
          : Number.isInteger(val as number) ? String(val)
            : (val as number).toFixed(4),
      ]);
  };

  return (
    <div>
      <div className="panel">
        <b>A/B-тестирование: решение, а не p-value</b>
        <div className="note muted" style={{ marginTop: 4 }}>
          На каждую ситуацию — <b>решение</b> и <b>число</b>. «Не значимо» не равно «эффекта нет»,
          «значимо» не равно «окупается», а значимость бывает артефактом процедуры.
          Сдаётся весь набор: {set.length} ситуаций, порог {Math.round(AB_PASS_THRESHOLD * 100)}%.
        </div>
      </div>

      {shown.map((s, i) => {
        const a = answers[i] ?? { value: '' };
        const p = v?.perSituation[i];
        return (
          <div className="panel" key={i}>
            <div className="note muted">Ситуация {i + 1}</div>
            <div style={{ marginTop: 4 }}>{s.question}</div>
            <table className="data" style={{ marginTop: 8, maxWidth: 420 }}>
              <tbody>
                {readoutRows(s).map(([k, val]) => (
                  <tr key={k}><td className="muted">{k}</td><td className="n">{val}</td></tr>
                ))}
              </tbody>
            </table>
            <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <select
                disabled={!!v}
                value={a.decision ?? ''}
                onChange={(e) => setAnswers((prev) => ({
                  ...prev, [i]: { ...prev[i], value: prev[i]?.value ?? '', decision: e.target.value as AbDecision },
                }))}
              >
                <option value="">— решение —</option>
                {DECISIONS.map((d) => <option key={d} value={d}>{decisionLabel(d)}</option>)}
              </select>
              <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {s.valueLabel}
                <input
                  type="number"
                  step="any"
                  disabled={!!v}
                  value={a.value}
                  style={{ width: 130 }}
                  onChange={(e) => setAnswers((prev) => ({
                    ...prev, [i]: { ...prev[i], decision: prev[i]?.decision, value: e.target.value },
                  }))}
                />
                {s.valueUnit}
              </label>
            </div>
            {p && (
              <div className={`callout ${p.correct ? 'callout--good' : 'callout--warn'}`} style={{ marginTop: 8 }}>
                <b>{p.correct ? '✅' : '⚠'} {p.reason}</b>
                <div className="note muted" style={{ marginTop: 4 }}>{s.explanation}</div>
              </div>
            )}
          </div>
        );
      })}

      <div className="panel">
        <div className="row" style={{ gap: 8 }}>
          <button className="go" disabled={!ready || !!v} onClick={submit}>Сдать набор</button>
          {v && <NextBtn onNext={reset} />}
        </div>
        {v && (
          <div className={`callout ${v.passed ? 'callout--good' : 'callout--crit'}`} style={{ marginTop: 8 }}>
            <b>{v.passed ? '✅ Набор сдан' : '❌ Набор не сдан'}</b>{' '}
            — верно {Math.round(v.score * 100)}% (решение {Math.round(v.decisionScore * 100)}%,
            число {Math.round(v.valueScore * 100)}%).
            {v.decisionScore > v.valueScore && ' Решения верные, счёт мимо.'}
            {v.valueScore > v.decisionScore && ' Считаешь верно, а вывод делаешь не тот.'}
          </div>
        )}
      </div>
    </div>
  );
}
