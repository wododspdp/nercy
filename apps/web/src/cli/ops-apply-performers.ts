/**
 * `ops apply-fit … --performers speed|speed+cv [--to-pool]` — transfers PER-PERFORMER SPEED from the fit file
 * (`ops discover --fit-out`, the step's `performers` block) into the model along the same path as the shape.
 *
 * What is transferred:
 *  - only for a step with the verdict "performers are distinguishable" (`distinct`): otherwise the step is left
 *    untouched and the reason is the fit verdict (indistinguishable → shared step shape; cannot check → why);
 *  - a step served from the people pool: `skills[step]` of the pool person named by the journal (id or label match,
 *    ignoring case and spaces) = the speed estimate (step mean ÷ person mean); `speed+cv` also sets the person's own
 *    spread (`skillCv[step]`), except for a step with a quantile shape. A journal person without a match in the pool
 *    yields a warning, not an invention; a pool person without work in the journal keeps the old speed, and this is said;
 *  - a step with its own people (`servers`): without `--to-pool` it is left untouched (speed can be set only for a pool
 *    person); with `--to-pool` the step is moved to the pool: journal people become pool people (existing ones get the
 *    skill, new ones are created with the journal label), step capacity = number of people (reported: was `servers`,
 *    people shifts are not set — round the clock). A step with station shifts is not moved (the shifts would belong to
 *    people, and those are not in the journal).
 * The dispatch rule (`dispatch`) is not changed: it is a model assumption, named by a warning together with the
 * work shares from the journal.
 */
import type { SandboxNet, SandboxResource } from '../logic/sandbox.js';
import { tr } from '@ops/core';
import type { StepFitRow } from '../logic/step-fits.js';
import { personKey, type StepPerformers } from '../logic/performer-speeds.js';
import type { PresenceResult } from '../logic/log-profile.js';
import { checkDispatch, modelPersonOf, type DispatchCheck } from '../logic/dispatch-check.js';

export type PerformersMode = 'speed' | 'speed+cv';
export const PERFORMERS_MODES: readonly PerformersMode[] = ['speed', 'speed+cv'];
/**
 * Job-mix adjustment (the `mix` block of the fit — only for a journal with a job type). `adjust` (default): if the
 * difference is explained by the job mix, the step is left untouched (refusal with a reason); if performers remain
 * distinguishable after the adjustment, the ADJUSTED speed is transferred. `raw` — transfers the raw speed (with a
 * warning). A journal without a job type has no such block, and the transfer is bit-for-bit as without the option.
 */
export type PerformersMix = 'adjust' | 'raw';
export const PERFORMERS_MIX: readonly PerformersMix[] = ['adjust', 'raw'];
/**
 * Checks the dispatch rule against the journal shares (`logic/dispatch-check.ts`, an engine run).
 * `check` — report only; `auto` — set the rule the journal confirms (`fits`). No flag — nothing is checked.
 */
export type PerformersDispatch = 'check' | 'auto';
export const PERFORMERS_DISPATCH: readonly PerformersDispatch[] = ['check', 'auto'];

export interface PerformerRow {
  step: string;
  status: 'applied' | 'kept';
  why: string;
  /** model person → the speed (and cv) that was written */
  set?: Array<{ id: string; speed: number; lo: number; hi: number; cv?: number }>;
  /** dispatch rule check against the journal (only with --performers-dispatch) */
  dispatch?: DispatchCheck;
}

const sig = (x: number): number => +x.toPrecision(4);
const r3 = (x: number): string => String(+x.toPrecision(3));

/** Word for the step's dispatch rule (for the warning). */
export function dispatchWord(d: SandboxNet['stations'][number]['dispatch']): string {
  if (d === undefined || d.mode === 'any') return tr('быстрые первыми (по умолчанию)', 'the fastest first (default)');
  if (d.mode === 'idle') return tr('дольше всех без работы', 'idle longest');
  if (d.mode === 'priority') return tr(`по порядку ${d.order.join(', ')}`, `in order ${d.order.join(', ')}`);
  if (d.mode === 'owner') return tr('заявка ждёт своего человека', 'an item waits for its own person');
  return tr('случайный свободный по весам', 'a random free one by weights');
}

