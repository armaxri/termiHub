/**
 * Tests for TerminalSearchBar after the Button-primitive migration.
 *
 * Covers that the migrated icon buttons still drive their handlers and that the
 * Match Case / Regex toggles reflect their pressed state through the Button
 * variant (secondary when active, ghost when inactive).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { flushAsync as flush } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { offReasonOf } from "@/test/offReason";
import { TerminalSearchBar } from "./TerminalSearchBar";

const findNext = vi.fn();
const findPrevious = vi.fn();
const clearSearchDecorations = vi.fn();
const focusTerminal = vi.fn();
const getTerminalSelection = vi.fn((_tabId: string): string | undefined => undefined);
const onSearchResults = vi.fn(
  (_tabId: string, _listener: (r: { resultIndex: number; resultCount: number }) => void) => vi.fn()
);

vi.mock("./TerminalRegistry", () => ({
  useTerminalRegistry: () => ({
    findNext,
    findPrevious,
    clearSearchDecorations,
    focusTerminal,
    onSearchResults,
    getTerminalSelection,
  }),
}));

const TAB_ID = "tab-1";

let container: HTMLDivElement;
let root: Root;

function buttonByLabel(label: string): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  if (!el) throw new Error(`No button with aria-label "${label}"`);
  return el;
}

beforeEach(() => {
  vi.clearAllMocks();
  getTerminalSelection.mockReturnValue(undefined);
  useAppStore.setState({
    terminalSearchVisible: { [TAB_ID]: true },
    setTerminalSearchVisible: vi.fn(),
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

describe("TerminalSearchBar (Button migration)", () => {
  it("renders the controls as shared Button primitives", async () => {
    await render();
    expect(buttonByLabel("Match case").className).toContain("ui-btn");
    expect(buttonByLabel("Use regular expression").className).toContain("ui-btn");
    expect(buttonByLabel("Previous match").className).toContain("ui-btn");
    expect(buttonByLabel("Next match").className).toContain("ui-btn");
    expect(buttonByLabel("Close search").className).toContain("ui-btn");
  });

  it("names the Enter / Shift+Enter keys in the Previous and Next tooltips (#6561)", async () => {
    await render();
    await typeInto("foo");
    const previous = buttonByLabel("Previous match");
    const next = buttonByLabel("Next match");
    expect(previous.getAttribute("aria-keyshortcuts")).toBe("Shift+Enter");
    expect(next.getAttribute("aria-keyshortcuts")).toBe("Enter");

    act(() => {
      previous.focus();
      previous.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    expect(
      document.querySelector('[data-testid="terminal-search-previous-tooltip"]')?.textContent
    ).toContain("Previous (Shift+Enter)");

    act(() => {
      next.focus();
      next.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    });
    expect(
      document.querySelector('[data-testid="terminal-search-next-tooltip"]')?.textContent
    ).toContain("Next (Enter)");
  });

  it("renders the query field as the shared ui/Input primitive", async () => {
    await render();
    const field = container.querySelector<HTMLInputElement>(".terminal-search-bar__input")!;
    // Migrated from a raw <input> to ui/Input: carries the primitive class and
    // preserves the placeholder + testable behavior.
    expect(field.className).toContain("ui-input");
    expect(field.getAttribute("placeholder")).toBe("Search terminal output");
  });

  it("reflects toggle state through the Button variant and aria-pressed", async () => {
    await render();
    const matchCase = buttonByLabel("Match case");
    // Inactive → ghost variant.
    expect(matchCase.className).toContain("ui-btn--ghost");
    expect(matchCase.getAttribute("aria-pressed")).toBe("false");

    await act(async () => {
      matchCase.click();
    });
    await flush();

    // Active → secondary variant.
    const matchCaseActive = buttonByLabel("Match case");
    expect(matchCaseActive.className).toContain("ui-btn--secondary");
    expect(matchCaseActive.getAttribute("aria-pressed")).toBe("true");
  });

  it("closes the search bar via the migrated close button", async () => {
    const setVisible = vi.fn();
    useAppStore.setState({ setTerminalSearchVisible: setVisible });
    await render();

    await act(async () => {
      buttonByLabel("Close search").click();
    });
    await flush();

    expect(setVisible).toHaveBeenCalledWith(TAB_ID, false);
    expect(clearSearchDecorations).toHaveBeenCalledWith(TAB_ID);
    expect(focusTerminal).toHaveBeenCalledWith(TAB_ID);
  });

  async function typeInto(text: string) {
    const input = container.querySelector<HTMLInputElement>(".terminal-search-bar__input")!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
  }

  it("finds next/previous through the migrated nav buttons", async () => {
    await render();
    const input = container.querySelector<HTMLInputElement>(".terminal-search-bar__input")!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      setter.call(input, "foo");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
    findNext.mockClear();

    await act(async () => {
      buttonByLabel("Next match").click();
    });
    expect(findNext).toHaveBeenCalledWith(
      TAB_ID,
      "foo",
      expect.objectContaining({ caseSensitive: false, regex: false })
    );

    await act(async () => {
      buttonByLabel("Previous match").click();
    });
    expect(findPrevious).toHaveBeenCalledWith(
      TAB_ID,
      "foo",
      expect.objectContaining({ caseSensitive: false, regex: false })
    );
  });
});

describe("TerminalSearchBar match count + whole word", () => {
  async function typeQuery(text: string) {
    const input = container.querySelector<HTMLInputElement>(".terminal-search-bar__input")!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
  }

  it("shows the match count when the addon reports results", async () => {
    let emit: ((r: { resultIndex: number; resultCount: number }) => void) | null = null;
    onSearchResults.mockImplementation(
      (_tabId: string, listener: (r: { resultIndex: number; resultCount: number }) => void) => {
        emit = listener;
        return vi.fn();
      }
    );
    await render();
    await typeQuery("foo");

    const count = () => container.querySelector(".terminal-search-bar__count")!.textContent;

    // onDidChangeResults → "current / total".
    await act(async () => emit!({ resultIndex: 0, resultCount: 3 }));
    await flush();
    expect(count()).toBe("1 of 3");

    // Navigating to the third match updates the current index.
    await act(async () => emit!({ resultIndex: 2, resultCount: 3 }));
    await flush();
    expect(count()).toBe("3 of 3");

    // No matches → explicit "No matches" (#8578).
    await act(async () => emit!({ resultIndex: -1, resultCount: 0 }));
    await flush();
    expect(count()).toBe("No matches");
  });

  it("passes wholeWord through to find when the toggle is enabled", async () => {
    await render();
    await typeQuery("foo");
    findNext.mockClear();

    // Toggling whole-word re-runs the search with the option flipped on.
    await act(async () => {
      buttonByLabel("Match whole word").click();
    });
    await flush();

    // From the current match, not past it, so match 1/8 stays 1/8 (#8493).
    expect(findNext).toHaveBeenLastCalledWith(
      TAB_ID,
      "foo",
      expect.objectContaining({ wholeWord: true }),
      { fromCurrentMatch: true }
    );

    // And reflects its pressed state through the Button variant.
    const toggle = buttonByLabel("Match whole word");
    expect(toggle.className).toContain("ui-btn--secondary");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("TerminalSearchBar accessible name + query memory (#6527)", () => {
  let tabCounter = 0;

  /** A fresh tab id per test: the last query is remembered per tab. */
  function freshTab(): string {
    const id = `memory-tab-${++tabCounter}`;
    useAppStore.setState({ terminalSearchVisible: { [id]: true } });
    return id;
  }

  async function renderTab(id: string) {
    await act(async () => {
      root.render(withTooltip(<TerminalSearchBar tabId={id} />));
    });
    await flush();
  }

  function field(): HTMLInputElement {
    return container.querySelector<HTMLInputElement>(".terminal-search-bar__input")!;
  }

  async function typeQuery(text: string) {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      setter.call(field(), text);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
  }

  async function setVisibleFor(id: string, visible: boolean) {
    await act(async () => {
      useAppStore.setState({ terminalSearchVisible: { [id]: visible } });
    });
    await flush();
  }

  it("gives the query field an accessible name", async () => {
    await renderTab(freshTab());
    expect(field().getAttribute("aria-label")).toBe("Search terminal output");
  });

  it("keeps the last query when the bar is closed and reopened", async () => {
    const id = freshTab();
    await renderTab(id);
    await typeQuery("needle");

    await act(async () => {
      buttonByLabel("Close search").click();
    });
    await setVisibleFor(id, false);
    await setVisibleFor(id, true);

    expect(field().value).toBe("needle");
  });

  it("keeps the last query across a remount of the bar", async () => {
    const id = freshTab();
    await renderTab(id);
    await typeQuery("needle");

    act(() => root.unmount());
    root = createRoot(container);
    await renderTab(id);

    expect(field().value).toBe("needle");
  });

  it("pre-fills a single-line terminal selection on open", async () => {
    const id = freshTab();
    getTerminalSelection.mockReturnValue("selected text");
    await renderTab(id);
    expect(getTerminalSelection).toHaveBeenCalledWith(id);
    expect(field().value).toBe("selected text");
  });

  it("escapes the selection when regex mode is on", async () => {
    const id = freshTab();
    await renderTab(id);
    await act(async () => {
      buttonByLabel("Use regular expression").click();
    });
    await setVisibleFor(id, false);
    getTerminalSelection.mockReturnValue("a(b)");
    await setVisibleFor(id, true);
    expect(field().value).toBe("a\\(b\\)");
  });

  it("ignores a multi-line selection and keeps the last query", async () => {
    const id = freshTab();
    await renderTab(id);
    await typeQuery("needle");
    await setVisibleFor(id, false);
    getTerminalSelection.mockReturnValue("line one\nline two");
    await setVisibleFor(id, true);
    expect(field().value).toBe("needle");
  });
});

