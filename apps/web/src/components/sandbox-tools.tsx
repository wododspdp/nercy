/**
 * SHARED NETWORK TOOLS — for the Constructor and the Designer.
 *
 * Moved out of `SandboxPanel.tsx` (the network tab): the same node list
 * and the same structure-editing buttons are needed by both sections. Two copies
 * would drift apart at the very first edit — the same story as with `NodeVisuals`.
 */
import { createContext, useContext } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import { useStore } from '../store.js';
import { hasForkJoin, makeParallelBlockReason, SANDBOX_SRC, removeStationPlan, type RemoveStationPlan, type RetryConflictChoice, type SandboxNet } from '../logic/sandbox.js';

/**
 * In the STOP phase of a diagnosis (`phase === 'diagnosing'`) the store locks network editing (`netEditBlocked`), while the buttons
 * of the network tab stayed active and silently did nothing. Now they are disabled and say why. Labels
 * (a person's name, a department name, a department from the existing ones) are cosmetic, the store allows them in STOP, so they are not locked.
 */
export const NET_EDIT_LOCK_TITLE = 'до диагноза правка сети закрыта';

/** Override of the lock flag — for the render lock (renderToStaticMarkup does not see the store's `setState`). `null` — take it from the store. */
export const NetEditLockOverride = createContext<boolean | null>(null);

export function useNetEditLocked(): boolean {
  const diagnosing = useStore((s) => s.phase === 'diagnosing');
  const override = useContext(NetEditLockOverride);
  return override ?? diagnosing;
}

/** Props of a network-edit button/field: in STOP — disabled with the lock label, otherwise — its own `disabled` and `title`. */
export function lockAttrs(locked: boolean, disabled = false, title?: string): { disabled: boolean; title?: string } {
  if (locked) return { disabled: true, title: NET_EDIT_LOCK_TITLE };
  return title === undefined ? { disabled } : { disabled, title };
}

/** The explanation line above the network tools in the STOP phase. */
export function NetEditLockNote({ locked }: { locked: boolean }): JSX.Element | null {
  if (!locked) return null;
  return (
    <div className="note t-warn" data-net-edit-lock="" style={{ marginBottom: 6 }}>
      🔒 {NET_EDIT_LOCK_TITLE[0]!.toUpperCase() + NET_EDIT_LOCK_TITLE.slice(1)}: сначала назови причину провала в панели задачи.
      Подписи (имена людей, названия отделов) править можно.
    </div>
  );
}

/** The removal plan text: what is moved, what is lost, where the conflict is. */
export function removePlanText(id: string, plan: RemoveStationPlan): string {
  const parts = [`Удалить «${id}»?`];
  if (plan.carried.length > 0) parts.push(`Переносятся повторы:\n• ${plan.carried.join('\n• ')}`);
  if (plan.lost.length > 0) parts.push(`ТЕРЯЮТСЯ повторы:\n• ${plan.lost.join('\n• ')}`);
  if (plan.conflicts.length > 0) {
    parts.push(`⚠ КОНФЛИКТ — у входа и выхода разные повторы:\n• ${plan.conflicts.map((c) => `${c.from}→${c.to}: вход ${c.incoming}; выход ${c.outgoing}`).join('\n• ')}`);
  }
  return parts.join('\n\n');
}

/**
 * Removing a station shows what happens to the retries; a conflict — loudly and with a choice.
 * `ask` — the confirmation (window.confirm in the browser), a parameter — for checking without a browser.
 */
export function confirmRemove(
  net: SandboxNet,
  id: string,
  remove: (id: string, choice?: RetryConflictChoice) => void,
  ask: (text: string) => boolean = (t) => window.confirm(t),
): void {
  const plan = removeStationPlan(net, id);
  if (plan.carried.length === 0 && plan.lost.length === 0 && plan.conflicts.length === 0) { remove(id); return; }
  const text = removePlanText(id, plan);
  if (plan.conflicts.length === 0) { if (ask(text)) remove(id); return; }
  if (ask(`${text}\n\nOK — оставить повторы ВХОДА. Отмена — перейти к выбору выхода.`)) { remove(id, 'incoming'); return; }
  if (ask(`${text}\n\nOK — оставить повторы ВЫХОДА. Отмена — не удалять.`)) remove(id, 'outgoing');
}

export function NodesPanel(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const selectedId = useSandboxStore((s) => s.selectedId);
  const select = useSandboxStore((s) => s.select);
  const addStation = useSandboxStore((s) => s.addStation);
  const removeStation = useSandboxStore((s) => s.removeStation);
  const addBranch = useSandboxStore((s) => s.addBranch);
  const makeParallel = useSandboxStore((s) => s.makeParallel);
  const unmakeParallel = useSandboxStore((s) => s.unmakeParallel);
  const selStation = net.stations.find((s) => s.id === selectedId);
  const forkJoin = hasForkJoin(net);
  const locked = useNetEditLocked();
  return (
    <div className="panel">
      <NetEditLockNote locked={locked} />
      <h3>Ноды</h3>
      <div className="row">
        <button
          className={selectedId === SANDBOX_SRC ? 'primary' : ''}
          style={{ width: '100%', textAlign: 'left' }}
          onClick={() => select(SANDBOX_SRC)}
        >◍ SRC · λ={net.source.lambda}</button>
      </div>
      {net.stations.map((s) => (
        <div className="row" key={s.id}>
          <button
            className={selectedId === s.id ? 'primary' : ''}
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => select(s.id)}
          >{s.id}{s.label ? ` · ${s.label}` : ''}</button>
        </div>
      ))}
      <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
        <button {...lockAttrs(locked)} onClick={() => addStation(selStation ? selStation.id : null)}>+ станция</button>
        <button {...lockAttrs(locked, !selStation)} onClick={() => selStation && addBranch(selStation.id)}>+ ветка</button>
        <button
          {...lockAttrs(
            locked,
            !selStation || forkJoin || makeParallelBlockReason(net, selStation.id) !== null,
            (selStation && makeParallelBlockReason(net, selStation.id)) ?? 'Ф27: заявка идёт во ВСЕ ветви сразу и ждёт сборки (в отличие от «+ ветка», где уходит в одну из них)',
          )}
          onClick={() => selStation && makeParallel(selStation.id, 2)}
        >⑂ параллельно+сборка</button>
        {forkJoin && (
          <button {...lockAttrs(locked, false, 'убрать барьер, оставить первую ветвь')} onClick={() => unmakeParallel()}>↩ разобрать сборку</button>
        )}
        <button {...lockAttrs(locked, !selStation || net.stations.length <= 1)} onClick={() => selStation && confirmRemove(net, selStation.id, removeStation)}>− удалить</button>
      </div>
      <div className="muted hint" style={{ fontSize: 'var(--t-note)' }}>
        «+ станция» вставляет после выбранной (или перед SINK); «+ ветка» — параллельно выбранной, поток 50/50.
        «⑂ параллельно+сборка» — другое: заявка идёт во ВСЕ ветви одновременно и ждёт самую медленную.
      </div>
    </div>
  );
}
