/**
 * The cyber layer screen. The inspector section (findings at a process node) and the tab tools:
 * findings by stage × perimeter, attack paths, questionnaire, map and inventory (one form driven by field descriptions),
 * FAIR estimate. The model is the system's values; a rejected write (secret, extra field, broken link) is reported loudly.
 */
import { useMemo, useState } from 'react';
import { redactSecrets } from '../../logic/secrets.js';
import { useSandboxStore } from '../../sandbox-store.js';
import type { LayerInput } from '../../logic/layers/types.js';
import {
  cyberSafe, toRegistry, ATTACKS, STAGES, LINES, NEEDS_FAIR, SPECIALIST_NOTE, fairCardText,
  type CyberModel, type CyberFinding, type AttackPath, type Kind, type Severity, type Where,
} from '../../logic/layers/cyber.js';
import { useLayerInput } from './layers-ui.js';

const SEV_ICON: Record<Severity, string> = { red: '🔴', warn: '🟡', question: '❔' };
const SEV_TITLE: Record<Severity, string> = { red: 'красная зона', warn: 'предупреждение', question: 'не знаем — открытый вопрос' };
const stageName = (id: string): string => STAGES.find((s) => s.id === id)?.name ?? id;
const lineName = (id: string): string => LINES.find((l) => l.id === id)?.name ?? id;
const whereText = (m: CyberModel | null, w: Where): string => {
  if (w.kind === 'node') return w.id === '@system' ? 'система целиком' : `узел «${m?.nodes.find((n) => n.id === w.id)?.name ?? w.id}»`;
  const e = m?.edges.find((x) => x.id === w.id);
  const nm = (id: string): string => m?.nodes.find((n) => n.id === id)?.name ?? id;
  return e === undefined ? `ребро «${w.id}»` : `ребро «${nm(e.from)} → ${nm(e.to)}»`;
};

function FindingLine({ f, model }: { f: CyberFinding; model: CyberModel | null }): JSX.Element {
  return (
    <li data-rule={f.rule} data-severity={f.severity}>
      <span title={SEV_TITLE[f.severity]}>{SEV_ICON[f.severity]}</span> {f.title}
      <span className="muted"> · {stageName(f.stage)} · {lineName(f.line)} · {whereText(model, f.where)}</span>
    </li>
  );
}

/* ───────────── inspector section ───────────── */

export function CyberSectionView({ input, nodeId }: { input: LayerInput; nodeId: string }): JSX.Element {
  const { model, findings, error, dropped } = useMemo(() => cyberSafe(input), [input]);
  if (error !== null) return <div className="note t-warn">⛔ {error}</div>;
  const lostNote = dropped.length > 0 ? <div className="note t-warn">⚠ Не загружено записей кибер-слоя: {dropped.length}</div> : null;
  const here = findings.filter((f) => f.mapNode === nodeId && f.severity !== 'question');
  if (model === null || model.nodes.length === 0) return <>{lostNote}<div className="note muted">Карта кибер-слоя не описана — инструменты вкладки «Кибер».</div></>;
  if (here.length === 0) return <>{lostNote}<div className="note muted">С этим узлом процесса находок кибер-слоя не связано.</div></>;
  return <>{lostNote}<ul className="cyber-list">{here.map((f) => <FindingLine key={f.id} f={f} model={model} />)}</ul></>;
}

/* ───────────── record form driven by field descriptions ───────────── */

type FieldType =
  | { t: 'text'; req?: boolean }
  | { t: 'list'; req?: boolean }
  | { t: 'tri'; req?: boolean }
  | { t: 'bool' }
  | { t: 'enum'; opts: readonly string[]; req?: boolean }
  | { t: 'multi'; opts: readonly string[]; req?: boolean }
  | { t: 'node' }
  | { t: 'date'; unknown?: boolean }
  | { t: 'canvasNode' };

