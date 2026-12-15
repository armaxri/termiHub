/**
 * The open terminal search bar reserves its room at the top of the terminal
 * slot (#6621): at 800x600 it covered the first two rows, including the first
 * match. It publishes its height on the slot's `.terminal-context-trigger` as
 * --terminal-search-reserve, which the terminal element's top adds to the
 * top-notice inset; closing the bar gives the rows back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRoot, Root } from "react-dom/client";
import { flushAsync as flush } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { TerminalSearchBar } from "./TerminalSearchBar";
import { SEARCH_BAR_RESERVE_VAR } from "./searchBarReserve";

vi.mock("./TerminalRegistry", () => ({
  useTerminalRegistry: () => ({
    findNext: vi.fn(),
    findPrevious: vi.fn(),
    clearSearchDecorations: vi.fn(),
    focusTerminal: vi.fn(),
    onSearchResults: vi.fn(() => vi.fn()),
    getTerminalSelection: vi.fn(() => undefined),
  }),
}));

const TAB_ID = "tab-reserve";

let host: HTMLDivElement;
let root: Root;

function setVisible(visible: boolean) {
  useAppStore.setState({ terminalSearchVisible: { [TAB_ID]: visible } });
}

beforeEach(() => {
  useAppStore.setState({ setTerminalSearchVisible: vi.fn() });
  host = document.createElement("div");
  host.className = "terminal-context-trigger";
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render() {
  await act(async () => {
    root.render(withTooltip(<TerminalSearchBar tabId={TAB_ID} />));
  });
  await flush();
}

describe("TerminalSearchBar reserves its room above the terminal (#6621)", () => {
  it("publishes the reserve on the slot while open", async () => {
    setVisible(true);
    await render();
    const reserve = host.style.getPropertyValue(SEARCH_BAR_RESERVE_VAR);
    // The bar's height plus the gap above and below it, in tokens.
    expect(reserve).toMatch(/^calc\(\d+px \+ 2 \* var\(--spacing-xs\)\)$/);
  });

  it("removes the reserve when the bar closes", async () => {
    setVisible(true);
    await render();
    expect(host.style.getPropertyValue(SEARCH_BAR_RESERVE_VAR)).not.toBe("");
    await act(async () => setVisible(false));
    await flush();
    expect(host.style.getPropertyValue(SEARCH_BAR_RESERVE_VAR)).toBe("");
  });

  it("publishes nothing while closed", async () => {
    setVisible(false);
    await render();
    expect(host.style.getPropertyValue(SEARCH_BAR_RESERVE_VAR)).toBe("");
  });

  it("starts the terminal element below the notice and the open bar", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(here, "Terminal.tsx"), "utf8");
    expect(src).toContain(
      "el.style.top = `calc(var(${TOP_NOTICE_INSET_VAR}) + var(${SEARCH_BAR_RESERVE_VAR}, 0px))`"
    );
  });

  it("places the bar one --spacing-xs below the notice, matching the reserve's gap", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "TerminalSearchBar.css"), "utf8");
    expect(css).toMatch(/top: calc\(var\(--spacing-xs\) \+ var\(--terminal-top-notice-inset\)\);/);
  });
});
