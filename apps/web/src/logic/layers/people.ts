/**
 * Слой «Люди» (план §8, фаза 10; порядок владельца 29.09): кто перегружен и незаменим?
 *
 *  • матрица «человек × процесс» — из навыков пула (`SandboxNet.resources[].skills`), а для
 *    лога — из событий OCEL (`peopleMatrixFromLog`);
 *  • служебные аккаунты (роботы, интеграции) — ОТДЕЛЬНО от людей: в матрицу, загрузку и
 *    фактор автобуса не входят. Служебный — только ЯВНО: у ресурса поле значений `service: true`,
 *    в логе — список/правило вызывающего. По имени не угадываем (ревью: словарь «робот/бот/…»
 *    ошибался в половине случаев); `serviceCandidates` лишь ПРЕДЛАГАЕТ — подтверждает человек;
 *  • штраф переключения — таблица Вайнберга В КОНФИГЕ (`config.people.switchPenalty`): доля
 *    времени, теряемая на переключение между k процессами. Похожие процессы (одинаковая
 *    «семья» в значениях станции, поле `family`, без учёта регистра) считаются одним;
 *  • загрузка после штрафа = загрузка из прогона / (1 − штраф). Если у человека в модели уже
 *    задана цена переключения (`switchCost`) — её считает DES, штраф второй раз не берётся;
 *  • фактор автобуса процесса = сколько ЛЮДЕЙ умеют станцию.
 *
 * Зона станции (только станции пула — у станций со своими приборами людей в модели нет):
 *   red  — фактор автобуса 0; или 1 на критичном процессе (поле `critical` станции); или у кого-то
 *          из её людей загрузка после штрафа ≥ порога;
 *   warn — фактор автобуса 1; или у кого-то из её людей процессов больше порога;
 *   ok   — иначе. Нет людей в модели — слой без данных (нейтрален, §8 решение 29.09).
 * Флаги `service`/`critical` — только да/нет, «семья» — только текст, таблица штрафа — числа
 * 0..1: иное — громкая ошибка в сводке, слой нейтрален (не молчаливое «нет»).
 */
import { layerKey, type LayerDef, type LayerFigure, type LayerInput, type Zone } from './types.js';
import type { Ocel, OcelEvent } from '../ocel.js';
import { actorValue } from '../ocel.js';

export interface PersonRow {
  id: string;
  /** станции, которые человек умеет (навык > 0), в порядке сети */
  stations: string[];
  /** различные процессы с учётом «семей» */
  processes: number;
  /** доля времени на переключение по таблице */
  penalty: number;
  /** загрузка из прогона; null — прогона нет */
  load: number | null;
  /** загрузка после штрафа; null — прогона нет */
  loadAfter: number | null;
  /** штраф уже в модели (switchCost у человека) — не берётся второй раз */
  penaltyInModel: boolean;
}

export interface PeopleView {
  people: PersonRow[];
  /** служебные аккаунты пула — отдельно */
  service: string[];
  /** станция пула → люди, которые её умеют */
  busFactor: Record<string, string[]>;
  /** ошибки данных слоя — громко в сводке; при ошибках слой нейтрален */
  issues: string[];
}

const fields = (input: LayerInput, target: string) => input.values[layerKey(input.systemId, 'people', target)] ?? {};

/** Доля потерь на переключение для k различных процессов (k ≥ 1). */
export function switchPenalty(table: readonly number[], k: number): number {
  if (k <= 1 || table.length === 0) return 0;
  return table[Math.min(k, table.length) - 1]!;
}

/** Вид считается один раз на вход (ревью: пересчёт на каждый узел — 5 с на 300 × 80). */
const cache = new WeakMap<LayerInput, PeopleView>();

export function peopleView(input: LayerInput): PeopleView {
  const hit = cache.get(input);
  if (hit !== undefined) return hit;
  const v = computeView(input);
  cache.set(input, v);
  return v;
}

/** Значение для текста ошибки: NaN/∞ — как есть (JSON.stringify печатает их «null»). */
function shown(x: unknown): string {
  if (typeof x === 'number' && !Number.isFinite(x)) return Number.isNaN(x) ? 'NaN' : x > 0 ? '∞' : '-∞';
  if (Array.isArray(x)) return `[${x.map(shown).join(',')}]`;
  return JSON.stringify(x) ?? String(x);
}

