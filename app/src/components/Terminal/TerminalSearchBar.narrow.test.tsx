/**
 * The find bar in a narrow pane (#9860): every button is a 28 px icon-only
 * square, the three option toggles also live behind one "Find options" menu
 * that a container query on the terminal slot shows instead of them below
 * 360 px, and the field keeps a usable minimum width with Previous, Next and
 * Close beside it. jsdom has no layout, so the CSS half is a source guard; the
 * visual spec (tests/visual/terminalSearch.spec.ts) checks the rendered sizes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { createRoot, Root } from "react-dom/client";
import { flushAsync as flush } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { TerminalSearchBar } from "./TerminalSearchBar";

const findNext = vi.fn();
const setVisible = vi.fn();

vi.mock("./TerminalRegistry", () => ({
  useTerminalRegistry: () => ({
    findNext,
    findPrevious: vi.fn(),
    clearSearchDecorations: vi.fn(),
    focusTerminal: vi.fn(),
    onSearchResults: vi.fn(() => vi.fn()),
    getTerminalSelection: vi.fn(() => undefined),
  }),
}));

const TAB_ID = "tab-narrow";
const HERE = dirname(fileURLToPath(import.meta.url));
const barCss = readFileSync(join(HERE, "TerminalSearchBar.css"), "utf8");
const terminalCss = readFileSync(join(HERE, "Terminal.css"), "utf8");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({
    terminalSearchVisible: { [TAB_ID]: true },
    setTerminalSearchVisible: setVisible,
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render() {
  await act(async () => {
    root.render(withTooltip(<TerminalSearchBar tabId={TAB_ID} />));
  });
  await flush();
}

function bar(): HTMLElement {
  return container.querySelector<HTMLElement>(".terminal-search-bar")!;
}

function optionsTrigger(): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>('[aria-label="Find options"]');
  if (!el) throw new Error("no Find options trigger");
  return el;
}

async function openOptions(): Promise<HTMLElement> {
  act(() => {
    optionsTrigger().dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })
    );
  });
  await flush();
  const menu = document.querySelector<HTMLElement>('[role="menu"]');
  if (!menu) throw new Error("the Find options menu did not open");
  return menu;
}

function menuRow(menu: HTMLElement, name: string): HTMLElement {
  const row = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')).find(
    (el) => el.textContent?.includes(name)
  );
  if (!row) throw new Error(`no menu row ${name}`);
  return row;
}

/** The declaration block of the `@container` rule that matches `query`. */
function containerBlock(query: RegExp): string {
  const start = barCss.search(query);
  expect(start, `a container rule ${query}`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = barCss.indexOf("{", start); i < barCss.length; i++) {
    if (barCss[i] === "{") depth++;
    else if (barCss[i] === "}" && --depth === 0) return barCss.slice(start, i + 1);
  }
  throw new Error("unbalanced container rule");
}

describe("TerminalSearchBar in a narrow pane (#9860)", () => {
  it("draws every button as a 28 px icon-only square", async () => {
    await render();
    const buttons = Array.from(bar().querySelectorAll<HTMLButtonElement>("button.ui-btn"));
    expect(buttons.length).toBeGreaterThanOrEqual(7);
    for (const button of buttons) {
      expect(button.className, button.getAttribute("aria-label") ?? "").toContain(
        "ui-btn--icon-only"
      );
    }
  });

  it("keeps Previous, Next and Close together, after the options", async () => {
    await render();
    const actions = bar().querySelector(".terminal-search-bar__actions");
    expect(actions).not.toBeNull();
    const labels = Array.from(actions!.querySelectorAll("button")).map((b) =>
      b.getAttribute("aria-label")
    );
    expect(labels.slice(-3)).toEqual(["Previous match", "Next match", "Close search"]);
  });

  it("offers the three options in one Find options menu, ticked as they are set", async () => {
    await render();
    expect(optionsTrigger().getAttribute("aria-haspopup")).toBe("menu");
    expect(optionsTrigger().className).toContain("ui-btn--ghost");

    let menu = await openOptions();
    for (const name of ["Match case", "Match whole word", "Use regular expression"]) {
      expect(menuRow(menu, name).getAttribute("aria-checked")).toBe("false");
    }

    await act(async () => {
      menuRow(menu, "Match case").click();
    });
    await flush();

    // The inline toggle agrees, and the trigger shows that an option is on.
    const inline = bar().querySelector<HTMLButtonElement>('[aria-label="Match case"]')!;
    expect(inline.getAttribute("aria-pressed")).toBe("true");
    expect(optionsTrigger().className).toContain("ui-btn--secondary");

    menu = await openOptions();
    expect(menuRow(menu, "Match case").getAttribute("aria-checked")).toBe("true");
  });

  it("names the option keys in the menu rows", async () => {
    await render();
    const menu = await openOptions();
    // Alt+C or ⌥C, whichever platform the test runs on.
    expect(menuRow(menu, "Match case").textContent).toMatch(/C/);
    expect(menuRow(menu, "Use regular expression").textContent).toMatch(/R/);
  });

  it("Escape in the options menu closes only the menu, not the find bar", async () => {
    await render();
    const menu = await openOptions();
    await act(async () => {
      menu.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
    });
    await flush();
    expect(setVisible).not.toHaveBeenCalledWith(TAB_ID, false);
  });

  it("makes the terminal slot the container the bar's layout queries", () => {
    expect(terminalCss).toMatch(
      /\.terminal-context-trigger \{[^}]*container:\s*terminal-slot \/ inline-size/
    );
  });

  it("in a slot under 360 px wraps the field onto its own row, at least 120 px wide", () => {
    const narrow = containerBlock(/@container terminal-slot \(max-width: 359px\)/);
    expect(narrow).toMatch(/\.terminal-search-bar \{[^}]*flex-wrap:\s*wrap/);
    expect(narrow).toMatch(/\.terminal-search-bar__input \{[^}]*min-width:\s*120px/);
    // The toggles fold into the Find options menu.
    expect(narrow).toMatch(/\.terminal-search-bar__toggle \{[^}]*display:\s*none/);
    expect(narrow).toMatch(/\.terminal-search-bar__options \{[^}]*display:\s*inline-flex/);
  });

  it("hides the Find options menu while the toggles fit", () => {
    expect(barCss).toMatch(
      /\n\.terminal-search-bar \.terminal-search-bar__options \{[^}]*display:\s*none/
    );
  });
});
