/**
 * STABILITY OF NODE AND EDGE ids — a record of the ACTUAL behaviour.
 *
 * Why. Layer characteristics are stored NEXT to the graph under the key
 * "system + layer + node/edge id" (`logic/layers/types.ts`, `layerKey`). Such a
 * key is honest exactly as far as the id is stable: if a node id
 * is reused and an edge id is an array index, layer values silently
 * stick to a FOREIGN node or edge.
 *
 * How to read the file. The code is NOT fixed here. Every `it` checks what exists
 * now:
 *   · "stable …" — a green lock: behaviour the design may rely on;
 *   · "UNSTABLE: …" — a defect record: the test is green WHILE the defect lives. When
 *     the defect is fixed, such a test must go red and be rewritten into
 *     a lock on the new behaviour.
 *
 * Items a–g are the sources of ids, one section each.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { CURATED, type Task, type Config } from '@ops/tasks';
import {
  SANDBOX_SINK,
  addStation, removeStation, addBranch, makeParallel, unmakeParallel, taskToSandboxNet, exportSandbox, importSandbox, validateSandbox,
  ensureEdgeKeys, settleEdgeKeys, hashableNet, toNetworkCfg,
  type SandboxNet,
} from './sandbox.js';
import { estimateFromLog, netFromEstimates } from './estimate-from-log.js';
import type { LogRecord } from './import-log.js';
import { buildGpiPatch, mergeGpiBuilds, idSurvivesGpi } from './export-gpi.js';
import { sandboxLayout } from '../components/SandboxPanel.js';
import { useSandboxStore } from '../sandbox-store.js';
import { simulate } from '@ops/core';
import { nodeIds, parseEdgeTargetId, targetLabel } from './layers/system.js';
import { netRelations, targetsOfScope } from './vars/relations.js';

/* ───────────── helpers ───────────── */

/**
 * A deterministic log: a node has `n` records, served in turn without
 * contention. The numbers do not matter — the node names and their order by volume do.
 */
function logOf(nodes: Array<{ node: string; n: number; service: number }>): LogRecord[] {
  const out: LogRecord[] = [];
  for (const { node, n, service } of nodes) {
    for (let k = 0; k < n; k++) {
      const arrival = k * 10 + (k % 3);
      const start = arrival + 0.5;
      const svc = service * (1 + (k % 4) * 0.1);
      const end = start + svc;
      out.push({ node, arrival, start, end, service: svc, lead: end - arrival, censored: false });
    }
  }
  return out;
}

const netFromLog = (recs: LogRecord[]): SandboxNet =>
  netFromEstimates(estimateFromLog(recs, { seed: 11, bootstrapResamples: 50 })).net;

const ids = (net: SandboxNet): string[] => net.stations.map((s) => s.id);

const cfgOf = (t: Task, pick: 'min' | 'max'): Config => ({
  servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers[pick]])),
  buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer![pick]])),
});

/** Chain S1 → S2 → S3 → SINK. */
function chain3(): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1, route: 'S1' },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 1 }] },
      { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
}

/** Fork: S1 → {S2: 0.5, S3: 0.5}, both → SINK. */
function fork3(): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1, route: 'S1' },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0.5 }, { to: 'S3', prob: 0.5 }] },
      { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
}

/** Edge keys: "from→to[classes]" → key. */
function keysOf(net: SandboxNet): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of [...net.stations, ...(net.transits ?? []), ...(net.joins ?? [])]) {
    for (const e of h.out) out[`${h.id}→${e.to}${e.classes ? `[${e.classes.join(',')}]` : ''}`] = e.key!;
  }
  return out;
}

/** The network as the application sees it: the store issues keys on load. */
const keyedNet = (net: SandboxNet): SandboxNet => ensureEdgeKeys(net);

/** canvas edge id → "from→to" (what the edge actually means). */
function edgeMeaning(net: SandboxNet): Record<string, string> {
  const { edges } = sandboxLayout(net, null, {});
  return Object.fromEntries(edges.map((e) => [e.id, `${e.source}→${e.target}`]));
}

/* ───────────── a) log import → network ───────────── */

