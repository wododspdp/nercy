/**
 * ПЕТЛИ КАК ОБЪЕКТЫ КАРТЫ (план §5, решение владельца 29.09 «петли — моделирование»).
 *
 *  • причинная связь d → k: формула k читает d (`deps`) или поток накопителя k читает d (`flowDeps`);
 *  • петля — элементарный цикл причинных связей; id — участники в порядке обхода от наименьшего
 *    ключа (стабилен при перестановке модели); у петли — участники, связи, узлы карты (цели
 *    экземпляров), «через накопитель»;
 *  • ЗНАК связи — пробным сдвигом входа d на +h при прочих входах k неизменных (частная
 *    производная). Хранится ВМЕСТЕ с условием замера: значения всех прямых входов k в момент
 *    замера. Вне этого режима знак может смениться (закон Брукса: люди → выпуск «+» при 3
 *    исполнителях и «−» при 30) — поэтому знак без условия не бывает;
 *  • ТИП петли — произведение знаков: «+» усиливающая, «−» балансирующая; связь со знаком 0
 *    (плоско в точке замера) — тип «не определён», связь названа.
 * Сдвиг считается без приведения к точности (копеечная сетка съела бы малый сдвиг).
 */
import type { InputRecord, VarError } from './types.js';
import { parseInstKey, isVarError, type Val } from './graph.js';
import { computeAll, evalFlow, evalFormulaRaw, type VarModel } from './engine.js';
import { layerKey, type LayerValues } from '../layers/types.js';

export interface CausalEdge {
  from: string;
  to: string;
  /** через формулу k или через поток накопителя k */
  via: 'formula' | 'flow';
}

export interface LoopObj {
  id: string;
  /** участники по ходу причинности: nodes[i] → nodes[i+1] → … → nodes[0] */
  nodes: string[];
  edges: CausalEdge[];
  viaStock: boolean;
  /** узлы карты (цели экземпляров, без «@system») — для подсветки петли на холсте */
  targets: string[];
}

export function causalEdges(model: VarModel): CausalEdge[] {
  const out: CausalEdge[] = [];
  for (const [k, ds] of model.deps) for (const d of ds) out.push({ from: d, to: k, via: 'formula' });
  for (const [k, ds] of model.flowDeps) for (const d of ds) out.push({ from: d, to: k, via: 'flow' });
  return out;
}

/**
 * Элементарные циклы (Джонсон, упрощённо: старт с каждого узла, только через узлы «не меньше
 * старта»). Больше `max` — усечение ГРОМКО (`truncated`), а не молча.
 */
export function findLoops(model: VarModel, max = 500): { loops: LoopObj[]; truncated: boolean } {
  const edges = causalEdges(model);
  const adj = new Map<string, CausalEdge[]>();
  for (const e of edges) adj.set(e.from, [...(adj.get(e.from) ?? []), e]);
  const nodes = [...new Set(edges.flatMap((e) => [e.from, e.to]))].sort();
  const loops: LoopObj[] = [];
  let truncated = false;
  for (const start of nodes) {
    const path: CausalEdge[] = [];
    const onPath = new Set<string>([start]);
    const dfs = (v: string): void => {
      if (truncated) return;
      for (const e of adj.get(v) ?? []) {
        if (e.to < start) continue;
        if (e.to === start) {
          const cyc = [...path, e];
          if (loops.length >= max) { truncated = true; return; }
          const ns = cyc.map((x) => x.from);
          loops.push({
            id: `петля:${ns.join('→')}`,
            nodes: ns,
            edges: cyc,
            viaStock: cyc.some((x) => x.via === 'flow') || ns.some((n) => model.stocks.has(n)),
            targets: [...new Set(ns.map((n) => parseInstKey(n).target).filter((t) => t !== '@system'))].sort(),
          });
          continue;
        }
        if (onPath.has(e.to)) continue;
        onPath.add(e.to);
        path.push(e);
        dfs(e.to);
        path.pop();
        onPath.delete(e.to);
      }
    };
    dfs(start);
    if (truncated) break;
  }
  return { loops, truncated };
}

