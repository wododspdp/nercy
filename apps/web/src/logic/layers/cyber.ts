/**
 * The cyber layer.
 *
 * The framework is an attack chain: stage × line of defence × node/edge of the map. The client's model is stored as
 * system values (namespace `cyber`, target `@system`, fields `<kind>:<id>` = JSON); only generalized rules and
 * questions live in the code. The tool scans nothing and attacks nothing.
 *
 * Secrets are metadata only, never values: every kind has a whitelist of fields, and a string that looks like a
 * secret in any text field is loudly rejected and not stored.
 * Unknown (null, "don't know") is an open question, not a red zone: there is no guessing.
 */
import { layerKey, type LayerDef, type LayerFigure, type LayerInput, type LayerValues, type Zone } from './types.js';
import { SYSTEM_TARGET, NS_CLEAN } from './system.js';
import { parseKeyFor } from './values.js';
import { checkRange3 } from '../vars/montecarlo.js';
import { fairAnnual, fairMonthly, type FairInput, type FairSummary, type Finding } from '../registry.js';

/* ───────────── framework ───────────── */

export type Stage = 'recon' | 'access' | 'privesc' | 'lateral' | 'exfil';
export const STAGES: ReadonlyArray<{ id: Stage; name: string }> = [
  { id: 'recon', name: 'разведка' },
  { id: 'access', name: 'первичный доступ' },
  { id: 'privesc', name: 'повышение прав' },
  { id: 'lateral', name: 'перемещение по сети' },
  { id: 'exfil', name: 'вывод данных и закрепление' },
];
export type Line = 'dev' | 'infra' | 'monitoring' | 'people';
export const LINES: ReadonlyArray<{ id: Line; name: string }> = [
  { id: 'dev', name: 'разработка' },
  { id: 'infra', name: 'инфраструктура' },
  { id: 'monitoring', name: 'мониторинг' },
  { id: 'people', name: 'люди и процессы' },
];

/** Where on the map: a node or an edge of the cyber graph; `@system` is the system as a whole (organizational findings). */
export interface Where { kind: 'node' | 'edge'; id: string }

/* ───────────── client model ───────────── */

export type EntryKind = 'domain' | 'mail' | 'messenger' | 'vendor' | 'form';
export type Valuable = 'pii' | 'payments' | 'cash' | 'admin';
export type Tri = boolean | null;

export interface CyberNode {
  id: string;
  name: string;
  kind: 'entry' | 'system' | 'data';
  entry?: EntryKind;
  valuable?: Valuable[];
  critical?: boolean;
  /** MFA at the entry to this node (mail, admin panel): true / false / null — unknown */
  mfa?: Tri;
  /** this is mail (the "no MFA on mail" rule) */
  mail?: boolean;
  /** domain: environment, whether it is live, forgotten, who owns it, whether it is updated */
  env?: 'prod' | 'test' | 'staging' | 'other';
  live?: Tri;
  forgotten?: Tri;
  owner?: string;
  updated?: Tri;
  /** vendor: when its access was last reviewed (ISO date), or null — never */
  reviewed?: string | null;
  /** process node on the canvas — the layer zone colours it */
  mapNode?: string;
}
export interface CyberEdge { id: string; from: string; to: string; via: 'access' | 'data'; mfa: Tri }
export interface Server { id: string; name: string; provider?: string; owner?: string }
export interface Repo { id: string; name: string; deps?: string[]; depsTracked?: Tri }
export interface Access { id: string; role: string; system: string; level: 'read' | 'write' | 'admin'; mfa: Tri; shared: Tri }
/** restoreTested: a date / null — never / field absent — unknown (a question, not red) */
export interface Backup { id: string; system: string; location: string; isolated: Tri; restoreTested?: string | null }
export type ExposedIn = 'git' | 'logs' | 'docs' | 'chats';
/** Metadata about a secret. There is NO field for the value — and the whitelist will not let it through under another name. */
export interface SecretMeta {
  id: string;
  /** map node where the secret is used */
  where: string;
  holders: string[];
  shared: Tri;
  inManager: Tri;
  mfa: Tri;
  rotated: string | null;
  exposed: ExposedIn[];
}
export interface Ops { id: 'ops'; logging: Tri; alerts: Tri; incidentPlan: Tri; phishingTraining: string | null }
export type Answer = 'yes' | 'no' | 'unknown';
export interface AttackAnswer { id: string; answer: Answer; where?: Where; note?: string }
export interface FairRecord { id: string; target: string; fair: FairInput }

export interface CyberModel {
  nodes: CyberNode[];
  edges: CyberEdge[];
  servers: Server[];
  repos: Repo[];
  access: Access[];
  backups: Backup[];
  secrets: SecretMeta[];
  ops: Ops | null;
  answers: AttackAnswer[];
  fair: FairRecord[];
}

export type Kind = 'node' | 'edge' | 'server' | 'repo' | 'access' | 'backup' | 'secret' | 'ops' | 'answer' | 'fair';

/** Field whitelists: an extra field (including "password", "value", "token") is refused. */
export const FIELDS: Record<Kind, readonly string[]> = {
  node: ['id', 'name', 'kind', 'entry', 'valuable', 'critical', 'mfa', 'mail', 'env', 'live', 'forgotten', 'owner', 'updated', 'reviewed', 'mapNode'],
  edge: ['id', 'from', 'to', 'via', 'mfa'],
  server: ['id', 'name', 'provider', 'owner'],
  repo: ['id', 'name', 'deps', 'depsTracked'],
  access: ['id', 'role', 'system', 'level', 'mfa', 'shared'],
  backup: ['id', 'system', 'location', 'isolated', 'restoreTested'],
  secret: ['id', 'where', 'holders', 'shared', 'inManager', 'mfa', 'rotated', 'exposed'],
  ops: ['id', 'logging', 'alerts', 'incidentPlan', 'phishingTraining'],
  answer: ['id', 'answer', 'where', 'note'],
  fair: ['id', 'target', 'fair'],
};

