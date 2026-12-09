/**
 * "Reset all settings to defaults", applied live (#7138).
 *
 * The reset itself only rewrites the settings document. Two things are read
 * from that document once at startup and then live in memory: the keybinding
 * overrides (`services/keybindings`) and the layout / sidebar state
 * (`uiChromeSlice`, seeded in `startupSlice`). Left alone they keep the old
 * values active, and the next shortcut or layout edit writes them back to disk.
 *
 * {@link applySettingsResetLive} puts both back to the defaults in this window
 * and drops a layout write that still waits. {@link broadcastSettingsReset}
 * tells every other window to do the same; each window listens via
 * {@link listenForSettingsReset}, which `startupSlice` registers at startup.
 * Theme, zoom and every other setting already follow the settings region live.
 */

import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";

import { clearOverrides } from "@/services/keybindings";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { useAppStore } from "./appStoreHandle";

/** Window-to-window event: a settings reset happened, apply it live. */
export const SETTINGS_RESET_EVENT = "settings-reset-applied";

/** Put the startup-only settings state of this window back to the defaults. */
export function applySettingsResetLive(): void {
  clearOverrides();
  useAppStore.getState().resetLayoutToDefaults();
}

/** Tell every window (this one included) to apply the reset live. */
export async function broadcastSettingsReset(): Promise<void> {
  try {
    await Promise.resolve().then(() => emit(SETTINGS_RESET_EVENT));
  } catch (err) {
    // Outside Tauri (tests, a browser preview) there are no other windows.
    frontendLog("settings_reset", `Could not tell other windows: ${errorMessage(err)}`);
  }
}

let listening: Promise<UnlistenFn | null> | null = null;

/**
 * Apply every reset a window announces, this one included. Idempotent: the
 * listener is registered once per window. A failure is logged, never thrown.
 */
export function listenForSettingsReset(): Promise<UnlistenFn | null> {
  listening ??= Promise.resolve()
    .then(() => listen(SETTINGS_RESET_EVENT, () => applySettingsResetLive()))
    .then((unlisten) => unlisten ?? null)
    .catch((err: unknown) => {
      frontendLog("settings_reset", `Could not listen for resets: ${errorMessage(err)}`);
      listening = null;
      return null;
    });
  return listening;
}

/** Test-only: forget the registered listener. */
export function resetSettingsResetListenerForTest(): void {
  listening = null;
}
