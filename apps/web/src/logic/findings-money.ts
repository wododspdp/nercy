/**
 * У12 — ДЕНЬГИ НА НАХОДКАХ. Находка без суммы — «интересно»; с суммой — решение: «очередь у
 * старшего стоит ≈ 4 200 ₾ в неделю, из них 3 100 — ночная дыра в смене».
 *
 * Цены задаёт человек (`net.costs`), числа — прогон, свёртка — этот модуль (LLM не считает).
 *  - ожидание: цена часа ожидания заявки (по классу или общая `*`) × очередь Lq (по Литтлу Lq —
 *    среднее число ждущих, значит деньги «в единицу времени»); у классов Lq_k = λ_k · Wq_k;
 *  - причины ожидания (У3): деньги очереди станции делятся по долям «нет в смене / заняты /
 *    заблокировано / прочее» — это разбивка той же суммы, а не новая находка (без двойного счёта);
 *  - пропуск шага (У9): цена одной заявки с меткой × ушедших с меткой в единицу времени;
 *  - потери: цена потерянной заявки × (отброшенные + в DLQ + ушедшие не дождавшись) в единицу времени;
 *  - прерывания (П2.4): цена одного прерывания × прерываний шага в единицу времени (`perPreemption`).
 * Каждая сумма считается в КАЖДОЙ репликации — отсюда среднее и 95% ДИ, а не одно число.
 */
import { confidenceIntervalT } from '@ops/analytic';
import type { RunResult } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import { lossMoneyOfRun } from './losses.js';
import { parseMoneyLayers, type MoneyLayersSpec } from './money-layers-spec.js'; // U3-П4

export interface CostsSpec extends MoneyLayersSpec { // U3-П4: слои обхода, ABC, цикла денег (money-layers-spec.ts)
  /** подпись валюты в отчёте (₾, ₽, $) */
  currency?: string;
  /** единиц модельного времени в неделе — суммы показываются «в неделю» (часы — 168) */
  unitsPerWeek?: number;
  /** цена ЧАСА (единицы времени) ожидания одной заявки: по классу или общая `*` */
  waitPerHour?: Record<string, number>;
  /** цена одной заявки, ушедшей с меткой пути (У9: «выдал без акта» → разбор, скидка) */
  perTag?: Record<string, number>;
  /** цена одной потерянной заявки (отброшена, в DLQ, ушла не дождавшись) */
  perLost?: number;
  /** П2.4: цена ОДНОГО прерывания работы срочной заявкой (брак, переналадка, недовольство) */
  perPreemption?: number;
  /*
   * Б-375 (решение владельца 24.11.2026): ОДНА таблица цен в файле сети — цены экрана денег живут здесь же,
   * под теми же именами, что в `EconomicsSpec`. Нет ключа — учебная цена тренажёра (старые файлы читаются
   * как раньше). Сборка спеки — `economicsOf` (economics.ts).
   */
  /** цена прибора (человека без ставки) за единицу времени */
  costPerServer?: number;
  /** цена места в очереди за единицу времени */
  costPerBufferSlot?: number;
  /** цена ОДНОЙ заявки в системе за единицу времени (время в системе, не только очередь) */
  costOfDelayPerUnitTime?: number;
  /** выручка с доехавшей заявки */
  revenuePerUnit?: number;
  /** штраф за опоздание сверх обещания (только опоздавшим, Б-372) */
  slaBreachPenalty?: number;
  /** обещание по времени прохода */
  sloLeadTime?: number;
  /** цена одного визита на шаг */
  costPerVisit?: number;
  /** цена потери сверх недополученной выручки */
  lostPenalty?: number;
}

/** Б-375: ключи цен экрана денег в `net.costs` (имена — как в `EconomicsSpec`). */
export const ECONOMICS_COST_KEYS = [
  'costPerServer', 'costPerBufferSlot', 'costOfDelayPerUnitTime', 'revenuePerUnit', 'slaBreachPenalty', 'sloLeadTime', 'costPerVisit', 'lostPenalty',
] as const;
export type EconomicsCostKey = (typeof ECONOMICS_COST_KEYS)[number];

/**
 * Ревью слияния w3-money №3: ОДНА проверка цены экрана денег на обоих входах — разбор файла (`parseCosts`) и правка
 * на экране (`setEconomics`), иначе число, принятое экраном, после выгрузки/загрузки молча менялось на учебное.
 * Обещание по времени — строго > 0 (ноль = «все опоздали»), остальные цены — конечные ≥ 0.
 */