/* ───────────── "looks like a secret" ───────────── */

// the secret detector lives in logic/secrets.ts (it is used by the import of all layers and by message texts)
export { looksLikeSecret } from '../secrets.js';
import { looksLikeSecret, redactSecrets } from '../secrets.js';

/** Loud refusal: the field name and the kind of finding, WITHOUT the value (otherwise the secret would leak into the message and the log). */
export function assertNoSecrets(kind: Kind, x: unknown, path = ''): void {
  if (typeof x === 'string') {
    const what = looksLikeSecret(x);
    if (what !== null) throw new Error(`кибер: ${kind}${path === '' ? '' : ` поле «${path}»`} — ${what}. Секреты не храним: только сведения о них. Не сохранено.`);
    return;
  }
  if (Array.isArray(x)) { x.forEach((v, i) => assertNoSecrets(kind, v, `${path}[${i}]`)); return; }
  if (x !== null && typeof x === 'object') for (const [k, v] of Object.entries(x)) {
    // an object key is text too (nested objects of the answer and of FAIR)
    if (looksLikeSecret(k) !== null) throw new Error(`кибер: ${kind}${path === '' ? '' : ` поле «${path}»`} — ключ похож на секрет. Не сохранено.`);
    assertNoSecrets(kind, v, path === '' ? k : `${path}.${k}`);
  }
}

/* ───────────── record validation ───────────── */

const ID = /^[A-Za-z0-9_.@-]+$/;
const tri = (v: unknown): boolean => v === true || v === false || v === null;
const date = (v: unknown): boolean => v === null || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v));
const strs = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');

function checkRecord(kind: Kind, x: Record<string, unknown>): void {
  const id = String(x.id);
  // secrets are checked FIRST — otherwise the value would leak into a message about the id or an extra field
  assertNoSecrets(kind, x);
  if (typeof x.id !== 'string' || !ID.test(x.id)) throw new Error(`кибер: ${kind} — id: только латиница, цифры, _ . @ - (длина ${typeof x.id === 'string' ? x.id.length : 0})`);
  const extra = Object.keys(x).filter((k) => !FIELDS[kind].includes(k));
  if (extra.length > 0) throw new Error(`кибер: ${kind} «${id}» — лишние поля «${extra.join('», «')}» (допустимы: ${FIELDS[kind].join(', ')}). Не сохранено.`);
  const bad = (what: string): never => { throw new Error(`кибер: ${kind} «${id}» — ${what}`); };
  switch (kind) {
    case 'node':
      if (typeof x.name !== 'string' || x.name.trim() === '') bad('нет имени');
      if (!['entry', 'system', 'data'].includes(String(x.kind))) bad('вид: entry | system | data');
      if (x.kind === 'entry' && !['domain', 'mail', 'messenger', 'vendor', 'form'].includes(String(x.entry))) bad('точка входа: domain | mail | messenger | vendor | form');
      if (x.valuable !== undefined && (!strs(x.valuable) || !(x.valuable as string[]).every((v) => ['pii', 'payments', 'cash', 'admin'].includes(v)))) bad('ценное: pii | payments | cash | admin');
      for (const k of ['mfa', 'live', 'forgotten', 'updated'] as const) if (x[k] !== undefined && !tri(x[k])) bad(`${k}: да / нет / null (не знаем)`);
      if (x.reviewed !== undefined && !date(x.reviewed)) bad('reviewed: дата ГГГГ-ММ-ДД или null');
      if (x.env !== undefined && !['prod', 'test', 'staging', 'other'].includes(String(x.env))) bad('env: prod | test | staging | other');
      break;
    case 'edge':
      if (!['access', 'data'].includes(String(x.via))) bad('via: access | data');
      if (!tri(x.mfa)) bad('mfa: да / нет / null');
      if (x.from === x.to) bad('ребро само в себя');
      break;
    case 'access':
      if (!['read', 'write', 'admin'].includes(String(x.level))) bad('level: read | write | admin');
      if (!tri(x.mfa) || !tri(x.shared)) bad('mfa и shared: да / нет / null');
      break;
    case 'backup':
      if (!tri(x.isolated)) bad('isolated: да / нет / null');
      if (x.restoreTested !== undefined && !date(x.restoreTested)) bad('restoreTested: дата, null (ни разу) или нет поля (не знаем)');
      if (typeof x.location !== 'string' || x.location.trim() === '') bad('где лежит — обязательно');
      break;
    case 'secret':
      if (typeof x.where !== 'string' || x.where === '') bad('where: узел карты, где действует секрет');
      if (!strs(x.holders)) bad('holders: список ролей');
      for (const k of ['shared', 'inManager', 'mfa'] as const) if (!tri(x[k])) bad(`${k}: да / нет / null`);
      if (!date(x.rotated)) bad('rotated: дата или null (не меняли)');
      if (!strs(x.exposed) || !(x.exposed as string[]).every((v) => ['git', 'logs', 'docs', 'chats'].includes(v))) bad('exposed: git | logs | docs | chats');
      break;
    case 'ops':
      if (x.id !== 'ops') bad('id — «ops»');
      for (const k of ['logging', 'alerts', 'incidentPlan'] as const) if (!tri(x[k])) bad(`${k}: да / нет / null`);
      if (!date(x.phishingTraining)) bad('phishingTraining: дата или null');
      break;
    case 'answer':
      if (!ATTACKS.some((a) => a.id === x.id)) bad('нет такого вида атаки в анкете');
      if (!['yes', 'no', 'unknown'].includes(String(x.answer))) bad('ответ: yes | no | unknown');
      if (x.answer === 'no' && x.where === undefined) bad('ответ «нет» — укажите, где (узел или ребро карты)');
      break;
    case 'fair': {
      const f = x.fair as FairInput | undefined;
      if (f === undefined) bad('нет оценки');
      for (const k of ['tef', 'vuln', 'lm'] as const) {
        const r = (f as FairInput)[k];
        if (r === undefined) bad(`FAIR: нет «${k}»`);
        const e = checkRange3(r);
        if (e !== null) bad(`FAIR «${k}»: ${e.message}`);
      }
      for (const k of ['tef', 'vuln', 'lm'] as const) {
        const r = (f as FairInput)[k];
        if (!(r.best >= 0 && r.best <= r.typical && r.typical <= r.worst)) bad(`FAIR «${k}»: нужно 0 ≤ лучший ≤ типичный ≤ худший`);
      }
      if ((f as FairInput).vuln.worst > 1) bad('FAIR: уязвимость — доля 0..1');
      if (typeof x.target !== 'string' || x.target === '') bad('FAIR: к чему оценка');
      break;
    }
    default:
      break;
  }
}

