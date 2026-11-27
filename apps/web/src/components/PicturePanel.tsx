/**
 * PICTURE MODE — the founder's one screen (`ops view`, URL `?picture=1`).
 *
 * The page reads the workspace through the read-only `/__nercy/*` endpoints of `ops view` (cli/ops-view.ts):
 * the model package, `out/explain.json` (bottleneck, headline) and `out/next.json` (completeness, quests — written by
 * `ops next --json`; absent → "run ops next"). The map colours each step by the evidence of its numbers
 * (logic/picture.ts). Editing a number changes only the in-memory copy; "Save copy" downloads it as a file, and
 * "Open in designer" hands the copy to the full designer (sandbox-store) where it can be re-run.
 */
import { Fragment, useEffect, useMemo, useState } from 'react';
import './picture.css';
import {
  buildPicture, readExplain, readNext, EVIDENCE_LABEL, EVIDENCE_HINT, SOURCE_WORD,
  type Evidence, type ExplainView, type NextView, type Picture, type PicNode, type PicNumber,
} from '../logic/picture.js';
import { migrate, unmigrate, type ModelPackage } from '../contract/migrate.js';
import { exportSandbox, type SandboxExport, type SandboxNet } from '../logic/sandbox.js';
import { withParam } from '../logic/param-marks.js';

export const isPictureMode = (search: string): boolean => new URLSearchParams(search).get('picture') === '1';

const EV_ICON: Record<Evidence, string> = { measured: '✓', assumed: '≈', gap: '?' };
const CONFIDENCE_WORD: Record<string, string> = { draft: 'черновик', confirmed: 'подтверждено', decided: 'решено' };
const KIND_WORD: Record<string, string> = {
  bottleneck: 'затор', 'queue-moves': 'очередь переезжает', 'exception-cost': 'цена исключений', overproduction: 'перепроизводство',
  'formalize-first': 'сначала оформить процесс', other: 'заметно',
};
const HOW_WORD: Record<string, string> = { ask: 'спросить', export: 'выгрузить', measure: 'замерить', observe: 'понаблюдать' };

export function EvChip({ ev }: { ev: Evidence | null }): JSX.Element {
  if (ev === null) return <span className="ev ev--none">нет своих чисел</span>;
  return <span className={`ev ev--${ev}`} title={EVIDENCE_HINT[ev]}><span aria-hidden="true">{EV_ICON[ev]}</span>{EVIDENCE_LABEL[ev]}</span>;
}

export function Legend(): JSX.Element {
  return (
    <ul className="pic__legend" aria-label="Обозначения">
      {(['measured', 'assumed', 'gap'] as const).map((e) => <li key={e}><EvChip ev={e} /> {EVIDENCE_HINT[e]}</li>)}
      <li><span className="ev ev--hot">⚑ затор</span> сюда упирается поток (по прогону)</li>
      <li><span className="muted">- - →</span> возврат назад</li>
    </ul>
  );
}

/* ── map ────────────────────────────────────────────────────────────── */

function wrap(label: string, max: number, lines: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const w of label.split(/\s+/)) {
    if (cur === '') cur = w;
    else if ((cur + ' ' + w).length <= max) cur += ' ' + w;
    else { out.push(cur); cur = w; }
  }
  if (cur !== '') out.push(cur);
  if (out.length > lines) { out.length = lines; out[lines - 1] = out[lines - 1]!.slice(0, max - 1) + '…'; }
  return out.map((l) => (l.length > max ? l.slice(0, max - 1) + '…' : l));
}

const NW = 190; const NH = 74; const GX = 64; const GY = 26; const PAD = 24;

function nodeClass(n: PicNode, sel: string | null): string {
  return `pic-node pic-node--${n.evidence ?? 'none'}${n.bottleneck ? ' pic-node--hot' : ''}${sel === n.id ? ' pic-node--sel' : ''}`;
}

function nodeSub(n: PicNode): string {
  if (n.kind === 'sink') return 'заявка вышла';
  if (n.evidence === null) return 'чисел нет';
  const total = n.counts.measured + n.counts.assumed + n.counts.gap;
  return `${EV_ICON[n.evidence]} ${EVIDENCE_LABEL[n.evidence]} · измерено ${n.counts.measured}/${total}`;
}

