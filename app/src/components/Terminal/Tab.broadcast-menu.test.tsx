/**
 * The tab menu's Broadcast rows (#9116): "Start broadcasting input…" opens the scope
 * dialog for this terminal while none runs; while one runs, a terminal in
 * range offers "Add to broadcast", a target "Remove from broadcast", through
 * the store's `broadcast.addTarget` / `broadcast.removeTarget` intents, and
 * every terminal offers "Stop broadcasting input".
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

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

import { Tab } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { currentBroadcastView, ensureBroadcastSubscribed } from "@/store/broadcastBridge";
import { installBroadcastHarness } from "@/test/broadcastHarness";
import { seedLayoutState } from "@/test/layoutState";
import { OPEN_BROADCAST_SCOPE_EVENT } from "@/utils/broadcastScopeRequest";
import type { LeafPanel, TerminalTab } from "@/types/terminal";

function term(id: string): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `host-${id}`,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "leaf-1",
    isActive: id === "src",
  };
}

const tabs = [term("src"), term("t2"), term("t3")];
let root: Root | null = null;
let harness: ReturnType<typeof installBroadcastHarness>;

/** Render tab `id` and open its context menu. */
function openTabMenu(id: string) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const tab = tabs.find((t) => t.id === id)!;
  act(() => {
    root!.render(
      <TooltipProvider delayDuration={0}>
        <Tab tab={tab} onActivate={() => {}} onClose={() => {}} />
      </TooltipProvider>
    );
  });
  act(() => {
    document
      .querySelector(`[data-testid="tab-${id}"]`)!
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  // The Broadcast rows sit in the Session submenu (#9750).
  act(() => document.querySelector<HTMLElement>('[data-testid="tab-context-session"]')!.click());
}

const item = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

describe("Tab — Broadcast rows (#9116)", () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    harness = installBroadcastHarness();
    await ensureBroadcastSubscribed();
    const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs, activeTabId: "src" };
    seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
  });

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    harness.teardown();
  });

  it("offers Start broadcasting input… while none runs, opening the scope dialog for this tab", () => {
    const opened = vi.fn();
    const listener = (e: Event) => opened((e as CustomEvent).detail);
    window.addEventListener(OPEN_BROADCAST_SCOPE_EVENT, listener);
    openTabMenu("t2");
    expect(item("tab-context-broadcast")?.textContent).toContain("Start broadcasting input…");
    expect(item("tab-context-broadcast-stop")).toBeNull();
    act(() => item("tab-context-broadcast")!.click());
    expect(opened).toHaveBeenCalledWith({ sourceTabId: "t2" });
    window.removeEventListener(OPEN_BROADCAST_SCOPE_EVENT, listener);
  });

  it("adds a terminal in range to the running broadcast", () => {
    useAppStore.getState().startBroadcast("custom", "src", ["src", "t2"]);
    openTabMenu("t3");
    expect(item("tab-context-broadcast-remove")).toBeNull();
    act(() => item("tab-context-broadcast-add")!.click());
    expect(harness.transport.kinds()).toContain("broadcast.addTarget");
    expect(currentBroadcastView().targetTabIds).toContain("t3");
  });

  it("removes a target from the running broadcast", () => {
    useAppStore.getState().startBroadcast("custom", "src", ["src", "t2", "t3"]);
    openTabMenu("t3");
    expect(item("tab-context-broadcast-add")).toBeNull();
    act(() => item("tab-context-broadcast-remove")!.click());
    expect(harness.transport.kinds()).toContain("broadcast.removeTarget");
    expect(currentBroadcastView().targetTabIds).not.toContain("t3");
  });

  it("a Remove under All makes the scope Custom, so opening a tab does not undo it (#9165)", () => {
    useAppStore.getState().startBroadcast("all", "src", ["src", "t2", "t3"]);
    openTabMenu("t3");
    act(() => item("tab-context-broadcast-remove")!.click());
    expect(currentBroadcastView().scope).toBe("custom");
    useAppStore
      .getState()
      .addTab("Terminal", "local", { type: "local", config: {} }, { panelId: "leaf-1" });
    expect(currentBroadcastView().targetTabIds).not.toContain("t3");
  });

  it("offers the source only Stop broadcasting input, which stops it", () => {
    useAppStore.getState().startBroadcast("all", "src", ["src", "t2"]);
    openTabMenu("src");
    expect(item("tab-context-broadcast-add")).toBeNull();
    expect(item("tab-context-broadcast-remove")).toBeNull();
    act(() => item("tab-context-broadcast-stop")!.click());
    expect(currentBroadcastView().active).toBe(false);
  });
});