export const FORM: Partial<Record<Kind, ReadonlyArray<[string, string, FieldType]>>> = {
  node: [
    ['id', 'id', { t: 'text', req: true }], ['name', 'имя', { t: 'text', req: true }],
    ['kind', 'вид', { t: 'enum', opts: ['entry', 'system', 'data'], req: true }],
    ['entry', 'точка входа', { t: 'enum', opts: ['domain', 'mail', 'messenger', 'vendor', 'form'] }],
    ['valuable', 'ценное', { t: 'multi', opts: ['pii', 'payments', 'cash', 'admin'] }],
    ['critical', 'критичная', { t: 'bool' }], ['mail', 'это почта', { t: 'bool' }], ['mfa', 'MFA', { t: 'tri' }],
    ['env', 'окружение (домен)', { t: 'enum', opts: ['prod', 'test', 'staging', 'other'] }],
    ['live', 'живой (домен)', { t: 'tri' }], ['forgotten', 'забыт (домен)', { t: 'tri' }], ['owner', 'владелец', { t: 'text' }],
    ['updated', 'обновляется', { t: 'tri' }], ['reviewed', 'пересмотр доступа (подрядчик)', { t: 'date', unknown: true }],
    ['mapNode', 'узел процесса', { t: 'canvasNode' }],
  ],
  edge: [
    ['id', 'id', { t: 'text', req: true }], ['from', 'откуда', { t: 'node' }], ['to', 'куда', { t: 'node' }],
    ['via', 'вид', { t: 'enum', opts: ['access', 'data'], req: true }], ['mfa', 'MFA', { t: 'tri', req: true }],
  ],
  server: [['id', 'id', { t: 'text', req: true }], ['name', 'имя', { t: 'text', req: true }], ['provider', 'хостинг', { t: 'text' }], ['owner', 'владелец', { t: 'text' }]],
  repo: [['id', 'id', { t: 'text', req: true }], ['name', 'проект', { t: 'text', req: true }], ['deps', 'зависимости (через запятую)', { t: 'list' }], ['depsTracked', 'зависимости проверяются', { t: 'tri' }]],
  access: [
    ['id', 'id', { t: 'text', req: true }], ['role', 'роль', { t: 'text', req: true }], ['system', 'система', { t: 'node' }],
    ['level', 'уровень', { t: 'enum', opts: ['read', 'write', 'admin'], req: true }], ['mfa', 'MFA', { t: 'tri', req: true }], ['shared', 'общая учётка', { t: 'tri', req: true }],
  ],
  backup: [
    ['id', 'id', { t: 'text', req: true }], ['system', 'чего бэкап', { t: 'node' }], ['location', 'где лежит', { t: 'text', req: true }],
    ['isolated', 'изолирован', { t: 'tri', req: true }], ['restoreTested', 'проверка восстановления', { t: 'date', unknown: true }],
  ],
  secret: [
    ['id', 'id', { t: 'text', req: true }], ['where', 'где действует', { t: 'node' }], ['holders', 'у кого доступ (роли через запятую)', { t: 'list', req: true }],
    ['shared', 'общий', { t: 'tri', req: true }], ['inManager', 'в менеджере паролей', { t: 'tri', req: true }], ['mfa', 'MFA', { t: 'tri', req: true }],
    ['rotated', 'когда меняли', { t: 'date' }], ['exposed', 'засвечен в', { t: 'multi', opts: ['git', 'logs', 'docs', 'chats'], req: true }],
  ],
  ops: [
    ['logging', 'логирование', { t: 'tri', req: true }], ['alerts', 'оповещения', { t: 'tri', req: true }],
    ['incidentPlan', 'план реагирования', { t: 'tri', req: true }], ['phishingTraining', 'обучение фишингу', { t: 'date' }],
  ],
};
export const KIND_TITLE: Partial<Record<Kind, string>> = {
  node: 'Узел карты', edge: 'Ребро (доступ / данные)', server: 'Сервер, хостинг', repo: 'Проект, репозиторий',
  access: 'Доступ «роль × система»', backup: 'Бэкап', secret: 'Секрет — только сведения', ops: 'Логи, оповещения, реагирование, обучение',
};

