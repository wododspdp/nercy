/**
 * RESOURCE AS AN ENTITY: a pool of performers and their skills.
 *
 * Originally a server belonged to its station (`servers: 3` is a counter INSIDE
 * the node). That is the conveyor model, where every machine has its own
 * operator. A sales department is the opposite: there are fewer people than
 * lines of work, and one person covers several stations — at DIFFERENT speeds,
 * because their skill level differs per station.
 *
 * This module is the pure part: configuration checks and selection order. The
 * mechanics of seizing a performer live in `sim.ts`, but the selection rules are
 * kept here so they can be verified on paper without running the simulator.
 *
 * ⚠ There is NO randomness in this module and there never will be: both the
 * choice of performer and the choice of item are fully deterministic. This is
 * stronger than the invariant "new randomness comes from a separate RNG
 * stream": no stream appears at all, so bit-for-bit reproducibility of earlier
 * runs cannot be affected in principle.
 */
import type { ClassCfg, Edge, NetworkCfg, ResourceCfg, StationCfg } from './sim.js';
import type { Dist } from './dist.js';
import { validateStaffing, expandBreaks, inTimeWindows, type TimeWindows } from './staffing.js';
import { sample, timeDistProblem } from './dist.js';

export class ResourceError extends Error {}

/**
 * A skill is looked up ONLY among own keys.
 *
 * `skills['toString']` is an inherited function, not undefined: a station with
 * such an id would pass the "is there anyone to work here" check, enter the
 * ranking with a non-existent performer, and the duration would be computed as
 * `dur / function`, i.e. NaN. Measured effect: TH = 0 with 1003 "served" items
 * and not a single exception. Prototype property names have broken storages in
 * this project before; this is the same class of bug through another door.
 */
export function skillOf(skills: Record<string, number>, station: string): number | undefined {
  return Object.prototype.hasOwnProperty.call(skills, station) ? skills[station] : undefined;
}

/**
 * Pool validation. It fails LOUDLY at start (jidoka), because every error of
 * this kind is silent: a station without a single performer does not crash — it
 * simply NEVER serves anyone, and after the run this looks like "the queue is
 * growing", i.e. like a conclusion about the business rather than broken input.
 */
export function validateResources(net: NetworkCfg): void {
  const list = net.resources;
  if (list === undefined) return;
  if (!Array.isArray(list)) throw new ResourceError('пул ресурсов: ожидался массив');

  const nodeIds = new Set(net.nodes.map((n) => n.id));
  const pooled = new Set(
    net.nodes.filter((n): n is StationCfg => n.kind === 'station' && n.staffedBy === 'pool').map((n) => n.id),
  );

  const seen = new Set<string>();
  for (const [i, r] of list.entries()) {
    const where = `ресурс ${i + 1}${typeof r?.id === 'string' && r.id !== '' ? ` («${r.id}»)` : ''}`;
    if (r === null || typeof r !== 'object') throw new ResourceError(`${where}: не объект`);
    // `trim` — so that the core and the UI agree on what counts as an empty id:
    // the UI rejected a whitespace-only string while the core accepted it
    if (typeof r.id !== 'string' || r.id.trim() === '') throw new ResourceError(`${where}: пустой id`);
    if (seen.has(r.id)) throw new ResourceError(`${where}: id повторяется — исполнители обязаны различаться`);
    seen.add(r.id);
    // a resource id and a node id in one namespace would mix up a person and a
    // station in metrics and in the UI — they are different entities
    if (nodeIds.has(r.id)) throw new ResourceError(`${where}: id совпадает с id узла сети — человек это не станция`);

    const skills = r.skills;
    if (skills === null || typeof skills !== 'object') throw new ResourceError(`${where}: навыки не заданы`);
    const stationsOf = Object.keys(skills);
    if (stationsOf.length === 0) throw new ResourceError(`${where}: ни одного навыка — такой исполнитель бесполезен`);
    for (const sid of stationsOf) {
      const speed = skillOf(skills, sid);
      if (!nodeIds.has(sid)) throw new ResourceError(`${where}: навык на несуществующий узел «${sid}»`);
      if (!pooled.has(sid)) {
        throw new ResourceError(
          `${where}: навык на станцию «${sid}», которая НЕ берёт людей из пула `
          + `(нет staffedBy:'pool') — навык был бы молча проигнорирован`,
        );
      }
      if (typeof speed !== 'number' || !Number.isFinite(speed) || speed <= 0) {
        throw new ResourceError(
          `${where}, навык «${sid}»: относительная скорость ${String(speed)} — нужно конечное число > 0`,
        );
      }
    }

    /* Multitasking. A fractional "one and a half tasks in hand" and a negative
       switch cost are not a model but broken input; rounding silently would
       mean simulating a different system from the one the user specified. */
    if (r.concurrency !== undefined) {
      if (!Number.isInteger(r.concurrency) || r.concurrency < 1) {
        throw new ResourceError(
          `${where}: дел одновременно ${String(r.concurrency)} — нужно целое ≥ 1 (1 = по одному делу)`,
        );
      }
    }
    if (r.switchCost !== undefined) {
      if (!Number.isFinite(r.switchCost) || r.switchCost < 0) {
        throw new ResourceError(
          `${where}: цена переключения ${String(r.switchCost)} — нужно конечное число ≥ 0`,
        );
      }
      if (r.switchCost > 0 && (r.concurrency ?? 1) === 1) {
        throw new ResourceError(
          `${where}: цена переключения задана, а дел в руках одно — платить не за что. `
          + 'Переключение возникает, только когда берут ВТОРОЕ дело (concurrency ≥ 2)',
        );
      }
    }

    // Per-pass outcome of a pool agent: shares are per pass; escalation goes to a station of this network
    if (r.agent !== undefined) {
      const ag = r.agent as { reworkShare?: unknown; escalateShare?: unknown; escalateTo?: unknown };
      if (ag === null || typeof ag !== 'object') throw new ResourceError(`${where}: исход агента — объект { reworkShare?, escalateShare?, escalateTo? }`);
      for (const k of ['reworkShare', 'escalateShare'] as const) {
        const v = ag[k];
        if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1)) {
          throw new ResourceError(`${where}: агент, ${k} = ${String(v)} — нужна доля от 0 до 1 (1 не входит)`);
        }
      }
      const esc = (ag.escalateShare as number | undefined) ?? 0;
      if (!(esc + ((ag.reworkShare as number | undefined) ?? 0) < 1)) {
        throw new ResourceError(`${where}: агент, доли переделки и эскалации в сумме ≥ 1 — у прохода не осталось обычного выхода`);
      }
      if (esc > 0) {
        const to = net.nodes.find((n) => n.id === ag.escalateTo);
        if (to === undefined || to.kind !== 'station') {
          throw new ResourceError(`${where}: агент, эскалация «${String(ag.escalateTo)}» — нужна станция этой сети (куда уходят проходы к людям)`);
        }
        // Escalating into a parallel-branch step from a step outside the branches: the item would reach the
        // join barrier without having gone through the fork, and the run would crash mid-window. Reject up front, in words.
        const bad = escalationIntoBranches(net, to.id, Object.keys(r.skills ?? {}));
        if (bad !== undefined) {
          throw new ResourceError(`${where}: агент, эскалация «${to.id}» — этот шаг ведёт на барьер «${bad.join}» параллельных веток, `
            + `а заявка с шага агента «${bad.from}» через fork не проходила: барьеру нечего собирать. `
            + 'Эскалируйте на шаг вне веток (до fork или после барьера) или поставьте агента на шаг внутри тех же веток');
        }
      }
    }

    // A person's own service-time shape: only on stations they have a skill for; the distribution is probed with a trial sample
    if (r.serviceAt !== undefined) validateOwnService(net, r, where);

    if (r.presenceBlock !== undefined) {
      if (!(typeof r.presenceBlock === 'number' && Number.isFinite(r.presenceBlock) && r.presenceBlock > 0)) {
        throw new ResourceError(`${where}: связность присутствия ${String(r.presenceBlock)} — нужна длина блока > 0 (сутки — 24)`);
      }
      if (!(r.staffing?.steps.some((x) => x.presence !== undefined) ?? false)) {
        throw new ResourceError(`${where}: связность присутствия задана, а вероятности «на месте» в расписании нет — поле ничего не значило бы`);
      }
    }
    if (r.staffing !== undefined) {
      // steps and period are checked by the shared staffing arithmetic, but the
      // "on shift" value of a PERSON is binary: 0 or 1. A 3 here would mean one
      // person works for three, and the pool capacity would grow silently
      validateStaffing(r.staffing);
      // on-call duty is not reconciled with multitasking (under PS the response would be shared between tasks)
      if (r.staffing.steps.some((x) => x.onCall !== undefined) && ((r.concurrency ?? 1) > 1 || (r.switchCost ?? 0) > 0)) {
        throw new ResourceError(`${where}: «по звонку» вместе с несколькими делами в руках не поддержан — отклик делился бы между делами; задайте одно дело в руках`);
      }
      // a break is also a step (after expansion), and a person on it is likewise only 0 or 1
      for (const [j, stp] of expandBreaks(r.staffing).steps.entries()) {
        if (stp.servers !== 0 && stp.servers !== 1) {
          throw new ResourceError(
            `${where}, расписание, ступень ${j + 1}: «${stp.servers}» — у человека только 0 (не в смене) или 1 (в смене)`,
          );
        }
      }
    }
  }

    // a pooled station without a single performer will serve EXACTLY ZERO items
  for (const sid of pooled) {
    if (!list.some((r) => skillOf(r.skills, sid) !== undefined)) {
      throw new ResourceError(
        `станция «${sid}» берёт людей из пула, но ни у одного ресурса нет навыка на неё — `
        + `она не обслужит ни одной заявки`,
      );
    }
  }
}

