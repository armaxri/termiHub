/**
 * The overlay answers "which keys exist" (#9775): with an empty search it
 * lists only actions that have a key, and ends with one line saying how many
 * have none, linking to Settings ▸ Keyboard filtered to them. A name search
 * still finds an unset action, as plain "Not set".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ShortcutsOverlay } from "./ShortcutsOverlay";
import { useAppStore } from "@/store/appStore";
import { clearOverrides, getDefaultBindings } from "@/services/keybindings";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { isShortcutSet, shortcutListModel, unsetShortcutCount } from "./shortcutListModel";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

const rowActions = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-testid^='shortcut-row-']")).map((r) =>
    r.dataset.testid!.replace("shortcut-row-", "")
  );

function search(text: string) {
  act(() => {
    const input = document.querySelector<HTMLInputElement>(
      'input[data-testid="shortcuts-overlay-search"]'
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ShortcutsOverlay — unset actions (#9775)", () => {
  beforeEach(() => {
    clearOverrides();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = (onOpenChange = vi.fn()) =>
    act(() => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={onOpenChange} />);
    });

  it("lists exactly the actions that have a key while the search is empty", () => {
    render();
    const bound = shortcutListModel(getDefaultBindings(), { include: isShortcutSet })
      .flatMap((g) => g.rows)
      .map((r) => r.action);
    expect(rowActions()).toEqual(bound);
    expect(rowActions()).not.toContain("new-connection");
    expect(document.querySelector("[data-testid^='shortcut-unset-']")).toBeNull();
  });

  it("ends with one line counting the actions with no key", () => {
    render();
    const count = unsetShortcutCount(getDefaultBindings());
    expect(count).toBeGreaterThan(0);
    const note = document.querySelector('[data-testid="shortcuts-overlay-unset-note"]');
    expect(note?.textContent).toBe(`${count} actions have no key. Set one in Settings ▸ Keyboard`);
  });

  it("finds an unset action by name, as plain Not set", () => {
    render();
    search("new connection");
    const row = document.querySelector('[data-testid="shortcut-row-new-connection"]');
    expect(row).not.toBeNull();
    expect(row?.querySelector("kbd")).toBeNull();
    expect(row?.querySelector(".unset-shortcut")?.textContent).toBe("Not set");
    expect(document.querySelector('[data-testid="shortcuts-overlay-unset-link"]')).not.toBeNull();
  });

  it("opens Settings ▸ Keyboard filtered to the unset rows from the link", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    const onOpenChange = vi.fn();
    render(onOpenChange);
    search("new connection");
    const link = document.querySelector<HTMLElement>(
      '[data-testid="shortcuts-overlay-unset-link"]'
    )!;
    act(() => link.click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "keyboard",
      shortcutSearch: "new connection",
      shortcutUnsetOnly: true,
    });
  });
});
