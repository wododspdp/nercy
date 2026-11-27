import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { buildVault } from './obsidian.js';
import { REF_TERMS } from './terms.js';
import { REF_METRICS } from './metrics.js';
import { REF_FORMULAS } from './formulas.js';
import { REF_PRINCIPLES } from './principles.js';
import { REF_SYMPTOMS } from './symptoms.js';
import { REF_SOURCES } from './ref-sources.js';
import { GLOSSARY } from '../glossary.js';

/**
 * Тесты Obsidian-экспорта: счётчики, резолв КАЖДОГО wiki-link, frontmatter,
 * [verify]-разметка, дословность формул, уникальность имён, невидимые символы.
 */

const vault = buildVault();
const entries = [...vault.entries()];
const baseNames = entries.map(([rel]) => rel.split('/').pop()!.replace(/\.md$/, ''));
const baseSet = new Set(baseNames);

describe('obsidian: счётчики файлов', () => {
  it('размеры коллекций соответствуют аудированному корпусу', () => {
    // Ф46: корпус вырос на раздел 6 (SPC / запасы / ЛП / ToC / финансы / стыки).
    // Ф53: раздел 8 (узел-задержка) — +4 термина, +1 метрика, +1 формула,
    // +2 принципа, +2 симптома, +1 источник.
    // С2 (06.11): раздел 9 (механизмы инструмента) — +11 терминов, +3 формулы, +6 принципов, +7 симптомов, +1 источник (ops-tool).
    expect(REF_TERMS).toHaveLength(207); // С4 (06.11): +t-findings-money; П2 (22.11): +10 — раздел 11
    expect(REF_METRICS).toHaveLength(104);
    expect(REF_FORMULAS).toHaveLength(71); // П2 (22.11): +4 — раздел 11
    expect(REF_PRINCIPLES).toHaveLength(96); // П2 (22.11): +4 — раздел 11. С3 (06.11): +16 — раздел 10 корпуса (ТРИЗ и методы решения задач)
    expect(Object.keys(REF_SOURCES)).toHaveLength(98); // С2 (06.11): +ops-tool. С3 (06.11): +18 источников раздела 10 (все secondary). Ф52: +5 источников §7 (primary только aws-sqs-dlq) и +6 по аудиту атрибуций Ф52 п.7; Ф53: +takacs-1962
    expect(GLOSSARY).toHaveLength(35);
    expect(REF_SYMPTOMS).toHaveLength(57); // П2 (22.11): +5 из §11.6. С3 (06.11): +5 из §10.8; С2 (06.11): +7 из §9.10
  });

  it('число файлов = все коллекции + GLOSSARY + карта + INDEX (точно 617)', () => {
    const expected =
      REF_TERMS.length + GLOSSARY.length + REF_METRICS.length +
      REF_FORMULAS.length + REF_PRINCIPLES.length + Object.keys(REF_SOURCES).length +
      4 + // источники только-GLOSSARY (queueing-gh, law-sim, mit-6041, hayes-wheelwright) — фикс аудита
      2; // maps/symptom-to-theory.md + INDEX.md
    expect(vault.size).toBe(expected);
    expect(vault.size).toBe(617); // П2 (22.11): +10 терминов, +4 формулы, +4 принципа (раздел 11) = +18. С4 (06.11): +1 термин (деньги на находках). С2 (06.11): +11 терминов, +3 формулы, +6 принципов, +1 источник (раздел 9) = +21. Ф52: +16 терминов, +7 формул, +3 принципа, +5 источников §7; +6 источников по аудиту атрибуций Ф52 п.7. Ф53: +4 термина, +1 метрика, +1 формула, +2 принципа, +1 источник = +9 С1 (06.11): +1 термин (рейс), +1 формула (ожидание рейса), +1 источник (ops-engine) = +3. С3 (06.11): +16 принципов, +18 источников (раздел 10) = +34
  });

  it('фиксы аудита: sourceId без year в бенчмарке, линк core-источников, дедуп alias', () => {
    // m-oee: benchmark.sourceId без year — атрибуция НЕ теряется (мутант else-if дал бы строку без линка)
    const oee = vault.get('metrics/flow/m-oee.md')!;
    expect(oee).toContain('[[oee-vorne]]');
    // core-mm1: источник queueing-gh теперь wiki-link на файл, не плейн-текст
    const mm1 = vault.get('glossary/core-mm1.md')!;
    expect(mm1).toContain('[[queueing-gh]]');
    expect(vault.has('sources/queueing-gh.md')).toBe(true);
    // t-sli-slo-sla: en===ru — alias один, без дубля
    const sli = vault.get('glossary/t-sli-slo-sla.md')!;
    const aliasCount = (sli.split('---')[1]!.match(/^  - /gm) ?? []).length;
    const tagCount = (sli.split('---')[1]!.match(/^  - (ops|type)\//gm) ?? []).length;
    expect(aliasCount - tagCount).toBe(1);
  });

  it('счётчики по папкам: glossary/metrics/formulas/principles/sources/maps', () => {
    const byDir = new Map<string, number>();
    for (const [rel] of entries) {
      const dir = rel.includes('/') ? rel.split('/')[0] : '.';
      byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
    }
    expect(byDir.get('glossary')).toBe(REF_TERMS.length + GLOSSARY.length);
    expect(byDir.get('metrics')).toBe(REF_METRICS.length);
    expect(byDir.get('formulas')).toBe(REF_FORMULAS.length);
    expect(byDir.get('principles')).toBe(REF_PRINCIPLES.length);
    expect(byDir.get('sources')).toBe(Object.keys(REF_SOURCES).length + 4); // +4 только-GLOSSARY источника (фикс аудита)
    expect(byDir.get('maps')).toBe(1);
    expect(byDir.get('.')).toBe(1); // INDEX.md
  });
});

describe('obsidian: wiki-links (главный тест)', () => {
  it('КАЖДЫЙ [[wiki-link]] в каждом файле резолвится в существующий файл vault', () => {
    let checked = 0;
    for (const [rel, content] of entries) {
      for (const m of content.matchAll(/\[\[([^\]]+)\]\]/g)) {
        const target = m[1];
        expect(baseSet.has(target), `${rel}: висячий wiki-link [[${target}]]`).toBe(true);
        checked += 1;
      }
    }
    // sanity: ссылок реально много (related/refs/sources), а не «нечего проверять»
    expect(checked).toBeGreaterThan(300);
  });

  it('все related/refs/sources данных дали wiki-link в своих файлах', () => {
    // выборочная сквозная проверка: каждый refs симптомов присутствует ссылкой в карте
    const map = vault.get('maps/symptom-to-theory.md')!;
    for (const s of REF_SYMPTOMS) {
      expect(map).toContain(`## ${s.symptom}`);
      for (const rid of s.refs) {
        // имя файла = id (REF_*) или core-<id> (GLOSSARY)
        const ok = map.includes(`[[${rid}]]`) || map.includes(`[[core-${rid}]]`);
        expect(ok, `карта симптомов: нет ссылки на ${rid}`).toBe(true);
      }
      if (s.hint) expect(map).toContain(s.hint);
    }
  });
});

describe('obsidian: frontmatter — валидный YAML (простой парс)', () => {
  it('каждый файл: блок ---, title в кавычках, type, непустые tags', () => {
    for (const [rel, content] of entries) {
      const lines = content.split('\n');
      expect(lines[0], `${rel}: нет открывающего ---`).toBe('---');
      const close = lines.indexOf('---', 1);
      expect(close, `${rel}: нет закрывающего ---`).toBeGreaterThan(1);
      const fm = lines.slice(1, close);

      const title = fm.find((l) => l.startsWith('title: '));
      expect(title, `${rel}: нет title`).toBeTruthy();
      // title: "..." — двойные кавычки, внутренние экранированы
      expect(title!, `${rel}: title не в кавычках`).toMatch(/^title: ".*"$/);
      const inner = title!.slice('title: "'.length, -1);
      expect(inner.replace(/\\["\\]/g, ''), `${rel}: неэкранированная кавычка в title`).not.toContain('"');

      const type = fm.find((l) => l.startsWith('type: '));
      expect(type, `${rel}: нет type`).toBeTruthy();
      expect(type!).toMatch(/^type: [a-z-]+$/);

      const tagsIdx = fm.indexOf('tags:');
      expect(tagsIdx, `${rel}: нет tags`).toBeGreaterThanOrEqual(0);
      expect(fm[tagsIdx + 1], `${rel}: пустые tags`).toMatch(/^ {2}- \S/);
      // С2 (06.11): новая группа без записи в *_GROUP_TAG давала тег «undefined» — tsx-экспорт типы не проверяет
      for (const l of fm.slice(tagsIdx + 1)) {
        if (!l.startsWith('  - ')) break;
        expect(l, `${rel}: тег без маппинга группы`).toMatch(/^ {2}- [a-z][a-z0-9-]*(\/[a-z0-9-]+)+$/);
      }

      // каждая строка frontmatter — ключ или элемент списка (никаких голых строк)
      for (const l of fm) {
        expect(l, `${rel}: подозрительная строка frontmatter: "${l}"`).toMatch(/^([a-z]+:( .*)?|( {2})- .*)$/);
      }
    }
  });

  it('term/metric/formula/principle: aliases = [EN, RU]', () => {
    const probe = [
      { rel: 'glossary/t-bottleneck.md', en: 'Bottleneck', ru: 'Узкое место' },
      { rel: 'formulas/f-kingman-vut.md', en: 'Kingman formula / VUT (G/G/1)', ru: 'Формула Кингмана / VUT (G/G/1)' },
    ];
    for (const p of probe) {
      const c = vault.get(p.rel)!;
      expect(c).toContain(`  - "${p.en}"`);
      expect(c).toContain(`  - "${p.ru}"`);
    }
  });
});

describe('obsidian: [verify]-разметка', () => {
  it('число файлов с [verify] = числу записей с verify: true в данных', () => {
    const expected =
      REF_METRICS.filter((e) => e.verify === true).length +
      REF_FORMULAS.filter((e) => e.verify === true).length +
      REF_PRINCIPLES.filter((e) => e.verify === true).length;
    const marked = entries.filter(([, c]) => c.includes('[verify]')).length;
    expect(marked).toBe(expected);
    expect(expected).toBeGreaterThan(0);
  });

  it('каждая verify-запись размечена именно в СВОЁМ файле', () => {
    const all = [
      ...REF_METRICS.map((e) => ({ id: e.id, verify: e.verify })),
      ...REF_FORMULAS.map((e) => ({ id: e.id, verify: e.verify })),
      ...REF_PRINCIPLES.map((e) => ({ id: e.id, verify: e.verify })),
    ];
    const byBase = new Map(entries.map(([rel, c]) => [rel.split('/').pop()!.replace(/\.md$/, ''), c]));
    for (const e of all) {
      const c = byBase.get(e.id)!;
      expect(c, `нет файла для ${e.id}`).toBeTruthy();
      expect(c.includes('[verify]'), `${e.id}: verify=${String(e.verify)}, а разметка ${c.includes('[verify]') ? 'есть' : 'нет'}`)
        .toBe(e.verify === true);
    }
  });
});

describe('obsidian: дословность данных (не пересобрано)', () => {
  it('f-kingman-vut.md содержит строку формулы из REF_FORMULAS дословно', () => {
    const f = REF_FORMULAS.find((x) => x.id === 'f-kingman-vut')!;
    expect(f).toBeTruthy();
    expect(vault.get('formulas/f-kingman-vut.md')!).toContain(f.formula);
  });

  it('каждая формула присутствует в своём файле дословно (усиление выборочного)', () => {
    for (const f of REF_FORMULAS) {
      expect(vault.get(`formulas/${f.id}.md`)!, `${f.id}: формула не дословна`).toContain(f.formula);
    }
  });
});

describe('obsidian: гигиена файлов', () => {
  it('имена файлов уникальны по всему vault (wiki-link однозначен)', () => {
    expect(new Set(baseNames).size).toBe(baseNames.length);
  });

  it('нет невидимых символов U+2028/2029/200B/FEFF', () => {
    for (const [rel, content] of entries) {
      expect(/[\u2028\u2029\u200B\uFEFF]/.test(content), `${rel}: невидимый символ`).toBe(false);
    }
  });

  it('INDEX.md — счётчики разделов и ссылка на карту', () => {
    const idx = vault.get('INDEX.md')!;
    expect(idx).toContain(`${REF_TERMS.length} терминов`);
    expect(idx).toContain(`## Метрики — ${REF_METRICS.length}`);
    expect(idx).toContain(`## Формулы — ${REF_FORMULAS.length}`);
    expect(idx).toContain(`## Принципы — ${REF_PRINCIPLES.length}`);
    expect(idx).toContain(`## Источники — ${Object.keys(REF_SOURCES).length}`);
    expect(idx).toContain('[[symptom-to-theory]]');
  });
});

/**
 * ЗАМОК «ВИТРИНА НА ДИСКЕ НЕ ОТСТАЁТ ОТ КАРТОЧЕК» (аудит 15.09, второй круг).
 *
 * Замер, ради которого замок написан: на диске лежал 531 файл против 540 у
 * `buildVault()`, а СЕМЬ формул стояли в доправочной редакции — включая
 * «оптимум ЛП всегда в вершине» и короткую форму SE(CV), которые в карточках
 * уже были исправлены. Правки доезжали до кода и не доезжали до человека,
 * который читает vault.
 *
 * Почему прежние тесты этого не видели: все они гоняли `buildVault()` В ПАМЯТИ
 * и ни разу не смотрели на диск. Файл, забытый при пересборке, для них не
 * существовал.
 *
 * Концы строк нормализуются намеренно: у репозитория `core.autocrlf=true` и нет
 * `.gitattributes`, поэтому после свежего чекаута файлы витрины приезжают с CRLF,
 * а генератор пишет LF. Замок стережёт СОДЕРЖАНИЕ, а не перевод строки.
 */
describe('obsidian: витрина на диске не отстаёт от карточек', () => {
  const dir = fileURLToPath(new URL('../../../../docs/reference/vault/', import.meta.url));
  const norm = (s: string): string => s.replace(/\r\n/g, '\n');

  const onDisk = (): Map<string, string> => {
    const out = new Map<string, string>();
    const walk = (sub: string): void => {
      for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
        const rel = sub ? `${sub}/${e.name}` : e.name;
        if (e.isDirectory()) walk(rel);
        else if (e.name.endsWith('.md')) out.set(rel, norm(readFileSync(join(dir, rel), 'utf8')));
      }
    };
    walk('');
    return out;
  };

  it('набор файлов на диске совпадает с тем, что даёт генератор', () => {
    const disk = [...onDisk().keys()].sort();
    const built = [...vault.keys()].sort();
    expect(disk.length, 'число файлов').toBe(built.length);
    expect(built.filter((f) => !disk.includes(f)), 'не выгружены на диск').toEqual([]);
    expect(disk.filter((f) => !built.includes(f)), 'лишние файлы на диске').toEqual([]);
  });

  it('содержимое каждого файла на диске совпадает с генератором', () => {
    const disk = onDisk();
    const stale: string[] = [];
    for (const [rel, text] of vault) {
      if (norm(text) !== disk.get(rel)) stale.push(rel);
    }
    expect(stale, 'отстали от карточек — пересобрать: pnpm --filter @ops/tasks export:obsidian').toEqual([]);
  });
});
