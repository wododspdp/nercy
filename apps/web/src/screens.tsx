/**
 * РЕЕСТР ЭКРАНОВ — вместо тернарной цепочки в `App.tsx`.
 *
 * Было: `view === 'today' ? <TodayPanel/> : view === 'gates' ? … : <GlossaryPanel/>`.
 * Новый вид без своей ветки молча открывал Справочник (аудит §6). Теперь карта
 * типизирована как `Record<View, …>`: забытый экран — ошибка компиляции, а не
 * тихая подмена. Заголовки и меню — в `screens-meta.ts`.
 */
import type { ComponentType } from 'react';
import type { View } from './store.js';
import { TodayPanel } from './components/TodayPanel.js';
import { GatesPanel } from './components/GatesPanel.js';
import { M3Panel } from './components/M3Panel.js';
import { FPanel } from './components/FPanel.js';
import { M5Panel } from './components/M5Panel.js';
import { GlossaryPanel } from './components/GlossaryPanel.js';
import { PoolPanel } from './components/PoolPanel.js';
import { CapstonePanel } from './components/CapstonePanel.js';
import { SandboxPanel } from './components/SandboxPanel.js';
import { ImportPanel } from './components/ImportPanel.js';
import { DesignerPanel } from './components/designer/DesignerPanel.js';
import { LearnPanel } from './components/designer/KnowledgeDrawer.js';

export const SCREENS: Record<View, ComponentType> = {
  import: ImportPanel,
  sandbox: SandboxPanel,
  designer: DesignerPanel,
  today: TodayPanel,
  pool: PoolPanel,
  capstone: CapstonePanel,
  gates: GatesPanel,
  m3: M3Panel,
  f: FPanel,
  m5: M5Panel,
  gloss: GlossaryPanel,
  trainer: SandboxPanel,
  learn: LearnPanel,
};
