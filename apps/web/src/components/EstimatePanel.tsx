import { useStore } from '../store.js';
import { ESTIMATE_PARAMS, ESTIMATE_LABEL, type EstimateParam } from '../logic/estimate.js';

function SampleBox({ title, xs }: { title: string; xs: number[] }): JSX.Element {
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>{title} (n={xs.length})</div>
      <div style={{ maxHeight: 90, overflowY: 'auto', fontFamily: 'monospace', fontSize: 'var(--t-note)', background: 'var(--surface-sunken)', padding: 4, borderRadius: 4 }}>
        {xs.map((x, i) => x.toFixed(2)).join(', ')}
      </div>
    </div>
  );
}

export function EstimatePanel(): JSX.Element {
  const sample = useStore((s) => s.estimateSample);
  const ws = useStore((s) => s.estimateWorksheet);
  const check = useStore((s) => s.estimateCheck);
  const truth = useStore((s) => s.estimateTruth);
  const setField = useStore((s) => s.setEstimateField);
  const submit = useStore((s) => s.submitEstimate);

  if (!sample) return <div className="panel muted">Нет выборки.</div>;

  return (
    <div className="panel" style={{ borderColor: 'var(--accent)' }}>
      <h3>📊 Оценка по выборке</h3>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginBottom: 6 }}>
        Истинные λ/μ/CV скрыты. Оцени по данным. Проверка: |θ̂−θ| ≤ 2·SE (мало данных → шире полоса). c={sample.c} известно.
      </div>

      <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
        <SampleBox title="межприходы" xs={sample.interarrivals} />
        <SampleBox title="времена сервиса" xs={sample.services} />
      </div>

      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 8 }}>
        <tbody>
          {ESTIMATE_PARAMS.map((p: EstimateParam) => {
            const v = check?.verdicts.find((x) => x.param === p);
            return (
              <tr key={p}>
                <td style={{ paddingRight: 4 }}>{ESTIMATE_LABEL[p]}</td>
                <td>
                  <input
                    type="number" step="any"
                    value={Number.isFinite(ws[p]) ? ws[p] : 0}
                    disabled={!!check}
                    onChange={(e) => setField(p, parseFloat(e.target.value) || 0)}
                    style={{ width: 80 }}
                  />
                </td>
                <td style={{ textAlign: 'right' }}>
                  {v ? (
                    v.graded ? (
                      <span style={{ color: v.ok ? 'var(--good-text)' : 'var(--crit-text)' }}>
                        {v.ok ? '✅' : '❌'} θ={v.truth.toFixed(3)} ±{v.band.toFixed(3)}
                      </span>
                    ) : (
                      <span className="muted">ℹ θ={v.truth.toFixed(3)} ±{v.band.toFixed(3)} (не в зачёт)</span>
                    )
                  ) : <span className="muted">—</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" disabled={!!check} onClick={() => void submit()}>Сдать оценки</button>
        {check && (
          <span className="status" style={{ color: check.allOk ? 'var(--good-text)' : 'var(--warn-text)' }}>
            {check.allOk ? 'все в полосе ✅' : 'часть вне z·SE'}
          </span>
        )}
      </div>

      {check && truth && (
        <div style={{ marginTop: 6, fontSize: 'var(--t-note)' }}>
          <div className="muted">
            «правильные» оценки из выборки: λ̂={check.hat.lambda.toFixed(3)}, μ̂={check.hat.mu.toFixed(3)},
            ĈV={check.hat.cv.toFixed(3)}, ρ̂={check.hat.rho.toFixed(3)}
          </div>
          <div style={{ marginTop: 2 }}>💡 CV сходится медленнее среднего — ему нужно больше данных (SE(ĈV) велик).</div>
        </div>
      )}
    </div>
  );
}
