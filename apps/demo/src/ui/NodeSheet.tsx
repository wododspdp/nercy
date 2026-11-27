/**
 * ПАНЕЛЬ УЗЛА: «что это значит для вас».
 *
 * 🔴 ТЕКСТ СОБИРАЕТСЯ ИЗ ФОРМУЛИРОВОК ВЫБРАННЫХ СИМПТОМОВ, а не из описания
 * узла. Генерик вида «у вас проблемы с процессами» здесь невозможен
 * конструкцией: для зажжённого узла показывается `meaning` того симптома,
 * который его зажёг — словами человека, от второго лица.
 *
 * Три состояния узла — три разных текста: сам болит / подтянут каскадом /
 * спокоен. Смешивать нельзя: «подтянуто следом» это прогноз, а не жалоба, и
 * выдавать его за жалобу — врать.
 */
import { COPY } from '../config/copy.js';
import { nodeById } from '../config/template-tree.js';
import { symptomById } from '../config/symptoms.js';
import type { Diagnosis } from '../logic/diagnose.js';

export interface NodeSheetProps {
  nodeId: string;
  diagnosis: Diagnosis;
  mode: 'sick' | 'healthy';
}

export function NodeSheet({ nodeId, diagnosis, mode }: NodeSheetProps): JSX.Element | null {
  const node = nodeById(nodeId);
  if (!node) return null;
  const hit = diagnosis.byId.get(nodeId);

  // здоровый режим и незадетые узлы говорят одно и то же: как выглядит норма
  if (mode === 'healthy' || !hit) {
    return (
      <div className="sheet">
        <h4>{node.title}</h4>
        <p className="state">{COPY.result.nodeHealthyTitle}</p>
        <p>{node.healthy}</p>
      </div>
    );
  }

  if (hit.level > 0) {
    const via = hit.via ? nodeById(hit.via) : undefined;
    return (
      <div className="sheet">
        <h4>{node.title}</h4>
        <p className="state">
          {COPY.result.nodeCascadeTitle}
          {via ? ` · ${COPY.result.cascadeReason(via.title)}` : ''}
        </p>
        <p>{node.role}</p>
        <p className="note muted">{node.healthy}</p>
      </div>
    );
  }

  return (
    <div className="sheet">
      <h4>{node.title}</h4>
      {hit.symptomIds.map((id) => {
        const s = symptomById(id);
        return s ? <p key={id}>{s.meaning}</p> : null;
      })}
    </div>
  );
}
