/** Методички С3/С5 (07.11): подписи меток в тексте методичек совпадают с метками продукта (TAG_LABEL). */
import { describe, it, expect } from 'vitest';
import { GUIDE_TAG_LABELS } from '@ops/tasks';
import { PARAM_TAGS, TAG_LABEL } from './param-marks.js';

describe('методички ↔ метки продукта', () => {
  it('список меток методичек = TAG_LABEL в порядке PARAM_TAGS', () => {
    expect([...GUIDE_TAG_LABELS]).toEqual(PARAM_TAGS.map((t) => TAG_LABEL[t]));
  });
});
