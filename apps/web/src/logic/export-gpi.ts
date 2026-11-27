/**
 * ВЫГРУЗКА В GPI: патч по id, слияние, отчёт о том, чего в патче НЕТ.
 *
 * Шаг 5 связки (решения владельца 2026-08-11/12). Три вещи заданы решением, а
 * не выбраны здесь:
 *
 *  1. **Патч, а не замена узла.** Стоимость и срок ПОСТРОЙКИ ведутся в GPI и
 *     обязаны пережить загрузку модели. Файл несёт ТОЛЬКО поля конструктора;
 *     слияние по id делает либо GPI при импорте, либо `mergeGpiBuilds` здесь
 *     (запасной путь, если правка GPI ещё не доехала).
 *  2. **МЕТРИКИ — ТОЛЬКО С КАЛИБРОВКОЙ (шаг 4).** У GPI единицы жёсткие и
 *     реальные — мин/операция, шт/мес, %, ч/мес, ₾/мес (`app.js:3048`), а время
 *     конструктора БЕЗРАЗМЕРНО. Поэтому числа уезжают ровно тогда, когда человек
 *     ввёл калибровку («сколько минут в единице модели», «сколько часов в
 *     месяце») и есть свежий прогон; иначе поле остаётся строкой
 *     `'not-exported'`, чтобы принимающая сторона не гадала, «нули это или
 *     пусто». Считает всё `gpi-metrics.ts` — здесь метрики только едут.
 *  3. **GPI не считает ничего.** Поэтому всё, что мы не отдали, обязано
 *     остаться пустым у него, а не быть выведенным на месте.
 *
 * 🔴 ГЛАВНАЯ ТРУДНОСТЬ — МОДЕЛИ РАЗНЫЕ. У конструктора связь это МАРШРУТ
 * заявки, и циклы (возврат на доработку, повтор) нормальны. У GPI `requires` —
 * DAG ПОСТРОЙКИ, и цикл отвергается 400-й (`server.mjs:449-463`,
 * `validateBuilds`). Значит перевод обязан снять обратные дуги — и НАЗВАТЬ
 * каждую снятую вслух (`droppedBackEdges`). Молчаливое снятие превратило бы
 * «на доработку возвращается 20%» в «доработки не существует».
 */
import type { SandboxNet } from './sandbox.js';
import { SANDBOX_SINK, SANDBOX_SRC, SANDBOX_DLQ, sourceRoute } from './sandbox.js';
import { BUSINESS_TEXT_FIELDS, businessNodeIds, netReadiness } from './business-info.js';
import { GPI_SLOT_LABEL, type GpiMetricsPayload } from './gpi-metrics.js';
import { dedupeById } from './import-config.js';

export const GPI_PATCH_KIND = 'ops-architect/gpi-patch';
export const GPI_PATCH_VERSION = 1;

/**
 * Ветки GPI — ЗАКРЫТЫЙ список (`app.js:326`).
 *
 * Зачем копия здесь. `normalizeRoadmapBuild` принимает `branch` ТОЛЬКО из этого
 * списка, а всё прочее молча заменяет на `system` (`app.js:625`). Свободный
 * текст «Логистика» приехал бы на карту как «Система» — узел на месте, ветка
 * чужая, и никто не узнает. Поэтому направление выбирается из словаря, а
 * несловарное значение объявляется предупреждением ДО выгрузки.
 */
export const GPI_BRANCHES: ReadonlyArray<{ id: string; name: string }> = [
  { id: 'product', name: 'Продукт' },
  { id: 'marketing', name: 'Маркетинг' },
  { id: 'client', name: 'Клиент' },
  { id: 'system', name: 'Система' },
  { id: 'team', name: 'Команда' },
  { id: 'management', name: 'Управление' },
];

/** Узел патча: только поля, которые ведёт конструктор. Отсутствующее поле = «не трогать». */
export interface GpiPatchNode {
  id: string;
  title?: string;
  branch?: string;
  outcome?: string;
  deliverable?: string;
  acceptance?: string;
  clientVisible?: boolean;
  /** DAG постройки: из кого поток приходит. Обратные дуги сняты и перечислены в патче. */
  requires: string[];
}

export interface GpiBackEdge {
  from: string;
  to: string;
  /** доля потока по этому ребру — чтобы «20% на доработку» не потерялось как факт */
  prob: number;
}