/* ───────────── storage ───────────── */

const KINDS = Object.keys(FIELDS) as Kind[];

export function cyberFromValues(values: LayerValues, systemId: string): CyberModel {
  return cyberFromValuesReport(values, systemId).model;
}

/** A secret is a protective refusal of the WHOLE operation: the value must not live in the model in any form. */
class CyberSecretError extends Error {}

/**
 * Reads the cyber-layer model with local (not all-or-nothing) error handling. A broken record (JSON, field, enum, id)
 * or a dangling reference drops THAT record, the rest of the model is read; what was dropped goes to `dropped`
 * (shown loudly in the layer and in the import). Anything that looks like a secret (in a record or in a field of an
 * unknown kind) refuses the whole read.
 */
export function cyberFromValuesReport(values: LayerValues, systemId: string): { model: CyberModel; dropped: string[]; keptKeys: string[] } {
  const f = values[layerKey(systemId, 'cyber', SYSTEM_TARGET)] ?? {};
  const m: CyberModel = { nodes: [], edges: [], servers: [], repos: [], access: [], backups: [], secrets: [], ops: null, answers: [], fair: [] };
  const dropped: string[] = [];
  const keyOf = new Map<object, string>();
  for (const [k, v] of Object.entries(f)) {
    // the record key goes into the "dropped" texts — so first run the protective check of the key and of a non-string value
    if (looksLikeSecret(k) !== null || (typeof v !== 'string' && looksLikeSecret(JSON.stringify(v) ?? '') !== null)) throw new CyberSecretError('кибер: ключ или значение записи похожи на секрет — не сохранено');
    const kind = KINDS.find((x) => k.startsWith(`${x}:`));
    if (kind === undefined) {
      // a field of an unknown kind could carry a secret value — protective check, otherwise drop it
      if ((typeof v === 'string' && looksLikeSecret(v) !== null) || looksLikeSecret(k) !== null) throw new CyberSecretError('кибер: поле неизвестного вида похоже на секрет — не сохранено');
      dropped.push('кибер: поле неизвестного вида — отброшено');
      continue;
    }
    if (typeof v !== 'string') { dropped.push(`кибер: ${k} — ожидался JSON-текст`); continue; }
    let x: Record<string, unknown>;
    try { x = JSON.parse(v) as Record<string, unknown>; } catch {
      if (looksLikeSecret(v) !== null) throw new CyberSecretError(`кибер: ${k} — битый JSON похож на секрет — не сохранено`);
      dropped.push(`кибер: ${k} — битый JSON`);
      continue;
    }
    try {
      assertNoSecrets(kind, x);
    } catch (e) {
      throw new CyberSecretError(e instanceof Error ? e.message : String(e));
    }
    try {
      checkRecord(kind, x);
      if (x.id !== k.slice(kind.length + 1)) throw new Error(`кибер: ${kind} — id внутри записи не совпадает с ключом`);
    } catch (e) {
      dropped.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    keyOf.set(x, k);
    const rec = x as never;
    if (kind === 'node') m.nodes.push(rec); else if (kind === 'edge') m.edges.push(rec);
    else if (kind === 'server') m.servers.push(rec); else if (kind === 'repo') m.repos.push(rec);
    else if (kind === 'access') m.access.push(rec); else if (kind === 'backup') m.backups.push(rec);
    else if (kind === 'secret') m.secrets.push(rec); else if (kind === 'ops') m.ops = rec;
    else if (kind === 'answer') m.answers.push(rec); else m.fair.push(rec);
  }
  const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const arr of [m.nodes, m.edges, m.servers, m.repos, m.access, m.backups, m.secrets, m.answers, m.fair]) (arr as Array<{ id: string }>).sort(byId);
  dropped.push(...dropDangling(m));
  const kept = [...m.nodes, ...m.edges, ...m.servers, ...m.repos, ...m.access, ...m.backups, ...m.secrets, ...(m.ops === null ? [] : [m.ops]), ...m.answers, ...m.fair];
  return { model: m, dropped, keptKeys: kept.map((r) => keyOf.get(r as object)!).filter((k) => k !== undefined) };
}

