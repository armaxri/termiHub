/**
 * The shortcuts overlay marks two actions that share a key (#8917) with the
 * same note as Settings ▸ Keyboard (#8910), on both rows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ShortcutsOverlay } from "./ShortcutsOverlay";
import { useAppStore } from "@/store/appStore";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36";
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

function render(onOpenChange = vi.fn()) {
  act(() => {
    root.render(<ShortcutsOverlay open={true} onOpenChange={onOpenChange} />);
  });
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`);

describe("ShortcutsOverlay shared-key mark (#8917)", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(LINUX_UA);
    clearOverrides();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    clearOverrides();
    vi.restoreAllMocks();
  });

  it.each([
    ["Windows/Linux", LINUX_UA],
    ["macOS", MAC_UA],
  ])("marks no row with the shipped defaults on %s", (_name, ua) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
    render();
    expect(byTestId("shortcuts-overlay")).not.toBeNull();
    expect(document.querySelectorAll('[data-testid^="keybinding-collision-"]')).toHaveLength(0);
  });

  it("marks both rows of a shared key with the Settings note", () => {
    // Open settings takes Toggle sidebar's key: both answer to Ctrl+Shift+B.
    setOverride("open-settings", { key: "B", ctrl: true, shift: true });
    render();

    const sidebarRow = byTestId("shortcut-row-toggle-sidebar");
    const settingsRow = byTestId("shortcut-row-open-settings");
    const sidebarNote = byTestId("keybinding-collision-toggle-sidebar");
    const settingsNote = byTestId("keybinding-collision-open-settings");
    expect(sidebarNote).not.toBeNull();
    expect(settingsNote).not.toBeNull();
    // Each note sits right under its own row and spans the overlay's two columns.
    expect(sidebarRow?.nextElementSibling?.contains(sidebarNote)).toBe(true);
    expect(settingsRow?.nextElementSibling?.contains(settingsNote)).toBe(true);
    expect(sidebarNote?.closest("td")?.colSpan).toBe(2);

    expect(byTestId("keybinding-collision-text-open-settings")?.textContent).toContain(
      "Also used by “Toggle sidebar”. Only “Toggle sidebar” runs."
    );
    expect(byTestId("keybinding-collision-text-toggle-sidebar")?.textContent).toContain(
      "Only “Toggle sidebar” runs."
    );
    expect(document.querySelectorAll('[data-testid^="keybinding-collision-text-"]')).toHaveLength(
      2
    );
  });

  it("goes to the action's row in Settings ▸ Keyboard from the note's Change (#9143)", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    const onOpenChange = vi.fn();
    setOverride("open-settings", { key: "B", ctrl: true, shift: true });
    render(onOpenChange);

    act(() => {
      (byTestId("keybinding-collision-change-open-settings") as HTMLButtonElement).click();
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "keyboard",
      shortcutSearch: "",
      shortcutAction: "open-settings",
    });
  });
});
