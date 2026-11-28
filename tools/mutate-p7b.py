# -*- coding: utf-8 -*-
"""
Mutation run for the locks of the B2B funnel and staff dynamics modules (ops funnel / ops staff-dynamics).

As in mutate-gpi.py: the file is read as is (newline=''), the pattern must occur EXACTLY once
(otherwise SKIPPED, not "killed"); the baseline runs first and must be green; after each mutation
the file is restored from memory; the same runner as for the baseline.

Run: python tools/mutate-p7b.py
"""
import io, subprocess, sys, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS = [
    'apps/web/src/logic/b2b-funnel.test.ts',
    'apps/web/src/logic/staff-dynamics.test.ts',
    'apps/web/src/cli/ops-funnel.test.ts',
]
F = 'apps/web/src/logic/b2b-funnel.ts'
S = 'apps/web/src/logic/staff-dynamics.ts'
C = 'apps/web/src/cli/ops-funnel.ts'

MUTANTS = [
    # ── funnel: input validation ──
    ('F1 вид файла не проверяется', F, "if (raw['kind'] !== FUNNEL_KIND)", "if (false)"),
    ('F2 поток лидов 0 принят', F, "leads['rate'] <= 0)", "leads['rate'] < 0)"),
    ('F3 cv прихода 0 принят', F, "leads['cv'] <= 0)", "leads['cv'] < 0)"),
    ('F4 пул из 0 продавцов принят', F, "pool['count'] < 1)", "pool['count'] < 0)"),
    ('F5 время работы 0 принято', F, "(allowZero ? t['mean'] < 0 : t['mean'] <= 0)", "(t['mean'] < 0)"),
    ('F6 отрицательный cv времени принят', F, "(!isNum(t['cv']) || t['cv'] < 0)", "(!isNum(t['cv']))"),
    ('F7 id SINK у этапа принят', F, "ids.has(id) || id === 'SINK' || id === 'SRC'", "ids.has(id) || id === 'SRC'"),
    ('F8 повтор id этапа принят', F, "else if (ids.has(id) || id === 'SINK'", "else if (false || id === 'SINK'"),
    ('F9 конверсия > 1 принята', F, "x >= 0 && x <= 1;", "x >= 0 && x <= 2;"),
    ('F10 конверсия < 0 принята', F, "x >= 0 && x <= 1;", "x >= -1 && x <= 1;"),
    ('F11 продавцы этапа при пуле приняты', F, "if (sel !== undefined) out.push(", "if (false) out.push("),
    ('F12 не сказано про продавцов — молча', F, "} else if (sel === undefined) out.push(", "} else if (false) out.push("),
    ('F13 дробные продавцы приняты', F, "(!isNum(sel) || !Number.isInteger(sel) || sel < 1)", "(!isNum(sel) || sel < 1)"),
    ('F14 доли типов не в сумме 1 — молча', F, "Math.abs(sum - 1) > 1e-9", "false"),
    ('F15 длина конверсий типа не проверяется', F, "conv.length !== K", "false"),
    ('F16 отрицательная цена сделки типа принята', F, "(!isNum(c['dealValue']) || c['dealValue'] < 0)", "(!isNum(c['dealValue']))"),
    ('F17 доля типа 0 принята', F, "c['share'] <= 0)", "c['share'] < 0)"),
    # ── funnel: formula ──
    ('F18 дошедшие считают и конверсию самого этапа', F, "prod(c.conv.slice(0, i))", "prod(c.conv.slice(0, i + 1))"),
    ('F19 нагрузка продавцов включает ожидание клиента', F, "const load = arrivalRate * s.work.mean;", "const load = arrivalRate * (s.work.mean + (s.delay?.mean ?? 0));"),
    ('F20 Эрланг C при любом cv работы', F, "exactLeads && (s.work.cv ?? 1) === 1 && rho! < 1", "exactLeads && rho! < 1"),
    ('F21 Эрланг C при любом потоке лидов', F, "const exactLeads = (spec.leads.cv ?? 1) === 1;", "const exactLeads = true;"),
    ('F22 загрузка пула без деления на N', F, "reduce((a, s) => a + s.load, 0) / poolN", "reduce((a, s) => a + s.load, 0)"),
    ('F23 время этапа без ожидания клиента', F, "time: s.work.mean + (s.delay?.mean ?? 0) };", "time: s.work.mean };"),
    ('F24 время лида без веса дошедших', F, "stages.reduce((a, s) => a + s.reach * s.time, 0)", "stages.reduce((a, s) => a + s.time, 0)"),
    ('F25 цикл с очередями без Σ Wq', F, "cycle: allWq ? cycleNoQueue + stages.reduce((a, s) => a + s.wq!, 0) : null", "cycle: allWq ? cycleNoQueue : null"),
    ('F26 Литтл без λ', F, "wipNoQueue: lam * leadTimeNoQueue", "wipNoQueue: leadTimeNoQueue"),
    ('F27 выручка без цены', F, "revenueRate: wonRate * c.value", "revenueRate: wonRate"),
    # ── funnel: network ──
    ('F28 ребро с долей 0 вперёд ставится', F, "if (p > 0) edges.push", "if (true) edges.push"),
    ('F29 ребро отказа с долей 0 ставится', F, "if (p < 1) edges.push", "if (true) edges.push"),
    ('F30 метка выигрыша на каждом этапе', F, "const win = i + 1 === K ?", "const win = true ?"),
    ('F31 рёбра без ограничения классом', F, "const only = withClasses ? { classes: [c.id] } : {};", "const only = {};"),
    ('F32 ожидание клиента выкинуто из сети', F, "const after: Edge[] = s.delay !== undefined ? [{ to: `${s.id}_wait`, prob: 1 }] : exits;", "const after: Edge[] = exits;"),
    ('F33 неограниченные продавцы — шаг, а не дорога', F, "if (pool === undefined && s.sellers === 'unlimited')", "if (false)"),
    ('F34 экспонента подменена гаммой', F, "if (cv === 1) return { kind: 'exponential', mean: t.mean };", ""),
    ('F35 пул без людей', F, "net.resources = Array.from", "void net; ([] as unknown[]).concat(Array.from"),
    # ── funnel: run ──
    ('F36 время цикла — без веса числа выигранных', F, "return a + (t !== undefined ? t.departed * t.leadMean : 0); }, 0) / n", "return a + (t !== undefined ? t.leadMean : 0); }, 0) / n"),
    ('F37 поток выигранных не делится на окно', F, "wonRate: ms(runs.map((r) => wonOf(r) / r.windowLen)),", "wonRate: ms(runs.map((r) => wonOf(r) / r.departures)),"),
    ('F38 СКО по репликациям — n вместо n−1', F, "(b - m) * (b - m), 0) / (n - 1))", "(b - m) * (b - m), 0) / n)"),
    # ── staff: formulas ──
    ('S1 доля вакантных без нормировки', S, "const vacancyShare = mu * D / (1 + mu * D);", "const vacancyShare = mu * D;"),
    ('S2 выработка за стаж: μT вместо μ²T', S, "(1 - e) / (mu * mu * T)", "(1 - e) / (mu * T)"),
    ('S3 ступенька: без выработки после T', S, "return r0 * (1 - e) / mu + e / mu;", "return r0 * (1 - e) / mu;"),
    ('S4 интеграл разгона: t²/T вместо t²/(2T)', S, "(1 - r0) * u * u / (2 * T)", "(1 - r0) * u * u / T"),
    ('S5 интеграл разгона без хвоста после T', S, "return head + Math.max(0, t - T);", "return head;"),
    ('S6 производительность: ступенька как линия', S, "if ((r.shape ?? 'linear') === 'step') return r0;", ""),
    ('S7 переработки не добавляют', S, "const overtime = (employed - ramp - absence) * o;", "const overtime = 0;"),
    ('S8 отсутствие от штата, а не от работающих', S, "const absence = (employed - ramp) * a;", "const absence = employed * a;"),
    ('S9 наймы без нормировки', S, "hiresPerTime: N * mu / (1 + mu * D)", "hiresPerTime: N * mu"),
    ('S10 μ=0: потеря на наём — ноль', S, ": rampIntegralLoss(spec.rampUp);", ": 0;"),
    # ── staff: trajectory ──
    ('S11 траектория без разгона', S, "eff[k]! += hireAt === -Infinity ? b - a :", "eff[k]! += true ? b - a :"),
    ('S12 новичок не обнуляет разгон', S, "        hireAt = t;\n", "\n"),
    ('S13 траектория без отсутствия и переработок', S, "const mult = (1 - ((spec.absence?.vacation ?? 0) + (spec.absence?.sick ?? 0))) * (1 + (spec.overtime ?? 0));", "const mult = 1;"),
    ('S14 floor работает как round', S, "path.rounding === 'floor' ? (x: number) => Math.floor(x + 1e-9)", "path.rounding === 'floor' ? (x: number) => Math.round(x)"),
    ('S15 одинаковые ступени не склеиваются', S, "last !== undefined && last.servers === st.servers", "false"),
    ('S16 срок найма не задерживает', S, "t = leave + sample(hd, rng);", "t = leave;"),
    # ── staff: input validation ──
    ('S17 отпуск + больничный ≥ 1 принят', S, "if (s >= 1) out.push(", "if (s > 1) out.push("),
    ('S18 шаг больше горизонта принят', S, "p['step'] <= 0 || p['step'] > p['horizon']", "p['step'] <= 0"),
    ('S19 сетка больше 10 000 принята', S, "p['horizon'] / p['step'] > 10_000", "false"),
    ('S20 дробные должности приняты', S, "(!isNum(N) || !Number.isInteger(N) || N < 1)", "(!isNum(N) || N < 1)"),
    ('S21 форма разгона не проверяется', S, "r['shape'] !== 'linear' && r['shape'] !== 'step'", "false"),
    ('S22 стартовая производительность > 1 принята', S, "r['start'] < 0 || r['start'] > 1", "r['start'] < 0"),
    # ── CLI ──
    ('C1 перегруз выдаётся за ответ', C, "if (formula.maxRho >= 1) {", "if (formula.maxRho > 1.5) {"),
    ('C2 подсказка числа продавцов этапа на 1 больше', C, "нужно не меньше ${Math.floor(s.load) + 1}", "нужно не меньше ${Math.floor(s.load) + 2}"),
    ('C3 метка объекта не покрывает его числа', C, "p === m || p.startsWith(`${m}/`)", "p === m"),
    # C4 "marks are counted as assumption numbers" was dropped as EQUIVALENT: after the mark check (markOk) there are
    # no numbers in marks — the 'marks' filter in numberPaths changes nothing on valid input. The mark check itself is guarded:
    ('C4a статус метки не проверяется', F, "isObj(m) && typeof m['status'] === 'string' &&", "isObj(m) &&"),
    ('C4b источник метки не проверяется', F, "(m['source'] === undefined || typeof m['source'] === 'string')", "true"),
    ('C4c путь метки без экранирования /', F, "`/marks/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`", "`/marks/${k}`"),
    ('C4d люди: метки не проверяются', S, "if (!markOk(m)) out.push(bad('E_STAFF_SHAPE'", "if (false) out.push(bad('E_STAFF_SHAPE'"),
    ('C5 предупреждение о допущениях снято', C, "as.length > 0\n  ?", "false\n  ?"),
    ('C6 R > 200 принят', C, "if (f === '--R' && n > 200)", "if (false)"),
    ('C7 прогрев ≥ горизонта в флагах принят', C, "a.warmup >= a.horizon) return fail(", "false) return fail("),
    ('C8 прогрев ≥ горизонта в прогоне принят', C, "if (run.warmup >= run.horizon) return envelope(", "if (false) return envelope("),
    ('C9 --runs не перекрывает path.runs', C, "o.runs !== undefined && v.spec.path !== undefined ?", "false ?"),
    ('C10 файл не один — молча берётся первый', C, "if (pos.length !== 1) return fail(", "if (pos.length === 0) return fail("),
    ('C11 seed по умолчанию другой', C, "seed: o.seed ?? 1, R: o.R ?? 5", "seed: o.seed ?? 2, R: o.R ?? 5"),
]


