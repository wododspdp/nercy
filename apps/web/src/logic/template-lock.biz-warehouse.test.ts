/**
 * Locks for the "biz-warehouse" template × 5 seeds — in its own file (its own worker in the full run); the body is in
 * `template-lock.helper.ts`, the "one file per verified template" registry is `template-lock.guard.test.ts`.
 */
import { templateLockSuite } from './template-lock.helper.js';

templateLockSuite('biz-warehouse');
