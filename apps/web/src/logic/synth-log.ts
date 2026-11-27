/**
 * У10 — СИНТЕТИЧЕСКИЙ ЖУРНАЛ С ИЗВЕСТНЫМИ ПАРАМЕТРАМИ (судья импорта и образец формата для владельца):
 *  - приход: будни 9–18 — 6/ч, остальное — 1/ч; классы P 60% / R 40%;
 *  - маршрут: GATE → ACT (P 90%, R 40%; в целом 0.7) или SKIP;
 *  - «Аня» ведёт GATE в будни 9–18 и выходит в 80% дней; иначе — «Боря».
 * Детерминирован (свой сид): тот же файл при каждой генерации.
 */
import { mulberry32 } from '@ops/core';

export const WEEKS = 12;
export const MON = Date.UTC(2026, 0, 5); // понедельник 05.01.2026 00:00 UTC
const iso = (h: number) => new Date(MON + h * 3600e3).toISOString();

export function synthLog(weeks = WEEKS): string {
  const rnd = mulberry32(20261106);
  const rows = ['заявка,класс,этап,исполнитель,поступление,взято в работу,завершено'];
  const busyDay = (h: number) => { const d = Math.floor(h / 24) % 7; const hh = h % 24; return d < 5 && hh >= 9 && hh < 18; };
  // Аня выходит в 80% будних дней — разыгрываем по дню
  const annaDay = new Map<number, boolean>();
  const anna = (h: number) => { const day = Math.floor(h / 24); if (!annaDay.has(day)) annaDay.set(day, rnd() < 0.8); return busyDay(h) && annaDay.get(day)!; };
  let t = 0; let id = 0;
  const end = weeks * 168;
  // неоднородный пуассоновский поток прореживанием (λmax = 6/ч)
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
  // последняя запись — ровно в конце окна, чтобы окно журнала было целым числом недель
  // шаг ACT (его выход на схеме есть): одиночная GATE-заявка была бы честным переходом «GATE → выход», которого на схеме нет
  rows.push(`${id + 1},P,ACT,Боря,${iso(end - 0.01)},${iso(end - 0.01)},${iso(end)}`);
  return rows.join('\n');
}

