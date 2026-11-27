/**
 * BUSINESS DESCRIPTION OF A NODE: editing, normalisation, readiness for export to GPI.
 *
 * `BusinessInfo` lives in the model (`sandbox.ts`, `SandboxNet.business`) and
 * survives the save → load round trip; this module is what lets the UI fill it in.
 *
 * Why a separate pure module rather than a couple of lines in the store. Three
 * things are decided here, and each is about the screen lying, not about
 * convenience:
 *
 *  1. GHOSTS. An entry `business['S9']` for a node that is not in the network
 *     is caught neither by validation nor by import (see the comment at
 *     `removeStation` in `sandbox.ts`). The contract with GPI is a MERGE by id,
 *     so an orphaned entry would keep on the map a node the model no longer
 *     has. An edit for a non-existent id must be a REFUSAL, not a silent create.
 *  2. EMPTY STRING ≠ VALUE. `title: ''` would go into the file and overwrite
 *     the title maintained in GPI. A cleared field must DISAPPEAR from the
 *     object, otherwise the merge overwrites someone else's data with a
 *     non-empty "nothing".
 *  3. UNFILLED IS VISIBLE. GPI silently substitutes "Новая функция", `stage: 0`,
 *     `cost: 0` (`normalizeRoadmapBuild` in GPI's `app.js`) — the map renders
 *     and is empty in meaning. The tool must say so BEFORE the export, so
 *     readiness is computed here and shown on screen.
 *
 * Texts are NOT physics: editing a description changes no number and therefore
 * does not invalidate a run (the same decision as for `setLabel`).
 */
import type { BusinessInfo, SandboxNet } from './sandbox.js';

/** Description keys maintained by the BUILDER (build cost and duration are GPI's). */
export type BusinessTextField = 'title' | 'branch' | 'outcome' | 'deliverable' | 'acceptance';

export const BUSINESS_TEXT_FIELDS: readonly BusinessTextField[] = [
  'title',
  'branch',
  'outcome',
  'deliverable',
  'acceptance',
];

/** Field label and the question it answers (the screen prints both). */
export const BUSINESS_FIELD_LABEL: Readonly<Record<BusinessTextField, { label: string; ask: string }>> = {
  title: { label: 'Название', ask: 'как эта работа называется на языке бизнеса, а не «S1»' },
  branch: { label: 'Направление', ask: 'к какому домену относится — группировка, которой в физике нет' },
  outcome: { label: 'Результат', ask: 'что появляется на выходе этой работы' },
  deliverable: { label: 'Что сдаётся', ask: 'что именно уходит дальше по цепочке' },
  acceptance: { label: 'Приёмка', ask: 'по какому признаку видно, что работа принята (критерий, не пожелание)' },
};

/**
 * Nodes whose description CAN BE ENTERED — stations.
 *
 * 🔴 TRANSITS ARE DELIBERATELY EXCLUDED. Including them created a dead end: a
 * transit entered the patch as a required node, yet there was NO WAY to enter
 * its description (the inspector looks up a station by `selectedId` and shows
 * "click a node" for a transit, and transits are not drawn on the canvas at
 * all). Result: a scene with a delivery leg showed "⛔ без «Результата»: ROAD —
 * GPI отклонит загрузку целиком" and it could NOT be cleared. The screen
 * honestly named a problem the user could not fix — worse than silence.
 *
 * A transit is therefore a PASS-THROUGH node of the export: it does not go to
 * the GPI map, but the link through it is preserved (`S1 → ROAD → S2` yields
 * `S2 requires S1`). When transits get a screen of their own, they return here
 * together with it, not earlier.
 *
 * Service nodes (`SRC`, `SINK`, `DLQ`) and assembly barriers get no
 * description: they are not business work but model boundaries and waiting
 * mechanics.
 */
export function businessNodeIds(net: SandboxNet): Set<string> {
  return new Set<string>(net.stations.map((s) => s.id));
}

/**
 * Nodes whose description is MEANINGFUL even if there is nowhere to enter it yet.
 *
 * Differs from `businessNodeIds` exactly by transits. Needed for ghost
 * detection: a transit description that arrived in someone else's file is not
 * garbage but the description of a node that has no screen yet. Treating it as
 * a ghost would mean suggesting that the user delete meaningful data.
 */
export function describableNodeIds(net: SandboxNet): Set<string> {
  return new Set<string>([...net.stations.map((s) => s.id), ...(net.transits ?? []).map((t) => t.id)]);
}

/** Description patch: a string — write it; an empty string/`undefined` — clear the field. */
export type BusinessPatch = Partial<Record<BusinessTextField, string | undefined>> & {
  clientVisible?: boolean | undefined;
  /** the work is done by people — GPI's "manual hours" depend on this */
  manual?: boolean | undefined;
};

/**
 * Edits a node's description. Pure: returns a NEW network, leaves the original untouched.
 *
 * Throws if the node does not exist. A silent `return net` would be worse than
 * a refusal: the user sees a field, types into it, nothing happens — and they
 * do not know the tool did not hear them.
 */
