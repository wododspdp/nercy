/**
 * Universality case "Make-to-order production: a cabinet furniture shop" — builds model package 1.0 (`net.json`).
 *
 * All numbers are in table `N`. There are NO measurements of a live shop: every number is an assumption of the case
 * author (order of magnitude for a small shop with one CNC machine), marked "условно" (assumed). Numbers the
 * contract cannot mark (resources, breakdowns, maintenance, roads, batches, shifts, profile) go to `assumptions[]`.
 * Time is in hours, the week starts on Monday 00:00.
 *
 * Run: node docs/cases/manufacturing/build-net.mjs   (writes net.json and the scenes next to it)
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSUMED = 'допущение автора кейса (порядок величины для цеха на одном ЧПУ), НЕ замер — подменить данными цеха';

const N = {
  ordersPerHourWorkday: 1.2, // orders arrive Mon–Fri 9–18 → 54 per week
  shareRush: 0.2,
  eng: 1.0, // design engineer: drawing and cutting map
  buy: 0.25, supplyDays: 72, supplyCv: 0.5, // hardware from the supplier: 3 days
  cut: 1.2, cutSetupRush: 0.5, // CNC cutting; setup when resuming a job interrupted by a rush order
  edge: 0.6, drill: 0.5,
  asm: 2.0, paint: 0.5, dry: 12, dryPlaces: 15,
  qc: 0.3, reworkShare: 0.08, recutShare: 0.04, recut: 0.6,
  pack: 0.3, truckSize: 6, truckTimeout: 48, deliver: 4,
  cncMtbf: 120, cncMttr: 4,
};

/* ── helpers: weekly schedules (Mon–Fri) ─────────────────────────────── */
const weekdays = (on, off, servers) => {
  const steps = [];
  for (let d = 0; d < 7; d++) {
    const b = d * 24;
    const s = d < 5 ? servers : 0;
    steps.push({ until: b + on, servers: 0 }, { until: b + off, servers: s });
    if (off < 24) steps.push({ until: b + 24, servers: 0 });
  }
  return { period: 168, steps };
};
const arrivals = [];
for (let d = 0; d < 7; d++) {
  const b = d * 24;
  arrivals.push({ until: b + 9, rate: 0 }, { until: b + 18, rate: d < 5 ? N.ordersPerHourWorkday : 0 }, { until: b + 24, rate: 0 });
}
const lambdaMean = (N.ordersPerHourWorkday * 9 * 5) / 168;

const pool = (id, label, serviceMean, out, extra = {}) => ({ id, label, serviceMean, serviceCv: 1, servers: 1, staffedBy: 'pool', out, ...extra });
const own = (id, label, serviceMean, servers, staffing, out, extra = {}) => ({ id, label, serviceMean, serviceCv: 0.5, servers, staffing, out, ...extra });

