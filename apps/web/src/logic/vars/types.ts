/**
 * VARIABLE SYSTEM: the contract.
 *
 * Model = variables and the relations between them. Layers, charts, red zones,
 * the reference catalog and the decision card are VIEWS on top of variables.
 *
 * Pure logic without React, store or DOM. Modules:
 *   units.ts   — dimensions and units, unit checking of formulas;
 *   expr.ts    — safe formula parser and evaluator (no eval);
 *   builtins.ts— built-in functions (math + the @ops/analytic whitelist);
 *   graph.ts   — dependency graph, cycles, recomputation order, iteration;
 *   montecarlo.ts — three points → sample → P50/P90 (deterministic RNG);
 *   dupes.ts   — variable duplicates and the strict list;
 *   reference-catalog.ts — reference catalog: one variable per duplicate group, the rest are aliases.
 */

/* ── units ─────────────────────────────────────────────────────────────── */

/**
 * Base dimensions. The seven "dimensions" of the spec are expressed through them:
 *   time = T, money = M, pieces = N, people = P, share = dimensionless,
 *   frequency = N·T⁻¹ (or T⁻¹), rate = M·T⁻¹.
 * Currency is NOT a unit: the exchange rate is a variable (with a date and a source).
 */
/** W is mass (kg): weight is not "pieces with a precision" */
export type BaseDim = 'T' | 'M' | 'N' | 'P' | 'W';

/** Exponents over the base dimensions; a missing key = 0. */
export type Dims = Partial<Record<BaseDim, number>>;

/** Parsed unit: dimension + multiplier to the canonical unit (hour, money, piece, person). */
export interface Unit {
  /** as written by the user, e.g. «шт/ч», «деньги/мес», «доля» */
  text: string;
  dims: Dims;
  /** value in this unit × scale = value in the canonical unit */
  scale: number;
}

/* ── variable definition ───────────────────────────────────────────────── */

/** Where the value lives: every node, edge and person has its own; the system has one; a period has one per date. */
export type VarScope = 'node' | 'edge' | 'person' | 'system' | 'period';

/** Where a number comes from. EVERY input carries a source tag. */
export type SourceKind = 'observation' | 'interview' | 'document' | 'system' | 'analytics' | 'log';

/** draft (one source) → confirmed (two sources or a log) → decided */
export type Confidence = 'draft' | 'confirmed' | 'decided';

/** Stock (queue, inventory, debt, headcount): a loop through it is allowed and is computed in time steps. */
export type VarRole = 'plain' | 'stock';

export interface VarDef {
  /** stable id, Latin letters/digits/underscore: formulas refer to it */
  id: string;
  name: string;
  /** meaning: written by the owner, NOT interpreted by the system */
  meaning: string;
  /** unit as text; parsed by units.ts */
  unit: string;
  scope: VarScope;
  kind: 'input' | 'formula';
  /** only for formula */
  expr?: string;
  role?: VarRole;
  /**
   * Stock only (role 'stock'): "inflow − outflow", a formula in the unit
   * "stock / time". Time steps (`simulateDynamics`): value(t+dt) = value(t) + flow·dt.
   * The stock's input is its initial value.
   */
  flow?: string;
  /** layers the variable belongs to (for the "in which layers" view) */
  layers?: string[];
  /** aliases: ids of reference catalog entries that mean the same quantity */
  aliases?: string[];
  /**
   * Declared precision in the variable's DECLARED UNIT (0.01 = hundredths, 0.1 kg, 50 = nearest fifty).
   * Input is rounded to it; before floor/ceil/round the argument is rounded to the inferred precision.
   * If not set, the unit's default applies (money: 0.01); otherwise there is no precision.
   */
  precision?: number;
  /**
   * Binding to a layer field ("finance.delayCostRate" etc.) by variable id,
   * so renaming the variable does not break the layer.
   */
  bind?: string;
}

/* ── values ────────────────────────────────────────────────────────────── */

export interface SourceTag {
  kind: SourceKind;
  /** who/what/where, free text */
  note?: string;
  date?: string;
  /** role of whoever said or measured it ("dispatcher", "warehouse"), not a name */
  role?: string;
}

/** Three points: best, typical, worst. The order of best/worst by magnitude is not guaranteed. */
export interface Range3 {
  best: number;
  typical: number;
  worst: number;
}

/** Dated snapshot (series). */
export interface Snapshot {
  date: string; // ISO yyyy-mm-dd
  value: number;
}

export type VarValue =
  | { kind: 'number'; value: number }
  | { kind: 'range'; range: Range3 }
  | { kind: 'series'; points: Snapshot[] };

/** Input: value + sources. Confidence is derived from the sources (confidenceOf). */
export interface InputRecord {
  value: VarValue;
  sources: SourceTag[];
  /** "decided" is set by a person; the rest is derived */
  decided?: boolean;
  /** the declared unit AT THE TIME OF INPUT: changing the declared unit does not reinterpret the number */
  unit?: string;
  /** the stored record is corrupted (failed to parse): this is an error, not "no value" */
  broken?: true;
}

/* ── relations for navigation in formulas ("performer.rate") ───────────── */

/** Address of a variable instance: which variable and at which target. */
export interface VarRef {
  varId: string;
  /** id of the node/edge/person; '@system' for the system scope; a date for period */
  target: string;
}

/**
 * Provider of model relations: from an instance, by relation name, to the targets.
 * For example ('node','S1','performer') → ['R1','R2'].
 */
export interface Relations {
  targets(scope: VarScope, target: string, relation: string): { scope: VarScope; targets: string[] } | null;
}

/* ── evaluation ────────────────────────────────────────────────────────── */

export type ErrorCode =
  | 'parse'
  | 'unknown-var'
  | 'unknown-fn'
  | 'unknown-relation'
  | 'ambiguous-relation'
  | 'unit-mismatch'
  | 'cycle-no-converge'
  | 'missing-input'
  | 'domain';

export interface VarError {
  code: ErrorCode;
  message: string;
  /** participants of the error (e.g. a loop) */
  refs?: VarRef[];
}

/** Result for an instance: a number in the DECLARED UNIT (not canonical) or an error. */
export type Computed = { ok: true; value: number } | { ok: false; error: VarError };
