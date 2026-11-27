/**
 * Фаза 6 (§3в.1 плана): уровни. Любой узел раскрывается в свою карту
 * (компания → процесс → подпроцесс → шаг). Движок иерархии не знает — перед
 * прогоном вложенная карта РАЗВОРАЧИВАЕТСЯ в плоский граф; id развёрнутых узлов —
 * путь `родитель/узел` (стабилен, как требует §12).
 *
 * Вложенная карта — только станции; выход наружу — ребро в `@out` (дальше — по
 * выходам раскрытого узла, доли перемножаются). Ссылаться из вложенной карты на
 * узлы снаружи нельзя — громкая ошибка (иначе раскрытие молча меняло бы граф
 * вокруг). Скелет уровней — APQC PCF: код и имя процесса с обязательной ссылкой
 * на APQC (лицензия) — поле `pcf`.
 */
import type { SandboxNet, SandboxStation, SandboxEdge } from './sandbox.js';

export const LEVEL_OUT = '@out';
export const LEVEL_SEP = '/';
export const APQC_ATTRIBUTION = 'APQC Process Classification Framework® (PCF), © APQC, www.apqc.org';

export interface SubMap {
  /** вход вложенной карты (локальный id) */
  entry: string;
  stations: SandboxStation[];
  /** раскрытия уровнем ниже (по локальным id) */
  subnets?: Record<string, SubMap>;
  /** APQC PCF: код и имя процесса этого уровня */
  pcf?: { code: string; name: string };
}

export type LeveledNet = SandboxNet & { subnets?: Record<string, SubMap> };

function checkSub(parent: string, sub: SubMap): void {
  const ids = new Set<string>();
  for (const s of sub.stations) {
    if (s.id.includes(LEVEL_SEP)) throw new Error(`уровни: «${parent}» — id «${s.id}» с «/» (зарезервировано под путь)`);
    if (ids.has(s.id)) throw new Error(`уровни: «${parent}» — id «${s.id}» повторяется`);
    ids.add(s.id);
  }
  if (!ids.has(sub.entry)) throw new Error(`уровни: «${parent}» — вход «${sub.entry}» не среди станций`);
  for (const s of sub.stations) {
    for (const e of s.out) {
      if (e.to !== LEVEL_OUT && !ids.has(e.to)) {
        throw new Error(`уровни: «${parent}/${s.id}» ведёт в «${e.to}» — наружу только через «${LEVEL_OUT}»`);
      }
    }
  }
  for (const k of Object.keys(sub.subnets ?? {})) {
    if (!ids.has(k)) throw new Error(`уровни: «${parent}» — раскрыт «${k}», которого нет среди станций`);
  }
}

/**
 * Выходы раскрытого узла, умноженные на долю ребра в `@out`.
 *
 * Ревью фазы 6 (HIGH): движок перенормирует доли по рёбрам, ОТКРЫТЫМ классу. Если
 * у раскрытого узла выходы по классам, а шаг выходит в `@out` лишь частью потока,
 * простое перемножение меняет маршрут классов (замер ревью: ½ и ½ стало ⅔ и ⅓),
 * а точно закодировать это при Σ = 1 нельзя — громкий отказ. Точно разворачиваются:
 * выходы без классов (любой долей) и выход единственным ребром шага (доля 1).
 */
function exitEdges(e: SandboxEdge, parentOut: readonly SandboxEdge[], sole: boolean, where: string): SandboxEdge[] {
  if (e.retry !== undefined) {
    throw new Error('уровни: повтор на ребре в @out не поддержан — поставь повтор на выходе раскрытого узла');
  }
  if (!sole && parentOut.some((p) => p.classes !== undefined)) {
    throw new Error(
      `уровни: «${where}» выходит в @out частью потока, а у раскрытого узла выходы по классам — `
      + 'развернуть точно нельзя (доли классов исказятся). Сделай выход отдельным шагом с единственным ребром в @out',
    );
  }
  const out: SandboxEdge[] = [];
  for (const p of parentOut) {
    const cls = e.classes === undefined ? p.classes
      : p.classes === undefined ? e.classes : e.classes.filter((c) => p.classes!.includes(c));
    // ревью (MED): классы не пересеклись — такого пути нет вовсе (как в removeStation), не «ребро для никого»
    if (cls !== undefined && cls.length === 0) continue;
    out.push({
      to: p.to,
      prob: e.prob * p.prob,
      ...(cls !== undefined ? { classes: [...cls] } : {}),
      ...(p.retry !== undefined ? { retry: { ...p.retry } } : {}),
    });
  }
  return out;
}

