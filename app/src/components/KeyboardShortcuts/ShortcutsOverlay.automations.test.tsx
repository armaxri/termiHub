/**
 * F1 lists every automation hotkey (#9776): one last "Automations" group, in
 * the words every key is shown in, found by its keys, each with a way to its
 * automation's editor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Automation } from "@/types/generated/Automation";
import { useAppStore } from "@/store/appStore";
import { automationLibraryState } from "@/store/slices/automationStoreState";
import { useAutomationEditor } from "@/components/AutomationEditor/automationEditorStore";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { ShortcutsOverlay } from "./ShortcutsOverlay";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

setupSettingsRegion();

const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";

function automation(id: string, name: string, binding?: string): Automation {
  return {
    id,
    name,
    tags: [],
    steps: [],
    triggers: binding === undefined ? [] : [{ kind: "hotkey", binding }],
    createdAt: "",
    updatedAt: "",
  };
}

let container: HTMLDivElement;
let root: Root;
const onOpenChange = vi.fn();

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function mount() {
  act(() => root.render(<ShortcutsOverlay open onOpenChange={onOpenChange} />));
}

function search(text: string) {
  const input = q("shortcuts-overlay-search") as HTMLInputElement;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_UA);
  useAppStore.setState(
    automationLibraryState([
      automation("n", "Restart nginx", "Shift+Alt+Cmd+K"),
      automation("m", "Manual only"),
    ])
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState(automationLibraryState([]));
  useAutomationEditor.getState().close();
  vi.restoreAllMocks();
  onOpenChange.mockReset();
});

describe("ShortcutsOverlay automations (#9776)", () => {
  it("lists automation hotkeys last, in display words, only those with a hotkey", () => {
    mount();
    const groups = [...document.querySelectorAll(".shortcut-group__label")].map(
      (el) => el.textContent
    );
    expect(groups[groups.length - 1]).toBe("Automations");
    const row = q("shortcut-automation-row-n")!;
    expect(row.textContent).toContain("Restart nginx");
    expect(q("shortcut-automation-key-n")!.textContent).toContain("Option+Shift+Cmd+K");
    expect(row.textContent).not.toContain("Shift+Alt+Cmd");
    expect(q("shortcut-automation-row-m")).toBeNull();
  });

  it("is found by a search for its keys", () => {
    mount();
    search("option shift cmd k");
    expect(q("shortcut-automation-row-n")).not.toBeNull();
    search("paste");
    expect(q("shortcut-automation-row-n")).toBeNull();
  });

  it("has no group when no automation has a hotkey", () => {
    useAppStore.setState(automationLibraryState([automation("m", "Manual only")]));
    mount();
    const groups = [...document.querySelectorAll(".shortcut-group__label")].map(
      (el) => el.textContent
    );
    expect(groups).not.toContain("Automations");
  });

  it("Change closes the overlay and opens that automation's editor", () => {
    mount();
    act(() => q("shortcut-automation-change-n")!.click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(useAutomationEditor.getState().editing).toMatchObject({
      automation: { id: "n" },
      triggers: true,
    });
  });
});
