/**
 * The data tab: your own log → model parameters.
 *
 * The block order on screen is deliberate. First — what we understood about the
 * file (column mapping), then — estimates WITH INTERVALS, and the diagnoses stand
 * NEXT to the number, not in the footer: a warning you have to scroll to is not a
 * warning. Unrecognised rows are always shown — the rule is that nothing is lost silently.
 */
import { useEffect, useRef, useState } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import { useStore } from '../store.js';
import {
  parseLog, checkFileSize, ImportError, type ParseLogResult, type TimeUnit, type FieldName,
} from '../logic/import-log.js';
import {
  estimateFromLog, netFromEstimates, InsufficientDataError,
  type LogEstimate, type NodeEstimate,
} from '../logic/estimate-from-log.js';
import {
  staffFromLog, crossDirectionCount, type StaffStats, type StaffMember,
} from '../logic/staff-from-log.js';
import type { Estimate, Diagnosis } from '@ops/analytic';
import { Estimate as Estimate_, RelScaleLegend } from './Interval.js';

const FIELD_TITLES: Record<FieldName, string> = {
  id: 'идентификатор',
  arrival: 'поступление (обязательно)',
  start: 'взято в работу',
  end: 'завершено',
  node: 'узел',
  duration: 'длительность',
  resource: 'исполнитель (кто вёл)',
  cls: 'тип заявки (класс)',
  restored: 'восстановлено (не замер)',
  outcome: 'исход (выполнено / отказ)',
};

const UNIT_TITLES: Record<TimeUnit, string> = { ms: 'миллисекунды', sec: 'секунды', min: 'минуты', hour: 'часы' };

/**
 * A number with an interval. The interval is drawn as geometry (see `Interval.tsx`) —
 * brackets in text carried as much visual weight as a footnote, and the thesis
 * "an estimate without an interval is an invention" was honoured in words only.
 */
function Num({ est, unit = '' }: { est: Estimate | undefined; unit?: string }): JSX.Element {
  if (!est || !Number.isFinite(est.value)) return <span className="muted">— недостаточно данных</span>;
  return <Estimate_ value={est.value} lo={est.ci.lo} hi={est.ci.hi} n={est.n} unit={unit} />;
}

/** Accepts both `Diagnosis` from analytic and `StaffDiagnosis` from the staff block — the shape is shared. */
function DiagnosisRow({ d }: { d: Pick<Diagnosis, 'level' | 'message'> }): JSX.Element {
  // the three levels must DIFFER on screen: while everything that was not "stop" was
  // coloured as a warning, the `ok` level was yellow and the levels did not exist
  const cls = d.level === 'stop' ? 't-crit' : d.level === 'warn' ? 't-warn' : 'muted';
  const sign = d.level === 'stop' ? '⛔' : d.level === 'warn' ? '⚠' : 'ℹ';
  return (
    <div className={`note ${cls}`} style={{ marginTop: 6 }}>
      {sign} {d.message}
    </div>
  );
}

/** Node rows: the quantity with its explanation on the left, the estimate with an interval on the right. */
const NODE_ROWS: Array<{ key: keyof NodeEstimate; label: string; hint: string; unit?: string }> = [
  { key: 'lambda', label: 'λ', hint: 'интенсивность потока', unit: ' /ед.вр.' },
  { key: 'serviceMean', label: 'τ', hint: 'время обслуживания' },
  { key: 'serviceCv', label: 'cv', hint: 'разброс обслуживания' },
  { key: 'leadMean', label: 'W', hint: 'время в системе' },
  { key: 'arrivalCv', label: 'cv вх.', hint: 'разброс входящего потока' },
];