describe('a) импорт лога: id станции = имя узла лога, обрезанное до 24 символов', () => {
  const base = [
    { node: 'Приёмка', n: 40, service: 1 },
    { node: 'Сборка', n: 30, service: 2 },
    { node: 'Отгрузка', n: 20, service: 1.5 },
  ];

  it('стабилен: повторный импорт того же лога даёт те же id, рёбра и вход', () => {
    const a = netFromLog(logOf(base));
    const b = netFromLog(logOf(base));
    expect(ids(a)).toEqual(['Приёмка', 'Сборка', 'Отгрузка']);
    expect(ids(b)).toEqual(ids(a));
    expect(b.stations.map((s) => s.out)).toEqual(a.stations.map((s) => s.out));
    expect(b.source.route).toBe(a.source.route);
  });

  it('стабилен: добавленная стадия не меняет id прежних стадий', () => {
    const before = netFromLog(logOf(base));
    const after = netFromLog(logOf([...base, { node: 'Контроль', n: 10, service: 1 }]));
    for (const id of ids(before)) expect(ids(after)).toContain(id);
    expect(ids(after)).toContain('Контроль');
  });

  it('ФАКТ (R8, фаза 9 — экран сопоставления): стадия с бо́льшим объёмом перестраивает цепочку — меняются рёбра и вход источника', () => {
    const before = netFromLog(logOf(base));
    const after = netFromLog(logOf([...base, { node: 'Звонок', n: 60, service: 0.5 }]));
    // the ids of the previous stages are the same…
    for (const id of ids(before)) expect(ids(after)).toContain(id);
    // …but the chain order is by volume, so the new stage goes to the head
    expect(before.source.route).toBe('Приёмка');
    expect(after.source.route).toBe('Звонок');
    // the head of the chain is new: the edge from SRC to the old head vanished, an edge from the new stage to it appeared
    const outOf = (n: SandboxNet, id: string): string[] => n.stations.find((s) => s.id === id)!.out.map((e) => e.to);
    expect(outOf(after, 'Звонок')).toEqual(['Приёмка']);
  });

  it('ФАКТ (R8, фаза 9): переименование узла в логе = новый id (значения слоя старого имени осиротеют)', () => {
    const a = netFromLog(logOf(base));
    const b = netFromLog(logOf(base.map((x) => (x.node === 'Сборка' ? { ...x, node: 'Сборка изделий' } : x))));
    expect(ids(a)).toContain('Сборка');
    expect(ids(b)).not.toContain('Сборка');
    expect(ids(b)).toContain('Сборка изделий');
  });

  it('замок R7: два имени с общими первыми 24 символами → два id, сеть валидна, переименование названо', () => {
    const prefix = 'Обработка заявки клиента'; // exactly 24 characters
    expect(prefix.length).toBe(24);
    const logs = [
      { node: `${prefix} — первичная`, n: 30, service: 1 },
      { node: `${prefix} — повторная`, n: 20, service: 1 },
    ];
    const res = netFromEstimates(estimateFromLog(logOf(logs), { seed: 11, bootstrapResamples: 50 }));
    // the suffix is by the FULL name (lexicographic), not by volume
    expect(ids(res.net)).toEqual([prefix, `${prefix.slice(0, 22)}_2`]);
    expect(ids(res.net).every((id) => id.length <= 24)).toBe(true);
    expect(validateSandbox(res.net).filter((i) => i.severity === 'error')).toEqual([]);
    expect(res.assumptions.some((a) => a.includes(`${prefix} — повторная`) && a.includes(`${prefix.slice(0, 22)}_2`))).toBe(true);
    // the volumes swapped — the ids are the same (they do not depend on chain order)
    const swapped = netFromLog(logOf([{ ...logs[0]!, n: 20 }, { ...logs[1]!, n: 30 }]));
    expect([...ids(swapped)].sort()).toEqual([...ids(res.net)].sort());
    const byName = (n: SandboxNet): Record<string, string> =>
      Object.fromEntries(n.provenance!.stations.map((p) => [p.logNode, p.id]));
    expect(byName(swapped)).toEqual(byName(res.net));
  });

  it('замок R7: суффикс не совпадает с уже занятым id другого имени', () => {
    const prefix = 'Обработка заявки клиента';
    const net = netFromLog(logOf([
      { node: `${prefix} — А`, n: 30, service: 1 },
      { node: `${prefix} — Б`, n: 20, service: 1 },
      { node: `${prefix.slice(0, 22)}_2`, n: 10, service: 1 }, // имя, совпадающее с суффиксом
    ]));
    expect(new Set(ids(net)).size).toBe(3);
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('факт: id из лога (кириллица, пробелы) не переживает GPI без искажения', () => {
    const net = netFromLog(logOf(base));
    expect(ids(net).every((id) => idSurvivesGpi(id))).toBe(false);
  });
});

/* ───────────── b) task → network ───────────── */

describe('b) taskToSandboxNet: id станций = id станций задачи', () => {
  it('стабилен: id узлов всех курированных задач совпадают с задачей и не зависят от config', () => {
    for (const t of CURATED) {
      const lo = taskToSandboxNet(t, cfgOf(t, 'min'));
      const hi = taskToSandboxNet(t, cfgOf(t, 'max'));
      expect(ids(lo)).toEqual(t.stations.map((s) => s.id));
      expect(ids(hi)).toEqual(ids(lo));
      expect((hi.transits ?? []).map((x) => x.id)).toEqual((t.transits ?? []).map((x) => x.id));
      expect((hi.forks ?? []).map((x) => x.id)).toEqual((t.forks ?? []).map((x) => x.id));
      expect((hi.joins ?? []).map((x) => x.id)).toEqual((t.joins ?? []).map((x) => x.id));
      // the edges (targets and order) do not depend on config either
      expect(hi.stations.map((s) => s.out.map((e) => e.to))).toEqual(lo.stations.map((s) => s.out.map((e) => e.to)));
    }
  });

  it('факт: зарезервированный id задачи детерминированно переименовывается (DLQ → DLQ_1)', () => {
    const t0 = CURATED.find((t) => t.id === 't1-little-cafe')!;
    const old = t0.stations[0]!.id;
    const rn = (id: string): string => (id === old ? 'DLQ' : id);
    const t: Task = {
      ...t0,
      source: { ...t0.source, route: rn(t0.source.route) },
      stations: t0.stations.map((s) => ({ ...s, id: rn(s.id), out: s.out.map((e) => ({ ...e, to: rn(e.to) })) })),
    };
    const cfg: Config = {
      servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])),
      buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
    };
    const a = taskToSandboxNet(t, cfg);
    const b = taskToSandboxNet(t, cfg);
    expect(ids(a)[0]).toBe('DLQ_1');
    expect(ids(b)).toEqual(ids(a));
  });
});