export interface GpiPatch {
  kind: typeof GPI_PATCH_KIND;
  version: typeof GPI_PATCH_VERSION;
  /**
   * Шаг 4: либо замер узлов с провенансом, либо строка `'not-exported'`.
   *
   * Строка, а не отсутствие поля и не пустой объект: «метрик нет» обязано
   * читаться однозначно, иначе принимающая сторона гадает между «нули» и
   * «пусто». Старый GPI поле игнорирует, новый — различает тип.
   */
  metrics: 'not-exported' | GpiMetricsPayload;
  /** чем и из чего собран патч — провенанс без чисел замера */
  source: {
    tool: 'ops-architect';
    /** какие узлы модели попали в патч (станции; дороги и служебные — сквозные) */
    nodeKinds: ReadonlyArray<'station'>;
  };
  /**
   * 🔴 ПОЛЕ НАЗЫВАЕТСЯ `builds`, А НЕ `nodes` — НАЙДЕНО ЖИВЫМ КРУГОМ.
   *
   * У GPI `importTree` берёт `payload.nodes` за ДЕРЕВО ТЕХНОЛОГИЙ и заменяет им
   * всё дерево целиком. Патч с ключом `nodes` он молча принял и написал
   * «Импортировано 2 функций»: два операционных узла стёрли 83 функции. Ни
   * один юнит-тест этого поймать не мог — дефект живёт НА СТЫКЕ, в чужом коде.
   * С `builds` старый GPI честно отвечает «В файле нет массива nodes».
   */
  builds: GpiPatchNode[];
  /**
   * Циклы маршрута, снятые ради DAG GPI. НЕ мусор: это физика, которой на карте
   * постройки места нет, и она обязана остаться в файле как факт.
   */
  droppedBackEdges: GpiBackEdge[];
}

/**
 * СПРАВОЧНИК НАПРАВЛЕНИЙ КОНКРЕТНОГО ТЕНАНТА — из выгрузки GPI.
 *
 * 🔴 ЗАМЕР, А НЕ ДОГАДКА (шаг «граница branch»). Шесть веток выше — это ДЕФОЛТ
 * GPI, и он верен ровно до первого тенанта со своими доменами: `applyServerState`
 * заменяет справочник целиком (`app.js:901-912`), а `normalizeRoadmapBuild`
 * подставляет `system` любой незнакомой ветке (`app.js:626`).
 *
 * Цена ошибки не «узел не в той колонке», а запертый редактор доменов: `system`
 * подставляется ДАЖЕ ЕСЛИ такого домена у тенанта нет, и тогда узел ссылается на
 * несуществующий домен. Сервер отвечает 409 «Нельзя убрать домен, на который
 * ссылаются ноды дерева» (`server.mjs:1748`) — причём, по замеру ревью, НА ЛЮБОЕ
 * сохранение доменов, даже когда их не меняли.
 *
 * ⚠ ФОРМУЛИРОВКА ИСПРАВЛЕНА ПО РЕВЬЮ. Первая редакция утверждала «чинится это уже
 * не в GPI, а правкой узлов» — ОПРОВЕРГНУТО замером: у НОВОЙ строки редактора
 * доменов поле id редактируемо (`app.js:4152`, `readonly` только у существующих),
 * поэтому добавление домена `system` разблокирует сохранение. Цена другая: у
 * клиента навсегда появляется домен «Система», которого в его бизнесе нет.
 */
export interface GpiDomain { id: string; name: string; color?: string }

/**
 * Домены тенанта из ЛЮБОЙ его выгрузки.
 *
 * 🔴 НАЙДЕНО РЕВЬЮ (HIGH): читался только корневой `domains` — это формат
 * `state.json` сервера. А кнопка «Экспорт JSON» в самом GPI кладёт справочник в
 * `roadmap.branches` (`app.js:5231`), и её файл — именно то, что человек скачает
 * руками. Получалось: узлы из файла читаются (`readGpiBuilds` этот формат знает),
 * человек видит «✅ Слито», а справочник молча остаётся дефолтным — вместе с ним
 * исчезают и предупреждение про чужую ветку, и ⛔ про 409.
 */
export function readGpiDomains(raw: unknown): GpiDomain[] | null {
  return readGpiDomainsReport(raw).domains;
}

/**
 * «Всё или ничего» → локально (01.10): один домен без id раньше давал `null` для ВСЕХ — и МОЛЧА брался дефолтный
 * справочник. Теперь битый домен отброшен и назван (`dropped` — номера записей), годные — справочник тенанта.
 */
export function readGpiDomainsReport(raw: unknown): { domains: GpiDomain[] | null; dropped: string[] } {
  const dropped: string[] = [];
  const pick = (v: unknown, where: string): GpiDomain[] | null => {
    if (!Array.isArray(v) || v.length === 0) return null;
    const out: GpiDomain[] = [];
    v.forEach((d, i) => {
      const id = d !== null && typeof d === 'object' ? (d as { id?: unknown }).id : undefined;
      if (typeof id !== 'string' || id === '') { dropped.push(`${where}[${i}]: нет строкового id — домен отброшен`); return; }
      const { name, color } = d as { name?: unknown; color?: unknown };
      out.push({
        id,
        name: typeof name === 'string' && name !== '' ? name : id,
        ...(typeof color === 'string' && color !== '' ? { color } : {}),
      });
    });
    return out.length > 0 ? out : null;
  };
  if (raw === null || typeof raw !== 'object') return { domains: null, dropped };
  const obj = raw as Record<string, unknown>;
  // 1) state.json сервера: домены в корне (пустой массив = «тенант на дефолте»)
  const fromState = pick(obj['domains'], 'domains');
  if (fromState !== null) return { domains: fromState, dropped };
  // 2) выгрузка кнопкой из UI GPI: те же домены лежат в roadmap.branches
  const rm = obj['roadmap'];
  const fromExport = rm !== null && typeof rm === 'object' ? pick((rm as Record<string, unknown>)['branches'], 'roadmap.branches') : null;
  return { domains: fromExport, dropped };
}