export function MapSvg({ pic, sel, onSelect }: { pic: Picture; sel: string | null; onSelect: (id: string) => void }): JSX.Element {
  const rows = new Map<number, number>();
  for (const n of pic.nodes) rows.set(n.layer, Math.max(rows.get(n.layer) ?? 0, n.order + 1));
  const maxRows = Math.max(1, ...rows.values());
  const pos = new Map<string, { x: number; y: number }>();
  for (const n of pic.nodes) {
    const inLayer = rows.get(n.layer) ?? 1;
    pos.set(n.id, { x: PAD + n.layer * (NW + GX), y: PAD + 18 + (n.order + (maxRows - inLayer) / 2) * (NH + GY) });
  }
  const W = PAD * 2 + pic.layers * NW + (pic.layers - 1) * GX;
  const H = PAD * 2 + 18 + maxRows * NH + (maxRows - 1) * GY + 40;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} role="img" aria-label="Карта процесса: шаги и переходы">
      <defs>
        <marker id="pic-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" fill="var(--ink-3)" />
        </marker>
      </defs>
      {pic.edges.map((e, i) => {
        const a = pos.get(e.from); const b = pos.get(e.to);
        if (a === undefined || b === undefined) return null;
        let d: string; let lx: number; let ly: number;
        if (!e.back) {
          const x1 = a.x + NW; const y1 = a.y + NH / 2; const x2 = b.x - 2; const y2 = b.y + NH / 2;
          const mx = (x1 + x2) / 2;
          d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
          lx = mx; ly = (y1 + y2) / 2 - 4;
        } else {
          const x1 = a.x + NW / 2; const y1 = a.y + NH; const x2 = b.x + NW / 2 + 12; const y2 = b.y + NH + 2;
          const low = Math.max(y1, y2) + 34;
          d = `M${x1},${y1} C${x1},${low} ${x2},${low} ${x2},${y2}`;
          lx = (x1 + x2) / 2; ly = low - 4;
        }
        return (
          <g key={i}>
            <path className={`pic-edge${e.back ? ' pic-edge--back' : ''}`} d={d} markerEnd="url(#pic-arrow)" />
            {e.share !== undefined && <text className="pic-edge-label" x={lx} y={ly} textAnchor="middle">{`${Math.round(e.share * 100)}%`}</text>}
          </g>
        );
      })}
      {pic.nodes.map((n) => {
        const p = pos.get(n.id)!;
        const lines = wrap(n.label, 24, 2);
        return (
          <g key={n.id} className={nodeClass(n, sel)} transform={`translate(${p.x},${p.y})`} tabIndex={0} role="button"
            aria-label={`${n.label}: ${nodeSub(n)}${n.bottleneck ? ', затор' : ''}`} aria-pressed={sel === n.id}
            onClick={() => onSelect(n.id)} onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onSelect(n.id); } }}>
            {n.bottleneck && <rect className="ring" x={-5} y={-5} width={NW + 10} height={NH + 10} rx={14} />}
            {n.bottleneck && <text x={0} y={-10} className="small" style={{ fill: 'var(--crit-text)', fontWeight: 700 }}>⚑ затор</text>}
            <rect className="box" width={NW} height={NH} rx={10} />
            {lines.map((l, i) => <text key={i} x={10} y={22 + i * 18} fontWeight={600}>{l}</text>)}
            <text className="small" x={10} y={NH - 10}>{nodeSub(n)}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** narrow screens: the same map as an ordered list — legible at 400px, no tiny SVG text */
export function MapList({ pic, sel, onSelect }: { pic: Picture; sel: string | null; onSelect: (id: string) => void }): JSX.Element {
  const nodes = [...pic.nodes].sort((a, b) => a.layer - b.layer || a.order - b.order);
  const label = (id: string) => pic.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <ol className="pic__nums" aria-label="Карта процесса: шаги по порядку">
      {nodes.map((n) => {
        const outs = pic.edges.filter((e) => e.from === n.id);
        return (
          <li key={n.id}>
            <button className="pic__num" onClick={() => onSelect(n.id)} aria-pressed={sel === n.id}>
              <span className="lbl">
                {n.bottleneck && <span className="ev ev--hot" style={{ marginRight: 6 }}>⚑ затор</span>}
                <b>{n.label}</b>
                {outs.length > 0 && <span className="note" style={{ display: 'block' }}>
                  дальше: {outs.map((e) => `${label(e.to)}${e.share !== undefined ? ` ${Math.round(e.share * 100)}%` : ''}${e.back ? ' (возврат)' : ''}`).join(' · ')}
                </span>}
              </span>
              {n.kind !== 'sink' && <EvChip ev={n.evidence} />}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/* ── numbers and sources ────────────────────────────────────────────── */

export function SourceBox({ n, onEdit }: { n: PicNumber; onEdit?: (path: string, value: number) => string | null }): JSX.Element {
  const s = n.source;
  const [draft, setDraft] = useState(n.value === undefined ? '' : String(n.value));
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="pic__src">
      <dl>
        <dt>Откуда</dt><dd>{s.source !== null ? SOURCE_WORD[s.source] ?? s.source : 'источник не указан'}</dd>
        {s.confidence !== null && <><dt>Уверенность</dt><dd>{CONFIDENCE_WORD[s.confidence] ?? s.confidence}</dd></>}
        {s.note !== undefined && <><dt>Пояснение</dt><dd>{s.note}</dd></>}
        {s.date !== undefined && <><dt>Дата</dt><dd>{s.date}</dd></>}
        {(s.sources ?? []).map((x, i) => <Fragment key={`s${i}`}><dt>Источник {i + 1}</dt><dd>{[x.kind, x.note, x.role, x.date].filter(Boolean).join(' · ')}</dd></Fragment>)}
        {s.evidenceIds !== undefined && <><dt>Доказательства</dt><dd>{s.evidenceIds.join(', ')}</dd></>}
        {s.assumptions.map((a) => <Fragment key={`a${a.id}`}><dt>Допущение {a.id}</dt><dd>{a.text}</dd></Fragment>)}
        <dt>Где в модели</dt><dd><code>{n.path}</code></dd>
      </dl>
      {s.edited && <p className="pic__err">Изменено в этой копии: прежний источник к новому числу не относится.</p>}
      {n.evidence === 'gap' && <p>Этого числа нет — без него вывод по шагу не делается.</p>}
      {onEdit !== undefined && n.value !== undefined && (
        <div className="pic__knob">
          <label>Попробовать другое число (только в копии){n.rawUnit !== '' ? `, ${n.rawUnit}` : ''}: <input type="number" step="any" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={`новое значение: ${n.label}`} /></label>
          <button className="pic__btn" onClick={() => { const v = Number(draft); setErr(Number.isFinite(v) && draft.trim() !== '' ? onEdit(n.path, v) : 'нужно число'); }}>Применить к копии</button>
          {err !== null && <span className="pic__err">{err}</span>}
        </div>
      )}
    </div>
  );
}

export function NodeDetails({ node, onEdit }: { node: PicNode; onEdit?: (path: string, value: number) => string | null }): JSX.Element {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="pic__card" aria-label={`Шаг: ${node.label}`} id="pic-details">
      <h2>{node.label} <EvChip ev={node.evidence} /></h2>
      {node.findings.map((f, i) => (
        <p key={i}><span className="ev ev--hot">⚑ {KIND_WORD[f.kind] ?? f.kind}</span> {f.text} <span className="note">({f.from === 'explain' ? 'ops explain' : 'ops next'})</span></p>
      ))}
      {node.numbers.length === 0
        ? <p className="pic__empty">У этого узла нет своих чисел.</p>
        : <>
          <p className="note">Нажмите на число — покажу, откуда оно.</p>
          <ul className="pic__nums">
            {node.numbers.map((n) => (
              <li key={n.path}>
                <button className="pic__num" aria-expanded={open === n.path} onClick={() => setOpen(open === n.path ? null : n.path)}>
                  <span className="lbl">{n.label}</span><span className="val">{n.display}</span><EvChip ev={n.evidence} />
                </button>
                {open === n.path && <SourceBox n={n} {...(onEdit !== undefined ? { onEdit } : {})} />}
              </li>
            ))}
          </ul>
        </>}
    </section>
  );
}

/* ── side panel: what the numbers say, completeness, quests ─────────── */

export function ExplainCard({ explain, stale, computing }: { explain: ExplainView | null; stale: boolean; computing: boolean }): JSX.Element {
  const [basis, setBasis] = useState<string | null>(null);
  return (
    <section className="pic__card" aria-label="Что говорят числа">
      <h2>Что говорят числа</h2>
      {explain === null
        ? <p className="pic__empty">{computing ? 'Считаю прогон модели…' : <>Прогона ещё нет: <code>ops explain &lt;модель&gt; --out out/explain.json</code></>}</p>
        : <>
          {stale && <p className="pic__err">Прогон старше модели — модель менялась после него. Пересчитайте <code>ops explain</code>.</p>}
          <ul className="pic__head">
            {explain.headline.map((h) => (
              <li key={h.key + h.label}>
                <span className="lbl">{h.label}</span>
                <button className={h.zone !== undefined ? `zone-${h.zone}` : ''} onClick={() => setBasis(basis === h.key ? null : h.key)} aria-expanded={basis === h.key}>{h.value}</button>
                {h.note !== undefined && <span className="note" style={{ display: 'block' }}>{h.note}</span>}
                {basis === h.key && <div className="pic__src">Откуда: посчитано моделью — {explain.basis}. Числа модели при этом — те, что на карте (см. их цвет).</div>}
              </li>
            ))}
          </ul>
        </>}
    </section>
  );
}

export function NextCard({ next, stale, workspace }: { next: NextView | null; stale: boolean; workspace: string }): JSX.Element {
  if (next === null) {
    return (
      <section className="pic__card" aria-label="Полнота и задания">
        <h2>Полнота и следующие шаги</h2>
        <p className="pic__empty">Здесь появятся оценка полноты модели и задания. Попросите агента выполнить <code>ops next {workspace} --json</code> (результат — в <code>out/next.json</code>), затем обновите страницу.</p>
      </section>
    );
  }
  return (
    <>
      <section className="pic__card" aria-label="Полнота модели">
        <h2>Полнота модели</h2>
        {stale && <p className="pic__err">Оценка старше модели — запустите <code>ops next</code> ещё раз.</p>}
        <div className="pic__score"><span className="big num">{next.score === null ? '—' : Math.round(next.score)}</span><span className="muted">из 100</span></div>
        <div className="pic__bar" aria-hidden="true"><span style={{ width: `${Math.max(0, Math.min(100, next.score ?? 0))}%` }} /></div>
        <ul className="pic__parts">
          {next.parts.map((p) => <li key={p.id}><b>{p.label}</b>: {p.score === null ? '—' : Math.round(p.score)}{p.why !== '' ? <span className="muted"> — {p.why}</span> : null}</li>)}
        </ul>
      </section>
      {next.quests.length > 0 && (
        <section className="pic__card" aria-label="Следующие задания">
          <h2>Следующие задания</h2>
          <ol className="pic__quests">
            {next.quests.map((q, i) => (
              <li key={i}><b>{q.title}</b>
                {q.steps.length > 0 && <ul>{q.steps.map((s, j) => <li key={j}>{s}</li>)}</ul>}
                {q.command !== undefined && <div className="note">агент: <code>{q.command}</code></div>}
              </li>
            ))}
          </ol>
        </section>
      )}
      {(next.missing.length > 0 || next.locked.length > 0) && (
        <section className="pic__card" aria-label="Чего не хватает">
          {next.missing.length > 0 && <>
            <h2>Чего не хватает</h2>
            <ul className="pic__parts">
              {next.missing.slice(0, 5).map((m, i) => <li key={i}><b>{m.what}</b>{m.howToGet !== undefined ? ` (${HOW_WORD[m.howToGet] ?? m.howToGet})` : ''}<span className="muted"> — {m.why}</span>{m.askFounder !== undefined ? <div>Вопрос вам: «{m.askFounder}»</div> : null}</li>)}
            </ul>
          </>}
          {next.locked.length > 0 && <>
            <h2 style={{ marginTop: 'var(--sp-3)' }}>Пока нельзя утверждать</h2>
            <ul className="pic__parts">
              {next.locked.map((l) => <li key={l.claimId}><b>{l.claim}</b><span className="muted"> — нужно: {l.needs.join('; ')}</span></li>)}
            </ul>
          </>}
        </section>
      )}
    </>
  );
}

/* ── the page ───────────────────────────────────────────────────────── */

export interface PictureViewProps {
  pic: Picture;
  workspace: string;
  narrow: boolean;
  stale: { explain: boolean; next: boolean };
  computing: boolean;
  editedCount: number;
  sources: string | null;
  onEdit?: (path: string, value: number) => string | null;
  onSave?: () => void;
  onReset?: () => void;
  onDesigner?: () => void;
}

export function PictureView(p: PictureViewProps): JSX.Element {
  const { pic } = p;
  const [sel, setSel] = useState<string | null>(pic.explain?.bottleneck?.id ?? null);
  // the bottleneck arrives with the explain output (possibly computed after the page opened): show it first
  const hot = pic.explain?.bottleneck?.id ?? null;
  useEffect(() => { if (hot !== null) setSel((cur) => cur ?? hot); }, [hot]);
  const node = pic.nodes.find((n) => n.id === sel) ?? null;
  const t = pic.totals;
  const total = t.measured + t.assumed + t.gap;
  const select = (id: string): void => {
    setSel(id);
    if (p.narrow) setTimeout(() => document.getElementById('pic-details')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };
  return (
    <div className="pic">
      <header className="pic__top">
        <div>
          <h1 className="pic__title">Картина: {pic.title}</h1>
          <div className="pic__sub">папка «{p.workspace}» · только просмотр</div>
        </div>
        <div className="pic__actions">
          {p.editedCount > 0 && <span className="pic__copy">в копии изменено чисел: {p.editedCount} — не сохранено</span>}
          {p.editedCount > 0 && p.onReset !== undefined && <button className="pic__btn" onClick={p.onReset}>Сбросить</button>}
          {p.editedCount > 0 && p.onSave !== undefined && <button className="pic__btn pic__btn--primary" onClick={p.onSave}>Сохранить копию…</button>}
          {p.onDesigner !== undefined && <button className="pic__btn" onClick={p.onDesigner} title="полный конструктор: прогон, рычаги, сравнение">Открыть в конструкторе</button>}
        </div>
      </header>
      <main className="pic__body">
        <div style={{ minWidth: 0 }}>
          <section className="pic__card" aria-label="Карта процесса">
            <h2>Как идёт заявка</h2>
            <p className="pic__summary">
              Цвет шага — насколько известны его числа. Из {total} чисел модели: измерено <b>{t.measured}</b>, допущений <b>{t.assumed}</b>, пробелов <b>{t.gap}</b>.
              {' '}Нажмите на шаг — покажу его числа и откуда они.
            </p>
            <Legend />
            <div className="pic__map">
              {p.narrow ? <MapList pic={pic} sel={sel} onSelect={select} /> : <MapSvg pic={pic} sel={sel} onSelect={select} />}
            </div>
          </section>
          {!p.narrow && node !== null && <NodeDetails key={node.id} node={node} {...(p.onEdit !== undefined ? { onEdit: p.onEdit } : {})} />}
        </div>
        <aside style={{ minWidth: 0 }}>
          {p.narrow && node !== null && <NodeDetails key={node.id} node={node} {...(p.onEdit !== undefined ? { onEdit: p.onEdit } : {})} />}
          <ExplainCard explain={pic.explain} stale={p.stale.explain} computing={p.computing} />
          <NextCard next={pic.next} stale={p.stale.next} workspace={p.workspace} />
          {p.sources !== null && (
            <section className="pic__card" aria-label="Откуда числа">
              <h2>Откуда числа — со слов</h2>
              <pre className="pic__md">{p.sources}</pre>
            </section>
          )}
        </aside>
      </main>
    </div>
  );
}

/* ── loading from `ops view` ────────────────────────────────────────── */

interface Info { workspace: string; model: string; files: Record<string, boolean>; olderThanModel: { next: boolean; explain: boolean } }

async function getJson(url: string): Promise<unknown | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) return null;
    return await r.json() as unknown;
  } catch { return null; }
}

function useNarrow(): boolean {
  const q = '(max-width: 640px)';
  const [n, setN] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = (): void => setN(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return n;
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PictureApp({ onDesigner }: { onDesigner: (sandboxText: string) => void }): JSX.Element {
  const narrow = useNarrow();
  const [info, setInfo] = useState<Info | null>(null);
  const [pkg, setPkg] = useState<ModelPackage | null>(null);
  const [base, setBase] = useState<SandboxExport | null>(null);
  const [net, setNet] = useState<SandboxNet | null>(null);
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());
  const [explain, setExplain] = useState<ExplainView | null>(null);
  const [computing, setComputing] = useState(true);
  const [next, setNext] = useState<NextView | null>(null);
  const [sources, setSources] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const i = await getJson('/__nercy/info') as Info | null;
      if (i === null) { setError('Нет связи с ops view. Откройте картину командой: ops view <папка или model.json>'); return; }
      setInfo(i);
      const m = await getJson('/__nercy/model');
      if (m === null) { setError(`Модель «${i.model}» не читается как JSON.`); return; }
      try {
        const ex = unmigrate(m as ModelPackage);
        setPkg(m as ModelPackage); setBase(ex); setNet(ex.net);
      } catch (e) { setError(`Модель не открылась: ${e instanceof Error ? e.message : String(e)}`); return; }
      // absent out/next.json is a normal state ("run ops next"), not a failed request in the console
      if (i.files['next'] === true) void getJson('/__nercy/next').then((d) => setNext(readNext(d)));
      if (i.files['sources'] === true) {
        void fetch('/__nercy/file?path=sources.md', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).then((t) => setSources(t), () => setSources(null));
      }
      void getJson('/__nercy/explain').then((d) => { setExplain(readExplain(d, i.files['explain'] === true ? 'out/explain.json' : 'посчитано при запуске ops view, в файл не записано')); setComputing(false); });
    })();
  }, []);

  const pic = useMemo(() => (pkg !== null && net !== null ? buildPicture({ pkg, net, edited, explain, next }) : null), [pkg, net, edited, explain, next]);

  if (error !== null) return <div className="pic"><main className="pic__body"><section className="pic__card"><h2>Картина не открылась</h2><p className="pic__err">{error}</p></section></main></div>;
  if (pic === null || info === null || net === null || base === null || pkg === null) return <div className="pic"><main className="pic__body"><section className="pic__card"><p>Загружаю модель…</p></section></main></div>;

  const onEdit = (path: string, value: number): string | null => {
    try {
      setNet(withParam(net, path, value));
      setEdited(new Set([...edited, path]));
      return null;
    } catch (e) { return e instanceof Error ? e.message : String(e); }
  };
  const onSave = (): void => {
    const copy = migrate({ ...base, net }, { packageId: `${pkg.manifest.packageId}-copy`, createdAt: new Date().toISOString() });
    download(`${info.model.replace(/\.json$/i, '')}.copy.json`, JSON.stringify(copy, null, 2) + '\n');
  };
  return (
    <PictureView pic={pic} workspace={info.workspace} narrow={narrow} computing={computing}
      stale={{ explain: info.olderThanModel.explain && info.files['explain'] === true, next: info.olderThanModel.next }}
      editedCount={edited.size} sources={sources}
      onEdit={onEdit} onSave={onSave}
      onReset={() => { setNet(base.net); setEdited(new Set()); }}
      onDesigner={() => onDesigner(exportSandbox(net, base.positions, base.people))} />
  );
}
