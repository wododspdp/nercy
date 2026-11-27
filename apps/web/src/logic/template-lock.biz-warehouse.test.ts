/**
 * Б-332 (w3-speed 24.11): замки заготовки «biz-warehouse» × 5 сидов — своим файлом (свой воркер в общем прогоне); тело —
 * `template-lock.helper.ts`, реестр «файл на каждую проверенную заготовку» — `template-lock.guard.test.ts`.
 */
import { templateLockSuite } from './template-lock.helper.js';

templateLockSuite('biz-warehouse');
