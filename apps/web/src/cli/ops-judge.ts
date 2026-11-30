/**
 * `ops judge` — registry of judgments (forecasts by a person or an agent), judge-registry.ts:
 *
 *   ops judge add <registry.jsonl> --id k --text "…" --event "…" --deadline YYYY-MM-DD --p 0..1 --author a --judge j
 *                 --min-n n [--opponent taskmap|premortem|owner[:name]=p]… [--text-file f] [--window-start YYYY-MM-DD]
 *                 [--measure "…"] [--undecided-rule "…"] [--case label] [--judge-access yes|no|unknown]
 *   ops judge oppose <registry.jsonl> --id k --opponent name --p 0..1 [--note "…"]   a later opponent, before the window
 *   ops judge resolve <registry.jsonl> --id k --outcome yes|no|undecidable --basis "…" --judge j [--n count]
 *   ops judge verify <registry.jsonl>        recompute the chain; never writes
 *   ops judge score <registry.jsonl> [--today YYYY-MM-DD] [--case label] [--case-prefix PREFIX[=label],…]
 *   ops judge --help | ops judge <sub> --help   the judge usage (not the general one)
 *   ops judge anchor <registry.jsonl>        head + sha256 of the file, to be put somewhere outside; sends nothing
 *   all: [--out f] (the envelope; default stdout)
 *
 * A separate top-level command, not `ops forecast …`: the model-forecast registry hashes its own JSON (`prev`, key order
 * as written) and its records come from a model run; this registry is the method's Python-compatible file
 * (`prev_hash`, sorted keys, any record kind) with a probability on a yes/no event. Mixing them in one file or one
 * parser would break one of the two formats.
 *
 * Writing: the file is read and its chain verified (a broken file is never appended to), the new record is chained
 * after the head, the new text is written to a temp file, re-read and checked to start with the old text byte for byte
 * (and the file to be unchanged since it was read), then renamed over the file.
 */
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { tr } from '@ops/core';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { outPathError, writeAtomic } from './ops-run.js';
import {
  JUDGE_ACCESS, JUDGE_MIN_SCORED, JUDGMENT_KIND, OPPONENT_FORECAST_KIND, OPPONENT_KINDS, OUTCOMES, RESOLUTION_KIND, appendRecords,
  judgeScore, judgmentRefusal, judgmentsOf, localIso, opponentKey, opposeRefusal, parseCasePrefixes, resolutionRefusal, samePerson,
  sha256, verifyJudgeChain,
  type JudgeAccess, type Judgment, type Opponent, type OpponentForecast, type OpponentKind, type Outcome, type Resolution,
} from './judge-registry.js';

export const judgeUsage = (): string => tr(
  'usage: ops judge add <реестр.jsonl> --id k (--text «…» | --text-file f) --event «…» --deadline ГГГГ-ММ-ДД --p 0..1 --author имя --judge имя --min-n n\n'
  + '                 [--opponent taskmap|premortem|owner[:имя]=p]… [--window-start ГГГГ-ММ-ДД] [--measure «как мерить, источник»]\n'
  + '                 [--undecided-rule «что при недоборе»] [--case метка] [--judge-access yes|no|unknown]\n'
  + '       ops judge oppose <реестр.jsonl> --id k --opponent имя --p 0..1 [--note «…»]   оппонент позже: только до начала окна (или срока) и до исхода\n'
  + '       ops judge resolve <реестр.jsonl> --id k --outcome yes|no|undecidable --basis «…» --judge имя [--n наблюдений]\n'
  + '       ops judge verify <реестр.jsonl>  |  ops judge anchor <реестр.jsonl>\n'
  + '       ops judge score <реестр.jsonl> [--today ГГГГ-ММ-ДД] [--case метка] [--case-prefix ПРЕФИКС[=метка],…]\n'
  + '       везде [--out f] — конверт в файл (по умолчанию stdout); --text-file — текст из файла (на Windows cmd портит % в аргументах)',
  'usage: ops judge add <registry.jsonl> --id k (--text "…" | --text-file f) --event "…" --deadline YYYY-MM-DD --p 0..1 --author name --judge name --min-n n\n'
  + '                 [--opponent taskmap|premortem|owner[:name]=p]… [--window-start YYYY-MM-DD] [--measure "how to measure, source"]\n'
  + '                 [--undecided-rule "what if too few observations"] [--case label] [--judge-access yes|no|unknown]\n'
  + '       ops judge oppose <registry.jsonl> --id k --opponent name --p 0..1 [--note "…"]   a later opponent: only before the window opens (or the deadline) and before the outcome\n'
  + '       ops judge resolve <registry.jsonl> --id k --outcome yes|no|undecidable --basis "…" --judge name [--n observations]\n'
  + '       ops judge verify <registry.jsonl>  |  ops judge anchor <registry.jsonl>\n'
  + '       ops judge score <registry.jsonl> [--today YYYY-MM-DD] [--case label] [--case-prefix PREFIX[=label],…]\n'
  + '       all: [--out f] writes the envelope to a file (default stdout); --text-file reads the text from a file (Windows cmd breaks % in arguments)',
);

