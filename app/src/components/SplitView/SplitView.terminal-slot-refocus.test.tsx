/**
 * #4513: after a successful reconnect from a connection-state overlay, focus
 * returns to the terminal — but only when focus is unclaimed (the page body or
 * still inside the tab's panel), never taken from a dialog or another panel.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TerminalSlot } from "./SplitView";
import { withTooltip } from "@/test/tooltip";
import {
  consumeTerminalRefocusPending,
  markTerminalRefocusPending,
} from "@/components/Terminal/terminalRefocus";

const focusTerminal = vi.fn();

// The latest-output pill (#6752) reads the live xterm, which these mocks lack.
vi.mock("@/components/Terminal/LatestOutputPill", () => ({ LatestOutputPill: () => null }));
vi.mock("@/components/Terminal/TerminalRegistry", () => ({
  useTerminalRegistry: () => ({
    getElement: () => null,
    onRegister: () => () => {},
    focusTerminal,
    fitTerminal: vi.fn(),
    parkingRef: { current: null },
    clearTerminal: vi.fn(),
  }),
}));

// Mutable lifecycle the slot reads; tests flip it and re-render.
const life = { reconnecting: false, exited: false, evicted: false };

vi.mock("@/store/useSessionLifecycle", () => ({
  useProjectedSessionLifecycle: () => ({ ...life }),
  useProjectedSessionLifecycleMaps: () => ({ terminalConnecting: {} }),
  useSessionAutoReconnect: () => undefined,
}));

// The real overlay needs the session region; a focusable stand-in is enough to
// model "focus sat on the overlay's primary action".
vi.mock("@/components/Terminal/TerminalDisconnectOverlay", () => ({
  TerminalDisconnectOverlay: () => (
    <button type="button" data-testid="overlay-primary">
      Reconnect
    </button>
  ),
}));

const TAB = "tab-refocus";

let container: HTMLDivElement;
let panel: HTMLDivElement;
let outside: HTMLButtonElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  // The panel content is the overlay host, as in SplitView.
  panel = document.createElement("div");
  panel.setAttribute("data-overlay-host", "");
  container.appendChild(panel);
  // A control outside the panel (a dialog, the sidebar or another panel).
  outside = document.createElement("button");
  outside.textContent = "elsewhere";
  container.appendChild(outside);
  document.body.appendChild(container);
  root = createRoot(panel);
  Object.assign(life, { reconnecting: false, exited: false, evicted: false });
  consumeTerminalRefocusPending(TAB);
  focusTerminal.mockClear();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(isVisible = true): void {
  act(() => {
    root.render(withTooltip(<TerminalSlot tabId={TAB} isVisible={isVisible} />));
  });
}

/** Mount with the disconnect overlay up, focus on its primary action. */
function mountDisconnected(isVisible = true): void {
  life.exited = true;
  render(isVisible);
  const primary = panel.querySelector<HTMLElement>("[data-testid='overlay-primary']");
  expect(primary).not.toBeNull();
  primary?.focus();
  focusTerminal.mockClear();
}

/** The session reconnected: the overlay unmounts. */
function reconnect(isVisible = true): void {
  life.exited = false;
  life.reconnecting = false;
  render(isVisible);
}

describe("TerminalSlot refocus after the disconnect overlay closes (#4513)", () => {
  it("focuses the terminal when focus fell to the body", () => {
    mountDisconnected();
    reconnect();
    // The overlay's button left the DOM, so focus is on the body.
    expect(document.activeElement).toBe(document.body);
    expect(focusTerminal).toHaveBeenCalledWith(TAB);
  });

  it("focuses the terminal when focus is still inside the tab's panel", () => {
    mountDisconnected();
    const inPanel = document.createElement("button");
    panel.appendChild(inPanel);
    inPanel.focus();
    reconnect();
    expect(focusTerminal).toHaveBeenCalledWith(TAB);
    inPanel.remove();
  });

  it("does not steal focus from a dialog or another panel", () => {
    mountDisconnected();
    outside.focus();
    reconnect();
    expect(focusTerminal).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(outside);
  });

  it("does not focus a background tab", () => {
    mountDisconnected(false);
    reconnect(false);
    expect(focusTerminal).not.toHaveBeenCalled();
  });

  it("does not focus when the overlay closed without reconnecting (evicted)", () => {
    mountDisconnected();
    life.evicted = true;
    render();
    expect(focusTerminal).not.toHaveBeenCalled();
  });
});

