/**
 * Regression tests for #6527: an incomplete regex typed in the terminal search
 * bar crashed the whole panel.
 *
 * Unlike TerminalSearchBar.test.tsx, these drive the REAL `@xterm/addon-search`
 * through the real TerminalRegistry, inside the real PanelErrorBoundary. The
 * addon compiles the term with `RegExp(term)` and no try/catch, so a mocked
 * registry could never reproduce the throw.
 *
 * The #6552 block also checks that an invalid or emptied pattern clears the
 * match the search selected, but never a selection the user made.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Terminal as XTerm } from "@xterm/xterm";
import { SearchAddon } from "@xterm/addon-search";
import type { FitAddon } from "@xterm/addon-fit";
import { flushAsync as flush } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import { PanelErrorBoundary } from "@/components/SplitView/PanelErrorBoundary";
import { TerminalPortalProvider, useTerminalRegistry } from "./TerminalRegistry";
import { TerminalSearchBar } from "./TerminalSearchBar";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
  getXtermTheme: vi.fn(() => ({ yellow: "#e5e510", brightYellow: "#f5f543" })),
}));

vi.mock("@/services/api", () => ({
  sendInput: vi.fn().mockResolvedValue(undefined),
}));

let tabCounter = 0;
let tabId: string;
let container: HTMLDivElement;
let root: Root;
let registry: ReturnType<typeof useTerminalRegistry>;
let xterm: XTerm;
let addon: SearchAddon;

function RegistryCapture() {
  registry = useTerminalRegistry();
  return null;
}

async function writeToTerminal(text: string) {
  await new Promise<void>((resolve) => xterm.write(text, resolve));
}

async function renderBar() {
  await act(async () => {
    root.render(
      withTooltip(
        <TerminalPortalProvider>
          <RegistryCapture />
          <PanelErrorBoundary label="test-panel">
            <TerminalSearchBar tabId={tabId} />
          </PanelErrorBoundary>
        </TerminalPortalProvider>
      )
    );
  });
  await flush();
  await act(async () => {
    registry.registerSearchAddon(tabId, addon);
  });
}

function input(): HTMLInputElement {
  return container.querySelector<HTMLInputElement>(".terminal-search-bar__input")!;
}

function countText(): string {
  return container.querySelector(".terminal-search-bar__count")?.textContent ?? "";
}

function panelCrashed(): boolean {
  return container.querySelector('[data-testid="panel-error-boundary"]') !== null;
}

async function typeQuery(text: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

async function enableRegex() {
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[aria-label="Use regular expression"]')!.click();
  });
  await flush();
}

beforeEach(async () => {
  tabId = `regex-tab-${++tabCounter}`;
  useAppStore.setState({
    terminalSearchVisible: { [tabId]: true },
    setTerminalSearchVisible: vi.fn(),
  });
  xterm = new XTerm({ cols: 80, rows: 10, allowProposedApi: true });
  // An unopened terminal (jsdom has no renderer) has no selection service, so
  // selecting the active match is stubbed; matching itself stays real.
  vi.spyOn(xterm, "select").mockImplementation(() => {});
  addon = new SearchAddon();
  xterm.loadAddon(addon);
  await writeToTerminal("foo one\r\nbar two\r\nbaz three\r\n");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  // The error boundary logs the caught error; keep the test output clean.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  xterm.dispose();
  vi.restoreAllMocks();
});

describe("terminal search with an incomplete regex (#6527)", () => {
  it("the real addon throws on `(` — the hazard this guards against", () => {
    expect(() => addon.findNext("(", { regex: true, decorations: {} as never })).toThrow(
      SyntaxError
    );
  });

  it.each(["(", "[", "\\", "(foo|", "[0-9"])(
    "typing %j in regex mode shows Invalid pattern instead of crashing the panel",
    async (pattern) => {
      await renderBar();
      await enableRegex();
      await typeQuery(pattern);

      expect(panelCrashed()).toBe(false);
      expect(countText()).toBe("Invalid pattern");
      expect(input().getAttribute("aria-invalid")).toBe("true");
      expect(container.querySelector('[role="status"]')!.textContent).toBe("Invalid pattern");
    }
  );

  it("typing (foo|bar) character by character never crashes and ends with matches", async () => {
    await renderBar();
    await enableRegex();

    const target = "(foo|bar)";
    for (let i = 1; i <= target.length; i++) {
      await typeQuery(target.slice(0, i));
      expect(panelCrashed()).toBe(false);
    }

    expect(countText()).not.toBe("Invalid pattern");
    expect(input().getAttribute("aria-invalid")).not.toBe("true");
    // The addon matched both "foo" and "bar" in the buffer.
    expect(countText()).toMatch(/ of 2$/);
  });

  it("Enter / Shift+Enter on an invalid pattern do not crash", async () => {
    await renderBar();
    await enableRegex();
    await typeQuery("[");

    for (const shiftKey of [false, true]) {
      await act(async () => {
        input().dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", shiftKey, bubbles: true })
        );
      });
      await flush();
    }
    expect(panelCrashed()).toBe(false);
    expect(countText()).toBe("Invalid pattern");
  });

  it("the same text without regex mode is a plain, valid search", async () => {
    await renderBar();
    await typeQuery("(");
    expect(panelCrashed()).toBe(false);
    expect(countText()).toBe("No matches");
  });
});

describe("TerminalRegistry search guard (#6527)", () => {
  it("findNext / findPrevious with an invalid regex return false instead of throwing", async () => {
    await renderBar();
    expect(registry.findNext(tabId, "(", { regex: true })).toBe(false);
    expect(registry.findPrevious(tabId, "[", { regex: true })).toBe(false);
  });

  it("catches any other throw from the addon", async () => {
    await renderBar();
    const throwing = {
      findNext: () => {
        throw new Error("boom");
      },
      findPrevious: () => {
        throw new Error("boom");
      },
      clearDecorations: vi.fn(),
      onDidChangeResults: () => ({ dispose: vi.fn() }),
    } as unknown as SearchAddon;
    await act(async () => registry.registerSearchAddon(tabId, throwing));

    expect(registry.findNext(tabId, "foo")).toBe(false);
    expect(registry.findPrevious(tabId, "foo")).toBe(false);
  });
});

describe("search-owned selection on an invalid or empty pattern (#6552)", () => {
  type Range = { start: { x: number; y: number }; end: { x: number; y: number } };
  let selection: Range | undefined;

  /**
   * Back the unopened terminal's selection with a plain variable, so the real
   * addon's `select` / `clearSelection` calls are observable, and register the
   * terminal so the registry can see its selection.
   */
  async function renderBarWithSelection() {
    selection = undefined;
    vi.spyOn(xterm, "select").mockImplementation((column, row, length) => {
      selection = { start: { x: column, y: row }, end: { x: column + length, y: row } };
    });
    vi.spyOn(xterm, "clearSelection").mockImplementation(() => {
      selection = undefined;
    });
    vi.spyOn(xterm, "hasSelection").mockImplementation(() => selection !== undefined);
    vi.spyOn(xterm, "getSelectionPosition").mockImplementation(() => selection);
    await renderBar();
    await act(async () => {
      registry.register(tabId, document.createElement("div"), xterm, {
        fit: vi.fn(),
      } as unknown as FitAddon);
    });
  }

  it("an invalid regex clears the match the search selected", async () => {
    await renderBarWithSelection();
    await enableRegex();
    await typeQuery("bar");
    expect(selection).toEqual({ start: { x: 0, y: 1 }, end: { x: 3, y: 1 } });

    await typeQuery("bar(");

    expect(countText()).toBe("Invalid pattern");
    expect(selection).toBeUndefined();
  });

  it("clearing the query clears the match the search selected", async () => {
    await renderBarWithSelection();
    await typeQuery("baz");
    expect(selection).toBeDefined();

    await typeQuery("");

    expect(selection).toBeUndefined();
  });

  it("keeps a selection the user made after the search", async () => {
    await renderBarWithSelection();
    await enableRegex();
    await typeQuery("foo");
    // The user drags a different selection in the terminal.
    const own: Range = { start: { x: 4, y: 0 }, end: { x: 7, y: 0 } };
    selection = own;

    await typeQuery("foo(");
    expect(countText()).toBe("Invalid pattern");
    expect(selection).toEqual(own);

    await typeQuery("");
    expect(selection).toEqual(own);
  });

  it("Enter on an invalid pattern also clears the search's selection", async () => {
    await renderBarWithSelection();
    await enableRegex();
    await typeQuery("foo");
    expect(selection).toBeDefined();

    expect(registry.findNext(tabId, "foo(", { regex: true })).toBe(false);
    expect(selection).toBeUndefined();
  });

  it("closing the bar keeps the found match selected", async () => {
    await renderBarWithSelection();
    await typeQuery("foo");
    const found = selection;
    expect(found).toBeDefined();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Close search"]')!.click();
    });
    await flush();

    expect(selection).toEqual(found);
  });
});