const SUBS = ['add', 'oppose', 'resolve', 'verify', 'score', 'anchor'] as const;
type Sub = typeof SUBS[number];
const FLAGS: Record<Sub, readonly string[]> = {
  add: ['id', 'text', 'text-file', 'event', 'deadline', 'p', 'author', 'judge', 'min-n', 'opponent', 'window-start', 'measure', 'undecided-rule', 'case', 'judge-access', 'out'],
  oppose: ['id', 'opponent', 'p', 'note', 'out'],
  resolve: ['id', 'outcome', 'basis', 'judge', 'n', 'out'],
  verify: ['out'], score: ['today', 'case', 'case-prefix', 'out'], anchor: ['out'],
};
const HELP = ['--help', '-h'];
/** a separate failure threshold would create a dead zone between "came true" and "failed" */
const DEAD_ZONE_FLAGS = ['fail', 'failure', 'dead-zone', 'partial'];

export interface JudgeArgs { sub: Sub; file: string; s: Record<string, string>; opponents: string[] }
type Parsed = { ok: true; a: JudgeArgs } | { ok: false; code: 'E_ARGS' | 'E_JUDGE_DEAD_ZONE'; sub: string; error: string };

export function parseJudgeArgs(argv: readonly string[]): Parsed {
  const sub = argv[1] ?? '';
  if (!(SUBS as readonly string[]).includes(sub)) return { ok: false, code: 'E_ARGS', sub: '', error: tr(`ops judge: подкоманда ${SUBS.join(' | ')}, получено «${sub}»`, `ops judge: subcommand ${SUBS.join(' | ')}, got "${sub}"`) };
  const sb = sub as Sub;
  const pos: string[] = []; const s: Record<string, string> = {}; const opponents: string[] = [];
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const name = a.slice(2);
    if (DEAD_ZONE_FLAGS.includes(name)) {
      return { ok: false, code: 'E_JUDGE_DEAD_ZONE', sub, error: tr(`${a}: отдельного условия провала нет — провал = отрицание события (иначе между «сбылось» и «провал» остаётся ничья зона)`, `${a}: there is no separate failure condition; failure is the negation of the event (otherwise a dead zone is left between "came true" and "failed")`) };
    }
    if (!FLAGS[sb].includes(name)) return { ok: false, code: 'E_ARGS', sub, error: tr(`неизвестный флаг ${a} для ops judge ${sub}`, `unknown flag ${a} for ops judge ${sub}`) };
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('--')) return { ok: false, code: 'E_ARGS', sub, error: tr(`${a}: нет значения`, `${a}: missing value`) };
    i++;
    if (name === 'opponent' && sb === 'add') { opponents.push(v); continue; }
    if (s[name] !== undefined) return { ok: false, code: 'E_ARGS', sub, error: tr(`${a} указан дважды`, `${a} given twice`) };
    s[name] = v;
  }
  // oppose: the judgment id may be the second positional argument (`ops judge oppose reg.jsonl J1 --opponent …`)
  if (sb === 'oppose' && pos.length === 2 && s['id'] === undefined) s['id'] = pos.pop()!;
  if (pos.length !== 1) return { ok: false, code: 'E_ARGS', sub, error: tr(`ops judge ${sub}: нужен ровно один файл реестра, получено ${pos.length}`, `ops judge ${sub}: exactly one registry file is needed, got ${pos.length}`) };
  return { ok: true, a: { sub: sb, file: pos[0]!, s, opponents } };
}

