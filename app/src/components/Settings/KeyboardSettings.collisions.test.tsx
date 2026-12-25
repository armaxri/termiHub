/**
 * Keys two actions share (#8910): Reset to default asks before it takes a key
 * another action holds, and a shared key is marked on both rows and on the
 * Keyboard entry of the Settings nav, however it came in.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { KeyboardSettings } from "./KeyboardSettings";
import { useSettingsNavAttention } from "./useSettingsNavAttention";
import { clearOverrides, formatActionBindings, setOverride } from "@/services/keybindings";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { currentSettingsView } from "@/store/settingsBridge";
import type { Attention } from "@/utils/attention";

const toastInfo = vi.hoisted(() => vi.fn());

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: toastInfo } };
});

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
const overrideOf = (action: string) =>
  (currentSettingsView().keybindingOverrides ?? []).find((o) => o.action === action)?.key;
const click = async (id: string) => {
  await act(async () => byTestId(id)!.click());
};

setupSettingsRegion();

beforeEach(() => {
  clearOverrides();
  toastInfo.mockClear();
  seedSettings({ editorShortcutDelegation: undefined, keybindingOverrides: undefined });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearOverrides();
});

describe("Reset to default onto a taken key (#8910)", () => {
  beforeEach(() => {
    // Ctrl+Tab was reassigned from Next tab to New terminal earlier.
    setOverride("next-tab", { key: "J", ctrl: true, shift: true });
    setOverride("new-terminal", { key: "Tab", ctrl: true });
  });

  it("shows the conflict notice instead of putting two actions on one key", async () => {
    await render();
    await click("keybinding-reset-next-tab");

    expect(notice()!.textContent).toContain(
      "The default “Ctrl+Tab” is already used by “New terminal”"
    );
    expect(byTestId("keybinding-conflict-reassign")?.textContent).toBe("Reassign");
    expect(byTestId("keybinding-conflict-show")?.textContent).toBe("Show “New terminal”");
    // Nothing changed yet.
    expect(formatActionBindings("next-tab")).toBe("Ctrl+Shift+J");
    expect(formatActionBindings("new-terminal")).toBe("Ctrl+Tab");
  });

  it("Cancel keeps both shortcuts", async () => {
    await render();
    await click("keybinding-reset-next-tab");
    await click("keybinding-conflict-cancel");
    expect(notice()).toBeNull();
    expect(formatActionBindings("next-tab")).toBe("Ctrl+Shift+J");
    expect(formatActionBindings("new-terminal")).toBe("Ctrl+Tab");
  });

  it("Reassign restores the default and takes it from the other action, with an Undo", async () => {
    await render();
    await click("keybinding-reset-next-tab");
    await click("keybinding-conflict-reassign");

    expect(overrideOf("next-tab")).toBeUndefined();
    expect(formatActionBindings("next-tab")).toContain("Ctrl+Tab");
    expect(formatActionBindings("new-terminal") ?? "").not.toContain("Ctrl+Tab");
    expect(notice()).toBeNull();
    expect(byTestId("keybinding-collision-next-tab")).toBeNull();

    const [message, opts] = toastInfo.mock.lastCall!;
    expect(message).toBe("Ctrl+Tab moved from New terminal to Next tab");
    await act(async () => opts.action.onClick());
    expect(formatActionBindings("next-tab")).toBe("Ctrl+Shift+J");
    expect(formatActionBindings("new-terminal")).toBe("Ctrl+Tab");
  });

  it("resets at once when the default is free", async () => {
    setOverride("new-terminal", null);
    await render();
    await click("keybinding-reset-next-tab");
    expect(notice()).toBeNull();
    expect(overrideOf("next-tab")).toBeUndefined();
  });
});

describe("a lasting mark on rows that share a key (#8910)", () => {
  it("marks both rows of a shared key and names the one that runs", async () => {
    // An update's new default, an import or an old reset left this behind.
    setOverride("open-settings", { key: "B", ctrl: true, shift: true });
    await render();

    const own = byTestId("keybinding-collision-open-settings")!;
    const theirs = byTestId("keybinding-collision-toggle-sidebar")!;
    expect(own.textContent).toContain("Also used by “Toggle sidebar”. Only “Toggle sidebar” runs.");
    expect(theirs.textContent).toContain(
      "Also used by “Open settings”. Only “Toggle sidebar” runs."
    );
    expect(byTestId("keybinding-collision-show-open-settings")?.textContent).toBe(
      "Show “Toggle sidebar”"
    );
    expect(byTestId("keybinding-collision-new-window")).toBeNull();
  });

  it("Change starts recording that row, and Show goes to the other one", async () => {
    setOverride("open-settings", { key: "B", ctrl: true, shift: true });
    await render();
    await click("keybinding-collision-show-open-settings");
    expect(document.activeElement).toBe(byTestId("keybinding-binding-toggle-sidebar"));
    await click("keybinding-collision-change-open-settings");
    expect(byTestId("keybinding-recording-hint-open-settings")).not.toBeNull();
  });

  it("marks nothing in the shipped defaults", async () => {
    await render();
    expect(container.querySelector('[data-testid^="keybinding-collision-"]')).toBeNull();
  });
});

describe("the Keyboard nav dot (#8910)", () => {
  let marks: Partial<Record<string, Attention>> = {};
  function Probe() {
    marks = useSettingsNavAttention();
    return null;
  }

  it("shows while saved shortcuts share a key", async () => {
    seedSettings({ keybindingOverrides: [{ action: "open-settings", key: "Ctrl+Shift+B" }] });
    await act(async () => root.render(<Probe />));
    expect(marks.keyboard).toEqual({ tone: "notice", label: "2 shortcuts share a key" });
  });

  it("is absent while every key is unique", async () => {
    await act(async () => root.render(<Probe />));
    expect(marks.keyboard).toBeUndefined();
  });
});
