/**
 * `ops slow` — the "TRAIN or REPLACE THE SLOW ONE" variant at a step served by a people pool, for `ops compare`.
 *
 *   ops slow <model.json> --step S --out <variant.json> [--person P] [--mode train|replace] [--to median|<speed>] [--as-lever <price per week>]
 *
 * The slow one is the person with the lowest speed (`skills[S]`) at the step (tie — first in the pool), or `--person`.
 * The target speed is the median speed of the PEERS at this step (`--to median`, the default) or a number. It is an
 * ASSUMPTION, not a measurement: "after training they work like a typical peer" — recorded as such in the package assumptions.
 *  - `train` (default): the same person gets speed = target at the step; other steps, shifts and own spread stay
 *    (training changes pace, not spread — this is stated);
 *  - `replace`: the person leaves and a new one (`<id>-new`) takes the place with the same shifts, multitasking and
 *    rate, but the speed at EACH of their steps is the peers' median there (a step without peers keeps the old speed —
 *    stated); references to the person in dispatch (order, shares, weights) and in approval move to the new one;
 *  - `--as-lever <price>`: instead of a variant file — a lever `train-slow-<P>-<S>` in `net.levers` of the same model
 *    (an edit of `person.P.skill.S`) with the GIVEN price per week — then `ops optimize` and `ops report --levers`
 *    include it. The price is never invented: no number — refusal. `replace` has no lever (a lever cannot remove a person).
 * The cost of training/replacement is not part of the variant — `ops compare` shows the effect in the model, not the payback.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc } from './envelope.js';
import { emitArtifactEnvelope, outPathError, packageAsSandboxText } from './ops-run.js';
import { samePath } from './ops-migrate.js';
import { importSandbox, exportSandbox, validateSandbox, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, type SandboxNet, type SandboxResource } from '../logic/sandbox.js';
import { migrate, fnv, PACKAGE_KIND, type ModelPackage } from '../contract/migrate.js';

export type SlowMode = 'train' | 'replace';
export interface SlowOpts { step: string; person?: string; mode?: SlowMode; to?: 'median' | number; asLever?: number }
export interface SlowResult {
  code: 0 | 1;
  text?: string;
  errors: string[];
  warnings: string[];
  /** who, from which speed, to which; the new id (replace) */
  change?: { person: string; from: number; to: number; mode: SlowMode; newId?: string; steps: Array<{ step: string; from: number; to: number }> };
  format?: 'package' | 'sandbox-net-0.x';
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const sig = (x: number): number => +x.toPrecision(4);
const skillOn = (r: SandboxResource, step: string): number | undefined => (Object.hasOwn(r.skills, step) ? r.skills[step] : undefined);
/** speeds of the peers (everyone but `id`) at the step */
const peers = (net: SandboxNet, step: string, id: string): number[] => (net.resources ?? []).filter((r) => r.id !== id && skillOn(r, step) !== undefined).map((r) => r.skills[step]!);

/**
 * Paths `person.<old>.…` → `person.<new>.…`; skills and own spread (`skill.`/`skillCv.`) → null (dropped: the
 * replacement has its own speeds). A path not about this person is absent from the map.
 */
export function renamePersonPaths(paths: readonly string[], oldId: string, newId: string): Map<string, string | null> {
  const pre = `person.${oldId}.`;
  const m = new Map<string, string | null>();
  for (const p of paths) {
    if (!p.startsWith(pre)) continue;
    const tail = p.slice(pre.length);
    m.set(p, tail.startsWith('skill.') || tail.startsWith('skillCv.') ? null : `person.${newId}.${tail}`);
  }
  return m;
}

