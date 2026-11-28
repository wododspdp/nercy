/**
 * Rollout: the cost items of moving to each variant (name · from · to), the sum as a range. "As is" has no items —
 * it is the base. Payback is computed in the comparison (the payback column), here — only the price.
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
  /** the last input refusal per variant — the reason in words */
  errors: Readonly<Record<string, string>>;
  /** true — the item is accepted (fields are cleared), false — refusal (fields stay for editing) */
  onAdd: (id: string, label: string, lo: string, hi: string) => boolean;
  onRemove: (id: string, index: number) => void;
  /** model currency (`costs.currency`) — the label of rollout prices; none — "$", the numbers are the same */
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
  // rollout prices are in the model currency (the same price table as profit in the comparison)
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
        // fresh state, not the render closure — two submits in a row do not overwrite an item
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
 * The variant comparison bottom panel — rollout prices on top, comparison in money with a payback column.
 * Variant networks are a snapshot at opening; rollout prices are live: payback is recomputed without a run.
 */
export function VariantsCompare(): JSX.Element {
  const variants = useVariantsStore((s) => s.variants);
  const epoch = useVariantsStore((s) => s.epoch);
  const rollout = Object.fromEntries(variants.map((v) => [v.id, rolloutTotal(v.rollout)]));
  const unitsPerWeek = variants[0]?.net.costs?.unitsPerWeek;
  // without own prices the first thing a founder saw was a profit of about −$119k → −$112k at
  // training prices. Without prices the comparison opens on p95 of the pass time; profit — by choice (with a prices mark)
  const economics = useSandboxStore((s) => s.economics);
  const defaultMetric = compareDefaultMetric(economics);
  return (
    <>
      {/* a new set of variants — a new panel (the network snapshot and the prices belong to one set) */}
      <RolloutPanel key={`r${epoch}`} />
      <ScenarioCompare key={`c${epoch}`} autoRun compactIntro defaultMetric={defaultMetric} rollout={rollout}
        {...(unitsPerWeek !== undefined ? { unitsPerWeek } : {})}
        preset={useVariantsStore.getState().variants.map((v) => ({ id: v.id, label: v.name, net: v.net }))} />
    </>
  );
}

/** Without own prices — p95 of the pass time; with them — profit. */
export function compareDefaultMetric(economics: EconomicsSpec): CompareMetricId {
  return trainingPricesNote(economics)?.startsWith('Цены не заданы') === true ? 'leadP95' : 'profit';
}