/**
 * Домены, которые GPI ОТБРОСИТ: он берёт только записи с непустыми `id`, `name` и
 * `color` (`app.js:903`). Наш разбор мягче — значит справочник, который мы считаем
 * тенантским, у него может не примениться вовсе, и предупреждения описывали бы
 * словарь, которого нет.
 */
export function domainsGpiWillDrop(domains: GpiDomain[] | null | undefined): string[] {
  return (domains ?? []).filter((d) => d.color === undefined || d.color === '').map((d) => d.id);
}

/**
 * 🔴 ЛОВУШКА ПУСТОЙ КАРТЫ (найдена ревью как BLOCKER стыка).
 *
 * У GPI карта живёт ещё и в localStorage браузера, а `hydrateRoadmap` берёт
 * ДЕФОЛТНОЕ дерево (83 узла), когда своего нет (`app.js:658-664`). Если у тенанта
 * карта на сервере пуста, `applyServerState` её не перебивает — и первый же наш
 * импорт сохраняет на сервер ВСЁ, что лежало в памяти вкладки: наши узлы ПЛЮС
 * чужие 83. У тенанта со своими доменами они мгновенно становятся сиротами
 * (`branch: system`), запирая редактор доменов.
 *
 * Дефект чужой, но триггерит его наш файл — значит предупредить обязаны мы.
 * Признак виден прямо в выгрузке: пустой `roadmap`.
 */
export function tenantHasNoMap(raw: unknown): boolean {
  if (raw === null || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  const direct = obj['roadmap'];
  if (Array.isArray(direct)) return direct.length === 0;
  if (direct !== null && typeof direct === 'object') {
    const builds = (direct as Record<string, unknown>)['builds'];
    if (Array.isArray(builds)) return builds.length === 0;
  }
  return false;
}

/** Ветки, действующие для ЭТОЙ выгрузки: домены тенанта, если они есть, иначе дефолт GPI. */
export function branchesFor(domains: GpiDomain[] | null | undefined): ReadonlyArray<GpiDomain> {
  return domains ?? GPI_BRANCHES;
}

/** Id, который GPI сохранит без изменений: он режет всё вне `[A-Za-z0-9_-]` и обрезает до 60 (`server.mjs:1750`). */
export function idSurvivesGpi(id: string): boolean {
  return id.length > 0 && id.length <= 60 && /^[A-Za-z0-9_-]+$/.test(id);
}

/** Прямые преемники узла в графе маршрутов — служебные узлы «проходятся насквозь». */
function businessSuccessors(net: SandboxNet, bizIds: Set<string>): Map<string, Array<{ to: string; prob: number }>> {
  const outOf = (id: string): Array<{ to: string; prob: number }> => {
    if (id === SANDBOX_SRC) return [{ to: sourceRoute(net), prob: 1 }];
    const st = net.stations.find((s) => s.id === id);
    if (st) return st.out.map((e) => ({ to: e.to, prob: e.prob }));
    const tr = (net.transits ?? []).find((t) => t.id === id);
    if (tr) return tr.out.map((e) => ({ to: e.to, prob: e.prob }));
    const jn = (net.joins ?? []).find((j) => j.id === id);
    if (jn) return jn.out.map((e) => ({ to: e.to, prob: e.prob }));
    const fk = (net.forks ?? []).find((f) => f.id === id);
    // у барьера-развилки ветви равноправны: заявка уходит во ВСЕ (AND), не в одну
    if (fk) return fk.branches.map((b) => ({ to: b, prob: 1 }));
    return [];
  };

  /** от узла — до ближайших БИЗНЕС-узлов, проходя служебные насквозь */
  const reach = (from: string): Array<{ to: string; prob: number }> => {
    const acc: Array<{ to: string; prob: number }> = [];
    const seen = new Set<string>([from]);
    const stack: Array<{ id: string; prob: number }> = outOf(from).map((e) => ({ id: e.to, prob: e.prob }));
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur.id === SANDBOX_SINK || cur.id === SANDBOX_DLQ) continue;
      if (bizIds.has(cur.id)) {
        acc.push({ to: cur.id, prob: cur.prob });
        continue;
      }
      // служебный узел: идём дальше, но каждый посещаем один раз — иначе цикл
      // из одних барьеров крутил бы обход вечно
      if (seen.has(cur.id)) continue;
      seen.add(cur.id);
      for (const e of outOf(cur.id)) stack.push({ id: e.to, prob: cur.prob * e.prob });
    }
    return acc;
  };

  const map = new Map<string, Array<{ to: string; prob: number }>>();
  for (const id of [SANDBOX_SRC, ...bizIds]) map.set(id, reach(id));
  return map;
}