/** Развернуть один раскрытый узел (рекурсивно). Возвращает станции с путями. */
function expand(prefix: string, sub: SubMap, parentOut: readonly SandboxEdge[], parentStation: SandboxStation): SandboxStation[] {
  checkSub(prefix, sub);
  const path = (id: string): string => `${prefix}${LEVEL_SEP}${id}`;
  const out: SandboxStation[] = [];
  for (const s of sub.stations) {
    const edges: SandboxEdge[] = s.out.flatMap((e) => (e.to === LEVEL_OUT
      ? exitEdges(e, parentOut, s.out.length === 1, path(s.id))
      : [{ ...e, to: path(e.to), ...(e.classes ? { classes: [...e.classes] } : {}) }]));
    // ключи рёбер вложенной карты — локальные: в развёрнутом графе ключ снимается (выдаст стор)
    for (const e of edges) delete e.key;
    // пул: станция раскрытого узла берёт людей так же, как он
    const st: SandboxStation = {
      ...s,
      id: path(s.id),
      out: edges,
      ...(parentStation.staffedBy === 'pool' && s.staffedBy === undefined ? { staffedBy: 'pool' as const } : {}),
    };
    const deeper = sub.subnets?.[s.id];
    if (deeper !== undefined) {
      // вход в раскрытую станцию уровнем ниже — её вход
      out.push(...expand(path(s.id), deeper, st.out, st));
    } else {
      out.push(st);
    }
  }
  // рёбра внутри уровня, ведущие в раскрытую уровнем ниже станцию, — на её вход
  const entryOf = (id: string): string => {
    let cur = id;
    let map = sub;
    let pre = prefix;
    for (;;) {
      const local = cur.slice(pre.length + 1);
      const d = map.subnets?.[local];
      if (d === undefined) return cur;
      pre = cur;
      cur = `${cur}${LEVEL_SEP}${d.entry}`;
      map = d;
    }
  };
  for (const st of out) for (const e of st.out) if (e.to.startsWith(`${prefix}${LEVEL_SEP}`)) e.to = entryOf(e.to);
  return out;
}

/**
 * Плоская сеть для прогона. Сеть без раскрытий возвращается как есть (тот же
 * объект). Вход в раскрытый узел ведёт на вход его карты (рекурсивно); навыки
 * людей на раскрытом узле переходят на все его шаги.
 */
export function flattenLevels(net: LeveledNet): SandboxNet {
  const subs = net.subnets;
  if (subs === undefined || Object.keys(subs).length === 0) return net;
  const top = new Set(net.stations.map((s) => s.id));
  for (const k of Object.keys(subs)) if (!top.has(k)) throw new Error(`уровни: раскрыт «${k}», которого нет в сети`);
  // ревью (LOW): «/» в id верхнего уровня совпал бы с путём развёрнутого шага
  for (const id of top) if (id.includes(LEVEL_SEP)) throw new Error(`уровни: id «${id}» с «/» — зарезервировано под путь развёрнутого шага`);
  // ревью (MED): правило «верёвки» смотрит на станцию — на раскрытом узле очереди больше нет
  for (const r of net.rules ?? []) {
    if (r.watch.kind === 'queue' && subs[r.watch.station] !== undefined) {
      throw new Error(`уровни: правило «${r.id}» следит за очередью раскрытого узла «${r.watch.station}» — укажи шаг его карты`);
    }
  }

  const stations: SandboxStation[] = [];
  const replaced = new Map<string, string[]>(); // раскрытый id → id его шагов
  for (const s of net.stations) {
    const sub = subs[s.id];
    if (sub === undefined) { stations.push({ ...s, out: s.out.map((e) => ({ ...e })) }); continue; }
    const steps = expand(s.id, sub, s.out, s);
    replaced.set(s.id, steps.map((x) => x.id));
    stations.push(...steps);
  }
  // вход раскрытого узла (рекурсивно до станции без раскрытия)
  const entryPath = (id: string): string => {
    let cur = id;
    let map: Record<string, SubMap> | undefined = subs;
    for (;;) {
      const local = cur.includes(LEVEL_SEP) ? cur.slice(cur.lastIndexOf(LEVEL_SEP) + 1) : cur;
      const d: SubMap | undefined = map?.[local];
      if (d === undefined) return cur;
      cur = `${cur}${LEVEL_SEP}${d.entry}`;
      map = d.subnets;
    }
  };
  for (const st of stations) for (const e of st.out) if (replaced.has(e.to)) e.to = entryPath(e.to);
  const retarget = (to: string): string => (replaced.has(to) ? entryPath(to) : to);
  const flat: SandboxNet = {
    ...net,
    source: { ...net.source, ...(net.source.route !== undefined ? { route: retarget(net.source.route) } : {}) },
    stations,
    ...(net.transits ? { transits: net.transits.map((t) => ({ ...t, out: t.out.map((e) => ({ ...e, to: retarget(e.to) })) })) } : {}),
    ...(net.joins ? { joins: net.joins.map((j) => ({ ...j, out: j.out.map((e) => ({ ...e, to: retarget(e.to) })) })) } : {}),
    ...(net.forks ? { forks: net.forks.map((f) => ({ ...f, branches: f.branches.map(retarget) })) } : {}),
    ...(net.resources ? {
      resources: net.resources.map((r) => {
        const skills: Record<string, number> = {};
        for (const [sid, k] of Object.entries(r.skills)) {
          const steps = replaced.get(sid);
          if (steps === undefined) skills[sid] = k;
          else for (const x of steps) skills[x] = k;
        }
        return { ...r, skills };
      }),
    } : {}),
  };
  delete (flat as LeveledNet).subnets;
  // описание раскрытого узла — про процесс, не про шаг; плоская сеть — только для движка
  if (flat.business !== undefined) {
    const b = { ...flat.business };
    for (const id of replaced.keys()) delete b[id];
    flat.business = b;
  }
  if (flat.source.route === undefined && net.stations[0] !== undefined && replaced.has(net.stations[0].id)) {
    flat.source = { ...flat.source, route: entryPath(net.stations[0].id) };
  }
  return flat;
}
