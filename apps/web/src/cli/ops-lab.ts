/**
 * U3-П11 (этап 14) — `ops lab <модель.json> --knob … --out lab.html`: лаборатория для клиента (logic/lab.ts).
 *
 *   ops lab <модель.json> --knob вид[:цель]=v1,v2,…[|Подпись] (1–5 раз) --out <страница.html>
 *     [--json конверт.json] [--title «…»] [--date ДД.ММ.ГГГГ] [--budget приходов|all] [--R n] [--seed n] [--warmup t] [--horizon t]
 *
 * Виды ручек: people:<отдел|человек> (сколько людей), hours:<отдел|человек> (сдвиг конца дня, ч), flow (множитель
 * потока), share:<тип обращений> (доля), servers:<шаг> (мест на шаге). «Как сейчас» добавляется к уровням сам.
 * Сетка прогоняется движком здесь, у владельца; на страницу идёт только таблица готовых текстов. Объём счёта сверху
 * (приходов клиентов за все прогоны) больше `--budget` — отказ с причиной ДО счёта. Страница — один статический HTML
 * без внешних запросов; снятые фильтром утечек строки — в конверте (`dropped`), не на странице.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { toJson, writeAtomic, outPathError } from './ops-run.js';
import { loadNet } from './ops-more.js';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { lintPackage } from '../contract/lint.js';
import { PACKAGE_KIND } from '../contract/migrate.js';
import { netAnonymizer } from '../logic/onepager.js';
import { bindKnob, cellCount, labCost, labGrid, labPage, parseKnob, LAB_BUDGET, LAB_MAX_CELLS, LAB_MAX_KNOBS, type KnobSpec, type LabKnob } from '../logic/lab.js';

export const LAB_TOOL = 'lab';
export const LAB_USAGE = 'usage: ops lab <модель.json> --knob вид[:цель]=v1,v2,…[|Подпись] (1–5 раз; виды people:<отдел|человек> hours:<отдел|человек> flow share:<тип> servers:<шаг>) --out <страница.html> [--json конверт.json] [--title «…»] [--date ДД.ММ.ГГГГ] [--budget приходов|all] [--R n] [--seed n] [--warmup t] [--horizon t]';

export interface LabArgs {
  net: string;
  knobs: KnobSpec[];
  out: string;
  json?: string;
  title?: string;
  date?: string;
  budget?: number;
  replications?: number;
  seed?: number;
  warmup?: number;
  horizon?: number;
}

export interface LabResult {
  html: string;
  title: string;
  knobs: Array<{ label: string; levels: string[]; now: number }>;
  cells: number;
  /** объём счёта (приходов клиентов за все прогоны) — оценка сверху */
  cost: number;
  /** клетки, которые не посчитались (причина — аналитику) */
  refused: Array<{ where: string; why: string }>;
  /** строки, снятые фильтром утечек (на страницу не попали) */
  dropped: Array<{ where: string; line: string; leaks: unknown[] }>;
  anonymized: true;
}