/**
 * Разложить граф маршрутов на DAG + снятые обратные дуги.
 *
 * Обход в глубину от входа сети, ребро в СЕРЫЙ узел (тот, что сейчас на стеке) —
 * обратное: именно оно замыкает цикл. Порядок обхода детерминирован порядком
 * станций в модели, иначе один и тот же файл выгружался бы по-разному.
 */
export function splitCycles(net: SandboxNet): { edges: Array<{ from: string; to: string; prob: number }>; back: GpiBackEdge[] } {
  const bizIds = businessNodeIds(net);
  const succ = businessSuccessors(net, bizIds);
  const entry = succ.get(SANDBOX_SRC) ?? [];

  const WHITE = 0, GREY = 1, BLACK = 2;
  const color = new Map<string, number>([...bizIds].map((id) => [id, WHITE]));
  const edges: Array<{ from: string; to: string; prob: number }> = [];
  const back: GpiBackEdge[] = [];

  const visit = (id: string): void => {
    color.set(id, GREY);
    for (const e of succ.get(id) ?? []) {
      if (!bizIds.has(e.to)) continue;
      if (color.get(e.to) === GREY) {
        back.push({ from: id, to: e.to, prob: e.prob });
        continue;
      }
      edges.push({ from: id, to: e.to, prob: e.prob });
      if (color.get(e.to) === WHITE) visit(e.to);
    }
    color.set(id, BLACK);
  };

  for (const e of entry) if (bizIds.has(e.to) && color.get(e.to) === WHITE) visit(e.to);
  // узлы, до которых поток не доходит (отдельная ветка, забытый кусок) — тоже в
  // патч: карта обязана показать их, а не потерять
  for (const id of bizIds) if (color.get(id) === WHITE) visit(id);
  return { edges, back };
}

/**
 * Собрать патч. Чистая функция: одна и та же сеть — один и тот же файл.
 *
 * `metrics` приходит ГОТОВЫМ (`buildGpiMetrics`) или не приходит вовсе: считать
 * числа здесь значило бы иметь два места, где рождается одна величина.
 */
export function buildGpiPatch(net: SandboxNet, metrics?: GpiMetricsPayload): GpiPatch {
  const { edges, back } = splitCycles(net);
  // только станции: дорога — сквозной узел (см. `businessNodeIds`), её связь
  // сохраняется схлопыванием `S1 → ROAD → S2` в `S2 requires S1`
  const ids = net.stations.map((s) => s.id);

  const nodes: GpiPatchNode[] = ids.map((id) => {
    const info = net.business?.[id];
    const requires = [...new Set(edges.filter((e) => e.to === id).map((e) => e.from))];
    const node: GpiPatchNode = { id, requires };
    for (const key of BUSINESS_TEXT_FIELDS) {
      const v = info?.[key];
      /*
       * `trim()` НА ВЫХОДЕ, а не только на вводе (находка ревью). Свои правки
       * подрезает `setBusinessInfo`, но описание приезжает и чужим файлом:
       * `parseBusiness` принимает `'  client  '` и `''` как есть. Без подрезки
       * здесь пустая строка уезжала бы в файл значением, а «  client  » ловил
       * ложное предупреждение «направление вне словаря».
       */
      if (typeof v !== 'string') continue;
      const t = v.trim();
      if (t !== '') node[key] = t;
    }
    if (info?.clientVisible !== undefined) node.clientVisible = info.clientVisible;
    return node;
  });

  return {
    kind: GPI_PATCH_KIND,
    version: GPI_PATCH_VERSION,
    metrics: metrics ?? 'not-exported',
    source: { tool: 'ops-architect', nodeKinds: ['station'] },
    builds: nodes,
    droppedBackEdges: back,
  };
}

/**
 * Что принимающая сторона НЕ узнает из патча и что подставит сама.
 *
 * Возвращается список строк, а не «ок/не ок»: перед выгрузкой нужно решение
 * человека, а решение принимается по именам и числам, не по светофору.
 */
