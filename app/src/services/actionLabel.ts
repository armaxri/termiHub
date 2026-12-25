import { getActionAccelerator, getDefaultBindings } from "@/services/keybindings";
import { commandStateLabel, type CommandToggleState } from "@/services/commandStateLabels";

/**
 * One name per action (#8735). The command palette, Settings ▸ Keyboard, the
 * shortcuts overlay, the terminal toolbar and its "…" menu, the terminal and
 * tab menus, the gear menu, the file editor's context menu and the serial rows
 * (#8743) all name an action from here, so the key a menu row shows matches
 * the name the user finds in Keyboard settings and types into the palette.
 *
 * The name is the action's keybinding label (`services/keybindings.ts`). A
 * toggle, given the state its name is made from, says what it does now
 * (`commandStateLabels`, #8734): "Pin tab" or "Unpin tab" where the base name is
 * "Pin or unpin tab".
 */

/** The part of the app state an action's name may be made from. */
export type ActionLabelState = Partial<CommandToggleState>;

/**
 * The action's name, or its state form when `state` holds what that is made
 * from. An unknown action is returned as its id, so a typo shows up in the UI
 * and in tests instead of rendering an empty row.
 */
export function actionLabel(action: string, state?: ActionLabelState): string {
  if (state) {
    const stateLabel = commandStateLabel(action, state);
    if (stateLabel !== null) return stateLabel;
  }
  const binding = getDefaultBindings().find((b) => b.action === action);
  if (!binding) return action;
  return binding.displayLabel ?? binding.label;
}

/**
 * The action's name with its effective key, for a tooltip:
 * `"Split right (Cmd+D)"`. The bare name while the action has no key.
 */
export function actionTitle(action: string, state?: ActionLabelState): string {
  const name = actionLabel(action, state);
  const accelerator = getActionAccelerator(action);
  return accelerator ? `${name} (${accelerator})` : name;
}

/**
 * The label and key of a menu entry built as data (`{ label, shortcut, … }`):
 * spread it in, so the entry cannot name the action one way and show another
 * action's key.
 */
export function actionMenuEntry(
  action: string,
  state?: ActionLabelState
): { label: string; shortcut: string | null } {
  return { label: actionLabel(action, state), shortcut: getActionAccelerator(action) };
}