const model = {
  timeUnit: 'hour',
  source: {
    lambda: Number(lambdaMean.toFixed(4)), cv: 1,
    profile: { kind: 'piecewise', after: 'repeat', steps: arrivals },
    route: 'ENG',
    classes: [{ id: 'STD', share: 1 - N.shareRush, priority: 2 }, { id: 'RUSH', share: N.shareRush, priority: 1 }],
  },
  departments: [
    { id: 'office', title: 'Конструкторы и снабжение' },
    { id: 'cutting', title: 'Участок раскроя' },
    { id: 'assembly', title: 'Сборка и покраска' },
    { id: 'shipping', title: 'Отгрузка' },
  ],
  assets: [
    { id: 'cnc', capacity: 1, failure: { up: { kind: 'exponential', mean: N.cncMtbf }, down: { kind: 'exponential', mean: N.cncMttr } },
      maintenance: { period: 168, windows: [[104, 106]] } }, // maintenance: Friday 08:00–10:00
    { id: 'booth', capacity: 1 },
  ],
  stations: [
    pool('ENG', 'Конструктор: чертёж, карта раскроя', N.eng, [{ to: 'SPLIT', prob: 1 }], { department: 'office' }),
    pool('BUY', 'Заказ фурнитуры у поставщика', N.buy, [{ to: 'SUPPLY', prob: 1 }], { department: 'office' }),
    // the supplier is a STEP with 200 "servers" and no shift, not a road: validation rejects a fork branch through a road (GAPS.md)
    { id: 'SUPPLY', label: 'Поставщик фурнитуры (3 суток, внешний)', serviceMean: N.supplyDays, serviceCv: N.supplyCv, servers: 200, out: [{ to: 'JOIN', prob: 1 }], department: 'office' },
    // CNC: own operators in 2 shifts, needs the machine; a rush order preempts a regular one with resume + setup
    own('CUT', 'Раскрой на ЧПУ', N.cut, 1, weekdays(8, 24, 1), [{ to: 'EDGE', prob: 1 }],
      { needs: ['cnc'], department: 'cutting' }), // a rush order goes first in the queue but does not interrupt started work: the run rejects preemption + resource (GAPS.md)
    own('EDGE', 'Кромкооблицовка', N.edge, 1, weekdays(8, 17, 1), [{ to: 'DRILL', prob: 1 }], { queueUntilShift: 'незавершёнка между участками ждёт утренней смены — так работает цех (допущение)', department: 'cutting' }),
    own('DRILL', 'Присадка (сверление)', N.drill, 1, weekdays(8, 17, 1), [{ to: 'JOIN', prob: 1 }], { department: 'cutting' }),
    pool('ASM', 'Сборка корпуса', N.asm, [{ to: 'PAINT', prob: 1 }], { queueUntilShift: 'незавершёнка между участками ждёт утренней смены — так работает цех (допущение)', department: 'assembly' }),
    pool('PAINT', 'Покраска фасадов в камере', N.paint, [{ to: 'DRY', prob: 1 }], { needs: ['booth'], department: 'assembly' }),
    own('QC', 'ОТК', N.qc, 1, weekdays(8, 17, 1), [
      { to: 'PACK', prob: 1 - N.reworkShare - N.recutShare },
      { to: 'ASM', prob: N.reworkShare, tag: 'переделка сборки' },
      { to: 'RECUT', prob: N.recutShare, tag: 'брак детали — перераскрой' },
    ], { queueUntilShift: 'незавершёнка между участками ждёт утренней смены — так работает цех (допущение)', department: 'assembly' }),
    // re-cutting is a separate step on the same machine (returning to CUT is impossible: the JOIN assembly would wait for the branch again)
    own('RECUT', 'Перераскрой бракованной детали', N.recut, 1, weekdays(8, 24, 1), [{ to: 'ASM', prob: 1 }], { needs: ['cnc'], department: 'cutting' }),
    pool('PACK', 'Упаковка', N.pack, [{ to: 'TRUCK', prob: 1 }], { department: 'shipping' }),
  ],
  forks: [{ id: 'SPLIT', label: 'Заказ в работу: раскрой и фурнитура параллельно', branches: ['CUT', 'BUY'] }],
  joins: [{ id: 'JOIN', label: 'Детали и фурнитура собраны', out: [{ to: 'ASM', prob: 1 }] }],
  transits: [
    { id: 'DRY', label: 'Сушка фасадов (камера на 15 мест)', meanTime: N.dry, cv: 0.1, capacity: N.dryPlaces, out: [{ to: 'QC', prob: 1 }], department: 'assembly' },
    { id: 'TRUCK', label: 'Доставка клиенту (машина на 6 заказов)', meanTime: N.deliver, cv: 0.3, batch: { size: N.truckSize, timeout: N.truckTimeout }, out: [{ to: 'SINK', prob: 1, tag: 'отгружено' }], department: 'shipping' },
  ],
  resources: [
    ...[1, 2].map((i) => ({ id: `eng${i}`, label: `Конструктор ${i}`, department: 'office', skills: { ENG: 1 }, staffing: weekdays(9, 18, 1) })),
    { id: 'sup', label: 'Снабженец', department: 'office', skills: { BUY: 1 }, staffing: weekdays(9, 18, 1) },
    ...[1, 2, 3, 4].map((i) => ({ id: `asm${i}`, label: `Сборщик ${i}`, department: 'assembly', skills: { ASM: 1, PACK: 1, ...(i === 1 ? { PAINT: 1 } : {}) }, staffing: weekdays(8, 17, 1) })),
    { id: 'painter', label: 'Маляр', department: 'assembly', skills: { PAINT: 1, PACK: 1 }, staffing: weekdays(8, 17, 1) },
  ],
  costs: { currency: 'у.е.', unitsPerWeek: 168 },
  levers: [
    { id: 'asm5', label: 'Пятый сборщик', cost: 0, ops: [{ hire: { id: 'asm5', like: 'asm2', hours: [[8, 17], [32, 41], [56, 65], [80, 89], [104, 113]] } }] },
    // the lever cut2 ({ set: 'CUT.servers', value: 2 } on a step with a shift) was removed — it does not change the physics and is now rejected as L022 (GAPS.md, item 5)
    { id: 'cut_fast', label: 'Оптимизация раскроя: −20 % времени ЧПУ', cost: 0, ops: [{ scale: 'CUT.serviceMean', by: 0.8 }] },
  ],
};

