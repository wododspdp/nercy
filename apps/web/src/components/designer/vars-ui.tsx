/**
 * СИСТЕМА ПЕРЕМЕННЫХ НА ЭКРАНЕ (фаза 3): строгий список, редактор паспорта,
 * справочник → переменные, ввод значений у цели и «почему такое число».
 *
 * Логика — `logic/vars/*`. Здесь вид; у каждого куска есть чистый `*View` с
 * пропсами (при серверном рендере zustand отдаёт начальное состояние стора).
 */
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSandboxStore } from '../../sandbox-store.js';
import type { SandboxNet } from '../../logic/sandbox.js';
import type { InputRecord, SourceKind, VarDef, VarScope, VarValue } from '../../logic/vars/types.js';
import {
  buildModel, computeAll, displayOf, inputsOf, changedInputs, monteCarloFor, monteCarloParallel, syncMcExecutor, type McExecutor,
  varDependencies, varDependents, varLayers, modelDuplicates, modelStrictList, confidenceOf,
  recordInUnit, withValue, isInherited, SYSTEM_DEFAULT, type VarModel,
} from '../../logic/vars/engine.js';
import { targetLabel } from '../../logic/layers/system.js';
import { instKey, type Val } from '../../logic/vars/graph.js';
import { parseUnit, isVarError, dimensionName } from '../../logic/vars/units.js';
import { REFERENCE_VARIABLE_SEEDS } from '../../logic/vars/reference-catalog.js';
import { checkRange3 } from '../../logic/vars/montecarlo.js';
import { targetsOfScope } from '../../logic/vars/relations.js';
import { NumInput } from '../SandboxPanel.js';
import { cmpCode } from '../../logic/cmp.js';

/* ── движок из стора: модель + значения, пересчёт только зависимых ──────── */

export interface VarEngine {
  model: VarModel;
  inputs: Map<string, InputRecord>;
  vals: Map<string, Val>;
  /** Ф5а: из чего построена модель — для Монте-Карло в воркерах (модель там строится заново) */
  src?: { defs: VarDef[]; net: SandboxNet };
}

/**
 * Ф5а: исполнитель кусков Монте-Карло. По умолчанию — главный поток (тесты);
 * main.tsx ставит фабрику пула воркеров.
 */
let mcFactory: (() => McExecutor) | null = null;
let mcExec: McExecutor | null = null;
export function setMcExecutorFactory(f: (() => McExecutor) | null): void {
  mcFactory = f;
  mcExec = null;
}
function mcExecutor(): McExecutor {
  if (mcExec === null) mcExec = mcFactory?.() ?? syncMcExecutor;
  return mcExec;
}

export function useVarEngine(): VarEngine {
  const variables = useSandboxStore((s) => s.variables);
  const net = useSandboxStore((s) => s.net);
  const layerValues = useSandboxStore((s) => s.layerValues);
  const systemId = useSandboxStore((s) => s.systemId);
  const model = useMemo(() => buildModel(variables, net), [variables, net]);
  const inputs = useMemo(() => inputsOf(layerValues, systemId), [layerValues, systemId]);
  const last = useRef<{ model: VarModel; inputs: Map<string, InputRecord>; vals: Map<string, Val> } | null>(null);
  const vals = useMemo(() => {
    const prev = last.current;
    // та же модель — пересчитываются только зависимые от изменившихся вводов
    const v = prev !== null && prev.model === model
      ? computeAll(model, inputs, { prev: prev.vals, changed: changedInputs(prev.inputs, inputs) })
      : computeAll(model, inputs);
    last.current = { model, inputs, vals: v };
    return v;
  }, [model, inputs]);
  return useMemo(() => ({ model, inputs, vals, src: { defs: variables, net } }), [model, inputs, vals, variables, net]);
}

/* ── формат ────────────────────────────────────────────────────────────── */

const SCOPE_LABEL: Record<VarScope, string> = {
  node: 'узел', edge: 'ребро', person: 'человек', system: 'система', period: 'период',
};
const SOURCE_LABEL: Record<SourceKind, string> = {
  observation: 'наблюдение', interview: 'интервью', document: 'документ', system: 'система', analytics: 'аналитика', log: 'лог',
};
const CONF_LABEL = { draft: 'черновик', confirmed: 'подтверждено', decided: 'решено' } as const;

