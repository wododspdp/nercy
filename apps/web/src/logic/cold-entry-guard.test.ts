/**
 * ALL actions that replace the whole network go through one guard — a list of losses + a confirmation.
 * On refusal the network and the work are intact and the message says it was cancelled. Nothing to lose — we do not ask.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { CURATED } from '@ops/tasks';
import { fullConfig } from '@ops/solver';
import { useSandboxStore, setReplaceConfirm, guardedReplaceAfter, REPLACE_SCOPES, droppedText } from '../sandbox-store.js';
import { SANDBOX_PRESETS } from './sandbox.js';
import { CHALLENGES } from './sandbox-challenges.js';
import { DIST_SCENES } from './dist-view.js';
import { lossOnReplace } from './cold-entry.js';

const st = () => useSandboxStore.getState();
const netJson = () => JSON.stringify(st().net);
let asked: string[] = [];
let answer = true;
let importText = '';

const clean = (): void => {
  answer = true;
  st().reset();
  useSandboxStore.setState({ undoStack: [], result: null, challenge: null, challengeResult: null, curve: null, decision: null, origin: null, layerValues: {}, variables: [] });
  asked = [];
};

beforeEach(() => {
  setReplaceConfirm((text) => { asked.push(text); return answer; });
  clean();
  st().applyPreset(SANDBOX_PRESETS[1]!.id);
  importText = st().exportJson();
  clean();
});
afterEach(() => setReplaceConfirm(null));

const task = CURATED[0]!;
const ACTIONS: Array<[string, () => unknown, boolean]> = [
  ['↺ Сброс', () => st().reset(), true],
  ['пресет', () => st().applyPreset(SANDBOX_PRESETS[2]!.id), true],
  ['челлендж', () => st().startChallenge(CHALLENGES[0]!.id), true],
  ['сцена распределения', () => st().loadDistScene(DIST_SCENES[0]!.id), true],
  ['импорт JSON', () => st().importJson(importText), true],
  ['сеть по замерам', () => st().adoptNet(SANDBOX_PRESETS[3]!.make(), 'замеры'), true],
  ['сеть задачи', () => st().loadFromTask(task, fullConfig(task)), true],
];

describe('В3 (ревью): единый гард замены сети', () => {
  for (const [name, act, sync] of ACTIONS) {
    it(`${name}: есть что терять + отказ → сеть и прогон целы, сообщение об отмене`, async () => {
      useSandboxStore.setState({ result: { marker: 1 } as never });
      const before = netJson();
      answer = false;
      await act();
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('результат прогона');
      expect(st().result).toEqual({ marker: 1 });
      expect(netJson()).toBe(before);
      expect(st().message).toMatch(/Замена сети отменена/);
    });

    if (sync) {
      it(`${name}: есть что терять + согласие → заменено, прогон снят`, async () => {
        useSandboxStore.setState({ result: { marker: 1 } as never });
        answer = true;
        await act();
        expect(asked).toHaveLength(1);
        expect(st().result).toBeNull();
      });

      it(`${name}: терять нечего → не спрашиваем`, async () => {
        await act();
        expect(asked).toEqual([]);
      });
    }
  }

  it('подтверждение одно: loadFromTask(…, true) — вызывающий уже спросил', () => {
    useSandboxStore.setState({ result: { marker: 1 } as never });
    answer = false;
    st().loadFromTask(task, fullConfig(task), true);
    expect(asked).toEqual([]);
    expect(st().result).toBeNull();
  });
});

describe('В3 (ревью): перечень потерь честный', () => {
  it('каталог переменных общий и на диске — замена сети его не теряет, в перечне его нет', () => {
    useSandboxStore.setState({ variables: [{ id: 'v1' }] as never });
    expect(lossOnReplace(st())).toEqual([]);
  });

  it('откат (↶) снимает артефакт решения — он был про другую сеть', () => {
    st().addStation(null);
    useSandboxStore.setState({ decision: { marker: 1 } as never });
    st().undo();
    expect(st().decision).toBeNull();
  });

  it('смена сида/репликаций снимает и кривую, и решение — сообщение говорит об этом, даже без прогона', () => {
    useSandboxStore.setState({ result: null, curve: { marker: 1 } as never });
    st().setSeed(st().seed + 1);
    expect(st().curve).toBeNull();
    expect(st().message).toMatch(/сняты/);
    useSandboxStore.setState({ result: null, decision: { marker: 1 } as never, message: '' });
    st().setReplications(st().replications + 1);
    expect(st().message).toMatch(/сняты/);
    useSandboxStore.setState({ result: null, curve: null, decision: null, message: 'x' });
    st().setSeed(st().seed + 1);
    expect(st().message).toBe('x'); // nothing to remove — the message is not touched
  });
});

describe('В3 (ревью-2): перечень — по действию и только правда', () => {
  it('Н1: цели нет — не спрашиваем (пресет, челлендж, сцена, сохранённая сеть, версия)', async () => {
    useSandboxStore.setState({ result: { marker: 1 } as never });
    st().applyPreset('нет-такого');
    st().startChallenge('нет-такого');
    st().loadDistScene('нет-такой');
    await st().loadNet('нет-такой-сети');
    await st().rollbackTo('нет-такой-версии');
    expect(asked).toEqual([]);
    expect(st().result).toEqual({ marker: 1 });
  });

  it('С4: сеть, которую действие кладёт в ↶, не «пропадает»; сброс (чистит ↶) — пропадает', () => {
    st().applyPreset(SANDBOX_PRESETS[1]!.id);
    expect(st().undoStack.length).toBeGreaterThan(0);
    asked = [];
    st().applyPreset(SANDBOX_PRESETS[2]!.id);
    expect(asked).toEqual([]);
    st().reset();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('правки сети');
  });

  it('текст говорит, что сеть вернёт ↶, — у отменяемых действий; у сброса — нет', () => {
    useSandboxStore.setState({ result: { marker: 1 } as never });
    answer = false;
    st().applyPreset(SANDBOX_PRESETS[2]!.id);
    st().reset();
    expect(asked[0]).toContain('Прежнюю сеть вернёт ↶');
    expect(asked[1]).not.toContain('↶');
  });

  it('С3: пресет челлендж не закрывает и его не называет; сброс и задача — называют', () => {
    st().startChallenge(CHALLENGES[0]!.id);
    asked = [];
    st().applyPreset(SANDBOX_PRESETS[2]!.id);
    expect(asked).toEqual([]);
    expect(st().challenge).not.toBeNull();
    answer = false;
    st().reset();
    expect(asked[0]).toContain('открытый челлендж');
    st().loadFromTask(task, fullConfig(task));
    expect(asked[1]).toContain('открытый челлендж');
  });

  it('С2: разовые цены и параметры прогона — только у сброса', () => {
    useSandboxStore.setState({ capex: { hire: 1 } as never });
    st().setSeed(7);
    asked = [];
    st().applyPreset(SANDBOX_PRESETS[2]!.id);
    expect(asked).toEqual([]);
    answer = false;
    st().reset();
    expect(asked[0]).toContain('разовые цены');
    expect(asked[0]).toContain('параметры прогона');
  });

  it('Н3: ручная раскладка — у тех, кто её стирает', () => {
    useSandboxStore.setState({ positions: { S1: { x: 1, y: 2 } } as never });
    answer = false;
    st().applyPreset(SANDBOX_PRESETS[2]!.id);
    expect(asked[0]).toContain('ручная раскладка узлов');
    expect(REPLACE_SCOPES.rollback.resetsPositions).toBe(false);
    expect(REPLACE_SCOPES.importJson.resetsPositions).toBe(true);
  });

  it('Н2: идущий расчёт — в перечне', () => {
    useSandboxStore.setState({ curveRunning: true });
    answer = false;
    st().applyPreset(SANDBOX_PRESETS[2]!.id);
    useSandboxStore.setState({ curveRunning: false });
    expect(asked[0]).toContain('идущий расчёт');
  });
});

describe('В3 (ревью-2): долгие действия — вопрос после чтения, без окна до замены', () => {
  it('сохранённая сеть: отказ — цело; согласие — загружено', async () => {
    await st().saveNet('Склад');
    clean();
    useSandboxStore.setState({ result: { marker: 1 } as never });
    answer = false;
    await st().loadNet('Склад');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('сохранённая сеть «Склад»');
    expect(st().result).toEqual({ marker: 1 });
    answer = true;
    await st().loadNet('Склад');
    expect(st().systemId).toBe('net:Склад');
    expect(st().result).toBeNull();
  });

  it('версия из истории: отказ — сеть и прогон целы', async () => {
    await st().saveNet('Лавка');
    await st().loadNet('Лавка');
    st().addStation(null);
    await st().saveNet('Лавка');
    await st().refreshHistory();
    const commits = st().history!.commits;
    expect(commits.length).toBeGreaterThanOrEqual(2);
    const before = netJson();
    useSandboxStore.setState({ result: { marker: 1 } as never });
    asked = [];
    answer = false;
    await st().rollbackTo(commits[0]!.id);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('версия от');
    expect(asked[0]).not.toContain('снимет');
    expect(netJson()).toBe(before);
    expect(st().result).toEqual({ marker: 1 });
    // an unsaved layer value absent from the version is named IN THE QUESTION
    st().setLayerField('finance', st().net.stations[0]!.id, 'opex', 123);
    asked = [];
    await st().rollbackTo(commits[0]!.id);
    expect(asked[0]).toMatch(/снимет 1 значений слоёв/);
    // while the version was being read another network was opened — the snapshot is not applied to it, no question
    asked = [];
    const p = st().rollbackTo(commits[0]!.id);
    useSandboxStore.setState({ systemId: 'net:Другая' });
    await p;
    expect(asked).toEqual([]);
    expect(st().message).toMatch(/Откат отменён/);
    expect(netJson()).toBe(before);
  });

  it('guardedReplaceAfter: отказ — работа не идёт; null — не грузим; работа сменилась — спросить снова', async () => {
    useSandboxStore.setState({ result: { marker: 1 } as never });
    const calls: string[] = [];
    answer = false;
    await guardedReplaceAfter('x', REPLACE_SCOPES.task, async () => { calls.push('work'); return 1; }, () => { calls.push('apply'); });
    expect(calls).toEqual([]);
    answer = true;
    await guardedReplaceAfter('x', REPLACE_SCOPES.task, async () => { calls.push('work'); return null; }, () => { calls.push('apply'); });
    expect(calls).toEqual(['work']);
    const oks: boolean[] = [];
    await guardedReplaceAfter('x', REPLACE_SCOPES.task, async () => 1, (_t, ok) => { oks.push(ok); });
    await guardedReplaceAfter('x', REPLACE_SCOPES.task, async () => { useSandboxStore.setState({ result: { marker: 2 } as never }); return 1; }, (_t, ok) => { oks.push(ok); });
    await guardedReplaceAfter('x', REPLACE_SCOPES.task, async () => { st().addStation(null); return 1; }, (_t, ok) => { oks.push(ok); });
    expect(oks).toEqual([true, false, false]);
  });
});

describe('В3 (ревью-2, С5): молча снятые результаты — сообщение', () => {
  it('правка сети после прогона говорит «сняты»; действие со своим сообщением — не перебивается', () => {
    useSandboxStore.setState({ result: { marker: 1 } as never, message: '✅ Прогон готов' });
    st().addStation(null);
    expect(st().result).toBeNull();
    expect(st().message).toBe(droppedText(['прогон']));
    useSandboxStore.setState({ result: { marker: 1 } as never, message: '✅ Прогон готов' });
    st().setSeed(st().seed + 1);
    expect(st().message).toMatch(/Сид изменён/);
  });

  it('ревью-3 (В2): частичный снос называется — прогон цел, решение снято', () => {
    useSandboxStore.setState({ result: { marker: 1 } as never, decision: { marker: 1 } as never, message: 'артефакт готов' });
    useSandboxStore.setState({ decision: null });
    expect(st().result).toEqual({ marker: 1 });
    expect(st().message).toBe(droppedText(['артефакт решения']));
  });

  it('ревью-3 (В3): вердикт челленджа, снятый правкой, называется', () => {
    useSandboxStore.setState({ challengeResult: { marker: 1 } as never, message: '✅ СДАНО' });
    st().addStation(null);
    expect(st().challengeResult).toBeNull();
    expect(st().message).toBe(droppedText(['вердикт челленджа']));
  });

  it('снимать нечего — сообщение не трогаем', () => {
    useSandboxStore.setState({ message: 'x' });
    st().addStation(null);
    expect(st().message).toBe('x');
  });
});

describe('замки по выжившим мутациям (прогон 30.09)', () => {
  it('setReplaceConfirm(null) снимает подмену: вне браузера гард снова пропускает', () => {
    useSandboxStore.setState({ result: { marker: 1 } as never });
    setReplaceConfirm(() => false);
    setReplaceConfirm(null);
    st().applyPreset(SANDBOX_PRESETS[2]!.id);
    expect(st().result).toBeNull(); // skipped by the browser branch (no window → true)
  });

  it('челлендж чистит ↶ — правки сети теряются и называются (он НЕ «отменяемый»)', () => {
    st().applyPreset(SANDBOX_PRESETS[1]!.id);
    asked = [];
    answer = false;
    st().startChallenge(CHALLENGES[0]!.id);
    expect(asked[0]).toContain('правки сети');
    expect(asked[0]).not.toContain('Прежнюю сеть вернёт ↶');
  });

  it('guardedReplaceAfter: изменилась только сеть (результатов нет) — всё равно спросить снова', async () => {
    const oks: boolean[] = [];
    answer = true;
    await guardedReplaceAfter('x', REPLACE_SCOPES.task, async () => { st().addStation(null); return 1; }, (_t, ok) => { oks.push(ok); });
    expect(oks).toEqual([false]);
  });
});

describe('В3 (ревью-4): честные формулировки', () => {
  it('задача правилась → сброс: «правки сети» (не «история ↶»)', () => {
    st().loadFromTask(task, fullConfig(task));
    st().addStation(null);
    answer = false;
    asked = [];
    st().reset();
    expect(asked[0]).toContain('правки сети');
    expect(asked[0]).not.toContain('история ↶');
  });

  it('откат версии не называет «связь с задачей» — он её не снимает', () => {
    expect(REPLACE_SCOPES.rollback.dropsTaskLink).toBe(false);
    expect(REPLACE_SCOPES.preset.dropsTaskLink).toBe(true);
  });

  it('смена окна прогона называет снятое; без результатов — не называет', () => {
    useSandboxStore.setState({ result: null, curve: { marker: 1 } as never });
    st().setRunWindow(st().warmup + 10, st().horizon + 10);
    expect(st().message).toContain('Сняты: кривая затрат.');
    useSandboxStore.setState({ result: null, curve: null, decision: null });
    st().setRunWindow(st().warmup + 10, st().horizon + 10);
    expect(st().message).not.toContain('Сняты');
  });

  it('сид называет ИМЕННО снятое (только кривая — «кривая затрат», без «прогон»)', () => {
    useSandboxStore.setState({ result: null, curve: { marker: 1 } as never, decision: null });
    st().setSeed(st().seed + 1);
    expect(st().message).toBe('Сид изменён — сняты: кривая затрат. Нажми ▶ Прогон схемы.');
  });
});

describe('В3 (ревью-3): цепочки и связь с задачей', () => {
  it('В1: черновик правился → задача (↶ хранит черновик) → сброс — спрашивает «история ↶»', () => {
    st().addStation(null);
    st().loadFromTask(task, fullConfig(task));
    expect(asked).toEqual([]); // edits go into ↶ — not a loss
    answer = false;
    st().reset();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('история ↶ (прежние сети)');
  });

  it('В1: задача → ↶ (origin «не изменена») → сброс — всё равно спрашивает', () => {
    st().addStation(null);
    st().loadFromTask(task, fullConfig(task));
    st().undo();
    asked = [];
    answer = false;
    st().reset();
    expect(asked[0]).toContain('история ↶ (прежние сети)');
  });

  it('С3: пресет из сети задачи называет «связь с задачей»; другая задача — нет', () => {
    st().loadFromTask(task, fullConfig(task));
    asked = [];
    answer = false;
    st().applyPreset(SANDBOX_PRESETS[2]!.id);
    expect(asked[0]).toContain('связь с задачей');
    useSandboxStore.setState({ result: { marker: 1 } as never });
    asked = [];
    st().loadFromTask(CURATED[1]!, fullConfig(CURATED[1]!));
    expect(asked[0]).not.toContain('связь с задачей');
  });
});

describe('В3 (ревью): места применения в доке задач', () => {
  const dock = readFileSync(new URL('../components/TaskDock.tsx', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const body = (from: string, to: string) => dock.slice(dock.indexOf(from), dock.indexOf(to, dock.indexOf(from)));

  it('смена задачи: вопрос до чтения, грузим только ИМЕННО эту задачу, confirmed — лишь если работа не сменилась', () => {
    const open = body('const openTask', 'const generateAndOpen');
    expect(open).toMatch(/await guardedReplaceAfter\(/);
    expect(open).not.toMatch(/origin\?\.taskId !== id/);
    expect(open).toMatch(/st\.task !== null && st\.task\.id === id \? st : null/);
    expect(open).toMatch(/\(st, ok\) => loadFromTask\(st\.task!, st\.config, ok\)/);
    expect(open).not.toMatch(/loadFromTask\([^)]*, true\)/);
  });

  it('«✨ Новая»: грузим только НОВУЮ задачу (генерация не удалась — ничего)', () => {
    const gen = body('const generateAndOpen', 'const special');
    expect(gen).toMatch(/const prev = useStore\.getState\(\)\.task;/);
    expect(gen).toMatch(/await guardedReplaceAfter\(/);
    expect(gen).toMatch(/st\.task !== null && st\.task !== prev \? st : null/);
    expect(gen).toMatch(/\(st, ok\) => loadFromTask\(st\.task!, st\.config, ok\)/);
  });

  it('«открыть задачу на холсте» — без обхода гарда стора', () => {
    expect(dock).toMatch(/if \(canvasDiff\?\.kind === 'not-loaded'\) \{\s*loadFromTask\(task, config\);/);
  });
});