export function economicsCostOk(k: EconomicsCostKey, v: unknown): v is number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  return k === 'sloLeadTime' ? v > 0 : v >= 0;
}

/** Разбор цен из файла: битые названы и отброшены. */
export function parseCosts(raw: unknown, warnings: string[]): CostsSpec | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) { warnings.push('net.costs — не объект, цены находок не загружены'); return undefined; }
  const o = raw as Record<string, unknown>;
  const out: CostsSpec = {};
  const okNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (typeof o['currency'] === 'string') out.currency = o['currency'].slice(0, 8);
  if (o['unitsPerWeek'] !== undefined) {
    if (typeof o['unitsPerWeek'] === 'number' && o['unitsPerWeek'] > 0 && Number.isFinite(o['unitsPerWeek'])) out.unitsPerWeek = o['unitsPerWeek'];
    else warnings.push('net.costs.unitsPerWeek — нужно число > 0, взято 168 (часы)');
  }
  for (const key of ['waitPerHour', 'perTag'] as const) {
    const m = o[key];
    if (m === undefined) continue;
    if (typeof m !== 'object' || m === null || Array.isArray(m)) { warnings.push(`net.costs.${key} — не объект «→ цена», не загружено`); continue; }
    const rec: Record<string, number> = {};
    for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
      if (okNum(v)) rec[k] = v; else warnings.push(`net.costs.${key}["${k}"] = ${String(v)} — нужна цена ≥ 0, не загружено`);
    }
    if (Object.keys(rec).length > 0) out[key] = rec;
  }
  if (o['perLost'] !== undefined) {
    if (okNum(o['perLost'])) out.perLost = o['perLost'];
    else warnings.push(`net.costs.perLost = ${String(o['perLost'])} — нужна цена ≥ 0, не загружено`);
  }
  if (o['perPreemption'] !== undefined) {
    if (okNum(o['perPreemption'])) out.perPreemption = o['perPreemption'];
    else warnings.push(`net.costs.perPreemption = ${String(o['perPreemption'])} — нужна цена ≥ 0, не загружено`);
  }
  for (const k of ECONOMICS_COST_KEYS) {
    if (o[k] === undefined) continue;
    const v = o[k];
    // обещание по времени — строго > 0 (ноль = «все опоздали»), остальные цены ≥ 0
    if (economicsCostOk(k, v)) out[k] = v;
    else warnings.push(`net.costs.${k} = ${String(v)} — нужна ${k === 'sloLeadTime' ? 'длительность > 0' : 'цена ≥ 0'}, взята учебная`);
  }
  Object.assign(out, parseMoneyLayers(o, warnings)); // U3-П4: обход, деньги по классам, оплата — свои ключи
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Б-371 (решение владельца 24.11.2026, вариант «а»): при параллельных ветках (fork/join, кафе: кухня ∥ бар) очереди
 * веток складываются, хотя клиент ждёт один раз (по худшей ветке) — ожидание в деньгах ЗАВЫШЕНО. Движок не чиним,
 * числа те же: пометка — одна строка для экрана денег, отчёта и CLI. Сети без веток — без пометки (бит-в-бит).
 */
export const PARALLEL_WAIT_NOTE = 'при параллельных ветках ожидание клиента учтено по каждой ветке — завышено';

/** Б-371: есть ли в сети параллельные ветки (та же проверка, что `hasForkJoin` в sandbox.ts — без импорта по кругу). */
export function hasParallelBranches(net: Pick<SandboxNet, 'forks' | 'joins'>): boolean {
  return (net.forks?.length ?? 0) > 0 || (net.joins?.length ?? 0) > 0;
}

/** Б-371: пометка для сети с параллельными ветками; без веток — null (ничего не печатать). */
export function parallelWaitNote(net: Pick<SandboxNet, 'forks' | 'joins'>): string | null {
  return hasParallelBranches(net) ? PARALLEL_WAIT_NOTE : null;
}

