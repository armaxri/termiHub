import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Tab } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import { TerminalTab } from "@/types/terminal";
import type { BroadcastCue, BroadcastRole } from "@/utils/broadcastRole";

// Stub the dnd-kit sortable wrapper so the Tab mounts without a DndContext.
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
    title: "server-1",
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    panelId: PANEL_ID,
    isActive: true,
    ...overrides,
  };
}

function cue(role: BroadcastRole): BroadcastCue {
  return { role, sourceTitle: "router-1", reach: { connected: 3, total: 4 } };
}

function renderTab(tab: TerminalTab, isBroadcast: boolean, role: BroadcastRole = "target") {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <Tab
          tab={tab}
          onActivate={() => {}}
          onClose={() => {}}
          broadcast={isBroadcast ? cue(role) : undefined}
        />
      </TooltipProvider>
    );
  });
  return root;
}

describe("Tab — broadcast badge (#1957)", () => {
  let root: Root | null = null;

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("renders the Radio badge for a participating tab", () => {
    root = renderTab(makeTab(), true);
    expect(document.querySelector(".tab__broadcast-badge")).not.toBeNull();
    expect(document.querySelector('[data-testid="tab-broadcast-badge-t1"]')).not.toBeNull();
  });

  it("does not render the badge for a non-participating tab", () => {
    root = renderTab(makeTab(), false);
    expect(document.querySelector(".tab__broadcast-badge")).toBeNull();
  });

  it("shows the badge even when the tab is inactive", () => {
    root = renderTab(makeTab({ isActive: false }), true);
    expect(document.querySelector(".tab__broadcast-badge")).not.toBeNull();
  });
});

describe("Tab — broadcast role badges (#9114)", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  const badge = () =>
    document.querySelector<HTMLElement>('[data-testid="tab-broadcast-badge-t1"]')!;

  it("marks the source with its own glyph and says where typing goes", () => {
    root = renderTab(makeTab(), true, "source");
    expect(badge().dataset.role).toBe("source");
    expect(badge().querySelectorAll("svg")).toHaveLength(2);
    expect(badge().getAttribute("aria-label")).toBe(
      "Broadcast source: what you type here goes to 3 terminals"
    );
  });

  it("names a target's source, with a different glyph from the source's", () => {
    root = renderTab(makeTab(), true, "target");
    expect(badge().dataset.role).toBe("target");
    expect(badge().querySelectorAll("svg")).toHaveLength(1);
    expect(badge().getAttribute("aria-label")).toBe("Receives broadcast input from “router-1”");
    expect(badge().getAttribute("aria-label")).not.toContain("group members");
  });

  it("mutes a target that is not connected", () => {
    root = renderTab(makeTab(), true, "target-offline");
    expect(badge().classList.contains("broadcast-role-badge--target-offline")).toBe(true);
    expect(badge().getAttribute("aria-label")).toBe(
      "Broadcast target, not connected: input is not sent"
    );
  });
});
