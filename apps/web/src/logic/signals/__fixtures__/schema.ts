/** Synthetic nercy_schema v2 + adapter_manifest for tests: a CRM with two automations and a bot chat. No real data. */
import type { Manifest, SchemaDoc } from '../types.js';

const E = (ref: string, fact = 'fact') => [{ source: 'crm', ref, fact }];
const per = { from: '2026-11-01', to: '2026-11-30' };

export function schemaDoc(o: Partial<SchemaDoc> = {}): SchemaDoc {
  return {
    kind: 'nercy_schema', version: 2, source: 'crm',
    automations: [
      { id: 'wh-1', kind: 'webhook', trigger: 'lead status changed', action: 'POST to hook.example', writes: [], notifies: [{ kind: 'unknown', id: 'unknown' }], account: 'amo:U01', volume: { unit: 'deals', value: 30, period: per, source: { system: 'crm', ref: 'events' } }, evidence: E('webhooks#1') },
      { id: 'bot-1', kind: 'bot', trigger: 'new lead', action: 'sends a reminder', writes: [], notifies: [{ kind: 'person', id: 'U02' }], account: 'svc', volume: null, evidence: E('bots#1') },
    ],
    performers: [
      { code: 'U01', kind: 'person', evidence: E('users#1') },
      { code: 'U02', kind: 'person', evidence: E('users#2') },
    ],
    accounts: [
      { code: 'amo:U01', kind: 'personal', holder: 'U01', evidence: E('webhooks#1') },
      { code: 'svc', kind: 'service', evidence: E('bots#1') },
    ],
    recipients: [{ kind: 'person', code: 'U02', evidence: E('bots#1') }],
    events: [],
    ...o,
  };
}

export function manifest(o: Partial<Manifest> = {}): Manifest {
  return {
    kind: 'adapter_manifest', version: 1, adapter: { name: 'test', version: '1' }, deterministic: true, period: per,
    files: ['schema.json'], read: [{ what: 'webhooks', ref: 'webhooks.json', count: 1 }],
    not_read: [{ what: 'digital pipeline triggers', why: 'not in the API' }],
    volume: { records: 2 }, masking: { persons: 'user ids → U01…', secrets: 'hook paths dropped' },
    flow: { unit: 'deals', value: 100, period: per, source: { system: 'crm', ref: 'events' } },
    ...o,
  };
}