/** `ops judge --help`, `ops judge <sub> --help`, `ops judge help` */
export const isJudgeHelp = (argv: readonly string[]): boolean => argv[1] === 'help' || argv.slice(1).some((a) => HELP.includes(a));

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (d: string): boolean => DATE_RE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const prob = (v: string): number | null => { const x = Number(v); return v.trim() !== '' && Number.isFinite(x) && x >= 0 && x <= 1 ? x : null; };
const count = (v: string): number | null => { const x = Number(v); return /^\d+$/.test(v.trim()) && Number.isSafeInteger(x) ? x : null; };
const short = (h: string): string => `${h.slice(0, 8)}…${h.slice(-4)}`;

/** add: flags → a judgment record (without registry fields) or the argument error */
export function judgmentFromArgs(s: Record<string, string>, opps: readonly string[]): Judgment | string {
  for (const k of ['id', 'text', 'event', 'deadline', 'p', 'author', 'judge', 'min-n']) {
    if (s[k] === undefined || s[k]!.trim() === '') return tr(`judge add: нужен --${k}`, `judge add: --${k} is required`);
  }
  if (!validDate(s['deadline']!)) return tr(`--deadline: дата ГГГГ-ММ-ДД, получено «${s['deadline']}»`, `--deadline: a YYYY-MM-DD date, got "${s['deadline']}"`);
  const p = prob(s['p']!);
  if (p === null) return tr(`--p: вероятность от 0 до 1, получено «${s['p']}»`, `--p: a probability from 0 to 1, got "${s['p']}"`);
  const minN = count(s['min-n']!);
  if (minN === null || minN < 1) return tr(`--min-n: целое ≥ 1, получено «${s['min-n']}»`, `--min-n: an integer ≥ 1, got "${s['min-n']}"`);
  const ws = s['window-start'];
  if (ws !== undefined) {
    if (!validDate(ws)) return tr(`--window-start: дата ГГГГ-ММ-ДД, получено «${ws}»`, `--window-start: a YYYY-MM-DD date, got "${ws}"`);
    if (ws > s['deadline']!) return tr(`--window-start ${ws} позже срока ${s['deadline']} — окно начинается не позже срока`, `--window-start ${ws} is after the deadline ${s['deadline']}; the window starts no later than the deadline`);
  }
  const acc = s['judge-access'];
  if (acc !== undefined && !(JUDGE_ACCESS as readonly string[]).includes(acc)) return tr(`--judge-access: ${JUDGE_ACCESS.join(' | ')}, получено «${acc}»`, `--judge-access: ${JUDGE_ACCESS.join(' | ')}, got "${acc}"`);
  for (const k of ['measure', 'undecided-rule', 'case']) if (s[k] !== undefined && s[k]!.trim() === '') return tr(`--${k}: пустое значение`, `--${k}: empty value`);
  const opponents: Opponent[] = [];
  for (const o of opps) {
    const m = /^([a-z]+)(?::(.+))?=([^=]+)$/.exec(o);
    if (m === null || !(OPPONENT_KINDS as readonly string[]).includes(m[1]!)) return tr(`--opponent: ${OPPONENT_KINDS.join('|')}[:имя]=p, получено «${o}»`, `--opponent: ${OPPONENT_KINDS.join('|')}[:name]=p, got "${o}"`);
    const op = prob(m[3]!);
    if (op === null) return tr(`--opponent ${o}: вероятность от 0 до 1`, `--opponent ${o}: a probability from 0 to 1`);
    const x: Opponent = { source: m[1] as OpponentKind, ...(m[2] !== undefined ? { name: m[2].trim() } : {}), p: op };
    if (opponents.some((y) => opponentKey(y) === opponentKey(x))) return tr(`--opponent ${opponentKey(x)} указан дважды`, `--opponent ${opponentKey(x)} given twice`);
    opponents.push(x);
  }
  return {
    kind: JUDGMENT_KIND, id: s['id']!.trim(), text: s['text']!, event: s['event']!, failure: 'negation',
    deadline: s['deadline']!, p, author: s['author']!.trim(), judge: s['judge']!.trim(), min_n: minN,
    ...(opponents.length > 0 ? { opponents } : {}),
    ...(ws !== undefined ? { window_start: ws } : {}),
    ...(s['measure'] !== undefined ? { measure: s['measure'] } : {}),
    ...(s['undecided-rule'] !== undefined ? { undecided_rule: s['undecided-rule'] } : {}),
    ...(s['case'] !== undefined ? { case: s['case'].trim() } : {}),
    ...(acc !== undefined ? { judge_access: acc as JudgeAccess } : {}),
  };
}

