/**
 * Б-291 / Б-290 / Б-11: КОГДА заявки реально доходят до шага — для L004 («людей 0, а заявки приходят»).
 *
 * Раньше L004 сравнивал смену шага с приходом В СИСТЕМУ (`arrivalAt` источника): в черновике колл-центра «вторая
 * линия: с 0 до 9 людей 0» — но с 0 до 8 нет людей и у операторов, до второй линии ночью не доходит ничего (Б-291).
 * С маршрутами по времени суток (`when`) L004 молчал целиком (Б-290), у шагов общего пула — тоже (Б-11).
 *
 * Здесь — окна прихода по времени, без чисел потока: множество моментов, в которые на узел МОЖЕТ прийти заявка.
 * Прогоняем по сети от входа на прямой оси времени [0; H) (система стартует пустой, как прогон), до неподвижной точки:
 *  · вход — моменты, где интенсивность профиля > 0 (класс со своим профилем — свой поток), минус закрытый календарь;
 *  · шаг — выпускает, только когда на нём есть люди (свои смены с перерывами; у шага пула — хоть один человек с
 *    навыком в смене, «по звонку» тоже считается); пришедшее без людей копится и выходит в первый же отрезок со
 *    сменой (дальше считаем, что очередь разобрана: загрузку здесь не знаем). Б-350: начатая работа доделывается —
 *    выпуск продлевается за конец смены и за конец прихода на опору длительности работы (среднее·(1 + 2·cv));
 *    `finishQueue` (сколько дорабатывают очередь, без загрузки не знаем) — не дальше той же опоры;
 *  · дорога — сдвиг на время в пути (опора: среднее·(1 ± 2·cv)), партия — ещё ожидание рейса / таймаута;
 *  · fork — каждой ветви всё, что пришло; join — выпускает в моменты прихода ветвей;
 *  · ребро с окнами времени (`when`) пропускает только в своих окнах; ребро, закрытое классу, — не пропускает.
 *
 * Чего здесь НЕТ (окна от этого только у́же реальных — L004 может промолчать, но не солжёт «заявки приходят» там,
 * где их нет — кроме дорог с очень длинным хвостом): задержек согласований / планёрок, повторов с паузой, записи
 * с опозданием, правил «придержать запуск», расписаний совместных ресурсов. Отрезок со сменой после накопления
 * помечен целиком — при длинной очереди хвост выпуска может уйти дальше (тоже у́же реального).
 *
 * Не сошлось (больше `MAX_ITER` проходов) или сеть не разобрать — `null`: вызывающий берёт прежнее поведение. Не сошёлся
 * только расчёт с хвостом работы (`spill`) — `spill` = `at` (ревью В3: иначе пропадал весь L004).
 */
import { calendarClosed, expandBreaks, inTimeWindows, type RateProfile } from '@ops/core';
import { sourceRoute, SANDBOX_SINK, SANDBOX_DLQ, type SandboxNet, type SandboxStation, type SandboxEdge } from '../logic/sandbox.js';

/** отрезки [a; b) по возрастанию, не пересекаются */
export type Iv = Array<[number, number]>;

const EPS = 1e-9;
const MAX_ITER = 400;
const LCM_CAP = 20_000;

function norm(xs: Iv): Iv {
  const s = xs.filter(([a, b]) => b - a > EPS).sort((x, y) => x[0] - y[0]);
  const out: Iv = [];
  for (const [a, b] of s) {
    const l = out[out.length - 1];
    if (l !== undefined && a <= l[1] + EPS) l[1] = Math.max(l[1], b);
    else out.push([a, b]);
  }
  return out;
}
const union = (a: Iv, b: Iv): Iv => norm([...a, ...b]);
export function intersect(a: Iv, b: Iv): Iv {
  const out: Iv = [];
  let i = 0; let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i]![0], b[j]![0]);
    const hi = Math.min(a[i]![1], b[j]![1]);
    if (hi - lo > EPS) out.push([lo, hi]);
    if (a[i]![1] < b[j]![1]) i++; else j++;
  }
  return out;
}
function minus(a: Iv, b: Iv, H: number): Iv {
  const comp: Iv = [];
  let prev = 0;
  for (const [x, y] of b) { if (x > prev) comp.push([prev, x]); prev = Math.max(prev, y); }
  if (prev < H) comp.push([prev, H]);
  return intersect(a, comp);
}
const same = (a: Iv, b: Iv): boolean => a.length === b.length && a.every(([x, y], k) => Math.abs(x - b[k]![0]) < 1e-7 && Math.abs(y - b[k]![1]) < 1e-7);
const clip = (xs: Iv, H: number): Iv => norm(xs.map(([a, b]): [number, number] => [Math.max(0, a), Math.min(H, b)]));

