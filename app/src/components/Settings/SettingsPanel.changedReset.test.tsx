import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import { TooltipProvider } from "@/components/ui";
import { tooltipOf } from "@/test/tooltip";
import { clearOverrides, getOverrides, setOverrides } from "@/services/keybindings";
import { showUndoToast } from "@/utils/undoableDelete";
import { SettingsPanel } from "./SettingsPanel";

/**
 * What changed, and how to put it back (#8912): the Changed chip counts the
 * changed settings and shortcuts, "Reset this page" resets only that page with
 * one Undo (on Keyboard, its switches and shortcuts together, #8985), and a
 * per-setting reset keeps focus on the field and offers Undo.
 */

vi.mock("@/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

// The Undo toast is a live region of its own: a reset with one is spoken by the
// toast, never announced as well (#9025).
const announced = vi.hoisted(() => [] as string[]);
vi.mock("@/services/announcer", () => ({
  announce: (text: string) => announced.push(text),
}));

vi.mock("@/utils/undoableDelete", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/undoableDelete")>()),
  showUndoToast: vi.fn(() => "undo-toast"),
}));

// The Editor page's lazy Monaco/Shiki chunk is not under test here (#6548).
vi.mock("./EditorSettingsSection", () => ({ EditorSettingsSection: () => null }));

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue([]),
  getWslDistroName: vi.fn(() => null),
}));

const { invoke } = await import("@tauri-apps/api/core");
const mockedInvoke = vi.mocked(invoke);
const mockedUndoToast = vi.mocked(showUndoToast);

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

async function settle() {
  await act(async () => {
    for (let i = 0; i < 3; i++) await Promise.resolve();
  });
}

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId="settings-changed-reset-tab" isVisible={true} />
      </TooltipProvider>
    );
  });
  await settle();
}

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return container.querySelector<T>(`[data-testid='${id}']`);
}

async function click(id: string) {
  const el = byTestId(id);
  if (!el) throw new Error(`${id} not found`);
  await act(async () => el.click());
  await settle();
}

/** The Undo handler of the last undo toast. */
function lastUndo(): () => void {
  const calls = mockedUndoToast.mock.calls;
  const call = calls[calls.length - 1];
  if (!call) throw new Error("no undo toast shown");
  return call[1].onUndo;
}

