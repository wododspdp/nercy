/**
 * А2: лента утверждений — «кто что сказал» записывается сразу, во время разговора, одной строкой формы.
 *  • окно шага: форма (фраза, к какому числу, число, вид, роль, дата) + утверждения этого шага;
 *  • сводка без выбора: общая лента, новые сверху; клик — к шагу.
 * Утверждение не меняет модель; «в модель» — принять его число (А1 `enterNumber`: метка, источник, уверенность).
 * Вид, роль и дата после записи остаются (в интервью один человек говорит много), фраза и число — очищаются.
 */
import { useState } from 'react';
import { useSandboxStore } from '../../sandbox-store.js';
import { HAND_KINDS, SOURCE_KIND_LABEL } from '../../logic/param-marks.js';
import { claimAboutLive, claimFeed, claimSpreads, CLAIM_CONFLICT_SHARE, CLAIM_CONFLICT_SHARE_PP, type Claim, type ClaimInput, type ClaimSpread } from '../../logic/claims.js';
import { SANDBOX_SRC, type SandboxNet } from '../../logic/sandbox.js';
import type { SourceKind } from '../../logic/vars/types.js';
import { sourceEnterFields, stationEnterFields, type EnterFieldSpec } from '../../logic/enter-number.js';
import { FIELD_LABEL, edgePathOf } from '../../logic/param-marks.js';

const num = (s: string): number | undefined => {
  const t = s.trim().replace(',', '.');
  return t === '' ? undefined : Number(t);
};

/** число для показа: 4 значащие цифры (0.08000000000000002 → 0.08); хранится как есть */
// ревью d8de4bb (L2): целые — как есть (123456789 не превращать в 123500000), прочее — 6 значащих (шум 1e-17 не виден)
export const shown = (x: number): string => (Number.isInteger(x) ? String(x) : String(Number(x.toPrecision(6))));

const aboutName = (net: SandboxNet, about: string): string =>
  about === 'source' ? 'вход' : net.stations.find((s) => s.id === about)?.label?.trim() || about;

