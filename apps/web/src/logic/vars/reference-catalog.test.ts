import { describe, expect, it } from 'vitest';
import { GLOSSARY, REF_FORMULAS, REF_METRICS, REF_PRINCIPLES, REF_TERMS } from '@ops/tasks';
import {
  GENERIC_KEYS,
  KEY_EXCLUSIONS,
  REF_RECORDS,
  REFERENCE_GROUPS,
  REFERENCE_VARIABLE_SEEDS,
  aliasesOf,
  canonicalOf,
  collectNameKeys,
  groupIds,
  normalizeName,
  toVarId,
} from './reference-catalog.js';

const SNAPSHOT = JSON.stringify([REF_TERMS, REF_METRICS, REF_FORMULAS, REF_PRINCIPLES, GLOSSARY]);
const ALL_IDS = new Set(REF_RECORDS.map((r) => r.id));
const kindOf = (id: string) => REF_RECORDS.find((r) => r.id === id)!.kind;
const groupWith = (id: string) => REFERENCE_GROUPS.find((g) => g.canonical === id || g.aliases.includes(id));
const members = (id: string) => {
  const g = groupWith(id);
  return g ? [g.canonical, ...g.aliases].sort() : [];
};
const distinctSets = (exclusions: boolean) =>
  new Set(
    [...collectNameKeys({ exclusions }).values()].filter((s) => s.size > 1).map((s) => [...s].sort().join(' ')),
  ).size;

describe('справочник: вход', () => {
  it('513 записей, id уникальны; длины совпадают с замками obsidian.test.ts', () => {
    // те же числа, что в packages/tasks/src/reference/obsidian.test.ts (замок «размеры коллекций»)
    expect(REF_TERMS).toHaveLength(207); // П2 (22.11): +10 (раздел 11: механики процесса). С4 (06.11): +t-findings-money; С1 (06.11): +рейс; С2 (06.11): +11 (раздел 9: механизмы инструмента)
    expect(REF_METRICS).toHaveLength(104);
    expect(REF_FORMULAS).toHaveLength(71); // П2 (22.11): +4. С1: +ожидание рейса; С2: +f-psa, f-erlang-a, f-ps-sojourn
    expect(REF_PRINCIPLES).toHaveLength(96); // П2 (22.11): +4. С3 (06.11): +16 (раздел 10: ТРИЗ и методы); С2 (06.11): +6 (раздел 9)
    expect(GLOSSARY).toHaveLength(35);
    expect(REF_RECORDS).toHaveLength(513); // П2 (22.11): 495 + 10 + 4 + 4. С4: +1 (деньги на находках); С3: 458 + 16; С2: 474 + 11 + 3 + 6
    expect(ALL_IDS.size).toBe(513);
  });
});

describe('нормализация имён', () => {
  it('регистр, ё→е, скобки, апостроф, дефис/слэш, артикли', () => {
    expect(normalizeName('WIP (Work in Process)')).toBe('wip');
    expect(normalizeName('Незавершённое производство')).toBe('незавершенное производство');
    expect(normalizeName("Little's Law")).toBe('littles law');
    expect(normalizeName('Drum-Buffer-Rope (DBR)')).toBe('drum buffer rope');
    expect(normalizeName('Cp / Cpk (Process Capability)')).toBe('cp cpk');
    expect(normalizeName('The Goal')).toBe('goal');
    expect(normalizeName('(только скобки)')).toBe('');
  });
});