/** Dangling references (local): a record referring to an undescribed node/edge is dropped — until a fixed point is reached. */
function dropDangling(m: CyberModel): string[] {
  const out: string[] = [];
  const nodes = new Set([...m.nodes.map((n) => n.id), SYSTEM_TARGET]);
  const keep = <T extends { id: string }>(arr: T[], ok: (x: T) => boolean, what: (x: T) => string): T[] => arr.filter((x) => {
    if (ok(x)) return true;
    out.push(`кибер: ${what(x)} — отброшено`);
    return false;
  });
  m.edges = keep(m.edges, (e) => nodes.has(e.from) && nodes.has(e.to), (e) => `ребро «${e.id}» ссылается на неописанный узел`);
  const edges = new Set(m.edges.map((e) => e.id));
  m.secrets = keep(m.secrets, (s) => nodes.has(s.where), (s) => `секрет «${s.id}»: узел «${s.where}» не описан`);
  m.backups = keep(m.backups, (b) => nodes.has(b.system), (b) => `бэкап «${b.id}»: узел «${b.system}» не описан`);
  m.access = keep(m.access, (a) => nodes.has(a.system), (a) => `доступ «${a.id}»: узел «${a.system}» не описан`);
  m.answers = keep(m.answers, (a) => a.where === undefined || (a.where.kind === 'node' ? nodes.has(a.where.id) : edges.has(a.where.id)), (a) => `ответ «${a.id}»: «${a.where!.id}» нет на карте`);
  return out;
}


export function putCyber(values: LayerValues, systemId: string, kind: Kind, x: Record<string, unknown> | { id: string; delete: true }): LayerValues {
  const key = layerKey(systemId, 'cyber', SYSTEM_TARGET);
  const fields = { ...(values[key] ?? {}) };
  const f = `${kind}:${String(x.id)}`;
  if ('delete' in x && x.delete === true) delete fields[f];
  else {
    checkRecord(kind, x as Record<string, unknown>);
    fields[f] = JSON.stringify(x);
  }
  const next = { ...values };
  if (Object.keys(fields).length === 0) delete next[key];
  else next[key] = fields;
  // references are checked on the RESULT: a record that breaks the map is not saved. Reading the model drops broken
  // records locally — so a refused write means a NEW dropped item APPEARED that was not there before the write
  const before = new Set(cyberFromValuesReport(values, systemId).dropped);
  const fresh = cyberFromValuesReport(next, systemId).dropped.filter((d) => !before.has(d));
  if (fresh.length > 0) throw new Error(fresh[0]!.replace(/ — отброшено$/, ''));
  return next;
}

/* ───────────── questionnaire (library: generalized content only) ───────────── */

export interface AttackQuestion {
  id: string;
  name: string;
  question: string;
  defense: string;
  stage: Stage;
  line: Line;
  /** a technical vulnerability: the tool does not check it */
  specialist: boolean;
}

export const SPECIALIST_NOTE = 'нужна проверка специалистом';

export const ATTACKS: readonly AttackQuestion[] = [
  { id: 'phishing', name: 'Фишинг', question: 'Сотрудники обучены распознавать фишинг, а письма со ссылками и вложениями проверяются?', defense: 'обучение раз в год и после инцидентов, фильтр почты, MFA на почте', stage: 'access', line: 'people', specialist: false },
  { id: 'stuffing', name: 'Подстановка чужих паролей', question: 'На внешних входах включена MFA и есть защита от входа паролями из утечек?', defense: 'MFA, запрет паролей из утечек, ограничение попыток', stage: 'access', line: 'infra', specialist: false },
  { id: 'bruteforce', name: 'Перебор паролей', question: 'Число попыток входа ограничено, а пароли длинные?', defense: 'ограничение попыток, блокировка, длинные пароли, MFA', stage: 'access', line: 'infra', specialist: false },
  { id: 'sqli', name: 'SQL-инъекция', question: 'Запросы к базе строятся только параметрами, а не склейкой строк?', defense: 'параметризованные запросы, ORM, проверка входа', stage: 'access', line: 'dev', specialist: true },
  { id: 'xss', name: 'XSS', question: 'Всё, что приходит от пользователя, экранируется при выводе на страницу?', defense: 'экранирование вывода, CSP', stage: 'access', line: 'dev', specialist: true },
  { id: 'idor', name: 'Ошибки контроля доступа (IDOR)', question: 'Сервер проверяет, что запрашиваемый объект принадлежит этому пользователю?', defense: 'проверка владельца на каждом запросе, тесты на чужие id', stage: 'privesc', line: 'dev', specialist: true },
  { id: 'upload', name: 'Опасная загрузка файлов', question: 'Загружаемые файлы проверяются по типу и размеру и не исполняются на сервере?', defense: 'белый список типов, отдельное хранилище, запрет исполнения', stage: 'access', line: 'dev', specialist: true },
  { id: 'supplychain', name: 'Атака через зависимости', question: 'Зависимости зафиксированы по версиям и проверяются на известные уязвимости?', defense: 'lock-файлы, обновления, проверка уязвимостей зависимостей', stage: 'access', line: 'dev', specialist: true },
  { id: 'malware', name: 'Вредоносное ПО', question: 'На рабочих машинах есть защита, а права администратора есть не у всех?', defense: 'антивирус/EDR, минимум прав, обновления', stage: 'access', line: 'infra', specialist: false },
  { id: 'ddos', name: 'DDoS', question: 'Публичные сервисы за защитой от перегрузки, и есть план на случай атаки?', defense: 'CDN/защита от DDoS, ограничение запросов, план', stage: 'exfil', line: 'infra', specialist: true },
  { id: 'prompt', name: 'Промпт-инъекции у ИИ-агентов', question: 'У ИИ-агентов минимум прав на инструменты, необратимые действия — только после подтверждения человеком (approval gate), а данные отделены от инструкций?', defense: 'минимум прав инструментов, approval gates, отделение недоверенных данных от инструкций', stage: 'privesc', line: 'dev', specialist: false },
  { id: 'leftsecrets', name: 'Оставленные секреты', question: 'Секреты хранятся в менеджере паролей, а не в коде, документах и чатах?', defense: 'менеджер паролей, проверка репозиториев на секреты, смена засвеченных', stage: 'recon', line: 'dev', specialist: false },
  { id: 'lateral', name: 'Перемещение по сети', question: 'Системы разделены, а доступ между ними — только нужный?', defense: 'сегментация, минимум прав, отдельные учётки', stage: 'lateral', line: 'infra', specialist: true },
  { id: 'exfil', name: 'Вывод данных', question: 'Выгрузки больших объёмов данных видны и ограничены?', defense: 'журнал выгрузок, оповещения, ограничения', stage: 'exfil', line: 'monitoring', specialist: false },
  { id: 'backdoor', name: 'Скрытые учётки и бэкдоры', question: 'Учётки регулярно пересматриваются, а неизвестные и лишние — удаляются?', defense: 'пересмотр учёток раз в квартал, журнал входов', stage: 'exfil', line: 'monitoring', specialist: false },
];