const searchBarCss = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "TerminalSearchBar.css"),
  "utf8"
);

/** Body of the first CSS rule whose selector is exactly `selector`. */
function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(searchBarCss);
  if (!match) throw new Error(`No CSS rule for ${selector}`);
  return match[1];
}

describe("count slot keeps its width (#6544)", () => {
  it("reserves a fixed width so the input never moves when the text changes", () => {
    const rule = cssRule(".terminal-search-bar__count");
    // A fixed width sized for "Invalid pattern" (15 characters), not a mere
    // min-width that lets the longer message grow the right-anchored bar.
    expect(rule).toMatch(/(?:^|\s)width:\s*15ch;/);
    expect(rule).not.toMatch(/min-width/);
    expect(rule).toMatch(/flex:\s*none;/);
    // The invalid modifier only recolours; it must not change the box.
    expect(cssRule(".terminal-search-bar__count--invalid")).not.toMatch(
      /width|padding|margin|font-size|flex/
    );
  });

  it("the count element keeps the width-reserving class across count, No matches and Invalid pattern", async () => {
    await renderBar();
    const count = () => container.querySelector('[role="status"]')!;

    await typeQuery("foo");
    const element = count();
    expect(element.classList.contains("terminal-search-bar__count")).toBe(true);

    await typeQuery("nothing-matches-this");
    expect(count().textContent).toBe("No matches");
    expect(count()).toBe(element);
    expect(element.classList.contains("terminal-search-bar__count")).toBe(true);

    await enableRegex();
    await typeQuery("(");
    expect(count().textContent).toBe("Invalid pattern");
    expect(count()).toBe(element);
    expect(element.classList.contains("terminal-search-bar__count")).toBe(true);
    expect(element.classList.contains("terminal-search-bar__count--invalid")).toBe(true);
    // The input stays the element right before the count slot.
    expect(element.previousElementSibling).toBe(input());
  });
});
