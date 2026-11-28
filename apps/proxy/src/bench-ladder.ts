/**
 * Benchmark of the ladder generator: "10 in a row → ≥7 valid" per level.
 * maxAttempts=1 (raw first-try rate). The secret comes from env (config). A pause between calls.
 */
import { generateLadder } from './generate-ladder.js';

const DOMAINS = ['reconciliation', 'ticketing', 'agency', 'classic'];
const N = 10;

async function benchLevel(level: 'M3' | 'M4'): Promise<void> {
  let ok = 0;
  const reasons: Record<string, number> = {};
  console.log(`\n=== ${level} (maxAttempts=1, ${N} raw) ===`);
  for (let i = 0; i < N; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 2500));
    const domain = DOMAINS[i % DOMAINS.length]!;
    const t0 = Date.now();
    let res;
    try {
      res = await generateLadder(level, domain, { maxAttempts: 1 });
    } catch (e) {
      res = { ok: false, rejections: [`сбой — ${e instanceof Error ? e.message : String(e)}`] } as { ok: boolean; rejections: string[] };
    }
    const ms = Date.now() - t0;
    if (res.ok) {
      ok++;
      console.log(`  [${i + 1}/${N}] ${domain} -> OK (${ms}ms)`);
    } else {
      const r = res.rejections[0] ?? '?';
      const cat = r.includes('барьер') ? 'barrier' : r.includes('нестабильн') || r.includes('CT взр') ? 'unstable'
        : r.includes('тривиальн') ? 'trivial' : r.includes('структур') ? 'no-structure'
        : r.includes('сбой') || r.includes('JSON') ? 'llm/parse' : 'other';
      reasons[cat] = (reasons[cat] ?? 0) + 1;
      console.log(`  [${i + 1}/${N}] ${domain} -> FAIL [${cat}] ${r} (${ms}ms)`);
    }
  }
  console.log(`RESULT ${level}: ${ok}/${N} valid (target >=7); reasons ${JSON.stringify(reasons)}`);
  console.log(ok >= 7 ? `VERDICT ${level}: PASS` : `VERDICT ${level}: FAIL (${ok}/10)`);
}

async function main(): Promise<void> {
  await benchLevel('M3');
  await benchLevel('M4');
}

void main();
