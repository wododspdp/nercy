/**
 * Synthetic Telegram Desktop exports for the signal tests. The intake evidence the detectors read is made by the real
 * producer (`ops intake chat`), never written by hand: a hand-written evidence file could drift from what intake emits.
 */
import { opsIntakeChat } from '../../../cli/ops-intake.js';
import type { EvidenceDoc } from '../../intake.js';

export interface Msg { id: number; from: string; text?: string; date?: string; reply?: number; mention?: string; bot?: boolean }

export function exportOf(msgs: readonly Msg[]): string {
  const users = new Map<string, string>();
  const idOf = (name: string): string => { if (!users.has(name)) users.set(name, `user${100 + users.size}`); return users.get(name)!; };
  return JSON.stringify({
    name: 'Synthetic work chat', type: 'private_supergroup', id: 1,
    messages: msgs.map((m) => ({
      id: m.id, type: 'message', date: m.date ?? `2026-11-${String(2 + (m.id % 20)).padStart(2, '0')}T10:00:00`,
      from: m.from, from_id: idOf(m.from),
      text: m.mention !== undefined ? [`${m.text ?? 'see'} `, { type: 'mention', text: m.mention }] : (m.text ?? 'ok'),
      ...(m.mention !== undefined ? { text_entities: [{ type: 'plain', text: `${m.text ?? 'see'} ` }, { type: 'mention', text: m.mention }] } : {}),
      ...(m.reply !== undefined ? { reply_to_message_id: m.reply } : {}),
    })),
  });
}

export function rolesOf(people: Record<string, { role: string; chat: string[] }>): string {
  const roles = new Map<string, Array<{ code: string; chat: string[] }>>();
  for (const [code, p] of Object.entries(people)) roles.set(p.role, [...(roles.get(p.role) ?? []), { code, chat: p.chat }]);
  return JSON.stringify({ roles: [...roles.entries()].map(([role, ps]) => ({ role, title: role, people: ps })) });
}

export function intakeOf(msgs: readonly Msg[], roles?: string, file = 'chat.json'): EvidenceDoc {
  const r = opsIntakeChat(exportOf(msgs), file, { quotes: false, days: '1-7', ...(roles !== undefined ? { roles: { text: roles, file: 'roles.json' } } : {}) });
  if (r.evidenceDoc === undefined) throw new Error(`intake refused: ${JSON.stringify(r.errors)}`);
  return r.evidenceDoc;
}