/** Pure part: model → variant (or model with a lever). */
export function opsSlowApply(text: string, opts: SlowOpts): SlowResult {
  const mode = opts.mode ?? 'train';
  const warnings: string[] = [];
  const fail = (e: string): SlowResult => ({ code: 1, errors: [e], warnings });
  let inPkg: ModelPackage | undefined;
  try { const k = (JSON.parse(text) as { kind?: unknown } | null)?.kind; if (k === PACKAGE_KIND) inPkg = JSON.parse(text) as ModelPackage; } catch { /* the parse below will report it */ }
  const t = packageAsSandboxText(text);
  if ('error' in t) return fail(t.error);
  let imp: ReturnType<typeof importSandbox>;
  try { imp = importSandbox(t.text); } catch (e) { return fail(`модель не загружена: ${e instanceof Error ? e.message : String(e)}`); }
  const net0 = imp.net;
  const st = net0.stations.find((s) => s.id === opts.step);
  if (st === undefined) return fail(`шага «${opts.step}» в модели нет`);
  if (st.staffedBy !== 'pool') return fail(`шаг «${opts.step}» работает своими людьми (servers ${st.servers}) — скорости по людям у него нет; сначала ops apply-fit … --performers speed --to-pool`);
  const skilled = (net0.resources ?? []).filter((r) => skillOn(r, opts.step) !== undefined);
  if (skilled.length < 2) return fail(`на шаге «${opts.step}» ${skilled.length} чел. — медленного не с кем сравнить`);
  let who: SandboxResource;
  if (opts.person !== undefined) {
    const r = skilled.find((x) => x.id === opts.person);
    if (r === undefined) return fail(`«${opts.person}» нет среди людей шага «${opts.step}» (${skilled.map((x) => x.id).join(', ')})`);
    who = r;
  } else {
    who = skilled.reduce((a, b) => (b.skills[opts.step]! < a.skills[opts.step]! ? b : a));
  }
  const from = who.skills[opts.step]!;
  const target = opts.to === undefined || opts.to === 'median' ? median(peers(net0, opts.step, who.id)) : opts.to;
  const targetWord = opts.to === undefined || opts.to === 'median' ? `медиана коллег ×${sig(target)}` : `заданная ×${sig(target)}`;
  if (!(target > from)) return fail(`«${who.id}» на «${opts.step}» ×${sig(from)} — не медленнее цели (${targetWord}): обучать некуда`);
  if (opts.asLever !== undefined && mode === 'replace') return fail('--as-lever только для --mode train: рычаг не умеет убрать человека');

  let net: SandboxNet;
  const steps: Array<{ step: string; from: number; to: number }> = [];
  let newId: string | undefined;
  if (mode === 'train') {
    steps.push({ step: opts.step, from, to: sig(target) });
    if (opts.asLever !== undefined) {
      if (!(Number.isFinite(opts.asLever) && opts.asLever >= 0)) return fail(`--as-lever: цена ${opts.asLever} — нужно число ≥ 0 в неделю`);
      const id = `train-slow-${who.id}-${opts.step}`;
      if ((net0.levers ?? []).some((l) => l.id === id)) return fail(`рычаг «${id}» в модели уже есть`);
      net = { ...net0, levers: [...(net0.levers ?? []), { id, label: `обучить «${who.label ?? who.id}» на «${st.label ?? st.id}» до ${targetWord} (допущение)`, cost: opts.asLever, ops: [{ set: `person.${who.id}.skill.${opts.step}`, value: sig(target) }] }] };
    } else {
      net = { ...net0, resources: net0.resources!.map((r) => (r.id === who.id ? { ...r, skills: { ...r.skills, [opts.step]: sig(target) } } : r)) };
    }
    if (who.skillCv?.[opts.step] !== undefined) warnings.push(`свой разброс «${who.id}» на «${opts.step}» (cv ${who.skillCv[opts.step]}) оставлен: обучение в варианте меняет темп, не разброс — допущение`);
  } else {
    const used = new Set([...(net0.resources ?? []).map((r) => r.id), ...net0.stations.map((s) => s.id)]);
    newId = `${who.id}-new`;
    for (let i = 2; used.has(newId); i++) newId = `${who.id}-new${i}`;
    const skills: Record<string, number> = {};
    for (const s of Object.keys(who.skills)) {
      const p = peers(net0, s, who.id);
      const to = s === opts.step ? target : p.length > 0 ? median(p) : who.skills[s]!;
      if (s !== opts.step && p.length === 0) warnings.push(`шаг «${s}»: у «${who.id}» нет коллег — у замены скорость прежняя ×${who.skills[s]}`);
      skills[s] = sig(to);
      steps.push({ step: s, from: who.skills[s]!, to: sig(to) });
    }
    const { skillCv: _cv, label: _l, ...restWho } = who;
    const repl: SandboxResource = { ...restWho, id: newId, label: `замена «${who.label ?? who.id}»`, skills };
    const ren = (id: string): string => (id === who.id ? newId! : id);
    const renKeys = (o: Record<string, number>): Record<string, number> => Object.fromEntries(Object.entries(o).map(([k, v]) => [ren(k), v]));
    net = {
      ...net0,
      resources: net0.resources!.map((r) => (r.id === who.id ? repl : r)),
      stations: net0.stations.map((s) => {
        let x = s;
        const d = s.dispatch;
        if (d?.mode === 'priority') x = { ...x, dispatch: { mode: 'priority', order: d.order.map(ren) } };
        else if (d?.mode === 'owner') x = { ...x, dispatch: { mode: 'owner', shares: renKeys(d.shares) } };
        else if (d?.mode === 'weighted') x = { ...x, dispatch: { mode: 'weighted', weights: renKeys(d.weights), ...(d.order !== undefined ? { order: d.order.map(ren) } : {}) } };
        if (s.approval?.by === who.id) x = { ...x, approval: { ...s.approval, by: newId! } };
        return x;
      }),
    };
    if (JSON.stringify(net0.levers ?? []).includes(`"${who.id}"`) || JSON.stringify(net0.levers ?? []).includes(`person.${who.id}.`)) warnings.push(`рычаги модели ссылаются на «${who.id}» — в варианте его нет, такие рычаги к варианту не применить`);
    if (who.skillCv !== undefined) warnings.push(`свой разброс «${who.id}» у замены не перенесён: у нового человека разброс — шага (допущение)`);
    // the People flag (service — a service role) moves to the replacement; mark paths person.<old>.… — skills are
    // dropped (they no longer exist: the replacement's speeds are an assumption), the rest (rate, shifts) moves to the new one
    if (imp.people[who.id] !== undefined) {
      const { [who.id]: oldFields, ...restPeople } = imp.people;
      imp = { ...imp, people: { ...restPeople, [newId]: oldFields! } };
    }
    if (net.params !== undefined) {
      const moved = renamePersonPaths(Object.keys(net.params), who.id, newId);
      const params: NonNullable<SandboxNet['params']> = {};
      for (const [k, v] of Object.entries(net.params)) { const to = moved.get(k); if (to !== null) params[to ?? k] = v; }
      const dropped = [...moved.values()].filter((v) => v === null).length;
      if (dropped > 0) warnings.push(`метки скорости «${who.id}» (${dropped}) сняты: у замены свои скорости — допущение варианта`);
      net = { ...net, params };
    }
  }
  const bad = validateSandbox(net).filter((i) => i.severity === 'error');
  if (bad.length > 0) return { code: 1, errors: bad.map((i) => `${i.where !== undefined ? `«${i.where}»: ` : ''}${i.text}`), warnings };
  const change = { person: who.id, from, to: sig(target), mode, ...(newId !== undefined ? { newId } : {}), steps };
  const asm = `${mode === 'train' ? 'обучить' : 'заменить'} медленного «${who.label ?? who.id}» на «${st.label ?? st.id}»: скорость ×${sig(from)} → ${targetWord} — ДОПУЩЕНИЕ (цель не замер${opts.asLever !== undefined ? '' : '; цена обучения/замены в вариант не входит'})`;
  warnings.push(asm);
  if (inPkg === undefined) return { code: 0, text: exportSandbox(net, imp.positions, imp.people), errors: [], warnings, change, format: 'sandbox-net-0.x' };
  const m = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: imp.positions, ...(Object.keys(imp.people).length > 0 ? { people: imp.people } : {}) }, { packageId: inPkg.manifest.packageId, createdAt: inPkg.manifest.createdAt });
  const { blockUses: _b, ...rest } = m.model as Record<string, unknown>;
  const model = { ...rest, timeUnit: inPkg.model.timeUnit } as ModelPackage['model'];
  const aid = `slow-${mode}-${who.id}-${opts.step}`;
  // old package assumptions — paths to the departed person are rewritten (skills dropped)
  const kept = newId === undefined ? inPkg.assumptions : inPkg.assumptions.flatMap((a) => {
    const ap = (a as { paths?: string[] }).paths;
    if (ap === undefined) return [a];
    const mv = renamePersonPaths(ap, who.id, newId!);
    const paths = ap.flatMap((x) => { const to = mv.get(x); return to === null ? [] : [to ?? x]; });
    if (paths.length === 0 && ap.length > 0) { warnings.push(`допущение «${a.id}» было только о скорости «${who.id}» — в варианте его нет (человек заменён)`); return []; }
    return [{ ...a, paths }];
  });
  const assumptions = [...kept.filter((a) => a.id !== aid), { id: aid, text: asm, paths: steps.map((s) => `person.${newId ?? who.id}.skill.${s.step}`), origin: 'human' as const }];
  // package parameters (person.<old>.…) and the People flag in view — by the same rule
  let parameters = inPkg.parameters;
  let view = (inPkg as { view?: { people?: Record<string, unknown> } }).view;
  if (newId !== undefined) {
    const mvp = renamePersonPaths(Object.keys(inPkg.parameters ?? {}), who.id, newId);
    if (mvp.size > 0) {
      const np: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(inPkg.parameters ?? {})) { const to = mvp.get(k); if (to !== null) np[to ?? k] = v; }
      parameters = np as ModelPackage['parameters'];
    }
    if (view?.people?.[who.id] !== undefined) {
      const { [who.id]: f, ...rp } = view.people;
      view = { ...view, people: { ...rp, [newId]: f } };
    }
  }
  const pkg: ModelPackage = { ...inPkg, manifest: { ...inPkg.manifest, hashes: { model: fnv(model), parameters: fnv(parameters) } }, model, parameters, assumptions, ...(view !== undefined ? { view } : {}) } as ModelPackage;
  return { code: 0, text: JSON.stringify(pkg, null, 2) + '\n', errors: [], warnings, change, format: 'package' };
}

