import { useAppStore } from "@/store/appStore";
import type { Automation } from "@/types/generated/Automation";
import type { KeyCombo } from "@/types/keybindings";
import { isHotkeyOn } from "./shortcutKeyRules";

/**
 * "Reassign" a key an automation's hotkey holds to an app shortcut (#9142):
 * store the automation without its hotkey trigger on those keys. Resolves to
 * the automation as it was, for the Undo that saves it back.
 */
export async function releaseAutomationHotkey(
  automation: Automation,
  combo: KeyCombo | KeyCombo[]
): Promise<Automation> {
  const first = Array.isArray(combo) ? combo[0] : combo;
  if (first === undefined) return automation;
  await useAppStore.getState().saveAutomationToBackend({
    ...automation,
    triggers: automation.triggers.filter((trigger) => !isHotkeyOn(trigger, first)),
  });
  return automation;
}

/** Undo {@link releaseAutomationHotkey}: store the automation as it was. */
export async function restoreAutomation(automation: Automation): Promise<void> {
  await useAppStore.getState().saveAutomationToBackend(automation);
}
