/**
 * Ф50-Б3 — РЕСУРС КАК СУЩНОСТЬ: пул исполнителей и квалификация.
 *
 * До сих пор прибор принадлежал станции (`servers: 3` — счётчик ВНУТРИ узла).
 * Это модель конвейера, где у каждого станка свой оператор. В отделе продаж
 * наоборот: людей меньше, чем направлений, и один человек закрывает несколько
 * станций — с РАЗНОЙ скоростью, потому что квалификация у него разная.
 *
 * Здесь — чистая часть: проверка конфигурации и порядок выбора. Физика захвата
 * живёт в `sim.ts`, но правила выбора вынесены сюда, чтобы их можно было
 * проверить на бумаге, не гоняя симулятор.
 *
 * ⚠ Случайности в этом модуле НЕТ и не будет: и выбор исполнителя, и выбор
 * заявки полностью детерминированы. Это сильнее инварианта «новая случайность —
 * из отдельного потока ГСЧ»: поток вообще не появляется, значит бит-в-бит
 * воспроизводимость прежних прогонов не может пострадать в принципе.
 */
import type { ClassCfg, Edge, NetworkCfg, ResourceCfg, StationCfg } from './sim.js';
import type { Dist } from './dist.js';
import { validateStaffing, expandBreaks, inTimeWindows, type TimeWindows } from './staffing.js';
import { sample, timeDistProblem } from './dist.js';

export class ResourceError extends Error {}

/**
 * Ф50-Б3 (ревью, HIGH): навык проверяется ТОЛЬКО по собственным ключам.
 *
 * `skills['toString']` — унаследованная функция, а не undefined: станция с таким
 * id проходила проверку «есть ли кому здесь работать», попадала в ранг
 * несуществующим исполнителем, и длительность считалась как `dur / функция`,
 * то есть NaN. Замер ревьюера: TH = 0 при 1003 «обслуженных» и без единого
 * исключения. Служебные имена прототипа в этом проекте уже ломали хранилища
 * (взлом-аудит-5), здесь тот же класс через другую дверь.
 */
export function skillOf(skills: Record<string, number>, station: string): number | undefined {
  return Object.prototype.hasOwnProperty.call(skills, station) ? skills[station] : undefined;
}

