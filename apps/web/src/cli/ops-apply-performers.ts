/**
 * U2-П2 (Б-505): `ops apply-fit … --performers speed|speed+cv [--to-pool]` — перенос СКОРОСТИ ПО ИСПОЛНИТЕЛЮ из
 * файла подбора (`ops discover --fit-out`, блок `performers` шага) в модель тем же путём, что форма (Б-51).
 *
 * Что переносится:
 *  - только у шага с вердиктом «исполнители различимы» (`distinct`): иначе шаг не тронут, причина — вердикт подбора
 *    (неразличимы → общая форма шага; проверить нельзя → почему);
 *  - шаг из пула людей: `skills[шаг]` человека пула, которого журнал называет (совпадение id или подписи без учёта
 *    регистра и пробелов) = оценка скорости (среднее шага ÷ среднее человека); `speed+cv` — ещё и свой разброс
 *    (`skillCv[шаг]`), кроме шага с формой по квантилям. Человек журнала без пары в пуле — предупреждение, не выдумка;
 *    человек пула без работ в журнале — скорость прежняя, сказано;
 *  - шаг со своими людьми (`servers`): без `--to-pool` — не тронут (скорость задаётся только человеку пула); с
 *    `--to-pool` — шаг переводится на пул: люди журнала становятся людьми пула (есть в пуле — добавляется навык, нет
 *    — новый человек с подписью из журнала), мощность шага = число людей (сказано: было `servers`, смены людей не
 *    заданы — круглосуточно). Шаг со сменами станции не переводится (смены принадлежали бы людям — их нет в журнале).
 * Правило выбора свободного (`dispatch`) не меняется: оно — допущение модели, его называет предупреждение вместе с
 * долями работы по журналу.
 */
import type { SandboxNet, SandboxResource } from '../logic/sandbox.js';
import type { StepFitRow } from '../logic/step-fits.js';
import { personKey, type StepPerformers } from '../logic/performer-speeds.js';
import type { PresenceResult } from '../logic/log-profile.js'; // U3-П5 (Б-721)
import { checkDispatch, modelPersonOf, type DispatchCheck } from '../logic/dispatch-check.js'; // U3-П13 (Б-723)

export type PerformersMode = 'speed' | 'speed+cv';
export const PERFORMERS_MODES: readonly PerformersMode[] = ['speed', 'speed+cv'];
/**
 * U3-П13 (Б-722): поправка на состав заявок (блок `mix` подбора — только у журнала с типом заявки). `adjust` (по
 * умолчанию) — разница объясняется составом заявок → шаг не тронут (отказ с причиной), различимы и с поправкой →
 * переносится скорость С ПОПРАВКОЙ; `raw` — прежний перенос сырой скорости (сказано предупреждением).
 * Журнал без типа заявки — блока нет, перенос прежний до бита.
 */
export type PerformersMix = 'adjust' | 'raw';
export const PERFORMERS_MIX: readonly PerformersMix[] = ['adjust', 'raw'];
/**
 * U3-П13 (Б-723): сверка правила выбора свободного с долями журнала (`logic/dispatch-check.ts`, прогон движка).
 * `check` — только сказать; `auto` — поставить правило, которое журнал подтверждает (`fits`). Нет флага — прежнее.
 */
export type PerformersDispatch = 'check' | 'auto';
export const PERFORMERS_DISPATCH: readonly PerformersDispatch[] = ['check', 'auto'];

export interface PerformerRow {
  step: string;
  status: 'applied' | 'kept';
  why: string;
  /** человек модели → скорость (и cv), что записано */
  set?: Array<{ id: string; speed: number; lo: number; hi: number; cv?: number }>;
  /** U3-П13 (Б-723): сверка правила выбора с журналом (только с --performers-dispatch) */
  dispatch?: DispatchCheck;
}

const sig = (x: number): number => +x.toPrecision(4);
const r3 = (x: number): string => String(+x.toPrecision(3));

/** Слово правила выбора свободного у шага (для предупреждения). */
export function dispatchWord(d: SandboxNet['stations'][number]['dispatch']): string {
  if (d === undefined || d.mode === 'any') return 'быстрые первыми (по умолчанию)';
  if (d.mode === 'idle') return 'дольше всех без работы';
  if (d.mode === 'priority') return `по порядку ${d.order.join(', ')}`;
  if (d.mode === 'owner') return 'заявка ждёт своего человека';
  return 'случайный свободный по весам';
}

/**
 * U3-П5 (Б-721): `presence` — присутствие людей журнала по часам недели из файла подбора (ступени в ЧАСАХ), `unitPerHour`
 * — единиц модели в часе. Новому человеку пула (--to-pool) ставится смена по следам журнала, а не круглосуточно; нет
 * присутствия в файле (старый файл подбора) — как прежде, круглосуточно с предупреждением.
 */
