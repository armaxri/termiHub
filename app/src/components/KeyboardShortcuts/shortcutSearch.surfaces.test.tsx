/**
 * One shortcut search (#9143): the shortcuts overlay and Settings ▸ Keyboard
 * find the same rows for a search written with symbols (`⌘⇧P`), platform names
 * (`cmd shift p`, `Option`), German key caps (`Strg+K`) or an alias
 * (`new tab`), and the overlay's "Edit shortcuts…" carries its search along.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { clearOverrides, formatActionBindings } from "@/services/keybindings";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { KeyboardSettings } from "@/components/Settings/KeyboardSettings";
import { ShortcutsOverlay } from "./ShortcutsOverlay";
import { keyNames } from "./shortcutSearch";

vi.mock("@/utils/cheatSheetPdf", () => ({ exportCheatSheet: vi.fn() }));
vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

/** A search box's value set the way typing sets it. */
function type(input: HTMLInputElement | null, text: string) {
  if (!input) throw new Error("search input not found");
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** A shortcut search surface: render it, search it, read its rows. */
interface Surface {
  name: string;
  render: () => Promise<void>;
  search: (text: string) => void;
  rows: () => string[];
}

const overlay: Surface = {
  name: "shortcuts overlay",
  render: async () => {
    await act(async () => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
  },
  search: (text) =>
    type(
      document.querySelector<HTMLInputElement>('input[data-testid="shortcuts-overlay-search"]'),
      text
    ),
  rows: () =>
    Array.from(
      document.querySelectorAll('[data-testid^="shortcut-row-"]'),
      (r) => r.getAttribute("data-testid")?.slice("shortcut-row-".length) ?? ""
    ),
};

const keyboardPage: Surface = {
  name: "Settings ▸ Keyboard",
  render: async () => {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <KeyboardSettings />
        </TooltipProvider>
      );
    });
  },
  search: (text) =>
    type(
      container.querySelector<HTMLInputElement>('input[data-testid="keyboard-settings-search"]'),
      text
    ),
  rows: () =>
    Array.from(
      container.querySelectorAll<HTMLElement>("[data-testid^='keybinding-row-']"),
      (row) => row.dataset.testid?.replace("keybinding-row-", "") ?? ""
    ),
};

/** Whether `action`'s keys include every key in `keys` in one combo. */
function hasKeys(action: string, keys: string[]): boolean {
  const text = formatActionBindings(action) ?? "";
  return text.split(" / ").some((combo) => {
    const names = new Set(keyNames(combo));
    return keys.every((k) => names.has(k));
  });
}

describe.each([overlay, keyboardPage])("$name — the shared shortcut search (#9143)", (surface) => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    clearOverrides();
  });

  function onPlatform(userAgent: string) {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  }

  it("finds Cmd+Shift+P written with macOS symbols: ⌘⇧P", async () => {
    onPlatform(MAC);
    await surface.render();
    surface.search("⌘⇧P");
    const rows = surface.rows();
    expect(rows).toContain("command-palette");
    for (const action of rows) expect(hasKeys(action, ["cmd", "shift", "p"])).toBe(true);
  });

  it("finds Cmd+Shift+P written as words: cmd shift p", async () => {
    onPlatform(MAC);
    await surface.render();
    surface.search("cmd shift p");
    const rows = surface.rows();
    expect(rows).toContain("command-palette");
    for (const action of rows) expect(hasKeys(action, ["cmd", "shift", "p"])).toBe(true);
  });

  it("finds Ctrl+Shift+K by the German key cap: Strg+K", async () => {
    onPlatform(WINDOWS);
    await surface.render();
    surface.search("Strg+K");
    const rows = surface.rows();
    expect(rows).toContain("clear-terminal");
    for (const action of rows) expect(hasKeys(action, ["ctrl", "k"])).toBe(true);
  });

  it("finds the Alt keys by the macOS name: Option", async () => {
    onPlatform(MAC);
    await surface.render();
    surface.search("Option");
    const rows = surface.rows();
    expect(rows).toContain("toggle-pin-tab");
    for (const action of rows) expect(hasKeys(action, ["alt"])).toBe(true);
  });

  it("finds New terminal by its alias and its former-name words in any order", async () => {
    onPlatform(WINDOWS);
    await surface.render();
    surface.search("new tab");
    expect(surface.rows()).toContain("new-terminal");
    surface.search("palette command");
    expect(surface.rows()).toContain("command-palette");
  });

  it("finds Ctrl+W keys only, not every Ctrl row with a 'w' in it", async () => {
    onPlatform(WINDOWS);
    await surface.render();
    surface.search("ctrl w");
    const rows = surface.rows();
    expect(rows.length).toBeGreaterThan(0);
    for (const action of rows) expect(hasKeys(action, ["ctrl", "w"])).toBe(true);
  });
});

describe("ShortcutsOverlay — Edit shortcuts… carries the search (#9143)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    clearOverrides();
  });

  it("opens Settings ▸ Keyboard with the overlay's search", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC);
    await overlay.render();
    overlay.search("⌘⇧P ");
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="shortcuts-overlay-edit"]')?.click();
    });
    const state = useAppStore.getState();
    expect(state.pendingSettingsCategory).toBe("keyboard");
    expect(state.pendingSettingsShortcutSearch).toEqual({ text: "⌘⇧P" });
  });

  it("opens it with an empty search when the overlay had none", async () => {
    await overlay.render();
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="shortcuts-overlay-edit"]')?.click();
    });
    expect(useAppStore.getState().pendingSettingsShortcutSearch).toEqual({ text: "" });
  });
});