/* ───────────── attack paths ───────────── */

export interface AttackPath {
  id: string;
  nodes: string[];
  edges: string[];
  /** weakest link: the edge with the lowest protection */
  weakest: string;
  /** number of edges without confirmed MFA */
  noMfa: number;
  valuable: Valuable[];
  /** annual losses by FAIR (a model with an event count: P50/P90, mean, chance of an event), or null — "a FAIR estimate is needed" */
  ale: FairSummary | null;
}

export const MAX_PATH = 6;
/** Edge weakness: no MFA — 3, unknown — 2, present — 0. */
export const edgeWeakness = (e: CyberEdge): number => (e.mfa === false ? 3 : e.mfa === null ? 2 : 0);

/** Simple paths from entry points to valuables (≤ MAX_PATH edges). */
export function attackPaths(m: CyberModel): AttackPath[] {
  const out: AttackPath[] = [];
  const node = new Map(m.nodes.map((n) => [n.id, n]));
  const from = new Map<string, CyberEdge[]>();
  for (const e of m.edges) from.set(e.from, [...(from.get(e.from) ?? []), e]);
  const fair = new Map(m.fair.map((f) => [f.target, f.fair]));
  const walk = (at: string, seen: string[], via: CyberEdge[]): void => {
    const n = node.get(at);
    if (via.length > 0 && n !== undefined && (n.valuable?.length ?? 0) > 0) {
      const weakest = via.reduce((a, b) => (edgeWeakness(b) > edgeWeakness(a) ? b : a));
      const id = `path:${seen.join('>')}`;
      const f = fair.get(id);
      out.push({ id, nodes: [...seen], edges: via.map((e) => e.id), weakest: weakest.id, noMfa: via.filter((e) => e.mfa !== true).length, valuable: [...n.valuable!], ale: f === undefined ? null : fairAnnual(f) });
    }
    if (via.length >= MAX_PATH) return;
    for (const e of from.get(at) ?? []) if (!seen.includes(e.to)) walk(e.to, [...seen, e.to], [...via, e]);
  };
  for (const n of m.nodes) if (n.kind === 'entry') walk(n.id, [n.id], []);
  return out.sort((a, b) => a.edges.length - b.edges.length || (a.id < b.id ? -1 : 1));
}

/* ───────────── findings and the red zone ───────────── */

export type Severity = 'red' | 'warn' | 'question';
export interface CyberFinding {
  id: string;
  rule: string;
  title: string;
  severity: Severity;
  stage: Stage;
  line: Line;
  where: Where;
  /** process node on the canvas, if the map node is linked to one */
  mapNode?: string;
  specialist?: boolean;
}

export const RED_RULES = {
  forgottenSubdomain: 'живой забытый тестовый поддомен',
  sharedCritical: 'общий пароль на критичной системе',
  noMfaMailAdmin: 'нет MFA на почте или админке',
  exposedSecret: 'секрет засвечен в репозитории, документах, логах или чатах',
  backup: 'бэкап не изолирован или восстановление ни разу не проверяли',
  shortPath: 'от точки входа до ценного не больше двух шагов без MFA',
  noIncidentPlan: 'нет плана реагирования',
  vendorNoReview: 'у подрядчика есть доступ без пересмотра',
} as const;

const EXPOSED_LINE: Record<ExposedIn, Line> = { git: 'dev', logs: 'monitoring', docs: 'people', chats: 'people' };

