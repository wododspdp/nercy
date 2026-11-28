# -*- coding: utf-8 -*-
"""
Mutation run for the locks of the GPI integration.

Lessons built into the harness:
  * files are read as is (newline=''), the pattern is searched IN THE SAME form — CRLF once
    silently cancelled a mutation and the harness reported "killed" on unchanged code;
  * three counters: killed / survived / SKIPPED (pattern not found = NOT "killed");
  * a baseline run inside the loop before, and a restore from .bak after each mutation;
  * the same runner as for the baseline (npx vitest run <the same files>).
"""
import io, subprocess, sys, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS = [
    'apps/web/src/logic/business-info.test.ts',
    'apps/web/src/logic/export-gpi.test.ts',
    'apps/web/src/components/gpi-view.test.ts',
]

BI = 'apps/web/src/logic/business-info.ts'
EG = 'apps/web/src/logic/export-gpi.ts'
SP = 'apps/web/src/components/SandboxPanel.tsx'
ST = 'apps/web/src/sandbox-store.ts'

MUTANTS = [
    ('M1 обратное ребро ищется по BLACK, а не по GREY', EG,
     "if (color.get(e.to) === GREY) {", "if (color.get(e.to) === BLACK) {"),
    ('M2 снятое ребро не попадает в отчёт', EG,
     "back.push({ from: id, to: e.to, prob: e.prob });", "void e;"),
    ('M3 слияние заменяет узел целиком', EG,
     "const target: GpiBuildLike = prev ?? { id: node.id };", "const target: GpiBuildLike = { id: node.id };"),
    ('M4 незаданное поле затирает чужое', EG,
     "      if (v !== undefined) target[key] = v;", "      target[key] = v as never;"),
    ('M5 чужие узлы GPI объявлены пустым списком', EG,
     "untouched: existing.map((b) => String(b.id)).filter((id) => !patched.has(id)),", "untouched: [],"),
    ('M6 связь ЧЕРЕЗ дорогу теряется (у дороги нет исходящих)', EG,
     "    if (tr) return tr.out.map((e) => ({ to: e.to, prob: e.prob }));",
     "    if (tr) return [];"),
    ('M21 значение из чужого файла не подрезается', EG,
     "      const t = v.trim();", "      const t = v;"),
    ('M22 конфликт этапов не считается', EG,
     "        stageConflicts.push({ node: String(b.id), requires: String(r), nodeStage: stageOf(b), requiresStage: stageOf(dep) });",
     "        void dep;"),
    ('M23 дубли id в чужом файле проглатываются', EG,
     "  if (dupes.size > 0) {", "  if (false) {"),
    ('M24 «пустая карта = замена» не объявляется', EG,
     "  if (sourceCount === 0) {", "  if (false) {"),
    ('M25 замена requires у обновлённых не объявляется', EG,
     "  if (report.updated.length > 0) {", "  if (false) {"),
    ('M26 предупреждение про «Что сдаётся» снято', EG,
     "  if (noDeliverable.length > 0) {", "  if (false) {"),
    ('M27 предупреждение про схлопнутые дороги снято', EG,
     "  if (roads.length > 0) {", "  if (false) {"),
    ('M28 правка текста меняет физику (удваивает serviceMean)', BI,
     "  const out: SandboxNet = { ...net };",
     "  const out: SandboxNet = { ...net, stations: net.stations.map((s) => ({ ...s, serviceMean: s.serviceMean * 2 })) };"),
    ('M29 дороги снова считаются призраками', BI,
     "  const known = describableNodeIds(net);", "  const known = businessNodeIds(net);"),
    ('M30 описание можно задать дороге (тупик BLOCKER)', BI,
     "  return new Set<string>(net.stations.map((s) => s.id));",
     "  return new Set<string>([...net.stations.map((s) => s.id), ...(net.transits ?? []).map((t) => t.id)]);"),
    ('M7 недостижимый узел теряется', EG,
     "  for (const id of bizIds) if (color.get(id) === WHITE) visit(id);", "  void 0;"),
    ('M8 чужой файл = пустая карта вместо отказа', EG,
     "  throw new Error('это не выгрузка GPI:", "  return []; throw new Error('это не выгрузка GPI:"),
    ('M9 правка по несуществующему узлу проходит молча', BI,
     "  if (!businessNodeIds(net).has(id)) {", "  if (false) {"),
    ('M10 пустая строка пишется значением', BI,
     "    if (trimmed === '') delete next[key];\n    else next[key] = trimmed;", "    next[key] = trimmed;"),
    ('M11 опустевшее описание остаётся пустым объектом', BI,
     "  if (Object.keys(next).length === 0) delete business[id];\n  else business[id] = next;", "  business[id] = next;"),
    ('M12 значение пишется без trim', BI,
     "    const trimmed = typeof raw === 'string' ? raw.trim() : '';", "    const trimmed = typeof raw === 'string' ? raw : '';"),
    ('M13 призраки не показываются', BI,
     "    ghosts: Object.keys(net.business ?? {}).filter((id) => !known.has(id)),", "    ghosts: [],"),
    ('M14 секция описания не подключена к инспектору', SP,
     "      <BusinessEditor st={st} />", "      {false && <BusinessEditor st={st} />}"),
    ('M15 правка текста сбрасывает прогон', ST,
     "      set({ net: setBusinessInfo(get().net, id, patch), message: '' });",
     "      set({ net: setBusinessInfo(get().net, id, patch), message: '', result: null });"),
    ('M16 предупреждение о невыгруженных метриках убрано', EG,
     "  out.push('ℹ метрики узлов НЕ выгружаются:", "  if (false) out.push('ℹ метрики узлов НЕ выгружаются:"),
    ('M17 ветка вне словаря не объявляется', EG,
     "  const alien = patch.builds.filter((n) => n.branch !== undefined && !known.has(n.branch));",
     "  const alien: typeof patch.builds = [];"),
    ('M19 отказ по «Результату» подан как подстановка умолчания', EG,
     "      `⛔ без «Результата»: ${noOutcome.join(', ')} — GPI ОТКЛОНИТ загрузку ЦЕЛИКОМ",
     "      `⚠ без «Результата»: ${noOutcome.join(', ')} — GPI подставит умолчание, ЦЕЛИКОМ"),
    ('M20 список узлов снова назван nodes (стирает дерево функций GPI)', EG,
     "    builds: nodes,", "    builds: nodes, nodes,"),
    ('M18 id с кириллицей объявлен пригодным', EG,
     "  return id.length > 0 && id.length <= 60 && /^[A-Za-z0-9_-]+$/.test(id);", "  return id.length > 0;"),
]


