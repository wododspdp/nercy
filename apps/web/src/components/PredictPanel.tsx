import { useStore } from '../store.js';
import { PREDICT_STEPS, STEP_LABEL, type PredictStep } from '../logic/predict.js';

export function PredictPanel(): JSX.Element {
  const worksheet = useStore((s) => s.worksheet);
  const check = useStore((s) => s.predictCheck);
  const truth = useStore((s) => s.predictTruth);
  const running = useStore((s) => s.running);
  const runsUsed = useStore((s) => s.runsUsed);
  const runBudget = useStore((s) => s.runBudget());
  const setField = useStore((s) => s.setWorksheetField);
  const submit = useStore((s) => s.submitPrediction);
  const over = runsUsed > runBudget;

  return (
    <div className="panel" style={{ borderColor: 'var(--accent)' }}>
      <h3>🔮 Прогноз (worksheet)</h3>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginBottom: 6 }}>
        Предскажи цепочку ДО прогона. Эталон: ρ/Wq/CT/L — аналитика, p95 — DES.
      </div>

      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
        <tbody>
          {PREDICT_STEPS.map((step: PredictStep, i) => {
            const v = check?.verdicts.find((x) => x.step === step);
            const isFirst = check?.firstDivergent === step;
            return (
              <tr key={step} style={isFirst ? { background: 'var(--crit-wash)' } : undefined}>
                <td style={{ paddingRight: 4 }}>{i + 1}. {STEP_LABEL[step]}</td>
                <td>
                  <input
                    type="number"
                    step="any"
                    value={Number.isFinite(worksheet[step]) ? worksheet[step] : 0}
                    disabled={running}
                    onChange={(e) => setField(step, parseFloat(e.target.value) || 0)}
                    style={{ width: 64 }}
                  />
                </td>
                <td style={{ textAlign: 'right' }}>
                  {v ? (
                    <span style={{ color: v.ok ? 'var(--good-text)' : 'var(--crit-text)' }}>
                      {v.ok ? '✅' : '❌'} {v.truth.toFixed(2)}
                    </span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" disabled={running} onClick={() => void submit()}>
          Сдать прогноз {running ? '…' : ''}
        </button>
        <span className="muted" style={{ color: over ? 'var(--crit-text)' : undefined }}>
          прогонов: {runsUsed}/{runBudget}{over ? ' (сверх бюджета)' : ''}
        </span>
      </div>

      {check && (
        <div style={{ marginTop: 8, fontSize: 'var(--t-note)' }}>
          {check.firstDivergent ? (
            <div style={{ color: 'var(--warn-text)' }}>
              {check.grade} Первый разрыв на шаге <b>{STEP_LABEL[check.firstDivergent]}</b>.
              Дальше цепочка «сломана» — начни исправление отсюда.
            </div>
          ) : (
            <div style={{ color: 'var(--good-text)' }}>{check.grade} Все шаги в допуске — прогноз точен!</div>
          )}
          {truth && (
            <div className="muted" style={{ marginTop: 4 }}>
              фокусная станция для ρ/Wq: {truth.station}
            </div>
          )}
        </div>
      )}

      <details style={{ marginTop: 10 }}>
        <summary className="muted" style={{ cursor: 'pointer' }}>📐 Справочник формул</summary>
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6, lineHeight: 1.6 }}>
          <div>ρ = λ / (c·μ) — загрузка узла</div>
          <div>Wq ≈ ((Ca²+Cs²)/2)·(ρ/(1−ρ))·τ — Kingman (M/M/1 точно)</div>
          <div>CT = Σ visit·(Wq + τ) — среднее время в системе</div>
          <div>L = λ·CT — Литтл</div>
          <div>p95 — 95-й перцентиль lead time (только из DES)</div>
        </div>
      </details>
    </div>
  );
}