function NodeCard({ n }: { n: NodeEstimate }): JSX.Element {
  return (
    <div className="panel" style={{ marginTop: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
        <b style={{ fontSize: 'var(--t-lead)' }}>{n.node}</b>
        <span className="note muted num">{n.count} заявок</span>
      </div>
      <table className="data">
        <tbody>
          {NODE_ROWS.map((r) => (
            <tr key={r.label}>
              <td style={{ width: 208 }}>
                <b>{r.label}</b> <span className="muted">— {r.hint}</span>
              </td>
              <td>
                <Num est={n[r.key] as Estimate | undefined} unit={r.unit} />
                {r.key === 'serviceMean' && n.serviceMean === undefined && (
                  <span className="note muted"> · нет момента взятия в работу</span>
                )}
              </td>
            </tr>
          ))}
          <tr>
            <td><b>приборов</b> <span className="muted">— наблюдалось</span></td>
            <td>
              {n.observedConcurrency === undefined
                ? <span className="muted">неизвестно</span>
                : <><b className="num">≥ {n.observedConcurrency}</b> <span className="note muted">оценка снизу</span></>}
            </td>
          </tr>
        </tbody>
      </table>
      {n.diagnoses.map((d, i) => <DiagnosisRow key={i} d={d} />)}
    </div>
  );
}

/** Share in percent; "no data" is shown in words, not as zero. */
function Share({ x }: { x: number }): JSX.Element {
  if (!Number.isFinite(x)) return <span className="muted">нет данных</span>;
  return <b className="num">{(x * 100).toFixed(0)}%</b>;
}

function StaffCard({ m }: { m: StaffMember }): JSX.Element {
  const mixed = m.diagnoses.some((d) => d.code === 'multitask-mixed');
  return (
    <div className="panel" style={{ marginTop: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
        <b style={{ fontSize: 'var(--t-lead)' }}>{m.id}</b>
        <span className="note muted num">
          {m.handled} заявок · направлений: {m.nodes.length}
        </span>
      </div>
      <table className="data">
        <tbody>
          <tr>
            {/* the utilisation denominator comes as the FIRST line: without it "busy 1%" reads
                as an idle person, though it is one measured request out of a hundred */}
            <td style={{ width: 260 }}><b>измерено интервалов</b> <span className="muted">— из всех заявок</span></td>
            <td>
              <b className={m.intervals < m.handled ? 'num t-warn' : 'num'}>{m.intervals}</b>
              <span className="muted"> из {m.handled}</span>
              {m.openTickets > 0 && (
                <span className="note t-warn"> · {m.openTickets} не закрыты (конец достроен до конца окна)</span>
              )}
            </td>
          </tr>
          <tr>
            <td style={{ width: 260 }}><b>в руках одновременно</b> <span className="muted">— в среднем / максимум</span></td>
            <td>
              {Number.isFinite(m.meanConcurrentBusy)
                ? <><b className="num">{m.meanConcurrentBusy.toFixed(2)}</b> <span className="muted">/ {m.maxConcurrent}</span></>
                : <span className="muted">нет данных</span>}
            </td>
          </tr>
          <tr>
            <td><b>занят хоть чем-то</b> <span className="muted">— доля окна</span></td>
            <td><Share x={m.busyShare} /></td>
          </tr>
          <tr>
            <td><b>сумма работ</b> <span className="muted">— доля окна, может быть &gt; 100%</span></td>
            <td><Share x={m.workloadShare} /></td>
          </tr>
          <tr>
            <td><b>время с ≥2 делами</b> <span className="muted">— доля занятого</span></td>
            <td><Share x={m.multitaskShare} /></td>
          </tr>
          <tr>
            <td><b>взял, уже имея открытую</b> <span className="muted">— переключения</span></td>
            <td><b className="num">{m.interleavedStarts}</b></td>
          </tr>
        </tbody>
      </table>
      <table className="data" style={{ marginTop: 8 }}>
        <tbody>
          <tr className="muted"><td style={{ width: 260 }}>направление</td><td>заявок</td><td>τ наблюдаемое</td><td>к среднему по узлу</td></tr>
          {m.nodes.map((n) => (
            <tr key={n.node}>
              <td>{n.node}</td>
              <td className="num">{n.handled}</td>
              <td>
                {n.serviceMean
                  ? <>
                      <Num est={n.serviceMean} />
                      {/* the caveat must stand AT THE NUMBER: the diagnosis at the bottom of the card
                          is read after the number has already been taken for working time */}
                      {mixed && <span className="note t-warn"> ⚠ не время работы: смешано с многозадачностью</span>}
                    </>
                  : <span className="muted">
                      {n.withDuration === 0 ? 'нет длительности' : `${n.withDuration} наблюдение — интервал не строится`}
                    </span>}
              </td>
              <td>
                {n.relSpeed === undefined
                  ? <span className="muted">мало наблюдений</span>
                  : <>
                      <b className="num">×{n.relSpeed.toFixed(2)}</b>
                      {n.baseMixed && (
                        <span className="note t-warn"> ⚠ база раздута многозадачностью коллег</span>
                      )}
                    </>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {m.diagnoses.map((d, i) => <DiagnosisRow key={i} d={d} />)}
    </div>
  );
}

function StaffSection({ staff }: { staff: StaffStats }): JSX.Element {
  const cross = crossDirectionCount(staff);
  return (
    <div style={{ marginTop: 28, maxWidth: 880 }}>
      <h3 style={{ marginBottom: 2 }}>Люди</h3>
      <div className="note muted">
        людей: <span className="num">{staff.members.length}</span>
        {' · '}на нескольких направлениях: <span className="num">{cross}</span>
        {' · '}записей с исполнителем: <span className="num">{staff.withResource}</span>
        {staff.withoutResource > 0 && <>{' · '}без исполнителя: <span className="num">{staff.withoutResource}</span></>}
      </div>
      <div className="callout callout--warn" style={{ marginTop: 10 }}>
        <b className="t-warn">⚠ Это не рейтинг сотрудников.</b>
        <div className="note" style={{ marginTop: 4 }}>
          Наблюдаемое время обработки смешано с многозадачностью, составом задач и загрузкой.
          У того, кто ведёт несколько диалогов разом, «время работы» раздуто делением внимания —
          это свойство замера, а не человека. Кадровые выводы по этим числам делать нельзя.
        </div>
      </div>
      {staff.diagnoses.map((d, i) => <DiagnosisRow key={i} d={d} />)}
      {staff.members.length === 0 && (
        <div className="callout callout--crit" style={{ marginTop: 10 }}>
          <b className="t-crit">⛔ Колонка исполнителя найдена, но ни одного имени в ней нет.</b>
          <div className="note" style={{ marginTop: 4 }}>
            Все ячейки пусты — по этому логу нельзя сказать ни кто на скольких направлениях сидит,
            ни сколько дел человек ведёт одновременно.
          </div>
        </div>
      )}
      {staff.members.map((m) => <StaffCard key={m.id} m={m} />)}
    </div>
  );
}

/**
 * Parse warnings (unnamed columns) and records with a multi-line field are shown on screen so that an analyst can
 * inspect them (an unclosed quote that closed at a delimiter is indistinguishable from a multi-line field).
 */
export function ParseNotes({ warnings, multilineLines }: { warnings: readonly string[]; multilineLines: readonly number[] }): JSX.Element {
  return (
    <>
      {warnings.map((w) => (
        <div key={w} className="note t-warn" style={{ marginTop: 8 }}>⚠ {w}</div>
      ))}
      {multilineLines.length > 0 && (
        <div className="note t-warn" style={{ marginTop: 8 }}>
          ⚠ Записей с многострочным полем: <b className="num">{multilineLines.length}</b> — посмотрите их глазами
          (незакрытая кавычка может склеить строки незаметно), строки файла: {multilineLines.slice(0, 50).join(', ')}
          {multilineLines.length > 50 ? ` …и ещё ${multilineLines.length - 50}` : ''}
        </div>
      )}
    </>
  );
}

export function ImportPanel(): JSX.Element {
  const [text, setText] = useState('');
  const [unit, setUnit] = useState<TimeUnit>('sec');
  const [parsed, setParsed] = useState<ParseLogResult | null>(null);
  const [est, setEst] = useState<LogEstimate | null>(null);
  const [staff, setStaff] = useState<StaffStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** a network build refusal is shown AT THE BUTTON; the general `error` is drawn at the top of the panel, thousands of estimate rows above */
  const [buildError, setBuildError] = useState<string | null>(null);
  // scroll to the refusal once when it appears, not on every render (typing in a field does not jerk the screen)
  const buildErrRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (buildError !== null) buildErrRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [buildError]);
  const adoptNet = useSandboxStore((s) => s.adoptNet);
  const setView = useStore((s) => s.setView);

  const run = (src: string, u: TimeUnit): void => {
    setError(null);
    setNote(null);
    setBuildError(null); // the build refusal belonged to the PREVIOUS data
    try {
      const p = parseLog(src, { timeUnit: u });
      setParsed(p);
      const e2 = estimateFromLog(p.records);
      setEst(e2);
      // the window is THE SAME as for the estimates: otherwise utilisation shares would use
      // another denominator and would not agree with λ on the neighbouring card.
      // The column is FOUND — the block must appear even if all cells are empty:
      // otherwise the user sees the performer column mapped in the parse table and
      // does not see that nothing came out of that column
      setStaff(p.mapping.fields.resource !== undefined || p.records.some((r) => r.resource !== undefined)
        ? staffFromLog(p.records, { window: e2.window })
        : null);
    } catch (e) {
      setParsed(null);
      setEst(null);
      setStaff(null);
      setError(e instanceof ImportError ? e.message : `Не удалось разобрать файл: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const onFile = (f: File | undefined): void => {
    if (!f) return;
    setBuildError(null);
    // the size is checked BEFORE reading: otherwise a gigabyte file would first land
    // in the tab's memory and only then be rejected
    const tooBig = checkFileSize(f.size);
    if (tooBig) {
      setParsed(null);
      setEst(null);
      setStaff(null);
      setError(tooBig);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const src = String(reader.result ?? '');
      setText(src.slice(0, 4000)); // only the beginning goes into the field, so that typing does not hang
      run(src, unit);
    };
    // a failed read (no permission, file gone, bad media) must be visible,
    // otherwise the panel just stays silent and looks broken
    reader.onerror = () => {
      setParsed(null);
      setEst(null);
      setStaff(null);
      setError(`Файл не прочитался: ${reader.error?.message ?? 'причина неизвестна'}`);
    };
    reader.readAsText(f, 'utf-8');
  };

  const buildNet = (): void => {
    if (!est) return;
    setBuildError(null);
    try {
      const { net, assumptions } = netFromEstimates(est);
      adoptNet(net, `📥 Сеть собрана по вашим замерам (${est.totalRecords} заявок).`);
      setNote(`Сеть построена и открыта в Конструкторе. Допущения:\n• ${assumptions.join('\n• ')}`);
    } catch (e) {
      setNote(null);
      setBuildError(e instanceof InsufficientDataError ? e.message : String(e));
    }
  };

  return (
    <div style={{ padding: 'var(--sp-5)', overflow: 'auto', height: '100%' }}>
      <h2>📥 Свои данные</h2>
      <p className="lead">
        Загрузите CSV своего лога — по нему считаются λ, τ и cv <b>с доверительными интервалами</b>.
        Нужна как минимум колонка времени поступления. Момент взятия в работу даёт время
        обслуживания; без него известно только время в системе, а это другая величина.
      </p>

      <div className="row" style={{ gap: 12, marginTop: 16, alignItems: 'center', flexWrap: 'wrap' }}>
        <input type="file" accept=".csv,.txt,text/csv" onChange={(e) => onFile(e.target.files?.[0])} />
        <label>
          числовое время в:{' '}
          <select
            value={unit}
            onChange={(e) => {
              const u = e.target.value as TimeUnit;
              setUnit(u);
              if (text.trim() !== '') run(text, u);
            }}
          >
            {(Object.keys(UNIT_TITLES) as TimeUnit[]).map((u) => (
              <option key={u} value={u}>{UNIT_TITLES[u]}</option>
            ))}
          </select>
        </label>
        <button onClick={() => run(text, unit)} disabled={text.trim() === ''}>Разобрать вставленный текст</button>
      </div>

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={'arrival,start,end,node,исполнитель\n0,1,3,ПРИЁМ,Аня\n2,3,6,ПРИЁМ,Борис'}
        spellCheck={false}
        style={{ width: '100%', maxWidth: 880, height: 96, marginTop: 12, fontFamily: 'ui-monospace, monospace' }}
      />

      {error && (
        <div className="callout callout--crit" style={{ marginTop: 12, maxWidth: 880 }}>
          <b className="t-crit">⛔ {error}</b>
        </div>
      )}

      {parsed && (
        <div style={{ marginTop: 24, maxWidth: 880 }}>
          <h3>Что понято из файла</h3>
          <div>
            Метки времени: <b>{parsed.timeMode === 'iso' ? 'ISO-даты' : `числа (${UNIT_TITLES[unit]})`}</b>
            {' · '}строк данных: <b className="num">{parsed.totalRows}</b>
            {' · '}разобрано: <b className="num">{parsed.records.length}</b>
            {parsed.unrecognized.length > 0 && (
              <>{' · '}<span className="t-crit">не разобрано: <b className="num">{parsed.unrecognized.length}</b></span></>
            )}
          </div>
          <table className="data" style={{ marginTop: 12, maxWidth: 520 }}>
            <tbody>
              {(Object.keys(FIELD_TITLES) as FieldName[]).map((f) => {
                const idx = parsed.mapping.fields[f];
                return (
                  <tr key={f}>
                    <td style={{ width: 220 }} className="muted">{FIELD_TITLES[f]}</td>
                    <td>{idx === undefined ? <span className="muted">не найдена</span> : <b>{parsed.header[idx]}</b>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {parsed.mapping.unmapped.length > 0 && (
            <div className="note muted" style={{ marginTop: 8 }}>
              Колонки не использованы: {parsed.mapping.unmapped.map((u) => u.title).join(', ')}
            </div>
          )}
          <ParseNotes warnings={parsed.warnings} multilineLines={parsed.multilineLines} />
        </div>
      )}

      {parsed && parsed.unrecognized.length > 0 && (
        <div className="callout callout--warn" style={{ marginTop: 20, maxWidth: 880 }}>
          <b className="t-warn">⚠ Строки, которые не разобрались ({parsed.unrecognized.length})</b>
          <div className="note muted" style={{ marginTop: 4 }}>
            Они НЕ учтены в оценках. Показаны, чтобы вы решили сами — это мусор или потерянные данные.
          </div>
          <div style={{ maxHeight: 200, overflow: 'auto', marginTop: 8, fontSize: 'var(--t-note)', fontFamily: 'ui-monospace, monospace' }}>
            {parsed.unrecognized.slice(0, 200).map((u) => (
              <div key={u.line} style={{ borderBottom: '1px solid var(--warn-line)', padding: '3px 0' }}>
                стр. {u.line}: {u.reason} — <span className="muted">{u.raw.slice(0, 120)}</span>
              </div>
            ))}
            {parsed.unrecognized.length > 200 && (
              <div className="muted" style={{ paddingTop: 6 }}>…и ещё {parsed.unrecognized.length - 200}</div>
            )}
          </div>
        </div>
      )}

      {est && est.nodes.length > 0 && (
        <div style={{ marginTop: 28, maxWidth: 880 }}>
          <h3 style={{ marginBottom: 2 }}>Параметры вашей системы</h3>
          <div className="note muted">
            окно наблюдения: <span className="num">{(est.window.to - est.window.from).toFixed(1)}</span> ед. времени
          </div>
          <div style={{ marginTop: 4 }}><RelScaleLegend /></div>
          {est.nodes.map((n) => <NodeCard key={n.node} n={n} />)}

          {staff && <StaffSection staff={staff} />}

          <div className="row" style={{ marginTop: 20, gap: 12 }}>
            <button className="primary" onClick={buildNet}>Собрать сеть по этим замерам →</button>
            <button onClick={() => setView('sandbox')}>Открыть Конструктор</button>
          </div>
          {buildError !== null && (
            <div className="note" role="alert" data-build-error ref={buildErrRef}>
              <b className="t-crit">⛔ Сеть не собрана: {buildError}</b>
            </div>
          )}
          {note && (
            <div className="callout" style={{ marginTop: 12, whiteSpace: 'pre-line' }}>{note}</div>
          )}
        </div>
      )}
    </div>
  );
}
