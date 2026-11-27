/**
 * PARAMETER uncertainty as a set of scenarios.
 *
 * The split this module exists for, separate from the runs: the answer to
 * "what to change" has two independent sources of spread that must not be mixed.
 *
 * 1. **Run noise** — DES stochasticity. Cured by replications, falls as 1/√R,
 *    computed by paired differences on common seeds (CRN).
 * 2. **Parameter uncertainty** — how much data the log had. It does NOT depend on the number
 *    of replications at all: even a thousand runs at λ̂=0.72 will not tell
 *    that the true λ could have been 0.98. Cured only by new measurements.
 *
 * If they are added into one "error", the user draws exactly the wrong
 * conclusion: adds replications, sees the "error" fall and decides it got
 * more precise — although the dominant part of the spread did not move by a dollar.
 *
 * WHAT THIS IS NOT: a confidence region. Scenarios are one-parameter (one
 * parameter moves, the rest stay at the point), and `worst-corner` is a corner whose joint
 * confidence is BELOW 95%. The word "probability" is not used here.
 */
import type { Estimate } from '@ops/analytic';
import { sourceRoute, type SandboxNet, type SandboxProvenance, type StationProvenance } from './sandbox.js';
import { sameJournalNumber } from './origin.js';

/**
 * A number in a shift label — at most `d` decimals and no trailing zeros ("λ 2.4 → 3.4", not "→ 3.4000");
 * the same rounding as `toFixed(d)` — only the notation changes.
 */
export function shiftNum(x: number, d: number): string {
  return Number.isFinite(x) ? String(Number(x.toFixed(d))) : String(x);
}

export type ScenarioId =
  | 'base'
  | 'lambda-lo' | 'lambda-hi'
  | 'tau-lo' | 'tau-hi'
  | 'cv-lo' | 'cv-hi'
  | 'worst-corner';

export interface Scenario {
  id: ScenarioId;
  label: string;
  /** network with the scenario's parameters substituted (the structure does NOT change) */
  net: SandboxNet;
  /** what exactly was shifted — for the report, so the verdict can be challenged */
  shifts: string[];
}

export interface ScenarioSet {
  /** always non-empty: the first element is `base` (point estimates) */
  scenarios: Scenario[];
  /** whether it is known at all where the numbers come from */
  hasProvenance: boolean;
  /**
   * Why there are fewer scenarios than there could be. An empty list with `hasProvenance=false`
   * is not allowed: "I do not know" must be said out loud.
   */
  notes: string[];
}

/**
 * Tolerance for the "number in the network ↔ number in the measurement" check.
 *
 * `netFromEstimates` puts `sig4(value)` (4 significant digits) into the network and the raw
 * estimate into provenance, so exact equality never happens. 1e-3 covers
 * the rounding with a margin (relative error of sig4 ≤ 5e-4) and still catches any
 * meaningful manual edit.
 */
// the "same number" rule is a single one, in origin.ts
const sameNumber = sameJournalNumber;

/** An interval is usable if it is finite and non-degenerate. */
function usableCi<T extends Estimate>(e: T | undefined): e is T {
  return (
    e !== undefined &&
    Number.isFinite(e.value) &&
    Number.isFinite(e.ci.lo) &&
    Number.isFinite(e.ci.hi) &&
    e.ci.hi > e.ci.lo
  );
}

interface StationShift {
  id: string;
  lo: number;
  hi: number;
}

function withStations(net: SandboxNet, patch: (id: string) => Partial<{ serviceMean: number; serviceCv: number }>): SandboxNet {
  return {
    ...net,
    stations: net.stations.map((s) => ({ ...s, ...patch(s.id), out: s.out.map((e) => ({ ...e })) })),
  };
}

/**
 * Scenarios from provenance. Pure function: makes no runs, only assembles
 * network variants.
 *
 * THE KEY HONESTY CHECK HERE is the manual-edit check. Provenance lives in the network and
 * survives copies, so the user could have edited a node's τ by hand while the interval
 * stayed from the measurement — and the artefact would move the parameter around a number that is no longer
 * in the network. We compare the value in the network with the measured value at the moment
 * of use; if they differ, the interval no longer applies to this parameter,
 * and a separate note says so.
 */
