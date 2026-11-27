/**
 * Б-205 / Б-180 (23.11.2026): конструктор «Отделы и доход ролей» — отделы (роли), их доход (оклад, надбавка за роль,
 * сдельная часть шагов), требования роли (присутствие, снятие с шагов), роль-источник; у человека — домашний отдел
 * и свой доход. Формат — тот же, что в файле модели (`departments[]`, `resources[]`); считает `logic/motivation.ts`,
 * проверяет `incomeProblems` (L040) — здесь только ввод. Не физика: прогон не сбрасывается.
 *
 * Представление (`MotivationEditorView`) отделено от стора ради замка рендера (как `DepartmentFieldView`).
 */
import type { SandboxNet, RoleIncome, RolePiece, DepartmentDef } from '../logic/sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';
import { NumInput } from './SandboxPanel.js';
import { incomeProblems } from '../logic/motivation.js';
import { useNetEditLocked, lockAttrs } from './sandbox-tools.js';

/**
 * Б-281: правка — ИМЕНОВАННЫМИ действиями (экшены стора `org*`), а не функцией над сетью: стор по имени отличает
 * косметику (подпись отдела) от смысла (доход, требования, состав) — в СТОП-фазе диагноза первая разрешена, второе нет.
 */
export interface OrgActions {
  rename: (id: string, title: string) => void;
  add: (title: string) => void;
  remove: (id: string) => void;
  updateRole: (id: string, patch: Partial<Pick<DepartmentDef, 'income' | 'requires' | 'drawnFrom'>>) => void;
  setPersonDepartment: (personId: string, depId: string | undefined) => void;
  setPersonIncome: (personId: string, income: RoleIncome | undefined) => void;
}

