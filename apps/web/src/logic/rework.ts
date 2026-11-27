/**
 * Циклы, шаг 2 (07.11): возврат на доработку одним действием. Раньше — «+ ребро», выбрать цель, вписать долю, а
 * долю выхода уменьшить руками до суммы 1 (сеть с суммой ≠ 1 не запускается). Здесь: доля возврата p ставится, а
 * остальные выходы шага делят 1 − p в ПРЕЖНЕЙ пропорции — смысл маршрута не меняется, только часть уходит назад.
 */
import type { SandboxEdge } from './sandbox.js';

/**
 * Поставить на шаг ребро с долей p (возврат или повтор): существующее ребро по `match` получает долю p (и поля
 * `edge`), прежние возвраты (`keep`) не трогаются, остаток 1 − p − прежние делят выходы вперёд в прежней пропорции.
 * Один код для возврата и для повтора — одни и те же отказы (особые доли, нет выхода вперёд, сумма ≥ 100%).
 */
export function placeEdge(
  out: readonly SandboxEdge[], match: (e: SandboxEdge) => boolean, edge: SandboxEdge, keep: ReadonlySet<string>, what: string,
): SandboxEdge[] {
  const p = edge.prob;
  if (!(p > 0 && p < 1)) throw new Error(`доля ${what} — больше 0% и меньше 100%`);
  // ревью шага 2: доли по типам заявок / меткам пути и окна времени перенормировка `prob` не трогает — сеть
  // переставала запускаться (сумма по классу 1 + p) или реальная доля для класса была не та. Честный отказ.
  const special = out.find((e) => e.probByClass !== undefined || e.probByTag !== undefined || e.classes !== undefined || e.when !== undefined);
  if (special !== undefined) throw new Error(`у выходов шага есть доли по типам заявок, метки пути или окна времени — ${what} задайте вручную в «Исходящих рёбрах»`);
  const idx = out.findIndex(match);
  // ревью: повтор попытки бывает и на выходе ВПЕРЁД (пресет «шторм повторов») — он не «прежний возврат»; возвраты
  // (включая самопетлю) приходят из детектора петель в `keep`
  const fixed = (e: SandboxEdge, i: number) => i !== idx && keep.has(e.to);
  const kept = out.reduce((a, e, i) => a + (fixed(e, i) ? e.prob : 0), 0);
  const rest = out.reduce((a, e, i) => a + (i !== idx && !fixed(e, i) ? e.prob : 0), 0);
  if (!(rest > 0)) throw new Error(`у шага нет выхода вперёд — ${what} стал бы вечной петлёй`);
  if (!(1 - p - kept > 0)) throw new Error(`вместе с прежними возвратами (${pctText(kept)}) доля стала бы 100% и больше — уменьшите долю`);
  const k = (1 - p - kept) / rest;
  const scaled = out.map((e, i) => (i === idx ? { ...e, ...edge } : fixed(e, i) ? e : { ...e, prob: e.prob * k }));
  return idx >= 0 ? scaled : [...scaled, edge];
}

/**
 * `keep` — цели выходов, чьи доли НЕ трогаются (уже существующие возвраты шага). CDP 07.11: второй возврат 0,5%
 * ужимал первый 15% до 14,9% — «остаток делят выходы вперёд», а не прежние возвраты.
 */
export function withRework(out: readonly SandboxEdge[], to: string, p: number, keep: ReadonlySet<string> = new Set()): SandboxEdge[] {
  return placeEdge(out, (e) => e.to === to && e.retry === undefined, { to, prob: p }, keep, 'возврата');
}

/**
 * Циклы, шаг 3 (07.11): повтор попытки словами — «не получилось p → повторить через паузу, до N раз, потом —
 * потерян». Это самопетля с политикой повторов: `maxAttempts` в ядре — число ПОВТОРОВ (проходов по петле), всего
 * попыток N + 1; исчерпание — мёртвая очередь (sim.ts RetryPolicy).
 */
export function withRetryLoop(
  out: readonly SandboxEdge[], self: string, p: number, repeats: number, pause: number | null, keep: ReadonlySet<string> = new Set(),
): SandboxEdge[] {
  if (!(Number.isInteger(repeats) && repeats >= 1 && repeats <= 20)) throw new Error('число повторов — целое от 1 до 20');
  // ревью шага 3 (Д1): pause = null — сохранить прежнюю паузу как есть (растущая expo, jitter); раньше «Изменить»
  // ставило 0 и молча стирало её
  if (pause !== null && !(Number.isFinite(pause) && pause >= 0)) throw new Error('пауза — число 0 или больше');
  const prev = out.find((e) => e.to === self && e.retry !== undefined)?.retry?.backoff;
  const backoff = pause === null ? prev : pause > 0 ? { kind: 'const' as const, delay: pause } : undefined;
  const retry = { maxAttempts: repeats, ...(backoff !== undefined ? { backoff } : {}) };
  // `keep` — только настоящие возвраты (без петель-повторов): их передаёт вызывающий
  return placeEdge(out, (e) => e.to === self && e.retry !== undefined, { to: self, prob: p, retry }, keep, 'повтора');
}

