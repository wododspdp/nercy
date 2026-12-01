/**
 * Adapters (project section 3.2) on synthetic fixtures: every output passes the JSON schemas and the content checks
 * ops connect runs; the same input gives the same bytes; people and secrets never reach the schema.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADAPTERS } from './index.js';
import { checkOutput, codeProblem, findSecret, maskSecrets, type AdapterInput, type AdapterOutput, type InputFile } from './common.js';
import { parseManifest, parseSchemaDoc } from '../signals/load.js';

const ROOT = fileURLToPath(new URL('../../../../../adapters/', import.meta.url));
function filesOf(dir: string, rel = ''): InputFile[] {
  return readdirSync(dir).sort().flatMap((n) => {
    const full = join(dir, n); const r = rel === '' ? n : `${rel}/${n}`;
    return statSync(full).isDirectory() ? filesOf(full, r) : [{ path: r, text: readFileSync(full, 'utf8') }];
  });
}
function ok(name: string, input: Omit<AdapterInput, 'options'> & { options?: Record<string, unknown> }): AdapterOutput {
  const r = ADAPTERS[name]!.run({ options: {}, ...input });
  if ('error' in r) throw new Error(r.error);
  // the output passes everything ops connect checks
  const s = parseSchemaDoc(JSON.stringify(r.schema), 'schema.json');
  const m = parseManifest(JSON.stringify(r.manifest), 'manifest.json');
  expect('doc' in s ? true : s.errors).toBe(true);
  expect('manifest' in m ? true : m.errors).toBe(true);
  expect(checkOutput(r.schema, r.manifest).problems).toEqual([]);
  // deterministic: a second run gives the same bytes
  expect(JSON.stringify(ADAPTERS[name]!.run({ options: {}, ...input }))).toBe(JSON.stringify(r));
  return r;
}

describe('checks', () => {
  it('key-like strings are found and masked; ordinary text is not', () => {
    const bot = `${'12345'.repeat(2)}:${'AAEh'.repeat(8)}x1`;
    expect(findSecret(`token ${bot}`)).toBe('telegram bot token');
    expect(findSecret(`x ${'a1b2'.repeat(9)}`)).toBe('long token');
    expect(findSecret('lead_status_changed custom_field_1312835_value_changed')).toBeNull();
    expect(maskSecrets(`API_KEY=abc /run.sh ?sig=1 ${bot}`)).toBe('API_KEY=*** /run.sh ?*** ***');
  });
  it('a code is a code: a name, Cyrillic, @, a phone are not', () => {
    expect([codeProblem('U01'), codeProblem('amo:U02'), codeProblem('os:app'), codeProblem('pc:PC1')]).toEqual([null, null, null, null]);
    expect([codeProblem('Olga'), codeProblem('Ольга'), codeProblem('a@b'), codeProblem('tg:79161234567'), codeProblem('Ann Lee')]).toEqual(['name', 'cyrillic', '@', 'phone', 'name']);
  });
});

describe('amocrm (repository example)', () => {
  const out = (): AdapterOutput => ok('amocrm', { id: 'crm', files: filesOf(join(ROOT, 'amocrm', 'fixtures')) });
  it('webhooks, salesbots and active widgets become automations; the volume of a webhook is its deals in the sample', () => {
    const s = out().schema;
    expect(s.automations.map((a) => [a.id, a.kind, a.status, a.volume?.value ?? null])).toEqual([
      ['wh-1', 'webhook', 'active', 1], ['wh-2', 'webhook', 'disabled', 2], ['bot-11', 'bot', 'active', null], ['bot-12', 'bot', 'disabled', null], ['widget-demo_sms', 'integration', 'active', null],
    ]);
    expect(s.automations[0]).toMatchObject({ action: 'POST to hooks.example.test', account: 'amo:U01', notifies: [{ kind: 'unknown', id: 'unknown' }] });
    expect(s.accounts).toEqual([expect.objectContaining({ code: 'amo:U01', kind: 'unknown', holder: 'U01' }), expect.objectContaining({ code: 'amo:U02', kind: 'unknown', holder: 'U02' })]);
  });
  it('events: created_by 0 is the robot, user ids become A01…; custom fields are edits with the field', () => {
    const s = out().schema;
    expect(s.events.map((e) => [e.performer, e.kind, e.field ?? null, e.object])).toEqual([
      ['robot', 'action', null, 'lead:1'], ['A01', 'edit', 'cf_77', 'lead:2'], ['A02', 'action', null, 'lead:3'], ['A01', 'action', null, 'lead:1'],
    ]);
    expect(s.performers.map((p) => [p.code, p.kind, p.active ?? null])).toEqual([['U01', 'person', true], ['U02', 'person', false], ['A01', 'person', null], ['A02', 'person', null], ['robot', 'automation', null]]);
  });
  it('the manifest: the flow is the distinct deals of the sample; what the API does not give is listed as not read', () => {
    const m = out().manifest;
    expect(m.flow).toMatchObject({ unit: 'deals', value: 3, sample: true });
    expect(m.period).toEqual({ from: '2026-11-01', to: '2026-11-07' });
    expect(m.not_read.map((n) => n.what)).toEqual(expect.arrayContaining(['digital pipeline triggers and robots', 'Salesbot steps (what each bot does, whom it writes to)', 'who learns of a webhook failure']));
    expect(m.read.map((r) => [r.ref, r.count])).toEqual(expect.arrayContaining([['webhooks.json', 2], ['bots.json', 2], ['users.json', 2]]));
  });
  it('names, emails, bot names, webhook paths and queries never reach the output', () => {
    const t = JSON.stringify(out());
    for (const x of ['Ann', 'example.test/in', 'sig=demo', 'ann@', 'Welcome flow', '501']) expect(t).not.toContain(x);
  });
  it('the feed repeats an event at a page boundary: kept once, the repeats counted in the manifest', () => {
    const files = filesOf(join(ROOT, 'amocrm', 'fixtures')).map((f) => {
      if (f.path !== 'events_sample.json') return f;
      const d = JSON.parse(f.text) as { events: unknown[] };
      return { ...f, text: JSON.stringify({ ...d, events: [...d.events, d.events[1], d.events[1]] }) };
    });
    const r = ok('amocrm', { id: 'crm', files });
    expect(r.schema.events.map((e) => e.id)).toEqual(['ev:e1', 'ev:e2', 'ev:e3', 'ev:e4']);
    expect(r.manifest.read.find((x) => x.ref === 'events_sample.json')).toMatchObject({ count: 4 });
    expect(r.manifest.not_read.map((n) => n.what)).toContain('repeated events in the feed: 2 (kept once)');
  });
  it('not an amoCRM dump → an error, not an empty schema', () => {
    expect(ADAPTERS['amocrm']!.run({ id: 'x', files: [{ path: 'a.json', text: '{}' }], options: {} })).toHaveProperty('error');
  });
});

describe('inventory (repository example)', () => {
  const out = (): AdapterOutput => ok('inventory', { id: 'srv', files: filesOf(join(ROOT, 'inventory', 'fixtures')), options: { date: '2026-12-01' } });
  it('cron, systemd, compose, Windows tasks → automations with accounts and recipients', () => {
    const s = out().schema;
    const by = (id: string) => s.automations.find((a) => a.id === id)!;
    expect(by('cron:app.crontab:2')).toMatchObject({ kind: 'cron', account: 'os:app', notifies: [{ kind: 'unknown', id: 'tg' }] });
    expect(by('cron:app.crontab:3')).toMatchObject({ notifies: [], action: '0 3 * * * BACKUP_PASS=*** /srv/app/bin/backup.sh'.slice(10) });
    expect(by('cron:app.crontab:4').notifies).toEqual([{ kind: 'unknown', id: 'unknown' }]);
    expect(by('cron:root.crontab:2')).toMatchObject({ account: 'service', notifies: [{ kind: 'unknown', id: 'mailto' }] });
    // server.js is not in the inventory: whether it alerts anyone is unknown, not "nobody"
    expect(by('systemd:app.service')).toMatchObject({ kind: 'service', account: 'os:app', notifies: [{ kind: 'unknown', id: 'unknown' }] });
    expect(by('compose:db.compose.yml:db')).toMatchObject({ account: 'service', notifies: [] });
    expect(by('compose:db.compose.yml:cache').kind).toBe('service');
    expect(by('task:Sync_Orders')).toMatchObject({ account: 'pc:PC1', status: 'active', action: 'C:\\Users\\*\\sync\\run.cmd' });
    expect(by('task:Old_Report').status).toBe('disabled');
    expect(s.accounts.map((a) => [a.code, a.kind])).toEqual([['os:app', 'unknown'], ['pc:PC1', 'personal']]);
  });
  it('not read: a script no job starts, a script missing from the folder, unparsed formats, schedulers in code', () => {
    const nr = out().manifest.not_read.map((n) => n.what);
    expect(nr).toEqual(expect.arrayContaining(['script missing.py', 'script server/bin/unused.sh', 'server/caddy/Caddyfile', 'schedulers inside application code (setInterval, node-cron, APScheduler)']));
  });
  it('secrets and home directories are masked', () => {
    const t = JSON.stringify(out());
    for (const x of ['demo-pass', 'someone', 'ops@example']) expect(t).not.toContain(x);
  });
});

describe('built-in: telegram_json, whatsapp_txt, csv', () => {
  const tg = JSON.stringify({ name: 'ops', type: 'private_group', id: 1, messages: [
    { id: 1, type: 'service', date: '2026-11-01T08:00:00', actor: 'Ann', action: 'create_group' },
    { id: 2, type: 'message', date: '2026-11-01T09:00:00', from: 'Stock bot', from_id: 'user9', text: 'low stock' },
    { id: 3, type: 'message', date: '2026-11-01T09:05:00', from: 'Ann Lee', from_id: 'user1', reply_to_message_id: 2, text: 'ok' },
    { id: 4, type: 'message', date: '2026-11-02T09:00:00', from: 'Cash', from_id: 'user7', text: 'paid' },
  ] });
  it('telegram: bots by name or by options.bots are signals, people messages; replies link by id; texts are dropped', () => {
    const r = ok('telegram_json', { id: 'chat', files: [{ path: 'result.json', text: tg }], options: { bots: ['user7'] } });
    expect(r.schema.events.map((e) => [e.id, e.performer, e.kind, e.reply_to ?? null])).toEqual([['CH1:2', 'B1', 'signal', null], ['CH1:3', 'U1', 'message', 'CH1:2'], ['CH1:4', 'B2', 'signal', null]]);
    expect(r.schema.automations.map((a) => [a.id, a.notifies])).toEqual([['B1', [{ kind: 'chat', id: 'CH1' }]], ['B2', [{ kind: 'chat', id: 'CH1' }]]]);
    expect(r.codes).toMatchObject({ U1: 'user1', B1: 'user9', CH1: '1' });
    expect(JSON.stringify(r.schema)).not.toMatch(/Ann|low stock|Stock bot/);
    expect(r.manifest.not_read.map((n) => n.what)).toContain('service messages: 1');
  });
  it('whatsapp: Android and iOS lines; no reply links (P2 will not count it)', () => {
    const txt = '12.11.2026, 09:15 - Stock bot: low\n[12.11.26, 09:20:05] Ann Lee: ok\ncontinued line\n';
    const r = ok('whatsapp_txt', { id: 'wa', files: [{ path: 'chat.txt', text: txt }] });
    expect(r.schema.reply_links).toBe(false);
    expect(r.schema.events.map((e) => [e.performer, e.kind, e.at])).toEqual([['B1', 'signal', '2026-11-12T09:15:00'], ['U1', 'message', '2026-11-12T09:20:05']]);
  });
  it('csv: by the description of the columns; an unknown column is an error', () => {
    const csv = 'when,who,what,deal,field\n2026-11-03 10:00,Ann,changed,D1,price\n2026-11-03 10:05,robot-bot,alert,D1,\n,Ann,x,D2,\n';
    const r = ok('csv', { id: 'log', files: [{ path: 'log.csv', text: csv }], options: { columns: { at: 'when', performer: 'who', action: 'what', object: 'deal', field: 'field' } } });
    expect(r.schema.events.map((e) => [e.performer, e.kind, e.field ?? null, e.object])).toEqual([['U1', 'edit', 'price', 'D1'], ['B1', 'signal', null, 'D1']]);
    expect(r.manifest.not_read.map((n) => n.what)).toContain('rows without a date or a performer: 1');
    expect(ADAPTERS['csv']!.run({ id: 'log', files: [{ path: 'log.csv', text: csv }], options: { columns: { at: 'when', performer: 'nobody' } } })).toHaveProperty('error');
  });
});
