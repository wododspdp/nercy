/**
 * П3 — РЕДАКТОРЫ МЕХАНИЗМОВ В ОКНЕ «СХЕМА». Раньше механизмы У5–У12 жили только в JSON и командах
 * `pnpm ops …`; здесь их правят в инспекторе и нижней панели — короткими строками для фаундера, а не
 * формами из десятков полей. Разбор строк — чистые функции `logic/mechanisms-edit.ts` (тесты);
 * виды — на пропсах (SSR-тесты), обёртки — над действиями хранилища (с откатом и проверкой схемы).
 *
 *  - связь: своя доля у типа заявки, окна времени, метка пути и последствие (У5, У8, У9);
 *  - шаг из общих людей: режим раздачи работы (У7) и доступность каждого человека — строки смен,
 *    вероятность «на месте», «по звонку», связность (У6);
 *  - схема: цели калибровки (У11), цены находок (У12), рычаги и цель оптимизации; итоги прогона —
 *    деньги по находкам и время прохода по типам заявок.
 */
import { useState, type JSX } from 'react';
import { useSandboxStore } from '../../sandbox-store.js';
import type { SandboxEdge, SandboxNet, SandboxResource, SandboxStation } from '../../logic/sandbox.js';
import {
  formatWindows, parseWindows, staffingSummary,
  parseTargetLine, numIn, editCosts, applyShiftText, blockChoiceError, changePeriod, sameWhen, UNIT_PER_WEEK, type CostField,
} from '../../logic/mechanisms-edit.js';
import { parseLevers } from '../../logic/optimize.js';
import { REF_LINK } from '../../logic/ref-links.js';
import { parseShare, retryText, readRetryForm } from '../../logic/rework.js';
import { unitShort } from '../../logic/plain-words.js';
import { reworkTargets } from '../../logic/loops.js';
import { RefLink } from '../RefLink.js';

const NL = String.fromCharCode(10);
const msg = (x: unknown) => (x instanceof Error ? x.message : String(x));

/* ── связь ─────────────────────────────────────────────────────────────── */

export function EdgeMechanismsView({ from, to, edges, classIds, tags, onPatch }: {
  from: string;
  to: string;
  edges: Array<{ index: number; edge: SandboxEdge }>;
  classIds: string[];
  /** метки, которые ставят рёбра схемы (для последствий) */
  tags: string[];
  onPatch: (index: number, patch: Partial<SandboxEdge>) => void;
}): JSX.Element {
  const [err, setErr] = useState<string>('');
  return (
    <details className="panel dsec" data-sec="edge-mech" open>
      <summary><b>Правила связи</b> <span className="muted">{from} → {to}</span></summary>
      {edges.map(({ index, edge }) => (
        // ревью-2 П3: ключ — сама связь, а не номер: иначе React переносил состояние полей с одной связи на другую
        <div key={`${from}>${to}#${index}`} className="mech" data-edge={index}>
          {edges.length > 1 && <div className="muted">ребро {index + 1}</div>}
          <div className="mech__row">
            <span>общая доля</span><b>{Math.round(edge.prob * 100)}%</b>
          </div>
          {classIds.length > 0 && (
            <div className="mech__row" data-mech="probByClass">
              <span title="доля этого ребра для заявок типа — вместо общей (пусто = общая)">доля по типу <RefLink id={REF_LINK.classShare} /></span>
              {classIds.map((c) => (
                <label key={c} className="mech__cell">{c}
                  <input aria-label={`доля типа ${c}`} defaultValue={edge.probByClass?.[c] ?? ''} key={`${c}${edge.probByClass?.[c] ?? ''}`} placeholder="—"
                    onBlur={(e) => {
                      try {
                        const v = numIn(e.target.value, `доля типа ${c}`);
                        const next = { ...(edge.probByClass ?? {}) };
                        setErr('');
                        if (v === edge.probByClass?.[c]) return; // ревью-2 П3: без правки — без патча (не сбрасывать прогон)
                        if (v === undefined) delete next[c]; else next[c] = v;
                        onPatch(index, { probByClass: Object.keys(next).length > 0 ? next : undefined });
                      } catch (x) { setErr(msg(x)); }
                    }} />
                </label>
              ))}
            </div>
          )}
          {/* ревью-3 П3: БЕЗ ключа по окнам — пересоздание строки на каждой правке съедало выбор цикла и фокус */}
          <EdgeWhenRow edge={edge} onWhen={(w) => onPatch(index, { when: w })} onErr={setErr} />
          <div className="mech__row" data-mech="tag">
            <span title="проход по ребру ставит заявке метку пути — например «без акта»">метка пути</span>
            <input aria-label="метка пути" placeholder="нет" defaultValue={edge.tag ?? ''} key={`t${edge.tag ?? ''}`}
              onBlur={(e) => { const t = e.target.value.trim(); const tag = t === '' ? undefined : t; if (tag !== edge.tag) onPatch(index, { tag }); }} />
          </div>
          {tags.length > 0 && (
            <div className="mech__row" data-mech="probByTag">
              <span title="доля этого ребра для заявок с меткой — последствие пропуска шага">если метка</span>
              {tags.map((t) => (
                <label key={t} className="mech__cell">{t}
                  <input aria-label={`доля при метке ${t}`} defaultValue={edge.probByTag?.[t] ?? ''} key={`${t}${edge.probByTag?.[t] ?? ''}`} placeholder="—"
                    onBlur={(e) => {
                      try {
                        const v = numIn(e.target.value, `доля при метке ${t}`);
                        const next = { ...(edge.probByTag ?? {}) };
                        setErr('');
                        if (v === edge.probByTag?.[t]) return; // ревью-2 П3: без правки — без патча
                        if (v === undefined) delete next[t]; else next[t] = v;
                        onPatch(index, { probByTag: Object.keys(next).length > 0 ? next : undefined });
                      } catch (x) { setErr(msg(x)); }
                    }} />
                </label>
              ))}
            </div>
          )}
        </div>
      ))}
      {err !== '' && <div className="mech__err" role="alert">⛔ {err}</div>}
    </details>
  );
}