export function gpiExportWarnings(net: SandboxNet, metrics?: GpiMetricsPayload, domains?: GpiDomain[] | null): string[] {
  const out: string[] = [];
  const r = netReadiness(net);
  const patch = buildGpiPatch(net, metrics);

  if (r.ghosts.length > 0) {
    out.push(`⛔ описание без узла в сети: ${r.ghosts.join(', ')} — уедет на карту узлом, которого в модели нет`);
  }
  if (r.emptyNodes.length > 0) {
    out.push(
      `⚠ без единого описания ${r.emptyNodes.length} из ${r.nodes.length}: ${r.emptyNodes.join(', ')} — GPI подставит «Новая функция», stage 0, стоимость 0`,
    );
  }
  /*
   * 🔴 ЗАМЕР ЖИВЫМ КРУГОМ, а не догадка. Первая редакция обещала, что незаполненное
   * GPI «подставит умолчанием». Загрузка реального патча ответила
   * «Импорт не выполнен: F84: нет законченного результата»: `validateBuilds`
   * (`app.js:1442`) требует НЕПУСТОЙ `outcome` и отвергает ВЕСЬ файл, а не один
   * узел. Разница принципиальная: «узел приедет бледным» и «не приедет ничего» —
   * это разные решения человека перед кнопкой.
   */
  const noOutcome = patch.builds.filter((n) => n.outcome === undefined).map((n) => n.id);
  if (noOutcome.length > 0) {
    out.push(
      `⛔ без «Результата»: ${noOutcome.join(', ')} — GPI ОТКЛОНИТ загрузку ЦЕЛИКОМ («нет законченного результата»), а не подставит умолчание`,
    );
  }
  const noTitle = patch.builds.filter((n) => n.title === undefined).map((n) => n.id);
  if (noTitle.length > 0) {
    out.push(`⚠ без названия: ${noTitle.join(', ')} — на карте станут «Новая функция»`);
  }
  const noAcceptance = patch.builds.filter((n) => n.acceptance === undefined).map((n) => n.id);
  if (noAcceptance.length > 0) {
    out.push(
      `⚠ без приёмки: ${noAcceptance.join(', ')} — GPI подставит ШАБЛОН (ваш «Результат» + «Пройден рабочий сценарий без ручных обходов» + «Есть инструкция и ответственный»), и он будет выглядеть как ваш критерий`,
    );
  }
  // «Что сдаётся» экран раньше не называл вовсе — а GPI тоже подставляет за нас
  // (`app.js:639`), и подставленное неотличимо от написанного человеком
  const noDeliverable = patch.builds.filter((n) => n.deliverable === undefined).map((n) => n.id);
  if (noDeliverable.length > 0) {
    out.push(
      `⚠ без «Что сдаётся»: ${noDeliverable.join(', ')} — GPI подставит ШАБЛОН («Рабочая функция «…» с документацией и передачей ответственному»)`,
    );
  }
  const roads = (net.transits ?? []).map((t) => t.id);
  if (roads.length > 0) {
    out.push(
      `ℹ дороги (${roads.join(', ')}) на карту НЕ едут: описать их пока негде, поэтому они схлопнуты — связь через дорогу сохранена в зависимостях соседей`,
    );
  }
  /*
   * Справочник направлений берётся у ТЕНАНТА, если его выгрузка загружена: шесть
   * дефолтных веток верны только для тенанта без своих доменов (`app.js:901-912`).
   */
  const branches = branchesFor(domains);
  const known = new Set(branches.map((b) => b.id));
  const scope = domains === null || domains === undefined ? 'дефолтного словаря GPI' : 'словаря этого тенанта';
  const alien = patch.builds.filter((n) => n.branch !== undefined && !known.has(n.branch));
  if (alien.length > 0) {
    out.push(
      `⚠ направление вне ${scope} у ${alien.map((n) => `${n.id}→«${n.branch!}»`).join(', ')} — GPI молча заменит его на «system»`,
    );
    /*
     * 🔴 И ЭТО НЕ КОСМЕТИКА. Подстановка идёт в `system` БЕЗУСЛОВНО — даже если
     * такого домена у тенанта нет. Тогда узел ссылается на несуществующий домен, и
     * редактор доменов в GPI начинает отвечать 409 «Нельзя убрать домен, на который
     * ссылаются ноды дерева» (`server.mjs:1748`): чинить придётся уже не там.
     */
    if (!known.has('system')) {
      out.push(
        `⛔ у этого тенанта НЕТ домена «system», а GPI подставит именно его — узлы станут ссылаться на несуществующее направление, и редактор доменов начнёт отвечать 409 «нельзя убрать домен, на который ссылаются ноды» ПРИ ЛЮБОМ сохранении, даже без правок. Разблокировать можно в самом GPI: добавить домен с id «system» — ценой лишнего направления у клиента`,
      );
    }
  }
  const noBranch = patch.builds.filter((n) => n.branch === undefined).map((n) => n.id);
  if (noBranch.length > 0) {
    /*
     * 🔴 РЕВЬЮ (MED): раньше строка печаталась ТОЛЬКО когда у тенанта нет `system`.
     * Но и при его наличии узел без направления уезжает в «Систему» БЕСШУМНО — на
     * карте бизнеса это чужая колонка, и человек об этом узнавал только из
     * инспектора, если открывал именно тот узел.
     */
    out.push(
      known.has('system')
        ? `⚠ без направления: ${noBranch.join(', ')} — GPI отправит их в «system»; на карте бизнеса это отдельная колонка, а не «не задано»`
        : `⛔ без направления: ${noBranch.join(', ')} — GPI подставит «system», которого у этого тенанта нет (тот же 409 в редакторе доменов)`,
    );
  }
  /*
   * 🔴 РЕВЬЮ: домены, которые GPI ОТБРОСИТ. Он требует непустой `color`
   * (`app.js:903`); отбросив хотя бы один, он оставляет ДЕФОЛТНУЮ шестёрку целиком.
   * Тогда все предупреждения выше описывали бы справочник, которого у него нет.
   */
  const dropped = domainsGpiWillDrop(domains);
  if (dropped.length > 0) {
    out.push(
      `⛔ у направлений ${dropped.join(', ')} в файле нет цвета — GPI такие записи отбрасывает и работает с ДЕФОЛТНЫМИ шестью ветками; проверять выгрузку тенанта надо заново`,
    );
  }
  const badIds = patch.builds.filter((n) => !idSurvivesGpi(n.id)).map((n) => n.id);
  if (badIds.length > 0) {
    out.push(`⛔ id не переживёт GPI (он режет всё, кроме латиницы, цифр, «_» и «-»): ${badIds.join(', ')}`);
    /*
     * 🔴 ЗАМЕР ЧУЖОГО КОДА, а не общее опасение. Сам узел карты GPI сохранится
     * с ЛЮБЫМ id (`normalizeRoadmapBuild` его не режет), а ручка метрик режет:
     * `server.mjs:1750` санитайзит id к `[A-Za-z0-9_-]` и обрезает до 60. То
     * есть узел «S 1» ляжет как «S 1», а его ЧИСЛА уедут на «S1» — либо в
     * чужой узел, либо в 404 «узел не найден в матрице». Пока метрик не было,
     * это стоило кривого id; с метриками — это молча перепутанные числа на
     * карте руководителя.
     */
    if (typeof patch.metrics !== 'string') {
      out.push(
        `⛔ ЧИСЛА УЕДУТ НЕ ТУДА: ручка метрик GPI режет id к латинице/цифрам/«_»/«-» (${badIds.join(', ')}), а сам узел сохраняется как есть — метрики попадут в ДРУГОЙ узел или будут отвергнуты`,
      );
    }
  }
  if (patch.droppedBackEdges.length > 0) {
    out.push(
      `ℹ снято ради DAG (у GPI циклы запрещены): ${patch.droppedBackEdges
        .map((e) => `${e.from}→${e.to} (${Math.round(e.prob * 100)}%)`)
        .join(', ')} — возвраты остались в файле фактом, но на карту постройки не попадут`,
    );
  }
  if (typeof patch.metrics === 'string') {
    out.push(
      'ℹ метрики узлов НЕ выгружаются: нужен свежий прогон и калибровка («сколько минут в единице модели», «сколько часов в месяце») — время модели безразмерно, а у GPI единицы реальные',
    );
  } else {
    const m = patch.metrics;
    out.push(
      `ℹ числа уедут в слот «${GPI_SLOT_LABEL[m.slot]}» — второй слот GPI не тронется (это «было → стало», а не два прогона одного состояния)`,
    );
    // кап чужой ручки: 501-й узел с метриками отвергается 409-й (`server.mjs:1768`)
    const count = Object.keys(m.byNode).length;
    if (count > 500) {
      out.push(`⛔ узлов с метриками ${count}: GPI держит не более 500 (лишние получат отказ «достигнут лимит узлов с метриками»)`);
    }
    for (const line of m.notMeasured) out.push(`ℹ ${line}`);
  }
  return out;
}

