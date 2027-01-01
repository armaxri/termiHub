/**
 * Tests for focus recovery after the focused element is removed (#6593).
 *
 * The shell is rebuilt as plain DOM with the class names and attributes the
 * real components render (`nav.activity-bar` items with `data-view`,
 * `aside.sidebar[data-view]`, `main.terminal-view` with `panel-content-*`
 * panels, the terminal parking node). Each case removes the focused element
 * the way the real close path does and checks focus lands on the survivor,
 * never on the page body.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const store = vi.hoisted(() => ({
  activeTab: null as { id: string; contentType: string } | null,
  activePanelId: null as string | null,
}));

vi.mock("@/store/appStore", () => ({
  useAppStore: { getState: () => ({}) },
  getActiveTab: () => store.activeTab,
}));

vi.mock("@/store/layoutSelectors", () => ({
  getActivePanelId: () => store.activePanelId,
}));

import {
  focusRovingRowIn,
  installFocusRecovery,
  recoverLostFocus,
  rovingRowScopeOf,
} from "./focusRecovery";
import { FOCUS_TERMINAL_AREA_EVENT } from "./noticeFocus";

interface ShellOptions {
  activityBar?: boolean;
}

/** Two split panels (p1 with a terminal, p2 with a settings tab) plus the shell chrome. */
function renderShell({ activityBar = true }: ShellOptions = {}) {
  document.body.innerHTML = `
    ${
      activityBar
        ? `<nav class="activity-bar" aria-label="Activity bar">
             <button id="ab-connections" class="activity-bar__item" data-view="connections">C</button>
             <button id="ab-files" class="activity-bar__item" data-view="files">F</button>
           </nav>`
        : ""
    }
    <aside class="sidebar" data-view="files" aria-label="File browser">
      <input id="sidebar-search" />
    </aside>
    <main class="terminal-view">
      <button id="toolbar-broadcast">Broadcast</button>
      <div class="split-view-group split-view-group--active">
        <div data-testid="panel-content-p1">
          <div id="tab-p1-a" role="tab" aria-selected="false" tabindex="-1">Shell</div>
          <div id="tab-p1-b" role="tab" aria-selected="true" tabindex="0">Settings</div>
          <div class="xterm"><textarea id="xterm-p1"></textarea></div>
        </div>
        <div data-testid="panel-content-p2">
          <div id="tab-p2" role="tab" aria-selected="true" tabindex="0">Shell 2</div>
          <div class="xterm"><textarea id="xterm-p2"></textarea></div>
        </div>
      </div>
    </main>
    <div id="parking" data-terminal-parking=""></div>
    <div role="dialog" id="dialog"><button id="dialog-ok">OK</button></div>
  `;
}

const byId = (id: string) => document.getElementById(id) as HTMLElement;
const activeId = () => (document.activeElement as HTMLElement | null)?.id;

/** Answer the terminal-focus event the way TerminalCommandBridge does. */
function onFocusTerminal(e: Event) {
  const { tabId } = (e as CustomEvent<{ tabId: string }>).detail;
  document.getElementById(`xterm-${tabId}`)?.focus();
}

