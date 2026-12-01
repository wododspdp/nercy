/**
 * Built-in adapters of step 0 (no adapter of one's own yet): a chat export and a table work for every business.
 *   telegram_json — Telegram Desktop export (result.json: one chat, or a full export with chats.list);
 *   whatsapp_txt  — WhatsApp "export chat" text; it cannot link a reply to its message (reply_links false);
 *   csv           — any table, by a description of its columns.
 * People become codes (U1…, bots B1…); message texts are never kept; the code map stays in the workspace.
 */
import { parseCsv } from '../import-log.js';
import type { Automation, Manifest, Performer, RecipientRec, SchemaDoc, SchemaEvent } from '../signals/types.js';
import { Coder, baseName, json, periodOf, type Adapter, type AdapterInput, type AdapterOutput } from './common.js';

const strList = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);
const isBot = (name: string, raw: string, bots: readonly string[]): boolean => bots.includes(raw) || bots.includes(name) || /bot$/i.test(name.trim());
const noBom = (t: string): string => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

interface ChatMsg { chat: string; id: string; who: string; name: string; at: string; reply?: string; ref: string }

/** chat messages → performers, recipients (the chats), bots as automations, events (bot → signal, person → message) */
function fromChat(src: string, msgs: ChatMsg[], chats: string[], bots: readonly string[], replyLinks: boolean, extra: { read: Manifest['read']; notRead: Manifest['not_read']; adapter: string; file: string }): AdapterOutput {
  const people = new Coder('U'); const botc = new Coder('B'); const chatc = new Coder('CH');
  for (const c of chats) chatc.code(c);
  const perf = new Map<string, Performer>();
  const events: SchemaEvent[] = [];
  const idOf = (chat: string, id: string): string => `${chatc.code(chat)}:${id}`;
  for (const m of msgs) {
    const bot = isBot(m.name, m.who, bots);
    const code = bot ? botc.code(m.who) : people.code(m.who);
    if (!perf.has(code)) perf.set(code, { code, kind: bot ? 'automation' : 'person', evidence: [{ source: src, ref: `${chatc.code(m.chat)}#${m.ref}`, fact: bot ? 'first bot message' : 'first message' }] });
    events.push({
      id: idOf(m.chat, m.id), performer: code, action: bot ? 'bot message' : 'message', kind: bot ? 'signal' : 'message', at: m.at,
      after_automation: null, channel: chatc.code(m.chat), ...(m.reply !== undefined ? { reply_to: idOf(m.chat, m.reply) } : {}),
      evidence: { source: src, ref: `${chatc.code(m.chat)}#${m.ref}`, fact: bot ? 'bot message' : 'person message' },
    });
  }
  const recipients: RecipientRec[] = chats.map((c) => ({ kind: 'chat', code: chatc.code(c), evidence: [{ source: src, ref: extra.file, fact: 'chat of the export' }] }));
  const automations: SchemaDoc['automations'] = [...perf.values()].filter((p) => p.kind === 'automation').map((p) => {
    const chs = [...new Set(events.filter((e) => e.performer === p.code).map((e) => e.channel!))].sort();
    const a: Automation & { kind: 'bot'; volume: null } = {
      id: p.code, kind: 'bot', title: `bot ${p.code}`, trigger: 'unknown (not in a chat export)', action: `posts to ${chs.join(', ')}`,
      writes: chs.map((c) => ({ system: src, channel: c })), notifies: chs.map((c) => ({ kind: 'chat' as const, id: c })), account: 'unknown', volume: null,
      evidence: p.evidence,
    };
    return a;
  });
  const schema: SchemaDoc = { kind: 'nercy_schema', version: 2, source: src, ...(replyLinks ? {} : { reply_links: false }), automations, performers: [...perf.values()], accounts: [], recipients, events };
  const manifest: Manifest = {
    kind: 'adapter_manifest', version: 1, adapter: { name: extra.adapter, version: '1' }, deterministic: true, period: periodOf(events.map((e) => e.at)),
    files: ['schema.json'], read: extra.read,
    not_read: [
      { what: 'message texts', why: 'not kept: only who, when, in reply to what' },
      ...(replyLinks ? [] : [{ what: 'answers to signals', why: 'the export does not link a reply to its message' }]),
      { what: 'bot settings, who runs a bot, on whose account', why: 'not in a chat export' },
      ...extra.notRead,
    ],
    volume: { records: automations.length + events.length },
    masking: { persons: 'senders → U1… (people), B1… (bots: a name ending in "bot" or listed in options.bots); chats → CH1…', secrets: 'message texts are not read into the schema', map: 'codes.json' },
    flow: null,
  };
  return { schema, manifest, codes: Object.fromEntries([...people.entries(), ...botc.entries(), ...chatc.entries()]) };
}

