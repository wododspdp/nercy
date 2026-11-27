/**
 * Б-189 / Б-171 (23.11.2026, умолчание: подсказка линтера, физика ядра не менялась): «буфер 0 в круге» — статически,
 * по структуре сети, без прогона.
 *
 * Блокировка (ядро): шаг с конечным буфером (`inputCap: k`, чаще всего 0) при полном буфере принимает заявку только
 * на свободного исполнителя. Нет его — сделавший держит готовую заявку у себя (свои приборы шага-источника или человек
 * пула, Ф50-Б3) и ждёт. Кто кого ждёт:
 *  • цель — своя станция: ждут её приборы (они сами держат готовое — так замыкается круг). Смена не размыкает круг:
 *    приборов по расписанию не больше штата, и все они могут держать готовое (ядро так же, ревью fix-b189-lint: № 265);
 *  • цель — шаг пула: ждут всех людей с навыком на него. Держащий, у кого навык есть, продолжает сам (Ф50-Б3, Б-172)
 *    — он никого не ждёт (занятый кабинет здесь не в счёт: такой круг разрывает ядро, Б-185).
 * Тупик (Б-186) = набор держателей, каждый из которых может ждать только держателей этого же набора. Ищем его так же,
 * как детектор `stuckBlocked` в ядре, — наибольшей неподвижной точкой, но над структурой, а не над состоянием:
 * держатель остаётся, пока у него есть ожидание, все адресаты которого тоже остались. Круг в остатке — L030.
 * Подвижным (как в ядре) считается: цель без предела буфера, сети с правилами (`rules`
 * меняют приборы), шаг пула с раздачей «ждать своего» (`dispatch: owner`), буфер ≥ 1 при терпении (ушедший освобождает
 * место), дорога / барьер / сток.
 *
 * Это НЕОБХОДИМОЕ условие тупика, не достаточное: прогон встанет, только если все в круге разом держат готовое.
 * Поэтому — предупреждение, прогон оно не запирает. Замер на корпусе 900 сетей ревью 22.11 (сиды 1–10, окно 20 000 ч):
 * L030 на 30 сетях; все 9 тупиков детектора Б-186 на окне 1500 ч — среди них; на длинном окне встали 12 из 30, на
 * остальных 18 тупик за это окно не случился. Рычаг по замеру: снять предел буфера у ЛЮБОГО одного шага круга — тупика
 * нет ни на одной из 30; буфер +1 на всех шагах круга — тупик остался на 11 из 12 вставших (№ 27, 564, 760 — 10 сидов
 * из 10).
 *
 * L031 (Б-171): шаг пула без буфера, куда ведёт шаг пула, у которого есть держатель без навыка на цель, а человек с
 * навыком на цель — общий с источником. Готовое у держателя ждёт этого человека за всей очередью источника (Б-161,
 * общая очередь по давности); со сменой за время вне смены копится очередь — поток почти не лечится. Не тупик:
 * физика буфера 0. Сеть Б-171 (бот + h со сменой 9–18): буфер B 0 → 1 → 2 → пусто — bot.served 2578 → 4488 → 5497 →
 * 6086, ожидание на A 7,26 → 3,54 → 1,68 → 0,03 (без смены у h: 5403 → 5468, ожидание 0,02 → 0,005).
 * Б-213: только при смене у общего человека — без смены эффект почти нулевой (см. цифры выше), находка была шумом.
 */
import { poolAgentCore } from './agent.js';
import type { SandboxNet, SandboxStation, SandboxEdge } from './sandbox.js';

export interface BufferProblem {
  code: 'L030_ZERO_BUFFER_CYCLE' | 'L031_POOL_ZERO_BUFFER_SHARED' | 'L032_FORK_ZERO_BUFFER_HANDS';
  /** JSON Pointer в пакете — `inputCap` первого шага круга (L030), шага-цели (L031) или первой ветви без буфера (L032) */
  path: string;
  text: string;
  /** шаги с конечным буфером, где рычаг (L030 — любой один из них без предела; L031 — цель) */
  steps: string[];
}

/** ребро может понести заявку: доля > 0 хоть у кого-то (общая, по классу, по метке) */
const live = (e: SandboxEdge): boolean =>
  e.prob > 0 || Object.values(e.probByClass ?? {}).some((p) => p > 0) || Object.values(e.probByTag ?? {}).some((p) => p > 0);