export interface LinkSign {
  edge: CausalEdge;
  sign: 1 | -1 | 0;
  /** УСЛОВИЕ ЗАМЕРА: значения прямых входов «to» (и самого «from»), канон */
  at: Record<string, number>;
  /** сдвиг входа и отклик — для проверки человеком */
  h: number;
  response: number;
  /**
   * справа и слева разные знаки — излом (min/max), разрыв (floor, ступенька) или экстремум
   * (x² при 0): знак 0, но это не «плоско». Предел разрешения: при постоянной части ≳ 1e14·|x|
   * отклик тонет в округлении y — знак 0 без пометки.
   */
  kink?: true;
  /** с одной стороны сдвига модель не считается (край области: sqrt, ln, деление) — знак по другой */
  domainEdge?: true;
}

const verr = (code: VarError['code'], message: string): VarError => ({ code, message });

/** Знак связи пробным сдвигом при прочих входах неизменных (частная производная). */
export function probeSign(model: VarModel, vals: Map<string, Val>, edge: CausalEdge): LinkSign | VarError {
  const x = vals.get(edge.from);
  if (x === undefined || isVarError(x)) return verr('missing-input', `знак ${edge.from} → ${edge.to}: нет значения входа`);
  const base = (k: string): Val => vals.get(k) ?? verr('missing-input', `нет значения для ${k}`);
  const ev = edge.via === 'flow' ? evalFlow : evalFormulaRaw;
  const at_ = (dx: number): number | VarError | undefined => ev(model, edge.to, (k) => (k === edge.from ? x + dx : base(k)));
  const y0 = at_(0);
  if (y0 === undefined) return verr('domain', `знак ${edge.from} → ${edge.to}: у «${edge.to}» нет ${edge.via === 'flow' ? 'потока' : 'формулы'}`);
  if (isVarError(y0)) return y0;
  // ревью: сдвиг РАСТЁТ, пока отклик не выйдет из шума округления y (64 ulp): «постоянная часть +
  // малая переменная» (1000 + x) при сдвиге 1e-6 давала ложный 0. Сдвиг — в обе стороны: разные
  // знаки справа и слева — излом (min/max/if), знак 0 с пометкой
  const noise = 64 * Number.EPSILON * Math.max(Math.abs(y0), 1e-300);
  let h = 0; let d = 0; let dm = 0;
  for (const rel of [1e-6, 1e-4, 1e-2, 1e-1]) {
    h = Math.max(Math.abs(x), 1e-6) * rel;
    const yp = at_(h); const ym = at_(-h);
    if (yp === undefined || ym === undefined) break;
    // повторное ревью: край области (sqrt(x) при x = 0) — с одной стороны ошибка; знак — по другой
    const okP = !isVarError(yp) && Number.isFinite(yp);
    const okM = !isVarError(ym) && Number.isFinite(ym);
    if (!okP && !okM) return isVarError(yp) ? yp : verr('domain', `знак ${edge.from} → ${edge.to}: отклик не число`);
    d = okP ? (yp as number) - y0 : NaN;
    dm = okM ? y0 - (ym as number) : NaN;
    if (Math.abs(okP ? d : dm) > noise || (okP && okM && Math.abs(dm) > noise)) break;
  }
  const sgn = (v: number): -1 | 0 | 1 => (Math.abs(v) <= noise ? 0 : v > 0 ? 1 : -1);
  const both = Number.isFinite(d) && Number.isFinite(dm);
  const kink = both && sgn(d) !== sgn(dm);
  const sign: 1 | -1 | 0 = kink ? 0 : sgn(Number.isFinite(d) ? d : dm);
  const inputs = edge.via === 'flow' ? model.flowDeps.get(edge.to) ?? [] : model.deps.get(edge.to) ?? [];
  const at: Record<string, number> = {};
  for (const k of [...new Set([edge.from, ...inputs])].sort()) {
    const v = vals.get(k);
    if (v !== undefined && !isVarError(v)) at[k] = v;
  }
  // отклик — с той стороны, что посчиталась; край области (одна сторона — ошибка) — помечен
  return { edge, sign, at, h, response: Number.isFinite(d) ? d : dm, ...(kink ? { kink: true } : {}), ...(!both ? { domainEdge: true } : {}) };
}