/* ── telegram_json ────────────────────────────────────────────────────── */

interface TgMessage { id?: unknown; type?: unknown; date?: unknown; from?: unknown; from_id?: unknown; reply_to_message_id?: unknown }
interface TgChat { id?: unknown; name?: unknown; messages?: unknown }

export const telegramJson: Adapter = {
  name: 'telegram_json', version: '1',
  run(input: AdapterInput) {
    const f = input.files.find((x) => x.path.toLowerCase().endsWith('.json'));
    if (f === undefined) return { error: 'no .json file (Telegram Desktop: Export chat history → JSON → result.json)' };
    let raw: unknown;
    try { raw = json(f.text); } catch (e) { return { error: `${baseName(f.path)}: not JSON (${e instanceof Error ? e.message : String(e)})` }; }
    const r = raw as { messages?: unknown; chats?: { list?: unknown } };
    const list: TgChat[] = Array.isArray(r.messages) ? [r as TgChat] : Array.isArray(r.chats?.list) ? (r.chats!.list as TgChat[]) : [];
    if (list.length === 0) return { error: `${baseName(f.path)}: no messages[] and no chats.list[] — not a Telegram export` };
    const msgs: ChatMsg[] = []; const chats: string[] = []; let service = 0; let noSender = 0;
    for (const c of list) {
      const chat = String(c.id ?? c.name ?? `chat${chats.length + 1}`);
      chats.push(chat);
      for (const m of (Array.isArray(c.messages) ? c.messages : []) as TgMessage[]) {
        if (m.type !== 'message') { service++; continue; }
        if (typeof m.from_id !== 'string' || typeof m.date !== 'string' || m.id === undefined) { noSender++; continue; }
        msgs.push({ chat, id: String(m.id), who: m.from_id, name: typeof m.from === 'string' ? m.from : '', at: m.date.slice(0, 19), ...(m.reply_to_message_id !== undefined ? { reply: String(m.reply_to_message_id) } : {}), ref: String(m.id) });
      }
    }
    return fromChat(input.id, msgs, chats, strList(input.options['bots']), true, {
      adapter: 'telegram_json', file: baseName(f.path),
      read: [{ what: 'messages with a sender', ref: baseName(f.path), count: msgs.length }],
      notRead: [
        ...(service > 0 ? [{ what: `service messages: ${service}`, why: 'joins, pins, calls — not a message by someone' }] : []),
        ...(noSender > 0 ? [{ what: `messages without a sender or a date: ${noSender}`, why: 'cannot be attributed' }] : []),
        { what: 'edits and deletions', why: 'an export keeps only the last state' },
      ],
    });
  },
};

/* ── whatsapp_txt ─────────────────────────────────────────────────────── */

