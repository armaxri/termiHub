/**
 * "Reset to safer defaults" and the JSON import replace every custom binding:
 * both confirm first with a summary of what changes, and offer a 10 s Undo that
 * restores the previous bindings exactly (#5375).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import type { ToastOptions } from "@/components/ui";
import type { KeybindingOverrideEntry } from "@/types/keybindings";
import { clearOverrides, getOverrides, setOverrides } from "@/services/keybindings";
import { serializeKeybindings } from "@/services/keybindingIo";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { currentSettingsView } from "@/store/settingsBridge";
import { UNDO_WINDOW_MS } from "@/utils/undoableDelete";
import { KeyboardSettings } from "./KeyboardSettings";

const toastInfo = vi.fn((_message: string, _opts?: ToastOptions) => "toast-id");
const { openDialog, readTextFile } = vi.hoisted(() => ({
  openDialog: vi.fn(),
  readTextFile: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: openDialog }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile }));
vi.mock("@/utils/cheatSheetPdf", () => ({ exportCheatSheet: vi.fn() }));
vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));
vi.mock("@/components/ui", async (orig) => ({
  ...(await orig<typeof import("@/components/ui")>()),
  toast: {
    info: (message: string, opts?: ToastOptions) => toastInfo(message, opts),
    error: vi.fn(),
    loading: vi.fn(),
  },
}));

/** The user's custom bindings before each test: three overrides, one unbound. */
const CUSTOM: KeybindingOverrideEntry[] = [
  { action: "toggle-sidebar", key: "Ctrl+Shift+Y" },
  { action: "new-terminal", key: "Ctrl+k Ctrl+j" },
  { action: "open-settings", key: "" },
];

let container: HTMLDivElement;
let root: Root;

async function renderComponent() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <KeyboardSettings />
      </TooltipProvider>
    );
  });
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function click(id: string) {
  const el = byTestId(id);
  expect(el, `${id} should be rendered`).not.toBeNull();
  await act(async () => {
    el!.click();
    await Promise.resolve();
  });
}

/** Run the Undo action of the last undo toast. */
async function undoLastToast() {
  const calls = toastInfo.mock.calls;
  const opts = calls[calls.length - 1]?.[1];
  expect(opts?.action?.label).toBe("Undo");
  await act(async () => {
    opts!.action!.onClick();
    await Promise.resolve();
  });
}

const persisted = () => currentSettingsView().keybindingOverrides ?? [];

setupSettingsRegion();