/** ступени «до until» (с периодом — по циклу) → отрезки, где значение > 0 */
function stepsOn(steps: Array<{ until: number; on: boolean }>, period: number | undefined, H: number, tailOn = false): Iv {
  const out: Iv = [];
  const last = steps[steps.length - 1]?.until ?? 0;
  const cyc = period ?? last;
  for (let c = 0; ; c++) {
    const off = c * cyc;
    if (off >= H || (period === undefined && c > 0)) break;
    let from = 0;
    for (const s of steps) { if (s.on) out.push([off + from, off + s.until]); from = s.until; }
    if (cyc <= 0) break;
  }
  if (period === undefined && tailOn) out.push([last, H]);
  return clip(out, H);
}

function profileOn(p: RateProfile, H: number): Iv {
  if (p.kind !== 'piecewise') return [[0, H]]; // синусоида: amp ≤ base — нули только в точках
  const steps = p.steps.map((s) => ({ until: s.until, on: s.rate > 0 }));
  const last = p.steps[p.steps.length - 1]!;
  if (p.after === 'repeat') return stepsOn(steps, last.until, H);
  return stepsOn(steps, undefined, H, p.after === 'hold' && last.rate > 0);
}

/** смена → отрезки, где в смене есть хоть кто-то (перерывы учтены; «по звонку» — доступен) */
function staffOn(s: { steps: Array<{ until: number; servers: number; onCall?: unknown }>; period?: number; breaks?: Array<{ from: number; to: number; servers?: number }> }, H: number): Iv {
  const x = expandBreaks(s as Parameters<typeof expandBreaks>[0]);
  return stepsOn(x.steps.map((st) => ({ until: st.until, on: st.servers > 0 || (st as { onCall?: unknown }).onCall !== undefined })), x.period, H);
}

function gcd(a: number, b: number): number { while (b > 0) [a, b] = [b, a % b]; return a; }
/** НОК периодов (с точностью до 1/1000); слишком длинный — наибольший период */
function lcmOf(ps: number[]): number {
  const q = ps.filter((p) => p > 0).map((p) => Math.round(p * 1000));
  if (q.length === 0) return 0;
  let l = q[0]!;
  for (const p of q.slice(1)) { l = (l / gcd(l, p)) * p; if (l / 1000 > LCM_CAP) return Math.max(...ps); }
  return l / 1000;
}

export interface ArrivalWindows {
  H: number;
  /** окна прихода на узел (объединение по потокам) */
  at: Record<string, Iv>;
  /**
   * Б-350: то же, но выпуск шага продлён на хвост работы (начатое доделывается после конца смены / прихода). Шире
   * `at`; части, которых нет в `at`, — только «доделанное к концу» (по DES — единицы заявок за недели).
   */
  spill: Record<string, Iv>;
  /** когда на шаге есть люди (свои смены / люди пула с навыком), закрытый календарь вычтен */
  staffed: Record<string, Iv>;
  /** Б-11: то же без календаря — смены как они есть (для поиска часов «ни у кого нет смены») */
  crew: Record<string, Iv>;
}

/** отрезки окна `when` на [0; H) */
function whenOn(w: NonNullable<SandboxEdge['when']>, H: number): Iv {
  const out: Iv = [];
  for (let off = 0; off < H; off += w.period) {
    for (const [a, b] of w.windows) {
      if (a < b) out.push([off + a, off + b]);
      else { out.push([off + a, off + w.period]); out.push([off, off + b]); }
    }
  }
  return clip(out, H);
}

