import { REF_TERMS } from './terms.js';
import { REF_METRICS } from './metrics.js';
import { REF_FORMULAS } from './formulas.js';
import { REF_PRINCIPLES } from './principles.js';
import { REF_SYMPTOMS } from './symptoms.js';
import { REF_SOURCES } from './ref-sources.js';
import {
  METRIC_CATEGORY_LABEL,
  TERM_GROUP_LABEL,
  PRINCIPLE_GROUP_LABEL,
  type MetricCategory,
  type TermGroup,
  type PrincipleGroup,
  type RefBenchmark,
  type RefSource,
} from './types.js';
import {
  GLOSSARY,
  SOURCES as GLOSSARY_SOURCES,
  APPROACH_LABEL,
  BUSINESS_LABEL,
} from '../glossary.js';

/**
 * Генератор Obsidian-vault из справочника (Ф17 → экспорт).
 * ИНВАРИАНТ: контент — ТОЛЬКО перекладка данных packages/tasks/src/reference/*
 * (+ старый GLOSSARY) в markdown; ничего не сочиняется.
 * buildVault() — чистая функция без FS: Map<relPath, content> (relPath — POSIX).
 */

// ── Маппинг групп/категорий → root/layer теги Obsidian ────────────────────
export const TERM_GROUP_TAG: Record<TermGroup, string> = {
  flow: 'ops/flow',
  cybernetics: 'ops/cybernetics',
  'decision-economics': 'ops/economics',
  people: 'ops/incentives',
  org: 'ops/org-design',
  'process-language': 'ops/process-notation',
  measurement: 'ops/measurement',
  'process-mining': 'ops/process-mining',
  simulation: 'ops/simulation',
  lean: 'ops/lean',
  reliability: 'ops/reliability',
  // Ф46 — раздел 6 корпуса
  spc: 'ops/spc',
  inventory: 'ops/inventory',
  optimization: 'ops/optimization',
  toc: 'ops/toc',
  finance: 'ops/finance',
  crossdisc: 'ops/crossdisc',
  // Ф52 — раздел 7 корпуса (механики движка, у которых карточек не было)
  discipline: 'ops/queue-discipline',
  distsys: 'ops/distributed-systems',
  stochastic: 'ops/stochastic-processes',
  delay: 'ops/delay-node',
  // С2 (06.11) — раздел 9 корпуса: механизмы инструмента
  mechanisms: 'ops/tool-mechanisms',
  // П2 (22.11) — раздел 11 корпуса: механики процесса П2
  process: 'ops/process-mechanisms',
};

export const METRIC_CATEGORY_TAG: Record<MetricCategory, string> = {
  flow: 'ops/flow',
  queue: 'ops/queueing',
  quality: 'ops/quality',
  reliability: 'ops/reliability',
  'supply-chain': 'ops/supply-chain',
  forecasting: 'ops/forecasting',
  economics: 'ops/economics',
  customer: 'ops/service',
  'process-mining': 'ops/process-mining',
  dora: 'ops/dora',
  // Ф46 — раздел 6 корпуса
  toc: 'ops/toc',
  optimization: 'ops/optimization',
};

export const PRINCIPLE_GROUP_TAG: Record<PrincipleGroup, string> = {
  'factory-physics': 'ops/flow',
  goldratt: 'ops/toc',
  reinertsen: 'ops/economics',
  deming: 'ops/variation',
  wheeler: 'ops/variation',
  ashby: 'ops/cybernetics',
  'goodhart-campbell': 'ops/incentives',
  conway: 'ops/org-design',
  'team-topologies': 'ops/org-design',
  meadows: 'ops/systems',
  misc: 'ops/misc',
  // Ф46 — раздел 6 корпуса
  'lp-duality': 'ops/optimization',
  kaplan: 'ops/finance',
  'corporate-finance': 'ops/finance',
  crossdisc: 'ops/crossdisc',
  // С3 (06.11) — раздел 10 корпуса
  'problem-solving': 'ops/problem-solving',
  // С2 (06.11) — раздел 9 корпуса
  'tool-mechanisms': 'ops/tool-mechanisms',
  // П2 (22.11) — раздел 11 корпуса
  'process-mechanisms': 'ops/process-mechanisms',
};