def run_tests():
    r = subprocess.run(['npx.cmd', 'vitest', 'run', *TESTS, '--maxWorkers=1', '--minWorkers=1'], cwd=ROOT,
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    return r.returncode


def main():
    if run_tests() != 0:
        print('БАЗА КРАСНАЯ — мутации бессмысленны'); sys.exit(1)
    print('база: зелёная', flush=True)
    killed = survived = skipped = 0
    only = set(sys.argv[1:])
    for name, rel, old, new in MUTANTS:
        if only and name.split()[0] not in only: continue
        path = os.path.join(ROOT, rel)
        src = io.open(path, encoding='utf-8', newline='').read()
        n = src.count(old)
        if n != 1:
            print(f'SKIPPED  {name} — шаблон найден {n} раз в {rel}', flush=True); skipped += 1; continue
        io.open(path, 'w', encoding='utf-8', newline='').write(src.replace(old, new, 1))
        try:
            code = run_tests()
        finally:
            io.open(path, 'w', encoding='utf-8', newline='').write(src)
        if code != 0:
            print(f'killed   {name}', flush=True); killed += 1
        else:
            print(f'SURVIVED {name}', flush=True); survived += 1
    print(f'\nkilled={killed} survived={survived} SKIPPED={skipped} из {len(MUTANTS) if not only else len(only)}')
    sys.exit(0 if survived == 0 and skipped == 0 else 2)


if __name__ == '__main__':
    main()