/** Form draft → model record. Empty optional fields are not written; tri: yes/no/unknown (null). */
export function recordFromForm(kind: Kind, draft: Record<string, string | string[] | boolean>): Record<string, unknown> {
  const out: Record<string, unknown> = kind === 'ops' ? { id: 'ops' } : {};
  for (const [name, , ft] of FORM[kind] ?? []) {
    const v = draft[name];
    switch (ft.t) {
      case 'text': case 'node': case 'canvasNode':
        if (typeof v === 'string' && v.trim() !== '') out[name] = v.trim();
        else if (ft.t === 'text' && ft.req) out[name] = '';
        break;
      case 'enum':
        if (typeof v === 'string' && v !== '') out[name] = v;
        break;
      case 'list':
        if (typeof v === 'string' && v.trim() !== '') out[name] = v.split(',').map((x) => x.trim()).filter((x) => x !== '');
        else if (ft.req) out[name] = [];
        break;
      case 'multi':
        if (Array.isArray(v) && v.length > 0) out[name] = [...v];
        else if (ft.req) out[name] = [];
        break;
      case 'bool':
        if (v === true) out[name] = true;
        break;
      case 'tri':
        if (v === 'yes') out[name] = true;
        else if (v === 'no') out[name] = false;
        else if (v === 'unknown' || ft.req) out[name] = null;
        break;
      case 'date':
        if (v === 'never') out[name] = null;
        else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) out[name] = v;
        else if (!ft.unknown) out[name] = null;
        break;
    }
  }
  return out;
}

/** Model record → form draft ("edit" must not wipe the earlier fields). */
export function formFromRecord(kind: Kind, x: Record<string, unknown>): Record<string, string | string[] | boolean> {
  const out: Record<string, string | string[] | boolean> = {};
  for (const [name, , ft] of FORM[kind] ?? []) {
    const v = x[name];
    if (v === undefined) continue;
    if (ft.t === 'tri') out[name] = v === true ? 'yes' : v === false ? 'no' : 'unknown';
    else if (ft.t === 'date') out[name] = v === null ? 'never' : String(v);
    else if (ft.t === 'list') out[name] = Array.isArray(v) ? v.join(', ') : String(v);
    else if (ft.t === 'multi') out[name] = Array.isArray(v) ? v.map(String) : [];
    else if (ft.t === 'bool') out[name] = v === true;
    else out[name] = String(v);
  }
  return out;
}

function KindForm({ kind, model, stations, onSave, initial }: { kind: Kind; model: CyberModel | null; stations: string[]; onSave: (x: Record<string, unknown>) => boolean; initial?: Record<string, string | string[] | boolean> }): JSX.Element {
  const [draft, setDraft] = useState<Record<string, string | string[] | boolean>>(initial ?? {});
  const set = (k: string, v: string | string[] | boolean): void => setDraft((d) => ({ ...d, [k]: v }));
  const nodes = model?.nodes ?? [];
  return (
    <form className="cyber-form" data-kind={kind} onSubmit={(e) => { e.preventDefault(); if (onSave(recordFromForm(kind, draft))) setDraft({}); }}>
      {(FORM[kind] ?? []).map(([name, label, ft]) => {
        const v = draft[name];
        let input: JSX.Element;
        if (ft.t === 'text' || ft.t === 'list') input = <input value={typeof v === 'string' ? v : ''} onChange={(e) => set(name, e.target.value)} />;
        else if (ft.t === 'bool') input = <input type="checkbox" checked={v === true} onChange={(e) => set(name, e.target.checked)} />;
        else if (ft.t === 'tri') {
          input = (
            <select value={typeof v === 'string' ? v : ''} onChange={(e) => set(name, e.target.value)}>
              {!ft.req && <option value="">—</option>}
              {ft.req && <option value="">не знаем</option>}
              <option value="yes">да</option><option value="no">нет</option>
              {!ft.req && <option value="unknown">не знаем</option>}
            </select>
          );
        } else if (ft.t === 'enum') {
          input = <select value={typeof v === 'string' ? v : ''} onChange={(e) => set(name, e.target.value)}><option value="">—</option>{ft.opts.map((o) => <option key={o} value={o}>{o}</option>)}</select>;
        } else if (ft.t === 'multi') {
          const cur = Array.isArray(v) ? v : [];
          input = <span>{ft.opts.map((o) => <label key={o} className="cyber-form__chk"><input type="checkbox" checked={cur.includes(o)} onChange={(e) => set(name, e.target.checked ? [...cur, o] : cur.filter((x) => x !== o))} /> {o}</label>)}</span>;
        } else if (ft.t === 'node') {
          input = <select value={typeof v === 'string' ? v : ''} onChange={(e) => set(name, e.target.value)}><option value="">—</option>{nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}</select>;
        } else if (ft.t === 'canvasNode') {
          input = <select value={typeof v === 'string' ? v : ''} onChange={(e) => set(name, e.target.value)}><option value="">—</option>{stations.map((s) => <option key={s} value={s}>{s}</option>)}</select>;
        } else {
          const mode = v === 'never' ? 'never' : typeof v === 'string' && v !== '' ? 'date' : '';
          input = (
            <span>
              <select value={mode} onChange={(e) => set(name, e.target.value === 'never' ? 'never' : e.target.value === 'date' ? new Date().toISOString().slice(0, 10) : '')}>
                <option value="">{ft.unknown ? '— не знаем' : '— ни разу'}</option>
                {ft.unknown && <option value="never">ни разу</option>}
                <option value="date">дата</option>
              </select>
              {mode === 'date' && <input type="date" value={typeof v === 'string' ? v : ''} onChange={(e) => set(name, e.target.value)} />}
            </span>
          );
        }
        return <label key={name} className="cyber-form__row"><span>{label}</span>{input}</label>;
      })}
      <button type="submit">Сохранить</button>
    </form>
  );
}

