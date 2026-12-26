/**
 * The keys on an automation step's handle (#9306), the "automationStep" entry
 * of `services/localKeys.ts`: the shared reorder chord moves the step in its
 * list (as in every list with a user order), the same chord with Left / Right
 * moves it out of / into a condition or loop, and Delete deletes it.
 */
import { reorderShortcutDelta } from "@/hooks/useListReorder";
import { isMac } from "@/utils/platform";

/** What a key on a step's handle does. */
export type StepKeyAction =
  | { kind: "move"; delta: -1 | 1 }
  | { kind: "out" }
  | { kind: "into" }
  | { kind: "delete" };

/** The modifier state of a keydown. */
interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** What the keydown does on a step's handle, or `null` for any other key. */
export function stepKeyAction(event: KeyEventLike): StepKeyAction | null {
  const delta = reorderShortcutDelta(event);
  if (delta !== null) return { kind: "move", delta };
  const chord = (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey;
  if (chord && event.key === "ArrowLeft") return { kind: "out" };
  if (chord && event.key === "ArrowRight") return { kind: "into" };
  const plain = !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
  if (plain && event.key === "Delete") return { kind: "delete" };
  return null;
}

/** The handle's `aria-keyshortcuts` (Meta on macOS, Control elsewhere). */
export function stepKeyShortcuts(mac: boolean = isMac()): string {
  const mod = mac ? "Meta" : "Control";
  return ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]
    .map((arrow) => `${mod}+Shift+${arrow}`)
    .concat("Delete")
    .join(" ");
}

/** The key hint beside "Move out" / "Move into" in the step menu. */
export function stepMoveOutInHint(direction: "out" | "into", mac: boolean = isMac()): string {
  const arrow = direction === "out" ? "←" : "→";
  return mac ? `⌘⇧${arrow}` : `Ctrl+Shift+${arrow}`;
}
