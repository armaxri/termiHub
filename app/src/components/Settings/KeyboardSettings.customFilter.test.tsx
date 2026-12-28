/**
 * Settings ▸ Keyboard lists 86 actions (#8913): a "Changed only" chip lists just
 * the shortcuts the user changed, the page actions sit above the groups, and a
 * Settings search hit lands on its row with focus.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import type { KeybindingOverrideEntry } from "@/types/keybindings";
import { clearOverrides, getDefaultBindings, setOverrides } from "@/services/keybindings";
import { isShortcutSet } from "@/components/KeyboardShortcuts/shortcutListModel";
import { isShortcutCategoryVisible } from "@/utils/experimentalTypes";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { KeyboardSettings } from "./KeyboardSettings";
import { SETTINGS_ANCHOR_FLASH_ATTR } from "./settingsAnchors";

vi.mock("@/utils/cheatSheetPdf", () => ({ exportCheatSheet: vi.fn() }));
vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

/** Two changed shortcuts, one of them cleared. */
const CUSTOM: KeybindingOverrideEntry[] = [
  { action: "toggle-sidebar", key: "Ctrl+Shift+Y" },
  { action: "open-settings", key: "" },
];

let container: HTMLDivElement;
let root: Root;

async function renderComponent(props: Parameters<typeof KeyboardSettings>[0] = {}) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <KeyboardSettings {...props} />
      </TooltipProvider>
    );
  });
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const rowActions = () =>
  Array.from(container.querySelectorAll<HTMLElement>("[data-testid^='keybinding-row-']")).map(
    (row) => row.dataset.testid?.replace("keybinding-row-", "")
  );

async function click(id: string) {
  const el = byTestId(id);
  expect(el, `${id} should be rendered`).not.toBeNull();
  await act(async () => {
    el!.click();
    await Promise.resolve();
  });
}

setupSettingsRegion();

