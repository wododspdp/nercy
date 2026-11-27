/**
 * Б-282 / Б-277 (решено владельцем 24.11): вкладка «Отделы» показателей — «Отделы и мотивация» таблицами.
 *  • отделы: время на проход и ожидание с ДИ, доля прохода, загрузка людей, незаконченные к концу окна;
 *  • передачи между отделами: сколько, ожидание на входе, потери и деньги с ДИ, незаконченные (и сколько уже ждут);
 *  • доход людей и роли: доход роли против источника с ДИ, присутствие, ожидание и его цена, симптомы, вывод —
 *    строкой отчёта, бейдж L041 / L042 (он же — у шагов роли на холсте, `OrgStationBadge`);
 *  • журнал визитов модели CSV — с исполнителем и незаконченными (Б-277).
 * Расчёт — по кнопке, как в панели «Отчёт» (тот же `departmentsAndMotivation`); правка модели или прогон — «устарело».
 * «Без имён» — как панель «Отчёт» (`netAnonymizer`). Числа и тексты — в `logic/org-view.ts`; здесь только разметка.
 */
import { useEffect, useMemo, useState } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import { useOrgStore, ensureOrgSaved, orgCalcFor, orgKey, type OrgCalcState } from '../org-store.js';
import { departmentsAndMotivation } from '../logic/report-sections.js';
import { hasDepartments } from '../logic/departments.js';
import { orgView, stationBadges, badgeShort, visitLogCsv, visitLogCsvAll, type OrgBadge, type OrgView as OrgViewModel } from '../logic/org-view.js';
import { triggerDownload } from '../logic/download.js';

const th = { textAlign: 'left', fontWeight: 500, padding: '2px 6px', whiteSpace: 'nowrap', verticalAlign: 'bottom' } as const;
const td = { padding: '3px 6px', verticalAlign: 'top', borderTop: '1px solid var(--line)' } as const;
const tdn = { ...td, textAlign: 'right', whiteSpace: 'nowrap' } as const;
const table = { width: '100%', borderCollapse: 'collapse', fontSize: 'var(--t-note)', marginTop: 4 } as const;
const scroll = { overflowX: 'auto', marginTop: 4 } as const;

/** Бейдж L041 / L042: код — из линтера (`motivationWarnings`), полный текст — во всплывающей подсказке. */
export function OrgBadgeView({ b }: { b: OrgBadge }): JSX.Element {
  const poorer = b.code.startsWith('L041');
  return (
    <span data-org-badge={b.code} title={b.text}
      style={{
        display: 'inline-block', fontSize: 'var(--t-note)', lineHeight: 1.3, padding: '0 5px', borderRadius: 6, marginRight: 4,
        border: `1px solid ${poorer ? 'var(--warn-line)' : 'var(--line-strong)'}`,
        background: poorer ? 'var(--warn-wash)' : 'var(--surface-sunken)',
        color: poorer ? 'var(--warn-text)' : 'var(--muted)',
      }}>
      {poorer ? '⚠' : '?'} {badgeShort(b.code)}
    </span>
  );
}

