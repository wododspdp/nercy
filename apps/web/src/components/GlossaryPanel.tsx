import { useState, useMemo, useRef, Fragment, type CSSProperties } from 'react';
import { refMatches } from '../logic/ref-search.js';
import { useStore } from '../store.js';
import { RefLinkView } from './RefLink.js';
import {
  GLOSSARY, APPROACHES, APPROACH_LABEL, BUSINESS_TYPES, BUSINESS_LABEL, BUSINESS_GUIDE, SOURCES,
  REF_METRICS, REF_FORMULAS, REF_TERMS, REF_PRINCIPLES, REF_SOURCES, REF_SYMPTOMS, DIGEST, DIGEST_GUIDES,
  METRIC_CATEGORY_LABEL, TERM_GROUP_LABEL, PRINCIPLE_GROUP_LABEL,
  type Approach, type BusinessType, type GlossaryEntry,
  type RefMetric, type RefFormula, type RefTerm, type RefPrinciple, type RefSource,
  type MetricCategory, type TermGroup, type PrincipleGroup, type DigestCard, type DigestSection, type DigestGuide,
} from '@ops/tasks';

// ── section types and the merged entry ───────────────────────────────────────

type Section = 'digest' | 'symptoms' | 'core' | 'metrics' | 'formulas' | 'terms' | 'principles' | 'sources';

const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'digest', label: '⭐ Выжимка' },
  { id: 'symptoms', label: '🧭 Симптомы' },
  { id: 'core', label: '🧠 Ядро' },
  { id: 'metrics', label: '📊 Метрики' },
  { id: 'formulas', label: '🧮 Формулы' },
  { id: 'terms', label: '🔤 Термины' },
  { id: 'principles', label: '📜 Принципы' },
  { id: 'sources', label: '📚 Источники' },
];

type AnyEntry =
  | { kind: 'glossary'; e: GlossaryEntry }
  | { kind: 'metric'; e: RefMetric }
  | { kind: 'formula'; e: RefFormula }
  | { kind: 'term'; e: RefTerm }
  | { kind: 'principle'; e: RefPrinciple };

// ── small visual helpers (the panel/row/muted style is kept) ─────────────────

const MONO: CSSProperties = {
  fontFamily: 'monospace', fontSize: 13, background: 'var(--code-bg, var(--surface-sunken))',
  color: 'var(--code-fg, inherit)', padding: '4px 8px', borderRadius: 4, marginTop: 6,
};

const CHIP: CSSProperties = {
  fontSize: 'var(--t-note)', background: 'var(--surface-sunken)', color: 'var(--ink-2)', padding: '1px 6px', borderRadius: 8,
};

function VerifyBadge(): JSX.Element {
  return (
    <span style={{ fontSize: 'var(--t-note)', background: 'var(--warn-wash)', color: 'var(--warn-text)', padding: '1px 6px', borderRadius: 8, marginLeft: 6 }}>
      [verify]
    </span>
  );
}

/** Links to sources from REF_SOURCES; broken ids are silently skipped. */
function RefSourceLinks({ ids }: { ids: string[] }): JSX.Element | null {
  const found = ids
    .map((sid) => ({ sid, s: REF_SOURCES[sid] as RefSource | undefined }))
    .filter((x): x is { sid: string; s: RefSource } => Boolean(x.s));
  if (found.length === 0) return null;
  return (
    <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
      источники:{' '}
      {found.map(({ sid, s }, i) => (
        <span key={sid}>
          {i > 0 && '; '}
          {s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.label}</a> : s.label}
        </span>
      ))}
    </div>
  );
}

