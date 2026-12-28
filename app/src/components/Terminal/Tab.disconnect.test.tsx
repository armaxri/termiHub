/**
 * Tests for the explicit "Disconnect" tab context-menu command.
 *
 * A terminal tab holding a live session gains a "Disconnect" item that drops the
 * backend connection while keeping the tab open (distinct from Close). The item
 * is present only when an `onDisconnect` handler is supplied (i.e. the tab has a
 * live session to drop) and is absent otherwise.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Tab } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import { TerminalTab } from "@/types/terminal";
import type { SessionMenuAction } from "./terminalTabMenuItems";

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

const PANEL_ID = "panel-1";

function makeTab(overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: "t1",
    sessionId: "sess-1",
    title: "bash",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: PANEL_ID,
    isActive: true,
    ...overrides,
  };
}

function renderTab(
  opts: {
    tab?: TerminalTab;
    onDisconnect?: () => void;
    sessionAction?: SessionMenuAction | null;
    onSessionAction?: (action: SessionMenuAction) => void;
  } = {}
) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <Tab
          tab={opts.tab ?? makeTab()}
          onActivate={() => {}}
          onClose={() => {}}
          onDisconnect={opts.onDisconnect}
          sessionAction={opts.sessionAction}
          onSessionAction={opts.onSessionAction}
          onRename={() => {}}
        />
      </TooltipProvider>
    );
  });
  return root;
}

function openMenu() {
  const trigger = document.querySelector('[data-testid="tab-t1"]');
  act(() => {
    trigger!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
}

describe("Tab — Disconnect command", () => {
  let root: Root | null = null;

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("shows 'Disconnect' when a live session can be dropped", () => {
    root = renderTab({ onDisconnect: () => {} });
    openMenu();
    expect(document.querySelector('[data-testid="tab-context-disconnect"]')).not.toBeNull();
  });

  it("invokes onDisconnect when 'Disconnect' is picked", () => {
    const onDisconnect = vi.fn();
    root = renderTab({ onDisconnect });
    openMenu();
    const item = document.querySelector('[data-testid="tab-context-disconnect"]') as HTMLElement;
    act(() => item.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(onDisconnect).toHaveBeenCalledOnce();
  });

  it("hides 'Disconnect' when there is no live session to drop", () => {
    root = renderTab({ onDisconnect: undefined });
    openMenu();
    expect(document.querySelector('[data-testid="tab-context-disconnect"]')).toBeNull();
    // The rest of the terminal context menu is still present.
    expect(document.querySelector('[data-testid="tab-context-rename"]')).not.toBeNull();
  });

  it("labels the item 'End session' for a local shell, not 'Disconnect' (#7077)", () => {
    root = renderTab({ onDisconnect: () => {} });
    openMenu();
    const item = document.querySelector('[data-testid="tab-context-disconnect"]');
    expect(item?.textContent?.trim()).toBe("End session");
  });

  it("keeps 'Disconnect' for a session over a link (#7077)", () => {
    for (const config of [
      { type: "ssh", config: {} },
      { type: "serial", config: {} },
      { type: "remote-session", config: { sessionType: "shell", agentId: "a1" } },
    ]) {
      if (root) act(() => root!.unmount());
      document.body.innerHTML = "";
      root = renderTab({ tab: makeTab({ config }), onDisconnect: () => {} });
      openMenu();
      const item = document.querySelector('[data-testid="tab-context-disconnect"]');
      expect(item?.textContent?.trim()).toBe("Disconnect");
    }
  });

  describe("a remote desktop tab (#9542)", () => {
    const desktop = () =>
      makeTab({
        contentType: "remote-desktop",
        connectionType: "rdp",
        title: "desk.example",
        config: { type: "rdp", config: { host: "desk.example" } },
      });

    it("offers 'Disconnect' (the terminal's item) while live", () => {
      const onDisconnect = vi.fn();
      root = renderTab({ tab: desktop(), onDisconnect });
      openMenu();
      const item = document.querySelector(
        '[data-testid="tab-context-disconnect"]'
      ) as HTMLElement | null;
      expect(item?.textContent?.trim()).toBe("Disconnect");
      act(() => item!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      expect(onDisconnect).toHaveBeenCalledOnce();
    });

    it("offers 'Reconnect' once it ended", () => {
      const onSessionAction = vi.fn();
      root = renderTab({ tab: desktop(), sessionAction: "reconnect", onSessionAction });
      openMenu();
      const item = document.querySelector(
        '[data-testid="tab-context-session-action"]'
      ) as HTMLElement | null;
      expect(item?.textContent?.trim()).toBe("Reconnect");
      expect(document.querySelector('[data-testid="tab-context-disconnect"]')).toBeNull();
      act(() => item!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      expect(onSessionAction).toHaveBeenCalledWith("reconnect");
    });
  });
});
