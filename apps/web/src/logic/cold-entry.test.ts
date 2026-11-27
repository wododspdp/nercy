/** Replacing the network with a foreign one (cold entry into the Builder, switching the task in the dock) does not silently erase work. */
import { describe, it, expect, beforeEach } from 'vitest';
import { useSandboxStore } from '../sandbox-store.js';
import { coldLoadAllowed, lossOnReplace, replaceConfirmText, FULL_REPLACE } from './cold-entry.js';

const st = () => useSandboxStore.getState();

describe('В3: что пропадёт при замене сети', () => {
  beforeEach(() => {
    st().reset();
    useSandboxStore.setState({ undoStack: [], result: null, challenge: null, challengeResult: null, curve: null, decision: null, origin: null, layerValues: {}, variables: [] });
  });

  it('нетронутое состояние — терять нечего: холодный вход разрешён, подтверждения нет', () => {
    expect(lossOnReplace(st())).toEqual([]);
    expect(coldLoadAllowed(true, st())).toBe(true);
    expect(coldLoadAllowed(false, st())).toBe(false);
    expect(replaceConfirmText(st(), 'Кафе')).toBeNull();
  });

  const cases: Array<[string, () => void, string]> = [
    ['прогон', () => useSandboxStore.setState({ result: {} as never }), 'результат прогона'],
    ['открытый челлендж', () => useSandboxStore.setState({ challenge: {} as never }), 'открытый челлендж'],
    ['вердикт челленджа', () => useSandboxStore.setState({ challengeResult: {} as never }), 'вердикт челленджа'],
    ['кривая', () => useSandboxStore.setState({ curve: {} as never }), 'кривая затрат'],
    ['артефакт решения', () => useSandboxStore.setState({ decision: {} as never }), 'артефакт решения'],
    ['значения слоёв черновика', () => st().setLayerField('finance', st().net.stations[0]!.id, 'opex', 123), 'значения слоёв черновика'],
    ['правка сети', () => st().addStation(null), 'правки сети'],
  ];
  for (const [name, act, item] of cases) {
    it(`${name} — в перечне потерь; холодный вход запрещён; док спрашивает с перечнем`, () => {
      act();
      expect(lossOnReplace(st())).toContain(item);
      expect(coldLoadAllowed(true, st())).toBe(false);
      expect(replaceConfirmText(st(), 'Кафе')).toContain(item);
    });
  }

  it('пресет: сеть не та, что по умолчанию, а стек правок пуст — всё равно потеря «правки сети»', async () => {
    const { SANDBOX_PRESETS } = await import('./sandbox.js');
    st().applyPreset(SANDBOX_PRESETS[0]!.id);
    useSandboxStore.setState({ undoStack: [], result: null, origin: null });
    expect(lossOnReplace(st())).toEqual(['правки сети']);
    expect(coldLoadAllowed(true, st())).toBe(false);
  });

  it('сеть из задачи без правок и без прогона — не потеря; с правкой — потеря', () => {
    // switching the task (the task link is not "lost" — a new one replaces it); in the worst case the link is named
    const toTask = { ...FULL_REPLACE, dropsTaskLink: false };
    useSandboxStore.setState({ origin: { modified: false } as never });
    expect(lossOnReplace(st(), toTask)).toEqual([]);
    expect(lossOnReplace(st())).toEqual(['связь с задачей (SLO, бюджет)']);
    useSandboxStore.setState({ origin: { modified: true } as never });
    expect(lossOnReplace(st(), toTask)).toEqual(['правки сети']);
  });

  it('холодный вход не трогает сеть, открытую из задачи, и свою сохранённую систему', () => {
    useSandboxStore.setState({ origin: { modified: false } as never });
    expect(coldLoadAllowed(true, st())).toBe(false);
    useSandboxStore.setState({ origin: null, systemId: 'net:моя' });
    expect(coldLoadAllowed(true, st())).toBe(false);
  });

  it('смена сида после прогона — сообщение говорит, что прогон снят (не «✅ Прогон готов»)', () => {
    useSandboxStore.setState({ result: {} as never, message: '✅ Прогон готов' });
    st().setSeed(st().seed + 1);
    expect(st().result).toBeNull();
    expect(st().message).toMatch(/Сид изменён — сняты: прогон./);
    useSandboxStore.setState({ result: {} as never, message: '✅ Прогон готов' });
    st().setReplications(st().replications + 1);
    expect(st().message).toMatch(/Число репликаций изменено — сняты: прогон./);
  });
});
