/**
 * П2 — ЧЕРНОВИК СХЕМЫ ИЗ ЖУРНАЛА. С незнакомым бизнесом самый трудный шаг — понять, как процесс
 * устроен на деле; этого часто не знает и сам владелец. Модуль ПРЕДЛАГАЕТ схему по журналу, с
 * доказательством у каждого элемента, а человек принимает или правит (решение Ф40 §7 «топологию не
 * выводим молча» соблюдено: это черновик с отчётом, а не тихая подмена схемы).
 *
 *  - шаги — этапы журнала; связи — переходы между событиями ОДНОЙ заявки (по времени начала), у каждой
 *    «N заявок прошли так» и доля; последний шаг заявки → выход;
 *  - редкие переходы (доля < `minShare`, по умолчанию 1%) в схему не идут — списком в отчёте;
 *  - вход — самый частый первый шаг (у схемы один вход); другие входы названы с долями;
 *  - время работы — среднее и разброс (конец − начало) по шагу (метка «замер, журнал N»); приборов —
 *    наблюдённая одновременность (оценка СНИЗУ: свободные люди в журнале не видны) — метка «условно»;
 *  - затем ритм недели, типы заявок и доли по классам — как у `ops log` (У10).
 */
import type { LogRecord } from './import-log.js';
import { observedConcurrency } from './estimate-from-log.js';
import { applyLogToNet, type WeekClock } from './log-profile.js';
import { MAX_SERVERS, validateSandbox, SANDBOX_SINK, type SandboxNet, type SandboxStation } from './sandbox.js';
import { stampLogMarks, type ParamMark } from './param-marks.js';
import { CV_MIN_N } from './origin.js';
import { cmpCode } from './cmp.js';

/** технический вход без работы: 16 приборов (П2.1: не от потолка схемы — иначе черновик из журнала менялся бы бит в бит) */
const ENTRY_SERVERS = 16;

export interface DiscoverReport {
  steps: Array<{ id: string; visits: number; serviceMean: number; serviceCv: number; servers: number }>;
  edges: Array<{ from: string; to: string; n: number; share: number }>;
  rare: Array<{ from: string; to: string; n: number; share: number }>;
  entries: Array<{ node: string; n: number; share: number }>;
  cases: number;
  /** что сделано из журнала (ритм, классы, доли — У10) */
  changes: string[];
  assumptions: string[];
  warnings: string[];
  /** ошибки проверки схемы у черновика — показать, черновик всё равно отдаётся */
  errors: string[];
}

const SYS = 'ВСЯ СИСТЕМА';
/** технический шаг-развилка входов (ревью П2): без работы, раздаёт заявки по замеренным входам */
export const ENTRY_ID = 'ВХОД';
/** доля заявок с одновременными шагами, начиная с которой черновик предупреждает о параллельной работе */
export const PARALLEL_WARN_SHARE = 0.05;
/** меньше визитов — разброс (cv) по выборке неустойчив: метка «условно», а не «замер» (порог — один, в origin.ts) */
export { CV_MIN_N };

