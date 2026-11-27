/**
 * Кейс универсальности «Склад + доставка последней мили» — сборка пакета модели 1.0 (`net.json`).
 *
 * ПОЧЕМУ СКРИПТ. Каждое число модели записано ОДИН раз — в таблице `N` ниже, рядом с пометкой, откуда оно.
 * Здесь НЕТ замеров живого склада: все числа — допущения автора кейса (порядок величины для небольшого
 * регионального фулфилмента). Скрипт сам ставит им метку «условно» в `parameters`, а числа, которые контракт
 * пометить не даёт (ресурсы, дороги, партии, профили, смены), — в `assumptions[]`. См. GAPS.md, пробел «метки».
 *
 * Запуск: node docs/cases/warehouse-delivery/build-net.mjs   (пишет net.json рядом)
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSUMED = 'допущение автора кейса (порядок величины для небольшого фулфилмента), НЕ замер — подменить данными склада';

/* ── Числа модели. Время — часы. ─────────────────────────────────────── */
const N = {
  // приход заказов по часам суток (заказов в час), ~300 заказов/сутки
  orderProfile: [[8, 5], [18, 18], [24, 13]],
  // поставки (машина ≈ 20 паллет) — только в будни 8–16, ≈ 6 машин в день
  inboundRateWorkday: 0.75,
  shareSmall: 0.75, // мелкий заказ (1–3 строки)
  shareLarge: 0.25, // крупный заказ (4+ строк)
  unload: 0.75, recv: 1.0, discShare: 0.08, disc: 0.5, putaway: 1.5,
  pickSmall: 0.08, pickLarge: 0.33, stockoutShare: 0.03, pack: 0.05,
  waveLoad: 0.25, // погрузка после отправления волны (время в пути до выезда)
  deliver: 3, deliverCv: 0.5, failShare: 0.07,
  retTime: 0.05, retryShare: 0.85,
  gates: 3, forklifts: 2, vanPlaces: 180,
};

/* ── помощники ───────────────────────────────────────────────────────── */
const day = (on, off, servers) => ({ period: 24, steps: [{ until: on, servers: 0 }, { until: off, servers }, { until: 24, servers: 0 }] });
const night = { period: 24, steps: [{ until: 8, servers: 1 }, { until: 20, servers: 0 }, { until: 24, servers: 1 }] };
const daily = (steps) => ({ kind: 'piecewise', after: 'repeat', steps: steps.map(([until, rate]) => ({ until, rate })) });
// поставки: неделя 168 ч, Пн–Пт 8–16
const weekSteps = [];
for (let d = 0; d < 7; d++) {
  const base = d * 24;
  const on = d < 5 ? N.inboundRateWorkday : 0;
  weekSteps.push({ until: base + 8, rate: 0 }, { until: base + 16, rate: on }, { until: base + 24, rate: 0 });
}
const profMean = (steps, period) => { let prev = 0; let a = 0; for (const s of steps) { a += s.rate * (s.until - prev); prev = s.until; } return a / period; };
const ordSteps = daily(N.orderProfile).steps;
const ordMean = profMean(ordSteps, 24);
const inbMean = profMean(weekSteps, 168);

const st = (id, label, serviceMean, out, extra = {}) => ({ id, label, serviceMean, serviceCv: 1, servers: 1, staffedBy: 'pool', out, ...extra });