const grid = { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 8px', alignItems: 'center' } as const;
const box = { border: '1px solid var(--line)', borderRadius: 8, padding: 8, marginTop: 6 } as const;

/** Редактор дохода (роли или человека). Пустое поле — не задано. */
export function IncomeEditorView({ income, steps, currency, onChange, testId, locked = false }: {
  income: RoleIncome;
  steps: ReadonlyArray<{ id: string; label?: string }>;
  currency: string | null;
  onChange: (inc: RoleIncome | undefined) => void;
  testId: string;
  /** Б-363: СТОП-фаза диагноза — доход заперт (стор `orgUpdateRole`/`orgSetPersonIncome` его не пустит) */
  locked?: boolean;
}): JSX.Element {
  const cur = currency ?? 'ден.';
  const piece = income.piece ?? [];
  const setPiece = (k: number, p: RolePiece | null): void => {
    const next = p === null ? piece.filter((_, i) => i !== k) : piece.map((x, i) => (i === k ? p : x));
    onChange({ ...income, piece: next });
  };
  return (
    <div data-income-editor={testId} style={{ ...grid, marginTop: 4 }}>
      <span>оклад, {cur}/мес</span>
      <span className="row" style={{ gap: 6 }}>
        <NumInput width={80} value={income.base} placeholder="не задан" disabled={locked} onCommit={(v) => onChange({ ...income, base: v })} />
        <button {...lockAttrs(locked, false, 'убрать доход')} onClick={() => onChange(undefined)}>✕ доход</button>
      </span>
      <span title="проценты оклада: 15 — «+15 %»">надбавка за роль, %</span>
      <NumInput width={60} value={income.roleBonusPct} placeholder="0" disabled={locked} onCommit={(v) => onChange({ ...income, roleBonusPct: v })} />
      <span style={{ alignSelf: 'start' }}>сдельная часть</span>
      <div>
        {piece.length === 0 && <div className="note muted">нет — доход только оклад с надбавкой</div>}
        {piece.map((p, k) => {
          const pct = p.pctOfValue !== undefined;
          return (
            <div key={k} className="row note" data-piece={k} style={{ gap: 4, flexWrap: 'wrap', marginBottom: 4 }}>
              <select value={p.step} style={{ font: 'inherit' }} aria-label="шаг" {...lockAttrs(locked)} onChange={(e) => setPiece(k, { ...p, step: e.target.value })}>
                {steps.map((s) => <option key={s.id} value={s.id}>{s.label ?? s.id}</option>)}
              </select>
              <select value={pct ? 'pct' : 'per'} style={{ font: 'inherit' }} aria-label="как платят" {...lockAttrs(locked)}
                onChange={(e) => {
                  const { perItem: _a, pctOfValue: _b, value: _c, ...rest } = p;
                  setPiece(k, e.target.value === 'pct' ? { ...rest, pctOfValue: 10, value: p.value ?? 0 } : { ...rest, perItem: 0 });
                }}>
                <option value="per">{cur} за заявку</option>
                <option value="pct">% от продажи</option>
              </select>
              {pct
                ? (
                  <>
                    <NumInput width={50} value={p.pctOfValue} disabled={locked} onCommit={(v) => setPiece(k, { ...p, pctOfValue: v })} />
                    <span>% от</span>
                    <NumInput width={60} value={p.value} placeholder="цена" disabled={locked} onCommit={(v) => setPiece(k, { ...p, value: v })} />
                    <span>{cur}</span>
                  </>
                )
                : <NumInput width={60} value={p.perItem} disabled={locked} onCommit={(v) => setPiece(k, { ...p, perItem: v })} />}
              <span title="доля заявок шага, на которых действие случается (продажа не на каждой выдаче)">доля</span>
              <NumInput width={44} value={p.share} placeholder="1" disabled={locked} onCommit={(v) => setPiece(k, { ...p, share: v })} />
              <button {...lockAttrs(locked, false, 'убрать сдельную часть')} onClick={() => setPiece(k, null)}>✕</button>
            </div>
          );
        })}
        <button {...lockAttrs(locked, steps.length === 0)} onClick={() => onChange({ ...income, piece: [...piece, { step: steps[0]!.id, perItem: 0 }] })}>+ сдельная часть</button>
      </div>
    </div>
  );
}

function DepartmentCard({ net, d, on, locked }: { net: SandboxNet; d: DepartmentDef; on: OrgActions; locked: boolean }): JSX.Element {
  const others = (net.departments ?? []).filter((x) => x.id !== d.id);
  const off = d.requires?.offSteps ?? [];
  const cur = net.costs?.currency ?? null;
  const people = (net.resources ?? []).filter((r) => r.department === d.id);
  return (
    <div style={box} data-department-card={d.id}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
        <input aria-label="название отдела" value={d.title ?? ''} placeholder={d.id}
          style={{ font: 'inherit', fontWeight: 600, padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6, width: 160 }}
          onChange={(e) => on.rename(d.id, e.target.value)} />
        <span className="note muted">людей {people.length}, шагов {net.stations.filter((s) => s.department === d.id).length}</span>
        <button {...lockAttrs(locked, false, 'убрать отдел (шаги и люди останутся без отдела)')} onClick={() => on.remove(d.id)}>✕</button>
      </div>
      <div className="note" style={{ ...grid, marginTop: 6 }}>
        <span title="из какого отдела берут людей на эту роль — с его доходом роль и сравнивается">роль-источник</span>
        <select value={d.drawnFrom ?? ''} style={{ font: 'inherit' }} aria-label="роль-источник" {...lockAttrs(locked)}
          onChange={(e) => on.updateRole(d.id, { drawnFrom: e.target.value === '' ? undefined : e.target.value })}>
          <option value="">— не задана (по журналу) —</option>
          {others.map((x) => <option key={x.id} value={x.id}>{x.title ?? x.id}</option>)}
        </select>
        <span title="доля смены, которую человек роли обязан быть на месте: 1 — всегда в офисе">присутствие, доля 0…1</span>
        <NumInput width={60} value={d.requires?.presence} placeholder="—" disabled={locked}
          onCommit={(v) => on.updateRole(d.id, { requires: { ...d.requires, presence: v } })} />
        <span style={{ alignSelf: 'start' }} title="шаги, с которых роль снята (обычно продающие) — их сдельная часть роли не достаётся">снята с шагов</span>
        <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {net.stations.map((s) => (
            <label key={s.id}>
              <input type="checkbox" checked={off.includes(s.id)} {...lockAttrs(locked)}
                onChange={(e) => on.updateRole(d.id, { requires: { ...d.requires, offSteps: e.target.checked ? [...off, s.id] : off.filter((x) => x !== s.id) } })} />
              {' '}{s.label ?? s.id}
            </label>
          ))}
        </span>
        <span style={{ alignSelf: 'start' }}>доход роли</span>
        {d.income === undefined
          ? <span><button {...lockAttrs(locked)} onClick={() => on.updateRole(d.id, { income: {} })}>+ доход роли</button> <span className="muted">не задан — мотивация только гипотезой по симптомам</span></span>
          : <span />}
      </div>
      {d.income !== undefined && (
        <IncomeEditorView income={d.income} steps={net.stations} currency={cur} testId={`dep:${d.id}`} locked={locked}
          onChange={(inc) => on.updateRole(d.id, { income: inc })} />
      )}
    </div>
  );
}

/** Представление: вся правка — через именованные действия `on` (экшены стора `org*`, Б-281). */
/**
 * `locked` (Б-363) — СТОП-фаза диагноза: состав отделов, роли и доход заперты (как в сторе); название отдела и
 * отдел человека из заведённых — косметика, их стор в СТОП пускает, поэтому они не выключаются.
 */
export function MotivationEditorView({ net, on, locked = false }: { net: SandboxNet; on: OrgActions; locked?: boolean }): JSX.Element {
  const defs = net.departments ?? [];
  const people = net.resources ?? [];
  const cur = net.costs?.currency ?? null;
  const problems = incomeProblems(net);
  return (
    <div className="panel" data-testid="motivation-editor" style={{ marginTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>🏢 Отделы и доход ролей</h3>
        <button {...lockAttrs(locked, false, 'новый отдел (роль)')} onClick={() => on.add(`Отдел ${defs.length + 1}`)}>+ отдел</button>
      </div>
      <div className="note muted" style={{ marginTop: 4 }}>
        Не меняет прогон: отделы и доход считаются во вкладке «Отделы» показателей и в «Отчёте». Правка — в истории ↶/↷. Доход — за месяц
        (месяц = 52/12 недели; сдельной части нужен «единиц в неделе» в ценах). Отдел шага — в настройке шага.
      </div>
      {defs.length === 0 && <div className="note muted" style={{ marginTop: 6 }}>Отделов нет — добавь, чтобы видеть передачи между отделами и мотивацию ролей.</div>}
      {defs.map((d) => <DepartmentCard key={d.id} net={net} d={d} on={on} locked={locked} />)}
      {people.length > 0 && defs.length > 0 && (
        <div style={box} data-people-departments="">
          <b>Люди: отдел и свой доход</b>
          <div className="note muted">Свой доход человека перекрывает доход его роли целиком (не складывается).</div>
          {people.map((r) => (
            <div key={r.id} style={{ marginTop: 6 }} data-person={r.id}>
              <div className="row note" style={{ gap: 6, flexWrap: 'wrap' }}>
                <span style={{ minWidth: 110 }}>{r.label?.trim() || r.id}</span>
                <select value={r.department ?? ''} aria-label={`отдел: ${r.label ?? r.id}`} style={{ font: 'inherit' }}
                  onChange={(e) => on.setPersonDepartment(r.id, e.target.value === '' ? undefined : e.target.value)}>
                  <option value="">— отдел не указан —</option>
                  {defs.map((d) => <option key={d.id} value={d.id}>{d.title ?? d.id}</option>)}
                </select>
                {r.income === undefined && <button {...lockAttrs(locked)} onClick={() => on.setPersonIncome(r.id, {})}>+ свой доход</button>}
              </div>
              {r.income !== undefined && (
                <IncomeEditorView income={r.income} steps={net.stations} currency={cur} testId={`person:${r.id}`} locked={locked}
                  onChange={(inc) => on.setPersonIncome(r.id, inc)} />
              )}
            </div>
          ))}
        </div>
      )}
      {problems.length > 0 && (
        <div className="note t-warn" style={{ marginTop: 6 }} data-income-problems="">
          <b>Проверка дохода (L040)</b>
          <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>{problems.map((p, k) => <li key={k}>{p.text}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

export function MotivationEditor(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const st = useSandboxStore.getState;
  const on: OrgActions = {
    rename: (id, title) => st().orgRenameDepartment(id, title),
    add: (title) => st().orgAddDepartment(title),
    remove: (id) => st().orgRemoveDepartment(id),
    updateRole: (id, patch) => st().orgUpdateRole(id, patch),
    setPersonDepartment: (p, d) => st().orgSetPersonDepartment(p, d),
    setPersonIncome: (p, inc) => st().orgSetPersonIncome(p, inc),
  };
  const locked = useNetEditLocked();
  return <MotivationEditorView net={net} on={on} locked={locked} />;
}
