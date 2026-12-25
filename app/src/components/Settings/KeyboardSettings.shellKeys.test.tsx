/**
 * A shortcut the shell keeps (#8909): with pass-through on, a focused
 * terminal hands Ctrl+letter, Ctrl+\ [ ] and Alt+letter to the shell, so an
 * app shortcut on such a key never fires there. The recorder says so, as the
 * automation hotkey field does, and the row of such a binding is marked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { KeyboardSettings } from "./KeyboardSettings";
import { clearOverrides, formatActionBindings, setOverride } from "@/services/keybindings";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { useAppStore } from "@/store/appStore";

vi.mock("@/utils/cheatSheetPdf", () => ({
  exportCheatSheet: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <KeyboardSettings />
      </TooltipProvider>
    );
  });
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const notice = () => byTestId("keyboard-settings-conflict");
const scopeNote = (action: string) => byTestId(`keybinding-scope-note-${action}`);

/** Dispatch a keydown on the focused element, the way a real key press arrives. */
function press(key: string, init: KeyboardEventInit = {}) {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  });
}

/** Record `key` for `action` and let the chord window elapse. */
async function record(action: string, key: string, init: KeyboardEventInit) {
  await act(async () => byTestId(`keybinding-change-${action}`)!.click());
  press(key, init);
  await act(async () => {
    vi.advanceTimersByTime(2000);
    await Promise.resolve();
  });
}

setupSettingsRegion();

beforeEach(() => {
  vi.useFakeTimers();
  clearOverrides();
  seedSettings({ keybindingOverrides: undefined, terminalKeyPassthrough: undefined });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearOverrides();
  vi.useRealTimers();
});

describe("recording a key the shell keeps (#8909)", () => {
  it("sets Ctrl+K but warns that a terminal keeps it", async () => {
    await render();
    await record("open-settings", "k", { ctrlKey: true, code: "KeyK" });

    expect(formatActionBindings("open-settings")).toBe("Ctrl+K");
    expect(notice()!.textContent).toContain(
      "Ctrl+K stays with the shell while a terminal has the focus, so this shortcut works " +
        "everywhere else. Add Shift to make it work in terminals too."
    );
    expect(notice()!.querySelector('[role="alert"]')).not.toBeNull();
    // Ctrl+Shift+K is Clear terminal's, so no Shift variant is offered.
    expect(byTestId("keybinding-shell-use-alternative")).toBeNull();
  });

  it("offers a free Shift variant, which switches to it and closes the warning", async () => {
    await render();
    await record("open-settings", "r", { ctrlKey: true, code: "KeyR" });
    expect(notice()!.textContent).toContain("Ctrl+R stays with the shell");
    expect(byTestId("keybinding-shell-use-alternative")?.textContent).toBe("Use Ctrl+Shift+R");

    await act(async () => byTestId("keybinding-shell-use-alternative")!.click());
    expect(formatActionBindings("open-settings")).toBe("Ctrl+Shift+R");
    expect(notice()).toBeNull();
    expect(byTestId("keyboard-settings-announcement")?.textContent).toBe(
      "Open settings shortcut set to Ctrl+Shift+R."
    );
  });

  it("warns for Alt+B too", async () => {
    await render();
    await record("open-settings", "b", { altKey: true, code: "KeyB" });
    expect(formatActionBindings("open-settings")).toBe("Alt+B");
    expect(notice()!.textContent).toContain("Alt+B stays with the shell");
  });

  it("does not warn for Ctrl+Shift+R", async () => {
    await render();
    await record("open-settings", "R", { ctrlKey: true, shiftKey: true, code: "KeyR" });
    expect(formatActionBindings("open-settings")).toBe("Ctrl+Shift+R");
    expect(notice()).toBeNull();
  });

  it("does not warn for a Cmd-based combination", async () => {
    await render();
    await record("open-settings", "k", { metaKey: true, ctrlKey: true, code: "KeyK" });
    expect(notice()).toBeNull();
  });

  it("does not warn while pass-through is off", async () => {
    seedSettings({ terminalKeyPassthrough: false });
    await render();
    await record("open-settings", "k", { ctrlKey: true, code: "KeyK" });
    expect(formatActionBindings("open-settings")).toBe("Ctrl+K");
    expect(notice()).toBeNull();
  });

  it("does not warn for an action that never fires in a terminal", async () => {
    await render();
    await record("editor-save", "k", { ctrlKey: true, code: "KeyK" });
    expect(formatActionBindings("editor-save")).toBe("Ctrl+K");
    expect(notice()).toBeNull();
  });
});

describe("the row of a binding the shell keeps (#8909)", () => {
  it("is marked, and the mark follows the pass-through switch", async () => {
    setOverride("open-settings", { key: "r", ctrl: true });
    await render();
    expect(scopeNote("open-settings")?.textContent).toBe(
      "Not in a focused terminal: the program there keeps the key"
    );

    await act(async () => {
      await useAppStore.getState().updateSettingsWith((s) => ({
        ...s,
        terminalKeyPassthrough: false,
      }));
    });
    expect(scopeNote("open-settings")).toBeNull();
  });

  it("is not marked for an action that never fires in a terminal", async () => {
    // The shipped Ctrl+S / Ctrl+F of the file editor stay with the shell on purpose.
    await render();
    expect(scopeNote("editor-save")).toBeNull();
    expect(scopeNote("open-settings")).toBeNull();
  });
});