/** ожидание держателя: ребро шага `from` → цель `to` (конечный буфер); `need` — держатели, ВСЕ занятые которыми его держат */
interface Wait { from: string; to: string; need: string[] }

const own = (id: string): string => `st:${id}`;
const person = (id: string): string => `r:${id}`;

export function bufferProblems(net: SandboxNet): BufferProblem[] {
  const byId = new Map(net.stations.map((s, i) => [s.id, { s, i }]));
  const people = net.resources ?? [];
  const rules = (net.rules ?? []).length > 0;
  const patience = net.source.patienceMean !== undefined || (net.source.classes ?? []).some((c) => (c as { patienceMean?: unknown }).patienceMean !== undefined)
    || net.stations.some((s) => (s.patienceMean ?? 0) > 0); // U2-П9 (Б-861)
  const skilled = (t: string): string[] => people.filter((r) => r.skills[t] !== undefined).map((r) => r.id);
  // ревью слияния 23.11 (MEDIUM, утечка в обезличенном отчёте): в текстах — подпись человека, как в motivation.ts;
  // id — только когда подписи нет (обезличивание `anonymizeDeep` заменяет и то и другое)
  const nameOf = (id: string): string => { const r = people.find((q) => q.id === id); return r?.label?.trim() || id; };

  /** кого ждёт заявка с шага `from` к цели `to`; undefined — не ждёт никого навсегда (подвижно) */
  const needOf = (to: string, holderSkills: Record<string, number> | undefined): string[] | undefined => {
    const t = byId.get(to)?.s;
    if (t === undefined || t.inputCap === undefined) return undefined;
    // ушедший по нетерпению освобождает место в буфере ≥ 1 (при буфере 0 — нет), как в ядре
    if (patience && t.inputCap > 0) return undefined;
    if (t.staffedBy === 'pool') {
      if (t.dispatch?.mode === 'owner') return undefined;
      if (holderSkills !== undefined && holderSkills[to] !== undefined) return undefined; // продолжит сам
      // никто не умеет цель — ждать вечно (это ещё и ошибка L009); кругу пустое ожидание рёбер не даёт
      return skilled(to).map(person);
    }
    if (rules) return undefined;
    return [own(to)];
  };
  /** куда уходит заявка с шага: рёбра + эскалация агента шага (эскалация агента пула — ниже, только его заявки) */
  const targets = (s: SandboxStation): string[] => {
    const out = s.out.filter(live).map((e) => e.to);
    const a = s.agent;
    if (a?.escalateTo !== undefined && (a.escalateShare ?? 0) > 0) out.push(a.escalateTo);
    return out;
  };

  const waits = new Map<string, Wait[]>();
  const add = (h: string, w: Wait): void => { const l = waits.get(h); if (l === undefined) waits.set(h, [w]); else l.push(w); };
  for (const s of net.stations) {
    if (s.staffedBy === 'pool') continue;
    for (const to of targets(s)) {
      // возврат на себя (переделка) прибор берёт сам — ядро здесь не блокирует (замок «переделка на себя»)
      if (to === s.id) continue;
      const need = needOf(to, undefined);
      if (need !== undefined) add(own(s.id), { from: s.id, to, need });
    }
  }
  for (const r of people) {
    for (const sid of Object.keys(r.skills)) {
      const s = byId.get(sid)?.s;
      if (s === undefined || s.staffedBy !== 'pool') continue;
      const tos = targets(s);
      const esc = poolAgentCore(r)?.escalateTo;
      if (esc !== undefined) tos.push(esc);
      for (const to of tos) { const need = needOf(to, r.skills); if (need !== undefined) add(person(r.id), { from: sid, to, need }); }
    }
  }

  // наибольшая неподвижная точка: держатель остаётся, пока есть ожидание, все адресаты которого остались
  const alive = new Set(waits.keys());
  const ok = (w: Wait): boolean => w.need.every((n) => alive.has(n));
  for (let changed = true; changed;) {
    changed = false;
    for (const h of [...alive]) if (!(waits.get(h) ?? []).some(ok)) { alive.delete(h); changed = true; }
  }

  const out: BufferProblem[] = [];
  // круги: сильно связные компоненты остатка (держатель → его адресаты по годным ожиданиям); питающие круг — не круг
  const adj = (h: string): string[] => [...new Set((waits.get(h) ?? []).filter(ok).flatMap((w) => w.need))];
  const order = [...alive].sort();
  const reach = (from: string): Set<string> => {
    const seen = new Set<string>(); const st = [...adj(from)];
    while (st.length > 0) { const c = st.pop()!; if (seen.has(c)) continue; seen.add(c); st.push(...adj(c)); }
    return seen;
  };
  const R = new Map(order.map((h) => [h, reach(h)]));
  const done = new Set<string>();
  for (const h of order) {
    if (done.has(h) || !R.get(h)!.has(h)) continue;
    const comp = order.filter((x) => R.get(h)!.has(x) && R.get(x)!.has(h));
    for (const x of comp) done.add(x);
    const inComp = new Set(comp);
    const ws = comp.flatMap((x) => (waits.get(x) ?? []).filter((w) => ok(w) && w.need.every((n) => inComp.has(n))).map((w) => ({ x, w })));
    const steps = [...new Set(ws.map(({ w }) => w.to))].sort((a, b) => byId.get(a)!.i - byId.get(b)!.i);
    const who = comp.map((x) => {
      if (x.startsWith('r:')) return `человек «${nameOf(x.slice(2))}»`;
      const st = byId.get(x.slice(3))!.s;
      return `приборы «${st.id}» (${st.servers})`;
    });
    const links = [...new Set(ws.map(({ x, w }) => `${x.startsWith('r:') ? `«${nameOf(x.slice(2))}» с «${w.from}»` : `«${w.from}»`} → «${w.to}»`))];
    const label = (id: string): string => {
      const st = byId.get(id)!.s;
      const who = st.staffedBy === 'pool' ? `шаг пула: ${skilled(id).map((p) => `«${nameOf(p)}»`).join(', ')}` : `свои ×${st.servers}`;
      return `«${id}» (${who}, буфер ${st.inputCap})`;
    };
    out.push({
      code: 'L030_ZERO_BUFFER_CYCLE',
      path: `/model/stations/${byId.get(steps[0]!)!.i}/inputCap`,
      steps,
      text: `круг без места для готового: ${who.join(' и ')} держат готовое и ждут друг друга — ${links.join('; ')}; буфер конечен у ${steps.map(label).join(', ')}. ` +
        `Когда все в круге разом держат готовое, поток встаёт навсегда (тупик; прогон покажет его в предупреждениях). ` +
        `Рычаг: снимите предел буфера у одного из шагов ${steps.map((x) => `«${x}»`).join(' / ')}`,
    });
  }

  // L031 (Б-171): ребро пул → пул без буфера, общий человек
  for (const s of net.stations) {
    if (s.staffedBy !== 'pool') continue;
    const viaOut = s.out.filter(live).map((e) => e.to);
    const tos = new Map<string, string[]>(); // цель → держатели без навыка на неё
    for (const r of people) {
      if (r.skills[s.id] === undefined) continue;
      const esc = poolAgentCore(r)?.escalateTo;
      for (const to of [...viaOut, ...(esc !== undefined ? [esc] : [])]) {
        const t = byId.get(to)?.s;
        if (t === undefined || t.staffedBy !== 'pool' || t.inputCap !== 0 || t.dispatch?.mode === 'owner' || r.skills[to] !== undefined) continue;
        const l = tos.get(to); if (l === undefined) tos.set(to, [r.id]); else if (!l.includes(r.id)) l.push(r.id);
      }
    }
    for (const [to, holders] of tos) {
      const shared = people.filter((r) => r.skills[s.id] !== undefined && r.skills[to] !== undefined);
      if (shared.length === 0) continue;
      // Б-213 (рекомендация принята по умолчанию, 23.11): только когда у общего человека есть смена (`staffing`) —
      // без смены эффект буфера почти нулевой (сеть Б-171 без смены: ожидание на A 0,02 → 0,005), находка — шум
      const shift = shared.filter((r) => r.staffing !== undefined).map((r) => `«${nameOf(r.id)}»`);
      if (shift.length === 0) continue;
      out.push({
        code: 'L031_POOL_ZERO_BUFFER_SHARED',
        path: `/model/stations/${byId.get(to)!.i}/inputCap`,
        steps: [to],
        text: `«${s.id}» → «${to}» (шаг пула без буфера): ${holders.map((h) => `«${nameOf(h)}»`).join(', ')} держит готовое к «${to}» и ждёт ${shared.map((r) => `«${nameOf(r.id)}»`).join(', ')}, ` +
          `а он(и) же ведёт «${s.id}» — готовое стоит за всей очередью «${s.id}»; ` +
          `у ${shift.join(', ')} смена — за время вне смены очередь копится, и поток почти не лечится`,
      });
    }
  }

  // L032 (Б-240, ревью слияния 23.11): fork, который не расщепит никогда. Ядро (Б-230) расщепляет, только если каждая
  // ветвь без буфера (`inputCap: 0`) сразу находит исполнителя: шагу пула — своего человека (руку при многозадачности),
  // своей станции — свой прибор. Людей (рук), умеющих хоть одну из набора таких ветвей, меньше, чем ветвей в наборе
  // (условие Холла), или у своей станции входов ветвей больше, чем приборов по расписанию, — расклада нет никогда.
  // Тот же расчёт, что `forkNeverSplits` ядра (детектор тупика), — по структуре, без прогона.
  const forkById = new Map((net.forks ?? []).map((f) => [f.id, f] as const));
  for (const f of net.forks ?? []) {
    const leaves: SandboxStation[] = [];
    const walk = (id: string, seen: Set<string>): void => {
      const sub = forkById.get(id);
      if (sub !== undefined) { if (!seen.has(id)) { seen.add(id); for (const b of sub.branches) walk(b, seen); } return; }
      const st = byId.get(id)?.s;
      if (st !== undefined) leaves.push(st);
    };
    const seen = new Set([f.id]);
    for (const b of f.branches) walk(b, seen);
    const zero = leaves.filter((st) => st.inputCap === 0); // «ждать своего» с конечным буфером запрещён ядром
    const zp = zero.filter((st) => st.staffedBy === 'pool');
    let why: string | null = null;
    let first: SandboxStation | undefined;
    if (zp.length > 0 && zp.length <= 12) {
      for (let mask = 1; mask < 1 << zp.length && why === null; mask++) {
        const sub = zp.filter((_, i) => (mask & (1 << i)) !== 0);
        const ppl = people.filter((r) => sub.some((st) => r.skills[st.id] !== undefined));
        const hands = ppl.reduce((a, r) => a + (r.concurrency ?? 1), 0);
        if (hands < sub.length) {
          const names = [...new Set(sub.map((st) => `«${st.id}»`))].join(', ');
          why = `у ветвей без буфера ${names} людей, умеющих их, ${hands}${ppl.length > 0 ? ` (${ppl.map((r) => `«${nameOf(r.id)}»`).join(', ')})` : ''} — меньше, чем ветвей (${sub.length})`;
          first = sub[0];
        }
      }
    }
    if (why === null && !rules) {
      const cnt = new Map<SandboxStation, number>();
      for (const st of zero) if (st.staffedBy !== 'pool') cnt.set(st, (cnt.get(st) ?? 0) + 1);
      for (const [st, c] of cnt) {
        const mx = Math.max(st.staffing === undefined ? st.servers : 0, ...(st.staffing?.steps ?? []).map((x) => x.servers),
          ...(st.staffing?.breaks ?? []).map((b) => (b as { servers?: number }).servers ?? 0));
        if (c > mx) { why = `у своей станции «${st.id}» без буфера входов ветвей ${c}, а приборов не бывает больше ${mx}`; first = st; break; }
      }
    }
    if (why === null || first === undefined) continue;
    out.push({
      code: 'L032_FORK_ZERO_BUFFER_HANDS',
      path: `/model/stations/${byId.get(first.id)!.i}/inputCap`,
      steps: [...new Set(zero.map((st) => st.id))],
      text: `fork «${f.id}» не расщепит никогда: ${why}. Каждая ветвь без буфера должна начаться в миг расщепления — ` +
        `заявки перед fork встанут навсегда (или источник отбросит все), поток через fork — ноль`,
    });
  }
  return out;
}
