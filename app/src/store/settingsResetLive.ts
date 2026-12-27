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
 *
 * The reset offers Undo (#9433): {@link snapshotSettingsLive} takes the
 * shortcuts and layout before it, {@link applySettingsUndoLive} puts them back
 * in this window and {@link broadcastSettingsResetUndo} in every other one, on
 * the same event with the snapshot as its payload.
 */

import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";

import { clearOverrides, getOverrides, replaceOverrides } from "@/services/keybindings";
import type { LayoutConfig } from "@/types/connection";
import type { KeybindingOverrideEntry } from "@/types/keybindings";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { useAppStore } from "./appStoreHandle";

/**
 * Window-to-window event: a settings reset happened, apply it live. Without a
 * payload it is the reset; with a {@link SettingsResetUndoPayload} its Undo.
 */
export const SETTINGS_RESET_EVENT = "settings-reset-applied";

/** The startup-only settings state a reset changes, as it was before (#9433). */
export interface LiveSettingsSnapshot {
  /** The keybinding overrides in effect. */
  keybindingOverrides: KeybindingOverrideEntry[];
  /** The layout in effect, a write that still waits included. */
  layout: LayoutConfig;
}

/** The payload of {@link SETTINGS_RESET_EVENT} for an Undo. */
export interface SettingsResetUndoPayload {
  undo: LiveSettingsSnapshot;
}

/** The shortcuts and layout of this window, to put back on Undo. */
export function snapshotSettingsLive(): LiveSettingsSnapshot {
  return {
    keybindingOverrides: getOverrides(),
    layout: useAppStore.getState().layoutConfig,
  };
}

/** Undo a reset in this window: put the snapshot's shortcuts and layout back. */
export function applySettingsUndoLive(snapshot: LiveSettingsSnapshot): void {
  replaceOverrides(snapshot.keybindingOverrides);
  useAppStore.getState().restoreLayout(snapshot.layout);
}

function isUndoPayload(payload: unknown): payload is SettingsResetUndoPayload {
  return typeof payload === "object" && payload !== null && "undo" in payload;
}

/** Apply what a {@link SETTINGS_RESET_EVENT} carries: the reset, or its Undo. */
function applySettingsResetEvent(payload: unknown): void {
  if (isUndoPayload(payload)) applySettingsUndoLive(payload.undo);
  else applySettingsResetLive();
}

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

/** Tell every window (this one included) to undo the reset live. */
export async function broadcastSettingsResetUndo(snapshot: LiveSettingsSnapshot): Promise<void> {
  const payload: SettingsResetUndoPayload = { undo: snapshot };
  try {
    await Promise.resolve().then(() => emit(SETTINGS_RESET_EVENT, payload));
  } catch (err) {
    frontendLog("settings_reset", `Could not tell other windows: ${errorMessage(err)}`);
  }
}

let listening: Promise<UnlistenFn | null> | null = null;

/**
 * Apply every reset, and every Undo of one, a window announces, this one included. Idempotent: the
 * listener is registered once per window. A failure is logged, never thrown.
 */
export function listenForSettingsReset(): Promise<UnlistenFn | null> {
  listening ??= Promise.resolve()
    .then(() => listen(SETTINGS_RESET_EVENT, (event) => applySettingsResetEvent(event?.payload)))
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
