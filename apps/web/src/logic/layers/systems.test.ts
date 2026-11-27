/** Фаза 10: слой «Системы» — DoD «ручной перенос между критичными системами — находка». */
import { describe, it, expect } from 'vitest';
import { DEFAULT_LAYERS_CONFIG } from './config.js';
import { DEFAULT_ECONOMICS } from '../economics.js';
import { SANDBOX_SINK, type SandboxNet } from '../sandbox.js';
import type { LayerInput, LayerValues } from './types.js';
import { layerById } from './registry.js';
import { exportLayers, importLayers, importLayersReport } from './system.js';
import { layerKey } from './types.js';
import {
  systemFindings, systemsZone, systemsSummary, putSystemsItem, systemsFromValues, systemsFromValuesReport,
  type SystemPassport, type SystemInterface,
} from './systems.js';

const SYS: SystemPassport[] = [
  { id: 'crm', name: 'CRM', owner: 'продажи', criticality: 'high', costPerYear: 12000, lifetimeYears: 3 },
  { id: 'acc', name: 'Учёт', owner: 'бухгалтерия', criticality: 'high' },
  { id: 'sheet', name: 'Таблица', owner: 'склад', criticality: 'low' },
];
const IF: SystemInterface[] = [
  { id: 'i1', from: 'crm', to: 'acc', method: 'manual', node: 'S2', data: 'реквизиты счёта' },
  { id: 'i2', from: 'crm', to: 'sheet', method: 'chat', node: 'S1' },
  { id: 'i3', from: 'acc', to: 'crm', method: 'api' },
];
const net: SandboxNet = {
  source: { lambda: 0.5, cv: 1 },
  stations: ['S1', 'S2', 'S3'].map((id, i, a) => ({ id, serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: a[i + 1] ?? SANDBOX_SINK, prob: 1 }] })),
};

function valuesOf(): LayerValues {
  let v: LayerValues = {};
  for (const s of SYS) v = putSystemsItem(v, 'sys', 'system', s);
  for (const i of IF) v = putSystemsItem(v, 'sys', 'iface', i);
  return v;
}
const input = (values: LayerValues): LayerInput => ({
  systemId: 'sys', net, stations: null, bottleneckId: null, window: null,
  economics: DEFAULT_ECONOMICS, values, config: DEFAULT_LAYERS_CONFIG,
});

describe('Ф10: слой «Системы»', () => {
  it('DoD: ручной перенос между двумя критичными — красная находка; с некритичной — предупреждение; API — ничего', () => {
    const f = systemFindings(SYS, IF);
    expect(f).toEqual([
      { ifaceId: 'i1', node: 'S2', severity: 'red', text: 'ручной перенос «CRM» → «Учёт» (реквизиты счёта) — между двумя КРИТИЧНЫМИ системами: ошибка переноса бьёт по обеим' },
      { ifaceId: 'i2', node: 'S1', severity: 'warn', text: 'чат «CRM» → «Таблица»' },
    ]);
  });

  it('узел, где переносят руками между критичными, — красный; сводка считает', () => {
    const inp = input(valuesOf());
    expect(['S1', 'S2', 'S3'].map((id) => systemsZone(inp, id))).toEqual(['warn', 'red', 'ok']);
    expect(systemsSummary(inp).map((x) => x.value)).toEqual(['3 (критичных 2)', '1', '1']);
    expect(layerById('systems')?.status).toBe('active');
  });

  it('паспорта едут в выгрузку/импорт слоёв; мусор — громко', () => {
    const v = valuesOf();
    const back = importLayers(exportLayers(v, 'sys'), 'sys');
    expect(systemsFromValues(back, 'sys')).toEqual({ systems: [...SYS].sort((a, b) => (a.id < b.id ? -1 : 1)), ifaces: IF });
    expect(() => putSystemsItem({}, 'sys', 'system', { ...SYS[0]!, criticality: 'очень' as never })).toThrow(/критичность/);
    expect(() => putSystemsItem({}, 'sys', 'iface', { ...IF[0]!, method: 'почта' as never })).toThrow(/способ/);
    expect(() => putSystemsItem({}, 'sys', 'iface', { ...IF[0]!, to: 'crm' })).toThrow(/сама в себя/);
    expect(() => systemFindings(SYS, [{ id: 'x', from: 'crm', to: 'нет', method: 'manual' }])).toThrow(/не описана/);
  });
});

describe('ревью Ф10: битые данные «Систем» не роняют экран; без данных слой нейтрален', () => {
  it('интерфейс на неописанную систему — зона «нет», ошибка в сводке', () => {
    const v = putSystemsItem({}, 'sys', 'iface', { id: 'x', from: 'A', to: 'B', method: 'chat', node: 'S1' });
    const inp = input(v);
    expect(systemsZone(inp, 'S1')).toBe('none');
    expect(systemsSummary(inp)[0]!.value).toMatch(/не описана/);
  });

  it('решение 29.09: по умолчанию «Системы» ВКЛ; без данных — серый («нет данных») на каждой станции', async () => {
    const { useSandboxStore } = await import('../../sandbox-store.js');
    useSandboxStore.getState().reset();
    expect(useSandboxStore.getState().layersOn.systems).toBe(true);
    expect(useSandboxStore.getState().layersOn.finance).toBe(true);
    expect(['S1', 'S2', 'S3'].map((id) => systemsZone(input({}), id))).toEqual(['none', 'none', 'none']);
    expect(layerById('systems')!.hasData!(input({}))).toBe(false);
    expect(layerById('systems')!.hasData!(input(valuesOf()))).toBe(true);
  });
});