describe("SettingsPanel — changed chip and resets (#8912)", () => {
  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    useAppStore.setState(useAppStore.getInitialState());
    mockedUndoToast.mockClear();
    announced.length = 0;
    clearOverrides();

    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "get_app_info") return Promise.resolve({ version: "0.0.0", gitHash: "abc" });
      if (cmd.startsWith("list_")) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
  });

  it("counts changed settings and changed shortcuts on the Changed chip", async () => {
    setOverrides([{ action: "toggle-sidebar", key: "Ctrl+Shift+Alt+F12" }]);
    await render();
    await act(async () => seedSettings({ combineEmoji: true, fontSize: 16 }));

    const chip = byTestId<HTMLButtonElement>("settings-changed-chip");
    expect(chip?.textContent).toBe("Changed · 3");
    expect(chip?.getAttribute("aria-pressed")).toBe("false");

    await click("settings-changed-chip");
    expect(byTestId<HTMLInputElement>("settings-search-input")?.value).toBe("changed");
    expect(byTestId("settings-changed-chip")?.getAttribute("aria-pressed")).toBe("true");
    // The changed shortcut is listed with the changed settings.
    expect(byTestId("settings-shortcut-result-toggle-sidebar")).not.toBeNull();
    expect(byTestId("settings-terminal-combine-emoji")).not.toBeNull();

    await click("settings-changed-chip");
    expect(byTestId<HTMLInputElement>("settings-search-input")?.value).toBe("");
  });

  it("resets only the shown page, and Undo brings it back", async () => {
    await render();
    await act(async () =>
      seedSettings({ combineEmoji: true, scrollbackBuffer: 5000, fontSize: 16 })
    );
    await click("settings-nav-terminal");

    const button = byTestId("settings-page-reset");
    expect(button?.textContent).toBe("Reset this page (2 changed)");
    await click("settings-page-reset");

    const reset = currentSettingsView();
    expect(reset.combineEmoji).toBeUndefined();
    expect(reset.scrollbackBuffer).toBeUndefined();
    // Appearance is another page: its font size stays.
    expect(reset.fontSize).toBe(16);
    expect(byTestId("settings-page-reset")).toBeNull();
    expect(mockedUndoToast).toHaveBeenCalledTimes(1);
    expect(mockedUndoToast.mock.calls[0][0]).toBe("Terminal page reset (2 settings)");
    // Spoken once, by the toast (#9025).
    expect(announced).not.toContain("Terminal page reset (2 settings)");

    await act(async () => lastUndo()());
    await settle();
    const undone = currentSettingsView();
    expect(undone.combineEmoji).toBe(true);
    expect(undone.scrollbackBuffer).toBe(5000);
    expect(undone.fontSize).toBe(16);
    expect(byTestId("settings-page-reset")?.textContent).toBe("Reset this page (2 changed)");
  });

  describe("on Keyboard, one reset for the switches and the shortcuts (#8985)", () => {
    const SHORTCUTS = [
      { action: "toggle-sidebar", key: "Ctrl+Shift+Alt+F12" },
      { action: "open-settings", key: "" },
    ];

    it("counts and resets the switches and the changed shortcuts together", async () => {
      setOverrides(SHORTCUTS);
      await render();
      await act(async () =>
        seedSettings({ terminalKeyPassthrough: false, keybindingOverrides: SHORTCUTS })
      );
      await click("settings-nav-keyboard");

      const button = byTestId("settings-page-reset");
      expect(button?.textContent).toBe("Reset this page (3 changed)");
      // The page's one reset keeps the old button's reason as its tooltip.
      expect(tooltipOf(button)).toContain("shell, tmux, vim");
      expect(button?.getAttribute("title")).toBeNull();
      // No second, red reset for the shortcuts alone.
      expect(byTestId("keyboard-settings-reset-all")).toBeNull();
      await click("settings-page-reset");

      expect(getOverrides()).toEqual([]);
      const reset = currentSettingsView();
      expect(reset.terminalKeyPassthrough).toBeUndefined();
      expect(reset.keybindingOverrides).toBeUndefined();
      expect(byTestId("settings-page-reset")).toBeNull();
      expect(byTestId("keybinding-changed-toggle-sidebar")).toBeNull();
      expect(mockedUndoToast).toHaveBeenCalledTimes(1);
      expect(mockedUndoToast.mock.calls[0][0]).toBe("Keyboard page reset (1 setting, 2 shortcuts)");
      expect(announced).not.toContain("Keyboard page reset (1 setting, 2 shortcuts)");
    });

    it("brings the switches and the shortcuts back with one Undo", async () => {
      setOverrides(SHORTCUTS);
      await render();
      await act(async () =>
        seedSettings({ terminalKeyPassthrough: false, keybindingOverrides: SHORTCUTS })
      );
      await click("settings-nav-keyboard");
      await click("settings-page-reset");

      await act(async () => lastUndo()());
      await settle();
      expect(getOverrides()).toEqual(SHORTCUTS);
      const undone = currentSettingsView();
      expect(undone.terminalKeyPassthrough).toBe(false);
      expect(undone.keybindingOverrides).toEqual(SHORTCUTS);
      expect(byTestId("settings-page-reset")?.textContent).toBe("Reset this page (3 changed)");
      expect(byTestId("keybinding-changed-toggle-sidebar")).not.toBeNull();
    });

    it("offers the page reset when only shortcuts are changed", async () => {
      setOverrides(SHORTCUTS);
      await render();
      await act(async () => seedSettings({ keybindingOverrides: SHORTCUTS }));
      await click("settings-nav-keyboard");

      expect(byTestId("settings-page-reset")?.textContent).toBe("Reset this page (2 changed)");
      expect(byTestId("settings-changed-chip")?.textContent).toBe("Changed · 2");
      await click("settings-page-reset");
      expect(getOverrides()).toEqual([]);
      expect(mockedUndoToast.mock.calls[0][0]).toBe("Keyboard page reset (2 shortcuts)");
    });

    it("leaves the shortcuts alone on another page", async () => {
      setOverrides(SHORTCUTS);
      await render();
      await act(async () => seedSettings({ combineEmoji: true, keybindingOverrides: SHORTCUTS }));
      await click("settings-nav-terminal");

      expect(byTestId("settings-page-reset")?.textContent).toBe("Reset this page (1 changed)");
      expect(tooltipOf(byTestId("settings-page-reset"))).toBeNull();
      await click("settings-page-reset");
      expect(getOverrides()).toEqual(SHORTCUTS);
      expect(currentSettingsView().keybindingOverrides).toEqual(SHORTCUTS);
    });
  });

  it("keeps focus on the field after Reset to default and offers Undo", async () => {
    await render();
    await act(async () => seedSettings({ combineEmoji: true }));
    await click("settings-nav-terminal");

    await click("settings-terminal-combine-emoji-reset");
    expect(currentSettingsView().combineEmoji).toBeUndefined();
    expect(document.activeElement).toBe(byTestId("settings-terminal-combine-emoji"));
    expect(mockedUndoToast).toHaveBeenCalledTimes(1);
    expect(mockedUndoToast.mock.calls[0][0]).toBe("Combine emoji (experimental) reset to default");
    // Spoken once, by the toast (#9025).
    expect(announced).not.toContain("Combine emoji (experimental) reset to default");

    await act(async () => lastUndo()());
    await settle();
    expect(currentSettingsView().combineEmoji).toBe(true);
  });
});
