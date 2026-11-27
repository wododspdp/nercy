/**
 * SYNTHETIC LOG WITH KNOWN PARAMETERS (the judge of the import and a format sample for the user):
 *  - arrivals: weekdays 9–18 — 6/h, the rest — 1/h; classes P 60% / R 40%;
 *  - route: GATE → ACT (P 90%, R 40%; 0.7 overall) or SKIP;
 *  - the first worker (Anya) handles GATE on weekdays 9–18 and shows up on 80% of days; otherwise the second one (Borya) does.
 * Deterministic (own seed): the same file on every generation.
 */
import { mulberry32 } from '@ops/core';

export const WEEKS = 12;
export const MON = Date.UTC(2026, 0, 5); // Monday 2026-01-05 00:00 UTC
const iso = (h: number) => new Date(MON + h * 3600e3).toISOString();

export function synthLog(weeks = WEEKS): string {
  const rnd = mulberry32(20261106);
  const rows = ['заявка,класс,этап,исполнитель,поступление,взято в работу,завершено'];
  const busyDay = (h: number) => { const d = Math.floor(h / 24) % 7; const hh = h % 24; return d < 5 && hh >= 9 && hh < 18; };
  // Anya shows up on 80% of weekdays — drawn per day
  const annaDay = new Map<number, boolean>();
  const anna = (h: number) => { const day = Math.floor(h / 24); if (!annaDay.has(day)) annaDay.set(day, rnd() < 0.8); return busyDay(h) && annaDay.get(day)!; };
  let t = 0; let id = 0;
  const end = weeks * 168;
  // non-homogeneous Poisson process by thinning (λmax = 6/h)
  for (;;) {
    t += -Math.log(1 - rnd()) / 6;
    if (t >= end - 2) break;
    const rate = busyDay(Math.floor(t)) ? 6 : 1;
    if (rnd() >= rate / 6) continue;
    id++;
    const cls = rnd() < 0.6 ? 'P' : 'R';
    const g1 = t + 0.05; const g2 = g1 + 0.1;
    const who = anna(Math.floor(g1)) ? 'Аня' : 'Боря';
    rows.push(`${id},${cls},GATE,${who},${iso(t)},${iso(g1)},${iso(g2)}`);
    const act = rnd() < (cls === 'P' ? 0.9 : 0.4);
    rows.push(`${id},${cls},${act ? 'ACT' : 'SKIP'},Боря,${iso(g2)},${iso(g2 + 0.05)},${iso(g2 + 0.3)}`);
  }
  // the last record is exactly at the end of the window, so that the log window is a whole number of weeks.
  // It is an ACT step (its exit exists in the scheme): a lone GATE job would be a genuine "GATE → exit" transition, which the scheme does not have
  rows.push(`${id + 1},P,ACT,Боря,${iso(end - 0.01)},${iso(end - 0.01)},${iso(end)}`);
  return rows.join('\n');
}