/* ───────────── tab tools ───────────── */

export interface CyberToolsProps {
  input: LayerInput;
  onPut: (kind: Kind, x: Record<string, unknown> | { id: string; delete: true }) => boolean;
  /** into the registry — only findings with FAIR */
  onSendToRegistry?: () => void;
}

function Matrix({ findings }: { findings: CyberFinding[] }): JSX.Element {
  const real = findings.filter((f) => f.severity !== 'question');
  return (
    <table className="cyber-matrix" aria-label="Находки: этап × рубеж">
      <thead><tr><th>этап \ рубеж</th>{LINES.map((l) => <th key={l.id}>{l.name}</th>)}</tr></thead>
      <tbody>
        {STAGES.map((s) => (
          <tr key={s.id}>
            <th>{s.name}</th>
            {LINES.map((l) => {
              const here = real.filter((f) => f.stage === s.id && f.line === l.id);
              const red = here.filter((f) => f.severity === 'red').length;
              return <td key={l.id} data-cell={`${s.id}:${l.id}`} className={red > 0 ? 'cyber-matrix__red' : here.length > 0 ? 'cyber-matrix__warn' : ''}>{here.length === 0 ? '' : red > 0 ? `🔴 ${red}${here.length > red ? ` · 🟡 ${here.length - red}` : ''}` : `🟡 ${here.length}`}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PathLine({ p, model }: { p: AttackPath; model: CyberModel }): JSX.Element {
  const nm = (id: string): string => model.nodes.find((n) => n.id === id)?.name ?? id;
  const weak = model.edges.find((e) => e.id === p.weakest);
  return (
    <li data-path={p.id}>
      {p.nodes.map(nm).join(' → ')}
      <span className="muted"> · шагов {p.edges.length}, без MFA {p.noMfa} · слабейшее звено: {weak === undefined ? p.weakest : `${nm(weak.from)} → ${nm(weak.to)}`}</span>
      {' · '}{p.ale === null ? <span className="t-warn">{NEEDS_FAIR}</span> : <b>{fairCardText(p.ale)}</b>}
    </li>
  );
}

export function CyberToolsView({ input, onPut, onSendToRegistry }: CyberToolsProps): JSX.Element {
  // FAIR is recomputed when the input changes, not on every keystroke in the form
  const { model, findings, paths, error, dropped } = useMemo(() => cyberSafe(input), [input]);
  const reg = useMemo(() => (model === null ? { ready: [], needsFair: [] } : toRegistry(model, findings)), [model, findings]);
  const [kind, setKind] = useState<Kind>('node');
  const [editing, setEditing] = useState<{ kind: Kind; initial: Record<string, string | string[] | boolean>; key: number } | null>(null);
  const [fairError, setFairError] = useState<string | null>(null);
  const [fairTarget, setFairTarget] = useState('');
  const [fair, setFair] = useState<Record<string, string>>({});
  if (error !== null) return <div className="note t-warn">⛔ Данные кибер-слоя: {error}</div>;
  const stations = input.net.stations.map((s) => s.id);
  const answer = (id: string): string => model?.answers.find((a) => a.id === id)?.answer ?? '';
  const num = (k: string): number => (fair[k] === undefined || fair[k]!.trim() === '' ? NaN : Number(fair[k]));
  const saveFair = (): void => {
    const r3 = (p: string) => ({ best: num(`${p}.best`), typical: num(`${p}.typical`), worst: num(`${p}.worst`) });
    // an empty field is not zero (otherwise "estimated" with zero losses)
    const vals = (['tef', 'vuln', 'lm'] as const).flatMap((p) => Object.values(r3(p)));
    if (!vals.every(Number.isFinite)) { setFairError('Заполните все девять чисел: частота, уязвимость, потери — лучший / типичный / худший.'); return; }
    setFairError(null);
    if (onPut('fair', { id: `f-${fairTarget.replace(/[^A-Za-z0-9_.@-]/g, '_')}`, target: fairTarget, fair: { tef: r3('tef'), vuln: r3('vuln'), lm: r3('lm') } })) setFair({});
  };
  return (
    <div className="cyber-tools">
      {dropped.length > 0 && <div className="note t-warn">⚠ Не загружено записей кибер-слоя: {dropped.length} — {redactSecrets(dropped.slice(0, 3).join('; ') + (dropped.length > 3 ? ' …' : ''))}</div>}
      <p className="note muted">Инструмент ничего не сканирует и не атакует. Секреты — только сведения: строку, похожую на ключ или пароль, он не сохранит.</p>

      <details open className="panel">
        <summary><b>Находки</b> — {findings.filter((f) => f.severity === 'red').length} красных, {findings.filter((f) => f.severity === 'warn').length} предупреждений, {findings.filter((f) => f.severity === 'question').length} открытых вопросов</summary>
        <Matrix findings={findings} />
        <ul className="cyber-list">{findings.filter((f) => f.severity !== 'question').map((f) => <FindingLine key={f.id} f={f} model={model} />)}</ul>
        <div className="note">{onSendToRegistry !== undefined && <button type="button" disabled={reg.ready.length === 0} onClick={onSendToRegistry}>В реестр ({reg.ready.length})</button>} С оценкой FAIR: {reg.ready.length}. {reg.needsFair.length > 0 && <span className="t-warn">Без оценки FAIR — {reg.needsFair.length}: {NEEDS_FAIR}.</span>}</div>
        <details><summary>Открытые вопросы ({findings.filter((f) => f.severity === 'question').length})</summary>
          <ul className="cyber-list">{findings.filter((f) => f.severity === 'question').map((f) => <FindingLine key={f.id} f={f} model={model} />)}</ul>
        </details>
      </details>

      <details className="panel">
        <summary><b>Пути атаки</b> — {paths.length}</summary>
        {model !== null && paths.length > 0 ? <ul className="cyber-list">{paths.map((p) => <PathLine key={p.id} p={p} model={model} />)}</ul> : <div className="note muted">Путей от точки входа до ценного нет (или карта не описана).</div>}
      </details>

      <details className="panel">
        <summary><b>Анкета по видам атак</b></summary>
        <table className="cyber-quiz">
          <tbody>
            {ATTACKS.map((q) => (
              <tr key={q.id} data-attack={q.id}>
                <td><b>{q.name}</b><div className="muted">{q.question}</div><div className="muted">Защита: {q.defense}{q.specialist ? ` · ${SPECIALIST_NOTE}` : ''}</div></td>
                <td>
                  <select aria-label={`ответ: ${q.name}`} value={answer(q.id)} onChange={(e) => {
                    const a = e.target.value;
                    if (a === '') { onPut('answer', { id: q.id, delete: true }); return; }
                    const prev = model?.answers.find((x) => x.id === q.id)?.where;
                    onPut('answer', { id: q.id, answer: a, ...(a === 'no' ? { where: prev ?? { kind: 'node', id: '@system' } } : {}) });
                  }}>
                    <option value="">—</option><option value="yes">да</option><option value="no">нет</option><option value="unknown">не знаю</option>
                  </select>
                  {answer(q.id) === 'no' && (
                    <select aria-label={`где: ${q.name}`} value={model?.answers.find((x) => x.id === q.id)?.where?.id ?? ''} onChange={(e) => onPut('answer', { id: q.id, answer: 'no', where: { kind: 'node', id: e.target.value } })}>
                      <option value="@system">система целиком</option>
                      {(model?.nodes ?? []).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>

      <details className="panel">
        <summary><b>Карта и инвентарь</b> — узлов {model?.nodes.length ?? 0}, рёбер {model?.edges.length ?? 0}, секретов {model?.secrets.length ?? 0}</summary>
        <ul className="cyber-inv">
          {model !== null && ([
            ['node', model.nodes], ['edge', model.edges], ['server', model.servers], ['repo', model.repos],
            ['access', model.access], ['backup', model.backups], ['secret', model.secrets], ['ops', model.ops === null ? [] : [model.ops]],
          ] as Array<[Kind, Array<{ id: string; name?: string }>]>).flatMap(([k, xs]) => xs.map((x) => (
            <li key={`${k}:${x.id}`}>{KIND_TITLE[k]}: <b>{x.name ?? x.id}</b> <button type="button" className="icon" title="изменить" onClick={() => { setKind(k); setEditing({ kind: k, initial: formFromRecord(k, x as Record<string, unknown>), key: Date.now() }); }}>✎</button> <button type="button" className="icon" title="удалить" onClick={() => onPut(k, { id: x.id, delete: true })}>✕</button></li>
          )))}
        </ul>
        <label>Добавить или изменить: <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {(Object.keys(FORM) as Kind[]).map((k) => <option key={k} value={k}>{KIND_TITLE[k]}</option>)}
        </select></label>
        <KindForm key={editing !== null && editing.kind === kind ? `${kind}:${editing.key}` : kind} kind={kind} model={model} stations={stations} initial={editing !== null && editing.kind === kind ? editing.initial : undefined} onSave={(x) => { const ok = onPut(kind, x); if (ok) setEditing(null); return ok; }} />
      </details>

      <details className="panel">
        <summary><b>Оценка FAIR</b> — частота × уязвимость × потери, три точки</summary>
        <label>К чему: <select value={fairTarget} onChange={(e) => setFairTarget(e.target.value)}>
          <option value="">—</option>
          {findings.filter((f) => f.severity !== 'question').map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}
          {paths.map((p) => <option key={p.id} value={p.id}>путь: {p.id.slice(5)}</option>)}
        </select></label>
        {(['tef', 'vuln', 'lm'] as const).map((p) => (
          <div key={p} className="cyber-form__row">
            <span>{p === 'tef' ? 'частота событий в год' : p === 'vuln' ? 'уязвимость (доля 0..1)' : 'потери на событие'}</span>
            {(['best', 'typical', 'worst'] as const).map((q) => <input key={q} aria-label={`${p} ${q}`} placeholder={q === 'best' ? 'лучший' : q === 'typical' ? 'типичный' : 'худший'} value={fair[`${p}.${q}`] ?? ''} onChange={(e) => setFair((f) => ({ ...f, [`${p}.${q}`]: e.target.value }))} />)}
          </div>
        ))}
        <button type="button" disabled={fairTarget === ''} onClick={saveFair}>Сохранить оценку</button>
        {fairError !== null && <div className="note t-warn" role="alert">⛔ {fairError}</div>}
      </details>
    </div>
  );
}

export function CyberTools(): JSX.Element {
  const input = useLayerInput();
  const putCyberItem = useSandboxStore((s) => s.putCyberItem);
  const sendCyberToRegistry = useSandboxStore((s) => s.sendCyberToRegistry);
  return <CyberToolsView input={input} onPut={putCyberItem} onSendToRegistry={() => { sendCyberToRegistry(); }} />;
}
