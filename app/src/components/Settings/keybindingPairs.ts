import type { KeyBinding } from "@/types/keybindings";

/**
 * Two-key actions in Settings ▸ Keyboard (#6549). A pair (#6478) is one
 * user-facing action with a bare key that yields to a focused terminal and a
 * modifier key that works there too (F1 and Ctrl+F1). Settings keeps one row per
 * key so each can be changed; the shared shortcut list (#9774) names both rows
 * after the one action and keeps them together, and this says where each key
 * works.
 */

/** Whether the binding is one key of a two-key action. */
function isPaired(binding: KeyBinding, all: readonly KeyBinding[]): boolean {
  return binding.sameActionAs !== undefined || all.some((b) => b.sameActionAs === binding.action);
}

/**
 * The sub-line of the pair key that also works in a focused terminal. The other
 * key already says it does not (the yields-to-terminal note), so it gets none.
 */
export function pairKeyNote(binding: KeyBinding, all: readonly KeyBinding[]): string | null {
  if (!isPaired(binding, all) || binding.scope === "yields-to-terminal") return null;
  return "Also works in a focused terminal";
}