function edgePasses(e: SandboxEdge, cid: string | undefined): boolean {
  if (e.to === SANDBOX_SINK || e.to === SANDBOX_DLQ) return false;
  if (e.classes !== undefined && (cid === undefined || !e.classes.includes(cid))) return false;
  const own = cid !== undefined && e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) ? e.probByClass[cid]! : e.prob;
  const tag = Object.values(e.probByTag ?? {}).some((v) => v > 0);
  // ребро с окном может оказаться единственным открытым — движок берёт его и при весе 0
  return own > 0 || tag || e.when !== undefined;
}

/**
 * выпуск шага по отрезкам: со сменой — то, что пришло, и накопленное без людей; без смены — копится.
 * Б-350: начатая работа доделывается (движок не отнимает её ни в конец смены, ни в обед, ни при закрытом календаре;
 * у «дорабатывающих очередь» `finishQueue` — тем более), и заявка, взятая в последний миг прихода, выходит позже.
 * Поэтому выпуск продлеваем за конец каждого отрезка начала работ на `tail` — опору длительности работы (как у
 * дороги: среднее·(1 + 2·cv), с самым медленным темпом и исполнителем). Хвост дальше опоры не берём: окна остаются
 * у́же реальных там, где очередь на шаге длинная (её без загрузки не знаем).
 */
function stationOut(inp: Iv, staffed: Iv, H: number, tail: number): Iv {
  const cuts = [...new Set([0, H, ...inp.flat(), ...staffed.flat()])].filter((x) => x >= 0 && x <= H).sort((a, b) => a - b);
  const has = (xs: Iv, m: number): boolean => xs.some(([a, b]) => m >= a && m < b);
  const start: Iv = [];
  let backlog = false;
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k]!; const b = cuts[k + 1]!;
    if (b - a <= EPS) continue;
    const m = (a + b) / 2;
    const s = has(staffed, m); const i = has(inp, m);
    if (s) {
      if (i || backlog) start.push([a, b]);
      backlog = false;
    } else if (i) backlog = true;
  }
  return clip(norm(start).map(([a, b]): [number, number] => [a, b + tail]), H);
}

/**
 * Б-350: опора длительности работы шага для потока `cid` — среднее·(1 + 2·cv) (как у дороги), умноженное на самый
 * медленный темп (`servicePace`, за ступенями — 1) и делённое на самую малую скорость человека пула с навыком шага.
 * Время класса — как в движке: своё у класса (`serviceMean` / `serviceCv`) — на всех шагах, иначе — шага.
 */
function serviceTail(net: SandboxNet, st: SandboxStation, cid: string | undefined): number {
  const entry = net.stations.find((s) => s.id === sourceRoute(net));
  const c = cid === undefined ? undefined : (net.source.classes ?? []).find((x) => x.id === cid);
  const own = c !== undefined && (c.serviceMean !== undefined || c.serviceCv !== undefined);
  const mean = own ? (c!.serviceMean ?? entry?.serviceMean ?? 1) : st.serviceMean;
  const cv = own ? (c!.serviceCv ?? entry?.serviceCv ?? 1) : st.serviceCv;
  const pace = Math.max(1, ...(st.servicePace?.steps ?? []).map((x) => x.factor));
  const speeds = st.staffedBy === 'pool' ? (net.resources ?? []).map((r) => r.skills[st.id]).filter((v): v is number => v !== undefined && v > 0) : [];
  const speed = speeds.length > 0 ? Math.min(...speeds) : 1;
  const t = (mean * (1 + 2 * cv) * pace) / speed;
  return Number.isFinite(t) && t > 0 ? t : 0;
}

/** выпуск шага по отрезкам (прежний, без хвоста работы): со сменой — то, что пришло, и накопленное без людей; без смены — копится */
function stationOutCore(inp: Iv, staffed: Iv, H: number, finishQueue: number): Iv {
  const cuts = [...new Set([0, H, ...inp.flat(), ...staffed.flat()])].filter((x) => x >= 0 && x <= H).sort((a, b) => a - b);
  const has = (xs: Iv, m: number): boolean => xs.some(([a, b]) => m >= a && m < b);
  const out: Iv = [];
  let backlog = false;
  let prevWork = false;
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k]!; const b = cuts[k + 1]!;
    if (b - a <= EPS) continue;
    const m = (a + b) / 2;
    const s = has(staffed, m); const i = has(inp, m);
    if (s) {
      if (i || backlog) out.push([a, b]);
      prevWork = i || backlog;
      backlog = false;
    } else {
      if (finishQueue > 0 && prevWork) out.push([a, Math.min(b, a + finishQueue)]);
      if (i) backlog = true;
      prevWork = false;
    }
  }
  return norm(out);
}

