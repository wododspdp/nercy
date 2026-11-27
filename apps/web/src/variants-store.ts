/**
 * И7 — хранилище вариантов. Отдельно от `sandbox-store`: варианты — набор снимков сети,
 * холст показывает один (активный). Переключение: текущая сеть холста сохраняется в
 * активный вариант, сеть выбранного — на холст (`loadVariantNet`).
 *
 * Первый вариант всегда «Как есть» (база сравнения); он создаётся из сети холста при
 * первом «＋ вариант». Живёт в памяти сеанса — перезагрузка страницы варианты не хранит
 * (сохранение версий — «🕘 Версии»).
 */
import { create } from 'zustand';
import { useSandboxStore, onNetReplaced } from './sandbox-store.js';
import type { SandboxNet, XY } from './logic/sandbox.js';
import type { RolloutLine } from './logic/rollout.js';

export interface Variant {
  id: string;
  name: string;
  net: SandboxNet;
  positions: Record<string, XY>;
  /** Д3: цена внедрения — статьи вилкой; свойство перехода от «Как есть», у базы нет */
  rollout?: RolloutLine[];
}

interface VariantsState {
  variants: Variant[];
  active: string | null;
  seq: number;
  /** ревью Д3 (H2): поколение набора — растёт при clear(); id вариантов после сброса повторяются (v0, v1…), и панель
   *  сравнения со снимком прежних сетей не имеет права читать по ним цены нового набора — она пересоздаётся */
  epoch: number;
  /** «＋ вариант»: копия того, что сейчас на холсте; становится активным */
  add: () => void;
  switchTo: (id: string) => void;
  remove: (id: string) => void;
  rename: (id: string, name: string) => void;
  /** снимок холста в активный вариант (перед сравнением/переключением) */
  syncActive: () => void;
  clear: () => void;
  /** Д3: статьи внедрения варианта; у «Как есть» — отказ (база, переходить не к чему) */
  setRollout: (id: string, lines: RolloutLine[]) => string | null;
}

const snap = (): { net: SandboxNet; positions: Record<string, XY> } => {
  const s = useSandboxStore.getState();
  return { net: structuredClone(s.net), positions: { ...s.positions } };
};

/**
 * Ревью a69554e (M1): лента утверждений — запись разговора о реальности, не часть варианта. При переходе между
 * вариантами (и удалении показанного) она идёт с холста в показываемую сеть — одна на все варианты.
 */
function withSharedClaims(net: SandboxNet): SandboxNet {
  const claims = useSandboxStore.getState().net.claims;
  const { claims: _c, ...rest } = net;
  return claims !== undefined ? { ...rest, claims } : rest;
}

export const useVariantsStore = create<VariantsState>((set, get) => ({
  variants: [],
  active: null,
  seq: 0,
  epoch: 0,

  syncActive: () => {
    const { active, variants } = get();
    if (active === null) return;
    const cur = snap();
    set({ variants: variants.map((v) => (v.id === active ? { ...v, ...cur } : v)) });
  },

  add: () => {
    let { variants, seq } = get();
    if (variants.length === 0) {
      variants = [{ id: 'v0', name: 'Как есть', ...snap() }];
    } else {
      get().syncActive();
      variants = get().variants;
    }
    seq += 1;
    const v: Variant = { id: `v${seq}`, name: `Вариант ${seq}`, ...snap() };
    set({ variants: [...variants, v], active: v.id, seq });
    useSandboxStore.setState({ message: `Создан «${v.name}» — копия текущей сети. Правьте её; «Как есть» не меняется.` });
  },

  switchTo: (id) => {
    const target = get().variants.find((v) => v.id === id);
    if (target === undefined || id === get().active) return;
    get().syncActive();
    const ok = useSandboxStore.getState().loadVariantNet(withSharedClaims(target.net), target.positions, `Показан вариант «${target.name}».`);
    if (ok) set({ active: id });
  },

  remove: (id) => {
    if (id === 'v0') return; // «Как есть» — база, не удаляется
    const { variants, active } = get();
    const rest = variants.filter((v) => v.id !== id);
    if (active === id) {
      const base = rest[0]!;
      // ревью И7: отказ загрузки (замок диагноза) — вариант НЕ удаляется, иначе на холсте остался бы удалённый
      if (!useSandboxStore.getState().loadVariantNet(withSharedClaims(base.net), base.positions, `Вариант удалён, показан «${base.name}».`)) return;
      set({ variants: rest.length > 1 ? rest : [], active: rest.length > 1 ? base.id : null });
      return;
    }
    set({ variants: rest.length > 1 ? rest : [], active: rest.length > 1 ? active : null });
  },

  rename: (id, name) => {
    const n = name.trim();
    if (n === '') return;
    set({ variants: get().variants.map((v) => (v.id === id ? { ...v, name: n } : v)) });
  },

  clear: () => set({ variants: [], active: null, seq: 0, epoch: get().epoch + 1 }),

  setRollout: (id, lines) => {
    if (id === 'v0') return '«Как есть» — база: внедрять нечего';
    if (!get().variants.some((v) => v.id === id)) return 'нет такого варианта';
    set({ variants: get().variants.map((v) => {
      if (v.id !== id) return v;
      const { rollout: _r, ...rest } = v;
      return lines.length > 0 ? { ...rest, rollout: lines.map((l) => ({ ...l })) } : rest;
    }) });
    return null;
  },
}));

/**
 * Ревью И7 (MED): сеть холста заменили извне (импорт, пресет, загрузка, сброс, челлендж) —
 * варианты были про другую сеть. Без сброса следующий «＋ вариант»/переключение записали бы
 * чужую сеть в активный вариант (вплоть до «Как есть»).
 */
onNetReplaced(() => {
  if (useVariantsStore.getState().variants.length > 0) useVariantsStore.getState().clear();
});