/** oppose: flags → an opponent forecast record or the argument error */
export function opponentForecastFromArgs(s: Record<string, string>): OpponentForecast | string {
  for (const k of ['id', 'opponent', 'p']) {
    if (s[k] === undefined || s[k]!.trim() === '') return tr(`judge oppose: нужен --${k}`, `judge oppose: --${k} is required`);
  }
  const p = prob(s['p']!);
  if (p === null) return tr(`--p: вероятность от 0 до 1, получено «${s['p']}»`, `--p: a probability from 0 to 1, got "${s['p']}"`);
  if (s['note'] !== undefined && s['note'].trim() === '') return tr('--note: пустое значение', '--note: empty value');
  return { kind: OPPONENT_FORECAST_KIND, ref: s['id']!.trim(), opponent: s['opponent']!.trim(), p, ...(s['note'] !== undefined ? { note: s['note'] } : {}) };
}

/** a probability of exactly 0 or 1: one miss costs the full Brier penalty, and it says "certain", not "likely" */
const extremeP = (p: number, who: string): OpsIssue | null => (p === 0 || p === 1
  ? warnIssue('W_JUDGE_EXTREME_P', tr(`${who}: вероятность ${p} — крайняя (полная уверенность); один промах — полный штраф Брайера; обычно честнее 0.05…0.95`, `${who}: probability ${p} is extreme (full certainty); one miss costs the full Brier penalty; 0.05…0.95 is usually more honest`))
  : null);

export function resolutionFromArgs(s: Record<string, string>): Resolution | string {
  for (const k of ['id', 'outcome', 'basis', 'judge']) {
    if (s[k] === undefined || s[k]!.trim() === '') return tr(`judge resolve: нужен --${k}`, `judge resolve: --${k} is required`);
  }
  if (!(OUTCOMES as readonly string[]).includes(s['outcome']!)) return tr(`--outcome: yes | no | undecidable («нельзя сказать»), получено «${s['outcome']}»`, `--outcome: yes | no | undecidable ("cannot say"), got "${s['outcome']}"`);
  let n: number | undefined;
  if (s['n'] !== undefined) {
    const x = count(s['n']);
    if (x === null) return tr(`--n: целое ≥ 0, получено «${s['n']}»`, `--n: an integer ≥ 0, got "${s['n']}"`);
    n = x;
  }
  return { kind: RESOLUTION_KIND, ref: s['id']!.trim(), outcome: s['outcome'] as Outcome, basis: s['basis']!, judge: s['judge']!.trim(), ...(n !== undefined ? { n } : {}) };
}

/** append-only write: temp file, re-read, must start with the old text, the file unchanged since read, then rename */
export function writeAppendOnly(file: string, oldText: string, newText: string): void {
  if (!newText.startsWith(oldText)) throw new Error(tr('новый текст не начинается со старого', 'the new text does not start with the old one'));
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, newText, 'utf-8');
  try {
    const back = readFileSync(tmp, 'utf-8');
    if (back !== newText || !back.startsWith(oldText)) throw new Error(tr('временный файл не совпал с записанным', 'the temp file differs from what was written'));
    const cur = existsSync(file) ? readFileSync(file, 'utf-8') : '';
    if (cur !== oldText) throw new Error(tr('реестр изменился, пока шла запись — повторите', 'the registry changed during the write; run again'));
    renameSync(tmp, file);
  } catch (e) { try { unlinkSync(tmp); } catch { /* already gone */ } throw e; }
}