/** Узел карты GPI в том виде, в каком он лежит у него (нам важны только id и наши поля). */
export interface GpiBuildLike {
  id: string;
  [key: string]: unknown;
}

export interface MergeReport {
  builds: GpiBuildLike[];
  /** владелец 01.10: id, повторённые в файле GPI ОДИНАКОВЫМИ узлами, — схлопнуты в один (без потерь) */
  collapsed: string[];
  updated: string[];
  added: string[];
  /** узлы GPI, которых нет в модели: ОСТАЮТСЯ как есть — патч не является полной картиной */
  untouched: string[];
  /** поля GPI, которые патч не трогает никогда */
  preservedFields: string[];
  /**
   * 🔴 Пары «зависимость с БОЛЕЕ ПОЗДНЕГО этапа» — GPI отвергнет такой файл
   * целиком (`validateBuilds`: `requirement.stage > build.stage`).
   *
   * Найдено ревью: план называл это «пока не встречается», и это было неверно.
   * Наши узлы приезжают со `stage 0`, а совпавший по id узел GPI сохраняет свой
   * (скажем, 3) — и как только он становится чьей-то зависимостью, файл
   * отвергается. Слияние держит `existing` в руках и обязано сказать об этом
   * ДО того, как человек увидит «✅ Слито».
   */
  stageConflicts: Array<{ node: string; requires: string; nodeStage: number; requiresStage: number }>;
  /**
   * Шаг 4: слот, в который патч НЕСЁТ числа, — если несёт.
   *
   * Слияние здесь работает с картой узлов (`roadmap`), а метрики у GPI живут в
   * ДРУГОМ месте (`state.metrics`, ручка `PUT /api/node-metrics/:id`, которую
   * `PUT /api/state` намеренно вырезает — `server.mjs:1054`). Значит запасной
   * путь «слить файлом здесь» числа НЕ применяет, и молчать об этом нельзя:
   * человек увидит «✅ Слито» и решит, что замер доехал.
   */
  metricsSlot?: GpiMetricsPayload['slot'];
}

/** Поля, которые ведёт КОНСТРУКТОР (их патч перезаписывает). */
const OURS = ['title', 'branch', 'outcome', 'deliverable', 'acceptance', 'clientVisible', 'requires'] as const;