def run_tests():
    r = subprocess.run(['npx.cmd', 'vitest', 'run', *TESTS], cwd=ROOT,
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    return r.returncode


def main():
    base = run_tests()
    if base != 0:
        print('БАЗА КРАСНАЯ — мутации бессмысленны'); sys.exit(1)
    print('база: зелёная')
    killed = survived = skipped = 0
    for name, rel, old, new in MUTANTS:
        path = os.path.join(ROOT, rel)
        src = io.open(path, encoding='utf-8', newline='').read()
        if old not in src:
            print(f'SKIPPED  {name} — шаблон НЕ НАЙДЕН в {rel}'); skipped += 1; continue
        io.open(path + '.bak', 'w', encoding='utf-8', newline='').write(src)
        io.open(path, 'w', encoding='utf-8', newline='').write(src.replace(old, new, 1))
        try:
            code = run_tests()
        finally:
            io.open(path, 'w', encoding='utf-8', newline='').write(src)
            os.remove(path + '.bak')
        if code != 0:
            print(f'killed   {name}'); killed += 1
        else:
            print(f'SURVIVED {name}'); survived += 1
    print(f'\nkilled={killed} survived={survived} SKIPPED={skipped} из {len(MUTANTS)}')
    sys.exit(0 if survived == 0 and skipped == 0 else 2)


if __name__ == '__main__':
    main()
