/**
 * Mutation harness for the "Inventory" and "Projects" modules: one mutation per condition, on a green baseline.
 *
 *   node tools/mutate-p7.mjs        # all
 *   node tools/mutate-p7.mjs I7     # one (by id prefix)
 *
 * Rules (same as in tools/mutate-runlength.mjs): the baseline runs with the same launcher inside the loop; the
 * fragment occurs in the file EXACTLY once; the file is restored from memory, not via git checkout.
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const ROOT = process.cwd();
const INV = `${ROOT}/apps/web/src/logic/inventory-sim.ts`;
const EX = `${ROOT}/packages/analytic/src/inventory-exact.ts`;
const PRJ = `${ROOT}/apps/web/src/logic/project-sim.ts`;
const CLI = `${ROOT}/apps/web/src/cli/ops-modules.ts`;
const T_INV = 'apps/web/src/logic/inventory-sim.test.ts';
const T_PRJ = 'apps/web/src/logic/project-sim.test.ts';
const T_CLI = 'apps/web/src/cli/ops-modules.test.ts';

const MUTS = [
  // ── inventory: simulator ──
  { id: 'I1 равномерный без +1', f: INV, t: T_INV, from: 'd.min + Math.floor(rng() * (d.max - d.min + 1))', to: 'd.min + Math.floor(rng() * (d.max - d.min))' },
  { id: 'I2 дискретное: сравнение наоборот', f: INV, t: T_INV, from: 'if (u < acc) return d.values[i]!;', to: 'if (u > acc) return d.values[i]!;' },
  { id: 'I3 Пуассон: рекуррентность k+1', f: INV, t: T_INV, from: 'k++; p *= d.mean / k; F += p;', to: 'k++; p *= d.mean / (k + 1); F += p;' },
  { id: 'I4 приход не уменьшает «в пути»', f: INV, t: T_INV, from: '      pipeQty -= o.qty;\n', to: '\n' },
  { id: 'I5 приход не гасит отложенное', f: INV, t: T_INV, from: 'if (backlog > 0) { const use', to: 'if (false) { const use' },
  { id: 'I6 срок годности: > вместо ≥', f: INV, t: T_INV, from: 't - lots[0]!.at >= inp.shelfLife', to: 't - lots[0]!.at > inp.shelfLife' },
  { id: 'I7 LIFO вместо FIFO', f: INV, t: T_INV, from: '      const l = lots[0]!;\n      const take = Math.min(need, l.qty);\n      l.qty -= take; need -= take;\n      if (l.qty === 0) lots.shift();', to: '      const l = lots[lots.length - 1]!;\n      const take = Math.min(need, l.qty);\n      l.qty -= take; need -= take;\n      if (l.qty === 0) lots.pop();' },
  { id: 'I8 потери считаются и в разгоне', f: INV, t: T_INV, from: 'else if (t >= inp.warmup) lost += need;', to: 'else lost += need;' },
  { id: 'I9 пересмотр каждый период всегда', f: INV, t: T_INV, from: 'if (t % inp.reviewEvery === 0) {', to: 'if (true) {' },
  { id: 'I10 позиция без отложенного', f: INV, t: T_INV, from: 'orderQty(inp.policy, end + pipeQty - backlog)', to: 'orderQty(inp.policy, end + pipeQty)' },
  { id: 'I11 приход в t+L (а не t+1+L)', f: INV, t: T_INV, from: 'at: t + 1 + L', to: 'at: t + L' },
  { id: 'I12 «без нехватки» с допуском 1', f: INV, t: T_INV, from: 'if (need === 0) ready++;', to: 'if (need <= 1) ready++;' },
  { id: 'I13 «без отложенных» = «без нехватки»', f: INV, t: T_INV, from: 'if (backlog === 0) noBack++;', to: 'if (need === 0) noBack++;' },
  { id: 'I14 середина = конец', f: INV, t: T_INV, from: 'sMid += (start + end) / 2;', to: 'sMid += end;' },
  { id: 'I15 штраф без потерь', f: INV, t: T_INV, from: 'm.lostPenalty * lost / n + ', to: '' },
  { id: 'I16 (s,S): < вместо ≤', f: INV, t: T_INV, from: 'ip <= policy.s ? policy.S - ip : 0', to: 'ip < policy.s ? policy.S - ip : 0' },
  { id: 'I17 (R,Q): ≥ вместо >', f: INV, t: T_INV, from: 'if (ip > policy.reorderPoint) return 0;', to: 'if (ip >= policy.reorderPoint) return 0;' },
  { id: 'I18 (R,Q): k без +1', f: INV, t: T_INV, from: 'Math.floor((policy.reorderPoint - ip) / policy.orderQty) + 1;', to: 'Math.max(1, Math.floor((policy.reorderPoint - ip) / policy.orderQty));' },
  { id: 'I19 списание по умолчанию 0', f: INV, t: T_INV, from: "money.writeOffCost = isNum(m['unitCost']) ? m['unitCost'] : 0;", to: 'money.writeOffCost = 0;' },
  { id: 'I20 warmup = periods пропускается', f: INV, t: T_INV, from: 'warmup >= periods) out.push', to: 'warmup > periods) out.push' },
  { id: 'I21 сумма probs с допуском 0.2', f: INV, t: T_INV, from: '.reduce((a, b) => a + b, 0) - 1) > 1e-9) out.push', to: '.reduce((a, b) => a + b, 0) - 1) > 0.2) out.push' },
  { id: 'I22 S = s пропускается', f: INV, t: T_INV, from: "!(isInt(s) && S > s)) out.push(err('/policy/S'", to: "!(isInt(s) && S >= s)) out.push(err('/policy/S'" },
  { id: 'I23 SE при одном повторе', f: INV, t: T_INV, from: 'if (v.length < 2) return { mean, se: null };', to: 'if (v.length < 1) return { mean, se: null };' },
  { id: 'I24 начальный (R,Q) = Q', f: INV, t: T_INV, from: 'Math.max(0, policy.reorderPoint + policy.orderQty)', to: 'Math.max(0, policy.orderQty)' },
  { id: 'I25 неизвестное поле пропускается', f: INV, t: T_INV, from: "  unknownKeys(raw, TOP_KEYS, '', out);\n", to: '\n' },
  { id: 'I26 спрос из потока срока (нет общих случайных чисел)', f: INV, t: T_INV, from: 'const d = sampleInt(inp.demand, rngD);', to: 'const d = sampleInt(inp.demand, rngL);' },
  // ── inventory: reference solutions ──
  { id: 'E1 эталон: потеря без условия ss<0', f: EX, t: T_INV, from: "if (mode === 'lost' && ss < 0) {", to: "if (mode === 'lost') {" },
  { id: 'E2 эталон: ss<0 без условия lost', f: EX, t: T_INV, from: "if (mode === 'lost' && ss < 0) {", to: 'if (ss < 0) {' },
  { id: 'E3 цепь: уровень s+1 не удерживается', f: EX, t: T_INV, from: 'for (let k = 0; y - k > s; k++)', to: 'for (let k = 0; y - k > s + 1; k++)' },
  // The first version of E4 ("no transition to S": += 0) was an EQUIVALENT mutation: the missing mass went only into
  // the equation of state S, and its row is replaced by Σπ = 1. Below is a non-equivalent one: the mass goes to s+1 instead of S.
  { id: 'E4 цепь: заказ ведёт в s+1, а не в S', f: EX, t: T_INV, from: 'P[i]![n - 1]! += 1 - stay;', to: 'P[i]![0]! += 1 - stay;' },
  { id: 'E5 цепь: заказы при D ≥ y−s+1', f: EX, t: T_INV, from: "orders += pi[i]! * (1 - (y - s - 1 >= 0 ? cdf[y - s - 1]! : 0));", to: "orders += pi[i]! * (1 - cdf[y - s]!);" },
  { id: 'E6 цепь: E[min(D,y)] — хвост с y', f: EX, t: T_INV, from: 'em += y * (1 - (y > 0 ? cdf[y - 1]! : 0));', to: 'em += y * (1 - cdf[y]!);' },
  { id: 'E7 base-stock: P(L ≥ j+1)', f: EX, t: T_INV, from: 'for (let l = j; l < leadProbs.length; l++) pj += leadProbs[l]!;', to: 'for (let l = j + 1; l < leadProbs.length; l++) pj += leadProbs[l]!;' },
  { id: 'E8 base-stock: Пуассон по штукам (разреживание)', f: EX, t: T_INV, from: 'const f = pois.map((p, k) => (k === 0 ? 1 - pj + pj * p : pj * p));', to: 'const f = poissonPmfs(lambda * pj, S);' },
  { id: 'E9 base-stock: E[отложено] без E[(S−N)+]', f: EX, t: T_INV, from: 'avgBacklog: mu - S + onHand', to: 'avgBacklog: Math.max(0, mu - S)' },
  { id: 'E10 эталон: потеря при R ≥ Q без отказа', f: EX, t: T_INV, from: 'if (R >= Q) throw', to: 'if (false) throw' },
  { id: 'I27 пересмотр в t ≡ 1 (mod R)', f: INV, t: T_INV, from: 'if (t % inp.reviewEvery === 0) {', to: 'if (t % inp.reviewEvery === 1 % inp.reviewEvery) {' },
  // ── projects ──
  { id: 'P1 среднее PERT 3m', f: PRJ, t: T_PRJ, from: "case 'pert': return (d.a + 4 * d.m + d.b) / 6;", to: "case 'pert': return (d.a + 3 * d.m + d.b) / 5;" },
  { id: 'P2 дисперсия PERT /6', f: PRJ, t: T_PRJ, from: 'return (mu - d.a) * (d.b - mu) / 7;', to: 'return (mu - d.a) * (d.b - mu) / 6;' },
  { id: 'P3 дисперсия треугольного без члена mb', f: PRJ, t: T_PRJ, from: ' - d.m * d.b) / 18;', to: ') / 18;' },
  { id: 'P4 классический PERT /4', f: PRJ, t: T_PRJ, from: "d.kind === 'pert' ? ((d.b - d.a) / 6) ** 2 : durVar(d)", to: "d.kind === 'pert' ? ((d.b - d.a) / 4) ** 2 : durVar(d)" },
  { id: 'P4b PERT-σ у прочих — ((b−a)/6)²', f: PRJ, t: T_PRJ, from: "d.kind === 'pert' ? ((d.b - d.a) / 6) ** 2 : durVar(d)", to: "d.kind === 'const' ? 0 : ((d.b - d.a) / 6) ** 2" },
  { id: 'P5 треугольное: ветки наоборот', f: PRJ, t: T_PRJ, from: 'return u < fc ? d.a', to: 'return u > fc ? d.a' },
  { id: 'P6 бета-PERT λ=3', f: PRJ, t: T_PRJ, from: 'const al = 1 + 4 * (d.m - d.a) / (d.b - d.a); const be = 1 + 4 * (d.b - d.m) / (d.b - d.a);', to: 'const al = 1 + 3 * (d.m - d.a) / (d.b - d.a); const be = 1 + 3 * (d.b - d.m) / (d.b - d.a);' },
  { id: 'P7 гамма: d = α − 1/2', f: PRJ, t: T_PRJ, from: 'const d = alpha - 1 / 3;', to: 'const d = alpha - 1 / 2;' },
  { id: 'P8 равномерное от 0', f: PRJ, t: T_PRJ, from: "case 'uniform': return d.a + (d.b - d.a) * rng();", to: "case 'uniform': return d.b * rng();" },
  { id: 'P9 топосорт без сортировки готовых', f: PRJ, t: T_PRJ, from: '    ready.sort((a, b) => a - b);\n', to: '\n' },
  { id: 'P10 цикл не ловится', f: PRJ, t: T_PRJ, from: 'if (order.length < tasks.length) return', to: 'if (false) return' },
  { id: 'P11 CPM: ES = min', f: PRJ, t: T_PRJ, from: '  for (const i of o) {\n    let s = p.start;\n    for (const d of p.tasks[i]!.deps) s = Math.max(s, ef[idx.get(d)!]!);', to: '  for (const i of o) {\n    let s = p.start;\n    for (const d of p.tasks[i]!.deps) s = Math.min(s, ef[idx.get(d)!]!);' },
  { id: 'P12 CPM: LF = max', f: PRJ, t: T_PRJ, from: '    for (const d of p.tasks[i]!.deps) { const j = idx.get(d)!; lf[j] = Math.min(lf[j]!, ls[i]!); }\n  }\n  const tol', to: '    for (const d of p.tasks[i]!.deps) { const j = idx.get(d)!; lf[j] = Math.max(lf[j]!, ls[i]!); }\n  }\n  const tol' },
  { id: 'P13 критичность с допуском 1', f: PRJ, t: T_PRJ, from: 'critical: slack <= tol };', to: 'critical: slack <= 1 };' },
  { id: 'P14 путь: ничья — последняя', f: PRJ, t: T_PRJ, from: 'if (cur < 0 || ef[i]! > ef[cur]! + tol) cur = i;', to: 'if (cur < 0 || ef[i]! >= ef[cur]! - tol) cur = i;' },
  { id: 'P15 путь: любой предшественник', f: PRJ, t: T_PRJ, from: 'if (Math.abs(ef[j]! - es[cur]!) <= tol) { next = j; break; }', to: 'if (true) { next = j; break; }' },
  { id: 'P16 МК: ES = min', f: PRJ, t: T_PRJ, from: '        let s = p.start;\n        for (const d of p.tasks[i]!.deps) s = Math.max(s, ef[idx.get(d)!]!);', to: '        let s = p.start;\n        for (const d of p.tasks[i]!.deps) s = Math.min(s, ef[idx.get(d)!]!);' },
  { id: 'P17 МК: критичность никогда', f: PRJ, t: T_PRJ, from: 'if (ls[i]! - es[i]! <= tol) crit[pi]![i]! += 1;', to: 'if (ls[i]! - es[i]! < -1) crit[pi]![i]! += 1;' },
  { id: 'P18 квантиль: floor', f: PRJ, t: T_PRJ, from: 'Math.ceil(p * sorted.length * (1 - 1e-12))', to: 'Math.floor(p * sorted.length)' },
  { id: 'P19 P(≤ срок): строго <', f: PRJ, t: T_PRJ, from: 'fs.filter((f) => f <= p.deadline! + EPS * Math.max(1, p.deadline!))', to: 'fs.filter((f) => f < p.deadline!)' },
  { id: 'P20 PERT σ=0: строго >', f: PRJ, t: T_PRJ, from: '(p.deadline >= pm - EPS * Math.max(1, Math.abs(pm)) ? 1 : 0)', to: '(p.deadline > pm ? 1 : 0)' },
  { id: 'P21 PERT: сумма по всем задачам', f: PRJ, t: T_PRJ, from: 'if (onPath.has(t.id)) { pm +=', to: 'if (true) { pm +=' },
  { id: 'P22 загрузка: перекрытие от начала окна', f: PRJ, t: T_PRJ, from: 'const ov = Math.min(e, (b + 1) * w) - Math.max(s, b * w);', to: 'const ov = Math.min(e, (b + 1) * w) - b * w;' },
  { id: 'P23 перегруз: ≥ численности', f: PRJ, t: T_PRJ, from: 'if (cur[b]! > person.count + 1e-9)', to: 'if (cur[b]! >= person.count)' },
  { id: 'P24 окон на одно больше', f: PRJ, t: T_PRJ, from: 'Math.ceil(horizon / w - 1e-9)', to: 'Math.ceil(horizon / w) + 1' },
  { id: 'P25 a ≤ m: допуск 1', f: PRJ, t: T_PRJ, from: "x['m'] < x['a']) out.push", to: "x['m'] < x['a'] - 1) out.push" },
  { id: 'P26 петля не ловится отдельно', f: PRJ, t: T_PRJ, from: "else if (d === t.id) out.push", to: "else if (false) out.push" },
  { id: 'P27 неизвестная роль пропускается', f: PRJ, t: T_PRJ, from: "if (!isId(nd['role']) || !roles.has(nd['role']))", to: "if (!isId(nd['role']))" },
  { id: 'P28 неизвестная зависимость пропускается', f: PRJ, t: T_PRJ, from: "if (!tids.has(d)) out.push", to: "if (false) out.push" },
  { id: 'P29 p = 1 допускается', f: PRJ, t: T_PRJ, from: 'isNum(p) && p > 0 && p < 1)', to: 'isNum(p) && p > 0 && p <= 1)' },
  // ── CLI ──
  { id: 'C1 --seed не перекрывает вход', f: CLI, t: T_CLI, from: '...(o.seed !== undefined ? { seed: o.seed } : {}), ', to: '' },
  { id: 'C2 повтор флага допускается', f: CLI, t: T_CLI, from: 'if (seen.has(a)) return fail', to: 'if (false) return fail' },
  { id: 'C8 --R 0 принимается', f: CLI, t: T_CLI, from: "if (a === '--R' && n < 1) return fail", to: "if (false) return fail" },
  { id: 'C9 --seed ≥ 2³² принимается', f: CLI, t: T_CLI, from: "if (a === '--seed' && n > 0xffffffff) return fail", to: "if (false) return fail" },
  { id: 'C3 «1,5» принимается', f: CLI, t: T_CLI, from: "if (!/^\\d+$/.test(v))", to: "if (!/^[\\d,]+$/.test(v))" },
  { id: 'C4 нечитаемый файл — invalid', f: CLI, t: T_CLI, from: "return emit(envelope('error', opsMeta(p.cmd, { file: basename(p.file) }), [issue('E_READ'", to: "return emit(envelope('invalid', opsMeta(p.cmd, { file: basename(p.file) }), [issue('E_READ'" },
  { id: 'C5 битый вход запасов — refused', f: CLI, t: T_CLI, from: "if (!p.ok) return envelope('invalid', meta0, p.errors);\n  const result = simulateProjects", to: "if (!p.ok) return envelope('refused', meta0, p.errors);\n  const result = simulateProjects" },
  { id: 'C6 без inputHash', f: CLI, t: T_CLI, from: "replications: p.input.replications, inputHash: hashNetwork(raw) });\n  return envelope('ok', meta, [], assumptionWarnings(p.assumptions), result);", to: "replications: p.input.replications });\n  return envelope('ok', meta, [], assumptionWarnings(p.assumptions), result);" },
  { id: 'C7 допущения не в предупреждениях', f: CLI, t: T_CLI, from: "const assumptionWarnings = (xs: readonly string[]): OpsIssue[] => xs.map((t) => warnIssue('E_ASSUMPTION', t));", to: 'const assumptionWarnings = (xs: readonly string[]): OpsIssue[] => xs.length < 0 ? [] : [];' },
];

function run(testFile) {
  try {
    execSync(`npx vitest run ${testFile} --maxWorkers=1 --minWorkers=1`, { cwd: ROOT, stdio: 'pipe', timeout: 900_000 });
    return 'PASS';
  } catch (e) {
    const out = String(e.stdout ?? '') + String(e.stderr ?? '');
    return /failed/.test(out) ? 'FAIL' : `ERR(${e.status})`;
  }
}

const only = process.argv[2];
const results = [];
let killed = 0; let total = 0;
for (const m of MUTS) {
  if (only !== undefined && !m.id.startsWith(only)) continue;
  total++;
  const base = run(m.t);
  const orig = readFileSync(m.f, 'utf8');
  const count = orig.split(m.from).length - 1;
  if (count !== 1) {
    results.push(`${m.id}: ⛔ ФРАГМЕНТ ВСТРЕЧАЕТСЯ ${count} РАЗ — мутация НЕ применена`);
    console.log(results[results.length - 1]);
    continue;
  }
  writeFileSync(m.f, orig.replace(m.from, m.to), 'utf8');
  let mutated;
  try { mutated = run(m.t); } finally { writeFileSync(m.f, orig, 'utf8'); }
  const ok = base === 'PASS' && mutated === 'FAIL';
  if (ok) killed++;
  results.push(`${m.id}: ${ok ? '✅ УБИТА' : `🔴 ВЫЖИЛА (база=${base}, мутант=${mutated})`}`);
  console.log(results[results.length - 1]);
}
console.log(`\n===== ИТОГ: убито ${killed}/${total} =====`);
for (const r of results) console.log(r);
