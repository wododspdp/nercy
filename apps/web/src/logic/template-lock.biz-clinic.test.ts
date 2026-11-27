/**
 * Locks of the "biz-clinic" template × 5 seeds — in its own file (its own worker in the common run); the body is
 * `template-lock.helper.ts`, the registry "a file per checked template" is `template-lock.guard.test.ts`.
 */
import { templateLockSuite } from './template-lock.helper.js';

templateLockSuite('biz-clinic');
