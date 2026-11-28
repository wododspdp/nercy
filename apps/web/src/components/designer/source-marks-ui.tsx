/**
 * Provenance of the SOURCE numbers — λ and the arrival spread cv. The same job as for a step
 * (`ParamMarksEditorView` in layers-ui.tsx): the mark through `retagParamMark` (the old measured number and the journal do
 * not stick to the new number), a min–max range (λ > 0, cv ≥ 0 — the rule is in `setMark`, the error goes to the store message),
 * sources through `MarkSources`, the "edited after measurement" reason from `originOf`. Before this the flow mark
 * could be set only in the diagram file.
 *
 * With a λ(t) profile (`net.source.profile`) the engine does not take the λ field — the profile generates the flow, and λ is
 * only a reference (it is not shown on the canvas, plain-words.ts `sourceLabel`); the arrival spread cv has no effect at all
 * with a profile (SourceProfile.tsx). So with a profile: the λ row does not print λ as "the flow" but says
 * "hourly profile" and shows the range as a SCALE of the profile (as `withParam` applies it: all hours × edge/λ);
 * the cv row is marked "no effect", without range fields (the mark stays a description).
 */
import { useSandboxStore } from '../../sandbox-store.js';
import { FIELD_LABEL, TAG_LABEL, PARAM_TAGS, type ParamMark, type ParamTag } from '../../logic/param-marks.js';
import { profileMeanRate, type SandboxNet } from '../../logic/sandbox.js';
import { MarkSources, originsFor, type MarkOrigin } from './layers-ui.js';
import { EnterNumberForm } from './enter-number-ui.js';
import { ClaimsEditor } from './claims-ui.js';
import { sourceEnterFields, modelEnterFields } from '../../logic/enter-number.js';

/** Flow mark paths — the same as in `net.params` of the diagram file. */
export const SOURCE_MARK_FIELDS = ['lambda', 'cv'] as const;
export type SourceMarkField = (typeof SOURCE_MARK_FIELDS)[number];
export const sourceMarkPath = (f: SourceMarkField): string => `source.${f}`;

const STALE_PICK = '__stale';
const fmt = (x: number): string => String(Math.round(x * 100) / 100);

/**
 * The profile scale that an edge of the λ range gives: with a profile `withParam` (param-marks.ts) multiplies ALL steps
 * (or base and amp of a sine) by edge / λ; for λ ≤ 0 — by 1. The same formula here — only for the label.
 */
export const profileScale = (edge: number, lambda: number): number => (lambda > 0 ? edge / lambda : 1);

