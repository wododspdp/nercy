/** Guides: tag labels in the guide texts match the product's tag labels (TAG_LABEL). */
import { describe, it, expect } from 'vitest';
import { GUIDE_TAG_LABELS } from '@ops/tasks';
import { PARAM_TAGS, TAG_LABEL } from './param-marks.js';

describe('методички ↔ метки продукта', () => {
  it('список меток методичек = TAG_LABEL в порядке PARAM_TAGS', () => {
    expect([...GUIDE_TAG_LABELS]).toEqual(PARAM_TAGS.map((t) => TAG_LABEL[t]));
  });
});
