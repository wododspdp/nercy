/**
 * v5 shared core: the data the signal detectors read and the card they write. The detectors read only the shared
 * schema (contract/nercy-schema.schema.json, v2: automation, performer, account, signal recipient, event); the v1
 * formats (automation_map, manual_map) are normalised into it by load.ts. Cards: contract/signal-card.schema.json;
 * the run: contract/signals.schema.json. These types mirror them.
 */
import type { EvidenceDoc } from '../intake.js';

export const SIGNAL_CODES = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10', 'P11', 'P12'] as const;
export type SignalCode = (typeof SIGNAL_CODES)[number];
export type Severity = 'high' | 'medium' | 'low' | 'unknown';
/** scan: automations; trace: field edits and actions in a log; chat: messages and bot / system signals */
export type DataKind = 'scan' | 'trace' | 'chat' | 'intake' | 'cash' | 'exports';

export interface Evidence { source: string; ref: string; fact: string }
export interface Write { system: string; field?: string; channel?: string }
export interface Recipient { kind: 'person' | 'chat' | 'unknown'; id: string; via?: string }
export interface Period { from: string; to: string }
export interface Volume { unit: 'deals' | 'money'; value: number; currency?: string | null; period: Period; source: { system: string; ref: string }; sample?: boolean }
export interface Precedent { date: string; detected_after_days: number; ref: string }
export interface Flow { source: string; unit: 'deals' | 'money'; value: number; currency?: string | null; period?: Period; sample?: boolean }

/** account (internal, after normalisation): a person code (personal account), or the reserved `service` / `unknown` */
export const ACCOUNT_SERVICE = 'service';
export const ACCOUNT_UNKNOWN = 'unknown';

export interface Automation {
  id: string;
  title?: string;
  kind?: 'robot' | 'webhook' | 'cron' | 'bot' | 'watch' | 'integration' | 'script' | 'service' | 'other';
  system?: string;
  trigger: string;
  action: string;
  writes: Write[];
  notifies: Recipient[];
  account: string;
  host?: string;
  schedule?: string;
  noticed_by?: string[];
  status?: 'active' | 'disabled' | 'unknown';
  /** v2: null / absent — unknown */
  volume?: Volume | null;
  /** v2: money passes the point; false — without a rule with a number */
  money_rule?: boolean;
  precedent?: Precedent;
  evidence: Evidence[];
}

export interface AutomationMap {
  kind: 'automation_map';
  version: 1;
  business?: string;
  collected_at?: string;
  period?: Period;
  sources?: Array<{ id: string; type: string; note?: string }>;
  automations: Automation[];
}

export interface ManualEntry {
  person: string;
  action: string;
  field?: string;
  system?: string;
  at: string;
  after_robot?: boolean | null;
  robot?: string;
  source?: string;
  ref?: string;
}

export interface ManualMap {
  kind: 'manual_map';
  version: 1;
  business?: string;
  period?: Period;
  entries: ManualEntry[];
}

/* ── the shared schema v2 (contract/nercy-schema.schema.json) ─────────── */

export interface Performer { code: string; kind: 'person' | 'automation' | 'unknown'; role?: string; active?: boolean; evidence: Evidence[] }
export interface Account { code: string; kind: 'personal' | 'service' | 'unknown'; holder?: string; evidence: Evidence[] }
export interface RecipientRec { kind: 'person' | 'chat' | 'unknown'; code: string; evidence: Evidence[] }
export interface SchemaEvent {
  id: string;
  performer: string;
  action: string;
  kind: 'signal' | 'message' | 'edit' | 'action';
  object?: string;
  field?: string;
  at: string;
  after_automation: boolean | null;
  reply_to?: string;
  channel?: string;
  evidence: Evidence;
}
export interface SchemaAutomation extends Omit<Automation, 'volume' | 'noticed_by' | 'kind'> { kind: NonNullable<Automation['kind']>; volume: Volume | null }
export interface SchemaDoc {
  kind: 'nercy_schema';
  version: 2;
  source: string;
  reply_links?: boolean;
  automations: SchemaAutomation[];
  performers: Performer[];
  accounts: Account[];
  recipients: RecipientRec[];
  events: SchemaEvent[];
}

