import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ShortcutsOverlay } from "./ShortcutsOverlay";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

function render(userAgent = WINDOWS) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  act(() => {
    root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
  });
}

function search(text: string) {
  const input = document.querySelector<HTMLInputElement>(
    'input[data-testid="shortcuts-overlay-search"]'
  );
  if (!input) throw new Error("search input not found");
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function rowIds(): string[] {
  return Array.from(
    document.querySelectorAll('[data-testid^="shortcut-row-"]'),
    (r) => r.getAttribute("data-testid")?.slice("shortcut-row-".length) ?? ""
  );
}

const empty = () => document.querySelector('[data-testid="shortcuts-overlay-empty"]');

describe("ShortcutsOverlay — search by key, empty state, scope hints (#6905)", () => {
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

  describe("search by key", () => {
    it("finds a rebindable shortcut by its default key", () => {
      render(WINDOWS);
      search("Ctrl+Shift+B");
      expect(rowIds()).toContain("toggle-sidebar");
      expect(rowIds()).not.toContain("close-tab");
    });

    it("finds it written with spaces, any case", () => {
      render(WINDOWS);
      search("ctrl shift b");
      expect(rowIds()).toContain("toggle-sidebar");
    });

    it("finds it on macOS by Cmd and by ⌘", () => {
      render(MAC);
      search("Cmd+B");
      expect(rowIds()).toContain("toggle-sidebar");
      search("⌘B");
      expect(rowIds()).toContain("toggle-sidebar");
    });

    it("finds it by the German key names", () => {
      render(WINDOWS);
      search("Strg+Umschalt+B");
      expect(rowIds()).toContain("toggle-sidebar");
    });

    it("finds a user-rebound key and no longer the default", () => {
      setOverride("toggle-sidebar", { key: "j", ctrl: true, alt: true });
      render(WINDOWS);
      search("ctrl alt j");
      expect(rowIds()).toContain("toggle-sidebar");
      search("ctrl shift b");
      expect(rowIds()).not.toContain("toggle-sidebar");
    });

    it("finds a row by its second key (Ctrl+F1 in terminals)", () => {
      render(WINDOWS);
      search("Ctrl+F1");
      expect(rowIds()).toContain("show-shortcuts");
    });

    it("keeps F1 apart from F10", () => {
      render(WINDOWS);
      search("F1");
      expect(rowIds()).toContain("show-shortcuts");
      // Shift+F10 is a fixed key of tree rows; F1 must not find it.
      expect(document.querySelector('[data-testid="shortcut-local-treeRow-menu"]')).toBeNull();
    });

    it("finds a fixed key in lists and tabs written another way", () => {
      render(WINDOWS);
      search("umschalt f10");
      expect(document.querySelector('[data-testid="shortcut-local-treeRow-menu"]')).not.toBeNull();
    });
  });

  describe("empty state", () => {
    it("names the search when nothing matches and offers to clear it", () => {
      render();
      search("zzzz nothing");
      expect(empty()?.textContent).toContain("No shortcut matches “zzzz nothing”");
      expect(rowIds()).toEqual([]);

      const clear = document.querySelector<HTMLElement>(
        '[data-testid="shortcuts-overlay-clear-search"]'
      );
      expect(clear?.textContent).toBe("Clear search");
      act(() => clear?.click());
      expect(empty()).toBeNull();
      expect(rowIds()).toContain("toggle-sidebar");
      expect(document.activeElement).toBe(
        document.querySelector('input[data-testid="shortcuts-overlay-search"]')
      );
    });

    it("shows no empty state while something matches", () => {
      render();
      expect(empty()).toBeNull();
      search("close tab");
      expect(empty()).toBeNull();
    });
  });

  describe("scope hints", () => {
    function hint(action: string): string | null {
      return (
        document.querySelector(`[data-testid="shortcut-row-${action}"] .shortcuts-overlay__scope`)
          ?.textContent ?? null
      );
    }

    it("says nothing on a row that works everywhere", () => {
      render();
      expect(hint("toggle-sidebar")).toBeNull();
      expect(hint("show-shortcuts")).toBeNull();
      expect(document.body.textContent).not.toContain("Everywhere");
    });

    it("keeps the hint on a row limited to one place", () => {
      render();
      expect(hint("find-in-terminal")).toBe("Terminal tabs");
    });

    it("keeps the 'in terminals' note on a second key", () => {
      render();
      expect(
        document.querySelector('[data-testid="shortcut-key-show-shortcuts"]')?.textContent
      ).toBe("Ctrl+F1 in terminals");
    });
  });
});
