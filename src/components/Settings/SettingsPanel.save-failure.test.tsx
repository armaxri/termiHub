/**
 * An honest settings save (#7135): "Saved" shows only once the save has
 * finished without error. A failed save shows "Not saved" beside the field,
 * announces it, puts the field back to the stored value, and toasts the
 * setting's name with a Retry that saves the edit again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { AppSettings } from "@/types/connection";
import { TooltipProvider, toast } from "@/components/ui";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { SettingsPanel } from "./SettingsPanel";

vi.mock("@/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue([]),
  getWslDistroName: vi.fn(() => null),
}));

const { invoke } = await import("@tauri-apps/api/core");
const mockedInvoke = vi.mocked(invoke);

const STORED: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
  defaultShellIntegration: true,
  updates: { autoCheck: true },
};

const TAB_ID = "dev0-settings-save-failure";
const FIELD_LABEL = "Add shell hook to new sessions automatically";

let container: HTMLDivElement;
let root: Root;
let saveFails: boolean;
let saves: AppSettings[];

async function settle() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

async function render() {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId={TAB_ID} isVisible={true} />
      </TooltipProvider>
    );
  });
  await settle();
}

function toggleEl(): HTMLElement {
  act(() => {
    container.querySelector<HTMLElement>("[data-testid='settings-nav-terminal']")?.click();
  });
  const el = container.querySelector<HTMLElement>(
    "[data-testid='settings-default-shell-integration']"
  );
  expect(el).not.toBeNull();
  return el!;
}

/** Edit the shell-hook toggle as a pointer user, then let the debounced save run. */
async function editAndSave() {
  const toggle = toggleEl();
  act(() => {
    toggle.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  });
  await act(async () => {
    toggle.click();
  });
  await act(async () => {
    vi.advanceTimersByTime(350);
  });
  await settle();
}

function ackText(): string {
  return container.querySelector("[data-testid='settings-saved-ack']")?.textContent ?? "";
}

function savedMarks(): Element[] {
  return Array.from(container.querySelectorAll("[data-testid='settings-saved-mark']"));
}

function notSavedMarks(): Element[] {
  return Array.from(container.querySelectorAll("[data-testid='settings-not-saved-mark']"));
}

setupSettingsRegion();

describe("SettingsPanel — honest save feedback (#7135)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    useAppStore.setState(useAppStore.getInitialState());
    seedSettings(STORED);
    saveFails = false;
    saves = [];

    mockedInvoke.mockImplementation((cmd, args) => {
      if (cmd === "save_settings") {
        saves.push((args as { settings: AppSettings }).settings);
        return saveFails
          ? Promise.reject(new Error("settings file is read-only"))
          : Promise.resolve(undefined);
      }
      if (cmd === "get_app_info") return Promise.resolve({ version: "0.0.0", gitHash: "abc" });
      if (cmd === "list_available_shells") return Promise.resolve([]);
      if (cmd === "get_default_shell") return Promise.resolve(null);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("shows 'Saved' once a save succeeds, and no failure toast", async () => {
    const failure = vi.spyOn(toast, "failure");
    await render();
    await editAndSave();

    expect(saves).toHaveLength(1);
    expect(saves[0].defaultShellIntegration).toBe(false);
    expect(savedMarks()).toHaveLength(1);
    expect(ackText()).toContain("Saved");
    expect(ackText()).not.toContain("Not saved");
    expect(failure).not.toHaveBeenCalled();
    expect(currentSettingsView().defaultShellIntegration).toBe(false);
  });

  it("does not show 'Saved' before the save has finished", async () => {
    let finish: () => void = () => {};
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "save_settings") return new Promise<void>((resolve) => (finish = resolve));
      return Promise.resolve(undefined);
    });
    await render();
    await editAndSave();

    expect(savedMarks()).toHaveLength(0);
    expect(ackText()).not.toContain("Saved");

    finish();
    await settle();
    expect(savedMarks()).toHaveLength(1);
  });

  it("on failure shows 'Not saved', announces it, puts the value back and toasts a Retry", async () => {
    saveFails = true;
    const failure = vi.spyOn(toast, "failure");
    const setEditorDirty = vi.fn();
    useAppStore.setState({ setEditorDirty });
    await render();
    await editAndSave();

    // No "Saved" anywhere; "Not saved" beside the field and in the live region.
    expect(savedMarks()).toHaveLength(0);
    expect(notSavedMarks()).toHaveLength(1);
    expect(toggleEl().closest("[data-settings-field]")!.contains(notSavedMarks()[0])).toBe(true);
    expect(ackText()).toContain("Not saved");
    expect(ackText()).toContain("the change was undone");

    // The screen matches what is stored again.
    expect(currentSettingsView().defaultShellIntegration).toBe(true);
    expect(toggleEl().getAttribute("aria-checked")).toBe("true");
    expect(setEditorDirty).toHaveBeenLastCalledWith(TAB_ID, false);

    // The toast names the setting and offers Retry.
    expect(failure).toHaveBeenCalledTimes(1);
    const shown = failure.mock.calls[0][0] as ToastFailure;
    expect(shown.title).toBe(`Couldn't save “${FIELD_LABEL}”`);
    expect(shown.retry).toBeTypeOf("function");
  });

  it("Retry saves the edit again and then shows 'Saved'", async () => {
    saveFails = true;
    const failure = vi.spyOn(toast, "failure");
    await render();
    await editAndSave();
    const retry = (failure.mock.calls[0][0] as ToastFailure).retry!;

    saveFails = false;
    await act(async () => {
      retry();
    });
    await settle();

    expect(saves).toHaveLength(2);
    expect(saves[1].defaultShellIntegration).toBe(false);
    expect(currentSettingsView().defaultShellIntegration).toBe(false);
    expect(failure).toHaveBeenCalledTimes(1);
    expect(ackText()).toContain("Saved");
    expect(ackText()).not.toContain("Not saved");
  });
});