export type LoopType = 'reinforcing' | 'balancing' | 'undetermined';

export interface LoopReport {
  loop: LoopObj;
  signs: LinkSign[];
  type: LoopType;
  /** при «не определён» — какие связи плоские в точке замера */
  flat: string[];
}

/** Тип петли по произведению знаков её связей — в состоянии `inputs` (условие у каждой связи). */
export function classifyLoop(model: VarModel, inputs: Map<string, InputRecord>, loop: LoopObj, vals?: Map<string, Val>): LoopReport | VarError {
  const v = vals ?? computeAll(model, inputs);
  const signs: LinkSign[] = [];
  for (const e of loop.edges) {
    const s = probeSign(model, v, e);
    if (isVarError(s)) return s;
    signs.push(s);
  }
  const flat = signs.filter((s) => s.sign === 0).map((s) => `${s.edge.from} → ${s.edge.to}`);
  const prod = signs.reduce((p, s) => p * s.sign, 1);
  return { loop, signs, type: flat.length > 0 ? 'undetermined' : prod > 0 ? 'reinforcing' : 'balancing', flat };
}

/* ───────────── хранение замеров (знак — только вместе с условием) ───────────── */

export interface LoopRecord {
  id: string;
  type: LoopType;
  signs: Array<{ from: string; to: string; via: 'formula' | 'flow'; sign: 1 | -1 | 0; at: Record<string, number> }>;
  /** когда замерено (ISO) — кто и при каком снимке, скажет история версий */
  measuredAt: string;
}

export function loopRecord(r: LoopReport, measuredAt: string): LoopRecord {
  return {
    id: r.loop.id,
    type: r.type,
    signs: r.signs.map((s) => ({ from: s.edge.from, to: s.edge.to, via: s.edge.via, sign: s.sign, at: { ...s.at } })),
    measuredAt,
  };
}

export function putLoopRecord(values: LayerValues, systemId: string, rec: LoopRecord): LayerValues {
  if (rec.signs.some((s) => Object.keys(s.at).length === 0)) throw new Error(`петля «${rec.id}»: знак без условия замера не хранится`);
  const k = layerKey(systemId, 'loops', '@system');
  return { ...values, [k]: { ...(values[k] ?? {}), [`loop:${rec.id}`]: JSON.stringify(rec) } };
}

/** Строгое чтение (совместимость): первая отказанная запись — громко. Продукт — `loopRecordsFromValuesReport`. */
export function loopRecordsFromValues(values: LayerValues, systemId: string): LoopRecord[] {
  const r = loopRecordsFromValuesReport(values, systemId);
  if (r.rejected.length > 0) throw new Error(r.rejected[0]!.reason);
  return r.items;
}

/** «Всё или ничего» → локально (01.10): запись петли с дефектом — в `rejected` (ключ и причина), остальные читаются. */
export function loopRecordsFromValuesReport(values: LayerValues, systemId: string): { items: LoopRecord[]; rejected: Array<{ key: string; reason: string }> } {
  const f = values[layerKey(systemId, 'loops', '@system')] ?? {};
  const rejected: Array<{ key: string; reason: string }> = [];
  const out: LoopRecord[] = [];
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith('loop:')) continue;
    try {
      if (typeof v !== 'string') throw new Error(`${k}: ожидался JSON-текст`);
      let r: LoopRecord;
      try { r = JSON.parse(v) as LoopRecord; } catch { throw new Error(`${k}: битый JSON`); }
      if (!Array.isArray(r.signs) || r.signs.some((s) => typeof s.at !== 'object' || s.at === null || Object.keys(s.at).length === 0)) {
        throw new Error(`${k}: знак без условия замера`);
      }
      out.push(r);
    } catch (e) {
      rejected.push({ key: k, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { rejected, items: out.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}
