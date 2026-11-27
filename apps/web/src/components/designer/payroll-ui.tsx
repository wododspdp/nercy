/**
 * Payroll in the summary — a row for each step with its own people and for each pool person: how much is paid
 * on average by shifts, the rate (a field), the sum. The total is per week if the time unit is set, otherwise per 100
 * time units (no invented hours). Rate not set — the row is marked and computed at the training server price.
 */
import { useSandboxStore } from '../../sandbox-store.js';
import { payroll, type Payroll } from '../../logic/payroll.js';
import { timeUnit } from '../../logic/system-headline.js';
import { money } from '../../logic/economics.js';

const num = (x: number): string => String(Number(x.toPrecision(4)));

/** Display window: a week if the unit is set; otherwise 100 time units. */
export function payrollWindow(unitsPerWeek: number | undefined): { len: number; word: string } {
  const u = timeUnit(unitsPerWeek);
  return u.known && unitsPerWeek !== undefined ? { len: unitsPerWeek, word: 'за неделю' } : { len: 100, word: 'за 100 ед. времени (единица не задана)' };
}

export function PayrollView({ pay, unit, window, onRate, currency }: {
  /** payroll over the display window */
  pay: Payroll;
  /** time unit label (hours or generic time units) */
  unit: string;
  window: { len: number; word: string };
  onRate: (kind: 'station' | 'person', id: string, rate: number | undefined) => string | null;
  /** model currency (`costs.currency`) — the payroll label; none — "$", the numbers are the same */
  currency?: string;
}): JSX.Element | null {
  if (pay.lines.length === 0) return null;
  return (
    <details className="panel dsec" data-sec="payroll">
      <summary><b>ФОТ</b> <span className="muted">{money(pay.total, currency)} {window.word}{pay.unknownRates > 0 ? ` · ставка не задана у ${pay.unknownRates}` : ''}</span></summary>
      <table className="payroll">
        <thead><tr><th>кто</th><th>в смене, в среднем</th><th>ставка за {unit}</th><th>{window.word.split(' (')[0]}</th></tr></thead>
        <tbody>
          {pay.lines.map((l) => (
            <tr key={`${l.kind}:${l.id}`} data-payroll={l.id} {...(l.rateKnown ? {} : { 'data-rate': 'training' })}>
              <td>{l.kind === 'person' ? `👤 ${l.label}` : l.label}</td>
              <td>{num(l.paid / window.len)} {l.kind === 'person' ? 'доли времени' : 'чел.'}</td>
              <td>
                <input aria-label={`ставка: ${l.label}`} inputMode="decimal" placeholder={`учебная ${num(l.rate)}`}
                  defaultValue={l.rateKnown ? String(l.rate) : ''} key={`${l.id}:${l.rateKnown ? l.rate : 'x'}`}
                  onBlur={(e) => {
                    const t = e.target.value.trim().replace(',', '.');
                    const v = t === '' ? undefined : Number(t);
                    if (v === (l.rateKnown ? l.rate : undefined)) return;
                    // on refusal (not a number, < 0) restore the earlier value and highlight, rather than leave garbage looking "accepted"
                    const why = onRate(l.kind, l.id, v);
                    e.target.title = why ?? '';
                    e.target.setAttribute('aria-invalid', why !== null ? 'true' : 'false');
                    if (why !== null) e.target.value = l.rateKnown ? String(l.rate) : '';
                  }} />
              </td>
              <td>{money(l.cost, currency)}{l.rateKnown ? '' : ' ⚑'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="note muted hint">
        ⚑ — ставка не задана: по учебной цене прибора. Время — по сменам шага или человека × вероятность выйти; дежурство «по звонку» не оплачивается.
        {pay.onCallUnpaid && <b> У части людей есть дежурства «по звонку» — если их оплачивают, ФОТ занижен.</b>}
      </div>
    </details>
  );
}

export function PayrollPanel(): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  const fallback = useSandboxStore((s) => s.economics.costPerServer);
  const setRate = useSandboxStore((s) => s.setRate);
  const w = payrollWindow(net.costs?.unitsPerWeek);
  return <PayrollView pay={payroll(net, w.len, fallback)} unit={timeUnit(net.costs?.unitsPerWeek).short} window={w} onRate={setRate}
    {...(net.costs?.currency !== undefined ? { currency: net.costs.currency } : {})} />;
}