describe("KeyboardSettings — changed filter, actions on top, landing on a row (#8913)", () => {
  beforeEach(() => {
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

  describe("Changed only", () => {
    it("is a pressable Settings chip that counts the changed shortcuts", async () => {
      await renderComponent();
      const chip = byTestId("keyboard-settings-changed-only");
      expect(chip?.tagName).toBe("BUTTON");
      expect(chip?.className).toContain("ui-chip");
      expect(chip?.getAttribute("aria-pressed")).toBe("false");
      expect(chip?.textContent).toBe("Changed only · 2");
    });

    it("lists only the changed shortcuts while pressed, and every row again after", async () => {
      await renderComponent();
      const all = rowActions().length;
      expect(all).toBeGreaterThan(2);

      await click("keyboard-settings-changed-only");
      expect(byTestId("keyboard-settings-changed-only")?.getAttribute("aria-pressed")).toBe("true");
      expect(rowActions().sort()).toEqual(["open-settings", "toggle-sidebar"]);

      await click("keyboard-settings-changed-only");
      expect(rowActions()).toHaveLength(all);
    });

    it("combines with the shortcut search", async () => {
      await renderComponent();
      await click("keyboard-settings-changed-only");
      const input = byTestId("keyboard-settings-search") as HTMLInputElement;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, "sidebar");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(rowActions()).toEqual(["toggle-sidebar"]);
    });

    it("says so when nothing is changed", async () => {
      clearOverrides();
      seedSettings({ keybindingOverrides: undefined });
      await renderComponent();
      expect(byTestId("keyboard-settings-changed-only")?.textContent).toBe("Changed only · 0");
      await click("keyboard-settings-changed-only");
      expect(rowActions()).toEqual([]);
      expect(byTestId("keyboard-settings-no-match")?.textContent).toContain("No changed shortcuts");
    });

    it("the table search finds the changed rows by 'changed' and by 'custom'", async () => {
      await renderComponent({ requestedQuery: "changed" });
      expect(rowActions().sort()).toEqual(["open-settings", "toggle-sidebar"]);
      act(() => root.unmount());
      root = createRoot(container);
      await renderComponent({ requestedQuery: "custom" });
      // "Customize layout…" is bindable too (#9478), and its name says "custom".
      expect(rowActions().sort()).toEqual(["customize-layout", "open-settings", "toggle-sidebar"]);
    });

    it("says Changed, not Custom, on the chip, the rows and the legend (#8985)", async () => {
      await renderComponent();
      expect(byTestId("keyboard-settings-changed-only")?.textContent).toMatch(/^Changed only · /);
      expect(byTestId("keybinding-changed-toggle-sidebar")?.textContent).toBe("Changed");
      expect(byTestId("keyboard-settings-legend")?.textContent).toContain("Rows marked Changed");
      expect(container.textContent).not.toMatch(/\bCustom\b/);
    });
  });

  describe("Not set (#9775)", () => {
    const unsetCount = () =>
      getDefaultBindings().filter(
        (b) => isShortcutCategoryVisible(b.category, false) && !isShortcutSet(b)
      ).length;

    it("is a chip beside Changed only that counts the shortcuts with no key", async () => {
      await renderComponent();
      const chip = byTestId("keyboard-settings-unset-only");
      expect(chip?.tagName).toBe("BUTTON");
      expect(chip?.className).toContain("ui-chip");
      expect(chip?.getAttribute("aria-pressed")).toBe("false");
      expect(chip?.textContent).toBe(`Not set · ${unsetCount()}`);
      expect(byTestId("keyboard-settings-changed-only")?.nextElementSibling).toBe(chip);
    });

    it("lists only the shortcuts with no key while pressed", async () => {
      await renderComponent();
      const all = rowActions().length;
      await click("keyboard-settings-unset-only");
      expect(byTestId("keyboard-settings-unset-only")?.getAttribute("aria-pressed")).toBe("true");
      const unset = rowActions();
      expect(unset).toContain("new-connection");
      // Cleared by the user, so it has no key either.
      expect(unset).toContain("open-settings");
      expect(unset).not.toContain("toggle-sidebar");
      expect(unset.length).toBeLessThan(all);
      await click("keyboard-settings-unset-only");
      expect(rowActions()).toHaveLength(all);
    });

    it("combines with Changed only", async () => {
      await renderComponent();
      await click("keyboard-settings-unset-only");
      await click("keyboard-settings-changed-only");
      expect(rowActions()).toEqual(["open-settings"]);
    });

    it("turns on when requested, e.g. from the shortcuts overlay", async () => {
      const applied = vi.fn();
      await renderComponent({
        requestedQuery: "connection",
        requestedUnsetOnly: true,
        onRequestedQueryApplied: applied,
      });
      expect(byTestId("keyboard-settings-unset-only")?.getAttribute("aria-pressed")).toBe("true");
      expect(rowActions()).toContain("new-connection");
      expect(applied).toHaveBeenCalled();
    });
  });

  describe("page actions", () => {
    it("render before the first shortcut group", async () => {
      await renderComponent();
      const actions = container.querySelector(".keyboard-settings__actions");
      const firstGroup = container.querySelector(".shortcut-group");
      expect(actions).not.toBeNull();
      expect(firstGroup).not.toBeNull();
      expect(
        actions!.compareDocumentPosition(firstGroup!) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(byTestId("keyboard-settings-import-json")).not.toBeNull();
      expect(byTestId("keyboard-settings-export-json")).not.toBeNull();
    });

    it("have no second reset: the page's Reset this page covers the shortcuts (#8985)", async () => {
      await renderComponent();
      expect(byTestId("keyboard-settings-reset-all")).toBeNull();
      expect(container.textContent).not.toContain("Reset to safer defaults");
    });
  });

  describe("landing on a requested action", () => {
    it("shows every row, focuses the action's row and highlights it", async () => {
      const applied = vi.fn();
      await renderComponent({
        requestedQuery: "",
        requestedAction: "toggle-sidebar",
        onRequestedQueryApplied: applied,
      });
      expect((byTestId("keyboard-settings-search") as HTMLInputElement).value).toBe("");
      expect(rowActions().length).toBeGreaterThan(2);
      expect(document.activeElement).toBe(byTestId("keybinding-binding-toggle-sidebar"));
      expect(
        byTestId("keybinding-row-toggle-sidebar")?.hasAttribute(SETTINGS_ANCHOR_FLASH_ATTR)
      ).toBe(true);
      expect(applied).toHaveBeenCalled();
    });
  });
});