/**
 * `ResourceCfg.serviceAt` — a person's own service-time shape. The errors are silent: a key without a skill
 * would never fire (the person has no work at that station); a class with its own time on the same station
 * would make it unclear whose time applies (the class's or the person's) — reject rather than pick silently.
 */
function validateOwnService(net: NetworkCfg, r: ResourceCfg, where: string): void {
  const at = r.serviceAt as unknown;
  if (at === null || typeof at !== 'object' || Array.isArray(at)) throw new ResourceError(`${where}: своя форма времени (serviceAt) — объект «станция → распределение»`);
  const classes = net.nodes.flatMap((n) => (n.kind === 'source' ? n.classes ?? [] : []));
  for (const [sid, d] of Object.entries(at as Record<string, Dist>)) {
    if (skillOf(r.skills, sid) === undefined) {
      throw new ResourceError(`${where}: своя форма времени на «${sid}», а навыка на эту станцию нет — человек там не работает, форма не сработала бы`);
    }
    // the same shape checks as for a step's time (otherwise cv < 0 / NaN would silently yield the mean)
    const bad = timeDistProblem(d);
    if (bad !== undefined) throw new ResourceError(`${where}, своя форма времени на «${sid}»: ${bad}`);
    let probe: number;
    try { probe = sample(d, () => 0.5); } catch (e) {
      throw new ResourceError(`${where}, своя форма времени на «${sid}»: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!Number.isFinite(probe) || probe < 0) throw new ResourceError(`${where}: своя форма времени на «${sid}» даёт ${String(probe)} — длительность обязана быть конечной и ≥ 0`);
    const c = classes.find((x) => x.service !== undefined || (x.serviceAt !== undefined && Object.hasOwn(x.serviceAt, sid)));
    if (c !== undefined) {
      throw new ResourceError(`${where}: своя форма времени на «${sid}» вместе со своим временем типа заявок «${c.id}» не поддержана — неясно, чьё время действует (человека или типа)`);
    }
  }
}

/**
 * Validation of a station that declared itself pooled. Separate from
 * `validateResources` because it also fires when no pool is defined at all.
 */
export function validatePooledStations(net: NetworkCfg): void {
  for (const n of net.nodes) {
    if (n.kind !== 'station' || n.staffedBy !== 'pool') continue;
    if (net.resources === undefined || net.resources.length === 0) {
      throw new ResourceError(`станция «${n.id}» берёт людей из пула, но пул ресурсов не задан`);
    }
    if (n.staffing !== undefined) {
      throw new ResourceError(
        `станция «${n.id}»: расписание приборов станции и пул исполнителей одновременно — `
        + `при пуле смены принадлежат ЧЕЛОВЕКУ, а не станции`,
      );
    }
  }
}

/**
 * The order in which a station goes through free performers: the FASTEST at
 * this skill first; at equal speed — in order of declaration in the pool.
 *
 * Why deterministic, and why this order. A random choice would require a new
 * RNG stream and would cost reproducibility for no reason; "first free" would
 * mean a slow novice systematically takes work away from the expert, and the
 * effect of skill would vanish from the measurement.
 *
 * Returns INDICES into the `resources` array — a stable key, not a string.
 */
export function rankResourcesForStation(net: NetworkCfg, stationId: string): number[] {
  const list = net.resources ?? [];
  const idx: number[] = [];
  for (const [i, r] of list.entries()) if (skillOf(r.skills, stationId) !== undefined) idx.push(i);
  return idx.sort((a, b) => {
    const sa = skillOf(list[a]!.skills, stationId)!;
    const sb = skillOf(list[b]!.skills, stationId)!;
    if (sa !== sb) return sb - sa; // faster goes first
    return a - b;                  // tie — declaration order
  });
}

/**
 * Whether a station's capacity belongs to it ALONE.
 *
 * This is the watershed for utilization ρ. If every performer of the station
 * works ONLY for it, the server-time is unambiguously its own and ρ is computed
 * as usual. As soon as a performer is shared between stations, "the share of
 * the station's busy servers" stops existing as a quantity: the denominator
 * belongs to several nodes at once. The honest answer then is NaN with a note,
 * not a plausible-looking number.
 */
export function hasExclusiveCapacity(net: NetworkCfg, stationId: string): boolean {
  const list = net.resources ?? [];
  const mine = list.filter((r) => skillOf(r.skills, stationId) !== undefined);
  if (mine.length === 0) return false;
  return mine.every((r) => Object.keys(r.skills).length === 1);
}

/** How many performers are able to work at the station at all (nominal capacity). */
export function skilledCount(net: NetworkCfg, stationId: string): number {
  return (net.resources ?? []).filter((r) => skillOf(r.skills, stationId) !== undefined).length;
}

/**
 * Validation of trigger rules.
 *
 * All errors of this kind are SILENT: a rule on a non-existent station simply
 * never fires, and a release threshold above the trigger threshold gives a rule
 * that stays on forever — both look like "the rope does not help", i.e. like a
 * conclusion about the system rather than broken input.
 */
export function validateRules(net: NetworkCfg): void {
  const list = net.rules;
  if (list === undefined) return;
  if (!Array.isArray(list)) throw new ResourceError('правила: ожидался массив');
  const stationIds = new Set(net.nodes.filter((n) => n.kind === 'station').map((n) => n.id));
  const sourceIds = new Set(net.nodes.filter((n) => n.kind === 'source').map((n) => n.id));
  const seen = new Set<string>();
  for (const [i, r] of list.entries()) {
    const where = `правило ${i + 1}${typeof r?.id === 'string' && r.id !== '' ? ` («${r.id}»)` : ''}`;
    if (r === null || typeof r !== 'object') throw new ResourceError(`${where}: не объект`);
    if (typeof r.id !== 'string' || r.id.trim() === '') throw new ResourceError(`${where}: пустой id`);
    if (seen.has(r.id)) throw new ResourceError(`${where}: id повторяется`);
    seen.add(r.id);

    const w = r.when;
    if (w === null || typeof w !== 'object') throw new ResourceError(`${where}: условие не задано`);
    if (w.kind === 'queue') {
      if (!stationIds.has(w.station)) {
        throw new ResourceError(`${where}: условие смотрит на «${w.station}», а такой станции нет`);
      }
    } else if (w.kind !== 'wip') {
      throw new ResourceError(`${where}: условие «${String((w as { kind?: unknown }).kind)}» неизвестно`);
    }
    if (!Number.isFinite(w.above) || w.above < 0) {
      throw new ResourceError(`${where}: порог срабатывания ${String(w.above)} — нужно конечное число ≥ 0`);
    }
    if (w.below !== undefined) {
      if (!Number.isFinite(w.below) || w.below < 0) {
        throw new ResourceError(`${where}: порог отпускания ${String(w.below)} — нужно конечное число ≥ 0`);
      }
      if (w.below > w.above) {
        throw new ResourceError(
          `${where}: порог отпускания (${w.below}) ВЫШЕ порога срабатывания (${w.above}) — `
          + 'правило включится и не отпустит никогда',
        );
      }
    }

    const t = r.then;
    if (t === null || typeof t !== 'object') throw new ResourceError(`${where}: действие не задано`);
    if (t.kind === 'hold') {
      if (!sourceIds.has(t.source)) {
        throw new ResourceError(`${where}: придерживать нечего — источника «${t.source}» в сети нет`);
      }
    } else if (t.kind === 'staff') {
      // "+people on a step"
      const st = net.nodes.find((n) => n.kind === 'station' && n.id === t.station);
      if (st === undefined) throw new ResourceError(`${where}: людей добавлять некуда — шага «${t.station}» в сети нет`);
      if ((st as { staffedBy?: string }).staffedBy === 'pool') {
        throw new ResourceError(
          `${where}: шаг «${t.station}» ведут люди пула — «+люди» пока только для шагов со своими людьми `
          + '(добавить человека в пул — отдельная физика)',
        );
      }
      if (!Number.isInteger(t.add) || t.add < 1) {
        throw new ResourceError(`${where}: добавить людей — целое число ≥ 1, получено ${String(t.add)}`);
      }
    } else {
      throw new ResourceError(`${where}: действие «${String((t as { kind?: unknown }).kind)}» неизвестно`);
    }
    // reaction delay — finite, ≥ 0
    if (r.delay !== undefined && (typeof r.delay !== 'number' || !Number.isFinite(r.delay) || r.delay < 0)) {
      throw new ResourceError(`${where}: задержка реакции ${String(r.delay)} — нужно конечное число ≥ 0`);
    }
  }
}

/**
 * Validation of item classes.
 *
 * Errors here are silent in exactly the same way as for rules: a class with a
 * zero share simply never appears, and two classes with the same priority
 * would give a discipline that depends on declaration order — and the result
 * would look like a conclusion about the system, not a consequence of broken
 * input.
 */
export function validateClasses(net: NetworkCfg): void {
  /**
   * 🔴 Historical bug: classes used to be read from the FIRST source that had
   * them, and items of the other sources silently fell into the LAST class of
   * a foreign set — per-class metrics looked valid, but the composition of the
   * flow was wrong. That is exactly the "plausible number" this whole block is
   * written against. While the engine could not handle several class sets, a
   * network with classes and several sources was forbidden altogether.
   *
   * That ban is LIFTED: a class is now taken from the item's OWN source, and
   * the class set is the union over all sources. The ban is replaced by three
   * checks, each guarding exactly the way silent corruption could come back.
   * Removing any of them means plausible metrics on a wrong flow composition
   * again.
   */
  const allSources = net.nodes.filter((n) => n.kind === 'source');
  const withClasses = allSources.filter((n) => n.classes !== undefined);
  if (withClasses.length > 0) {
    /**
     * (1) A source WITHOUT classes next to a source WITH classes. Its items
     * would get no `cls` at all, and `enqueue` puts such an entry on the shelf
     * of the LAST class — the same corruption through another door: the
     * unclassified flow would be counted entirely as the least important class.
     */
    const without = allSources.filter((n) => n.classes === undefined);
    if (without.length > 0) {
      throw new ResourceError(
        `классы заданы у источника «${withClasses[0]!.id}», но у источника «${without[0]!.id}» их нет: `
        + 'его заявки зачлись бы в ЧУЖОЙ класс. Либо классы у ВСЕХ входных потоков, либо ни у одного',
      );
    }
  }

  for (const n of net.nodes) {
    if (n.kind !== 'source' || n.classes === undefined) continue;
    const list = n.classes;
    if (!Array.isArray(list) || list.length === 0) {
      throw new ResourceError(`источник «${n.id}»: классы заданы пустым списком`);
    }
    const seen = new Set<string>();
    let shareSum = 0;
    for (const [i, c] of list.entries()) {
      const where = `источник «${n.id}», класс ${i + 1}${typeof c?.id === 'string' && c.id !== '' ? ` («${c.id}»)` : ''}`;
      if (c === null || typeof c !== 'object') throw new ResourceError(`${where}: не объект`);
      if (typeof c.id !== 'string' || c.id.trim() === '') throw new ResourceError(`${where}: пустой id`);
      if (seen.has(c.id)) throw new ResourceError(`${where}: id повторяется`);
      seen.add(c.id);
      if (!Number.isFinite(c.share) || c.share <= 0) {
        throw new ResourceError(`${where}: доля ${String(c.share)} — нужно конечное число > 0`);
      }
      if (!Number.isFinite(c.priority)) {
        throw new ResourceError(`${where}: приоритет ${String(c.priority)} — нужно конечное число`);
      }
      /**
       * 🔴 A class's own distribution used to go into `sample` without a single
       * check. A negative mean gave a NEGATIVE duration and scheduled the
       * completion IN THE PAST — instead of a loud rejection before the run.
       * Checked the same way as source patience: a trial sample at a fixed
       * quantile.
       */
      if (c.service !== undefined) {
        let probe: number;
        try {
          probe = sample(c.service, () => 0.5);
        } catch (e) {
          throw new ResourceError(`${where}, своё обслуживание: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (!Number.isFinite(probe) || probe < 0) {
          throw new ResourceError(
            `${where}: своё время обслуживания даёт ${String(probe)} — длительность обязана быть конечной и ≥ 0`,
          );
        }
      }
      if (c.serviceAt !== undefined) validateServiceAt(net, c.serviceAt, where);
      shareSum += c.share;
    }
    if (!(shareSum > 0)) throw new ResourceError(`источник «${n.id}»: сумма долей классов должна быть > 0`);
    /**
     * The same priority for two classes is NOT an error. It used to be an
     * ambiguity of the discipline (array order would decide who matters more);
     * now it has its own rule — ONE shared queue ordered by arrival time, with no
     * overtaking and no preemption between equals. Order in the list still decides
     * nothing — guarded by the test "sources reordered — numbers unchanged".
     */
  }

  /**
   * Checks (2) and (3) run over the UNION of classes of all sources. The
   * per-source checks above do not replace them: both errors arise exactly at
   * the junction of two sources that are each correct on their own.
   */
  const seenGlobal = new Map<string, { c: ClassCfg; src: string }>();
  for (const n of withClasses) {
    for (const c of n.classes!) {
      const prev = seenGlobal.get(c.id);
      if (prev !== undefined) {
        /**
         * (2) Same id, different properties. A class "urgent" at two sources is
         * ONE queue shelf and ONE metrics row. If their priority or own service
         * differ, the shelf would hold items with mismatching physics while the
         * screen shows a single row — with a number that describes nothing.
         */
        if (prev.c.priority !== c.priority) {
          throw new ResourceError(
            `класс «${c.id}» объявлен у источников «${prev.src}» и «${n.id}» с РАЗНЫМ приоритетом `
            + `(${prev.c.priority} и ${c.priority}): это одна очередь и одна строка метрик, `
            + 'у неё не может быть двух важностей',
          );
        }
        if (!sameDist(prev.c.service, c.service)) {
          throw new ResourceError(
            `класс «${c.id}» объявлен у источников «${prev.src}» и «${n.id}» с РАЗНЫМ своим обслуживанием: `
            + 'метрики класса усреднили бы две разные физики в одно правдоподобное число',
          );
        }
        // per-class time at a station ("class × station") is also a property of the shelf: two entries = two physics
        if (!sameServiceAt(prev.c.serviceAt, c.serviceAt)) {
          throw new ResourceError(
            `класс «${c.id}» объявлен у источников «${prev.src}» и «${n.id}» с РАЗНЫМ временем по станциям `
            + '(serviceAt): метрики класса усреднили бы две разные физики в одно правдоподобное число',
          );
        }
        continue;
      }
      seenGlobal.set(c.id, { c, src: n.id });
      /*
       * (3) There used to be a ban on the SAME priority for different classes of different
       * sources. Now that is a shared queue by arrival (see above), and the order in which
       * sources are visited does not change it: selection within a level goes by enqueue
       * sequence number, not by shelf number.
       */
    }
  }

  validateClassRoutes(net, new Set(seenGlobal.keys()));
}