/* ───────────── c) scenario copy ───────────── */

describe('c) сценарии: слот ScenarioCompare — снимок JSON.parse(JSON.stringify(net))', () => {
  it('стабилен: снимок сохраняет id узлов и порядок/цели рёбер', () => {
    const t = CURATED.find((x) => x.id === 't1-transit-leadtime')!;
    const net = taskToSandboxNet(t, cfgOf(t, 'min'));
    // exactly the same technique as in components/ScenarioCompare.tsx (addCurrent)
    const snap = JSON.parse(JSON.stringify(net)) as SandboxNet;
    expect(ids(snap)).toEqual(ids(net));
    expect((snap.transits ?? []).map((x) => x.id)).toEqual((net.transits ?? []).map((x) => x.id));
    expect(edgeMeaning(snap)).toEqual(edgeMeaning(net));
  });
});

/* ───────────── d) JSON export/import ───────────── */

describe('d) exportSandbox → importSandbox', () => {
  it('стабилен: круг сохраняет id станций, дорог, расщепителей, барьеров и рёбра', () => {
    for (const tid of ['t1-transit-leadtime', 't2-forkjoin-slowest', 't2-rework-loop', 't1-retry-capacity']) {
      const t = CURATED.find((x) => x.id === tid)!;
      const net = taskToSandboxNet(t, cfgOf(t, 'min'));
      const back = importSandbox(exportSandbox(net, {})).net;
      expect(ids(back)).toEqual(ids(net));
      expect((back.transits ?? []).map((x) => x.id)).toEqual((net.transits ?? []).map((x) => x.id));
      expect((back.forks ?? []).map((x) => x.id)).toEqual((net.forks ?? []).map((x) => x.id));
      expect((back.joins ?? []).map((x) => x.id)).toEqual((net.joins ?? []).map((x) => x.id));
      expect(edgeMeaning(back)).toEqual(edgeMeaning(net));
    }
  });

  it('замок R6: круг сохраняет ключи рёбер и счётчики id', () => {
    const net = addStation(removeStation(keyedNet(chain3()), 'S2'), 'S1');
    const back = importSandbox(exportSandbox(net, {})).net;
    expect(keysOf(back)).toEqual(keysOf(net));
    expect(back.idSeq).toBe(net.idSeq);
    expect(back.edgeSeq).toBe(net.edgeSeq);
    expect(addStation(back, null).stations.map((s) => s.id)).toContain('S5');
  });

  it('замок R6: мусор в ключе или счётчике и повтор ключа — громкая ошибка импорта', () => {
    const net = ensureEdgeKeys(chain3());
    const file = (patch: (n: Record<string, unknown>) => void): string => {
      const n = JSON.parse(JSON.stringify(net)) as Record<string, unknown>;
      patch(n);
      return JSON.stringify({ net: n, positions: {} });
    };
    type St = Array<{ out: Array<Record<string, unknown>> }>;
    expect(() => importSandbox(file((n) => { (n['stations'] as St)[0]!.out[0]!['key'] = 5; }))).toThrow(/key/);
    // a foreign string would coincide with the id of another canvas edge
    for (const bad of ['src-S1', 'S1-br0', 'e0', 'e01', 'e1 ']) {
      expect(() => importSandbox(file((n) => { (n['stations'] as St)[0]!.out[0]!['key'] = bad; }))).toThrow(/e<номер>/);
    }
    expect(() => importSandbox(file((n) => { (n['stations'] as St)[1]!.out[0]!['key'] = (n['stations'] as St)[0]!.out[0]!['key']; }))).toThrow(/повторяется/);
    // "all or nothing" → local: junk in a COUNTER is not a refusal, it is named; the counter is
    // RESTORED from the largest id in the file (otherwise a deleted id would be issued again); junk in a KEY and a repeated key are
    // still a refusal (the key carries the edge's values — integrity)
    for (const [name, v, want] of [['idSeq', -1, 3], ['edgeSeq', 1.5, 3], ['personSeq', '3', 3]] as const) {
      const r = importSandbox(file((n) => { n[name] = v; }));
      expect(r.warnings, name).toEqual([`net.${name}: net.${name} должен быть целым числом ≥ 0 — восстановлен по наибольшему id в файле: ${want}`]);
      expect(r.net[name as 'idSeq'], name).toBe(want);
    }
  });

  it('факт: импорт — allow-list; неизвестное поле ребра (будущий edgeId) и сети (будущие слои) ОТБРАСЫВАЕТСЯ', () => {
    const net = chain3();
    const withExtra = {
      ...net,
      layers: { 'S1': { cost: 5 } },
      stations: net.stations.map((s) => ({ ...s, out: s.out.map((e) => ({ ...e, edgeId: `e-${s.id}` })) })),
    };
    const back = importSandbox(JSON.stringify({ net: withExtra, positions: {} })).net as unknown as Record<string, unknown>;
    expect(back['layers']).toBeUndefined();
    const st = (back['stations'] as Array<{ out: Array<Record<string, unknown>> }>)[0]!;
    expect(st.out[0]!['edgeId']).toBeUndefined();
  });
});

