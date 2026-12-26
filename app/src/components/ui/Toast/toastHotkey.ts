import { isMac } from "@/utils/platform";
import { formatComboForDisplay } from "@/services/keybindings";
import type { KeyCombo } from "@/types/keybindings";

/**
 * The chord that moves focus into the toast list (sonner's `hotkey`, #5316).
 *
 * sonner defaults to Alt+T and listens on `document` without `preventDefault`,
 * so in a terminal readline's transpose-words (Alt+T) also yanked focus out of
 * xterm whenever a toast was visible. The replacement chords are bound by no
 * app default and are not keys terminal programs use:
 *
 * - macOS: Cmd+Option+T (Cmd never reaches the shell keymap)
 * - Windows/Linux: Ctrl+Shift+F8 (a modifier variant, so a focused terminal's
 *   program keeps the bare function key)
 *
 * The array uses sonner's format: every entry must match, either as a
 * `KeyboardEvent` modifier property (`metaKey`) or as an `event.code` (`KeyT`).
 * It must never be empty: sonner checks `hotkey.every(…)`, which is true for
 * an empty list, so `[]` would steal focus on every key press.
 */
export function toastHotkey(mac: boolean = isMac()): string[] {
  return mac ? ["metaKey", "altKey", "KeyT"] : ["ctrlKey", "shiftKey", "F8"];
}

/** {@link toastHotkey} as the keybinding service's combo, for display. */
export function toastHotkeyCombo(mac: boolean = isMac()): KeyCombo {
  return mac ? { key: "T", meta: true, alt: true } : { key: "F8", ctrl: true, shift: true };
}

/**
 * The toast hotkey as the rest of the app writes keys (#8590): `Option+Cmd+T`
 * on macOS (#9144), `Ctrl+Shift+F8` elsewhere — never sonner's raw `ctrl+shift+F8`.
 */
export function toastHotkeyLabel(mac: boolean = isMac()): string {
  return formatComboForDisplay(toastHotkeyCombo(mac), mac);
}

/** The toast section's accessible name: "Notifications (Ctrl+Shift+F8)" (#8590). */
export function toastRegionLabel(mac: boolean = isMac()): string {
  return `Notifications (${toastHotkeyLabel(mac)})`;
}
