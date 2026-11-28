/**
 * A silently erased result is the main class of bugs this module guards against.
 *
 * The Builder/Designer network is replaced by a foreign one (a task's scheme) in two places: the Builder's
 * "cold entry" (the task survived a reload, the network did not) and switching the task in the dock. Inferring
 * "was the network touched" from a pair of flags (origin, edit stack) let the replacement SILENTLY erase the
 * run, a challenge with its verdict, and layer values. Instead there is one list of what WILL BE LOST on
 * replacement; cold entry happens only if there is nothing to lose, and the dock asks for confirmation with
 * the list.
 */
import type { SandboxNet } from './sandbox.js';
import { defaultSandboxNet, ensureEdgeKeys } from './sandbox.js';
import { DRAFT_SYSTEM } from './layers/system.js';
import { valuesForSystem } from './layers/values.js';
import type { LayerValues } from './layers/types.js';

/** The minimal slice of store state that determines the loss. */
export interface LossState {
  net: SandboxNet;
  origin: { modified?: boolean } | null;
  undoStack: readonly unknown[];
  result: unknown;
  challenge: unknown;
  challengeResult: unknown;
  curve: unknown;
  decision: unknown;
  systemId: string;
  layerValues: LayerValues;
  running?: boolean;
  curveRunning?: boolean;
  decisionRunning?: boolean;
  capex?: Readonly<Record<string, unknown>>;
  positions?: Readonly<Record<string, unknown>>;
  seed?: number;
  replications?: number;
  warmup?: number;
  horizon?: number;
}

/**
 * What a SPECIFIC action erases. The list must be truthful: a network the action pushes onto the undo stack (↶)
 * is not "lost"; neither is a challenge the action does not close.
 */
export interface ReplaceScope {
  /** the previous network goes onto the undo stack (↶ brings it back) */
  keepsUndo: boolean;
  closesChallenge: boolean;
  /** resets the seed, replications, run window and one-off prices */
  resetsRun: boolean;
  resetsPositions: boolean;
  /** drops the link to the task (SLO, budget), and ↶ does not restore it */
  dropsTaskLink: boolean;
}
/** Worst case (cold entry, unknown action): everything is erased. */
export const FULL_REPLACE: ReplaceScope = { keepsUndo: false, closesChallenge: true, resetsRun: true, resetsPositions: true, dropsTaskLink: true };
/** Default run parameters — the comparison baseline for the "run parameters" item. */
export const RUN_DEFAULTS: { seed: number; replications: number; warmup: number; horizon: number } = { seed: 42, replications: 5, warmup: 1_000, horizon: 8_000 };

let defaultNetJson: string | null = null;
const isDefaultNet = (net: SandboxNet): boolean => {
  defaultNetJson ??= JSON.stringify(ensureEdgeKeys(defaultSandboxNet()));
  return JSON.stringify(net) === defaultNetJson;
};

/** What will be lost if the current network is replaced by a foreign one. Empty — nothing to lose. */
export function lossOnReplace(s: LossState, scope: ReplaceScope = FULL_REPLACE): string[] {
  const out: string[] = [];
  // a non-empty ↶ is lost too (also when the network came from a task); name it honestly —
  // network edits, or only the ↶ history (previous networks, with no edits to the current one)
  const netEdited = s.origin !== null ? s.origin.modified === true : !isDefaultNet(s.net);
  if (!scope.keepsUndo && netEdited) out.push('правки сети');
  else if (!scope.keepsUndo && s.undoStack.length > 0) out.push('история ↶ (прежние сети)');
  if (s.running === true || s.curveRunning === true || s.decisionRunning === true) out.push('идущий расчёт');
  if (s.result !== null) out.push('результат прогона');
  if (s.challenge !== null && scope.closesChallenge) out.push('открытый челлендж');
  if (s.challengeResult !== null) out.push('вердикт челленджа');
  if (s.curve !== null) out.push('кривая затрат');
  if (s.decision !== null) out.push('артефакт решения');
  if (s.systemId === DRAFT_SYSTEM && Object.keys(valuesForSystem(s.layerValues, DRAFT_SYSTEM)).length > 0) out.push('значения слоёв черновика');
  if (scope.resetsRun && Object.keys(s.capex ?? {}).length > 0) out.push('разовые цены');
  if (scope.resetsRun && (['seed', 'replications', 'warmup', 'horizon'] as const).some((k) => s[k] !== undefined && s[k] !== RUN_DEFAULTS[k])) out.push('параметры прогона (сид, репликации, окно)');
  if (scope.resetsPositions && Object.keys(s.positions ?? {}).length > 0) out.push('ручная раскладка узлов');
  if (scope.dropsTaskLink && s.origin !== null) out.push('связь с задачей (SLO, бюджет)');
  return out;
}

/**
 * Builder cold entry: we open the task's scheme ourselves only if a task is selected, the network was not opened
 * from a task/challenge and there is nothing to lose. The user's own saved system (not a draft) is never touched.
 */
export function coldLoadAllowed(hasTask: boolean, s: LossState): boolean {
  return hasTask && s.origin === null && s.systemId === DRAFT_SYSTEM && lossOnReplace(s).length === 0;
}

/**
 * Confirmation text for replacing the network (`what` — what we replace it with); null — nothing to lose, do not ask.
 * The variable catalogue is shared and lives on disk — replacing the network does not lose it, so it is not listed.
 */
export function replaceConfirmText(s: LossState, what: string, scope: ReplaceScope = FULL_REPLACE): string | null {
  const loss = lossOnReplace(s, scope);
  if (loss.length === 0) return null;
  const back = scope.keepsUndo ? '\nПрежнюю сеть вернёт ↶ (результаты — нет).' : '';
  return `Текущая сеть будет заменена: ${what}.\n\nПропадёт: ${loss.join(', ')}.${back}\n\nПродолжить?`;
}