/**
 * Процент — формат показа доли (решение 30.09): хранится 0.2, на экране «20 %».
 * Для «%» ввод и показ умножаются на 100, внутри — доля. «%» бывает только всей
 * единицей: parseUnit отвергает «%/год» и «5[%]» — других случаев ×100 нет.
 */
/** Ф5: чистая ставка «1/время» (T⁻¹) — хранится в долях, на экране и во вводе в %. «1/шт» — не ставка. */
export function rateTime(unit: string): string | null {
  const rate = /^1\s*\/\s*(\S+)$/.exec(unit.trim());
  if (rate === null) return null;
  const pu = parseUnit(unit);
  const ok = !isVarError(pu) && pu.dims.T === -1 && Object.entries(pu.dims).every(([k, e]) => k === 'T' || e === 0);
  return ok ? rate[1]! : null;
}

// ревью Ф5 MED-5: ввод в тех же единицах, что показ — иначе «5» у ставки стало бы 500 %/год
export const shownScale = (unit: string): number => (unit.trim() === '%' || rateTime(unit) !== null ? 100 : 1);
export const shownUnit = (unit: string): string => {
  const t = rateTime(unit);
  return unit.trim() === '%' ? '%' : t !== null ? `%/${t}` : unit;
};
export function showNum(v: number, unit: string): string {
  const u = unit.trim();
  if (u === '%') return `${fmt(v * 100)} %`;
  // Ф5: ставка хранится в долях «1/год» (0.05) — на экране «5 %/год»
  const t = rateTime(u);
  if (t !== null) return `${fmt(v * 100)} %/${t}`;
  return `${fmt(v)} ${unit}`;
}

/**
 * Ревью утра 29.09 (решение 29): прежний формат съедал копейки от 1000 (1234.56 → «1 235») и
 * округлял до 3 знаков (0.0045 ₾/шт → «0.005»). Теперь — 15 значащих цифр (снимает двоичный
 * хвост 0.049999999999999996 → 0.05, но не значение), разряды целой части — пробелом.
 */
function fmt(x: number): string {
  if (!Number.isFinite(x)) return String(x);
  const s = String(Number(x.toPrecision(15)));
  if (Math.abs(x) < 1000 || s.includes('e')) return s;
  const dot = s.indexOf('.');
  const int = dot < 0 ? s : s.slice(0, dot);
  return Number(int).toLocaleString('ru-RU') + (dot < 0 ? '' : s.slice(dot));
}

/* ── строгий список ────────────────────────────────────────────────────── */