function emit(doc: OpsDoc, out: string, human: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const json = JSON.stringify(doc, null, 2) + '\n';
  if (out === '-') stdout(json);
  else { try { writeAtomic(out, json); } catch (e) { log(tr(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`, `ops: result not written to ${out}: ${e instanceof Error ? e.message : String(e)}`)); return 3; } }
  for (const h of human) log(h);
  log(`ops: ${doc.meta.tool} — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
  return doc.code;
}

/** `now` — the registration clock (ms), for tests */
export async function opsJudgeMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void, now: () => number = Date.now): Promise<number> {
  if (isJudgeHelp(argv)) { stdout(judgeUsage() + '\n'); return 0; }
  const p = parseJudgeArgs(argv);
  if (!p.ok) {
    if (p.code === 'E_ARGS') log(`ops: ${p.error}\n${judgeUsage()}`);
    const meta = opsMeta(p.sub === '' ? 'judge' : `judge ${p.sub}`);
    return emit(envelope(p.code === 'E_ARGS' ? 'error' : 'refused', meta, [issue(p.code, p.error)]), '-', [], log, stdout);
  }
  const { sub, file, s } = p.a;
  const out = s['out'] ?? '-';
  const tool = `judge ${sub}`;
  const meta = opsMeta(tool, { file: basename(file) });
  const outErr = out === '-' ? null : outPathError(out);
  if (outErr !== null) return emit(envelope('error', meta, [issue('E_ARGS', outErr)]), '-', [], log, stdout);
  const fail = (status: 'error' | 'invalid' | 'refused', errs: OpsIssue[], warnings: OpsIssue[] = [], result?: unknown): number => emit(envelope(status, meta, errs, warnings, result), out, [], log, stdout);

  // build the new record first: argument errors do not depend on the file
  let newRec: Judgment | Resolution | OpponentForecast | null = null;
  if (sub === 'add' && s['text-file'] !== undefined) {
    // the text from a file: `%…%` and quotes survive (cmd.exe expands them in arguments); BOM and trailing newlines dropped
    if (s['text'] !== undefined) { const m = tr('--text и --text-file вместе — нужен один', '--text and --text-file together; give one'); log(`ops: ${m}\n${judgeUsage()}`); return fail('error', [issue('E_ARGS', m)]); }
    try {
      const raw = readFileSync(s['text-file'], 'utf-8');
      s['text'] = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).replace(/(?:\r?\n)+$/, '');
    } catch (e) {
      const why = (e as { code?: unknown }).code;
      return fail('error', [issue('E_READ', tr(`--text-file «${basename(s['text-file'])}» не читается${typeof why === 'string' ? ` (${why})` : ''}`, `--text-file "${basename(s['text-file'])}" is not readable${typeof why === 'string' ? ` (${why})` : ''}`))]);
    }
  }
  let casePrefixes: ReturnType<typeof parseCasePrefixes> = [];
  if (sub === 'score' && s['case-prefix'] !== undefined) {
    casePrefixes = parseCasePrefixes(s['case-prefix']);
    if (casePrefixes === null) return fail('error', [issue('E_ARGS', tr(`--case-prefix: ПРЕФИКС[=метка],… через запятую, получено «${s['case-prefix']}»`, `--case-prefix: PREFIX[=label],… separated by commas, got "${s['case-prefix']}"`))]);
  }
  if (sub === 'score' && s['case'] !== undefined && s['case'].trim() === '') return fail('error', [issue('E_ARGS', tr('--case: пустая метка', '--case: empty label'))]);
  if (sub === 'add' || sub === 'resolve' || sub === 'oppose') {
    const r = sub === 'add' ? judgmentFromArgs(s, p.a.opponents) : sub === 'oppose' ? opponentForecastFromArgs(s) : resolutionFromArgs(s);
    if (typeof r === 'string') { log(`ops: ${r}\n${judgeUsage()}`); return fail('error', [issue('E_ARGS', r)]); }
    newRec = r;
  }

  // the registry: a missing file is an empty registry only for add
  let buf: Buffer;
  if (!existsSync(file) && sub === 'add') buf = Buffer.alloc(0);
  else {
    try { buf = readFileSync(file); } catch (e) {
      const why = (e as { code?: unknown }).code;
      return fail('error', [issue('E_READ', tr(`файл «${basename(file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`, `file "${basename(file)}" is not readable${typeof why === 'string' ? ` (${why})` : ''}`))]);
    }
  }
  const text = buf.toString('utf-8');
  const fileSha = sha256(buf);
  const chain = verifyJudgeChain(text);
  if (!chain.ok) {
    const where = chain.seq !== null ? tr(`строка ${chain.line} (seq ${chain.seq})`, `line ${chain.line} (seq ${chain.seq})`) : tr(`строка ${chain.line}`, `line ${chain.line}`);
    const msg = tr(`цепочка реестра битая: ${where} — ${chain.why}`, `the registry chain is broken: ${where}: ${chain.why}`) + (sub === 'add' || sub === 'resolve' || sub === 'oppose' ? tr(' — не дописываю', '; not appending') : '');
    return fail('invalid', [issue('E_JUDGE_CHAIN', msg)], [], { file: basename(file), ok: false, line: chain.line, seq: chain.seq, why: chain.why, file_sha256: fileSha });
  }
  const headOut = chain.head === null ? null : { seq: chain.head.seq, hash: chain.head.hash };

  if (sub === 'verify') {
    const human = [chain.head === null
      ? tr(`реестр «${basename(file)}»: пуст`, `registry "${basename(file)}": empty`)
      : tr(`реестр «${basename(file)}»: цепочка цела — записей ${chain.count}, head seq ${chain.head.seq} ${chain.head.hash}, sha256 файла ${fileSha}`, `registry "${basename(file)}": chain intact, ${chain.count} records, head seq ${chain.head.seq} ${chain.head.hash}, file sha256 ${fileSha}`)];
    return emit(envelope('ok', meta, [], [], { file: basename(file), ok: true, records: chain.count, head: headOut, file_sha256: fileSha, kinds: chain.kinds }), out, human, log, stdout);
  }

  if (sub === 'anchor') {
    if (chain.head === null) return fail('refused', [issue('E_JUDGE_EMPTY', tr('реестр пуст — якорить нечего', 'the registry is empty; nothing to anchor'))]);
    const line = `nercy-judge-anchor file=${basename(file)} seq=${chain.head.seq} head=${chain.head.hash} sha256=${fileSha}`;
    const human = [tr(`якорь — сохраните его вне реестра сами (сообщение, письмо, коммит); команда ничего не отправляет:`, 'anchor; store it outside the registry yourself (a message, an e-mail, a commit); the command sends nothing:'), line];
    return emit(envelope('ok', meta, [], [], { file: basename(file), head: headOut, file_sha256: fileSha, anchor: line }), out, human, log, stdout);
  }

  if (sub === 'score') {
    const today = s['today'] ?? localIso(now()).slice(0, 10);
    if (!validDate(today)) return fail('error', [issue('E_ARGS', tr(`--today: дата ГГГГ-ММ-ДД, получено «${today}»`, `--today: a YYYY-MM-DD date, got "${today}"`))]);
    const sc = judgeScore(chain.records, today, { ...(s['case'] !== undefined ? { case: s['case'] } : {}), casePrefixes: casePrefixes! });
    const warnings: OpsIssue[] = [];
    const small = [...sc.authors.map((a) => ({ who: tr(`автор ${a.author}`, `author ${a.author}`), n: a.n })), ...sc.opponents.map((o) => ({ who: tr(`оппонент ${o.opponent}`, `opponent ${o.opponent}`), n: o.n }))].filter((x) => x.n < JUDGE_MIN_SCORED);
    if (small.length > 0) warnings.push(warnIssue('W_JUDGE_SMALL_SAMPLE', tr(`мало решённых событий (< ${JUDGE_MIN_SCORED}): ${small.map((x) => `${x.who} — ${x.n}`).join(', ')}; Брайер на такой выборке — не вывод о точности`, `few decided events (< ${JUDGE_MIN_SCORED}): ${small.map((x) => `${x.who}: ${x.n}`).join(', ')}; a Brier score on such a sample says nothing about accuracy`)));
    if (sc.overdue.length > 0) warnings.push(warnIssue('W_JUDGE_OVERDUE', tr(`срок прошёл, исхода нет: ${sc.overdue.join(', ')}`, `past the deadline without an outcome: ${sc.overdue.join(', ')}`)));
    if (sc.byCase !== undefined && sc.byCase.length > 1) warnings.push(warnIssue('W_JUDGE_MIXED_CASES', tr(`в реестре ${sc.byCase.length} кейса(ов) (${sc.byCase.map((c) => c.case ?? '—').join(', ')}): общий Брайер смешивает разные бизнесы — смотрите byCase или --case`, `the registry holds ${sc.byCase.length} cases (${sc.byCase.map((c) => c.case ?? '—').join(', ')}): the overall Brier mixes different businesses; see byCase or use --case`)));
    if (sc.judgeAccess.atRisk.length > 0) warnings.push(warnIssue('W_JUDGE_ACCESS', tr(`без исхода и у судьи нет доступа к источнику (или неизвестно): ${sc.judgeAccess.atRisk.length} — ${sc.judgeAccess.atRisk.join(', ')}; вероятен исход «нельзя сказать»`, `without an outcome and the judge has no access to the source (or it is unknown): ${sc.judgeAccess.atRisk.length}: ${sc.judgeAccess.atRisk.join(', ')}; "cannot say" is likely`)));
    const f = (x: number | null): string => (x === null ? '—' : String(x));
    const human = [
      tr(`суждений ${sc.judgments}: решено ${sc.decided}, «нельзя сказать» ${sc.undecidable}, без исхода ${sc.unresolved}`, `${sc.judgments} judgments: ${sc.decided} decided, ${sc.undecidable} cannot say, ${sc.unresolved} without an outcome`),
      ...sc.authors.map((a) => tr(`автор ${a.author}: Брайер ${f(a.brier)} на ${a.n} событиях`, `author ${a.author}: Brier ${f(a.brier)} on ${a.n} events`)),
      ...sc.opponents.map((o) => tr(`оппонент ${o.opponent}: Брайер ${f(o.brier)} против автора ${f(o.authorBrier)} на тех же ${o.n} событиях`, `opponent ${o.opponent}: Brier ${f(o.brier)} against the author's ${f(o.authorBrier)} on the same ${o.n} events`)),
      ...(sc.byCase ?? []).map((c) => tr(`кейс ${c.case ?? '—'}: суждений ${c.judgments}, решено ${c.decided}; ${c.authors.map((a) => `${a.author} — Брайер ${f(a.brier)} на ${a.n}`).join('; ') || 'решённых нет'}`, `case ${c.case ?? '—'}: ${c.judgments} judgments, ${c.decided} decided; ${c.authors.map((a) => `${a.author}: Brier ${f(a.brier)} on ${a.n}`).join('; ') || 'none decided'}`)),
    ];
    return emit(envelope('ok', meta, [], warnings, { file: basename(file), head: headOut, today, ...sc }), out, human, log, stdout);
  }

  // add / resolve / oppose: check against the registry, then append
  const recs = chain.records;
  const warnings: OpsIssue[] = [];
  const today = localIso(now()).slice(0, 10);
  if (sub === 'add') {
    const j = newRec as Judgment;
    const ref = judgmentRefusal(j, recs);
    if (ref !== null) return fail('refused', [issue(ref.code, ref.text, '/', ref.hint)]);
    if (j.deadline < today) return fail('refused', [issue('E_JUDGE_RETRO', tr(`срок ${j.deadline} уже прошёл (сегодня ${today}) — это не прогноз`, `the deadline ${j.deadline} has passed (today ${today}); this is not a forecast`))]);
    if (/частичн|ничь|partial/i.test(j.event)) warnings.push(warnIssue('W_JUDGE_PARTIAL', tr('в событии есть «частично»/«ничья» — событие должно делить исходы на два без остатка', 'the event mentions "partial"; an event must split the outcomes in two with nothing left over')));
    if (j.window_start !== undefined && j.window_start < today) warnings.push(warnIssue('W_JUDGE_WINDOW_OPEN', tr(`окно наблюдения началось ${j.window_start} (сегодня ${today}) — часть наблюдений уже известна автору`, `the observation window started on ${j.window_start} (today ${today}); part of the observations is already known to the author`)));
    const ex = extremeP(j.p, tr('автор', 'author')); if (ex !== null) warnings.push(ex);
    for (const o of j.opponents ?? []) { const e = extremeP(o.p, tr(`оппонент ${opponentKey(o)}`, `opponent ${opponentKey(o)}`)); if (e !== null) warnings.push(e); }
  } else if (sub === 'oppose') {
    const o = newRec as OpponentForecast;
    const ref = opposeRefusal(o, recs, today);
    if (ref !== null) return fail('refused', [issue(ref.code, ref.text, '/', ref.hint)]);
    const ex = extremeP(o.p, tr(`оппонент ${o.opponent}`, `opponent ${o.opponent}`)); if (ex !== null) warnings.push(ex);
  } else {
    const r = newRec as Resolution;
    const ref = resolutionRefusal(r, recs);
    if (ref !== null) return fail('refused', [issue(ref.code, ref.text, '/', ref.hint)]);
    const j = judgmentsOf(recs).find((x) => x.id === r.ref)!;
    if (!samePerson(r.judge, j.judge)) warnings.push(warnIssue('W_JUDGE_OTHER', tr(`исход ставит «${r.judge}», а в суждении судья «${j.judge}»`, `the outcome is set by "${r.judge}", the judgment names "${j.judge}" as the judge`)));
    // one code for "too early": before the window opened (when the judgment has one), else before the deadline
    if (j.window_start !== undefined && today < j.window_start) warnings.push(warnIssue('W_JUDGE_EARLY', tr(`исход до начала окна наблюдения ${j.window_start} (окно ${j.window_start} … ${j.deadline})`, `outcome before the observation window opened on ${j.window_start} (window ${j.window_start} … ${j.deadline})`)));
    else if (today < j.deadline) warnings.push(warnIssue('W_JUDGE_EARLY', tr(`исход до срока ${j.deadline}`, `outcome before the deadline ${j.deadline}`)));
  }
  const app = appendRecords(text, chain.head, chain.eol, [newRec as unknown as Record<string, unknown>], localIso(now()));
  try { writeAppendOnly(file, text, app.text); } catch (e) {
    return fail('error', [issue('E_WRITE', tr(`реестр «${basename(file)}» не дописан: ${e instanceof Error ? e.message : String(e)}`, `registry "${basename(file)}" not appended: ${e instanceof Error ? e.message : String(e)}`))]);
  }
  const rec = app.written[0]!;
  const newSha = sha256(Buffer.from(app.text, 'utf-8'));
  const human = [sub === 'add'
    ? tr(`записано суждение «${String(rec['id'])}» seq ${app.head.seq}; head ${short(app.head.hash)}`, `judgment "${String(rec['id'])}" written as seq ${app.head.seq}; head ${short(app.head.hash)}`)
    : sub === 'oppose'
      ? tr(`записан прогноз оппонента «${String(rec['opponent'])}» p ${String(rec['p'])} для «${String(rec['ref'])}» seq ${app.head.seq}; head ${short(app.head.hash)}`, `opponent "${String(rec['opponent'])}" p ${String(rec['p'])} for "${String(rec['ref'])}" written as seq ${app.head.seq}; head ${short(app.head.hash)}`)
      : tr(`записан исход «${String(rec['outcome'])}» для «${String(rec['ref'])}» seq ${app.head.seq}; head ${short(app.head.hash)}`, `outcome "${String(rec['outcome'])}" for "${String(rec['ref'])}" written as seq ${app.head.seq}; head ${short(app.head.hash)}`)];
  return emit(envelope('ok', meta, [], warnings, { file: basename(file), seq: app.head.seq, record: rec, head: app.head, file_sha256: newSha }), out, human, log, stdout);
}