export function SourceMarksEditorView({ values, marks, origins, profile, onMark, onRetag }: {
  values: Record<SourceMarkField, number>;
  marks: Record<string, ParamMark>;
  /** the mark and reason as `originOf` sees them (a corrected "measured" is "conditional", with a reason) */
  origins: Record<string, MarkOrigin>;
  /** a λ(t) profile is set: the mean rate of the profile; no profile — undefined */
  profile?: { mean: number } | undefined;
  onMark: (path: string, mark: ParamMark | undefined) => void;
  onRetag: (path: string, tag: ParamTag | undefined) => void;
}): JSX.Element {
  const fin = (s: string): number | undefined => (s.trim() === '' || !Number.isFinite(Number(s.replace(',', '.'))) ? undefined : Number(s.replace(',', '.')));
  const tags = SOURCE_MARK_FIELDS.map(sourceMarkPath).filter((p) => marks[p] !== undefined).map((p) => origins[p]?.tag ?? marks[p]!.tag);
  const gaps = tags.filter((t) => t === 'gap').length;
  const profiled = profile !== undefined;
  return (
    <details className="panel dsec" data-sec="source-marks" style={{ marginTop: 8 }}>
      <summary><b>Происхождение чисел потока</b> <span className="muted">{tags.length - gaps} из {SOURCE_MARK_FIELDS.length} названо{gaps > 0 ? ` · ${gaps} не задано` : ''}</span></summary>
      <div className="param-marks">
        {SOURCE_MARK_FIELDS.map((f) => {
          const path = sourceMarkPath(f);
          const label = FIELD_LABEL[f];
          const m = marks[path];
          const tag = m === undefined ? undefined : origins[path]?.tag ?? m.tag;
          const stale = m === undefined ? undefined : origins[path]?.staleNote;
          // with a profile the engine does not use cv — it needs no range, the mark stays a description
          const inert = profiled && f === 'cv';
          const scaled = profiled && f === 'lambda';
          return (
            <div key={f} className="param-marks__row" data-path={path} data-tag={tag ?? 'none'} {...(inert ? { 'data-inert': 'profile' } : {})}>
              <span className="param-marks__name">
                {scaled
                  ? <>поток: профиль по часам <span className="muted">(в среднем ≈ {fmt(profile.mean)}; поле λ {values.lambda} — ориентир для масштаба)</span></>
                  : <>{label} <b>{values[f]}</b></>}
              </span>
              {/* as for a step: a corrected "measured" is shown as "conditional" — a hint option, any choice is a new claim */}
              <select value={stale !== undefined ? STALE_PICK : tag ?? ''} aria-label={`метка: ${label}`}
                onChange={(e) => onRetag(path, e.target.value === '' ? undefined : e.target.value as ParamTag)}>
                {stale !== undefined && <option value={STALE_PICK} disabled>условно — правлено после замера, выбери метку</option>}
                <option value="">— не помечено</option>
                {PARAM_TAGS.map((t) => <option key={t} value={t}>{TAG_LABEL[t]}</option>)}
              </select>
              {inert && <div className="note muted" data-note="inert-profile">не действует при профиле λ(t): разброс прихода задаёт сам профиль — метка только описание, вилки нет</div>}
              {m !== undefined && (
                <span className="param-marks__range">
                  {!inert && (
                    <>
                      <input aria-label={`мин: ${label}`} placeholder="мин" defaultValue={m.lo ?? ''} key={`lo${m.lo ?? ''}`}
                        onBlur={(e) => { const lo = fin(e.target.value); const { lo: _o, ...rest } = m; onMark(path, lo === undefined ? rest : { ...rest, lo }); }} />
                      –
                      <input aria-label={`макс: ${label}`} placeholder="макс" defaultValue={m.hi ?? ''} key={`hi${m.hi ?? ''}`}
                        onBlur={(e) => { const hi = fin(e.target.value); const { hi: _o, ...rest } = m; onMark(path, hi === undefined ? rest : { ...rest, hi }); }} />
                    </>
                  )}
                  {scaled && (m.lo !== undefined || m.hi !== undefined) && (
                    <span className="muted" data-note="profile-scale">
                      {' '}= профиль ×{m.lo !== undefined ? fmt(profileScale(m.lo, values.lambda)) : '?'} … ×{m.hi !== undefined ? fmt(profileScale(m.hi, values.lambda)) : '?'}
                    </span>
                  )}
                  {/* an old source text without a kind (from a file) is visible and editable until it is moved into the sources */}
                  {m.source !== undefined && (
                    <input className="param-marks__src" aria-label={`источник: ${label}`} placeholder="кто / откуда, когда" maxLength={200}
                      title="текст без вида источника — перенеси в источник ниже (вид, роль, дата) и сотри здесь"
                      defaultValue={m.source} key={`src${m.source}`}
                      onBlur={(e) => { const src = e.target.value.trim(); if (src === (m.source ?? '')) return; const { source: _o, ...rest } = m; onMark(path, src === '' ? rest : { ...rest, source: src }); }} />
                  )}
                </span>
              )}
              {m !== undefined && tag !== 'gap' && <MarkSources key={path} path={path} label={label} mark={m} onMark={onMark} confidence={origins[path]?.confidence} stale={stale !== undefined} />}
              {m !== undefined && tag === 'gap' && <div className="note muted" data-note="gap-sources">источник — после выбора метки</div>}
              {stale !== undefined && <div className="note muted" data-note="stale">⚠ {stale} — выбери метку заново, если число проверено</div>}
            </div>
          );
        })}
      </div>
      <div className="note muted hint">
        «Не задано» — число стоит, чтобы модель считалась, но его никто не называл; снимется, когда впишешь своё (если твоё число совпало с заглушкой — выбери метку сам).
        {' '}Вилка: поток λ — больше нуля, разброс прихода — от нуля. Вилка идёт в «Что сильнее всего влияет» — плечи до краёв вилки.
        {profiled && (
          <span data-note="profile-hint">
            {' '}При профиле λ(t) края вилки λ — не поток, а МАСШТАБ всего профиля: перебор умножает каждый час профиля на край ÷ поле λ ({values.lambda}); форма по часам та же.
          </span>
        )}
      </div>
    </details>
  );
}

/** View data from the network (pure, checkable without the store): source numbers, only `source.*` marks, their provenance and the profile. */
export function sourceMarksProps(net: SandboxNet): Pick<Parameters<typeof SourceMarksEditorView>[0], 'values' | 'marks' | 'origins' | 'profile'> {
  const marks = Object.fromEntries(Object.entries(net.params ?? {}).filter(([p]) => p.startsWith('source.')));
  return {
    values: { lambda: net.source.lambda, cv: net.source.cv },
    marks,
    origins: originsFor(net, Object.keys(marks)),
    profile: net.source.profile === undefined ? undefined : { mean: profileMeanRate(net.source.profile) },
  };
}

type SandboxStoreState = ReturnType<typeof useSandboxStore.getState>;
/** Store selector hook; a parameter so that the wrapper wiring can be checked by a call without React (test). */
export type SourceMarksStoreHook = <T>(sel: (s: SandboxStoreState) => T) => T;

/*
 * Under a challenge the editor is NOT locked (unlike the λ/cv fields in the inspector): the mark, range and sources
 * describe the number, they are not physics (store: `setParamMark` bypasses withNet; diagnosis-lock.test.ts keeps
 * setParamMark among cosmetic actions — "does not change physics"). The challenge keeps the flow itself unchanged.
 */
export function SourceMarksEditor({ useStore = useSandboxStore }: { useStore?: SourceMarksStoreHook } = {}): JSX.Element {
  const net = useStore((s) => s.net);
  const setParamMark = useStore((s) => s.setParamMark);
  const retagParamMark = useStore((s) => s.retagParamMark);
  const enter = useStore((s) => s.enterParamNumber);
  // entering a source number in one action (with a λ(t) profile there are no fields — the form is not shown);
  // claims about the source are here too (earlier they could be recorded only through a file)
  return <><EnterNumberForm fields={sourceEnterFields(net)} onEnter={enter} title="Ввести число потока" /><SourceMarksEditorView {...sourceMarksProps(net)} onMark={setParamMark} onRetag={retagParamMark} />
    {/* people's rates, request types, the time unit — also with a source */}
    <EnterNumberForm fields={modelEnterFields(net)} onEnter={enter} title="Ввести число модели (ставки, типы, единица)" />
    <ClaimsEditor about="source" /></>;
}