export function arrivalWindows(net: SandboxNet): ArrivalWindows | null {
  try {
    const people = net.resources ?? [];
    const periods: number[] = [];
    let flat = 1;
    const prof = net.source.profile;
    const noteProfile = (p: RateProfile | undefined): void => {
      if (p === undefined) return;
      if (p.kind === 'sinusoid') { periods.push(p.period); return; }
      const last = p.steps[p.steps.length - 1]!.until;
      if (p.after === 'repeat') periods.push(last); else flat = Math.max(flat, last);
    };
    noteProfile(prof);
    for (const c of net.source.classes ?? []) noteProfile(c.profile);
    const noteStaff = (s: { steps: Array<{ until: number }>; period?: number } | undefined): void => {
      if (s === undefined) return;
      if (s.period !== undefined) periods.push(s.period); else flat = Math.max(flat, s.steps[s.steps.length - 1]?.until ?? 0);
    };
    for (const st of net.stations) noteStaff(st.staffing);
    for (const r of people) noteStaff(r.staffing);
    const allOut = [...net.stations.map((s) => s.out), ...(net.transits ?? []).map((t) => t.out), ...(net.joins ?? []).map((j) => j.out)];
    for (const out of allOut) for (const e of out) if (e.when !== undefined) periods.push(e.when.period);
    const L = lcmOf(periods);
    let delay = 0;
    for (const t of net.transits ?? []) {
      delay += t.meanTime * (1 + 2 * t.cv) + (t.batch !== undefined ? (t.batch.period ?? t.batch.timeout ?? 0) : 0);
    }
    const H = 4 * Math.max(L, flat, 1) + delay;
    const closed = net.calendar !== undefined ? clip(calendarClosed(net.calendar), H) : [];

    // смены шагов: свои или пул (хоть один человек с навыком)
    const staffed: Record<string, Iv> = Object.create(null) as Record<string, Iv>;
    const crew: Record<string, Iv> = Object.create(null) as Record<string, Iv>;
    for (const st of net.stations) {
      let on: Iv;
      if (st.staffedBy === 'pool') {
        on = [];
        for (const r of people) {
          if (r.skills[st.id] === undefined) continue; // скорость > 0 проверяет валидатор
          on = union(on, r.staffing === undefined ? [[0, H]] : staffOn(r.staffing, H));
        }
      } else on = st.staffing === undefined ? [[0, H]] : staffOn(st.staffing, H);
      crew[st.id] = on;
      staffed[st.id] = minus(on, closed, H);
    }

    // потоки: без классов — один; с классами — каждый класс (свой профиль или общий поток)
    const mainOn = (): Iv => (prof !== undefined ? profileOn(prof, H) : net.source.lambda > 0 ? [[0, H]] : []);
    const streams: Array<{ cid: string | undefined; src: Iv }> = [];
    const cls = net.source.classes ?? [];
    if (cls.length === 0) streams.push({ cid: undefined, src: mainOn() });
    else for (const c of cls) {
      if (c.profile !== undefined) streams.push({ cid: c.id, src: profileOn(c.profile, H) });
      else if (c.share > 0) streams.push({ cid: c.id, src: mainOn() });
    }

    const stById = new Map(net.stations.map((s) => [s.id, s] as const));
    const trById = new Map((net.transits ?? []).map((t) => [t.id, t] as const));
    const fkById = new Map((net.forks ?? []).map((f) => [f.id, f] as const));
    const jnById = new Map((net.joins ?? []).map((j) => [j.id, j] as const));
    const whenCache = new Map<SandboxEdge, Iv>();
    const entry = sourceRoute(net);
    // ревью В3 (Б-350): узлы на петле (переделка, возврат). Хвост работы на петле прибавлялся на каждом проходе —
    // окно росло на хвост за проход и при долгой паузе прихода не сходилось за MAX_ITER. На петле приход ограничиваем
    // окнами без хвоста, продлёнными на сумму хвостов шагов ВЫШЕ по пути (кроме самого узла): каждый шаг прибавляет
    // свой хвост один раз на выпуск; цепочки без петель — как были.
    const succ = (id: string): string[] => {
      const st = stById.get(id); if (st !== undefined) return st.out.map((e) => e.to);
      const tr = trById.get(id); if (tr !== undefined) return tr.out.map((e) => e.to);
      const jn = jnById.get(id); if (jn !== undefined) return jn.out.map((e) => e.to);
      const fk = fkById.get(id); if (fk !== undefined) return [...fk.branches];
      return [];
    };
    /** куда доходит каждый узел (без него самого, если он не на петле) */
    const reach = new Map<string, Set<string>>();
    for (const id of [...stById.keys(), ...trById.keys(), ...jnById.keys(), ...fkById.keys()]) {
      const seen = new Set<string>(); const todo = succ(id);
      while (todo.length > 0) {
        const x = todo.pop()!;
        if (seen.has(x)) continue;
        seen.add(x); todo.push(...succ(x));
      }
      reach.set(id, seen);
    }
    const onLoop = (id: string): boolean => reach.get(id)?.has(id) === true;
    const tailOf = (st: SandboxStation, cid: string | undefined): number => Math.max(serviceTail(net, st, cid), st.finishQueue === true ? st.serviceMean : 0);
    /**
     * окна прихода по всем потокам (и по каждому потоку — приход на узлы); `withTail` — Б-350: выпуск шага продлён на
     * хвост работы; `base` — приход без хвоста по потокам (для узлов на петле)
     */
    const run = (withTail: boolean, base?: Array<Map<string, Iv>>): { at: Record<string, Iv>; per: Array<Map<string, Iv>> } | null => {
      const at: Record<string, Iv> = Object.create(null) as Record<string, Iv>;
      const per: Array<Map<string, Iv>> = [];
      for (const [si, { cid, src }] of streams.entries()) {
        const inp = new Map<string, Iv>([[entry, minus(src, closed, H)]]);
        const capOf = new Map<string, number>();
        const cap = (id: string, xs: Iv): Iv => {
          const b = base?.[si]?.get(id);
          if (!withTail || b === undefined || !onLoop(id)) return xs;
          if (!capOf.has(id)) capOf.set(id, net.stations.reduce((acc, st) => acc + (st.id !== id && reach.get(st.id)!.has(id) ? tailOf(st, cid) : 0), 0));
          const up = capOf.get(id)!;
          return intersect(xs, clip(b.map(([x, y]): [number, number] => [x, y + up]), H));
        };
        let changed = true;
        let iter = 0;
        while (changed) {
          if (++iter > MAX_ITER) return null;
          changed = false;
          const next = new Map<string, Iv>([[entry, inp.get(entry)!]]);
          const push = (to: string, xs: Iv): void => { next.set(to, union(next.get(to) ?? [], cap(to, xs))); };
          for (const [id, xs] of inp) {
            if (xs.length === 0) continue;
            const st: SandboxStation | undefined = stById.get(id);
            const tr = trById.get(id);
            const fk = fkById.get(id);
            const jn = jnById.get(id);
            let out: Iv; let edges: SandboxEdge[];
            if (st !== undefined) { out = withTail ? stationOut(xs, staffed[id]!, H, tailOf(st, cid)) : stationOutCore(xs, staffed[id]!, H, st.finishQueue === true ? st.serviceMean : 0); edges = st.out; }
            else if (tr !== undefined) {
              const lo = tr.meanTime * Math.max(0, 1 - 2 * tr.cv);
              const wait = tr.batch === undefined ? 0 : tr.batch.period ?? tr.batch.timeout ?? H;
              const hi = tr.meanTime * (1 + 2 * tr.cv) + wait;
              out = clip(xs.map(([a, b]): [number, number] => [a + lo, b + hi]), H);
              edges = tr.out;
            } else if (fk !== undefined) { for (const b of fk.branches) push(b, xs); continue; }
            else if (jn !== undefined) { out = xs; edges = jn.out; }
            else continue;
            for (const e of edges) {
              if (!edgePasses(e, cid)) continue;
              let w = out;
              if (e.when !== undefined) {
                if (!whenCache.has(e)) whenCache.set(e, whenOn(e.when, H));
                w = intersect(out, whenCache.get(e)!);
              }
              push(e.to, w);
            }
          }
          for (const [id, xs] of next) if (!same(xs, inp.get(id) ?? [])) changed = true;
          for (const id of inp.keys()) if (!next.has(id)) changed = true;
          // монотонно: окна только растут (накопленное не исчезает) — иначе неподвижной точки может не быть
          for (const [id, xs] of inp) next.set(id, union(next.get(id) ?? [], xs));
          inp.clear();
          for (const [id, xs] of next) inp.set(id, xs);
        }
        for (const [id, xs] of inp) at[id] = union(at[id] ?? [], xs);
        per.push(inp);
      }
      return { at, per };
    };
    const core = run(false);
    if (core === null) return null;
    const at = core.at;
    // ревью В3: хвостовой расчёт не сошёлся — окна без хвоста (не null: иначе пропадает весь L004)
    const spill = run(true, core.per)?.at ?? at;
    // проверка, что inTimeWindows и whenOn говорят одно (дешёвая страховка от ошибки в окнах через полночь)
    for (const e of whenCache.keys()) {
      const w = whenCache.get(e)!;
      for (const t of [0.25, e.when!.period / 2]) if (inTimeWindows(e.when!, t) !== w.some(([a, b]) => t >= a && t < b)) return null;
    }
    return { H, at, spill, staffed, crew };
  } catch {
    return null;
  }
}

