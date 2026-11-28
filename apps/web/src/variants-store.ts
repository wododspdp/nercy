/**
 * The variants storage. Separate from `sandbox-store`: variants are a set of network snapshots,
 * the canvas shows one (the active one). Switching: the current canvas network is saved into
 * the active variant, the selected variant's network goes onto the canvas (`loadVariantNet`).
 *
 * The first variant is always "as is" (the comparison base); it is created from the canvas network at
 * the first "＋ variant". It lives in session memory — a page reload does not keep variants
 * (versions are saved through "🕘 versions").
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
  /** the rollout price — items with a range; a property of the transition from "as is", the base has none */
  rollout?: RolloutLine[];
}

interface VariantsState {
  variants: Variant[];
  active: string | null;
  seq: number;
  /** the generation of the set — grows on clear(); variant ids repeat after a reset (v0, v1…), and the comparison panel
   *  holding a snapshot of earlier networks must not read prices of the new set by them — it is recreated */
  epoch: number;
  /** "＋ variant": a copy of what is on the canvas now; becomes active */
  add: () => void;
  switchTo: (id: string) => void;
  remove: (id: string) => void;
  rename: (id: string, name: string) => void;
  /** a snapshot of the canvas into the active variant (before a comparison/switch) */
  syncActive: () => void;
  clear: () => void;
  /** the variant's rollout items; for "as is" — a refusal (the base, nothing to transition to) */
  setRollout: (id: string, lines: RolloutLine[]) => string | null;
}

const snap = (): { net: SandboxNet; positions: Record<string, XY> } => {
  const s = useSandboxStore.getState();
  return { net: structuredClone(s.net), positions: { ...s.positions } };
};

/**
 * The claims feed is a record of a conversation about reality, not part of a variant. On a move between
 * variants (and on removing the shown one) it goes from the canvas into the shown network — one for all variants.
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
    if (id === 'v0') return; // "as is" is the base, it is not removed
    const { variants, active } = get();
    const rest = variants.filter((v) => v.id !== id);
    if (active === id) {
      const base = rest[0]!;
      // a load refusal (the diagnosis lock) — the variant is NOT removed, otherwise the removed one would stay on the canvas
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
 * The canvas network was replaced from outside (import, preset, load, reset, challenge) —
 * the variants were about another network. Without a reset the next "＋ variant"/switch would write
 * a foreign network into the active variant (up to "as is").
 */
onNetReplaced(() => {
  if (useVariantsStore.getState().variants.length > 0) useVariantsStore.getState().clear();
});