// ── Резолвер id → путь файла (по ВСЕМ коллекциям + GLOSSARY + источники) ──
function buildPathById(): Map<string, string> {
  const m = new Map<string, string>();
  const put = (id: string, rel: string) => {
    if (m.has(id)) throw new Error(`дубль id при сборке vault: ${id}`);
    m.set(id, rel);
  };
  for (const t of REF_TERMS) put(t.id, `glossary/${t.id}.md`);
  for (const g of GLOSSARY) put(g.id, `glossary/core-${g.id}.md`);
  for (const x of REF_METRICS) put(x.id, `metrics/${x.category}/${x.id}.md`);
  for (const f of REF_FORMULAS) put(f.id, `formulas/${f.id}.md`);
  for (const p of REF_PRINCIPLES) put(p.id, `principles/${p.group}/${p.id}.md`);
  for (const sid of Object.keys(REF_SOURCES)) put(sid, `sources/${sid}.md`);
  // аудит: источники старого GLOSSARY, которых нет в REF_SOURCES (queueing-gh, law-sim,
  // mit-6041, hayes-wheelwright) — тоже файлы, чтобы ссылки core-* не были плейн-текстом
  for (const sid of Object.keys(GLOSSARY_SOURCES)) if (!m.has(sid)) put(sid, `sources/${sid}.md`);
  return m;
}

const fileBase = (rel: string): string => rel.split('/').pop()!.replace(/\.md$/, '');

// ── Markdown-хелперы ──────────────────────────────────────────────────────
/** Экранирование строки для двойных кавычек YAML. */
const yq = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function frontmatter(title: string, type: string, tags: string[], rawAliases: string[]): string {
  const aliases = [...new Set(rawAliases)]; // аудит: en===ru давал дубль alias внутри файла
  const lines = ['---', `title: ${yq(title)}`, `type: ${type}`, 'tags:'];
  for (const t of tags) lines.push(`  - ${t}`);
  if (aliases.length > 0) {
    lines.push('aliases:');
    for (const a of aliases) lines.push(`  - ${yq(a)}`);
  }
  lines.push('---');
  return lines.join('\n');
}

const VERIFY_LINE = '> [verify] — запись не сверена с первоисточником корпуса.';

/** Пара EN/RU без дубля, если совпадают. */
const enRu = (en: string, ru: string): string => (en === ru ? en : `${en} / ${ru}`);

function doc(fm: string, h1: string, body: Array<string | undefined | false>): string {
  // '' — намеренная пустая строка-разделитель; выбрасываем только undefined/false
  const rows = body.filter((x): x is string => typeof x === 'string');
  return `${fm}\n\n# ${h1}\n\n${rows.join('\n')}\n`;
}

