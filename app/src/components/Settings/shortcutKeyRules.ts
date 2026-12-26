import type { KeyCombo, ShortcutScope } from "@/types/keybindings";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationTrigger } from "@/types/generated/AutomationTrigger";
import {
  DEFAULT_BINDINGS,
  checkConflict,
  firesOnlyInItsOwnView,
  formatBindingForDisplay,
  getActionScope,
  isUnboundCombo,
  parseBinding,
  suggestedModifiersText,
} from "@/services/keybindings";
import { quoteName } from "@/utils/joinWords";
import { isPlainFunctionKey } from "./keybindingRecorder";

/**
 * The one rule set for "can these keys be a shortcut" (#9142), read by both
 * key recorders: Settings ▸ Keyboard shortcuts and the automation hotkey
 * field. Same job, same rules, so the two cannot drift apart again.
 */

/** Where an automation hotkey answers: everywhere, like a global action. */
export const AUTOMATION_HOTKEY_SCOPE: ShortcutScope = "global";

/** Why keys cannot be a shortcut in a scope. */
export type ShortcutKeyRefusal =
  /** A function key without Ctrl, Alt or Cmd stays with terminal programs (#4773). */
  | "plain-function-key"
  /** A key without Ctrl, Alt or Cmd would fire while the user types (#9142). */
  | "no-modifier";

/** The first step of a binding, or `null` for none. */
function firstStep(binding: KeyCombo | KeyCombo[]): KeyCombo | null {
  return (Array.isArray(binding) ? binding[0] : binding) ?? null;
}

/**
 * Why `binding` cannot be a shortcut of something that fires in `scope`, or
 * `null` when it can.
 *
 * - Actions that fire only in their own view (file browser, file editor,
 *   remote desktop) may use any key: Delete and F2 in the file browser.
 * - A function key needs Ctrl, Alt or Cmd, unless the action yields to a
 *   focused terminal; Shift alone does not count (#4773).
 * - Every other key needs Ctrl, Alt or Cmd: a plain letter, digit, Space or
 *   Enter would fire while typing in a field or a terminal. Shift alone does
 *   not count.
 *
 * Only a chord's first step is checked: that is the key that fires anywhere.
 */
export function shortcutKeyRefusal(
  binding: KeyCombo | KeyCombo[],
  scope: ShortcutScope
): ShortcutKeyRefusal | null {
  if (firesOnlyInItsOwnView(scope)) return null;
  const first = firstStep(binding);
  // Unbound, or a modifier-only chord (#4524): those have rules of their own.
  if (first === null || first.key === "") return null;
  if (isPlainFunctionKey(first))
    return scope === "yields-to-terminal" ? null : "plain-function-key";
  if (!first.ctrl && !first.alt && !first.meta) return "no-modifier";
  return null;
}

/** {@link shortcutKeyRefusal} for an app action. */
export function actionKeyRefusal(
  action: string,
  binding: KeyCombo | KeyCombo[]
): ShortcutKeyRefusal | null {
  return shortcutKeyRefusal(binding, getActionScope(action));
}

/**
 * The recorder's words for a key without a modifier (#9142): "N on its own
 * would fire while you type. Add Ctrl, Alt or Cmd. New terminal shortcut
 * unchanged."
 */
export function noModifierRejectionText(label: string, binding: KeyCombo | KeyCombo[]): string {
  const first = firstStep(binding);
  const keys = first ? formatBindingForDisplay(first) : "";
  return (
    `${keys} on its own would fire while you type. Add ${suggestedModifiersText()}. ` +
    `${label} shortcut unchanged.`
  );
}

/** The automation hotkey field's words for a refused key, or `null`. */
export function hotkeyRefusalText(combo: KeyCombo): string | null {
  switch (shortcutKeyRefusal(combo, AUTOMATION_HOTKEY_SCOPE)) {
    case "plain-function-key":
      return "That key stays with terminal programs. Add Ctrl or Alt.";
    case "no-modifier":
      return `Add ${suggestedModifiersText()} to the key.`;
    default:
      return null;
  }
}

/** The one combination a stored automation hotkey means, or `null`. */
export function hotkeyComboOf(binding: string): KeyCombo | null {
  if (binding.trim() === "") return null;
  const parsed = parseBinding(binding.trim());
  if (isUnboundCombo(parsed)) return null;
  return (Array.isArray(parsed) ? parsed[0] : parsed) ?? null;
}

/** Two combinations are the same keys, however they are written. */
function sameKeys(a: KeyCombo, b: KeyCombo): boolean {
  const key = (c: KeyCombo) =>
    [c.ctrl, c.shift, c.alt, c.meta].map(Boolean).join() + c.key.toLowerCase();
  return key(a) === key(b);
}

/** Whether an automation trigger is a hotkey on the keys of `combo`. */
export function isHotkeyOn(trigger: AutomationTrigger, combo: KeyCombo): boolean {
  const taken = trigger.kind === "hotkey" ? hotkeyComboOf(trigger.binding) : null;
  return taken !== null && sameKeys(taken, combo);
}

/** Who already answers to some keys: an app action or an automation's hotkey. */
export type ShortcutOwner =
  | { kind: "action"; action: string; label: string }
  | { kind: "automation"; automation: Automation; label: string };

/** What is being recorded, so that it is not its own conflict. */
export interface ShortcutOwnerQuery {
  /** The app action being recorded. */
  action?: string;
  /** The automations to check; leave out the one being edited. */
  automations: readonly Automation[];
}

/**
 * Who already answers to `binding`, across app shortcuts and automation
 * hotkeys, both ways (#9142), or `null`. App shortcuts win over hotkeys at
 * run time, so either way round one of the two stops working.
 *
 * An action that fires only in its own view never meets an automation
 * hotkey: neither is its conflict.
 */
export function findShortcutOwner(
  binding: KeyCombo | KeyCombo[],
  { action, automations }: ShortcutOwnerQuery
): ShortcutOwner | null {
  const first = firstStep(binding);
  if (first === null || first.key === "") return null;
  const labelOf = (id: string) => DEFAULT_BINDINGS.find((b) => b.action === id)?.label ?? id;

  const taken = checkConflict(binding, action);
  if (taken !== null && (action !== undefined || !firesOnlyInItsOwnView(getActionScope(taken)))) {
    return { kind: "action", action: taken, label: labelOf(taken) };
  }
  if (action !== undefined && firesOnlyInItsOwnView(getActionScope(action))) return null;

  const automation = automations.find((a) => a.triggers.some((t) => isHotkeyOn(t, first)));
  return automation ? { kind: "automation", automation, label: automation.name } : null;
}

/** "“Deploy”" for an action, "the automation “Deploy”" for an automation. */
export function shortcutOwnerName(owner: Pick<ShortcutOwner, "kind" | "label">): string {
  return owner.kind === "automation"
    ? `the automation ${quoteName(owner.label)}`
    : quoteName(owner.label);
}

/**
 * The one sentence both recorders open a taken-keys message with (#9142):
 * "“Ctrl+Alt+B” is already used by the automation “Deploy”." `isDefault`
 * says it is the default being restored (#8910).
 */
export function shortcutTakenText(
  binding: KeyCombo | KeyCombo[],
  owner: Pick<ShortcutOwner, "kind" | "label">,
  isDefault = false
): string {
  const keys = quoteName(formatBindingForDisplay(binding));
  return `${isDefault ? `The default ${keys}` : keys} is already used by ${shortcutOwnerName(owner)}.`;
}
