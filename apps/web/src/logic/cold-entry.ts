/**
 * В3 (решение владельца 30.09): молча стёртый результат — главный класс ошибок проекта.
 *
 * Сеть Конструктора/Проектировщика заменяется чужой (схема задачи) в двух местах: «холодный вход»
 * Конструктора (ревью 18.09 — задача пережила перезагрузку, сеть — нет) и смена задачи в доке. Раньше
 * «трогали ли сеть» выводилось из пары признаков (происхождение, стек правок), и замена МОЛЧА стирала
 * прогон, челлендж с вердиктом, значения слоёв (ревью В3: H2, M1, M2). Теперь — один перечень того,
 * что ПОТЕРЯЕТСЯ при замене; холодный вход — только если терять нечего, док — подтверждение с перечнем.
 */
import type { SandboxNet } from './sandbox.js';
import { defaultSandboxNet, ensureEdgeKeys } from './sandbox.js';
import { DRAFT_SYSTEM } from './layers/system.js';
import { valuesForSystem } from './layers/values.js';
import type { LayerValues } from './layers/types.js';

/** Минимальный срез состояния стора, от которого зависит потеря. */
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
 * Ревью В3 (С3, С4, С2, Н3): что стирает КОНКРЕТНОЕ действие. Перечень — только правда: сеть, которую действие
 * кладёт в стек отката (↶), не «пропадает»; челлендж, который действие не закрывает, — тоже.
 */
export interface ReplaceScope {
  /** прежняя сеть уходит в стек отката (↶ вернёт) */
  keepsUndo: boolean;
  closesChallenge: boolean;
  /** сбрасывает сид, репликации, окно прогона и разовые цены */
  resetsRun: boolean;
  resetsPositions: boolean;
  /** снимает связь с задачей (SLO, бюджет), а ↶ её не возвращает */
  dropsTaskLink: boolean;
}
/** Худший случай (холодный вход, неизвестное действие): стирается всё. */
export const FULL_REPLACE: ReplaceScope = { keepsUndo: false, closesChallenge: true, resetsRun: true, resetsPositions: true, dropsTaskLink: true };
/** Значения по умолчанию параметров прогона — сравнение для пункта «параметры прогона». */
export const RUN_DEFAULTS: { seed: number; replications: number; warmup: number; horizon: number } = { seed: 42, replications: 5, warmup: 1_000, horizon: 8_000 };

let defaultNetJson: string | null = null;
const isDefaultNet = (net: SandboxNet): boolean => {
  defaultNetJson ??= JSON.stringify(ensureEdgeKeys(defaultSandboxNet()));
  return JSON.stringify(net) === defaultNetJson;
};

/** Что пропадёт, если заменить текущую сеть чужой. Пусто — терять нечего. */
export function lossOnReplace(s: LossState, scope: ReplaceScope = FULL_REPLACE): string[] {
  const out: string[] = [];
  // ревью-3 (В1): непустой ↶ — тоже теряется (и при сети из задачи); ревью-4: называем честно —
  // правки сети или только история ↶ (прежние сети без правок текущей)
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
 * Холодный вход Конструктора: схему задачи открываем сами, только если задача выбрана, сеть не открыта
 * из задачи/челленджа и терять нечего. Своя сохранённая система (не черновик) — не трогаем никогда.
 */
export function coldLoadAllowed(hasTask: boolean, s: LossState): boolean {
  return hasTask && s.origin === null && s.systemId === DRAFT_SYSTEM && lossOnReplace(s).length === 0;
}

/**
 * Текст подтверждения замены сети (`what` — чем заменяем); null — терять нечего, не спрашиваем.
 * Ревью: каталог переменных общий и на диске — замена сети его не теряет, в перечне его нет.
 */
export function replaceConfirmText(s: LossState, what: string, scope: ReplaceScope = FULL_REPLACE): string | null {
  const loss = lossOnReplace(s, scope);
  if (loss.length === 0) return null;
  const back = scope.keepsUndo ? '\nПрежнюю сеть вернёт ↶ (результаты — нет).' : '';
  return `Текущая сеть будет заменена: ${what}.\n\nПропадёт: ${loss.join(', ')}.${back}\n\nПродолжить?`;
}
