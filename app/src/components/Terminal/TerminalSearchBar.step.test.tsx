/**
 * Find next / Find previous in terminal (#9864): the bar steps its query on
 * the `termihub:find-{next,previous}-in-terminal` events the keyboard actions
 * send while focus is in the terminal, and on Cmd+G / Cmd+Shift+G in its own
 * field, the same as Enter / Shift+Enter. Runs as macOS, where those are the
 * default keys.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { flushAsync as flush } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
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

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isMac: () => true,
  getPlatform: () => "macos",
}));

const TAB_ID = "tab-step";

let container: HTMLDivElement;
let root: Root;

function field(): HTMLInputElement {
  return container.querySelector<HTMLInputElement>(".terminal-search-bar__input")!;
}

async function render() {
  await act(async () => {
    root.render(withTooltip(<TerminalSearchBar tabId={TAB_ID} />));
  });
  await flush();
}

async function typeQuery(text: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

function sendStep(direction: "next" | "previous", tabId = TAB_ID) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent(`termihub:find-${direction}-in-terminal`, { detail: { tabId } })
    );
  });
}

async function nextFrame() {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({
    terminalSearchVisible: { [TAB_ID]: true },
    terminalSearchFocusRequest: {},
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

describe("TerminalSearchBar find next / previous from the terminal (#9864)", () => {
  it("steps to the next and previous match on the terminal's events", async () => {
    await render();
    await typeQuery("needle");
    findNext.mockClear();

    sendStep("next");
    expect(findNext).toHaveBeenCalledTimes(1);
    expect(findNext.mock.calls[0][0]).toBe(TAB_ID);
    expect(findNext.mock.calls[0][1]).toBe("needle");

    sendStep("previous");
    expect(findPrevious).toHaveBeenCalledTimes(1);
    expect(findPrevious.mock.calls[0][1]).toBe("needle");
  });

  it("leaves focus in the terminal while it steps", async () => {
    await render();
    await typeQuery("needle");
    // Let the bar's own open-time focus run first.
    await nextFrame();
    const terminal = document.createElement("textarea");
    document.body.appendChild(terminal);
    terminal.focus();

    sendStep("next");
    await nextFrame();

    expect(document.activeElement).toBe(terminal);
    terminal.remove();
  });

  it("ignores another tab's events", async () => {
    await render();
    await typeQuery("needle");
    findNext.mockClear();

    sendStep("next", "other-tab");
    sendStep("previous", "other-tab");

    expect(findNext).not.toHaveBeenCalled();
    expect(findPrevious).not.toHaveBeenCalled();
  });

  it("focuses the field when nothing has been searched yet", async () => {
    await render();
    await typeQuery("");
    findNext.mockClear();
    await nextFrame();
    const terminal = document.createElement("textarea");
    document.body.appendChild(terminal);
    terminal.focus();

    sendStep("next");
    await nextFrame();

    expect(findNext).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field());
    terminal.remove();
  });

  it("Cmd+G / Cmd+Shift+G in the field step like Enter / Shift+Enter", async () => {
    await render();
    await typeQuery("needle");
    findNext.mockClear();

    act(() => {
      field().dispatchEvent(
        new KeyboardEvent("keydown", { key: "g", metaKey: true, bubbles: true, cancelable: true })
      );
    });
    expect(findNext).toHaveBeenCalledTimes(1);

    act(() => {
      field().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "G",
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
    });
    expect(findPrevious).toHaveBeenCalledTimes(1);
  });
});