export interface MoneyLine {
  /** что это за находка — для сортировки и подписи */
  kind: 'wait' | 'tag' | 'lost' | 'preempt';
  /** станция, метка или «потери» */
  subject: string;
  /** в неделю: среднее по репликациям и 95% ДИ */
  perWeek: number;
  lo: number;
  hi: number;
  /** у ожидания — разбивка той же суммы по причинам (У3), в неделю */
  byCause?: Partial<Record<'offShift' | 'busy' | 'blocked' | 'other' | 'asset', number>>;
}

export interface MoneyReport {
  currency: string;
  lines: MoneyLine[];
  total: { perWeek: number; lo: number; hi: number };
  /** что не посчитано и почему (класс без цены, метка без цены) */
  notes: string[];
  /**
   * Б-2: ПОТЕРИ в неделю (среднее по репликациям) — та же формула и цены, что у экрана денег и отчёта
   * (`losses.ts`): ожидание в очередях + потерянные × цена. Метки пути и прерывания сюда не входят.
   * Нет ни цены ожидания, ни цены потери — поля нет.
   */
  losses?: { wait: number; lost: number | null; total: number; lostCount: number };
}

// Б-680: `asset` (ждут место/прибор) — у шага с `needs`; у прочих его нет → 0 → в разбивку не попадает (фильтр v > 0)
const CAUSES = ['offShift', 'busy', 'blocked', 'other', 'asset'] as const;

