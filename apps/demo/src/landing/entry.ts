/**
 * ENTRY POINT OF THE LANDING BUNDLE.
 *
 * Built into one self-contained file (IIFE): the landing page is static, with
 * no bundler, and has no way to load modules with imports.
 */
import './ops-map.css';
import { autoMount, mountOpsMap, toggleSymptom } from './mount.js';

autoMount();

export { mountOpsMap, toggleSymptom };