function computeView(input: LayerInput): PeopleView {
  // аудит MED-2: причина — по разу (Set), порядок стабильный: таблица → шаги сети → исполнители
  const issues = new Set<string>();
  const pool = input.net.stations.filter((s) => s.staffedBy === 'pool').map((s) => s.id);
  const order = input.net.stations.map((s) => s.id);
  const res = input.net.resources ?? [];
  const flag = (target: string, name: 'service' | 'critical'): boolean => {
    const x = fields(input, target)[name];
    if (x === undefined || x === null || typeof x === 'boolean') return x === true;
    issues.add(`«${target}»: ${name === 'service' ? 'служебный' : 'критичный'} — только да/нет, а записано ${shown(x)}`);
    return false;
  };
  const table = input.config.people.switchPenalty;
  if (!table.every((x) => Number.isFinite(x) && x >= 0 && x <= 1)) issues.add(`таблица штрафа переключения — доли 0..1, а в конфиге ${shown(table)}`);
  // аудит MED-2: семья и «критичный» — у КАЖДОГО шага сети один раз (раньше: семья — только у умеемых
  // шагов и по разу на исполнителя, критичность — только у шагов пула; порча без исполнителя проходила молча)
  const family = new Map<string, string>();
  for (const st of order) {
    const f = fields(input, st)['family'];
    if (f !== undefined && f !== null && typeof f !== 'string') issues.add(`«${st}»: семья процесса — текст, а записано ${shown(f)}`);
    family.set(st, typeof f === 'string' && f.trim() !== '' ? `f:${f.trim().toLowerCase()}` : `s:${st}`);
    flag(st, 'critical');
  }
  const familyOf = (st: string): string => family.get(st) ?? `s:${st}`;
  const util = new Map((input.resources ?? []).map((r) => [r.id, r.utilization]));
  const people: PersonRow[] = [];
  const service: string[] = [];
  for (const r of res) {
    if (flag(r.id, 'service')) { service.push(r.id); continue; }
    const stations = order.filter((st) => (r.skills[st] ?? 0) > 0);
    const processes = new Set(stations.map(familyOf)).size;
    const inModel = r.switchCost !== undefined && r.switchCost > 0;
    const penalty = inModel ? 0 : switchPenalty(table, processes);
    const load = util.get(r.id);
    const ok = load !== undefined && Number.isFinite(load);
    people.push({
      id: r.id, stations, processes, penalty, penaltyInModel: inModel,
      load: ok ? load : null,
      loadAfter: !ok ? null : penalty >= 1 ? Infinity : load / (1 - penalty),
    });
  }
  const busFactor: Record<string, string[]> = {};
  for (const st of pool) busFactor[st] = people.filter((p) => p.stations.includes(st)).map((p) => p.id);
  return { people, service, busFactor, issues: [...issues] };
}

export function peopleHasData(input: LayerInput): boolean {
  const v = peopleView(input);
  return v.issues.length === 0 && v.people.length > 0 && input.net.stations.some((s) => s.staffedBy === 'pool');
}

export function peopleZone(input: LayerInput, id: string): Zone {
  if (!peopleHasData(input)) return 'none';
  const v = peopleView(input);
  const who = v.busFactor[id];
  if (who === undefined) return 'none'; // не станция пула
  const { loadRed, maxProcesses } = input.config.people;
  const rows = v.people.filter((p) => who.includes(p.id));
  const critical = fields(input, id)['critical'] === true;
  if (who.length === 0 || (who.length === 1 && critical) || rows.some((p) => p.loadAfter !== null && p.loadAfter >= loadRed)) return 'red';
  if (who.length === 1 || rows.some((p) => p.processes > maxProcesses)) return 'warn';
  return 'ok';
}

// двоичный хвост снимается до округления: 0.7 / 0.8 = 0.8749999999999999 — это 88 %, не 87 %
// ревью 9e39c4f: одна функция на сводку слоя и линзы (были разные: 87 % против 88 %, «—» против «∞»)
export const pct = (x: number): string => (Number.isNaN(x) ? '—' : Number.isFinite(x) ? `${Math.round(Number((x * 100).toPrecision(12)))}%` : '∞');