const mark = (value, note = ASSUMED) => ({ value: { kind: 'point', value }, source: 'assumed', confidence: 'draft', status: 'assumed', note });
const parameters = {
  'source.lambda': mark(model.source.lambda, 'ориентир: средняя недельного профиля (Пн–Пт 9–18 по 1,2/ч); профиль — допущение'),
  'source.cv': mark(1, 'при профиле cv не действует — допущение'),
  'class.STD.share': mark(1 - N.shareRush),
  'class.RUSH.share': mark(N.shareRush),
  'costs.unitsPerWeek': { value: { kind: 'point', value: 168 }, source: 'document', confidence: 'decided', status: 'confirmed', note: 'единица модели — час' },
};
for (const s of model.stations) {
  parameters[`${s.id}.serviceMean`] = mark(s.serviceMean);
  parameters[`${s.id}.serviceCv`] = mark(s.serviceCv, `cv = ${s.serviceCv} — допущение (станочные операции ровнее ручных)`);
  if (s.staffedBy !== 'pool') parameters[`${s.id}.servers`] = mark(s.servers, s.id === 'SUPPLY' ? 'не люди: «сколько заказов поставщик ведёт одновременно» — без предела (обход дороги, GAPS.md)' : ASSUMED);
  if (s.out.length >= 2) for (const e of s.out) parameters[`${s.id}.to.${e.to}`] = mark(e.prob);
}

const assumptions = [
  { id: 'a-arrivals', text: 'Заказы Пн–Пт 9–18 по 1,2/ч (≈ 54 в неделю), срочных 20 %. Допущение.', paths: ['source.lambda', 'class.RUSH.share'], origin: 'agent' },
  { id: 'a-shifts', text: 'ЧПУ — 2 смены Пн–Пт 8–24 (один оператор), кромка, присадка, ОТК — 8–17; 4 сборщика (один умеет красить) и маляр 8–17; 2 конструктора и снабженец 9–18. Выходные — никто. Допущение.', paths: [], origin: 'agent' },
  { id: 'a-cnc', text: `Станок ЧПУ один; поломка в среднем раз в ${N.cncMtbf} ч календарных, ремонт ${N.cncMttr} ч (экспоненты); ТО пятница 08–10. Камера покраски одна. Допущение.`, paths: [], origin: 'agent' },
  { id: 'a-supply', text: `Фурнитура — у одного поставщика, ${N.supplyDays} ч (cv ${N.supplyCv}); запаса на складе нет: под каждый заказ заказываем. Допущение.`, paths: [], origin: 'agent' },
  { id: 'a-dry', text: `Сушка ${N.dry} ч, камера на ${N.dryPlaces} изделий (место дороги). Допущение.`, paths: [], origin: 'agent' },
  { id: 'a-ship', text: `Отгрузка: машина везёт ${N.truckSize} заказов или уходит через ${N.truckTimeout} ч после первого; доставка ${N.deliver} ч. Допущение.`, paths: [], origin: 'agent' },
  { id: 'a-unit', text: 'Единица потока — заказ целиком (один «комплект»); число деталей, листов и фасадов в заказе не моделируется (GAPS.md).', paths: [], origin: 'agent' },
  { id: 'a-recut', text: 'Брак детали — отдельный шаг RECUT на том же ЧПУ, затем сразу сборка (кромка/присадка перераскроенной детали входят во время RECUT). Упрощение.', paths: [], origin: 'agent' },
];