/**
 * Validation of `ClassCfg.serviceAt` — an object "station → distribution". The key must be a
 * STATION: otherwise a typo in the name would silently leave the class with the station's time,
 * and the number would look plausible. The distribution is probed with the same trial sample as
 * the class's `service`.
 */
function validateServiceAt(net: NetworkCfg, at: unknown, where: string): void {
  if (at === null || typeof at !== 'object' || Array.isArray(at)) {
    throw new ResourceError(`${where}: serviceAt — нужен объект «id станции → время», а не ${Array.isArray(at) ? 'список' : String(at)}`);
  }
  for (const [sid, d] of Object.entries(at as Record<string, Dist>)) {
    const node = net.nodes.find((x) => x.id === sid);
    if (node === undefined) throw new ResourceError(`${where}: serviceAt — нет такой станции «${sid}»`);
    if (node.kind !== 'station') {
      throw new ResourceError(`${where}: serviceAt — узел «${sid}» не станция (${node.kind}): время обслуживания есть только у станций`);
    }
    let probe: number;
    try {
      probe = sample(d, () => 0.5);
    } catch (e) {
      throw new ResourceError(`${where}, время на станции «${sid}»: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!Number.isFinite(probe) || probe < 0) {
      throw new ResourceError(
        `${where}: время на станции «${sid}» даёт ${String(probe)} — длительность обязана быть конечной и ≥ 0`,
      );
    }
  }
}

/** Whether two (optional) "station → time" maps are equal — by keys, regardless of order. */
function sameServiceAt(a: Record<string, Dist> | undefined, b: Record<string, Dist> | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && sameDist(a[k], b[k]));
}

/** Whether two (optional) distributions are equal component-wise. */
function sameDist(a: Dist | undefined, b: Dist | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.mean !== b.mean) return false;
  const cvA = 'cv' in a ? a.cv : undefined;
  const cvB = 'cv' in b ? b.cv : undefined;
  return cvA === cvB;
}

/**
 * Validation of the work dispatch mode. The errors are silent: a typo in a person's id — the
 * order/share would not apply; a person without a skill for the station among its "own" people —
 * items would wait for them forever; a mode on a station with its own servers — the field would
 * mean nothing.
 * Limits of the first version of "wait for one's own performer" are stated explicitly: classes,
 * preemption and a finite station buffer are not reconciled with it (the dispatch order and
 * capacity-based admission assume "any free performer").
 */
export function validateDispatch(net: NetworkCfg): void {
  for (const n of net.nodes) {
    if (n.kind !== 'station' || n.dispatch === undefined) continue;
    const where = `станция «${n.id}», раздача работы`;
    const d = n.dispatch as { mode?: unknown; order?: unknown; shares?: unknown; weights?: unknown };
    if (n.staffedBy !== 'pool') throw new ResourceError(`${where}: станция работает своими приборами — режим раздачи действует только у станции из пула`);
    const skilled = new Set((net.resources ?? []).filter((r) => skillOf(r.skills, n.id) !== undefined).map((r) => r.id));
    if (d.mode === 'any') continue;
    if (d.mode === 'priority') {
      if (!Array.isArray(d.order) || d.order.length === 0) throw new ResourceError(`${where}: порядок пуст — укажите людей по очереди`);
      const seen = new Set<string>();
      for (const id of d.order as unknown[]) {
        if (typeof id !== 'string' || !skilled.has(id)) throw new ResourceError(`${where}: «${String(id)}» нет среди людей с навыком на этой станции (${[...skilled].join(', ')})`);
        if (seen.has(id)) throw new ResourceError(`${where}: «${id}» в порядке дважды`);
        seen.add(id);
      }
      continue;
    }
    if (d.mode === 'owner') {
      const sh = d.shares;
      if (typeof sh !== 'object' || sh === null || Array.isArray(sh)) throw new ResourceError(`${where}: доли — объект «человек → доля»`);
      let total = 0;
      for (const [id, v] of Object.entries(sh as Record<string, unknown>)) {
        if (!skilled.has(id)) throw new ResourceError(`${where}: «${id}» нет среди людей с навыком на этой станции — его заявки ждали бы вечно`);
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new ResourceError(`${where}: доля «${id}» = ${String(v)} — нужна доля ≥ 0`);
        total += v;
      }
      if (!(total > 0)) throw new ResourceError(`${where}: сумма долей 0 — заявки некому закрепить`);
      if (net.nodes.some((x) => x.kind === 'source' && (x.classes?.length ?? 0) > 0)) {
        throw new ResourceError(`${where}: «ждать своего» вместе с классами заявок пока не поддержан — порядок выдачи по классу и по хозяину не согласованы`);
      }
      if (n.preemption !== undefined) throw new ResourceError(`${where}: «ждать своего» вместе с вытеснением не поддержан`);
      if (n.inputCap !== undefined && Number.isFinite(n.inputCap)) {
        throw new ResourceError(`${where}: «ждать своего» при конечном буфере станции не поддержан — приём по ёмкости рассчитан на «любой свободный»`);
      }
      continue;
    }
    if (d.mode === 'weighted') {
      // Random free performer by weights. A typo in an id — the weight would silently not apply; weight < 0 / NaN —
      // a meaningless draw; all weights 0 — the same as "first free", but it would look like a draw
      const w = d.weights;
      if (typeof w !== 'object' || w === null || Array.isArray(w)) throw new ResourceError(`${where}: веса — объект «человек → вес»`);
      for (const [id, v] of Object.entries(w as Record<string, unknown>)) {
        if (!skilled.has(id)) throw new ResourceError(`${where}: «${id}» нет среди людей с навыком на этой станции (${[...skilled].join(', ')}) — вес не применился бы`);
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new ResourceError(`${where}: вес «${id}» = ${String(v)} — нужен вес ≥ 0`);
      }
      const ord = d.order;
      if (ord !== undefined) {
        if (!Array.isArray(ord)) throw new ResourceError(`${where}: порядок — список людей`);
        const seen = new Set<string>();
        for (const id of ord as unknown[]) {
          if (typeof id !== 'string' || !skilled.has(id)) throw new ResourceError(`${where}: «${String(id)}» нет среди людей с навыком на этой станции (${[...skilled].join(', ')})`);
          if (seen.has(id)) throw new ResourceError(`${where}: «${id}» в порядке дважды`);
          seen.add(id);
        }
      }
      const rest = [...skilled].filter((id) => !(Array.isArray(ord) && ord.includes(id)));
      if (rest.length > 0 && !rest.some((id) => ((w as Record<string, number>)[id] ?? 1) > 0)) {
        throw new ResourceError(`${where}: у всех вне порядка вес 0 — розыгрыша нет, это «первый свободный»; уберите режим или дайте вес > 0`);
      }
      if (n.inputCap !== undefined && Number.isFinite(n.inputCap)) {
        throw new ResourceError(`${where}: розыгрыш по весам при конечном буфере станции не поддержан — бронь fork и приём по ёмкости считают «первого свободного»`);
      }
      continue;
    }
    if (d.mode === 'idle') {
      // "Idle the longest" is defined for a person with one task in hand: with several tasks "free" means
      // "has free hands", and the moment "became idle" loses its meaning
      const multi = (net.resources ?? []).find((r) => skillOf(r.skills, n.id) !== undefined && (r.concurrency ?? 1) > 1);
      if (multi !== undefined) throw new ResourceError(`${where}: «дольше всех без работы» при нескольких делах в руках («${multi.id}», дел ${multi.concurrency}) не поддержан — у такого человека нет момента «остался без работы»`);
      continue;
    }
    throw new ResourceError(`${where}: неизвестный режим «${String(d.mode)}» (any / priority / owner / weighted / idle)`);
  }
}

/**
 * Validation of ROUTES BY ITEM CLASS (`Edge.classes`).
 *
 * All three errors here are silent in exactly the sense this project considers
 * the worst: the network runs, the numbers come out plausible, but they describe
 * a different system from the one the user built.
 */
export function validateClassRoutes(net: NetworkCfg, known: Set<string>): void {
  validateTimeRoutes(net, known);
  validateTags(net, known);
  for (const n of net.nodes) {
    const out = 'out' in n && Array.isArray(n.out) ? n.out : [];
    for (const [i, e] of out.entries()) {
      if (e.probByClass !== undefined) validateProbByClass(e, `узел «${n.id}», ребро ${i + 1} → «${e.to}»`, known);
      if (e.classes === undefined) continue;
      const where = `узел «${n.id}», ребро ${i + 1} → «${e.to}»`;
      /**
       * (a) A class route in a network WITHOUT classes. The field would silently
       * mean nothing: on screen "urgent items go separately", in the physics —
       * one shared flow.
       */
      if (known.size === 0) {
        throw new ResourceError(
          `${where}: маршрут задан по классам, но классов в сети нет (SourceCfg.classes не задан) — `
          + 'ограничение не действовало бы, а выглядело бы действующим',
        );
      }
      if (!Array.isArray(e.classes) || e.classes.length === 0) {
        throw new ResourceError(
          `${where}: список классов пуст — ребро оказалось бы закрыто для ВСЕХ, `
          + 'что не отличить от опечатки. Убери поле, если ребро общее',
        );
      }
      /**
       * (b) A typo in an id. An unknown class = an edge open to nobody: part of
       * the flow would run into a branch point with no exit for it.
       */
      for (const cid of e.classes) {
        if (!known.has(cid)) {
          throw new ResourceError(
            `${where}: класса «${cid}» в сети нет (известны: ${[...known].join(', ')}) — `
            + 'ребро было бы закрыто для всех',
          );
        }
      }
    }
  }

  /**
   * (c) A class without a single open exit at a node THAT THIS CLASS REACHES.
   *
   * 🔴 Rewritten after a false rejection: an exit used to be required for EVERY
   * class at EVERY annotated node, regardless of whether the class gets there at
   * all. That made a second routing stage impossible: "urgent → FAST, regular →
   * SLOW, and SLOW splits ITS flow between two warehouses" was rejected with
   * "no edge is open for class 'urgent' at SLOW" — although urgent items never
   * arrive at SLOW. The feature worked for exactly one branch point, and the
   * reason for rejection was the unproven claim "they would reach the node".
   *
   * Reachability is now COMPUTED: a traversal from the source entry along the
   * edges open to this class. The requirement stays exactly where it is true.
   */
  for (const cid of known) {
    for (const nodeId of reachableFor(net, cid)) {
      const node = net.nodes.find((x) => x.id === nodeId);
      if (node === undefined) continue;
      const out = 'out' in node && Array.isArray(node.out) ? node.out : [];
      if (out.length === 0 || !out.some((e) => e.classes !== undefined || e.probByClass !== undefined)) continue;
      // only an EXPLICIT zero from probByClass closes an edge; a shared prob of 0 keeps the old behaviour (existing networks unchanged)
      if (!out.some((e) => openFor(e, cid) && !zeroFor(e, cid))) {
        throw new ResourceError(
          `узел «${node.id}»: для класса «${cid}» не открыто ни одно исходящее ребро — `
          + 'заявки этого типа ДОХОДЯТ сюда и застряли бы, а в метриках это выглядело бы потерей',
        );
      }
    }
  }
}

/**
 * Validation of time-based routes. Silent errors it closes: a window outside the cycle or an
 * empty one (the edge would never open), different cycles at one branch point (boundaries cannot
 * be matched), and most importantly — a MOMENT when a class that reached the node has nowhere
 * to go: the item would crash the run midway or, worse, get stuck. Checked per segment between
 * window boundaries.
 */
export function validateTimeRoutes(net: NetworkCfg, known: Set<string>): void {
  for (const n of net.nodes) {
    const out = 'out' in n && Array.isArray(n.out) ? n.out : [];
    const gated = out.filter((e) => e.when !== undefined);
    if (gated.length === 0) continue;
    let period: number | undefined;
    for (const [i, e] of out.entries()) {
      if (e.when === undefined) continue;
      const where = `узел «${n.id}», ребро ${i + 1} → «${e.to}», окна времени`;
      const w = e.when as Partial<TimeWindows>;
      if (typeof w.period !== 'number' || !Number.isFinite(w.period) || w.period <= 0) throw new ResourceError(`${where}: цикл ${String(w.period)} — нужно число > 0 (сутки 24, неделя 168)`);
      if (period !== undefined && w.period !== period) throw new ResourceError(`${where}: цикл ${w.period}, а у соседнего ребра ${period} — на одной развилке цикл один`);
      period = w.period;
      if (!Array.isArray(w.windows) || w.windows.length === 0) throw new ResourceError(`${where}: окон нет — ребро не открывалось бы никогда`);
      for (const win of w.windows) {
        const ok = Array.isArray(win) && win.length === 2 && win.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= w.period!) && win[0] !== win[1]
          // window start = end of cycle — a window [24, 0] would never open; write 0 instead
          && win[0] !== w.period;
        if (!ok) throw new ResourceError(`${where}: окно ${JSON.stringify(win)} — нужно [с, до] внутри [0; ${w.period}], с ≠ до (через конец цикла — с > до)`);
      }
    }
    // window boundaries split the cycle into segments; within a segment the set of open edges is constant
    const cuts = new Set<number>([0]);
    for (const e of gated) for (const [a, b] of e.when!.windows) { cuts.add(a % period!); cuts.add(b % period!); }
    const pts = [...cuts].sort((a, b) => a - b);
    const mids = pts.map((p, k) => (p + (k + 1 < pts.length ? pts[k + 1]! : period!)) / 2);
    const classes: Array<string | undefined> = known.size > 0 ? [...known].filter((c) => reachableFor(net, c).has(n.id)) : [undefined];
    for (const cid of classes) {
      for (const t of mids) {
        const open = out.some((e) => (cid === undefined || (openFor(e, cid) && !zeroFor(e, cid))) && (e.when === undefined || inTimeWindows(e.when, t)));
        if (!open) {
          throw new ResourceError(
            `узел «${n.id}»: в момент ≈${+t.toFixed(2)} (цикл ${period}) ${cid !== undefined ? `классу «${cid}» ` : ''}некуда идти — все выходы закрыты по времени. Добавьте ребро без окна или окно на этот час`,
          );
        }
      }
    }
  }
}

/**
 * Validation of path memory (tags). Silent errors: a typo in a consequence tag (the weight would
 * never apply — "a skip costs nothing"), an empty tag, a weight < 0 / not a number.
 */
export function validateTags(net: NetworkCfg, known: Set<string> = new Set()): void {
  const defined = new Set<string>();
  for (const n of net.nodes) {
    const out = 'out' in n && Array.isArray(n.out) ? n.out : [];
    for (const e of out) {
      if (e.tag === undefined) continue;
      if (typeof e.tag !== 'string' || e.tag.trim() === '') throw new ResourceError(`узел «${n.id}», ребро → «${e.to}»: метка пути пустая`);
      defined.add(e.tag);
    }
  }
  for (const n of net.nodes) {
    const out = 'out' in n && Array.isArray(n.out) ? n.out : [];
    for (const [i, e] of out.entries()) {
      if (e.probByTag === undefined) continue;
      const where = `узел «${n.id}», ребро ${i + 1} → «${e.to}»`;
      const p = e.probByTag as unknown;
      if (typeof p !== 'object' || p === null || Array.isArray(p)) throw new ResourceError(`${where}: probByTag — объект «метка → доля»`);
      for (const [tg, v] of Object.entries(p as Record<string, unknown>)) {
        if (!defined.has(tg)) {
          throw new ResourceError(`${where}: последствие для метки «${tg}», но её не ставит ни одно ребро (есть: ${[...defined].join(', ') || 'нет'}) — опечатка, последствие не сработало бы`);
        }
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new ResourceError(`${where}: доля для метки «${tg}» = ${String(v)} — нужна доля ≥ 0`);
      }
    }
  }
  /*
   * Tagged items must keep an exit with weight > 0 at the node — by THE SAME arithmetic as
   * the engine's draw: for every class reaching the node and every time segment (route time
   * windows) — the open edges (classes, window, no explicit zero) and their weight
   * (tag ?? class share ?? prob). Previously an edge without probByTag counted with weight 1
   * and classes/windows were ignored: the check was green while the engine threw "nowhere to
   * go" or silently sent tagged items along an edge with prob 0.
   */
  for (const n of net.nodes) {
    const out = 'out' in n && Array.isArray(n.out) ? n.out : [];
    const tagsHere = new Set(out.flatMap((e) => Object.keys(e.probByTag ?? {})));
    if (tagsHere.size === 0) continue;
    const classes: Array<string | undefined> = known.size > 0 ? [...known].filter((c) => reachableFor(net, c).has(n.id)) : [undefined];
    for (const tg of tagsHere) {
      for (const cid of classes) {
        for (const t of segmentMids(out)) {
          const total = out.reduce((acc, e) => {
            if (cid !== undefined && !openFor(e, cid)) return acc;
            if (t !== undefined && e.when !== undefined && !inTimeWindows(e.when, t)) return acc;
            const w = e.probByTag !== undefined && Object.hasOwn(e.probByTag, tg) ? e.probByTag[tg]!
              : cid !== undefined && e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) ? e.probByClass[cid]!
                : e.prob;
            return acc + (Number.isFinite(w) && w > 0 ? w : 0);
          }, 0);
          if (!(total > 0)) {
            throw new ResourceError(
              `узел «${n.id}»: для заявок с меткой «${tg}»${cid !== undefined ? ` класса «${cid}»` : ''}${t !== undefined ? ` в момент ≈${+t.toFixed(2)}` : ''} все открытые выходы с долей 0 — они застряли бы`,
            );
          }
        }
      }
    }
  }
}

/** Midpoints of the segments between the node's window boundaries (no windows — a single "any moment"). */
function segmentMids(out: Edge[]): Array<number | undefined> {
  const gated = out.filter((e) => e.when !== undefined);
  if (gated.length === 0) return [undefined];
  const period = gated[0]!.when!.period;
  const cuts = new Set<number>([0]);
  for (const e of gated) for (const [a, b] of e.when!.windows) { cuts.add(a % period); cuts.add(b % period); }
  const pts = [...cuts].sort((a, b) => a - b);
  return pts.map((p, k) => (p + (k + 1 < pts.length ? pts[k + 1]! : period)) / 2);
}

/** Whether the edge is open to the class per its `classes` list. */
const openFor = (e: Edge, cid: string): boolean => e.classes === undefined || e.classes.includes(cid);
/** The edge is closed to the class by an EXPLICIT zero of its own share. */
const zeroFor = (e: Edge, cid: string): boolean => (
  e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) && e.probByClass[cid] === 0
);

/**
 * Validation of a class's own share on an edge. Silent errors it closes: the field in a
 * network without classes (it would mean nothing), a typo in a class id (the share would never
 * apply), a share for a class the edge is closed to by `classes` (a contradiction: which of
 * the two settings is true?), and a non-number / negative weight.
 */
function validateProbByClass(e: Edge, where: string, known: Set<string>): void {
  const p = e.probByClass!;
  if (typeof p !== 'object' || p === null || Array.isArray(p)) {
    throw new ResourceError(`${where}: probByClass должен быть объектом «класс → доля»`);
  }
  if (known.size === 0) {
    throw new ResourceError(`${where}: доли по классам заданы, но классов в сети нет — они бы не действовали, а выглядели бы действующими`);
  }
  for (const [cid, v] of Object.entries(p)) {
    if (!known.has(cid)) {
      throw new ResourceError(`${where}: доля для класса «${cid}», а его в сети нет (известны: ${[...known].join(', ')}) — опечатка, доля не применилась бы`);
    }
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new ResourceError(`${where}: доля класса «${cid}» = ${String(v)} — нужна конечная доля ≥ 0`);
    }
    if (e.classes !== undefined && !e.classes.includes(cid)) {
      throw new ResourceError(`${where}: доля для класса «${cid}», но ребро ему закрыто списком классов — какая из настроек правда?`);
    }
  }
}

/**
 * Nodes that items of class `cid` ACTUALLY reach.
 *
 * Breadth-first traversal from source entries along the edges open to this
 * class. A fork is expanded into all its branches: branches inherit the
 * parent's class, so openness is computed the same way as for a regular edge.
 */
function reachableFor(net: NetworkCfg, cid: string): Set<string> {
  const byId = new Map(net.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const n of net.nodes) {
    if (n.kind !== 'source') continue;
    // a class enters a source's entry only if that source generates it
    if (n.classes !== undefined && !n.classes.some((c) => c.id === cid)) continue;
    if (typeof n.route === 'string') queue.push(n.route);
  }
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (node === undefined) continue;
    if (node.kind === 'fork') {
      for (const b of node.branches) queue.push(b);
      continue;
    }
    const out = 'out' in node && Array.isArray(node.out) ? node.out : [];
    for (const e of out) {
      if (!openFor(e, cid)) continue;
      // weight 0 for the class — the edge is closed to it (only an explicit zero from probByClass counts; a shared prob of 0 behaves as before)
      if (zeroFor(e, cid)) continue;
      queue.push(e.to);
      // a retry may lead to the dead-letter queue — it is a node too, but has no exits of its own
      if (e.retry?.dlq !== undefined) queue.push(e.retry.dlq);
    }
  }
  return seen;
}

/**
 * Agent escalation into a step inside parallel branches. Step `to` "leads to a join barrier" if a barrier is reachable
 * from it along `out` edges (and a retry's exit to the dead-letter queue) without passing through a fork. An agent's
 * step is "inside the branches" if it is reachable from the branches of some fork before the barrier — there the item
 * is itself a branch, and the barrier will collect it. Returns the first agent step outside the branches together with
 * the barrier its escalation would arrive at; otherwise undefined.
 */
function escalationIntoBranches(net: NetworkCfg, to: string, agentSteps: string[]): { from: string; join: string } | undefined {
  const byId = new Map(net.nodes.map((n) => [n.id, n]));
  const outs = (id: string): string[] => {
    const node = byId.get(id);
    if (node === undefined || !('out' in node) || !Array.isArray(node.out)) return [];
    const r: string[] = [];
    for (const e of node.out) {
      r.push(e.to);
      if (e.retry?.dlq !== undefined) r.push(e.retry.dlq);
    }
    return r;
  };
  // the barrier ahead of step `to`, with no fork on the way
  let join: string | undefined;
  {
    const seen = new Set<string>();
    const queue = [to];
    while (queue.length > 0 && join === undefined) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const node = byId.get(id);
      if (node === undefined || node.kind === 'fork') continue;
      if (node.kind === 'join') { join = id; break; }
      queue.push(...outs(id));
    }
  }
  if (join === undefined) return undefined;
  // steps inside the branches: from the branches of each fork up to the barrier
  const inside = new Set<string>();
  for (const f of net.nodes) {
    if (f.kind !== 'fork') continue;
    const queue = [...f.branches];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const node = byId.get(id);
      if (node === undefined || node.kind === 'join') continue;
      inside.add(id);
      if (node.kind === 'fork') queue.push(...node.branches);
      else queue.push(...outs(id));
    }
  }
  const from = agentSteps.find((s) => !inside.has(s));
  return from === undefined ? undefined : { from, join };
}

/** Whether the network has at least one station staffed from the pool. */
export function usesPool(net: NetworkCfg): boolean {
  return net.nodes.some((n) => n.kind === 'station' && n.staffedBy === 'pool');
}

/** The resource's stations in skill declaration order — for metrics and labels. */
export function stationsOfResource(r: ResourceCfg): string[] {
  return Object.keys(r.skills);
}
