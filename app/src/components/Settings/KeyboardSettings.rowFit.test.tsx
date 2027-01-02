/**
 * #10220: a changed shortcut's row, with both Clear and Reset to default, fits
 * the 800x600 window. Its actions sit in the shared settings-row actions group
 * (#8056), which wraps Reset to default under Clear when the column is narrow,
 * instead of a no-wrap cell that widened the table and scrolled Settings
 * sideways. jsdom computes no layout, so the stylesheet is read for the rules.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { KeyboardSettings } from "./KeyboardSettings";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";

vi.mock("@/utils/cheatSheetPdf", () => ({
  exportCheatSheet: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");

const keyboardCss = stripComments(
  readFileSync("app/src/components/Settings/KeyboardSettings.css", "utf8")
);
const uiCss = stripComments(readFileSync("app/src/components/ui/ui.css", "utf8"));

/** Declarations of the rule whose selector is exactly `selector` in `css`. */
function rule(css: string, selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, `rule ${selector}`).toBeGreaterThan(-1);
  const open = at + selector.length + 2;
  return css.slice(open, css.indexOf("}", open));
}

let container: HTMLDivElement;
let root: Root;

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

setupSettingsRegion();

describe("a changed shortcut's row fits a narrow window (#10220)", () => {
  beforeEach(() => {
    clearOverrides();
    seedSettings({ editorShortcutDelegation: undefined });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
  });

  it("puts Clear and Reset to default in the shared row actions group", async () => {
    setOverride("toggle-sidebar", { key: "F9" });
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <KeyboardSettings />
        </TooltipProvider>
      );
    });
    const clear = byTestId("keybinding-unbind-toggle-sidebar");
    const reset = byTestId("keybinding-reset-toggle-sidebar");
    const group = clear?.closest(".settings-form__field-actions");
    expect(group).not.toBeNull();
    expect(reset?.closest(".settings-form__field-actions")).toBe(group);
    expect(group?.parentElement?.classList).toContain("keyboard-settings__row-actions");
    expect(group?.getAttribute("role")).toBe("group");
    expect(group?.getAttribute("aria-label")).toBe("Toggle sidebar");
  });

  it("lets the actions wrap instead of widening the table", () => {
    expect(rule(keyboardCss, ".keyboard-settings__row-actions")).not.toContain("nowrap");
    const shared = rule(uiCss, ".settings-form__field-actions");
    expect(shared).toContain("flex-wrap: wrap");
    expect(shared).toContain("justify-content: flex-end");
  });

  it("keeps the actions on one line only where the table has room", () => {
    expect(rule(keyboardCss, ".keyboard-settings__groups")).toContain(
      "container: keyboard-groups / inline-size"
    );
    expect(keyboardCss).toMatch(
      /@container keyboard-groups \(min-width: \d+px\) \{ \.keyboard-settings__row-actions > \.settings-form__field-actions \{ flex-wrap: nowrap; \}/
    );
  });
});