export function cyberFindings(m: CyberModel): CyberFinding[] {
  const out: CyberFinding[] = [];
  const node = new Map(m.nodes.map((n) => [n.id, n]));
  const at = (id: string): Pick<CyberFinding, 'where' | 'mapNode'> => {
    const n = node.get(id);
    return { where: { kind: 'node', id }, ...(n?.mapNode !== undefined ? { mapNode: n.mapNode } : {}) };
  };
  const push = (f: Omit<CyberFinding, 'id'>, key: string): void => { out.push({ id: `${f.rule}:${key}`, ...f }); };
  const unknown = (rule: string, title: string, stage: Stage, line: Line, id: string, key: string): void =>
    push({ rule, title: `не знаем: ${title}`, severity: 'question', stage, line, ...at(id) }, key);

  for (const n of m.nodes) {
    // 1. a live forgotten test subdomain
    if (n.entry === 'domain' && n.env === undefined && n.live === true && n.forgotten === true) unknown('forgottenSubdomain', `тестовый ли домен «${n.name}» (живой и забытый)`, 'recon', 'infra', n.id, n.id);
    if (n.entry === 'domain' && n.env !== undefined && n.env !== 'prod') {
      if (n.live === true && n.forgotten === true) push({ rule: 'forgottenSubdomain', title: `${RED_RULES.forgottenSubdomain}: «${n.name}»`, severity: 'red', stage: 'recon', line: 'infra', ...at(n.id) }, n.id);
      else if (n.live !== false && (n.live === null || n.forgotten === null || n.live === undefined || n.forgotten === undefined)) unknown('forgottenSubdomain', `живой ли и забыт ли «${n.name}»`, 'recon', 'infra', n.id, n.id);
    }
    // 3. no MFA on mail or the admin panel
    if (n.mail === true || n.entry === 'mail' || (n.valuable ?? []).includes('admin')) {
      if (n.mfa === false) push({ rule: 'noMfaMailAdmin', title: `${RED_RULES.noMfaMailAdmin}: «${n.name}»`, severity: 'red', stage: 'access', line: 'infra', ...at(n.id) }, n.id);
      else if (n.mfa !== true) unknown('noMfaMailAdmin', `есть ли MFA на «${n.name}»`, 'access', 'infra', n.id, n.id);
    }
    // 8. a vendor with access that was never reviewed
    if (n.entry === 'vendor' && m.edges.some((e) => e.from === n.id && e.via === 'access')) {
      if (n.reviewed === null) push({ rule: 'vendorNoReview', title: `${RED_RULES.vendorNoReview}: «${n.name}»`, severity: 'red', stage: 'access', line: 'people', ...at(n.id) }, n.id);
      else if (n.reviewed === undefined) unknown('vendorNoReview', `пересматривали ли доступ «${n.name}»`, 'access', 'people', n.id, n.id);
    }
  }
  for (const a of m.access) {
    const target = node.get(a.system);
    if (a.shared === true && target?.critical === true) push({ rule: 'sharedCritical', title: `${RED_RULES.sharedCritical}: «${target.name}» (учётка «${a.role}»)`, severity: 'red', stage: 'access', line: 'people', ...at(a.system) }, `access:${a.id}`);
    if (a.level === 'admin' && a.mfa === false) push({ rule: 'noMfaMailAdmin', title: `${RED_RULES.noMfaMailAdmin}: админ-доступ «${a.role}» к «${target?.name ?? a.system}»`, severity: 'red', stage: 'access', line: 'infra', ...at(a.system) }, `access:${a.id}`);
    else if (a.level === 'admin' && a.mfa === null) unknown('noMfaMailAdmin', `есть ли MFA у админ-доступа «${a.role}»`, 'access', 'infra', a.system, `access:${a.id}`);
  }
  for (const s of m.secrets) {
    const target = node.get(s.where);
    // 2. a shared password on a critical system
    if (s.shared === true && target?.critical === true) push({ rule: 'sharedCritical', title: `${RED_RULES.sharedCritical}: «${target.name}»`, severity: 'red', stage: 'access', line: 'people', ...at(s.where) }, s.id);
    else if (s.shared === null && target?.critical === true) unknown('sharedCritical', `общий ли секрет «${s.id}» на «${target.name}»`, 'access', 'people', s.where, s.id);
    // 4. an exposed secret — by the place where it is exposed
    for (const x of s.exposed) push({ rule: 'exposedSecret', title: `${RED_RULES.exposedSecret}: секрет «${s.id}» — ${x}`, severity: 'red', stage: 'recon', line: EXPOSED_LINE[x], ...at(s.where) }, `${s.id}:${x}`);
  }
  // 5. backups
  for (const b of m.backups) {
    if (b.restoreTested === undefined && b.isolated !== false) unknown('backup', `проверяли ли восстановление «${b.id}»`, 'exfil', 'infra', b.system, `${b.id}:restore`);
    if (b.isolated === false || b.restoreTested === null) push({ rule: 'backup', title: `${RED_RULES.backup}: «${b.id}» (${b.isolated === false ? 'не изолирован' : 'восстановление не проверяли'})`, severity: 'red', stage: 'exfil', line: 'infra', ...at(b.system) }, b.id);
    else if (b.isolated === null) unknown('backup', `изолирован ли бэкап «${b.id}»`, 'exfil', 'infra', b.system, b.id);
  }
  // 6. a short path without MFA — reported at the weakest link
  for (const p of attackPaths(m)) {
    if (p.edges.length <= 2 && p.noMfa === p.edges.length) {
      const route = p.nodes.map((id) => node.get(id)?.name ?? id).join(' → ');
      const pe = p.edges.map((id) => m.edges.find((e) => e.id === id)!);
      const w = pe.find((e) => e.id === p.weakest)!;
      const mapNode = node.get(w.to)?.mapNode ?? node.get(w.from)?.mapNode;
      // red only if MFA is definitely absent on ALL edges; where it is unknown — a question
      const sure = pe.every((e) => e.mfa === false);
      push({ rule: 'shortPath', title: sure ? `${RED_RULES.shortPath}: ${route}` : `не знаем: есть ли MFA на пути ${route}`, severity: sure ? 'red' : 'question', stage: 'access', line: 'infra', where: { kind: 'edge', id: p.weakest }, ...(mapNode !== undefined ? { mapNode } : {}) }, p.id);
    }
  }
  // 7. incident response plan — organizational: the "system as a whole" node
  if (m.ops?.incidentPlan === false) push({ rule: 'noIncidentPlan', title: RED_RULES.noIncidentPlan, severity: 'red', stage: 'exfil', line: 'people', where: { kind: 'node', id: SYSTEM_TARGET } }, 'ops');
  else if (m.ops === null || m.ops.incidentPlan === null) push({ rule: 'noIncidentPlan', title: 'не знаем: есть ли план реагирования', severity: 'question', stage: 'exfil', line: 'people', where: { kind: 'node', id: SYSTEM_TARGET } }, 'ops');
  // the collected inventory goes into findings (warnings; organizational ones — on "system as a whole")
  const sysWhere: Where = { kind: 'node', id: SYSTEM_TARGET };
  if (m.ops?.logging === false) push({ rule: 'ops:logging', title: 'нет логирования — атаку не увидеть и не разобрать', severity: 'warn', stage: 'lateral', line: 'monitoring', where: sysWhere }, 'ops');
  if (m.ops?.alerts === false) push({ rule: 'ops:alerts', title: 'нет оповещений — о вторжении узнают последними', severity: 'warn', stage: 'exfil', line: 'monitoring', where: sysWhere }, 'ops');
  if (m.ops !== null && m.ops.phishingTraining === null) push({ rule: 'ops:phishing', title: 'обучение фишингу ни разу не проводили', severity: 'warn', stage: 'access', line: 'people', where: sysWhere }, 'ops');
  for (const s of m.secrets) if (s.inManager === false) push({ rule: 'secret:manager', title: `секрет «${s.id}» не в менеджере паролей`, severity: 'warn', stage: 'recon', line: 'people', ...at(s.where) }, s.id);
  for (const r of m.repos) if (r.depsTracked === false) push({ rule: 'repo:deps', title: `зависимости проекта «${r.name}» не проверяются на уязвимости`, severity: 'warn', stage: 'access', line: 'dev', where: sysWhere }, r.id);
  // questionnaire: "no" is a warning at the indicated place; "don't know" or no answer is a question
  for (const q of ATTACKS) {
    const a = m.answers.find((x) => x.id === q.id);
    const tail = q.specialist ? `; ${SPECIALIST_NOTE}` : '';
    if (a?.answer === 'no') push({ rule: `attack:${q.id}`, title: `${q.name}: ${q.defense}${tail}`, severity: 'warn', stage: q.stage, line: q.line, where: a.where!, ...(a.where!.kind === 'node' && node.get(a.where!.id)?.mapNode !== undefined ? { mapNode: node.get(a.where!.id)!.mapNode! } : {}), specialist: q.specialist }, q.id);
    else if (a?.answer !== 'yes') push({ rule: `attack:${q.id}`, title: `не знаем: ${q.question}${tail}`, severity: 'question', stage: q.stage, line: q.line, where: a?.where ?? { kind: 'node', id: SYSTEM_TARGET }, specialist: q.specialist }, q.id);
  }
  return out;
}