/**
 * Проверка пула. Отказ ГРОМКИЙ на старте (jidoka), потому что все ошибки этого
 * рода тихие: станция без единого исполнителя не падает — она просто НИКОГДА
 * никого не обслуживает, и по итогам прогона это выглядит как «очередь растёт»,
 * то есть как вывод о бизнесе, а не как испорченный ввод.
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
    // Ревью-Б3 (LOW): `trim` — чтобы ядро и интерфейс сходились в том, что
    // считать пустым id: UI ругался на строку из пробелов, ядро её принимало
    if (typeof r.id !== 'string' || r.id.trim() === '') throw new ResourceError(`${where}: пустой id`);
    if (seen.has(r.id)) throw new ResourceError(`${where}: id повторяется — исполнители обязаны различаться`);
    seen.add(r.id);
    // id ресурса и id узла в одном пространстве имён спутали бы человека со
    // станцией в метриках и в интерфейсе — это разные сущности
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

    /* Ф50-Б4: многозадачность. Дробное «полтора дела в руках» и отрицательная
       цена переключения — это не модель, а испорченный ввод; молча округлить
       значило бы посчитать другую систему, чем задал человек. */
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

    // П3б (Б-90): исход прохода у агента пула — доли на проход, эскалация — на станцию сети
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
        // Б-188 (ревью 7a6d8d8, LOW): эскалация в шаг параллельных веток с шага вне их — заявка дошла бы до барьера,
        // не пройдя через fork, и прогон упал бы посреди окна. Отказ сразу, словами.
        const bad = escalationIntoBranches(net, to.id, Object.keys(r.skills ?? {}));
        if (bad !== undefined) {
          throw new ResourceError(`${where}: агент, эскалация «${to.id}» — этот шаг ведёт на барьер «${bad.join}» параллельных веток, `
            + `а заявка с шага агента «${bad.from}» через fork не проходила: барьеру нечего собирать. `
            + 'Эскалируйте на шаг вне веток (до fork или после барьера) или поставьте агента на шаг внутри тех же веток');
        }
      }
    }

    // U2-П2 (Б-505): своя форма времени человека — только на станциях его навыка, распределение — пробным сэмплом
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
      // ступени и период проверяет общая арифметика Б2, а вот значение «в смене»
      // у ЧЕЛОВЕКА двоичное: 0 или 1. Тройка здесь означала бы, что один человек
      // работает за троих, и мощность пула выросла бы втихую
      validateStaffing(r.staffing);
      // У6: дежурство «по звонку» с многозадачностью не согласовано (отклик в PS делился бы между делами)
      if (r.staffing.steps.some((x) => x.onCall !== undefined) && ((r.concurrency ?? 1) > 1 || (r.switchCost ?? 0) > 0)) {
        throw new ResourceError(`${where}: «по звонку» вместе с несколькими делами в руках не поддержан — отклик делился бы между делами; задайте одно дело в руках`);
      }
      // П2.3: перерыв — тоже ступень (развёрнутая), и у человека на нём тоже только 0 или 1
      for (const [j, stp] of expandBreaks(r.staffing).steps.entries()) {
        if (stp.servers !== 0 && stp.servers !== 1) {
          throw new ResourceError(
            `${where}, расписание, ступень ${j + 1}: «${stp.servers}» — у человека только 0 (не в смене) или 1 (в смене)`,
          );
        }
      }
    }
  }

  // станция из пула без единого исполнителя обслужит РОВНО НОЛЬ заявок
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
 * U2-П2 (Б-505): `ResourceCfg.serviceAt` — своя форма времени человека. Ошибки тихие: ключ без навыка не
 * сработал бы никогда (у человека нет работы на той станции); класс со своим временем на той же станции
 * сделал бы неясным, чьё время действует (класса или человека) — отказ, а не выбор молча.
 */
