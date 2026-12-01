/**
 * A made-up two-role service desk: desk staff serve the first and the third step and earn a piece-rate part
 * (up to ≈ +40 % of the salary) at the first step; the supervisor approves and signs, must be present while on duty
 * (`requires.presence = 1`), is taken off the first step and gets +15 % for the role. All numbers are made up.
 */
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

export const RENTAL_LIKE: SandboxNet = {
  source: { lambda: 0.3, cv: 1, route: 'ISSUE' },
  departments: [
    { id: 'branch', title: 'Филиал', income: { base: 1000, piece: [{ step: 'ISSUE', pctOfValue: 20, value: 55, share: 0.5 }] } },
    { id: 'senior', title: 'Старший', drawnFrom: 'branch', requires: { presence: 1, offSteps: ['ISSUE'] }, income: { base: 1000, roleBonusPct: 15 } },
  ],
  stations: [
    { id: 'ISSUE', label: 'Выдача', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'branch', out: [{ to: 'DEPOSIT', prob: 1 }] },
    { id: 'DEPOSIT', label: 'Согласование', serviceMean: 0.25, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'senior', out: [{ to: 'RETURN', prob: 1 }] },
    { id: 'RETURN', label: 'Приёмка', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'branch', out: [{ to: 'ACT', prob: 1 }] },
    { id: 'ACT', label: 'Акт', serviceMean: 0.25, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'senior', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [
    { id: 'm1', label: 'Менеджер А', skills: { ISSUE: 1, RETURN: 1 }, department: 'branch' },
    { id: 'm2', label: 'Менеджер Б', skills: { ISSUE: 1, RETURN: 1 }, department: 'branch' },
    { id: 'm3', label: 'Менеджер В', skills: { ISSUE: 1, RETURN: 1 }, department: 'branch' },
    { id: 's1', label: 'Старший Г', skills: { DEPOSIT: 1, ACT: 1 }, department: 'senior', staffing: { steps: [{ until: 7, servers: 1 }, { until: 24, servers: 0 }], period: 24 } },
  ],
  costs: { unitsPerWeek: 168, currency: '₾', waitPerHour: { '*': 2 } },
};

/** the same model without income (mode 2 — a hypothesis from symptoms) */
export const RENTAL_LIKE_NO_INCOME: SandboxNet = {
  ...RENTAL_LIKE,
  departments: [{ id: 'branch', title: 'Филиал' }, { id: 'senior', title: 'Старший' }],
};
