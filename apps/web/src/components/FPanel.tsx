import { useState, useMemo } from 'react';
import { useStore } from '../store.js';
import { m4Unlocked } from '../logic/mastery.js';
import { F_TASKS, generateFData, baselineForecast, scoreF } from '../logic/f-mode.js';
import type { ForecastScore } from '@ops/analytic';

export function FPanel(): JSX.Element {
  const [taskId, setTaskId] = useState<string>(F_TASKS[0]!.id);
  const task = F_TASKS.find((t) => t.id === taskId)!;
  const data = useMemo(() => generateFData(task), [taskId]);
  const baseline = useMemo(() => baselineForecast(task, data.history), [taskId]);
  const [point, setPoint] = useState<number[]>(() => [...baseline]);
  const [halfWidth, setHalfWidth] = useState<number>(5);
  const [score, setScore] = useState<ForecastScore | null>(null);
  const recordF = useStore((s) => s.recordF);
  const unlocked = m4Unlocked(useStore((s) => s.journalEntries));

  const reset = (id: string) => {
    const t = F_TASKS.find((x) => x.id === id)!;
    const d = generateFData(t);
    setTaskId(id); setPoint([...baselineForecast(t, d.history)]); setHalfWidth(5); setScore(null);
  };
  const setP = (i: number, v: number) => { setPoint((p) => p.map((x, j) => (j === i ? v : x))); setScore(null); };
  const submit = () => { const s = scoreF(task, point, halfWidth, data); setScore(s); void recordF(task.id, s.pass); };

  const maxP90 = Math.max(...point.map((p) => p + halfWidth));

  return (
    <div style={{ padding: 16, maxWidth: 820, margin: '0 auto', overflowY: 'auto', height: '100%' }}>
      <h2 style={{ marginTop: 0 }}>📈 F — прогноз спроса</h2>
      {!unlocked && (
        <div className="panel" style={{ borderColor: 'var(--warn-text)', background: 'var(--warn-wash)' }}>
          ⚠ Совет: сдай gate-блок <b>forecasting</b> (вкладка Gates) — там MASE/pinball/сезонный наивный, база для этого режима.
        </div>
      )}
      <div className="row" style={{ gap: 6, marginBottom: 8 }}>
        {F_TASKS.map((t) => (
          <button key={t.id} className={t.id === taskId ? 'primary' : ''} onClick={() => reset(t.id)}>{t.title}</button>
        ))}
      </div>

      <div className="panel"><div style={{ whiteSpace: 'pre-line' }}>{task.narrative}</div></div>

      <div className="panel">
        <h3>📋 История спроса (последние {Math.min(14, task.trainLen)} из {task.trainLen})</h3>
        <div style={{ fontFamily: 'monospace', fontSize: 'var(--t-note)', background: 'var(--surface-sunken)', padding: 6, borderRadius: 4 }}>
          {data.history.slice(-14).map((x) => x.toFixed(0)).join(', ')}
        </div>
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>период сезона: {task.period}; сезонный наивный бейслайн подставлен в поля ниже — улучши его.</div>
      </div>

      <div className="panel">
        <h3>🔮 Твой прогноз на {task.horizon} шагов (точка p50)</h3>
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {point.map((p, i) => (
            <div key={i} style={{ textAlign: 'center' }}>
              <div className="muted" style={{ fontSize: 'var(--t-note)' }}>t+{i + 1}</div>
              <input type="number" step="any" value={p} onChange={(e) => setP(i, parseFloat(e.target.value) || 0)} style={{ width: 56 }} />
            </div>
          ))}
        </div>
        <div className="row" style={{ marginTop: 8, gap: 6, alignItems: 'center' }}>
          <span className="muted">интервал ± (полуширина p10..p90):</span>
          <input type="number" step="any" value={halfWidth} onChange={(e) => { setHalfWidth(parseFloat(e.target.value) || 0); setScore(null); }} style={{ width: 60 }} />
          <button className="primary" onClick={submit}>Сдать прогноз</button>
        </div>
      </div>

      {score && (
        <div className="panel" style={{ borderColor: score.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: score.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
            {score.pass ? '✅ БЬЁТ наивный бейслайн (pinball)' : '❌ не бьёт наивный бейслайн'}
          </b>
          <div className="muted" style={{ fontSize: 'var(--t-note)' }}>вердикт по pinball (точка+интервал в одной метрике)</div>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', marginTop: 4 }}>
            <tbody>
              <tr><td><b>pinball прогноза</b></td><td><b>{score.pinball.toFixed(2)}</b></td></tr>
              <tr><td>pinball бейслайна (наивный ± σ)</td><td>{score.pinballBaseline.toFixed(2)} {score.pass ? '(бьём ✅)' : ''}</td></tr>
              <tr><td>MAE прогноза / бейслайна</td><td>{score.maePlayer.toFixed(2)} / {score.maeBaseline.toFixed(2)} (skill {score.skill.toFixed(2)})</td></tr>
              <tr><td>покрытие p10..p90 (номинал 0.8)</td><td>{(score.coverage * 100).toFixed(0)}%</td></tr>
            </tbody>
          </table>
          <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
            💡 дизайн под прогноз: под верх интервала p90={maxP90.toFixed(0)} мощность μ должна покрывать ~{maxP90.toFixed(0)}/период — проектируй под интервал, не под точку.
          </div>
        </div>
      )}
    </div>
  );
}
