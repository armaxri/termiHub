/**
 * The pane notice on a focused broadcast target (#9114): typing in a target
 * reaches that one terminal, so the notice says where broadcast is typed and
 * offers Type from here (moves the source) and Stop broadcast.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { currentBroadcastView, ensureBroadcastSubscribed } from "@/store/broadcastBridge";
import { installBroadcastHarness } from "@/test/broadcastHarness";
import { seedLayoutState } from "@/test/layoutState";
import { TooltipProvider } from "@/components/ui";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import { BroadcastTargetNotice } from "./BroadcastTargetNotice";

function makeTab(id: string, overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: id === "src" ? "router-1" : id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "leaf-1",
    isActive: false,
    ...overrides,
  };
}

/** One panel holding src, t2 and other, with `active` shown. */
function seedTabs(active: string) {
  const tabs = [makeTab("src"), makeTab("t2"), makeTab("other")];
  const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs, activeTabId: active };
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
}

describe("BroadcastTargetNotice (#9114)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let harness: ReturnType<typeof installBroadcastHarness>;

  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    harness = installBroadcastHarness();
    await ensureBroadcastSubscribed();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    harness.teardown();
  });

  const render = (tabId: string) =>
    act(() => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <BroadcastTargetNotice tabId={tabId} />
        </TooltipProvider>
      );
    });
  const notice = () =>
    container.querySelector<HTMLElement>('[data-testid="broadcast-target-notice"]');
  const button = (testId: string) =>
    container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!;

  it("tells a focused target that typing here is not broadcast", async () => {
    seedTabs("t2");
    useAppStore.getState().startBroadcast("all", "src", ["t2"]);
    render("t2");
    expect(notice()?.textContent).toContain("Broadcast is typed from “router-1”.");
    expect(notice()?.textContent).toContain("What you type here goes to this terminal only.");
    expect(button("broadcast-target-type-here").textContent).toBe("Type from here");
    expect(button("broadcast-target-stop").textContent).toBe("Stop broadcast");
  });

  it("is not shown on the source, a non-member, an unfocused target, or while inactive", () => {
    seedTabs("src");
    render("src");
    expect(notice()).toBeNull();
    useAppStore.getState().startBroadcast("all", "src", ["t2"]);
    render("src");
    expect(notice()).toBeNull();
    // t2 is a target but not the focused tab.
    render("t2");
    expect(notice()).toBeNull();
    seedTabs("other");
    render("other");
    expect(notice()).toBeNull();
  });

  it("Type from here moves the source to this tab and keeps every member", async () => {
    seedTabs("t2");
    useAppStore.getState().startBroadcast("all", "src", ["t2"]);
    render("t2");
    await act(async () => button("broadcast-target-type-here").click());
    const view = currentBroadcastView();
    expect(view.active).toBe(true);
    expect(view.sourceTabId).toBe("t2");
    expect([...view.targetTabIds].sort()).toEqual(["src", "t2"]);
    expect(notice()).toBeNull();
  });

  it("Stop broadcast ends the broadcast", async () => {
    seedTabs("t2");
    useAppStore.getState().startBroadcast("all", "src", ["t2"]);
    render("t2");
    await act(async () => button("broadcast-target-stop").click());
    expect(currentBroadcastView().active).toBe(false);
    expect(notice()).toBeNull();
  });
});