/**
 * `presence` — presence of journal people by hour of week from the fit file (steps in HOURS); `unitPerHour` — model
 * units per hour. A new pool person (--to-pool) gets a shift from the journal traces instead of round the clock; with
 * no presence in the file (old fit file) — round the clock with a warning, as before.
 */
export function applyPerformers(net0: SandboxNet, rowsIn: readonly StepFitRow[], opts: { mode: PerformersMode; toPool: boolean; steps?: ReadonlySet<string>; file: string; presence?: readonly PresenceResult[]; unitPerHour?: number; mix?: PerformersMix; dispatch?: PerformersDispatch /* optional */ }):
  { net: SandboxNet; rows: PerformerRow[]; warnings: string[]; assumptions: Array<{ id: string; text: string; paths: string[] }> } {
  const net: SandboxNet = { ...net0, stations: net0.stations.map((s) => ({ ...s })), ...(net0.resources !== undefined ? { resources: net0.resources.map((r) => ({ ...r, skills: { ...r.skills }, ...(r.skillCv ? { skillCv: { ...r.skillCv } } : {}) })) } : {}) };
  const rows: PerformerRow[] = [];
  const warnings: string[] = [];
  const assumptions: Array<{ id: string; text: string; paths: string[] }> = [];
  const nodeIds = new Set<string>([...net.stations.map((s) => s.id), ...(net.forks ?? []).map((f) => f.id), ...(net.joins ?? []).map((j) => j.id), ...(net.transits ?? []).map((t) => t.id)]);
  const findPerson = (name: string): SandboxResource | undefined => {
    const k = personKey(name);
    return (net.resources ?? []).find((r) => personKey(r.id) === k) ?? (net.resources ?? []).find((r) => r.label !== undefined && personKey(r.label) === k);
  };
  const newId = (): string => {
    const used = new Set([...(net.resources ?? []).map((r) => r.id), ...nodeIds]);
    let i = 1;
    while (used.has(`P${i}`)) i++;
    return `P${i}`;
  };
  for (const row of rowsIn) {
    if (typeof row?.step !== 'string') continue;
    if (opts.steps !== undefined && !opts.steps.has(row.step)) continue;
    const pf = row.performers as StepPerformers | undefined;
    if (pf === undefined) continue;
    const st = net.stations.find((s) => s.id === row.step);
    if (st === undefined) continue; // a step missing from the model was already reported by the shape transfer
    // job-mix adjustment — with adjust it decides (both "slow on heavy jobs" and a difference hidden by the mix)
    const mx = pf.mix;
    const useMix = mx !== undefined && (opts.mix ?? 'adjust') === 'adjust';
    const decides = useMix && mx.verdict !== 'refused';
    if (!decides && pf.verdict !== 'distinct') { rows.push({ step: row.step, status: 'kept', why: tr(`скорость по людям не перенесена: ${pf.why}`, `speed per person not moved: ${pf.why}`) }); continue; }
    if (decides && mx.verdict === 'indistinct') {
      rows.push({ step: row.step, status: 'kept', why: tr(`скорость по людям не перенесена: ${mx.why} (сырая: ${pf.why}); общая форма шага${pf.verdict === 'distinct' ? '. Перенести сырую — --performers-mix raw' : ''}`, `speed per person not moved: ${mx.why} (raw: ${pf.why}); one shape for the step${pf.verdict === 'distinct' ? '. To move the raw one: --performers-mix raw' : ''}`) });
      continue;
    }
    if (mx !== undefined && !useMix) warnings.push(tr(`шаг «${row.step}»: перенесена СЫРАЯ скорость (--performers-mix raw), а поправка на тип заявки говорит: ${mx.why}`, `step "${row.step}": the RAW speed is moved (--performers-mix raw), while the item type adjustment says: ${mx.why}`));
    if (useMix && !decides) warnings.push(tr(`шаг «${row.step}»: поправка на состав заявок не сделана — ${mx.why}; перенесена сырая скорость (может быть составом заявок)`, `step "${row.step}": no item mix adjustment: ${mx.why}; the raw speed is moved (it may be the item mix)`));
    const adj = decides && mx.verdict === 'distinct' ? new Map((mx.people ?? []).map((p) => [p.id, p])) : undefined;
    const people = (pf.people ?? []).map((p) => {
      const a = adj?.get(p.id);
      return a !== undefined ? { ...p, speed: a.speed, lo: a.lo, hi: a.hi } : p;
    });
    if (st.staffedBy !== 'pool') {
      if (!opts.toPool) {
        rows.push({ step: row.step, status: 'kept', why: tr(`шаг со своими людьми (servers ${st.servers}) — скорость задаётся только человеку пула; --to-pool переведёт шаг на пул людей журнала (${people.length} чел.)`, `a step with its own people (servers ${st.servers}); speed is set only for a pool person; --to-pool moves the step to a pool of the journal people (${people.length} people)`) });
        continue;
      }
      if (st.staffing !== undefined) {
        rows.push({ step: row.step, status: 'kept', why: tr('у шага смены станции — при пуле смены принадлежат людям, а смен людей в журнале нет; переведите шаг на пул руками', 'the step has station shifts; with a pool shifts belong to people, and the journal has no people shifts; move the step to a pool by hand') });
        continue;
      }
      st.staffedBy = 'pool';
      net.resources ??= [];
      // shifts follow the journal traces if the fit file carries them
      const withShift = opts.presence !== undefined && people.every((p) => findPerson(p.id) !== undefined || opts.presence!.some((x) => personKey(x.resource) === personKey(p.id)));
      warnings.push(tr(`шаг «${row.step}» переведён на пул: ${people.length} чел. из журнала вместо servers ${st.servers} — мощность шага теперь число людей, `
        + (withShift ? 'смены новых людей — по следам в журнале (час без событий засчитан как «не было» — оценка снизу); ' : 'круглосуточно (смены людей не заданы — задайте); ')
        + 'люди журнала, работающие и на других шагах пула, делят себя между шагами',
        `step "${row.step}" moved to a pool: ${people.length} people from the journal instead of servers ${st.servers}; the step capacity is now the number of people, `
        + (withShift ? 'the new people shifts come from their journal traces (an hour without events counts as absent, a lower bound); ' : 'around the clock (no people shifts set: set them); ')
        + 'journal people who also work at other pool steps split themselves between the steps'));
      // people dropped from the estimate are still people of the step; without them capacity is understated
      const out = [...(pf.small ?? []).map((id) => `${id} (< 10 ${tr('работ', 'works')})`), ...(pf.multitask ?? []).map((m) => `${m.id} (${tr('несколько дел в руках', 'several jobs at once')})`)];
      if (out.length > 0) warnings.push(tr(`шаг «${row.step}»: в журнале работали ещё ${out.join(', ')} — в пул не добавлены (скорость не оценена); мощность шага может быть занижена — добавьте их руками`, `step "${row.step}": ${out.join(', ')} also worked in the journal; not added to the pool (speed not estimated); the step capacity may be understated; add them by hand`));
    }
    const base = pf.base?.mean;
    if (base !== undefined && st.serviceMean > 0) {
      // the speed baseline is the journal step mean (h); the model uses its own unit: compare only when it is hours
      const gap = base / st.serviceMean - 1;
      if (Math.abs(gap) > 0.1 && (net.costs?.unitsPerWeek ?? 168) === 168) warnings.push(tr(`шаг «${row.step}»: скорости — относительно среднего журнала ${r3(base)} ч, а serviceMean схемы ${st.serviceMean} (${gap > 0 ? '+' : ''}${(gap * 100).toFixed(0)}%) — время человека = serviceMean ÷ скорость`, `step "${row.step}": speeds are relative to the journal mean ${r3(base)} h, while the scheme serviceMean is ${st.serviceMean} (${gap > 0 ? '+' : ''}${(gap * 100).toFixed(0)}%); a person's time = serviceMean ÷ speed`));
    }
    const set: NonNullable<PerformerRow['set']> = [];
    for (const p of people) {
      let r = findPerson(p.id);
      if (r === undefined) {
        if (net0.stations.find((s) => s.id === row.step)?.staffedBy === 'pool') {
          warnings.push(tr(`шаг «${row.step}»: «${p.id}» из журнала (×${r3(p.speed)}, n=${p.n}) — в пуле такого человека нет (id/подпись); не перенесён`, `step "${row.step}": "${p.id}" from the journal (×${r3(p.speed)}, n=${p.n}) is not in the pool (id / label); not moved`));
          continue;
        }
        r = { id: newId(), label: p.id, skills: {} };
        // a new person's shift follows their traces in the journal (hour steps → model units)
        const pr = opts.presence?.find((x) => personKey(x.resource) === personKey(p.id));
        if (pr !== undefined) {
          const k = opts.unitPerHour ?? 1;
          r.staffing = { period: +(pr.staffing.period * k).toPrecision(12), steps: pr.staffing.steps.map((x) => ({ ...x, until: +(x.until * k).toPrecision(12) })) };
          assumptions.push({ id: `apply-fit-shift-${r.id}`, text: tr(`смена «${p.id}» — по следам в журнале (${opts.file}): в смене ${pr.activeHours} ч недели; час без событий засчитан как «не было» — оценка снизу`, `shift "${p.id}" from the journal traces (${opts.file}): ${pr.activeHours} h of the week on shift; an hour without events counts as absent, a lower bound`), paths: [`person.${r.id}.presence`] });
        }
        net.resources!.push(r);
      }
      r.skills[row.step] = sig(p.speed);
      const cvOk = opts.mode === 'speed+cv' && st.shape !== 'quantiles';
      if (cvOk) r.skillCv = { ...(r.skillCv ?? {}), [row.step]: sig(p.cv) };
      else if (r.skillCv?.[row.step] !== undefined) warnings.push(tr(`шаг «${row.step}»: у «${r.label ?? r.id}» остался прежний свой разброс cv ${r.skillCv[row.step]} — новая скорость с ним; снимите или перенесите --performers speed+cv`, `step "${row.step}": "${r.label ?? r.id}" keeps the old own spread cv ${r.skillCv[row.step]}, the new speed comes with it; remove it or move it with --performers speed+cv`));
      set.push({ id: r.id, speed: sig(p.speed), lo: p.lo, hi: p.hi, ...(cvOk ? { cv: sig(p.cv) } : {}) });
    }
    if (opts.mode === 'speed+cv' && st.shape === 'quantiles') warnings.push(tr(`шаг «${row.step}»: форма по квантилям — свой разброс людей не перенесён (разброс задают точки шага)`, `step "${row.step}": a quantile shape; people's own spread is not moved (the step points set the spread)`));
    for (const r of net.resources ?? []) {
      if (Object.hasOwn(r.skills, row.step) && !set.some((x) => x.id === r.id)) {
        const mt = (pf.multitask ?? []).some((m) => personKey(m.id) === personKey(r.id) || (r.label !== undefined && personKey(m.id) === personKey(r.label)));
        warnings.push(tr(`шаг «${row.step}»: у «${r.label ?? r.id}» ${mt ? 'в журнале несколько дел в руках — «конец − начало» не время работы' : 'в журнале нет работ (или их < 10)'} — скорость ${r.skills[row.step]} осталась прежней`, `step "${row.step}": "${r.label ?? r.id}" ${mt ? 'has several jobs at once in the journal, "end − start" is not work time' : 'has no works in the journal (or < 10)'}; speed ${r.skills[row.step]} is unchanged`));
      }
    }
    if (set.length === 0) { rows.push({ step: row.step, status: 'kept', why: tr('ни один человек журнала не найден в пуле', 'no journal person was found in the pool') }); continue; }
    const shares = people.map((p) => `${p.id} ${(p.share * 100).toFixed(0)}%`).join(', ');
    warnings.push(tr(`шаг «${row.step}»: правило выбора свободного — ${dispatchWord(st.dispatch)}; по журналу доли работы ${shares} — если работу в жизни берут по очереди, задайте dispatch {mode:'idle'} (допущение модели, не из журнала)`, `step "${row.step}": the free-person rule is ${dispatchWord(st.dispatch)}; by the journal the work shares are ${shares}; if in real life work is taken in turn, set dispatch {mode:'idle'} (a model assumption, not from the journal)`));
    const words = set.map((x) => `${x.id} ×${x.speed} [${r3(x.lo)}; ${r3(x.hi)}]${x.cv !== undefined ? ` cv ${x.cv}` : ''}`).join('; ');
    const mixWord = adj !== undefined ? tr(` (с поправкой на тип заявки: ${mx!.why})`, ` (adjusted for item type: ${mx!.why})`) : '';
    // dispatch rule check against the journal — on request (an engine run)
    let dc: DispatchCheck | undefined;
    if (opts.dispatch !== undefined) {
      dc = checkDispatch(net, row.step, pf, modelPersonOf(net));
      warnings.push(tr(`шаг «${row.step}»: сверка правила выбора с журналом — ${dc.why}`, `step "${row.step}": the free-person rule checked against the journal: ${dc.why}`));
      const curMode = st.dispatch?.mode ?? 'any';
      // only `any` and `idle` are checked — auto does not overwrite a rule of another kind (weights, priority…)
      if (opts.dispatch === 'auto' && curMode !== 'any' && curMode !== 'idle') warnings.push(tr(`шаг «${row.step}»: правило выбора «${curMode}» не тронуто — сверка сравнивает только any и idle (--performers-dispatch auto меняет лишь их)`, `step "${row.step}": the rule "${curMode}" is not touched; the check compares only any and idle (--performers-dispatch auto changes only them)`));
      else if (opts.dispatch === 'auto' && dc.verdict === 'fits' && dc.best !== undefined && curMode !== dc.best) {
        st.dispatch = { mode: dc.best };
        warnings.push(tr(`шаг «${row.step}»: правило выбора поставлено «${dc.best}» (--performers-dispatch auto) — по долям журнала`, `step "${row.step}": the rule is set to "${dc.best}" (--performers-dispatch auto) by the journal shares`));
        assumptions.push({ id: `apply-fit-dispatch-${row.step}`, text: tr(`правило выбора свободного на «${row.step}» — «${dc.best}» по сверке долей журнала (${opts.file}): ${dc.why}`, `the free-person rule at "${row.step}" is "${dc.best}" by the check of journal shares (${opts.file}): ${dc.why}`), paths: [`${row.step}.dispatch`] });
      }
    }
    rows.push({ step: row.step, status: 'applied', why: `${pf.why}${mixWord}; ${words}`, set, ...(dc !== undefined ? { dispatch: dc } : {}) });
    assumptions.push({
      id: `apply-fit-performers-${row.step}`,
      text: tr(`скорость людей на «${row.step}» — по журналу (${opts.file}, n = ${pf.base?.n ?? '—'}, бутстрэп ${pf.boot ?? '—'} повторов, 95% ДИ): ${words}; ${pf.why}${mixWord}. `
        + (adj !== undefined ? 'Скорость — с поправкой на тип заявки (модель «тяжесть типа × медленность человека»); прочий состав заявок не учтён (не рейтинг людей)' : 'Скорость смешана с составом заявок, доставшихся каждому (не рейтинг людей)'),
        `people speed at "${row.step}" from the journal (${opts.file}, n = ${pf.base?.n ?? '—'}, bootstrap ${pf.boot ?? '—'} replications, 95% CI): ${words}; ${pf.why}${mixWord}. `
        + (adj !== undefined ? 'The speed is adjusted for item type (the model "type weight × person slowness"); the rest of the item mix is not counted (not a rating of people)' : 'The speed is mixed with the item mix each person got (not a rating of people)')),
      paths: set.map((x) => `person.${x.id}.skill.${row.step}`),
    });
  }
  return { net, rows, warnings, assumptions };
}