/**
 * Окна времени связи. Ревью П3: цикл держим в состоянии — выбор «неделя» до ввода окон не терялся бы
 * (раньше окна молча сохранялись с циклом 24), а смена цикла у заданных окон перепроверяет их под новый цикл.
 */
function EdgeWhenRow({ edge, onWhen, onErr }: { edge: SandboxEdge; onWhen: (w: SandboxEdge['when']) => void; onErr: (m: string) => void }): JSX.Element {
  // ревью-3 П3: окна заданы — цикл берётся ИЗ СЕТИ (откат и внешняя правка видны сразу); окон нет — черновой выбор строки
  const [draft, setDraft] = useState<number>(24);
  const period = edge.when?.period ?? draft;
  const setPeriod = setDraft;
  return (
    <div className="mech__row" data-mech="when">
      <span title="ребро открыто только в эти часы (22-6 — через полночь)">окна времени</span>
      <select aria-label="цикл окон" value={String(period)}
        onChange={(e) => {
          const p = Number(e.target.value);
          if (edge.when !== undefined) {
            // ревью-2 П3: окна ПЕРЕВОДЯТСЯ в новый цикл (сутки → неделя: каждый день), а не перечитываются как есть
            try { onWhen({ period: p, windows: changePeriod(edge.when.windows, edge.when.period, p) }); onErr(''); }
            catch (x) { onErr(msg(x)); return; }
          }
          setPeriod(p);
        }}>
        <option value="24">сутки</option>
        <option value="168">неделя</option>
      </select>
      <input aria-label="окна времени" placeholder="всегда" defaultValue={edge.when !== undefined ? formatWindows(edge.when.windows) : ''} key={`w${JSON.stringify(edge.when)}`}
        onBlur={(e) => {
          const t = e.target.value.trim();
          if (t === '') { onErr(''); if (edge.when !== undefined) onWhen(undefined); return; }
          try {
            const w = { period, windows: parseWindows(t, period) };
            onErr('');
            if (!sameWhen(w, edge.when)) onWhen(w); // ревью-2 П3: без правки — без патча
          } catch (x) { onErr(msg(x)); }
        }} />
    </div>
  );
}

export function EdgeMechanisms({ from, to }: { from: string; to: string }): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  const setEdge = useSandboxStore((s) => s.setEdge);
  const st = net.stations.find((s) => s.id === from);
  if (st === undefined) return null;
  const edges = st.out.map((edge, index) => ({ index, edge })).filter((x) => x.edge.to === to);
  if (edges.length === 0) return null;
  const tags = [...new Set(net.stations.flatMap((s) => s.out.map((e) => e.tag)).filter((x): x is string => x !== undefined))];
  return <EdgeMechanismsView from={from} to={to} edges={edges} classIds={(net.source.classes ?? []).map((c) => c.id)} tags={tags} onPatch={(i, p) => setEdge(from, i, p)} />;
}

