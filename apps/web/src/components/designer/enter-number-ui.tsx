/**
 * "Enter a number" — one form and one click: which number, the value, the range, who said it / where from, the date,
 * a note, "decided". The person does not choose the mark: it is derived from the source kind (`TAG_BY_KIND`) and shown before saving.
 * After saving, the kind, role and date stay (one person names several numbers in a row in an interview), the number,
 * range and note are cleared. On refusal the reason is under the form and the typed input stays.
 */
import { useState } from 'react';
import { HAND_KINDS, SOURCE_KIND_LABEL, TAG_LABEL, sameMarkedNumber } from '../../logic/param-marks.js';
import { TAG_BY_KIND, type EnterInput } from '../../logic/enter-number.js';
import type { SourceKind } from '../../logic/vars/types.js';

export interface EnterField { path: string; label: string; value?: number }

const num = (s: string): number | undefined => {
  const t = s.trim().replace(',', '.');
  return t === '' ? undefined : Number(t);
};

/** What to say after saving: for "the same number" (within tolerance) the model keeps the earlier one — that is what we name. */
export function doneText(field: EnterField, v: number): string {
  return field.value !== undefined && sameMarkedNumber(field.path, field.value, v)
    ? `записано: ${field.label} = ${field.value} (то же, что в модели) — источник добавлен`
    : `записано: ${field.label} = ${v}`;
}

export function EnterNumberForm({ fields, onEnter, title = 'Ввести число', defaultKind = 'interview' }: {
  fields: EnterField[];
  onEnter: (path: string, input: EnterInput) => string | null;
  title?: string;
  /** source kind when the form opens */
  defaultKind?: SourceKind;
}): JSX.Element | null {
  const [path, setPath] = useState(fields[0]?.path ?? '');
  const [value, setValue] = useState('');
  const [lo, setLo] = useState('');
  const [hi, setHi] = useState('');
  const [kind, setKind] = useState<SourceKind>(defaultKind);
  const [role, setRole] = useState('');
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [decided, setDecided] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (fields.length === 0) return null;
  const field = fields.find((f) => f.path === path) ?? fields[0]!;
  const touch = (): void => { setErr(null); setDone(null); };
  const submit = (): void => {
    const v = num(value);
    const l = num(lo);
    const h = num(hi);
    // empty = empty: nothing is saved without a number (the current one is not silently substituted)
    if (v === undefined || Number.isNaN(v)) { setErr('впиши число'); return; }
    if (Number.isNaN(l) || Number.isNaN(h)) { setErr('мин и макс — числа или пусто'); return; }
    const why = onEnter(field.path, { value: v, lo: l, hi: h, kind, role, date, note, decided });
    if (why !== null) { setErr(why); return; }
    // "the same number" within tolerance — the model keeps the earlier one; we say what is in the model
    setDone(doneText(field, v));
    setValue(''); setLo(''); setHi(''); setNote(''); setDecided(false); setErr(null);
  };
  return (
    <details className="panel dsec" data-sec="enter-number" open>
      <summary><b>{title}</b> <span className="muted">значение + вилка + кто сказал — одним нажатием</span></summary>
      <div className="enter-number">
        <label>число{' '}
          <select aria-label="какое число" value={field.path} onChange={(e) => { setPath(e.target.value); touch(); }}>
            {fields.map((f) => <option key={f.path} value={f.path}>{f.label} (сейчас {f.value ?? 'не задано'})</option>)}
          </select>
        </label>
        <input aria-label="значение" placeholder={`значение (сейчас ${field.value ?? 'не задано'})`} inputMode="decimal" value={value} onChange={(e) => { setValue(e.target.value); touch(); }} />
        <input aria-label="мин" placeholder="мин" inputMode="decimal" value={lo} onChange={(e) => { setLo(e.target.value); touch(); }} />
        –
        <input aria-label="макс" placeholder="макс" inputMode="decimal" value={hi} onChange={(e) => { setHi(e.target.value); touch(); }} />
        <select aria-label="откуда число" value={kind} onChange={(e) => { setKind(e.target.value as SourceKind); touch(); }}>
          {HAND_KINDS.map((k) => <option key={k} value={k}>{SOURCE_KIND_LABEL[k]}</option>)}
        </select>
        <input aria-label="кто сказал (роль)" placeholder="роль (не фамилия)" maxLength={200} value={role} onChange={(e) => { setRole(e.target.value); touch(); }} />
        <input type="date" aria-label="дата" value={date} onChange={(e) => { setDate(e.target.value); touch(); }} />
        <input aria-label="заметка" placeholder="откуда / что именно" maxLength={200} value={note} onChange={(e) => { setNote(e.target.value); touch(); }} />
        <label><input type="checkbox" aria-label="решено" checked={decided} onChange={(e) => { setDecided(e.target.checked); touch(); }} /> решено</label>
        <button type="button" aria-label="записать число" onClick={submit}>Записать</button>
        <div className="note muted" data-note="enter-tag">
          метка будет: <b>{TAG_LABEL[TAG_BY_KIND[kind]]}</b> (по виду «{SOURCE_KIND_LABEL[kind]}»); то же число, что в модели, — источник добавится к прежним
        </div>
        {err !== null && <div className="mech__err" role="alert">⛔ {err}</div>}
        {done !== null && <div className="note" role="status" data-note="enter-done">✓ {done}</div>}
      </div>
    </details>
  );
}
