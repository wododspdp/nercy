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
 * Tests of the Obsidian export: counters, resolution of EVERY wiki-link,
 * frontmatter, [verify] markup, verbatim formulas, unique names, invisible characters.
 */

const vault = buildVault();
const entries = [...vault.entries()];
const baseNames = entries.map(([rel]) => rel.split('/').pop()!.replace(/\.md$/, ''));
const baseSet = new Set(baseNames);

describe('obsidian: счётчики файлов', () => {
  it('размеры коллекций соответствуют аудированному корпусу', () => {
    // The corpus grew by section 6 (SPC / inventory / LP / ToC / finance / joints),
    // section 8 (delay node: +4 terms, +1 metric, +1 formula, +2 principles,
    // +2 symptoms, +1 source) and section 9 (tool mechanisms: +11 terms,
    // +3 formulas, +6 principles, +7 symptoms, +1 source, ops-tool).
    expect(REF_TERMS).toHaveLength(207); // includes t-findings-money and the 10 terms of section 11
    expect(REF_METRICS).toHaveLength(104);
    expect(REF_FORMULAS).toHaveLength(71); // includes the 4 formulas of section 11
    expect(REF_PRINCIPLES).toHaveLength(96); // includes 4 from section 11 and 16 from section 10 (TRIZ and problem-solving methods)
    expect(Object.keys(REF_SOURCES)).toHaveLength(98); // includes ops-tool, 18 section 10 sources (all secondary), 5 §7 sources (only aws-sqs-dlq is primary), 6 from the attribution audit, takacs-1962
    expect(GLOSSARY).toHaveLength(35);
    expect(REF_SYMPTOMS).toHaveLength(57); // includes 5 from §11.6, 5 from §10.8, 7 from §9.10
  });

  it('число файлов = все коллекции + GLOSSARY + карта + INDEX (точно 617)', () => {
    const expected =
      REF_TERMS.length + GLOSSARY.length + REF_METRICS.length +
      REF_FORMULAS.length + REF_PRINCIPLES.length + Object.keys(REF_SOURCES).length +
      4 + // GLOSSARY-only sources (queueing-gh, law-sim, mit-6041, hayes-wheelwright)
      2; // maps/symptom-to-theory.md + INDEX.md
    expect(vault.size).toBe(expected);
    expect(vault.size).toBe(617); // one file per card and per source across all corpus sections; any card added or removed changes this number
  });

  it('фиксы аудита: sourceId без year в бенчмарке, линк core-источников, дедуп alias', () => {
    // m-oee: benchmark.sourceId without year — the attribution is NOT lost (an else-if mutant would give a line without a link)
    const oee = vault.get('metrics/flow/m-oee.md')!;
    expect(oee).toContain('[[oee-vorne]]');
    // core-mm1: the queueing-gh source is now a wiki-link to a file, not plain text
    const mm1 = vault.get('glossary/core-mm1.md')!;
    expect(mm1).toContain('[[queueing-gh]]');
    expect(vault.has('sources/queueing-gh.md')).toBe(true);
    // t-sli-slo-sla: en===ru — a single alias, no duplicate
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
    expect(byDir.get('sources')).toBe(Object.keys(REF_SOURCES).length + 4); // +4 GLOSSARY-only sources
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
    // sanity: there really are many links (related/refs/sources), not "nothing to check"
    expect(checked).toBeGreaterThan(300);
  });

  it('все related/refs/sources данных дали wiki-link в своих файлах', () => {
    // end-to-end spot check: every symptom ref is present as a link in the map
    const map = vault.get('maps/symptom-to-theory.md')!;
    for (const s of REF_SYMPTOMS) {
      expect(map).toContain(`## ${s.symptom}`);
      for (const rid of s.refs) {
        // file name = id (REF_*) or core-<id> (GLOSSARY)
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
      // title: "..." — double quotes, inner ones escaped
      expect(title!, `${rel}: title не в кавычках`).toMatch(/^title: ".*"$/);
      const inner = title!.slice('title: "'.length, -1);
      expect(inner.replace(/\\["\\]/g, ''), `${rel}: неэкранированная кавычка в title`).not.toContain('"');

      const type = fm.find((l) => l.startsWith('type: '));
      expect(type, `${rel}: нет type`).toBeTruthy();
      expect(type!).toMatch(/^type: [a-z-]+$/);

      const tagsIdx = fm.indexOf('tags:');
      expect(tagsIdx, `${rel}: нет tags`).toBeGreaterThanOrEqual(0);
      expect(fm[tagsIdx + 1], `${rel}: пустые tags`).toMatch(/^ {2}- \S/);
      // a new group without an entry in *_GROUP_TAG used to produce the tag "undefined" — the tsx export does not type-check
      for (const l of fm.slice(tagsIdx + 1)) {
        if (!l.startsWith('  - ')) break;
        expect(l, `${rel}: тег без маппинга группы`).toMatch(/^ {2}- [a-z][a-z0-9-]*(\/[a-z0-9-]+)+$/);
      }

      // every frontmatter line is a key or a list item (no bare lines)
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
 * LOCK: THE VAULT ON DISK DOES NOT LAG BEHIND THE CARDS.
 *
 * The measurement the lock was written for: the disk held 531 files against 540
 * from `buildVault()`, and SEVEN formulas were in their pre-correction wording —
 * including "the LP optimum is always at a vertex" and the short form of SE(CV),
 * both already fixed in the cards. Fixes reached the code and did not reach the
 * person who reads the vault.
 *
 * Why earlier tests missed it: they all ran `buildVault()` IN MEMORY and never
 * looked at the disk. A file forgotten during a rebuild did not exist for them.
 *
 * Line endings are normalized on purpose: the repository has `core.autocrlf=true`
 * and no `.gitattributes`, so after a fresh checkout the vault files arrive with
 * CRLF while the generator writes LF. The lock guards CONTENT, not line endings.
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