/* ── шаг из общих людей: раздача работы и доступность ─────────────────── */

export function StationPeopleView({ station, people, onDispatch, onShift, onBlock }: {
  station: SandboxStation;
  people: SandboxResource[];
  onDispatch: (d: SandboxStation['dispatch']) => void;
  onShift: (resourceId: string, staffing: SandboxResource['staffing'], dropBlock?: boolean) => void;
  onBlock: (resourceId: string, block: number | undefined) => void;
}): JSX.Element {
  const [err, setErr] = useState('');
  const d = station.dispatch;
  const mode = d?.mode ?? 'any';
  return (
    <details className="panel dsec" data-sec="people-mech">
      <summary><b>Люди шага</b> <span className="muted">{people.length} чел. · {mode === 'any' ? 'любой свободный' : mode === 'priority' ? 'по списку' : mode === 'weighted' ? 'случайный по весам' : mode === 'idle' ? 'дольше всех без работы' : 'ждать своего'}</span></summary>
      <div className="mech__row" data-mech="dispatch">
        <span title="как работа шага делится между людьми">раздача работы <RefLink id={REF_LINK.dispatch} /></span>
        <select aria-label="раздача работы" value={mode}
          onChange={(e) => {
            const m = e.target.value;
            if (m === 'any') onDispatch(undefined);
            else if (m === 'priority') onDispatch({ mode: 'priority', order: people.map((p) => p.id) });
            else if (m === 'weighted') onDispatch({ mode: 'weighted', weights: Object.fromEntries(people.map((p) => [p.id, 1])) });
            else if (m === 'idle') onDispatch({ mode: 'idle' }); // U2-П2 (Б-505)
            else onDispatch({ mode: 'owner', shares: Object.fromEntries(people.map((p) => [p.id, 1])) });
          }}>
          <option value="any">любой свободный</option>
          <option value="priority">по списку приоритета</option>
          <option value="owner">ждать своего человека</option>
          <option value="weighted">случайный свободный по весам</option>
          <option value="idle">дольше всех без работы</option>
        </select>
      </div>
      {d?.mode === 'priority' && (
        <div className="mech__row">
          <span>порядок</span>
          <input aria-label="порядок людей" defaultValue={d.order.join(', ')} key={d.order.join()}
            onBlur={(e) => {
              const order = e.target.value.split(',').map((x) => x.trim()).filter((x) => x !== '');
              if (order.join(NL) !== d.order.join(NL)) onDispatch({ mode: 'priority', order }); // ревью-2 П3: без правки — без патча
            }} />
        </div>
      )}
      {d?.mode === 'owner' && (
        <div className="mech__row">
          <span title="доля заявок, закреплённых за человеком">доли</span>
          {people.map((p) => (
            <label key={p.id} className="mech__cell">{p.label ?? p.id}
              <input aria-label={`доля ${p.id}`} defaultValue={d.shares[p.id] ?? 0} key={`${p.id}${d.shares[p.id] ?? 0}`}
                onBlur={(e) => {
                  try {
                    const v = numIn(e.target.value, `доля ${p.id}`) ?? 0;
                    setErr('');
                    if (v !== (d.shares[p.id] ?? 0)) onDispatch({ mode: 'owner', shares: { ...d.shares, [p.id]: v } }); // ревью-2 П3: без правки — без патча
                  }
                  catch (x) { setErr(msg(x)); }
                }} />
            </label>
          ))}
        </div>
      )}
      {d?.mode === 'weighted' && (
        <div className="mech__row" data-mech="weights">
          <span title="из свободных человек берётся с вероятностью вес / сумма весов свободных; вес 0 — только если больше никого свободного нет">веса</span>
          {people.map((p) => (
            <label key={p.id} className="mech__cell">{p.label ?? p.id}
              <input aria-label={`вес ${p.id}`} defaultValue={d.weights[p.id] ?? 1} key={`${p.id}${d.weights[p.id] ?? 1}`}
                onBlur={(e) => {
                  try {
                    const v = numIn(e.target.value, `вес ${p.id}`) ?? 1;
                    setErr('');
                    if (v !== (d.weights[p.id] ?? 1)) onDispatch({ ...d, weights: { ...d.weights, [p.id]: v } }); // без правки — без патча
                  }
                  catch (x) { setErr(msg(x)); }
                }} />
            </label>
          ))}
        </div>
      )}
      {people.map((p) => (
        <PersonAvailabilityView key={p.id} person={p} onErr={setErr}
          onShift={(st, drop) => onShift(p.id, st, drop)} onBlock={(b) => onBlock(p.id, b)} />
      ))}
      {err !== '' && <div className="mech__err" role="alert">⛔ {err}</div>}
      {/* ревью С4: ссылки — в строке без класса hint (выключатель подсказок прятал единственный вход в эти карточки) */}
      <div className="mech__row" data-mech="refs">
        <span>в Справочнике</span>
        <span><RefLink id={REF_LINK.shifts}>смены</RefLink> · <RefLink id={REF_LINK.presence}>«на месте»</RefLink> · <RefLink id={REF_LINK.onCall}>«по звонку»</RefLink></span>
      </div>
      <div className="note muted hint">Строки смен: «будни 9-18 на месте 0.8», «все 18-23 по звонку 30», «выходные 0-24 нет». Позднее правило главнее.</div>
    </details>
  );
}

