/**
 * The "over time" section: what the means hide.
 *
 * The summary table gives one utilisation number per node. The screen below
 * answers three questions it does not:
 *   • how long the node stayed above the overload threshold;
 *   • what the queue peak was and how long it lasted;
 *   • whether the mean can be trusted at all (autocorrelation → effective n).
 *
 * Plus slices: the queue by request class and work by performer — if the run
 * requested them. If not, an honest "slice not requested" line stands here,
 * not an empty table that reads as "no classes".
 */
import type { RunContext } from '../logic/run-context.js';
import { analyzeSeries, misleadingFirst, resolutionNote, OVERLOAD_THRESHOLD, type NodeTransient } from '../logic/series-analysis.js';
import { Why } from './Why.js';
import { expandHidden } from '../logic/meeting.js';

const n2 = (x: number, d = 2): string => (Number.isFinite(x) ? x.toFixed(d) : '—');
const pc = (x: number): string => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '—');

/** Colour of the overload share: the same threshold scale as the heat map. */
function shareColor(share: number): string {
  if (share >= 0.5) return 'var(--crit-text)';
  if (share >= 0.15) return 'var(--warn-text)';
  return 'var(--ink-2)';
}

function NodeBlock({ row }: { row: NodeTransient }): JSX.Element {
  const o = row.overload;
  const acf = row.queueAcf;
  return (
    <div style={{ marginTop: 8, paddingTop: 6, borderTop: '1px solid var(--line)' }}>
      <div style={{ fontSize: 'var(--t-note)' }}>
        <b>{row.node}</b>
        {row.meanMisleads && (
          <span style={{ marginLeft: 6, color: 'var(--warn-text)' }}>⚠ среднее обманывает</span>
        )}
      </div>
      {/*
        THE CONVENTION WAS "NAMED ON SCREEN" ONLY IN WORDS.
        `closedShare`, `hasLoad` and the `summary` text were computed and locked
        by tests, while the panel did NOT RENDER them at all. Measured (a 12/12
        shift): the screen said "occupancy 0.90, time above 0.90 — 73.9 %" while
        the station is closed for 50 % of the window and `stations.csv` gives
        ρ = 1.0054. And "0 overload episodes" under a queue of 182 read as good news.
      */}
      {row.closedShare > 0 && (
        <div className="note t-warn" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
          {!row.hasLoad
            ? '⚠ занятость НЕ ПОСЧИТАНА: станция закрыта всё окно (мощность 0). Это «нет данных», а не «нагрузки не было».'
            : `⚠ считано от СМЕННОГО времени: ${pc(row.closedShare)} окна станция закрыта.`}
          {row.hasLoad && (
            <span> ρ по плану смен — в таблице узлов и в stations.csv, он может быть больше 1.</span>
          )}
        </div>
      )}
      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
        <tbody>
          <tr>
            <td className="muted">средняя занятость</td>
            <td style={{ textAlign: 'right' }}>{n2(row.meanUtilization)}</td>
            <td className="muted">времени выше {n2(o.threshold, 2)}</td>
            <td style={{ textAlign: 'right', color: shareColor(o.share), fontWeight: 600 }}>{pc(o.share)}</td>
          </tr>
          <tr>
            <td className="muted">эпизодов перегруза</td>
            <td style={{ textAlign: 'right' }}>{o.episodes.length}</td>
            <td className="muted">самый длинный</td>
            <td style={{ textAlign: 'right' }}>{n2(o.longest?.duration ?? 0, 1)}</td>
          </tr>
          <tr>
            <td className="muted">очередь средняя</td>
            <td style={{ textAlign: 'right' }}>{n2(row.meanQueue, 1)}</td>
            {/* DEPTH is taken from the queue: for occupancy it always hits 1.00 */}
            <td className="muted">пик очереди</td>
            <td style={{ textAlign: 'right' }}>{n2(row.peakQueue, 1)} (×{n2(row.peakToMean, 1)})</td>
          </tr>
          <tr>
            <td className="muted">автокорреляция r₁</td>
            <td style={{ textAlign: 'right' }}>{n2(acf.r1)}</td>
            <td className="muted">интервал шире в</td>
            <td style={{ textAlign: 'right' }}>{n2(acf.ciWidening, 1)}×</td>
          </tr>
        </tbody>
      </table>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
        {acf.n} бакетов несут информации как {Math.round(acf.effectiveN)} независимых
        {acf.memoryLag !== null && ` · очередь «забывает» себя через ${acf.memoryLag} бакет(ов)`}
        {acf.dropped > 0 && ` · хвостовой бакет другой длины отброшен (${acf.dropped})`}
      </div>

      {row.byClass !== undefined && (
        <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 4 }}>
          <thead>
            <tr className="muted">
              <th style={{ textAlign: 'left' }}>класс</th>
              <th style={{ textAlign: 'right' }}>приор.</th>
              <th style={{ textAlign: 'right' }}>доля потока</th>
              <th style={{ textAlign: 'right' }}>доля очереди</th>
              <th style={{ textAlign: 'right' }}>очередь</th>
              <th style={{ textAlign: 'right' }}>пик</th>
            </tr>
          </thead>
          <tbody>
            {row.byClass.map((c) => (
              <tr key={c.id}>
                <td>{c.id}</td>
                <td style={{ textAlign: 'right' }}>{c.priority}</td>
                <td style={{ textAlign: 'right' }}>{pc(c.arrivalShare)}</td>
                {/* the skew "queue share ≫ flow share" is exactly the price of priority */}
                <td style={{ textAlign: 'right', fontWeight: c.queueShare > c.arrivalShare ? 600 : 400 }}>{pc(c.queueShare)}</td>
                <td style={{ textAlign: 'right' }}>{n2(c.meanQueue, 1)}</td>
                <td style={{ textAlign: 'right' }}>{n2(c.peakQueue, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {row.byResource !== undefined && (
        <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 4 }}>
          <thead>
            <tr className="muted">
              <th style={{ textAlign: 'left' }}>исполнитель</th>
              <th style={{ textAlign: 'right' }}>дел в среднем</th>
              <th style={{ textAlign: 'right' }}>доля работы узла</th>
              <th style={{ textAlign: 'right' }}>пик</th>
              <th style={{ textAlign: 'right' }}>времени «под завязку»</th>
            </tr>
          </thead>
          <tbody>
            {row.byResource.map((r) => (
              <tr key={r.id}>
                <td>{r.id}</td>
                <td style={{ textAlign: 'right' }}>{n2(r.meanBusy)}</td>
                <td style={{ textAlign: 'right' }}>{pc(r.workShare)}</td>
                <td style={{ textAlign: 'right' }}>{n2(r.peakBusy)}</td>
                <td style={{ textAlign: 'right', color: shareColor(r.busyShare) }}>{pc(r.busyShare)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/**
 * The whole section. Shows the FIRST replication — the same one as the run
 * recording: series of different replications must not be averaged, their peaks
 * fall at different moments and smooth each other out (then "share of time in
 * overload" would drop from averaging alone, not from a better system).
 */
export function TransientTool({ ctx }: { ctx: RunContext }): JSX.Element | null {
  const rep = ctx.reps[0];
  if (!rep || (rep.series?.length ?? 0) === 0) return null;
  const servers: Record<string, number> = {};
  // engine series also carry hidden approval steps — capacity is taken from the expanded network
  for (const st of expandHidden(ctx.net).stations) servers[st.id] = st.servers;
  const rows = misleadingFirst(analyzeSeries(rep, servers));
  if (rows.length === 0) return null;
  const bucket = ctx.meta.telemetryBucket ?? rows[0]!.bucket;
  const misleading = rows.filter((r) => r.meanMisleads);
  const hasCuts = rows.some((r) => r.byClass !== undefined || r.byResource !== undefined);

  return (
    <div className="panel">
      <h3>⏱ Во времени: что прячут средние</h3>
      {misleading.length > 0 ? (
        <div style={{ fontSize: 'var(--t-note)', padding: '5px 7px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          ⚠ У {misleading.length === 1 ? 'узла' : 'узлов'} <b>{misleading.map((r) => r.node).join(', ')}</b> средняя
          занятость НИЖЕ {n2(OVERLOAD_THRESHOLD, 2)}, но выше этого порога система стояла{' '}
          <b>{pc(misleading[0]!.overload.share)}</b> окна. Решение по средней здесь будет принято не о той системе.
        </div>
      ) : (
        <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
          Средняя занятость и запись согласны: узлов, где среднее ниже порога при заметном времени выше него, нет.
        </div>
      )}
      {rows.map((r) => <NodeBlock key={r.node} row={r} />)}
      {!hasCuts && (
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
          Разрезы по классам и исполнителям этот прогон не запрашивал (в сети их нет либо
          телеметрия шла без <code>byClass</code>/<code>byResource</code>) — строк по классам и людям
          здесь нет НЕ потому, что перекоса нет, а потому, что он не измерялся.
        </div>
      )}
      {/*
        THE SERIES RESOLUTION ONCE WENT UNDER THE CLICK. The rule is written in
        the core itself ("a number without resolution is meaningless",
        `series-stats.ts`), and the share "73.9 % of time above the threshold"
        depends directly on the bucket length. Only the EXPLANATION is left under
        ⓘ, the number itself is in view.
      */}
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
        разрешение записи: бакет {bucket}
        <Why label="почему это важно">{resolutionNote(bucket)}</Why>
      </div>
      {ctx.replications > 1 && (
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
          Показана РЕПЛИКА 1 из {ctx.replications}.
          <Why label="почему не среднее по репликам">
            Ряды реплик не усредняются: пики приходятся на разные моменты и при усреднении исчезли бы,
            а вместе с ними и доля времени в перегрузе.
          </Why>
        </div>
      )}
    </div>
  );
}