/* ───────────── into the registry — only with FAIR ───────────── */

export const NEEDS_FAIR = 'нужна оценка FAIR — в реестр не уходит, инструмент частоты и потери не угадывает';

// the FAIR cache, display and constants live in registry.ts (the "display = estimate" check runs when a finding is recorded)
export { FAIR_RUNS, FAIR_SEED, FAIR_CACHE_MAX, fairCacheStats, fairAnnual, fairMonthly, fairCardText, type FairSummary } from '../registry.js';

export function toRegistry(m: CyberModel, findings: readonly CyberFinding[] = cyberFindings(m)): { ready: Finding[]; needsFair: CyberFinding[] } {
  const fair = new Map(m.fair.map((f) => [f.target, f.fair]));
  const ready: Finding[] = [];
  const needsFair: CyberFinding[] = [];
  for (const cf of findings) {
    if (cf.severity === 'question') continue;
    // a person gives the path estimate at the path — the "short path" finding uses the same one
    const f = fair.get(cf.id) ?? (cf.rule === 'shortPath' ? fair.get(cf.id.slice('shortPath:'.length)) : undefined);
    if (f === undefined) { needsFair.push(cf); continue; }
    const stage = STAGES.find((s) => s.id === cf.stage)!.name;
    const line = LINES.find((l) => l.id === cf.line)!.name;
    ready.push({
      id: `cyber-${cf.id}`.replace(/[^A-Za-z0-9_.-]/g, '_'),
      title: cf.title,
      kind: 'risk',
      channel: 'risk',
      lossPerMonth: fairMonthly(f),
      fair: f,
      protocol: { observed: `${cf.title} (этап: ${stage}; рубеж: ${line})`, where: [`${cf.where.kind}:${cf.where.id}`], evidence: [{ kind: 'interview', note: 'модель клиента, кибер-слой' }], causeLayer: 'cyber' },
      status: 'open',
    });
  }
  return { ready, needsFair };
}