const model = {
  timeUnit: 'hour',
  source: {
    // λ — ориентир (сумма средних профилей классов); поток рождают профили классов
    lambda: Number((ordMean + inbMean).toFixed(4)), cv: 1, route: 'ROUTE',
    classes: [
      { id: 'INB', share: 1, priority: 2, profile: { kind: 'piecewise', after: 'repeat', steps: weekSteps } },
      { id: 'ORD_S', share: 1, priority: 2, profile: daily(N.orderProfile.map(([u, r]) => [u, r * N.shareSmall])) },
      { id: 'ORD_L', share: 1, priority: 2, profile: daily(N.orderProfile.map(([u, r]) => [u, r * N.shareLarge])) },
    ],
  },
  departments: [
    { id: 'inbound', title: 'Приёмка' },
    { id: 'outbound', title: 'Сборка и отгрузка' },
    { id: 'delivery', title: 'Доставка' },
  ],
  assets: [
    { id: 'gate', capacity: N.gates },
    { id: 'forklift', capacity: N.forklifts },
  ],
  stations: [
    // фиктивный шаг-развилка: у источника один вход, а потоков два (GAPS.md, «один вход»)
    { id: 'ROUTE', label: 'Развилка потоков (фиктивный шаг)', serviceMean: 0.001, serviceCv: 0, servers: 200, department: 'outbound',
      out: [
        { to: 'UNLOAD', prob: 0.04, probByClass: { INB: 1, ORD_S: 0, ORD_L: 0 } },
        { to: 'PICK_S', prob: 0.72, probByClass: { INB: 0, ORD_S: 1, ORD_L: 0 } },
        { to: 'PICK_L', prob: 0.24, probByClass: { INB: 0, ORD_S: 0, ORD_L: 1 } },
      ] },
    st('UNLOAD', 'Разгрузка машины у ворот', N.unload, [{ to: 'RECV', prob: 1 }], { needs: ['gate', 'forklift'], department: 'inbound' }),
    st('RECV', 'Приёмка, сверка с накладной', N.recv, [{ to: 'PUT', prob: 1 - N.discShare }, { to: 'DISC', prob: N.discShare, tag: 'расхождение с накладной' }], { department: 'inbound' }),
    st('DISC', 'Разбор расхождения (старший)', N.disc, [{ to: 'PUT', prob: 1 }], { department: 'inbound' }),
    st('PUT', 'Размещение в ячейки', N.putaway, [{ to: 'SINK', prob: 1, tag: 'размещено' }], { needs: ['forklift'], department: 'inbound' }),
    st('PICK_S', 'Сборка мелкого заказа', N.pickSmall, [{ to: 'PACK', prob: 1 - N.stockoutShare }, { to: 'SINK', prob: N.stockoutShare, tag: 'нет в наличии — отмена' }], { department: 'outbound' }),
    st('PICK_L', 'Сборка крупного заказа', N.pickLarge, [{ to: 'PACK', prob: 1 - N.stockoutShare }, { to: 'SINK', prob: N.stockoutShare, tag: 'нет в наличии — отмена' }], { department: 'outbound' }),
    // волны: упаковано 16:00–10:00 → утренний рейс 10:00; 10:00–16:00 → вечерний 16:00 (окна на рёбрах, GAPS.md «расписание рейсов»)
    st('PACK', 'Упаковка и маркировка', N.pack, [
      { to: 'WAVE_AM', prob: 0.5, when: { period: 24, windows: [[16, 10]] } },
      { to: 'WAVE_PM', prob: 0.5, when: { period: 24, windows: [[10, 16]] } },
    ], { department: 'outbound' }),
    st('RET', 'Возврат недоставленного на склад', N.retTime, [{ to: 'WAVE_AM', prob: N.retryShare }, { to: 'SINK', prob: 1 - N.retryShare, tag: 'возврат отправителю' }], { department: 'delivery', queueUntilShift: 'недоставленное вечерним рейсом возвращается после 20:00 и ждёт утра — так работает склад (допущение)' }),
  ],
  transits: [
    { id: 'WAVE_AM', label: 'Утренний рейс 10:00 (ждут отправления + погрузка)', meanTime: N.waveLoad, cv: 0.3, batch: { period: 24, offset: 10 }, out: [{ to: 'DELIV', prob: 1 }], department: 'delivery' },
    { id: 'WAVE_PM', label: 'Вечерний рейс 16:00 (ждут отправления + погрузка)', meanTime: N.waveLoad, cv: 0.3, batch: { period: 24, offset: 16 }, out: [{ to: 'DELIV', prob: 1 }], department: 'delivery' },
    { id: 'DELIV', label: 'Курьер в пути до клиента', meanTime: N.deliver, cv: N.deliverCv, capacity: N.vanPlaces,
      out: [{ to: 'SINK', prob: 1 - N.failShare, tag: 'доставлено' }, { to: 'RET', prob: N.failShare, tag: 'не застали' }], department: 'delivery' },
  ],
  resources: [
    // дневные кладовщики: двое с допуском на погрузчик (разгрузка, размещение), трое — без допуска
    ...[1, 2].map((i) => ({ id: `fk${i}`, label: `Кладовщик-водитель погрузчика ${i}`, department: 'inbound', skills: { UNLOAD: 1, RECV: 1, PUT: 1, PICK_S: 1, PICK_L: 1, PACK: 1 }, staffing: day(8, 20, 1) })),
    ...[1, 2, 3].map((i) => ({ id: `d${i}`, label: `Кладовщик дневной ${i}`, department: 'outbound', skills: { RECV: 1, PICK_S: 1, PICK_L: 1, PACK: 1, RET: 1 }, staffing: day(8, 20, 1) })),
    ...[1, 2].map((i) => ({ id: `n${i}`, label: `Сборщик ночной ${i}`, department: 'outbound', skills: { PICK_S: 1, PICK_L: 1, PACK: 1 }, staffing: night })),
    { id: 'sr', label: 'Старший смены', department: 'inbound', skills: { DISC: 1, RECV: 1, RET: 1 }, staffing: day(8, 20, 1) },
  ],
  costs: { currency: 'у.е.', unitsPerWeek: 168 },
  levers: [
    { id: 'night3', label: 'Третий ночной сборщик', cost: 0, ops: [{ hire: { id: 'n3', like: 'n1', hours: [[20, 24], [0, 8]], daily: true } }] },
    { id: 'pick_fast', label: 'Адресное хранение: сборка крупного −25%', cost: 0, ops: [{ scale: 'PICK_L.serviceMean', by: 0.75 }] },
  ],
};