/* ───────────── e) GPI ───────────── */

describe('e) GPI: патч и слияние по id станции', () => {
  it('стабилен: повторный экспорт даёт тот же патч; слияние по id обновляет, а не плодит узлы', () => {
    const net = chain3();
    const p1 = buildGpiPatch(net);
    const p2 = buildGpiPatch(net);
    expect(p2).toEqual(p1);
    expect(p1.builds.map((b) => b.id)).toEqual(['S1', 'S2', 'S3']);
    const first = mergeGpiBuilds([], p1);
    const second = mergeGpiBuilds(first.builds, p2);
    expect(second.added).toEqual([]);
    expect(second.updated).toEqual(['S1', 'S2', 'S3']);
    expect(second.builds).toHaveLength(3);
  });

  it('замок R9: удалили S2, добавили новую станцию — она S4 и в GPI добавляется, а не сливается в чужой узел', () => {
    const net = chain3();
    const gpi = mergeGpiBuilds([], buildGpiPatch(net)).builds.map((b) => (b.id === 'S2' ? { ...b, costMin: 900 } : b));
    const reborn = addStation(removeStation(net, 'S2'), null);
    expect(ids(reborn)).not.toContain('S2');
    expect(ids(reborn)).toContain('S4');
    const merged = mergeGpiBuilds(gpi, buildGpiPatch(reborn));
    expect(merged.updated).not.toContain('S2');
    expect(merged.added).toEqual(['S4']);
    expect(merged.builds.find((b) => b.id === 'S4')!['costMin']).not.toBe(900);
  });
});

