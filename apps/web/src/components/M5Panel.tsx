import { useState, useMemo } from 'react';
import { useStore } from '../store.js';
import { M5_TASKS } from '../logic/m5-tasks.js';
import { runTrajectory, solveM5, type M5Decision, type M5Trajectory } from '../logic/m5.js';

export function M5Panel(): JSX.Element {
  const [taskId, setTaskId] = useState<string>(M5_TASKS[0]!.id);
  const task = M5_TASKS.find((t) => t.id === taskId)!;
  const [decisions, setDecisions] = useState<M5Decision[]>(() => task.stages.map(() => ({ hire: 0, fire: 0 })));
  const [traj, setTraj] = useState<M5Trajectory | null>(null);
  const recordM5 = useStore((s) => s.recordM5);
  const solver = useMemo(() => solveM5(task), [taskId]);

  const reset = (id: string) => {
    const t = M5_TASKS.find((x) => x.id === id)!;
    setTaskId(id); setDecisions(t.stages.map(() => ({ hire: 0, fire: 0 }))); setTraj(null);
  };
  const setDec = (i: number, patch: Partial<M5Decision>) => {
    setDecisions((d) => d.map((x, j) => (j === i ? { ...x, ...patch } : x))); setTraj(null);
  };
  const run = () => {
    const t = runTrajectory(task, decisions); setTraj(t);
    void recordM5(task.id, t.feasible, t.totalCost <= solver.trajectory.totalCost * 1.15);
  };

  return (
    <div style={{ padding: 16, maxWidth: 900, margin: '0 auto', overflowY: 'auto', height: '100%' }}>
      <h2 style={{ marginTop: 0 }}>🗓 M5 — решения во времени (multi-stage)</h2>
      <div className="row" style={{ gap: 6, marginBottom: 8 }}>
        {M5_TASKS.map((t) => (
          <button key={t.id} className={t.id === taskId ? 'primary' : ''} onClick={() => reset(t.id)}>{t.title}</button>
        ))}
      </div>

      <div className="panel"><div style={{ whiteSpace: 'pre-line' }}>{task.narrative}</div>
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
          найм приходит через {task.hireLag} этап(а); μ=1/{task.serviceMean}; постоянная затрата flex={task.flex.costPerStage}/мощн.
          {task.cheap ? ` · cheap=${task.cheap.costPerStage}/мощн, потолок ${task.cheap.maxCapacity}` : ''}
        </div>
      </div>

      {task.cheap && (
        <div className="panel" style={{ borderColor: 'var(--warn-text)' }}>
          <b>Технология (необратимо, этап 1):</b>
          <div className="row" style={{ gap: 10, marginTop: 4 }}>
            <label className="row" style={{ gap: 4 }}>
              <input type="radio" name="tech" checked={decisions[0]?.tech !== 'cheap'} onChange={() => setDec(0, { tech: 'flex' })} />
              flex (дороже, потолок {task.flex.maxCapacity})
            </label>
            <label className="row" style={{ gap: 4 }}>
              <input type="radio" name="tech" checked={decisions[0]?.tech === 'cheap'} onChange={() => setDec(0, { tech: 'cheap' })} />
              cheap (дёшево, потолок {task.cheap.maxCapacity})
            </label>
          </div>
        </div>
      )}

      <div className="panel">
        <h3>Решения по этапам (найм ≤{task.maxHirePerStage}, увольнение)</h3>
        <table style={{ width: '100%', fontSize: 'var(--t-note)' }}>
          <thead><tr className="muted"><td>этап</td><td>λ</td><td>SLO</td><td>нанять</td><td>уволить</td></tr></thead>
          <tbody>
            {task.stages.map((s, i) => (
              <tr key={i}>
                <td>{i + 1}</td><td>{s.lambda}</td><td>{s.slo}</td>
                <td><input type="number" value={decisions[i]?.hire ?? 0} onChange={(e) => setDec(i, { hire: parseInt(e.target.value) || 0 })} style={{ width: 50 }} /></td>
                <td><input type="number" value={decisions[i]?.fire ?? 0} onChange={(e) => setDec(i, { fire: parseInt(e.target.value) || 0 })} style={{ width: 50 }} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 8 }}><button className="primary" onClick={run}>Прогнать траекторию</button></div>
      </div>

      {traj && (
        <div className="panel" style={{ borderColor: traj.feasible ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: traj.feasible ? 'var(--good-text)' : 'var(--crit-text)' }}>
            {traj.feasible ? 'SLO держится все этапы ✅' : `SLO провален на ${traj.sloViolations} этап(ах) ❌`}
          </b>
          <span className="muted"> · технология: {traj.tech}</span>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', marginTop: 4 }}>
            <thead><tr className="muted"><td>этап</td><td>λ</td><td>мощн.</td><td>p95/SLO</td><td>cost</td></tr></thead>
            <tbody>
              {traj.stages.map((s) => (
                <tr key={s.stage} style={{ background: s.pass ? undefined : 'var(--crit-wash)' }}>
                  <td>{s.stage + 1}</td><td>{s.lambda}</td><td>{s.capacity}</td>
                  <td>{s.p95 === Infinity ? '∞' : s.p95.toFixed(1)}/{s.slo}</td><td>{s.stageCost}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ marginTop: 6 }}>
            <b>Твой cost: {traj.totalCost}</b> · солвер (эталон): {solver.trajectory.totalCost} ({solver.trajectory.tech}, {solver.trajectory.feasible ? 'feasible' : 'infeasible'})
            <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
              {traj.feasible
                ? (traj.totalCost <= solver.trajectory.totalCost * 1.15 ? '🟢 близко к эталону по cost' : `🟡 держит SLO, но дороже эталона на ${((traj.totalCost / solver.trajectory.totalCost - 1) * 100).toFixed(0)}%`)
                : '🔴 SLO провален — смотри где мощность не успела (лаг найма / потолок cheap)'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