/* ── метки чисел: всё «условно» (допущение) ─────────────────────────── */
const mark = (value, note = ASSUMED) => ({
  value: { kind: 'point', value }, source: 'assumed', confidence: 'draft', status: 'assumed', note,
});
const parameters = {
  'source.lambda': mark(model.source.lambda, 'ориентир: сумма средних профилей классов (поток рождают профили); профили — допущение'),
  'source.cv': mark(1, 'при профиле cv не действует (неоднородный Пуассон) — допущение'),
  'costs.unitsPerWeek': { value: { kind: 'point', value: 168 }, source: 'document', confidence: 'decided', status: 'confirmed', note: 'единица модели — час' },
};
for (const s of model.stations) {
  if (s.id === 'ROUTE') {
    for (const f of ['serviceMean', 'serviceCv', 'servers']) parameters[`ROUTE.${f}`] = mark(s[f], 'фиктивный шаг-развилка: 0,001 ч × 200 приборов — чтобы не задерживать (нулевое время линтер не пускает, GAPS.md)');
  } else parameters[`${s.id}.serviceMean`] = mark(s.serviceMean);
  if (s.id !== 'ROUTE') parameters[`${s.id}.serviceCv`] = mark(s.serviceCv, 'cv = 1 (экспонента) — допущение «разброс неизвестен»');
  if (s.out.length >= 2) for (const e of s.out) {
    const same = s.out.filter((x) => x.to === e.to).length;
    if (same !== 1) continue;
    if (s.id === 'ROUTE') parameters[`${s.id}.to.${e.to}`] = mark(e.prob, 'фиктивная развилка: смесь долей классов (маршрут задают probByClass), не число процесса');
    else if (e.when !== undefined) parameters[`${s.id}.to.${e.to}`] = mark(e.prob, 'ребро с окном времени: доля не действует, решает окно (рейс по часу упаковки)');
    else parameters[`${s.id}.to.${e.to}`] = mark(e.prob);
  }
}

const assumptions = [
  { id: 'a-profiles', text: `Профиль заказов по часам суток ${JSON.stringify(N.orderProfile)} (≈ ${Math.round(ordMean * 24)} заказов/сутки), мелких ${N.shareSmall * 100} %, крупных ${N.shareLarge * 100} %. Поставки — Пн–Пт 8–16 по ${N.inboundRateWorkday}/ч (≈ 6 машин в день). Допущение автора кейса.`, paths: ['source.lambda'], origin: 'agent' },
  { id: 'a-shifts', text: 'Смены: 2 кладовщика-водителя погрузчика, 3 дневных кладовщика и старший 8–20; 2 ночных сборщика 20–08. Выходных нет (склад 7/7). Допущение.', paths: [], origin: 'agent' },
  { id: 'a-assets', text: `Ворот ${N.gates}, погрузчиков ${N.forklifts}; поломок и ТО нет. Ворота держит только разгрузка (погрузка рейса — время дороги WAVE_*, ворот не занимает). Допущение + упрощение, см. GAPS.md.`, paths: [], origin: 'agent' },
  { id: 'a-waves', text: `Рейсы в 10:00 и 16:00; погрузка ${N.waveLoad} ч после отправления; курьер до клиента в среднем ${N.deliver} ч (cv ${N.deliverCv}); мест в машинах ${N.vanPlaces} (считается в заказах, не в машинах). Недоставлено ${N.failShare * 100} %, из них ${N.retryShare * 100} % везут повторно утренним рейсом. Допущение.`, paths: ['RET.to.WAVE_AM', 'RET.to.SINK'], origin: 'agent' },
  { id: 'a-stockout', text: `«Нет в наличии» — фиксированная доля ${N.stockoutShare * 100} % на сборке; связи с приёмкой поставок нет (запас в сети не моделируется — GAPS.md). Допущение.`, paths: ['PICK_S.to.SINK', 'PICK_L.to.SINK'], origin: 'agent' },
  { id: 'a-units', text: 'Единица потока смешанная: поставка = машина (~20 паллет), заказ = заказ. Общая пропускная и время прохода по всем классам смысла не имеют — читать по классам/шагам. Упрощение.', paths: [], origin: 'agent' },
  { id: 'a-route', text: 'ROUTE — фиктивный шаг с нулевым временем: разводит классы на два потока (у источника один вход). Не процесс склада.', paths: [], origin: 'agent' },
];