/* ───────────── f) edges ───────────── */

describe('f) рёбра: собственный ключ `e<n>`; на холсте id ребра = ключ (R3)', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('факт: сеть без ключей (литерал, старая выгрузка) — на холсте прежний id `${узел}-out${индекс}`', () => {
    expect(Object.keys(edgeMeaning(fork3()))).toEqual(
      expect.arrayContaining(['src-S1', 'S1-out0', 'S1-out1', 'S2-out0', 'S3-out0']),
    );
  });

  it('замок R4: стор выдаёт ключи при загрузке; две загрузки одной сети — одни ключи; ключёванная сеть не меняется', () => {
    useSandboxStore.setState({ net: fork3() });
    useSandboxStore.getState().importJson(JSON.stringify({ net: fork3(), positions: {} }));
    const a = keysOf(useSandboxStore.getState().net);
    useSandboxStore.getState().importJson(JSON.stringify({ net: fork3(), positions: {} }));
    const b = keysOf(useSandboxStore.getState().net);
    expect(a).toEqual({ 'S1→S2': 'e1', 'S1→S3': 'e2', 'S2→SINK': 'e3', 'S3→SINK': 'e4' });
    expect(b).toEqual(a);
    const k = keyedNet(fork3());
    const again = ensureEdgeKeys(JSON.parse(JSON.stringify(k)) as SandboxNet);
    expect(again).toEqual(k);
    expect(edgeMeaning(k)).toEqual({ 'src-S1': 'SRC→S1', e1: 'S1→S2', e2: 'S1→S3', e3: 'S2→SINK', e4: 'S3→SINK' });
  });

  it('замок R3: removeEdge(S1, 0) — ключ ребра S1→S3 не переезжает, ключ удалённого не выдаётся снова', () => {
    useSandboxStore.getState().importJson(JSON.stringify({ net: fork3(), positions: {} }));
    const before = keysOf(useSandboxStore.getState().net);
    useSandboxStore.getState().removeEdge('S1', 0);
    const after = keysOf(useSandboxStore.getState().net);
    expect(after['S1→S3']).toBe(before['S1→S3']);
    expect(Object.values(after)).not.toContain(before['S1→S2']);
    useSandboxStore.getState().addEdge('S1');
    const added = useSandboxStore.getState().net.stations[0]!.out.at(-1)!.key!;
    expect(Object.values(before)).not.toContain(added);
  });

  it('замок R3: смена цели ребра (setEdge to) — новый ключ; смена доли — ключ тот же', () => {
    useSandboxStore.getState().importJson(JSON.stringify({ net: fork3(), positions: {} }));
    const k0 = useSandboxStore.getState().net.stations[0]!.out[0]!.key;
    useSandboxStore.getState().setEdge('S1', 0, { prob: 0.4 });
    expect(useSandboxStore.getState().net.stations[0]!.out[0]!.key).toBe(k0);
    useSandboxStore.getState().setEdge('S1', 0, { to: 'SINK' });
    const k1 = useSandboxStore.getState().net.stations[0]!.out[0]!.key;
    expect(k1).toBeDefined();
    expect(k1).not.toBe(k0);
  });

  it('замок R3: addStation(после S1) — ключи прежних рёбер S1 не достаются рёбрам с другими концами', () => {
    const net = keyedNet(fork3());
    const before = keysOf(net);
    const next = addStation(net, 'S1');
    const nova = next.stations.find((s) => !net.stations.some((p) => p.id === s.id))!.id;
    const after = keysOf(next);
    for (const k of [before['S1→S2'], before['S1→S3']]) expect(Object.values(after)).not.toContain(k);
    expect(after[`S1→${nova}`]).toBeDefined();
    expect(after['S2→SINK']).toBe(before['S2→SINK']);
    expect(new Set(Object.values(after)).size).toBe(Object.values(after).length);
  });

  it('замок R3: removeStation(S2) в цепочке — склеенное S1→S3 — новое ребро с новым ключом', () => {
    const net = keyedNet(chain3());
    const before = keysOf(net);
    const after = keysOf(removeStation(net, 'S2'));
    expect(after['S1→S3']).toBeDefined();
    expect(Object.values(before)).not.toContain(after['S1→S3']);
    expect(after['S3→SINK']).toBe(before['S3→SINK']);
  });

  it('замок R3: addBranch — прежние ключи родителя на месте, новые рёбра с новыми ключами', () => {
    const net = keyedNet(chain3());
    const before = keysOf(net);
    const after = keysOf(addBranch(net, 'S1'));
    expect(after['S1→S2']).toBe(before['S1→S2']);
    expect(new Set(Object.values(after)).size).toBe(Object.values(after).length);
  });

  it('замок R3: addStation(null) «перед SINK» — ребро, ушедшее со стока на новую станцию, получает новый ключ', () => {
    const net = fork3();
    net.stations[0]!.out = [{ to: 'S2', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }];
    net.stations = net.stations.slice(0, 2);
    const k = keyedNet(net);
    const before = keysOf(k);
    const next = addStation(k, null);
    const nova = next.stations.find((s) => !k.stations.some((p) => p.id === s.id))!.id;
    const after = keysOf(next);
    expect(after['S1→S2']).toBe(before['S1→S2']);
    expect(Object.values(before)).not.toContain(after[`S1→${nova}`]);
  });

  it('замок R3: сделать сборку → разобрать — все ключи уникальны, повторно выданных нет', () => {
    const net = keyedNet(chain3());
    const par = makeParallel(net, 'S2');
    const back = unmakeParallel(par);
    for (const n of [par, back]) {
      const ks = [...n.stations, ...(n.transits ?? []), ...(n.joins ?? [])].flatMap((h) => h.out.map((e) => e.key));
      expect(ks.every((x) => x !== undefined)).toBe(true);
      expect(new Set(ks).size).toBe(ks.length);
    }
    expect(back.edgeSeq!).toBeGreaterThanOrEqual(par.edgeSeq!);
  });

  it('замок R3: settleEdgeKeys снимает ключ, если концы сменились, и не откатывает счётчик', () => {
    const prev = keyedNet(chain3());
    const next = JSON.parse(JSON.stringify(prev)) as SandboxNet;
    next.stations[0]!.out[0]!.to = 'S3';
    delete next.edgeSeq;
    const s = settleEdgeKeys(prev, next);
    expect(s.stations[0]!.out[0]!.key).not.toBe(prev.stations[0]!.out[0]!.key);
    expect(s.stations[1]!.out[0]!.key).toBe(prev.stations[1]!.out[0]!.key);
    expect(s.edgeSeq).toBe(4);
  });

  it('замок R4: повтор ключа (копия ребра через spread) — второе ребро получает новый ключ, первое своё сохраняет', () => {
    const net = keyedNet(chain3());
    net.stations[1]!.out[0]!.key = net.stations[0]!.out[0]!.key; // e1 twice
    ensureEdgeKeys(net);
    expect(net.stations[0]!.out[0]!.key).toBe('e1');
    expect(net.stations[1]!.out[0]!.key).toBe('e4');
  });

  it('замок R3: settleEdgeKeys не выдаёт ключ, уже выданный в prev (счётчик prev выше любого живого ключа)', () => {
    const prev = { ...keyedNet(chain3()), edgeSeq: 10 };
    const next = JSON.parse(JSON.stringify(prev)) as SandboxNet;
    delete next.edgeSeq;
    next.stations[0]!.out[0]!.to = 'S3';
    const s = settleEdgeKeys(prev, next);
    expect(s.stations[0]!.out[0]!.key).toBe('e11');
    expect(s.edgeSeq).toBe(11);
  });

  it('замок R3: склейка дублей (removeStation: S1→S3 напрямую и через S2) — склеенное ребро новое, ключ новый', () => {
    const net = keyedNet({
      source: { lambda: 0.5, cv: 1, route: 'S1' },
      stations: [
        // the direct S1→S3 goes FIRST: in a merge group the edge with the old key goes first
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 0.5 }, { to: 'S2', prob: 0.5 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 1 }] },
        { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    });
    const before = keysOf(net);
    const next = removeStation(net, 'S2');
    expect(next.stations[0]!.out).toHaveLength(1);
    expect(next.stations[0]!.out[0]!.prob).toBe(1);
    expect(Object.values(before)).not.toContain(next.stations[0]!.out[0]!.key);
  });

  it('замок: параллельные рёбра S1→S2 (срочные / обычные) — разные цели значений; одиночное — прежняя «S1>S2»', () => {
    const net = keyedNet({
      source: { lambda: 0.5, cv: 1, route: 'S1', classes: [{ id: 'срочные', share: 0.2, priority: 0 }, { id: 'обычные', share: 0.8, priority: 1 }] },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1, classes: ['срочные'] }, { to: 'S2', prob: 1, classes: ['обычные'] }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    } as SandboxNet);
    const edges = targetsOfScope(net, 'edge');
    expect(edges).toEqual(['S1>S2>e1', 'S1>S2>e2', 'S2>SINK']);
    expect(nodeIds(net).has('S1>S2')).toBe(false);
    expect(parseEdgeTargetId('S1>S2>e2')).toEqual({ from: 'S1', to: 'S2', key: 'e2' });
    expect(targetLabel('S1>S2>e2')).toBe('S1 → S2 (e2)');
    const rel = netRelations(net);
    expect(rel.targets('node', 'S1', 'out')!.targets).toEqual(['S1>S2>e1', 'S1>S2>e2']);
    expect(rel.targets('edge', 'S1>S2>e2', 'to')!.targets).toEqual(['S2']);
  });
});