describe("focus recovery after removal (#6593)", () => {
  let uninstall: () => void;

  beforeEach(() => {
    store.activeTab = null;
    store.activePanelId = null;
    window.addEventListener("termihub:focus-terminal", onFocusTerminal);
    uninstall = installFocusRecovery();
  });

  afterEach(() => {
    vi.useRealTimers();
    uninstall();
    window.removeEventListener("termihub:focus-terminal", onFocusTerminal);
    document.body.innerHTML = "";
  });

  it("close panel: focus goes to the surviving panel's active terminal", async () => {
    renderShell();
    byId("xterm-p1").focus();
    store.activePanelId = "p2";
    store.activeTab = { id: "p2", contentType: "terminal" };

    document.querySelector("[data-testid='panel-content-p1']")?.remove();

    await vi.waitFor(() => expect(activeId()).toBe("xterm-p2"));
    expect(document.activeElement).not.toBe(document.body);
  });

  it("close tab: a non-terminal successor gets its selected tab focused", async () => {
    renderShell();
    byId("xterm-p1").focus();
    store.activePanelId = "p1";
    store.activeTab = { id: "settings", contentType: "settings" };

    byId("xterm-p1").closest(".xterm")?.remove();

    await vi.waitFor(() => expect(activeId()).toBe("tab-p1-b"));
  });

  it("close tab with Delete on the tab: focus moves to the next selected tab", async () => {
    renderShell();
    byId("tab-p1-b").focus();
    store.activePanelId = "p1";
    byId("tab-p1-b").remove();
    byId("tab-p1-a").setAttribute("aria-selected", "true");

    await vi.waitFor(() => expect(activeId()).toBe("tab-p1-a"));
  });

  it("close the last tab: focus goes to the empty panel's primary action", async () => {
    renderShell();
    byId("tab-p2").focus();
    store.activePanelId = "p2";
    const panel = document.querySelector("[data-testid='panel-content-p2']") as HTMLElement;
    panel.innerHTML = `<div class="split-view__empty-panel"><button id="empty-new">New terminal</button></div>`;

    await vi.waitFor(() => expect(activeId()).toBe("empty-new"));
  });

  it("a terminal parked on close counts as removed", async () => {
    renderShell();
    byId("xterm-p1").focus();
    store.activePanelId = "p1";
    byId("parking").appendChild(byId("xterm-p1"));
    // Moving a focused node blurs it in a real browser; jsdom keeps it.
    byId("xterm-p1").blur();

    await vi.waitFor(() => expect(activeId()).toBe("tab-p1-b"));
  });

  it("toggle sidebar while focused inside: focus goes to the view's activity-bar item", async () => {
    renderShell();
    byId("sidebar-search").focus();

    document.querySelector("aside.sidebar")?.remove();

    await vi.waitFor(() => expect(activeId()).toBe("ab-files"));
  });

  it("switch the sidebar view: focus goes to the now-shown view's item, not the old one (#7473)", async () => {
    renderShell();
    byId("sidebar-search").focus();

    // Switching Files -> Connections re-renders the aside for the new view and
    // drops the Files view's content, which held focus.
    const aside = document.querySelector("aside.sidebar") as HTMLElement;
    aside.setAttribute("data-view", "connections");
    byId("sidebar-search").remove();

    await vi.waitFor(() => expect(activeId()).toBe("ab-connections"));
  });

  it("toggle sidebar with the activity bar hidden: focus goes to the terminal area", async () => {
    renderShell({ activityBar: false });
    byId("sidebar-search").focus();
    store.activePanelId = "p2";

    document.querySelector("aside.sidebar")?.remove();

    await vi.waitFor(() => expect(activeId()).toBe("tab-p2"));
  });

  it("leaves focus alone when something else already claimed it", async () => {
    vi.useFakeTimers();
    renderShell();
    byId("xterm-p1").focus();
    store.activePanelId = "p2";
    byId("dialog-ok").focus();
    document.querySelector("[data-testid='panel-content-p1']")?.remove();

    await vi.advanceTimersByTimeAsync(50);
    expect(activeId()).toBe("dialog-ok");
  });

  it("does not move focus when the last focused element is still present", async () => {
    vi.useFakeTimers();
    renderShell();
    byId("xterm-p1").focus();
    byId("xterm-p1").blur();
    document.querySelector("#toolbar-broadcast")?.remove();

    await vi.advanceTimersByTimeAsync(50);
    expect(document.activeElement).toBe(document.body);
  });

  it("focuses the terminal area when a notice asks for it (#8590)", () => {
    renderShell();
    store.activePanelId = "p1";
    store.activeTab = { id: "p1", contentType: "terminal" };
    byId("dialog-ok").focus();
    window.dispatchEvent(new CustomEvent(FOCUS_TERMINAL_AREA_EVENT));
    expect(activeId()).toBe("xterm-p1");
  });

  it("recoverLostFocus does nothing when focus is not lost", () => {
    renderShell();
    byId("dialog-ok").focus();
    expect(recoverLostFocus({ region: "other", sidebarView: null })).toBe(false);
    expect(activeId()).toBe("dialog-ok");
  });
});

describe("a list's roving row (#10019)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function renderLists() {
    document.body.innerHTML = `
      <aside class="sidebar" data-view="automations">
        <div id="group">
          <div id="line"><button id="clear">Clear</button></div>
          <div role="tree">
            <div id="row-a" role="treeitem" tabindex="-1">a</div>
            <div id="row-b" role="treeitem" tabindex="0">b</div>
          </div>
        </div>
        <section id="pane">
          <div id="lonely"><button id="lonely-clear">Clear</button></div>
        </section>
      </aside>`;
  }

  it("finds the closest ancestor that holds a roving row and focuses that row", () => {
    renderLists();
    const scope = rovingRowScopeOf(byId("clear"));
    expect(scope).toBe(byId("group"));
    expect(focusRovingRowIn(scope)).toBe(true);
    expect(activeId()).toBe("row-b");
  });

  it("never searches past a section, so a neighbouring list's row is not taken", () => {
    renderLists();
    expect(rovingRowScopeOf(byId("lonely-clear"))).toBeNull();
    expect(focusRovingRowIn(null)).toBe(false);
  });

  it("does nothing for a scope that left the document", () => {
    renderLists();
    const scope = rovingRowScopeOf(byId("clear"))!;
    scope.remove();
    expect(focusRovingRowIn(scope)).toBe(false);
  });
});
