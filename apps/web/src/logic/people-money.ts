/**
 * PEOPLE IDLE TIME AND OVERTIME IN MONEY. Payroll (`payroll.ts`) says how much was paid; this module says
 * how much of the paid time went idle and how much work was done beyond the shift plan.
 *
 * For steps with their OWN people (not the pool), per replication:
 *   plan   = paid time of the step over the window (`payroll`: shifts or servers × window) — exactly the engine's ρ denominator;
 *   actual = ρ × plan (the ρ numerator — server time actually worked);
 *   idle     = max(0, plan − actual)  → money: idle × rate;
 *   overtime = max(0, actual − plan)  → money: overtime × rate × overtime multiplier (input, default 1).
 *
 * Overtime is a LOWER BOUND: the engine does not break ρ down by shift, so morning idle time and evening overtime
 * of the same window cancel out. This is stated in `notes`, not hidden.
 * Not broken down (also in `notes`): steps of the shared pool (ρ = NaN — the station has no denominator), pool people,
 * people added by the "+people on a step" loop.
 * Numbers come only from the model and the run (no LLM arithmetic).
 */
import type { RunResult } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import { payroll } from './payroll.js';

export interface PeopleMoneyLine {
  id: string;
  label: string;
  /** paid time over the window (plan) */
  paid: number;
  /** time worked, mean across replications */
  busy: number;
  idle: number;
  overtime: number;
  rate: number;
  rateKnown: boolean;
  idleCost: number;
  overtimeCost: number;
}

export interface PeopleMoney {
  lines: PeopleMoneyLine[];
  idleCost: number;
  overtimeCost: number;
  notes: string[];
}

const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

export function peopleMoney(net: SandboxNet, reps: readonly RunResult[], fallbackRate: number, warmup = 0, overtimeFactor = 1): PeopleMoney | undefined {
  if (reps.length === 0) return undefined;
  if (!(overtimeFactor >= 0) || !Number.isFinite(overtimeFactor)) throw new Error(`peopleMoney: коэффициент переработки должен быть ≥ 0, получено ${overtimeFactor}`);
  const window = reps[0]!.windowLen;
  const pay = payroll(net, window, fallbackRate, warmup);
  const notes: string[] = [];
  const lines: PeopleMoneyLine[] = [];
  const skipped: string[] = [];
  for (const pl of pay.lines) {
    if (pl.kind !== 'station') continue;
    const rhos = reps.map((r) => r.stations.find((s) => s.id === pl.id)?.rho);
    if (rhos.some((x) => x === undefined || !Number.isFinite(x))) { skipped.push(pl.label); continue; }
    const busyR = rhos.map((x) => x! * pl.paid);
    const idleR = busyR.map((b) => Math.max(0, pl.paid - b));
    const overR = busyR.map((b) => Math.max(0, b - pl.paid));
    const idle = mean(idleR);
    const overtime = mean(overR);
    lines.push({
      id: pl.id, label: pl.label, paid: pl.paid, busy: mean(busyR), idle, overtime,
      rate: pl.rate, rateKnown: pl.rateKnown,
      idleCost: idle * pl.rate,
      overtimeCost: overtime * pl.rate * overtimeFactor,
    });
  }
  if (lines.some((l) => l.overtime > 0)) notes.push('переработка — нижняя граница: движок не разлагает загрузку по сменам, простой и переработка одного окна взаимно гасятся');
  if (skipped.length > 0) notes.push(`не разложено (нет загрузки шага — общий пул или нет данных): ${skipped.join(', ')}`);
  if (pay.lines.some((l) => l.kind === 'person')) notes.push('люди пула в простой/переработку не разложены — их загрузка делится между шагами');
  if ((net.rules ?? []).some((r) => r.react !== undefined)) notes.push('люди, добавленные контуром «+люди на шаг», не входят в план смен — простой и переработка шагов с контуром приблизительны');
  if (lines.some((l) => !l.rateKnown)) notes.push('у части шагов ставка не задана — деньги простоя по учебной цене прибора');
  return {
    lines,
    idleCost: lines.reduce((a, l) => a + l.idleCost, 0),
    overtimeCost: lines.reduce((a, l) => a + l.overtimeCost, 0),
    notes,
  };
}