type Parsed = { ok: true; file: string; out: string; opts: SlowOpts } | { ok: false; error: string };

export function parseSlowArgs(argv: readonly string[]): Parsed {
  let file: string | undefined; let out: string | undefined;
  const o: Partial<SlowOpts> = {};
  const seen = new Set<string>();
  const FLAGS = ['--step', '--out', '--person', '--mode', '--to', '--as-lever'];
  for (let i = 1; i < argv.length; i++) {
    const f = argv[i]!;
    if (!f.startsWith('--')) { if (file !== undefined) return { ok: false, error: `нужен ровно один файл модели, лишний «${f}»` }; file = f; continue; }
    if (seen.has(f)) return { ok: false, error: `флаг ${f} повторён` };
    seen.add(f);
    if (!FLAGS.includes(f)) return { ok: false, error: `неизвестный флаг ${f} (у ops slow: ${FLAGS.join(', ')})` };
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--') || v === '') return { ok: false, error: `${f}: нужно значение` };
    i++;
    if (f === '--step') o.step = v;
    else if (f === '--out') out = v;
    else if (f === '--person') o.person = v;
    else if (f === '--mode') { if (v !== 'train' && v !== 'replace') return { ok: false, error: `--mode: train | replace, получено «${v}»` }; o.mode = v; }
    else if (f === '--to') {
      if (v === 'median') o.to = 'median';
      else { const x = Number(v); if (!(Number.isFinite(x) && x > 0)) return { ok: false, error: `--to: median или скорость > 0, получено «${v}»` }; o.to = x; }
    } else { const x = Number(v); if (!(Number.isFinite(x) && x >= 0)) return { ok: false, error: `--as-lever: цена в неделю ≥ 0, получено «${v}»` }; o.asLever = x; }
  }
  if (file === undefined) return { ok: false, error: 'ops slow: нужен файл модели' };
  if (o.step === undefined) return { ok: false, error: 'ops slow: нужен --step <шаг из пула людей>' };
  if (out === undefined) return { ok: false, error: 'ops slow: нужен --out <вариант.json> (или --out - — внутри конверта)' };
  return { ok: true, file, out, opts: o as SlowOpts };
}

