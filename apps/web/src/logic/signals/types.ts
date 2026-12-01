/**
 * v5 shared core: the data the signal detectors read (automation_map, manual_map, intake evidence) and the card they
 * write (signal_card). Shapes are in contract/automation-map.schema.json, manual-map.schema.json,
 * signal-card.schema.json and signals.schema.json; these types mirror them.
 */
import type { EvidenceDoc } from '../intake.js';

export const SIGNAL_CODES = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10', 'P11', 'P12'] as const;
export type SignalCode = (typeof SIGNAL_CODES)[number];
export type Severity = 'high' | 'medium' | 'low';
export type DataKind = 'scan' | 'trace' | 'intake' | 'cash' | 'exports';

export interface Evidence { source: string; ref: string; fact: string }
export interface Write { system: string; field?: string; channel?: string }
export interface Recipient { kind: 'person' | 'chat' | 'unknown'; id: string; via?: string }

/** account: a person code, or the reserved words `service` / `unknown` */
export const ACCOUNT_SERVICE = 'service';
export const ACCOUNT_UNKNOWN = 'unknown';

export interface Automation {
  id: string;
  title?: string;
  kind?: 'robot' | 'webhook' | 'cron' | 'bot' | 'watch' | 'integration' | 'script' | 'other';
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
  evidence: Evidence[];
}

export interface AutomationMap {
  kind: 'automation_map';
  version: 1;
  business?: string;
  collected_at?: string;
  period?: { from: string; to: string };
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
  period?: { from: string; to: string };
  entries: ManualEntry[];
}

export interface SignalCard {
  id: string;
  key: string;
  signal: SignalCode;
  subject: string;
  title: string;
  severity: Severity;
  where: string[];
  evidence: Evidence[];
  breaks: string;
  ask: { who: string; question: string };
  verify_fix: string;
  status: CardStatus;
  level: 'trace' | 'case' | 'said';
  metrics?: Record<string, number>;
  note?: string;
  /** every status change, oldest first (ops answers); a card is never deleted */
  history?: StatusChange[];
  /** accepted_risk only: who decided, why, when to look again */
  decision?: { decided_by: string; why: string; review_by: string };
}

export const CARD_STATUSES = ['open', 'asked', 'confirmed', 'false', 'fixed', 'accepted_risk'] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];
export interface StatusChange { at: string; from: CardStatus; to: CardStatus; reason: string; by?: string; ref?: string }

/** A detector's card before numbering: everything but `id` and `key`. */
export type CardDraft = Omit<SignalCard, 'id' | 'key'>;

/** Everything the detectors may read. Absent input = undefined. */
export interface SignalInput {
  scan?: AutomationMap;
  trace?: ManualMap;
  intake?: Array<{ file: string; doc: EvidenceDoc }>;
}

export type DetectorResult =
  | { status: 'ran'; cards: CardDraft[] }
  | { status: 'no_data'; missing: DataKind[] }
  | { status: 'skeleton' };

export interface CoverageRow { signal: SignalCode; status: 'ran' | 'no_data' | 'skeleton'; needs: DataKind[]; missing?: DataKind[]; cards: number }

export interface SignalsDoc {
  kind: 'signals';
  version: 1;
  lang: 'ru' | 'en';
  inputs: {
    scan?: { files: string[]; automations: number };
    trace?: { file: string; entries: number };
    intake?: Array<{ file: string; people: number; items: number }>;
  };
  params: Record<string, Record<string, unknown>>;
  coverage: CoverageRow[];
  cards: SignalCard[];
}