function PersonAvailabilityView({ person, onShift, onBlock, onErr }: {
  person: SandboxResource;
  onShift: (st: SandboxResource['staffing'], dropBlock: boolean) => void;
  onBlock: (b: number | undefined) => void;
  onErr: (m: string) => void;
}): JSX.Element {
  return (
    <div className="mech" data-person={person.id}>
      <div className="mech__row"><b>{person.label ?? person.id}</b><span className="muted" data-mech="summary">{staffingSummary(person)}</span></div>
      {/* ревью П3 (HIGH): строки ЗАМЕНЯЮТ всё расписание — сказано в подсказке; пустое поле ничего не меняет */}
      <textarea aria-label={`смены ${person.id}`} rows={2} placeholder="новое расписание: будни 9-18 на месте (заменит текущее)" defaultValue=""
        onBlur={(e) => {
          try {
            // ревью П3 (HIGH): связность без вероятности «на месте» ядро отвергает — applyShiftText снимает её вместе с правкой
            const r = applyShiftText(person, e.target.value);
            if (r === null) return;
            // ревью-2 П3: расписание и снятие связности — ОДНА правка (одна запись отмены; откат не даёт невалидную сеть)
            onShift(r.staffing, r.dropBlock);
            onErr(r.note ?? '');
            e.target.value = '';
          } catch (x) { onErr(`${person.id}: ${msg(x)}`); }
        }} />
      <div className="mech__row" data-mech="block">
        <span title="решение «вышел ли» — раз на блок: «не вышел сегодня», а не заново на каждой ступени смены">связность <RefLink id={REF_LINK.presenceBlock} /></span>
        <select aria-label={`связность ${person.id}`} value={person.presenceBlock === undefined ? '' : String(person.presenceBlock)}
          onChange={(e) => {
            const b = e.target.value === '' ? undefined : Number(e.target.value);
            const bad = blockChoiceError(person, b);
            if (bad !== undefined) { onErr(bad); return; }
            onErr('');
            onBlock(b);
          }}>
          <option value="">каждый шаг расписания</option>
          <option value="24">раз в сутки</option>
          <option value="12">раз в 12 ч</option>
        </select>
      </div>
    </div>
  );
}

export function StationPeople({ nodeId }: { nodeId: string }): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  const updateStation = useSandboxStore((s) => s.updateStation);
  const setResourceShift = useSandboxStore((s) => s.setResourceShift);
  const setResourceBlock = useSandboxStore((s) => s.setResourceBlock);
  const st = net.stations.find((s) => s.id === nodeId);
  if (st === undefined || st.staffedBy !== 'pool') return null;
  const people = (net.resources ?? []).filter((r) => r.skills[nodeId] !== undefined);
  return <StationPeopleView station={st} people={people} onDispatch={(d) => updateStation(nodeId, { dispatch: d })} onShift={setResourceShift} onBlock={setResourceBlock} />;
}

/* ── схема: цели, цены, рычаги; итоги ─────────────────────────────────── */