describe("TerminalSlot refocus after the connection overlay closes (#4513)", () => {
  // SplitView swaps the connection overlay for a freshly mounted TerminalSlot
  // once the session connects; a Retry in the overlay marked the tab.
  it("focuses the terminal on mount after Retry when focus is on the body", () => {
    markTerminalRefocusPending(TAB);
    render();
    expect(focusTerminal).toHaveBeenCalledWith(TAB);
    expect(consumeTerminalRefocusPending(TAB)).toBe(false);
  });

  it("does not steal focus from a dialog on mount after Retry", () => {
    markTerminalRefocusPending(TAB);
    outside.focus();
    render();
    expect(focusTerminal).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(outside);
    // The mark is consumed either way, so a later activation focuses normally.
    expect(consumeTerminalRefocusPending(TAB)).toBe(false);
  });

  it("keeps focusing on plain activation (no pending reconnect)", () => {
    outside.focus();
    render();
    expect(focusTerminal).toHaveBeenCalledWith(TAB);
  });
});

describe("TerminalSlot focus around the taken-over overlay (#4514)", () => {
  it("leaves focus on Reclaim when an evicted tab becomes visible", () => {
    life.evicted = true;
    render(false);
    render(true);
    expect(focusTerminal).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute("data-testid")).toBe(
      "terminal-evicted-reclaim-btn"
    );
  });

  it("returns focus to the terminal after a reclaim when focus is unclaimed", () => {
    life.evicted = true;
    render();
    focusTerminal.mockClear();
    life.evicted = false;
    render();
    expect(focusTerminal).toHaveBeenCalledWith(TAB);
  });

  it("does not steal focus from a dialog after a reclaim", () => {
    life.evicted = true;
    render();
    outside.focus();
    focusTerminal.mockClear();
    life.evicted = false;
    render();
    expect(focusTerminal).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(outside);
  });
});

describe("TerminalSlot focus while a menu is open (#9627)", () => {
  /** A menu surface outside the panel, as Radix portals it, holding focus. */
  function focusMenuRow(state: "open" | "closed"): HTMLElement {
    const menu = document.createElement("div");
    menu.setAttribute("data-radix-menu-content", "");
    menu.setAttribute("data-state", state);
    const row = document.createElement("button");
    row.textContent = "Move all tabs to window";
    menu.appendChild(row);
    container.appendChild(menu);
    row.focus();
    return row;
  }

  it("leaves focus in an open menu when the tab becomes visible", () => {
    // A fresh window's terminals mount while the user is in its gear menu:
    // taking the focus would close the menu's open submenu.
    const row = focusMenuRow("open");
    render(false);
    render(true);
    expect(focusTerminal).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(row);
  });

  it("still focuses the terminal when the menu holding focus is closing", () => {
    focusMenuRow("closed");
    render(false);
    render(true);
    expect(focusTerminal).toHaveBeenCalledWith(TAB);
  });
});

describe("TerminalSlot focus on show in a split (#10044)", () => {
  it("takes focus when shown in the active pane", () => {
    render();
    expect(focusTerminal).toHaveBeenCalledWith(TAB);
  });

  it("leaves focus alone when shown in a pane that is not the active one", () => {
    // Focus entering a pane activates it, so a background pane's terminal shown
    // on restore must not take focus from the active pane.
    act(() => {
      root.render(withTooltip(<TerminalSlot tabId={TAB} isVisible takeFocusOnShow={false} />));
    });
    expect(focusTerminal).not.toHaveBeenCalled();
  });
});
