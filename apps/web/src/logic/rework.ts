/**
 * Loops: a return for rework in one action. It used to be "+ edge", pick a target, enter a share, and
 * reduce the exit share by hand to a sum of 1 (a network with a sum ≠ 1 does not run). Here: the return share p is set, and
 * the step's other exits split 1 − p in the PREVIOUS proportion — the meaning of the route does not change, only a part goes back.
 */
import type { SandboxEdge } from './sandbox.js';

/**
 * Put an edge with share p on a step (return or retry): the existing edge matching `match` gets share p (and the
 * `edge` fields), earlier returns (`keep`) are untouched, the remainder 1 − p − earlier is split by forward exits in the previous proportion.
 * One code path for return and retry — the same refusals (special shares, no forward exit, sum ≥ 100%).
 */
export function placeEdge(
  out: readonly SandboxEdge[], match: (e: SandboxEdge) => boolean, edge: SandboxEdge, keep: ReadonlySet<string>, what: string,
): SandboxEdge[] {
  const p = edge.prob;
  if (!(p > 0 && p < 1)) throw new Error(`доля ${what} — больше 0% и меньше 100%`);
  // renormalizing `prob` does not touch shares by job type / path label or time windows — the network
  // stopped running (per-class sum 1 + p) or the real share for a class was wrong. An honest refusal.
  const special = out.find((e) => e.probByClass !== undefined || e.probByTag !== undefined || e.classes !== undefined || e.when !== undefined);
  if (special !== undefined) throw new Error(`у выходов шага есть доли по типам заявок, метки пути или окна времени — ${what} задайте вручную в «Исходящих рёбрах»`);
  const idx = out.findIndex(match);
  // a retry can also sit on a FORWARD exit (the "retry storm" preset) — it is not an "earlier return"; returns
  // (including a self-loop) come from the loop detector in `keep`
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
 * `keep` — targets of exits whose shares are NOT touched (the step's already existing returns). Seen in the browser: a second return of 0.5%
 * squeezed the first one from 15% to 14.9% — "the remainder is split by forward exits", not by earlier returns.
 */
export function withRework(out: readonly SandboxEdge[], to: string, p: number, keep: ReadonlySet<string> = new Set()): SandboxEdge[] {
  return placeEdge(out, (e) => e.to === to && e.retry === undefined, { to, prob: p }, keep, 'возврата');
}

/**
 * Loops: a retry in words — "failed with p → retry after a pause, up to N times, then
 * lost". This is a self-loop with a retry policy: `maxAttempts` in the core is the number of RETRIES (passes through the loop), N + 1
 * attempts in total; exhaustion goes to the dead-letter queue (sim.ts RetryPolicy).
 */
export function withRetryLoop(
  out: readonly SandboxEdge[], self: string, p: number, repeats: number, pause: number | null, keep: ReadonlySet<string> = new Set(),
): SandboxEdge[] {
  if (!(Number.isInteger(repeats) && repeats >= 1 && repeats <= 20)) throw new Error('число повторов — целое от 1 до 20');
  // pause = null — keep the previous pause as is (growing expo, jitter); "Edit" used to
  // set 0 and silently erase it
  if (pause !== null && !(Number.isFinite(pause) && pause >= 0)) throw new Error('пауза — число 0 или больше');
  const prev = out.find((e) => e.to === self && e.retry !== undefined)?.retry?.backoff;
  const backoff = pause === null ? prev : pause > 0 ? { kind: 'const' as const, delay: pause } : undefined;
  const retry = { maxAttempts: repeats, ...(backoff !== undefined ? { backoff } : {}) };
  // `keep` — only real returns (without retry loops): the caller passes them
  return placeEdge(out, (e) => e.to === self && e.retry !== undefined, { to: self, prob: p, retry }, keep, 'повтора');
}

/** A step's retry edge in words (a self-loop or a retry on a forward exit). */
export function retryText(e: SandboxEdge, self: string, unit: string, name: (id: string) => string): string {
  const r = e.retry;
  if (r === undefined) return '';
  const b = r.backoff;
  const selfLoop = e.to === self;
  // core (sim.ts backoffDelay): the pause before attempt n = base·factor^(n−1); on a FORWARD exit the first delivery has no pause,
  // so retries wait base·factor, base·factor², … (the text used to say "1, 2, …" for the actual 2, 4)
  const f = b?.kind === 'expo' ? b.factor ?? 2 : 1;
  const step = (k: number): number => (b?.kind === 'expo' ? Math.min(b.cap ?? Infinity, b.base * Math.pow(f, k)) : 0);
  const jit = b?.kind === 'expo' && b.jitter === 'full' ? ' (случайно, до)' : '';
  const pause = b === undefined ? 'сразу'
    : b.kind === 'const' ? `через ${fmt(b.delay)} ${unit}`
    : selfLoop ? `через${jit} ${fmt(step(0))}, ${fmt(step(1))}, … ${unit}${b.cap !== undefined ? ` (не дольше ${fmt(b.cap)})` : ''}`
    : `через${jit} ${fmt(step(1))}, ${fmt(step(2))}, … ${unit}${b.cap !== undefined ? ` (не дольше ${fmt(b.cap)})` : ''}`;
  if (selfLoop) return `не получилось ${pctText(e.prob)} → повтор ${pause}, до ${r.maxAttempts} ${timesWord(r.maxAttempts)} (всего ${attemptsText(r.maxAttempts + 1)}), потом — потерян`;
  // core: maxAttempts on a forward exit counts all passes including the first delivery; retries are one fewer
  if (r.maxAttempts <= 1) return `→ ${name(e.to)}: не принят — без повторов, сразу потерян`;
  return `→ ${name(e.to)}: не принят — повтор ${pause}, всего до ${r.maxAttempts} ${r.maxAttempts % 10 === 1 && r.maxAttempts % 100 !== 11 ? 'попытки' : 'попыток'} доставки, потом — потерян`;
}

const fmt = (x: number): string => x.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

/** Russian genitive after «до»: «до 1 раза», «до 3 раз», «до 5 раз», «до 21 раза». */
export function timesWord(n: number): string {
  return n % 10 === 1 && n % 100 !== 11 ? 'раза' : 'раз';
}

/** Russian plural of "attempt": «1 попытка / 2 попытки / 5 попыток». */
export function attemptsText(n: number): string {
  const m10 = n % 10; const m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? 'попытка' : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 'попытки' : 'попыток';
  return `${n} ${w}`;
}

/**
 * A share from a string. The "%" sign used to be stripped BEFORE deciding "percent or share" — "0.5%" read as 50%,
 * and "1" / "1%" were rejected with the text "from 1%". Now: with "%" — percent; without the sign a number ≥ 1 — percent ("20",
 * "1"), below 1 — a share ("0.2").
 */
export function parseShare(raw: string): number {
  const hasPct = raw.includes('%');
  const t = raw.trim().replace('%', '').replace(',', '.').trim();
  const v = Number(t);
  if (t === '' || !Number.isFinite(v)) throw new Error(`доля «${raw}» — нужно число, например 20%`);
  return hasPct || v >= 1 ? v / 100 : v;
}

/** "20%", "0.5%" — a share in words for messages (no false "100%" at 99.5%). */
export function pctText(p: number): string {
  const v = p * 100;
  // near the edges (below 1% and above 99%) — two decimals: "0.05%", "99.95%", not "0.1%" / "100%"
  const edge = v < 1 || v > 99;
  return `${v.toLocaleString('ru-RU', { maximumFractionDigits: Number.isInteger(v) ? 0 : edge ? 2 : 1 })}%`;
}

/**
 * Fields of the "🔁 Retry" form → values for the store. In growing-pause mode the pause must go out as
 * null ("keep the previous one"), otherwise "Edit" again silently erases expo; an empty pause is an error.
 */
export function readRetryForm(f: { share: string; repeats: string; pause: string; grow: boolean }): { p: number; repeats: number; pause: number | null } {
  const p = parseShare(f.share);
  const repeats = Number(f.repeats.trim());
  if (!f.grow && f.pause.trim() === '') throw new Error('пауза — число (0 — повтор сразу)');
  const pause = f.grow ? null : Number(f.pause.trim().replace(',', '.'));
  return { p, repeats, pause };
}
