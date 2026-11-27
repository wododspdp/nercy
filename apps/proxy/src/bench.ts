/**
 * Бенчмарк генератора (открытый хвост Ф5): «10 подряд → >=8 валидных».
 * maxAttempts=1 (сырая доля с первого раза, repair-loop НЕ строим).
 * Считает ok + причины брака по категориям. Секрет — из env (config.loadEnv).
 */
import { generateTask } from './generate.js';

const PRINCIPLES = ['little', 'kingman', 'pooling', 'buffer', 'variability', 'toc', 'cost_frontier'];
const N = 10;

function category(reject: string | undefined): string {
  if (!reject) return 'unknown';
  if (reject.includes('невалидна')) return 'zod/validate';
  if (reject.includes('отбракована')) return 'screen';
  if (reject.includes('hidden-джиттер')) return 'jitter-fidelity';
  if (reject.includes('сбой')) return 'llm/parse-error';
  return 'other';
}

async function main(): Promise<void> {
  let ok = 0;
  const reasons: Record<string, number> = {};
  const rows: string[] = [];

  for (let i = 0; i < N; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 2500)); // пауза — реальный паттерн, не burst
    const principle = PRINCIPLES[i % PRINCIPLES.length]!;
    const t0 = Date.now();
    let res;
    try {
      res = await generateTask({ tier: 1, weakPrinciples: [principle] }, { maxAttempts: 1 });
    } catch (e) {
      res = { ok: false, attempts: 1, rejections: [`#1: сбой — ${e instanceof Error ? e.message : String(e)}`] };
    }
    const ms = Date.now() - t0;
    if (res.ok) {
      ok++;
      rows.push(`  [${i + 1}/${N}] weak=${principle} -> OK  id=${res.task?.id} front=${res.task?.frontier.length} (${ms}ms)`);
    } else {
      const cat = category(res.rejections[0]);
      reasons[cat] = (reasons[cat] ?? 0) + 1;
      rows.push(`  [${i + 1}/${N}] weak=${principle} -> FAIL [${cat}] ${res.rejections[0] ?? '?'} (${ms}ms)`);
    }
  }

  console.log('=== GENERATOR BENCHMARK (maxAttempts=1, 10 raw) ===');
  for (const r of rows) console.log(r);
  console.log(`\nRESULT: ${ok}/${N} valid on first try  (target >=8)`);
  console.log('reject reasons:', JSON.stringify(reasons));
  console.log(ok >= 8 ? 'VERDICT: PASS (>=8/10)' : `VERDICT: FAIL (${ok}/10 < 8)`);
}

void main();
