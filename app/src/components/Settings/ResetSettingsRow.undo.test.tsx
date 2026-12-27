/**
 * "Reset all settings" offers Undo like every other reset in Settings (#9433):
 * the confirmation no longer says it cannot be undone, and one Undo puts back
 * the settings, the shortcuts and the layout, here and in the other windows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import type { AppSettings } from "@/types/connection";
import { DEFAULT_LAYOUT, LAYOUT_PRESETS } from "@/types/connection";
import { showUndoToast } from "@/utils/undoableDelete";
import { applySettingsPatch } from "@/store/settingsPatch";
import { useAppStore } from "@/store/appStore";
import { cancelDebouncedWrites } from "@/utils/debouncedWrites";
import { clearOverrides, getOverrides, setOverrides } from "@/services/keybindings";
import { SETTINGS_RESET_EVENT } from "@/store/settingsResetLive";
import type { SettingsUpdate } from "./GeneralSettings";
import { SettingsResetContext, type SettingsResetApi } from "./settingsResetUndo";
import {
  RESET_ALL_UNDO_TEST_ID,
  RESET_SETTINGS_DONE_MESSAGE,
  RESET_SETTINGS_MESSAGE,
  ResetSettingsRow,
} from "./ResetSettingsRow";

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), fireAndForget: vi.fn() }));
vi.mock("@/utils/undoableDelete", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/undoableDelete")>()),
  showUndoToast: vi.fn(() => "undo-toast"),
}));
vi.mock("./BackupExportDialog", () => ({ BackupExportDialog: () => null }));

const mockedUndoToast = vi.mocked(showUndoToast);

const SHORTCUT = [{ action: "open-settings", key: "Ctrl+Alt+J" }];

const changed: AppSettings = {
  version: "1",
  externalConnectionFiles: [{ path: "/c.json" } as never],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
  theme: "light",
  fontSize: 20,
  credentialStorageMode: "os_keychain",
  keybindingOverrides: SHORTCUT,
  layout: LAYOUT_PRESETS["zen"],
};

let container: HTMLDivElement;
let root: Root;
/** The settings document, as the panel's save keeps it. */
let doc: AppSettings;

function apply(update: SettingsUpdate): void {
  doc = typeof update === "function" ? update(doc) : update;
}

const panelApi: SettingsResetApi = {
  snapshot: () => doc,
  restore: (patch) => apply((prev) => applySettingsPatch(prev, patch)),
};

function q(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function click(testId: string): Promise<void> {
  const el = q(testId);
  if (!el) throw new Error(`missing ${testId}`);
  await act(async () => {
    el.click();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

async function render(withPanel = true): Promise<void> {
  const row = <ResetSettingsRow onChange={apply} />;
  await act(async () => {
    root.render(
      withPanel ? (
        <SettingsResetContext.Provider value={panelApi}>{row}</SettingsResetContext.Provider>
      ) : (
        row
      )
    );
  });
}

async function resetAll(): Promise<void> {
  await click("stored-data-reset-settings");
  await click("stored-data-reset-settings-confirm-confirm");
}

function lastUndo(): () => void {
  const calls = mockedUndoToast.mock.calls;
  const call = calls[calls.length - 1];
  if (!call) throw new Error("no undo toast shown");
  return call[1].onUndo;
}

describe("Reset all settings offers Undo (#9433)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useAppStore.setState({ layoutConfig: LAYOUT_PRESETS["zen"] });
    setOverrides(SHORTCUT);
    doc = changed;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    cancelDebouncedWrites();
    clearOverrides();
  });

  it("no longer says in the confirmation that it cannot be undone", async () => {
    expect(RESET_SETTINGS_MESSAGE).not.toMatch(/cannot be undone/i);
    await render();
    await click("stored-data-reset-settings");
    const dialog = q("stored-data-reset-settings-confirm-confirm")?.closest('[role="alertdialog"]');
    expect(dialog?.textContent).not.toMatch(/cannot be undone/i);
  });

  it("offers Undo in the shared toast after it runs, instead of a status beside the row", async () => {
    await render();
    await resetAll();
    expect(mockedUndoToast).toHaveBeenCalledTimes(1);
    expect(mockedUndoToast.mock.calls[0][0]).toBe(RESET_SETTINGS_DONE_MESSAGE);
    expect(mockedUndoToast.mock.calls[0][1].testId).toBe(RESET_ALL_UNDO_TEST_ID);
    expect(q("stored-data-reset-settings-status")?.textContent ?? "").toBe("");
  });

  it("puts back a changed theme, a shortcut override and the layout on Undo", async () => {
    await render();
    await resetAll();
    expect(doc.theme).toBeUndefined();
    expect(doc.keybindingOverrides).toBeUndefined();
    expect(getOverrides()).toEqual([]);
    expect(useAppStore.getState().layoutConfig).toEqual(DEFAULT_LAYOUT);

    await act(async () => lastUndo()());

    expect(doc.theme).toBe("light");
    expect(doc.fontSize).toBe(20);
    expect(doc.keybindingOverrides).toEqual(SHORTCUT);
    expect(doc.layout).toEqual(LAYOUT_PRESETS["zen"]);
    expect(doc.credentialStorageMode).toBe("os_keychain");
    expect(getOverrides()).toEqual(SHORTCUT);
    expect(useAppStore.getState().layoutConfig).toEqual(LAYOUT_PRESETS["zen"]);
  });

  it("tells the other windows to put the shortcuts and layout back", async () => {
    await render();
    await resetAll();
    expect(emit).toHaveBeenCalledWith(SETTINGS_RESET_EVENT);

    await act(async () => lastUndo()());
    await act(async () => {
      await Promise.resolve();
    });

    expect(emit).toHaveBeenLastCalledWith(SETTINGS_RESET_EVENT, {
      undo: { keybindingOverrides: SHORTCUT, layout: LAYOUT_PRESETS["zen"] },
    });
  });

  it("keeps the layout the window shows even when its write still waited", async () => {
    doc = { ...changed, layout: undefined };
    useAppStore.setState({ layoutConfig: LAYOUT_PRESETS["focus"] });
    await render();
    await resetAll();
    await act(async () => lastUndo()());
    expect(doc.layout).toEqual(LAYOUT_PRESETS["focus"]);
    expect(useAppStore.getState().layoutConfig).toEqual(LAYOUT_PRESETS["focus"]);
  });

  it("says it is done beside the row outside the Settings panel, where there is no Undo", async () => {
    await render(false);
    await resetAll();
    expect(mockedUndoToast).not.toHaveBeenCalled();
    expect(q("stored-data-reset-settings-status")?.textContent).toBe(RESET_SETTINGS_DONE_MESSAGE);
  });
});
