/**
 * History of a saved network — the version journal of the "fact" branch (newest first),
 * "what/why/when", tags with a data period, a semantic diff with the previous version,
 * rollback (as a new commit). A draft and a task have no history — and that is said.
 */
import { useEffect, useState } from 'react';
import { useSandboxStore } from '../../sandbox-store.js';
import { commitLogReport, refKey, MAIN_BRANCH, type SemanticDiff, type FieldChange } from '../../logic/versions.js';
import { targetLabel } from '../../logic/layers/system.js';

const show = (x: unknown): string => (x === undefined ? '—' : typeof x === 'string' ? x : JSON.stringify(x));

function ChangeList({ title, items }: { title: string; items: FieldChange[] }): JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <div><b>{title}</b>
      <ul className="history__list">
        {items.map((c, i) => <li key={i}>{targetLabel(c.id)} · {c.field}: {show(c.from)} → {show(c.to)}</li>)}
      </ul>
    </div>
  );
}

export function DiffView({ diff }: { diff: SemanticDiff }): JSX.Element {
  if (diff.empty) return <div className="note muted">Модель не изменилась.</div>;
  const set = (title: string, x: { added: string[]; removed: string[]; changed: FieldChange[] }): JSX.Element => (
    <>
      {x.added.length > 0 && <div><b>{title}: добавлены</b> {x.added.join(', ')}</div>}
      {x.removed.length > 0 && <div><b>{title}: удалены</b> {x.removed.join(', ')}</div>}
      <ChangeList title={`${title}: изменены`} items={x.changed} />
    </>
  );
  return (
    <div className="history__diff" style={{ fontSize: 'var(--t-note)' }}>
      {set('Узлы', diff.nodes)}
      {set('Рёбра', diff.edges)}
      <ChangeList title="Источник" items={diff.source} />
      {set('Люди', diff.people)}
      <ChangeList title="Прочее (правила, происхождение…)" items={diff.other} />
      {set('Переменные', diff.variables)}
      <ChangeList title="Значения" items={diff.values} />
      <ChangeList title="Цифры (вычисленные переменные)" items={diff.figures} />
    </div>
  );
}

export function HistoryView(): JSX.Element {
  const systemId = useSandboxStore((s) => s.systemId);
  const history = useSandboxStore((s) => s.history);
  const refresh = useSandboxStore((s) => s.refreshHistory);
  const rollbackTo = useSandboxStore((s) => s.rollbackTo);
  const tagVersion = useSandboxStore((s) => s.tagVersion);
  const diffVersions = useSandboxStore((s) => s.diffVersions);
  const [open, setOpen] = useState<{ id: string; diff: SemanticDiff | string } | null>(null);
  const [tag, setTag] = useState({ name: '', from: '', to: '' });

  useEffect(() => { void refresh(); }, [systemId, refresh]);

  if (!systemId.startsWith('net:')) {
    return <div className="note muted">История версий — у сохранённой сети: дай имя и нажми 💾.</div>;
  }
  if (history === null || history.systemId !== systemId) return <div className="note muted">История загружается…</div>;
  // "all or nothing" → local: a hole in the history — the journal up to it + a loud break line
  const { log, broken } = commitLogReport(history.commits, history.refs.find((r) => r.key === refKey(systemId, 'branch', MAIN_BRANCH))?.commit);
  const brokenNote = broken === null ? null : <div className="note t-crit" data-testid="history-broken">⛔ История обрывается: {broken}</div>;
  if (log.length === 0) return brokenNote ?? <div className="note muted">Версий пока нет.</div>;
  const tags = history.refs.filter((r) => r.kind === 'tag');

  return (
    <div className="history" data-testid="history">
      {brokenNote}
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>Ветка «{MAIN_BRANCH}» · версий: {log.length}</div>
      {log.map((c, i) => {
        const parent = log[i + 1];
        const cTags = tags.filter((t) => t.commit === c.id);
        return (
          <div key={c.id} className="history__row" data-commit={c.id} style={{ borderTop: '1px solid var(--line)', padding: '4px 0', fontSize: 'var(--t-note)' }}>
            <div>
              <b>{c.why === '' ? <span className="t-warn">без «зачем»</span> : c.why}</b>
              {cTags.map((t) => <span key={t.key} className="chip" title={t.period ? `данные ${t.period.from} … ${t.period.to}` : ''}> 🏷 {t.name}{t.period ? ` (${t.period.from}…${t.period.to})` : ''}</span>)}
            </div>
            <div className="muted">{new Date(c.ts).toLocaleString('ru-RU')} · {c.what}</div>
            <div className="row">
              {parent !== undefined && (
                <button onClick={() => {
                  if (open?.id === c.id) { setOpen(null); return; }
                  diffVersions(parent.id, c.id)
                    .then((d) => setOpen({ id: c.id, diff: d }))
                    .catch((e: unknown) => setOpen({ id: c.id, diff: `⛔ ${e instanceof Error ? e.message : String(e)}` }));
                }}>Δ с предыдущей</button>
              )}
              {i > 0 && <button title="новая версия со снимком этой — история не переписывается" onClick={() => void rollbackTo(c.id)}>↶ вернуть эту</button>}
              <button onClick={() => {
                // one date of two — not a silent "no period"
                if ((tag.from === '') !== (tag.to === '')) { useSandboxStore.setState({ message: '⚠ Метка: период данных — обе даты или ни одной.' }); return; }
                void tagVersion(c.id, tag.name, tag.from !== '' ? { from: tag.from, to: tag.to } : undefined);
              }}>🏷</button>
            </div>
            {open?.id === c.id && (typeof open.diff === 'string' ? <div className="note t-crit">{open.diff}</div> : <DiffView diff={open.diff} />)}
          </div>
        );
      })}
      <div className="row" style={{ fontSize: 'var(--t-note)' }}>
        <span>метка для 🏷:</span>
        <input placeholder="диагноз v1" value={tag.name} onChange={(e) => setTag({ ...tag, name: e.target.value })} style={{ width: 90 }} />
        <span>данные с</span><input type="date" value={tag.from} onChange={(e) => setTag({ ...tag, from: e.target.value })} />
        <span>по</span><input type="date" value={tag.to} onChange={(e) => setTag({ ...tag, to: e.target.value })} />
      </div>
    </div>
  );
}