describe('число групп: сверка с аудитом §4.4 (61)', () => {
  it('«как в аудите» (различные множества записей с общим именем, без исключений) = 61', () => {
    expect(distinctSets(false)).toBe(61);
  });

  it('ФАКТ после union-find: 50 групп (61 → 50 — транзитивное слияние; исключения число не меняют)', () => {
    // Расхождение с 61: аудит считал каждое РАЗЛИЧНОЕ множество записей с общим именем.
    // Одна величина даёт несколько множеств разного состава (по EN и по RU):
    // {t-arl,m-arl} и {t-arl,m-arl,f-arl-shewhart}; {t-allowable-range,m-allowable-range}
    // и {t-allowable-range,f-rhs-range} и т. п. union-find сливает их: 50.
    // Исключения: GENERIC_KEYS снимает множество «law» (61 → 60 множеств), а группа из
    // 5 записей (4 закона + f-utilization-law) превращается в {f-utilization-law,
    // p-law-of-utilization} — групп по-прежнему 50; KEY_EXCLUSIONS выводит
    // m-throughput-money из группы TH, не меняя число групп.
    expect(groupIds({ exclusions: false })).toHaveLength(50);
    expect(distinctSets(true)).toBe(60);
    expect(REFERENCE_GROUPS).toHaveLength(50);
    expect(REFERENCE_GROUPS.filter((g) => g.kind === 'variable')).toHaveLength(43);
    expect(REFERENCE_GROUPS.filter((g) => g.kind === 'concept')).toHaveLength(7);
    // 119 записей в группах без исключений − 3 закона − m-throughput-money = 115
    expect(groupIds({ exclusions: false }).flat()).toHaveLength(119);
    expect(REFERENCE_GROUPS.flatMap((g) => [g.canonical, ...g.aliases])).toHaveLength(115);
  });
});

describe('инварианты групп', () => {
  it('у каждой группы ровно одна каноническая, её нет среди алиасов, алиасов ≥ 1', () => {
    for (const g of REFERENCE_GROUPS) {
      expect(g.aliases.length).toBeGreaterThan(0);
      expect(g.aliases).not.toContain(g.canonical);
      expect(new Set(g.aliases).size).toBe(g.aliases.length);
    }
  });

  it('все id групп существуют в справочнике', () => {
    for (const g of REFERENCE_GROUPS) for (const id of [g.canonical, ...g.aliases]) expect(ALL_IDS.has(id), id).toBe(true);
  });

  it('ни один id не входит в две группы', () => {
    const all = REFERENCE_GROUPS.flatMap((g) => [g.canonical, ...g.aliases]);
    expect(new Set(all).size).toBe(all.length);
  });

  it('каноническая — по приоритету metric > formula > term > principle > core, при равенстве — меньший id', () => {
    const P = ['metric', 'formula', 'term', 'principle', 'core'];
    for (const g of REFERENCE_GROUPS) {
      const ids = [g.canonical, ...g.aliases];
      const best = Math.min(...ids.map((id) => P.indexOf(kindOf(id))));
      const tied = ids.filter((id) => P.indexOf(kindOf(id)) === best).sort();
      expect(g.canonical, ids.join(',')).toBe(tied[0]);
    }
  });

  it('kind: variable ⇔ в группе есть метрика или формула', () => {
    for (const g of REFERENCE_GROUPS) {
      const q = [g.canonical, ...g.aliases].some((id) => ['metric', 'formula'].includes(kindOf(id)));
      expect(g.kind).toBe(q ? 'variable' : 'concept');
    }
  });

  it('в группе нет двух метрик с разными единицами (одна величина — одна единица)', () => {
    for (const g of REFERENCE_GROUPS) {
      const units = new Set(
        [g.canonical, ...g.aliases]
          .map((id) => REF_RECORDS.find((r) => r.id === id)!)
          .filter((r) => r.kind === 'metric' && r.unit)
          .map((r) => r.unit),
      );
      expect(units.size, g.canonical).toBeLessThanOrEqual(1);
    }
  });

  it('canonicalOf идемпотентна; вне групп — сам id; aliasesOf согласована', () => {
    for (const id of ALL_IDS) {
      const c = canonicalOf(id);
      expect(canonicalOf(c)).toBe(c);
      expect(aliasesOf(id)).toEqual(aliasesOf(c));
      if (!groupWith(id)) {
        expect(c).toBe(id);
        expect(aliasesOf(id)).toEqual([]);
      }
    }
    expect(canonicalOf('нет-такого')).toBe('нет-такого');
  });
});