function validateOwnService(net: NetworkCfg, r: ResourceCfg, where: string): void {
  const at = r.serviceAt as unknown;
  if (at === null || typeof at !== 'object' || Array.isArray(at)) throw new ResourceError(`${where}: своя форма времени (serviceAt) — объект «станция → распределение»`);
  const classes = net.nodes.flatMap((n) => (n.kind === 'source' ? n.classes ?? [] : []));
  for (const [sid, d] of Object.entries(at as Record<string, Dist>)) {
    if (skillOf(r.skills, sid) === undefined) {
      throw new ResourceError(`${where}: своя форма времени на «${sid}», а навыка на эту станцию нет — человек там не работает, форма не сработала бы`);
    }
    // ревью U2-П2 (LOW): те же проверки формы, что у времени шага (cv < 0 / NaN иначе молча давали бы среднее)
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
 * Проверка станции, объявившей себя пулевой. Отдельно от `validateResources`,
 * потому что срабатывает и когда пул вовсе не задан.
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
 * Порядок, в котором станция разбирает свободных исполнителей: сначала САМЫЙ
 * БЫСТРЫЙ по этому навыку, при равной скорости — по порядку объявления в пуле.
 *
 * Почему детерминированно и почему именно так. Случайный выбор потребовал бы
 * нового потока ГСЧ и лишил бы результат воспроизводимости на ровном месте;
 * «первый свободный» же означал бы, что медленный новичок систематически
 * перехватывает работу у мастера, и эффект квалификации в замере пропал бы.
 *
 * Возвращает ИНДЕКСЫ в массиве `resources` — стабильный ключ, не строка.
 */
export function rankResourcesForStation(net: NetworkCfg, stationId: string): number[] {
  const list = net.resources ?? [];
  const idx: number[] = [];
  for (const [i, r] of list.entries()) if (skillOf(r.skills, stationId) !== undefined) idx.push(i);
  return idx.sort((a, b) => {
    const sa = skillOf(list[a]!.skills, stationId)!;
    const sb = skillOf(list[b]!.skills, stationId)!;
    if (sa !== sb) return sb - sa; // быстрее — раньше
    return a - b;                  // ничья — порядок объявления
  });
}

/**
 * Принадлежит ли мощность станции ей ОДНОЙ.
 *
 * Это водораздел для загрузки ρ. Если каждый исполнитель станции работает
 * ТОЛЬКО на неё, серверо-время однозначно её, и ρ считается как всегда. Как
 * только исполнитель делится между станциями, «доля занятых приборов станции»
 * перестаёт существовать как величина: знаменатель принадлежит нескольким
 * узлам сразу. Тогда честный ответ — NaN и подпись, а не правдоподобное число.
 */
export function hasExclusiveCapacity(net: NetworkCfg, stationId: string): boolean {
  const list = net.resources ?? [];
  const mine = list.filter((r) => skillOf(r.skills, stationId) !== undefined);
  if (mine.length === 0) return false;
  return mine.every((r) => Object.keys(r.skills).length === 1);
}

/** Сколько исполнителей вообще умеют работать на станции (штатная мощность). */
export function skilledCount(net: NetworkCfg, stationId: string): number {
  return (net.resources ?? []).filter((r) => skillOf(r.skills, stationId) !== undefined).length;
}

/**
 * Ф50-Б5 — проверка триггерных правил.
 *
 * Все ошибки этого рода ТИХИЕ: правило на несуществующую станцию просто никогда
 * не сработает, а порог отпускания выше порога включения даст вечно включённое
 * правило — и то и другое выглядит как «верёвка не помогает», то есть как вывод
 * о системе, а не как испорченный ввод.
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
      // В4: «+люди на шаг»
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
    // В4: задержка реакции — конечная, ≥ 0
    if (r.delay !== undefined && (typeof r.delay !== 'number' || !Number.isFinite(r.delay) || r.delay < 0)) {
      throw new ResourceError(`${where}: задержка реакции ${String(r.delay)} — нужно конечное число ≥ 0`);
    }
  }
}

/**
 * Ф50-Б6 — проверка классов заявок.
 *
 * Ошибки здесь тихие ровно так же, как у правил: класс с нулевой долей просто
 * никогда не появится, а два класса с одним приоритетом дадут дисциплину,
 * зависящую от порядка объявления, — и результат будет выглядеть выводом о
 * системе, а не следствием испорченного ввода.
 */
export function validateClasses(net: NetworkCfg): void {
  /**
   * 🔴 Ревью Б6 (BLOCKER, найдено Codex): классы читались у ПЕРВОГО источника с
   * ними, а заявки остальных источников молча падали в ПОСЛЕДНИЙ класс чужого
   * набора — метрики по классам выглядели валидными, но состав потока был
   * неверным. Это ровно то «правдоподобное число», против которого написан
   * весь блок. Пока движок не умел вести несколько наборов, сеть с классами и
   * несколькими источниками была запрещена целиком.
   *
   * Ф54-cls СНИМАЕТ запрет: класс теперь берётся из СОБСТВЕННОГО источника
   * заявки, а набор классов — объединение по всем источникам. Запрет заменён
   * тремя проверками, каждая из которых стережёт ровно тот способ, каким тихая
   * порча могла бы вернуться. Убрать любую из них — значит снова получить
   * правдоподобные метрики на неверном составе потока.
   */
  const allSources = net.nodes.filter((n) => n.kind === 'source');
  const withClasses = allSources.filter((n) => n.classes !== undefined);
  if (withClasses.length > 0) {
    /**
     * (1) Источник БЕЗ классов рядом с источником С классами. Его заявки не
     * получили бы `cls` вовсе, а `enqueue` кладёт такую запись на полку
     * ПОСЛЕДНЕГО класса — та же порча, только через другую дверь: поток
     * «самотёком» полностью зачёлся бы как самый неважный класс.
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
       * 🔴 Ревью Б6 (HIGH, найдено Codex): своё распределение класса уходило в
       * `sample` без единой проверки. Отрицательное среднее давало
       * ОТРИЦАТЕЛЬНУЮ длительность и планировало завершение В ПРОШЛОМ — вместо
       * громкого отказа до прогона. Проверяем тем же приёмом, что и терпение
       * источника: пробный сэмпл с фиксированным квантилем.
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
     * В5: одинаковый приоритет у двух классов больше НЕ ошибка. Раньше он был
     * неопределённостью дисциплины (кто важнее, решал бы порядок в массиве); теперь
     * у него своё правило — ОДНА общая очередь по времени прихода, без обгонов и
     * вытеснения между равными («вид случая»). Порядок в списке по-прежнему не решает
     * ничего — это стережёт замок «переставили источники — числа те же».
     */
  }

  /**
   * Ф54-cls, проверки (2) и (3) — уже по ОБЪЕДИНЕНИЮ классов всех источников.
   * Внутристочниковые проверки выше их не заменяют: обе ошибки возникают именно
   * на стыке двух корректных по отдельности источников.
   */
  const seenGlobal = new Map<string, { c: ClassCfg; src: string }>();
  for (const n of withClasses) {
    for (const c of n.classes!) {
      const prev = seenGlobal.get(c.id);
      if (prev !== undefined) {
        /**
         * (2) Один id, разные свойства. Класс «срочный» у двух источников — это
         * ОДНА полка очереди и ОДНА строка метрик. Если приоритет или своё
         * обслуживание у них разные, то на полку легли бы заявки с несовпадающей
         * физикой, а на экране была бы одна строка — с числом, которое ничего не
         * описывает.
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
        // В5: время «вид × станция» — тоже свойство полки: две записи = две физики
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
       * (3) До В5 здесь был запрет на ОДИН приоритет у разных классов разных источников.
       * Теперь это общая очередь по приходу (см. выше), порядок обхода источников её не
       * меняет: выбор внутри уровня идёт по номеру постановки, а не по номеру полки.
       */
    }
  }

  validateClassRoutes(net, new Set(seenGlobal.keys()));
}

/**
 * В5: проверка `ClassCfg.serviceAt` — объект «станция → распределение». Ключ обязан быть
 * СТАНЦИЕЙ: опечатка в имени иначе молча оставила бы виду время станции, и число вышло бы
 * правдоподобным. Распределение — тем же пробным сэмплом, что у `service` класса.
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

/** В5: совпадают ли два (необязательных) набора «станция → время» — по ключам, без учёта порядка. */
function sameServiceAt(a: Record<string, Dist> | undefined, b: Record<string, Dist> | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && sameDist(a[k], b[k]));
}

/** Совпадают ли два (необязательных) распределения покомпонентно. */
function sameDist(a: Dist | undefined, b: Dist | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.mean !== b.mean) return false;
  const cvA = 'cv' in a ? a.cv : undefined;
  const cvB = 'cv' in b ? b.cv : undefined;
  return cvA === cvB;
}

/**
 * У7 — проверка режима раздачи работы. Ошибки тихие: опечатка в id человека — порядок/доля
 * не применились бы; человек без навыка на станции в «своих» — заявки ждали бы его вечно;
 * режим на станции со своими приборами — поле ничего не значило бы.
 * Границы первой версии «ждать своего» названы вслух: классы, вытеснение и конечный буфер
 * станции с ней не согласованы (порядок выдачи и приём по ёмкости рассчитаны на «любой свободный»).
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
      // Б-273: случайный свободный по весам. Опечатка в id — вес молча не применился бы; вес < 0 / NaN — розыгрыш
      // без смысла; все веса 0 — то же, что «первый свободный», но выглядело бы розыгрышем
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
      // U2-П2 (Б-505): «дольше всех без работы» определено для человека с одним делом в руках: при нескольких
      // делах «свободен» значит «есть свободные руки», и момент «стал без работы» теряет смысл
      const multi = (net.resources ?? []).find((r) => skillOf(r.skills, n.id) !== undefined && (r.concurrency ?? 1) > 1);
      if (multi !== undefined) throw new ResourceError(`${where}: «дольше всех без работы» при нескольких делах в руках («${multi.id}», дел ${multi.concurrency}) не поддержан — у такого человека нет момента «остался без работы»`);
      continue;
    }
    throw new ResourceError(`${where}: неизвестный режим «${String(d.mode)}» (any / priority / owner / weighted / idle)`);
  }
}

/**
 * Ф54-cls — проверка МАРШРУТОВ ПО ТИПУ ЗАЯВКИ (`Edge.classes`).
 *
 * Все три ошибки здесь тихие ровно в том смысле, который этот проект считает
 * худшим: сеть прогоняется, числа выходят правдоподобные, а описывают они не ту
 * систему, которую собрал человек.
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
       * (а) Маршрут по классу в сети БЕЗ классов. Поле молча ничего не значило
       * бы: на экране «срочные едут отдельно», в физике — общий поток.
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
       * (б) Опечатка в id. Неизвестный класс = ребро, доступное никому: часть
       * потока упёрлась бы в развилку, где для неё нет ни одного выхода.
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
   * (в) Класс без единого доступного выхода на узле, КУДА ЭТОТ КЛАСС ДОХОДИТ.
   *
   * 🔴 Переписано после независимого ревью (HIGH, ложный отказ): раньше выход
   * требовался от КАЖДОГО класса на КАЖДОМ размеченном узле, без учёта того,
   * попадает ли класс туда вообще. Из-за этого нельзя было собрать вторую
   * ступень маршрута: «срочные → FAST, обычные → SLOW, а SLOW делит СВОЙ поток
   * между двумя складами» отказывало словами «для класса „срочный" не открыто
   * ни одно ребро на SLOW» — при том что срочные в SLOW не приходят никогда.
   * Фича работала ровно на одну развилку, а причина отказа была недоказанным
   * утверждением «дошли бы до узла».
   *
   * Теперь достижимость СЧИТАЕТСЯ: обход от входа источника по рёбрам,
   * доступным этому классу. Требование остаётся ровно там, где оно истинно.
   */
  for (const cid of known) {
    for (const nodeId of reachableFor(net, cid)) {
      const node = net.nodes.find((x) => x.id === nodeId);
      if (node === undefined) continue;
      const out = 'out' in node && Array.isArray(node.out) ? node.out : [];
      if (out.length === 0 || !out.some((e) => e.classes !== undefined || e.probByClass !== undefined)) continue;
      // У5: закрывает только ЯВНЫЙ ноль из probByClass; общий prob 0 — как до У5 (сети прежние)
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
 * У8 — проверка маршрута по времени. Тихие ошибки, которые она закрывает: окно вне цикла
 * или пустое (ребро не открывалось бы никогда), разные циклы на одной развилке (стыков не
 * сопоставить), и главное — МОМЕНТ, когда классу, дошедшему до узла, некуда идти: заявка
 * упала бы посреди прогона или, хуже, застряла. Проверяется по отрезкам между границами окон.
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
          // У8 (ревью LOW): начало окна = конец цикла — окно [24, 0] не открывалось бы никогда; пишите 0
          && win[0] !== w.period;
        if (!ok) throw new ResourceError(`${where}: окно ${JSON.stringify(win)} — нужно [с, до] внутри [0; ${w.period}], с ≠ до (через конец цикла — с > до)`);
      }
    }
    // границы окон делят цикл на отрезки; внутри отрезка набор открытых рёбер постоянен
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
 * У9 — проверка памяти пути. Тихие ошибки: опечатка в метке последствия (вес не применился
 * бы никогда — «пропуск ничего не стоит»), пустая метка, вес < 0 / не число.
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
   * У9 (ревью MED): у помеченных на узле обязан остаться выход с весом > 0 — по ТОЙ ЖЕ
   * арифметике, что розыгрыш движка: для каждого класса, доходящего до узла, и каждого
   * отрезка времени (окна У8) — открытые рёбра (classes, окно, не явный ноль) и их вес
   * (метка ?? доля класса ?? prob). Раньше ребро без probByTag считалось с весом 1 и
   * classes/окна не учитывались: проверка была зелёной, а движок бросал «некуда идти» или
   * молча уводил помеченных по ребру с prob 0.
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

/** У8/У9: середины отрезков между границами окон узла (без окон — один «любой момент»). */
function segmentMids(out: Edge[]): Array<number | undefined> {
  const gated = out.filter((e) => e.when !== undefined);
  if (gated.length === 0) return [undefined];
  const period = gated[0]!.when!.period;
  const cuts = new Set<number>([0]);
  for (const e of gated) for (const [a, b] of e.when!.windows) { cuts.add(a % period); cuts.add(b % period); }
  const pts = [...cuts].sort((a, b) => a - b);
  return pts.map((p, k) => (p + (k + 1 < pts.length ? pts[k + 1]! : period)) / 2);
}

/** Ф54-cls: открыто ли ребро классу по списку `classes`. */
const openFor = (e: Edge, cid: string): boolean => e.classes === undefined || e.classes.includes(cid);
/** У5: ребро закрыто классу ЯВНЫМ нулём своей доли. */
const zeroFor = (e: Edge, cid: string): boolean => (
  e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) && e.probByClass[cid] === 0
);

