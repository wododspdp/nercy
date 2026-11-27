/**
 * Ф50-Б1 (интерфейс) — замки на путь «терпение из Конструктора в движок».
 *
 * Урок Ф25/Ф27, записанный в память проекта: готовое ядро без входа в UI для
 * человека НЕ СУЩЕСТВУЕТ. Здесь проверяется именно стык: поле сети → конфиг
 * движка → обратно через экспорт/импорт, плюс то, что оверлей объявляет себя
 * верхней границей.
 */
import { describe, it, expect } from 'vitest';
import {
  defaultSandboxNet, toNetworkCfg, analyticOverlay, estimateEventCount,
  exportSandbox, importSandbox, type SandboxNet,
} from './sandbox.js';

function withPatience(mean: number | undefined): SandboxNet {
  const net = defaultSandboxNet();
  if (mean !== undefined) net.source.patienceMean = mean;
  return net;
}

describe('Ф50-Б1 стык: поле Конструктора доезжает до движка', () => {
  it('терпение превращается в экспоненциальное распределение источника', () => {
    const cfg = toNetworkCfg(withPatience(4));
    const src = cfg.nodes.find((n) => n.kind === 'source')! as { patience?: { kind: string; mean: number } };
    expect(src.patience).toEqual({ kind: 'exponential', mean: 4 });
  });

  it('без терпения (и при нуле) поля НЕТ вовсе — прежние сети не меняются', () => {
    for (const v of [undefined, 0]) {
      const cfg = toNetworkCfg(withPatience(v));
      const src = cfg.nodes.find((n) => n.kind === 'source')! as { patience?: unknown };
      expect(src.patience).toBeUndefined();
    }
  });
});

describe('Ф50-Б1 оверлей обязан объявить себя верхней границей', () => {
  it('при терпении стоит флаг ignoresPatience', () => {
    expect(analyticOverlay(withPatience(4)).ignoresPatience).toBe(true);
  });

  it('положительный контроль: без терпения флага НЕТ (иначе он ничего не значит)', () => {
    expect(analyticOverlay(withPatience(undefined)).ignoresPatience).toBeUndefined();
  });
});

describe('Ф50-Б1 бюджет событий учитывает уходы', () => {
  it('терпение добавляет события — иначе гейт против фриза вкладки недооценивает нагрузку', () => {
    const withP = estimateEventCount(withPatience(4), 1000, 3);
    const without = estimateEventCount(withPatience(undefined), 1000, 3);
    expect(withP).toBeGreaterThan(without);
  });
});

describe('Ф50-Б1 круг через JSON: терпение не исчезает молча', () => {
  it('экспорт → импорт сохраняет значение (та же болезнь, что была у профиля λ(t))', () => {
    const net = withPatience(3.5);
    const back = importSandbox(JSON.parse(JSON.stringify(exportSandbox(net, {}))));
    expect(back.net.source.patienceMean).toBe(3.5);
  });

  it('сеть без терпения после круга его не приобретает', () => {
    const back = importSandbox(JSON.parse(JSON.stringify(exportSandbox(withPatience(undefined), {}))));
    expect(back.net.source.patienceMean).toBeUndefined();
  });
});

/* ─────────────────────────── Ф50-Б2: смены ─────────────────────────── */

import { validateSandbox } from './sandbox.js';

const DAY_SHIFT = {
  period: 24,
  steps: [{ until: 8, servers: 0 }, { until: 18, servers: 3 }, { until: 22, servers: 1 }, { until: 24, servers: 0 }],
};

function withShifts(): SandboxNet {
  const net = defaultSandboxNet();
  net.stations[0]!.staffing = DAY_SHIFT;
  return net;
}

describe('Ф50-Б2 стык: расписание доезжает до движка', () => {
  it('смены переносятся в конфиг станции как есть', () => {
    const cfg = toNetworkCfg(withShifts());
    const st = cfg.nodes.find((n) => n.kind === 'station')! as { staffing?: typeof DAY_SHIFT };
    expect(st.staffing).toEqual(DAY_SHIFT);
  });

  it('без расписания поля НЕТ — прежние сети не меняются', () => {
    const cfg = toNetworkCfg(defaultSandboxNet());
    const st = cfg.nodes.find((n) => n.kind === 'station')! as { staffing?: unknown };
    expect(st.staffing).toBeUndefined();
  });
});

describe('Ф50-Б2 оверлей объявляет, что мощности во времени не знает', () => {
  it('при сменах стоит ignoresStaffing', () => {
    expect(analyticOverlay(withShifts()).ignoresStaffing).toBe(true);
  });

  it('положительный контроль: без смен флага НЕТ', () => {
    expect(analyticOverlay(defaultSandboxNet()).ignoresStaffing).toBeUndefined();
  });
});

describe('Ф50-Б2 битое расписание блокирует прогон, а не считается', () => {
  it('ступени не по возрастанию → ошибка валидации', () => {
    const net = defaultSandboxNet();
    net.stations[0]!.staffing = { steps: [{ until: 5, servers: 1 }, { until: 3, servers: 2 }] };
    const issues = validateSandbox(net);
    expect(issues.some((i) => i.severity === 'error')).toBe(true);
  });

  it('приборов нет никогда → ошибка', () => {
    const net = defaultSandboxNet();
    net.stations[0]!.staffing = { steps: [{ until: 5, servers: 0 }] };
    expect(validateSandbox(net).some((i) => i.severity === 'error')).toBe(true);
  });

  it('положительный контроль: рабочий день валиден', () => {
    expect(validateSandbox(withShifts()).filter((i) => i.severity === 'error')).toHaveLength(0);
  });
});

describe('Ф50-Б2 смены переживают круг через JSON и учтены в бюджете событий', () => {
  it('экспорт → импорт сохраняет ступени и период', () => {
    const back = importSandbox(JSON.parse(JSON.stringify(exportSandbox(withShifts(), {}))));
    expect(back.net.stations[0]!.staffing).toEqual(DAY_SHIFT);
  });

  it('пересменки увеличивают оценку числа событий', () => {
    const withS = estimateEventCount(withShifts(), 10_000, 2);
    const without = estimateEventCount(defaultSandboxNet(), 10_000, 2);
    expect(withS).toBeGreaterThan(without);
  });
});