function band(xs: readonly number[]): { perWeek: number; lo: number; hi: number } {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  // ревью У12 (MED): одна репликация — разброс НЕИЗВЕСТЕН, а не нулевой; «[140; 140]» была ложной точностью
  if (xs.length < 2) return { perWeek: m, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(xs);
  // деньги не бывают отрицательными: нижний край t-интервала на малом окне может уйти ниже нуля
  return { perWeek: m, lo: Math.max(0, ci.lo), hi: ci.hi };
}

/**
 * Свёртка метрик прогона в деньги находок. `windowLen` — длина окна наблюдения (horizon − warmup)
 * в единицах модели: им делятся счётчики (ушедшие с меткой, потери) → «в единицу времени».
 */
export function moneyOfFindings(net: SandboxNet, reps: readonly RunResult[], windowLen: number): MoneyReport | undefined {
  const c = net.costs;
  if (c === undefined || reps.length === 0 || !(windowLen > 0)) return undefined;
  // UX-аудит 06.11: costs может нести только единицу времени — без единой цены денег нет (а не «0 в неделю»)
  const anyPrice = Object.keys(c.waitPerHour ?? {}).length > 0 || c.perLost !== undefined || Object.keys(c.perTag ?? {}).length > 0
    || c.perPreemption !== undefined;
  if (!anyPrice) return undefined;
  const perWeek = c.unitsPerWeek ?? 168;
  const notes: string[] = [];
  const wait = c.waitPerHour ?? {};
  // ревью У12 (LOW): цена «часа» — это цена ЕДИНИЦЫ модельного времени; неделя = unitsPerWeek единиц
  if (c.unitsPerWeek === undefined) notes.push('единица модели принята за час (неделя = 168); если модель в минутах или днях — задайте costs.unitsPerWeek, иначе суммы «в неделю» неверны');
  // ревью У12 (MED): сумма — только очереди СТАНЦИЙ; иначе итог читался бы как полный
  const unpriced = [
    ...((net.rules?.length ?? 0) > 0 ? ['удержание правилами'] : []),
    ...((net.joins?.length ?? 0) > 0 ? ['ожидание на сборке (барьер)'] : []),
    ...((net.transits?.length ?? 0) > 0 ? ['время в пути'] : []),
  ];
  if (unpriced.length > 0) notes.push(`в деньги ожидания входят только очереди шагов; не оценено: ${unpriced.join(', ')}`);
  // Б-371: ветки складывают ожидание одного клиента — сказать прямо (числа те же)
  const par = parallelWaitNote(net);
  if (par !== null && Object.keys(wait).length > 0) notes.push(par);
  // Б-2: ожидание и потери — ОДНА формула (`losses.ts` lossMoneyOfRun), та же, что у экрана денег и отчёта
  const lm = reps.map((r) => lossMoneyOfRun(r, windowLen, { waitPerHour: wait, ...(c.perLost !== undefined ? { perLost: c.perLost } : {}) }));
  // ряд по репликациям у каждой находки; итог — их поэлементная сумма (ДИ суммы ≠ сумма ДИ)
  const series: Array<{ kind: MoneyLine['kind']; subject: string; perRep: number[]; byCause?: MoneyLine['byCause'] }> = [];

  // 1. ожидание по станциям (+ разбивка той же суммы по причинам)
  if (Object.keys(wait).length > 0) {
    const missing = new Set<string>();
    for (const x of lm) for (const k of x.missingClasses) missing.add(k);
    const abandonSplit = lm.some((x) => x.abandonSplit);
    for (const st of reps[0]!.stations) {
      const causeSum: Record<string, number> = {};
      const perRep = reps.map((r, i) => {
        const m = r.stations.find((s) => s.id === st.id);
        if (m === undefined) return 0;
        const money = lm[i]!.byStation.find((s) => s.id === st.id)?.wait ?? 0;
        const w = money * perWeek;
        if (m.waitCause !== undefined) for (const k of CAUSES) causeSum[k] = (causeSum[k] ?? 0) + w * (m.waitCause[k] ?? 0);
        return w;
      });
      const byCause = Object.keys(causeSum).length > 0
        ? Object.fromEntries(CAUSES.map((k) => [k, (causeSum[k] ?? 0) / reps.length]).filter(([, v]) => (v as number) > 0)) as MoneyLine['byCause']
        : undefined;
      series.push({ kind: 'wait', subject: st.id, perRep, ...(byCause !== undefined ? { byCause } : {}) });
    }
    for (const k of missing) notes.push(`у класса «${k}» нет цены часа ожидания (и нет общей «*») — его ожидание не посчитано`);
    if (abandonSplit) notes.push('часть заявок ушла, не дождавшись: их ожидание входит в очередь и разделено по классам пропорционально ожиданию обслуженных (точной доли ушедших по классам движок не ведёт)');
  }

  // 2. пропуск шага (метки пути)
  for (const [tag, price] of Object.entries(c.perTag ?? {})) {
    if (reps[0]!.tagged?.find((t) => t.tag === tag) === undefined) { notes.push(`метка «${tag}» в прогоне не встречается — цена не применена (опечатка или метки нет на рёбрах)`); continue; }
    series.push({ kind: 'tag', subject: tag, perRep: reps.map((r) => price * ((r.tagged?.find((t) => t.tag === tag)?.departed ?? 0) / windowLen) * perWeek) });
  }

  // 3. потери
  if (c.perLost !== undefined) {
    // П6 6.1 / Б-2: одна цифра потерь — из единого источника (базис «все»: отброшены + DLQ + ушли не дождавшись)
    series.push({ kind: 'lost', subject: 'потерянные заявки', perRep: lm.map((x) => x.lost! * perWeek) });
  }

  // 4. П2.4: прерывания — цена одного × прерываний в единицу времени, по шагам (счётчик движка `preemptions`)
  if (c.perPreemption !== undefined) {
    const price = c.perPreemption;
    const ids = reps[0]!.stations.filter((s) => s.preemptions !== undefined).map((s) => s.id);
    if (ids.length === 0) notes.push('цена прерывания задана, но ни один шаг не прерывает (нет preemption) — не применена');
    for (const id of ids) {
      series.push({
        kind: 'preempt', subject: `прерывания на «${id}»`,
        perRep: reps.map((r) => price * ((r.stations.find((s) => s.id === id)?.preemptions ?? 0) / windowLen) * perWeek),
      });
    }
  }

  const lines: MoneyLine[] = series
    .map((x) => ({ kind: x.kind, subject: x.subject, ...band(x.perRep), ...(x.byCause !== undefined ? { byCause: x.byCause } : {}) }))
    .filter((l) => l.perWeek > 0)
    .sort((a, b) => b.perWeek - a.perWeek);
  const perRepTotal = reps.map((_, i) => series.reduce((acc, x) => acc + x.perRep[i]!, 0));
  const avg = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
  const losses = Object.keys(wait).length > 0 || c.perLost !== undefined
    ? {
      wait: avg(lm.map((x) => x.wait * perWeek)),
      lost: c.perLost !== undefined ? avg(lm.map((x) => x.lost! * perWeek)) : null,
      total: avg(lm.map((x) => x.total * perWeek)),
      lostCount: avg(lm.map((x) => x.lostCount)),
    }
    : undefined;
  return { currency: c.currency ?? '', lines, total: band(perRepTotal), notes, ...(losses !== undefined ? { losses } : {}) };
}