export function parseLabArgs(argv: readonly string[]): { ok: true; a: LabArgs } | { ok: false; error: string } {
  if (argv[0] !== 'lab') return { ok: false, error: 'ожидалась команда lab' };
  const a: LabArgs = { net: '', knobs: [], out: '' };
  const fail = (error: string) => ({ ok: false as const, error });
  const rest = argv.slice(1);
  for (let i = 0; i < rest.length; i++) {
    let flag = rest[i]!;
    let val: string | undefined;
    if (!flag.startsWith('--')) {
      if (a.net !== '') return fail(`лишний аргумент «${flag}» (модель уже задана: ${a.net})`);
      a.net = flag; continue;
    }
    const eq = flag.indexOf('=');
    // у --knob «=» — часть значения (people:shop=2,3): --knob=… не поддерживаем, значение — следующим словом
    if (eq > 0 && !flag.startsWith('--knob')) { val = flag.slice(eq + 1); flag = flag.slice(0, eq); }
    const known = ['--knob', '--out', '--json', '--title', '--date', '--budget', '--R', '--seed', '--warmup', '--horizon'];
    if (!known.includes(flag)) return fail(`неизвестный флаг ${flag}`);
    if (val === undefined) { val = rest[i + 1]; i++; }
    if (val === undefined || (val.startsWith('--') && flag !== '--title')) return fail(`у флага ${flag} нет значения`);
    if (val === '') return fail(`у флага ${flag} пустое значение`);
    const int = (min: number): number | null => (/^\d+$/.test(val!) && Number(val) >= min ? Number(val) : null);
    const pos = (): number | null => (Number.isFinite(Number(val)) && Number(val) >= 0 ? Number(val) : null);
    switch (flag) {
      case '--knob': { const k = parseKnob(val); if (typeof k === 'string') return fail(k); a.knobs.push(k); break; }
      case '--out': a.out = val; break;
      case '--json': a.json = val; break;
      case '--title': a.title = val; break;
      case '--date': a.date = val; break;
      case '--budget': {
        if (val === 'all') { a.budget = Infinity; break; }
        const x = pos(); if (x === null || x === 0) return fail(`--budget — число > 0 или all, получено «${val}»`); a.budget = x; break;
      }
      case '--R': { const x = int(1); if (x === null) return fail(`--R — целое ≥ 1, получено «${val}»`); a.replications = x; break; }
      case '--seed': { const x = int(0); if (x === null) return fail(`--seed — целое ≥ 0, получено «${val}»`); a.seed = x; break; }
      case '--warmup': { const x = pos(); if (x === null) return fail(`--warmup — число ≥ 0, получено «${val}»`); a.warmup = x; break; }
      case '--horizon': { const x = pos(); if (x === null || x === 0) return fail(`--horizon — число > 0, получено «${val}»`); a.horizon = x; break; }
    }
  }
  if (a.net === '') return fail('не задана модель: ops lab <модель.json> --knob … --out lab.html');
  if (a.knobs.length === 0) return fail('нет ни одной ручки: --knob вид[:цель]=значения');
  if (a.knobs.length > LAB_MAX_KNOBS) return fail(`ручек ${a.knobs.length} — больше ${LAB_MAX_KNOBS}: собственнику больше пяти не удержать, а сетка растёт произведением`);
  const keys = a.knobs.map((k) => `${k.kind}:${k.target ?? ''}`);
  if (new Set(keys).size !== keys.length) return fail('одна и та же ручка задана дважды');
  if (a.out === '') return fail('нет --out <страница.html>');
  if (a.out === '-' ) return fail('--out — файл страницы (stdout не годится: страница — отдельный файл)');
  if (a.json !== undefined && a.json === a.out) return fail('--json и --out должны быть разными файлами');
  if ([a.out, a.json].includes(a.net)) return fail('файл выхода совпадает с моделью');
  return { ok: true, a };
}

