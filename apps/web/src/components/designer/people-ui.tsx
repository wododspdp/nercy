/**
 * The people layer in the step window: the process "family" and "critical" for a step, "service" for a person.
 * The layer (logic/layers/people.ts) read these fields from layer values, but there was nowhere to set them in the UI: 8 steps
 * of one manager's work counted as 8 processes → a switching penalty above 100 % with a far lower load in the run.
 *
 * The view takes props (SSR test), writes are pure functions over `layerValues` (a test without a browser), the store
 * wrapper is like `SideNodeEditor` in layers-ui.tsx (`useSandboxStore.setState`).
 */
import { useState, type JSX } from 'react';
import { useSandboxStore } from '../../sandbox-store.js';
import { PEOPLE_FAMILY_MAX } from '../../logic/sandbox.js';
import { layerKey, type LayerValues } from '../../logic/layers/types.js';
import { setField } from '../../logic/layers/values.js';
import { looksLikeSecret } from '../../logic/secrets.js';

/** Text of the process family field → value: empty — clear; longer than the limit or looks like a secret — refusal. */
export function readFamily(text: string): { value: string | undefined } | { error: string } {
  const t = text.trim();
  if (t === '') return { value: undefined };
  if (t.length > PEOPLE_FAMILY_MAX) return { error: `семья — до ${PEOPLE_FAMILY_MAX} символов` };
  if (looksLikeSecret(t) !== null) return { error: 'похоже на секрет — не сохраняем (значение не показано)' };
  return { value: t };
}

/*
 * A cleared value is written as an EXPLICIT "no" — an empty family, `false` — not by deleting the field. An undo of
 * another edit merges the layer snapshot with the current values per target record (`{...snap.values, ...current}`):
 * a deleted record was taken from the snapshot, and the cleared flag came back. The people layer reads '' as "no
 * family" and false as "no"; a cleared value does not go into the scene file (`cleanPeople`).
 */
/** Step family: `undefined` — cleared (written as empty). */
export const writeFamily = (v: LayerValues, sys: string, stationId: string, family: string | undefined): LayerValues =>
  setField(v, sys, 'people', stationId, 'family', family ?? '');
/** "Critical": a cleared checkbox is `false`. */
export const writeCritical = (v: LayerValues, sys: string, stationId: string, on: boolean): LayerValues =>
  setField(v, sys, 'people', stationId, 'critical', on);
/** "Service account" for a pool person; cleared — `false`. */
export const writeService = (v: LayerValues, sys: string, personId: string, on: boolean): LayerValues =>
  setField(v, sys, 'people', personId, 'service', on);

/**
 * Leaving the family field: null — the text did not change (after trimming), nothing to write; otherwise the error and
 * what to show in the field — on refusal the earlier value (a rejected text used to stay in the field as if saved).
 */
export function blurFamily(text: string, family: string, onFamily: (text: string) => string | null): { err: string; shown: string } | null {
  if (text.trim() === family) return null;
  const err = onFamily(text);
  return err === null ? { err: '', shown: text } : { err, shown: family };
}

export interface PeoplePerson { id: string; label?: string; service: boolean }

export function StationFamilyView({ stationId, pool, family, critical, persons, onFamily, onCritical, onService }: {
  stationId: string;
  /** a step staffed from shared people — the people layer counts only such steps */
  pool: boolean;
  family: string;
  critical: boolean;
  /** pool people who can do this step */
  persons: PeoplePerson[];
  onFamily: (text: string) => string | null;
  onCritical: (on: boolean) => void;
  onService: (personId: string, on: boolean) => void;
}): JSX.Element {
  const [err, setErr] = useState('');
  return (
    <details className="panel dsec" data-sec="people-family">
      <summary><b>Люди шага: семья и критичность</b> <span className="muted">{family !== '' ? `семья «${family}»` : 'без семьи'}{critical ? ' · критичный' : ''}</span></summary>
      {!pool && <div className="note muted">Шаг не из общих людей — слой «Люди» его не считает.</div>}
      <div className="mech__row" data-people="family">
        <span title="шаги одной семьи для человека — одна работа: переключение между ними не штрафуется">Семья процесса</span>
        <input aria-label={`семья процесса ${stationId}`} maxLength={PEOPLE_FAMILY_MAX} defaultValue={family} key={`${stationId}|${family}`}
          placeholder="напр. выдача"
          onBlur={(e) => {
            const r = blurFamily(e.target.value, family, onFamily);
            if (r === null) return;
            setErr(r.err);
            if (r.err !== '') e.target.value = r.shown;
          }} />
      </div>
      <div className="note muted hint">шаги одной семьи для человека — одна работа: переключение между ними не штрафуется. Пусто — снять.</div>
      <label className="mech__row" data-people="critical">
        <input type="checkbox" aria-label={`критичный ${stationId}`} checked={critical} onChange={(e) => onCritical(e.target.checked)} />
        Критичный (без замены — красный)
      </label>
      {persons.map((p) => (
        <label key={p.id} className="mech__row" data-people-service={p.id}>
          <input type="checkbox" aria-label={`служебный ${p.id}`} checked={p.service} onChange={(e) => onService(p.id, e.target.checked)} />
          {p.label ?? p.id}: служебный аккаунт (робот, интеграция — не человек)
        </label>
      ))}
      {err !== '' && <div className="mech__err" role="alert">⛔ {err}</div>}
    </details>
  );
}

export function StationPeopleFamily({ nodeId }: { nodeId: string }): JSX.Element | null {
  const values = useSandboxStore((s) => s.layerValues);
  const systemId = useSandboxStore((s) => s.systemId);
  const net = useSandboxStore((s) => s.net);
  const st = net.stations.find((s) => s.id === nodeId);
  if (st === undefined) return null;
  const fields = values[layerKey(systemId, 'people', nodeId)] ?? {};
  const family = typeof fields['family'] === 'string' ? fields['family'] : '';
  const persons = (net.resources ?? []).filter((r) => (r.skills[nodeId] ?? 0) > 0).map((r) => ({
    id: r.id, ...(r.label !== undefined ? { label: r.label } : {}),
    service: values[layerKey(systemId, 'people', r.id)]?.['service'] === true,
  }));
  const write = (f: (v: LayerValues, sys: string) => LayerValues): void =>
    useSandboxStore.setState((s) => ({ layerValues: f(s.layerValues, s.systemId) }));
  // key — a field error (view state) does not move to another step when the selection changes
  return <StationFamilyView key={nodeId} stationId={nodeId} pool={st.staffedBy === 'pool'} family={family} critical={fields['critical'] === true} persons={persons}
    onFamily={(text) => {
      const r = readFamily(text);
      if ('error' in r) return r.error;
      write((v, sys) => writeFamily(v, sys, nodeId, r.value));
      return null;
    }}
    onCritical={(on) => write((v, sys) => writeCritical(v, sys, nodeId, on))}
    onService={(id, on) => write((v, sys) => writeService(v, sys, id, on))} />;
}