/**
 * Наложить патч на выгрузку GPI — запасной путь, когда правка импорта в GPI
 * ещё не доехала.
 *
 * Что здесь принципиально:
 *  • чужие поля (`costMin`, `costMax`, сроки, `stage`, `floor`, `icon`, `code`,
 *    `monthly`, `maturityWeeks`, `complete`) НЕ трогаются вовсе — ради этого
 *    патч и заведён;
 *  • узел GPI, которого нет в модели, НЕ удаляется: модель описывает часть
 *    бизнеса, а не весь; удаление по «отсутствию в патче» стёрло бы чужую работу;
 *  • незаданное поле патча не затирает заполненное у GPI (пустая строка при
 *    вводе стирается ещё в `setBusinessInfo`, сюда «пустое значение» не доходит).
 */
export function mergeGpiBuilds(existing: GpiBuildLike[], patch: GpiPatch): MergeReport {
  /*
   * 🔴 ДУБЛИ id В ЧУЖОМ ФАЙЛЕ — ОТКАЗ (находка ревью). `new Map(...)` оставлял
   * последний, и узел GPI с той же парой id ИСЧЕЗАЛ из результата, а отчёт при
   * этом писал «не тронуто». Молчаливая потеря чужих данных недопустима, а
   * «починить за пользователя» тут нельзя: какой из двух узлов настоящий —
   * знает только он. GPI на такой файл всё равно ответит «повторяются ID».
   * Владелец 01.10: ОДИНАКОВЫЕ узлы под одним id — схлопнуть (без потерь); РАЗНЫЕ — отказ остаётся (спорно:
   * слияние перезаписывает чужой файл, «отбросить все версии» = удалить чужие узлы — вопрос владельцу).
   */
  const dd = dedupeById(existing, (b) => String(b.id));
  if (dd.conflicts.length > 0) {
    throw new Error(`в выгрузке GPI повторяются id: ${dd.conflicts.join(', ')} — под одним id разные узлы, слияние остановлено, чтобы не потерять узел`);
  }
  const unique = existing.filter((_, i) => dd.keep.has(i));

  const byId = new Map(unique.map((b) => [String(b.id), { ...b }]));
  const updated: string[] = [];
  const added: string[] = [];

  for (const node of patch.builds) {
    const prev = byId.get(node.id);
    const target: GpiBuildLike = prev ?? { id: node.id };
    for (const key of OURS) {
      const v = node[key];
      if (v !== undefined) target[key] = v;
    }
    byId.set(node.id, target);
    (prev ? updated : added).push(node.id);
  }

  const patched = new Set(patch.builds.map((n) => n.id));
  const builds = [...byId.values()];

  // stage-конфликты считаем ПО РЕЗУЛЬТАТУ слияния — теми же правилами, какими
  // файл будет отвергнут на той стороне
  const stageOf = (b: GpiBuildLike | undefined): number => {
    const v = b?.['stage'];
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  };
  const resultById = new Map(builds.map((b) => [String(b.id), b]));
  const stageConflicts: MergeReport['stageConflicts'] = [];
  for (const b of builds) {
    const reqs = Array.isArray(b['requires']) ? (b['requires'] as unknown[]) : [];
    for (const r of reqs) {
      const dep = resultById.get(String(r));
      if (dep === undefined) continue;
      if (stageOf(dep) > stageOf(b)) {
        stageConflicts.push({ node: String(b.id), requires: String(r), nodeStage: stageOf(b), requiresStage: stageOf(dep) });
      }
    }
  }

  return {
    builds,
    updated,
    added,
    stageConflicts,
    ...(typeof patch.metrics === 'string' ? {} : { metricsSlot: patch.metrics.slot }),
    collapsed: dd.collapsed,
    untouched: unique.map((b) => String(b.id)).filter((id) => !patched.has(id)),
    preservedFields: ['costMin', 'costMax', 'duration', 'durationMinWeeks', 'durationMaxWeeks', 'stage', 'floor', 'icon', 'code', 'monthly', 'maturityWeeks'],
  };
}

/**
 * Текст отчёта о слиянии — ЧИСТОЙ функцией, а не строкой внутри компонента.
 *
 * Ревью показало, почему это важно: три вещи, о которых отчёт обязан сказать
 * (замена `requires`, конфликт этапов, пустая исходная карта), жили в JSX и не
 * проверялись ничем — панель могла печатать «✅ Слито» поверх файла, который
 * GPI отвергнет, и никакой тест бы не покраснел.
 */
