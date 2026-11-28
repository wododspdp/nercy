/**
 * The case "Where to put an AI agent": a service company, the first line of incoming requests. SYNTHETIC — every number
 * in the table `N` is an assumption of the case author (the order of magnitude for a small support team), NOT a
 * measurement. Time is in the team's working hours.
 *
 * Writes `model.json` and `model-measured.json` — "how things actually are" (from it run-all.sh, using the real producer
 * `ops visits`, makes the journal `events.csv`, and `ops log` turns the journal into the working model `model.json` with
 * measurement intervals).
 *
 * Run: node docs/cases/ai-placement/build-net.mjs
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));

const N = {
  perHour: 20, // requests per hour
  share: { TYP: 0.75, VIP: 0.05, CLAIM: 0.08, DOC: 0.12 }, // routine question / "special client" (answered out of turn) / complaint / document request
  sort: { mean: 0.02, cv: 0.2, people: 1 }, // triage: read the subject and pick a queue — ~1 min
  answer: { mean: 0.25, cv: 0.8, people: 3, patience: 1.5 }, // reply to a routine question — 15 min; the client waits ~1.5 h and leaves
  approve: { mean: 0.07, cv: 0.7, people: 1, patience: 6, back: 0.05 }, // the senior approves every reply — ~4 min; sends 5 % back
  claim: { mean: 0.6, cv: 1.6, people: 2, clarify: 0.25, bypass: 0.06, legal: 0.24, tech: 0.23, refund: 0.22 }, // complaint handling; a quarter goes back for clarification (the request from the first line is incomplete)
  docs: { mean: 0.2, cv: 0.6, people: 1 }, // issuing documents
  wait: { legal: 8, tech: 4, refund: 2, clarify: 6 }, // "with the lawyer / with the technical department / refund" — waiting outside the first line
  revenue: 300, rate: 600, seniorRate: 1100, // ₽ per resolved request; rates in ₽/h
};

const net = {
  source: {
    lambda: N.perHour, cv: 1,
    classes: [
      { id: 'VIP', share: N.share.VIP, priority: 0 },
      { id: 'TYP', share: N.share.TYP, priority: 1 },
      { id: 'CLAIM', share: N.share.CLAIM, priority: 1 },
      { id: 'DOC', share: N.share.DOC, priority: 1 },
    ],
  },
  stations: [
    {
      id: 'SORT', label: 'Сортировка обращений', serviceMean: N.sort.mean, serviceCv: N.sort.cv, servers: N.sort.people, rate: N.rate,
      out: [
        { to: 'ANSWER', prob: N.share.TYP + N.share.VIP, classes: ['TYP', 'VIP'] },
        { to: 'CLAIM', prob: N.share.CLAIM, classes: ['CLAIM'] },
        { to: 'DOCS', prob: N.share.DOC, classes: ['DOC'] },
      ],
    },
    {
      id: 'ANSWER', label: 'Ответ на типовой вопрос (первая линия)', serviceMean: N.answer.mean, serviceCv: N.answer.cv, servers: N.answer.people, rate: N.rate,
      patienceMean: N.answer.patience,
      out: [{ to: 'APPROVE', prob: 0.97 }, { to: 'SINK', prob: 0.03, tag: 'messenger' }],
    },
    {
      id: 'APPROVE', label: 'Согласование ответа старшим', serviceMean: N.approve.mean, serviceCv: N.approve.cv, servers: N.approve.people, rate: N.seniorRate,
      patienceMean: N.approve.patience,
      out: [{ to: 'SINK', prob: 1 - N.approve.back }, { to: 'ANSWER', prob: N.approve.back }],
    },
    {
      id: 'CLAIM', label: 'Разбор нестандартной претензии', serviceMean: N.claim.mean, serviceCv: N.claim.cv, servers: N.claim.people, rate: N.rate,
      out: [
        { to: 'LEGAL', prob: N.claim.legal },
        { to: 'TECH', prob: N.claim.tech },
        { to: 'REFUND', prob: N.claim.refund },
        { to: 'CLARIFY', prob: N.claim.clarify },
        { to: 'SINK', prob: N.claim.bypass, tag: 'no_ticket' },
      ],
    },
    {
      id: 'DOCS', label: 'Выписка документов', serviceMean: N.docs.mean, serviceCv: N.docs.cv, servers: N.docs.people, rate: N.rate,
      out: [{ to: 'SINK', prob: 0.97 }, { to: 'SINK', prob: 0.03, tag: 'verbal' }],
    },
  ],
  transits: [
    { id: 'LEGAL', label: 'У юриста', meanTime: N.wait.legal, cv: 0.8, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'TECH', label: 'У техотдела', meanTime: N.wait.tech, cv: 0.8, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'CLARIFY', label: 'Уточнение у клиента (заявка неполная)', meanTime: N.wait.clarify, cv: 1, out: [{ to: 'CLAIM', prob: 1 }] },
    { id: 'REFUND', label: 'Возврат денег', meanTime: N.wait.refund, cv: 0.5, out: [{ to: 'SINK', prob: 1 }] },
  ],
  costs: {
    revenuePerUnit: N.revenue,
    bypass: {
      messenger: { label: 'ответили клиенту в мессенджере, мимо согласования' },
      verbal: {},
      no_ticket: { label: 'претензию «решили по телефону» без заявки', risks: [{ label: 'повторная претензия с эскалацией', p: [0.1, 0.3], cost: [1000, 5000] }] },
    },
  },
};

// Every step of this support line is information work (tickets, messages, documents): stated, so that ops agent-fit may
// call a step an agent candidate (without agentFit.physical or inputKind it does not — contract/dictionary.md «Agent fit»).
for (const s of net.stations) s.agentFit = { physical: false };

// Number-origin tags. model.json — AS IS: everything is an assumption of the case author with ranges (the case is synthetic).
// model-measured.json — a DEMONSTRATION of the gate: "what happens once four steps and the flow are read off the ticket system" (the same numbers,
// tagged "measured"); complaint handling stays an assumption — it runs over phone and e-mail, there is no journal.
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const marks = (measured) => {
  const out = {};
  const put = (path, v, spread) => { out[path] = measured.some((m) => path.startsWith(m)) ? { tag: 'measured', source: 'тикет-система (в сценарии кейса; число синтетическое)' } : { tag: 'assumed', ...(spread > 0 ? { lo: r4(v * (1 - spread)), hi: r4(v * (1 + spread)) } : {}), source: 'допущение автора кейса' }; };
  put('source.lambda', net.source.lambda, 0.1);
  for (const s of net.stations) {
    put(`${s.id}.serviceMean`, s.serviceMean, 0.2); put(`${s.id}.serviceCv`, s.serviceCv, 0.2); put(`${s.id}.servers`, s.servers, 0);
    // the share is tagged only on an edge the path names unambiguously (two exits to SINK share a single path)
    if (s.out.length > 1) for (const e of s.out) if (s.out.filter((x) => x.to === e.to).length === 1) put(`${s.id}.to.${e.to}`, e.prob, 0.2);
  }
  return out;
};
const file = (name, params) => writeFileSync(join(HERE, name), JSON.stringify({ kind: 'ops-architect/sandbox-net', version: 1, net: { ...net, ...(params ? { params } : {}) } }, null, 2) + '\n');
file('model.json', marks([]));
file('model-measured.json', marks(['source.', 'SORT.', 'ANSWER.', 'APPROVE.', 'DOCS.']));
console.log(`model.json + model-measured.json: шагов ${net.stations.length}; типовых ${N.perHour * N.share.TYP}/ч при мощности первой линии ${N.answer.people / N.answer.mean}/ч и старшего ${(N.approve.people / N.approve.mean).toFixed(1)}/ч`);