export function OrgView({ view, state, hasDeps, anonymize, onToggle, onCompute, onCsv, onCsvAll, reps = null }: {
  view: OrgViewModel | null;
  state: OrgCalcState | 'busy';
  /** в модели заведены отделы */
  hasDeps: boolean;
  anonymize: boolean;
  onToggle: (anonymize: boolean) => void;
  onCompute: () => void;
  onCsv: () => void;
  /** Б-304: журнал всех повторов (колонка «повтор»); нет — кнопки нет */
  onCsvAll?: () => void;
  /** сколько повторов у посчитанного */
  reps?: number | null;
}): JSX.Element {
  const shown = view !== null && (state === 'fresh' || state === 'saved' || state === 'stale');
  return (
    <div className="panel" data-testid="org-panel" data-org-state={state} style={{ marginTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <b>🏢 Отделы и мотивация</b>
        <label className="note"><input type="checkbox" checked={anonymize} onChange={(e) => onToggle(e.target.checked)} /> без имён людей</label>
      </div>
      {!hasDeps
        ? <div className="note muted" style={{ marginTop: 6 }}>В модели нет отделов — заведи их в «🏢 Отделы и доход ролей» (вкладка «Сеть» слева) и отметь отдел у шагов.</div>
        : (
          <div className="row note" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }} data-org-compute={state}>
            <button className={state === 'fresh' ? undefined : 'primary'} disabled={state === 'no-run' || state === 'saved' || state === 'busy'} onClick={onCompute}
              title="прогон с журналом визитов — те же сид, повторы и окно, что у прогона схемы (как раздел «Отделы» в Отчёте)">
              {state === 'busy' ? '⏳ считаю…' : state === 'fresh' || state === 'saved' ? '↻ Пересчитать' : '∑ Посчитать отделы и мотивацию'}
            </button>
            <span className="muted" data-org-note="">
              {state === 'no-run' ? 'сначала прогон схемы'
                : state === 'saved' ? '💾 сохранено: посчитано для этой модели и прогона до перезагрузки; ▶ прогон схемы сверит повторы (другие — «устарело»)'
                : state === 'stale' ? '⚠ модель или прогон изменились — таблицы ниже устарели, пересчитай'
                  : state === 'fresh' ? 'посчитано для текущей модели и прогона'
                    : state === 'busy' ? 'прогон с журналом визитов…'
                      : 'прогон с журналом визитов (секунды) — по кнопке'}
            </span>
          </div>
        )}
      {shown && (
        <div style={state === 'stale' ? { opacity: 0.55 } : undefined} data-org-tables="">
          <div className="sec-title" style={{ marginTop: 10 }}>Отделы</div>
          <div style={scroll}>
            <table style={table} data-org-table="departments">
              <thead>
                <tr className="muted">
                  <th style={th}>отдел</th><th style={th}>шаги</th><th style={th}>люди</th>
                  <th style={{ ...th, textAlign: 'right' }}>на проход, {view.unit}</th>
                  <th style={{ ...th, textAlign: 'right' }}>ожидание</th>
                  <th style={{ ...th, textAlign: 'right' }}>работа</th>
                  <th style={{ ...th, textAlign: 'right' }}>доля прохода</th>
                  <th style={{ ...th, textAlign: 'right' }}>загрузка людей</th>
                  <th style={{ ...th, textAlign: 'right' }} title="визитов шагов отдела, не законченных к концу окна (среднее по повторам); в числа слева не входят">не закончено</th>
                </tr>
              </thead>
              <tbody>
                {view.departments.map((d) => (
                  <tr key={d.id} data-org-dep={d.id}>
                    <td style={td}><b>{d.title}</b></td><td style={td}>{d.steps}</td><td style={td}>{d.people}</td>
                    <td style={tdn}>{d.perPass}</td><td style={tdn}>{d.wait}</td><td style={tdn}>{d.work}</td>
                    <td style={tdn}>{d.share}</td><td style={tdn}>{d.load}</td><td style={tdn}>{d.open}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.outside !== null && <div className="note muted">Вне шагов (дороги, сборка, край окна): {view.outside} времени прохода.</div>}

          <div className="sec-title" style={{ marginTop: 10 }}>Передачи между отделами</div>
          {view.handoffs.length === 0
            ? <div className="note muted">Передач между отделами в окне нет.</div>
            : (
              <div style={scroll}>
                <table style={table} data-org-table="handoffs">
                  <thead>
                    <tr className="muted">
                      <th style={th}>откуда → куда</th>
                      <th style={{ ...th, textAlign: 'right' }}>передач {view.ratePer}</th>
                      <th style={{ ...th, textAlign: 'right' }}>ожидание на входе, {view.unit}</th>
                      <th style={{ ...th, textAlign: 'right' }}>потери, заявко-{view.unit} {view.ratePer}</th>
                      <th style={{ ...th, textAlign: 'right' }}>деньги ожидания {view.ratePer}</th>
                      <th style={{ ...th, textAlign: 'right' }} title="таких передач не закончено к концу окна (среднее по повторам) и сколько они уже прождали — нижняя граница; в числа слева не входят">не закончено</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.handoffs.map((h) => (
                      <tr key={h.key} data-org-handoff={h.key} className={h.top ? 't-warn' : undefined}>
                        <td style={td}>
                          {h.rank !== null && <b title={h.tied ? 'место в топе в пределах шума повторов — от следующего не отличим' : 'стык из топа по потерям'}>⚠ №{h.rank}{h.tied ? ' ≈' : ''} </b>}
                          {h.from} → {h.to}
                        </td>
                        <td style={tdn}>{h.rate}</td><td style={tdn}>{h.entryWait}</td><td style={tdn}>{h.loss}</td>
                        <td style={tdn}>{h.money}</td><td style={tdn}>{h.open}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

          {view.incomes.length > 0 && (
            <>
              <div className="sec-title" style={{ marginTop: 10 }}>Доход людей, в месяц</div>
              <div style={scroll}>
                <table style={table} data-org-table="incomes">
                  <thead>
                    <tr className="muted">
                      <th style={th}>человек</th><th style={th}>роль</th>
                      <th style={{ ...th, textAlign: 'right' }}>доход</th>
                      <th style={{ ...th, textAlign: 'right' }}>оклад с надбавкой</th>
                      <th style={{ ...th, textAlign: 'right' }}>сдельная</th>
                      <th style={th}>чей доход</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.incomes.map((p) => (
                      <tr key={p.id} data-org-income="">
                        <td style={td}>{p.who}</td><td style={td}>{p.role}</td>
                        <td style={tdn}>{p.total}</td><td style={tdn}>{p.fixed}</td><td style={tdn}>{p.piece}</td>
                        <td style={td}>{p.from === 'person' ? 'свой' : 'роли'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {view.roles.length > 0 && (
            <>
              <div className="sec-title" style={{ marginTop: 10 }}>Роли: доход против роли-источника{view.mode === 'hypothesis' ? ' — дохода в модели нет, вывод по симптомам' : ''}</div>
              <div style={scroll}>
                <table style={table} data-org-table="roles">
                  <thead>
                    <tr className="muted">
                      <th style={th}>роль</th><th style={th}>источник</th>
                      <th style={{ ...th, textAlign: 'right' }}>доход роли</th>
                      <th style={{ ...th, textAlign: 'right' }}>доход источника</th>
                      <th style={{ ...th, textAlign: 'right' }}>разница</th>
                      <th style={{ ...th, textAlign: 'right' }}>присутствие</th>
                      <th style={{ ...th, textAlign: 'right' }}>ожидание у роли</th>
                      <th style={{ ...th, textAlign: 'right' }}>его цена в неделю</th>
                      <th style={th}>симптомы</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.roles.map((r) => (
                      <tr key={r.id} data-org-role={r.id} data-verdict={r.verdict}>
                        <td style={td}>{r.badges.map((b) => <OrgBadgeView key={b.code} b={b} />)}<b>{r.title}</b></td>
                        <td style={td}>{r.source}</td>
                        <td style={tdn}>{r.roleIncome}</td><td style={tdn}>{r.sourceIncome}</td><td style={tdn}>{r.gap}</td>
                        <td style={tdn}>{r.presence}</td><td style={tdn}>{r.wait}</td><td style={tdn}>{r.waitMoney}</td>
                        <td style={td}>{r.symptoms}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="note" style={{ margin: '6px 0 0', paddingLeft: 18 }} data-org-role-lines="">
                {view.roles.flatMap((r) => r.lines.map((l, k) => (
                  <li key={`${r.id}:${k}`} className={r.badges.length > 0 && k === 0 ? 't-warn' : undefined}
                    style={l.startsWith('  ') ? { listStyle: 'circle', marginLeft: 14 } : undefined}>{l.trim()}</li>
                )))}
              </ul>
            </>
          )}
          <div className="note muted" style={{ marginTop: 6 }} data-org-method="">Метод: {view.method} [в скобках — 95 % ДИ по повторам]</div>
          <div className="row" style={{ marginTop: 6, gap: 6 }}>
            <button onClick={onCsv} title="журнал визитов модели (первый повтор): заявка, класс, этап, исполнитель, поступление, взято в работу, завершено, незаконченный к концу окна — читается ops log / ops backtest">⤓ Журнал визитов CSV</button>
            {onCsvAll !== undefined && (
              <button onClick={onCsvAll} data-org-csv-all=""
                title="журнал визитов модели ВСЕХ повторов (на них стоят таблицы): первой колонкой номер повтора; из командной строки — ops visits">
                ⤓ все повторы{reps !== null ? ` (${reps})` : ''}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Проводка: стор → вид. Посчитанное — в `useOrgStore` (его же читают бейджи холста и панель «Отчёт»). */
export function OrgPanel(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const result = useSandboxStore((s) => s.result);
  const seed = useSandboxStore((s) => s.seed);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  const live = useOrgStore((s) => s.live);
  const saved = useOrgStore((s) => s.saved);
  useEffect(ensureOrgSaved, []);
  const [anonymize, setAnonymize] = useState(true);
  const [busy, setBusy] = useState(false);
  const run = { seed, warmup, horizon };
  const got = orgCalcFor({ live, saved }, net, run, result);
  const state = busy ? 'busy' : got.state;
  // Б-304: повторов — у посчитанного (на них стоят таблицы), иначе у прогона
  const reps = got.dm?.dep.replications ?? result?.replications ?? null;
  const view = useMemo(
    () => (got.dm == null || got.net === null ? null : orgView(got.net, got.dm.dep, got.dm.mot, { anonymize })),
    [got.dm, got.net, anonymize],
  );
  const compute = async (): Promise<void> => {
    if (result === null) return;
    setBusy(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    try {
      const dm = departmentsAndMotivation(net, { seed, warmup, horizon, replications: result.replications });
      useOrgStore.getState().put(net, orgKey(net, run, result.replications), dm);
    } finally {
      setBusy(false);
    }
  };
  return (
    <OrgView view={view} state={state} hasDeps={hasDepartments(net)} anonymize={anonymize} onToggle={setAnonymize}
      onCompute={() => void compute()}
      onCsv={() => triggerDownload('zhurnal-vizitov.csv', visitLogCsv(net, { seed, warmup, horizon }, { anonymize }))}
      reps={reps}
      onCsvAll={reps === null ? undefined : () => triggerDownload('zhurnal-vizitov-vse-povtory.csv', visitLogCsvAll(net, { seed, warmup, horizon, replications: reps }, { anonymize }))} />
  );
}

/** Бейджи L041 / L042 у шага роли на холсте — только когда расчёт для этой модели и прогона (свежий или сохранённый). */
export function OrgStationBadge({ stationId }: { stationId: string }): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  const result = useSandboxStore((s) => s.result);
  const seed = useSandboxStore((s) => s.seed);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  const live = useOrgStore((s) => s.live);
  const saved = useOrgStore((s) => s.saved);
  useEffect(ensureOrgSaved, []);
  const got = orgCalcFor({ live, saved }, net, { seed, warmup, horizon }, result);
  const map = useMemo(() => (got.dm?.mot == null || got.net === null ? null : stationBadges(got.net, got.dm.mot)), [got.dm, got.net]);
  if (map === null || (got.state !== 'fresh' && got.state !== 'saved')) return null;
  const bs = map.get(stationId);
  if (bs === undefined) return null;
  return <div data-org-station-badges={stationId} style={{ marginTop: 2 }}>{bs.map((b) => <OrgBadgeView key={b.code} b={b} />)}</div>;
}