export function mergeSummary(report: MergeReport, sourceCount: number, fileName: string): string {
  const list = (xs: string[]): string => (xs.length > 0 ? xs.join(', ') : '—');
  const parts = [
    `Слито в «${fileName}»: обновлено ${report.updated.length} (${list(report.updated)}), ` +
    `добавлено ${report.added.length} (${list(report.added)}), ` +
    `не тронуто ${report.untouched.length} (${list(report.untouched)}). ` +
    `Сохранены поля GPI: ${report.preservedFields.join(', ')}.`,
  ];
  if (report.collapsed.length > 0) {
    parts.push(`⚠ В файле GPI узлы повторялись одинаковыми записями — схлопнуты в один: ${list(report.collapsed)}.`);
  }
  if (report.updated.length > 0) {
    // единственное чужое поле, которое патч ПЕРЕПИСЫВАЕТ; молчать нельзя
    parts.push('⚠ У обновлённых узлов зависимости (requires) ЗАМЕНЕНЫ нашими — прежние связи GPI не сохранятся.');
  }
  if (report.stageConflicts.length > 0) {
    parts.push(
      '⛔ GPI ОТКЛОНИТ этот файл: зависимость с более позднего этапа — ' +
      report.stageConflicts
        .map((c) => `${c.node} (этап ${c.nodeStage}) требует ${c.requires} (этап ${c.requiresStage})`)
        .join('; '),
    );
  }
  if (sourceCount === 0) {
    parts.push('⚠ В файле GPI не было НИ ОДНОГО узла: результат содержит только узлы модели — это ЗАМЕНА карты, а не дополнение.');
  }
  /*
   * 🔴 РЕВЬЮ (HIGH): «слитый» файл GPI НЕ ПРИМЕТ. Его `importTree` сначала требует
   * массив `nodes` («В файле нет массива nodes») и только потом смотрит
   * `roadmap.builds` — до второй ветки исполнение не доходит. То есть кнопка отдаёт
   * файл, годный для ручной подстановки на сервер, а не для загрузки в интерфейс,
   * и рапорт «Слито» без этой оговорки — обещание, которого путь не выполняет.
   */
  parts.push(
    '⚠ Этот файл — для РУЧНОЙ подстановки на сервер: импорт в интерфейсе GPI его отвергнет («В файле нет массива nodes»). Штатный путь — загрузить в GPI сам ПАТЧ (кнопка выше).',
  );
  /*
   * 🔴 РЕВЬЮ (MED): выгрузка ДРУГОГО тенанта ничем не пахнет — ни `state.json`, ни
   * файл из UI не несут его id. Но дешёвый сигнал есть: если карта непустая, а не
   * совпал НИ ОДИН узел модели, скорее всего это чужая карта.
   */
  if (sourceCount > 0 && report.updated.length === 0) {
    parts.push(
      `⚠ Ни один узел модели не найден в этой карте (${sourceCount} чужих узлов, совпадений 0) — возможно, это выгрузка ДРУГОГО тенанта: тогда и справочник направлений взят у него.`,
    );
  }
  if (report.metricsSlot !== undefined) {
    parts.push(
      `⚠ ЧИСЛА НЕ СЛИТЫ: замер («${GPI_SLOT_LABEL[report.metricsSlot]}») остался в патче — метрики у GPI живут отдельно от карты узлов и применяются только импортом патча В GPI, а не слиянием здесь.`,
    );
  }
  return parts.join(' ');
}

/**
 * Достать список узлов карты из ЧЕГО УГОДНО, что отдаёт GPI: `state.json`
 * сервера (`{roadmap: [...]}`), выгрузка фронта (`{roadmap: {builds: [...]}}`)
 * или голый массив. Формат опознаётся, а не угадывается: неизвестное — отказ с
 * причиной, потому что «пустая карта» после слияния неотличима от «слияние
 * прошло, просто узлов нет».
 */
export function readGpiBuilds(raw: unknown): GpiBuildLike[] {
  const asList = (v: unknown): GpiBuildLike[] | null => {
    if (!Array.isArray(v)) return null;
    const ok = v.every((x) => x !== null && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string');
    return ok ? (v as GpiBuildLike[]) : null;
  };
  const direct = asList(raw);
  if (direct) return direct;
  if (raw !== null && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const fromState = asList(obj['roadmap']);
    if (fromState) return fromState;
    const rm = obj['roadmap'];
    if (rm !== null && typeof rm === 'object') {
      const fromExport = asList((rm as Record<string, unknown>)['builds']);
      if (fromExport) return fromExport;
    }
  }
  // спорно (вопрос владельцу): слияние перезаписывает файл целиком — узел без id отбросить = потерять; отказ оставлен,
  // но текст называет первый битый узел (01.10)
  const list = Array.isArray(raw) ? raw
    : raw !== null && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>)['roadmap']) ? (raw as Record<string, unknown>)['roadmap'] as unknown[]
      : raw !== null && typeof raw === 'object' && (raw as Record<string, unknown>)['roadmap'] !== null && typeof (raw as Record<string, unknown>)['roadmap'] === 'object'
        ? ((raw as Record<string, Record<string, unknown>>)['roadmap']!['builds'] as unknown[] | undefined) : undefined;
  const bad = Array.isArray(list) ? list.findIndex((x) => x === null || typeof x !== 'object' || typeof (x as { id?: unknown }).id !== 'string') : -1;
  throw new Error(`это не выгрузка GPI: нужен массив узлов карты (roadmap или roadmap.builds), где у каждого есть строковый id${bad >= 0 ? ` — узел №${bad + 1} без строкового id` : ''}`);
}
