/**
 * Business templates for the Designer: "start from a similar business". Eight archetypes, each with its
 * characteristic mechanics (appointments and no-shows, abandoning the queue, defects and rework, shipping waves,
 * parallel assembly and couriers, long delays and approvals, shifts and presence, checks and approval limits).
 *
 * Time is in hours (the unit is set: 168 units per week). All numbers are EXAMPLES: each is marked "assumed" with
 * the source "пример заготовки" (template example), so that the assumption list says from the first minute what
 * to replace with real data. There are no prices — money is set per customer.
 *
 * Every template goes through the founder's path (test `business-templates.test.ts`): pre-run check → run →
 * "why do they wait" → assumptions → variant → one-page report.
 */
import type { RateProfile } from '@ops/core';
import { SANDBOX_SINK, type SandboxNet, type SandboxStation } from './sandbox.js';
import { setMark, paramValue } from './param-marks.js';

export interface BusinessTemplate {
  id: string;
  /** human-readable name: which business */
  label: string;
  /** one line: what is characteristic about it and what to look at */
  about: string;
  /** when the template fits — which business will recognise itself in it */
  whenFits: string;
  /** when it does NOT fit — what it does not model and what happens if it is used anyway */
  whenNot: string;
  /**
   * What the key mechanics were verified against (a known answer). Required for verified templates (`VERIFIED`);
   * a draft may have it too (the verification exists, but another gate is not passed — see `DRAFT_WHY`).
   * Test: `business-templates-p8.test.ts`.
   */
  checkedBy?: string;
  make: () => SandboxNet;
}

/** Hint for the template button — "what it is", "when it fits", "when it does not" (and what it was verified against, if it was). */
export function templateHint(t: BusinessTemplate): string {
  return [t.about, `Подходит: ${t.whenFits}`, `Не подходит: ${t.whenNot}`, ...(t.checkedBy !== undefined ? [`Сверено: ${t.checkedBy}`] : [])].join('\n');
}

const H = 168; // hours per week
const day = (on: number, off: number, servers: number): { period: number; steps: Array<{ until: number; servers: number }> } => ({
  period: 24, steps: [{ until: on, servers: 0 }, { until: off, servers }, { until: 24, servers: 0 }],
});
/** Arrival profile by hour of day (repeats every 24 h): [until hour, requests per hour]. */
const daily = (steps: Array<[number, number]>): RateProfile => ({ kind: 'piecewise', after: 'repeat', steps: steps.map(([until, rate]) => ({ until, rate })) });
const st = (id: string, label: string, serviceMean: number, servers: number, out: SandboxStation['out'], extra: Partial<SandboxStation> = {}): SandboxStation => ({
  id, label, serviceMean, serviceCv: 1, servers, out, ...extra,
});
const to = (id: string, prob = 1, extra: Partial<SandboxStation['out'][number]> = {}): SandboxStation['out'][number] => ({ to: id, prob, ...extra });

/** Every markable number of the template gets the "assumed" mark with the source "пример заготовки". */
function asExample(net: SandboxNet): SandboxNet {
  let n: SandboxNet = { ...net, costs: { ...(net.costs ?? {}), unitsPerWeek: H } };
  const paths: string[] = [];
  if (n.source.profile === undefined) paths.push('source.lambda', 'source.cv');
  for (const s of n.stations) {
    paths.push(`${s.id}.serviceMean`, `${s.id}.serviceCv`);
    if (s.staffedBy !== 'pool' && s.staffing === undefined) paths.push(`${s.id}.servers`);
    const targets = s.out.map((e) => e.to);
    if (s.out.length >= 2) for (const t of new Set(targets)) if (targets.filter((x) => x === t).length === 1) paths.push(`${s.id}.to.${t}`);
  }
  for (const c of n.source.classes ?? []) paths.push(`class.${c.id}.share`);
  paths.push('costs.unitsPerWeek');
  for (const p of paths) {
    if (paramValue(n, p) === undefined) continue;
    n = setMark(n, p, { tag: 'assumed', sources: [{ kind: 'document', role: 'заготовка', date: '2026-11-11', note: 'пример заготовки — подменить данными клиента' }] });
  }
  return n;
}

