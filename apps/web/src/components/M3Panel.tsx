import { useState, useMemo } from 'react';
import { useStore } from '../store.js';
import { m3Unlocked } from '../logic/mastery.js';
import { M3_TASKS } from '../logic/m3-tasks.js';
import {
  generateM3Log, logHints, scoreM3Fit, scoreM3Design, trueStationIds, structuralHint,
  type M3Model, type M3Station, type M3Edge, type FitResult,
} from '../logic/m3.js';
import type { M3DesignResult } from '../logic/m3.js';

const EMPTY: M3Model = { sourceRoute: '', stations: [], edges: [] };

export function M3Panel(): JSX.Element {
  const [taskId, setTaskId] = useState<string>(M3_TASKS[0]!.id);
  const [model, setModel] = useState<M3Model>(EMPTY);
  const [fit, setFit] = useState<FitResult | null>(null);
  const [design, setDesign] = useState<M3DesignResult | null>(null);
  const [solution, setSolution] = useState<Record<string, number>>({});
  const recordM3 = useStore((s) => s.recordM3);

  const task = M3_TASKS.find((t) => t.id === taskId)!;
  const journal = useStore((s) => s.journalEntries);
  const unlocked = m3Unlocked(journal);
  const hints = useMemo(() => logHints(generateM3Log(task.trueNet, task.lambda, task.demandCv, 42, 200)), [taskId]);
  const stationIds = useMemo(() => trueStationIds(task), [taskId]);

  // ЛЮБАЯ правка модели инвалидирует прошлый fit/design (ревью C: не писать протухший fit)
  const mut = (fn: (m: M3Model) => M3Model) => { setModel(fn); setFit(null); setDesign(null); };
  const setStation = (i: number, patch: Partial<M3Station>) =>
    mut((m) => ({ ...m, stations: m.stations.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const setEdge = (i: number, patch: Partial<M3Edge>) =>
    mut((m) => ({ ...m, edges: m.edges.map((e, j) => (j === i ? { ...e, ...patch } : e)) }));

  const runFit = () => setFit(scoreM3Fit(model, task));
  const runDesign = () => {
    const d = scoreM3Design(solution, task); setDesign(d);
    void recordM3(task.id, fit?.fit ?? false, d.pass);
  };
  const reset = (id: string) => { setTaskId(id); setModel(EMPTY); setFit(null); setDesign(null); setSolution({}); };

  return (
    <div style={{ padding: 16, maxWidth: 860, margin: '0 auto', overflowY: 'auto', height: '100%' }}>
      <h2 style={{ marginTop: 0 }}>🧩 M3 — построй модель по логу</h2>
      {!unlocked && (
        <div className="panel" style={{ borderColor: 'var(--warn-text)', background: 'var(--warn-wash)' }}>
          ⚠ Совет: сдай gate-блок <b>sim-literacy</b> (вкладка Gates) — fit тут читает симуляционные метрики, полезно понимать репликации/warmup.
        </div>
      )}
      <div className="row" style={{ gap: 6, marginBottom: 8 }}>
        {M3_TASKS.map((t) => (
          <button key={t.id} className={t.id === taskId ? 'primary' : ''} onClick={() => reset(t.id)}>{t.title}</button>
        ))}
      </div>

      <div className="panel"><div style={{ whiteSpace: 'pre-line' }}>{task.narrative}</div></div>

      <div className="panel">
        <h3>📋 Лог наблюдений (истина скрыта)</h3>
        <div className="muted" style={{ fontSize: 'var(--t-note)' }}>λ̂ = {hints.lambdaHat.toFixed(3)}</div>
        <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 4 }}>
          <thead><tr className="muted"><td>станция</td><td>сервис ср̂</td><td>ĈV</td><td>маршруты (доля)</td></tr></thead>
          <tbody>
            {hints.stations.map((s) => (
              <tr key={s.id}>
                <td>{s.id}</td><td>{s.meanHat.toFixed(2)}</td><td>{s.cvHat.toFixed(2)}</td>
                <td>{s.routing.map((r) => `${r.to}:${(r.frac * 100).toFixed(0)}%`).join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h3>🛠 Твоя модель</h3>
        <div className="row" style={{ gap: 6 }}>
          <span className="muted">старт из SRC в узел:</span>
          <input value={model.sourceRoute} onChange={(e) => mut((m) => ({ ...m, sourceRoute: e.target.value }))} style={{ width: 90 }} placeholder="id" />
        </div>
        <div style={{ marginTop: 6 }}>
          <b style={{ fontSize: 13 }}>Станции (id, сервис ср., CV, серверы-наблюдаемо)</b>
          {model.stations.map((s, i) => (
            <div key={i} className="row" style={{ gap: 4, marginTop: 2 }}>
              <input value={s.id} onChange={(e) => setStation(i, { id: e.target.value })} placeholder="id" style={{ width: 70 }} />
              <input type="number" step="any" value={s.serviceMean} onChange={(e) => setStation(i, { serviceMean: parseFloat(e.target.value) || 0 })} style={{ width: 60 }} />
              <input type="number" step="any" value={s.serviceCv} onChange={(e) => setStation(i, { serviceCv: parseFloat(e.target.value) || 0 })} style={{ width: 50 }} />
              <input type="number" value={s.servers} onChange={(e) => setStation(i, { servers: parseInt(e.target.value) || 1 })} style={{ width: 50 }} />
              <button onClick={() => mut((m) => ({ ...m, stations: m.stations.filter((_, j) => j !== i) }))}>✕</button>
            </div>
          ))}
          <button style={{ marginTop: 4 }} onClick={() => mut((m) => ({ ...m, stations: [...m.stations, { id: '', serviceMean: 1, serviceCv: 1, servers: 1 }] }))}>+ станция</button>
        </div>
        <div style={{ marginTop: 8 }}>
          <b style={{ fontSize: 13 }}>Рёбра (from → to, prob; Σ по from = 1; сток = SINK)</b>
          {model.edges.map((e, i) => (
            <div key={i} className="row" style={{ gap: 4, marginTop: 2 }}>
              <input value={e.from} onChange={(ev) => setEdge(i, { from: ev.target.value })} placeholder="from" style={{ width: 70 }} />
              <span>→</span>
              <input value={e.to} onChange={(ev) => setEdge(i, { to: ev.target.value })} placeholder="to / SINK" style={{ width: 80 }} />
              <input type="number" step="any" value={e.prob} onChange={(ev) => setEdge(i, { prob: parseFloat(ev.target.value) || 0 })} style={{ width: 60 }} />
              <button onClick={() => mut((m) => ({ ...m, edges: m.edges.filter((_, j) => j !== i) }))}>✕</button>
            </div>
          ))}
          <button style={{ marginTop: 4 }} onClick={() => mut((m) => ({ ...m, edges: [...m.edges, { from: '', to: '', prob: 1 }] }))}>+ ребро</button>
        </div>
        <div className="row" style={{ marginTop: 10 }}><button className="primary" onClick={runFit}>Проверить fit</button></div>
      </div>

      {fit && (
        <div className="panel" style={{ borderColor: fit.fit ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: fit.fit ? 'var(--good-text)' : 'var(--crit-text)' }}>{fit.fit ? 'FIT ✅ модель воспроизводит наблюдения' : 'FIT ❌ расхождение с наблюдениями'}</b>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', marginTop: 4 }}>
            <tbody>{fit.verdicts.map((v) => (<tr key={v.metric}><td>{v.metric}</td><td>{v.ok ? '✅' : '❌'}</td><td className="muted">расх. {(v.relDiff * 100).toFixed(1)}%</td></tr>))}</tbody>
          </table>
          <div className="muted" style={{ fontSize: 'var(--t-note)' }}>парсимония-penalty: {fit.parsimonyPenalty}{fit.parsimonyPenalty > 0 ? ' — убери отвлекающий узел' : ''}</div>
          <div style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>🔍 разбор: {structuralHint(fit, model, task)}</div>
        </div>
      )}

      {fit?.fit && (
        <div className="panel" style={{ borderColor: 'var(--accent)' }}>
          <h3>🎯 Решение (design) — серверы на станцию</h3>
          <div className="muted" style={{ fontSize: 'var(--t-note)' }}>Отдельно от модели: сколько серверов поставить, чтобы держать SLO {task.slo}. Проверяется на ИСТИННОЙ модели (hidden).</div>
          {stationIds.map((id) => (
            <div key={id} className="row" style={{ gap: 6, marginTop: 4 }}>
              <span style={{ width: 90 }}>{id}:</span>
              <input type="number" value={solution[id] ?? 1} onChange={(e) => setSolution((s) => ({ ...s, [id]: parseInt(e.target.value) || 1 }))} style={{ width: 60 }} />
              <span className="muted">серверов</span>
            </div>
          ))}
          <div className="row" style={{ marginTop: 8 }}><button className="go" onClick={runDesign}>Проверить design</button></div>
        </div>
      )}

      {design && (
        <div className="panel" style={{ borderColor: design.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>
          <b style={{ color: design.pass ? 'var(--good-text)' : 'var(--crit-text)' }}>{design.pass ? 'DESIGN ✅ держит SLO на истинной модели' : 'DESIGN ❌ не держит SLO'}</b>
          <div className="muted" style={{ fontSize: 'var(--t-note)' }}>p95={design.p95.toFixed(1)} / SLO {design.slo} (hidden на ИСТИННОЙ модели){design.applied === 0 ? ' · ⚠ решение не применилось: используй наблюдаемые id станций' : ''}</div>
        </div>
      )}
    </div>
  );
}