export function StrictListView({ model, selected, onSelect }: {
  model: VarModel;
  selected: string | null;
  onSelect: (id: string) => void;
}): JSX.Element {
  const groups = modelStrictList(model);
  const dupes = modelDuplicates(model);
  const dupOf = new Map(dupes.flatMap((g) => g.ids.map((id) => [id, g.ids.filter((x) => x !== id)] as const)));
  if (groups.length === 0) {
    return <div className="note muted">Переменных пока нет. Добавь свою или возьми из справочника ниже.</div>;
  }
  return (
    <div className="vars-strict">
      {groups.map((g) => (
        <div key={`${g.dimsKey}|${g.scope}`} className="vars-strict__group">
          <div className="sec-title">{g.dimsKey === '?' ? 'единица не разобрана' : g.dimsKey} · {SCOPE_LABEL[g.scope]}</div>
          {g.vars.map((v) => {
            const err = model.defErrors.get(v.id);
            const dup = dupOf.get(v.id);
            return (
              <button key={v.id} className={`vars-strict__item${selected === v.id ? ' sel' : ''}`} onClick={() => onSelect(v.id)}>
                <b>{v.name}</b> <span className="muted">{v.id}</span>
                {err !== undefined && <span className="t-crit" title={err.message}> ⛔ {err.code}</span>}
                {dup !== undefined && <span className="t-warn" title={`та же формула, единица и область: ${dup.join(', ')}`}> ⚠ дубль</span>}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/* ── редактор паспорта ─────────────────────────────────────────────────── */

const EMPTY: VarDef = { id: '', name: '', meaning: '', unit: '', scope: 'node', kind: 'input' };
const ID_RE = /^[a-z_][a-z0-9_]*$/;

/** Проверка паспорта на лету — той же сборкой модели, что и в работе. */
export function checkDraft(draft: VarDef, others: VarDef[], net: SandboxNet, isNew = false): string | null {
  if (!ID_RE.test(draft.id)) return 'id: латиница в нижнем регистре, цифры и «_», не с цифры';
  // новая переменная с занятым id молча затирала чужой паспорт (аудит фазы 3)
  if (isNew && others.some((v) => v.id === draft.id)) return `id «${draft.id}» уже занят — выбери другой`;
  if (draft.name.trim() === '') return 'нужно название';
  const m = buildModel([...others.filter((v) => v.id !== draft.id), draft], net);
  const e = m.defErrors.get(draft.id);
  return e === undefined ? null : e.message;
}

export function VarEditorView({ initial, others, net, onSave, onDelete, isNew = initial.id === '', leftovers = () => 0, onWipe }: {
  initial: VarDef;
  others: VarDef[];
  net: SandboxNet;
  onSave: (d: VarDef) => void;
  onDelete?: () => void;
  /** новая переменная: занятый id — ошибка */
  isNew?: boolean;
  /** сколько вводов в памяти уже висит на этом id (от удалённой переменной) */
  leftovers?: (id: string) => number;
  onWipe?: (id: string) => void;
}): JSX.Element {
  const [d, setD] = useState<VarDef>(initial);
  const err = checkDraft(d, others, net, isNew);
  const stale = isNew && ID_RE.test(d.id) ? leftovers(d.id) : 0;
  const unit = parseUnit(d.unit);
  const patch = (p: Partial<VarDef>): void => setD((x) => ({ ...x, ...p }));
  return (
    <div className="panel vars-editor">
      <h3>{initial.id === '' ? 'Новая переменная' : `Паспорт: ${initial.name}`}</h3>
      <label className="layer-sec__field"><span>id</span>
        <input value={d.id} disabled={initial.id !== ''} onChange={(e) => patch({ id: e.target.value })} /></label>
      <label className="layer-sec__field"><span>Название</span>
        <input value={d.name} onChange={(e) => patch({ name: e.target.value })} /></label>
      <label className="layer-sec__field"><span>Смысл<span className="field__unit">пишешь ты; система не трактует</span></span>
        <textarea rows={2} value={d.meaning} onChange={(e) => patch({ meaning: e.target.value })} /></label>
      <label className="layer-sec__field"><span>Единица<span className="field__unit">
        {d.unit === '' ? 'например «мин», «деньги/ч», «шт/мес», «доля»' : isVarError(unit) ? `⛔ ${unit.message}` : dimensionName(unit.dims)}
      </span></span>
        <input value={d.unit} onChange={(e) => patch({ unit: e.target.value })} /></label>
      <label className="layer-sec__field"><span>Область</span>
        <select value={d.scope} onChange={(e) => patch({ scope: e.target.value as VarScope })}>
          {(Object.keys(SCOPE_LABEL) as VarScope[]).map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
        </select></label>
      <label className="layer-sec__field"><span>Тип</span>
        <select value={d.kind} onChange={(e) => patch({ kind: e.target.value as VarDef['kind'] })}>
          <option value="input">ввод</option>
          <option value="formula">формула</option>
        </select></label>
      {d.kind === 'formula' && (
        <label className="layer-sec__field"><span>Выражение<span className="field__unit">по id и связям: step_time × avg(performer.rate)</span></span>
          <textarea rows={2} value={d.expr ?? ''} onChange={(e) => patch({ expr: e.target.value })} /></label>
      )}
      {d.kind === 'formula' && (
        <div className="note muted vars-editor__hint">
          Голое число — всегда безразмерное (множитель): «t * 2», «x * (1 + p)». Число с единицей пиши явно —
          «5[деньги/ч]», а лучше вынеси в переменную с источником. «20%» — это 0.2 (не «20[%]»); прибавить процент — x * (1 + 5%); остаток — mod(a, b). Единица «%» — только целиком, ставку «%/год» храни в долях «1/год».
          Округляется только безразмерное: round(t / 1[мин]) * 1[мин]. Серверы — в «исп», μ — в шт/ч/исп.
          Связи: узел → performer, next, prev, out, in; ребро → from, to; человек → stations; система → nodes, people, edges; отовсюду → system, period.
        </div>
      )}
      <label className="layer-sec__field"><span>Точность<span className="field__unit">
        {d.precision === undefined ? 'не объявлена: ввод как есть, денежный итог — до 0.01' : `ввод и итог — кратно ${d.precision} ${d.unit}`}
      </span></span>
        <NumInput value={d.precision} width={90} placeholder="напр. 0.01" onCommit={(v) => patch(v === undefined || !(v > 0) ? { precision: undefined } : { precision: v })} /></label>
      <label className="layer-sec__field"><span>Поле слоя<span className="field__unit">слой «Финансы» берёт число отсюда (по id — имя можно менять)</span></span>
        <select value={d.bind ?? ''} onChange={(e) => patch({ bind: e.target.value === '' ? undefined : e.target.value })}>
          <option value="">— не привязана</option>
          <option value="finance.unitCost">Финансы: цена единицы (деньги)</option>
          <option value="finance.delayCostRate">Финансы: цена задержки (деньги/ч)</option>
          <option value="finance.failureCost">Финансы: цена сбоя (деньги)</option>
        </select></label>
      <label className="layer-sec__field"><span>Накопитель<span className="field__unit">очередь, запас, долг, число людей</span></span>
        <input type="checkbox" checked={d.role === 'stock'} onChange={(e) => patch({ role: e.target.checked ? 'stock' : 'plain' })} /></label>
      <label className="layer-sec__field"><span>Слои<span className="field__unit">через запятую: flow, money, people…</span></span>
        <input value={(d.layers ?? []).join(', ')} onChange={(e) => patch({ layers: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /></label>
      {err !== null && <div className="note t-crit vars-editor__err">⛔ {err}</div>}
      {stale > 0 && (
        <div className="note t-warn vars-editor__stale">
          ⚠ У id «{d.id}» остались значения прежней переменной ({stale}). Они будут использованы, если единица того же измерения.
          {onWipe !== undefined && <button onClick={() => onWipe(d.id)}>стереть их</button>}
        </div>
      )}
      <div className="row">
        <button className="primary" disabled={err !== null} onClick={() => onSave(d)}>Сохранить</button>
        {onDelete !== undefined && <button onClick={onDelete}>Удалить</button>}
      </div>
    </div>
  );
}

/* ── справочник → переменные ───────────────────────────────────────────── */

export function ReferenceSeedsView({ existing, onAdopt, query, onQuery }: {
  existing: Set<string>;
  onAdopt: (d: VarDef) => void;
  query: string;
  onQuery: (q: string) => void;
}): JSX.Element {
  const seeds = useMemo(() => REFERENCE_VARIABLE_SEEDS(), []);
  const q = query.trim().toLowerCase();
  const shown = seeds.filter((s) => q === '' || s.name.toLowerCase().includes(q) || s.id.includes(q)).slice(0, 30);
  return (
    <div className="panel">
      <h3>Из справочника · {seeds.length}</h3>
      <div className="note muted">Одна величина — одна переменная; остальные записи справочника — её алиасы. Единица и смысл — как в справочнике; где их нет — поле пустое.</div>
      <input placeholder="поиск" value={query} onChange={(e) => onQuery(e.target.value)} />
      {shown.map((s) => (
        <div key={s.id} className="row vars-seed">
          <span className="vars-seed__name"><b>{s.name}</b> <span className="muted">{s.id}{s.unit !== '' ? ` · ${s.unit}` : ' · единицы нет'}{(s.aliases?.length ?? 0) > 0 ? ` · алиасы: ${s.aliases!.length}` : ''}</span></span>
          <button disabled={existing.has(s.id)} onClick={() => onAdopt({
            id: s.id, name: s.name, meaning: s.meaning, unit: s.unit, scope: s.scope, kind: s.kind, ...(s.aliases !== undefined ? { aliases: s.aliases } : {}),
          })}>{existing.has(s.id) ? 'в модели' : 'взять'}</button>
        </div>
      ))}
    </div>
  );
}

/* ── связи переменной ──────────────────────────────────────────────────── */

export function VarLinksView({ model, id }: { model: VarModel; id: string }): JSX.Element {
  const from = varDependencies(model, id);
  const to = varDependents(model, id);
  const layers = varLayers(model, id);
  const name = (x: string): string => model.defs.get(x)?.name ?? x;
  return (
    <div className="note vars-links">
      <div>Зависит от: {from.length === 0 ? '—' : from.map(name).join(', ')}</div>
      <div>От неё меняется: {to.length === 0 ? '—' : to.map(name).join(', ')}</div>
      <div>Слои: {layers.length === 0 ? '—' : layers.join(', ')}</div>
    </div>
  );
}

/* ── ввод значения ─────────────────────────────────────────────────────── */

export function InputEditorView({ def, rec: stored, onChange }: {
  def: VarDef;
  rec: InputRecord | undefined;
  onChange: (rec: InputRecord | undefined) => void;
}): JSX.Element {
  // запись показывается и правится В ЕДИНИЦЕ ПАСПОРТА: введённое в «мин» при паспорте
  // «ч» переводится целиком, и правка одной точки не трогает смысл соседних
  const converted = stored === undefined ? undefined : recordInUnit(stored, def.unit);
  const foreign = stored !== undefined && converted === null; // другое измерение — не перевести
  const rec = converted ?? undefined;
  const kind = rec?.value.kind ?? 'number';
  const sources = rec?.sources ?? [];
  const put = (value: VarValue): void => onChange(withValue(rec, def.unit, value));
  const k = shownScale(def.unit); // «%»: вводят 20 — хранится 0.2
  const conf = confidenceOf(sources, rec?.decided);
  const rangeErr = rec?.value.kind === 'range' ? checkRange3(rec.value.range) : null;
  const unitStale = false;
  return (
    <div className="vars-input">
      <select value={kind} onChange={(e) => {
        const k = e.target.value;
        if (k === 'number') put({ kind: 'number', value: 0 });
        else if (k === 'range') put({ kind: 'range', range: { best: 0, typical: 0, worst: 0 } });
        else put({ kind: 'series', points: [] });
      }}>
        <option value="number">число</option>
        <option value="range">три точки</option>
        <option value="series">снимки по датам</option>
      </select>
      {rec?.value.kind === 'number' || rec === undefined
        ? <NumInput value={rec?.value.kind === 'number' ? rec.value.value * k : undefined} width={90}
          onCommit={(v) => (v === undefined ? onChange(undefined) : put({ kind: 'number', value: v / k }))} />
        : null}
      {k !== 1 && <span className="muted">{shownUnit(def.unit)}</span>}
      {rec?.value.kind === 'range' && (() => {
        const r = rec.value.range;
        return (
          <span className="vars-input__range">
            {(['best', 'typical', 'worst'] as const).map((pt) => (
              <label key={pt}>{pt === 'best' ? 'лучший' : pt === 'typical' ? 'типичный' : 'худший'}
                <NumInput value={r[pt] * k} width={70} onCommit={(v) => v !== undefined && put({ kind: 'range', range: { ...r, [pt]: v / k } })} /></label>
            ))}
          </span>
        );
      })()}
      {rec?.value.kind === 'series' && (() => {
        const pts = rec.value.points;
        return (
          <span className="vars-input__series">
            {pts.map((p) => <span key={p.date} className="muted">{p.date}: {showNum(p.value, def.unit)}; </span>)}
            <SnapshotAdd onAdd={(date, value) => put({ kind: 'series', points: [...pts.filter((x) => x.date !== date), { date, value: value / k }].sort((a, b) => cmpCode(a.date, b.date)) })} />
          </span>
        );
      })()}
      <span className="field__unit">{unitStale ? '' : def.unit}{stored?.unit !== undefined && stored.unit !== def.unit && !foreign ? ` (введено в «${stored.unit}», пересчитано)` : ''}</span>
      {rangeErr !== null && <span className="t-crit">⛔ {rangeErr.message}</span>}
      {foreign && <span className="t-crit">⛔ введено в «{stored!.unit}» — другое измерение; введи заново</span>}
      <select aria-label="источник" value="" onChange={(e) => {
        if (e.target.value === '' || rec === undefined) return;
        onChange({ ...rec, sources: [...sources, { kind: e.target.value as SourceKind, date: new Date().toISOString().slice(0, 10) }] });
      }}>
        <option value="">+ источник</option>
        {(Object.keys(SOURCE_LABEL) as SourceKind[]).map((k) => <option key={k} value={k}>{SOURCE_LABEL[k]}</option>)}
      </select>
      <span className={`vars-conf vars-conf--${conf}`} title={sources.map((s) => SOURCE_LABEL[s.kind]).join(', ') || 'источник не указан'}>
        {CONF_LABEL[conf]}
      </span>
    </div>
  );
}

function SnapshotAdd({ onAdd }: { onAdd: (date: string, value: number) => void }): JSX.Element {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  return (
    <span>
      <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      <NumInput value={undefined} width={70} placeholder="значение" onCommit={(v) => v !== undefined && onAdd(date, v)} />
    </span>
  );
}

/* ── переменные цели: в инспекторе ─────────────────────────────────────── */

export function TargetVarsView({ engine, scope, target, onInput }: {
  engine: VarEngine;
  scope: VarScope;
  target: string;
  onInput: (varId: string, rec: InputRecord | undefined) => void;
}): JSX.Element | null {
  const defs = [...engine.model.defs.values()].filter((d) => d.scope === scope).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  if (defs.length === 0) return null;
  return (
    <details className="panel layer-sec vars-target" open>
      <summary><b>Переменные</b> <span className="muted">· {SCOPE_LABEL[scope]}</span></summary>
      {defs.map((d) => {
        const key = instKey({ varId: d.id, target });
        if (d.kind === 'input') {
          const inherited = isInherited(engine.model, engine.inputs, key);
          const dv = inherited ? displayOf(engine.model, key, engine.vals) : null;
          return (
            <div key={d.id} className="vars-target__row">
              <span className="vars-target__name">{d.name}</span>
              <InputEditorView def={d} rec={engine.inputs.get(key)} onChange={(r) => onInput(d.id, r)} />
              {dv !== null && dv.ok && (
                <span className="vars-inherited" title="своего значения нет — действует значение по умолчанию (задаётся у системы)">
                  по умолчанию: {showNum(dv.value, d.unit)}
                </span>
              )}
            </div>
          );
        }
        const c = displayOf(engine.model, key, engine.vals);
        return <FormulaRowView key={d.id} engine={engine} def={d} instance={key} computed={c} />;
      })}
    </details>
  );
}

/** Число формулы кликается: выражение, входы, P50/P90 по трём точкам. */
export function FormulaRowView({ engine, def, instance, computed, initialOpen = false }: {
  engine: VarEngine;
  def: VarDef;
  instance: string;
  computed: ReturnType<typeof displayOf>;
  /** раскрыть «почему» сразу (тесты: серверный рендер клик не выполняет) */
  initialOpen?: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(initialOpen);
  const [mcOn, setMcOn] = useState(false);
  // Монте-Карло — только по кнопке и один раз на набор вводов, а не на каждый рендер (аудит фазы 3)
  // Ф5а: при модели из стора — кусками в воркерах (400 узлов: 39 с в главном потоке);
  // без источника модели (собранный руками движок) — синхронно, как было
  const mcSync = useMemo(
    () => (mcOn && engine.src === undefined ? monteCarloFor(engine.model, engine.inputs, instance, { n: 2000, seed: 1 }) : null),
    [mcOn, engine, instance],
  );
  const [mcAsync, setMcAsync] = useState<ReturnType<typeof monteCarloFor> | 'busy' | null>(null);
  useEffect(() => {
    if (!mcOn || engine.src === undefined) { setMcAsync(null); return undefined; }
    let alive = true;
    // ревью 5а (LOW-1): правка вводов посреди расчёта отменяет ещё не начатые куски — очередь пула не копится
    const ctl = new AbortController();
    setMcAsync('busy');
    monteCarloParallel(engine.src.defs, engine.src.net, engine.inputs, instance, { n: 2000, seed: 1 }, mcExecutor(), ctl.signal)
      .then((r) => { if (alive) setMcAsync(r); })
      .catch((e: unknown) => { if (alive) setMcAsync({ code: 'parse', message: `Монте-Карло не посчитан: ${e instanceof Error ? e.message : String(e)}` } as ReturnType<typeof monteCarloFor>); });
    return () => { alive = false; ctl.abort(); };
  }, [mcOn, engine, instance]);
  const mc = mcAsync === 'busy' ? null : (mcAsync ?? mcSync);
  const deps = engine.model.deps.get(instance) ?? [];
  return (
    <div className="vars-target__row">
      <span className="vars-target__name">{def.name}</span>
      <button className="linkish vars-num" onClick={() => setOpen((x) => !x)} title="почему такое число">
        {computed.ok ? showNum(computed.value, def.unit) : `⛔ ${computed.error.code}`}
      </button>
      {open && (
        <div className="note vars-why">
          <div>= <code>{def.expr}</code></div>
          {!computed.ok && <div className="t-crit">{computed.error.message}</div>}
          {deps.map((k) => {
            const c = displayOf(engine.model, k, engine.vals);
            const d2 = engine.model.defs.get(k.slice(0, k.indexOf('@')));
            const rec = engine.inputs.get(k);
            return (
              <div key={k} className="muted">
                {d2?.name ?? k} ({targetLabel(k.slice(k.indexOf('@') + 1))}): {c.ok ? showNum(c.value, d2?.unit ?? '') : c.error.code}
                {rec !== undefined && ` · ${CONF_LABEL[confidenceOf(rec.sources, rec.decided)]}${rec.sources.length > 0 ? ` (${rec.sources.map((s) => SOURCE_LABEL[s.kind]).join(', ')})` : ''}`}
              </div>
            );
          })}
          {!mcOn && <button className="linkish" onClick={() => setMcOn(true)}>посчитать P50 / P90 по трём точкам</button>}
          {mcAsync === 'busy' && <div className="muted">Монте-Карло: 2000 розыгрышей считаются в фоне…</div>}
          {mc !== null && 'code' in mc && <div className="t-crit">{mc.message}</div>}
          {mc !== null && !('code' in mc) && mc.n <= 1 && <div className="muted">Входов с тремя точками нет — разброса нет.</div>}
          {mc !== null && !('code' in mc) && mc.n > 1 && (
            mc.failed >= mc.n
              ? <div className="t-crit">Все {mc.n} розыгрышей провалились — проверь три точки у входов</div>
              : <div>Три точки → P50 {showNum(mc.p50, def.unit)} · P90 {showNum(mc.p90, def.unit)}{mc.failed > 0 ? ` · провалов ${mc.failed} из ${mc.n}` : ''}</div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * ЗНАЧЕНИЯ ПО УМОЛЧАНИЮ: вводы узлов, рёбер, людей, заданные ОДИН раз у системы,
 * действуют для всех целей, где нет своего значения (решение владельца 29.09).
 */
export function DefaultsView({ engine, onInput }: {
  engine: VarEngine;
  onInput: (varId: string, rec: InputRecord | undefined) => void;
}): JSX.Element | null {
  const defs = [...engine.model.defs.values()]
    .filter((d) => d.kind === 'input' && d.scope !== 'system')
    .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  if (defs.length === 0) return null;
  return (
    <details className="panel layer-sec vars-defaults" open>
      <summary><b>По умолчанию</b> <span className="muted">· для всех целей без своего значения</span></summary>
      {defs.map((d) => (
        <div key={d.id} className="vars-target__row">
          <span className="vars-target__name">{d.name} <span className="muted">· {SCOPE_LABEL[d.scope]}</span></span>
          <InputEditorView def={d} rec={engine.inputs.get(instKey({ varId: d.id, target: SYSTEM_DEFAULT }))} onChange={(r) => onInput(d.id, r)} />
        </div>
      ))}
    </details>
  );
}

export function Defaults(): JSX.Element | null {
  const engine = useVarEngine();
  const setVarInput = useSandboxStore((s) => s.setVarInput);
  return <DefaultsView engine={engine} onInput={(varId, rec) => setVarInput(varId, SYSTEM_DEFAULT, rec)} />;
}

export function TargetVars({ scope, target }: { scope: VarScope; target: string }): JSX.Element | null {
  const engine = useVarEngine();
  const setVarInput = useSandboxStore((s) => s.setVarInput);
  return <TargetVarsView engine={engine} scope={scope} target={target} onInput={(varId, rec) => setVarInput(varId, target, rec)} />;
}

/**
 * Ввод у ЛЮБОЙ цели: человек, ребро, период, дорога — на холсте их не выбрать,
 * а переменные этих областей есть (аудит фазы 3: `performer.rate` нечем было заполнить).
 */
export function TargetPicker(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const [scope, setScope] = useState<VarScope>('person');
  const targets = targetsOfScope(net, scope);
  const [target, setTarget] = useState<string>('');
  const t = targets.includes(target) ? target : targets[0] ?? '';
  return (
    <div className="panel vars-picker">
      <h3>Значения у цели</h3>
      <div className="row">
        <select value={scope} onChange={(e) => { setScope(e.target.value as VarScope); setTarget(''); }}>
          {(['node', 'edge', 'person', 'period'] as VarScope[]).map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
        </select>
        {targets.length === 0
          ? <span className="muted">{scope === 'person' ? 'людей нет — заведи пул в «Узлы и связи»' : 'целей нет'}</span>
          : (
            <select value={t} onChange={(e) => setTarget(e.target.value)}>
              {targets.map((x) => <option key={x} value={x}>{targetLabel(x)}</option>)}
            </select>
          )}
      </div>
      {t !== '' && <TargetVars scope={scope} target={t} />}
    </div>
  );
}

/** Граница ошибок: сбой одного куска Проектировщика не снимает весь экран. */
export class DesignerErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  override state: { error: string | null } = { error: null };
  static getDerivedStateFromError(e: unknown): { error: string } {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  override render(): ReactNode {
    if (this.state.error !== null) {
      return (
        <div className="panel">
          <b>Кусок Проектировщика упал</b>
          <div className="note t-crit">{this.state.error}</div>
          <button onClick={() => this.setState({ error: null })}>Попробовать снова</button>
        </div>
      );
    }
    return this.props.children;
  }
}

/** Сколько вводов с этим id лежит в памяти (во всех системах). */
export function countLeftovers(values: Record<string, Record<string, unknown>>, id: string): number {
  let n = 0;
  for (const [k, fields] of Object.entries(values)) if (k.includes('|vars|') && Object.prototype.hasOwnProperty.call(fields, id)) n++;
  return n;
}

/* ── лоток «🧮 Переменные» ────────────────────────────────────────────── */

export function VarsTray(): JSX.Element {
  const engine = useVarEngine();
  const variables = useSandboxStore((s) => s.variables);
  const net = useSandboxStore((s) => s.net);
  const upsert = useSandboxStore((s) => s.upsertVariable);
  const remove = useSandboxStore((s) => s.removeVariable);
  const wipe = useSandboxStore((s) => s.wipeVarInputs);
  const layerValues = useSandboxStore((s) => s.layerValues);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const current = selected === null ? null : variables.find((v) => v.id === selected) ?? null;
  return (
    <div className="designer-tray__cols">
      <div className="panel">
        <h3>Строгий список · {variables.length}</h3>
        <StrictListView model={engine.model} selected={selected} onSelect={setSelected} />
        <button onClick={() => setSelected('')}>+ переменная</button>
        {current !== null && <VarLinksView model={engine.model} id={current.id} />}
      </div>
      {selected !== null && (
        <VarEditorView
          key={selected}
          initial={current ?? EMPTY}
          isNew={current === null}
          others={variables}
          net={net}
          leftovers={(id) => countLeftovers(layerValues, id)}
          onWipe={(id) => wipe(id)}
          onSave={(d) => { upsert(d); setSelected(d.id); }}
          {...(current !== null ? {
            onDelete: () => {
              // значения НЕ стираются: пересоздай паспорт с тем же id — вернутся
              if (typeof window === 'undefined' || window.confirm(`Удалить паспорт «${current.name}»? Значения останутся и вернутся, если завести переменную с тем же id.`)) {
                remove(current.id);
                setSelected(null);
              }
            },
          } : {})}
        />
      )}
      <div>
        <TargetVars scope="system" target="@system" />
        <Defaults />
        <TargetPicker />
        <ReferenceSeedsView existing={new Set(variables.map((v) => v.id))} onAdopt={(d) => upsert(d)} query={query} onQuery={setQuery} />
      </div>
    </div>
  );
}
