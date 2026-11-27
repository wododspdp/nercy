/**
 * П2 шаг 2.5 — СОВМЕСТНЫЕ РЕСУРСЫ: кабинет, станок, машина, подъёмник.
 *
 * До сих пор шаг занимал ровно одного исполнителя — свой прибор (`servers`) или человека из пула.
 * В клинике приём требует И врача, И кабинета; в автосервисе ремонт — И мастера, И подъёмника.
 * Если кабинетов меньше, чем врачей, очередь копится по кабинетам, а модель «один шаг — один
 * исполнитель» этого не видит вовсе.
 *
 * Здесь — чистая часть: описание ресурса и проверка конфигурации. Физика захвата живёт в `sim.ts`.
 *
 * Решение Р2-2 (по умолчанию владельца): набор захватывается СРАЗУ и целиком — заявка начинает
 * работу, только когда свободны и её исполнитель, и по единице КАЖДОГО ресурса из `needs`; держит
 * их до ухода с узла (вместе с исполнителем, в том числе пока стоит в блокировке выхода) и
 * отдаёт тоже разом. «Держу одно, жду другое» не бывает — значит, не бывает и дедлока захвата.
 *
 * ⚠ Случайности в этом модуле нет: захват детерминирован, новых потоков ГСЧ ресурс не заводит.
 */
import { validateStaffing, expandBreaks, serversAt, type TimeWindows } from './staffing.js';
import { timeDistProblem, type Dist } from './dist.js';
import type { NetworkCfg, StaffingSchedule, StationCfg } from './sim.js';

export class AssetError extends Error {}

/**
 * Совместный ресурс: кабинет / станок / машина / подъёмник. Единица ёмкости — одно «место»: кабинет
 * ёмкостью 2 принимает две заявки одновременно (два кресла), три подъёмника — `capacity: 3`.
 */
export interface AssetCfg {
  id: string;
  /** сколько заявок ресурс держит одновременно (целое ≥ 1) */
  capacity: number;
  /**
   * Своё расписание ресурса: ступени как у смен станции, `servers` — сколько единиц ДОСТУПНО до
   * `until` (0 — кабинет закрыт). За последней ступенью — 0, как у смен. Начатая работа при
   * сокращении ДОРАБАТЫВАЕТСЯ (тот же закон, что у смен: труд не исчезает в 18:00). Без поля —
   * `capacity` круглосуточно.
   */
  schedule?: StaffingSchedule;
  /**
   * П2.6: ПОЛОМКИ. `up` — время между поломками (MTBF — его среднее), `down` — время ремонта (MTTR).
   * Часы календарные: ломается и простаивающий ресурс (доступность A = MTBF/(MTBF+MTTR) не зависит от
   * загрузки). Пока ресурс сломан, новую работу он не берёт (все единицы разом), а НАЧАТАЯ работа
   * замирает и ДОЗАВЕРШАЕТСЯ после ремонта с места остановки (preemptive-resume: сделанное не теряется,
   * заявка держит и исполнителя, и место). Заявка, которая уже готова и стоит в блокировке выхода,
   * поломки не замечает — работы по ней не осталось. Свой поток ГСЧ у каждого ресурса.
   */
  failure?: { up: Dist; down: Dist };
  /**
   * П2.6: ПЛАНОВОЕ ОБСЛУЖИВАНИЕ — окна по циклу `period` (`[от, до)`, через конец цикла — от > до). В окне
   * ресурс новую работу не берёт; начатая ДОРАБАТЫВАЕТСЯ (обслуживание начинают, когда закончат текущую —
   * тот же закон, что у смен). Часы поломок в окне идут как обычно.
   */
  maintenance?: TimeWindows;
}

/** Итог по ресурсу за окно наблюдения. */
export interface AssetMetrics {
  id: string;
  capacity: number;
  /** среднее число занятых единиц (∫used dt / окно) */
  usedMean: number;
  /** доля занятости от ёмкости: usedMean / capacity */
  utilization: number;
  /** МАКСИМУМ занятых единиц в любой момент окна — инвариант «не больше ёмкости» проверяется им */
  usedMax: number;
  /** среднее число ДОСТУПНЫХ единиц (с расписанием, поломками и обслуживанием; без них — ровно capacity) */
  availableMean: number;
  /** П2.6: доля окна, когда ресурс ИСПРАВЕН (A); только при `failure` */
  availability?: number;
  /** П2.6: поломок в окне; только при `failure` */
  failures?: number;
  /** П2.6: доля окна в плановом обслуживании; только при `maintenance` */
  maintenanceShare?: number;
}

