/**
 * Universality case "B2B sales: SDR → AE → proposal → negotiation → contract" — two inputs for one business:
 *   • `net.json`    — model package 1.0 (engine network: shifts, SDR/AE pools, approval, weekly meeting, client wait);
 *   • `funnel.json` — input of the `ops funnel` module (contract/funnel.schema.json) with THE SAME numbers.
 * Comparing the two paths is part of the universality check (GAPS.md).
 *
 * The numbers are in table `N`. There are NO measurements: everything is an assumption of the case author (order
 * of magnitude for a small B2B sales team, a deal takes weeks), marked "условно" (assumed). Network time is in
 * hours; the working week is Mon–Fri 9–18.
 *
 * Run: node docs/cases/b2b-sales/build-net.mjs
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSUMED = 'допущение автора кейса (порядок величины для небольшого B2B-отдела), НЕ замер — подменить данными CRM';

const N = {
  leadsPerWorkHour: 1.0, // Mon–Fri 9–18 → 45 leads per week
  shareEnt: 0.3, // enterprise clients
  patience: 40, // total hours in our queues after which a lead "goes cold" and leaves
  qual: 0.5, qualPass: { SMB: 0.5, ENT: 0.35 },
  demoWait: 48, // the client picks the demo time
  demo: 1.5, demoPass: 0.6,
  prop: 3, approvalShare: 0.5, approval: 0.5,
  clientThink: 120, clientThinkCv: 0.8,
  neg: 2, meetingShare: 0.3, meetingDur: 1,
  negWin: { SMB: 0.55, ENT: 0.4 }, negAgain: 0.2,
  contract: 1, legal: 2, clientSign: 72,
};

const weekdays = (on, off, servers) => {
  const steps = [];
  for (let d = 0; d < 7; d++) {
    const b = d * 24;
    steps.push({ until: b + on, servers: 0 }, { until: b + off, servers: d < 5 ? servers : 0 }, { until: b + 24, servers: 0 });
  }
  return { period: 168, steps };
};
// the lawyer works half-time: Tuesday and Thursday 10–18
const lawyerDays = { period: 168, steps: [] };
for (let d = 0; d < 7; d++) {
  const b = d * 24; const on = d === 1 || d === 3 ? 1 : 0;
  lawyerDays.steps.push({ until: b + 10, servers: 0 }, { until: b + 18, servers: on }, { until: b + 24, servers: 0 });
}
const arrivals = [];
for (let d = 0; d < 7; d++) {
  const b = d * 24;
  arrivals.push({ until: b + 9, rate: 0 }, { until: b + 18, rate: d < 5 ? N.leadsPerWorkHour : 0 }, { until: b + 24, rate: 0 });
}
const lambdaMean = (N.leadsPerWorkHour * 9 * 5) / 168;
const mix = (o) => o.SMB * (1 - N.shareEnt) + o.ENT * N.shareEnt;
const r4 = (x) => Number(x.toFixed(4));

const pool = (id, label, serviceMean, out, extra = {}) => ({ id, label, serviceMean, serviceCv: 1, servers: 1, staffedBy: 'pool', out, ...extra });
const Q = 'лиды и сделки ждут рабочего дня — так работает отдел продаж (допущение)';

const qualPass = mix(N.qualPass);
const negWin = mix(N.negWin);
const model = {
  timeUnit: 'hour',
  source: {
    lambda: r4(lambdaMean), cv: 1, route: 'QUAL', patienceMean: N.patience,
    profile: { kind: 'piecewise', after: 'repeat', steps: arrivals },
    classes: [{ id: 'SMB', share: 1 - N.shareEnt, priority: 2 }, { id: 'ENT', share: N.shareEnt, priority: 1 }],
  },
  departments: [
    { id: 'sdr', title: 'Квалификация (SDR)' },
    { id: 'ae', title: 'Продажи (AE)' },
    { id: 'mgmt', title: 'Руководитель и юрист' },
  ],
  stations: [
    pool('QUAL', 'Квалификация лида (звонок SDR)', N.qual, [
      { to: 'DEMO_WAIT', prob: r4(qualPass), probByClass: { SMB: N.qualPass.SMB, ENT: N.qualPass.ENT } },
      { to: 'SINK', prob: r4(1 - qualPass), probByClass: { SMB: 1 - N.qualPass.SMB, ENT: 1 - N.qualPass.ENT }, tag: 'не квалифицирован' },
    ], { department: 'sdr', queueUntilShift: Q }),
    pool('DEMO', 'Демо продукта (AE)', N.demo, [
      { to: 'PROP', prob: N.demoPass }, { to: 'SINK', prob: r4(1 - N.demoPass), tag: 'не интересно после демо' },
    ], { department: 'ae', queueUntilShift: Q }),
    pool('PROP', 'Подготовка КП (AE)', N.prop, [{ to: 'THINK', prob: 1 }],
      { department: 'ae', queueUntilShift: Q, approval: { share: N.approvalShare, by: 'head', mean: N.approval } }),
    pool('NEG', 'Переговоры (AE)', N.neg, [
      { to: 'CONTRACT', prob: r4(negWin * (1 - N.negAgain)), probByClass: { SMB: r4(N.negWin.SMB * (1 - N.negAgain)), ENT: r4(N.negWin.ENT * (1 - N.negAgain)) } },
      { to: 'THINK', prob: N.negAgain, probByClass: { SMB: N.negAgain, ENT: N.negAgain }, tag: 'ещё один круг' },
      { to: 'SINK', prob: r4((1 - negWin) * (1 - N.negAgain)), probByClass: { SMB: r4((1 - N.negWin.SMB) * (1 - N.negAgain)), ENT: r4((1 - N.negWin.ENT) * (1 - N.negAgain)) }, tag: 'проиграли' },
    ], { department: 'ae', queueUntilShift: Q, meeting: { share: N.meetingShare, period: 168, at: 10, mean: N.meetingDur } }),
    pool('CONTRACT', 'Договор (AE)', N.contract, [
      { to: 'LEGAL', prob: N.shareEnt, probByClass: { SMB: 0, ENT: 1 } },
      { to: 'SIGN', prob: r4(1 - N.shareEnt), probByClass: { SMB: 1, ENT: 0 } },
    ], { department: 'ae', queueUntilShift: Q }),
    pool('LEGAL', 'Юрист: согласование договора (крупные)', N.legal, [{ to: 'SIGN', prob: 1 }], { department: 'mgmt', queueUntilShift: 'юрист на полставки (вт, чт) — договоры ждут его дня (допущение)' }),
  ],
  transits: [
    { id: 'DEMO_WAIT', label: 'Клиент выбирает время демо', meanTime: N.demoWait, cv: 0.5, out: [{ to: 'DEMO', prob: 1 }], external: { party: 'клиент' } },
    { id: 'THINK', label: 'Клиент думает над КП', meanTime: N.clientThink, cv: N.clientThinkCv, out: [{ to: 'NEG', prob: 1 }], external: { party: 'клиент' } },
    { id: 'SIGN', label: 'Клиент подписывает', meanTime: N.clientSign, cv: 0.6, out: [{ to: 'SINK', prob: 1, tag: 'выиграно' }], external: { party: 'клиент' } },
  ],
  resources: [
    ...[1, 2].map((i) => ({ id: `sdr${i}`, label: `SDR ${i}`, department: 'sdr', skills: { QUAL: 1 }, staffing: weekdays(9, 18, 1) })),
    ...[1, 2, 3].map((i) => ({ id: `ae${i}`, label: `AE ${i}`, department: 'ae', skills: { DEMO: 1, PROP: 1, NEG: 1, CONTRACT: 1 }, staffing: weekdays(9, 18, 1) })),
    { id: 'head', label: 'Руководитель продаж', department: 'mgmt', skills: { NEG: 1 }, staffing: weekdays(10, 19, 1) },
    { id: 'lawyer', label: 'Юрист (полставки)', department: 'mgmt', skills: { LEGAL: 1 }, staffing: lawyerDays },
  ],
  costs: { currency: 'у.е.', unitsPerWeek: 168 },
  levers: [
    { id: 'ae4', label: 'Четвёртый AE', cost: 0, ops: [{ hire: { id: 'ae4', like: 'ae1', hours: [[9, 18], [33, 42], [57, 66], [81, 90], [105, 114]] } }] },
    { id: 'sdr3', label: 'Третий SDR', cost: 0, ops: [{ hire: { id: 'sdr3', like: 'sdr1', hours: [[9, 18], [33, 42], [57, 66], [81, 90], [105, 114]] } }] },
    { id: 'prop_tpl', label: 'Шаблон КП: подготовка −50 %', cost: 0, ops: [{ scale: 'PROP.serviceMean', by: 0.5 }] },
  ],
};

const mark = (value, note = ASSUMED) => ({ value: { kind: 'point', value }, source: 'assumed', confidence: 'draft', status: 'assumed', note });
const parameters = {
  'source.lambda': mark(model.source.lambda, 'ориентир: средняя недельного профиля (Пн–Пт 9–18 по 1/ч); профиль — допущение'),
  'source.cv': mark(1, 'при профиле cv не действует — допущение'),
  'source.patienceMean': mark(N.patience, 'терпение лида: Σ часов в наших очередях до ухода к конкуренту — допущение; в движке ОДНО на весь путь (GAPS.md)'),
  'class.SMB.share': mark(1 - N.shareEnt), 'class.ENT.share': mark(N.shareEnt),
  'costs.unitsPerWeek': { value: { kind: 'point', value: 168 }, source: 'document', confidence: 'decided', status: 'confirmed', note: 'единица модели — час' },
};
for (const s of model.stations) {
  parameters[`${s.id}.serviceMean`] = mark(s.serviceMean);
  parameters[`${s.id}.serviceCv`] = mark(s.serviceCv, 'cv = 1 — допущение «разброс неизвестен»');
  if (s.out.length >= 2) for (const e of s.out) parameters[`${s.id}.to.${e.to}`] = mark(e.prob, e.probByClass ? 'смесь долей классов (маршрут задают probByClass) — допущение' : ASSUMED);
}

const assumptions = [
  { id: 'a-leads', text: 'Лиды Пн–Пт 9–18 по 1/ч (≈ 45 в неделю), крупных (ENT) 30 %, приоритет крупных в очередях. Допущение.', paths: ['source.lambda', 'class.ENT.share'], origin: 'agent' },
  { id: 'a-team', text: '2 SDR, 3 AE (9–18), руководитель продаж 10–19 (согласует 50 % КП по 0,5 ч, ведёт переговоры), юрист на полставки вт и чт 10–18. Допущение.', paths: [], origin: 'agent' },
  { id: 'a-client', text: `Ожидание клиента — дороги: выбирает время демо ${N.demoWait} ч, думает над КП ${N.clientThink} ч (cv ${N.clientThinkCv}), подписывает ${N.clientSign} ч. Календарные часы, выходные не исключаются. Допущение.`, paths: [], origin: 'agent' },
  { id: 'a-conv', text: `Конверсии: квалификация SMB ${N.qualPass.SMB} / ENT ${N.qualPass.ENT}; демо → КП ${N.demoPass}; переговоры: ${N.negAgain * 100} % — ещё круг, иначе выигрыш SMB ${N.negWin.SMB} / ENT ${N.negWin.ENT}. Конверсия НЕ зависит от скорости ответа (кроме ухода по терпению). Допущение.`, paths: ['QUAL.to.DEMO_WAIT', 'NEG.to.CONTRACT'], origin: 'agent' },
  { id: 'a-meeting', text: `Планёрка понедельник 10:00: ${N.meetingShare * 100} % сделок после переговоров ждут её решения (скидка, нестандартные условия), решение через ${N.meetingDur} ч. Допущение.`, paths: [], origin: 'agent' },
  { id: 'a-value', text: 'Цена сделки по типу клиента не задана: контракт хранит одну выручку на заявку (costs.revenuePerUnit) — деньги воронки в сети не считаются (GAPS.md). В funnel.json — dealValue по типу.', paths: [], origin: 'agent' },
];

const pkg = {
  kind: 'ops-architect/model-package',
  contractVersion: '1.0.0',
  manifest: {
    packageId: 'case-b2b-sales',
    title: 'Кейс универсальности: B2B-продажи SDR → AE',
    createdAt: '2026-11-25T00:00:00Z',
    generator: { name: 'docs/cases/b2b-sales/build-net.mjs', version: '1' },
    hashes: { model: `sha256:${'0'.repeat(64)}`, parameters: `sha256:${'0'.repeat(64)}` },
  },
  model, parameters, assumptions,
};
writeFileSync(join(HERE, 'net.json'), JSON.stringify(pkg, null, 2) + '\n');

/* ── The same business as ops funnel input. The unit is the HOUR, as in the network; funnel has no shifts (sellers 24/7) — GAPS.md ── */
const funnel = {
  kind: 'ops-architect/funnel',
  timeUnit: 'час',
  leads: { rate: r4(lambdaMean), cv: 1 },
  stages: [
    { id: 'QUAL', label: 'Квалификация (+ клиент выбирает время демо)', work: { mean: N.qual, cv: 1 }, delay: { mean: N.demoWait, cv: 0.5 }, conversion: r4(qualPass), sellers: 2 },
    { id: 'DEMO', label: 'Демо', work: { mean: N.demo, cv: 1 }, conversion: N.demoPass, sellers: 3 },
    { id: 'PROP', label: 'КП (+ согласование 50 % по 0,5 ч в работе)', work: { mean: N.prop + N.approvalShare * N.approval, cv: 1 }, delay: { mean: N.clientThink, cv: N.clientThinkCv }, conversion: 1, sellers: 3 },
    { id: 'NEG', label: 'Переговоры (без кругов и планёрки)', work: { mean: N.neg, cv: 1 }, conversion: r4(negWin), sellers: 3 },
    { id: 'SIGN', label: 'Договор и подпись', work: { mean: N.contract, cv: 1 }, delay: { mean: N.clientSign, cv: 0.6 }, conversion: 1, sellers: 3 },
  ],
  classes: [
    { id: 'SMB', share: 1 - N.shareEnt, conversion: [N.qualPass.SMB, N.demoPass, 1, N.negWin.SMB, 1] },
    { id: 'ENT', share: N.shareEnt, conversion: [N.qualPass.ENT, N.demoPass, 1, N.negWin.ENT, 1] },
  ],
  marks: {
    '/leads/rate': { status: 'условно', source: 'допущение автора кейса' },
    '/stages': { status: 'условно', source: 'допущение автора кейса' },
    '/classes': { status: 'условно', source: 'допущение автора кейса' },
  },
};
writeFileSync(join(HERE, 'funnel.json'), JSON.stringify(funnel, null, 2) + '\n');
console.log(`net.json: шагов ${model.stations.length}, лидов в неделю ≈ ${(lambdaMean * 168).toFixed(0)}; ожидаемая доля выигрыша без ухода ≈ ${(qualPass * N.demoPass * negWin).toFixed(3)}`);