const pkg = {
  kind: 'ops-architect/model-package',
  contractVersion: '1.0.0',
  manifest: {
    packageId: 'case-manufacturing',
    title: 'Кейс универсальности: цех корпусной мебели на заказ',
    createdAt: '2026-11-25T00:00:00Z',
    generator: { name: 'docs/cases/manufacturing/build-net.mjs', version: '1' },
    hashes: { model: `sha256:${'0'.repeat(64)}`, parameters: `sha256:${'0'.repeat(64)}` },
  },
  model, parameters, assumptions,
};
writeFileSync(join(HERE, 'net.json'), JSON.stringify(pkg, null, 2) + '\n');

/* ── As intended: a rush order PREEMPTS cutting, with setup. validate — ok, run — refused (GAPS.md, proof in out/run-preempt.json) ── */
const pre = structuredClone(pkg);
pre.manifest.packageId = 'case-manufacturing-preempt';
pre.manifest.title = 'Цех мебели: срочный прерывает раскрой (прогон отказывает)';
Object.assign(pre.model.stations.find((s) => s.id === 'CUT'), { preemption: 'resume', preemptionSetup: N.cutSetupRush });
writeFileSync(join(HERE, 'net-preempt.json'), JSON.stringify(pre, null, 2) + '\n');

/* ── Scene "Saturday on the CNC" (a step's shift cannot be changed by a lever — GAPS.md) ── */
const sat = structuredClone(pkg);
sat.manifest.packageId = 'case-manufacturing-saturday';
sat.manifest.title = 'Цех мебели: вариант «ЧПУ работает и в субботу 8–17»';
const cut = sat.model.stations.find((s) => s.id === 'CUT');
// Saturday: steps 128 (0) · 144 (0) → 128 (0) · 137 (1) · 144 (0)
const satIdx = cut.staffing.steps.findIndex((x) => x.until === 6 * 24);
cut.staffing.steps.splice(satIdx, 0, { until: 5 * 24 + 17, servers: 1 });
sat.assumptions.push({ id: 'a-sat', text: 'Вариант: оператор ЧПУ выходит в субботу 8–17.', paths: [], origin: 'agent' });
writeFileSync(join(HERE, 'net-saturday.json'), JSON.stringify(sat, null, 2) + '\n');

/* ── Scene "hardware stock": standard hardware from stock, lead time 4 h instead of 72 h ── */
const stock = structuredClone(pkg);
stock.manifest.packageId = 'case-manufacturing-stock';
stock.manifest.title = 'Цех мебели: вариант «фурнитура со своего склада»';
stock.model.stations.find((t) => t.id === 'SUPPLY').serviceMean = 4;
stock.model.stations.find((t) => t.id === 'SUPPLY').label = 'Фурнитура со своего склада (4 ч)';
stock.parameters['SUPPLY.serviceMean'] = mark(4, 'вариант: выдача со своего склада — допущение');
stock.assumptions.push({ id: 'a-stock', text: 'Вариант: фурнитура всегда есть на своём складе (4 ч на выдачу); стоимость запаса не учтена — модуль ops inventory с сетью не связан (GAPS.md).', paths: [], origin: 'agent' });
writeFileSync(join(HERE, 'net-stock.json'), JSON.stringify(stock, null, 2) + '\n');
console.log(`net.json: шагов ${model.stations.length}, заказов в неделю ≈ ${(lambdaMean * 168).toFixed(0)}`);
