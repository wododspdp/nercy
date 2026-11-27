/**
 * Б2/Б3 шаг 2 (поток): происхождение чисел ВХОДА — λ и разброс прихода cv. Та же работа, что у шага
 * (`ParamMarksEditorView` в layers-ui.tsx): метка через `retagParamMark` (старое число замера и журнал к новому
 * числу не прилипают), вилка мин–макс (λ > 0, cv ≥ 0 — правило в `setMark`, ошибка уходит в сообщение стора),
 * источники через `MarkSources`, причина «правлено после замера» из `originOf`. До этого метку потока ставили
 * только в файле схемы.
 *
 * Аудит da31bc0: при профиле λ(t) (`net.source.profile`) движок поле λ не берёт — поток рождает профиль, а λ лишь
 * ориентир (ревью 07.11 убрало это число с холста, plain-words.ts `sourceLabel`); разброс прихода cv при профиле
 * не действует вовсе (SourceProfile.tsx). Поэтому при профиле: строка λ не печатает λ как «поток», а говорит
 * «профиль по часам» и показывает вилку как МАСШТАБ профиля (так её применяет `withParam`: все часы × край/λ);
 * строка cv — с пометкой «не действует», без полей вилки (метка остаётся описанием).
 */
import { useSandboxStore } from '../../sandbox-store.js';
import { FIELD_LABEL, TAG_LABEL, PARAM_TAGS, type ParamMark, type ParamTag } from '../../logic/param-marks.js';
import { profileMeanRate, type SandboxNet } from '../../logic/sandbox.js';
import { MarkSources, originsFor, type MarkOrigin } from './layers-ui.js';
import { EnterNumberForm } from './enter-number-ui.js';
import { ClaimsEditor } from './claims-ui.js';
import { sourceEnterFields, modelEnterFields } from '../../logic/enter-number.js';

/** Пути меток потока — те же, что в `net.params` файла схемы. */
export const SOURCE_MARK_FIELDS = ['lambda', 'cv'] as const;
export type SourceMarkField = (typeof SOURCE_MARK_FIELDS)[number];
export const sourceMarkPath = (f: SourceMarkField): string => `source.${f}`;

const STALE_PICK = '__stale';
const fmt = (x: number): string => String(Math.round(x * 100) / 100);

/**
 * Масштаб профиля, который даст край вилки λ: `withParam` (param-marks.ts) при профиле умножает ВСЕ ступени
 * (или base и amp синусоиды) на край / λ; при λ ≤ 0 — на 1. Здесь та же формула — только для подписи.
 */
export const profileScale = (edge: number, lambda: number): number => (lambda > 0 ? edge / lambda : 1);

export function SourceMarksEditorView({ values, marks, origins, profile, onMark, onRetag }: {
  values: Record<SourceMarkField, number>;
  marks: Record<string, ParamMark>;
  /** метка и причина — как их видит `originOf` (поправленный «замер» — «условно», с причиной) */
  origins: Record<string, MarkOrigin>;
  /** задан профиль λ(t): средняя интенсивность профиля; нет профиля — undefined */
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
          // при профиле cv движком не используется — вилка ему не нужна, метка остаётся описанием
          const inert = profiled && f === 'cv';
          const scaled = profiled && f === 'lambda';
          return (
            <div key={f} className="param-marks__row" data-path={path} data-tag={tag ?? 'none'} {...(inert ? { 'data-inert': 'profile' } : {})}>
              <span className="param-marks__name">
                {scaled
                  ? <>поток: профиль по часам <span className="muted">(в среднем ≈ {fmt(profile.mean)}; поле λ {values.lambda} — ориентир для масштаба)</span></>
                  : <>{label} <b>{values[f]}</b></>}
              </span>
              {/* как у шага: у поправленного «замера» показан «условно» — пункт-подсказка, любой выбор — новое утверждение */}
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
                  {/* старый текст источника без вида (из файла) — виден и правится, пока его не перенесли в источники */}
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

/** Данные вью из сети (чистая, для проверки без стора): числа входа, метки только `source.*`, их происхождение и профиль. */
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
/** Хук-селектор стора; параметр — чтобы проводку обёртки можно было проверить вызовом без React (тест). */
export type SourceMarksStoreHook = <T>(sel: (s: SandboxStoreState) => T) => T;

/*
 * Под челленджем редактор НЕ запирается (в отличие от полей λ/cv в инспекторе): метка, вилка и источники —
 * описание числа, а не физика (стор: `setParamMark` идёт мимо withNet; diagnosis-lock.test.ts держит
 * setParamMark в косметике — «физику не меняет»). Сам поток челлендж держит неизменным.
 */
export function SourceMarksEditor({ useStore = useSandboxStore }: { useStore?: SourceMarksStoreHook } = {}): JSX.Element {
  const net = useStore((s) => s.net);
  const setParamMark = useStore((s) => s.setParamMark);
  const retagParamMark = useStore((s) => s.retagParamMark);
  const enter = useStore((s) => s.enterParamNumber);
  // А1: ввод числа входа одним действием (при профиле λ(t) полей нет — форма не показывается)
  // ревью a69554e (M3): утверждения о входе — здесь же (раньше записать их можно было только файлом)
  return <><EnterNumberForm fields={sourceEnterFields(net)} onEnter={enter} title="Ввести число потока" /><SourceMarksEditorView {...sourceMarksProps(net)} onMark={setParamMark} onRetag={retagParamMark} />
    {/* Б2/Б3: ставки людей, типы заявок, единица времени — тоже с источником */}
    <EnterNumberForm fields={modelEnterFields(net)} onEnter={enter} title="Ввести число модели (ставки, типы, единица)" />
    <ClaimsEditor about="source" /></>;
}
