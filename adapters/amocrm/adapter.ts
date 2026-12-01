/**
 * amoCRM adapter (an example of a repository adapter; the core knows nothing about amoCRM).
 *
 * Input: a folder of saved API v4 answers (read-only; this adapter never calls the API):
 *   webhooks.json (GET /api/v4/webhooks), bots.json (salesbots), widgets.json (GET /api/v4/widgets, pages),
 *   users.json, events_sample.json (GET /api/v4/events by windows), pipelines.json, leads_custom_fields.json,
 *   account.json, sources.json. Each file may be the raw answer ({_embedded: {...}}) or a saved {key: [...]} form.
 * Output: nercy_schema v2 + adapter_manifest (contract/). People become codes; webhook paths and queries are dropped
 * (only the host stays); bot and user names are never read.
 *
 * Volume through a webhook: the number of distinct deals in the events sample of the kinds its settings subscribe to;
 * the whole flow: the distinct deals in the sample. Both are marked `sample`.
 */
import type { Automation, Evidence, Manifest, Performer, SchemaDoc, SchemaEvent } from '../../apps/web/src/logic/signals/types.js';
import { Coder, baseName, json, type Adapter, type AdapterInput } from '../../apps/web/src/logic/adapters/common.js';

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => x !== null && typeof x === 'object' && !Array.isArray(x);
/** a list from the raw answer (_embedded.<key>), a saved form ({<key>: [...]} or {body: …}), or a plain array */
function listOf(raw: unknown, key: string): Obj[] {
  if (Array.isArray(raw)) return raw.filter(isObj);
  if (!isObj(raw)) return [];
  if (Array.isArray(raw[key])) return (raw[key] as unknown[]).filter(isObj);
  const emb = raw['_embedded'];
  if (isObj(emb) && Array.isArray(emb[key])) return (emb[key] as unknown[]).filter(isObj);
  if (isObj(raw['body'])) return listOf(raw['body'], key);
  if (Array.isArray(raw['pages'])) return (raw['pages'] as unknown[]).flatMap((p) => listOf(p, key));
  return [];
}
const safeCode = (s: string): string => s.replace(/[^A-Za-z0-9_.:-]/g, '_');
const iso = (unix: number): string => new Date(unix * 1000).toISOString().slice(0, 19);
const host = (dest: string): string => { const m = /^[a-z]+:\/\/([^/?#:<>\s]+)/i.exec(dest); return m !== null ? m[1]! : 'unknown host'; };

/** webhook settings → the event types of the events sample they cover (lead events only: the sample holds deals) */
const SETTING_EVENTS: Record<string, (type: string) => boolean> = {
  add_lead: (t) => t === 'lead_added',
  status_lead: (t) => t === 'lead_status_changed',
  responsible_lead: (t) => t === 'entity_responsible_changed',
  update_lead: (t) => t === 'lead_status_changed' || t === 'entity_responsible_changed' || /^custom_field_\d+_value_changed$/.test(t),
  delete_lead: (t) => t === 'lead_deleted',
  restore_lead: (t) => t === 'lead_restored',
};

export const amocrm: Adapter = {
  name: 'amocrm', version: '1',
  run(input: AdapterInput) {
    const src = input.id;
    const byName = new Map(input.files.map((f) => [baseName(f.path).toLowerCase(), f]));
    const read: Manifest['read'] = []; const notRead: Manifest['not_read'] = [];
    const load = (name: string, key: string): Obj[] | null => {
      const f = byName.get(name);
      if (f === undefined) { notRead.push({ what: name, why: 'no such file in the input' }); return null; }
      let raw: unknown;
      try { raw = json(f.text); } catch { notRead.push({ what: name, why: 'not JSON' }); return null; }
      const xs = listOf(raw, key);
      read.push({ what: key, ref: name, count: xs.length });
      return xs;
    };
    const ev = (ref: string, fact: string): Evidence[] => [{ source: src, ref, fact }];
    const users = load('users.json', 'users');
    const webhooks = load('webhooks.json', 'webhooks');
    const bots = load('bots.json', 'bots');
    const widgets = load('widgets.json', 'widgets');
    load('pipelines.json', 'pipelines');
    load('leads_custom_fields.json', 'custom_fields');
    load('sources.json', 'sources');
    if (webhooks === null && bots === null && widgets === null) return { error: 'none of webhooks.json, bots.json, widgets.json in the input — not an amoCRM API dump' };

    // events sample: who changed which deal; created_by 0 = a robot / an integration / a trigger
    let eventsRaw: unknown = null;
    const evf = byName.get('events_sample.json');
    if (evf !== undefined) { try { eventsRaw = json(evf.text); } catch { eventsRaw = null; } }
    // the feed loses and repeats events of one second at a page boundary: an id is kept once, the repeats are counted
    const seenEv = new Set<string>(); let repeated = 0;
    const evList = listOf(eventsRaw, 'events').filter((e) => {
      if (e['id'] === undefined) return true;
      const k = String(e['id']);
      if (seenEv.has(k)) { repeated += 1; return false; }
      seenEv.add(k); return true;
    });
    const windows = isObj(eventsRaw) && Array.isArray(eventsRaw['windows']) ? (eventsRaw['windows'] as unknown[]).filter(isObj) : [];
    if (evf !== undefined) read.push({ what: 'events (sample)', ref: 'events_sample.json', count: evList.length });
    else notRead.push({ what: 'events_sample.json', why: 'no such file in the input' });
    if (repeated > 0) notRead.push({ what: `repeated events in the feed: ${repeated} (kept once)`, why: 'the API repeats (and may lose) events of one second at a page boundary' });
    const truncated = windows.filter((w) => w['truncated_at_300'] === true).length;

    const performers: Performer[] = [];
    const userCodes = new Coder('U', 2);
    (users ?? []).forEach((u, i) => {
      const code = typeof u['code'] === 'string' && /^[A-Za-z0-9_.:-]+$/.test(u['code']) ? u['code'] : userCodes.code(String(u['id'] ?? i));
      const rights = isObj(u['rights']) ? u['rights'] : {};
      performers.push({ code, kind: 'person', role: rights['is_admin'] === true ? 'admin' : 'user', active: rights['is_active'] !== false, evidence: ev(`users.json#${i}`, 'a CRM user') });
    });
    // event authors: user ids in the sample cannot be matched to users[] (ids are not kept there) → their own codes
    const authors = new Coder('A', 2);
    const events: SchemaEvent[] = [];
    const leadsOf = new Map<string, Set<string>>();
    const allLeads = new Set<string>();
    let robot = false;
    for (const e of evList) {
      const type = String(e['type'] ?? ''); const by = Number(e['created_by'] ?? NaN); const at = Number(e['created_at'] ?? NaN);
      if (!Number.isFinite(at) || type === '') continue;
      const performer = by === 0 ? 'robot' : authors.code(String(by));
      if (by === 0) robot = true;
      const lead = e['entity_type'] === 'lead' && e['entity_id'] !== undefined ? String(e['entity_id']) : null;
      if (lead !== null) { allLeads.add(lead); const s = leadsOf.get(type) ?? new Set<string>(); s.add(lead); leadsOf.set(type, s); }
      const cf = /^custom_field_(\d+)_value_changed$/.exec(type);
      events.push({
        id: `ev:${String(e['id'] ?? events.length)}`, performer, action: cf !== null ? 'custom_field_value_changed' : type,
        kind: cf !== null ? 'edit' : 'action', ...(lead !== null ? { object: `lead:${lead}` } : {}), ...(cf !== null ? { field: `cf_${cf[1]}` } : {}),
        at: iso(at), after_automation: null, evidence: { source: src, ref: `events_sample.json#${String(e['id'] ?? '')}`, fact: by === 0 ? 'by a robot / integration' : 'by a user' },
      });
    }
    for (const code of authors.entries().map(([c]) => c)) performers.push({ code, kind: 'person', evidence: ev('events_sample.json', 'an author of events (user id coded)') });
    if (robot) performers.push({ code: 'robot', kind: 'automation', evidence: ev('events_sample.json', 'created_by 0: a robot, an integration or a trigger') });

    const from = windows.map((w) => Number(w['from_utc'])).filter(Number.isFinite);
    const to = windows.map((w) => Number(w['to_utc'])).filter(Number.isFinite);
    const evTimes = events.map((e) => e.at).sort();
    const period = from.length > 0 && to.length > 0
      ? { from: iso(Math.min(...from)).slice(0, 10), to: iso(Math.max(...to)).slice(0, 10) }
      : evTimes.length > 0 ? { from: evTimes[0]!.slice(0, 10), to: evTimes[evTimes.length - 1]!.slice(0, 10) } : { from: '1970-01-01', to: '1970-01-01' };
    const sampleNote = `events sample: ${windows.length} window(s)${truncated > 0 ? `, ${truncated} truncated` : ''}`;

    const accounts: SchemaDoc['accounts'] = [];
    const accountOf = (createdBy: unknown, ref: string): string => {
      if (typeof createdBy !== 'string' && typeof createdBy !== 'number') return 'unknown';
      const holder = typeof createdBy === 'string' && /^[A-Za-z0-9_.:-]+$/.test(createdBy) ? createdBy : userCodes.code(String(createdBy));
      const code = `amo:${holder}`;
      // a webhook is set up by a user; whether it stops when that user is switched off is not in the API
      if (!accounts.some((a) => a.code === code)) accounts.push({ code, kind: 'unknown', holder, evidence: ev(ref, `created_by ${holder}`) });
      return code;
    };
    const automations: SchemaDoc['automations'] = [];
    (webhooks ?? []).forEach((w, i) => {
      const settings = Array.isArray(w['settings']) ? (w['settings'] as unknown[]).map(String) : [];
      const covered = settings.filter((s) => SETTING_EVENTS[s] !== undefined);
      const leads = new Set<string>();
      for (const [type, set] of leadsOf) if (covered.some((s) => SETTING_EVENTS[s]!(type))) for (const l of set) leads.add(l);
      const ref = `webhooks.json#${String(w['id'] ?? i)}`;
      const a: Automation & { kind: 'webhook'; volume: SchemaDoc['automations'][number]['volume'] } = {
        id: `wh-${safeCode(String(w['id'] ?? i))}`, kind: 'webhook', system: 'amocrm', title: `webhook → ${host(String(w['destination'] ?? ''))}`,
        trigger: settings.length > 0 ? settings.join(', ') : 'no events', action: `POST to ${host(String(w['destination'] ?? ''))}`, host: host(String(w['destination'] ?? '')),
        writes: [], notifies: [{ kind: 'unknown', id: 'unknown' }], account: accountOf(w['created_by'], ref),
        status: w['disabled'] === true ? 'disabled' : 'active',
        volume: covered.length > 0 && evList.length > 0 ? { unit: 'deals', value: leads.size, period, source: { system: 'amocrm', ref: `events_sample.json (${covered.join(', ')})` }, sample: true } : null,
        evidence: ev(ref, `webhook: ${settings.length} event kind(s), ${w['disabled'] === true ? 'disabled' : 'enabled'}`),
      };
      automations.push(a);
    });
    (bots ?? []).forEach((b, i) => {
      const settings = isObj(b['settings']) ? b['settings'] : {};
      const id = safeCode(String(b['id'] ?? i));
      automations.push({
        id: `bot-${id}`, kind: 'bot', system: 'amocrm', title: `salesbot ${id}`, trigger: 'a Salesbot step (steps are not in the API answer)', action: `salesbot (${String(b['type_functionality'] ?? 'regular')})`,
        writes: [], notifies: [{ kind: 'unknown', id: 'unknown' }], account: 'unknown', status: settings['active'] === false ? 'disabled' : 'active', volume: null,
        evidence: ev(`bots.json#${id}`, `salesbot, ${settings['active'] === false ? 'inactive' : 'active'}`),
      });
    });
    (widgets ?? []).filter((w) => w['is_active_in_account'] === true).forEach((w) => {
      const code = safeCode(String(w['code'] ?? w['id'] ?? 'widget'));
      automations.push({
        id: `widget-${code}`, kind: 'integration', system: 'amocrm', title: `widget ${code}`, trigger: 'installed in the account', action: 'an integration (what it does is not in the API answer)',
        writes: [], notifies: [{ kind: 'unknown', id: 'unknown' }], account: 'unknown', status: 'active', volume: null,
        evidence: ev(`widgets.json#${code}`, 'is_active_in_account true'),
      });
    });
    const inactiveWidgets = (widgets ?? []).length - automations.filter((a) => a.kind === 'integration').length;

    notRead.push(
      { what: 'digital pipeline triggers and robots', why: 'not in the amoCRM API v4' },
      { what: 'Salesbot steps (what each bot does, whom it writes to)', why: 'not in the API answer' },
      { what: 'who learns of a webhook failure', why: 'amoCRM has no recipients for webhook errors; the receiving side is not in this input' },
      { what: 'who installed a widget and on whose account it runs', why: 'not in the API answer' },
      { what: 'the full event log', why: `only a sample (${sampleNote})` },
      { what: 'which CRM user an event author is', why: 'user ids are not kept in users.json; event authors are coded apart (A01…)' },
      ...(inactiveWidgets > 0 ? [{ what: `widgets of the catalogue not active in the account: ${inactiveWidgets}`, why: 'not installed' }] : []),
    );
    const schema: SchemaDoc = { kind: 'nercy_schema', version: 2, source: src, automations, performers, accounts, recipients: [], events };
    const manifest: Manifest = {
      kind: 'adapter_manifest', version: 1, adapter: { name: 'amocrm', version: '1' }, deterministic: true, period,
      files: ['schema.json'], read, not_read: notRead,
      volume: { records: automations.length + events.length, sample: evList.length > 0, note: sampleNote },
      masking: { persons: 'users → their codes (U01…); event authors (user ids) → A01…; names and emails are not read', secrets: 'webhook paths and queries dropped, only the host kept; bot names not read' },
      flow: allLeads.size > 0 ? { unit: 'deals', value: allLeads.size, period, source: { system: 'amocrm', ref: 'events_sample.json (distinct deals)' }, sample: true } : null,
    };
    return { schema, manifest };
  },
};