/** Лаборатория по тексту модели: конверт с HTML страницы (файлы пишет `opsLabMain`). */
export function opsLab(text: string, file: string, a: LabArgs): OpsDoc<LabResult> {
  const meta = opsMeta(LAB_TOOL, { file: basename(file) });
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { raw = undefined; }
  if (raw !== undefined && (raw as { kind?: unknown } | null)?.kind === PACKAGE_KIND) {
    const lint = lintPackage(raw);
    if (!lint.ok) return envelope('invalid', meta, [issue('E_LINT', `модель не проходит проверку (${lint.errors} ошибок) — сначала ops validate`)]) as OpsDoc<LabResult>;
  }
  const l = loadNet(text);
  if (Array.isArray(l)) return envelope('invalid', meta, l as OpsIssue[]) as OpsDoc<LabResult>;
  const net = l.net;
  const upw0 = net.costs?.unitsPerWeek;
  const upw = upw0 !== undefined && Number.isFinite(upw0) && upw0 > 0 ? upw0 : null;
  const knobs: LabKnob[] = [];
  for (const k of a.knobs) {
    const b = bindKnob(net, k, upw);
    if (typeof b === 'string') return envelope('error', meta, [issue('E_ARGS', b)]) as OpsDoc<LabResult>;
    // ревью п.12: одна и та же ручка разными словами (отдел id и названием, отдел и человек из него) — дважды не применять
    const same = knobs.find((x) => x.kind === b.kind && (b.ids !== undefined ? x.ids?.join(',') === b.ids.join(',') :x.target === b.target));
    if (same !== undefined) return envelope('error', meta, [issue('E_ARGS', `ручки ${b.kind}:${same.target ?? ''} и ${b.kind}:${b.target ?? ''} двигают одно и то же — оставьте одну`)]) as OpsDoc<LabResult>;
    knobs.push(b);
  }
  const cells = cellCount(knobs);
  if (cells > LAB_MAX_CELLS) return envelope('error', meta, [issue('E_ARGS', `сочетаний ${cells} — больше ${LAB_MAX_CELLS}: уберите уровни или ручку`)]) as OpsDoc<LabResult>;
  const cfg = { seed: a.seed ?? SANDBOX_DEFAULTS.seed, R: a.replications ?? SANDBOX_DEFAULTS.replications, warmup: a.warmup ?? SANDBOX_DEFAULTS.warmup, horizon: a.horizon ?? SANDBOX_DEFAULTS.horizon };
  const cost = labCost(net, knobs, cfg.R, cfg.warmup, cfg.horizon);
  const budget = a.budget ?? LAB_BUDGET;
  // U2-П8: бюджет — до счёта, с оценкой и подсказкой (не «зависло на полчаса»)
  if (cost > budget) {
    return envelope('refused', { ...meta, cells, cost: Math.round(cost), budget }, [issue('E_BUDGET', `объём счёта ≈ ${Math.round(cost)} приходов клиентов (${cells} сочетаний × ${cfg.R} повторов) больше потолка ${budget} — уберите уровни или ручку, уменьшите --R/--horizon или поднимите --budget (all — без потолка)`)]) as OpsDoc<LabResult>;
  }
  const grid = labGrid(net, knobs, cfg, upw);
  const title = a.title ?? 'Лаборатория: что будет, если…';
  const page = labPage(net, grid, { title, date: a.date ?? 'дата не указана', unitsPerWeek: upw });
  const where = (pos: number[]): string => knobs.map((k, j) => `${k.label}: ${k.levels[pos[j]!]}`).join('; ');
  const refused = grid.cells.filter((c) => c.refused !== undefined).map((c) => ({ where: where(c.pos), why: c.refused! }));
  const warnings: OpsIssue[] = [];
  if (grid.cells[grid.base]!.refused !== undefined) warnings.push(warnIssue('W_LAB_BASE', 'нынешнее положение не посчиталось — разниц к нему на странице нет'));
  for (const r of refused) warnings.push(warnIssue('W_LAB_CELL', `сочетание не посчитано (${r.where}): ${r.why}`));
  for (const d of page.dropped) warnings.push(warnIssue('W_LAB_LEAK', `строка снята со страницы (${d.where}): ${d.leaks.map((x) => `${x.what} «${x.match}»`).join(', ')}`));
  const anon = netAnonymizer(net);
  return envelope('ok', { ...meta, cells, cost: Math.round(cost), budget, R: cfg.R, seed: cfg.seed, warmup: cfg.warmup, horizon: cfg.horizon }, [], anon(warnings), {
    html: page.html, title: page.title, knobs: page.data.knobs, cells, cost: Math.round(cost), refused: anon(refused), dropped: anon(page.dropped), anonymized: true,
  });
}

export async function opsLabMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const meta = opsMeta(LAB_TOOL);
  const emit = (doc: OpsDoc, out: string | undefined): number => {
    const body = doc.result !== undefined ? { ...doc, result: { ...(doc.result as object), html: undefined } } : doc;
    const json = toJson(body as never);
    if (out === undefined || out === '-') stdout(json);
    else { try { writeAtomic(out, json); } catch (e) { log(`ops: конверт не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; } }
    log(`ops: ${doc.meta.tool} — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
    return doc.code;
  };
  const p = parseLabArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${LAB_USAGE}`); return emit(envelope('error', meta, [issue('E_ARGS', p.error)]), '-'); }
  const a = p.a;
  for (const f of [a.out, a.json]) {
    if (f === undefined || f === '-') continue;
    const err = outPathError(f);
    if (err !== null) return emit(envelope('error', meta, [issue('E_ARGS', err)]), '-');
  }
  let text: string;
  try { text = readFileSync(a.net, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return emit(envelope('error', opsMeta(LAB_TOOL, { file: basename(a.net) }), [issue('E_READ', `файл модели «${basename(a.net)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a.json);
  }
  const doc = opsLab(text, a.net, a);
  // ревью п.15: страница прошлого запуска не перезаписана — сказать, чтобы её не отдали клиенту по ошибке
  if (doc.status !== 'ok' && existsSync(a.out)) log(`ops: ⚠ ${a.out} — страница ПРОШЛОГО запуска, этот запуск её не обновил`);
  if (doc.status === 'ok' && doc.result !== undefined) {
    try { writeAtomic(a.out, doc.result.html); log(`ops: лаборатория → ${a.out} (${doc.result.cells} сочетаний)`); } catch (e) { log(`ops: страница не записана в ${a.out}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
    if (doc.result.dropped.length > 0) log(`ops: ⚠ фильтр утечек снял строк: ${doc.result.dropped.length} (см. warnings)`);
  }
  return emit(doc, a.json);
}
