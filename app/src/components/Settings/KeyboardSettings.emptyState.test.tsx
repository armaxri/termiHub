/**
 * Settings ▸ Keyboard's empty search matches the shortcuts overlay's (#9774):
 * the search in the title and a Clear search button that empties the field
 * and puts the caret back in it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { clearOverrides } from "@/services/keybindings";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { noResultsLabel } from "@/utils/searchHighlight";
import { KeyboardSettings } from "./KeyboardSettings";

vi.mock("@/utils/cheatSheetPdf", () => ({ exportCheatSheet: vi.fn() }));
vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function type(text: string) {
  const input = byTestId("keyboard-settings-search") as HTMLInputElement;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Settings ▸ Keyboard: the overlay's empty state (#9774)", () => {
  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <KeyboardSettings />
        </TooltipProvider>
      );
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
  });

  it("names the search and offers Clear search, which refocuses the field", () => {
    type("zzqx");
    const empty = byTestId("keyboard-settings-no-match");
    expect(empty?.textContent).toContain(noResultsLabel("shortcuts", "zzqx"));
    const clear = byTestId("keyboard-settings-clear-search");
    expect(clear?.textContent).toBe("Clear search");
    act(() => clear!.click());
    const input = byTestId("keyboard-settings-search") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(byTestId("keyboard-settings-no-match")).toBeNull();
  });

  it("says Every shortcut uses its default under Changed only, with no search to clear", () => {
    act(() => byTestId("keyboard-settings-changed-only")!.click());
    const empty = byTestId("keyboard-settings-no-match");
    expect(empty?.textContent).toContain("No changed shortcuts");
    expect(empty?.textContent).toContain("Every shortcut uses its default.");
    expect(byTestId("keyboard-settings-clear-search")).toBeNull();
  });
});