// Б-51/Б-507: Вейбулл и форма-квантили — те же проверки, что у времени шага (одно место — `timeDistProblem`)
const okDist = (d: unknown): boolean => timeDistProblem(d) === undefined;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * Проверка ресурсов и ссылок станций на них. Громко и на старте: станция, ждущая несуществующий
 * кабинет, не падает — она молча не обслужит ни одной заявки, и это читается как вывод о бизнесе.
 */
export function validateAssets(net: NetworkCfg): void {
  const list = net.assets;
  if (list !== undefined && !Array.isArray(list)) throw new AssetError('совместные ресурсы: ожидался массив');
  const nodeIds = new Set(net.nodes.map((n) => n.id));
  const people = new Set((net.resources ?? []).map((r) => r?.id));
  const ids = new Set<string>();
  for (const [i, a] of (list ?? []).entries()) {
    const where = `ресурс-место ${i + 1}${isObj(a) && typeof a['id'] === 'string' && a['id'] !== '' ? ` («${a['id']}»)` : ''}`;
    if (!isObj(a)) throw new AssetError(`${where}: не объект`);
    const c = a as unknown as AssetCfg;
    if (typeof c.id !== 'string' || c.id.trim() === '') throw new AssetError(`${where}: пустой id`);
    if (ids.has(c.id)) throw new AssetError(`${where}: id повторяется`);
    if (nodeIds.has(c.id)) throw new AssetError(`${where}: id совпадает с id узла сети — кабинет это не шаг`);
    if (people.has(c.id)) throw new AssetError(`${where}: id совпадает с id человека из пула`);
    ids.add(c.id);
    if (!Number.isInteger(c.capacity) || c.capacity < 1) throw new AssetError(`${where}: ёмкость ${String(c.capacity)} — нужно целое ≥ 1`);
    if (c.schedule !== undefined) {
      validateStaffing(c.schedule);
      // ревью П2: ступени ПОСЛЕ обеда (breaks[].servers тоже не больше ёмкости)
      for (const [k, s] of expandBreaks(c.schedule).steps.entries()) {
        if (s.servers > c.capacity) {
          throw new AssetError(`${where}: расписание, ступень ${k + 1}: доступно ${s.servers} больше ёмкости ${c.capacity}`);
        }
        if (s.presence !== undefined || s.onCall !== undefined) {
          throw new AssetError(`${where}: «на месте» и «по звонку» — свойства человека, не кабинета`);
        }
      }
    }
  }
  for (const a of list ?? []) {
    const where = `ресурс-место «${a.id}»`;
    if (a.failure !== undefined) {
      if (!isObj(a.failure) || !okDist(a.failure.up) || !okDist(a.failure.down)) {
        throw new AssetError(`${where}: поломки — { up: распределение (между поломками), down: распределение (ремонт) } со средним > 0`);
      }
    }
    const m = a.maintenance;
    if (m !== undefined) {
      if (!isObj(m) || !(typeof m.period === 'number' && Number.isFinite(m.period) && m.period > 0) || !Array.isArray(m.windows) || m.windows.length === 0) {
        throw new AssetError(`${where}: обслуживание — { period > 0, windows: [[от, до], …] }`);
      }
      for (const w of m.windows) {
        const ok = Array.isArray(w) && w.length === 2 && w.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= m.period);
        if (!ok || w[0] === w[1]) throw new AssetError(`${where}: окно обслуживания ${JSON.stringify(w)} — пара [от, до] внутри [0, ${m.period}], от ≠ до`);
      }
    }
  }
  const used = new Set<string>();
  for (const n of net.nodes) {
    if (n.kind !== 'station') continue;
    const st = n as StationCfg;
    const needs = st.needs;
    if (needs === undefined) continue;
    if (!Array.isArray(needs)) throw new AssetError(`станция «${st.id}»: needs — список id ресурсов`);
    const seen = new Set<string>();
    for (const id of needs) {
      if (typeof id !== 'string' || !ids.has(id)) throw new AssetError(`станция «${st.id}»: нужен несуществующий ресурс «${String(id)}»`);
      if (seen.has(id)) throw new AssetError(`станция «${st.id}»: ресурс «${id}» указан дважды — по единице каждого`);
      seen.add(id);
      used.add(id);
    }
    // вытеснение отбирает прибор у начатой работы; что делать с кабинетом прерванной — своя физика
    if (st.preemption !== undefined) {
      throw new AssetError(`станция «${st.id}»: совместные ресурсы вместе с вытеснением (preemption) не поддержаны`);
    }
  }
  for (const id of ids) {
    if (!used.has(id)) throw new AssetError(`ресурс-место «${id}»: ни одна станция его не требует (needs) — он был бы молча проигнорирован`);
  }
  const span = heldSpanProblem(net);
  if (span !== null) throw new AssetError(span);
}

