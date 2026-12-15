import type { KeyBinding } from "@/types/keybindings";

/**
 * Two-key actions in Settings ▸ Keyboard (#6549). A pair (#6478) is one
 * user-facing action with a bare key that yields to a focused terminal and a
 * modifier key that works there too (F1 and Ctrl+F1). Settings keeps one row per
 * key so each can be changed, but names both rows after the one action, says
 * where each key works, and keeps the two rows together.
 */

/** The action a binding is the second key of, or the binding itself. */
function pairLead(binding: KeyBinding, all: readonly KeyBinding[]): KeyBinding {
  if (!binding.sameActionAs) return binding;
  return all.find((b) => b.action === binding.sameActionAs) ?? binding;
}

/** Whether the binding is one key of a two-key action. */
function isPaired(binding: KeyBinding, all: readonly KeyBinding[]): boolean {
  return binding.sameActionAs !== undefined || all.some((b) => b.sameActionAs === binding.action);
}

/** The name of a Settings row: both keys of a pair carry the action's one name. */
export function settingsRowLabel(binding: KeyBinding, all: readonly KeyBinding[]): string {
  const lead = pairLead(binding, all);
  return lead.displayLabel ?? lead.label;
}

/**
 * The sub-line of the pair key that also works in a focused terminal. The other
 * key already says it does not (the yields-to-terminal note), so it gets none.
 */
export function pairKeyNote(binding: KeyBinding, all: readonly KeyBinding[]): string | null {
  if (!isPaired(binding, all) || binding.scope === "yields-to-terminal") return null;
  return "Also works in a focused terminal";
}

/** Put each second key right after its action; anything else keeps its order. */
export function orderKeyPairs(bindings: readonly KeyBinding[]): KeyBinding[] {
  const present = new Set(bindings.map((b) => b.action));
  const ordered: KeyBinding[] = [];
  for (const binding of bindings) {
    if (binding.sameActionAs && present.has(binding.sameActionAs)) continue;
    ordered.push(binding, ...bindings.filter((b) => b.sameActionAs === binding.action));
  }
  return ordered;
}