describe("TerminalSearchBar Previous/Next with nothing to go to (#8493)", () => {
  let emit: ((r: { resultIndex: number; resultCount: number }) => void) | null = null;

  beforeEach(() => {
    emit = null;
    onSearchResults.mockImplementation(
      (_tabId: string, listener: (r: { resultIndex: number; resultCount: number }) => void) => {
        emit = listener;
        return vi.fn();
      }
    );
  });

  async function typeQuery(text: string) {
    const input = container.querySelector<HTMLInputElement>(".terminal-search-bar__input")!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
  }

  it("turns both off and names why when there are no results", async () => {
    await render();
    await typeQuery("nothing");
    await act(async () => emit!({ resultIndex: -1, resultCount: 0 }));
    await flush();

    const previous = buttonByLabel("Previous match");
    const next = buttonByLabel("Next match");
    // Off with a reason (#9023): still in the tab order, the reason is the
    // description, and keyboard focus shows it in the tooltip.
    expect(previous.disabled).toBe(false);
    expect(next.disabled).toBe(false);
    expect(offReasonOf(next)).toBe("No matches to go to");
    expect(offReasonOf(previous)).toBe("No matches to go to");
    expect(tooltipOf(next)).toBe("No matches to go to");

    // Clicking an off button does nothing.
    findNext.mockClear();
    act(() => next.click());
    expect(findNext).not.toHaveBeenCalled();

    // Enter in the field does not search on either.
    findNext.mockClear();
    findPrevious.mockClear();
    const input = container.querySelector<HTMLInputElement>(".terminal-search-bar__input")!;
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true })
      );
    });
    expect(findNext).not.toHaveBeenCalled();
    expect(findPrevious).not.toHaveBeenCalled();
  });

  it("turns both off for an invalid pattern and for an empty field", async () => {
    await render();
    // The bar remembers the last query per tab; start from an empty field.
    await typeQuery("");
    expect(offReasonOf(buttonByLabel("Next match"))).toBe("Type something to find");

    await act(async () => {
      buttonByLabel("Use regular expression").click();
    });
    await typeQuery("foo(");
    expect(offReasonOf(buttonByLabel("Previous match"))).toBe("Fix the pattern to search");
  });

  it("turns both back on once there are matches", async () => {
    await render();
    await typeQuery("foo");
    await act(async () => emit!({ resultIndex: -1, resultCount: 0 }));
    await act(async () => emit!({ resultIndex: 0, resultCount: 2 }));
    await flush();
    const next = buttonByLabel("Next match");
    expect(next.getAttribute("aria-disabled")).toBeNull();
    expect(offReasonOf(next)).toBeNull();
    expect(tooltipOf(next)).toBe("Next (Enter)");
  });

  it("searches from the current match when Match case is toggled", async () => {
    await render();
    await typeQuery("foo");
    findNext.mockClear();
    await act(async () => {
      buttonByLabel("Match case").click();
    });
    await flush();
    expect(findNext).toHaveBeenLastCalledWith(
      TAB_ID,
      "foo",
      expect.objectContaining({ caseSensitive: true }),
      { fromCurrentMatch: true }
    );
  });
});

