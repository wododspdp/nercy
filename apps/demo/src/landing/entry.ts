/**
 * ТОЧКА ВХОДА БАНДЛА ДЛЯ ЛЕНДИНГА.
 *
 * Собирается в один самодостаточный файл (IIFE): лендинг example.com — статика
 * без сборщика, и подключать туда модули с импортами нечем.
 */
import './ops-map.css';
import { autoMount, mountOpsMap, toggleSymptom } from './mount.js';

autoMount();

export { mountOpsMap, toggleSymptom };
