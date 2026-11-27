/**
 * Слой «Люди» в окне шага (private reference case, 09.11): «семья» процесса и «критичный» у шага, «служебный» у человека.
 * Слой (logic/layers/people.ts) читал эти поля из значений слоя, но задать их в интерфейсе было негде: 8 шагов одной
 * работы менеджера считались 8 процессами → штраф переключения «148 %» при 37 % в прогоне.
 *
 * Вид — на пропсах (SSR-тест), запись — чистые функции над `layerValues` (тест без браузера), обёртка со стором —
 * как `SideNodeEditor` в layers-ui.tsx (`useSandboxStore.setState`).
 */
import { useState, type JSX } from 'react';
import { useSandboxStore } from '../../sandbox-store.js';
import { PEOPLE_FAMILY_MAX } from '../../logic/sandbox.js';
import { layerKey, type LayerValues } from '../../logic/layers/types.js';
import { setField } from '../../logic/layers/values.js';
import { looksLikeSecret } from '../../logic/secrets.js';

/** Текст поля «Семья процесса» → значение: пусто — снять; длиннее предела или похоже на секрет — отказ. */
export function readFamily(text: string): { value: string | undefined } | { error: string } {
  const t = text.trim();
  if (t === '') return { value: undefined };
  if (t.length > PEOPLE_FAMILY_MAX) return { error: `семья — до ${PEOPLE_FAMILY_MAX} символов` };
  if (looksLikeSecret(t) !== null) return { error: 'похоже на секрет — не сохраняем (значение не показано)' };
  return { value: t };
}

/*
 * Аудит a19dd77 (MED-4): снятое пишется ЯВНЫМ «нет» — пустая семья, `false`, — а не удалением поля. ↶ чужой правки
 * сливает снимок слоёв с текущими по записи цели (`{...snap.values, ...current}`): удалённая запись бралась из
 * снимка, и снятый флажок воскресал. Слой «Люди» читает '' как «без семьи» и false как «нет»; в файл сцены снятое
 * не идёт (`cleanPeople`).
 */
/** Семья шага: `undefined` — снята (пишется пустой). */
export const writeFamily = (v: LayerValues, sys: string, stationId: string, family: string | undefined): LayerValues =>
  setField(v, sys, 'people', stationId, 'family', family ?? '');
/** «Критичный»: снятый флажок — `false`. */
export const writeCritical = (v: LayerValues, sys: string, stationId: string, on: boolean): LayerValues =>
  setField(v, sys, 'people', stationId, 'critical', on);
/** «Служебный аккаунт» у человека пула; снятый — `false`. */
export const writeService = (v: LayerValues, sys: string, personId: string, on: boolean): LayerValues =>
  setField(v, sys, 'people', personId, 'service', on);

/**
 * Уход из поля семьи: null — текст не менялся (после обрезки), писать нечего; иначе ошибка и что показать в поле —
 * при отказе прежнее значение (аудит a19dd77: отклонённый текст оставался в поле, будто записан).
 */
export function blurFamily(text: string, family: string, onFamily: (text: string) => string | null): { err: string; shown: string } | null {
  if (text.trim() === family) return null;
  const err = onFamily(text);
  return err === null ? { err: '', shown: text } : { err, shown: family };
}

export interface PeoplePerson { id: string; label?: string; service: boolean }

export function StationFamilyView({ stationId, pool, family, critical, persons, onFamily, onCritical, onService }: {
  stationId: string;
  /** шаг из общих людей — только такие шаги слой «Люди» считает */
  pool: boolean;
  family: string;
  critical: boolean;
  /** люди пула, умеющие этот шаг */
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
  // аудит a19dd77: key — ошибка поля (состояние вида) не переезжает на другой шаг при смене выбранного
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