describe("TerminalSearchBar find requests, capped counts and option keys (#9457)", () => {
  let emit: ((r: { resultIndex: number; resultCount: number }) => void) | null = null;

  beforeEach(() => {
    emit = null;
    onSearchResults.mockImplementation(
      (_tabId: string, listener: (r: { resultIndex: number; resultCount: number }) => void) => {
        emit = listener;
        return vi.fn();
      }
    );
    useAppStore.setState({ terminalSearchFocusRequest: {} });
  });

  function field(): HTMLInputElement {
    return container.querySelector<HTMLInputElement>(".terminal-search-bar__input")!;
  }

  function count(): string | null {
    return container.querySelector(".terminal-search-bar__count")!.textContent;
  }

  /** Let the bar's requestAnimationFrame focus step run. */
  async function nextFrame() {
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }

  async function typeQuery(text: string) {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      setter.call(field(), text);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
  }

  function press(init: KeyboardEventInit & { altGraph?: boolean }): KeyboardEvent {
    const { altGraph, ...rest } = init;
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...rest });
    if (altGraph) {
      Object.defineProperty(event, "getModifierState", {
        value: (key: string) => key === "AltGraph",
      });
    }
    act(() => {
      field().dispatchEvent(event);
    });
    return event;
  }

  it("an open bar takes focus and selects its query on another find request", async () => {
    await render();
    await nextFrame();
    await typeQuery("needle");
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    expect(document.activeElement).toBe(outside);

    await act(async () => {
      useAppStore.getState().openTerminalSearch(TAB_ID);
    });
    await nextFrame();

    expect(document.activeElement).toBe(field());
    expect(field().selectionStart).toBe(0);
    expect(field().selectionEnd).toBe("needle".length);
    outside.remove();
  });

  it("a find request on an open bar takes up a new single-line selection", async () => {
    await render();
    await typeQuery("old");
    getTerminalSelection.mockReturnValue("picked line");
    await act(async () => {
      useAppStore.getState().openTerminalSearch(TAB_ID);
    });
    await flush();
    expect(field().value).toBe("picked line");
  });

  it("says when the count reached the limit instead of passing it off as the total", async () => {
    await render();
    await typeQuery("e");
    // Exactly the limit is still an exact count.
    await act(async () => emit!({ resultIndex: 0, resultCount: 5000 }));
    expect(count()).toBe("1 of 5,000");
    // One past the limit: the addon stopped collecting.
    await act(async () => emit!({ resultIndex: 1, resultCount: 5001 }));
    expect(count()).toBe("2 of 5,000+");
    // The current match lies past the limit: no position, still capped.
    await act(async () => emit!({ resultIndex: -1, resultCount: 5001 }));
    expect(count()).toBe("5,000+ matches");
    await act(async () => emit!({ resultIndex: 5000, resultCount: 5001 }));
    expect(count()).toBe("5,000+ matches");
  });

  it("Alt+C / Alt+W / Alt+R toggle the options, as in the editor's find", async () => {
    await render();
    const pressed = (label: string) => buttonByLabel(label).getAttribute("aria-pressed");

    const c = press({ key: "c", code: "KeyC", altKey: true });
    expect(c.defaultPrevented).toBe(true);
    expect(pressed("Match case")).toBe("true");
    press({ key: "w", code: "KeyW", altKey: true });
    expect(pressed("Match whole word")).toBe("true");
    press({ key: "r", code: "KeyR", altKey: true });
    expect(pressed("Use regular expression")).toBe("true");
    press({ key: "c", code: "KeyC", altKey: true });
    expect(pressed("Match case")).toBe("false");
  });

  it("leaves AltGr characters and other Alt chords to the field", async () => {
    await render();
    const pressed = (label: string) => buttonByLabel(label).getAttribute("aria-pressed");

    const altGr = press({ key: "c", code: "KeyC", altKey: true, altGraph: true });
    expect(altGr.defaultPrevented).toBe(false);
    press({ key: "C", code: "KeyC", altKey: true, shiftKey: true });
    press({ key: "c", code: "KeyC", altKey: true, ctrlKey: true });
    press({ key: "c", code: "KeyC" });
    expect(pressed("Match case")).toBe("false");
  });

  it("names the option keys in the tooltips and aria-keyshortcuts", async () => {
    await render();
    for (const [label, key] of [
      ["Match case", "Alt+C"],
      ["Match whole word", "Alt+W"],
      ["Use regular expression", "Alt+R"],
    ]) {
      const button = buttonByLabel(label);
      expect(button.getAttribute("aria-keyshortcuts")).toBe(key);
      expect(tooltipOf(button)).toContain(`${label} (${key})`);
    }
  });
});