export function setBusinessInfo(net: SandboxNet, id: string, patch: BusinessPatch): SandboxNet {
  if (!businessNodeIds(net).has(id)) {
    throw new Error(`описание для «${id}»: такого узла в сети нет (описание задаётся станциям)`);
  }
  const prev = net.business?.[id] ?? {};
  /*
   * 🔴 `Object.create(null)`, not `{}`: on an object literal, assigning the
   * `__proto__` key CHANGES THE PROTOTYPE instead of writing a field — the
   * description silently vanished while the action reported success.
   */
  const next: BusinessInfo = Object.assign(Object.create(null) as BusinessInfo, prev);

  for (const key of BUSINESS_TEXT_FIELDS) {
    if (!(key in patch)) continue;
    const raw = patch[key];
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    /*
     * An empty value CLEARS the key rather than writing ''. Otherwise `title: ''`
     * goes into the file and the merge by id overwrites the title maintained in
     * GPI: an empty string is a "value" like any other.
     */
    if (trimmed === '') delete next[key];
    else next[key] = trimmed;
  }

  if ('clientVisible' in patch) {
    if (patch.clientVisible === undefined) delete next.clientVisible;
    else next.clientVisible = patch.clientVisible;
  }

  // same contract as `clientVisible`: an unticked checkbox CLEARS the key rather
  // than writing false. "Not stated" and "stated: not manual" are different
  // states: both leave the metric empty, but the second does so deliberately, and
  // the file — not the reader's guess — must tell them apart
  if ('manual' in patch) {
    if (patch.manual === undefined) delete next.manual;
    else next.manual = patch.manual;
  }

  // same reason as above: `business['__proto__']` on a literal goes to the prototype
  const business: Record<string, BusinessInfo> = Object.assign(
    Object.create(null) as Record<string, BusinessInfo>,
    net.business ?? {},
  );
  // A description that became empty is removed entirely: an empty object in the file is
  // indistinguishable from "a description exists", and a network without descriptions must
  // stay a network without the field.
  if (Object.keys(next).length === 0) delete business[id];
  else business[id] = next;

  const out: SandboxNet = { ...net };
  if (Object.keys(business).length === 0) delete out.business;
  else out.business = business;
  return out;
}

/** Readiness of ONE node: what is missing for the GPI map not to be empty in meaning. */
export interface NodeReadiness {
  id: string;
  filled: BusinessTextField[];
  missing: BusinessTextField[];
  /**
   * Customer visibility is not set.
   *
   * ⚠ MEASURED, NOT GUESSED: GPI's `normalizeRoadmapBuild` (`app.js`) writes
   * `clientVisible: build.clientVisible !== false`, i.e. an UNSET field becomes
   * `true` — "the customer sees this". Another system's default has to be READ,
   * not inferred from common sense (the intuitive guess "it becomes false" is
   * wrong).
   */
  clientVisibleUnset: boolean;
}

export function nodeReadiness(net: SandboxNet, id: string): NodeReadiness {
  const info = net.business?.[id];
  const filled: BusinessTextField[] = [];
  const missing: BusinessTextField[] = [];
  for (const key of BUSINESS_TEXT_FIELDS) {
    const v = info?.[key];
    if (typeof v === 'string' && v.trim() !== '') filled.push(key);
    else missing.push(key);
  }
  return { id, filled, missing, clientVisibleUnset: info?.clientVisible === undefined };
}

/** Readiness of the WHOLE network for export to GPI. */
export interface NetReadiness {
  nodes: NodeReadiness[];
  /** nodes with NOTHING filled in — they become "Новая функция" on the GPI map */
  emptyNodes: string[];
  /** how many fields are filled out of how many possible */
  filledFields: number;
  totalFields: number;
  /**
   * Description entries with NO NODE AT ALL behind them in the network (neither a
   * station nor a transit). These arrive only via someone else's file; the tool's
   * own edits cannot create them.
   */
  ghosts: string[];
}

export function netReadiness(net: SandboxNet): NetReadiness {
  const ids = [...businessNodeIds(net)];
  const nodes = ids.map((id) => nodeReadiness(net, id));
  // a ghost is only something NO node in the network corresponds to: a transit
  // description is backed by a node, it just has nowhere to be shown yet
  const known = describableNodeIds(net);
  return {
    nodes,
    emptyNodes: nodes.filter((n) => n.filled.length === 0).map((n) => n.id),
    filledFields: nodes.reduce((a, n) => a + n.filled.length, 0),
    totalFields: nodes.length * BUSINESS_TEXT_FIELDS.length,
    ghosts: Object.keys(net.business ?? {}).filter((id) => !known.has(id)),
  };
}

/**
 * Warning line before the export — or `null` if there is nothing to say.
 *
 * Not "all good/bad" but a COUNT and NAMES: how many nodes will be exported
 * unnamed, and which. A generic "fill in the descriptions" does not let the
 * user decide whether exporting is acceptable.
 */
export function readinessWarning(net: SandboxNet): string | null {
  const r = netReadiness(net);
  const parts: string[] = [];
  if (r.ghosts.length > 0) {
    /*
     * 🔴 THE WORDING MATTERS. A ghost does NOT "go to the map as a node the model
     * lacks": the patch is built from the network's nodes, the ghost is not in it
     * and does not affect the merge at all. The truth is more modest: it is
     * garbage in the model that will be silently LOST on export.
     */
    parts.push(`описание без узла в сети: ${r.ghosts.join(', ')} — в выгрузку не попадёт и будет потеряно`);
  }
  if (r.emptyNodes.length > 0) {
    parts.push(
      `без описания ${r.emptyNodes.length} из ${r.nodes.length}: ${r.emptyNodes.join(', ')} — GPI подставит «Новая функция», stage 0, cost 0`,
    );
  }
  return parts.length === 0 ? null : parts.join('; ');
}