describe("KeyboardSettings — confirmed reset / import with undo (#5375)", () => {
  beforeEach(() => {
    toastInfo.mockClear();
    openDialog.mockReset();
    readTextFile.mockReset();
    setOverrides(CUSTOM);
    seedSettings({ keybindingOverrides: CUSTOM });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
  });

  describe("Reset to safer defaults", () => {
    it("asks first with a summary, and resets on confirm", async () => {
      await renderComponent();
      await click("keyboard-settings-reset-all");

      // Nothing changes until the user confirms.
      expect(getOverrides()).toEqual(CUSTOM);
      expect(byTestId("confirm-keybinding-replace-dialog")?.textContent).toContain(
        "3 custom bindings will be replaced with the built-in defaults."
      );

      await click("confirm-keybinding-replace-confirm");

      expect(getOverrides()).toEqual([]);
      expect(persisted()).toEqual([]);
      expect(toastInfo).toHaveBeenCalledWith(
        "Keyboard shortcuts reset to safer defaults",
        expect.objectContaining({ duration: UNDO_WINDOW_MS, testId: "keybinding-undo-toast" })
      );
    });

    it("cancel leaves every custom binding in place", async () => {
      await renderComponent();
      await click("keyboard-settings-reset-all");
      await click("confirm-keybinding-replace-cancel");

      expect(getOverrides()).toEqual(CUSTOM);
      expect(persisted()).toEqual(CUSTOM);
      expect(byTestId("confirm-keybinding-replace-dialog")).toBeNull();
      expect(toastInfo).not.toHaveBeenCalled();
    });

    it("Undo restores exactly the previous bindings", async () => {
      await renderComponent();
      await click("keyboard-settings-reset-all");
      await click("confirm-keybinding-replace-confirm");
      await undoLastToast();

      expect(getOverrides()).toEqual(CUSTOM);
      expect(persisted()).toEqual(CUSTOM);
      expect(byTestId("keybinding-unbind-open-settings")).toBeNull(); // still unbound
    });

    it("resets at once when there are no custom bindings to lose", async () => {
      clearOverrides();
      seedSettings({ keybindingOverrides: undefined });
      await renderComponent();
      await click("keyboard-settings-reset-all");

      expect(byTestId("confirm-keybinding-replace-dialog")).toBeNull();
      expect(getOverrides()).toEqual([]);
    });
  });

  describe("JSON import (#8911)", () => {
    const IMPORTED: KeybindingOverrideEntry[] = [{ action: "toggle-sidebar", key: "Alt+B" }];

    async function startImport(json = serializeKeybindings(IMPORTED, "linux")) {
      openDialog.mockResolvedValue("/tmp/shortcuts.json");
      readTextFile.mockResolvedValue(json);
      await renderComponent();
      await click("keyboard-settings-import-json");
      await act(async () => {
        await Promise.resolve();
      });
    }

    const dialogText = () => byTestId("confirm-keybinding-import-dialog")?.textContent ?? "";

    it("previews what changes, and imports on confirm", async () => {
      await startImport();

      expect(getOverrides()).toEqual(CUSTOM);
      expect(dialogText()).toContain(
        "3 custom bindings will be replaced. 1 shortcut from this file will change."
      );
      expect(byTestId("keybinding-import-change-toggle-sidebar")?.textContent).toContain(
        "Toggle sidebar: Ctrl+Shift+Y → Alt+B"
      );

      await click("confirm-keybinding-import-confirm");

      expect(getOverrides()).toEqual(IMPORTED);
      expect(persisted()).toEqual(IMPORTED);
      expect(toastInfo).toHaveBeenCalledWith(
        "Imported 1 shortcut",
        expect.objectContaining({ testId: "keybinding-undo-toast" })
      );
    });

    it("previews even when there are no custom bindings to lose", async () => {
      clearOverrides();
      seedSettings({ keybindingOverrides: undefined });
      await startImport();

      expect(byTestId("confirm-keybinding-import-dialog")).not.toBeNull();
      expect(getOverrides()).toEqual([]);
    });

    it("lists conflicts, refused keys and unknown actions and does not apply them", async () => {
      await startImport(
        serializeKeybindings(
          [
            { action: "close-tab", key: "Ctrl+Alt+q" },
            { action: "no-such-action", key: "Ctrl+Alt+z" },
            { action: "new-terminal", key: "F5" },
            { action: "open-settings", key: "Ctrl+Shift+B" },
          ],
          "linux"
        )
      );

      expect(byTestId("keybinding-import-conflict-open-settings")?.textContent).toContain(
        "Takes Ctrl+Shift+B from “Toggle sidebar”"
      );
      expect(byTestId("keybinding-import-skip-no-such-action")?.textContent).toContain(
        "No such action in this version."
      );
      expect(byTestId("keybinding-import-skip-new-terminal")?.textContent).toContain(
        "stays with terminal programs"
      );

      await click("confirm-keybinding-import-confirm");

      expect(getOverrides()).toEqual([{ action: "close-tab", key: "Ctrl+Alt+q" }]);
      expect(toastInfo).toHaveBeenCalledWith(
        "Imported 1 shortcut, skipped 3",
        expect.objectContaining({ testId: "keybinding-undo-toast" })
      );
    });

    it("offers Cmd to Ctrl for a Mac file, on by default", async () => {
      await startImport(serializeKeybindings([{ action: "close-tab", key: "Cmd+Alt+q" }], "mac"));

      const convert = byTestId("keybinding-import-convert");
      expect(convert?.getAttribute("aria-checked") ?? convert?.getAttribute("data-state")).toMatch(
        /true|checked/
      );
      await click("confirm-keybinding-import-confirm");

      expect(getOverrides()).toEqual([{ action: "close-tab", key: "Ctrl+Alt+q" }]);
    });

    it("cancel leaves every custom binding in place", async () => {
      await startImport();
      await click("confirm-keybinding-import-cancel");

      expect(getOverrides()).toEqual(CUSTOM);
      expect(persisted()).toEqual(CUSTOM);
      expect(toastInfo).not.toHaveBeenCalled();
    });

    it("Undo restores exactly the previous bindings", async () => {
      await startImport();
      await click("confirm-keybinding-import-confirm");
      await undoLastToast();

      expect(getOverrides()).toEqual(CUSTOM);
      expect(persisted()).toEqual(CUSTOM);
    });
  });
});