/**
 * Где окно приёма шага пересекается с приходом: части [a; b) в координатах цикла (с периодом — по всем копиям
 * цикла на оси; без периода — только сама [a; b)). Пусто — в эти часы на шаг ничего не приходит.
 */
export function arrivingIn(w: ArrivalWindows, id: string, a: number, b: number, period: number | undefined): Iv {
  const xs = w.at[id] ?? [];
  const pieces: Iv = [];
  const n = period !== undefined && period > 0 ? Math.ceil(w.H / period) : 1;
  for (let c = 0; c < n; c++) {
    const off = period !== undefined ? c * period : 0;
    for (const [x, y] of intersect(xs, [[a + off, Math.min(b + off, w.H)]])) pieces.push([x - off, y - off]);
  }
  return norm(pieces);
}

/**
 * Б-350: как `arrivingIn`, но часть прихода продлена на хвост работы выше по пути (`spill`): начатое доделывается после
 * конца смены, и заявка доходит до шага позже («с 18 до 22.3», а не «до 22»). Берём только отрезки `spill`, которые
 * касаются прихода `at`: окно, куда доходит лишь «доделанное к концу» (по DES — единицы заявок за недели), новой
 * находки не рождает. Прихода по `at` нет — пусто, как раньше.
 */
export function arrivingWithTail(w: ArrivalWindows, id: string, a: number, b: number, period: number | undefined): Iv {
  const core = arrivingIn(w, id, a, b, period);
  const full = arrivingIn({ ...w, at: w.spill }, id, a, b, period);
  const touches = ([x, y]: [number, number]): boolean => core.some(([c, d]) => c <= y + EPS && x <= d + EPS);
  return union(core, full.filter(touches));
}

/**
 * Б-11: цикл смен людей пула с навыком шага — НОК их периодов; у кого-то смена без периода (после последней
 * ступени его нет до конца прогона) — `undefined`, цикла нет.
 */
export function poolCycle(net: SandboxNet, stationId: string): number | undefined {
  const ps: number[] = [];
  for (const r of net.resources ?? []) {
    if (r.skills[stationId] === undefined || r.staffing === undefined) continue;
    if (r.staffing.period === undefined) return undefined;
    ps.push(r.staffing.period);
  }
  return ps.length === 0 ? 0 : lcmOf(ps);
}

/** дополнение отрезков на [a; b) */
export function gaps(xs: Iv, a: number, b: number): Iv {
  const out: Iv = [];
  let prev = a;
  for (const [x, y] of intersect(xs, [[a, b]])) { if (x > prev + EPS) out.push([prev, x]); prev = Math.max(prev, y); }
  if (b > prev + EPS) out.push([prev, b]);
  return out;
}
