/**
 * Inventory adapter (an example of a repository adapter): a folder of configuration copies → the automations they
 * start. Read-only; nothing is executed.
 *   *.crontab            — one automation per job; the account is the file name (root and system users → service);
 *                          MAILTO and alert sending in the started script (if the script is in the folder) → recipients
 *   *.service            — systemd units: User=, OnFailure=
 *   compose*.yml, *.compose.yml, docker-compose*.yml — one automation per service (no alerting: compose has none)
 *   windows_tasks.tsv    — `name<TAB>state<TAB>last=<TAB>rc=<TAB>next=<TAB>exec=`: tasks on a personal computer
 *   *.sh, *.py, *.js …   — read only to look for alert sending of a job that starts them
 * Everything else is listed as not read. KEY=value pairs, URL queries and token-like runs are masked; a home
 * directory in a path becomes `*`.
 */
import type { Automation, Evidence, Manifest, Recipient, SchemaDoc } from '../../apps/web/src/logic/signals/types.js';
import { baseName, maskSecrets, type Adapter, type AdapterInput, type InputFile } from '../../apps/web/src/logic/adapters/common.js';

const SYSTEM_USERS = new Set(['root', 'daemon', 'www-data', 'nobody', 'postgres', 'docker']);
const SCRIPT = /\.(sh|bash|py|js|mjs|cjs|ts|ps1|cmd|bat)$/i;
const safe = (s: string): string => s.replace(/[^A-Za-z0-9_.:-]/g, '_');
const maskHome = (s: string): string => s.replace(/([A-Za-z]:\\Users\\)[^\\"\s]+/g, '$1*').replace(/(\/[a-z]\/Users\/)[^/"\s]+/gi, '$1*').replace(/(\/home\/)[^/"\s]+/g, '$1*');
const clean = (s: string): string => maskHome(maskSecrets(s)).replace(/\s+/g, ' ').trim();

/** alert sending found in a script: a Telegram chat with a literal id (negative = a group), Telegram via a variable, mail */
function alertsIn(f: InputFile): { recipients: Recipient[]; ref: string | null } {
  const lines = f.text.split(/\r?\n/);
  const rec: Recipient[] = []; let ref: string | null = null;
  lines.forEach((l, i) => {
    if (/^\s*(#|\/\/)/.test(l)) return;
    const tg = /api\.telegram\.org|sendMessage|sendDocument|TELEGRAM|TG_[A-Z_]*|tg_send|chat_id/i.test(l);
    const mail = /\bsendmail\b|\bmail\s+-s\b|\bsmtp/i.test(l);
    if (!tg && !mail) return;
    ref ??= `${baseName(f.path)}:${i + 1}`;
    const literal = /chat_id["'\s:=]+(-?\d+)/i.exec(l);
    if (tg && literal !== null) rec.push(literal[1]!.startsWith('-') ? { kind: 'chat', id: 'tg-group' } : { kind: 'person', id: 'tg-user' });
    else if (tg) rec.push({ kind: 'unknown', id: 'tg' });
    if (mail) rec.push({ kind: 'unknown', id: 'mail' });
  });
  const seen = new Set<string>();
  return { recipients: rec.filter((r) => (seen.has(`${r.kind}:${r.id}`) ? false : (seen.add(`${r.kind}:${r.id}`), true))), ref };
}

export const inventory: Adapter = {
  name: 'inventory', version: '1',
  run(input: AdapterInput) {
    const src = input.id;
    const files = [...input.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const scripts = new Map<string, InputFile>();
    for (const f of files) if (SCRIPT.test(f.path)) scripts.set(baseName(f.path), f);
    const automations: SchemaDoc['automations'] = []; const accounts: SchemaDoc['accounts'] = [];
    const read: Manifest['read'] = []; const notRead: Manifest['not_read'] = [];
    const used = new Set<string>();
    const ev = (ref: string, fact: string): Evidence[] => [{ source: src, ref, fact }];
    const account = (user: string, ref: string, personal = false): string => {
      if (!personal && SYSTEM_USERS.has(user)) return 'service';
      const code = personal ? `pc:${safe(user)}` : `os:${safe(user)}`;
      if (!accounts.some((a) => a.code === code)) accounts.push(personal ? { code, kind: 'personal', holder: safe(user), evidence: ev(ref, 'tasks of a personal computer') } : { code, kind: 'unknown', holder: safe(user), evidence: ev(ref, `runs as the OS user ${safe(user)}: a person or a service account is not said`) });
      return code;
    };
    const push = (a: Omit<Automation, 'volume'> & { kind: NonNullable<Automation['kind']> }): void => { automations.push({ ...a, volume: null }); };
    /** recipients of a job: MAILTO, alert sending in its script (when the script is in the folder) */
    const recipientsOf = (cmd: string, mailto: string | null, ref: string): { notifies: Recipient[]; evidence: Evidence[] } => {
      const notifies: Recipient[] = []; const evidence: Evidence[] = [];
      if (mailto !== null && mailto !== '') { notifies.push({ kind: 'unknown', id: 'mailto' }); evidence.push(...ev(ref, 'MAILTO is set: cron mails the output')); }
      const names = (cmd.match(/[\w.-]+\.(?:sh|bash|py|js|mjs|cjs|ts|ps1|cmd|bat)\b/gi) ?? []).map((n) => n.toLowerCase());
      const found = names.map((n) => [...scripts.keys()].find((k) => k.toLowerCase() === n)).filter((k): k is string => k !== undefined);
      if (found.length > 0) {
        for (const k of found) {
          used.add(k);
          const a = alertsIn(scripts.get(k)!);
          notifies.push(...a.recipients);
          evidence.push(...ev(a.ref ?? k, a.ref !== null ? 'the script sends an alert' : 'the script sends no alert (no Telegram, no mail)'));
        }
      } else if (names.length > 0) {
        notifies.push({ kind: 'unknown', id: 'unknown' });
        notRead.push({ what: `script ${names[0]}`, why: 'not in the inventory: whether it alerts anyone is unknown' });
      }
      return { notifies, evidence };
    };

    for (const f of files) {
      const name = baseName(f.path); const lower = name.toLowerCase();
      if (lower.endsWith('.crontab') || lower === 'crontab') {
        const user = lower === 'crontab' ? 'unknown' : name.replace(/\.crontab$/i, '');
        let mailto: string | null = null; let jobs = 0;
        f.text.split(/\r?\n/).forEach((line, i) => {
          const l = line.trim();
          if (l === '' || l.startsWith('#')) return;
          const env = /^([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/.exec(l);
          if (env !== null) { if (env[1] === 'MAILTO') mailto = env[2]!.replace(/["']/g, '').trim(); return; }
          const m = /^(@\w+|(?:\S+\s+){4}\S+)\s+(.+)$/.exec(l);
          if (m === null) return;
          jobs++;
          const ref = `${f.path}:${i + 1}`;
          const cmd = m[2]!.replace(/\s+#.*$/, '');
          const r = recipientsOf(cmd, mailto, ref);
          const script = (cmd.match(/[\w.-]+\.(?:sh|bash|py|js|mjs|cjs|ts|ps1|cmd|bat)\b/i) ?? [clean(cmd).split(' ')[0] ?? 'job'])[0]!;
          push({
            id: `cron:${safe(name)}:${i + 1}`, kind: 'cron', system: 'cron', title: `cron ${script}`, trigger: `schedule ${m[1]}`, schedule: m[1]!,
            action: clean(cmd).slice(0, 200), writes: [], notifies: r.notifies, account: account(user, ref),
            evidence: [...ev(ref, `cron job of ${user}`), ...r.evidence],
          });
        });
        read.push({ what: `cron jobs (${user})`, ref: f.path, count: jobs });
      } else if (lower.endsWith('.service')) {
        const get = (k: string): string | null => { const m = new RegExp(`^\\s*${k}\\s*=\\s*(.+)$`, 'm').exec(f.text); return m !== null ? m[1]!.trim() : null; };
        const user = get('User') ?? 'root';
        const onFailure = get('OnFailure');
        const exec = get('ExecStart') ?? '';
        const r = recipientsOf(exec, null, f.path);
        push({
          id: `systemd:${safe(name)}`, kind: 'service', system: 'systemd', title: `systemd ${name}`, trigger: `service, Restart=${get('Restart') ?? 'no'}`,
          action: clean(exec).slice(0, 200), writes: [], notifies: [...(onFailure !== null ? [{ kind: 'unknown' as const, id: 'onfailure' }] : []), ...r.notifies],
          account: account(user, f.path), evidence: [...ev(f.path, onFailure !== null ? 'OnFailure= is set' : 'no OnFailure=: a failure restarts it or stops it silently'), ...r.evidence],
        });
        read.push({ what: 'systemd unit', ref: f.path, count: 1 });
      } else if (/(^|[.-])compose[^/]*\.ya?ml$/i.test(lower) || /^docker-compose.*\.ya?ml$/i.test(lower)) {
        const lines = f.text.split(/\r?\n/);
        let inServices = false; let count = 0;
        lines.forEach((line, i) => {
          if (/^services:\s*$/.test(line)) { inServices = true; return; }
          if (/^\S/.test(line)) { inServices = false; return; }
          const m = /^ {2}([A-Za-z0-9_.-]+):\s*$/.exec(line);
          if (!inServices || m === null) return;
          count++;
          const block = lines.slice(i + 1).join('\n').split(/\n {2}\S/)[0] ?? '';
          const restart = /^\s+restart:\s*(\S+)/m.exec(block)?.[1] ?? 'no';
          const health = /^\s+healthcheck:/m.test(block);
          push({
            id: `compose:${safe(name)}:${safe(m[1]!)}`, kind: 'service', system: 'docker compose', title: `compose ${m[1]}`, trigger: `container, restart ${restart}`,
            action: `service ${m[1]}${health ? ' (healthcheck)' : ''}`, writes: [], notifies: [], account: 'service',
            evidence: ev(`${f.path}:${i + 1}`, `restart ${restart}; ${health ? 'a healthcheck restarts it, nobody is told' : 'no healthcheck'}; compose has no alerting`),
          });
        });
        read.push({ what: 'compose services', ref: f.path, count });
      } else if (lower === 'windows_tasks.tsv') {
        let count = 0;
        f.text.split(/\r?\n/).forEach((line, i) => {
          if (line.trim() === '' || line.startsWith('#')) return;
          const cells = line.split('\t');
          const kv = Object.fromEntries(cells.slice(2).map((c) => { const k = c.indexOf('='); return k < 0 ? [c, ''] : [c.slice(0, k), c.slice(k + 1)]; }));
          const task = cells[0]?.trim() ?? ''; const state = cells[1]?.trim() ?? '';
          if (task === '') return;
          count++;
          const ref = `${f.path}:${i + 1}`;
          const exec = String(kv['exec'] ?? '');
          const r = recipientsOf(exec, null, ref);
          push({
            id: `task:${safe(task)}`, kind: 'script', system: 'windows task scheduler', title: `task ${task}`, trigger: `scheduled, next ${String(kv['next'] ?? '?')}`,
            action: clean(exec).slice(0, 200), writes: [], notifies: r.notifies, account: account('PC1', ref, true),
            status: /disabled/i.test(state) ? 'disabled' : 'active',
            evidence: [...ev(ref, `state ${state}, last run ${String(kv['last'] ?? '?')}, rc ${String(kv['rc'] ?? '?')}`), ...r.evidence],
          });
        });
        read.push({ what: 'Windows scheduled tasks', ref: f.path, count });
      }
    }
    for (const f of files) {
      const name = baseName(f.path); const lower = name.toLowerCase();
      const parsed = lower.endsWith('.crontab') || lower === 'crontab' || lower.endsWith('.service') || /compose[^/]*\.ya?ml$/i.test(lower) || lower === 'windows_tasks.tsv';
      if (parsed) continue;
      if (SCRIPT.test(name)) { if (!used.has(name)) notRead.push({ what: `script ${f.path}`, why: 'no job of the inventory starts it: a scheduler inside code or by hand is not seen' }); continue; }
      notRead.push({ what: f.path, why: 'a format the inventory does not parse' });
    }
    if (automations.length === 0) return { error: 'no crontab, systemd unit, compose file or windows_tasks.tsv in the input' };
    notRead.push(
      { what: 'schedulers inside application code (setInterval, node-cron, APScheduler)', why: 'only configuration files are parsed' },
      { what: 'what runs on the servers now', why: 'the inventory is a copy of files, not a snapshot of the hosts' },
    );
    const schema: SchemaDoc = { kind: 'nercy_schema', version: 2, source: src, automations, performers: [], accounts, recipients: [], events: [] };
    const manifest: Manifest = {
      kind: 'adapter_manifest', version: 1, adapter: { name: 'inventory', version: '1' }, deterministic: true,
      period: typeof input.options['date'] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.options['date']) ? { from: input.options['date'], to: input.options['date'] } : { from: '1970-01-01', to: '1970-01-01' },
      files: ['schema.json'], read: read.length > 0 ? read : [{ what: 'files', ref: '.', count: files.length }], not_read: notRead,
      volume: { records: automations.length, note: 'configuration copies; volume through a job is not in a config' },
      masking: { persons: 'OS users → os:<user> (a code of the file, not a person); a home directory in a path → *', secrets: 'KEY=value, URL queries and token-like runs → ***' },
      flow: null,
    };
    return { schema, manifest };
  },
};
