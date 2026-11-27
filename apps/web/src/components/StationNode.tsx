import { Handle, Position, type NodeProps } from '@xyflow/react';
import { useStore } from '../store.js';
import { nodeHeat, HeatMark, QueueBar, NodeMetrics } from './NodeVisuals.js';

/**
 * The levels come from tokens and all four hold ≥4.5:1 on a light surface. The
 * earlier `#eab308` gave 1.8:1 — the utilisation number on the verge of
 * overheating was physically unreadable, i.e. the worst level was also the least
 * visible. Colour is not the only channel here: the level icon (`HeatMark`)
 * stands next to it, see WCAG 1.4.1.
 */
export function rhoColor(rho: number): string {
  if (rho >= 0.9) return 'var(--crit-text)';
  if (rho >= 0.8) return 'var(--warn-text)';
  if (rho >= 0.6) return 'var(--caution-text)';
  return 'var(--good-text)';
}

export function StationNode({ data }: NodeProps): JSX.Element {
  const stationId = (data as { stationId: string }).stationId;
  const task = useStore((s) => s.task);
  const config = useStore((s) => s.config);
  const visible = useStore((s) => s.visible);
  const phase = useStore((s) => s.phase);
  const selected = useStore((s) => s.selectedNode) === stationId;
  const setServers = useStore((s) => s.setServers);
  const setBuffer = useStore((s) => s.setBuffer);
  const selectNode = useStore((s) => s.selectNode);
  const ctx = useStore((s) => s.runContext);
  const frame = useStore((s) => s.frame);

  const st = task?.stations.find((x) => x.id === stationId);
  if (!st) return <div className="stnode">?</div>;
  const m = visible?.stations.find((x) => x.id === stationId);
  const servers = config.servers[stationId] ?? st.servers.min;
  const buffer = st.buffer ? config.buffer[stationId] ?? st.buffer.min : undefined;
  const editable = phase === 'build';
  const isBottleneck = visible && !visible.pass && visible.bottleneck === stationId;

  /**
   * The node look is shared with the sandbox. In recording mode a node shows a
   * MOMENT (occupancy including blocking + the queue bar), outside a recording —
   * the run summary. Earlier a task had only a border coloured by ρ.
   */
  const heatState = nodeHeat(ctx, frame, stationId, m ? { rho: m.rho, qLen: m.Lq, blocked: m.blockedShare } : undefined);

  return (
    <div
      className={`stnode${selected ? ' sel' : ''}`}
      style={{ borderColor: heatState.heat?.color ?? 'var(--line-strong)', borderWidth: heatState.live ? 2 : 1 }}
      onClick={() => phase === 'diagnosing' && selectNode(stationId)}
    >
      <Handle type="target" position={Position.Left} />
      <div className="name">
        {st.id} {isBottleneck ? '🔴' : ''}
        <HeatMark heat={heatState.heat} />
      </div>
      {heatState.live && <QueueBar heat={heatState.heat} fill={heatState.fill} />}
      {st.servers.max > st.servers.min && (
        <div className="row m">
          <span>серверы</span>
          <span className="stepper">
            <button disabled={!editable} onClick={() => setServers(stationId, servers - 1)}>
              −
            </button>
            <b>{servers}</b>
            <button disabled={!editable} onClick={() => setServers(stationId, servers + 1)}>
              +
            </button>
          </span>
        </div>
      )}
      {st.buffer && st.buffer.max > st.buffer.min && (
        <div className="row m">
          <span>буфер</span>
          <span className="stepper">
            <button disabled={!editable} onClick={() => setBuffer(stationId, (buffer ?? 0) - 1)}>
              −
            </button>
            <b>{buffer}</b>
            <button disabled={!editable} onClick={() => setBuffer(stationId, (buffer ?? 0) + 1)}>
              +
            </button>
          </span>
        </div>
      )}
      <NodeMetrics state={heatState} extra={m ? `p95=${m.WqP95.toFixed(1)}` : undefined} />
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