/** Ребро-повтор шага словами (самопетля или повтор на выходе вперёд). */
export function retryText(e: SandboxEdge, self: string, unit: string, name: (id: string) => string): string {
  const r = e.retry;
  if (r === undefined) return '';
  const b = r.backoff;
  const selfLoop = e.to === self;
  // ядро (sim.ts backoffDelay): пауза перед попыткой n = base·factor^(n−1); у выхода ВПЕРЁД первая доставка без паузы,
  // поэтому повторы ждут base·factor, base·factor², … (ревью шага 3, Д2: писалось «1, 2, …» при реальных 2, 4)
  const f = b?.kind === 'expo' ? b.factor ?? 2 : 1;
  const step = (k: number): number => (b?.kind === 'expo' ? Math.min(b.cap ?? Infinity, b.base * Math.pow(f, k)) : 0);
  const jit = b?.kind === 'expo' && b.jitter === 'full' ? ' (случайно, до)' : '';
  const pause = b === undefined ? 'сразу'
    : b.kind === 'const' ? `через ${fmt(b.delay)} ${unit}`
    : selfLoop ? `через${jit} ${fmt(step(0))}, ${fmt(step(1))}, … ${unit}${b.cap !== undefined ? ` (не дольше ${fmt(b.cap)})` : ''}`
    : `через${jit} ${fmt(step(1))}, ${fmt(step(2))}, … ${unit}${b.cap !== undefined ? ` (не дольше ${fmt(b.cap)})` : ''}`;
  if (selfLoop) return `не получилось ${pctText(e.prob)} → повтор ${pause}, до ${r.maxAttempts} ${timesWord(r.maxAttempts)} (всего ${attemptsText(r.maxAttempts + 1)}), потом — потерян`;
  // ядро: maxAttempts у выхода вперёд — все проходы, включая первую доставку; повторов на один меньше
  if (r.maxAttempts <= 1) return `→ ${name(e.to)}: не принят — без повторов, сразу потерян`;
  return `→ ${name(e.to)}: не принят — повтор ${pause}, всего до ${r.maxAttempts} ${r.maxAttempts % 10 === 1 && r.maxAttempts % 100 !== 11 ? 'попытки' : 'попыток'} доставки, потом — потерян`;
}

const fmt = (x: number): string => x.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

/** После «до» — родительный: «до 1 раза», «до 3 раз», «до 5 раз», «до 21 раза». */
export function timesWord(n: number): string {
  return n % 10 === 1 && n % 100 !== 11 ? 'раза' : 'раз';
}

/** «1 попытка / 2 попытки / 5 попыток». */
export function attemptsText(n: number): string {
  const m10 = n % 10; const m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? 'попытка' : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 'попытки' : 'попыток';
  return `${n} ${w}`;
}

/**
 * Доля из строки. Ревью шага 2: знак «%» стирался ДО решения «проценты или доля» — «0,5%» читалось как 50%,
 * а «1» / «1%» отвергались текстом «от 1%». Теперь: есть «%» — проценты; без знака число ≥ 1 — проценты («20»,
 * «1»), меньше 1 — доля («0,2»).
 */
export function parseShare(raw: string): number {
  const hasPct = raw.includes('%');
  const t = raw.trim().replace('%', '').replace(',', '.').trim();
  const v = Number(t);
  if (t === '' || !Number.isFinite(v)) throw new Error(`доля «${raw}» — нужно число, например 20%`);
  return hasPct || v >= 1 ? v / 100 : v;
}

/** «20%», «0,5%» — доля словами для сообщений (без ложного «100%» при 99,5%). */
export function pctText(p: number): string {
  const v = p * 100;
  // у краёв (меньше 1% и больше 99%) — два знака: «0,05%», «99,95%», а не «0,1%» / «100%» (повторное ревью)
  const edge = v < 1 || v > 99;
  return `${v.toLocaleString('ru-RU', { maximumFractionDigits: Number.isInteger(v) ? 0 : edge ? 2 : 1 })}%`;
}

/**
 * Поля формы «🔁 Повтор попытки» → значения для стора. Повторное ревью шага 3: в режиме растущей паузы обязана уйти
 * пауза null («сохранить прежнюю»), иначе «Изменить» снова молча стирает expo; пустая пауза — ошибка.
 */
export function readRetryForm(f: { share: string; repeats: string; pause: string; grow: boolean }): { p: number; repeats: number; pause: number | null } {
  const p = parseShare(f.share);
  const repeats = Number(f.repeats.trim());
  if (!f.grow && f.pause.trim() === '') throw new Error('пауза — число (0 — повтор сразу)');
  const pause = f.grow ? null : Number(f.pause.trim().replace(',', '.'));
  return { p, repeats, pause };
}