/* ───────────── g) station id generation ───────────── */

describe('g) id узла и человека — монотонный счётчик (R1, R10)', () => {
  it('замок R1: удалённый id не переиспользуется — ни addStation, ни addBranch', () => {
    const net = chain3();
    const removed = removeStation(net, 'S2');
    expect(ids(removed)).toEqual(['S1', 'S3']);
    expect(ids(addStation(removed, null))).toEqual(['S1', 'S3', 'S4']);
    expect(ids(addBranch(removed, 'S1'))).toContain('S4');
    expect(ids(addBranch(removed, 'S1'))).not.toContain('S2');
  });

  it('замок R1: удалили наибольший — счётчик помнит его (S3 удалена → следующая S4)', () => {
    const a = addStation(chain3(), null); // S4
    const b = removeStation(a, 'S4');
    expect(b.idSeq).toBe(4);
    expect(ids(addStation(b, null))).toContain('S5');
  });

  it('факт: removeStation чистит business[id] (внутри сети); новая станция — другой id, чужие значения не наследует', () => {
    const net: SandboxNet = { ...chain3(), business: { S2: { title: 'Упаковка' } } };
    const layerLike: Record<string, { cost: number }> = { S2: { cost: 900 } };
    const readded = addStation(removeStation(net, 'S2'), null);
    expect(readded.business?.['S2']).toBeUndefined();
    const nova = readded.stations.find((s) => !net.stations.some((p) => p.id === s.id))!;
    expect(layerLike[nova.id]).toBeUndefined();
  });

  it('замок R1 (стор): после удаления S2 следующая «+ станция» — S4, не S2', () => {
    useSandboxStore.getState().reset();
    useSandboxStore.setState({ net: chain3(), selectedId: 'S1', positions: { S2: { x: 10, y: 10 } } });
    useSandboxStore.getState().removeStation('S2');
    expect(useSandboxStore.getState().positions['S2']).toBeUndefined();
    useSandboxStore.getState().addStation(null);
    expect(useSandboxStore.getState().selectedId).toBe('S4');
  });

  it('замок R1: новый id не совпадает с id дороги, расщепителя или барьера', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] }],
      transits: [{ id: 'S2', meanTime: 1, cv: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const newIds = ids(addBranch(net, 'S1')).filter((id) => id !== 'S1');
    expect(newIds).toEqual(['S3']);
  });

  it('замок (ревью MED-2): «↶» не откатывает счётчики — после отката добавления новая станция/ребро/человек не повторяют id', () => {
    useSandboxStore.getState().reset();
    const S = useSandboxStore.getState;
    const k0 = Object.values(keysOf(S().net));
    S().addStation(null);
    const firstNew = S().selectedId;
    const k1 = Object.values(keysOf(S().net)).filter((k) => !k0.includes(k));
    S().undo();
    S().addStation(null);
    expect(S().selectedId).not.toBe(firstNew);
    const k2 = Object.values(keysOf(S().net)).filter((k) => !k0.includes(k));
    for (const k of k2) expect(k1).not.toContain(k);
    S().addResource();
    const r1 = S().net.resources!.at(-1)!.id;
    S().undo();
    S().addResource();
    expect(S().net.resources!.at(-1)!.id).not.toBe(r1);
  });

  it('замок (ревью MED-1): импорт файла со слоями на «S1>SINK» при параллельных рёбрах — значение названо, призрака нет', () => {
    useSandboxStore.getState().reset();
    const net = {
      source: { lambda: 0.5, cv: 1, route: 'S1', classes: [{ id: 'a', share: 0.5, priority: 0 }, { id: 'b', share: 0.5, priority: 1 }] },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 0.5, classes: ['a'] }, { to: SANDBOX_SINK, prob: 0.5, classes: ['b'] }] }],
    };
    useSandboxStore.getState().importJson(JSON.stringify({ net, positions: {}, layers: { finance: { 'S1>SINK': { unitCost: 5 } } } }));
    const S = useSandboxStore.getState();
    expect(Object.keys(S.layerValues).filter((k) => k.includes('SINK'))).toEqual([]);
    expect(S.message).toMatch(/1 записей значений без цели/);
  });

  it('замок R10: удалили R2 — новый человек R3, не R2', () => {
    useSandboxStore.getState().reset();
    useSandboxStore.setState({ net: chain3(), selectedId: 'S1' });
    const S = useSandboxStore.getState;
    S().addResource();
    S().addResource();
    expect((S().net.resources ?? []).map((r) => r.id)).toEqual(['R1', 'R2']);
    S().removeResource('R2');
    S().addResource();
    expect((S().net.resources ?? []).map((r) => r.id)).toEqual(['R1', 'R3']);
    expect(S().net.personSeq).toBe(3);
  });
});