/**
 * Ревью UX (В2): цена в поле — за ЕДИНИЦУ модельного времени. При «единица = минута» подпись «час ожидания» заставляла
 * вписать цену часа, и деньги в неделю выходили в 60 раз больше. Подпись следует за выбранной единицей.
 */
export function unitPriceLabel(unitsPerWeek: number | undefined): string {
  switch (unitsPerWeek) {
    case 10080: return 'минута ожидания';
    case 7: return 'день ожидания';
    case undefined: case 168: return 'час ожидания';
    default: return 'единица времени ожидания';
  }
}

export function NetMechanismsView({ net, onPatch, result }: {
  net: SandboxNet;
  onPatch: (p: Partial<Pick<SandboxNet, 'calibration' | 'costs' | 'levers' | 'optimize'>>) => void;
  result: { money?: { currency: string; total: { perWeek: number; lo: number; hi: number }; lines: Array<{ kind: string; subject: string; perWeek: number; byCause?: Record<string, number> }>; notes: string[] }; leadByClass?: Array<{ id: string; p50: number; p95: number }> } | null;
}): JSX.Element {
  const [err, setErr] = useState('');
  const guard = (f: () => void) => { try { f(); setErr(''); } catch (x) { setErr(x instanceof Error ? x.message : String(x)); } };
  const c = net.costs;
  /** пустые цены = цен нет (иначе «деньги» считались бы по пустому объекту) */
  const edit = (f: CostField, raw: string) => guard(() => { const next = editCosts(c, f, raw); if (next !== null) onPatch({ costs: next }); });
  const f1 = (x: number) => (Number.isFinite(x) ? x.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—');
  const f0 = (x: number) => (Number.isFinite(x) ? Math.round(x).toLocaleString('ru-RU') : '—');
  const CAUSE: Record<string, string> = { offShift: 'нет в смене', busy: 'все заняты', blocked: 'заблокировано', other: 'прочее', asset: 'ждут место/прибор' };
  return (
    <div className="mech-net">
      <section data-sec="calibration">
        <div className="sec-title">Цели калибровки (замеры) <RefLink id={REF_LINK.calibration} /></div>
        <textarea aria-label="цели калибровки" rows={3} placeholder="SENIOR.wq = 10 ± 2 (журнал)" key={JSON.stringify(net.calibration)}
          defaultValue={(net.calibration ?? []).map((t) => `${t.metric} = ${t.target}${t.tol !== undefined ? ` ± ${t.tol}` : ''}${t.source !== undefined ? ` (${t.source})` : ''}`).join('\n')}
          onBlur={(e) => guard(() => {
            const lines = e.target.value.split('\n').map((x) => x.trim()).filter((x) => x !== '');
            onPatch({ calibration: lines.length > 0 ? lines.map(parseTargetLine) : undefined });
          })} />
        <div className="note muted hint">Подгоняются только допущения с вилкой: <code>pnpm ops calibrate</code>.</div>
      </section>
      <section data-sec="costs">
        <div className="sec-title">Цены находок</div>
        <div className="mech__row">
          {/* ревью П3: пустое поле снимает значение (а не оставляет старое под пустым полем); мусор — ошибка; без правки — без патча */}
          {/* UX-аудит 06.11: единица модельного времени — от неё «ч / мин / дн» в сводке и «в неделю» в деньгах */}
          <label className="mech__cell">единица времени
            <select aria-label="единица времени" value={Object.entries(UNIT_PER_WEEK).find(([, v]) => v === c?.unitsPerWeek)?.[0] ?? (c?.unitsPerWeek !== undefined ? 'other' : '')}
              onChange={(e) => { if (e.target.value !== 'other') guard(() => { const next = editCosts(c, 'unit', e.target.value); if (next !== null) onPatch({ costs: next }); }); }}>
              <option value="">не задана</option>
              <option value="мин">минута</option>
              <option value="ч">час</option>
              <option value="дн">день</option>
              {c?.unitsPerWeek !== undefined && !Object.values(UNIT_PER_WEEK).includes(c.unitsPerWeek) && <option value="other" disabled>{c.unitsPerWeek} в неделе</option>}
            </select>
          </label>
          <label className="mech__cell">валюта <input aria-label="валюта" defaultValue={c?.currency ?? ''} key={`cur${c?.currency ?? ''}`} onBlur={(e) => edit('currency', e.target.value)} /></label>
          <label className="mech__cell">{unitPriceLabel(c?.unitsPerWeek)} <input aria-label="цена часа ожидания" defaultValue={c?.waitPerHour?.['*'] ?? ''} key={`w${c?.waitPerHour?.['*'] ?? ''}`} onBlur={(e) => edit('wait', e.target.value)} /></label><RefLink id={REF_LINK.waitPrice} />
          <label className="mech__cell">потеря заявки <input aria-label="цена потери" defaultValue={c?.perLost ?? ''} key={`l${c?.perLost ?? ''}`} onBlur={(e) => edit('lost', e.target.value)} /></label><RefLink id={REF_LINK.lostPrice} />
        </div>
        <textarea aria-label="цена метки" rows={2} placeholder="без акта = 40" key={JSON.stringify(c?.perTag)}
          defaultValue={Object.entries(c?.perTag ?? {}).map(([k, v]) => `${k} = ${v}`).join(NL)}
          onBlur={(e) => edit('perTag', e.target.value)} />
      </section>
      <section data-sec="levers">
        <div className="sec-title">Рычаги оптимизации</div>
        <textarea aria-label="рычаги" rows={4} className="mono" key={JSON.stringify(net.levers)}
          placeholder='[{"id":"второй","cost":100,"ops":[{"set":"S.servers","value":2}]}]'
          defaultValue={net.levers !== undefined ? JSON.stringify(net.levers, null, 1) : ''}
          onBlur={(e) => guard(() => {
            const t = e.target.value.trim();
            if (t === '') { onPatch({ levers: undefined }); return; }
            let raw: unknown;
            try { raw = JSON.parse(t); } catch { throw new Error('рычаги — не JSON'); }
            const w: string[] = [];
            const lv = parseLevers(raw, w);
            if (w.length > 0) throw new Error(w.join('; '));
            onPatch({ levers: lv });
          })} />
        <div className="mech__row">
          <label className="mech__cell">цель
            <select aria-label="цель оптимизации" value={net.optimize?.objective ?? 'leadP95'} onChange={(e) => onPatch({ optimize: { ...(net.optimize ?? {}), objective: e.target.value } })}>
              <option value="leadP95">p95 прохода</option>
              <option value="leadP50">медиана прохода</option>
              <option value="money">деньги находок</option>
            </select>
          </label>
          <label className="mech__cell">бюджет/нед <input aria-label="бюджет оптимизации" defaultValue={net.optimize?.budget ?? ''} key={`b${net.optimize?.budget ?? ''}`}
            onBlur={(e) => guard(() => {
              const v = numIn(e.target.value, 'бюджет');
              if (v === net.optimize?.budget) return; // ревью П3: пустой blur не создаёт optimize и не сбрасывает прогон
              const { budget: _b, ...rest } = net.optimize ?? { objective: 'leadP95' };
              onPatch({ optimize: v !== undefined ? { ...rest, budget: v } : rest });
            })} /></label>
        </div>
        <div className="note muted hint">Перебор сочетаний на одних случайных числах: <code>pnpm ops optimize</code>.</div>
      </section>
      {err !== '' && <div className="mech__err" role="alert">⛔ {err}</div>}
      <section data-sec="mech-results">
        <div className="sec-title">Итоги прогона</div>
        {result === null ? <div className="muted">нет прогона — нажмите ▶</div> : (
          <>
            {result.money !== undefined ? (
              <div data-res="money">
                <div>Деньги на находках <RefLink id={REF_LINK.money} />: <b>{f0(result.money.total.perWeek)} {result.money.currency}/нед</b> <span className="muted">[{f0(result.money.total.lo)}; {f0(result.money.total.hi)}]</span></div>
                <ul className="mech__list">
                  {result.money.lines.slice(0, 5).map((l) => (
                    <li key={`${l.kind}${l.subject}`}>{l.kind === 'wait' ? `очередь «${l.subject}»` : l.kind === 'tag' ? `пропуск «${l.subject}»` : l.subject}: <b>{f0(l.perWeek)}</b>
                      {l.byCause !== undefined && <span className="muted"> (из них {Object.entries(l.byCause).sort((a, b) => b[1] - a[1]).map(([k, v], i) => <span key={k}>{i > 0 && ', '}<RefLink id={REF_LINK.waitCause}>{CAUSE[k] ?? k}</RefLink> {f0(v)}</span>)})</span>}</li>
                  ))}
                </ul>
                {result.money.notes.map((n) => <div key={n} className="muted hint">⚠ {n}</div>)}
              </div>
            ) : <div className="muted">Цены не заданы — деньги на находках не считаются.</div>}
            {result.leadByClass !== undefined && result.leadByClass.length > 0 && (
              <div data-res="lead-by-class">Время прохода по типам (p50 / <RefLink id={REF_LINK.leadP95}>p95</RefLink>): {result.leadByClass.map((k) => `${k.id} ${f1(k.p50)} / ${f1(k.p95)}`).join(' · ')}</div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

export function NetMechanisms(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const result = useSandboxStore((s) => s.result);
  const setNetExtras = useSandboxStore((s) => s.setNetExtras);
  return <NetMechanismsView net={net} onPatch={setNetExtras} result={result === null ? null : { ...(result.money !== undefined ? { money: result.money } : {}), ...(result.leadByClass !== undefined ? { leadByClass: result.leadByClass } : {}) }} />;
}

/* ── циклы, шаг 2: возврат на доработку одним действием ───────────────── */

/**
 * Возврат на доработку: «на какой шаг» и доля — остальные выходы шага делят остаток сами (logic/rework.ts).
 * В списке сначала шаги ближе ко входу (обычный возврат — назад), затем «этот же шаг» (переделка на месте).
 */
export function ReworkEditorView({ station, targets, onAdd }: {
  station: SandboxStation;
  targets: Array<{ id: string; label: string }>;
  onAdd: (to: string, p: number) => void;
}): JSX.Element {
  const [to, setTo] = useState(targets[0]?.id ?? station.id);
  const [share, setShare] = useState('20%');
  const [err, setErr] = useState('');
  return (
    <details className="panel dsec" data-sec="rework">
      <summary><b>↩ Возврат на доработку</b> <span className="muted">часть заявок уходит назад</span></summary>
      <div className="mech__row">
        <span>вернуть на</span>
        <select aria-label="вернуть на шаг" value={to} onChange={(e) => setTo(e.target.value)}>
          {targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </div>
      <div className="mech__row">
        <span>какую долю</span>
        <input aria-label="доля возврата" value={share} onChange={(e) => setShare(e.target.value)} style={{ width: 72 }} />
        <button type="button" onClick={() => { try { const p = parseShare(share); setErr(''); onAdd(to, p); } catch (x) { setErr(msg(x)); } }}>Добавить</button>
      </div>
      {err !== '' && <div className="mech__err" role="alert">⛔ {err}</div>}
      <div className="note muted hint">Выходы вперёд разделят остаток в прежней пропорции, прежние возвраты не тронутся — сумма долей останется 100%. Уже есть возврат на этот шаг — изменится его доля.</div>
    </details>
  );
}

export function ReworkEditor({ nodeId }: { nodeId: string }): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  const addRework = useSandboxStore((s) => s.addRework);
  const st = net.stations.find((s) => s.id === nodeId);
  if (st === undefined) return null;
  const name = (s: SandboxStation) => (s.label?.trim() ? `${s.label} (${s.id})` : s.id);
  // ревью шага 2: цели — шаги, из которых этот достижим (настоящее «назад»), как у детектора возвратов
  const back = reworkTargets(net, nodeId).map((id) => net.stations.find((s) => s.id === id)!);
  const targets = [...back.map((s) => ({ id: s.id, label: name(s) })), { id: st.id, label: `${name(st)} — этот же шаг` }];
  return <ReworkEditorView key={nodeId} station={st} targets={targets} onAdd={(to, p) => addRework(nodeId, to, p)} />;
}

/* ── циклы, шаг 3: повтор попытки словами ─────────────────────────────── */

/**
 * «Не получилось 30% → повторить через 1 ч, до 3 раз, потом — потерян». Самопетля с политикой повторов: число
 * повторов N (всего N + 1 попыток), пауза постоянная, исчерпание — мёртвая очередь. Уже заданные повторы шага
 * (и на выходах вперёд) — предложениями, а не значком 🔁.
 */
export function RetryEditorView({ station, unit, lines, current, onSet, onRemove }: {
  station: SandboxStation;
  unit: string;
  lines: string[];
  /** pause null — у повтора растущая пауза (правится в «Исходящих рёбрах»); при «Изменить» она сохраняется */
  current: { p: number; repeats: number; pause: number | null } | null;
  onSet: (p: number, repeats: number, pause: number | null) => void;
  onRemove: () => void;
}): JSX.Element {
  const [share, setShare] = useState(current !== null ? `${Math.round(current.p * 1000) / 10}%` : '30%');
  const [repeats, setRepeats] = useState(String(current?.repeats ?? 3));
  const grow = current !== null && current.pause === null;
  const [pause, setPause] = useState(String(current?.pause ?? 1));
  const [err, setErr] = useState('');
  return (
    <details className="panel dsec" data-sec="retry" open={lines.length > 0 ? true : undefined}>
      <summary><b>🔁 Повтор попытки</b> <span className="muted">{lines.length > 0 ? `задан: ${lines.length}` : 'не получилось — попробовать ещё'}</span></summary>
      {lines.map((l) => <div key={l} className="mech__row" data-retry-line=""><span>{l}</span></div>)}
      <div className="mech__row">
        <span>не получилось</span>
        <input aria-label="доля неудачи" value={share} onChange={(e) => setShare(e.target.value)} style={{ width: 64 }} />
        <span>повтор через</span>
        {grow
          ? <span className="muted" data-grow="">растущую паузу (правится в «Исходящих рёбрах»)</span>
          : <input aria-label="пауза повтора" value={pause} onChange={(e) => setPause(e.target.value)} style={{ width: 48 }} />}
        <span>{grow ? '' : unit}, до</span>
        <input aria-label="число повторов" value={repeats} onChange={(e) => setRepeats(e.target.value)} style={{ width: 40 }} />
        <span>раз</span>
      </div>
      <div className="mech__row">
        <button type="button" onClick={() => {
          try {
            // ревью шага 3: чтение полей — чистая функция с тестом (растущая пауза → null; пустая пауза — ошибка)
            const v = readRetryForm({ share, repeats, pause, grow });
            setErr('');
            onSet(v.p, v.repeats, v.pause);
          } catch (x) { setErr(msg(x)); }
        }}>{current !== null ? 'Изменить' : 'Задать повтор'}</button>
        {current !== null && <button type="button" onClick={onRemove}>Снять повтор</button>}
      </div>
      {err !== '' && <div className="mech__err" role="alert">⛔ {err}</div>}
      <div className="note muted hint">Всего попыток — на одну больше числа повторов; после последней неудачи заявка потеряна (мёртвая очередь). Доля неудачи берётся у выходов вперёд. Пауза не занимает исполнителя, но тратит терпение заявки; между попытками — пауза плюс новое ожидание в очереди.</div>
      {station.inputCap !== undefined && <div className="note t-warn" data-cap-note="">⚠ У шага ограничены места в очереди: если место не нашлось, это тоже неудачная попытка — потерь будет больше, чем «не получилось» в степени попыток.</div>}
    </details>
  );
}

export function RetryEditor({ nodeId }: { nodeId: string }): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  const setRetryLoop = useSandboxStore((s) => s.setRetryLoop);
  const removeRetryLoop = useSandboxStore((s) => s.removeRetryLoop);
  const st = net.stations.find((s) => s.id === nodeId);
  if (st === undefined) return null;
  const unit = unitShort(net.costs?.unitsPerWeek);
  const name = (id: string) => net.stations.find((s) => s.id === id)?.label?.trim() || id;
  const lines = st.out.filter((e) => e.retry !== undefined).map((e) => retryText(e, st.id, unit, name));
  const self = st.out.find((e) => e.to === st.id && e.retry !== undefined);
  const b = self?.retry?.backoff;
  const current = self === undefined ? null : { p: self.prob, repeats: self.retry!.maxAttempts, pause: b === undefined ? 0 : b.kind === 'const' ? b.delay : null };
  // ревью шага 3 (Д5): в ключе и пауза — отмена, изменившая только паузу, пересоздаёт поля
  const key = `${nodeId}:${self ? `${self.prob}:${self.retry!.maxAttempts}:${JSON.stringify(b ?? null)}` : 'none'}`;
  return <RetryEditorView key={key} station={st} unit={unit} lines={lines} current={current}
    onSet={(p, n, w) => setRetryLoop(nodeId, p, n, w)} onRemove={() => removeRetryLoop(nodeId)} />;
}
