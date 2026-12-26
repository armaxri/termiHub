/**
 * The JSON import replaces every custom binding: it previews what changes
 * first, and offers a 10 s Undo that restores the previous bindings exactly
 * (#5375). Resetting every shortcut is the page's "Reset this page" (#8985),
 * covered in `SettingsPanel.changedReset.test.tsx`.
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
import { KeyboardSettings } from "./KeyboardSettings";
import { NOTHING_CHANGES_TEXT } from "./useKeybindingFileTransfer";
import { offReasonOf } from "@/test/offReason";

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

describe("KeyboardSettings — previewed import with undo (#5375)", () => {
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

    it("uses a normal Import button, since Undo follows (#8986)", async () => {
      await startImport();

      const confirm = byTestId("confirm-keybinding-import-confirm");
      expect(confirm?.className).toContain("ui-btn--primary");
      expect(confirm?.className).not.toContain("ui-btn--danger");
      expect(byTestId("confirm-keybinding-import-dialog")?.getAttribute("role")).toBe("dialog");
      expect(byTestId("confirm-keybinding-import-confirm-reason")).toBeNull();
    });

    describe("a file that would change nothing (#8986)", () => {
      /** Only an unknown action and a key kept for terminal programs. */
      const NOTHING = serializeKeybindings(
        [
          { action: "no-such-action", key: "Ctrl+Alt+z" },
          { action: "new-terminal", key: "F5" },
        ],
        "linux"
      );

      beforeEach(() => {
        clearOverrides();
        seedSettings({ keybindingOverrides: undefined });
      });

      it("greys Import out with the reason and shows no toast", async () => {
        await startImport(NOTHING);

        const confirm = byTestId("confirm-keybinding-import-confirm") as HTMLButtonElement;
        // Off with a reason (#9023): still focusable, described by the reason.
        expect(confirm.getAttribute("aria-disabled")).toBe("true");
        expect(offReasonOf(confirm)).toBe(NOTHING_CHANGES_TEXT);
        expect(byTestId("confirm-keybinding-import-confirm-reason")?.textContent).toBe(
          NOTHING_CHANGES_TEXT
        );
        expect(NOTHING_CHANGES_TEXT).toMatch(/^Nothing would change: /);

        await click("confirm-keybinding-import-confirm");

        expect(toastInfo).not.toHaveBeenCalled();
        expect(byTestId("confirm-keybinding-import-dialog")).not.toBeNull();
        expect(getOverrides()).toEqual([]);
      });

      it("leaves out the replaced sentence without custom bindings", async () => {
        await startImport(NOTHING);

        expect(dialogText()).toContain("0 shortcuts from this file will change, 2 will not.");
        expect(dialogText()).not.toContain("will be replaced");
      });

      it("turns Import on once a conflict is ticked", async () => {
        await startImport(
          serializeKeybindings([{ action: "open-settings", key: "Ctrl+Shift+B" }], "linux")
        );
        const confirm = () => byTestId("confirm-keybinding-import-confirm") as HTMLButtonElement;
        expect(confirm().getAttribute("aria-disabled")).toBe("true");

        await click("keybinding-import-take-open-settings");

        expect(confirm().getAttribute("aria-disabled")).toBeNull();
        expect(confirm().disabled).toBe(false);
        expect(byTestId("confirm-keybinding-import-confirm-reason")).toBeNull();
      });

      it("counts a custom binding going back to default as a change", async () => {
        setOverrides(CUSTOM);
        seedSettings({ keybindingOverrides: CUSTOM });
        await startImport(NOTHING);

        const confirm = byTestId("confirm-keybinding-import-confirm") as HTMLButtonElement;
        expect(confirm.disabled).toBe(false);
        expect(dialogText()).toContain("3 custom bindings will be replaced.");
      });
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
