/**
 * U3-П13 (Б-723) — СВЕРКА ПРАВИЛА ВЫБОРА СВОБОДНОГО С ЖУРНАЛОМ. Доли работы людей шага по журналу (блок `performers`
 * подбора) против долей, которые дают правила `any` (быстрые первыми) и `idle` (дольше всех без работы) на ЭТОЙ
 * модели (прогон движка, по журналу визитов — те же `by`, что пишет `ops visits`). Мера — полное расхождение долей
 * TVD = ½ Σ |журнал − модель|.
 *
 * Вывод:
 *  - `fits` — лучшее правило отличается от худшего больше порога различения `DISPATCH_GAP` + 1/√n (n — работ в журнале)
 *    И его расхождение ≤ `DISPATCH_TVD_OK`: это правило журнал и подтверждает;
 *  - `none` — расхождение лучшего > `DISPATCH_TVD_OK`: ни одно правило не повторяет журнал (обычно — раздача
 *    руками/по весам: подогнать вес — `ops calibrate --fit-weight`, Б-502);
 *  - `indistinct` — правила дают почти одни доли (при этой нагрузке/скоростях журнал их не различает).
 * Пороги — допущение инструмента (не из данных), названы числом в выводе. Правило в модели меняет только
 * `--performers-dispatch auto` и только при `fits`.
 */
import { visitLogRep } from './org-view.js';
import { effectiveLambda, type SandboxNet, type SandboxStation } from './sandbox.js';
import type { StepPerformers } from './performer-speeds.js';
import { personKey } from './performer-speeds.js';

export const DISPATCH_TVD_OK = 0.1;
export const DISPATCH_GAP = 0.03;
/** сколько работ шага набрать прогоном (горизонт — из λ шага) */
const SIM_VISITS = 3000;

export type DispatchRule = 'any' | 'idle';
export interface DispatchCheck {
  step: string;
  verdict: 'fits' | 'none' | 'indistinct' | 'refused';
  why: string;
  best?: DispatchRule;
  /** TVD каждого правила; доли модели по людям (id модели) */
  rules?: Array<{ rule: DispatchRule; tvd: number; shares: Record<string, number> }>;
  /** доли журнала, переведённые на id модели */
  journal?: Record<string, number>;
}

const r3 = (x: number): string => String(+x.toFixed(3));

/**
 * Сверка для шага пула `step` модели `net` (скорости уже перенесены). `nameOf` — человек журнала → id модели.
 * Модель не меняется.
 */
export function checkDispatch(net: SandboxNet, step: string, pf: StepPerformers, nameOf: (journalId: string) => string | undefined, seed = 1): DispatchCheck {
  const st = net.stations.find((s) => s.id === step);
  if (st === undefined || st.staffedBy !== 'pool') return { step, verdict: 'refused', why: 'шаг не из пула людей — правила выбора нет' };
  const people = pf.people ?? [];
  const n = pf.base?.n ?? 0;
  const journal: Record<string, number> = {};
  for (const p of people) {
    const id = nameOf(p.id);
    if (id === undefined) return { step, verdict: 'refused', why: `«${p.id}» из журнала нет в модели — доли не сравнить` };
    journal[id] = (journal[id] ?? 0) + p.share;
  }
  if ((pf.small ?? []).length > 0 || (pf.multitask ?? []).length > 0) {
    return { step, verdict: 'refused', why: 'часть людей шага в оценку не вошла (мало работ или несколько дел в руках) — доли журнала неполные, сверять не по чему' };
  }
  const lam = effectiveLambda(net)[step] ?? 0;
  if (!(lam > 0)) return { step, verdict: 'refused', why: 'на шаг в модели не приходит поток — доли не набрать' };
  const warmup = Math.min(200, 50 / lam);
  const horizon = warmup + Math.min(200_000, SIM_VISITS / lam);
  const rules: NonNullable<DispatchCheck['rules']> = [];
  for (const rule of ['any', 'idle'] as const) {
    const v: SandboxNet = { ...net, stations: net.stations.map((s): SandboxStation => (s.id === step ? { ...s, dispatch: { mode: rule } } : s)) };
    const rep = visitLogRep(v, { seed, warmup, horizon }, 0);
    const cnt: Record<string, number> = {};
    let tot = 0;
    for (const e of rep.eventLog ?? []) {
      if (e.node !== step || e.by === undefined) continue;
      cnt[e.by] = (cnt[e.by] ?? 0) + 1;
      tot++;
    }
    const shares: Record<string, number> = {};
    for (const [k, c] of Object.entries(cnt)) shares[k] = c / Math.max(1, tot);
    const ids = new Set([...Object.keys(shares), ...Object.keys(journal)]);
    let tvd = 0;
    for (const id of ids) tvd += Math.abs((journal[id] ?? 0) - (shares[id] ?? 0));
    rules.push({ rule, tvd: tvd / 2, shares });
  }
  const [a, b] = [...rules].sort((x, y) => x.tvd - y.tvd);
  const gap = DISPATCH_GAP + 1 / Math.sqrt(Math.max(1, n));
  const word = (r: DispatchRule): string => (r === 'any' ? 'быстрые первыми (any)' : 'дольше всех без работы (idle)');
  const nums = rules.map((r) => `${word(r.rule)} — расхождение долей ${r3(r.tvd)}`).join('; ');
  if (a!.tvd > DISPATCH_TVD_OK) {
    return { step, verdict: 'none', why: `ни одно правило не повторяет доли журнала (${nums}; годится ≤ ${DISPATCH_TVD_OK}) — раздача, вероятно, руками или по весам: подогнать вес — ops calibrate --fit-weight (Б-502)`, rules, journal };
  }
  if (b!.tvd - a!.tvd <= gap) {
    return { step, verdict: 'indistinct', why: `журнал правила не различает (${nums}; различимы при разнице > ${r3(gap)} = ${DISPATCH_GAP} + 1/√${n}) — правило остаётся допущением модели`, rules, journal };
  }
  return { step, verdict: 'fits', best: a!.rule, why: `доли журнала повторяет «${word(a!.rule)}» (${nums}; порог различения ${r3(gap)})`, rules, journal };
}

/** id человека модели по имени журнала (id или подпись, без регистра и пробелов) */
export const modelPersonOf = (net: SandboxNet) => (name: string): string | undefined => {
  const k = personKey(name);
  return ((net.resources ?? []).find((r) => personKey(r.id) === k) ?? (net.resources ?? []).find((r) => r.label !== undefined && personKey(r.label) === k))?.id;
};