const ALL_TEMPLATES: readonly BusinessTemplate[] = [
  {
    id: 'biz-clinic',
    label: 'Запись к специалисту (клиника, салон)',
    about: 'приход по записи с опозданиями, неявки, врачи по сменам — смотрите, сколько ждут после времени записи',
    whenFits: 'клиенты приходят по записи на слот, опаздывают и не приходят; специалисты работают по сменам; визит — один приём',
    whenNot: 'живая очередь без записи (возьмите колл-центр); курс из нескольких визитов; кабинет или прибор, общий для нескольких врачей (совместный ресурс — П2.5)',
    checkedBy: 'матрица «любой бизнес» (законы потока и Литтла) и замки приёмки П1',
    make: () => asExample({
      source: {
        lambda: 2.5, cv: 0.5,
        // appointments only during opening hours (09–20); no scheduled arrivals at night
        profile: daily([[9, 0], [20, 2.5], [24, 0]]),
        appointment: { lateness: { kind: 'empirical', points: [[0, -0.25], [0.5, 0], [0.9, 0.25], [1, 0.75]] } },
      },
      stations: [
        st('REG', 'Регистратура', 0.05, 1, [to('DOC', 0.9), to(SANDBOX_SINK, 0.1, { tag: 'не пришёл / отменил' })]),
        st('DOC', 'Приём специалиста', 0.4, 2, [to('PAY')], { staffing: day(9, 21, 2) }),
        st('PAY', 'Оплата и запись на повтор', 0.05, 1, [to(SANDBOX_SINK)]),
      ],
    }),
  },
  {
    id: 'biz-callcenter',
    label: 'Колл-центр, поддержка',
    about: 'клиенты бросают трубку, не дождавшись; часть обращений возвращается — смотрите долю потерянных и смены',
    whenFits: 'входящие звонки или чаты, клиент уходит, не дождавшись ответа; операторы по сменам; сложное — на вторую линию',
    whenNot: 'исходящий обзвон по базе (поток задаёт план, а не клиенты); оператор ведёт несколько чатов сразу; обращения, которые ждут днями (это бэк-офис — возьмите «Обработку заявок»)',
    checkedBy: 'доля ушедших и очередь у операторов — по Эрлангу A (M/M/c+M) на упрощённой сцене с терпением',
    make: () => asExample({
      source: { lambda: 30, cv: 1, patienceMean: 0.05, profile: daily([[8, 4], [12, 40], [18, 30], [22, 15], [24, 4]]) },
      stations: [
        st('IVR', 'Голосовое меню', 0.01, 50, [to('OP')]),
        st('OP', 'Оператор', 0.1, 4, [to(SANDBOX_SINK, 0.85), to('L2', 0.1), to('OP', 0.05, { tag: 'перезвонил с тем же вопросом' })], { staffing: day(8, 22, 4) }),
        st('L2', 'Вторая линия (сложные)', 0.4, 1, [to(SANDBOX_SINK)], { staffing: day(9, 18, 1) }),
      ],
    }),
  },
  {
    id: 'biz-workshop',
    label: 'Мастерская, производство',
    about: 'брак возвращается на переделку, станки — узкое место, отгрузка партиями — смотрите, где копится незавершёнка',
    whenFits: 'штучные заказы проходят станки по очереди, брак возвращается на переделку, готовое уезжает партиями',
    whenNot: 'конвейер с жёстким тактом; изделие ждёт комплектующие с нескольких участков (это сборка — см. кафе); переналадка станка между видами заказов',
    checkedBy: 'матрица «любой бизнес» (законы потока и Литтла) и замки приёмки П1',
    make: () => asExample({
      source: { lambda: 0.7, cv: 1 },
      stations: [
        st('ORD', 'Приём заказа', 0.1, 1, [to('MAKE')]),
        st('MAKE', 'Изготовление (станки)', 2, 2, [to('QC')]),
        st('QC', 'Контроль качества', 0.2, 1, [to('PACK', 0.85), to('MAKE', 0.15, { tag: 'брак — на переделку' })]),
        st('PACK', 'Упаковка', 0.15, 1, [to('SHIP')]),
      ],
      transits: [{ id: 'SHIP', label: 'Отгрузка партиями', meanTime: 0.5, cv: 0.3, batch: { size: 10, timeout: 24 }, out: [to(SANDBOX_SINK)] }],
    }),
  },
  {
    id: 'biz-warehouse',
    label: 'Склад, фулфилмент',
    about: 'заказы волнами по часам, сборщики из общего пула, машина уходит по расписанию — смотрите, кто не успевает к рейсу',
    whenFits: 'заказы приходят волнами, сборщики из общего пула умеют несколько операций, отгрузка — рейсами по расписанию',
    whenNot: 'узкое место — место хранения, ворота или техника (их здесь нет); приёмка поставок важнее сборки; заказ из разных зон собирают параллельно',
    checkedBy: 'матрица «любой бизнес» (законы потока и Литтла) и замки приёмки П1',
    make: () => asExample({
      source: { lambda: 7.5, cv: 1, profile: daily([[6, 1], [10, 8], [16, 15], [20, 10], [24, 3]]) },
      stations: [
        // no pickers at night, orders wait for the morning — normal for a warehouse, an accepted assumption (L004 names it)
        st('PICK', 'Сборка заказа', 0.12, 1, [to('PACK')], { staffedBy: 'pool', queueUntilShift: 'ночью сборщиков нет — заказы ждут утренней смены, так работает склад' }),
        st('PACK', 'Упаковка', 0.05, 1, [to('TRUCK')], { staffedBy: 'pool' }),
      ],
      transits: [{ id: 'TRUCK', label: 'Машина к перевозчику (раз в 4 ч)', meanTime: 1, cv: 0.2, batch: { period: 4, offset: 2 }, out: [to(SANDBOX_SINK)] }],
      resources: [
        { id: 'p1', label: 'Сборщик 1 (день)', skills: { PICK: 1, PACK: 1 }, staffing: day(8, 20, 1) },
        { id: 'p2', label: 'Сборщик 2 (день)', skills: { PICK: 1, PACK: 1 }, staffing: day(8, 20, 1) },
        { id: 'p3', label: 'Сборщик 3 (вечер)', skills: { PICK: 1, PACK: 1 }, staffing: day(14, 23, 1) },
        { id: 'p4', label: 'Сборщик 4 (день, длинная смена)', skills: { PICK: 1, PACK: 1 }, staffing: day(10, 22, 1) },
      ],
    }),
  },
  {
    id: 'biz-cafe',
    label: 'Кафе с доставкой',
    about: 'пики обеда и ужина, кухня и напитки параллельно, заказ ждёт самую долгую часть, курьер в пути — смотрите время до клиента',
    whenFits: 'заказ делится на части, которые готовят параллельно, и ждёт самую долгую; пики по часам; доставка или выдача',
    whenNot: 'курьеров мало и они — узкое место (здесь курьер — время в пути без очереди); зал со столиками и временем посадки; дарк-китчен на несколько брендов с общей кухней',
    checkedBy: 'сборка «ждёт самую долгую часть» — по формуле E[max] двух экспонент на упрощённой сцене без очередей',
    make: () => asExample({
      source: { lambda: 15, cv: 1, profile: daily([[11, 1], [14, 25], [17, 8], [21, 30], [24, 3]]) },
      stations: [
        st('TAKE', 'Приём заказа', 0.02, 1, [to('SPLIT')]),
        st('KITCHEN', 'Кухня', 0.2, 3, [to('JOIN')]),
        st('BAR', 'Напитки и упаковка', 0.05, 1, [to('JOIN')]),
      ],
      forks: [{ id: 'SPLIT', label: 'Заказ в работу: кухня и напитки', branches: ['KITCHEN', 'BAR'] }],
      joins: [{ id: 'JOIN', label: 'Заказ собран', out: [to('COURIER')] }],
      transits: [{ id: 'COURIER', label: 'Курьер в пути', meanTime: 0.5, cv: 0.4, out: [to(SANDBOX_SINK)] }],
    }),
  },
  {
    id: 'biz-b2b',
    label: 'B2B-продажи и согласования',
    about: 'лиды отваливаются на каждом шаге, КП согласует руководитель, решение — на еженедельной планёрке',
    whenFits: 'длинная воронка на дни и недели, лиды отваливаются на шагах, КП согласует руководитель, решения — на планёрке',
    whenNot: 'розничные продажи потоком за минуты; сделка, где ждут клиента, а не своих людей (ожидание клиента здесь не моделируется); сезонность сделок',
    make: () => asExample({
      source: { lambda: 0.3, cv: 1 },
      stations: [
        st('QUAL', 'Квалификация лида', 0.5, 1, [to('PROP', 0.4), to(SANDBOX_SINK, 0.6, { tag: 'не наш клиент' })], { staffedBy: 'pool' }),
        st('PROP', 'Подготовка КП', 3, 1, [to('NEG')], { staffedBy: 'pool', approval: { share: 0.7, by: 'head', mean: 0.5 } }),
        st('NEG', 'Переговоры', 2, 1, [to('SIGN', 0.5), to(SANDBOX_SINK, 0.5, { tag: 'отказ клиента' })], { staffedBy: 'pool', meeting: { share: 0.3, period: H, at: 10, mean: 1 } }),
        st('SIGN', 'Договор', 1, 1, [to(SANDBOX_SINK)], { staffedBy: 'pool' }),
      ],
      resources: [
        { id: 'm1', label: 'Менеджер 1', skills: { QUAL: 1, PROP: 1, NEG: 1, SIGN: 1 }, staffing: day(9, 18, 1) },
        { id: 'm2', label: 'Менеджер 2', skills: { QUAL: 1, PROP: 1, NEG: 1, SIGN: 1 }, staffing: day(9, 18, 1) },
        { id: 'head', label: 'Руководитель продаж', skills: { NEG: 1 }, staffing: day(10, 19, 1) },
      ],
    }),
  },
  {
    id: 'biz-bank',
    label: 'Обработка заявок (банк, страхование)',
    about: 'простые заявки проходят скоринг сами, сложные — ручная проверка и одобрение руководителя по лимиту',
    whenFits: 'заявки разных типов идут разным маршрутом: простые одобряет скоринг, сложные — человек, крупные — руководитель по лимиту',
    whenNot: 'заявка ждёт документов от клиента днями (ожидание клиента здесь не моделируется); проверку делают двое одновременно (совместный ресурс — П2.5)',
    checkedBy: 'маршрут по классам: доля заявок на ручной проверке = 0.7·0.4 + 0.3·1 = 0.58 — биномиальная сверка по прогону',
    make: () => asExample({
      source: {
        // with 6 per hour round the clock and manual review only 9–18 the queue grew without bound (daily ρ ≈ 1.6)
        lambda: 2.5, cv: 1,
        classes: [{ id: 'простая', share: 0.7, priority: 2 }, { id: 'сложная', share: 0.3, priority: 1 }],
      },
      stations: [
        // routing by class — class shares on the edge (`probByClass`), not three edges with class lists (which gave
        // Σprob = 2: two edges to MANUAL with shares 0.4 and 1). The overall `prob` is the class-share mix (0.7·0.6 = 0.42).
        st('SCORE', 'Автоматический скоринг', 0.01, 20, [
          to(SANDBOX_SINK, 0.42, { probByClass: { 'простая': 0.6, 'сложная': 0 }, tag: 'одобрено автоматически' }),
          to('MANUAL', 0.58, { probByClass: { 'простая': 0.4, 'сложная': 1 } }),
        ]),
        // no analysts in the evening and at night, requests wait for the morning — normal for a bank, an accepted assumption
        st('MANUAL', 'Ручная проверка', 0.5, 1, [to('DECIDE')], { staffedBy: 'pool', approval: { share: 0.3, by: 'chief', mean: 0.25 }, queueUntilShift: 'вечером и ночью аналитиков нет — заявки на ручную проверку ждут утра, так работает банк' }),
        st('DECIDE', 'Решение и уведомление', 0.05, 1, [to(SANDBOX_SINK, 0.8), to(SANDBOX_SINK, 0.2, { tag: 'отказ' })]),
      ],
      resources: [
        { id: 'a1', label: 'Аналитик 1', skills: { MANUAL: 1 }, staffing: day(9, 18, 1) },
        { id: 'a2', label: 'Аналитик 2', skills: { MANUAL: 1 }, staffing: day(9, 18, 1) },
        { id: 'chief', label: 'Руководитель отдела', skills: { MANUAL: 1 }, staffing: day(10, 18, 1) },
      ],
    }),
  },
  {
    id: 'biz-autoservice',
    label: 'Автосервис с подъёмниками',
    about: 'машины по записи днём, диагностика решает маршрут, подъёмники — узкое место, после ремонта — мойка и выдача; машина может остаться на ночь',
    whenFits: 'машины приезжают днём, диагностика решает, нужен ли ремонт; ремонт — на подъёмнике; часть машин после ремонта перепроверяют; в конце — мойка и выдача',
    whenNot: 'не хватает именно ПАРЫ «мастер + подъёмник» (здесь подъёмник с мастером — один прибор шага; совместные ресурсы — П2.5); машина днями ждёт запчасти; кузовной цех с покраской и сушкой',
    // ⚠ "Repair on the lift" needs TWO resources at once — a free lift AND a free mechanic. Joint resources are not
    // supported yet, so a lift with its mechanic is one server of step LIFT (servers = number of lifts). Once joint
    // resources exist, move LIFT onto one and recompute this template's hash lock.
    make: () => asExample({
      source: { lambda: 1.5, cv: 0.7, profile: daily([[8, 0], [19, 1.5], [24, 0]]) },
      stations: [
        st('RECV', 'Приёмка машины', 0.15, 1, [to('DIAG', 0.9), to(SANDBOX_SINK, 0.1, { tag: 'не приехал / отменил' })], { staffing: day(8, 20, 1) }),
        st('DIAG', 'Диагностика', 0.5, 2, [to('LIFT', 0.75), to('WASH', 0.2, { tag: 'ремонт не нужен' }), to(SANDBOX_SINK, 0.05, { tag: 'отказался от ремонта' })], { staffing: day(8, 20, 2) }),
        st('LIFT', 'Ремонт на подъёмнике', 2, 3, [to('WASH', 0.9), to('DIAG', 0.1, { tag: 'перепроверка после ремонта' })], { serviceCv: 0.8, staffing: day(8, 20, 3) }),
        st('WASH', 'Мойка и выдача', 0.3, 1, [to(SANDBOX_SINK)], { staffing: day(8, 21, 1) }),
      ],
    }),
  },
];