describe('примеры аудита', () => {
  it('закон Литтла: core:little, f-little, p-littles-law, t-littles-law — одна группа', () => {
    expect(members('f-little')).toEqual(['core:little', 'f-little', 'p-littles-law', 't-littles-law']);
    expect(canonicalOf('core:little')).toBe('f-little');
  });
  it('WIP: core:wip, t-wip, m-wip → m-wip', () => {
    expect(members('m-wip')).toEqual(['core:wip', 'm-wip', 't-wip']);
    expect(canonicalOf('t-wip')).toBe('m-wip');
  });
  it('MASE: core:mase, f-mase, m-mase → m-mase (метрика выше формулы)', () => {
    expect(members('m-mase')).toEqual(['core:mase', 'f-mase', 'm-mase']);
    expect(canonicalOf('f-mase')).toBe('m-mase');
  });
  it('OEE: core:oee, m-oee → m-oee', () => {
    expect(members('m-oee')).toEqual(['core:oee', 'm-oee']);
    expect(canonicalOf('core:oee')).toBe('m-oee');
  });
  it('остальные из аудита', () => {
    expect(members('m-rework-rate')).toEqual(['m-rework-rate', 'm-rework-rate-logs']);
    expect(members('core:safety-stock')).toEqual(['core:safety-stock', 'f-safety-stock', 't-safety-stock-term']);
    expect(members('core:five-steps')).toEqual(['core:five-steps', 'p-five-focusing-steps']);
    expect(members('core:dbr')).toEqual(['core:dbr', 'p-drum-buffer-rope', 't-drum-buffer-rope']);
    expect(members('core:throughput-accounting')).toEqual(['core:throughput-accounting', 'f-throughput-accounting', 'p-throughput-accounting']);
    expect(members('m-error-budget')).toEqual(['f-error-budget', 'm-error-budget', 't-error-budget']);
    expect(members('f-payback')).toEqual(['f-payback', 'm-payback-period', 't-payback-term']);
    expect(members('core:takt')).toEqual(['core:takt', 'm-takt-time', 't-takt-time']);
    expect(members('core:cod')).toEqual(['core:cod', 'm-cost-of-delay', 't-cost-of-delay']);
    expect(members('core:cpk')).toEqual(['core:cpk', 'm-cp-cpk']);
  });
  it('транзитивность: m-allowable-range и f-rhs-range связаны ТОЛЬКО через t-allowable-range', () => {
    const keys = collectNameKeys();
    const direct = [...keys.values()].some((s) => s.has('m-allowable-range') && s.has('f-rhs-range'));
    expect(direct).toBe(false);
    expect(members('f-rhs-range')).toEqual(['f-rhs-range', 'm-allowable-range', 't-allowable-range']);
  });
  it('«Приведённая стоимость» (reduced cost) и «Чистая приведённая стоимость» (NPV) НЕ склеены', () => {
    expect(normalizeName('Приведённая стоимость')).not.toBe(normalizeName('Чистая приведённая стоимость'));
    expect(members('t-reduced-cost')).toEqual(['f-reduced-cost', 'm-reduced-cost', 't-reduced-cost']);
    expect(members('t-reduced-cost')).not.toContain('f-npv');
    expect(canonicalOf('f-npv')).toBe('f-npv');
  });
});

