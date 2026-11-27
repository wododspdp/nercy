/**
 * Д3 — «Внедрение»: статьи цены перехода к каждому варианту (название · от · до), сумма вилкой. У «Как есть» статей
 * нет — это база. Окупаемость считается в сравнении (колонка «окупаемость»), здесь — только цена.
 */
import { useState } from 'react';
import { useVariantsStore, type Variant } from '../../variants-store.js';
import { parseRolloutLine, rolloutTotal, type RolloutLine } from '../../logic/rollout.js';
import { money } from '../../logic/economics.js';
import { ScenarioCompare } from '../ScenarioCompare.js';
import { useSandboxStore } from '../../sandbox-store.js';
import { trainingPricesNote, type EconomicsSpec } from '../../logic/economics.js';
import type { CompareMetricId } from '../../logic/scenarios.js';

const rangeText = (r: { lo: number; hi: number }, cur?: string): string => (r.lo === r.hi ? money(r.lo, cur) : `${money(r.lo, cur)} … ${money(r.hi, cur)}`);

export function RolloutView({ variants, errors, onAdd, onRemove, currency }: {
  variants: ReadonlyArray<Pick<Variant, 'id' | 'name' | 'rollout'>>;
  /** последний отказ ввода по варианту — причина словами */
  errors: Readonly<Record<string, string>>;
  /** true — статья принята (поля очищаются), false — отказ (поля остаются для правки) */
  onAdd: (id: string, label: string, lo: string, hi: string) => boolean;
  onRemove: (id: string, index: number) => void;
  /** Б-379: валюта модели (`costs.currency`) — подпись цен внедрения; нет — «$», числа те же */
  currency?: string;
}): JSX.Element {
  const curSign = currency !== undefined && currency.trim() !== '' ? currency : '$';
  const others = variants.filter((v) => v.id !== 'v0');
  return (
    <div className="rollout" data-testid="rollout">
      <div className="note muted">💼 Внедрение — сколько стоит перейти от «Как есть» к варианту (разово). Каждая статья — «от … до».</div>
      {others.length === 0 && <div className="note muted">Вариантов пока нет — добавь «＋ вариант».</div>}
      {others.map((v) => {
        const total = rolloutTotal(v.rollout);
        return (
          <div key={v.id} className="rollout__variant" data-rollout={v.id}>
            <b>{v.name}</b>{' — '}
            <span data-testid="rollout-total">{total === null ? 'цена внедрения не задана' : `итого ${rangeText(total, currency)}`}</span>
            {(v.rollout ?? []).map((l: RolloutLine, i: number) => (
              <div key={`${l.label}-${i}`} className="rollout__line">
                {l.label}: {rangeText(l, currency)}
                <button className="rollout__x" aria-label={`убрать «${l.label}»`} onClick={() => onRemove(v.id, i)}>×</button>
              </div>
            ))}
            <form className="rollout__add" onSubmit={(e) => {
              e.preventDefault();
              const f = e.currentTarget;
              const val = (name: string): string => (f.elements.namedItem(name) as HTMLInputElement | null)?.value ?? '';
              if (onAdd(v.id, val('label'), val('lo'), val('hi'))) f.reset();
            }}>
              <input name="label" placeholder="статья" aria-label="статья" />
              <input name="lo" placeholder={`от, ${curSign}`} aria-label="от" inputMode="decimal" />
              <input name="hi" placeholder={`до, ${curSign}`} aria-label="до" inputMode="decimal" />
              <button type="submit">＋ статья</button>
            </form>
            {errors[v.id] !== undefined && <div className="note t-warn" data-testid="rollout-error">⛔ {errors[v.id]}</div>}
          </div>
        );
      })}
    </div>
  );
}

export function RolloutPanel(): JSX.Element {
  const variants = useVariantsStore((s) => s.variants);
  const setRollout = useVariantsStore((s) => s.setRollout);
  // Б-379: цены внедрения — в валюте модели (та же таблица цен, что у прибыли в сравнении)
  const currency = useSandboxStore((s) => s.net.costs?.currency);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const fail = (id: string, why: string | null): void => setErrors((e) => {
    const { [id]: _x, ...rest } = e;
    return why === null ? rest : { ...rest, [id]: why };
  });
  return (
    <RolloutView
      variants={variants}
      errors={errors}
      {...(currency !== undefined ? { currency } : {})}
      onAdd={(id, label, lo, hi) => {
        const r = parseRolloutLine(label, lo, hi);
        if ('error' in r) { fail(id, r.error); return false; }
        // ревью Д3 (L5): свежее состояние, не замыкание рендера — два сабмита подряд не затирают статью
        const cur = useVariantsStore.getState().variants.find((v) => v.id === id)?.rollout ?? [];
        const why = setRollout(id, [...cur, r.line]);
        fail(id, why);
        return why === null;
      }}
      onRemove={(id, index) => {
        const cur = useVariantsStore.getState().variants.find((v) => v.id === id)?.rollout ?? [];
        fail(id, setRollout(id, cur.filter((_, i) => i !== index)));
      }}
    />
  );
}

/**
 * Д3: нижняя панель «Сравнение вариантов» — цены внедрения сверху, сравнение деньгами с колонкой окупаемости.
 * Сети вариантов — снимок при открытии (как в И7); цены внедрения — живые: окупаемость пересчитывается без прогона.
 */
export function VariantsCompare(): JSX.Element {
  const variants = useVariantsStore((s) => s.variants);
  const epoch = useVariantsStore((s) => s.epoch);
  const rollout = Object.fromEntries(variants.map((v) => [v.id, rolloutTotal(v.rollout)]));
  const unitsPerWeek = variants[0]?.net.costs?.unitsPerWeek;
  // сквозной прогон private reference case (11.11): без своих цен первое, что видел фаундер, — «прибыль −$118 962 → −$111 758» по
  // учебным ценам. Без цен сравнение открывается на p95 времени прохода; прибыль — по выбору (с пометкой цен)
  const economics = useSandboxStore((s) => s.economics);
  const defaultMetric = compareDefaultMetric(economics);
  return (
    <>
      {/* ревью Д3 (H2): новый набор вариантов — новая панель (снимок сетей и цены — одного набора) */}
      <RolloutPanel key={`r${epoch}`} />
      <ScenarioCompare key={`c${epoch}`} autoRun compactIntro defaultMetric={defaultMetric} rollout={rollout}
        {...(unitsPerWeek !== undefined ? { unitsPerWeek } : {})}
        preset={useVariantsStore.getState().variants.map((v) => ({ id: v.id, label: v.name, net: v.net }))} />
    </>
  );
}

/** Без своих цен — p95 времени прохода; со своими — прибыль (Д2). */
export function compareDefaultMetric(economics: EconomicsSpec): CompareMetricId {
  return trainingPricesNote(economics)?.startsWith('Цены не заданы') === true ? 'leadP95' : 'profit';
}