const pkg = {
  kind: 'ops-architect/model-package',
  contractVersion: '1.0.0',
  manifest: {
    packageId: 'case-warehouse-delivery',
    title: 'Кейс универсальности: склад + доставка последней мили',
    createdAt: '2026-11-25T00:00:00Z',
    generator: { name: 'docs/cases/warehouse-delivery/build-net.mjs', version: '1' },
    hashes: { model: `sha256:${'0'.repeat(64)}`, parameters: `sha256:${'0'.repeat(64)}` },
  },
  model,
  parameters,
  assumptions,
};
writeFileSync(join(HERE, 'net.json'), JSON.stringify(pkg, null, 2) + '\n');

/* ── Вариант «третий рейс в 13:00» — СЦЕНА, а не рычаг: рычаги не умеют менять дороги и партии (GAPS.md) ── */
const v = structuredClone(pkg);
v.manifest.packageId = 'case-warehouse-delivery-3waves';
v.manifest.title = 'Склад + доставка: вариант «третий рейс 13:00»';
const pack = v.model.stations.find((s) => s.id === 'PACK');
pack.out = [
  { to: 'WAVE_AM', prob: 0.4, when: { period: 24, windows: [[16, 10]] } },
  { to: 'WAVE_MD', prob: 0.3, when: { period: 24, windows: [[10, 13]] } },
  { to: 'WAVE_PM', prob: 0.3, when: { period: 24, windows: [[13, 16]] } },
];
v.model.transits.splice(1, 0, { ...structuredClone(v.model.transits[0]), id: 'WAVE_MD', label: 'Дневной рейс 13:00 (ждут отправления + погрузка)', batch: { period: 24, offset: 13 } });
delete v.parameters['PACK.to.WAVE_AM'];
delete v.parameters['PACK.to.WAVE_PM'];
for (const e of pack.out) v.parameters[`PACK.to.${e.to}`] = mark(e.prob, 'ребро с окном времени: доля не действует, решает окно (рейс по часу упаковки)');
v.assumptions.push({ id: 'a-3waves', text: 'Вариант: третий рейс в 13:00 теми же машинами (мест столько же, 180 заказов) — допущение «машина успевает вернуться».', paths: [], origin: 'agent' });
writeFileSync(join(HERE, 'net-3waves.json'), JSON.stringify(v, null, 2) + '\n');

/* ── Вариант «утренний рейс в 07:00 вместо 10:00» — тоже сцена: время отправления рычагом не меняется ── */
const w = structuredClone(pkg);
w.manifest.packageId = 'case-warehouse-delivery-am7';
w.manifest.title = 'Склад + доставка: вариант «утренний рейс 07:00»';
w.model.transits.find((t) => t.id === 'WAVE_AM').batch.offset = 7;
w.model.transits.find((t) => t.id === 'WAVE_AM').label = 'Утренний рейс 07:00 (ждут отправления + погрузка)';
const pk = w.model.stations.find((s) => s.id === 'PACK');
pk.out[0].when.windows = [[16, 7]];
pk.out[1].when.windows = [[7, 16]];
w.assumptions.push({ id: 'a-am7', text: 'Вариант: утренний рейс уходит в 07:00 (до прихода дневной смены; грузят ночные — их время погрузки в модели не занято, см. GAPS.md).', paths: [], origin: 'agent' });
writeFileSync(join(HERE, 'net-am7.json'), JSON.stringify(w, null, 2) + '\n');
console.log(`net.json: шагов ${model.stations.length}, дорог ${model.transits.length}, людей ${model.resources.length}; заказов/сутки ≈ ${(ordMean * 24).toFixed(0)}, поставок/нед ≈ ${(inbMean * 168).toFixed(1)}`);