describe('исключения против ложной склейки', () => {
  it('родовое «law»: 4 закона Factory Physics не склеены между собой', () => {
    expect(GENERIC_KEYS.has('law')).toBe(true);
    const laws = ['p-variability-buffering-law', 'p-law-of-capacity', 'p-law-of-conservation-of-material'];
    for (const id of laws) expect(canonicalOf(id)).toBe(id);
    expect(members('p-law-of-utilization')).toEqual(['f-utilization-law', 'p-law-of-utilization']);
    // без исключений они слиплись бы в одну группу
    const raw = groupIds({ exclusions: false }).find((g) => g.includes('p-law-of-capacity'))!;
    expect(raw).toEqual(expect.arrayContaining([...laws, 'p-law-of-utilization', 'f-utilization-law']));
  });
  it('m-throughput-money ($/time) не склеен с TH (units/time)', () => {
    expect(KEY_EXCLUSIONS['m-throughput-money']!.keys).toEqual(['throughput']);
    expect(canonicalOf('m-throughput-money')).toBe('m-throughput-money');
    expect(members('m-throughput')).toEqual(['core:throughput', 'm-throughput', 't-throughput']);
  });
});

describe('REFERENCE_VARIABLE_SEEDS', () => {
  const seeds = REFERENCE_VARIABLE_SEEDS();
  const rec = (id: string) => REF_RECORDS.find((r) => r.id === id)!;

  it('счётчики: 164 паспорта, у 97 есть единица', () => {
    expect(seeds).toHaveLength(164); // П2 (22.11): +4 формулы раздела 11 (без единицы). С1: +f-batch-trip-wait; С2: +f-psa, f-erlang-a, f-ps-sojourn (формулы без единицы)
    expect(seeds.filter((s) => s.unit !== '')).toHaveLength(97);
  });

  it('по одной на каждую variable-группу и на каждую метрику/формулу вне групп; concept — нет', () => {
    const expected = new Set<string>();
    for (const r of REF_RECORDS) if (r.kind === 'metric' || r.kind === 'formula') expected.add(canonicalOf(r.id));
    expect(new Set(seeds.map((s) => s.source))).toEqual(expected);
    for (const g of REFERENCE_GROUPS.filter((x) => x.kind === 'concept'))
      expect(seeds.some((s) => s.source === g.canonical)).toBe(false);
  });

  it('id — из канонической, [a-z0-9_], уникальны', () => {
    for (const s of seeds) {
      expect(s.id).toMatch(/^[a-z0-9_]+$/);
      expect(s.id).toBe(toVarId(s.source));
      expect(canonicalOf(s.source)).toBe(s.source);
    }
    expect(new Set(seeds.map((s) => s.id)).size).toBe(seeds.length);
    expect(toVarId('core:mase')).toBe('core_mase');
    expect(toVarId('m-cp-cpk')).toBe('m_cp_cpk');
  });

  it('единица и смысл — ДОСЛОВНО из справочника; нет единицы — пусто и пометка', () => {
    for (const s of seeds) {
      const c = rec(s.source);
      expect(s.unit).toBe(c.unit ?? '');
      if (s.unit === '') expect(s.notes).toContain('единицы в справочнике нет — указать');
      const from = s.meaningFrom ?? s.source;
      if (s.meaning !== '') expect(s.meaning).toBe(rec(from).definition);
      else expect(s.notes).toContain('определения в справочнике нет — смысл пишет владелец');
      expect(s.scope).toBe('system');
      expect(s.notes).toContain('scope=system по умолчанию — уточнить');
      expect(s.kind).toBe('input');
      expect(s.aliases).toEqual(aliasesOf(s.source));
    }
    const wip = seeds.find((s) => s.source === 'm-wip')!;
    expect(wip.name).toBe('Незавершённое производство');
    expect(wip.aliases).toEqual(['core:wip', 't-wip']);
    expect(wip.unit).toBe(REF_METRICS.find((m) => m.id === 'm-wip')!.unit);
  });

  it('справочник не изменён вызовами каталога', () => {
    REFERENCE_VARIABLE_SEEDS();
    for (const id of ALL_IDS) aliasesOf(id);
    expect(JSON.stringify([REF_TERMS, REF_METRICS, REF_FORMULAS, REF_PRINCIPLES, GLOSSARY])).toBe(SNAPSHOT);
  });
});