/**
 * The first three templates are the most dissimilar businesses — appointments with a specialist, a workshop, a
 * warehouse. Verified templates are shown at start; the others wait for verification (`DRAFT_TEMPLATES`, not
 * shown on screen).
 *
 * "Verified" = checked against a known answer (`checkedBy`) + the founder's-path test + the "5 seeds" precision
 * lock (`precision.test.ts`). The cafe passed everything and is verified. The bank is verified like the workshop:
 * ±1% precision is reached at the lock's ceiling (the bank uses the slow lock 800 / 80M, `pnpm test:slow`; it is
 * not part of the "× 5 seeds" lock at the product ceiling of 200). The call centre passed verification but not
 * the precision lock (reason in `DRAFT_WHY`), so it is still a draft.
 */
const VERIFIED = ['biz-clinic', 'biz-workshop', 'biz-warehouse', 'biz-cafe', 'biz-bank'];
/** Why a draft is not verified yet — one line, for the report and the next step. */
export const DRAFT_WHY: Readonly<Record<string, string>> = {
  'biz-callcenter': 'прогон стора по умолчанию отказывает по бюджету событий (~1,3 млн событий на повтор) — замок точности не запускается (Б-74)',
  'biz-b2b': 'нет сверки по известному ответу: согласования и планёрки без простой формулы (Б-73)',
  'biz-autoservice': 'подъёмник и мастер должны быть парой — ждёт совместных ресурсов П2.5 (Б-71); сверки нет',
};
export const BUSINESS_TEMPLATES: readonly BusinessTemplate[] = ALL_TEMPLATES.filter((t) => VERIFIED.includes(t.id));
export const DRAFT_TEMPLATES: readonly BusinessTemplate[] = ALL_TEMPLATES.filter((t) => !VERIFIED.includes(t.id));