export interface Manifest {
  kind: 'adapter_manifest';
  version: 1;
  adapter: { name: string; version: string };
  deterministic: boolean;
  period: Period;
  files: string[];
  read: Array<{ what: string; ref: string; count: number }>;
  not_read: Array<{ what: string; why: string }>;
  volume: { records: number; sample?: boolean; note?: string };
  masking: { persons: string; secrets: string; map?: string | null };
  flow: (Omit<Flow, 'source'> & { period: Period; source: { system: string; ref: string } }) | null;
}

/* ── cards ─────────────────────────────────────────────────────────────── */

export interface CardVolume { unit: 'deals' | 'money'; value: number; currency: string | null; period: Period; share_of_flow: number | null; source: { system: string; ref: string }; sample?: boolean; partial?: boolean }
export interface Placement { option: 'script' | 'agent' | 'person_backup' | 'keep' | null; basis: string; needs?: string[] }
export interface Question { who: string; question: string }

export interface SignalCard {
  id: string;
  key: string;
  signal: SignalCode;
  subject: string;
  title: string;
  severity: Severity;
  severity_basis: string;
  where: string[];
  evidence: Evidence[];
  volume: CardVolume | null;
  precedent: Precedent | null;
  breaks: string;
  ask: Question;
  /** only when the volume is unknown */
  ask_volume?: Question;
  verify_fix: string;
  placement: Placement | null;
  status: CardStatus;
  dates: { opened: string | null; asked: string | null; decided: string | null; fixed: string | null };
  level: 'trace' | 'case' | 'said';
  metrics?: Record<string, number>;
  note?: string;
  /** every status change, oldest first (ops answers); a card is never deleted */
  history?: StatusChange[];
  /** accepted_risk: who decided, why, when to look again */
  decision?: { kind: 'fix' | 'accepted_risk'; decided_by: string; why: string; review_by: string };
}

export const CARD_STATUSES = ['open', 'asked', 'confirmed', 'false', 'fixed', 'accepted_risk'] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];
export interface StatusChange { at: string; from: CardStatus; to: CardStatus; reason: string; by?: string; ref?: string }

/** a question a card raises: `key` groups the cards one answer closes (protocol step 4) */
export interface QDraft { key: string; who: string; question: string }

/** A detector's card before numbering: everything but `id`, `key` and `dates`; `qs` — the questions it raises (not written). */
export type CardDraft = Omit<SignalCard, 'id' | 'key' | 'dates'> & { qs: QDraft[] };

/** Everything the detectors may read. Absent input = undefined. */
export interface SignalInput {
  scan?: AutomationMap;
  trace?: ManualMap;
  intake?: Array<{ file: string; doc: EvidenceDoc }>;
  /** v2 events (chat messages, bot / system signals, field edits) */
  events?: { list: SchemaEvent[]; performers: Performer[]; noReplySources: string[] };
  /** whole flow of the business per source (manifests) */
  flows?: Flow[];
}

export type DetectorResult =
  | { status: 'ran'; cards: CardDraft[]; note?: string }
  | { status: 'no_data'; missing: DataKind[] }
  | { status: 'skeleton' };

export interface CoverageRow { signal: SignalCode; status: 'ran' | 'no_data' | 'skeleton'; needs: DataKind[]; missing?: DataKind[]; cards: number; note?: string }

export interface BlindZone { kind: 'source' | 'not_read' | 'signal' | 'data'; source?: string; what: string; why: string }
export interface DocQuestion { id: string; key: string; who: string; question: string; closes: string[] }

export interface SignalsDoc {
  kind: 'signals';
  version: 2;
  lang: 'ru' | 'en';
  date: string | null;
  inputs: {
    scan?: { files: string[]; automations: number };
    trace?: { file: string; entries: number };
    intake?: Array<{ file: string; people: number; items: number }>;
    events?: { files: string[]; events: number; signals: number };
    sources?: Array<{ id: string; status: 'connected' | 'missing' | 'invalid' | 'unchecked'; adapter?: string }>;
    flow?: Array<{ source: string; unit: 'deals' | 'money'; value: number; currency?: string | null; sample?: boolean }>;
  };
  blind: BlindZone[];
  params: Record<string, Record<string, unknown>>;
  coverage: CoverageRow[];
  cards: SignalCard[];
  questions: DocQuestion[];
}