/* ───────────── import ───────────── */

/**
 * Import: the cyber-layer model is only the `@system` target and only validated records. Error handling is local:
 * a foreign target and broken records are dropped and named; a secret refuses the WHOLE import (protective).
 */
export function cleanCyberImport(values: LayerValues, systemId: string): { values: LayerValues; dropped: string[] } {
  const next: LayerValues = { ...values };
  const dropped: string[] = [];
  for (const k of Object.keys(next)) {
    const p = parseKeyFor(systemId, k);
    if (p !== null && p.layer === 'cyber' && p.targetId !== SYSTEM_TARGET) {
      // protective check of the target, keys and values of what is being dropped — before the target gets into a message text
      for (const [fk, v] of Object.entries(next[k]!)) {
        if (looksLikeSecret(fk) !== null || (typeof v === 'string' && looksLikeSecret(v) !== null)) throw new Error('импорт отклонён — кибер: значение похоже на секрет');
      }
      if (looksLikeSecret(p.targetId) !== null) throw new Error('импорт отклонён — кибер: цель похожа на секрет');
      delete next[k];
      dropped.push(`кибер: цель «${p.targetId}» — модель хранится только на «система целиком»`);
    }
  }
  const key = layerKey(systemId, 'cyber', SYSTEM_TARGET);
  if (next[key] === undefined) return { values: next, dropped };
  let r: ReturnType<typeof cyberFromValuesReport>;
  try {
    r = cyberFromValuesReport(next, systemId);
  } catch (e) {
    throw new Error(`импорт отклонён — ${e instanceof Error ? e.message : String(e)}`);
  }
  const kept = new Set(r.keptKeys);
  const fields = Object.fromEntries(Object.entries(next[key]!).filter(([k]) => kept.has(k)));
  if (Object.keys(fields).length === 0) delete next[key]; else next[key] = fields;
  return { values: next, dropped: [...dropped, ...r.dropped] };
}
/** Compatibility: a check without cleaning — throws only on a protective refusal. */
export function checkCyberImport(values: LayerValues, systemId: string): void {
  cleanCyberImport(values, systemId);
}
NS_CLEAN.cyber = cleanCyberImport;

/* ───────────── layer ───────────── */

/** Broken data (import) does not crash the screen — the error goes to the layer summary (as in the "Systems" layer). */
export function cyberSafe(input: LayerInput): { model: CyberModel | null; findings: CyberFinding[]; paths: AttackPath[]; error: string | null; dropped: string[] } {
  try {
    const { model, dropped } = cyberFromValuesReport(input.values, input.systemId);
    return { model, findings: cyberFindings(model), paths: attackPaths(model), error: null, dropped };
  } catch (e) {
    return { model: null, findings: [], paths: [], error: e instanceof Error ? e.message : String(e), dropped: [] };
  }
}

/** There is data if at least one map node is described. Without it the layer is neutral: questionnaire questions do not colour the canvas. */
export function cyberHasData(input: LayerInput): boolean {
  const s = cyberSafe(input);
  return s.error === null && (s.model?.nodes.length ?? 0) > 0;
}

/** Zone of a process node: red/warning if the linked map node has such a finding. */
export function cyberZone(input: LayerInput, id: string): Zone {
  const s = cyberSafe(input);
  // if ALL map nodes were dropped, this is not "no data" but "attention" (the nodes existed but failed to load);
  // only when the data contained node records (a dropped questionnaire answer does not colour the map)
  if (!cyberHasData(input)) {
    const hadNodes = Object.keys(input.values[layerKey(input.systemId, 'cyber', SYSTEM_TARGET)] ?? {}).some((k) => k.startsWith('node:'));
    return s.error === null && hadNodes && input.net.stations.some((st) => st.id === id) ? 'warn' : 'none';
  }
  const f = s.findings.filter((x) => x.mapNode === id);
  if (f.some((x) => x.severity === 'red')) return 'red';
  if (f.some((x) => x.severity === 'warn')) return 'warn';
  // part of the records was dropped — "ok" is not proven (a dropped node could have produced red)
  if (!input.net.stations.some((st) => st.id === id)) return 'none';
  return s.dropped.length > 0 ? 'warn' : 'ok';
}

export function cyberSummary(input: LayerInput): LayerFigure[] {
  const { model, findings: f, paths, error, dropped } = cyberSafe(input);
  if (error !== null) return [{ label: '⛔ Данные слоя «Кибер»', value: error }];
  const lost = dropped.length > 0 ? [{ label: `⚠ Не загружено записей: ${dropped.length}`, value: redactSecrets(dropped.slice(0, 3).join('; ') + (dropped.length > 3 ? ' …' : '')) }] : [];
  if (model === null || model.nodes.length === 0) return [...lost, { label: 'Карта', value: 'не описана' }];
  return [
    ...lost,
    { label: 'Красная зона', value: String(f.filter((x) => x.severity === 'red').length) },
    { label: 'Предупреждений', value: String(f.filter((x) => x.severity === 'warn').length) },
    { label: 'Открытых вопросов', value: String(f.filter((x) => x.severity === 'question').length) },
    { label: 'Путей к ценному', value: String(paths.length) },
  ];
}

export const cyberLayer: LayerDef = {
  id: 'cyber',
  name: 'Кибер',
  color: 'var(--layer-cyber, #dc2626)',
  stages: [11, 12],
  status: 'active',
  targets: ['node', 'edge'],
  summary: cyberSummary,
  zone: cyberZone,
  hasData: cyberHasData,
};