/**
 * У5 — проверка своей доли ребра у класса. Тихие ошибки, которые она закрывает:
 * поле в сети без классов (ничего бы не значило), опечатка в id класса (доля никогда
 * не применилась бы), доля класса, которому ребро закрыто `classes` (противоречие:
 * какая из двух настроек правда?), и не-число/отрицательный вес.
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
 * Ф54-cls — узлы, куда РЕАЛЬНО попадают заявки класса `cid`.
 *
 * Обход в ширину от входов источников по рёбрам, доступным этому классу.
 * Расщепитель (fork) раскрывается по всем ветвям: ветви наследуют класс
 * родителя, поэтому доступность считается так же, как у обычного ребра.
 */
function reachableFor(net: NetworkCfg, cid: string): Set<string> {
  const byId = new Map(net.nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const n of net.nodes) {
    if (n.kind !== 'source') continue;
    // класс попадает во вход источника, только если этот источник его порождает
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
      // У5: вес 0 для класса — ребро ему закрыто (ставим только явный ноль из probByClass, общий prob 0 — как раньше)
      if (zeroFor(e, cid)) continue;
      queue.push(e.to);
      // повтор уводит в мёртвую очередь — она тоже узел, но своих выходов не имеет
      if (e.retry?.dlq !== undefined) queue.push(e.retry.dlq);
    }
  }
  return seen;
}

/**
 * Б-188: эскалация агента в шаг внутри параллельных веток. Шаг `to` «ведёт на барьер», если по рёбрам `out` (и уходу
 * повтора в мёртвую очередь) из него достижим барьер, не проходя через fork. Шаг агента «внутри веток», если он достижим
 * из ветвей какого-нибудь fork до барьера — там заявка сама ветвь, и барьер её соберёт. Возвращает первый шаг агента
 * вне веток и барьер, на который пришла бы его эскалация; иначе undefined.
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
  // барьер впереди шага `to`, без fork по пути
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
  // шаги внутри веток: от ветвей каждого fork до барьера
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

/** Есть ли в сети хоть одна станция, работающая от пула. */
export function usesPool(net: NetworkCfg): boolean {
  return net.nodes.some((n) => n.kind === 'station' && n.staffedBy === 'pool');
}

/** Список станций ресурса в порядке объявления навыков — для метрик и подписей. */
export function stationsOfResource(r: ResourceCfg): string[] {
  return Object.keys(r.skills);
}