// "12.11.2026, 09:15 - Name: text" (Android) or "[12.11.26, 09:15:02] Name: text" (iOS); day first
const WA = /^‎?\[?(\d{1,2})[./](\d{1,2})[./](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\]?\s*(?:[-–]\s*)?([^:]{1,80}?):\s/;

export const whatsappTxt: Adapter = {
  name: 'whatsapp_txt', version: '1',
  run(input: AdapterInput) {
    const f = input.files.find((x) => x.path.toLowerCase().endsWith('.txt'));
    if (f === undefined) return { error: 'no .txt file (WhatsApp: Export chat → without media)' };
    const lines = noBom(f.text).split(/\r?\n/);
    const msgs: ChatMsg[] = []; let other = 0;
    lines.forEach((line, i) => {
      const m = WA.exec(line);
      if (m === null) { if (line.trim() !== '') other++; return; }
      const [, d, mo, y, h, mi, s, name] = m;
      const year = y!.length === 2 ? `20${y}` : y!;
      const at = `${year}-${mo!.padStart(2, '0')}-${d!.padStart(2, '0')}T${h!.padStart(2, '0')}:${mi}:${s ?? '00'}`;
      msgs.push({ chat: 'chat', id: `L${i + 1}`, who: name!.trim(), name: name!.trim(), at, ref: `line ${i + 1}` });
    });
    if (msgs.length === 0) return { error: `${baseName(f.path)}: no line looks like "dd.mm.yyyy, hh:mm - Name: text"` };
    return fromChat(input.id, msgs, ['chat'], strList(input.options['bots']), false, {
      adapter: 'whatsapp_txt', file: baseName(f.path),
      read: [{ what: 'messages', ref: baseName(f.path), count: msgs.length }],
      notRead: [{ what: `other lines: ${other}`, why: 'continuations of a long message and system lines' }, { what: 'the date order', why: 'read as day first (dd.mm)' }],
    });
  },
};

/* ── csv ──────────────────────────────────────────────────────────────── */

const KINDS = ['signal', 'message', 'edit', 'action'] as const;
type ColKey = 'at' | 'performer' | 'action' | 'kind' | 'object' | 'field' | 'reply_to' | 'id' | 'channel';
const COLKEYS: readonly ColKey[] = ['at', 'performer', 'action', 'kind', 'object', 'field', 'reply_to', 'id', 'channel'];

export const csvTable: Adapter = {
  name: 'csv', version: '1',
  run(input: AdapterInput) {
    const f = input.files.find((x) => /\.(csv|tsv|txt)$/i.test(x.path));
    if (f === undefined) return { error: 'no .csv / .tsv file' };
    const cols = input.options['columns'];
    if (cols === null || typeof cols !== 'object' || Array.isArray(cols)) return { error: 'options.columns is required: {"at": "<column>", "performer": "<column>", …}' };
    const c = cols as Partial<Record<ColKey, unknown>>;
    if (typeof c.at !== 'string' || typeof c.performer !== 'string') return { error: 'options.columns needs "at" and "performer"' };
    const unknownKey = Object.keys(c).find((k) => !(COLKEYS as readonly string[]).includes(k));
    if (unknownKey !== undefined) return { error: `options.columns: unknown key "${unknownKey}" (allowed: ${COLKEYS.join(', ')})` };
    const rows = parseCsv(noBom(f.text));
    const head = (rows[0] ?? []).map((h) => h.trim());
    const idx: Partial<Record<ColKey, number>> = {};
    for (const k of COLKEYS) {
      const name = c[k];
      if (typeof name !== 'string') continue;
      const i = head.indexOf(name);
      if (i < 0) return { error: `${baseName(f.path)}: no column "${name}" (for ${k}); the header: ${head.join(', ')}` };
      idx[k] = i;
    }
    const bots = strList(input.options['bots']);
    const people = new Coder('U'); const botc = new Coder('B');
    const perf = new Map<string, Performer>(); const events: SchemaEvent[] = []; let skipped = 0;
    const g = (r: string[], k: ColKey): string => (idx[k] === undefined ? '' : (r[idx[k]!] ?? '').trim());
    rows.slice(1).forEach((r, n) => {
      if (r.every((x) => x.trim() === '')) return;
      const at = g(r, 'at').replace(' ', 'T');
      const who = g(r, 'performer');
      if (!/^\d{4}-\d{2}-\d{2}/.test(at) || who === '') { skipped++; return; }
      const bot = isBot(who, who, bots);
      const code = bot ? botc.code(who) : people.code(who);
      const ref = `row ${n + 2}`;
      if (!perf.has(code)) perf.set(code, { code, kind: bot ? 'automation' : 'person', evidence: [{ source: input.id, ref, fact: 'first row of this performer' }] });
      const k = g(r, 'kind');
      const field = g(r, 'field');
      const kind = (KINDS as readonly string[]).includes(k) ? (k as SchemaEvent['kind']) : bot ? 'signal' : field !== '' ? 'edit' : 'action';
      const id = g(r, 'id') !== '' ? g(r, 'id') : `r${n + 2}`;
      const reply = g(r, 'reply_to'); const obj = g(r, 'object'); const ch = g(r, 'channel');
      events.push({
        id: `${input.id}:${id}`, performer: code, action: g(r, 'action') !== '' ? g(r, 'action') : kind, kind, at: at.slice(0, 19), after_automation: null,
        ...(obj !== '' ? { object: obj } : {}), ...(field !== '' ? { field } : {}), ...(reply !== '' ? { reply_to: `${input.id}:${reply}` } : {}), ...(ch !== '' ? { channel: ch } : {}),
        evidence: { source: input.id, ref, fact: `${kind} by ${code}` },
      });
    });
    const used = new Set(Object.values(idx));
    const schema: SchemaDoc = { kind: 'nercy_schema', version: 2, source: input.id, automations: [], performers: [...perf.values()], accounts: [], recipients: [], events };
    const manifest: Manifest = {
      kind: 'adapter_manifest', version: 1, adapter: { name: 'csv', version: '1' }, deterministic: true, period: periodOf(events.map((e) => e.at)),
      files: ['schema.json'], read: [{ what: `rows (columns: ${Object.keys(idx).join(', ')})`, ref: baseName(f.path), count: events.length }],
      not_read: [
        { what: `columns not described: ${head.filter((_, i) => !used.has(i)).length}`, why: 'only the described columns are read' },
        ...(skipped > 0 ? [{ what: `rows without a date or a performer: ${skipped}`, why: 'cannot be attributed' }] : []),
      ],
      volume: { records: events.length }, masking: { persons: 'performer column → U1… (bots B1…)', secrets: 'undescribed columns are not read', map: 'codes.json' }, flow: null,
    };
    return { schema, manifest, codes: Object.fromEntries([...people.entries(), ...botc.entries()]) };
  },
};
