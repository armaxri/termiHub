import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ShortcutsOverlay } from "./ShortcutsOverlay";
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

function row(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="shortcut-local-${testId}"]`);
}

function kbds(testId: string): string[] {
  return Array.from(row(testId)?.querySelectorAll("kbd") ?? [], (k) => k.textContent ?? "");
}

function search(text: string) {
  const input = document.querySelector<HTMLInputElement>(
    '[data-testid="shortcuts-overlay-search"] input, input[data-testid="shortcuts-overlay-search"]'
  );
  if (!input) throw new Error("search input not found");
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ShortcutsOverlay — In lists and tabs (#6597)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("lists the keys of tabs, Services rows, tree rows and the palette, marked as fixed", () => {
    render();
    const group = document.querySelector('[data-testid="shortcuts-local-keys-group"]');
    expect(group?.textContent).toContain("In lists and tabs");
    expect(group?.textContent).toContain("not rebindable");

    expect(row("tab-close")?.textContent).toContain("Focused tab");
    expect(kbds("tab-close")).toEqual(["Delete", "Backspace"]);
    expect(kbds("tabGroupChip-close")).toEqual(["Delete", "Backspace"]);
    expect(row("serviceRow-run")?.textContent).toContain("Services row");
    expect(kbds("serviceRow-run")).toEqual(["Space"]);
    expect(kbds("treeRow-menu")).toEqual(["Shift+F10", "Menu key"]);
    expect(kbds("palette-back")).toEqual(["Backspace"]);
  });

  it("shows the running platform's modifier", () => {
    render(WINDOWS);
    expect(kbds("tab-reorder")).toEqual(["Ctrl+Shift+← / →"]);
    act(() => root.unmount());
    root = createRoot(container);
    render(MAC);
    expect(kbds("tab-reorder")).toEqual(["Cmd+Shift+← / →"]);
  });

  it("filters the group with the overlay's search", () => {
    render();
    search("services row");
    expect(row("serviceRow-run")).not.toBeNull();
    expect(row("tab-close")).toBeNull();

    search("no such key anywhere");
    expect(document.querySelector('[data-testid="shortcuts-local-keys-group"]')).toBeNull();
  });
});