function accessBadge(access: RefSource['access']): JSX.Element | null {
  if (!access) return null;
  const map: Record<NonNullable<RefSource['access']>, { text: string; bg: string; fg: string }> = {
    open: { text: 'открытый', bg: 'var(--good-wash)', fg: 'var(--good-text)' },
    paid: { text: 'платный', bg: 'var(--crit-wash)', fg: 'var(--crit-text)' },
    partial: { text: 'частично', bg: 'var(--warn-wash)', fg: 'var(--warn-text)' },
  };
  const v = map[access];
  return <span style={{ ...CHIP, background: v.bg, color: v.fg, marginLeft: 6 }}>{v.text}</span>;
}

// ── cards ────────────────────────────────────────────────────────────────────

function GlossaryCard({ e }: { e: GlossaryEntry }): JSX.Element {
  return (
    <div className="panel">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <b style={{ fontSize: 15 }}>{e.term}</b>
        <span className="muted" style={{ fontSize: 'var(--t-note)' }}>{APPROACH_LABEL[e.approach]}</span>
      </div>
      <div style={{ fontSize: 13, marginTop: 4 }}>{e.definition}</div>
      {e.formula && <div style={MONO}>{e.formula}</div>}
      <div style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>🔑 {e.principle}</div>
      <div className="row" style={{ flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
        {e.businessTypes.map((b) => <span key={b} style={CHIP}>{BUSINESS_LABEL[b]}</span>)}
      </div>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
        источники:{' '}
        {e.sources.map((sid, i) => {
          const s = SOURCES[sid];
          if (!s) return null;
          return (
            <span key={sid}>
              {i > 0 && '; '}
              {s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.label}</a> : s.label}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function MetricCard({ e }: { e: RefMetric }): JSX.Element {
  const b = e.benchmark;
  const bSource = b?.sourceId ? (REF_SOURCES[b.sourceId] as RefSource | undefined) : undefined;
  return (
    <div className="panel">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span>
          <b style={{ fontSize: 15 }}>{e.en}</b>
          <span className="muted" style={{ fontSize: 13 }}> · {e.ru}</span>
          {e.verify && <VerifyBadge />}
        </span>
        <span style={CHIP}>{METRIC_CATEGORY_LABEL[e.category]}</span>
      </div>
      <div style={{ fontSize: 13, marginTop: 4 }}>{e.definition}</div>
      {e.formula && <div style={MONO}>{e.formula}</div>}
      {e.unit && <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}><b>Ед.:</b> {e.unit}</div>}
      {b && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
          🎯 <b>Бенчмарк:</b>{' '}
          {b.contextDependent
            ? <span className="muted">контекстно-зависим{b.value ? ` (${b.value})` : ''}</span>
            : (
              <span>
                {b.value}
                {b.year && <span className="muted"> · {b.year}</span>}
                {bSource && (
                  <span className="muted">
                    {' · '}
                    {bSource.url
                      ? <a href={bSource.url} target="_blank" rel="noreferrer">{bSource.label}</a>
                      : bSource.label}
                  </span>
                )}
              </span>
            )}
        </div>
      )}
      {e.trap && <div style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>⚠ <b>Ловушка:</b> {e.trap}</div>}
      <RefSourceLinks ids={e.sources} />
    </div>
  );
}

function FormulaCard({ e }: { e: RefFormula }): JSX.Element {
  return (
    <div className="panel">
      <div>
        <b style={{ fontSize: 15 }}>{e.en}</b>
        <span className="muted" style={{ fontSize: 13 }}> · {e.ru}</span>
        {e.verify && <VerifyBadge />}
      </div>
      <div style={{ ...MONO, fontSize: 15, padding: '6px 10px' }}>{e.formula}</div>
      {e.variables.length > 0 && (
        <div style={{ marginTop: 6, display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '2px 12px', fontSize: 'var(--t-note)' }}>
          {e.variables.map((v, i) => (
            <Fragment key={`${v.sym}-${i}`}>
              <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>{v.sym}</span>
              <span>{v.meaning}</span>
            </Fragment>
          ))}
        </div>
      )}
      {e.conditions && <div style={{ fontSize: 'var(--t-note)', marginTop: 6 }}><b>Условия:</b> {e.conditions}</div>}
      {e.onViolation && <div style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>⚠ <b>При нарушении:</b> {e.onViolation}</div>}
      <RefSourceLinks ids={e.sources} />
    </div>
  );
}

function TermCard({ e }: { e: RefTerm }): JSX.Element {
  return (
    <div className="panel" style={{ padding: '8px 12px' }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 6 }}>
        <span><b>{e.en}</b> <span className="muted">⇄</span> <b>{e.ru}</b></span>
        <span style={CHIP}>{TERM_GROUP_LABEL[e.group]}</span>
      </div>
      <div style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>{e.definition}</div>
    </div>
  );
}

function PrincipleCard({ e }: { e: RefPrinciple }): JSX.Element {
  return (
    <div className="panel">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span>
          <b style={{ fontSize: 15 }}>{e.ru}</b>
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}> · {e.en}</span>
          {e.verify && <VerifyBadge />}
        </span>
        <span style={CHIP}>{PRINCIPLE_GROUP_LABEL[e.group]}</span>
      </div>
      <div style={{ fontStyle: 'italic', fontSize: 13, marginTop: 6, borderLeft: '3px solid var(--line)', paddingLeft: 10 }}>
        «{e.statement}»
      </div>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
        — <b>{e.author}</b>{e.year ? `, ${e.year}` : ''}
      </div>
      <div style={{ fontSize: 'var(--t-note)', marginTop: 6 }}><b>Смысл:</b> {e.meaning}</div>
      {e.application && <div style={{ fontSize: 'var(--t-note)', marginTop: 4 }}><b>Как применять:</b> {e.application}</div>}
      <RefSourceLinks ids={e.sources} />
    </div>
  );
}

function SourceCard({ e }: { e: RefSource }): JSX.Element {
  return (
    <div className="panel" style={{ padding: '8px 12px' }}>
      <div>
        <b style={{ fontSize: 13 }}>{e.label}</b>
        {accessBadge(e.access)}
      </div>
      {e.note && <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>{e.note}</div>}
      {e.url && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
          <a href={e.url} target="_blank" rel="noreferrer">{e.url}</a>
        </div>
      )}
    </div>
  );
}

function renderEntry(a: AnyEntry): JSX.Element {
  switch (a.kind) {
    case 'glossary': return <GlossaryCard key={`g-${a.e.id}`} e={a.e} />;
    case 'metric': return <MetricCard key={a.e.id} e={a.e} />;
    case 'formula': return <FormulaCard key={a.e.id} e={a.e} />;
    case 'term': return <TermCard key={a.e.id} e={a.e} />;
    case 'principle': return <PrincipleCard key={a.e.id} e={a.e} />;
  }
}

// ── search ───────────────────────────────────────────────────────────────────

function entryHaystack(a: AnyEntry): string {
  switch (a.kind) {
    case 'glossary': return `${a.e.term} ${a.e.definition} ${a.e.principle} ${a.e.formula ?? ''}`;
    case 'metric': return `${a.e.en} ${a.e.ru} ${a.e.definition} ${a.e.formula ?? ''} ${a.e.trap ?? ''}`;
    case 'formula': return `${a.e.en} ${a.e.ru} ${a.e.formula} ${a.e.conditions ?? ''}`;
    case 'term': return `${a.e.en} ${a.e.ru} ${a.e.definition}`;
    case 'principle': return `${a.e.en} ${a.e.ru} ${a.e.statement} ${a.e.meaning} ${a.e.author}`;
  }
}

function matchesNeedle(a: AnyEntry, needle: string): boolean {
  // separate words and word forms (Russian inflections) — logic/ref-search
  return needle === '' || refMatches(entryHaystack(a), needle);
}

/** An empty collection — the data is being filled in separately. */
function FillingUp(): JSX.Element {
  return <div className="muted" style={{ fontSize: 13, padding: '12px 4px' }}>(наполняется)</div>;
}

function FoundCount({ n, total }: { n: number; total: number }): JSX.Element {
  return <div className="muted" style={{ fontSize: 'var(--t-note)', margin: '4px 0 8px' }}>найдено: {n} из {total}</div>;
}

// ── a card opened from the diagram window ──────────────────────────────────
// A props-only view (SSR test): the store returns the initial state on a server render.

function entryById(id: string): AnyEntry | undefined {
  const t = REF_TERMS.find((e) => e.id === id); if (t) return { kind: 'term', e: t };
  const m = REF_METRICS.find((e) => e.id === id); if (m) return { kind: 'metric', e: m };
  const f = REF_FORMULAS.find((e) => e.id === id); if (f) return { kind: 'formula', e: f };
  const p = REF_PRINCIPLES.find((e) => e.id === id); if (p) return { kind: 'principle', e: p };
  const g = GLOSSARY.find((e) => e.id === id); if (g) return { kind: 'glossary', e: g };
  return undefined;
}

export function RefFocusView({ id, canBack, onBack, onClose }: { id: string; canBack: boolean; onBack: () => void; onClose: () => void }): JSX.Element {
  const a = entryById(id);
  return (
    <div className="panel reffocus" data-focus={id} style={{ borderLeft: '3px solid var(--accent-line)' }}>
      <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {/* The digest opens a card from inside the reference — then there is nowhere to go "back" and "from the diagram window" is untrue */}
        <b style={{ fontSize: 13 }}>{canBack ? '📍 Открыто из окна «Схема»' : '📍 Карточка Справочника'}</b>
        {canBack && <button className="primary" onClick={onBack}>← назад</button>}
        <button onClick={onClose} aria-label="закрыть карточку">✕</button>
      </div>
      {a !== undefined ? renderEntry(a) : <div className="muted">Карточки «{id}» в Справочнике нет.</div>}
    </div>
  );
}

// ── digest: short cards on top of the reference ──────────────────────────────
// A props-only view (SSR test): opening a card is a callback, the panel passes openRef there.

/** Russian title of a reference card for the "deeper" link label (or the id if there is no card — a lock catches that). */
export function entryTitle(id: string): string {
  const a = entryById(id);
  if (a === undefined) return id;
  return a.kind === 'glossary' ? a.e.term : a.e.ru;
}

function digestHaystack(c: DigestCard): string {
  return `${c.title} ${c.essence} ${c.symptom} ${c.inModel} ${c.lever} ${c.trap}`;
}

function DigestCardView({ c, onOpen }: { c: DigestCard; onOpen: (id: string) => void }): JSX.Element {
  const row: CSSProperties = { fontSize: 'var(--t-note)', marginTop: 6 };
  return (
    <div className="panel" data-digest={c.id}>
      <b style={{ fontSize: 15 }}>{c.title}</b>
      <div style={{ fontSize: 13, marginTop: 4 }}>{c.essence}</div>
      <div style={row}><b>Как проявляется:</b> {c.symptom}</div>
      <div style={row}><b>Как увидеть в модели:</b> {c.inModel}</div>
      <div style={row}><b>Рычаг:</b> {c.lever}</div>
      <div style={row}>⚠ <b>Ловушка:</b> {c.trap}</div>
      <div className="muted" style={row}>
        <b>Глубже:</b>{' '}
        {c.refs.map((id, i) => (
          <span key={id}>{i > 0 && ' · '}<RefLinkView id={id} onOpen={onOpen}>{entryTitle(id)}</RefLinkView></span>
        ))}
      </div>
    </div>
  );
}

function guideHaystack(g: DigestGuide): string {
  return [g.title, g.intro, ...g.blocks.flatMap((b) => [b.heading, ...b.points])].join(' ');
}

/** The guide is a collapsed panel: the title and the intro are visible at once, the items — on expand. */
function DigestGuideView({ g }: { g: DigestGuide }): JSX.Element {
  return (
    <details className="panel" data-guide={g.id}>
      <summary><b style={{ fontSize: 15 }}>{g.title}</b></summary>
      <div style={{ fontSize: 13, marginTop: 4 }}>{g.intro}</div>
      {g.blocks.map((b) => (
        <div key={b.heading} style={{ fontSize: 'var(--t-note)', marginTop: 8 }}>
          <b>{b.heading}</b>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {b.points.map((p) => <li key={p} style={{ marginTop: 2 }}>{p}</li>)}
          </ul>
        </div>
      ))}
    </details>
  );
}

export function DigestView({ sections, guides = [], needle, onOpen }: { sections: DigestSection[]; guides?: DigestGuide[]; needle: string; onOpen: (id: string) => void }): JSX.Element {
  const guidesShown = guides.filter((g) => needle === '' || refMatches(guideHaystack(g), needle));
  return (
    <>
      <div className="muted" style={{ fontSize: 'var(--t-note)', margin: '4px 0 8px' }}>
        Коротко о главном. Ссылка «Глубже» открывает полную карточку Справочника.
      </div>
      {sections.map((s) => {
        const cards = s.cards.filter((c) => needle === '' || refMatches(digestHaystack(c), needle));
        return (
          <Fragment key={s.id}>
            <h3 data-digest-section={s.id} style={{ margin: '16px 0 6px' }}>{s.label}</h3>
            {s.cards.length === 0
              ? <div className="muted" style={{ fontSize: 13, padding: '4px' }}>(пишется)</div>
              : cards.length === 0
                ? <div className="muted" style={{ fontSize: 13, padding: '4px' }}>Ничего не найдено — измени запрос.</div>
                : cards.map((c) => <DigestCardView key={c.id} c={c} onOpen={onOpen} />)}
          </Fragment>
        );
      })}
      {guides.length > 0 && (
        <>
          <h3 data-digest-section="guides" style={{ margin: '16px 0 6px' }}>Методички</h3>
          {guidesShown.length === 0
            ? <div className="muted" style={{ fontSize: 13, padding: '4px' }}>Ничего не найдено — измени запрос.</div>
            : guidesShown.map((g) => <DigestGuideView key={g.id} g={g} />)}
        </>
      )}
    </>
  );
}

// ── main component ───────────────────────────────────────────────────────────

export function GlossaryPanel(): JSX.Element {
  const [section, setSection] = useState<Section>('symptoms');
  const [q, setQ] = useState('');
  // core
  const [approach, setApproach] = useState<Approach | null>(null);
  const [biz, setBiz] = useState<BusinessType | null>(null);
  // filters of the newer sections
  const [metricCat, setMetricCat] = useState<MetricCategory | null>(null);
  const [termGroup, setTermGroup] = useState<TermGroup | null>(null);
  const [prGroup, setPrGroup] = useState<PrincipleGroup | null>(null);
  // symptoms
  const [symptomId, setSymptomId] = useState<string | null>(null);

  const needle = q.trim().toLowerCase();
  // a card opened from the diagram window
  const refFocus = useStore((s) => s.refFocus);
  const refReturn = useStore((s) => s.refReturn);
  const closeRef = useStore((s) => s.closeRef);
  const openRef = useStore((s) => s.openRef);
  // digest: the card opens at the top of the panel — scroll to it, otherwise a click at the bottom of the list "does nothing"
  const scrollBox = useRef<HTMLDivElement>(null);
  const openFromDigest = (id: string): void => { openRef(id); scrollBox.current?.scrollTo({ top: 0 }); };

  // index id → entry over ALL collections (for symptom refs)
  const byId = useMemo(() => {
    const m = new Map<string, AnyEntry>();
    for (const e of GLOSSARY) m.set(e.id, { kind: 'glossary', e });
    for (const e of REF_TERMS) m.set(e.id, { kind: 'term', e });
    for (const e of REF_METRICS) m.set(e.id, { kind: 'metric', e });
    for (const e of REF_FORMULAS) m.set(e.id, { kind: 'formula', e });
    for (const e of REF_PRINCIPLES) m.set(e.id, { kind: 'principle', e });
    return m;
  }, []);

  // ── filtered lists per section ──
  const coreFiltered = useMemo(() => GLOSSARY.filter((e) => {
    if (approach && e.approach !== approach) return false;
    if (biz && !e.businessTypes.includes(biz)) return false;
    return matchesNeedle({ kind: 'glossary', e }, needle);
  }), [approach, biz, needle]);

  const metricsFiltered = useMemo(() => REF_METRICS.filter((e) => {
    if (metricCat && e.category !== metricCat) return false;
    return matchesNeedle({ kind: 'metric', e }, needle);
  }), [metricCat, needle]);

  const formulasFiltered = useMemo(
    () => REF_FORMULAS.filter((e) => matchesNeedle({ kind: 'formula', e }, needle)),
    [needle],
  );

  const termsFiltered = useMemo(() => REF_TERMS.filter((e) => {
    if (termGroup && e.group !== termGroup) return false;
    return matchesNeedle({ kind: 'term', e }, needle);
  }), [termGroup, needle]);

  const principlesFiltered = useMemo(() => REF_PRINCIPLES.filter((e) => {
    if (prGroup && e.group !== prGroup) return false;
    return matchesNeedle({ kind: 'principle', e }, needle);
  }), [prGroup, needle]);

  const sourcesAll = useMemo(() => Object.values(REF_SOURCES), []);
  const sourcesFiltered = useMemo(() => sourcesAll.filter((s) =>
    needle === '' || refMatches(`${s.label} ${s.note ?? ''}`, needle),
  ), [sourcesAll, needle]);

  const symptomsFiltered = useMemo(() => REF_SYMPTOMS.filter((s) =>
    needle === '' || refMatches(`${s.symptom} ${s.hint ?? ''}`, needle),
  ), [needle]);

  const selectedSymptom = symptomId ? REF_SYMPTOMS.find((s) => s.id === symptomId) ?? null : null;
  // broken refs are silently skipped
  const symptomEntries: AnyEntry[] = useMemo(() => {
    if (!selectedSymptom) return [];
    return selectedSymptom.refs
      .map((id) => byId.get(id))
      .filter((x): x is AnyEntry => Boolean(x));
  }, [selectedSymptom, byId]);

  // group filters are shown only for values that are actually present
  const presentMetricCats = useMemo(
    () => [...new Set(REF_METRICS.map((e) => e.category))], [],
  );
  const presentTermGroups = useMemo(
    () => [...new Set(REF_TERMS.map((e) => e.group))], [],
  );
  const presentPrGroups = useMemo(
    () => [...new Set(REF_PRINCIPLES.map((e) => e.group))], [],
  );

  const anyFilter = approach || biz || metricCat || termGroup || prGroup || q;

  return (
    <div ref={scrollBox} style={{ padding: 16, maxWidth: 900, margin: '0 auto', overflowY: 'auto', height: '100%' }}>
      <h2 style={{ marginTop: 0 }}>📖 Справочник: симптомы, термины, KPI, формулы</h2>
      <div className="muted" style={{ marginBottom: 8, fontSize: 13 }}>
        Формулы сверены с движком (packages/analytic). Данные — из корпуса с реальными источниками.
        <b> Быстрый вход:</b> секция «Симптомы» — ткни, что болит, получишь теорию.
      </div>

      {refFocus !== null && <RefFocusView id={refFocus} canBack={refReturn !== null} onBack={() => closeRef(true)} onClose={() => closeRef(false)} />}

      {/* sections + shared search */}
      <div className="panel">
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {SECTIONS.map((s) => (
            <button key={s.id} className={section === s.id ? 'primary' : ''} onClick={() => setSection(s.id)}>
              {s.label}
            </button>
          ))}
        </div>
        <div className="row" style={{ marginTop: 8, gap: 6, alignItems: 'center' }}>
          <span className="muted">поиск:</span>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="термин / формула / определение (везде)"
            style={{ flex: 1, maxWidth: 340 }}
          />
          {anyFilter && (
            <button onClick={() => {
              setQ(''); setApproach(null); setBiz(null);
              setMetricCat(null); setTermGroup(null); setPrGroup(null);
            }}>сброс</button>
          )}
        </div>
      </div>

      {/* ── DIGEST: 4 sections of short cards ── */}
      {section === 'digest' && <DigestView sections={DIGEST} guides={DIGEST_GUIDES} needle={needle} onOpen={openFromDigest} />}

      {/* ── SYMPTOMS: the "symptom → theory" entry ── */}
      {section === 'symptoms' && (
        <>
          <div className="panel">
            <b style={{ fontSize: 13 }}>Что болит? Ткни симптом:</b>
            {REF_SYMPTOMS.length === 0 ? <FillingUp /> : (
              <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {symptomsFiltered.map((s) => (
                  <button
                    key={s.id}
                    className={symptomId === s.id ? 'primary' : ''}
                    onClick={() => setSymptomId(symptomId === s.id ? null : s.id)}
                  >
                    {s.symptom}
                  </button>
                ))}
              </div>
            )}
          </div>
          {REF_SYMPTOMS.length > 0 && <FoundCount n={symptomsFiltered.length} total={REF_SYMPTOMS.length} />}
          {selectedSymptom && (
            <>
              {selectedSymptom.hint && (
                <div className="panel" style={{ borderLeft: '3px solid var(--accent-line)' }}>
                  <div style={{ fontSize: 13 }}>💡 <b>Направление:</b> {selectedSymptom.hint}</div>
                </div>
              )}
              {symptomEntries.map(renderEntry)}
              {symptomEntries.length === 0 && (
                <div className="muted" style={{ fontSize: 13 }}>Связанные записи ещё наполняются.</div>
              )}
            </>
          )}
          {!selectedSymptom && REF_SYMPTOMS.length > 0 && (
            <div className="muted" style={{ fontSize: 'var(--t-note)' }}>Выбери симптом — покажу подсказку и теорию по нему.</div>
          )}
        </>
      )}

      {/* ── CORE: the old GLOSSARY with its own filters ── */}
      {section === 'core' && (
        <>
          <div className="panel">
            <b style={{ fontSize: 13 }}>Тип бизнеса (что читать):</b>
            <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
              <button className={biz === null ? 'primary' : ''} onClick={() => setBiz(null)}>все</button>
              {BUSINESS_TYPES.map((b) => (
                <button key={b} className={biz === b ? 'primary' : ''} onClick={() => setBiz(b)}>{BUSINESS_LABEL[b]}</button>
              ))}
            </div>
            {biz && (
              <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6, lineHeight: 1.5 }}>
                💡 <b>{BUSINESS_LABEL[biz]}:</b> {BUSINESS_GUIDE[biz]}
              </div>
            )}
            <div style={{ marginTop: 10 }}>
              <b style={{ fontSize: 13 }}>Подход:</b>
              <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                <button className={approach === null ? 'primary' : ''} onClick={() => setApproach(null)}>все</button>
                {APPROACHES.map((a) => (
                  <button key={a} className={approach === a ? 'primary' : ''} onClick={() => setApproach(a)}>{APPROACH_LABEL[a]}</button>
                ))}
              </div>
            </div>
          </div>
          <FoundCount n={coreFiltered.length} total={GLOSSARY.length} />
          {coreFiltered.map((e) => <GlossaryCard key={e.id} e={e} />)}
          {coreFiltered.length === 0 && <div className="muted">Ничего не найдено — ослабь фильтры.</div>}
        </>
      )}

      {/* ── METRICS ── */}
      {section === 'metrics' && (
        REF_METRICS.length === 0 ? <div className="panel"><FillingUp /></div> : (
          <>
            <div className="panel">
              <b style={{ fontSize: 13 }}>Категория:</b>
              <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                <button className={metricCat === null ? 'primary' : ''} onClick={() => setMetricCat(null)}>все</button>
                {presentMetricCats.map((c) => (
                  <button key={c} className={metricCat === c ? 'primary' : ''} onClick={() => setMetricCat(c)}>
                    {METRIC_CATEGORY_LABEL[c]}
                  </button>
                ))}
              </div>
            </div>
            <FoundCount n={metricsFiltered.length} total={REF_METRICS.length} />
            {metricsFiltered.map((e) => <MetricCard key={e.id} e={e} />)}
            {metricsFiltered.length === 0 && <div className="muted">Ничего не найдено — ослабь фильтры.</div>}
          </>
        )
      )}

      {/* ── FORMULAS ── */}
      {section === 'formulas' && (
        REF_FORMULAS.length === 0 ? <div className="panel"><FillingUp /></div> : (
          <>
            <FoundCount n={formulasFiltered.length} total={REF_FORMULAS.length} />
            {formulasFiltered.map((e) => <FormulaCard key={e.id} e={e} />)}
            {formulasFiltered.length === 0 && <div className="muted">Ничего не найдено — измени запрос.</div>}
          </>
        )
      )}

      {/* ── TERMS EN↔RU ── */}
      {section === 'terms' && (
        REF_TERMS.length === 0 ? <div className="panel"><FillingUp /></div> : (
          <>
            <div className="panel">
              <b style={{ fontSize: 13 }}>Группа:</b>
              <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                <button className={termGroup === null ? 'primary' : ''} onClick={() => setTermGroup(null)}>все</button>
                {presentTermGroups.map((g) => (
                  <button key={g} className={termGroup === g ? 'primary' : ''} onClick={() => setTermGroup(g)}>
                    {TERM_GROUP_LABEL[g]}
                  </button>
                ))}
              </div>
            </div>
            <FoundCount n={termsFiltered.length} total={REF_TERMS.length} />
            {termsFiltered.map((e) => <TermCard key={e.id} e={e} />)}
            {termsFiltered.length === 0 && <div className="muted">Ничего не найдено — ослабь фильтры.</div>}
          </>
        )
      )}

      {/* ── PRINCIPLES ── */}
      {section === 'principles' && (
        REF_PRINCIPLES.length === 0 ? <div className="panel"><FillingUp /></div> : (
          <>
            <div className="panel">
              <b style={{ fontSize: 13 }}>Автор / школа:</b>
              <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                <button className={prGroup === null ? 'primary' : ''} onClick={() => setPrGroup(null)}>все</button>
                {presentPrGroups.map((g) => (
                  <button key={g} className={prGroup === g ? 'primary' : ''} onClick={() => setPrGroup(g)}>
                    {PRINCIPLE_GROUP_LABEL[g]}
                  </button>
                ))}
              </div>
            </div>
            <FoundCount n={principlesFiltered.length} total={REF_PRINCIPLES.length} />
            {principlesFiltered.map((e) => <PrincipleCard key={e.id} e={e} />)}
            {principlesFiltered.length === 0 && <div className="muted">Ничего не найдено — ослабь фильтры.</div>}
          </>
        )
      )}

      {/* ── SOURCES ── */}
      {section === 'sources' && (
        sourcesAll.length === 0 ? <div className="panel"><FillingUp /></div> : (
          <>
            <FoundCount n={sourcesFiltered.length} total={sourcesAll.length} />
            {sourcesFiltered.map((s) => <SourceCard key={s.id} e={s} />)}
            {sourcesFiltered.length === 0 && <div className="muted">Ничего не найдено — измени запрос.</div>}
          </>
        )
      )}
    </div>
  );
}