// ── Сборка vault ──────────────────────────────────────────────────────────
export function buildVault(): Map<string, string> {
  const pathById = buildPathById();
  const link = (id: string): string => {
    const rel = pathById.get(id);
    if (!rel) throw new Error(`висячая ссылка при сборке vault: "${id}"`);
    return `[[${fileBase(rel)}]]`;
  };
  const links = (ids: string[] | undefined): string | undefined =>
    ids && ids.length > 0 ? ids.map(link).join(', ') : undefined;
  /** Источник старого GLOSSARY: wiki-link, если id есть в REF_SOURCES, иначе плейн-лейбл. */
  const glossarySource = (sid: string): string =>
    pathById.has(sid) ? link(sid) : (GLOSSARY_SOURCES[sid]?.label ?? sid);
  const benchmark = (b: RefBenchmark): string => {
    const parts = [b.value];
    // аудит: sourceId БЕЗ year терял атрибуцию (m-oee, m-toil) — каждый атом отдельно
    if (b.year !== undefined && b.sourceId) parts.push(`(${b.year}, ${link(b.sourceId)})`);
    else if (b.year !== undefined) parts.push(`(${b.year})`);
    else if (b.sourceId) parts.push(`(${link(b.sourceId)})`);
    if (b.contextDependent) parts.push('— контекстно-зависим');
    return parts.join(' ');
  };

  const vault = new Map<string, string>();
  const put = (rel: string, content: string) => {
    if (vault.has(rel)) throw new Error(`дубль пути в vault: ${rel}`);
    vault.set(rel, content);
  };

  // ── /glossary/ — термины EN↔RU ──────────────────────────────────────────
  for (const t of REF_TERMS) {
    const fm = frontmatter(enRu(t.en, t.ru), 'term', [TERM_GROUP_TAG[t.group], 'type/term'], [t.en, t.ru]);
    put(pathById.get(t.id)!, doc(fm, enRu(t.en, t.ru), [
      `**Определение:** ${t.definition}`,
      `**Группа:** ${TERM_GROUP_LABEL[t.group]}`,
      links(t.related) && `**Связано:** ${links(t.related)}`,
    ]));
  }

  // ── /glossary/core-* — старый GLOSSARY (чтобы ссылки не висели) ─────────
  for (const g of GLOSSARY) {
    const fm = frontmatter(g.term, 'core', ['ops/core', 'type/core'], [g.term]);
    put(pathById.get(g.id)!, doc(fm, g.term, [
      `**Определение:** ${g.definition}`,
      g.formula && `**Формула:** \`${g.formula}\``,
      `**Принцип:** ${g.principle}`,
      `**Подход:** ${APPROACH_LABEL[g.approach]}`,
      `**Типы бизнеса:** ${g.businessTypes.map((b) => BUSINESS_LABEL[b]).join('; ')}`,
      g.sources.length > 0 && `**Источники:** ${g.sources.map(glossarySource).join(', ')}`,
    ]));
  }

  // ── /metrics/<category>/ ────────────────────────────────────────────────
  for (const m of REF_METRICS) {
    const fm = frontmatter(enRu(m.en, m.ru), 'metric', [METRIC_CATEGORY_TAG[m.category], 'type/metric'], [m.en, m.ru]);
    put(pathById.get(m.id)!, doc(fm, enRu(m.en, m.ru), [
      `**Определение:** ${m.definition}`,
      m.unit && `**Единица:** ${m.unit}`,
      m.formula && `**Формула:** \`${m.formula}\``,
      m.benchmark && `**Бенчмарк:** ${benchmark(m.benchmark)}`,
      m.trap && `**Ловушка:** ${m.trap}`,
      `**Категория:** ${METRIC_CATEGORY_LABEL[m.category]}`,
      links(m.related) && `**Связано:** ${links(m.related)}`,
      links(m.sources) && `**Источники:** ${links(m.sources)}`,
      m.verify ? VERIFY_LINE : undefined,
    ]));
  }

  // ── /formulas/ ──────────────────────────────────────────────────────────
  for (const f of REF_FORMULAS) {
    const fm = frontmatter(enRu(f.en, f.ru), 'formula', ['ops/formulas', 'type/formula'], [f.en, f.ru]);
    put(pathById.get(f.id)!, doc(fm, enRu(f.en, f.ru), [
      `**Формула:** \`${f.formula}\``,
      '**Переменные:**',
      ...f.variables.map((v) => `- \`${v.sym}\` — ${v.meaning}`),
      f.conditions && `**Условия:** ${f.conditions}`,
      f.onViolation && `**При нарушении предпосылок:** ${f.onViolation}`,
      links(f.related) && `**Связано:** ${links(f.related)}`,
      links(f.sources) && `**Источники:** ${links(f.sources)}`,
      f.verify ? VERIFY_LINE : undefined,
    ]));
  }

  // ── /principles/<group>/ ────────────────────────────────────────────────
  for (const p of REF_PRINCIPLES) {
    const fm = frontmatter(enRu(p.en, p.ru), 'principle', [PRINCIPLE_GROUP_TAG[p.group], 'type/principle'], [p.en, p.ru]);
    put(pathById.get(p.id)!, doc(fm, enRu(p.en, p.ru), [
      `**Автор:** ${p.author}${p.year !== undefined ? ` (${p.year})` : ''}`,
      `**Формулировка:** ${p.statement}`,
      `**Смысл:** ${p.meaning}`,
      p.application && `**Применение:** ${p.application}`,
      `**Группа:** ${PRINCIPLE_GROUP_LABEL[p.group]}`,
      links(p.related) && `**Связано:** ${links(p.related)}`,
      links(p.sources) && `**Источники:** ${links(p.sources)}`,
      p.verify ? VERIFY_LINE : undefined,
    ]));
  }

  // ── /sources/ ───────────────────────────────────────────────────────────
  const ACCESS_LABEL: Record<NonNullable<RefSource['access']>, string> = {
    open: 'открытый доступ',
    paid: 'платный',
    partial: 'частично открытый',
  };
  for (const s of Object.values(REF_SOURCES)) {
    const fm = frontmatter(s.label, 'source', ['ops/sources', 'type/source'], []);
    put(pathById.get(s.id)!, doc(fm, s.label, [
      `**Библиография:** ${s.label}`,
      s.access && `**Доступ:** ${ACCESS_LABEL[s.access]}`,
      s.url && `**URL:** ${s.url}`,
      s.note && `**Заметка:** ${s.note}`,
    ]));
  }
  // источники только-GLOSSARY (нет в REF_SOURCES) — файлы из их лейблов, ничего не сочиняем
  for (const s of Object.values(GLOSSARY_SOURCES)) {
    if (REF_SOURCES[s.id]) continue;
    const fm = frontmatter(s.label, 'source', ['ops/sources', 'type/source'], []);
    put(pathById.get(s.id)!, doc(fm, s.label, [
      `**Библиография:** ${s.label}`,
      s.url && `**URL:** ${s.url}`,
      s.note && `**Заметка:** ${s.note}`,
    ]));
  }

  // ── /maps/symptom-to-theory.md ──────────────────────────────────────────
  {
    const fm = frontmatter('Symptom → Theory / Симптом → теория', 'map', ['ops/navigation', 'type/map'], []);
    const rows: string[] = [];
    for (const s of REF_SYMPTOMS) {
      rows.push(`## ${s.symptom}`);
      rows.push(`**Входы:** ${s.refs.map(link).join(', ')}`);
      if (s.hint) rows.push(`**Подсказка:** ${s.hint}`);
      rows.push('');
    }
    put('maps/symptom-to-theory.md', doc(fm, 'Симптом → теория', rows));
  }

  // ── INDEX.md ────────────────────────────────────────────────────────────
  {
    const fm = frontmatter('Справочник операционного архитектора — индекс', 'index', ['ops/navigation', 'type/index'], []);
    const metricByCat = REF_METRICS.reduce<Map<MetricCategory, number>>((acc, m) => acc.set(m.category, (acc.get(m.category) ?? 0) + 1), new Map());
    const principleByGroup = REF_PRINCIPLES.reduce<Map<PrincipleGroup, number>>((acc, p) => acc.set(p.group, (acc.get(p.group) ?? 0) + 1), new Map());
    const rows: string[] = [
      '> Сгенерировано из `packages/tasks/src/reference/*` (`pnpm --filter @ops/tasks export:obsidian`). Не редактировать руками.',
      '',
      `## Глоссарий — ${REF_TERMS.length} терминов EN↔RU + ${GLOSSARY.length} core-записей`,
      'Папка `glossary/`: термины (t-*) по группам и базовый глоссарий v1 (core-*).',
      '',
      `## Метрики — ${REF_METRICS.length}`,
      ...[...metricByCat.entries()].map(([c, n]) => `- \`metrics/${c}/\` — ${METRIC_CATEGORY_LABEL[c]} (${n})`),
      '',
      `## Формулы — ${REF_FORMULAS.length}`,
      'Папка `formulas/`: формульный лист (раздел 2 корпуса), строки формул дословно.',
      '',
      `## Принципы — ${REF_PRINCIPLES.length}`,
      ...[...principleByGroup.entries()].map(([g, n]) => `- \`principles/${g}/\` — ${PRINCIPLE_GROUP_LABEL[g]} (${n})`),
      '',
      `## Источники — ${Object.keys(REF_SOURCES).length}`,
      'Папка `sources/`: аннотированная библиография (раздел 5 корпуса).',
      '',
      `## Карты — симптом → теория (${REF_SYMPTOMS.length} симптомов)`,
      '- [[symptom-to-theory]] — главный рычаг pull-режима: от симптома к теории.',
    ];
    put('INDEX.md', doc(fm, 'Справочник операционного архитектора', rows));
  }

  return vault;
}