/** «Всё или ничего» → локально (01.10, docs/plans/rationale-local-refusals.md). */
describe('импорт слоёв и слой «Системы»: битая запись — отброшена она, остальное читается', () => {
  it('importLayersReport: неизвестный слой, не-объект узлов/полей, не-примитив — отброшены и названы; остальное принято', () => {
    const r = importLayersReport({
      people: { S1: { note: 'ok', bad: null as unknown as string, deep: { a: 1 } as unknown as string } },
      future: { S1: { x: 1 } },
      finance: 5,
      systems: { S2: 'не объект' },
    }, 'sys');
    expect(r.values).toEqual({ [layerKey('sys', 'people', 'S1')]: { note: 'ok' } });
    expect(r.dropped).toEqual([
      '«people/S1.bad»: значение не число/строка/да-нет',
      '«people/S1.deep»: значение не число/строка/да-нет',
      'неизвестный слой «future»',
      'слой «finance»: ожидался объект узлов',
      '«systems/S2»: ожидался объект полей',
    ]);
    expect(importLayers({ people: { S1: { note: 'ok', bad: null as unknown as string } } }, 'sys')).toEqual({ [layerKey('sys', 'people', 'S1')]: { note: 'ok' } });
    // нечитаемая структура — отказ целиком
    expect(() => importLayersReport([1, 2], 'sys')).toThrow(/ожидался объект/);
    expect(importLayersReport(undefined, 'sys')).toEqual({ values: {}, dropped: [] });
  });

  it('слой «Системы»: битая запись и интерфейс к неописанной системе — отброшены; остальные системы и находки — есть', () => {
    const k = layerKey('sys', 'systems', '@system');
    const v = { [k]: {
      'system:crm': JSON.stringify({ id: 'crm', name: 'CRM', criticality: 'high' }),
      'system:erp': JSON.stringify({ id: 'erp', name: 'ERP', criticality: 'high' }),
      'system:bad': JSON.stringify({ id: 'bad', name: 'B', criticality: 'critical' }),
      'iface:i1': JSON.stringify({ id: 'i1', from: 'crm', to: 'erp', method: 'manual' }),
      'iface:i2': JSON.stringify({ id: 'i2', from: 'crm', to: 'nope', method: 'manual' }),
      'iface:i3': '{',
    } };
    const r = systemsFromValuesReport(v, 'sys');
    expect(r.systems.map((s) => s.id)).toEqual(['crm', 'erp']);
    expect(r.ifaces.map((i) => i.id)).toEqual(['i1']);
    expect(r.dropped).toEqual(['система «bad»: критичность — high | medium | low', 'iface:i3: битый JSON', 'интерфейс «i2»: система «nope» не описана']);
    const input = { values: v, systemId: 'sys', net: { stations: [] } } as unknown as LayerInput;
    const sum = systemsSummary(input);
    expect(sum[0]).toEqual({ label: '⚠ Не загружено записей: 3', value: 'система «bad»: критичность — high | medium | low; iface:i3: битый JSON; интерфейс «i2»: система «nope» не описана' });
    expect(sum.find((x) => x.label === 'Ручной перенос между критичными')!.value).toBe('1');
  });
});

describe('ревью 01.10: «Системы» — отброшенное не красит «норма»', () => {
  it('битая запись — станции «внимание»; без отброшенного — «норма»', () => {
    const k = layerKey('sys', 'systems', '@system');
    const ok = { 'system:crm': JSON.stringify({ id: 'crm', name: 'CRM', criticality: 'low' }) };
    const net = { stations: [{ id: 'S1' }] };
    expect(systemsZone({ values: { [k]: { ...ok, 'system:bad': '{' } }, systemId: 'sys', net } as unknown as LayerInput, 'S1')).toBe('warn');
    expect(systemsZone({ values: { [k]: ok }, systemId: 'sys', net } as unknown as LayerInput, 'S1')).toBe('ok');
  });
});

describe('ревью 01.10 (2-й раунд): похожее на секрет в тексте «не загружено» — скрыто', () => {
  it('ключ записи-токен в сводке «Систем» — «[скрыто]», токена нет', () => {
    const tok = ['gh', 'p_', 'Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6'].join('');
    const k = layerKey('sys', 'systems', '@system');
    const values = { [k]: { 'system:crm': JSON.stringify({ id: 'crm', name: 'CRM', criticality: 'low' }), [`system:${tok}`]: '{' } };
    const sum = systemsSummary({ values, systemId: 'sys', net: { stations: [] } } as unknown as LayerInput);
    expect(sum[0]!.label).toBe('⚠ Не загружено записей: 1');
    expect(sum[0]!.value).toContain('[скрыто]');
    expect(JSON.stringify(sum)).not.toContain(tok);
  });
});
