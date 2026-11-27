/**
 * U2-П7 (Б-821, GAPS производства № 2): validate ⊇ отказы run. Движок проверяет часть сочетаний только на старте
 * прогона (`simulate`: вытеснение + совместные ресурсы, «доработать очередь» у пула, вытеснение у пула, ресурс без
 * `needs` …) — `validateSandbox` и линтер о них не знали, и `ops validate` говорил ok там, где `ops run` отказывал.
 *
 * Механизм один — не копия правил: та же сеть движка (`toNetworkCfg`), та же телеметрия, что у кнопки ▶ / `ops run`
 * (`sandbox-store.ts` run: причины ожидания, время по классам, разрезы по плану), и сам `simulate` на коротком окне.
 * Проверки движка «громкие и на старте», поэтому окно в одну единицу времени их проходит целиком; что движок отклонит,
 * то и вернётся сюда текстом его же исключения. Дешево: события за одну единицу времени. Отказ модели — только на старте (до первого события, от сида не
 * зависит); падение по ходу короткого прогона — предупреждение (на другом сиде может пройти).
 *
 * Не проверяется здесь (зависит от флагов прогона, а не от модели): бюджет событий и окно (`--horizon`, `--R`).
 */
import { simulate, usesPool, ProbeLimitError } from '@ops/core';
import { sandboxTelemetryPlan, toNetworkCfg, type SandboxNet } from './sandbox.js';

/** окно пробы (единицы модельного времени): старт — до первого события; короткий прогон — по ходу */
export const PROBE_START = 1e-6;
export const PROBE_HORIZON = 1;
/**
 * Предел пробы. `maxEvents` — детерминированный (одно и то же на любой машине); `maxMs` — только аварийный, на случай
 * зависания внутри обработчика события (Б-868 ветки d2-money-compare). Упёрлась — `{ limit }`, честное «проба не завершилась», не отказ.
 */
export const PROBE_LIMIT = { maxEvents: 200_000, maxMs: 30_000 };

export type EngineProbe = { error: string } | { late: string } | { limit: string } | null;

/**
 * Проба движка: `{ error }` — движок отклоняет сеть НА СТАРТЕ (проверки до первого события; от сида не зависит) —
 * отказ модели; `{ late }` — движок упал по ходу короткого прогона [0, 1] на сиде 1 (зависит от сида — не отказ, а
 * предупреждение); `{ limit }` — проба не уложилась в предел; null — движок сеть принимает.
 */
export function engineProbe(net: SandboxNet, limit: { maxEvents: number; maxMs: number } = PROBE_LIMIT): EngineProbe {
  let cfg: ReturnType<typeof toNetworkCfg>;
  let telemetry: { bucket: number; waitCause: true; leadByClass: true; byClass?: true; byResource?: true };
  try {
    cfg = toNetworkCfg(net);
    // те же разрезы ряда, что просит прогон (`sandbox-store.ts` run): лишний флаг движок отвергает — проба тоже
    const plan = sandboxTelemetryPlan(net);
    if ('error' in plan) return { error: plan.error };
    const cutByClass = plan.byClass && ((cfg.nodes.find((n) => n.kind === 'source') as { classes?: unknown[] } | undefined)?.classes?.length ?? 0) > 0;
    const cutByResource = plan.byResource && usesPool(cfg);
    telemetry = { bucket: 1, waitCause: true, leadByClass: true, ...(cutByClass ? { byClass: true as const } : {}), ...(cutByResource ? { byResource: true as const } : {}) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  const go = (h: number): void => {
    simulate(cfg, { seed: 1, replication: 0, warmup: 0, horizon: h, probeLimit: limit, telemetry: { ...telemetry, bucket: h } });
  };
  try { go(PROBE_START); } catch (e) {
    if (e instanceof ProbeLimitError) return { limit: e.message };
    return { error: e instanceof Error ? e.message : String(e) };
  }
  try { go(PROBE_HORIZON); } catch (e) {
    if (e instanceof ProbeLimitError) return { limit: e.message };
    return { late: e instanceof Error ? e.message : String(e) };
  }
  return null;
}

/** Только отказ модели на старте (текст движка); иначе null. */
export function engineStartProblem(net: SandboxNet): string | null {
  const p = engineProbe(net);
  return p !== null && 'error' in p ? p.error : null;
}