/* ── Scene "no lead abandonment": patience removed — how many deals are lost to waiting on OUR side (compare with funnel) ── */
const np = structuredClone(pkg);
np.manifest.packageId = 'case-b2b-sales-nopatience';
np.manifest.title = 'B2B-продажи: вариант «лид не уходит, сколько бы ни ждал»';
delete np.model.source.patienceMean;
delete np.parameters['source.patienceMean'];
np.assumptions.push({ id: 'a-nopat', text: 'Вариант: лид ждёт сколько угодно (терпение снято) — изолирует потери от ожидания.', paths: [], origin: 'agent' });
writeFileSync(join(HERE, 'net-nopatience.json'), JSON.stringify(np, null, 2) + '\n');

/* ── Scene "daily meeting": discount decisions every day at 10:00 instead of Mondays only ── */
const dm = structuredClone(pkg);
dm.manifest.packageId = 'case-b2b-sales-daily-meeting';
dm.manifest.title = 'B2B-продажи: вариант «планёрка каждый день»';
dm.model.stations.find((s) => s.id === 'NEG').meeting.period = 24;
dm.assumptions.push({ id: 'a-daily', text: 'Вариант: планёрка каждый день в 10:00 (в выходные тоже — календаря у планёрки нет, GAPS.md).', paths: [], origin: 'agent' });
writeFileSync(join(HERE, 'net-daily-meeting.json'), JSON.stringify(dm, null, 2) + '\n');