export function buildScenarios(net: SandboxNet): ScenarioSet {
  const base: Scenario = { id: 'base', label: 'база (точечные оценки)', net, shifts: [] };
  const prov: SandboxProvenance | undefined = net.provenance;
  if (!prov) {
    return {
      scenarios: [base],
      hasProvenance: false,
      notes: [
        'Неопределённость параметров НЕИЗВЕСТНА: сеть собрана вручную, интервалов замера у неё нет. ' +
        'Показан только шум прогона — это НЕ значит, что параметры точны, это значит, что про их точность ничего не известно.',
      ],
    };
  }

  const notes: string[] = [];
  const byId = new Map<string, StationProvenance>();
  for (const p of prov.stations) byId.set(p.id, p);

  /* ── arrival λ ── */
  const headId = sourceRoute(net);
  const headProv = byId.get(headId);
  let lambdaCi: { lo: number; hi: number } | null = null;
  const lamEst = headProv?.lambda;
  const lamN = lamEst?.n ?? 0;
  if (lamEst === undefined) {
    notes.push(`Интервал λ недоступен: у входного узла «${headId}» нет замера интенсивности.`);
  } else if (!usableCi(lamEst)) {
    notes.push(`Интервал λ вырожден или бесконечен (n=${lamN}) — сценарии по λ не строятся.`);
  } else if (!sameNumber(net.source.lambda, lamEst.value)) {
    notes.push(
      `λ правлена вручную (в сети ${net.source.lambda}, в замере ${lamEst.value.toFixed(4)}) — ` +
      'интервал замера к этому числу больше не относится, сценарии по λ не строятся.',
    );
  } else if (lamEst.ci.lo <= 0) {
    /**
     * Do not substitute the baseline itself here — that gave a scenario "λ 2.4 → 2.4":
     * the report wrote "skipped" and printed a shift line at once, and the duplicate
     * cost (1+F) DES runs. The side is really
     * skipped, and only the upper one remains.
     */
    notes.push('Нижняя граница λ не положительна — сценарий «спрос слабее» НЕ строится (нулевой поток не моделируется), считается только верхняя граница.');
    lambdaCi = { lo: Number.NaN, hi: lamEst.ci.hi };
  } else {
    lambdaCi = { lo: lamEst.ci.lo, hi: lamEst.ci.hi };
  }

  /* ── station τ ── */
  const tauShifts: StationShift[] = [];
  let tauEdited = 0;
  for (const st of net.stations) {
    const p = byId.get(st.id);
    if (!p || !usableCi(p.serviceMean)) continue;
    if (!sameNumber(st.serviceMean, p.serviceMean.value)) {
      tauEdited++;
      continue;
    }
    if (p.serviceMean.ci.lo > 0) tauShifts.push({ id: st.id, lo: p.serviceMean.ci.lo, hi: p.serviceMean.ci.hi });
  }
  if (tauEdited > 0) {
    notes.push(`τ правлено вручную у ${tauEdited} узл(ов) — их интервалы в сценарии не входят.`);
  }

  /* ── cv (service and arrival) ── */
  const cvShifts: StationShift[] = [];
  let cvEdited = 0;
  for (const st of net.stations) {
    const p = byId.get(st.id);
    if (!p || !usableCi(p.serviceCv)) continue;
    if (!sameNumber(st.serviceCv, p.serviceCv.value)) {
      cvEdited++;
      continue;
    }
    cvShifts.push({ id: st.id, lo: Math.max(0, p.serviceCv.ci.lo), hi: p.serviceCv.ci.hi });
  }
  if (cvEdited > 0) {
    notes.push(`cv обслуживания правлен вручную у ${cvEdited} узл(ов) — их интервалы в сценарии не входят.`);
  }
  let srcCv: { lo: number; hi: number } | null = null;
  if (headProv && usableCi(headProv.arrivalCv) && sameNumber(net.source.cv, headProv.arrivalCv.value)) {
    srcCv = { lo: Math.max(0, headProv.arrivalCv.ci.lo), hi: headProv.arrivalCv.ci.hi };
  }

  const scenarios: Scenario[] = [base];

  const lambdaNet = (side: 'lo' | 'hi'): SandboxNet => ({
    ...net,
    source: { ...net.source, lambda: lambdaCi![side] },
  });
  if (lambdaCi && Number.isFinite(lambdaCi.lo)) {
    scenarios.push({
      id: 'lambda-lo',
      label: 'спрос слабее замера (λ на нижней границе)',
      net: lambdaNet('lo'),
      shifts: [`λ ${net.source.lambda} → ${shiftNum(lambdaCi.lo, 4)}`],
    });
  }
  if (lambdaCi) {
    scenarios.push({
      id: 'lambda-hi',
      label: 'спрос сильнее замера (λ на верхней границе)',
      net: lambdaNet('hi'),
      shifts: [`λ ${net.source.lambda} → ${shiftNum(lambdaCi.hi, 4)}`],
    });
  }

  const tauNet = (side: 'lo' | 'hi'): SandboxNet => {
    const m = new Map(tauShifts.map((s) => [s.id, s]));
    return withStations(net, (id) => (m.has(id) ? { serviceMean: m.get(id)![side] } : {}));
  };
  /**
   * With several nodes "τ at the upper bound" moves τ of ALL of them
   * at once, i.e. it is a K-dimensional corner with joint confidence ≈0.95^K (0.86 for
   * K=3), not a one-parameter shift, and the label must say so. Creating a scenario per
   * node would multiply the runs by the number of nodes; it is more honest to call things by their names.
   */
  const jointNote = (k: number): string =>
    k > 1 ? ` · сдвинуты ${k} узла(ов) СРАЗУ, совместная уверенность ниже 95%` : '';

  if (tauShifts.length > 0) {
    for (const side of ['lo', 'hi'] as const) {
      scenarios.push({
        id: side === 'lo' ? 'tau-lo' : 'tau-hi',
        label: (side === 'lo' ? 'обработка быстрее замера (τ на нижней границе)' : 'обработка медленнее замера (τ на верхней границе)') + jointNote(tauShifts.length),
        net: tauNet(side),
        shifts: tauShifts.map((s) => `τ «${s.id}» → ${shiftNum(s[side], 4)}`),
      });
    }
  }

  const cvNet = (side: 'lo' | 'hi'): SandboxNet => {
    const m = new Map(cvShifts.map((s) => [s.id, s]));
    const shifted = withStations(net, (id) => (m.has(id) ? { serviceCv: m.get(id)![side] } : {}));
    return srcCv ? { ...shifted, source: { ...shifted.source, cv: srcCv[side] } } : shifted;
  };
  if (cvShifts.length > 0 || srcCv) {
    for (const side of ['lo', 'hi'] as const) {
      const shifts = cvShifts.map((s) => `cv «${s.id}» → ${shiftNum(s[side], 3)}`);
      if (srcCv) shifts.push(`cv входа → ${shiftNum(srcCv[side], 3)}`);
      scenarios.push({
        id: side === 'lo' ? 'cv-lo' : 'cv-hi',
        label: (side === 'lo' ? 'разброс меньше замера (cv на нижней границе)' : 'разброс больше замера (cv на верхней границе)') + jointNote(cvShifts.length + (srcCv ? 1 : 0)),
        net: cvNet(side),
        shifts,
      });
    }
  }

  /**
   * Pessimistic corner. The JOINT confidence here is BELOW 95%: it is a product
   * of bounds of independent intervals, not a 95% region. It answers the question
   * "what if we are unlucky in everything at once" and must be labelled exactly so.
   * Built only when at least two parameters are shifted — otherwise it is a duplicate.
   */
  const cornerDirections = [lambdaCi ? 1 : 0, tauShifts.length > 0 ? 1 : 0, cvShifts.length > 0 || srcCv ? 1 : 0].reduce(
    (a, b) => a + b,
    0,
  );
  if (cornerDirections >= 2) {
    let corner = net;
    const shifts: string[] = [];
    if (lambdaCi) {
      corner = { ...corner, source: { ...corner.source, lambda: lambdaCi.hi } };
      shifts.push(`λ → ${shiftNum(lambdaCi.hi, 4)}`);
    }
    if (tauShifts.length > 0) {
      const m = new Map(tauShifts.map((s) => [s.id, s]));
      const patched = withStations(corner, (id) => (m.has(id) ? { serviceMean: m.get(id)!.hi } : {}));
      corner = { ...patched, source: corner.source };
      shifts.push(...tauShifts.map((s) => `τ «${s.id}» → ${shiftNum(s.hi, 4)}`));
    }
    if (cvShifts.length > 0 || srcCv) {
      const m = new Map(cvShifts.map((s) => [s.id, s]));
      const patched = withStations(corner, (id) => (m.has(id) ? { serviceCv: m.get(id)!.hi } : {}));
      corner = srcCv ? { ...patched, source: { ...patched.source, cv: srcCv.hi } } : patched;
      shifts.push(...cvShifts.map((s) => `cv «${s.id}» → ${shiftNum(s.hi, 3)}`));
      if (srcCv) shifts.push(`cv входа → ${shiftNum(srcCv.hi, 3)}`);
    }
    scenarios.push({
      id: 'worst-corner',
      label: 'пессимистичный угол (совместная уверенность НИЖЕ 95%)',
      net: corner,
      shifts,
    });
  }

  if (scenarios.length === 1) {
    notes.push('Ни один параметр не даёт пригодного интервала — показан только базовый сценарий.');
  }
  return { scenarios, hasProvenance: true, notes };
}

/**
 * Label about the nature of the spread. Kept here, not in the component: the wording
 * is part of the meaning and must be identical on screen and in the export.
 */
export function spreadDisclaimer(set: ScenarioSet): string {
  if (!set.hasProvenance) {
    return 'Диапазон по сценариям не построен: интервалов замера у этой сети нет. Показан только шум прогона.';
  }
  if (set.scenarios.length < 2) {
    return (
      'Диапазон по сценариям НЕ построен: ни один параметр не дал пригодного интервала — ' +
      'посчитан только базовый случай. Показан лишь шум прогона.'
    );
  }
  return (
    `Диапазон по ${set.scenarios.length} сценариям параметров — это НЕ доверительный интервал и не вероятность. ` +
    'Сценарии двигают по одной ВЕЛИЧИНЕ (λ, τ, cv) на границу её интервала; если узлов несколько, τ и cv ' +
    'сдвигаются у всех сразу — такой сценарий, как и «пессимистичный угол», имеет совместную уверенность НИЖЕ 95% ' +
    '(это помечено в его названии). Репликациями этот разброс не лечится — только новыми данными.'
  );
}