export function opsSlowMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const failDoc = (doc: OpsDoc): number => { stdout(JSON.stringify(doc, null, 2) + '\n'); log(`ops: ops slow — ${doc.status}: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}`); return doc.code; };
  const p = parseSlowArgs(argv);
  if (!p.ok) return failDoc(envelope('error', opsMeta('slow'), [issue('E_ARGS', p.error)]));
  const meta = opsMeta('slow', { file: basename(p.file), step: p.opts.step, mode: p.opts.mode ?? 'train', ...(p.opts.person !== undefined ? { person: p.opts.person } : {}), ...(p.opts.asLever !== undefined ? { asLever: p.opts.asLever } : {}) });
  const outErr = p.out === '-' ? null : outPathError(p.out);
  if (outErr !== null) return failDoc(envelope('error', meta, [issue('E_ARGS', outErr)]));
  if (p.out !== '-' && samePath(p.out, p.file)) return failDoc(envelope('error', meta, [issue('E_ARGS', `--out совпадает с моделью «${basename(p.file)}» — стёр бы её; укажите другой файл`)]));
  let text: string;
  try { text = readFileSync(p.file, 'utf-8'); } catch (e) { const why = (e as { code?: unknown }).code; return failDoc(envelope('error', meta, [issue('E_READ', `файл «${basename(p.file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)])); }
  const r = opsSlowApply(text, p.opts);
  const warns = r.warnings.map((w) => warnIssue('E_SLOW', w));
  if (r.code !== 0 || r.text === undefined) return failDoc(envelope('invalid', meta, r.errors.map((e) => issue('E_SLOW', e)), warns));
  for (const w of r.warnings) log(`ops: ⚠ ${w}`);
  const c = emitArtifactEnvelope(envelope('ok', meta, [], warns, { format: r.format, change: r.change }) as unknown as OpsDoc<Record<string, unknown>>, r.text, p.out, log, stdout);
  if (c === 0 && p.out !== '-') log(`ops: ${p.opts.asLever !== undefined ? 'модель с рычагом' : 'вариант'} → ${p.out}; сравнить: ops compare ${basename(p.file)} ${basename(p.out)}`);
  return c;
}