/**
 * U2-П9 (Б-860): УДЕРЖАНИЕ НА ОТРЕЗКЕ ПУТИ (`keep` / `release` у шага) — проверка до прогона. null — годно.
 *
 * Форма: `keep` — подмножество `needs` своего шага (держать можно только то, что взято здесь); `release` — ресурсы,
 * которые держит хоть один шаг (иначе отдача молча ничего не делала бы).
 *
 * Тупик. Набор шага захватывается атомарно (Р2-2), поэтому без удержания «держу одно — жду другое» не бывает. С
 * удержанием бывает: заявка держит кресло и встаёт в очередь шага, которому нужен кабинет, — а кабинет держит та,
 * что ждёт кресла. Правило, исключающее это целиком: пока заявка МОЖЕТ что-то держать (обход графа: на входе шага
 * — объединение по всем путям), шаг ничего не захватывает (`needs` пуст). Нужное на отрезке берётся сразу на шаге
 * захвата. Ещё два запрета той же природы: расщепление, пока заявка держит (родитель приостановлен с ресурсом в
 * руках, ветви — новые заявки), и шаг с конечным буфером, который сразу после отдачи снова требует отданное (заявка
 * встала бы в блокировке, держа то, чего ждёт цель).
 */
export function heldSpanProblem(net: NetworkCfg): string | null {
  const stations = new Map<string, StationCfg>();
  for (const n of net.nodes) if (n.kind === 'station') stations.set(n.id, n as StationCfg);
  const kept = new Set<string>();
  for (const st of stations.values()) {
    if (st.keep === undefined && st.release === undefined) continue;
    if (st.keep !== undefined) {
      if (!Array.isArray(st.keep) || st.keep.some((x) => typeof x !== 'string')) return `станция «${st.id}»: keep — список id ресурсов`;
      for (const id of st.keep) {
        if (!(st.needs ?? []).includes(id)) return `станция «${st.id}»: держать (keep) «${id}» можно только то, что шаг берёт (needs) — добавьте «${id}» в needs`;
        // ревью U2-П9 (MED-1): держать и тут же отдать — бессмысленно и ломает передачу места вместе с заявкой
        if ((st.release ?? []).includes(id)) return `станция «${st.id}»: «${id}» и держится (keep), и отдаётся (release) на одном шаге — уберите оба (без них место и так уходит с заявкой)`;
        kept.add(id);
      }
    }
  }
  for (const st of stations.values()) {
    if (st.release === undefined) continue;
    if (!Array.isArray(st.release) || st.release.some((x) => typeof x !== 'string')) return `станция «${st.id}»: release — список id ресурсов`;
    for (const id of st.release) {
      if (!kept.has(id)) return `станция «${st.id}»: отдать (release) «${id}» — ни один шаг его не держит (keep); отдача ничего бы не сделала`;
    }
  }
  if (kept.size === 0) return null;
  // ревью U2-П9 (HIGH-1): агент пула уводит заявку мимо `out` — переделка (на тот же шаг) и эскалация (на `escalateTo`);
  // без этих рёбер обход не видел бы повторного захвата держимого и «держу одно — жду другое» на шаге эскалации
  const agentEdges = new Map<string, string[]>();
  for (const r of net.resources ?? []) {
    const ag = r.agent;
    if (ag === undefined) continue;
    for (const s of Object.keys(r.skills ?? {})) {
      const list = agentEdges.get(s) ?? [];
      if ((ag.reworkShare ?? 0) > 0) list.push(s);
      if ((ag.escalateShare ?? 0) > 0 && ag.escalateTo !== undefined) list.push(ag.escalateTo);
      agentEdges.set(s, list);
    }
  }
  // обход: что заявка МОЖЕТ держать на входе узла (объединение по путям); узел заново — только если множество выросло
  const succ = (id: string): Array<{ to: string; fresh: boolean }> => {
    const n = net.nodes.find((x) => x.id === id);
    if (n === undefined) return [];
    if (n.kind === 'station') return [...n.out.map((e) => e.to), ...(agentEdges.get(id) ?? [])].map((to) => ({ to, fresh: false }));
    if (n.kind === 'transit') return n.out.map((e) => ({ to: e.to, fresh: false }));
    if (n.kind === 'join') return n.out.map((e) => ({ to: e.to, fresh: true })); // родитель: держал ли — см. запрет у fork
    if (n.kind === 'fork') return n.branches.map((b) => ({ to: b, fresh: true })); // ветви — новые заявки
    return [];
  };
  const holdIn = new Map<string, Map<string, string>>(); // узел → ресурс → шаг, где взят (для текста)
  const work: string[] = [];
  const reach = (to: string, held: Map<string, string>): void => {
    let cur = holdIn.get(to);
    let grew = cur === undefined;
    if (cur === undefined) { cur = new Map(); holdIn.set(to, cur); }
    for (const [a, from] of held) if (!cur.has(a)) { cur.set(a, from); grew = true; }
    if (grew) work.push(to);
  };
  for (const n of net.nodes) if (n.kind === 'source') reach(n.route, new Map());
  while (work.length > 0) {
    const id = work.pop()!;
    const held = holdIn.get(id)!;
    const n = net.nodes.find((x) => x.id === id);
    if (n === undefined) continue;
    const words = (): string => [...held].map(([a, from]) => `«${a}» (взят на «${from}»)`).join(', ');
    if (n.kind === 'fork' && held.size > 0) {
      return `расщепление «${id}»: заявка может держать ${words()} — расщеплять, держа ресурс, пока нельзя; отдайте его до расщепления (release) или держите внутри ветви`;
    }
    // ревью U2-П9 (HIGH-2): партия ждёт `size` заявок — держащие все места ждали бы третью, которой места не взять
    if (n.kind === 'transit' && held.size > 0 && n.batch !== undefined && n.batch.timeout === undefined && n.batch.period === undefined) {
      return `дорога «${id}» собирает партию (batch) без таймаута и расписания, а заявка может держать ${words()} — `
        + 'держащие все места ждали бы партию, которую не собрать; задайте batch.timeout или period, или отдайте место до дороги';
    }
    let out = held;
    if (n.kind === 'station') {
      const st = n as StationCfg;
      if (held.size > 0 && (st.needs?.length ?? 0) > 0) {
        return `станция «${id}» берёт ${st.needs!.map((x) => `«${x}»`).join(', ')}, а заявка уже может держать ${words()} — «держу одно, жду другое» может встать тупиком; `
          + 'берите всё нужное на отрезке сразу на шаге захвата (needs + keep там) или отдайте удержание раньше (release)';
      }
      out = new Map(held);
      for (const a of st.keep ?? []) out.set(a, id);
      for (const a of st.release ?? []) out.delete(a);
      // сразу после отдачи — шаг с конечным буфером, которому нужно отданное: заявка встала бы, держа то, чего он ждёт
      for (const a of st.release ?? []) {
        if (!held.has(a)) continue;
        // ревью U2-П9 (MED-2): ближайшие шаги — и через дороги и расщепления (fork примет, только если примут все ветви)
        const seen = new Set<string>();
        const front = st.out.map((e) => e.to);
        while (front.length > 0) {
          const to = front.pop()!;
          if (seen.has(to)) continue;
          seen.add(to);
          const nx = stations.get(to);
          if (nx !== undefined) {
            if (nx.inputCap !== undefined && (nx.needs ?? []).includes(a)) {
              return `станция «${to}» (буфер ${nx.inputCap}) сразу после отдачи «${a}» на «${id}» снова требует «${a}» — заявка встала бы, держа то, чего ждёт шаг; `
                + `держите «${a}» до «${to}» (release там) или снимите предел буфера`;
            }
            continue;
          }
          const m = net.nodes.find((x) => x.id === to);
          if (m?.kind === 'transit') front.push(...m.out.map((e) => e.to));
          else if (m?.kind === 'fork') front.push(...m.branches);
        }
      }
    }
    for (const { to, fresh } of succ(id)) reach(to, fresh ? new Map() : out);
  }
  return null;
}

/** П2.6: ближайшая граница окон (открытие или закрытие) строго после `t`. */
export function nextWindowEdge(w: TimeWindows, t: number): number {
  let x = t % w.period;
  if (x < 0) x += w.period;
  const base = t - x;
  let best = Infinity;
  let first = Infinity;
  for (const pair of w.windows) {
    for (const e of pair) {
      const c = e % w.period;
      if (c > x && c < best) best = c;
      if (c < first) first = c;
    }
  }
  return Number.isFinite(best) ? base + best : base + w.period + first;
}

/** Единиц ресурса по расписанию в момент `t` (без расписания — ёмкость). */
export function assetUnitsAt(a: AssetCfg, t: number): number {
  return a.schedule === undefined ? a.capacity : serversAt(a.schedule, t);
}