export function applyPerformers(net0: SandboxNet, rowsIn: readonly StepFitRow[], opts: { mode: PerformersMode; toPool: boolean; steps?: ReadonlySet<string>; file: string; presence?: readonly PresenceResult[]; unitPerHour?: number; mix?: PerformersMix; dispatch?: PerformersDispatch /* U3-П13 */ }):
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
    if (st === undefined) continue; // о шаге не из модели уже сказал перенос формы
    // U3-П13 (Б-722): поправка на состав заявок — при adjust решает она (и «медленный на тяжёлых», и скрытая составом разница)
    const mx = pf.mix;
    const useMix = mx !== undefined && (opts.mix ?? 'adjust') === 'adjust';
    const decides = useMix && mx.verdict !== 'refused';
    if (!decides && pf.verdict !== 'distinct') { rows.push({ step: row.step, status: 'kept', why: `скорость по людям не перенесена: ${pf.why}` }); continue; }
    if (decides && mx.verdict === 'indistinct') {
      rows.push({ step: row.step, status: 'kept', why: `скорость по людям не перенесена: ${mx.why} (сырая: ${pf.why}); общая форма шага${pf.verdict === 'distinct' ? '. Перенести сырую — --performers-mix raw' : ''}` });
      continue;
    }
    if (mx !== undefined && !useMix) warnings.push(`шаг «${row.step}»: перенесена СЫРАЯ скорость (--performers-mix raw), а поправка на тип заявки говорит: ${mx.why}`);
    if (useMix && !decides) warnings.push(`шаг «${row.step}»: поправка на состав заявок не сделана — ${mx.why}; перенесена сырая скорость (может быть составом заявок)`);
    const adj = decides && mx.verdict === 'distinct' ? new Map((mx.people ?? []).map((p) => [p.id, p])) : undefined;
    const people = (pf.people ?? []).map((p) => {
      const a = adj?.get(p.id);
      return a !== undefined ? { ...p, speed: a.speed, lo: a.lo, hi: a.hi } : p;
    });
    if (st.staffedBy !== 'pool') {
      if (!opts.toPool) {
        rows.push({ step: row.step, status: 'kept', why: `шаг со своими людьми (servers ${st.servers}) — скорость задаётся только человеку пула; --to-pool переведёт шаг на пул людей журнала (${people.length} чел.)` });
        continue;
      }
      if (st.staffing !== undefined) {
        rows.push({ step: row.step, status: 'kept', why: 'у шага смены станции — при пуле смены принадлежат людям, а смен людей в журнале нет; переведите шаг на пул руками' });
        continue;
      }
      st.staffedBy = 'pool';
      net.resources ??= [];
      // U3-П5 (Б-721): смены — по следам журнала, если файл подбора их несёт
      const withShift = opts.presence !== undefined && people.every((p) => findPerson(p.id) !== undefined || opts.presence!.some((x) => personKey(x.resource) === personKey(p.id)));
      warnings.push(`шаг «${row.step}» переведён на пул: ${people.length} чел. из журнала вместо servers ${st.servers} — мощность шага теперь число людей, `
        + (withShift ? 'смены новых людей — по следам в журнале (час без событий засчитан как «не было» — оценка снизу); ' : 'круглосуточно (смены людей не заданы — задайте); ')
        + 'люди журнала, работающие и на других шагах пула, делят себя между шагами');
      // ревью U2-П2 (MED): выпавшие из оценки — тоже люди шага; без них мощность занижена
      const out = [...(pf.small ?? []).map((id) => `${id} (< 10 работ)`), ...(pf.multitask ?? []).map((m) => `${m.id} (несколько дел в руках)`)];
      if (out.length > 0) warnings.push(`шаг «${row.step}»: в журнале работали ещё ${out.join(', ')} — в пул не добавлены (скорость не оценена); мощность шага может быть занижена — добавьте их руками`);
    }
    const base = pf.base?.mean;
    if (base !== undefined && st.serviceMean > 0) {
      // база скоростей — среднее шага по журналу (ч); схема — в своей единице: сравнение только при часах
      const gap = base / st.serviceMean - 1;
      if (Math.abs(gap) > 0.1 && (net.costs?.unitsPerWeek ?? 168) === 168) warnings.push(`шаг «${row.step}»: скорости — относительно среднего журнала ${r3(base)} ч, а serviceMean схемы ${st.serviceMean} (${gap > 0 ? '+' : ''}${(gap * 100).toFixed(0)}%) — время человека = serviceMean ÷ скорость`);
    }
    const set: NonNullable<PerformerRow['set']> = [];
    for (const p of people) {
      let r = findPerson(p.id);
      if (r === undefined) {
        if (net0.stations.find((s) => s.id === row.step)?.staffedBy === 'pool') {
          warnings.push(`шаг «${row.step}»: «${p.id}» из журнала (×${r3(p.speed)}, n=${p.n}) — в пуле такого человека нет (id/подпись); не перенесён`);
          continue;
        }
        r = { id: newId(), label: p.id, skills: {} };
        // U3-П5 (Б-721): смена нового человека — по его следам в журнале (ступени часов → единицы модели)
        const pr = opts.presence?.find((x) => personKey(x.resource) === personKey(p.id));
        if (pr !== undefined) {
          const k = opts.unitPerHour ?? 1;
          r.staffing = { period: +(pr.staffing.period * k).toPrecision(12), steps: pr.staffing.steps.map((x) => ({ ...x, until: +(x.until * k).toPrecision(12) })) };
          assumptions.push({ id: `apply-fit-shift-${r.id}`, text: `смена «${p.id}» — по следам в журнале (${opts.file}): в смене ${pr.activeHours} ч недели; час без событий засчитан как «не было» — оценка снизу`, paths: [`person.${r.id}.presence`] });
        }
        net.resources!.push(r);
      }
      r.skills[row.step] = sig(p.speed);
      const cvOk = opts.mode === 'speed+cv' && st.shape !== 'quantiles';
      if (cvOk) r.skillCv = { ...(r.skillCv ?? {}), [row.step]: sig(p.cv) };
      else if (r.skillCv?.[row.step] !== undefined) warnings.push(`шаг «${row.step}»: у «${r.label ?? r.id}» остался прежний свой разброс cv ${r.skillCv[row.step]} — новая скорость с ним; снимите или перенесите --performers speed+cv`);
      set.push({ id: r.id, speed: sig(p.speed), lo: p.lo, hi: p.hi, ...(cvOk ? { cv: sig(p.cv) } : {}) });
    }
    if (opts.mode === 'speed+cv' && st.shape === 'quantiles') warnings.push(`шаг «${row.step}»: форма по квантилям — свой разброс людей не перенесён (разброс задают точки шага)`);
    for (const r of net.resources ?? []) {
      if (Object.hasOwn(r.skills, row.step) && !set.some((x) => x.id === r.id)) {
        const mt = (pf.multitask ?? []).some((m) => personKey(m.id) === personKey(r.id) || (r.label !== undefined && personKey(m.id) === personKey(r.label)));
        warnings.push(`шаг «${row.step}»: у «${r.label ?? r.id}» ${mt ? 'в журнале несколько дел в руках — «конец − начало» не время работы' : 'в журнале нет работ (или их < 10)'} — скорость ${r.skills[row.step]} осталась прежней`);
      }
    }
    if (set.length === 0) { rows.push({ step: row.step, status: 'kept', why: 'ни один человек журнала не найден в пуле' }); continue; }
    const shares = people.map((p) => `${p.id} ${(p.share * 100).toFixed(0)}%`).join(', ');
    warnings.push(`шаг «${row.step}»: правило выбора свободного — ${dispatchWord(st.dispatch)}; по журналу доли работы ${shares} — если работу в жизни берут по очереди, задайте dispatch {mode:'idle'} (допущение модели, не из журнала)`);
    const words = set.map((x) => `${x.id} ×${x.speed} [${r3(x.lo)}; ${r3(x.hi)}]${x.cv !== undefined ? ` cv ${x.cv}` : ''}`).join('; ');
    const mixWord = adj !== undefined ? ` (с поправкой на тип заявки: ${mx!.why})` : ''; // U3-П13 (Б-722)
    // U3-П13 (Б-723): сверка правила выбора с журналом — по запросу (прогон движка)
    let dc: DispatchCheck | undefined;
    if (opts.dispatch !== undefined) {
      dc = checkDispatch(net, row.step, pf, modelPersonOf(net));
      warnings.push(`шаг «${row.step}»: сверка правила выбора с журналом — ${dc.why}`);
      const curMode = st.dispatch?.mode ?? 'any';
      // ревью U3-П13 (M5): сверяются только any и idle — правило иного вида (веса, приоритет…) auto не затирает
      if (opts.dispatch === 'auto' && curMode !== 'any' && curMode !== 'idle') warnings.push(`шаг «${row.step}»: правило выбора «${curMode}» не тронуто — сверка сравнивает только any и idle (--performers-dispatch auto меняет лишь их)`);
      else if (opts.dispatch === 'auto' && dc.verdict === 'fits' && dc.best !== undefined && curMode !== dc.best) {
        st.dispatch = { mode: dc.best };
        warnings.push(`шаг «${row.step}»: правило выбора поставлено «${dc.best}» (--performers-dispatch auto) — по долям журнала`);
        assumptions.push({ id: `apply-fit-dispatch-${row.step}`, text: `правило выбора свободного на «${row.step}» — «${dc.best}» по сверке долей журнала (${opts.file}): ${dc.why}`, paths: [`${row.step}.dispatch`] });
      }
    }
    rows.push({ step: row.step, status: 'applied', why: `${pf.why}${mixWord}; ${words}`, set, ...(dc !== undefined ? { dispatch: dc } : {}) });
    assumptions.push({
      id: `apply-fit-performers-${row.step}`,
      text: `скорость людей на «${row.step}» — по журналу (${opts.file}, n = ${pf.base?.n ?? '—'}, бутстрэп ${pf.boot ?? '—'} повторов, 95% ДИ): ${words}; ${pf.why}${mixWord}. `
        + (adj !== undefined ? 'Скорость — с поправкой на тип заявки (модель «тяжесть типа × медленность человека»); прочий состав заявок не учтён (не рейтинг людей)' : 'Скорость смешана с составом заявок, доставшихся каждому (не рейтинг людей)'),
      paths: set.map((x) => `person.${x.id}.skill.${row.step}`),
    });
  }
  return { net, rows, warnings, assumptions };
}
