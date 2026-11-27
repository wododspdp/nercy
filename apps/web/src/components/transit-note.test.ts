/**
 * The "in transit" hint said "there is NO queue or utilisation here and there cannot be"
 * next to the columns "waiting for a trip" and "refusals". The lock: the condition and the explanation of trip/place are in the screen text.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const flat = (f: string) => readFileSync(join(here, f), 'utf-8').replace(/\s+/g, ' ');

describe('экран «В пути»: условие рейса и места', () => {
  it('SandboxPanel: без рейса и места — нет очереди; с рейсом — ждут; с местом — отказы; колонка «время на участке»', () => {
    const s = flat('SandboxPanel.tsx');
    expect(s).toContain('Без рейса и без вместимости места очереди и загрузки здесь нет');
    expect(s).not.toContain('Очереди и загрузки здесь НЕТ и быть не может');
    expect(s).toContain('С рейсом заявки ЖДУТ отправления');
    expect(s).toContain('такая дорога может стать узким местом');
    expect(s).toContain('<td>время на участке</td>');
  });
  it('BusinessPanel: то же условие', () => {
    expect(flat('BusinessPanel.tsx')).toContain('без рейса и без вместимости места очереди нет');
  });
});
