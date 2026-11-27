/**
 * NODE PANEL: "what this means for you".
 *
 * 🔴 THE TEXT IS BUILT FROM THE WORDING OF THE SELECTED SYMPTOMS, not from
 * the node description. A generic "you have process problems" is impossible
 * by construction: a lit node shows the `meaning` of the symptom that lit
 * it — in the person's own words, in the second person.
 *
 * Three node states — three different texts: hurts itself / pulled in by the
 * cascade / calm. They must not be mixed: "pulled in" is a forecast, not a
 * complaint, and presenting it as a complaint would be a lie.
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

  // healthy mode and unaffected nodes say the same thing: what normal looks like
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
