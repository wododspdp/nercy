/**
 * Д4: «ФОТ» в сводке — строка на каждый шаг со своими людьми и на каждого человека пула: сколько в среднем
 * оплачивается по сменам, ставка (поле), сумма. Итог — за неделю, если единица времени задана, иначе — за 100 ед.
 * времени (без выдуманных часов). Ставка не задана — строка помечена, считается по учебной цене прибора.
 */
import { useSandboxStore } from '../../sandbox-store.js';
import { payroll, type Payroll } from '../../logic/payroll.js';
import { timeUnit } from '../../logic/system-headline.js';
import { money } from '../../logic/economics.js';

const num = (x: number): string => String(Number(x.toPrecision(4)));

/** Окно для показа: неделя, если единица задана; иначе 100 ед. времени. */
export function payrollWindow(unitsPerWeek: number | undefined): { len: number; word: string } {
  const u = timeUnit(unitsPerWeek);
  return u.known && unitsPerWeek !== undefined ? { len: unitsPerWeek, word: 'за неделю' } : { len: 100, word: 'за 100 ед. времени (единица не задана)' };
}

export function PayrollView({ pay, unit, window, onRate, currency }: {
  /** ФОТ за окно показа */
  pay: Payroll;
  /** подпись единицы времени («ч», «ед. времени») */
  unit: string;
  window: { len: number; word: string };
  onRate: (kind: 'station' | 'person', id: string, rate: number | undefined) => string | null;
  /** Б-379: валюта модели (`costs.currency`) — подпись ФОТ; нет — «$», числа те же */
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
                    // ревью 340b150: отказ (не число, < 0) — вернуть прежнее и подсветить, а не оставлять мусор «принятым»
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