/* ───────────── hashes and the RNG ───────────── */

describe('R5 и общие случайные числа: служебные id не входят в хэш, ГСЧ узла — по id', () => {
  it('замок R5: с ключами и счётчиками и без — один planId/netHash; описание снимается только у хэша сценария', () => {
    const plain = chain3();
    const keyed = { ...keyedNet(chain3()), idSeq: 7, personSeq: 2 };
    expect(hashableNet(keyed)).toEqual(hashableNet(plain));
    const withBiz: SandboxNet = { ...plain, business: { S1: { title: 'Приёмка' } } };
    expect(hashableNet(withBiz)).not.toEqual(hashableNet(plain));
    expect(hashableNet(withBiz, { descriptive: true })).toEqual(hashableNet(plain, { descriptive: true }));
    expect(JSON.stringify(toNetworkCfg(keyed))).toBe(JSON.stringify(toNetworkCfg(plain)));
  });

  it('замок: ГСЧ узла привязан к id, а не к месту в списке — перестановка станций не меняет прогон', () => {
    const net = fork3();
    const perm: SandboxNet = { ...net, stations: [net.stations[2]!, net.stations[0]!, net.stations[1]!] };
    const run = (n: SandboxNet): unknown => simulate(toNetworkCfg(n), { seed: 5, warmup: 50, horizon: 800 }).stations
      .map((p) => [p.id, p.rho, p.Wq]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(run(perm)).toEqual(run(net));
  });
});