export function discoverNet(records: readonly LogRecord[], clock: WeekClock, opts: { minShare?: number } = {}): { net: SandboxNet; report: DiscoverReport } {
  const minShare = opts.minShare ?? 0.01;
  if (records.length === 0) throw new Error('журнал пуст — черновик строить не из чего');
  if (records.every((r) => r.node === SYS)) throw new Error('в журнале нет колонки этапа (шаг процесса) — без неё схему не восстановить');
  if (!records.some((r) => r.id !== undefined)) throw new Error('в журнале нет номера заявки — шаги одной заявки не связать, переходы не восстановить');
  const u = clock.unitSec;

  // заявки → последовательности шагов по времени начала (или поступления)
  const byCase = new Map<string, LogRecord[]>();
  records.forEach((r, i) => { const id = r.id ?? `#${i}`; (byCase.get(id) ?? byCase.set(id, []).get(id)!).push(r); });
  const trans = new Map<string, Map<string, number>>();
  const first = new Map<string, number>();
  const caseCls = new Map<string, number>();
  const overlap = new Map<string, number>(); // «X ∥ Y» → в скольких заявках шаги шли одновременно
  const bump = (a: string, b: string) => { const m = trans.get(a) ?? new Map<string, number>(); m.set(b, (m.get(b) ?? 0) + 1); trans.set(a, m); };
  // ревью П2 (MED): без колонки «завершено» уход заявки не наблюдён НИГДЕ — тогда последний шаг считается завершённым
  const hasEnd = records.some((r) => r.end !== undefined);
  for (const list of byCase.values()) {
    // ревью П2 (HIGH): ничья по началу решалась порядком строк файла (фантомный цикл B ⇄ C) — теперь детерминированно
    const seq = [...list].sort((a, b) => ((a.start ?? a.arrival) - (b.start ?? b.arrival)) || ((a.end ?? Infinity) - (b.end ?? Infinity)) || cmpCode(a.node, b.node));
    first.set(seq[0]!.node, (first.get(seq[0]!.node) ?? 0) + 1);
    const c = seq.find((r) => r.cls !== undefined)?.cls;
    if (c !== undefined) caseCls.set(c, (caseCls.get(c) ?? 0) + 1);
    const seen = new Set<string>();
    for (let k = 0; k < seq.length; k++) {
      // незавершённая последняя запись — уход заявки не наблюдён
      if (k + 1 === seq.length && (seq[k]!.censored || (hasEnd && seq[k]!.end === undefined))) continue;
      const next = seq[k + 1];
      // ревью П2 (HIGH): следующий шаг начался ДО конца текущего — это параллельная работа, а не цепочка
      if (next !== undefined && seq[k]!.end !== undefined && (next.start ?? next.arrival) < seq[k]!.end!) {
        const key = [seq[k]!.node, next.node].sort().join(' ∥ ');
        if (!seen.has(key)) { overlap.set(key, (overlap.get(key) ?? 0) + 1); seen.add(key); }
      }
      bump(seq[k]!.node, next !== undefined ? next.node : SANDBOX_SINK);
    }
  }
  const cases = byCase.size;
  const entries = [...first.entries()].map(([node, n]) => ({ node, n, share: n / cases })).sort((a, b) => b.n - a.n);
  const warnings: string[] = [];
  if (!hasEnd) warnings.push('в журнале нет колонки «завершено»: уход заявок не наблюдён — последний шаг каждой заявки считается завершённым, время работы не измерено');
  // ревью П2 (HIGH): все заявки через главный вход завышали нагрузку на нём — теперь технический шаг «ВХОД» раздаёт по замеренным долям
  if (entries.length > 1) warnings.push(`входов несколько: ${entries.map((e) => `«${e.node}» ${(e.share * 100).toFixed(0)}%`).join(', ')} — в черновике технический шаг «${ENTRY_ID}» без работы раздаёт заявки по этим долям`);
  for (const [pair, n] of overlap) {
    if (n / cases >= PARALLEL_WARN_SHARE) warnings.push(`шаги ${pair} идут одновременно в ${(n / cases * 100).toFixed(0)}% заявок — черновик выстроил их цепочкой; если это параллельная работа, сделайте «⑂ параллельно+сборка», иначе время прохода завышено`);
  }

  // шаги: время работы, разброс, наблюдённая одновременность
  const nodes = [...new Set(records.map((r) => r.node))];
  const windowEnd = Math.max(...records.map((r) => r.end ?? r.start ?? r.arrival));
  const steps = nodes.map((id) => {
    const rs = records.filter((r) => r.node === id);
    const done = rs.filter((r) => r.start !== undefined && r.end !== undefined);
    const work = done.map((r) => (r.end! - r.start!) / u);
    const mean = work.length > 0 ? work.reduce((a, b) => a + b, 0) / work.length : NaN;
    const sd = work.length > 1 ? Math.sqrt(work.reduce((a, b) => a + (b - mean) ** 2, 0) / (work.length - 1)) : NaN;
    // ревью П2 (HIGH): незавершённые записи считались занятыми до конца окна («одновременно 399») — только завершённые
    const conc = observedConcurrency(done, windowEnd);
    if (conc > MAX_SERVERS) warnings.push(`шаг «${id}»: одновременно до ${conc} дел — больше предела схемы ${MAX_SERVERS}; поставлено ${MAX_SERVERS}, проверьте (возможна многозадачность)`);
    return { id, visits: rs.length, serviceMean: mean, serviceCv: mean > 0 && Number.isFinite(sd) ? sd / mean : 1, servers: Math.min(MAX_SERVERS, Math.max(1, conc)), workN: work.length };
  });
  for (const s of steps) if (!Number.isFinite(s.serviceMean)) warnings.push(`шаг «${s.id}»: в журнале нет начала и конца работы — время работы не измерено (поставлена заглушка 1, помечено «не задано»)`);

  // связи: доля ≥ minShare — в схему; реже — списком
  const edges: DiscoverReport['edges'] = [];
  const rare: DiscoverReport['rare'] = [];
  for (const [from, m] of trans) {
    const total = [...m.values()].reduce((a, b) => a + b, 0);
    for (const [to, n] of m) (n / total >= minShare ? edges : rare).push({ from, to, n, share: n / total });
  }
  edges.sort((a, b) => cmpCode(a.from, b.from) || b.n - a.n);
  rare.sort((a, b) => b.n - a.n);

  const stations: SandboxStation[] = steps.map((s) => {
    const out = edges.filter((e) => e.from === s.id);
    const tot = out.reduce((a, e) => a + e.n, 0);
    return {
      id: s.id,
      serviceMean: Number.isFinite(s.serviceMean) && s.serviceMean > 0 ? Math.round(s.serviceMean * 1e4) / 1e4 : 1,
      serviceCv: Math.round(s.serviceCv * 1e3) / 1e3,
      servers: s.servers,
      // шаг без наблюдённых выходов (заявки на нём ещё в работе) — уход в выход, сказано
      out: out.length > 0 ? out.map((e) => ({ to: e.to, prob: e.n / tot })) : [{ to: SANDBOX_SINK, prob: 1 }],
    };
  });
  for (const s of stations) if (!edges.some((e) => e.from === s.id)) warnings.push(`у шага «${s.id}» в журнале нет наблюдённых выходов — в черновике он ведёт в выход`);

  if (entries.length > 1) {
    stations.unshift({
      id: ENTRY_ID, label: 'Вход (технический: без работы)', serviceMean: 1e-4, serviceCv: 0, servers: ENTRY_SERVERS,
      out: entries.map((e) => ({ to: e.node, prob: e.n / cases })),
    });
  }
  const params: Record<string, ParamMark> = {};
  for (const s of steps) {
    // честность 07.11: не измерено — заглушка 1 помечена «не задано», а не стоит молча
    params[`${s.id}.serviceMean`] = Number.isFinite(s.serviceMean) && s.serviceMean > 0
      ? { tag: 'measured', source: `журнал: ${s.workN} визитов`, sources: [{ kind: 'log', note: `журнал: ${s.workN} визитов` }] }
      : { tag: 'gap', source: 'журнал: время работы не измерено' };
    // ревью П2 (MED): разброс по малой выборке неустойчив (cv 1,8…6,5 на выборках по 60) — «условно»;
    // по одной записи разброса нет вовсе — заглушка 1, «не задано»
    params[`${s.id}.serviceCv`] = !(Number.isFinite(s.serviceMean) && s.serviceMean > 0) || s.workN < 2
      ? { tag: 'gap', source: `журнал: разброс не из чего считать (${s.workN} визит.)` }
      : s.workN >= CV_MIN_N ? { tag: 'measured', source: `журнал: ${s.workN} визитов`, sources: [{ kind: 'log', note: `журнал: ${s.workN} визитов` }] } : { tag: 'assumed', source: `разброс по ${s.workN} визитам — неустойчив` };
    // ревью 4ab9b64: без завершённых записей одновременность не наблюдалась — «1» тут заглушка, не оценка снизу
    params[`${s.id}.servers`] = s.workN === 0
      ? { tag: 'gap', source: 'журнал: нет завершённых записей — сколько людей, не видно' }
      : { tag: 'assumed', source: `наблюдённая одновременность ${s.servers} — оценка снизу`, lo: s.servers, hi: s.servers + 2 };
  }
  // ревью П2 (MED): класс заявки — по её первой записи с классом; доли — по заявкам (сумма = 1), а не 1/n
  // ⚠ начальные доли затем перезаписывает applyLogToNet (по первым событиям заявок) — мутация «1/n» эквивалентна;
  // важна здесь ВЫБОРКА классов: тип, не бывший первым у заявки, в схему не идёт (раньше сумма долей была > 1)
  const clsTotal = [...caseCls.values()].reduce((a, b) => a + b, 0);
  const clsIds = [...caseCls.keys()];
  let net: SandboxNet = {
    source: { lambda: 1, cv: 1, route: entries.length > 1 ? ENTRY_ID : entries[0]!.node, ...(clsIds.length > 0 ? { classes: clsIds.map((id) => ({ id, share: caseCls.get(id)! / clsTotal, priority: 1 })) } : {}) },
    stations,
    params,
  };
  // ритм недели, доли классов и доли рёбер по классам — общим путём У10
  const applied = applyLogToNet(net, records, clock);
  net = applied.net;
  // ревью 4ab9b64: разброс прихода журнал не оценивает (cv = 1 — заглушка); при классах поток идёт профилями классов
  // и общая λ = 1 — тоже заглушка
  const srcMarks: Record<string, ParamMark> = { 'source.cv': { tag: 'gap', source: 'журнал: разброс прихода не оценивается' } };
  if (net.source.classes !== undefined && net.source.classes.length > 0) srcMarks['source.lambda'] = { tag: 'gap', source: 'журнал: поток — по профилям типов заявок, общее число — заглушка' };
  // ревью 4ab9b64: шаг с точкой в имени или с именем «source» — путь метки неоднозначен (редактор её не снимет) — без метки, с предупреждением
  const badId = (id: string): boolean => id.includes('.') || id === 'source';
  for (const s of steps) if (badId(s.id)) warnings.push(`шаг «${s.id}»: имя с точкой или «source» — числа шага не помечены; переименуйте шаг`);
  net = { ...net, params: { ...Object.fromEntries(Object.entries(net.params ?? {}).filter(([p]) => !badId(p.slice(0, p.lastIndexOf('.'))))), ...srcMarks } };
  net = stampLogMarks(net);
  const errors = validateSandbox(net).filter((i) => i.severity === 'error').map((i) => `${i.where !== undefined ? `«${i.where}»: ` : ''}${i.text}`);
  const assumptions = [
    ...applied.assumptions,
    'черновик: шаги и связи — из переходов внутри заявок; проверьте названия, лишние и недостающие шаги',
    'приборов на шаге — наблюдённая одновременность, то есть оценка снизу (свободные люди в журнале не видны)',
    'люди (кто работал) в черновик не переносятся — пул и смены задаёт человек (или `ops log` для расписаний)',
  ];
  return {
    net,
    report: {
      steps: steps.map(({ workN: _w, ...s }) => s), edges, rare, entries, cases,
      changes: applied.changes, assumptions, warnings: [...warnings, ...applied.warnings.filter((w) => !/нет на схеме/.test(w))], errors,
    },
  };
}
