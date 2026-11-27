import { describe, it, expect } from 'vitest';
import { redactSecrets, looksLikeSecret } from './secrets.js';

/** ревью 01.10: тексты «отброшено/причина» из файла — через скрытие перед показом */
describe('redactSecrets', () => {
  // синтетический ключ собирается из частей — в исходнике нет строки, похожей на настоящий секрет
  const tok = (): string => ['gh', 'p_', 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4'].join('');
  it('похожее на секрет — «[скрыто]», остальной текст цел; чистый текст — без изменений', () => {
    expect(redactSecrets(`находка «${tok()}»: битый JSON`)).toBe('находка «[скрыто]»: битый JSON');
    expect(redactSecrets('находка «f1»: битый JSON')).toBe('находка «f1»: битый JSON');
    expect(looksLikeSecret(redactSecrets(`a ${tok()} b ${tok()}`))).toBeNull();
    expect(redactSecrets(`a ${tok()} b`)).not.toContain(tok());
  });
});