/** Одна строка ленты словами: «интервью · приёмщик · 2026-11-11 — „фраза“ → время τ = 0.3». */
export function claimLine(c: Claim, fieldLabel?: string): string {
  const who = [SOURCE_KIND_LABEL[c.kind], c.role, c.date].filter((x) => x !== undefined && x !== '').join(' · ');
  const num = c.path !== undefined && c.value !== undefined ? ` → ${fieldLabel ?? c.path} = ${shown(c.value)}` : c.path !== undefined ? ` → о числе «${fieldLabel ?? c.path}»` : '';
  return `${who} — «${c.text}»${num}`;
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;
const pp = (x: number): string => `${Math.round(x * 100)} п.п.`;

/**
 * А3: одна строка вилки словами: «время τ: 3 утвержд. → 0.33–1 · ⚠ расходятся на 67% (порог 20%)…».
 * Ревью d8de4bb: доли — порог в п.п. (M3); говорил один человек — не конфликт (L1); округление не равняет разброс
 * порогу (L2: «>20%»); вилка в метке — названа, устаревшая видна (M2).
 */
export function spreadLine(sp: ClaimSpread, label: string, mark?: { lo?: number | undefined; hi?: number | undefined }): string {
  const fmt = sp.share ? pp : pct;
  const limit = sp.share ? CLAIM_CONFLICT_SHARE_PP : CLAIM_CONFLICT_SHARE;
  const by = fmt(sp.spread) === fmt(limit) ? `>${fmt(limit)}` : fmt(sp.spread);
  const wide = sp.share ? sp.spread > CLAIM_CONFLICT_SHARE_PP + 1e-12 : sp.spread > CLAIM_CONFLICT_SHARE;
  const verdict = sp.conflict
    ? ` · ⚠ расходятся на ${by} (порог ${fmt(limit)}) — кто-то ошибается или говорит о разных случаях`
    : wide ? ` · разброс ${by} — говорил один человек, конфликта нет` : ` · сходятся (разброс ${fmt(sp.spread)})`;
  const inMark = mark?.lo !== undefined && mark?.hi !== undefined
    ? (mark.lo === sp.min && mark.hi === sp.max ? ' · вилка взята в метку' : ` · в метке сейчас ${shown(mark.lo)}–${shown(mark.hi)}`)
    : '';
  return `${label}: ${sp.claims.length} утвержд. → ${shown(sp.min)}–${shown(sp.max)}${verdict}${inMark}`;
}

/** Кто что сказал в конфликте: «приёмщик 0.33 ↔ старший 1». */
export function conflictWho(sp: ClaimSpread): string {
  return sp.claims.map((c) => `${c.role ?? SOURCE_KIND_LABEL[c.kind]} ${shown(c.value!)}`).join(' ↔ ');
}

export function ClaimsEditorView({ about, fields, claims, labels, onAdd, onRemove, onAccept, spreads = [], onTakeRange = () => null, marks = {} }: {
  about: string;
  fields: EnterFieldSpec[];
  claims: Claim[];
  /** путь числа → подпись («время τ») */
  labels: Record<string, string>;
  onAdd: (input: ClaimInput) => string | null;
  onRemove: (id: string) => void;
  onAccept: (id: string) => string | null;
  /** А3: вилки из утверждений этого шага */
  spreads?: ClaimSpread[];
  onTakeRange?: (path: string) => string | null;
  /** вилки меток чисел (чтобы видеть взятую / устаревшую) */
  marks?: Record<string, { lo?: number | undefined; hi?: number | undefined }>;
}): JSX.Element {
  const [text, setText] = useState('');
  const [path, setPath] = useState('');
  const [value, setValue] = useState('');
  const [kind, setKind] = useState<SourceKind>('interview');
  const [role, setRole] = useState('');
  const [date, setDate] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const touch = (): void => setErr(null);
  const submit = (): void => {
    const v = num(value);
    if (v !== undefined && Number.isNaN(v)) { setErr('число — число или пусто'); return; }
    const why = onAdd({ text, about, ...(path !== '' ? { path } : {}), ...(v !== undefined ? { value: v } : {}), kind, role, date });
    if (why !== null) { setErr(why); return; }
    setText(''); setValue(''); setErr(null);
  };
  return (
    <details className="panel dsec" data-sec="claims" open>
      <summary><b>Утверждения</b> <span className="muted">{claims.length > 0 ? `${claims.length} · ` : ''}кто что сказал — сразу, по ходу разговора</span></summary>
      <div className="claims">
        <div className="claims__form">
          <input className="claims__text" aria-label="фраза" placeholder="что сказали или увидели" maxLength={200} value={text} onChange={(e) => { setText(e.target.value); touch(); }} />
          <select aria-label="о каком числе" value={path} onChange={(e) => { setPath(e.target.value); if (e.target.value === '') setValue(''); touch(); }}>
            <option value="">— без числа</option>
            {fields.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
          </select>
          <input aria-label="число из фразы" placeholder="число" inputMode="decimal" value={value} disabled={path === ''} onChange={(e) => { setValue(e.target.value); touch(); }} />
          <select aria-label="вид источника утверждения" value={kind} onChange={(e) => { setKind(e.target.value as SourceKind); touch(); }}>
            {HAND_KINDS.map((k) => <option key={k} value={k}>{SOURCE_KIND_LABEL[k]}</option>)}
          </select>
          <input aria-label="кто сказал" placeholder="роль (не фамилия)" maxLength={200} value={role} onChange={(e) => { setRole(e.target.value); touch(); }} />
          <input type="date" aria-label="когда сказали" value={date} onChange={(e) => { setDate(e.target.value); touch(); }} />
          <button type="button" aria-label="записать утверждение" onClick={submit}>Записать</button>
          {err !== null && <div className="mech__err" role="alert">⛔ {err}</div>}
        </div>
        {spreads.length > 0 && (
          <ul className="claims__spreads">
            {spreads.map((sp) => (
              <li key={sp.path} data-spread={sp.path} {...(sp.conflict ? { 'data-conflict': 'yes' } : {})} className={sp.conflict ? 'callout callout--warn' : ''}>
                <span>{spreadLine(sp, labels[sp.path] ?? sp.path, marks[sp.path])}{sp.conflict ? ` (${conflictWho(sp)})` : ''}</span>
                {/* ревью d8de4bb (M1/M2): вилки-точки нет; уже взятую — не предлагаем снова */}
                {sp.min < sp.max && !(marks[sp.path]?.lo === sp.min && marks[sp.path]?.hi === sp.max) && (
                  <button type="button" aria-label={`взять вилку: ${labels[sp.path] ?? sp.path}`} title="крайние утверждения → вилка мин–макс этого числа (идёт в «Что сильнее всего влияет»)"
                    onClick={() => setErr(onTakeRange(sp.path))}>взять вилку</button>
                )}
              </li>
            ))}
          </ul>
        )}
        {claims.length === 0
          ? <div className="note muted" data-note="claims-empty">пока ни одного — запиши, что сказали про этот шаг</div>
          : (
            <ul className="claims__list">
              {claims.map((c) => (
                <li key={c.id} data-claim={c.id}>
                  <span>{claimLine(c, c.path !== undefined ? labels[c.path] : undefined)}</span>
                  {c.path !== undefined && c.value !== undefined && (
                    <button type="button" aria-label={`в модель: ${c.id}`} title="число утверждения — в модель, с этим источником"
                      onClick={() => { const why = onAccept(c.id); setErr(why); }}>в модель</button>
                  )}
                  <button type="button" aria-label={`убрать утверждение ${c.id}`} onClick={() => onRemove(c.id)}>✕</button>
                </li>
              ))}
            </ul>
          )}
      </div>
    </details>
  );
}

/** Подпись числа словами по пути: «время τ», «доля → Приёмка» (шаг удалён — путь как есть). */
export function pathLabel(net: SandboxNet, path: string): string {
  const e = edgePathOf(path);
  if (e !== null) return `доля → ${e.to === 'SINK' ? 'выход' : aboutName(net, e.to)}`;
  const f = path.slice(path.lastIndexOf('.') + 1);
  return (FIELD_LABEL as Record<string, string>)[f] ?? path;
}

/** Какие числа можно назвать в утверждении: те же, что в форме ввода (А1). */
export function claimFields(net: SandboxNet, about: string): EnterFieldSpec[] {
  return about === 'source' ? sourceEnterFields(net) : stationEnterFields(net, about);
}

export function ClaimsEditor({ about }: { about: string }): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const fields = claimFields(net, about);
  const add = useSandboxStore((s) => s.addClaim);
  const remove = useSandboxStore((s) => s.removeClaim);
  const accept = useSandboxStore((s) => s.acceptClaim);
  const takeRange = useSandboxStore((s) => s.takeClaimRange);
  return <ClaimsEditorView key={about} about={about} fields={fields} claims={claimFeed(net, about)} labels={Object.fromEntries(claimFeed(net, about).filter((c) => c.path !== undefined).map((c) => [c.path!, pathLabel(net, c.path!)]))} onAdd={add} onRemove={remove} onAccept={accept} spreads={claimSpreads(net, about)} onTakeRange={takeRange} marks={net.params ?? {}} />;
}

/** Общая лента (сводка без выбора): новые сверху, шаг словами; удалённый шаг — помечен, утверждение не теряется. */
export function ClaimsFeedView({ net, onPick, limit = 30 }: { net: SandboxNet; onPick: (about: string) => void; limit?: number }): JSX.Element | null {
  const feed = claimFeed(net);
  if (feed.length === 0) return null;
  const conflicts = claimSpreads(net).filter((sp) => sp.conflict);
  return (
    <details className="panel dsec" data-sec="claims-feed" open>
      <summary><b>Лента утверждений</b> <span className="muted">{feed.length}</span>{conflicts.length > 0 && <b className="t-warn" data-note="conflicts"> · ⚠ расхождений: {conflicts.length}</b>}</summary>
      {conflicts.length > 0 && (
        <ul className="claims__spreads">
          {conflicts.map((sp) => (
            <li key={sp.path} data-conflict={sp.path} className="callout callout--warn">
              <button type="button" className="linklike" onClick={() => onPick(sp.about)}>{aboutName(net, sp.about)}</button>
              {' · '}{spreadLine(sp, pathLabel(net, sp.path), net.params?.[sp.path])} ({conflictWho(sp)})
            </li>
          ))}
        </ul>
      )}
      <ul className="claims__list">
        {feed.slice(0, limit).map((c) => {
          const live = claimAboutLive(net, c.about);
          return (
            <li key={c.id} data-claim={c.id} {...(live ? {} : { 'data-dead': 'about' })}>
              {live
                ? <button type="button" className="linklike" onClick={() => onPick(c.about)}>{aboutName(net, c.about)}</button>
                : <span className="muted">{c.about} (шага нет)</span>}
              {': '}{claimLine(c, c.path !== undefined ? pathLabel(net, c.path) : undefined)}
            </li>
          );
        })}
      </ul>
      {feed.length > limit && <div className="note muted">и ещё {feed.length - limit} — в окнах шагов</div>}
    </details>
  );
}

/** Куда вести клик по записи ленты: «вход» — к окну входа (там его утверждения), шаг — к шагу. */
export const pickTarget = (about: string): string => (about === 'source' ? SANDBOX_SRC : about);

export function ClaimsFeed(): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  const select = useSandboxStore((s) => s.select);
  // ревью a69554e (M3): «вход» — к окну входа (там его утверждения), не в сводку
  return <ClaimsFeedView net={net} onPick={(about) => select(pickTarget(about))} />;
}
