# -*- coding: utf-8 -*-
"""
Mutation run for the capstone locks.

Lessons built into the harness (the same as in tools/mutate-gpi.py, plus new ones):
  * files are edited IN BYTES: the tree is in CRLF, and a multi-line pattern with '\\n'
    is silently not found — the harness would report "killed" on UNCHANGED code;
  * the pattern must occur EXACTLY ONCE, otherwise SKIPPED (not "killed");
  * the judge is the process exit code, taken separately, plus a SEPARATE count of
    "FAIL " lines in the log: `grep -c` returns 1 on zero matches and, appended
    to a chain, would replace the status of the whole line;
  * the run uses THE SAME runner and THE SAME scope as the baseline (all of apps/web):
    mutations "killed" on a single file survived on the full suite;
  * the original is restored in finally — a harness crash does not leave the tree broken.

Run:  python tools/mutate-capstone-locks.py [id ...]
"""
import subprocess, sys, os, json, time, re

# stdout on Windows is cp1251: printing the name of a failed lock ("× …") crashed the harness
# with UnicodeEncodeError AFTER the run, and the result was lost together with the verdict.
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:  # noqa: BLE001 — on an old Python just print as best we can
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCOPE = 'apps/web'
OUT = os.path.join(ROOT, 'tools', '_mut-out')

M3 = 'apps/web/src/logic/m3.ts'
M5 = 'apps/web/src/logic/m5.ts'
CAP = 'apps/web/src/logic/capstone.ts'
PANEL = 'apps/web/src/components/CapstonePanel.tsx'

# (id, what is broken, file, pattern, replacement)
MUTANTS = [
    ('A1', 'm3: бюджет постов не действует (withinBudget всегда true)', M3,
     'const withinBudget = total <= budget;',
     'const withinBudget = true;'),
    ('A2', 'капстоун: шок защиты не ротируется (всегда сцена 0)', CAP,
     'return shocks[((scene % n) + n) % n]!;',
     'return shocks[0]!;'),
    ('A3', 'm5: сид сцены не доходит до DES-верификации', M5,
     'seed: 4242 + s.stage + seed,',
     'seed: 4242 + s.stage,'),
    ('A4', 'попытка НЕ едет в хранилище (advanceProgress теряет сессию)', CAP,
     '  const sessions = session === undefined\n'
     '    ? { ...(progress.sessions ?? {}) }\n'
     '    : { ...(progress.sessions ?? {}), [stageId]: session };',
     '  const sessions = { ...(progress.sessions ?? {}) };'),
    ('A5', 'панель НЕ отдаёт под-эпизоду сохранённую попытку', PANEL,
     'const ses = stageSession(progress, stage.id);',
     'const ses = startSession();'),
    ('A6', 'под-эпизод игнорирует пришедшую попытку (стартует с нуля)', PANEL,
     'useState<StageSession>(() => session ?? startSession());',
     'useState<StageSession>(startSession);'),
    ('A7', 'из хранилища сессия под-эпизода не читается вовсе', CAP,
     'return sanitizeSession(progress.sessions?.[stageId]);',
     'return startSession();'),
    ('A8', 'm3: число расстановок в бюджете посчитано мимо числа станций', M3,
     'return choose(Math.floor(budget), k);',
     'return choose(Math.floor(budget), 1);'),
]


def run(logpath):
    # shell=True: pnpm on Windows is a .cmd shim, CreateProcess cannot see it directly
    cmd = 'pnpm exec vitest run %s' % SCOPE
    t0 = time.time()
    with open(logpath, 'wb') as f:
        p = subprocess.run(cmd, cwd=ROOT, stdout=f, stderr=subprocess.STDOUT, shell=True)
    return p.returncode, time.time() - t0


def main():
    only = set(sys.argv[1:])
    if not os.path.isdir(OUT):
        os.makedirs(OUT)
    results = []
    for mid, title, rel, old, new in MUTANTS:
        if only and mid not in only:
            continue
        path = os.path.join(ROOT, rel)
        orig = open(path, 'rb').read()
        crlf = b'\r\n' in orig
        ob = old.encode('utf-8').replace(b'\n', b'\r\n') if crlf else old.encode('utf-8')
        nb = new.encode('utf-8').replace(b'\n', b'\r\n') if crlf else new.encode('utf-8')
        n = orig.count(ob)
        if n != 1:
            print('%s SKIPPED (шаблон встречается %d раз, нужен РОВНО 1): %s' % (mid, n, title), flush=True)
            results.append({'id': mid, 'title': title, 'status': 'SKIPPED', 'occurrences': n})
            continue
        open(path, 'wb').write(orig.replace(ob, nb))
        log = os.path.join(OUT, 'mut_%s.log' % mid)
        try:
            rc, dur = run(log)
        finally:
            open(path, 'wb').write(orig)
        txt = open(log, 'rb').read().decode('utf-8', 'replace')
        # ANSI is stripped BEFORE parsing, and "FAIL" is matched ONLY at the start of a line.
        # A substring grep for "FAIL " lied: it catches the NAMES OF GREEN tests
        # ("… ДЕФОЛТНАЯ стартовая сеть FAIL") and gave 4-6 "failures" on a run
        # where 2316 tests passed and rc=0.
        clean = [re.sub(r'\x1b\[[0-9;]*m', '', l).strip() for l in txt.splitlines()]
        fail_lines = [l for l in clean if l.startswith('FAIL ')]
        summary = [l for l in clean if l.startswith('Tests ') or l.startswith('Test Files ')]
        # names of the failed locks — from lines of the form "× <suite> > <test>"
        broken = [l for l in clean if l.startswith('×')]
        verdict = 'KILLED' if rc != 0 else 'SURVIVED'
        print('%s %s rc=%s FAIL-files=%d broken-locks=%d %.0fs | %s'
              % (mid, verdict, rc, len(fail_lines), len(broken), dur, title), flush=True)
        for b in broken[:8]:
            print('      -> %s' % b, flush=True)
        results.append({'id': mid, 'title': title, 'status': verdict, 'rc': rc,
                        'fail_files': len(fail_lines), 'summary': summary,
                        'broken': broken[:8], 'sec': round(dur)})
    tag = '-'.join(sorted(only)) if only else 'all'
    with open(os.path.join(OUT, 'results_%s.json' % tag), 'w', encoding='utf-8') as f:
        json.dump(results, f, ensure_ascii=False, indent=2)
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