export function peopleSummary(input: LayerInput): LayerFigure[] {
  const v = peopleView(input);
  if (v.issues.length > 0) return [{ label: '⛔ Данные слоя «Люди»', value: v.issues.join('; ') }];
  if (v.people.length === 0) return [{ label: 'Люди', value: 'нет людей в модели' }];
  const worst = v.people.reduce<PersonRow | null>((m, p) => (p.loadAfter !== null && (m === null || p.loadAfter > (m.loadAfter ?? -1)) ? p : m), null);
  const single = Object.entries(v.busFactor).filter(([, w]) => w.length <= 1).map(([s]) => s);
  return [
    { label: 'Людей / служебных', value: `${v.people.length} / ${v.service.length}` },
    // ревью 9e39c4f: тот же термин, что в линзе и на карточке («штраф» читателю ничего не говорит)
    { label: 'Макс. загрузка с переключениями', value: worst === null ? 'нет прогона' : `${pct(worst.loadAfter!)} (${worst.id})` },
    { label: 'Процессы без замены (автобус ≤ 1)', value: single.length === 0 ? '0' : `${single.length}: ${single.join(', ')}` },
  ];
}

export const peopleLayer: LayerDef = {
  id: 'people',
  name: 'Люди',
  color: 'var(--layer-people, #0f766e)',
  stages: [4],
  status: 'active',
  targets: ['node'],
  summary: peopleSummary,
  zone: peopleZone,
  hasData: peopleHasData,
};

/* ───────────── матрица из лога ───────────── */

/**
 * ПОДСКАЗКА, а не решение: имена, похожие на служебные (роботы, интеграции, API…). Решает
 * человек — подтверждённое передаётся в `peopleMatrixFromLog` через `isService`.
 */
const SERVICE_HINT = /робот|(?:^|[^а-яё])(?:чат)?бот(?:[^а-яё]|$)|служебн|сервисн|техническ|системн[а-яё]* пользоват|интеграц|автоматизац|скрипт|импорт|триггер|\bapi\b|webhook|\bcron\b|zapier|\bn8n\b|make\.com|noreply|no-reply|\bbot\b|robot|integration|salesbot|\bsystem\b/i;

export function serviceCandidates(actors: Iterable<string>): string[] {
  return [...new Set(actors)].filter((a) => SERVICE_HINT.test(a)).sort();
}

export interface LogMatrix {
  /** человек → процесс → число событий */
  people: Record<string, Record<string, number>>;
  /** служебный аккаунт → число событий */
  service: Record<string, number>;
  /** процесс → люди, выполнявшие его (фактор автобуса по логу) */
  busFactor: Record<string, string[]>;
  /** события без исполнителя */
  noActor: number;
}

/**
 * Матрица «человек × процесс» по логу. `processOf` решает, какое событие — шаг процесса
 * (null или пусто — не шаг: в матрицу людей не идёт, служебные считаются все). Служебный —
 * только по `isService` вызывающего (подтверждённый список). Имена — без крайних пробелов.
 * Внутри — Map: имя из внешнего лога («__proto__», «constructor») не трогает прототипы.
 */
export function peopleMatrixFromLog(
  m: Ocel,
  opts: { actorAttr: string; processOf: (e: OcelEvent) => string | null; isService: (actor: string) => boolean },
): LogMatrix {
  const people = new Map<string, Map<string, number>>();
  const service = new Map<string, number>();
  let noActor = 0;
  for (const e of m.events) {
    const a = actorValue(e.attributes.find((x) => x.name === opts.actorAttr)?.value);
    if (a === '') { noActor++; continue; }
    if (opts.isService(a)) { service.set(a, (service.get(a) ?? 0) + 1); continue; }
    const p = opts.processOf(e)?.trim() ?? '';
    if (p === '') continue;
    const row = people.get(a) ?? new Map<string, number>();
    row.set(p, (row.get(p) ?? 0) + 1);
    people.set(a, row);
  }
  const bus = new Map<string, string[]>();
  for (const [who, row] of people) for (const p of row.keys()) bus.set(p, [...(bus.get(p) ?? []), who]);
  // Object.fromEntries создаёт СВОИ свойства (и для «__proto__») — прототип не задевается
  return {
    people: Object.fromEntries([...people].map(([k, row]) => [k, Object.fromEntries(row)])),
    service: Object.fromEntries(service),
    busFactor: Object.fromEntries([...bus].map(([p, w]) => [p, w.sort()])),
    noActor,
  };
}
